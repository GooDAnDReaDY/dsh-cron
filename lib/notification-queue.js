/**
 * Notification batching and alert escalation helpers (issue #536).
 *
 * Non-critical notifications can be accumulated in a persistent FIFO queue
 * (digest mode or quiet hours) and flushed later as one grouped digest.
 * Escalation decides when a failure is noisy enough to notify and when a
 * recovery message should be sent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Cron } from 'croner';
import { logger } from './logger.js';
import { bestEffort } from './best-effort.js';
import { parseHoursRange, getTimeInTimezone } from './work-windows.js';
import { isFailureStatus } from './channels.js';

export const NOTIFICATION_QUEUE_CAP = 200;
// Stays under Discord/Slack/Telegram message limits and the 2000-char output
// field cap of the template engine so digest chunks are never truncated.
export const DIGEST_MAX_CHARS = 1800;

export function normalizeDeliveryMode(value) {
  return String(value || '').trim().toLowerCase() === 'digest' ? 'digest' : 'immediate';
}

/** Task-level override: empty string means inherit the global setting. */
export function normalizeTaskDeliveryMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return mode === 'digest' ? 'digest' : (mode === 'immediate' ? 'immediate' : '');
}

export function normalizeQuietHours(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return parseHoursRange(trimmed) ? trimmed : '';
}

export function normalizeDigestSchedule(value) {
  const raw = String(value || '').trim();
  const lower = raw.toLowerCase();
  if (!raw) return '';
  if (lower === 'hourly') return '0 * * * *';
  if (lower === 'daily') return '0 9 * * *';
  if (lower === 'weekly') return '0 9 * * 1';
  return raw;
}

export function isInQuietHours(quietHours, date = new Date(), timezone = '') {
  const parsed = parseHoursRange(normalizeQuietHours(quietHours));
  if (!parsed) return false;
  const { currentMinute } = getTimeInTimezone(date, timezone);
  if (parsed.spansMidnight) return currentMinute >= parsed.startMinute || currentMinute < parsed.endMinute;
  return currentMinute >= parsed.startMinute && currentMinute < parsed.endMinute;
}

export function nextQuietHoursEnd(quietHours, timezone = '', from = new Date()) {
  const parsed = parseHoursRange(normalizeQuietHours(quietHours));
  if (!parsed) return null;
  const start = from instanceof Date ? from : new Date(from);
  for (let m = 1; m <= 1440; m += 1) {
    const candidate = new Date(start.getTime() + m * 60000);
    const { currentMinute } = getTimeInTimezone(candidate, timezone);
    if (currentMinute === parsed.endMinute) return candidate.getTime();
  }
  return null;
}

export function nextDigestRunAt(schedule, timezone = '', from = new Date()) {
  const pattern = normalizeDigestSchedule(schedule);
  if (!pattern) return null;
  let job = null;
  try {
    job = new Cron(pattern, { ...(timezone ? { timezone } : {}) }, () => {});
    const next = job.nextRun(from);
    return next ? next.getTime() : null;
  } catch (err) {
    logger.warn('[dsh-cron] invalid digestSchedule:', (err && err.message) || err);
    return null;
  } finally {
    if (job) bestEffort('digest-schedule-stop', () => job.stop());
  }
}

/** Next timestamp (ms) at which the digest queue should be flushed. */
export function nextDigestTime(settings = {}, from = new Date()) {
  const tz = String(settings.defaultTimezone || '').trim();
  const quietEnd = normalizeQuietHours(settings.quietHours)
    ? nextQuietHoursEnd(settings.quietHours, tz, from)
    : null;
  const scheduled = normalizeDigestSchedule(settings.digestSchedule)
    ? nextDigestRunAt(settings.digestSchedule, tz, from)
    : null;
  if (quietEnd && scheduled) return Math.min(quietEnd, scheduled);
  return scheduled || quietEnd;
}

