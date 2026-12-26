/**
 * Session-to-Cron distillation (issue #532).
 *
 * Reads a DSH session through the host session service (cold or live),
 * bounds and sanitizes the conversation, asks the configured model for a
 * strict JSON draft, validates it and returns a task draft. Every failure is
 * fail-closed: the caller gets an error and no partial draft, while the UI
 * modal remains usable for manual input.
 */
import { askModel, parseJsonAnswer, resolveAskTarget } from './llm-ask.js';
import { parseScheduleExpression } from './scheduler/scheduler-parser.js';
import { bestEffort } from './best-effort.js';
import { logger } from './logger.js';

export const DISTILL_DEFAULT_MAX_MESSAGES = 30;
export const DISTILL_MAX_MESSAGES = 80;
export const DISTILL_MAX_HISTORY_CHARS = 20000;
export const DISTILL_MAX_MESSAGE_CHARS = 4000;
export const DISTILL_MAX_PROMPT_CHARS = 20000;
export const DISTILL_LLM_TIMEOUT_MS = 30000;
const DISTILL_LLM_MAX_TOKENS = 1800;
const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const PREFLIGHT_TYPES = ['none', 'http', 'shell', 'command', 'disk'];

export class DistillError extends Error {
  constructor(message, statusCode = 500, code = 'distill-failed') {
    super(message);
    this.name = 'DistillError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function validateSessionId(sessionId) {
  if (typeof sessionId !== 'string') throw new DistillError('Session id must be a string', 400, 'distill-invalid-session');
  const id = sessionId.trim();
  if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) {
    throw new DistillError('Session id is invalid', 400, 'distill-invalid-session');
  }
  return id;
}

export function clampMaxMessages(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DISTILL_DEFAULT_MAX_MESSAGES;
  return Math.max(1, Math.min(DISTILL_MAX_MESSAGES, Math.floor(n)));
}

/**
 * Replace likely raw secrets with placeholders and collect their literal values
 * so an echo from the model can be scrubbed from the final draft too.
 */
export function sanitizeSecrets(text, collected = new Set()) {
  let out = String(text ?? '');
  let count = 0;
  const collect = (value) => {
    const v = String(value || '');
    if (v.length >= 6) collected.add(v);
  };
  const replaceWith = (pattern, replacer) => {
    out = out.replace(pattern, (...args) => {
      const m = args[0];
      const replacement = replacer(m, ...args.slice(1));
      if (replacement !== m) count += 1;
      return replacement;
    });
  };

  replaceWith(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, (m) => {
    collect(m);
    return '[REDACTED_PRIVATE_KEY]';
  });
  replaceWith(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, (m, scheme, user, pass) => {
    collect(pass);
    collect(`${user}:${pass}`);
    return `${scheme}[REDACTED]@`;
  });
  replaceWith(/\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi, (m, scheme, token) => {
    collect(token);
    return `${scheme} [REDACTED]`;
  });
  replaceWith(/(^|[^A-Za-z0-9_-])((?:sk-[A-Za-z0-9_-]{8,})|(?:gh[pousr]_[A-Za-z0-9_]{8,})|(?:github_pat_[A-Za-z0-9_]{8,})|(?:xox[baprs]-[A-Za-z0-9-]{8,})|(?:AKIA[0-9A-Z]{12,})|(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}))/g, (m, prefix, token) => {
    collect(token);
    return `${prefix}[REDACTED]`;
  });
  replaceWith(/((?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|private[_-]?key|authorization)["']?\s*[:=]\s*["']?)((?!credential:\/\/)[A-Za-z0-9._~+/=-]{8,})(["']?)/gi, (m, prefix, value, suffix) => {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^[A-Z][A-Z0-9_]{2,}$/.test(value)) return m;
    collect(value);
    return `${prefix}[REDACTED]${suffix}`;
  });

  return { text: out, count, secrets: collected };
}

