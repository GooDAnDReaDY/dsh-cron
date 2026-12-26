/**
 * Per-task persistent key-value state (issue #533).
 *
 * Each scope (`task:<id>` or `shared:<namespace>`) is stored as a small JSON
 * document under `<store-dir>/task-state/`, written atomically (temp file +
 * fsync + rename) so a crash can never leave a half-written state file.
 * Limits, prototype-pollution guards and a raw-secret check run before every
 * write. State is runtime data: it is not part of tasks.json and is removed
 * when its task is deleted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { logger } from '../logger.js';
import { bestEffort } from '../best-effort.js';
import { looksLikeSecret } from '../secrets.js';

export const TASK_STATE_MAX_BYTES = 64 * 1024;
export const TASK_STATE_MAX_KEYS = 100;
export const TASK_STATE_MAX_DEPTH = 8;
export const TASK_STATE_MAX_NODES = 2000;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const STATE_KEY_PREFIX = 'DSH_CRON_STATE_';
const SECRET_KEY_PATTERN = /(^|[_-])(token|secret|password|passwd|pwd|api[_-]?key|apikey|private[_-]?key|access[_-]?key|client[_-]?secret|authorization|cookie)([_-]|$)/i;
const SECRET_KEY_EXACT_PATTERN = /^(?:token|secret|password|passwd|pwd|api[_-]?key|apikey|private[_-]?key|privatekey|access[_-]?key|accesskey|client[_-]?secret|authorization|cookie)$/i;
const SECRET_VALUE_PATTERNS = [
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /(?:^|[^A-Za-z0-9_-])sk-[A-Za-z0-9_-]{8,}/,
  /(?:^|[^A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9_]{8,}/,
  /(?:^|[^A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{8,}/,
  /(?:^|[^A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{8,}/,
  /\bAKIA[0-9A-Z]{12,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
];

export class TaskStateError extends Error {
  constructor(message, code = 'state-invalid', statusCode = 400) {
    super(message);
    this.name = 'TaskStateError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function taskStateScope(taskId) {
  return `task:${validateTaskId(taskId)}`;
}

export function sharedStateScope(namespace) {
  return `shared:${validateSharedNamespace(namespace)}`;
}

export function validateTaskId(taskId) {
  if (typeof taskId !== 'string') throw new TaskStateError('Task id must be a string', 'state-invalid-id');
  const id = taskId.trim();
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) {
    throw new TaskStateError('Task id is invalid for task state', 'state-invalid-id');
  }
  return id;
}

export function validateSharedNamespace(namespace) {
  if (typeof namespace !== 'string') throw new TaskStateError('Shared namespace must be a string', 'state-invalid-namespace');
  const ns = namespace.trim();
  if (!ns || ns.length > 64 || !/^[A-Za-z0-9_.-]+$/.test(ns) || DANGEROUS_KEYS.has(ns)) {
    throw new TaskStateError('Shared namespace must be 1-64 characters of letters, digits, dot, dash or underscore', 'state-invalid-namespace');
  }
  return ns;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function looksLikeSecretValue(value) {
  const s = String(value || '').trim();
  if (!s || s.startsWith('credential://')) return false;
  // Environment-variable style references are pointers, not raw secrets.
  if (/^\$?[A-Z][A-Z0-9_]{2,}$/.test(s)) return false;
  if (SECRET_VALUE_PATTERNS.some((re) => re.test(s))) return true;
  return false;
}

function validateValue(value, depth, counters, keyPath, keyHint = '') {
  counters.nodes += 1;
  if (counters.nodes > TASK_STATE_MAX_NODES) {
    throw new TaskStateError('Task state is too complex (too many values)', 'state-too-complex', 413);
  }
  if (depth > TASK_STATE_MAX_DEPTH) {
    throw new TaskStateError('Task state is nested too deeply', 'state-too-deep', 400);
  }
  if (value === null) return null;
  const t = typeof value;
  if (t === 'string') {
    if (value.length > 16384) {
      throw new TaskStateError(`Task state value at "${keyPath}" is too long (max 16384 characters)`, 'state-value-too-long', 413);
    }
    const trimmed = value.trim();
    const safeRef = trimmed.startsWith('credential://') || /^\$?[A-Z][A-Z0-9_]{2,}$/.test(trimmed);
    const secretKey = Boolean(keyHint && SECRET_KEY_PATTERN.test(keyHint));
    const secretKeyExact = Boolean(keyHint && SECRET_KEY_EXACT_PATTERN.test(keyHint));
    if (looksLikeSecretValue(value)
      || (secretKey && trimmed.length > 0 && !safeRef && (secretKeyExact || looksLikeSecret(trimmed)))) {
      throw new TaskStateError(
        `Task state must not store raw secrets (value at "${keyPath}"); keep credential references in task settings instead`,
        'state-secret',
        400,
      );
    }
    return value;
  }
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TaskStateError(`Task state number at "${keyPath}" must be finite`, 'state-invalid');
    return value;
  }
  if (t === 'boolean') return value;
  if (t === 'undefined' || t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new TaskStateError(`Task state value at "${keyPath}" is not JSON-serializable`, 'state-invalid');
  }
  if (Array.isArray(value)) {
    if (value.length > 1000) {
      throw new TaskStateError(`Task state array at "${keyPath}" is too large`, 'state-too-complex', 413);
    }
    return value.map((item, index) => validateValue(item, depth + 1, counters, `${keyPath}[${index}]`, keyHint));
  }
  if (!isPlainObject(value)) {
    throw new TaskStateError(`Task state value at "${keyPath}" must be a plain JSON value`, 'state-invalid');
  }
  const out = {};
  for (const key of Object.keys(value)) {
    checkStateKey(key, `${keyPath}.${key}`);
    out[key] = validateValue(value[key], depth + 1, counters, `${keyPath}.${key}`, key);
  }
  return out;
}

export function checkStateKey(key, pathLabel = key) {
  if (typeof key !== 'string' || !key) {
    throw new TaskStateError('Task state keys must be non-empty strings', 'state-invalid-key');
  }
  if (key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new TaskStateError(`Task state key "${String(key).slice(0, 40)}" is invalid (max 128 printable characters)`, 'state-invalid-key');
  }
  if (DANGEROUS_KEYS.has(key)) {
    throw new TaskStateError(`Task state key "${key}" is forbidden (prototype pollution guard)`, 'state-prototype-key');
  }
  void pathLabel;
}

/**
 * Validate and clone a state object before it is written or returned.
 * Returns a fresh plain object with only safe own properties.
 */
