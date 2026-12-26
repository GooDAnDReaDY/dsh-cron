import { sendJson, rejectCrossOrigin, readBody } from '../http-utils.js';
import { NOT_FOUND, NOT_ALLOWED } from './api-collection.js';
import { buildRunPairDiff } from '../run-diff.js';
import { runReplaySandbox, ReplayError } from '../replay.js';

function findTaskRun(store, taskId, runId) {
  if (!runId) return null;
  const history = typeof store.getHistory === 'function' ? store.getHistory(taskId, 1000) : [];
  const hit = history.find((run) => run && run.id === runId);
  if (hit) return hit;
  if (typeof store.getRun === 'function') {
    const found = store.getRun(runId);
    if (found && found.taskId === taskId) return found;
  }
  return null;
}

export async function handleTaskRunsRoute({ store, scheduler, req, res, url, id, subAction, nestedAction, apiToken, ctx }) {
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  const task = store && typeof store.get === 'function' ? store.get(id) : null;
  if (!task) {
    sendJson(res, 404, NOT_FOUND);
    return;
  }

  if (req.method === 'GET' && subAction === 'diff') {
    const history = typeof store.getHistory === 'function' ? store.getHistory(id, 1000) : [];
    if (history.length < 2 && !url.searchParams.get('from') && !url.searchParams.get('to')) {
      sendJson(res, 400, { ok: false, error: 'At least two runs are required for a diff' });
      return;
    }
    const toId = url.searchParams.get('to') || '';
    const fromId = url.searchParams.get('from') || '';
    let toRun = null;
    let fromRun = null;
    if (toId) {
      toRun = history.find((run) => run && run.id === toId);
      if (!toRun) {
        sendJson(res, 404, { ok: false, error: 'Target run not found' });
        return;
      }
    }
    if (fromId) {
      fromRun = history.find((run) => run && run.id === fromId);
      if (!fromRun) {
        sendJson(res, 404, { ok: false, error: 'Base run not found' });
        return;
      }
    }
    if (!toRun && history.length > 0) toRun = history[0];
    if (!fromRun && toRun) {
      const toIndex = history.findIndex((run) => run && run.id === toRun.id);
      fromRun = toIndex >= 0 ? history[toIndex + 1] : history.find((run) => run && run.id !== toRun.id);
      if (!fromRun) fromRun = history.find((run) => run && run.id !== toRun.id);
    }
    if (!toRun && history.length > 0) toRun = history[0];
    if (!fromRun && history.length > 0) fromRun = history.find((run) => run && (!toRun || run.id !== toRun.id));
    if (!fromRun || !toRun) {
      sendJson(res, 400, { ok: false, error: 'At least two runs are required for a diff' });
      return;
    }
    const format = url.searchParams.get('format') === 'side-by-side' ? 'side-by-side' : 'unified';
    let result;
    try {
      result = buildRunPairDiff(fromRun, toRun, { format });
    } catch (diffErr) {
      sendJson(res, 500, { ok: false, error: `Could not build diff: ${diffErr.message}` });
      return;
    }
    sendJson(res, 200, {
      ok: true,
      taskId: id,
      format,
      fromRun: { id: fromRun.id, at: fromRun.at || null, status: fromRun.status || '' },
      toRun: { id: toRun.id, at: toRun.at || null, status: toRun.status || '' },
      ...result,
    });
    return;
  }

  if (req.method === 'POST' && subAction && nestedAction === 'replay') {
    const run = findTaskRun(store, id, subAction);
    if (!run) {
      sendJson(res, 404, { ok: false, error: 'Run not found' });
      return;
    }
    const { body, error } = await readBody(req, res);
    if (error) return;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object' });
      return;
    }
    if (body.overrides !== undefined && (body.overrides === null || typeof body.overrides !== 'object' || Array.isArray(body.overrides))) {
      sendJson(res, 400, { ok: false, error: 'overrides must be a JSON object' });
      return;
    }
    const overrides = body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides)
      ? body.overrides
      : Object.fromEntries(
        ['prompt', 'script', 'model', 'provider', 'inputSnapshot']
          .filter((key) => body[key] !== undefined)
          .map((key) => [key, body[key]]),
      );
    try {
      const result = await runReplaySandbox({ store, scheduler, task, run, overrides, ctx });
      sendJson(res, 200, { ok: true, ...result });
    } catch (err) {
      const status = err instanceof ReplayError ? err.statusCode : (err.statusCode || 500);
      sendJson(res, status, {
        ok: false,
        error: (err && err.message) || String(err),
        ...(err && err.code ? { code: err.code } : {}),
      });
    }
    return;
  }

  sendJson(res, 405, NOT_ALLOWED);
}
