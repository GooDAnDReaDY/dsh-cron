import { sendJson, rejectCrossOrigin, readBody } from '../http-utils.js';
import { NOT_FOUND, NOT_ALLOWED } from './api-collection.js';
import { taskStateScope, TaskStateError } from '../store/task-state.js';

function decodeKeySegment(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  try {
    return decodeURIComponent(String(raw));
  } catch {
    const err = new Error('State key path segment is not valid URL encoding');
    err.statusCode = 400;
    throw err;
  }
}

export async function handleTaskStateRoute({ store, req, res, id, key, apiToken, ctx }) {
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  const task = store && typeof store.get === 'function' ? store.get(id) : null;
  if (!task) {
    sendJson(res, 404, NOT_FOUND);
    return;
  }
  const stateStore = store.taskState;
  if (!stateStore) {
    sendJson(res, 503, { ok: false, error: 'Task state store is unavailable' });
    return;
  }
  const scope = taskStateScope(id);
  try {
    if (req.method === 'GET') {
      if (key !== undefined && key !== null && key !== '') {
        const decodedKey = decodeKeySegment(key);
        const meta = stateStore.getStateWithMeta(scope);
        const exists = Object.prototype.hasOwnProperty.call(meta.state, decodedKey);
        sendJson(res, 200, {
          ok: true,
          taskId: id,
          key: decodedKey,
          exists,
          value: exists ? meta.state[decodedKey] : null,
          updatedAt: meta.updatedAt,
        });
        return;
      }
      const meta = stateStore.getStateWithMeta(scope);
      sendJson(res, 200, {
        ok: true,
        taskId: id,
        state: meta.state,
        updatedAt: meta.updatedAt,
        keyCount: meta.keyCount,
        sizeBytes: meta.sizeBytes,
      });
      return;
    }

    if (req.method === 'PUT' || req.method === 'PATCH') {
      const { body, error } = await readBody(req, res);
      if (error) return;
      let nextState = body;
      if (body && typeof body === 'object' && !Array.isArray(body)
        && Object.prototype.hasOwnProperty.call(body, 'state')) {
        nextState = body.state;
      }
      if (!nextState || typeof nextState !== 'object' || Array.isArray(nextState)) {
        sendJson(res, 400, { ok: false, error: 'Request body must be a JSON object state or { "state": { ... } }' });
        return;
      }
      const meta = req.method === 'PATCH'
        ? stateStore.updateState(scope, nextState, { merge: true })
        : stateStore.setState(scope, nextState);
      sendJson(res, 200, {
        ok: true,
        taskId: id,
        state: meta.state,
        updatedAt: meta.updatedAt,
        keyCount: meta.keyCount,
        sizeBytes: meta.sizeBytes,
      });
      return;
    }

    if (req.method === 'DELETE') {
      let meta;
      if (key !== undefined && key !== null && key !== '') {
        meta = stateStore.deleteKey(scope, decodeKeySegment(key));
      } else {
        meta = stateStore.clear(scope);
      }
      sendJson(res, 200, {
        ok: true,
        taskId: id,
        state: meta.state,
        updatedAt: meta.updatedAt,
        keyCount: meta.keyCount,
        sizeBytes: meta.sizeBytes,
      });
      return;
    }

    sendJson(res, 405, NOT_ALLOWED);
  } catch (err) {
    const status = err instanceof TaskStateError ? (err.statusCode || 400) : (err.statusCode || 500);
    sendJson(res, status, { ok: false, error: (err && err.message) || String(err), ...(err.code ? { code: err.code } : {}) });
  }
}
