import { sendJson, rejectCrossOrigin, readBody } from '../http-utils.js';
import {
  analyzeCostOptimization,
  listAvailableModels,
  runModelBenchmark,
  BenchmarkError,
  ReplayError,
} from '../cost-advisor.js';

/**
 * Cost optimization recommendations (#537) and isolated model benchmark.
 */
export async function handleCostAdvisorRoute({ store, req, res, url, apiToken, ctx }) {
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  if (rejectCrossOrigin(req, res, { apiToken: apiToken || settings.apiToken, ctx })) return;
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const daysRaw = Number(url.searchParams.get('days'));
  const days = Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : 7;
  const topRaw = Number(url.searchParams.get('top'));
  const minRunsRaw = Number(url.searchParams.get('minRuns'));
  const minSuccessRaw = Number(url.searchParams.get('minSuccessRate'));
  const shareRaw = Number(url.searchParams.get('minCostShare'));
  const minCostRaw = Number(url.searchParams.get('minCostUsd'));
  const tasks = store && typeof store.list === 'function' ? store.list({ status: 'all' }) : [];
  let historyByTask = store && store.history;
  if (!historyByTask || (typeof historyByTask !== 'object' && !(historyByTask instanceof Map))) {
    historyByTask = {};
  }
  const availableModels = await listAvailableModels(ctx);
  const analysis = analyzeCostOptimization({
    tasks,
    historyByTask,
    days,
    topN: Number.isFinite(topRaw) && topRaw > 0 ? topRaw : 5,
    minRuns: Number.isFinite(minRunsRaw) && minRunsRaw > 0 ? minRunsRaw : 5,
    minSuccessRate: Number.isFinite(minSuccessRaw) ? minSuccessRaw : 0.8,
    costShareThreshold: Number.isFinite(shareRaw) ? shareRaw : 0,
    minCostUsd: Number.isFinite(minCostRaw) && minCostRaw > 0 ? minCostRaw : 0,
    availableModels,
  });
  sendJson(res, 200, {
    ok: true,
    generatedAt: new Date().toISOString(),
    ...analysis,
    availableModels,
  });
}

export async function handleTaskModelBenchmarkRoute({ store, scheduler, req, res, id, apiToken, ctx }) {
  const settings = store && typeof store.getSettings === 'function' ? store.getSettings() : {};
  if (rejectCrossOrigin(req, res, { apiToken: apiToken || settings.apiToken, ctx })) return;
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  const task = store && typeof store.get === 'function' ? store.get(id) : null;
  if (!task) {
    sendJson(res, 404, { ok: false, error: 'Task not found' });
    return;
  }
  const { body, error } = await readBody(req, res);
  if (error) return;
  try {
    const result = await runModelBenchmark({ store, scheduler, task, body, ctx });
    sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    const statusCode = err && Number.isInteger(err.statusCode)
      ? err.statusCode
      : ((err instanceof BenchmarkError || err instanceof ReplayError) ? 400 : 500);
    sendJson(res, statusCode, {
      ok: false,
      error: (err && err.message) || String(err),
      ...(err && err.code ? { code: err.code } : {}),
    });
  }
}
