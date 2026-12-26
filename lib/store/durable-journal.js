import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logger.js';
import { bestEffort } from '../best-effort.js';

/**
 * States for durable task execution lifecycle (#317)
 */
export const JOURNAL_STATES = {
  QUEUED: 'queued',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNCERTAIN: 'uncertain',
};

const TERMINAL_STATES = new Set([
  JOURNAL_STATES.COMPLETED,
  JOURNAL_STATES.FAILED,
  JOURNAL_STATES.CANCELLED,
  JOURNAL_STATES.UNCERTAIN,
]);

const JOURNAL_FILE = 'run-journal.jsonl';
const JOURNAL_KEEP_MS = 7 * 24 * 3600 * 1000;
const JOURNAL_MAX_LINES = 4000;

/**
 * Append-only run journal (#317, growth pack).
 *
 * The journal used to ride the debounced store writer: a crash inside the
 * debounce window lost the QUEUED record entirely, so recovery had nothing to
 * mark uncertain and a run could silently re-execute. It now has its own
 * append-only file next to the store, and every event is fsync'd before the
 * run proceeds. Journal failures never break a run — the store record still
 * exists, the journal only improves crash recovery.
 */
export class DurableJournal {
  constructor(store) {
    this.store = store;
    this.journalPath = path.join(path.dirname(store.filePath), JOURNAL_FILE);
    this._delivered = new Map();
    this._journalDisabled = false;
    this._appendedSinceCompact = 0;
  }

  /**
   * Generates a deterministic idempotency key for a task run
   */
  generateIdempotencyKey(taskId, scheduleTick) {
    const raw = `${taskId}:${scheduleTick || Date.now()}`;
    return 'idem_' + createHash('sha256').update(raw).digest('hex').slice(0, 24);
  }

  /**
   * Checks whether a run with this idempotency key was already completed
   */
  isIdempotencyKeyExecuted(taskId, idempotencyKey) {
    if (!idempotencyKey) return null;
    const history = this.store.getHistory(taskId) || [];
    return history.find(
      (r) => r.idempotencyKey === idempotencyKey &&
             (r.status === JOURNAL_STATES.COMPLETED || r.status === 'success')
    ) || null;
  }

  /** Append one event to the side file and fsync it. Best-effort by design. */
  _append(entry) {
    if (this._journalDisabled) return false;
    try {
      const dir = path.dirname(this.journalPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const fd = fs.openSync(this.journalPath, 'a', 0o600);
      try {
        fs.writeSync(fd, JSON.stringify({ v: 1, ...entry }) + '\n');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      this._appendedSinceCompact += 1;
      if (this._appendedSinceCompact >= JOURNAL_MAX_LINES) {
        this._appendedSinceCompact = 0;
        this.compactJournal();
      }
      return true;
    } catch (err) {
      // A broken journal path must not take the scheduler down; warn once.
      this._journalDisabled = true;
      logger.warn(`[dsh-cron] run journal unavailable at "${this.journalPath}" (${err.message}); crash recovery falls back to the store`);
      return false;
    }
  }

  /** Read every parseable journal entry (corrupt lines are skipped). */
  _readEntries() {
    try {
      if (!fs.existsSync(this.journalPath)) return [];
      const raw = fs.readFileSync(this.journalPath, 'utf-8');
      const entries = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object' && parsed.runId) entries.push(parsed);
        } catch (parseErr) {
          // A torn final line after a crash is expected; skip it.
          logger.debug?.('[dsh-cron] skipped torn journal line:', parseErr);
        }
      }
      return entries;
    } catch (err) {
      logger.warn(`[dsh-cron] could not read the run journal: ${err.message}`);
      return [];
    }
  }

