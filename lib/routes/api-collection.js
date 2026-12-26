import { createHash } from 'node:crypto';
import { parseScheduleExpression } from '../scheduler.js';
import { normalizeTaskType, normalizeReasoningEffort, CODE_EXECUTING_TYPES, EXTERNAL_RUNTIMES } from '../runtimes.js';
import { CHANNEL_IDS, unknownChannelIds } from '../channels.js';
import { MANAGED_BY_CONFIG, configOwnedMessage } from '../config-jobs.js';
import { sendJson, rejectCrossOrigin, readBody, SCRIPT_CONFIRM_HEADER, redactTaskSecrets, restoreTaskSecrets } from '../http-utils.js';
import {
  validateTaskType,
  validateTaskTags,
  RESERVED_TASK_IDS,
  isCodeExecutingTask,
} from '../task-transfer.js';
import { sanitizeAdaptiveConfig } from '../adaptive.js';
import { normalizeSloConfig } from '../slo.js';
import { listIncidents } from '../incidents.js';
import { sanitizeValidators } from '../validators.js';
import { normalizeWorkWindow } from '../work-windows.js';
import { normalizeWakeTrigger } from '../wake-triggers.js';
import { normalizeScopes } from '../scope-locks.js';
import { normalizeInputHashPaths } from '../input-hash.js';
import { sanitizeDependsOn, sanitizeJoinPolicy, validateDAG } from '../dag.js';
import { validateTaskRecord } from '../task-schema.js';
import {
  normalizeTaskDeliveryMode,
  normalizeQuietHours,
  normalizeDigestSchedule,
  normalizeEscalationConfig,
} from '../notification-queue.js';

export const NOT_FOUND = { ok: false, error: 'Task not found' };
export const NOT_ALLOWED = { ok: false, error: 'Method not allowed' };

/**
 * A task declared in the profile config is owned by that file (#50): the next
 * plugin start would revert any change made here, so every mutating route
 * refuses it and says where the task really lives.
 */
export function refuseConfigOwned(res, id) {
  sendJson(res, 409, { ok: false, error: configOwnedMessage(id) });
}

// ------------------------------------------------------------- collection

export async function handleTaskCollection({ store, scheduler, collection, req, res, url, scope, apiToken, ctx }) {
  // The alias family only exists for individual tasks.
  if (scope === 'action' || !collection) {
    sendJson(res, 405, NOT_ALLOWED);
    return;
  }
  if (req.method === 'GET') {
    if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
    listTasks({ store, scheduler, collection, req, res, url });
    return;
  }
  if (req.method === 'POST') {
    await createOrUpdateTask({ store, scheduler, req, res, apiToken, ctx });
    return;
  }
  sendJson(res, 405, NOT_ALLOWED);
}

export function listTasks({ store, scheduler, collection, req, res, url }) {
  const status = url.searchParams.get('status') || 'all';
  const query = url.searchParams.get('query') || '';
  const list = store.list({ status, query }).map((t) => ({
    ...redactTaskSecrets(t),
    running: scheduler.isRunning(t.id),
    runningSince: scheduler.runningSince(t.id),
  }));
  const stats = store.getAggregatedStats();
  const incidents = listIncidents(store, { status: 'open' });
  const payload = { ok: true, tasks: list, recommendations: collection.recommendations, stats, incidents };

  // Calculate ETag based on payload JSON representation (#134)
  const bodyString = JSON.stringify(payload);
  const etag = 'W/"' + createHash('sha1').update(bodyString).digest('hex') + '"';

  if (req && req.headers) {
    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === etag.slice(2))) {
      res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
  }

  if (typeof res.setHeader === 'function') {
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
  }
  sendJson(res, 200, payload);
}

