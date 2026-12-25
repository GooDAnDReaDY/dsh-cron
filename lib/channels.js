import { createHmac } from 'node:crypto';
/**
 * Delivery channels and router (#26, #20, #21, #22, #47, #28).
 *
 * Every adapter is split into a pure payload/request builder (unit-testable
 * without network) and a thin send step using an injected fetch. The router
 * decides which channels a run goes to and never throws: failures are
 * collected so one broken channel cannot hide another.
 */

import { formatTaskTelegramMessage, sendTelegramMessage, createTelegramTaskKeyboard, shouldNotifyTask } from './telegram.js';
import { createKanbanCard, shouldCreateKanbanCard } from './integrations.js';
import { resolveTemplateText, truncateText } from './templates.js';

export const CHANNEL_IDS = ['feishu', 'telegram', 'kanban', 'discord', 'slack', 'ntfy', 'bark', 'pushplus', 'tts', 'gitea'];

// CHANNEL_LABELS removed (#155) — localized via lib/client.js

export const isFailureStatus = (status) => status === 'error' || status === 'timeout' || status === 'missed' || status === 'validation_failed' || status === 'validator_error';
export const isFailed = (status) => isFailureStatus(status);

/** The message text for a channel: task template -> channel template -> global template -> built-in defaults (#233). */
export function messageTextFor(channelId, task, runInfo, settings = {}) {
  const templates = (settings && settings.channelTemplates) || {};
  const custom = (task && task.template) || templates[channelId] || (settings && settings.template) || '';
  if (custom) {
    return resolveTemplateText({ template: custom, task, runInfo });
  }
  if (channelId === 'telegram') {
    return formatTaskTelegramMessage(task, runInfo);
  }
  return resolveTemplateText({ template: '', task, runInfo });
}

/**
 * Which channels deliver a given run.
 * Explicit per-task channels win; otherwise the legacy flags decide.
 */
export function resolveChannels(task, settings = {}) {
  if (Array.isArray(task.channels)) {
    const explicit = task.channels.filter((id) => CHANNEL_IDS.includes(id));
    if (explicit.length) return explicit;
  }
  const out = [];
  const notifyFeishu = task.notifyFeishu !== undefined ? task.notifyFeishu : settings.notifyFeishu;
  if (notifyFeishu) out.push('feishu');
  const notify = task.notifyTelegram !== undefined ? task.notifyTelegram : settings.notifyTelegram;
  if (notify) out.push('telegram');
  if ((task.kanbanMode || 'none') !== 'none') out.push('kanban');
  return out;
}

/**
 * Channel ids a task still references that no longer exist (for example the
 * removed `email` channel). They are filtered out of routing, so they must be
 * reported explicitly — a silently dropped notification is worse than a
 * visible failure.
 */
export function unknownChannelIds(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((id) => !CHANNEL_IDS.includes(id));
}

export function unknownChannels(task) {
  return unknownChannelIds(task && task.channels);
}

/** Failure/only-on-failure filtering, per channel (#219). Explicit task channels win over legacy flags. */
export function shouldSendToChannel(channelId, task, runInfo, settings = {}) {
  const isExplicit = Array.isArray(task && task.channels) && task.channels.includes(channelId);
  if (!isExplicit) {
    if (channelId === 'kanban') return shouldCreateKanbanCard(task, runInfo);
    if (channelId === 'telegram') {
      if (task && task.notifyTelegram === false) return false;
      const taskForTelegram = Object.assign({}, task, { notifyTelegram: true });
      return shouldNotifyTask(taskForTelegram, runInfo, settings);
    }
  }

  // Explicit selection (or default event filtering for all channels):
  if (channelId === 'kanban') {
    if (task && task.kanbanMode === 'on_failure') return isFailed(runInfo.status);
    if (task && task.kanbanMode === 'always') return true;
  }

  const onlyOnFail = (task && task.onlyOnFailure !== undefined)
    ? Boolean(task.onlyOnFailure)
    : Boolean(settings && settings.onlyOnFailure);
  if (onlyOnFail && !isFailed(runInfo.status)) return false;
  return true;
}

// ---------------------------------------------------------------- builders

