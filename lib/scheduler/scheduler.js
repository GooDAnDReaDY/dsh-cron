import { logger } from '../logger.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveTargetSessionId } from '../runtimes/runner-session.js';
import { bestEffort, noteSuppressed } from '../best-effort.js';
import { Cron } from 'croner';
import { FileSystemWatcherManager } from '../watcher.js';
import { parseNaturalSchedule } from '../nl-schedule.js';
import { ScopeLockManager } from '../scope-locks.js';
import { WakeTriggerManager } from '../wake-triggers.js';
import { CronAsCodeManager } from '../cron-as-code.js';

const MAX_TIMEOUT_MS = 2147483647; // 2^31 - 1 ms (~24.85 days)
import {
  AGENT_TASK_TYPES,
  addUsage,
  executePreflight,
  shouldUseFallback,
  executeOnce,
  executeWithFallback,
  beginRun,
  executeTask,
  inspectFailureRun,
  applySilentRuleToRun,
  applyModelAssists,
  deliverNotifications,
  finishRun,
  handleCompleteRun,
} from './scheduler-execution.js';
import {
  startHeartbeatWatcher,
  stopHeartbeatWatcher,
  checkHeartbeats,
  pauseTask,
  removeTask,
  resumeTask,
  toggleTask,
  handleStopAll,
  handleClearScheduled,
} from './scheduler-lifecycle.js';

import {
  describeCron,
  parseScheduleExpression,
  previewSchedule,
} from './scheduler-parser.js';

export {
  describeCron,
  parseScheduleExpression,
  previewSchedule,
  parseNaturalSchedule,
  executePreflight,
  AGENT_TASK_TYPES,
  addUsage,
  shouldUseFallback,
  executeOnce,
  executeWithFallback,
  beginRun,
  executeTask,
  inspectFailureRun,
  applySilentRuleToRun,
  applyModelAssists,
  deliverNotifications,
  finishRun,
  handleCompleteRun,
  startHeartbeatWatcher,
  stopHeartbeatWatcher,
  checkHeartbeats,
  pauseTask,
  removeTask,
  resumeTask,
  toggleTask,
  FileSystemWatcherManager,
};

export class TaskScheduler {
  constructor(store, executeFn, options = {}) {
    const opts = (typeof executeFn === 'object' && executeFn !== null && typeof executeFn !== 'function') ? executeFn : (options || {});
    this.store = store;
    this.executeFn = typeof executeFn === 'function' ? executeFn : (opts.executeFn || null);
    this.maxConcurrent = opts.maxConcurrent !== undefined && Number(opts.maxConcurrent) >= 0 ? Number(opts.maxConcurrent) : 2;
    this.defaultTimezone = opts.defaultTimezone || '';
    this.resolveSecrets = typeof opts.resolveSecrets === 'function' ? opts.resolveSecrets : null;
    this.deliver = typeof opts.deliver === 'function' ? opts.deliver : null;
    this.askModel = typeof opts.askModel === 'function' ? opts.askModel : null;
    this.inspectTimeoutMs = opts.inspectTimeoutMs;
    this.silentRuleTimeoutMs = opts.silentRuleTimeoutMs;
    this.jobs = new Map();
    this.timers = new Map();
    this.retryTimers = new Map();
    this.adaptiveTimers = new Map();
    this.deferredTimers = new Map();
    this.running = new Map();
    this.runCounters = {};
    this.queue = [];
    this.groupLimits = opts.groupLimits instanceof Map ? opts.groupLimits : new Map(Object.entries(opts.groupLimits || {}));
    this.heartbeatTimer = null;
    this.watcherManager = new FileSystemWatcherManager(this);
    this.scopeLocks = new ScopeLockManager();
    this.wakeTriggerManager = new WakeTriggerManager(this);
    this.cronAsCodeManager = new CronAsCodeManager(this);
    this.logger = opts.logger || null;
    this.isStopped = false;
    this.generation = 0;
  }

  isRunning(taskId) {
    return this.running.has(taskId);
  }

  runningCount() {
    return this.running.size;
  }

  runningSince(taskId) {
    const r = this.running.get(taskId);
    return r ? r.startedAt : null;
  }

  clearRetryTimer(taskId) {
    const t = this.retryTimers.get(taskId);
    if (t) {
      clearTimeout(t);
      this.retryTimers.delete(taskId);
    }
  }

