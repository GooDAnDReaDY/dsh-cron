/**
 * Schedule simulator and conflict detector (growth pack, issue #530, item 4).
 *
 * Pure prediction over the stored task list: the next occurrences of every
 * active task, overlapping write scope conflicts, duplicate schedules, and a
 * dry-run of a chain where each step's outcome is mocked. Nothing here starts
 * a run or touches the store.
 */
import { Cron } from 'croner';
import { hasScopeConflict } from './scope-locks.js';
import { resolveBranchTargets } from './branching.js';

export const DEFAULT_SIM_DURATION_MS = 60000;
const DEFAULT_SIM_DAYS = 7;
const MAX_SIM_DAYS = 30;
const DEFAULT_MAX_PER_TASK = 50;

/** Parse a schedule expression into future run timestamps within the window. */
function occurrencesForTask(task, { from, until, maxPerTask, history, defaultDurationMs }) {
  const out = [];
  if (!task || task.status !== 'active') return { occurrences: out, error: null };
  if (task.oneShot) {
    const at = Number(task.targetTimestamp || task.nextRunAt) || 0;
    if (at >= from && at <= until) {
      out.push({ at, endAt: at + estimateDurationMs(task, history, defaultDurationMs) });
    }
    return { occurrences: out, error: null };
  }
  const pattern = String(task.schedule || '').trim();
  if (!pattern) return { occurrences: out, error: 'empty schedule' };
  try {
    const job = new Cron(pattern, {
      paused: true,
      timezone: task.timezone || undefined,
    });
    const duration = estimateDurationMs(task, history, defaultDurationMs);
    const count = Math.max(1, Math.min(200, Number(maxPerTask) || DEFAULT_MAX_PER_TASK));
    const runs = typeof job.nextRuns === 'function' ? job.nextRuns(count, new Date(from)) : [];
    for (const date of runs) {
      const at = date instanceof Date ? date.getTime() : Number(date);
      if (!Number.isFinite(at) || at > until) break;
      if (at >= from) out.push({ at, endAt: at + duration });
    }
    job.stop();
    return { occurrences: out, error: null };
  } catch (err) {
    return { occurrences: out, error: err.message };
  }
}

function estimateDurationMs(task, history, defaultDurationMs) {
  const runs = Array.isArray(history) ? history : [];
  const durations = runs
    .filter((run) => run && Number(run.durationMs) > 0)
    .slice(0, 5)
    .map((run) => Number(run.durationMs));
  if (durations.length === 0) return defaultDurationMs;
  return Math.round(durations.reduce((a, b) => a + b, 0) / durations.length);
}

/**
 * Build the simulated timeline for a set of tasks plus conflict reports.
 * @param {object} args
 * @param {Array} args.tasks
 * @param {(taskId: string) => Array} [args.getHistory]
 * @param {number} [args.days]
 * @param {number} [args.maxPerTask]
 * @param {number} [args.now]
 * @param {number} [args.defaultDurationMs]
 */
