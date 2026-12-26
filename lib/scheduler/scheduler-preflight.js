import { isCloudMetadataHost, fetchGuarded } from '../runtimes/runtimes.js';
import { collectDigestMetrics, formatDigestReport } from '../digest.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeSwarmTask } from '../swarm.js';
import { logger } from '../logger.js';
import { resolveTaskForExecution } from '../prompt-interpolation.js';
import { runShellCommand } from '../shell-command.js';
import { extractStateUpdateFromOutput, taskStateScope } from '../store/task-state.js';
import { EXTERNAL_RUNTIMES, normalizeTaskType } from '../runtimes.js';

function loadTaskState(store, taskId) {
  if (!store || !taskId) return {};
  try {
    if (typeof store.getTaskState === 'function') return store.getTaskState(taskId);
    if (store.taskState && typeof store.taskState.getState === 'function') {
      return store.taskState.getState(taskStateScope(taskId));
    }
  } catch (err) {
    logger.warn(`[dsh-cron] could not read task state for ${taskId}: ${err.message}`);
  }
  return {};
}

function parseHandoffState(filePath, initialSerialized) {
  if (!filePath) return null;
  try {
    const linkStat = fs.lstatSync(filePath);
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size > 70 * 1024) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 70 * 1024) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (JSON.stringify(parsed) === initialSerialized) return null;
    return parsed;
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      logger.warn(`[dsh-cron] ignored task state file ${filePath}: ${err.message}`);
    }
    return null;
  }
}

function applyTaskStateUpdates(store, taskId, output, { handoffFile, initialState } = {}) {
  if (!store || !taskId) return output;
  if (typeof store.get === 'function' && !store.get(taskId)) return output;
  const canReplace = typeof store.setTaskState === 'function' || (store.taskState && typeof store.taskState.setState === 'function');
  if (!canReplace) return output;
  const extracted = extractStateUpdateFromOutput(output);
  const updates = extracted.updates.slice();
  if (handoffFile) {
    const fromFile = parseHandoffState(handoffFile, JSON.stringify(initialState || {}));
    if (fromFile) updates.push({ op: 'replace', state: fromFile });
  }
  let cleanedOutput = extracted.output;
  for (const update of updates) {
    try {
      if (update.op === 'merge') {
        if (store.taskState && typeof store.taskState.updateState === 'function') {
          store.taskState.updateState(taskStateScope(taskId), update.state, { merge: true });
        } else {
          const current = typeof store.getTaskState === 'function' ? store.getTaskState(taskId) : {};
          store.setTaskState(taskId, { ...current, ...update.state });
        }
      } else if (typeof store.setTaskState === 'function') {
        store.setTaskState(taskId, update.state);
      } else {
        store.taskState.setState(taskStateScope(taskId), update.state);
      }
    } catch (err) {
      logger.warn(`[dsh-cron] rejected task state update for ${taskId}: ${err.message}`);
    }
  }
  return cleanedOutput;
}

/** Task types that talk to a model and can therefore use a fallback model. */
export const AGENT_TASK_TYPES = ['llm', 'skill', 'workflow', 'swarm'];

/** Sum two usage records, so a fallback attempt is not lost in accounting. */
export function addUsage(a, b) {
  return {
    inputTokens: (a?.inputTokens || 0) + (b?.inputTokens || 0),
    outputTokens: (a?.outputTokens || 0) + (b?.outputTokens || 0),
    cacheReadTokens: (a?.cacheReadTokens || 0) + (b?.cacheReadTokens || 0),
  };
}

/**
 * Execute pre-flight check gate before running task body.
 */