export function buildDiscordPayload({ text, task, runInfo }) {
  const failed = isFailed(runInfo.status);
  return {
    content: truncateText(text, 1900),
    embeds: [{
      title: `${failed ? '❌' : '✅'} ${truncateText(task.title || 'Task', 200)}`,
      description: truncateText(failed ? (runInfo.error || '') : (runInfo.output || ''), 1900) || undefined,
      color: failed ? 0xef4444 : 0x10b981,
      footer: { text: truncateText(task.scheduleText || task.schedule || '', 200) },
      timestamp: new Date(runInfo.at || Date.now()).toISOString(),
    }],
  };
}

export function buildFeishuPayload({ text }) {
  return { msg_type: 'text', content: { text: truncateText(text, 4000) } };
}

export function feishuSign(timestamp, secret) {
  return createHmac('sha256', `${String(timestamp)}\n${String(secret)}`).update('').digest('base64');
}

export function buildSlackPayload({ text }) {
  return { text: truncateText(text, 3000) };
}

export function buildNtfyRequest({ settings = {}, text, task, token }) {
  const base = String(settings.ntfyUrl || 'https://ntfy.sh').replace(/\/+$/, '');
  const topic = String(settings.ntfyTopic || '').trim();
  if (!topic) throw new Error('ntfyTopic is not configured');
  const headers = {
    Title: truncateText(task && task.title ? task.title : 'DSH Cron', 120),
    Tags: isFailed(task && task.lastStatus) ? 'warning' : 'robot',
    'Content-Type': 'text/plain; charset=utf-8',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { url: `${base}/${encodeURIComponent(topic)}`, method: 'POST', headers, body: truncateText(text, 4000) };
}

export function buildBarkRequest({ settings = {}, text, task }) {
  const server = String(settings.barkServerUrl || 'https://api.day.app').replace(/\/+$/, '');
  const key = String(settings.barkKey || '').trim();
  if (!key) throw new Error('barkKey is not configured');
  const title = truncateText(task && task.title ? task.title : 'DSH Cron', 100);
  return {
    url: `${server}/${encodeURIComponent(key)}/${encodeURIComponent(title)}/${encodeURIComponent(truncateText(text, 1200))}`,
    method: 'GET',
    headers: {},
  };
}

export function buildPushplusRequest({ settings = {}, text, task, token }) {
  const effective = token || settings.pushplusToken || '';
  if (!effective) throw new Error('pushplus token is not configured');
  const url = String(settings.pushplusUrl || 'https://www.pushplus.plus/send').trim();
  return {
    url,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: effective,
      title: truncateText(task && task.title ? task.title : 'DSH Cron', 100),
      content: truncateText(text, 4000),
      template: 'markdown',
    }),
  };
}

export function buildGiteaIssuePayload({ task, runInfo, settings = {} }) {
  const failed = isFailed(runInfo.status);
  const defaultNames = failed ? ['cron', 'bug', 'alert'] : ['cron', 'auto'];

  // Resolve labels to integer IDs per Gitea Swagger (array<int64>) (#224, #297)
  let mapping = settings.giteaLabelIds || {};
  if (typeof mapping === 'string' && mapping.trim().startsWith('{')) {
    try {
      mapping = JSON.parse(mapping);
    } catch (_) {
      mapping = {};
    }
  }
  let candidateIds = [];

  if (Array.isArray(task && task.giteaLabelIds)) {
    candidateIds = task.giteaLabelIds;
  } else if (Array.isArray(settings.giteaLabels)) {
    candidateIds = settings.giteaLabels;
  } else if (typeof settings.giteaLabels === 'string' && settings.giteaLabels.trim()) {
    candidateIds = settings.giteaLabels.split(',').map((s) => s.trim()).filter(Boolean).map((name) => {
      const num = Number(name);
      if (Number.isInteger(num) && num > 0) return num;
      return typeof mapping === 'object' && mapping !== null ? mapping[name] : undefined;
    });
  } else if (Array.isArray(settings.giteaLabelIds)) {
    candidateIds = settings.giteaLabelIds;
  } else if (Array.isArray(task && task.labels)) {
    candidateIds = task.labels.map((item) => {
      const num = Number(item);
      if (Number.isInteger(num) && num > 0) return num;
      return typeof mapping === 'object' && mapping !== null ? mapping[item] : undefined;
    });
  } else if (typeof mapping === 'object' && mapping !== null && Object.keys(mapping).length > 0) {
    candidateIds = defaultNames.map((name) => mapping[name]);
  }

  const labelIds = candidateIds
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);

  return {
    title: `${failed ? '[Cron failure]' : '[Cron run]'} ${truncateText(task.title || 'Task', 200)}`,
    body: [
      `**Cron task:** ${task.title} (\`${task.id}\`)`,
      `**Schedule:** ${task.scheduleText || task.schedule || ''}`,
      `**Status:** ${runInfo.status}`,
      `**Started at:** ${new Date(runInfo.at || Date.now()).toISOString()}`,
      runInfo.error ? `\n**Error:**\n\`\`\`\n${truncateText(runInfo.error, 1000)}\n\`\`\`` : '',
      runInfo.output ? `\n**Output:**\n\`\`\`\n${truncateText(runInfo.output, 1000)}\n\`\`\`` : '',
    ].filter(Boolean).join('\n\n'),
    labels: labelIds,
  };
}