export function simulateTimeline({
  tasks = [],
  getHistory = () => [],
  days = DEFAULT_SIM_DAYS,
  maxPerTask = DEFAULT_MAX_PER_TASK,
  now = Date.now(),
  defaultDurationMs = DEFAULT_SIM_DURATION_MS,
} = {}) {
  const spanDays = Math.max(1, Math.min(MAX_SIM_DAYS, Number(days) || DEFAULT_SIM_DAYS));
  const from = Number(now) || Date.now();
  const until = from + spanDays * 24 * 3600 * 1000;
  const occurrences = [];
  const skipped = [];
  const byId = new Map();
  for (const task of tasks) {
    if (task && task.id) byId.set(task.id, task);
    const { occurrences: list, error } = occurrencesForTask(task, {
      from,
      until,
      maxPerTask,
      history: getHistory(task.id),
      defaultDurationMs,
    });
    if (error) skipped.push({ taskId: task && task.id, title: task && task.title, reason: error });
    for (const entry of list) {
      occurrences.push({
        taskId: task.id,
        title: task.title || task.id,
        schedule: task.schedule || '',
        at: entry.at,
        endAt: entry.endAt,
        group: task.concurrencyGroup || 'default',
        priority: task.priority !== undefined ? task.priority : 5,
      });
    }
  }
  occurrences.sort((a, b) => a.at - b.at || String(a.taskId).localeCompare(String(b.taskId)));

  // Scope conflicts: two different tasks whose estimated windows overlap and
  // whose declared writeScopes collide.
  const conflicts = [];
  for (let i = 0; i < occurrences.length; i += 1) {
    const a = occurrences[i];
    const taskA = byId.get(a.taskId);
    if (!taskA || !Array.isArray(taskA.writeScopes) || taskA.writeScopes.length === 0) continue;
    for (let j = i + 1; j < occurrences.length; j += 1) {
      const b = occurrences[j];
      if (b.at >= a.endAt) break;
      if (b.taskId === a.taskId) continue;
      const taskB = byId.get(b.taskId);
      if (!taskB || !Array.isArray(taskB.writeScopes) || taskB.writeScopes.length === 0) continue;
      if (taskA.worktree || taskB.worktree) continue; // isolated worktrees do not share files
      const overlap = hasScopeConflict(taskA.writeScopes, taskB.writeScopes);
      if (overlap) {
        conflicts.push({
          type: 'scope-overlap',
          tasks: [a.taskId, b.taskId],
          titles: [a.title, b.title],
          at: b.at,
          scopeA: overlap.scopeA,
          scopeB: overlap.scopeB,
        });
      }
    }
  }

  // Duplicate schedules: identical normalized cron expressions across active tasks.
  const bySchedule = new Map();
  for (const task of tasks) {
    if (!task || task.status !== 'active' || task.oneShot) continue;
    const normalized = String(task.schedule || '').trim().replace(/\s+/g, ' ');
    if (!normalized) continue;
    if (!bySchedule.has(normalized)) bySchedule.set(normalized, []);
    bySchedule.get(normalized).push(task);
  }
  for (const [schedule, group] of bySchedule.entries()) {
    if (group.length < 2) continue;
    conflicts.push({
      type: 'duplicate-schedule',
      tasks: group.map((t) => t.id),
      titles: group.map((t) => t.title || t.id),
      schedule,
    });
  }

  return { from, to: until, days: spanDays, occurrences, conflicts, skipped };
}

function chainTargetsFor(task, outcome) {
  const runInfo = { status: outcome.status, output: outcome.output || '', error: outcome.error || null, exitCode: outcome.exitCode };
  const branch = resolveBranchTargets(task, outcome, runInfo);
  if (branch) {
    return { targets: branch.targets, decision: branch.decision };
  }
  const raw = outcome.status === 'success' || outcome.status === 'ok' ? task.onSuccess : task.onFailure;
  const targets = raw ? String(raw).split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean) : [];
  return { targets, decision: null };
}

/**
 * Dry-run a chain/decision path with mocked per-task outcomes.
 * @param {object} args
 * @param {string} args.taskId start task
 * @param {Map|object} args.tasksById all tasks
 * @param {object} [args.mocks] map taskId -> { status, output, error, exitCode }
 * @param {number} [args.maxDepth]
 */
export function simulateChain({ taskId, tasksById, mocks = {}, maxDepth = 10 }) {
  const lookup = tasksById instanceof Map ? (id) => tasksById.get(id) : (id) => tasksById && tasksById[id];
  const steps = [];
  const warnings = [];
  const visited = new Set();
  let currentId = String(taskId || '').trim();
  if (!currentId) return { ok: false, error: 'taskId is required', steps, warnings };
  for (let depth = 0; depth < Math.max(1, Number(maxDepth) || 10); depth += 1) {
    if (visited.has(currentId)) {
      warnings.push(`cycle detected at "${currentId}" — simulation stopped`);
      break;
    }
    visited.add(currentId);
    const task = lookup(currentId);
    if (!task) {
      warnings.push(`task "${currentId}" not found — simulation stopped`);
      break;
    }
    const mock = mocks && mocks[currentId] ? mocks[currentId] : {};
    const failedMock = mock.status === 'error' || mock.status === 'failure' || mock.status === 'timeout';
    const outcome = {
      status: mock.status || 'success',
      output: mock.output !== undefined ? String(mock.output) : '',
      error: mock.error ? String(mock.error) : null,
      exitCode: mock.exitCode !== undefined ? Number(mock.exitCode) : (failedMock ? 1 : 0),
    };
    const { targets, decision } = chainTargetsFor(task, outcome);
    steps.push({
      taskId: task.id,
      title: task.title || task.id,
      mockedStatus: outcome.status,
      targets,
      decision: decision || null,
    });
    const next = targets.find((t) => t && t !== task.id);
    if (!next) break;
    currentId = next;
  }
  return { ok: true, steps, warnings };
}