export async function createOrUpdateTask({ store, scheduler, req, res, apiToken, ctx }) {
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  const { body: rawBody, error } = await readBody(req, res);
  if (error) return;
  const existing = rawBody.id ? store.get(rawBody.id) : null;
  const body = existing ? restoreTaskSecrets(rawBody, existing) : rawBody;
  const taskType = normalizeTaskType(body.type);
  if (!body.title || !body.schedule || (!body.prompt && taskType !== 'swarm')) {
    sendJson(res, 400, { ok: false, error: 'Fields title, schedule and prompt are required' });
    return;
  }
  const unknownChannels = unknownChannelIds(body.channels);
  if (unknownChannels.length) {
    sendJson(res, 400, {
      ok: false,
      error: 'Unknown channel ids: ' + unknownChannels.join(', '),
      unknownChannels,
    });
    return;
  }
  if ((CODE_EXECUTING_TYPES.includes(taskType) || isCodeExecutingTask({ ...body, type: taskType })) && req.headers[SCRIPT_CONFIRM_HEADER] !== 'script') {
    sendJson(res, 403, { ok: false, error: `Creating code-executing tasks over HTTP requires the x-dsh-cron-confirm: script header` });
    return;
  }
  const typeError = validateTaskType(taskType, body);
  if (typeError) {
    sendJson(res, 400, { ok: false, error: typeError });
    return;
  }
  let parsed;
  try {
    parsed = parseScheduleExpression(body.schedule);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
    return;
  }
  // A client-supplied id must not shadow the collection routes under
  // /dsh-cron/tasks, otherwise that task could never be fetched or deleted
  // again (#42 review finding).
  if (body.id && RESERVED_TASK_IDS.includes(String(body.id))) {
    sendJson(res, 400, { ok: false, error: `Task id "${body.id}" is reserved` });
    return;
  }
  // Create-or-update with an existing id is an update too, so the config-owned
  // refusal must apply here as well — otherwise the POST route would be a way
  // around the guard on PATCH (#50 review finding).
  if (body.id) {
    const existing = store.get(body.id);
    if (existing && existing.managedBy === MANAGED_BY_CONFIG) {
      refuseConfigOwned(res, body.id);
      return;
    }
  }
  let task;
  let validRecord;
  try {
    const record = buildTaskRecord(store, body, taskType, parsed);
    // dependsOn/onSuccess/branchRules now reach this path from the panel:
    // reject cycles the same way the cron tool does.
    const dagCheck = checkTaskDag(store, record);
    if (!dagCheck.ok) {
      sendJson(res, 422, { ok: false, error: dagCheck.error });
      return;
    }
    validRecord = validateTaskRecord(record);
  } catch (err) {
    sendJson(res, 400, { ok: false, error: 'Task validation failed: ' + err.message });
    return;
  }
  try {
    task = store.set(validRecord);
    await store.flushAsync();
  } catch (err) {
    sendJson(res, 500, { ok: false, error: 'Failed to persist task: ' + err.message });
    return;
  }
  if (task.status === 'active') {
    scheduler.scheduleTask(task);
  } else {
    scheduler.pauseTask(task.id);
  }
  sendJson(res, 200, { ok: true, task: redactTaskSecrets(task) });
}

/** Merge a create/update payload onto the stored task, if any. */
export function buildTaskRecord(store, body, taskType, parsed) {
  const current = body.id ? store.get(body.id) : null;
  const resolvedStatus = body.status || (current ? current.status : 'active');
  return {
    id: body.id,
    title: body.title,
    schedule: parsed.cronPattern || body.schedule,
    scheduleText: body.scheduleText || parsed.humanText,
    prompt: body.prompt !== undefined ? body.prompt : (current ? current.prompt : ''),
    type: taskType,
    delivery: body.delivery || 'current',
    status: resolvedStatus,
    tags: body.tags !== undefined ? validateTaskTags(body.tags) : (current ? validateTaskTags(current.tags) : []),
    syncToRepo: body.syncToRepo !== undefined ? Boolean(body.syncToRepo) : (current ? Boolean(current.syncToRepo) : false),
    provider: body.provider || undefined,
    model: body.model || undefined,
    reasoningEffort: normalizeReasoningEffort(
      taskType,
      body.reasoningEffort !== undefined ? body.reasoningEffort : (current ? current.reasoningEffort : undefined),
    ),
    fallbackProvider: body.fallbackProvider || undefined,
    fallbackModel: body.fallbackModel || undefined,
    notifyTelegram: body.notifyTelegram !== undefined ? Boolean(body.notifyTelegram) : (current ? current.notifyTelegram : undefined),
    onlyOnFailure: body.onlyOnFailure !== undefined ? Boolean(body.onlyOnFailure) : (current ? current.onlyOnFailure : undefined),
    timeoutSeconds: body.timeoutSeconds !== undefined ? Number(body.timeoutSeconds) : (current ? current.timeoutSeconds : 1800),
    overlapPolicy: body.overlapPolicy || (current ? current.overlapPolicy : 'skip'),
    kanbanMode: body.kanbanMode || (current ? current.kanbanMode : 'none'),
    timezone: body.timezone !== undefined ? String(body.timezone).trim() : (current ? current.timezone : ''),
    misfirePolicy: ['skip', 'runOnce', 'catchUpAll'].includes(body.misfirePolicy) ? body.misfirePolicy : (current ? (current.misfirePolicy || 'skip') : 'skip'),
    maxRetries: body.maxRetries !== undefined ? Math.min(Math.max(0, Number(body.maxRetries) || 0), 20) : (current ? Math.min(Number(current.maxRetries) || 0, 20) : 0),
    retryBackoffMs: body.retryBackoffMs !== undefined ? Math.max(1000, Number(body.retryBackoffMs) || 30000) : (current ? (Number(current.retryBackoffMs) || 30000) : 30000),
    permissionPreset: !EXTERNAL_RUNTIMES.includes(taskType) && ['default', 'read-only', 'workspace-write', 'danger-full-access', 'full'].includes(body.permissionPreset) ? body.permissionPreset : (current && !EXTERNAL_RUNTIMES.includes(taskType) ? (current.permissionPreset || 'default') : 'default'),
    validators: Array.isArray(body.validators) ? sanitizeValidators(body.validators) : (current ? current.validators : undefined),
    ...mergeExecutionFields(current, body, parsed),
  };
}