// ------------------------------------------------------------------ sender

export const DEFAULT_DELIVERY_TIMEOUT_MS = 15000;

/**
 * Lower bound for a per-channel deadline (#115). A stored value of a few
 * milliseconds would fail every delivery before the request could even be sent,
 * which looks like "delivery is broken" rather than a misconfiguration, so the
 * router clamps instead of trusting the setting blindly.
 */
export const MIN_DELIVERY_TIMEOUT_MS = 1000;

/** Normalise a configured delivery timeout: finite, >= MIN, else the default. */
export function resolveDeliveryTimeoutMs(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DELIVERY_TIMEOUT_MS;
  return Math.max(MIN_DELIVERY_TIMEOUT_MS, Math.round(n));
}

/**
 * Bound every outbound request. Without this a single unresponsive endpoint
 * blocks the remaining channels and, because the run is awaited inside the
 * croner callback with protect enabled, silently skips subsequent ticks.
 */
function deliverySignal(timeoutMs) {
  const ms = resolveDeliveryTimeoutMs(timeoutMs);
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (typeof timer.unref === 'function') timer.unref();
  return controller.signal;
}

function isAbort(err) {
  return Boolean(err) && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

/**
 * Hard deadline around one channel's whole work. Signal-based aborts only help
 * where the callee supports AbortSignal (fetch), while credential resolution
 * ignores it — this is the backstop that keeps every channel bounded.
 */
function withDeadline(promise, timeoutMs, channelId) {
  const ms = resolveDeliveryTimeoutMs(timeoutMs);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${channelId}: timed out after ${ms} ms`));
    }, ms);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

async function sendHttp(fetchFn, request, channelId, signal, timeoutMs) {
  let res;
  try {
    res = await fetchFn(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      signal,
    });
  } catch (err) {
    if (isAbort(err)) throw new Error(`${channelId}: timed out after ${timeoutMs} ms`);
    throw err;
  }
  if (!res || !res.ok) {
    const status = res && res.status ? res.status : 'no-response';
    throw new Error(`${channelId}: HTTP ${status}`);
  }
  return { status: res.status };
}

/** POST/PUT style JSON request helper used by the tts and gitea channels. */
async function postJson(http, url, headers, body, channelId, signal, timeoutMs) {
  let res;
  try {
    res = await http(url, { method: 'POST', headers, body, signal });
  } catch (err) {
    if (isAbort(err)) throw new Error(`${channelId}: timed out after ${timeoutMs} ms`);
    throw err;
  }
  if (!res || !res.ok) throw new Error(`${channelId}: HTTP ${res && res.status ? res.status : 'no-response'}`);
  return res.json().catch(() => ({}));
}

/**
 * One handler per channel. Each returns a small detail object and throws a
 * descriptive Error on failure; the router turns that into a failure entry.
 */
const CHANNEL_HANDLERS = {
  async feishu({ task, runInfo, settings, http, signal, timeoutMs, resolveSecret }) {
    const url = String(settings.feishuWebhookUrl || '').trim();
    if (!url) throw new Error('feishu: feishuWebhookUrl is not configured');
    const payload = buildFeishuPayload({ text: messageTextFor('feishu', task, runInfo, settings) });
    let secret = '';
    if (settings.feishuSecretRef) {
      const resolved = await resolveSecret(settings.feishuSecretRef);
      if (!resolved) throw new Error(`feishu: credential "${settings.feishuSecretRef}" did not resolve`);
      secret = String(resolved).trim();
    }
    if (!secret) secret = String(settings.feishuSecret || '').trim();
    if (secret) {
      const timestamp = Math.floor(Date.now() / 1000);
      payload.timestamp = String(timestamp);
      payload.sign = feishuSign(timestamp, secret);
    }
    return sendHttp(http, { url, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'feishu', signal, timeoutMs);
  },

  async telegram({ task, runInfo, settings, secrets, http, signal, timeoutMs }) {
    const botToken = secrets.botToken || '';
    const chatId = String(settings.chatId || '').trim();
    if (!botToken || !chatId) throw new Error('telegram: botToken or chatId is not configured');
    const text = messageTextFor('telegram', task, runInfo, settings);
    try {
      const replyMarkup = createTelegramTaskKeyboard(task, runInfo);
      await sendTelegramMessage({ botToken, chatId, text, replyMarkup, fetchFn: http, signal });
    } catch (err) {
      if (isAbort(err)) throw new Error(`telegram: timed out after ${timeoutMs} ms`);
      throw err;
    }
    return { chatId };
  },

  async kanban({ task, runInfo, settings, http, signal }) {
    const isErr = isFailed(runInfo.status);
    const result = await createKanbanCard({
      title: `${isErr ? '[Cron failure]' : '[Cron completed]'} ${task.title}`,
      body: buildGiteaIssuePayload({ task, runInfo }).body,
      board: 'main',
      column: isErr ? 'backlog' : 'done',
      labels: isErr ? ['cron', 'bug', 'alert'] : ['cron', 'auto'],
      kanbanBaseUrl: settings.kanbanBaseUrl || 'http://127.0.0.1:3000',
      fetchFn: http,
      signal,
    });
    if (!result.success) throw new Error(`kanban: ${result.error}`);
    return { column: isErr ? 'backlog' : 'done' };
  },

  async discord({ task, runInfo, settings, http, signal, timeoutMs }) {
    const url = String(settings.discordWebhookUrl || '').trim();
    if (!url) throw new Error('discord: discordWebhookUrl is not configured');
    const payload = buildDiscordPayload({ text: messageTextFor('discord', task, runInfo, settings), task, runInfo });
    return sendHttp(http, { url, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'discord', signal, timeoutMs);
  },

  async slack({ task, runInfo, settings, http, signal, timeoutMs }) {
    const url = String(settings.slackWebhookUrl || '').trim();
    if (!url) throw new Error('slack: slackWebhookUrl is not configured');
    const payload = buildSlackPayload({ text: messageTextFor('slack', task, runInfo, settings) });
    return sendHttp(http, { url, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'slack', signal, timeoutMs);
  },

  async ntfy({ task, runInfo, settings, secrets, http, signal, timeoutMs, resolveSecret }) {
    const token = settings.ntfyTokenRef ? await resolveSecret(settings.ntfyTokenRef) : null;
    const req = buildNtfyRequest({ settings, text: messageTextFor('ntfy', task, runInfo, settings), task, token });
    return sendHttp(http, req, 'ntfy', signal, timeoutMs);
  },

  async bark({ task, runInfo, settings, http, signal, timeoutMs }) {
    const req = buildBarkRequest({ settings, text: messageTextFor('bark', task, runInfo, settings), task });
    return sendHttp(http, req, 'bark', signal, timeoutMs);
  },

  async pushplus({ task, runInfo, settings, secrets, http, signal, timeoutMs, resolveSecret }) {
    const token = settings.pushplusTokenRef ? await resolveSecret(settings.pushplusTokenRef) : null;
    const req = buildPushplusRequest({ settings, text: messageTextFor('pushplus', task, runInfo, settings), task, token });
    return sendHttp(http, req, 'pushplus', signal, timeoutMs);
  },

  async tts({ task, runInfo, settings, http, signal, timeoutMs }) {
    const defaultPort = settings._webServerPort || settings.webServerPort || (settings.webServer && settings.webServer.port) || 3080;
    const rawBase = String(settings.ttsBaseUrl || '').trim();
    const base = (rawBase ? rawBase : `http://127.0.0.1:${defaultPort}`).replace(/\/+$/, '');
    const payload = { text: truncateText(messageTextFor('tts', task, runInfo, settings), 600) };
    const data = await postJson(http, `${base}/dsh-tts/speak`, { 'Content-Type': 'application/json' }, JSON.stringify(payload), 'tts', signal, timeoutMs);
    return { provider: data.provider || 'dsh-tts', tookMs: data.tookMs || null };
  },

  async gitea({ task, runInfo, settings, http, signal, timeoutMs, resolveSecret }) {
    const base = String(settings.giteaBaseUrl || '').replace(/\/+$/, '');
    const repo = String(settings.giteaRepo || '').trim();
    if (!base || !repo) throw new Error('gitea: giteaBaseUrl and giteaRepo are required');
    const token = settings.giteaTokenRef ? await resolveSecret(settings.giteaTokenRef) : '';
    if (!token) throw new Error(`gitea: credential "${settings.giteaTokenRef || ''}" did not resolve`);
    const payload = buildGiteaIssuePayload({ task, runInfo, settings });
    const issue = await postJson(
      http,
      `${base}/api/v1/repos/${repo}/issues`,
      { 'Content-Type': 'application/json', Authorization: `token ${token}` },
      JSON.stringify(payload),
      'gitea',
      signal,
      timeoutMs,
    );
    return { number: issue.number || null };
  },
};