function extractTextBlocks(message) {
  if (!message) return '';
  const content = message.content !== undefined ? message.content : message;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if ((block.type === 'text' || block.type === 'input_text' || block.type === 'output_text') && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function normalizeEventRecord(record) {
  if (!record || typeof record !== 'object') return null;
  if (record.type === 'event' && record.event && typeof record.event === 'object') return record.event;
  return record;
}

/**
 * Convert raw session event records into bounded user/assistant text turns.
 * Synthetic plugin notices and tool results are ignored; secrets are scrubbed
 * before the transcript is offered to the model.
 */
export function buildTranscript(records, options = {}) {
  const maxHistoryChars = Number(options.maxHistoryChars) > 0 ? Number(options.maxHistoryChars) : DISTILL_MAX_HISTORY_CHARS;
  const maxMessageChars = Number(options.maxMessageChars) > 0 ? Number(options.maxMessageChars) : DISTILL_MAX_MESSAGE_CHARS;
  const collected = new Set();
  let secretCount = 0;
  let trimmed = false;
  const messages = [];
  for (const record of Array.isArray(records) ? records : []) {
    const ev = normalizeEventRecord(record);
    if (!ev || typeof ev !== 'object') continue;
    let role = '';
    let text = '';
    if (ev.type === 'user/message') {
      const data = ev.data && typeof ev.data === 'object' ? ev.data : ev;
      const sourceKind = data.source && typeof data.source === 'object' ? data.source.kind : data.source;
      if (sourceKind && sourceKind !== 'user' && !String(sourceKind).startsWith('user')) continue;
      text = extractTextBlocks(data);
      role = 'user';
    } else if (ev.type === 'assistant/message') {
      const data = ev.data && typeof ev.data === 'object' ? ev.data : ev;
      if (data.interrupted) continue;
      text = extractTextBlocks(data.message || data);
      role = 'assistant';
    } else {
      continue;
    }
    text = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!text) continue;
    if (text.length > maxMessageChars) {
      text = text.slice(0, maxMessageChars) + '\n...[truncated]';
      trimmed = true;
    }
    const sanitized = sanitizeSecrets(text, collected);
    secretCount += sanitized.count;
    text = sanitized.text;
    messages.push({ role, text });
  }

  const kept = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    const cost = msg.text.length + msg.role.length + 6;
    if (total + cost > maxHistoryChars && kept.length > 0) {
      trimmed = true;
      break;
    }
    if (cost > maxHistoryChars) {
      msg.text = msg.text.slice(0, Math.max(200, maxHistoryChars - 20)) + '\n...[truncated]';
      trimmed = true;
    }
    kept.push(msg);
    total += msg.text.length + msg.role.length + 6;
  }
  kept.reverse();
  return {
    messages: kept,
    transcript: kept.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n\n'),
    secretCount,
    secrets: collected,
    trimmed,
  };
}

function getCtxService(ctx, name) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') {
      const svc = ctx.get(name);
      if (svc) return svc;
    }
  } catch (serviceErr) {
    // unavailable service
    logger.debug?.('[dsh-cron] distill service probe skipped:', serviceErr);
  }
  try {
    return ctx[name] || null;
  } catch (_err) {
    return null;
  }
}

function classifyReadError(err) {
  const code = (err && (err.code || err.info?.code)) || '';
  if (code === 'session/not-found' || code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
    return new DistillError('Session not found', 404, 'session/not-found');
  }
  if (code === 'gateway/bad-request') {
    return new DistillError((err && err.message) || 'Invalid session request', 400, 'session/bad-request');
  }
  if (code === 'gateway/cancelled' || (err && err.name === 'AbortError')) {
    return new DistillError('Session distillation was cancelled', 408, 'distill-cancelled');
  }
  return new DistillError(`Could not read session: ${(err && err.message) || String(err)}`, 502, 'distill-session-error');
}

async function readSessionRecords(ctx, sessionId, maxMessages, signal) {
  const controller = getCtxService(ctx, 'sessionController');
  if (controller && typeof controller.events === 'function') {
    try {
      const page = await controller.events({
        address: { kind: 'session', sessionId },
        maxMessages,
      }, signal || new AbortController().signal);
      if (!page || !Array.isArray(page.records)) {
        throw new DistillError('Session service returned no records', 502, 'distill-session-error');
      }
      return { records: page.records, hasMore: Boolean(page.hasMore) };
    } catch (err) {
      if (err instanceof DistillError) throw err;
      throw classifyReadError(err);
    }
  }
  const sessions = getCtxService(ctx, 'sessions') || getCtxService(ctx, 'session');
  if (sessions && typeof sessions.get === 'function') {
    const live = sessions.get(sessionId);
    if (!live) throw new DistillError('Session not found', 404, 'session/not-found');
    let events = [];
    if (typeof live.snapshotEvents === 'function') events = live.snapshotEvents() || [];
    else if (Array.isArray(live.log)) events = live.log;
    return {
      records: events.slice(-Math.max(maxMessages * 2, maxMessages)).map((event) => ({ type: 'event', event })),
      hasMore: events.length > maxMessages,
    };
  }
  throw new DistillError('The DSH session service is unavailable', 503, 'session-service-unavailable');
}