export function normalizeTaskState(state, options = {}) {
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : TASK_STATE_MAX_BYTES;
  const maxKeys = Number(options.maxKeys) > 0 ? Number(options.maxKeys) : TASK_STATE_MAX_KEYS;
  if (!isPlainObject(state)) {
    throw new TaskStateError('Task state must be a JSON object', 'state-invalid');
  }
  const keys = Object.keys(state);
  if (keys.length > maxKeys) {
    throw new TaskStateError(`Task state has too many keys (${keys.length} > ${maxKeys})`, 'state-too-many-keys', 413);
  }
  const counters = { nodes: 0 };
  const out = {};
  for (const key of keys) {
    checkStateKey(key);
    out[key] = validateValue(state[key], 0, counters, key, key);
  }
  const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
  if (bytes > maxBytes) {
    throw new TaskStateError(`Task state is too large (${bytes} bytes > ${maxBytes} bytes)`, 'state-too-large', 413);
  }
  return out;
}

function cloneJson(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJson);
  const out = {};
  for (const key of Object.keys(value)) out[key] = cloneJson(value[key]);
  return out;
}

function deepMergeState(base, patch) {
  const merged = cloneJson(base);
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (isPlainObject(value) && isPlainObject(merged[key])) {
      merged[key] = deepMergeState(merged[key], value);
    } else {
      merged[key] = cloneJson(value);
    }
  }
  return merged;
}

function scopeFileHash(scope) {
  return createHash('sha256').update(scope).digest('hex').slice(0, 40);
}

function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  bestEffort('chmod-task-state-dir', () => fs.chmodSync(dir, 0o700));
  const rand = randomBytes(6).toString('hex');
  const tmp = `${filePath}.tmp.${process.pid}_${Date.now()}_${rand}`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, JSON.stringify(payload), { encoding: 'utf8' });
    bestEffort('fsync-task-state', () => fs.fsyncSync(fd));
    fs.closeSync(fd);
    fd = null;
    bestEffort('chmod-task-state-tmp', () => fs.chmodSync(tmp, 0o600));
    fs.renameSync(tmp, filePath);
    bestEffort('chmod-task-state-file', () => fs.chmodSync(filePath, 0o600));
  } catch (err) {
    if (fd !== null) bestEffort('close-task-state-tmp', () => fs.closeSync(fd));
    bestEffort('unlink-task-state-tmp', () => fs.unlinkSync(tmp));
    throw err;
  }
}

/** Extract state updates from external runtime output (`DSH_CRON_STATE_...` lines). */
export function extractStateUpdateFromOutput(output) {
  if (typeof output !== 'string' || !output.includes('DSH_CRON_STATE_')) {
    return { output, updates: [], matched: false };
  }
  const updates = [];
  const kept = [];
  const lines = output.split(/\r?\n/);
  let matched = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const marker = trimmed.match(/^DSH_CRON_STATE_(UPDATE|REPLACE|SET):\s*(\{.*\})$/);
    if (!marker) {
      kept.push(line);
      continue;
    }
    matched = true;
    let parsed = null;
    try {
      parsed = JSON.parse(marker[2]);
    } catch (err) {
      logger.warn(`[dsh-cron] ignored malformed task state marker in run output: ${err.message}`);
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('[dsh-cron] ignored task state marker: payload must be a JSON object');
      continue;
    }
    updates.push({ op: marker[1] === 'UPDATE' ? 'merge' : 'replace', state: parsed });
  }
  return { output: matched ? kept.join('\n') : output, updates, matched };
}