export function normalizeEscalationConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const notifyRaw = Number(raw.notifyAfterFailures);
  const notifyAfterFailures = Number.isFinite(notifyRaw) && notifyRaw >= 1 ? Math.floor(notifyRaw) : 1;
  const urgentRaw = Number(raw.urgentAfterFailures);
  const urgentAfterFailures = Number.isFinite(urgentRaw) && urgentRaw >= 1
    ? Math.max(notifyAfterFailures, Math.floor(urgentRaw))
    : null;
  return {
    notifyAfterFailures,
    urgentAfterFailures,
    notifyOnRecovery: Boolean(raw.notifyOnRecovery),
  };
}

export function escalationConfigFor(task) {
  return normalizeEscalationConfig(task && task.escalation) || {
    notifyAfterFailures: 1,
    urgentAfterFailures: null,
    notifyOnRecovery: false,
  };
}

/**
 * Decide whether the current outcome notifies, is suppressed, becomes urgent
 * (bypasses quiet hours/digest), or is a recovery notification.
 */
export function evaluateEscalation({ task, status, previousFailures = 0 }) {
  const config = escalationConfigFor(task);
  const prev = Math.max(0, Number(previousFailures) || 0);
  if (!isFailureStatus(status)) {
    if (config.notifyOnRecovery && prev > 0) {
      return { action: 'recover', consecutiveFailures: 0, recoveryFailures: prev, urgent: true, recovery: true, config };
    }
    return { action: 'notify', consecutiveFailures: 0, urgent: false, recovery: false, config };
  }
  const consecutiveFailures = prev + 1;
  if (consecutiveFailures < config.notifyAfterFailures) {
    return { action: 'suppress', consecutiveFailures, urgent: false, recovery: false, config };
  }
  return {
    action: 'notify',
    consecutiveFailures,
    urgent: Boolean(config.urgentAfterFailures && consecutiveFailures >= config.urgentAfterFailures),
    recovery: false,
    config,
  };
}

function digestBucket(status) {
  if (status === 'success') return 'ok';
  if (isFailureStatus(status)) return 'fail';
  return 'warn';
}