export async function executePreflight(task) {
  const type = String(task.preflightType || 'none').trim().toLowerCase();
  const target = String(task.preflightTarget || '').trim();
  if (!type || type === 'none') {
    return { ok: true };
  }

  const KNOWN_PREFLIGHT_TYPES = ['http', 'command', 'shell', 'disk'];
  if (!KNOWN_PREFLIGHT_TYPES.includes(type)) {
    return { ok: false, reason: `Unknown preflight type "${type}"` };
  }

  if (!target) {
    return { ok: false, reason: `Preflight target is required for type "${type}"` };
  }

  if (type === 'http') {
    let timeout;
    try {
      try {
        const u = new URL(target);
        const host = u.hostname.toLowerCase();
        if (isCloudMetadataHost(host)) {
          return { ok: false, reason: `HTTP check to cloud metadata endpoint "${host}" is restricted` };
        }
      } catch (_e) {
        void _e;
      }
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetchGuarded(target, { signal: controller.signal });
      if (res.ok) return { ok: true };
      return { ok: false, reason: `HTTP check returned status ${res.status}` };
    } catch (err) {
      return { ok: false, reason: `HTTP check failed: ${err.message}` };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  if (type === 'command' || type === 'shell') {
    const cmdResult = await runShellCommand(target, { timeoutMs: 5000 });
    if (cmdResult.ok) return { ok: true };
    const detail = (cmdResult.stderr || cmdResult.stdout || (cmdResult.error && cmdResult.error.message) || '').trim().slice(0, 150);
    return { ok: false, reason: `Preflight command failed (code ${cmdResult.code ?? 1}): ${detail}` };
  }

  if (type === 'disk') {
    let diskPath = task.cwd || process.cwd();
    let requirement = target;

    // Check for "path:requirement", taking care not to split Windows drive letters (e.g. C:\:10%)
    const lastColon = target.lastIndexOf(':');
    if (lastColon > 0) {
      const candidatePath = target.slice(0, lastColon).trim();
      const candidateReq = target.slice(lastColon + 1).trim();
      if (candidateReq) {
        diskPath = candidatePath;
        requirement = candidateReq;
      }
    }

    const isPercent = requirement.endsWith('%');
    const numericVal = parseFloat(requirement);
    if (isNaN(numericVal) || numericVal <= 0) {
      return { ok: false, reason: `Invalid preflight disk target requirement: "${requirement}"` };
    }

    try {
      if (typeof fs.statfsSync !== 'function') {
        return { ok: false, reason: 'statfsSync is not available on this platform' };
      }
      const stats = fs.statfsSync(diskPath);
      if (isPercent) {
        const freePercent = stats.blocks > 0 ? (stats.bavail / stats.blocks) * 100 : 0;
        if (freePercent < numericVal) {
          return { ok: false, reason: `Free disk space on "${diskPath}" (${freePercent.toFixed(1)}%) is below required ${numericVal}%` };
        }
      } else {
        const freeMb = Math.round((stats.bavail * stats.bsize) / (1024 * 1024));
        if (freeMb < numericVal) {
          return { ok: false, reason: `Free disk space on "${diskPath}" (${freeMb} MB) is below required ${numericVal} MB` };
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: `Preflight disk check failed: filesystem "${diskPath}" not accessible (${err.message})` };
    }
  }

  return { ok: false, reason: `Unsupported preflight type "${type}"` };
}

/** Only agent-mediated types use a model, and only a failed run falls back. */
export function shouldUseFallback(task, outcome) {
  if (!task || !task.fallbackModel) return false;
  if (!AGENT_TASK_TYPES.includes(task.type || 'llm')) return false;
  return outcome.status === 'error' || outcome.status === 'timeout';
}

/** Run the task body once and normalise whatever the executor returned. */
export async function executeOnce(scheduler, task, signal, options = {}) {
  const result = {
    status: 'success',
    output: '',
    error: null,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    costUsd: 0,
    sessionId: null,
    model: task.model || '',
    fallback: false,
  };
    if (task.type === 'digest') {
    try {
      const windowHours = Number(task.digestHours || task.windowHours) || 24;
      const metrics = collectDigestMetrics(scheduler.store, { windowMs: windowHours * 3600000 });
      const report = formatDigestReport(metrics);
      result.output = report;
      result.status = 'success';
      return result;
    } catch (err) {
      result.error = err.message || String(err);
      result.status = 'error';
      return result;
    }
  }
  if (task.type === 'swarm') {
    try {
      const swarmRes = await executeSwarmTask(task, {
        executeFn: (subtask) => scheduler.executeFn(subtask, { signal, ...options }),
        askModel: scheduler.askModel,
        signal,
        logger,
      });
      result.output = swarmRes.output || '';
      result.status = swarmRes.status;
      result.subtaskRuns = swarmRes.subtaskRuns || [];
      result.swarmStats = swarmRes.stats;
      return result;
    } catch (err) {
      result.error = err.message || String(err);
      result.status = 'error';
      return result;
    }
  }
  if (typeof scheduler.executeFn !== 'function') return result;
  const taskState = loadTaskState(scheduler && scheduler.store, task.id);
  const runOptions = { ...options, state: taskState };
  let handoffDir = null;
  let handoffFile = null;
  const runtimeType = normalizeTaskType(task.type);
  if (!options.dryRun && ['script', 'node', 'python'].includes(runtimeType)) {
    try {
      handoffDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cron-state-'));
      handoffFile = path.join(handoffDir, 'state.json');
      fs.writeFileSync(handoffFile, JSON.stringify(taskState), { encoding: 'utf8', mode: 0o600 });
      runOptions.stateFilePath = handoffFile;
    } catch (handoffErr) {
      logger.warn(`[dsh-cron] could not prepare task state handoff file: ${handoffErr.message}`);
      handoffDir = null;
      handoffFile = null;
    }
  }
  const executableTask = resolveTaskForExecution(task, runOptions);
  try {
    const res = await scheduler.executeFn(executableTask, { signal, ...runOptions });
    if (typeof res === 'object' && res !== null) {
      result.output = res.output || '';
      result.usage = res.usage || result.usage;
      result.costUsd = res.costUsd || 0;
      result.sessionId = res.sessionId || null;
      if (res.model) result.model = res.model;
    } else {
      result.output = String(res || '');
    }
    if (!options.dryRun && EXTERNAL_RUNTIMES.includes(runtimeType)) {
      result.output = applyTaskStateUpdates(scheduler.store, task.id, result.output, {
        handoffFile,
        initialState: taskState,
      });
    }
  } catch (err) {
    result.error = err.message || String(err);
    const timedOut = result.error.toLowerCase().includes('timed out') || result.error.toLowerCase().includes('timeout');
    result.status = timedOut ? 'timeout' : 'error';
    if (err.usage) result.usage = err.usage;
    if (typeof err.costUsd === 'number') result.costUsd = err.costUsd;
    if (err.sessionId) result.sessionId = err.sessionId;
  } finally {
    if (handoffDir) {
      try {
        fs.rmSync(handoffDir, { recursive: true, force: true });
      } catch (cleanupErr) {
        logger.debug?.(`[dsh-cron] state handoff cleanup notice: ${cleanupErr.message}`);
      }
    }
  }
  return result;
}

/**
 * Run the task, retrying once on the configured fallback model when the primary attempt failed (#45).
 */
export async function executeWithFallback(scheduler, task, signal, options = {}) {
  const primary = await scheduler.executeOnce(task, signal, options);
  if (!scheduler.shouldUseFallback(task, primary)) return primary;

  const fallbackTask = {
    ...task,
    provider: task.fallbackProvider || task.provider,
    model: task.fallbackModel,
  };
  logger.info(`[dsh-cron] task "${task.title}" failed on ${task.model || 'the default model'}, retrying once on ${task.fallbackModel}`);
  const secondary = await scheduler.executeOnce(fallbackTask, signal, options);
  return {
    ...secondary,
    fallback: true,
    usage: addUsage(primary.usage, secondary.usage),
    costUsd: Number((primary.costUsd + secondary.costUsd).toFixed(6)),
    primaryModel: task.model || '',
  };
}

