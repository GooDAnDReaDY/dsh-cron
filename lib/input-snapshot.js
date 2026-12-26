/**
 * Compact sanitized run input snapshots used by replay/time-travel debug (#535).
 *
 * Snapshots contain the trigger context and rendered prompt needed to reproduce
 * one run in a sandbox. They are bounded to 16 KiB, stripped of secrets before
 * they reach task history, and safe to round-trip through the replay API.
 */
import { sanitizeSecrets } from './session-distiller.js';

export const INPUT_SNAPSHOT_MAX_BYTES = 16 * 1024;
export const INPUT_SNAPSHOT_MAX_STRING = 4000;
const SENSITIVE_KEY_PATTERN = /(token|secret|password|passwd|pwd|api[_-]?key|apikey|authorization|cookie|private[_-]?key|access[_-]?key|client[_-]?secret)/i;
const SENSITIVE_HEADER_PATTERN = /(authorization|cookie|set-cookie|token|secret|api[_-]?key|signature|credential)/i;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function scrubString(value) {
  const raw = String(value == null ? '' : value);
  // Bound before regex scanning: snapshots never keep more than 4000 chars, and
  // running the secret sanitizer over megabyte inputs is needlessly expensive.
  const input = raw.length > INPUT_SNAPSHOT_MAX_STRING ? raw.slice(0, INPUT_SNAPSHOT_MAX_STRING) : raw;
  const cleaned = sanitizeSecrets(input).text;
  return raw.length > INPUT_SNAPSHOT_MAX_STRING ? cleaned + '…' : cleaned;
}

export function sanitizeSnapshotValue(value, options = {}, depth = 0) {
  const inHeaders = Boolean(options.headers);
  if (depth > 8) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return scrubString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => sanitizeSnapshotValue(item, { headers: false }, depth + 1));
  }
  if (!isPlainObject(value)) return scrubString(String(value));
  const out = {};
  let count = 0;
  for (const key of Object.keys(value)) {
    if (count >= 100) break;
    count += 1;
    const k = String(key);
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (inHeaders && SENSITIVE_HEADER_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      // Keep benign references and non-string values (flags/counters), redact
      // bare credential-looking values.
      const v = value[key];
      if (typeof v === 'string' && v.trim() && !v.trim().startsWith('credential://')
        && !/^\$?[A-Z][A-Z0-9_]{2,}$/.test(v.trim())) {
        out[k] = '[REDACTED]';
        continue;
      }
    }
    const childIsHeaders = k.toLowerCase() === 'headers';
    out[k] = sanitizeSnapshotValue(value[key], { headers: childIsHeaders }, depth + 1);
  }
  return out;
}

function truncateStringsDeep(value, maxLen) {
  if (typeof value === 'string') return value.length > maxLen ? value.slice(0, maxLen) + '…' : value;
  if (Array.isArray(value)) return value.map((item) => truncateStringsDeep(item, maxLen));
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) out[key] = truncateStringsDeep(value[key], maxLen);
    return out;
  }
  return value;
}

