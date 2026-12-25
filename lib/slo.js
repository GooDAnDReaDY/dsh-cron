/**
 * Per-task SLO evaluation (growth pack, issue #530, item 5).
 *
 * A task may declare `slo: { successRatePct, minRuns, windowHours,
 * maxAgeMinutes, notifyOnBreach }`: the scheduler then watches its recent
 * success rate and freshness, opening an incident on a breach and resolving
 * it automatically when the task recovers. Evaluation is pure; recording and
 * notifying live in incidents.js.
 */

export const DEFAULT_SLO = {
  successRatePct: 90,
  minRuns: 3,
  windowHours: 24,
  maxAgeMinutes: 0,
  notifyOnBreach: true,
};

const FAILED_STATUSES = new Set(['error', 'timeout', 'validation_failed', 'validator_error', 'uncertain']);
const IGNORED_STATUSES = new Set(['skipped', 'missed']);

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/** Normalize the task's `slo` field; null when absent or disabled. */
export function normalizeSloConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.enabled === false) return null;
  return {
    enabled: true,
    successRatePct: clampNumber(raw.successRatePct, 1, 100, DEFAULT_SLO.successRatePct),
    minRuns: clampNumber(raw.minRuns, 1, 1000, DEFAULT_SLO.minRuns),
    windowHours: clampNumber(raw.windowHours, 1, 720, DEFAULT_SLO.windowHours),
    maxAgeMinutes: clampNumber(raw.maxAgeMinutes, 0, 43200, DEFAULT_SLO.maxAgeMinutes),
    notifyOnBreach: raw.notifyOnBreach !== false,
  };
}

/**
 * Evaluate a task's SLO against its history (newest first, store order).
 * @returns {{monitored: boolean, breached: Array<{kind: string, message: string}>, metrics: object}}
 */
export function evaluateSlo(task, history, now = Date.now()) {
  const slo = normalizeSloConfig(task && task.slo);
  if (!slo) return { monitored: false, breached: [], metrics: {} };
  const runs = (Array.isArray(history) ? history : [])
    .filter((run) => run && typeof run.at === 'number')
    // History is newest-first; take the evaluation window.
    .filter((run) => run.at <= now);
  const windowStart = now - slo.windowHours * 3600 * 1000;
  const counts = runs.filter((run) => run.at >= windowStart && !IGNORED_STATUSES.has(run.status));
  const successes = counts.filter((run) => run.status === 'success' || run.status === 'ok');
  const failures = counts.filter((run) => FAILED_STATUSES.has(run.status));
  const attempts = successes.length + failures.length;
  const successRatePct = attempts > 0 ? Number(((successes.length / attempts) * 100).toFixed(1)) : null;
  const lastSuccess = runs.find((run) => run.status === 'success' || run.status === 'ok');
  const lastSuccessAt = lastSuccess ? lastSuccess.at : null;
  const baseline = lastSuccessAt || Number(task && task.createdAt) || now;
  const ageMinutes = Math.max(0, Math.round((now - baseline) / 60000));

  const breached = [];
  if (attempts >= slo.minRuns && successRatePct !== null && successRatePct < slo.successRatePct) {
    breached.push({
      kind: 'success-rate',
      message: `Success rate ${successRatePct}% over the last ${slo.windowHours}h (${successes.length}/${attempts}) is below the ${slo.successRatePct}% SLO`,
    });
  }
  if (slo.maxAgeMinutes > 0 && ageMinutes > slo.maxAgeMinutes) {
    breached.push({
      kind: 'freshness',
      message: lastSuccessAt
        ? `No successful run for ${ageMinutes} min (SLO allows ${slo.maxAgeMinutes} min)`
        : `No successful run since the task was created ${ageMinutes} min ago (SLO allows ${slo.maxAgeMinutes} min)`,
    });
  }
  return {
    monitored: true,
    breached,
    metrics: {
      runs: attempts,
      successes: successes.length,
      successRatePct,
      lastSuccessAt,
      ageMinutes,
      windowHours: slo.windowHours,
    },
  };
}