/**
 * Deliver one run to one channel.
 * `resolveSecret(ref)` resolves credential references; `fetchFn` is injectable
 * so every channel is testable without network access.
 */
export async function sendToChannel({ channelId, task, runInfo, settings = {}, secrets = {}, fetchFn, timeoutMs = DEFAULT_DELIVERY_TIMEOUT_MS }) {
  const handler = CHANNEL_HANDLERS[channelId];
  if (!handler) throw new Error(`unknown channel: ${channelId}`);
  const resolveSecret = typeof secrets.resolveSecret === 'function' ? secrets.resolveSecret : async () => null;
  const http = fetchFn || globalThis.fetch;
  const effectiveTimeout = resolveDeliveryTimeoutMs(timeoutMs);
  const work = handler({
    task,
    runInfo,
    settings,
    secrets,
    http,
    resolveSecret,
    signal: deliverySignal(effectiveTimeout),
    timeoutMs: effectiveTimeout,
  });
  return withDeadline(work, effectiveTimeout, channelId);
}

/**
 * Deliver a finished run to every applicable channel.
 *
 * Channels are dispatched concurrently and every channel is individually
 * bounded (AbortSignal for fetch-based channels plus a hard deadline around the
 * whole handler), so a slow endpoint cannot delay the rest of the report nor
 * hold the cron callback open. Never throws: per-channel failures are returned
 * in `failures`.
 */
