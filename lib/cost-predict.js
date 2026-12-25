/**
 * Cost-aware scheduling (growth pack, issue #530, item 2).
 *
 * Before a run starts, the task's recent cost history gives a cheap, honest
 * prediction: the mean cost of the last few priced runs. A task can cap that
 * prediction (`maxRunCostUsd`) to skip runs that are likely to blow the budget;
 * without history the gate stays open — a prediction is never invented.
 */

export const COST_PREDICTION_SAMPLES = 5;

/**
 * Mean cost of the most recent priced runs.
 * @param {Array} history run history, newest first (store order)
 * @param {{samples?: number}} options
 * @returns {{predictedUsd: number|null, samples: number, basis: 'history'|'none'}}
 */
export function predictRunCost(history, { samples = COST_PREDICTION_SAMPLES } = {}) {
  const list = Array.isArray(history) ? history : [];
  // Store history is newest-first: take the most recent priced runs.
  const priced = list
    .filter((run) => run && Number(run.costUsd) > 0)
    .slice(0, Math.max(1, Number(samples) || COST_PREDICTION_SAMPLES));
  if (priced.length === 0) {
    return { predictedUsd: null, samples: 0, basis: 'none' };
  }
  const total = priced.reduce((sum, run) => sum + Number(run.costUsd), 0);
  return {
    predictedUsd: Number((total / priced.length).toFixed(6)),
    samples: priced.length,
    basis: 'history',
  };
}

/**
 * Decide whether a run may start under the task's `maxRunCostUsd` cap.
 * @param {object} task
 * @param {Array} history
 * @returns {{allow: boolean, predictedUsd: number|null, samples: number, reason?: string}}
 */
export function evaluateCostGate(task, history) {
  const limit = Number(task?.maxRunCostUsd) > 0 ? Number(task.maxRunCostUsd) : 0;
  if (!limit) {
    return { allow: true, predictedUsd: null, samples: 0 };
  }
  const prediction = predictRunCost(history);
  if (prediction.basis === 'none') {
    return { allow: true, predictedUsd: null, samples: 0, reason: 'no priced history yet, allowing the run' };
  }
  if (prediction.predictedUsd > limit) {
    return {
      allow: false,
      predictedUsd: prediction.predictedUsd,
      samples: prediction.samples,
      reason: `predicted run cost $${prediction.predictedUsd} exceeds maxRunCostUsd $${limit} (mean of ${prediction.samples} run(s))`,
    };
  }
  return { allow: true, predictedUsd: prediction.predictedUsd, samples: prediction.samples };
}
