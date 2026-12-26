import { sendJson, rejectCrossOrigin } from '../http-utils.js';

/**
 * Notification digest queue endpoints (#536).
 * GET returns the pending queue size; POST flushes it immediately.
 */
export async function handleNotificationQueueRoute({ store, scheduler, req, res, apiToken, ctx }) {
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  if (rejectCrossOrigin(req, res, { apiToken: apiToken || settings.apiToken, ctx })) return;
  const queueSize = scheduler && scheduler.notificationQueue && typeof scheduler.notificationQueue.size === 'function'
    ? scheduler.notificationQueue.size()
    : 0;
  if (req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      queueSize,
      deliveryMode: settings.deliveryMode || 'immediate',
      quietHours: settings.quietHours || '',
      digestSchedule: settings.digestSchedule || '',
    });
    return;
  }
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  if (!scheduler || typeof scheduler.flushNotificationQueue !== 'function') {
    sendJson(res, 503, { ok: false, error: 'Notification queue is unavailable' });
    return;
  }
  try {
    const result = await scheduler.flushNotificationQueue();
    sendJson(res, 200, {
      ...result,
      queueSize: scheduler.notificationQueue && typeof scheduler.notificationQueue.size === 'function'
        ? scheduler.notificationQueue.size()
        : 0,
    });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
  }
}