async function readSessionHeader(ctx, sessionId, signal) {
  let header = null;
  const sessions = getCtxService(ctx, 'sessions') || getCtxService(ctx, 'session');
  const live = bestEffort('distill-live-header', () => {
    if (!sessions || typeof sessions.get !== 'function') return null;
    return sessions.get(sessionId) || null;
  });
  if (live && live.header && typeof live.header === 'object') header = live.header;
  if (!header) {
    const persistence = getCtxService(ctx, 'sessionPersistence');
    if (persistence && typeof persistence.stat === 'function') {
      header = await bestEffort('distill-persisted-header', async () => {
        const snapshot = await persistence.stat(sessionId, signal ? { signal } : undefined);
        return snapshot && snapshot.header ? snapshot.header : null;
      });
    }
  }
  return header || null;
}

async function resolveSessionMeta(ctx, sessionId, signal) {
  const cwdRaw = await readSessionHeader(ctx, sessionId, signal);
  const header = cwdRaw && typeof cwdRaw === 'object' && cwdRaw.header ? cwdRaw.header : cwdRaw;
  const cwd = header && typeof header.cwd === 'string' ? header.cwd.trim().slice(0, 512) : '';
  let workspaceId = '';
  const workspaceIds = new Set();
  const registry = getCtxService(ctx, 'workspaceRegistry') || getCtxService(ctx, 'workspaces');
  if (registry && typeof registry.list === 'function') {
    const workspaces = bestEffort('distill-workspace-list', () => registry.list());
    if (Array.isArray(workspaces)) {
      for (const ws of workspaces) {
        if (!ws) continue;
        if (ws.id !== undefined && ws.id !== null && String(ws.id)) workspaceIds.add(String(ws.id));
        const ids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
        const wsPath = typeof ws.path === 'string' ? ws.path : '';
        if (!workspaceId && (ids.includes(sessionId) || (cwd && wsPath && wsPath === cwd))) {
          workspaceId = ws.id !== undefined && ws.id !== null ? String(ws.id) : '';
        }
      }
    }
  }
  return { cwd, workspaceId, workspaceIds };
}

function buildSystemPrompt() {
  return [
    'You distill a finished DSH conversation into ONE standalone scheduled task draft.',
    'Return ONLY a JSON object, without markdown fences or commentary, with these fields:',
    '{',
    '  "name": string,             // short task title, max 80 characters',
    '  "prompt": string,           // self-contained, idempotent instruction for future runs',
    '  "schedule": string,         // cron expression (5 fields) or interval such as "every 2h"',
    '  "scheduleReason": string,   // optional one-sentence explanation',
    '  "runtime": "agent"|"script",// script only when the task is a single deterministic command',
    '  "workspaceId": string,      // optional, only when the session is bound to a workspace',
    '  "cwd": string,              // optional working directory',
    '  "preflight": { "type": "none"|"http"|"shell"|"command"|"disk", "target": string },',
    '  "warnings": string[]        // optional notes for the user',
    '}',
    'Rules:',
    '- The prompt must not refer to "this conversation" or earlier chat; include every detail needed on future runs.',
    '- Remove dead ends, debugging detours and one-off questions; keep the final useful procedure.',
    '- Never include secrets, tokens, passwords or private keys. Use credential:// references or placeholders and mention them in warnings.',
    '- Prefer a conservative schedule (daily/weekly) unless the user clearly asked for another cadence.',
    '- Output valid JSON only.',
  ].join('\n');
}

function buildUserPrompt(transcript, meta, warningsNote) {
  const lines = ['Session metadata:'];
  lines.push(`cwd: ${meta.cwd || '(unknown)'}`);
  lines.push(`workspaceId: ${meta.workspaceId || '(none)'}`);
  if (warningsNote) lines.push(`Note: ${warningsNote}`);
  lines.push('', 'Conversation:');
  lines.push(transcript || '(empty conversation)');
  lines.push('', 'Produce the JSON task draft.');
  return lines.join('\n');
}

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

