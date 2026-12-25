/**
 * SLO incidents (growth pack, issue #530, item 5).
 *
 * Opens one incident per task + breach kind, resolves it automatically when
 * the next evaluation is clean, and notifies through the task's own channels
 * only when an incident opens. Incidents persist in the store snapshot and
 * are capped so the file stays bounded.
 */
import { randomUUID } from 'node:crypto';
import { logger } from './logger.js';
import { bestEffort } from './best-effort.js';
import { normalizeSloConfig, evaluateSlo } from './slo.js';

export const MAX_INCIDENTS = 200;

export function ensureIncidents(store) {
  if (!Array.isArray(store.incidents)) store.incidents = [];
  return store.incidents;
}

export function listIncidents(store, { status = 'all' } = {}) {
  const list = ensureIncidents(store);
  const wanted = String(status || 'all').toLowerCase();
  const filtered = wanted === 'all' ? list : list.filter((incident) => incident.status === wanted);
  return filtered.slice().sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
}

function capIncidents(store) {
  const list = ensureIncidents(store);
  if (list.length <= MAX_INCIDENTS) return;
  // Drop the oldest resolved incidents first, then oldest overall.
  list.sort((a, b) => {
    const resolvedA = a.status === 'open' ? 1 : 0;
    const resolvedB = b.status === 'open' ? 1 : 0;
    return resolvedA - resolvedB || (a.openedAt || 0) - (b.openedAt || 0);
  });
  list.splice(0, list.length - MAX_INCIDENTS);
}

/**
 * Apply one SLO evaluation to the incident log.
 * @returns {{opened: Array, resolved: Array}}
 */
export function recordSloEvaluation(store, task, evaluation, now = Date.now()) {
  const incidents = ensureIncidents(store);
  const opened = [];
  const resolved = [];
  if (!evaluation || !evaluation.monitored) return { opened, resolved };
  const breachedKinds = new Map((evaluation.breached || []).map((breach) => [breach.kind, breach]));
  const openForTask = incidents.filter((incident) => incident.status === 'open' && incident.taskId === task.id);

  for (const [kind, breach] of breachedKinds.entries()) {
    if (openForTask.some((incident) => incident.kind === kind)) continue;
    const incident = {
      id: 'inc_' + randomUUID().replace(/-/g, '').slice(0, 12),
      taskId: task.id,
      taskTitle: task.title || task.id,
      kind,
      severity: kind === 'freshness' ? 'warning' : 'error',
      message: breach.message,
      status: 'open',
      openedAt: now,
      resolvedAt: null,
      resolvedBy: null,
      events: [{ at: now, type: 'opened', message: breach.message }],
    };
    incidents.push(incident);
    opened.push(incident);
  }
  for (const incident of openForTask) {
    if (breachedKinds.has(incident.kind)) continue;
    incident.status = 'resolved';
    incident.resolvedAt = now;
    incident.resolvedBy = 'auto';
    incident.events = Array.isArray(incident.events) ? incident.events : [];
    incident.events.push({ at: now, type: 'resolved', message: 'SLO recovered on the next evaluation' });
    resolved.push(incident);
  }
  if (opened.length || resolved.length) {
    capIncidents(store);
    if (typeof store.scheduleSave === 'function') store.scheduleSave(250);
  }
  return { opened, resolved };
}

export function resolveIncident(store, id, { by = 'user', note = '' } = {}) {
  const incidents = ensureIncidents(store);
  const incident = incidents.find((item) => item.id === id);
  if (!incident) return { ok: false, error: 'Incident not found' };
  if (incident.status !== 'open') return { ok: false, error: `Incident is already ${incident.status}` };
  incident.status = 'resolved';
  incident.resolvedAt = Date.now();
  incident.resolvedBy = String(by || 'user');
  incident.events = Array.isArray(incident.events) ? incident.events : [];
  incident.events.push({ at: incident.resolvedAt, type: 'resolved', message: note ? String(note) : 'Resolved manually' });
  if (typeof store.scheduleSave === 'function') store.scheduleSave(250);
  return { ok: true, incident };
}

/**
 * Evaluate one task's SLO, persist incidents and notify on newly opened ones.
 */
export async function sweepSloForTask(scheduler, taskId) {
  const store = scheduler && scheduler.store;
  if (!store || typeof store.get !== 'function') return { opened: [], resolved: [] };
  const task = store.get(taskId);
  if (!task || !normalizeSloConfig(task.slo)) return { opened: [], resolved: [] };
  // Pass an explicit high limit: getHistory defaults to 20 runs, which would
  // silently narrow a long SLO window (and hide an older last success).
  const history = typeof store.getHistory === 'function' ? store.getHistory(taskId, 1000) : [];
  const evaluation = evaluateSlo(task, history, Date.now());
  const result = recordSloEvaluation(store, task, evaluation, Date.now());
  for (const incident of result.opened) {
    logger.warn(`[dsh-cron] SLO incident opened for "${task.title}" (${task.id}): ${incident.message}`);
    const slo = normalizeSloConfig(task.slo);
    if (slo && slo.notifyOnBreach && typeof scheduler.deliverNotifications === 'function') {
      const notifyTask = task.channels && task.channels.length ? task : { ...task, onlyOnFailure: true };
      await bestEffort('slo-incident-notify', () => scheduler.deliverNotifications(notifyTask, {
        runId: 'incident_' + incident.id,
        at: incident.openedAt,
        status: 'error',
        output: `[SLO] ${task.title}: ${incident.message}`,
        error: incident.message,
        durationMs: 0,
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
        costUsd: 0,
      }), logger);
    }
  }
  for (const incident of result.resolved) {
    logger.info(`[dsh-cron] SLO incident resolved for "${task.title}" (${task.id}): ${incident.kind}`);
  }
  return result;
}

/** Evaluate every active task that declares an SLO (periodic freshness sweep). */
export async function sweepAllSlo(scheduler) {
  const store = scheduler && scheduler.store;
  if (!store || typeof store.list !== 'function') return;
  const tasks = store.list({ status: 'active' });
  for (const task of tasks) {
    if (!normalizeSloConfig(task.slo)) continue;
    try {
      await sweepSloForTask(scheduler, task.id);
    } catch (err) {
      logger.warn(`[dsh-cron] SLO sweep failed for "${task.title}" (${task.id}): ${err.message}`);
    }
  }
}