export async function deliverRun({ task, runInfo, settings = {}, secrets = {}, fetchFn, skipChannels }) {
  const timeoutMs = resolveDeliveryTimeoutMs(settings.deliveryTimeoutMs);

  let channels = [];
  try {
    channels = resolveChannels(task, settings);
  } catch (err) {
    return { channels: [], delivered: [], skipped: [], failures: [{ channel: 'router', error: (err && err.message) || String(err) }] };
  }

  const outcomes = await Promise.all(channels.map(async (channelId) => {
    try {
      // Delivery dedupe: a retried run must not notify a channel that already
      // received this report successfully (growth pack).
      if (skipChannels && skipChannels.has(channelId)) {
        return { channel: channelId, alreadyDelivered: true };
      }
      if (!shouldSendToChannel(channelId, task, runInfo, settings)) {
        return { channel: channelId, skipped: true };
      }
      const detail = await sendToChannel({ channelId, task, runInfo, settings, secrets, fetchFn, timeoutMs });
      return { channel: channelId, detail: detail || null };
    } catch (err) {
      return { channel: channelId, error: (err && err.message) || String(err) };
    }
  }));

  const delivered = [];
  const skipped = [];
  const skippedAlready = [];
  const failures = [];
  // Report ids that no longer exist before the per-channel results, so a task
  // still carrying a removed channel fails loudly instead of silently.
  let removed = [];
  try {
    removed = unknownChannels(task);
  } catch {
    removed = [];
  }
  for (const channelId of removed) {
    failures.push({ channel: channelId, error: `unknown channel: ${channelId}` });
  }
  for (const outcome of outcomes) {
    if (outcome.alreadyDelivered) skippedAlready.push(outcome.channel);
    else if (outcome.skipped) skipped.push(outcome.channel);
    else if (outcome.error) failures.push({ channel: outcome.channel, error: outcome.error });
    else delivered.push({ channel: outcome.channel, detail: outcome.detail });
  }
  return { channels, delivered, skipped, skippedAlready, failures };
}