  armDeferredTimer(taskId, delayMs, options = {}) {
    this.clearDeferredTimer(taskId);
    const timer = setTimeout(() => {
      this.deferredTimers.delete(taskId);
      if (!this.isStopped) {
        this.runTask(taskId, options).catch((_err) => { noteSuppressed('scheduler deferred task', _err); });
      }
    }, delayMs);
    if (timer.unref) timer.unref();
    this.deferredTimers.set(taskId, timer);
  }

  syncWorkspaceCronAsCode(workspaceId, workspaceDir) {
    if (this.cronAsCodeManager) {
      return this.cronAsCodeManager.syncWorkspace(workspaceId, workspaceDir);
    }
    return null;
  }

  clearDeferredTimer(taskId) {
    const t = this.deferredTimers.get(taskId);
    if (t) {
      clearTimeout(t);
      this.deferredTimers.delete(taskId);
    }
  }

  clearAdaptiveTimer(taskId) {
    const t = this.adaptiveTimers.get(taskId);
    if (t) {
      clearTimeout(t);
      this.adaptiveTimers.delete(taskId);
    }
  }

  armAdaptiveTimer(taskId, delayMs) {
    this.clearAdaptiveTimer(taskId);
    this.clearDeferredTimer(taskId);
    if (this.wakeTriggerManager) {
      this.wakeTriggerManager.unregisterTask(taskId);
    }
    if (this.jobs.has(taskId)) {
      this.jobs.get(taskId).stop();
      this.jobs.delete(taskId);
    }
    const task = this.store.get(taskId);
    if (task) {
      task.nextRunAt = Date.now() + delayMs;
      this.store.set(task);
    }
    const timer = setTimeout(() => {
      this.adaptiveTimers.delete(taskId);
      if (!this.isStopped) {
        this.runTask(taskId, { isAdaptive: true }).catch((err) => {
          logger.error(`[dsh-cron] adaptive run of task ${taskId} failed:`, (err && err.message) || err);
        });
      }
    }, delayMs);
    if (timer.unref) timer.unref();
    this.adaptiveTimers.set(taskId, timer);
  }

  startHeartbeatWatcher(intervalMs = 30000) {
    return startHeartbeatWatcher(this, intervalMs);
  }

  stopHeartbeatWatcher() {
    return stopHeartbeatWatcher(this);
  }

  checkHeartbeats() {
    return checkHeartbeats(this);
  }