function cleanOneLine(value, maxLen) {
  return cleanString(value, maxLen).replace(/\s+/g, ' ').trim();
}

function scrubDraftValue(value, collected, counter) {
  if (typeof value !== 'string') return value;
  let out = value;
  for (const secret of collected) {
    if (secret && out.includes(secret)) {
      out = out.split(secret).join('[REDACTED]');
      counter.count += 1;
    }
  }
  const sanitized = sanitizeSecrets(out, collected);
  counter.count += sanitized.count;
  return sanitized.text;
}

/**
 * Build a task draft from a session. Throws DistillError on any fail-closed
 * condition; never returns a partial draft.
 */
export async function distillSession(ctx, options = {}) {
  const sessionId = validateSessionId(options.sessionId);
  const maxMessages = clampMaxMessages(options.maxMessages);
  const signal = options.signal;
  const { records, hasMore } = await readSessionRecords(ctx, sessionId, maxMessages, signal);
  const meta = await resolveSessionMeta(ctx, sessionId, signal);
  const transcript = buildTranscript(records, { maxHistoryChars: options.maxHistoryChars });
  if (!transcript.messages.length) {
    throw new DistillError('Session has no usable user or assistant messages to distill', 422, 'distill-empty-session');
  }

  const target = resolveAskTarget(ctx, { provider: options.provider }, options.model || '');
  const warnings = [];
  if (transcript.secretCount > 0) {
    warnings.push(`Removed ${transcript.secretCount} potential secret(s) from the session history; use credential:// references in the task instead.`);
  }
  if (transcript.trimmed || hasMore) {
    warnings.push('Session history was trimmed to the latest messages to stay within the distillation budget.');
  }
  const warningsNote = transcript.secretCount > 0
    ? 'Some secret-like values in the conversation were replaced with [REDACTED]; do not reconstruct them.'
    : '';
  const answer = await askModel(ctx, {
    provider: target.provider,
    model: target.model,
    system: buildSystemPrompt(),
    prompt: buildUserPrompt(transcript.transcript, meta, warningsNote),
    maxTokens: DISTILL_LLM_MAX_TOKENS,
    timeoutMs: DISTILL_LLM_TIMEOUT_MS,
    purpose: 'dsh-cron:session-distill',
    signal,
  });
  if (!answer.ok) {
    const msg = answer.error || 'model call failed';
    if (/cancel/i.test(msg)) {
      throw new DistillError('Session distillation was cancelled', 408, 'distill-cancelled');
    }
    const unavailable = /no model stream|no provider\/model|no provider|no model/i.test(msg);
    throw new DistillError(`Could not generate a draft: ${msg}`, unavailable ? 503 : 502, unavailable ? 'distill-model-unavailable' : 'distill-model-failed');
  }
  const parsed = parseJsonAnswer(answer.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DistillError('The model did not return valid JSON for the task draft', 502, 'distill-invalid-json');
  }

  const collected = transcript.secrets;
  const scrubCount = { count: 0 };
  let runtime = cleanOneLine(parsed.runtime, 32).toLowerCase();
  if (runtime === 'shell' || runtime === 'command' || runtime === 'node' || runtime === 'python') runtime = 'script';
  if (runtime !== 'script') runtime = 'agent';

  let name = cleanOneLine(scrubDraftValue(parsed.name, collected, scrubCount), 120);
  if (!name) name = 'Scheduled task';
  let prompt = cleanString(scrubDraftValue(parsed.prompt || parsed.script || parsed.command || '', collected, scrubCount), DISTILL_MAX_PROMPT_CHARS);
  if (!prompt) {
    throw new DistillError('The model draft did not contain a usable task prompt', 502, 'distill-empty-prompt');
  }
  if ((parsed.prompt || '').length > DISTILL_MAX_PROMPT_CHARS) {
    warnings.push(`The draft prompt was truncated to ${DISTILL_MAX_PROMPT_CHARS} characters.`);
  }
  const scheduleCandidate = cleanOneLine(scrubDraftValue(parsed.schedule, collected, scrubCount), 120);
  let schedule;
  if (!scheduleCandidate) {
    schedule = '0 9 * * *';
    warnings.push('The model did not suggest a schedule; the daily 09:00 default was used.');
  } else {
    schedule = scheduleCandidate;
    try {
      parseScheduleExpression(scheduleCandidate);
    } catch (_err) {
      schedule = '0 9 * * *';
      warnings.push('The model suggested an invalid schedule; the daily 09:00 default was used.');
    }
  }
  const scheduleReason = cleanOneLine(scrubDraftValue(parsed.scheduleReason, collected, scrubCount), 500);

  let workspaceId = meta.workspaceId || '';
  if (!workspaceId && typeof parsed.workspaceId === 'string') {
    const candidate = cleanOneLine(parsed.workspaceId, 128);
    if (!candidate || !WORKSPACE_ID_PATTERN.test(candidate)) {
      if (candidate) warnings.push('Ignored an invalid workspaceId suggested by the model.');
    } else if (meta.workspaceIds && meta.workspaceIds.size > 0 && !meta.workspaceIds.has(candidate)) {
      warnings.push('Ignored a workspaceId not present in the workspace registry.');
    } else {
      workspaceId = candidate;
    }
  }
  let cwd = meta.cwd || '';
  if (!cwd && typeof parsed.cwd === 'string') {
    const candidate = cleanOneLine(parsed.cwd, 512);
    if (candidate && (candidate.startsWith('/') || /^[A-Za-z]:[\\/]/.test(candidate))) cwd = candidate;
  }

  let preflightType = 'none';
  let preflightTarget = '';
  const rawPreflight = parsed.preflight && typeof parsed.preflight === 'object' && !Array.isArray(parsed.preflight)
    ? parsed.preflight
    : { type: parsed.preflightType, target: parsed.preflightTarget };
  const pfTypeRaw = cleanOneLine(rawPreflight.type, 32).toLowerCase();
  const pfTargetRaw = cleanOneLine(scrubDraftValue(rawPreflight.target, collected, scrubCount), 1000);
  if (pfTypeRaw && pfTypeRaw !== 'none') {
    if (PREFLIGHT_TYPES.includes(pfTypeRaw) && pfTargetRaw) {
      preflightType = pfTypeRaw;
      preflightTarget = pfTargetRaw;
    } else {
      warnings.push('Ignored an incomplete or unsupported preflight check suggested by the model.');
    }
  }

  if (scrubCount.count > 0) {
    warnings.push('Potential secret text was removed from the generated draft; review the prompt before saving.');
  }
  if (Array.isArray(parsed.warnings)) {
    for (const raw of parsed.warnings.slice(0, 6)) {
      if (typeof raw !== 'string') continue;
      const note = cleanOneLine(scrubDraftValue(raw, collected, scrubCount), 300);
      if (note && !warnings.includes(note)) warnings.push(note);
    }
  }

  const draft = {
    name,
    prompt,
    schedule,
    scheduleReason,
    runtime,
    type: runtime === 'script' ? 'script' : 'llm',
    workspaceId,
    cwd,
    preflight: { type: preflightType, target: preflightTarget },
    preflightType,
    preflightTarget,
    warnings,
  };
  logger.info(`[dsh-cron] distilled session ${sessionId} into draft "${name}" (${transcript.messages.length} messages, ${warnings.length} warnings)`);
  return draft;
}

export async function distillSessionHandler({ ctx, body = {} }) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new DistillError('Request body must be a JSON object', 400, 'distill-invalid-body');
  }
  if (body.model !== undefined && (typeof body.model !== 'string' || body.model.length > 200)) {
    throw new DistillError('model must be a string up to 200 characters', 400, 'distill-invalid-body');
  }
  if (body.provider !== undefined && (typeof body.provider !== 'string' || body.provider.length > 200)) {
    throw new DistillError('provider must be a string up to 200 characters', 400, 'distill-invalid-body');
  }
  if (body.maxMessages !== undefined && (typeof body.maxMessages !== 'number' || !Number.isFinite(body.maxMessages))) {
    throw new DistillError('maxMessages must be a number', 400, 'distill-invalid-body');
  }
  return distillSession(ctx, {
    sessionId: body.sessionId,
    model: body.model || '',
    provider: body.provider || '',
    maxMessages: body.maxMessages,
    signal: body.signal,
  });
}
