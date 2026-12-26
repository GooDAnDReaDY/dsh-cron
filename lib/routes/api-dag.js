import { sendJson, rejectCrossOrigin, readBody, redactTaskSecrets } from '../http-utils.js';
import { applyDagUpdates } from '../dag.js';
import { isConfigOwned, configOwnedMessage } from '../config-jobs.js';
import { validateTaskRecord } from '../task-schema.js';
import { logger } from '../logger.js';

/**
 * Atomic batch edge/barrier editor save (#538).
 * Validates every task/target and the resulting DAG before touching the store;
 * a write failure rolls all touched tasks back to their previous records.
 */
export async function handleDagApplyRoute({ store, scheduler, req, res, apiToken, ctx }) {
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  if (rejectCrossOrigin(req, res, { apiToken: apiToken || settings.apiToken, ctx })) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const { body, error } = await readBody(req, res);
  if (error) return;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
    return;
  }
  if (!Array.isArray(body.updates)) {
    sendJson(res, 400, { ok: false, error: 'updates must be an array' });
    return;
  }
  const tasks = typeof store.list === 'function' ? store.list({ status: 'all' }) : [];
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const update of body.updates) {
    if (!update || typeof update !== 'object') continue;
    const taskId = String(update.taskId || '').trim();
    const existing = byId.get(taskId);
    if (existing && isConfigOwned(existing)) {
      sendJson(res, 409, { ok: false, error: configOwnedMessage(taskId) });
      return;
    }
  }
  const result = applyDagUpdates(tasks, body.updates);
  if (!result.ok) {
    sendJson(res, 400, {
      ok: false,
      error: result.error,
      ...(Array.isArray(result.cycle) && result.cycle.length > 0 ? { cycle: result.cycle } : {}),
    });
    return;
  }
  const updatedIds = result.updates.map((item) => item.taskId);
  for (const item of result.updates) {
    const merged = result.tasks.find((task) => task.id === item.taskId);
    try {
      validateTaskRecord(merged);
    } catch (validationErr) {
      sendJson(res, 400, { ok: false, error: `Task "${item.taskId}" is invalid: ${validationErr.message}` });
      return;
    }
  }
  const previous = new Map();
  const applied = [];
  try {
    for (const item of result.updates) {
      const before = store.get(item.taskId);
      previous.set(item.taskId, before ? { ...before } : null);
      const merged = result.tasks.find((task) => task.id === item.taskId);
      store.set(merged);
      applied.push(item.taskId);
    }
    if (typeof store.flushAsync === 'function') await store.flushAsync();
  } catch (writeErr) {
    for (const taskId of applied.reverse()) {
      try {
        const before = previous.get(taskId);
        if (before) store.set(before);
        else if (typeof store.delete === 'function') store.delete(taskId);
      } catch (rollbackErr) {
        logger.warn(`[dsh-cron] DAG apply rollback failed for task "${taskId}":`, rollbackErr?.message || rollbackErr);
      }
    }
    logger.error('[dsh-cron] DAG apply failed and was rolled back:', writeErr?.message || writeErr);
    sendJson(res, 500, { ok: false, error: `DAG apply failed and was rolled back: ${writeErr.message}` });
    return;
  }
  for (const taskId of updatedIds) {
    try {
      const saved = store.get(taskId);
      if (!saved) continue;
      if (saved.status === 'active' && typeof scheduler?.scheduleTask === 'function') {
        scheduler.scheduleTask(saved);
      } else if (typeof scheduler?.pauseTask === 'function') {
        scheduler.pauseTask(taskId);
      }
    } catch (rescheduleErr) {
      logger.warn(`[dsh-cron] DAG apply reschedule failed for task "${taskId}":`, rescheduleErr?.message || rescheduleErr);
    }
  }
  const affected = updatedIds.map((taskId) => store.get(taskId)).filter(Boolean).map((task) => redactTaskSecrets(task));
  sendJson(res, 200, {
    ok: true,
    updated: updatedIds.length,
    taskIds: updatedIds,
    tasks: affected,
  });
}