  start() {
    this.isStopped = false;
    this.generation = (this.generation || 0) + 1;

    if (this.store && (this.store.isReadOnly?.() || this.store.hasLoadFailed?.())) {
      const accessCode = this.store.getAccessErrorCode?.();
      const codeInfo = accessCode ? ` (code: ${accessCode})` : '';
      logger.warn(`[dsh-cron] scheduler started in read-only recovery mode${codeInfo}: tasks store could not be loaded. Task scheduling and automatic executions are suspended.`);
      return;
    }

    // Recovery & cleanup on restart (#317, #321)
    if (this.store && this.store.durableJournal) {
      try {
        const recovered = this.store.durableJournal.recoverPendingRuns(this);
        if (recovered.uncertain.length > 0) {
          logger.warn(`[dsh-cron] Recovered ${recovered.uncertain.length} in-flight run(s) interrupted by restart -> status marked uncertain`);
        }
      } catch (recErr) {
        logger.error('[dsh-cron] restart recovery failed:', recErr.message);
      }
    }
    if (this.store && this.store.artifactManager) {
      try {
        this.store.artifactManager.cleanupArtifacts(this.store);
      } catch (cleanErr) {
        logger.warn('[dsh-cron] artifact cleanup failed:', cleanErr.message);
      }
    }

    const tasks = this.store.list();
    const now = Date.now();
    for (const task of tasks) {
      if (task.status !== 'active') continue;
      // A persisted in-flight marker means this task really started and the
      // old host died mid-run. Never infer 'missed' for it: leave the outcome
      // to the resumed session's real turn/end (or the watcher timeout -> error).
      if (task.interruptedRun && typeof task.interruptedRun === 'object' && task.interruptedRun.runId && Number.isFinite(task.interruptedRun.startedAt)) {
        const marker = task.interruptedRun;
        try {
          task.lastStatus = 'interrupted';
          task.lastRunAt = marker.startedAt;
          task.lastDurationMs = 0;
          if (this.store && typeof this.store.set === 'function') this.store.set(task);
        } catch (markErr) {
          logger.warn('[dsh-cron] could not mark interrupted task:', markErr.message);
        }
        this.scheduleTask(task);
        this.armResumedRunRecovery(task.id, marker);
        continue;
      }
      const missed = task.nextRunAt && (now - task.nextRunAt) > 5 * 60 * 1000;
      if (missed) {
        const missedAt = task.nextRunAt;
        const policy = task.misfirePolicy || 'skip';
        logger.warn(`[dsh-cron] Task "${task.title}" (${task.id}) missed scheduled run at ${new Date(missedAt).toISOString()} (misfire: ${policy})`);
        this.countRun('missed');
        this.store.recordRun(task.id, {
          at: missedAt,
          status: 'missed',
          durationMs: 0,
          output: `Skipped: the service was offline or restarting at the scheduled time (${new Date(missedAt).toISOString()})`,
          error: null,
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
          costUsd: 0,
        });
        if (policy === 'skip') {
          if (task.oneShot) {
            task.status = 'completed';
            this.store.set(task);
            continue;
          }
          this.scheduleTask(task);
          continue;
        }
        this.scheduleTask(task);
        // A one-shot whose target is already in the past fires immediately
        // from its own armTimer; the extra setImmediate would execute it a
        // second time under overlapPolicy 'queue' (audit 2026-11-29).
        if (!task.oneShot) {
          setImmediate(() => this.runTask(task.id).catch((err) => {
            logger.error(`[dsh-cron] misfire run of task ${task.id} failed:`, (err && err.message) || err);
          }));
        }
        continue;
      }
      this.scheduleTask(task);
    }
    this.startHeartbeatWatcher();
    if (this.watcherManager) {
      this.watcherManager.syncAll(tasks);
    }
    if (this.wakeTriggerManager) {
      this.wakeTriggerManager.syncTasks(tasks);
    }
    // Recovered QUEUED runs were pushed into the overlap queue during restart
    // recovery; drain it now that the scheduler is live again.
    if (Array.isArray(this.queue) && this.queue.length > 0 && typeof this.drainQueue === 'function') {
      this.drainQueue();
    }
  }

  // ---------------------------------------------------------------------------
  // Accounting for runs interrupted by a host restart that DSH later resumed in
  // the same session. Only persisted in-flight markers are considered; runs
  // without one keep upstream's missed inference. The final status comes only
  // from real turn/end events in the session log; success is never guessed.
  armResumedRunRecovery(taskId, marker) {
    if (!this.resumeWatchers) this.resumeWatchers = new Map();
    const existing = this.resumeWatchers.get(taskId);
    if (existing && existing.marker && existing.marker.runId === marker.runId) return;
    if (existing) clearInterval(existing.timer);
    const live = this.store.get(taskId) || {};
    const timeoutMs = Math.max(1, Number(live.timeoutSeconds) || 1800) * 1000;
    const deadline = Number(marker.startedAt) + timeoutMs;
    const state = { marker, timer: null };
    const tick = () => {
      Promise.resolve().then(() => this.reconcileResumedRun(taskId, marker, deadline))
        .catch((err) => logger.warn('[dsh-cron] resume reconciliation error for ' + taskId + ':', (err && err.message) || err));
    };
    state.timer = setInterval(tick, this.resumePollMs || 5000);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    this.resumeWatchers.set(taskId, state);
    tick();
  }

  stopResumeWatcher(taskId) {
    if (!this.resumeWatchers) return;
    const w = this.resumeWatchers.get(taskId);
    if (w) { clearInterval(w.timer); this.resumeWatchers.delete(taskId); }
  }

