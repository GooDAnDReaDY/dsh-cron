/**
 * Replay / time-travel sandbox (issue #535).
 *
 * Executes one task step with a stored (or edited) input snapshot and optional
 * prompt/model overrides, while simulating and blocking cron side effects:
 * no notifications, no downstream tasks, no store/history/state mutations and
 * no schedule changes. Budget guards still apply.
 */
import { resolveTaskForExecution } from './prompt-interpolation.js';
import {
  buildInputSnapshot,
  normalizeReplaySnapshot,
  snapshotToRunOptions,
  INPUT_SNAPSHOT_MAX_BYTES,
} from './input-snapshot.js';
import { resolveBranchTargets } from './branching.js';
import { parseChainTargets, sanitizeDependsOn } from './dag.js';
import { resolveChannels, shouldSendToChannel, isFailed } from './channels.js';
import { EXTERNAL_RUNTIMES, normalizeTaskType } from './runtimes.js';
import { checkTaskBudgetLimits } from './burn-guard.js';
import { globalBudgetManager } from './global-budgets.js';
import { logger } from './logger.js';

export const REPLAY_MAX_PROMPT_CHARS = 100000;
export const REPLAY_TIMEOUT_CAP_MS = 60 * 1000;

export class ReplayError extends Error {
  constructor(message, statusCode = 400, code = 'replay-invalid') {
    super(message);
    this.name = 'ReplayError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function validateOverrides(overrides = {}) {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new ReplayError('overrides must be a JSON object');
  }
  for (const field of ['prompt', 'script']) {
    if (overrides[field] !== undefined) {
      if (typeof overrides[field] !== 'string') throw new ReplayError(`overrides.${field} must be a string`);
      if (overrides[field].length > REPLAY_MAX_PROMPT_CHARS) {
        throw new ReplayError(`overrides.${field} exceeds ${REPLAY_MAX_PROMPT_CHARS} characters`, 413);
      }
    }
  }
  for (const field of ['model', 'provider']) {
    if (overrides[field] !== undefined) {
      if (typeof overrides[field] !== 'string') throw new ReplayError(`overrides.${field} must be a string`);
      if (overrides[field].length > 200) throw new ReplayError(`overrides.${field} is too long`);
    }
  }
}

function buildSnapshotForRun(store, task, run, overrides) {
  if (overrides.inputSnapshot !== undefined) {
    const parsed = normalizeReplaySnapshot(overrides.inputSnapshot);
    if (!parsed.ok) throw new ReplayError(parsed.error || 'Invalid inputSnapshot');
    if (!parsed.snapshot) throw new ReplayError('inputSnapshot must be a JSON object');
    return parsed.snapshot;
  }
  if (run && run.inputSnapshot && typeof run.inputSnapshot === 'object' && !Array.isArray(run.inputSnapshot)
    && Buffer.byteLength(JSON.stringify(run.inputSnapshot), 'utf8') <= INPUT_SNAPSHOT_MAX_BYTES * 4) {
    const parsed = normalizeReplaySnapshot(run.inputSnapshot);
    if (parsed.ok && parsed.snapshot) return parsed.snapshot;
  }
  let state = {};
  try {
    if (store && typeof store.getTaskState === 'function') state = store.getTaskState(task.id) || {};
  } catch (err) {
    logger.debug?.(`[dsh-cron] replay could not load task state: ${err.message}`);
  }
  return buildInputSnapshot(task, { state, trigger: (run && run.inputSnapshot && run.inputSnapshot.triggerType) || 'manual' });
}

function simulateSideEffects(store, task, outcome, runInfo, settings) {
  const notifications = resolveChannels(task, settings || {})
    .filter((channelId) => shouldSendToChannel(channelId, task, runInfo, settings || {}));
  const branchResult = resolveBranchTargets(task, outcome, runInfo);
  const chained = branchResult
    ? branchResult.targets
    : parseChainTargets(outcome.status === 'success' ? task.onSuccess : (isFailed(outcome.status) ? task.onFailure : null));
  const downstreamTasks = [];
  const seen = new Set();
  const addDownstream = (taskId, via) => {
    const id = String(taskId || '').trim();
    if (!id || id === task.id || seen.has(id)) return;
    seen.add(id);
    const target = store && typeof store.get === 'function' ? store.get(id) : null;
    downstreamTasks.push({ taskId: id, title: target ? (target.title || id) : '', via });
  };
  for (const targetId of chained) addDownstream(targetId, branchResult && branchResult.decision ? 'branch' : 'chain');
  if (store && typeof store.list === 'function') {
    for (const candidate of store.list({ status: 'all' }) || []) {
      if (!candidate || candidate.id === task.id) continue;
      if (sanitizeDependsOn(candidate.dependsOn).includes(task.id)) addDownstream(candidate.id, 'dependsOn');
    }
  }
  return {
    notifications,
    downstreamTasks,
    branchDecision: branchResult && branchResult.decision ? branchResult.decision : null,
  };
}