function oneLineSummary(entry) {
  const raw = entry && entry.error ? entry.error : (entry && entry.output) || '';
  return String(raw).replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** Build one or more digest messages grouped by task and status. */
export function buildDigestMessages(entries, { maxChars = DIGEST_MAX_CHARS } = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && typeof e === 'object') : [];
  if (list.length === 0) return [];
  const limit = Number(maxChars) > 100 ? Math.floor(Number(maxChars)) : DIGEST_MAX_CHARS;
  let totalCost = 0;
  const groups = new Map();
  for (const entry of list) {
    totalCost += Number(entry.costUsd) || 0;
    const bucket = digestBucket(entry.status);
    const taskId = String(entry.taskId || entry.taskTitle || 'task');
    const key = `${taskId}|${bucket}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        taskId,
        title: String(entry.taskTitle || entry.title || taskId),
        bucket,
        count: 0,
        costUsd: 0,
        lastSummary: '',
      };
      groups.set(key, group);
    }
    group.count += 1;
    group.costUsd += Number(entry.costUsd) || 0;
    const summary = oneLineSummary(entry);
    if (summary) group.lastSummary = summary;
  }
  const header = `📊 Cron digest — ${list.length} event(s) · total cost $${totalCost.toFixed(4)}`;
  const blocks = [[header]];
  const emoji = { ok: '✅ OK', warn: '⚠️ Warn', fail: '❌ Failed' };
  for (const group of groups.values()) {
    const taskLine = `${emoji[group.bucket] || '⚠️ Warn'} ${group.title} — ${group.count} run(s)` +
      (group.costUsd > 0 ? ` · $${group.costUsd.toFixed(4)}` : '');
    blocks.push(group.lastSummary ? [taskLine, `   ${group.lastSummary}`] : [taskLine]);
  }
  const chunks = [];
  let cur = '';
  const pushLine = (rawLine) => {
    const line = rawLine.length > limit ? rawLine.slice(0, Math.max(0, limit - 1)) + '…' : rawLine;
    if (!cur) {
      cur = line;
    } else if (cur.length + 1 + line.length <= limit) {
      cur += '\n' + line;
    } else {
      chunks.push(cur);
      cur = line;
    }
  };
  for (const block of blocks) {
    const blockLines = block.map((line) => (line.length > limit ? line.slice(0, Math.max(0, limit - 1)) + '…' : line));
    const blockLen = blockLines.reduce((sum, line) => sum + line.length, 0) + Math.max(0, blockLines.length - 1);
    if (cur && cur.length + 1 + blockLen > limit) {
      chunks.push(cur);
      cur = '';
    }
    for (const line of blockLines) pushLine(line);
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function normalizeQueueEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: String(raw.id || `notif_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`),
    at: Number(raw.at) || Date.now(),
    taskId: String(raw.taskId || ''),
    taskTitle: String(raw.taskTitle || raw.title || 'Task').slice(0, 200),
    status: String(raw.status || 'success').slice(0, 40),
    runId: raw.runId ? String(raw.runId).slice(0, 120) : null,
    durationMs: Number(raw.durationMs) || 0,
    costUsd: Number(raw.costUsd) || 0,
    output: String(raw.output || '').slice(0, 500),
    error: raw.error ? String(raw.error).slice(0, 500) : '',
    channels: Array.isArray(raw.channels) ? raw.channels.map((c) => String(c)).slice(0, 20) : [],
    digestAt: Number(raw.digestAt) > 0 ? Number(raw.digestAt) : 0,
  };
}

/**
 * Persistent FIFO notification queue. Writes atomically to filePath so events
 * survive a DSH restart; capped at `cap` entries (oldest are dropped first).
 */
export class NotificationQueueManager {
  constructor({ filePath = null, cap = NOTIFICATION_QUEUE_CAP, log = logger } = {}) {
    this.filePath = filePath || null;
    this.cap = Number(cap) > 0 ? Math.floor(Number(cap)) : NOTIFICATION_QUEUE_CAP;
    this.logger = log;
    this.entries = [];
    this.load();
  }

  load() {
    if (!this.filePath) return;
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
      this.entries = list.map(normalizeQueueEntry).filter(Boolean).slice(-this.cap);
    } catch (err) {
      this.logger.warn('[dsh-cron] notification queue could not be loaded:', (err && err.message) || err);
      this.entries = [];
    }
  }

  persist() {
    if (!this.filePath) return;
    let tmp = null;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: this.entries }), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
      tmp = null;
    } catch (err) {
      this.logger.warn('[dsh-cron] notification queue could not be saved:', (err && err.message) || err);
    } finally {
      if (tmp) bestEffort('notification-queue-unlink-tmp', () => {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }, this.logger);
    }
  }

  enqueue(raw) {
    const entry = normalizeQueueEntry(raw);
    if (!entry) return null;
    this.entries.push(entry);
    if (this.entries.length > this.cap) this.entries.splice(0, this.entries.length - this.cap);
    this.persist();
    return entry;
  }

  list() {
    return this.entries.map((entry) => ({ ...entry }));
  }

  size() {
    return this.entries.length;
  }

  clear() {
    this.entries = [];
    this.persist();
  }

  drain() {
    const out = this.list();
    this.entries = [];
    this.persist();
    return out;
  }

  restore(entries) {
    const incoming = Array.isArray(entries) ? entries.map(normalizeQueueEntry).filter(Boolean) : [];
    this.entries = [...incoming, ...this.entries].slice(-this.cap);
    this.persist();
  }

  replace(entries) {
    const incoming = Array.isArray(entries) ? entries.map(normalizeQueueEntry).filter(Boolean) : [];
    this.entries = incoming.slice(-this.cap);
    this.persist();
  }
}
