import { isInsideWorkWindow, getNextWindowStart } from '../work-windows.js';
import { evaluateAdaptiveRun, calculateNextAdaptiveState } from '../adaptive.js';
import { globalBudgetManager } from '../global-budgets.js';
import { logger } from '../logger.js';
import { checkAndApplyBurnGuard, checkTaskBudgetLimits } from '../burn-guard.js';
import { resolveTaskForExecution } from '../prompt-interpolation.js';
import { buildInputSnapshot } from '../input-snapshot.js';
import { computeTaskInputHash } from '../input-hash.js';
import { evaluateCostGate } from '../cost-predict.js';
import { JOURNAL_STATES } from '../store/durable-journal.js';
import { approvalManager } from '../approval.js';
import { resolveTargetSessionId } from '../runtimes/runner-session.js';

// Mirrors the one-shot clamp in scheduler.js (kept local to avoid an import
// cycle: scheduler.js already imports this module).
const MAX_TIMEOUT_MS = 2147483647; // 2^31 - 1 ms (~24.85 days)
const MAX_RETRIES_CAP = 20;
import {
  AGENT_TASK_TYPES,
  addUsage,
  executePreflight,
  shouldUseFallback,
  executeOnce,
  executeWithFallback,
} from './scheduler-preflight.js';
import {
  inspectFailureRun,
  applySilentRuleToRun,
  applyModelAssists,
  deliverNotifications,
} from './scheduler-assists.js';
import { handleCompleteRun } from './scheduler-completion.js';

/**
 * Remove the in-flight marker persisted for a session-targeting run, but only
 * when it belongs to the given run id (a superseded run must not clear a newer
 * marker). Flushes when a marker was present so a crash cannot resurrect it.
 */
function clearInterruptedRunMarker(scheduler, taskId, runId) {
  try {
    const live = scheduler && scheduler.store && typeof scheduler.store.get === 'function'
      ? scheduler.store.get(taskId)
      : null;
    if (!live || !live.interruptedRun) return false;
    if (runId && live.interruptedRun.runId && live.interruptedRun.runId !== runId) return false;
    delete live.interruptedRun;
    if (typeof scheduler.store.set === 'function') scheduler.store.set(live);
    if (typeof scheduler.store.flushSync === 'function') scheduler.store.flushSync();
    return true;
  } catch (err) {
    logger.warn('[dsh-cron] could not clear interrupted-run marker:', (err && err.message) || err);
    return false;
  }
}

export {
  AGENT_TASK_TYPES,
  addUsage,
  executePreflight,
  shouldUseFallback,
  executeOnce,
  executeWithFallback,
  inspectFailureRun,
  applySilentRuleToRun,
  applyModelAssists,
  deliverNotifications,
  handleCompleteRun,
};

/**
 * Begin a task run with concurrency and overlap policy checks.
 */
