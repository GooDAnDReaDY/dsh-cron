import { calculate24hTimeline } from '../timeline.js';
import { previewSchedule } from '../scheduler.js';
import { sendJson, readBody, rejectCrossOrigin } from '../http-utils.js';

const NOT_ALLOWED = { ok: false, error: 'Method not allowed' };

export function handleHeartbeatPing({ store, req, res, taskId, apiToken: explicitToken, ctx }) {
  if (req.method !== 'POST') {
    sendJson(res, 405, NOT_ALLOWED);
    return;
  }
  const apiToken = explicitToken || store?.getSettings?.()?.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

  const task = store.get(taskId);
  if (!task) {
    sendJson(res, 404, { ok: false, error: 'Task not found' });
    return;
  }
  const result = typeof store.recordHeartbeat === 'function' ? store.recordHeartbeat(taskId) : null;
  if (!result) {
    sendJson(res, 500, { ok: false, error: 'Could not record heartbeat' });
    return;
  }
  sendJson(res, 200, result);
}

export async function handleSchedulePreview({ req, res, url, store, apiToken: explicitToken, ctx }) {
  const apiToken = explicitToken || store?.getSettings?.()?.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

  let schedule = '';
  let timezone = '';
  let count = 5;

  if (req.method === 'POST') {
    const { body, error } = await readBody(req, res);
    if (error) return;
    schedule = body.schedule || '';
    timezone = body.timezone || '';
    count = body.count || 5;
  } else if (req.method === 'GET') {
    schedule = url.searchParams.get('schedule') || '';
    timezone = url.searchParams.get('timezone') || '';
    count = parseInt(url.searchParams.get('count') || '5', 10);
  } else {
    sendJson(res, 405, NOT_ALLOWED);
    return;
  }

  if (!schedule) {
    sendJson(res, 400, { ok: false, error: 'Field "schedule" is required' });
    return;
  }

  try {
    const preview = previewSchedule(schedule, { timezone, count });
    sendJson(res, 200, { ok: true, ...preview });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
}

export async function handleDryRunTask({ store, scheduler, req, res, id, apiToken: explicitToken, ctx }) {
  const apiToken = explicitToken || store?.getSettings?.()?.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  const task = store.get(id);
  if (!task) {
    sendJson(res, 404, { ok: false, error: 'Task not found' });
    return;
  }

  try {
    const outcome = await scheduler.runTask(id, { dryRun: true });
    sendJson(res, 200, outcome || { ok: true, status: 'completed' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}

export async function handleScheduleTimeline({ req, res, url, store, scheduler, apiToken: explicitToken, ctx }) {
  const apiToken = explicitToken || store?.getSettings?.()?.apiToken;
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;

  if (req.method !== 'GET') {
    sendJson(res, 405, NOT_ALLOWED);
    return;
  }

  // Clamp the window: an unbounded ?hours= allocated one bucket object per
  // hour — a cheap loopback DoS (audit 2026-11-29).
  const rawHours = parseInt(url.searchParams.get('hours') || '24', 10);
  const hours = Number.isFinite(rawHours) && rawHours > 0 ? Math.min(rawHours, 720) : 24;
  const tasks = typeof store?.list === 'function' ? store.list() : [];
  const maxConcurrent = store?.getSettings?.()?.maxConcurrent || 3;

  try {
    const timeline = calculate24hTimeline({ tasks, maxConcurrent, hoursCount: hours });
    sendJson(res, 200, { ok: true, timeline });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message });
  }
}