  /**
   * Pre-allocates a durable run entry before execution starts (#317)
   */
  createRunRecord(taskId, { idempotencyKey, chainRunId, trigger = 'scheduler', scheduleTick } = {}) {
    const runId = 'run_' + randomUUID().replace(/-/g, '').slice(0, 16);
    const key = idempotencyKey || this.generateIdempotencyKey(taskId, scheduleTick);

    const record = {
      id: runId,
      taskId,
      at: Date.now(),
      status: JOURNAL_STATES.QUEUED,
      trigger,
      idempotencyKey: key,
      chainRunId: chainRunId || null,
      stages: [
        { name: 'queue', status: 'success', startedAt: Date.now(), finishedAt: Date.now() },
        { name: 'preflight', status: 'pending' },
        { name: 'execution', status: 'pending' },
        { name: 'validation', status: 'pending' },
        { name: 'delivery', status: 'pending' },
      ],
      stoppedReason: null,
      createdAt: Date.now(),
    };

    this._append({
      e: 'queued',
      at: record.at,
      runId,
      taskId,
      state: JOURNAL_STATES.QUEUED,
      trigger,
      idempotencyKey: key,
      chainRunId: record.chainRunId,
    });

    // Record initial queued entry into history/store
    this.store.recordRun(taskId, record);
    return record;
  }

  /**
   * Transitions a run record to a new state and updates history entry
   */
  transition(taskId, runId, toState, metadata = {}) {
    const runs = this.store.history.get(taskId) || [];
    const index = runs.findIndex((r) => r.id === runId);
    if (index === -1) {
      // A real scheduler run writes its history entry only on completion;
      // still journal the terminal state so recovery/compaction sees it.
      this._append({ e: 'state', at: Date.now(), runId, taskId, state: toState });
      return null;
    }

    const existing = runs[index];
    const updated = {
      ...existing,
      ...metadata,
      status: toState,
      updatedAt: Date.now(),
    };

    if (TERMINAL_STATES.has(toState)) {
      updated.finishedAt = Date.now();
      if (updated.startedAt && !updated.durationMs) {
        updated.durationMs = updated.finishedAt - updated.startedAt;
      }
    }

    runs[index] = updated;
    this.store.history.set(taskId, runs);
    this.store.scheduleSave(50);

    this._append({ e: 'state', at: Date.now(), runId, taskId, state: toState });
    return updated;
  }

  /**
   * Append a lifecycle event for an actual scheduler run without touching
   * history: queued/running events let crash recovery know a run was in
   * flight even before its completion entry is written.
   */
  recordLifecycle(runId, taskId, state, extra = {}) {
    if (!runId || !taskId || !state) return false;
    return this._append({
      e: 'state',
      at: Date.now(),
      runId: String(runId),
      taskId: String(taskId),
      state: String(state),
      ...extra,
    });
  }

  /** Remember that a channel received this run's report (delivery dedupe). */
  markDelivered(runId, taskId, channel, ok = true) {
    if (!runId || !channel) return;
    let channels = this._delivered.get(runId);
    if (!channels) {
      // Bound the in-memory dedupe cache: the journal is the durable source.
      if (this._delivered.size >= 500) {
        const oldest = this._delivered.keys().next().value;
        if (oldest !== undefined) this._delivered.delete(oldest);
      }
      channels = new Set();
      this._delivered.set(runId, channels);
    }
    if (ok) channels.add(String(channel));
    this._append({ e: 'delivery', at: Date.now(), runId, taskId, channel: String(channel), ok: Boolean(ok) });
  }

  /** Channels that already received this run's report successfully. */
  deliveredChannels(runId) {
    const channels = new Set(this._delivered.get(runId) || []);
    for (const entry of this._readEntries()) {
      if (entry.e === 'delivery' && entry.runId === runId && entry.ok === true && entry.channel) {
        channels.add(String(entry.channel));
      }
    }
    return channels;
  }

  /** True when this run already reached the channel successfully. */
  hasDelivered(runId, channel) {
    if (!runId || !channel) return false;
    const known = this._delivered.get(runId);
    if (known && known.has(String(channel))) return true;
    return this._readEntries().some(
      (entry) => entry.e === 'delivery' && entry.runId === runId && entry.channel === String(channel) && entry.ok === true
    );
  }