export function beginRun(scheduler, task, taskId, options = {}) {
  if (scheduler.isStopped) return null;
  if (!scheduler.running.has(taskId) && scheduler.maxConcurrent > 0 && scheduler.running.size >= scheduler.maxConcurrent) {
    if (task.overlapPolicy === 'queue') {
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) queued by concurrency limit (${scheduler.maxConcurrent})`);
      scheduler.queue.push({
        taskId,
        options: { ...options },
        priority: task.priority !== undefined ? task.priority : 5,
        queuedAt: Date.now(),
      });
      scheduler.queue.sort((a, b) => (a.priority - b.priority) || (a.queuedAt - b.queuedAt));
      return null;
    }
    logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) skipped: concurrency limit (${scheduler.maxConcurrent})`);
    scheduler.recordSkipped(taskId, `Skipped: concurrency limit reached (${scheduler.maxConcurrent} parallel runs)`);
    return null;
  }

  const group = task.concurrencyGroup && task.concurrencyGroup !== 'default' ? String(task.concurrencyGroup).trim() : null;
  const groupLimit = scheduler.getGroupLimit ? scheduler.getGroupLimit(group) : (group ? 1 : 0);
  if (group && groupLimit > 0 && !scheduler.running.has(taskId)) {
    const runningInGroup = scheduler.getRunningGroupCount ? scheduler.getRunningGroupCount(group) : 0;
    if (runningInGroup >= groupLimit) {
      if (task.overlapPolicy === 'queue') {
        logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) queued by group "${group}" limit (${groupLimit})`);
        scheduler.queue.push({
          taskId,
          options: { ...options },
          priority: task.priority !== undefined ? task.priority : 5,
          queuedAt: Date.now(),
        });
        scheduler.queue.sort((a, b) => (a.priority - b.priority) || (a.queuedAt - b.queuedAt));
        return null;
      }
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) skipped: concurrency group "${group}" limit reached (${groupLimit})`);
      scheduler.recordSkipped(taskId, `Skipped: concurrency group "${group}" limit reached (${groupLimit} parallel runs)`);
      return null;
    }
  }

  if (scheduler.scopeLocks && !scheduler.running.has(taskId)) {
    const scopeCheck = scheduler.scopeLocks.canAcquire(task, taskId);
    if (!scopeCheck.ok) {
      const conflictMsg = `Scope conflict with task "${scopeCheck.conflictTaskId}" on "${scopeCheck.conflictingScope}"`;
      if (task.overlapPolicy === 'queue') {
        logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) queued by ${conflictMsg}`);
        scheduler.queue.push({
          taskId,
          options: { ...options },
          priority: task.priority !== undefined ? task.priority : 5,
          queuedAt: Date.now(),
          waitReason: 'scope-conflict',
        });
        scheduler.queue.sort((a, b) => (a.priority - b.priority) || (a.queuedAt - b.queuedAt));
        return null;
      }
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) skipped: ${conflictMsg}`);
      scheduler.recordSkipped(taskId, `Skipped: ${conflictMsg}`);
      return null;
    }
  }

  const overlapPolicy = task.overlapPolicy || 'skip';
  const active = scheduler.running.get(taskId);
  if (active) {
    if (overlapPolicy === 'skip') {
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) is already running, skipping run (overlapPolicy: skip)`);
      scheduler.recordSkipped(taskId, 'Skipped: the previous run is still in progress (overlapPolicy: skip)');
      return null;
    }
    if (overlapPolicy === 'replace') {
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) is already running, canceling current run (overlapPolicy: replace)`);
      active.controller.abort(new Error('Aborted by overlap policy: replace'));
    }
    if (overlapPolicy === 'queue') {
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) is already running, queueing next run (overlapPolicy: queue)`);
      active.queuedRuns = active.queuedRuns || [];
      active.queuedRuns.push({ options: { ...options }, queuedAt: Date.now() });
      active.queueCount = active.queuedRuns.length;
      return null;
    }
  }

  const controller = new AbortController();
  const runId = 'run_' + Math.random().toString(36).slice(2, 9) + '_' + Date.now();
  const pendingOverlap = Array.isArray(options?.pendingOverlapQueue) ? options.pendingOverlapQueue : [];
  const currentRun = {
    id: runId,
    controller,
    startedAt: Date.now(),
    // When this run was admitted from the overlap queue, options carries the
    // original enqueue timestamp so completion can report queueWaitMs;
    // otherwise it was executed directly (audit 2026-11-29).
    queuedAt: Number(options?.queuedAt) || null,
    queuedRuns: pendingOverlap,
    queueCount: pendingOverlap.length,
    concurrencyGroup: group || 'default',
  };
  scheduler.running.set(taskId, currentRun);
  if (scheduler.scopeLocks) {
    scheduler.scopeLocks.acquire(task, taskId);
  }
  return currentRun;
}

/**
 * Run task by ID.
 */
export async function executeTask(scheduler, taskId, options = {}) {
  if (scheduler.isStopped) return null;
  const task = scheduler.store.get(taskId);
  if (!task) return null;
  // A paused task must not execute from side channels — wake triggers, chain
  // triggers, or a timer that survived the pause teardown. Explicit user
  // action ("run now", approval) passes forceRun (audit 2026-11-29).
  if (task.status !== 'active' && !options.forceRun && !options.dryRun) {
    logger.info(`[dsh-cron] task "${task.title}" (${taskId}) skipped: task is ${task.status}`);
    return null;
  }

  // Dry-run path: read-only evaluation without mutating store, history, attempts, or triggering alerts (#229)
  if (options.dryRun) {
    const runs = (scheduler.store.history && scheduler.store.history.get(taskId)) || [];
    const guard = checkTaskBudgetLimits(task, runs);
    if (guard.exceeded) {
      return {
        ok: false,
        dryRun: true,
        status: 'error',
        error: guard.reason,
        preflightBlocked: true,
      };
    }
      // Work Window & Off-Peak enforcement (#412)
  if (task.workWindow && task.workWindow.enabled && !options.dryRun && !options.ignoreWorkWindow) {
    const windowCheck = isInsideWorkWindow(task.workWindow, new Date(), task.timezone || scheduler.defaultTimezone || undefined);
    if (!windowCheck.inside) {
      const policy = task.workWindow.outsidePolicy || 'skip';
      if (policy === 'skip') {
        logger.info(`[dsh-cron] task "${task.title}" (${taskId}) skipped: outside work window (${windowCheck.reason})`);
        scheduler.recordSkipped(taskId, `Outside work window: ${windowCheck.reason}`);
        if (typeof scheduler.drainQueue === 'function') scheduler.drainQueue();
        return { ok: false, status: 'skipped', reason: 'outside_work_window' };
      } else if (policy === 'defer') {
        const nextStart = getNextWindowStart(task.workWindow, new Date(), task.timezone || scheduler.defaultTimezone || undefined);
        const delayMs = Math.max(1000, nextStart - Date.now());
        logger.info(`[dsh-cron] task "${task.title}" (${taskId}) deferred until work window opens in ${Math.round(delayMs / 1000)}s`);
        scheduler.armDeferredTimer(taskId, delayMs, options);
        return { ok: false, status: 'deferred', nextStart };
      }
    }
  }

  const preflight = await executePreflight(task);
    if (!preflight.ok) {
      return {
        ok: false,
        dryRun: true,
        status: 'skipped',
        error: `Preflight check skipped: ${preflight.reason}`,
        preflightBlocked: true,
      };
    }
    const start = Date.now();
    const outcome = await scheduler.executeWithFallback(
      task,
      AbortSignal.timeout(Math.min((task.timeoutSeconds || 1800) * 1000, 30000)),
      options
    );
    return {
      ok: outcome.status !== 'error' && outcome.status !== 'timeout',
      dryRun: true,
      status: outcome.status,
      output: outcome.output,
      error: outcome.error,
      durationMs: Date.now() - start,
      usage: outcome.usage,
      costUsd: outcome.costUsd,
      model: outcome.model || task.model || '',
    };
  }
  // 0. Idempotency Check (#317): deduplicate runs with an already completed idempotency key
  if (options.idempotencyKey && scheduler.store.durableJournal) {
    const existing = scheduler.store.durableJournal.isIdempotencyKeyExecuted(taskId, options.idempotencyKey);
    if (existing) {
      logger.info(`[dsh-cron] Idempotency key "${options.idempotencyKey}" already executed for task "${taskId}", returning cached run`);
      return {
        ok: existing.status === 'completed' || existing.status === 'success',
        idempotentReplay: true,
        runId: existing.id,
        status: existing.status,
        output: existing.output,
        costUsd: existing.costUsd,
        durationMs: existing.durationMs,
      };
    }
  }


  // 1. Approval Gate (#318): Human-in-the-loop check before executing actions requiring approval
  if (task.requireApproval && !options.approvedBy) {
    let pending = approvalManager.getPendingProposalForTask(taskId);
    if (!pending) {
      pending = approvalManager.createProposal(taskId, null, {
        actionType: 'run',
        summary: `Execution of task "${task.title}" requires human approval`,
        details: { prompt: task.prompt, type: task.type, model: task.model }
      });
    }
    logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) paused awaiting human approval (${pending.id})`);
    scheduler.recordSkipped(taskId, `Awaiting human approval: proposal ${pending.id}`);
    return { ok: false, status: 'waiting_approval', proposalId: pending.id, stoppedReason: 'Awaiting human approval' };
  }

  // 2. Global & Provider/Model Budgets (#320)
  const settings = typeof scheduler.store.getSettings === 'function' ? scheduler.store.getSettings() : {};
  const globalBudget = globalBudgetManager.checkBudget(scheduler.store, task, settings);
  if (globalBudget.exceeded) {
    logger.warn(`[dsh-cron] Global budget limit blocked task "${task.title}" (${taskId}): ${globalBudget.reason}`);
    scheduler.recordSkipped(taskId, `Budget limit reached: ${globalBudget.reason}`);
    return { ok: false, status: 'error', error: globalBudget.reason, budgetBlocked: true };
  }

  // Pre-flight Burn Guard check (#181): prevent executing task if budget already breached
  const runs = (scheduler.store.history && scheduler.store.history.get(taskId)) || [];
  const guard = checkTaskBudgetLimits(task, runs);
  if (guard.exceeded) {
    logger.warn(`[dsh-cron] Burn Guard pre-flight blocked task "${task.title}" (${taskId}): ${guard.reason}`);
    // checkAndApplyBurnGuard delivers the alert and pauses by itself, but it
    // no-ops on a non-active task: pausing first silenced the alert entirely
    // (audit 2026-11-29). It runs first; the explicit pauseTask below stays
    // as the synchronous guarantee.
    Promise.resolve(checkAndApplyBurnGuard(scheduler, taskId, { status: 'error', costUsd: 0, durationMs: 0 })).catch((err) => {
      const warnLog = (scheduler?.logger && typeof scheduler.logger.warn === 'function') ? scheduler.logger : logger;
      warnLog.warn(`[dsh-cron] Burn Guard pre-flight alert/bookkeeping failed for task "${task.title}" (${taskId}): ${err?.message || err}`);
    });
    scheduler.pauseTask(taskId, guard.reason);
    scheduler.recordSkipped(taskId, `Burn Guard pre-flight pause: ${guard.reason}`);
    return { ok: false, status: 'error', error: guard.reason, preflightBlocked: true };
  }

  // Cost-aware scheduling (growth pack): skip runs whose predicted cost would
  // exceed the task's cap. Without priced history the gate stays open.
  const costGate = evaluateCostGate(task, runs);
  if (!costGate.allow) {
    logger.info(`[dsh-cron] task "${task.title}" (${taskId}) skipped: ${costGate.reason}`);
    scheduler.recordSkipped(taskId, `Predicted cost gate: ${costGate.reason}`);
    return { ok: false, status: 'skipped', reason: 'predicted_cost', predictedUsd: costGate.predictedUsd };
  }
  if (costGate.predictedUsd !== null && costGate.predictedUsd !== undefined) {
    options.predictedCostUsd = costGate.predictedUsd;
  }

  const currentRun = scheduler.beginRun(task, taskId, options);
  if (currentRun === null) return null;
  // A fresh attempt counter is only valid once this run actually owns the slot;
  // resetting before beginRun let a skipped tick erase retries of a running one.
  if (!options.isRetry && task.attempts) {
    task.attempts = 0;
    scheduler.store.set(task);
  }
  const ownsCurrentRun = () => scheduler.running.get(taskId) === currentRun;
  const releaseOwnedRun = (drain = true) => {
    if (!ownsCurrentRun()) return false;
    if (scheduler.scopeLocks) scheduler.scopeLocks.release(task, taskId);
    scheduler.running.delete(taskId);
    if (drain && typeof scheduler.drainQueue === 'function') scheduler.drainQueue();
    return true;
  };
  const durableJournal = scheduler.store && scheduler.store.durableJournal;
  const noteRunLifecycle = (state, extra = {}) => {
    if (durableJournal && typeof durableJournal.recordLifecycle === 'function') {
      durableJournal.recordLifecycle(currentRun.id, taskId, state, extra);
    }
  };
  // Durable-run lifecycle: every state is fsynced before the run proceeds so
  // a crash leaves a recoverable QUEUED/RUNNING entry, never a silent rerun.
  noteRunLifecycle(JOURNAL_STATES.QUEUED, {
    trigger: options.trigger || 'scheduler',
    idempotencyKey: options.idempotencyKey || currentRun.idempotencyKey || null,
  });

  // Input Hash check (#408): skip execution if input files are unchanged
  const rawInputPaths = task.inputHashPaths;
  const hasInputCheck = (Array.isArray(rawInputPaths) ? rawInputPaths.length > 0 : Boolean(rawInputPaths)) || task.skipIfUnchanged;
  if (hasInputCheck && !options.dryRun && !options.forceRun) {
    const cwd = scheduler.runner?.resolveCwd ? scheduler.runner.resolveCwd(task, scheduler.ctx) : (task.cwd || process.cwd());
    const currentHash = await computeTaskInputHash(cwd, rawInputPaths && rawInputPaths.length > 0 ? rawInputPaths : ['.']);
    if (currentHash && task.lastInputHash && task.lastInputHash === currentHash) {
      logger.info(`[dsh-cron] Task "${task.title}" (${taskId}) skipped: inputs unchanged (${currentHash})`);
      noteRunLifecycle(JOURNAL_STATES.CANCELLED, { reason: 'inputs unchanged' });
      if (!ownsCurrentRun()) return { ok: false, status: 'superseded' };
      scheduler.recordSkipped(taskId, `Skipped: inputs unchanged (${currentHash})`);
      releaseOwnedRun(true);
      return {
        ok: true,
        status: 'skipped',
        skippedReason: 'inputs unchanged',
        inputHash: currentHash,
      };
    }
    options.currentInputHash = currentHash;
  }

  const preflightStart = Date.now();
    // Work Window & Off-Peak enforcement (#412)
  if (task.workWindow && task.workWindow.enabled && !options.dryRun && !options.ignoreWorkWindow) {
    const windowCheck = isInsideWorkWindow(task.workWindow, new Date(), task.timezone || scheduler.defaultTimezone || undefined);
    if (!windowCheck.inside) {
      const policy = task.workWindow.outsidePolicy || 'skip';
      if (policy === 'skip') {
        logger.info(`[dsh-cron] task "${task.title}" (${taskId}) skipped: outside work window (${windowCheck.reason})`);
        // The run already went through beginRun: without releasing the scope
        // lock and the running slot here, the next tick would hit the phantom
        // in-progress entry and skip forever, and with overlapPolicy 'queue'
        // it would grow queuedRuns without bound (audit 2026-11-29).
        noteRunLifecycle(JOURNAL_STATES.CANCELLED, { reason: 'outside work window' });
        if (!ownsCurrentRun()) return { ok: false, status: 'superseded' };
        scheduler.recordSkipped(taskId, `Outside work window: ${windowCheck.reason}`);
        releaseOwnedRun(true);
        return { ok: false, status: 'skipped', reason: 'outside_work_window' };
      } else if (policy === 'defer') {
        const nextStart = getNextWindowStart(task.workWindow, new Date(), task.timezone || scheduler.defaultTimezone || undefined);
        const delayMs = Math.max(1000, nextStart - Date.now());
        logger.info(`[dsh-cron] task "${task.title}" (${taskId}) deferred until work window opens in ${Math.round(delayMs / 1000)}s`);
        noteRunLifecycle(JOURNAL_STATES.CANCELLED, { reason: 'deferred outside work window' });
        if (!ownsCurrentRun()) return { ok: false, status: 'superseded' };
        releaseOwnedRun(true);
        scheduler.armDeferredTimer(taskId, delayMs, options);
        return { ok: false, status: 'deferred', nextStart };
      }
    }
  }

  const preflight = await executePreflight(task);
  const preflightDurationMs = Date.now() - preflightStart;
  if (!preflight.ok) {
    logger.info(`[dsh-cron] task "${task.title}" (${taskId}) skipped: ${preflight.reason}`);
    noteRunLifecycle(JOURNAL_STATES.CANCELLED, { reason: `preflight: ${preflight.reason}` });
    if (!ownsCurrentRun()) return null;
    scheduler.recordSkipped(taskId, `Preflight check skipped: ${preflight.reason}`);
    releaseOwnedRun(true);
    return null;
  }

  const start = Date.now();
  const reservationId = globalBudgetManager.reserve(task);
  // The run id travels with the options: external runtimes expose it to the
  // process as DSH_CRON_RUN_ID and HTTP tasks send it as X-DSH-Cron-Run-Id,
  // so a retried run is identifiable downstream (growth pack, durable runs).
  const runOptions = { ...options, runId: currentRun.id };
  // #535: persist a compact sanitized input snapshot for replay/time-travel
  // debug. State and interpolation are captured exactly as the run sees them.
  try {
    const stateSnapshot = typeof scheduler.store.getTaskState === 'function'
      ? scheduler.store.getTaskState(taskId)
      : {};
    const snapshotOptions = { ...runOptions, state: stateSnapshot };
    const resolvedForSnapshot = resolveTaskForExecution(task, snapshotOptions);
    runOptions.inputSnapshot = buildInputSnapshot(task, snapshotOptions, resolvedForSnapshot);
  } catch (snapshotErr) {
    logger.debug?.(`[dsh-cron] input snapshot capture skipped for ${taskId}: ${snapshotErr.message}`);
  }
  noteRunLifecycle(JOURNAL_STATES.RUNNING);
  // Persist a lightweight in-flight marker for session-targeting agent runs.
  // The durable journal records RUNNING, but not the DSH session identity
  // needed to reconcile the outcome if the host restarts and DSH auto-resumes
  // the session; only agent tasks can be resumed that way.
  try {
    const runtimeType = String(task.type || 'llm').toLowerCase();
    if (task.targetSessionId && ['llm', 'skill', 'workflow'].includes(runtimeType)) {
      const sessionId = resolveTargetSessionId(task.targetSessionId, task.targetSessionReset, new Date(start));
      if (sessionId) {
        const marker = {
          runId: currentRun.id,
          startedAt: start,
          scheduledFor: task.nextRunAt || null,
          sessionId,
          promptVersion: task.promptVersion || 1,
          timeoutMs: Math.max(1, Number(task.timeoutSeconds) || 1800) * 1000,
        };
        scheduler.store.patch(taskId, { interruptedRun: marker });
        if (typeof scheduler.store.flushSync === 'function') scheduler.store.flushSync();
      }
    }
  } catch (markerErr) {
    logger.warn('[dsh-cron] could not persist interrupted-run marker:', (markerErr && markerErr.message) || markerErr);
  }
  let outcome;
  try {
    outcome = await scheduler.executeWithFallback(task, currentRun.controller.signal, runOptions);
  } catch (runErr) {
    clearInterruptedRunMarker(scheduler, taskId, currentRun.id);
    throw runErr;
  } finally {
    globalBudgetManager.settle(reservationId);
  }
  await scheduler.completeRun(task, taskId, currentRun, outcome, start, {
    ...runOptions,
    preflightDurationMs,
  });
  return outcome;
}