export class TaskStateStore {
  constructor(dir, options = {}) {
    this.dir = dir;
    this.maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : TASK_STATE_MAX_BYTES;
    this.maxKeys = Number(options.maxKeys) > 0 ? Number(options.maxKeys) : TASK_STATE_MAX_KEYS;
    this.canWrite = typeof options.canWrite === 'function' ? options.canWrite : null;
    this._cleanOrphanTmp();
  }

  _cleanOrphanTmp() {
    bestEffort('clean-task-state-tmp', () => {
      if (!fs.existsSync(this.dir)) return;
      const cutoff = Date.now() - 10 * 60 * 1000;
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.includes('.tmp.')) continue;
        const full = path.join(this.dir, name);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && stat.mtimeMs < cutoff) fs.unlinkSync(full);
        } catch (cleanupErr) {
          // best effort cleanup
          logger.debug?.('[dsh-cron] task-state tmp cleanup skipped:', cleanupErr);
        }
      }
    });
  }

  _filePath(scope) {
    return path.join(this.dir, `${scopeFileHash(scope)}.json`);
  }

  _ensureWritable() {
    if (this.canWrite && !this.canWrite()) {
      throw new TaskStateError('Task state write blocked: store is in read-only recovery mode', 'state-readonly', 503);
    }
  }

  _readFile(scope) {
    const file = this._filePath(scope);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return { scope, updatedAt: null, state: {} };
      throw err;
    }
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || parsed.scope !== scope || !isPlainObject(parsed.state)) {
        throw new Error('unexpected state document shape');
      }
      const state = normalizeTaskState(parsed.state, { maxBytes: this.maxBytes, maxKeys: this.maxKeys });
      return {
        scope,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        state,
      };
    } catch (err) {
      logger.warn(`[dsh-cron] ignoring unreadable task state file for ${scope}: ${err.message}`);
      return { scope, updatedAt: null, state: {} };
    }
  }

  getState(scope) {
    return this._readFile(scope).state;
  }

  getStateWithMeta(scope) {
    const doc = this._readFile(scope);
    const serialized = JSON.stringify(doc.state);
    return {
      scope,
      state: doc.state,
      updatedAt: doc.updatedAt,
      keyCount: Object.keys(doc.state).length,
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
    };
  }

  setState(scope, state) {
    this._ensureWritable();
    const normalized = normalizeTaskState(state, { maxBytes: this.maxBytes, maxKeys: this.maxKeys });
    const updatedAt = new Date().toISOString();
    atomicWriteJson(this._filePath(scope), { version: 1, scope, updatedAt, state: normalized });
    const serialized = JSON.stringify(normalized);
    return {
      scope,
      state: normalized,
      updatedAt,
      keyCount: Object.keys(normalized).length,
      sizeBytes: Buffer.byteLength(serialized, 'utf8'),
    };
  }

  updateState(scope, patch, { merge = true } = {}) {
    this._ensureWritable();
    if (!isPlainObject(patch)) throw new TaskStateError('Task state must be a JSON object', 'state-invalid');
    if (merge) {
      const patchNorm = normalizeTaskState(patch, { maxBytes: this.maxBytes, maxKeys: this.maxKeys });
      const current = this.getState(scope);
      return this.setState(scope, deepMergeState(current, patchNorm));
    }
    return this.setState(scope, patch);
  }

  setKey(scope, key, value) {
    this._ensureWritable();
    checkStateKey(key);
    const current = this.getState(scope);
    const next = { ...current, [key]: value };
    return this.setState(scope, next);
  }

  deleteKey(scope, key) {
    this._ensureWritable();
    checkStateKey(key);
    const current = this.getState(scope);
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      delete current[key];
      return this.setState(scope, current);
    }
    return this.getStateWithMeta(scope);
  }

  clear(scope) {
    this._ensureWritable();
    const file = this._filePath(scope);
    try {
      fs.unlinkSync(file);
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    return { scope, state: {}, updatedAt: null, keyCount: 0, sizeBytes: 2 };
  }

  clearTask(taskId) {
    return this.clear(taskStateScope(taskId));
  }
}

/** Flatten nested state values into `state.<path>` interpolation variables. */
export function flattenStateForContext(state) {
  const out = {};
  if (!state || typeof state !== 'object' || Array.isArray(state)) return out;
  const walk = (obj, prefix, depth) => {
    if (depth > TASK_STATE_MAX_DEPTH || !obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    for (const key of Object.keys(obj)) {
      if (DANGEROUS_KEYS.has(key)) continue;
      const value = obj[key];
      const fullPath = prefix ? `${prefix}.${key}` : key;
      if (value === null || value === undefined) {
        out[`state.${fullPath}`] = '';
      } else if (typeof value === 'object') {
        const json = JSON.stringify(value);
        out[`state.${fullPath}`] = json;
        if (!Array.isArray(value)) walk(value, fullPath, depth + 1);
      } else {
        out[`state.${fullPath}`] = String(value);
      }
    }
  };
  walk(state, '', 0);
  return out;
}

export { STATE_KEY_PREFIX };
