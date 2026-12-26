import { logger } from './logger.js';

/**
 * Read-only inspection of DSH session logs for runs interrupted by a host
 * restart that DSH later resumed automatically (session-auto-resume).
 *
 * The session log is an append-only file in the DSH sessions directory:
 * `<root>/<project-key>/<encoded-session-id>/session.vN.jsonl(.zstd)`.
 * Zstandard logs are a concatenation of independently compressed frames, so
 * each frame must be bounded and decompressed on its own. Reading is
 * incremental and strictly observational: an unreadable or unfinished log
 * stays "pending", and success is only returned from a real terminal
 * `turn/end` event.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { StringDecoder } from 'node:string_decoder';

const ZSTD_MAGIC = 0xFD2FB528;
const LOG_FILENAME_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

/** Encode a session id into one safe path segment, matching DSH storage. */
export function encodeSessionIdSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (raw === '.') return '~002E';
  if (raw === '..') return '~002E~002E';
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch;
    else out += '~' + code.toString(16).toUpperCase().padStart(4, '0');
  }
  return out;
}

/** Candidate session roots: explicit override, DSH_HOME, then ~/.dsh. */
export function resolveSessionRoots({ env = process.env, homedir = os.homedir() } = {}) {
  const roots = [];
  const add = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const resolved = path.resolve(value.trim());
    if (!roots.includes(resolved)) roots.push(resolved);
  };
  add(env.DSH_CRON_SESSIONS_DIR);
  if (env.DSH_HOME) add(path.join(env.DSH_HOME, 'sessions'));
  add(path.join(homedir, '.dsh', 'sessions'));
  return roots;
}

/** Locate complete Zstandard frames inside a concatenated session log chunk. */
export function scanZstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 4) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return { frames, tornStart: start, invalid: true };
    offset += 4;
    if (offset >= buffer.length) return { frames, tornStart: start };
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    if ((descriptor & 0x18) !== 0) return { frames, tornStart: start, invalid: true };
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 0x20) !== 0;
    const checksum = (descriptor & 0x04) !== 0;
    const dictionaryFlag = descriptor & 0x03;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag;
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start };
    offset += remainingHeaderBytes;
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 0x03;
      const blockSize = blockHeader >>> 3;
      if (blockType === 0x03) return { frames, tornStart: start, invalid: true };
      const payloadBytes = blockType === 0x01 ? 1 : blockSize;
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start };
      offset += payloadBytes;
      if (lastBlock) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return { frames };
}

/** Find the most recent canonical session log file for a session id. */
export function findSessionLogFile(sessionId, roots) {
  const segment = encodeSessionIdSegment(sessionId);
  if (!segment || !Array.isArray(roots) || roots.length === 0) return null;
  for (const root of roots) {
    let projects = [];
    try {
      projects = fs.readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    } catch (_err) {
      continue;
    }
    for (const project of projects) {
      const resolvedRoot = path.resolve(root);
      const sessionDir = path.resolve(resolvedRoot, project, segment);
      const relDir = path.relative(resolvedRoot, sessionDir);
      if (!relDir || relDir === '..' || relDir.startsWith('..' + path.sep) || path.isAbsolute(relDir)) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(sessionDir, { withFileTypes: true });
      } catch (_err) {
        continue;
      }
      const candidates = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const match = entry.name.match(LOG_FILENAME_RE);
        if (!match) continue;
        const candidateFile = path.resolve(sessionDir, entry.name);
        const relFile = path.relative(sessionDir, candidateFile);
        if (!relFile || relFile === '..' || relFile.startsWith('..' + path.sep) || path.isAbsolute(relFile)) continue;
        candidates.push({
          file: candidateFile,
          version: match[1] ? Number(match[1]) : 0,
          compressed: Boolean(match[2]),
        });
      }
      if (candidates.length > 0) {
        candidates.sort((a, b) => (b.version - a.version) || (Number(b.compressed) - Number(a.compressed)));
        return candidates[0].file;
      }
    }
  }
  return null;
}

function extractAssistantText(data) {
  const msg = data && data.message ? data.message : data;
  if (!msg || (msg.role && msg.role !== 'assistant')) return '';
  const content = msg.content;
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim();
}

/** Turn-end reason object → short kind string. */
function turnEndKind(reason) {
  if (reason && typeof reason === 'object') return reason.kind;
  return reason;
}

function turnEndError(reason, kind) {
  if (reason && typeof reason === 'object') {
    if (reason.error && typeof reason.error.message === 'string' && reason.error.message) return reason.error.message;
    if (typeof reason.message === 'string' && reason.message) return reason.message;
  }
  return `Agent turn ended with status: ${kind || 'error'}`;
}

/**
 * Small sequential state machine over session events.
 * Accepts the first terminal `turn/end` that belongs to a session-auto-resume
 * continuation (or, for legacy logs without user-message source metadata, the
 * first non-aborted terminal turn after startedAt).
 */
class ResumedTurnTracker {
  constructor(startedAt) {
    this.startedAt = Number(startedAt);
    this.autoResumeAt = null;
    this.sawSourcedUser = false;
    this.lastAssistantText = '';
    this.assistantByTurn = new Map();
    this.outcome = null;
  }