/**
 * Post-run bookkeeping: one-shot completion, next-run timestamp, retry backoff, draining.
 */
export function finishRun(scheduler, taskSnapshot, taskId, status, queuedCount, meta = {}) {
  scheduler.countRun(status);
  // A normal completion owns this run id; clear the session in-flight marker
  // even when the bookkeeping below returns early (stopped/superseded runs).
  if (meta.runId) clearInterruptedRunMarker(scheduler, taskId, meta.runId);

  // If this run was superseded by a newer run or scheduler is stopped, skip
  // every persistence and timer action below. The prompt/adaptive bookkeeping
  // used to run before this guard and wrote the stale run-start snapshot back
  // with store.set's {...prev, ...task} merge, silently reverting any edits
  // the user made while the run was in flight (audit 2026-11-29).
  if (meta.isCurrentRun === false || scheduler.isStopped) {
    return;
  }

  // Refetch live task from store to avoid resurrecting deleted task or
  // overwriting edits (#215). The snapshot stays the source for run facts
  // (what actually ran), the refetched record the write target.
  const current = scheduler.store.get(taskId);
  if (!current) {
    logger.info(`[dsh-cron] finishRun: task "${taskId}" no longer exists in store; skipping completion write`);
    return;
  }

  // Track prompt version success rate outcome (#331). The executed version
  // comes from the run-start snapshot; the target is the latest live record.
  // Record the outcome on that version inside current's own history and leave
  // the live prompt anchors untouched, so edits made while the run was in
  // flight are not reverted by the stale snapshot.
  if (taskSnapshot && taskSnapshot.prompt && (taskSnapshot.promptVersion || taskSnapshot.promptHistory)) {
    const isSuccess = status === 'success';
    if (scheduler.store && typeof scheduler.store.set === 'function' && Array.isArray(current.promptHistory)) {
      const executedVersion = taskSnapshot.promptVersion || 1;
      const executedEntry = current.promptHistory.find((h) => h && h.version === executedVersion);
      if (executedEntry) {
        executedEntry.runs = (executedEntry.runs || 0) + 1;
        executedEntry.successes = (executedEntry.successes || 0) + (isSuccess ? 1 : 0);
        executedEntry.successRate = Number((executedEntry.successes / executedEntry.runs).toFixed(3));
        executedEntry.lastRunAt = Date.now();
        scheduler.store.set(current);
      }
    }
  }

  // Adaptive polling backoff (#329)
  if (current.adaptive && current.adaptive.enabled && !current.oneShot && current.status === 'active') {
    const history = scheduler.store.getHistory ? scheduler.store.getHistory(taskId, 2) : [];
    const prevRun = history.length > 1 ? history[1] : null;
    const outcomeForEval = meta?.outcome || { status };
    const runInfoForEval = meta?.runInfo || {};
    const evalRes = evaluateAdaptiveRun(current, outcomeForEval, runInfoForEval, prevRun);
    const nextAdaptiveState = calculateNextAdaptiveState(current, evalRes.isIdle);
    current.adaptiveState = nextAdaptiveState;
    scheduler.store.set(current);

    if (nextAdaptiveState.backedOff) {
      logger.info(`[dsh-cron] adaptive backoff active for "${current.title}" (${current.id}): interval scaled to ${nextAdaptiveState.effectiveIntervalStr} (idle count: ${nextAdaptiveState.idleCount})`);
      scheduler.armAdaptiveTimer(taskId, nextAdaptiveState.currentIntervalMs);
    } else {
      scheduler.clearAdaptiveTimer(taskId);
      if (!scheduler.jobs.has(taskId)) {
        scheduler.scheduleTask(current);
      }
    }
  }

  try {
    if (current.oneShot) {
      current.status = 'completed';
      current.nextRunAt = null;
      scheduler.store.set(current);
    } else {
      const job = scheduler.jobs.get(taskId);
      if (job) {
        const next = job.nextRun();
        current.nextRunAt = next ? next.getTime() : null;
        scheduler.store.set(current);
      }
    }
  } catch (err) {
    logger.error('[dsh-cron] failed to persist the next run of task', taskId + ':', err.message);
  }

  try {
    const failed = status === 'error' || status === 'timeout';
    const maxRetries = Number(current.maxRetries) > 0 ? Math.min(Number(current.maxRetries), MAX_RETRIES_CAP) : 0;
    if (failed && maxRetries > 0 && (current.attempts || 0) < maxRetries && current.status !== 'paused' && !scheduler.isStopped) {
      current.attempts = (current.attempts || 0) + 1;
      // Cap the exponential backoff at Node's setTimeout ceiling: past 2^31 ms
      // the timer fires after ~1 ms and the remaining retries storm back-to-back
      // (audit 2026-11-29).
      const backoffMs = Math.min(
        (Number(current.retryBackoffMs) > 0 ? Number(current.retryBackoffMs) : 30000) * Math.pow(2, current.attempts - 1),
        MAX_TIMEOUT_MS,
      );
      const attempt = current.attempts;
      scheduler.store.set(current);
      scheduler.clearRetryTimer(taskId);
      const retryTimer = setTimeout(() => {
        scheduler.retryTimers.delete(taskId);
        if (!scheduler.isStopped) {
          scheduler.runTask(taskId, { isRetry: true }).catch((err) => {
            logger.error(`[dsh-cron] retry run of task "${current.title}" (${taskId}) failed:`, err?.message || err);
          });
        }
      }, backoffMs);
      if (typeof retryTimer.unref === 'function') retryTimer.unref();
      scheduler.retryTimers.set(taskId, retryTimer);
      logger.info(`[dsh-cron] retry ${attempt}/${maxRetries} for task "${current.title}" in ${backoffMs}ms`);
    } else if (!failed && current.attempts) {
      current.attempts = 0;
      scheduler.store.set(current);
    } else if (failed && maxRetries > 0 && (current.attempts || 0) >= maxRetries) {
      current.attempts = 0;
      scheduler.store.set(current);
    }
  } catch (err) {
    logger.error('[dsh-cron] retry bookkeeping failed for task', taskId + ':', err.message);
  }

  if (queuedCount > 0 && !scheduler.isStopped) {
    const queuedRuns = Array.isArray(meta?.queuedRuns) ? [...meta.queuedRuns] : [];
    const nextItem = queuedRuns.shift();
    const nextOptions = {
      ...(nextItem?.options || {}),
      ...(queuedRuns.length > 0 ? { pendingOverlapQueue: queuedRuns } : {}),
    };
    setImmediate(() => {
      if (!scheduler.isStopped) {
        scheduler.runTask(taskId, nextOptions);
      }
    });
  }
}