function snapshotBytes(snapshot) {
  try {
    return Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
  } catch (_err) {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** Enforce the byte budget while keeping the snapshot valid JSON and useful. */
export function enforceSnapshotLimit(snapshot, maxBytes = INPUT_SNAPSHOT_MAX_BYTES) {
  let out = snapshot;
  if (snapshotBytes(out) <= maxBytes) return out;
  out = { ...truncateStringsDeep(out, 1000), truncated: true };
  if (snapshotBytes(out) <= maxBytes) return out;
  out = {
    ...out,
    webhookPayload: out.webhookPayload ? truncateStringsDeep(out.webhookPayload, 300) : out.webhookPayload,
    prevOutputs: out.prevOutputs ? truncateStringsDeep(out.prevOutputs, 300) : {},
    prevOutput: typeof out.prevOutput === 'string' ? out.prevOutput.slice(0, 300) : '',
    renderedPrompt: typeof out.renderedPrompt === 'string' ? out.renderedPrompt.slice(0, 3000) : '',
  };
  if (snapshotBytes(out) <= maxBytes) return out;
  return {
    triggerType: out.triggerType || 'manual',
    webhookPayload: null,
    fileEvent: out.fileEvent || null,
    prevOutputs: {},
    prevOutput: '',
    stateSnapshot: truncateStringsDeep(out.stateSnapshot || {}, 200),
    renderedPrompt: typeof out.renderedPrompt === 'string' ? out.renderedPrompt.slice(0, 4000) : '',
    truncated: true,
  };
}

export function determineTriggerType(options = {}) {
  if (typeof options.trigger === 'string' && options.trigger.trim()) return options.trigger.trim().slice(0, 80);
  if (options.triggeredBy === 'webhook' || options.webhook) return 'webhook';
  if (options.fileEvent || options.filePath) return 'fileWatch';
  if (options.wakeTrigger && typeof options.wakeTrigger === 'object') {
    return `wakeTrigger:${String(options.wakeTrigger.type || 'unknown')}`.slice(0, 80);
  }
  if (options.approvedBy) return 'approval';
  if (options.isRetry) return 'retry';
  if (options.isAdaptive) return 'adaptive';
  return 'manual';
}

/** Build the sanitized, bounded input snapshot for a run. */
export function buildInputSnapshot(task, options = {}, resolvedTask = null) {
  const hasFile = options.filePath !== undefined || options.fileName !== undefined || options.fileEvent !== undefined;
  const snapshot = {
    triggerType: determineTriggerType(options),
    webhookPayload: options.webhook && typeof options.webhook === 'object'
      ? sanitizeSnapshotValue({
        body: options.webhook.body ?? null,
        raw: options.webhook.raw ?? null,
        headers: options.webhook.headers ?? {},
        query: options.webhook.query ?? {},
      })
      : null,
    fileEvent: hasFile
      ? {
        event: options.fileEvent != null ? scrubString(options.fileEvent) : '',
        path: options.filePath != null ? scrubString(options.filePath) : '',
        name: options.fileName != null ? scrubString(options.fileName) : '',
        size: Number.isFinite(Number(options.fileSize)) ? Number(options.fileSize) : null,
      }
      : null,
    prevOutputs: options.prevOutputs && typeof options.prevOutputs === 'object'
      ? sanitizeSnapshotValue(options.prevOutputs)
      : {},
    prevOutput: options.prevOutput != null ? scrubString(options.prevOutput) : '',
    prevTaskId: options.prevTaskId != null ? scrubString(options.prevTaskId) : '',
    prevStatus: options.prevStatus != null ? scrubString(options.prevStatus) : '',
    stateSnapshot: options.state && typeof options.state === 'object'
      ? sanitizeSnapshotValue(options.state)
      : {},
    renderedPrompt: scrubString(
      resolvedTask && typeof resolvedTask === 'object'
        ? (resolvedTask.prompt || resolvedTask.script || resolvedTask.command || resolvedTask.url || '')
        : (task && task.prompt) || '',
    ),
  };
  if (options.wakeTrigger && typeof options.wakeTrigger === 'object') {
    snapshot.wakeTrigger = sanitizeSnapshotValue(options.wakeTrigger);
  }
  return enforceSnapshotLimit(snapshot);
}

/** Validate and sanitize a user-edited snapshot from the replay API. */
export function normalizeReplaySnapshot(raw) {
  if (raw === undefined || raw === null) return { ok: true, snapshot: null };
  if (!isPlainObject(raw)) return { ok: false, error: 'inputSnapshot must be a JSON object' };
  const sanitized = {};
  const allowed = ['triggerType', 'webhookPayload', 'fileEvent', 'prevOutputs', 'prevOutput', 'prevTaskId', 'prevStatus', 'stateSnapshot', 'renderedPrompt', 'wakeTrigger'];
  for (const key of allowed) {
    if (raw[key] !== undefined) sanitized[key] = sanitizeSnapshotValue(raw[key]);
  }
  if (sanitized.triggerType !== undefined && typeof sanitized.triggerType !== 'string') {
    return { ok: false, error: 'inputSnapshot.triggerType must be a string' };
  }
  if (sanitized.prevOutputs !== undefined && !isPlainObject(sanitized.prevOutputs)) {
    return { ok: false, error: 'inputSnapshot.prevOutputs must be an object' };
  }
  if (sanitized.stateSnapshot !== undefined && !isPlainObject(sanitized.stateSnapshot)) {
    return { ok: false, error: 'inputSnapshot.stateSnapshot must be an object' };
  }
  if (raw.webhookPayload !== undefined && raw.webhookPayload !== null && !isPlainObject(raw.webhookPayload)) {
    return { ok: false, error: 'inputSnapshot.webhookPayload must be an object or null' };
  }
  if (raw.fileEvent !== undefined && raw.fileEvent !== null && !isPlainObject(raw.fileEvent)) {
    return { ok: false, error: 'inputSnapshot.fileEvent must be an object or null' };
  }
  const snapshot = enforceSnapshotLimit({
    triggerType: typeof sanitized.triggerType === 'string' && sanitized.triggerType.trim() ? sanitized.triggerType.trim().slice(0, 80) : 'manual',
    webhookPayload: sanitized.webhookPayload ?? null,
    fileEvent: sanitized.fileEvent ?? null,
    prevOutputs: sanitized.prevOutputs || {},
    prevOutput: typeof sanitized.prevOutput === 'string' ? sanitized.prevOutput : '',
    prevTaskId: typeof sanitized.prevTaskId === 'string' ? sanitized.prevTaskId : '',
    prevStatus: typeof sanitized.prevStatus === 'string' ? sanitized.prevStatus : '',
    stateSnapshot: sanitized.stateSnapshot || {},
    renderedPrompt: typeof sanitized.renderedPrompt === 'string' ? sanitized.renderedPrompt : '',
    ...(sanitized.wakeTrigger && typeof sanitized.wakeTrigger === 'object' ? { wakeTrigger: sanitized.wakeTrigger } : {}),
  });
  return { ok: true, snapshot };
}

/** Convert a stored snapshot into interpolation/trigger options for replay. */
export function snapshotToRunOptions(snapshot) {
  const s = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const file = s.fileEvent && typeof s.fileEvent === 'object' ? s.fileEvent : null;
  const options = {
    trigger: s.triggerType || 'manual',
    state: s.stateSnapshot && typeof s.stateSnapshot === 'object' ? s.stateSnapshot : {},
    prevOutputs: s.prevOutputs && typeof s.prevOutputs === 'object' ? s.prevOutputs : {},
    prevOutput: typeof s.prevOutput === 'string' ? s.prevOutput : '',
    prevTaskId: typeof s.prevTaskId === 'string' ? s.prevTaskId : '',
    prevStatus: typeof s.prevStatus === 'string' ? s.prevStatus : '',
  };
  if (s.webhookPayload && typeof s.webhookPayload === 'object') options.webhook = s.webhookPayload;
  if (file) {
    options.fileEvent = file.event || '';
    options.filePath = file.path || '';
    options.fileName = file.name || '';
    if (file.size !== null && file.size !== undefined) options.fileSize = file.size;
  }
  if (s.wakeTrigger && typeof s.wakeTrigger === 'object') options.wakeTrigger = s.wakeTrigger;
  return options;
}