  /**
   * Merge journal-only runs into the store history before recovery: a QUEUED
   * or RUNNING record that never reached disk (crash inside the debounce
   * window) still exists in the journal and must be recoverable.
   */
  _rehydrateFromJournal() {
    const entries = this._readEntries();
    if (entries.length === 0) return 0;
    const latest = new Map();
    for (const entry of entries) {
      const prev = latest.get(entry.runId) || {};
      latest.set(entry.runId, {
        state: entry.e === 'queued' ? JOURNAL_STATES.QUEUED : (entry.state || prev.state),
        at: entry.at || prev.at || Date.now(),
        trigger: entry.trigger !== undefined ? entry.trigger : prev.trigger,
        idempotencyKey: entry.idempotencyKey !== undefined ? entry.idempotencyKey : prev.idempotencyKey,
        chainRunId: entry.chainRunId !== undefined ? entry.chainRunId : prev.chainRunId,
        taskId: entry.taskId || prev.taskId,
      });
    }
    let rehydrated = 0;
    for (const [runId, info] of latest.entries()) {
      if (!info.taskId) continue;
      if (info.state !== JOURNAL_STATES.QUEUED && info.state !== JOURNAL_STATES.RUNNING) continue;
      const runs = this.store.history.get(info.taskId) || [];
      if (runs.some((run) => run && run.id === runId)) continue;
      const synthesized = {
        id: runId,
        taskId: info.taskId,
        at: info.at,
        createdAt: info.at,
        status: info.state,
        trigger: info.trigger || 'scheduler',
        idempotencyKey: info.idempotencyKey || null,
        chainRunId: info.chainRunId || null,
        stoppedReason: null,
        recoveredFromJournal: true,
      };
      runs.push(synthesized);
      this.store.history.set(info.taskId, runs);
      rehydrated += 1;
    }
    return rehydrated;
  }