  observe(event) {
    if (this.outcome || !event || typeof event !== 'object') return;
    const time = Number(event.time);
    if (!Number.isFinite(time) || time < this.startedAt) return;
    if (event.type === 'user/message') {
      const source = event.data && (event.data.source || (event.data.message && event.data.message.source));
      const kind = source && typeof source === 'object' ? source.kind : undefined;
      if (typeof kind === 'string' && kind) this.sawSourcedUser = true;
      if (kind === 'session-auto-resume') {
        this.autoResumeAt = time;
        // Drop partial output from the interrupted turn before the continuation.
        this.lastAssistantText = '';
        this.assistantByTurn.clear();
      }
      return;
    }
    if (event.type === 'assistant/message') {
      if (this.autoResumeAt !== null && time < this.autoResumeAt) return;
      const text = extractAssistantText(event.data);
      if (!text) return;
      const capped = text.slice(0, 4000);
      this.lastAssistantText = capped;
      const turn = Number(event.data && event.data.turn);
      if (Number.isFinite(turn)) {
        this.assistantByTurn.set(turn, capped);
        if (this.assistantByTurn.size > 50) {
          const oldest = this.assistantByTurn.keys().next().value;
          this.assistantByTurn.delete(oldest);
        }
      }
      return;
    }
    if (event.type !== 'turn/end') return;
    const reason = event.data && event.data.reason;
    const kind = turnEndKind(reason);
    if (kind === 'interrupted' || kind === 'aborted' || kind === 'forked') return;
    if (this.autoResumeAt !== null) {
      if (time < this.autoResumeAt) return;
    } else if (this.sawSourcedUser) {
      // A real user turn came before any auto-resume continuation: not our run.
      return;
    }
    const turn = Number(event.data && event.data.turn);
    if (kind === 'completed' || kind === 'success') {
      const output = (Number.isFinite(turn) && this.assistantByTurn.get(turn))
        || this.lastAssistantText
        || '(resumed after restart; no assistant output captured)';
      this.outcome = {
        state: 'completed',
        status: 'success',
        finishedAt: time,
        output,
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
      };
      return;
    }
    this.outcome = {
      state: 'failed',
      status: 'error',
      finishedAt: time,
      error: turnEndError(reason, kind),
    };
  }
}

/**
 * Incremental reader for one session's log. inspect() is idempotent/cheap when
 * the file has not grown and returns the tracked outcome once available.
 */
export class ResumedSessionInspector {
  constructor({ sessionId, startedAt, roots, env, homedir } = {}) {
    this.sessionId = String(sessionId || '');
    this.startedAt = Number(startedAt);
    this.roots = roots && roots.length ? roots : resolveSessionRoots({ env, homedir });
    this.file = null;
    this.compressed = false;
    this.offset = 0;
    this.pendingText = '';
    this.decoder = new StringDecoder('utf8');
    this.nextLookupAt = 0;
    this.tracker = new ResumedTurnTracker(this.startedAt);
    this.outcome = null;
    this.lastReadError = null;
  }

  _resetReader() {
    this.offset = 0;
    this.pendingText = '';
    this.decoder = new StringDecoder('utf8');
    this.tracker = new ResumedTurnTracker(this.startedAt);
    this.outcome = null;
  }

  _feedText(text) {
    if (!text) return;
    this.pendingText += text;
    let newline = this.pendingText.indexOf('\n');
    while (newline !== -1) {
      const line = this.pendingText.slice(0, newline).trim();
      this.pendingText = this.pendingText.slice(newline + 1);
      if (line) {
        try {
          this.tracker.observe(JSON.parse(line));
        } catch (lineErr) {
          // Ignore a malformed/torn line; later complete lines still apply.
          logger.debug?.('[dsh-cron] skipped torn session log line:', lineErr);
        }
        if (this.tracker.outcome) {
          this.outcome = this.tracker.outcome;
          this.pendingText = '';
          return;
        }
      }
      newline = this.pendingText.indexOf('\n');
    }
  }

  _readNewBytes(size) {
    const length = size - this.offset;
    if (length <= 0) return;
    const buffer = Buffer.allocUnsafe(length);
    const fd = fs.openSync(this.file, 'r');
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buffer, 0, length, this.offset);
    } finally {
      fs.closeSync(fd);
    }
    if (bytesRead <= 0) return;
    const chunk = buffer.subarray(0, bytesRead);
    if (!this.compressed) {
      this.offset += bytesRead;
      this._feedText(this.decoder.write(chunk));
      return;
    }
    const scan = scanZstdFrames(chunk);
    let consumed = 0;
    for (const frame of scan.frames) {
      try {
        const plain = zlib.zstdDecompressSync(chunk.subarray(frame.start, frame.end)).toString('utf8');
        this._feedText(plain);
        consumed = frame.end;
        if (this.outcome) break;
      } catch (err) {
        this.lastReadError = err;
        break;
      }
    }
    if (consumed > 0) this.offset += consumed;
    if (scan.invalid && consumed === 0) {
      // Not a recognizable concatenated zstd log: retry discovery later.
      this.file = null;
      this.nextLookupAt = Date.now() + 5000;
      this._resetReader();
    }
  }

  /** @returns {{state:string,status?:string,finishedAt?:number,output?:string,error?:string}} */
  inspect() {
    if (this.outcome) return this.outcome;
    if (!this.file) {
      const now = Date.now();
      if (now < this.nextLookupAt) return { state: 'pending' };
      this.file = findSessionLogFile(this.sessionId, this.roots);
      this.nextLookupAt = now + 5000;
      if (!this.file) return { state: 'pending' };
      this.compressed = this.file.endsWith('.zstd');
    }
    let stat;
    try {
      stat = fs.statSync(this.file);
    } catch (_err) {
      this.file = null;
      this.nextLookupAt = Date.now() + 5000;
      return { state: 'pending' };
    }
    if (stat.size < this.offset) this._resetReader();
    if (stat.size > this.offset) {
      try {
        this._readNewBytes(stat.size);
      } catch (err) {
        this.lastReadError = err;
      }
    }
    return this.outcome || { state: 'pending' };
  }
}
