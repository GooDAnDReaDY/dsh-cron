/**
 * Model downgrade advisor (#537).
 *
 * Ranks expensive recurring model tasks and runs an isolated A/B benchmark of
 * a cheaper candidate model over the last successful inputs. It never switches
 * a model by itself: the user explicitly applies the candidate afterwards.
 */
import { bestEffort } from './best-effort.js';
import { logger } from './logger.js';
import { normalizeTaskType, REASONING_EFFORT_TASK_TYPES } from './runtimes.js';
import { checkTaskBudgetLimits } from './burn-guard.js';
import { globalBudgetManager } from './global-budgets.js';
import { runReplaySandbox, ReplayError } from './replay.js';
import { askModel, parseJsonAnswer, resolveAskTarget } from './llm-ask.js';

export class BenchmarkError extends Error {
  constructor(message, statusCode = 400, code = 'benchmark-invalid') {
    super(message);
    this.name = 'BenchmarkError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const BENCHMARK_MAX_SAMPLES = 3;
export const BENCHMARK_DEFAULT_SAMPLES = 2;

function firstNumber(...values) {
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

/** Normalize pricing metadata from a model entry (rates per 1M tokens). */
export function normalizeModelPricing(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = firstNumber(
    raw.input,
    raw.prompt,
    raw.inputPrice,
    raw.promptPrice,
    raw.inputPerMillion,
    raw.promptPerMillion,
    raw.inputCost,
    raw.promptCost,
  );
  const output = firstNumber(
    raw.output,
    raw.completion,
    raw.outputPrice,
    raw.completionPrice,
    raw.outputPerMillion,
    raw.completionPerMillion,
    raw.outputCost,
    raw.completionCost,
  );
  const cacheRead = firstNumber(
    raw.cacheRead,
    raw.cache,
    raw.cacheReadPrice,
    raw.cacheReadPerMillion,
    raw.cacheReadCost,
  );
  if (input === null && output === null) return null;
  return { input: input ?? 0, output: output ?? 0, cacheRead: cacheRead ?? 0 };
}

export function estimateUsageCost(pricing, usage = {}) {
  const p = normalizeModelPricing(pricing);
  if (!p) return null;
  const inputTokens = Number(usage.inputTokens) || 0;
  const outputTokens = Number(usage.outputTokens) || 0;
  const cacheReadTokens = Number(usage.cacheReadTokens) || 0;
  const total = (inputTokens / 1_000_000) * p.input
    + (outputTokens / 1_000_000) * p.output
    + (cacheReadTokens / 1_000_000) * p.cacheRead;
  return Number(total.toFixed(6));
}

function getLlm(ctx) {
  if (!ctx) return null;
  if (typeof ctx.get === 'function') {
    try {
      const service = ctx.get('llm');
      if (service) return service;
    } catch (err) {
      logger.debug?.('[dsh-cron] cost advisor could not read llm service:', err);
    }
  }
  try {
    return ctx.llm && typeof ctx.llm === 'object' ? ctx.llm : null;
  } catch {
    return null;
  }
}

/** Dynamic list of models available in DSH (provider/model identifiers only). */
export async function listAvailableModels(ctx) {
  const llm = getLlm(ctx);
  if (!llm || typeof llm.listProviders !== 'function') return [];
  let providers = [];
  try {
    providers = await llm.listProviders() || [];
  } catch (err) {
    logger.warn('[dsh-cron] cost advisor could not list providers:', (err && err.message) || err);
    return [];
  }
  const out = [];
  for (const provider of Array.isArray(providers) ? providers : []) {
    const pid = String((provider && provider.id) || '').trim();
    if (!pid) continue;
    let rows = [];
    try {
      if (typeof llm.listModels === 'function') rows = await llm.listModels(pid) || [];
    } catch (err) {
      logger.debug?.('[dsh-cron] cost advisor could not list models:', err);
      continue;
    }
    for (const model of Array.isArray(rows) ? rows : []) {
      const mid = String((model && model.id) || '').trim();
      if (!mid) continue;
      const entry = {
        provider: pid,
        model: mid,
        name: String((model && model.name) || mid),
      };
      if (model && model.description !== undefined) entry.description = String(model.description);
      let pricing = normalizeModelPricing(model && (model.pricing || model.cost || model.price));
      if (!pricing && typeof llm.resolveModelInfo === 'function') {
        try {
          const info = await llm.resolveModelInfo(pid, mid);
          pricing = normalizeModelPricing(info && (info.pricing || info.cost || info.price));
        } catch (err) {
          bestEffort('cost-advisor-resolve-info', () => {}, logger);
        }
      }
      if (pricing) entry.pricing = pricing;
      out.push(entry);
    }
  }
  return out;
}

function runsForTask(historyByTask, taskId) {
  if (!historyByTask) return [];
  if (historyByTask instanceof Map) return Array.isArray(historyByTask.get(taskId)) ? historyByTask.get(taskId) : [];
  return Array.isArray(historyByTask[taskId]) ? historyByTask[taskId] : [];
}

function usageTotalsFromRuns(runs) {
  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  for (const run of runs) {
    const usage = (run && run.usage) || {};
    totals.inputTokens += Number(usage.inputTokens) || 0;
    totals.outputTokens += Number(usage.outputTokens) || 0;
    totals.cacheReadTokens += Number(usage.cacheReadTokens) || 0;
  }
  return totals;
}

function projectedCandidateCost(pricing, usagePerRun) {
  const cost = estimateUsageCost(pricing, usagePerRun);
  return cost === null ? null : cost;
}

/**
 * Analyze recent history and return the costliest recurring model tasks with
 * candidate-model savings forecasts (when model pricing metadata is present).
 */
export function analyzeCostOptimization({
  tasks = [],
  historyByTask = {},
  days = 7,
  now = Date.now(),
  topN = 5,
  minRuns = 5,
  minSuccessRate = 0.8,
  availableModels = [],
  costShareThreshold = 0,
  minCostUsd = 0,
} = {}) {
  const windowDays = Math.min(90, Math.max(1, Number(days) || 7));
  const since = now - windowDays * 86400000;
  const taskList = Array.isArray(tasks) ? tasks : [];
  const models = Array.isArray(availableModels) ? availableModels : [];
  const stats = [];
  let totalCostUsd = 0;
  for (const task of taskList) {
    if (!task || !task.id) continue;
    const type = normalizeTaskType(task.type);
    if (!REASONING_EFFORT_TASK_TYPES.includes(type)) continue;
    const runs = runsForTask(historyByTask, task.id)
      .filter((run) => run && Number(run.at || run.startedAt || 0) >= since);
    if (runs.length === 0) continue;
    const successful = runs.filter((run) => run.status === 'success');
    const costUsd = runs.reduce((sum, run) => sum + (Number(run.costUsd) || 0), 0);
    const tokens = runs.reduce((sum, run) => sum + (
      Number(run.tokens) || ((Number(run.usage?.inputTokens) || 0)
        + (Number(run.usage?.outputTokens) || 0)
        + (Number(run.usage?.cacheReadTokens) || 0))
    ), 0);
    totalCostUsd += costUsd;
    stats.push({
      task,
      runs,
      successful,
      costUsd,
      tokens,
      successRate: runs.length > 0 ? successful.length / runs.length : 0,
    });
  }
  const eligible = stats.filter((row) => (
    row.runs.length >= Math.max(1, Number(minRuns) || 5)
    && row.successRate >= Math.min(1, Math.max(0, Number(minSuccessRate)))
    && row.costUsd > 0
    && row.costUsd >= Math.max(0, Number(minCostUsd) || 0)
    && (totalCostUsd <= 0 || (row.costUsd / totalCostUsd) >= Math.max(0, Number(costShareThreshold) || 0))
  ));
  eligible.sort((a, b) => b.costUsd - a.costUsd || b.runs.length - a.runs.length);
  const limit = Math.max(1, Math.min(50, Number(topN) || 5));
  const recommendations = eligible.slice(0, limit).map((row) => {
    const task = row.task;
    const monthlyCostUsd = row.costUsd * (30 / windowDays);
    const usageTotals = usageTotalsFromRuns(row.runs);
    const usagePerRun = {
      inputTokens: usageTotals.inputTokens / row.runs.length,
      outputTokens: usageTotals.outputTokens / row.runs.length,
      cacheReadTokens: usageTotals.cacheReadTokens / row.runs.length,
    };
    const runsPerMonth = row.runs.length * (30 / windowDays);
    const currentModel = String(task.model || '');
    const currentProvider = String(task.provider || '');
    const candidates = models
      .filter((model) => {
        if (!model || !model.model) return false;
        return !(String(model.model) === currentModel && (!currentProvider || String(model.provider) === currentProvider));
      })
      .map((model) => {
        const projectedPerRun = model.pricing ? projectedCandidateCost(model.pricing, usagePerRun) : null;
        const projectedMonthlyCostUsd = projectedPerRun === null ? null : Number((projectedPerRun * runsPerMonth).toFixed(6));
        const projectedMonthlySavingsUsd = projectedMonthlyCostUsd === null
          ? null
          : Number((monthlyCostUsd - projectedMonthlyCostUsd).toFixed(6));
        const projectedSavingsPct = projectedMonthlyCostUsd === null || monthlyCostUsd <= 0
          ? null
          : Number((((monthlyCostUsd - projectedMonthlyCostUsd) / monthlyCostUsd) * 100).toFixed(2));
        return {
          provider: String(model.provider || ''),
          model: String(model.model),
          name: String(model.name || model.model),
          projectedMonthlyCostUsd,
          projectedMonthlySavingsUsd,
          projectedSavingsPct,
          needsBenchmark: projectedMonthlySavingsUsd === null,
        };
      })
      .sort((a, b) => {
        const av = a.projectedMonthlySavingsUsd;
        const bv = b.projectedMonthlySavingsUsd;
        if (av === null && bv === null) return a.name.localeCompare(b.name);
        if (av === null) return 1;
        if (bv === null) return -1;
        return bv - av;
      })
      .slice(0, 8);
    return {
      taskId: task.id,
      title: task.title || task.id,
      type: normalizeTaskType(task.type),
      currentModel,
      currentProvider,
      runs: row.runs.length,
      successfulRuns: row.successful.length,
      successRatePct: Number((row.successRate * 100).toFixed(1)),
      tokens: row.tokens,
      costUsd: Number(row.costUsd.toFixed(4)),
      monthlyCostUsd: Number(monthlyCostUsd.toFixed(4)),
      sharePct: totalCostUsd > 0 ? Number(((row.costUsd / totalCostUsd) * 100).toFixed(1)) : 0,
      runsPerMonth: Number(runsPerMonth.toFixed(1)),
      candidates,
    };
  });
  return {
    periodDays: windowDays,
    totalCostUsd: Number(totalCostUsd.toFixed(4)),
    recommendations,
  };
}

export function parseBenchmarkBody(rawBody) {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new BenchmarkError('Request body must be a JSON object');
  }
  const candidateModel = String(rawBody.candidateModel || '').trim();
  if (!candidateModel) throw new BenchmarkError('candidateModel is required');
  if (candidateModel.length > 200) throw new BenchmarkError('candidateModel is too long', 400);
  const candidateProvider = String(rawBody.candidateProvider || '').trim();
  if (candidateProvider.length > 200) throw new BenchmarkError('candidateProvider is too long', 400);
  let sampleCount = BENCHMARK_DEFAULT_SAMPLES;
  if (rawBody.sampleCount !== undefined) {
    const n = Number(rawBody.sampleCount);
    if (!Number.isInteger(n) || n < 1 || n > BENCHMARK_MAX_SAMPLES) {
      throw new BenchmarkError(`sampleCount must be an integer between 1 and ${BENCHMARK_MAX_SAMPLES}`, 400, 'benchmark-sample-limit');
    }
    sampleCount = n;
  }
  return {
    candidateModel,
    candidateProvider,
    sampleCount,
    evaluateEquivalence: rawBody.evaluateEquivalence === true,
  };
}

export function parseEquivalenceVerdict(text) {
  const parsed = parseJsonAnswer(text);
  if (!parsed) return null;
  const score = Number(parsed.score);
  if (!Number.isFinite(score)) return null;
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    comment: String(parsed.comment || '').slice(0, 300),
  };
}

export async function assessEquivalence({ ctx, task, originalOutput, candidateOutput, timeoutMs = 20000 }) {
  if (!ctx) return null;
  const target = resolveAskTarget(ctx, task || {}, '');
  try {
    const result = await askModel(ctx, {
      ...target,
      system: 'Compare two outputs produced by the same scheduled task. Answer with JSON only: {"score": 0-100, "comment": "short reason"}.',
      prompt: `Original output:\n${String(originalOutput || '').slice(0, 2000)}\n\nCandidate output:\n${String(candidateOutput || '').slice(0, 2000)}`,
      maxTokens: 120,
      timeoutMs,
    });
    if (!result || !result.ok) return null;
    return parseEquivalenceVerdict(result.text);
  } catch (err) {
    logger.debug?.('[dsh-cron] benchmark equivalence check failed:', err);
    return null;
  }
}

function promptForRun(task, run) {
  if (run && run.inputSnapshot && typeof run.inputSnapshot.renderedPrompt === 'string' && run.inputSnapshot.renderedPrompt.trim()) {
    return run.inputSnapshot.renderedPrompt;
  }
  return String((task && task.prompt) || '');
}

/**
 * Run a candidate model over up to three recent successful inputs in the
 * isolated replay sandbox. Read-only: no history/state/notification/downstream
 * mutations; task and global budgets are checked and benchmark cost counts
 * toward them while samples run.
 */
export async function runModelBenchmark({ store, scheduler, task, body, ctx = null }) {
  if (!task) throw new BenchmarkError('Task not found', 404, 'benchmark-task-not-found');
  const type = normalizeTaskType(task.type);
  if (!REASONING_EFFORT_TASK_TYPES.includes(type)) {
    throw new BenchmarkError('Task type does not use an agent model', 400, 'benchmark-task-type');
  }
  const parsed = parseBenchmarkBody(body);
  const history = typeof store?.getHistory === 'function' ? (store.getHistory(task.id, 200) || []) : [];
  const successfulRuns = history.filter((run) => run && run.status === 'success');
  if (successfulRuns.length === 0) {
    throw new BenchmarkError('No successful runs are available for benchmark', 400, 'benchmark-no-runs');
  }
  const settings = typeof store?.getSettings === 'function' ? store.getSettings() : {};
  const availableModels = await listAvailableModels(ctx);
  let candidateProvider = parsed.candidateProvider;
  if (!candidateProvider) {
    const hit = availableModels.find((m) => m.model === parsed.candidateModel && (!task.provider || m.provider === task.provider))
      || availableModels.find((m) => m.model === parsed.candidateModel);
    candidateProvider = hit ? hit.provider : String(task.provider || '');
  }
  const now = Date.now();
  const last30 = history.filter((run) => run && Number(run.at || run.startedAt || 0) >= now - 30 * 86400000).length;
  const runsPerMonth = Math.max(1, last30 || history.length || successfulRuns.length);
  const samplesToRun = successfulRuns.slice(0, parsed.sampleCount);
  const initialBudget = checkTaskBudgetLimits(task, history);
  if (initialBudget.exceeded) {
    throw new BenchmarkError(`Burn Guard blocked benchmark: ${initialBudget.reason}`, 429, 'benchmark-budget-blocked');
  }
  const initialGlobal = globalBudgetManager.checkBudget(store, task, settings);
  if (initialGlobal.exceeded) {
    throw new BenchmarkError(`Global budget blocked benchmark: ${initialGlobal.reason}`, 429, 'benchmark-budget-blocked');
  }
  const samples = [];
  let spentCostUsd = 0;
  let spentTokens = 0;
  for (const run of samplesToRun) {
    const augmentedTask = {
      ...task,
      totalCostUsd: (Number(task.totalCostUsd) || 0) + spentCostUsd,
      totalTokens: (Number(task.totalTokens) || 0) + spentTokens,
      costLedger: [
        ...(Array.isArray(task.costLedger) ? task.costLedger : []),
        { at: now, costUsd: spentCostUsd, tokens: spentTokens },
      ],
    };
    const cumulativeBudget = checkTaskBudgetLimits(augmentedTask, history);
    if (cumulativeBudget.exceeded) {
      throw new BenchmarkError(`Burn Guard blocked benchmark: ${cumulativeBudget.reason}`, 429, 'benchmark-budget-blocked');
    }
    const hold = globalBudgetManager.reserve(task, spentCostUsd + 0.05);
    try {
      const prompt = promptForRun(task, run);
      const result = await runReplaySandbox({
        store,
        scheduler,
        task: { ...task, permissionPreset: 'read-only' },
        run,
        overrides: {
          prompt,
          model: parsed.candidateModel,
          ...(candidateProvider ? { provider: candidateProvider } : {}),
        },
        ctx,
      });
      const originalUsage = (run && run.usage) || { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
      const candidateUsage = result.usage || { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
      const originalCostUsd = Number(run && run.costUsd) || 0;
      const candidateCostUsd = Number(result.costUsd) || 0;
      const savingsUsd = Number((originalCostUsd - candidateCostUsd).toFixed(6));
      const savingsPct = originalCostUsd > 0
        ? Number(((savingsUsd / originalCostUsd) * 100).toFixed(2))
        : (candidateCostUsd === 0 ? 0 : null);
      const monthlySavingsUsd = Number((savingsUsd * runsPerMonth).toFixed(4));
      let equivalence = null;
      if (parsed.evaluateEquivalence) {
        equivalence = await assessEquivalence({
          ctx,
          task,
          originalOutput: run.output || '',
          candidateOutput: result.output || result.error || '',
        });
      }
      samples.push({
        runId: run.id || null,
        at: run.at || null,
        original: {
          output: String(run.output || '').slice(0, 4000),
          costUsd: originalCostUsd,
          durationMs: Number(run.durationMs) || 0,
          model: String(run.model || task.model || ''),
          usage: originalUsage,
        },
        candidate: {
          output: String(result.output || '').slice(0, 4000),
          error: result.error || null,
          status: result.status || 'success',
          exitCode: result.exitCode,
          costUsd: candidateCostUsd,
          durationMs: Number(result.durationMs) || 0,
          model: result.model || parsed.candidateModel,
          usage: candidateUsage,
        },
        savingsUsd,
        savingsPct,
        monthlySavingsUsd,
        equivalence,
      });
      spentCostUsd += candidateCostUsd;
      spentTokens += (Number(candidateUsage.inputTokens) || 0)
        + (Number(candidateUsage.outputTokens) || 0)
        + (Number(candidateUsage.cacheReadTokens) || 0);
    } finally {
      globalBudgetManager.settle(hold);
    }
  }
  const originalTotal = samples.reduce((sum, s) => sum + s.original.costUsd, 0);
  const candidateTotal = samples.reduce((sum, s) => sum + s.candidate.costUsd, 0);
  const savingsTotal = originalTotal - candidateTotal;
  const savingsPct = originalTotal > 0
    ? Number(((savingsTotal / originalTotal) * 100).toFixed(2))
    : (candidateTotal === 0 ? 0 : null);
  const avgSavingsPerRun = samples.length > 0 ? savingsTotal / samples.length : 0;
  return {
    taskId: task.id,
    taskTitle: task.title || task.id,
    currentModel: String(task.model || ''),
    currentProvider: String(task.provider || ''),
    candidateModel: parsed.candidateModel,
    candidateProvider,
    sampleCount: samples.length,
    runsPerMonth,
    samples,
    aggregate: {
      originalCostUsd: Number(originalTotal.toFixed(6)),
      candidateCostUsd: Number(candidateTotal.toFixed(6)),
      savingsUsd: Number(savingsTotal.toFixed(6)),
      savingsPct,
      monthlySavingsUsd: Number((avgSavingsPerRun * runsPerMonth).toFixed(4)),
      equivalence: samples.length > 0 ? samples.map((s) => s.equivalence).filter(Boolean) : [],
    },
  };
}

export { ReplayError };
