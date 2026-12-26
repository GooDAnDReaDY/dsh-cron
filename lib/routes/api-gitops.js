import { sendJson, rejectCrossOrigin, readBody, SCRIPT_CONFIRM_HEADER } from '../http-utils.js';
import { exportGitopsTasks, planGitopsSync, importGitopsTasks, GitopsError, readGitopsFiles } from '../gitops-sync.js';
import { logger } from '../logger.js';

function workspacePath(workspace) {
  if (!workspace || typeof workspace !== 'object') return '';
  const value = workspace.path || workspace.root || workspace.dir || workspace.cwd || '';
  return typeof value === 'string' ? value.trim() : '';
}

function workspaceIdOf(workspace) {
  if (!workspace || typeof workspace !== 'object') return '';
  if (workspace.id !== undefined && workspace.id !== null && String(workspace.id).trim()) return String(workspace.id).trim();
  return workspacePath(workspace);
}

function workspaceLabel(workspace, id) {
  if (workspace && typeof workspace === 'object') {
    if (workspace.name !== undefined && workspace.name !== null && String(workspace.name).trim()) return String(workspace.name).trim();
    if (workspace.title !== undefined && workspace.title !== null && String(workspace.title).trim()) return String(workspace.title).trim();
  }
  return id;
}

function getRegistry(ctx) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') {
      const viaGet = ctx.get('workspaceRegistry') || ctx.get('workspaces');
      if (viaGet) return viaGet;
    }
  } catch (err) {
    logger.debug?.(`[dsh-cron] workspace registry get failed: ${err?.message || err}`);
  }
  try {
    return ctx.workspaceRegistry || ctx.workspaces || null;
  } catch (err) {
    logger.debug?.(`[dsh-cron] workspace registry access failed: ${err?.message || err}`);
    return null;
  }
}

export async function listGitopsWorkspaces(ctx) {
  const registry = getRegistry(ctx);
  if (!registry || typeof registry.list !== 'function') return [];
  let raw = registry.list();
  if (raw && typeof raw.then === 'function') raw = await raw;
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const workspace of raw) {
    if (!workspace || typeof workspace !== 'object') continue;
    const id = workspaceIdOf(workspace);
    const rootDir = workspacePath(workspace);
    if (!id || !rootDir || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: workspaceLabel(workspace, id) });
  }
  return out;
}

async function resolveWorkspaceTarget(ctx, workspaceId) {
  const wanted = String(workspaceId || '').trim();
  if (!wanted) throw new GitopsError('workspaceId is required');
  const registry = getRegistry(ctx);
  if (!registry || typeof registry.list !== 'function') throw new GitopsError('Workspace registry is unavailable', 503);
  let raw = registry.list();
  if (raw && typeof raw.then === 'function') raw = await raw;
  const list = Array.isArray(raw) ? raw : [];
  let found = null;
  for (const workspace of list) {
    if (!workspace || typeof workspace !== 'object') continue;
    const id = workspaceIdOf(workspace);
    if (id === wanted) {
      found = workspace;
      break;
    }
  }
  if (!found) throw new GitopsError('Workspace not found', 404);
  const rootDir = workspacePath(found);
  if (!rootDir) throw new GitopsError('Workspace has no directory path', 400);
  return { id: workspaceIdOf(found), label: workspaceLabel(found, workspaceIdOf(found)), rootDir };
}

function gitopsErrorResponse(res, err) {
  if (err instanceof GitopsError) {
    sendJson(res, err.statusCode || 400, { ok: false, error: err.message, code: err.code });
    return;
  }
  logger.error('[dsh-cron] GitOps request failed:', err?.message || err);
  sendJson(res, 500, { ok: false, error: (err && err.message) || String(err) });
}

function codeImportNeedsConfirm(files, plan, resolveConflicts = {}) {
  for (const item of plan.items || []) {
    if (!item.codeExecuting) continue;
    if (item.action === 'create' || item.action === 'update') return true;
    if (item.action === 'conflict') {
      const choice = Object.prototype.hasOwnProperty.call(resolveConflicts, item.taskId)
        ? resolveConflicts[item.taskId]
        : undefined;
      if (choice === 'file') return true;
    }
  }
  return false;
}

export async function handleGitopsWorkspacesRoute({ req, res, apiToken, ctx }) {
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const workspaces = await listGitopsWorkspaces(ctx);
  sendJson(res, 200, { ok: true, workspaces });
}

export async function handleGitopsActionRoute({ action, store, scheduler, req, res, apiToken, ctx }) {
  if (rejectCrossOrigin(req, res, { apiToken, ctx })) return;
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
  try {
    const target = await resolveWorkspaceTarget(ctx, body.workspaceId);
    const tag = body.tag !== undefined ? String(body.tag || '').trim() : '';
    const includeAll = body.includeAll === true;
    const tasks = store.list({ status: 'all' });
    if (action === 'plan') {
      const plan = planGitopsSync({ tasks, rootDir: target.rootDir, tag, includeAll });
      sendJson(res, 200, { ...plan, workspace: { id: target.id, label: target.label } });
      return;
    }
    if (action === 'export') {
      const result = exportGitopsTasks({ tasks, rootDir: target.rootDir, tag, includeAll });
      sendJson(res, 200, { ...result, workspace: { id: target.id, label: target.label } });
      return;
    }
    if (action === 'import') {
      const loaded = readGitopsFiles(target.rootDir);
      const plan = planGitopsSync({ tasks, rootDir: target.rootDir, tag, includeAll, preloaded: loaded });
      const resolutions = body.resolveConflicts && typeof body.resolveConflicts === 'object' ? body.resolveConflicts : {};
      if (codeImportNeedsConfirm(loaded.files, plan, resolutions) && req.headers[SCRIPT_CONFIRM_HEADER] !== 'script') {
        sendJson(res, 403, { ok: false, error: 'Importing code-executing tasks from GitOps requires the x-dsh-cron-confirm: script header' });
        return;
      }
      const result = await importGitopsTasks({
        store,
        scheduler,
        rootDir: target.rootDir,
        tag,
        includeAll,
        deleteMissing: body.deleteMissing === true,
        resolveConflicts: resolutions,
        preloaded: loaded,
        precomputedPlan: plan,
      });
      if (!result.ok) {
        sendJson(res, 409, result);
        return;
      }
      sendJson(res, 200, { ...result, workspace: { id: target.id, label: target.label } });
      return;
    }
    sendJson(res, 404, { ok: false, error: 'Unknown GitOps action' });
  } catch (err) {
    gitopsErrorResponse(res, err);
  }
}