  /** Rewrite the journal with unresolved runs and recent terminal events only. */
  compactJournal({ keepMs = JOURNAL_KEEP_MS, maxLines = JOURNAL_MAX_LINES } = {}) {
    try {
      const entries = this._readEntries();
      if (entries.length <= maxLines) return false;
      const cutoff = Date.now() - keepMs;
      // Latest lifecycle state per run: delivery events carry no state and
      // must not overwrite the terminal status recorded before them.
      const latestState = new Map();
      for (const entry of entries) {
        if (entry.e === 'queued') latestState.set(entry.runId, JOURNAL_STATES.QUEUED);
        else if (entry.e === 'state' && entry.state) latestState.set(entry.runId, entry.state);
      }
      const unresolved = new Set();
      for (const [runId, state] of latestState.entries()) {
        if (!TERMINAL_STATES.has(state)) unresolved.add(runId);
      }
      const unresolvedEntries = entries.filter((entry) => unresolved.has(entry.runId));
      const terminalRecent = entries.filter((entry) => !unresolved.has(entry.runId) && Number(entry.at) >= cutoff);
      const budget = Math.max(0, maxLines - unresolvedEntries.length);
      const keptSet = new Set(unresolvedEntries);
      for (const entry of terminalRecent.slice(-budget)) keptSet.add(entry);
      const kept = entries.filter((entry) => keptSet.has(entry));
      if (kept.length === entries.length) return false;
      const tmp = `${this.journalPath}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600);
      try {
        for (const entry of kept) fs.writeSync(fd, JSON.stringify(entry) + '\n');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.journalPath);
      logger.info(`[dsh-cron] run journal compacted: ${entries.length} → ${kept.length} entries`);
      return true;
    } catch (err) {
      logger.warn(`[dsh-cron] run journal compaction failed: ${err.message}`);
      return false;
    }
  }

  /**
   * Recovers uncompleted / in-flight runs on daemon restart (#317)
   */
  recoverPendingRuns(scheduler) {
    const recovered = { uncertain: [], requeued: [], rehydrated: 0 };
    recovered.rehydrated = this._rehydrateFromJournal();
    const tasks = this.store.list();

    for (const task of tasks) {
      const history = this.store.history.get(task.id) || [];
      let historyChanged = false;

      for (let i = 0; i < history.length; i++) {
        const run = history[i];
        if (run.status === JOURNAL_STATES.RUNNING) {
          // Crash during execution -> transition to UNCERTAIN to prevent blind rerun
          history[i] = {
            ...run,
            status: JOURNAL_STATES.UNCERTAIN,
            stoppedReason: 'interrupted_by_restart',
            uncertainAt: Date.now(),
          };
          historyChanged = true;
          this.recordLifecycle(run.id, task.id, JOURNAL_STATES.UNCERTAIN, { reason: 'interrupted_by_restart' });
          recovered.uncertain.push({ taskId: task.id, runId: run.id });
        } else if (run.status === JOURNAL_STATES.QUEUED) {
          // Queued run that didn't start yet: if task is still active and recent (<1 hour), re-enqueue
          const ageMs = Date.now() - (run.createdAt || run.at);
          let requeued = false;
          if (task.status === 'active' && ageMs < 3600000 && scheduler && typeof scheduler.runTask === 'function') {
            scheduler.queue = scheduler.queue || [];
            // drainQueue expects the same { taskId, options, priority,
            // queuedAt } shape the overlap queue pushes; a bare task-id string
            // was treated as stale and spliced out, so recovered runs never
            // executed (audit 2026-11-29).
            if (!scheduler.queue.some((item) => (item && item.taskId) === task.id)) {
              scheduler.queue.push({ taskId: task.id, options: {}, priority: task.priority !== undefined ? task.priority : 5, queuedAt: Date.now() });
              recovered.requeued.push({ taskId: task.id, runId: run.id });
              requeued = true;
            }
          }
          // The queued journal record is terminal now: it was either handed to
          // the queue (a fresh run id will execute) or expired. Leaving it
          // QUEUED would requeue it again on every restart.
          history[i] = {
            ...run,
            status: JOURNAL_STATES.CANCELLED,
            stoppedReason: requeued ? 'Requeued after restart' : 'Queued run expired or cancelled across restart',
          };
          historyChanged = true;
          this.recordLifecycle(run.id, task.id, JOURNAL_STATES.CANCELLED, { reason: history[i].stoppedReason });
        }
      }

      if (historyChanged) {
        this.store.scheduleSave(50);
      }
    }

    bestEffort('journal-compaction', () => this.compactJournal(), logger);
    return recovered;
  }

  /**
   * Manually resolves an uncertain run record (#317)
   */
  resolveUncertain(taskId, runId, { decision, note, resolvedBy = 'user' } = {}) {
    const runs = this.store.history.get(taskId) || [];
    const index = runs.findIndex((r) => r.id === runId);
    if (index === -1) return { ok: false, error: 'Run not found' };

    const run = runs[index];
    if (run.status !== JOURNAL_STATES.UNCERTAIN) {
      return { ok: false, error: `Run is in status "${run.status}", not uncertain` };
    }

    let nextStatus = JOURNAL_STATES.FAILED;
    if (decision === 'completed' || decision === 'mark_completed') nextStatus = JOURNAL_STATES.COMPLETED;
    else if (decision === 'failed' || decision === 'mark_failed') nextStatus = JOURNAL_STATES.FAILED;
    else if (decision === 'cancel' || decision === 'cancelled') nextStatus = JOURNAL_STATES.CANCELLED;

    const resolved = {
      ...run,
      status: nextStatus,
      stoppedReason: `Uncertain run resolved by ${resolvedBy}: ${note || decision}`,
      resolvedBy,
      resolvedAt: Date.now(),
    };

    runs[index] = resolved;
    this.store.history.set(taskId, runs);
    this.store.scheduleSave(50);
    this._append({ e: 'state', at: Date.now(), runId, taskId, state: nextStatus });
    return { ok: true, run: resolved };
  }
}