  inspectResumedSession(task, marker) {
    const sessionId = marker.sessionId;
    if (!sessionId) return { state: 'pending' };
    const roots = [this.sessionsDir, process.env.DSH_CRON_SESSIONS_DIR, path.join(os.homedir(), '.dsh', 'sessions')].filter(Boolean);
    let raw = null;
    for (const root of roots) {
      let dirs = [];
      try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
      for (const d of dirs) {
        const base = path.join(root, d.name, sessionId);
        for (const pair of [['session.v4.jsonl.zstd', true], ['session.v4.jsonl', false]]) {
          const file = path.join(base, pair[0]);
          if (!fs.existsSync(file)) continue;
          try {
            const buf = fs.readFileSync(file);
            raw = pair[1] ? zlib.zstdDecompressSync(buf).toString('utf8') : buf.toString('utf8');
            break;
          } catch { /* log still being appended / not finalized: keep pending */ }
        }
        if (raw) break;
      }
      if (raw) break;
    }
    if (!raw) return { state: 'pending' };
    const events = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { events.push(JSON.parse(line)); } catch { /* partial trailing line */ }
    }
    const startedAt = Number(marker.startedAt);
    // The resumed run is the FIRST turn that ends with a terminal (non-interrupted) reason.
    // Later turns in the same session may be interactive follow-ups (for example, a finished
    // morning run followed by user turns). Taking the last turn/end could misreport it as
    // error/blocked and inflate its duration. Keep waiting past interrupted/aborted.
    let end = null;
    let kind = null;
    for (const e of events) {
      if (!e || e.type !== 'turn/end' || Number(e.time) < startedAt) continue;
      const reason = e.data && e.data.reason;
      const k = reason && typeof reason === 'object' ? reason.kind : reason;
      if (k === 'interrupted' || k === 'aborted') continue;
      end = e;
      kind = k;
      break;
    }
    if (!end) return { state: 'pending' };
    const endTime = Number(end.time) || Date.now();
    if (kind === 'completed' || kind === 'success') {
      let output = '';
      for (const e of events) {
        if (!e || e.type !== 'assistant/message' || Number(e.time) < startedAt || Number(e.time) > endTime) continue;
        const msg = e.data && e.data.message;
        if (!msg || msg.role !== 'assistant') continue;
        const content = msg.content;
        if (typeof content === 'string') { if (content.trim()) output = content.trim(); continue; }
        if (!Array.isArray(content)) continue;
        const text = content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('');
        if (text.trim()) output = text.trim();
      }
      return { state: 'completed', status: 'success', finishedAt: endTime, output: output || '（续跑完成，未取到最终文本）', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } };
    }
    const reason = end.data && end.data.reason;
    const errMsg = (reason && reason.error && reason.error.message) || (reason && reason.message) || ('Agent turn ended with status: ' + (kind || 'error'));
    return { state: 'failed', status: 'error', finishedAt: endTime, error: errMsg };
  }

  reconcileResumedRun(taskId, marker, deadline) {
    if (this.isStopped) { this.stopResumeWatcher(taskId); return; }
    const live = this.store.get(taskId);
    const cur = live && live.interruptedRun;
    if (!cur || cur.runId !== marker.runId) { this.stopResumeWatcher(taskId); return; }
    // A user (or another path) may already have resolved the uncertain record
    // while this watcher was waiting. Never overwrite or duplicate that outcome.
    const runs = this.store.history && typeof this.store.history.get === 'function' ? this.store.history.get(taskId) : null;
    const existing = Array.isArray(runs) ? runs.find((r) => r && r.id === marker.runId) : null;
    if (existing && existing.status !== 'uncertain' && existing.status !== 'running') {
      delete live.interruptedRun;
      try { this.store.set(live); } catch (markerClearErr) { void markerClearErr; }
      this.stopResumeWatcher(taskId);
      return;
    }
    const obs = this.inspectResumedSession(live, marker);
    let result = null;
    if (obs.state === 'completed' || obs.state === 'failed') result = obs;
    else if (Date.now() >= deadline) result = { state: 'failed', status: 'error', finishedAt: Date.now(), error: 'Interrupted by host restart; no resumed completion observed before timeout' };
    else return;
    this.finalizeResumedRun(taskId, marker, result);
  }

  finalizeResumedRun(taskId, marker, result) {
    const live = this.store.get(taskId);
    if (!live) { this.stopResumeWatcher(taskId); return; }
    const cur = live.interruptedRun;
    if (!cur || cur.runId !== marker.runId) { this.stopResumeWatcher(taskId); return; }
    const finishedAt = Number(result.finishedAt) || Date.now();
    const ok = result.status === 'success';
    const durationMs = Math.max(0, finishedAt - Number(marker.startedAt));
    const runInfo = {
      runId: marker.runId,
      at: marker.startedAt,
      status: ok ? 'success' : 'error',
      durationMs,
      output: ok ? (result.output || '') : '',
      error: ok ? null : (result.error || 'Interrupted by host restart; resumed run did not complete'),
      usage: result.usage || { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      costUsd: 0,
      sessionId: marker.sessionId || null,
      model: live.model || '',
      stages: [
        { name: 'queue', status: 'success', durationMs: 0 },
        { name: 'preflight', status: 'success', durationMs: 0, error: null },
        { name: 'execution', status: ok ? 'success' : 'failed', durationMs, error: ok ? null : (result.error || 'resumed run did not complete') },
        { name: 'validation', status: 'skipped', durationMs: 0, error: null },
        { name: 'delivery', status: 'skipped', durationMs: 0, delivered: [], failures: [] },
      ],
      stoppedReason: ok ? 'Completed after automatic resume following host restart' : (result.error || 'Interrupted by host restart; resumed run did not complete'),
      resumedAfterRestart: true,
      interruptedByRestart: true,
      finishedAt,
      interruptedAt: marker.interruptedAt || null,
    };
    delete live.interruptedRun;
    try {
      this.countRun(ok ? 'success' : 'error');
      // 0.3.65 crash recovery may already have synthesized an `uncertain`
      // history entry for this run from the durable journal. Replace it with
      // the reconciled outcome instead of leaving a duplicate for the same run.
      const history = this.store.history;
      if (history && typeof history.get === 'function') {
        const runs = history.get(taskId);
        if (Array.isArray(runs)) {
          const uncertainIndex = runs.findIndex((r) => r && r.id === marker.runId && r.status === 'uncertain');
          if (uncertainIndex !== -1) runs.splice(uncertainIndex, 1);
        }
      }
      this.store.recordRun(taskId, runInfo);
      const journal = this.store.durableJournal;
      if (journal && typeof journal.recordLifecycle === 'function') {
        journal.recordLifecycle(marker.runId, taskId, ok ? 'completed' : 'failed', { reason: 'auto_resume_after_restart' });
      }
      if (typeof this.store.flushSync === 'function') this.store.flushSync();
      logger.info('[dsh-cron] reconciled interrupted run ' + marker.runId + ' of ' + taskId + ': ' + runInfo.status + ' (' + durationMs + 'ms)');
    } catch (err) {
      logger.error('[dsh-cron] failed to finalize resumed run:', err.message);
    }
    this.stopResumeWatcher(taskId);
  }
  // ---------------------------------------------------------------------------

  stopAll() {
    return handleStopAll(this);
  }

  clearScheduled(taskId) {
    return handleClearScheduled(this, taskId);
  }
  scheduleOneShot(task, parsed) {
    task.oneShot = true;
    task.targetTimestamp = parsed.targetTimestamp;
    task.nextRunAt = parsed.targetTimestamp;
    this.store.set(task);

    const armTimer = () => {
      const remaining = parsed.targetTimestamp - Date.now();
      if (remaining <= 0) {
        this.timers.delete(task.id);
        this.runTask(task.id).catch((err) => {
          logger.error(`[dsh-cron] one-shot run of task ${task.id} failed:`, (err && err.message) || err);
        });
        return;
      }
      const delay = Math.min(remaining, MAX_TIMEOUT_MS);
      const timer = setTimeout(() => {
        if (Date.now() >= parsed.targetTimestamp) {
          this.timers.delete(task.id);
          this.runTask(task.id).catch((err) => {
            logger.error(`[dsh-cron] one-shot run of task ${task.id} failed:`, (err && err.message) || err);
          });
        } else {
          armTimer();
        }
      }, delay);
      this.timers.set(task.id, timer);
    };

    armTimer();
  }

  scheduleCron(task, parsed) {
    const timezone = task.timezone || this.defaultTimezone || undefined;
    const job = new Cron(parsed.cronPattern, {
      sloppyRanges: true,
      catch: (err) => logger.error(`[dsh-cron] scheduled run of "${task.title}" (${task.id}) failed:`, (err && err.message) || err),
      ...(timezone ? { timezone } : {}),
    }, async () => {
      await this.runTask(task.id);
    });

    this.jobs.set(task.id, job);
    const next = job.nextRun();
    if (next) {
      task.nextRunAt = next.getTime();
      this.store.set(task);
    }
  }

  scheduleTask(task) {
    // clearScheduled deliberately does NOT unregister the wake trigger:
    // registerTask keeps the previous state when the config signature is
    // unchanged, so re-saving a task no longer resets trigger state and
    // re-fires file_count triggers for files already present
    // (audit 2026-11-29).
    this.clearScheduled(task.id);
    if (task.status !== 'active') {
      if (this.wakeTriggerManager) {
        this.wakeTriggerManager.unregisterTask(task.id);
      }
      return;
    }
    this.clearRetryTimer(task.id);
    if (this.watcherManager) {
      this.watcherManager.watchTask(task);
    }
    if (this.wakeTriggerManager) {
      this.wakeTriggerManager.registerTask(task);
    }

    try {
      const parsed = parseScheduleExpression(task.schedule);
      if (parsed.isOneShot) {
        const existingTarget = task.targetTimestamp || task.nextRunAt;
        if (existingTarget && typeof existingTarget === 'number' && !isNaN(existingTarget)) {
          parsed.targetTimestamp = existingTarget;
          parsed.nextRun = existingTarget;
        }
        this.scheduleOneShot(task, parsed);
        return;
      }
      this.scheduleCron(task, parsed);
    } catch (err) {
      logger.error(`[dsh-cron] failed to schedule task ${task.id}:`, err.message);
    }
  }

  getGroupLimit(group) {
    if (!group || group === 'default') return 0;
    if (this.groupLimits && this.groupLimits.has(group)) {
      return Number(this.groupLimits.get(group)) || 0;
    }
    return 1;
  }

  getRunningGroupCount(group) {
    if (!group || group === 'default') return 0;
    let count = 0;
    for (const [, run] of this.running.entries()) {
      if (run.concurrencyGroup === group) {
        count++;
      }
    }
    return count;
  }

  beginRun(task, taskId, options = {}) {
    return beginRun(this, task, taskId, options);
  }

  countRun(status) {
    const key = status || 'unknown';
    this.runCounters[key] = (this.runCounters[key] || 0) + 1;
  }

  getRunCounters() {
    return { ...this.runCounters };
  }

  recordSkipped(taskId, reason) {
    this.countRun('skipped');
    const runId = 'run_' + Math.random().toString(36).slice(2, 9) + '_' + Date.now();
    this.store.recordRun(taskId, {
      runId,
      at: Date.now(),
      status: 'skipped',
      durationMs: 0,
      output: reason,
      error: null,
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      costUsd: 0,
      stoppedReason: reason,
      stages: [
        { name: 'queue', status: 'skipped', durationMs: 0 },
        { name: 'preflight', status: 'skipped', durationMs: 0, error: reason },
        { name: 'execution', status: 'skipped', durationMs: 0 },
        { name: 'validation', status: 'skipped', durationMs: 0 },
        { name: 'delivery', status: 'skipped', durationMs: 0 },
      ],
      cost: { amount: 0, currency: 'USD', kind: 'exact' },
      delivery: { status: 'skipped', delivered: [], failures: [] },
    });
  }

  async executeOnce(task, signal, options = {}) {
    return executeOnce(this, task, signal, options);
  }

  async executeWithFallback(task, signal, options = {}) {
    return executeWithFallback(this, task, signal, options);
  }

  shouldUseFallback(task, outcome) {
    return shouldUseFallback(task, outcome);
  }

  drainQueue() {
    if (this.isStopped || this.queue.length === 0) return;
    if (this.maxConcurrent > 0 && this.running.size >= this.maxConcurrent) return;

    let admittedIndex = -1;
    for (let i = 0; i < this.queue.length; i++) {
      const candidate = this.queue[i];
      const queuedTask = this.store.get(candidate.taskId);
      if (!queuedTask || queuedTask.status !== 'active') {
        this.queue.splice(i, 1);
        i--;
        continue;
      }
      const qGroup = queuedTask.concurrencyGroup && queuedTask.concurrencyGroup !== 'default'
        ? String(queuedTask.concurrencyGroup).trim()
        : null;
      const qLimit = this.getGroupLimit ? this.getGroupLimit(qGroup) : (qGroup ? 1 : 0);
      if (qGroup && qLimit > 0) {
        const inGroup = this.getRunningGroupCount ? this.getRunningGroupCount(qGroup) : 0;
        if (inGroup >= qLimit) {
          continue;
        }
      }

      if (this.scopeLocks && !this.scopeLocks.canAcquire(queuedTask, candidate.taskId).ok) {
        continue;
      }

      admittedIndex = i;
      break;
    }

    if (admittedIndex !== -1) {
      const nextItem = this.queue.splice(admittedIndex, 1)[0];
      setImmediate(() => {
        if (!this.isStopped) {
          this.runTask(nextItem.taskId, { ...(nextItem.options || {}), queuedAt: nextItem.queuedAt }).catch((_runErr) => {
            bestEffort('drain-queued-task', () => {}, this.logger);
          });
        }
      });
    }
  }

  /**
   * Apply a live default-timezone change to already scheduled cron tasks
   * (#495). Croner stores its timezone at job construction, so the active
   * jobs must be re-armed; one-shot targets are independent of the zone.
   */
  setDefaultTimezone(timezone) {
    const next = String(timezone || '').trim();
    if (next === this.defaultTimezone) return;
    this.defaultTimezone = next;
    if (this.isStopped || !this.store || typeof this.store.list !== 'function') return;
    for (const task of this.store.list({ status: 'active' })) {
      if (!task || task.status !== 'active' || task.oneShot) continue;
      try {
        this.scheduleTask(task);
      } catch (err) {
        logger.warn(`[dsh-cron] failed to re-arm task ${task.id} after defaultTimezone update:`, err?.message || err);
      }
    }
  }

  /**
   * Apply a live maxConcurrent change (#495); an increase must wake queued runs.
   */
  setMaxConcurrent(value) {
    const next = Number(value);
    if (!Number.isFinite(next) || next < 0) return;
    const increased = this.maxConcurrent === 0 || next === 0 || next > this.maxConcurrent;
    this.maxConcurrent = next;
    if (increased) this.drainQueue();
  }

  async runTask(taskId, options = {}) {
    if (this.isStopped) return null;
    if (this.store && (this.store.isReadOnly?.() || this.store.hasLoadFailed?.())) {
      logger.warn(`[dsh-cron] skipping task run ${taskId}: store is in read-only recovery mode`);
      return null;
    }
    return executeTask(this, taskId, options);
  }

  async completeRun(task, taskId, currentRun, outcome, start, options = {}) {
    return handleCompleteRun(this, task, taskId, currentRun, outcome, start, options);
  }

  async applyModelAssists(task, runInfo) {
    return applyModelAssists(task, runInfo, {
      askModel: this.askModel,
      readSettingsFn: () => this.readSettings(),
      inspectTimeoutMs: this.inspectTimeoutMs,
      silentRuleTimeoutMs: this.silentRuleTimeoutMs,
    });
  }

  async inspectFailureRun(task, runInfo) {
    return inspectFailureRun(task, runInfo, {
      askModel: this.askModel,
      readSettingsFn: () => this.readSettings(),
      inspectTimeoutMs: this.inspectTimeoutMs || 25000,
    });
  }

  readSettings() {
    try {
      return typeof this.store.getSettings === 'function' ? this.store.getSettings() : {};
    } catch (err) {
      bestEffort('readSettings', () => {}, this.logger);
      return {};
    }
  }

  async applySilentRuleToRun(task, runInfo) {
    return applySilentRuleToRun(task, runInfo, {
      askModel: this.askModel,
      readSettingsFn: () => this.readSettings(),
      silentRuleTimeoutMs: this.silentRuleTimeoutMs || 20000,
    });
  }

  async deliverNotifications(task, runInfo) {
    return deliverNotifications(task, runInfo, {
      store: this.store,
      resolveSecrets: this.resolveSecrets,
      deliver: this.deliver,
    });
  }

  finishRun(task, taskId, status, queuedCount, meta) {
    return finishRun(this, task, taskId, status, queuedCount, meta);
  }

  pauseTask(taskId, reason) {
    return pauseTask(this, taskId, reason);
  }

  removeTask(taskId) {
    return removeTask(this, taskId);
  }

  resumeTask(taskId) {
    return resumeTask(this, taskId);
  }

  toggleTask(taskId) {
    return toggleTask(this, taskId);
  }

  triggerManualRun(taskId, options = {}) {
    // Explicit user intent ("run now", Telegram command, webhook command):
    // allowed even on a paused task, unlike the automatic side channels.
    return this.runTask(taskId, { ...options, forceRun: true });
  }

  runNow(taskId, options = {}) {
    return this.runTask(taskId, options);
  }
}