export async function runReplaySandbox({ store, scheduler, task, run, overrides = {}, ctx = null }) {
  if (!task) throw new ReplayError('Task not found', 404, 'replay-task-not-found');
  if (!run) throw new ReplayError('Run not found', 404, 'replay-run-not-found');
  validateOverrides(overrides);
  if (!scheduler || typeof scheduler.executeFn !== 'function') {
    throw new ReplayError('Task execution is unavailable', 503, 'replay-unavailable');
  }
  const snapshot = buildSnapshotForRun(store, task, run, overrides);
  const settings = typeof store?.getSettings === 'function' ? store.getSettings() : {};
  const runs = typeof store?.getHistory === 'function' ? store.getHistory(task.id, 1000) : [];
  const taskBudget = checkTaskBudgetLimits(task, runs);
  if (taskBudget.exceeded) {
    throw new ReplayError(`Burn Guard blocked replay: ${taskBudget.reason}`, 429, 'replay-budget-blocked');
  }
  const globalBudget = globalBudgetManager.checkBudget(store, task, settings);
  if (globalBudget.exceeded) {
    throw new ReplayError(`Global budget blocked replay: ${globalBudget.reason}`, 429, 'replay-budget-blocked');
  }

  const replayTask = {
    ...task,
    targetSessionId: '',
    targetSessionReset: 'never',
    worktree: false,
    keepWorktree: false,
  };
  if (typeof overrides.prompt === 'string') replayTask.prompt = overrides.prompt;
  if (typeof overrides.script === 'string') {
    replayTask.script = overrides.script;
    if (normalizeTaskType(replayTask.type) !== 'llm' && typeof overrides.prompt !== 'string') {
      replayTask.prompt = overrides.script;
    }
  }
  if (typeof overrides.model === 'string' && overrides.model.trim()) replayTask.model = overrides.model.trim();
  if (typeof overrides.provider === 'string' && overrides.provider.trim()) replayTask.provider = overrides.provider.trim();

  const triggerOptions = snapshotToRunOptions(snapshot);
  const runOptions = {
    ...triggerOptions,
    state: snapshot.stateSnapshot || {},
    trigger: 'replay',
    runId: `replay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
  };
  let executableTask;
  try {
    executableTask = resolveTaskForExecution(replayTask, runOptions);
  } catch (err) {
    throw new ReplayError(`Could not render task input: ${err.message}`, 400, 'replay-render-failed');
  }
  const renderedPrompt = String(
    executableTask.prompt || executableTask.script || executableTask.command || executableTask.url || '',
  );
  const runtimeType = normalizeTaskType(replayTask.type);
  const executesCode = EXTERNAL_RUNTIMES.includes(runtimeType);
  const timeoutMs = Math.max(1000, Math.min(
    (Number(task.timeoutSeconds) > 0 ? Number(task.timeoutSeconds) : 1800) * 1000,
    REPLAY_TIMEOUT_CAP_MS,
  ));
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Sandbox replay timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  const reservationId = globalBudgetManager.reserve(task);
  let status = 'success';
  let output = '';
  let error = null;
  let usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let costUsd = 0;
  let exitCode = 0;
  try {
    const result = await scheduler.executeFn(executableTask, {
      ...runOptions,
      signal: controller.signal,
      dryRun: true,
      replay: true,
    });
    if (result && typeof result === 'object') {
      output = String(result.output || '');
      usage = result.usage || usage;
      costUsd = Number(result.costUsd) || 0;
      if (result.exitCode !== undefined && Number.isFinite(Number(result.exitCode))) exitCode = Number(result.exitCode);
      if (result.error) {
        error = String(result.error);
        status = 'error';
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    } else {
      output = String(result || '');
    }
  } catch (err) {
    error = (err && err.message) || String(err);
    if (/timed out|timeout|aborted/i.test(error)) {
      status = 'timeout';
      exitCode = 124;
    } else {
      status = 'error';
      exitCode = 1;
    }
  } finally {
    clearTimeout(timer);
    globalBudgetManager.settle(reservationId);
  }
  const durationMs = Math.max(0, Date.now() - started);
  const outcome = { status, output, error, exitCode, durationMs, usage, costUsd };
  const runInfo = {
    ...outcome,
    model: replayTask.model || '',
    at: started,
  };
  const simulated = simulateSideEffects(store, task, outcome, runInfo, settings);
  return {
    taskId: task.id,
    runId: run.id || null,
    taskType: runtimeType,
    executesCode,
    timeoutMs,
    renderedPrompt,
    output,
    error,
    exitCode,
    durationMs,
    usage,
    costUsd,
    model: replayTask.model || '',
    status,
    inputSnapshot: snapshot,
    branchDecision: simulated.branchDecision,
    simulatedSideEffects: {
      blocked: true,
      notifications: simulated.notifications,
      downstreamTasks: simulated.downstreamTasks,
    },
  };
}
