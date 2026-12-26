import path from 'node:path';
import { logger } from '../logger.js';
import { bestEffort, noteSuppressed } from '../best-effort.js';
import { Cron } from 'croner';
import { FileSystemWatcherManager } from '../watcher.js';
import { parseNaturalSchedule } from '../nl-schedule.js';
import { ScopeLockManager } from '../scope-locks.js';
import { WakeTriggerManager } from '../wake-triggers.js';
import { CronAsCodeManager } from '../cron-as-code.js';
import { ResumedSessionInspector, resolveSessionRoots } from '../resumed-run.js';
import { CHANNEL_IDS } from '../channels.js';
import { NotificationQueueManager, buildDigestMessages, nextDigestTime } from '../notification-queue.js';
import { resolveDeliverySettings } from './scheduler-assists.js';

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
    // Session -> task binding for agent tool calls during a run (#533).
    this.activeToolSessions = new Map();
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
    this.resumeWatchers = new Map();
    this.resumePollMs = Number(opts.resumePollMs) > 0 ? Number(opts.resumePollMs) : 5000;
    this.sessionsDir = opts.sessionsDir || null;
    const queuePath = store && store.filePath
      ? path.join(path.dirname(store.filePath), 'notification-queue.json')
      : null;
    this.notificationQueue = new NotificationQueueManager({ filePath: queuePath });
    this.notificationDigestTimer = null;
    this.notificationDigestCursor = Date.now();
  }

  isRunning(taskId) {
    return this.running.has(taskId);
  }

  bindToolSession(sessionId, taskId) {
    if (!sessionId || !taskId) return;
    const key = String(sessionId);
    let bound = this.activeToolSessions.get(key);
    if (!(bound instanceof Set)) {
      bound = new Set();
      this.activeToolSessions.set(key, bound);
    }
    bound.add(String(taskId));
  }

  unbindToolSession(sessionId, taskId) {
    if (!sessionId) return;
    const key = String(sessionId);
    const bound = this.activeToolSessions.get(key);
    if (!(bound instanceof Set)) return;
    if (taskId) bound.delete(String(taskId));
    else bound.clear();
    if (bound.size === 0) this.activeToolSessions.delete(key);
  }

  /** Resolve the task owning the current agent tool call, if unambiguous (#533). */
  resolveToolTaskContext(exec) {
    const agent = exec && exec.agent;
    const sessionId = agent && (agent.session?.id || agent.sessionId || agent.id);
    if (!sessionId) return { bound: false, ambiguous: false, taskId: null };
    const bound = this.activeToolSessions.get(String(sessionId));
    if (!(bound instanceof Set) || bound.size === 0) return { bound: false, ambiguous: false, taskId: null };
    if (bound.size === 1) return { bound: true, ambiguous: false, taskId: [...bound][0] };
    return { bound: true, ambiguous: true, taskId: null };
  }

  resolveToolTaskId(exec) {
    return this.resolveToolTaskContext(exec).taskId;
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

  startNotificationDigestTimer() {
    this.stopNotificationDigestTimer();
    this.notificationDigestCursor = Date.now();
    this.notificationDigestTimer = setInterval(() => {
      this.tickNotificationDigest().catch((err) => {
        logger.warn('[dsh-cron] notification digest tick failed:', (err && err.message) || err);
      });
    }, 30000);
    if (this.notificationDigestTimer && typeof this.notificationDigestTimer.unref === 'function') {
      this.notificationDigestTimer.unref();
    }
  }

  stopNotificationDigestTimer() {
    if (this.notificationDigestTimer) {
      clearInterval(this.notificationDigestTimer);
      this.notificationDigestTimer = null;
    }
  }

  async tickNotificationDigest(now = Date.now()) {
    if (this.isStopped) return { flushed: 0 };
    const settings = this.readSettings();
    const entries = this.notificationQueue && this.notificationQueue.size() > 0
      ? this.notificationQueue.list()
      : [];
    const next = nextDigestTime(settings, new Date(this.notificationDigestCursor));
    const globalDue = next !== null && next <= now;
    const taskDue = entries.some((entry) => Number(entry.digestAt) > 0 && Number(entry.digestAt) <= now);
    if (!globalDue && !taskDue) return { flushed: 0 };
    this.notificationDigestCursor = now;
    if (entries.length === 0) return { flushed: 0 };
    if (!globalDue && taskDue) {
      const isDue = (entry) => Number(entry.digestAt) > 0 && Number(entry.digestAt) <= now;
      const due = entries.filter(isDue);
      const keep = entries.filter((entry) => !isDue(entry));
      if (due.length === 0) return { flushed: 0 };
      if (typeof this.notificationQueue.replace === 'function') this.notificationQueue.replace(keep);
      return this.flushNotificationQueue(due);
    }
    return this.flushNotificationQueue();
  }

  async flushNotificationQueue(entriesOverride = null) {
    let entries;
    if (Array.isArray(entriesOverride)) {
      entries = entriesOverride;
    } else {
      if (!this.notificationQueue || this.notificationQueue.size() === 0) {
        return { ok: true, flushed: 0, messages: 0, delivered: [], failures: [] };
      }
      entries = this.notificationQueue.drain();
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      return { ok: true, flushed: 0, messages: 0, delivered: [], failures: [] };
    }
    const groups = new Map();
    const groupedEntries = new Set();
    for (const entry of entries) {
      const entryChannels = [...new Set((Array.isArray(entry.channels) ? entry.channels : [])
        .filter((channelId) => CHANNEL_IDS.includes(channelId)))];
      if (entryChannels.length === 0) continue;
      const key = [...entryChannels].sort().join('\u0000');
      if (!groups.has(key)) groups.set(key, { channels: entryChannels, entries: [] });
      groups.get(key).entries.push(entry);
      groupedEntries.add(entry);
    }
    if (groups.size === 0 || typeof this.deliver !== 'function') {
      this.notificationQueue.restore(entries);
      return { ok: false, flushed: 0, messages: 0, delivered: [], failures: [{ channel: 'router', error: 'no delivery channels configured' }] };
    }
    const settings = await resolveDeliverySettings(this.store, this.resolveSecrets);
    const delivered = [];
    const failures = [];
    const retryEntries = [];
    let messages = 0;
    let flushedEntries = 0;
    for (const group of groups.values()) {
      const chunks = buildDigestMessages(group.entries);
      let groupDelivered = 0;
      let groupFailed = false;
      for (let i = 0; i < chunks.length; i += 1) {
        messages += 1;
        const digestTask = {
          id: 'notification_digest',
          title: 'Cron digest',
          channels: group.channels,
          template: '{output}',
          notifyTelegram: false,
          kanbanMode: 'none',
          onlyOnFailure: false,
        };
        const digestRun = {
          runId: `digest_${Date.now().toString(36)}_${messages}`,
          at: Date.now(),
          status: 'success',
          durationMs: 0,
          output: chunks[i],
          error: null,
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
          costUsd: 0,
        };
        try {
          const result = await this.deliver(digestTask, digestRun, settings);
          const deliveredItems = Array.isArray(result?.delivered) ? result.delivered : [];
          const failedItems = Array.isArray(result?.failures) ? result.failures : [];
          groupDelivered += deliveredItems.length;
          if (failedItems.length > 0) groupFailed = true;
          for (const item of deliveredItems) delivered.push({ ...item, chunk: messages });
          for (const item of failedItems) failures.push({ ...item, chunk: messages });
        } catch (err) {
          groupFailed = true;
          failures.push({ channel: 'digest', error: (err && err.message) || String(err), chunk: messages });
        }
      }
      if (groupDelivered === 0 || groupFailed) retryEntries.push(...group.entries);
      else flushedEntries += group.entries.length;
    }
    for (const entry of entries) {
      if (!groupedEntries.has(entry)) retryEntries.push(entry);
    }
    if (retryEntries.length > 0) this.notificationQueue.restore(retryEntries);
    return {
      ok: delivered.length > 0 && failures.length === 0,
      flushed: flushedEntries,
      messages,
      delivered,
      failures,
    };
  }

  start() {
    this.isStopped = false;
    this.generation = (this.generation || 0) + 1;
    if (this.resumeWatchers && this.resumeWatchers.size > 0) this.stopAllResumeWatchers();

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
      if (task.status !== 'active') {
        if (task.interruptedRun) {
          delete task.interruptedRun;
          try { this.store.set(task); } catch (err) { noteSuppressed('clear-interrupted-marker-inactive', err); }
        }
        continue;
      }
      const marker = task.interruptedRun;
      if (marker !== undefined) {
        const valid = marker && typeof marker === 'object'
          && typeof marker.runId === 'string' && marker.runId
          && Number.isFinite(Number(marker.startedAt))
          && typeof marker.sessionId === 'string' && marker.sessionId;
        if (valid) {
          const normalized = { ...marker, startedAt: Number(marker.startedAt) };
          // A persisted in-flight marker means the task really started and the
          // old host died mid-run. Never infer 'missed' for it: leave the
          // outcome to the resumed session's real turn/end (or timeout->error).
          task.lastStatus = 'interrupted';
          task.lastRunAt = normalized.startedAt;
          task.lastDurationMs = 0;
          try { this.store.set(task); } catch (err) { noteSuppressed('mark-interrupted-task', err); }
          if (!task.oneShot) this.scheduleTask(task);
          this.armResumedRunRecovery(task.id, normalized);
          continue;
        }
        delete task.interruptedRun;
        try { this.store.set(task); } catch (err) { noteSuppressed('clear-invalid-interrupted-marker', err); }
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
    this.startNotificationDigestTimer();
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
  // the same session (session-auto-resume). Only persisted in-flight markers
  // are considered; success is never guessed from missing logs.
  armResumedRunRecovery(taskId, marker) {
    if (!this.resumeWatchers) this.resumeWatchers = new Map();
    const existing = this.resumeWatchers.get(taskId);
    if (existing && existing.marker && existing.marker.runId === marker.runId) return;
    if (existing) this.stopResumeWatcher(taskId);
    const live = this.store.get(taskId) || {};
    const timeoutMs = Number.isFinite(Number(marker.timeoutMs)) && Number(marker.timeoutMs) > 0
      ? Number(marker.timeoutMs)
      : Math.max(1, Number(live.timeoutSeconds) || 1800) * 1000;
    const startedAt = Number(marker.startedAt);
    // If the restart happened after the original deadline, grant a short grace
    // window so the host's auto-resume has a chance to deliver its turn/end.
    const deadline = Math.max(startedAt + timeoutMs, Date.now() + Math.min(timeoutMs, 60_000));
    const roots = this.sessionsDir ? [this.sessionsDir, ...resolveSessionRoots()] : undefined;
    let inspector;
    try {
      inspector = new ResumedSessionInspector({ sessionId: marker.sessionId, startedAt, roots });
    } catch (err) {
      logger.warn('[dsh-cron] could not initialize resumed-run inspector:', (err && err.message) || err);
      return;
    }
    const state = { marker, timer: null, inspector };
    const tick = () => {
      Promise.resolve()
        .then(() => this.reconcileResumedRun(taskId, marker, deadline, inspector))
        .catch((err) => logger.warn(`[dsh-cron] resume reconciliation error for ${taskId}:`, (err && err.message) || err));
    };
    state.timer = setInterval(tick, this.resumePollMs || 5000);
    if (typeof state.timer.unref === 'function') state.timer.unref();
    this.resumeWatchers.set(taskId, state);
    tick();
  }

  stopResumeWatcher(taskId) {
    if (!this.resumeWatchers) return;
    const watcher = this.resumeWatchers.get(taskId);
    if (!watcher) return;
    if (watcher.timer) clearInterval(watcher.timer);
    this.resumeWatchers.delete(taskId);
  }

  stopAllResumeWatchers() {
    if (!this.resumeWatchers) return;
    for (const watcher of this.resumeWatchers.values()) {
      if (watcher && watcher.timer) clearInterval(watcher.timer);
    }
    this.resumeWatchers.clear();
  }

  reconcileResumedRun(taskId, marker, deadline, inspector) {
    if (this.isStopped) { this.stopResumeWatcher(taskId); return; }
    const live = this.store.get(taskId);
    const currentMarker = live && live.interruptedRun;
    if (!currentMarker || currentMarker.runId !== marker.runId || currentMarker.sessionId !== marker.sessionId) {
      this.stopResumeWatcher(taskId);
      return;
    }
    const history = this.store.history;
    const runs = history && typeof history.get === 'function' ? history.get(taskId) : null;
    const existing = Array.isArray(runs) ? runs.find((run) => run && run.id === marker.runId) : null;
    if (existing && !['uncertain', 'running', 'queued'].includes(existing.status)) {
      // A user (or another path) resolved the record while we waited: never
      // overwrite or duplicate that outcome.
      delete live.interruptedRun;
      try { this.store.set(live); } catch (err) { noteSuppressed('clear-reconciled-marker', err); }
      this.stopResumeWatcher(taskId);
      return;
    }
    let result = null;
    const observed = inspector.inspect();
    if (observed && (observed.state === 'completed' || observed.state === 'failed')) result = observed;
    else if (Date.now() >= deadline) {
      result = {
        state: 'failed',
        status: 'error',
        finishedAt: Date.now(),
        error: 'Interrupted by host restart; no resumed completion observed before timeout',
      };
    } else {
      return;
    }
    this.finalizeResumedRun(taskId, marker, result);
  }

  finalizeResumedRun(taskId, marker, result) {
    try {
      const live = this.store.get(taskId);
      if (!live) return;
      const currentMarker = live.interruptedRun;
      if (!currentMarker || currentMarker.runId !== marker.runId) return;
      const ok = result.status === 'success';
      const finishedAt = Number(result.finishedAt) || Date.now();
      const startedAt = Number(marker.startedAt) || finishedAt;
      const durationMs = Math.max(0, finishedAt - startedAt);
      const errorText = ok ? null : (result.error || 'Interrupted by host restart; resumed run did not complete');
      const runInfo = {
        runId: marker.runId,
        at: startedAt,
        status: ok ? 'success' : 'error',
        durationMs,
        output: ok ? String(result.output || '') : '',
        error: errorText,
        usage: result.usage || { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
        costUsd: 0,
        sessionId: marker.sessionId || null,
        model: live.model || '',
        stages: [
          { name: 'queue', status: 'success', durationMs: 0 },
          { name: 'preflight', status: 'success', durationMs: 0, error: null },
          { name: 'execution', status: ok ? 'success' : 'failed', durationMs, error: errorText },
          { name: 'validation', status: 'skipped', durationMs: 0, error: null },
          { name: 'delivery', status: 'skipped', durationMs: 0, delivered: [], failures: [] },
        ],
        stoppedReason: ok ? 'Completed after automatic resume following host restart' : errorText,
        resumedAfterRestart: true,
        interruptedByRestart: true,
        finishedAt,
        interruptedAt: marker.interruptedAt || null,
      };
      delete live.interruptedRun;
      if (typeof this.countRun === 'function') this.countRun(ok ? 'success' : 'error');
      // Record the reconciled outcome first, then drop any pre-reconciliation
      // non-terminal placeholder(s) for the same run id so a recordRun error
      // cannot erase the journal-backed uncertain entry.
      this.store.recordRun(taskId, runInfo);
      const history = this.store.history;
      if (history && typeof history.get === 'function') {
        const runs = history.get(taskId);
        if (Array.isArray(runs)) {
          for (let i = runs.length - 1; i >= 0; i -= 1) {
            const run = runs[i];
            if (run && run.id === marker.runId && run !== runs[0]
              && ['uncertain', 'running', 'queued'].includes(run.status)) {
              runs.splice(i, 1);
            }
          }
        }
      }
      const journal = this.store.durableJournal;
      if (journal && typeof journal.recordLifecycle === 'function') {
        journal.recordLifecycle(marker.runId, taskId, ok ? 'completed' : 'failed', { reason: 'auto_resume_after_restart' });
      }
      const updated = this.store.get(taskId);
      if (updated && updated.oneShot) {
        updated.status = 'completed';
        updated.nextRunAt = null;
        this.store.set(updated);
      }
      if (typeof this.store.flushSync === 'function') this.store.flushSync();
      logger.info(`[dsh-cron] reconciled interrupted run ${marker.runId} of ${taskId}: ${runInfo.status} (${durationMs}ms)`);
    } catch (err) {
      logger.error('[dsh-cron] failed to finalize resumed run:', (err && err.message) || err);
    } finally {
      this.stopResumeWatcher(taskId);
    }
  }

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
      semanticTimeoutMs: this.silentRuleTimeoutMs,
      store: this.store,
      getHistory: (taskId) => (this.store && typeof this.store.getHistory === 'function'
        ? this.store.getHistory(taskId, 20)
        : []),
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
      queue: this.notificationQueue,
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