// export/import logic moved to ./api-import-export.js

/**
 * Runtime and execution settings of a task, merged onto the stored one. Split
 * out of buildTaskRecord so both stay readable.
 */
export function mergeExecutionFields(current, body, parsed) {
  return {
    env: body.env && typeof body.env === 'object' ? body.env : (current ? current.env : undefined),
    cwd: body.cwd !== undefined ? String(body.cwd).trim() : (current ? current.cwd : ''),
    channels: Array.isArray(body.channels)
      ? body.channels.filter((c) => CHANNEL_IDS.includes(c))
      : (current ? current.channels : undefined),
    template: body.template !== undefined ? String(body.template) : (current ? current.template : ''),
    silentRule: body.silentRule !== undefined ? String(body.silentRule) : (current ? current.silentRule : ''),
    inspectOnFailure: body.inspectOnFailure !== undefined ? Boolean(body.inspectOnFailure) : (current ? Boolean(current.inspectOnFailure) : false),
    deliveryMode: body.deliveryMode !== undefined
      ? normalizeTaskDeliveryMode(body.deliveryMode)
      : (current ? current.deliveryMode : ''),
    quietHours: body.quietHours !== undefined ? normalizeQuietHours(body.quietHours) : (current ? current.quietHours : ''),
    digestSchedule: body.digestSchedule !== undefined ? normalizeDigestSchedule(body.digestSchedule) : (current ? current.digestSchedule : ''),
    escalation: body.escalation !== undefined
      ? (body.escalation === null ? null : normalizeEscalationConfig(body.escalation))
      : (current ? current.escalation : undefined),
    workspaceId: body.workspaceId !== undefined ? String(body.workspaceId).trim() : (current ? current.workspaceId : ''),
    worktree: body.worktree !== undefined ? Boolean(body.worktree) : (current ? Boolean(current.worktree) : false),
    keepWorktree: body.keepWorktree !== undefined ? Boolean(body.keepWorktree) : (current ? Boolean(current.keepWorktree) : false),
    captureGitDiff: body.captureGitDiff !== undefined ? Boolean(body.captureGitDiff) : (body.captureDiff !== undefined ? Boolean(body.captureDiff) : (current ? current.captureGitDiff : undefined)),
    httpMethod: body.httpMethod ? String(body.httpMethod).toUpperCase() : (current ? current.httpMethod : 'GET'),
    httpUrl: body.httpUrl !== undefined ? String(body.httpUrl).trim() : (current ? current.httpUrl : ''),
    httpHeaders: body.httpHeaders !== undefined ? body.httpHeaders : (current ? current.httpHeaders : undefined),
    httpBody: body.httpBody !== undefined ? String(body.httpBody) : (current ? current.httpBody : ''),
    sshProfileId: body.sshProfileId !== undefined ? String(body.sshProfileId).trim() : (current ? current.sshProfileId : ''),
    sshTarget: body.sshTarget !== undefined ? String(body.sshTarget).trim() : (current ? current.sshTarget : ''),
    sshPort: body.sshPort !== undefined ? Number(body.sshPort) || 0 : (current ? current.sshPort : 0),
    sshKeyPath: body.sshKeyPath !== undefined ? String(body.sshKeyPath).trim() : (current ? current.sshKeyPath : ''),
    dockerImage: body.dockerImage !== undefined ? String(body.dockerImage).trim() : (current ? current.dockerImage : ''),
    pythonPath: body.pythonPath !== undefined ? String(body.pythonPath).trim() : (current ? current.pythonPath : ''),
    nodePath: body.nodePath !== undefined ? String(body.nodePath).trim() : (current ? current.nodePath : ''),
    skillName: body.skillName !== undefined ? String(body.skillName).trim() : (current ? current.skillName : ''),
    workflowName: body.workflowName !== undefined ? String(body.workflowName).trim() : (current ? current.workflowName : ''),
    oneShot: Boolean((parsed && parsed.isOneShot) || (body && body.oneShot)),
    targetTimestamp: parsed && parsed.isOneShot
      ? (current && current.schedule === (parsed.cronPattern || body.schedule) ? (current.targetTimestamp || parsed.targetTimestamp) : parsed.targetTimestamp)
      : (current ? current.targetTimestamp : undefined),
    costLimitUsd: body.costLimitUsd !== undefined ? (body.costLimitUsd === null ? null : (Number(body.costLimitUsd) > 0 ? Number(body.costLimitUsd) : null)) : (current ? current.costLimitUsd : undefined),
    maxRunCostUsd: body.maxRunCostUsd !== undefined ? (body.maxRunCostUsd === null ? null : (Number(body.maxRunCostUsd) > 0 ? Number(body.maxRunCostUsd) : null)) : (current ? current.maxRunCostUsd : undefined),
    slo: body.slo !== undefined ? (body.slo === null ? null : (normalizeSloConfig(body.slo) || null)) : (current ? current.slo : undefined),
    dailyCostLimitUsd: body.dailyCostLimitUsd !== undefined ? (body.dailyCostLimitUsd === null ? null : (Number(body.dailyCostLimitUsd) > 0 ? Number(body.dailyCostLimitUsd) : null)) : (current ? current.dailyCostLimitUsd : undefined),
    tokenLimit: body.tokenLimit !== undefined ? (body.tokenLimit === null ? null : (Number(body.tokenLimit) > 0 ? Number(body.tokenLimit) : null)) : (current ? current.tokenLimit : undefined),
    pausedReason: body.pausedReason !== undefined ? (body.pausedReason ? String(body.pausedReason) : null) : (current ? current.pausedReason : undefined),
    agentPreset: body.agentPreset !== undefined ? String(body.agentPreset).trim() : (current ? (current.agentPreset || '') : ''),
    targetSessionId: body.targetSessionId !== undefined ? String(body.targetSessionId).trim() : (current ? (current.targetSessionId || '') : ''),
    targetSessionReset: body.targetSessionReset !== undefined ? String(body.targetSessionReset).trim() : (current ? (current.targetSessionReset || 'never') : 'never'),
    sessionTitle: body.sessionTitle !== undefined ? String(body.sessionTitle).trim() : (current ? (current.sessionTitle || '') : ''),
    webhookEnabled: body.webhookEnabled !== undefined
      ? Boolean(body.webhookEnabled)
      : (body.webhookTrigger?.enabled !== undefined ? Boolean(body.webhookTrigger.enabled) : (current ? Boolean(current.webhookEnabled || current.webhookTrigger?.enabled) : false)),
    webhookToken: body.webhookToken !== undefined
      ? String(body.webhookToken).trim()
      : (body.webhookTrigger?.token ? String(body.webhookTrigger.token).trim() : (current ? (current.webhookToken || current.webhookTrigger?.token || '') : '')),
    webhookSecret: body.webhookSecret !== undefined
      ? String(body.webhookSecret).trim()
      : (body.webhookTrigger?.secret ? String(body.webhookTrigger.secret).trim() : (current ? (current.webhookSecret || current.webhookTrigger?.secret || '') : '')),
    webhookDebounceMs: body.webhookDebounceMs !== undefined
      ? (Number(body.webhookDebounceMs) || 0)
      : (body.webhookTrigger?.debounceMs !== undefined ? (Number(body.webhookTrigger.debounceMs) || 0) : (current ? (Number(current.webhookDebounceMs || current.webhookTrigger?.debounceMs) || 0) : 0)),
    onSuccess: body.onSuccess !== undefined ? String(body.onSuccess).trim() : (current ? (current.onSuccess || '') : ''),
    onFailure: body.onFailure !== undefined ? String(body.onFailure).trim() : (current ? (current.onFailure || '') : ''),
    heartbeatIntervalSeconds: body.heartbeatIntervalSeconds !== undefined ? Number(body.heartbeatIntervalSeconds) : (current ? (Number(current.heartbeatIntervalSeconds) || 0) : 0),
    gracePeriodSeconds: body.gracePeriodSeconds !== undefined ? Number(body.gracePeriodSeconds) : (current ? (Number(current.gracePeriodSeconds) || 300) : 300),
    preflightType: body.preflightType !== undefined ? String(body.preflightType).trim().toLowerCase() : (current ? (current.preflightType || 'none') : 'none'),
    preflightTarget: body.preflightTarget !== undefined ? String(body.preflightTarget).trim() : (current ? (current.preflightTarget || '') : ''),
    priority: body.priority !== undefined ? (Number.isFinite(Number(body.priority)) ? Number(body.priority) : 5) : (current && Number.isFinite(Number(current.priority)) ? Number(current.priority) : 5),
    concurrencyGroup: body.concurrencyGroup !== undefined ? String(body.concurrencyGroup).trim() : (current ? (current.concurrencyGroup || 'default') : 'default'),
    selfHealingCommand: body.selfHealingCommand !== undefined ? String(body.selfHealingCommand).trim() : (current ? (current.selfHealingCommand || '') : ''),
    autoDiagnose: body.autoDiagnose !== undefined ? Boolean(body.autoDiagnose) : (current ? Boolean(current.autoDiagnose) : false),
    adaptive: body.adaptive !== undefined ? sanitizeAdaptiveConfig(body.adaptive) : (current ? current.adaptive : undefined),
    adaptiveState: current ? current.adaptiveState : undefined,
    // Panel-only fields that used to be silently dropped on create/update:
    // the form submitted them, buildTaskRecord never forwarded them, and the
    // task ran without its window / trigger / locks (GH #31 audit).
    dependsOn: body.dependsOn !== undefined ? sanitizeDependsOn(body.dependsOn) : (current ? (current.dependsOn || []) : []),
    joinPolicy: body.joinPolicy !== undefined ? sanitizeJoinPolicy(body.joinPolicy) : (current ? (current.joinPolicy || 'all_success') : 'all_success'),
    elseTask: body.elseTask !== undefined ? String(body.elseTask).trim() || undefined : (current ? current.elseTask : undefined),
    autoHeal: body.autoHeal !== undefined ? Boolean(body.autoHeal) : (current ? Boolean(current.autoHeal) : false),
    requireApproval: body.requireApproval !== undefined ? Boolean(body.requireApproval) : (current ? Boolean(current.requireApproval) : false),
    workWindow: body.workWindow !== undefined ? normalizeWorkWindow(body.workWindow) : (current ? current.workWindow : undefined),
    wakeTrigger: body.wakeTrigger !== undefined ? normalizeWakeTrigger(body.wakeTrigger) : (current ? current.wakeTrigger : undefined),
    writeScopes: body.writeScopes !== undefined ? normalizeScopes(body.writeScopes) : (current ? normalizeScopes(current.writeScopes) : undefined),
    inputHashPaths: body.inputHashPaths !== undefined ? normalizeInputHashPaths(body.inputHashPaths) : (current ? normalizeInputHashPaths(current.inputHashPaths) : undefined),
    skipIfUnchanged: body.skipIfUnchanged !== undefined ? Boolean(body.skipIfUnchanged) : (current ? Boolean(current.skipIfUnchanged) : false),
    timeBoxMinutes: body.timeBoxMinutes !== undefined ? Math.max(0, Number(body.timeBoxMinutes) || 0) : (current ? (Number(current.timeBoxMinutes) || 0) : 0),
  };
}

/** DAG cycle check shared by the HTTP create/update path and the cron tool. */
export function checkTaskDag(store, taskData) {
  return validateDAG(store?.tasks || {}, taskData);
}


