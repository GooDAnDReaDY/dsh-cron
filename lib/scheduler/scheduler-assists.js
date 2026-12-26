import { inspectFailure } from '../failure-inspector.js';
import { applySilentRule, applySemanticDiff } from '../silent-rule.js';
import { logger } from '../logger.js';
import { bestEffort } from '../best-effort.js';
import { shouldAutoHeal, applyDoctorFix } from '../doctor.js';
import { resolveChannels } from '../channels.js';
import {
  normalizeDeliveryMode,
  normalizeQuietHours,
  normalizeDigestSchedule,
  nextDigestRunAt,
  nextQuietHoursEnd,
  isInQuietHours,
} from '../notification-queue.js';

/**
 * Ask the model to diagnose a failed run (#43). Never throws.
 */
export async function inspectFailureRun(task, runInfo, { askModel, readSettingsFn, inspectTimeoutMs }) {
  if (typeof askModel !== 'function') return { inspected: false, error: 'no model is available' };
  const settings = readSettingsFn ? readSettingsFn() : {};
  try {
    return await inspectFailure({
      task,
      runInfo,
      ask: askModel,
      preferredModel: String(settings.inspectorModel || ''),
      timeoutMs: inspectTimeoutMs || 25000,
    });
  } catch (err) {
    return { inspected: false, error: err.message };
  }
}

/**
 * Ask the silent rule whether this run should be delivered (#44).
 * Never throws: any problem means "deliver".
 */
export async function applySilentRuleToRun(task, runInfo, { askModel, readSettingsFn, silentRuleTimeoutMs }) {
  if (typeof askModel !== 'function') return { skipped: false, reason: '' };
  const preferredModel = String((readSettingsFn ? readSettingsFn() : {}).silentRuleModel || '');
  try {
    return await applySilentRule({
      task,
      runInfo,
      ask: askModel,
      preferredModel,
      timeoutMs: silentRuleTimeoutMs || 20000,
    });
  } catch (err) {
    return { skipped: false, reason: '', verdictError: err.message };
  }
}

export function findPreviousSuccessfulRun(history, currentRunId = null) {
  const runs = Array.isArray(history) ? history : [];
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    if (currentRunId && run.id === currentRunId) continue;
    if (run.status === 'success' && String(run.output || '').trim()) return run;
  }
  return null;
}

/**
 * Ask the semantic-diff classifier whether the new report changed (#534).
 * Only successful runs with a previous successful report are compared.
 * Fail-open: any model error leaves delivery enabled.
 */
export async function applySemanticDiffToRun(task, runInfo, { askModel, readSettingsFn, getHistory, store, semanticTimeoutMs } = {}) {
  if (!task || !task.semanticDiff || !task.semanticDiff.enabled) {
    return { skipped: false, reason: '', enabled: false };
  }
  if (!runInfo || runInfo.status !== 'success') {
    return { skipped: false, reason: '', enabled: true, note: 'only successful runs are compared' };
  }
  if (typeof askModel !== 'function') {
    logger.warn(`[dsh-cron] semantic diff for "${task.title}" not applied: no model is available`);
    return { skipped: false, reason: '', enabled: true, verdictError: 'no model is available for the semantic diff' };
  }
  let history = [];
  try {
    if (typeof getHistory === 'function') history = getHistory(task.id) || [];
    else if (store && typeof store.getHistory === 'function') history = store.getHistory(task.id, 20) || [];
  } catch (historyErr) {
    bestEffort('semantic-diff-history', () => { throw historyErr; });
  }
  const previousRun = findPreviousSuccessfulRun(history, runInfo.runId);
  if (!previousRun) {
    return { skipped: false, reason: '', enabled: true, note: 'no previous successful run' };
  }
  try {
    return await applySemanticDiff({
      task,
      previousRun,
      runInfo,
      ask: askModel,
      preferredModel: String((readSettingsFn ? readSettingsFn() : {}).silentRuleModel || ''),
      timeoutMs: semanticTimeoutMs || 20000,
    });
  } catch (err) {
    return { skipped: false, reason: '', enabled: true, verdictError: err.message };
  }
}

/**
 * Run the model-assisted steps for a finished run.
 */
export async function applyModelAssists(task, runInfo, options = {}) {
  const inspection = await inspectFailureRun(task, runInfo, options);
  if (inspection.inspected) {
    runInfo.diagnosis = inspection.diagnosis;
    runInfo.suggestion = inspection.suggestion;
    runInfo.confidence = inspection.confidence;
    runInfo.doctorReport = inspection.doctorReport || {
      category: inspection.category || 'runtime_error',
      cause: inspection.diagnosis,
      suggestedFix: inspection.suggestion,
      confidence: inspection.confidence,
      diff: inspection.diff || '',
      timestamp: Date.now(),
      applied: false,
      autoHealed: false,
    };
    logger.info(`[dsh-cron] task "${task.title}" failure diagnosed (${inspection.confidence}): ${inspection.diagnosis}`);

    // Safe Auto-Heal Check (#353)
    if (shouldAutoHeal(task, runInfo.doctorReport)) {
      try {
        const healResult = await applyDoctorFix(task, runInfo.doctorReport, {
          store: options.store,
          user: 'scheduler:auto-heal',
          isAutoHeal: true,
        });
        if (healResult.ok) {
          logger.info(`[dsh-cron] task "${task.title}" auto-healed successfully with doctor fix!`);
          runInfo.autoHealed = true;
          if (runInfo.doctorReport) runInfo.doctorReport.autoHealed = true;
        }
      } catch (autoHealErr) {
        logger.warn(`[dsh-cron] failed to auto-heal task "${task.title}":`, autoHealErr.message);
      }
    }
  } else if (inspection.error && (task.inspectOnFailure || task.autoDiagnose || task.autoHeal)) {
    logger.warn(`[dsh-cron] failure inspection for "${task.title}" not applied: ${inspection.error}`);
  }

  const semantic = await applySemanticDiffToRun(task, runInfo, options);
  if (semantic.verdictError) {
    logger.warn(`[dsh-cron] semantic diff for "${task.title}" not applied (fail-open): ${semantic.verdictError}`);
  }
  if (semantic.skipped) {
    runInfo.suppressed = 'semantic_unchanged';
    logger.info(`[dsh-cron] task "${task.title}" suppressed by semantic diff: ${semantic.reason || 'unchanged'}`);
    return { skipped: true, reason: semantic.reason || 'semantic unchanged', semantic };
  }
  if (semantic.enabled && semantic.changed) {
    if (semantic.summary) runInfo.semanticSummary = semantic.summary;
    runInfo.suppressed = null;
  }

  const silent = await applySilentRuleToRun(task, runInfo, options);
  if (silent.skipped) {
    runInfo.silentSkip = true;
    runInfo.silentReason = silent.reason;
    logger.info(`[dsh-cron] task "${task.title}" stayed silent by rule: ${silent.reason || 'no reason given'}`);
  } else if (silent.verdictError) {
    logger.warn(`[dsh-cron] silent rule for "${task.title}" not applied: ${silent.verdictError}`);
  }
  return silent;
}

/**
 * Resolve stored settings plus credential values for a delivery pass.
 * Fails open on credential errors so delivery still uses the stored config.
 */
export async function resolveDeliverySettings(store, resolveSecrets, secretTimeoutMs = 5000) {
  let settings = typeof store?.getSettings === 'function' ? store.getSettings() : {};
  if (resolveSecrets) {
    try {
      let timer;
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`credential resolution timed out after ${secretTimeoutMs}ms`)), secretTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      });
      const resolved = await Promise.race([
        Promise.resolve(resolveSecrets(settings)).finally(() => {
          if (timer) clearTimeout(timer);
        }),
        deadline,
      ]);
      settings = { ...settings, ...(resolved || {}) };
    } catch (secErr) {
      logger.warn('[dsh-cron] credential resolution failed:', secErr.message);
    }
  }
  return settings;
}

/**
 * Deliver a finished run to every configured channel (#26).
 */
export async function deliverNotifications(task, runInfo, { store, resolveSecrets, deliver, queue, secretTimeoutMs = 5000 }) {
  try {
    const settings = await resolveDeliverySettings(store, resolveSecrets, secretTimeoutMs);
    if (runInfo && runInfo.escalationAction === 'suppress') {
      return {
        status: 'skipped',
        delivered: [],
        failures: [],
        suppressed: true,
        reason: 'escalation threshold not reached',
      };
    }
    // Recovery notifications stay short and bypass silent/digest gating.
    const deliveryInfo = runInfo && runInfo.escalationRecovery
      ? {
        ...runInfo,
        output: `Recovered after ${runInfo.escalationRecovery} failure(s)`,
        error: null,
        semanticSummary: '',
      }
      : runInfo;
    if (queue && typeof queue.enqueue === 'function') {
      const mode = normalizeDeliveryMode(
        task && task.deliveryMode !== undefined && task.deliveryMode !== null && task.deliveryMode !== ''
          ? task.deliveryMode
          : settings.deliveryMode,
      );
      const quietHours = normalizeQuietHours(
        task && task.quietHours !== undefined && task.quietHours !== null && task.quietHours !== ''
          ? task.quietHours
          : settings.quietHours,
      );
      const timezone = String((task && task.timezone) || settings.defaultTimezone || '').trim();
      const critical = Boolean(runInfo && (runInfo.escalationUrgent || runInfo.escalationRecovery));
      const inQuiet = quietHours
        ? isInQuietHours(quietHours, new Date((runInfo && runInfo.at) || Date.now()), timezone)
        : false;
      if (!critical && (mode === 'digest' || inQuiet)) {
        const channels = resolveChannels(task || {}, settings);
        if (channels.length > 0) {
          let digestAt = 0;
          const runAt = new Date((runInfo && runInfo.at) || Date.now());
          const taskSchedule = normalizeDigestSchedule(task && task.digestSchedule);
          if (taskSchedule) {
            const next = nextDigestRunAt(taskSchedule, timezone, runAt);
            if (next) digestAt = next;
          }
          if (inQuiet && quietHours) {
            const quietEnd = nextQuietHoursEnd(quietHours, timezone, runAt);
            if (quietEnd && (!digestAt || quietEnd < digestAt)) digestAt = quietEnd;
          }
          queue.enqueue({
            at: (runInfo && runInfo.at) || Date.now(),
            taskId: task?.id || '',
            taskTitle: task?.title || 'Task',
            status: deliveryInfo?.status || 'success',
            runId: runInfo?.runId || runInfo?.id || null,
            durationMs: deliveryInfo?.durationMs || 0,
            costUsd: deliveryInfo?.costUsd || 0,
            output: deliveryInfo?.output || '',
            error: deliveryInfo?.error || '',
            channels,
            digestAt,
          });
          const reason = mode === 'digest' ? 'digest' : 'quiet_hours';
          logger.info(`[dsh-cron] notification for "${task?.title || task?.id || 'task'}" queued (${reason})`);
          return { status: 'queued', delivered: [], failures: [], queued: true, reason };
        }
      }
    }
    if (typeof deliver !== 'function') return { status: 'skipped', delivered: [], failures: [] };
    // Delivery dedupe (growth pack): channels that already received this run
    // successfully are skipped, and successful sends are journaled. runInfo.id
    // is the durable run id; older call sites fall back to runId.
    const journal = store?.durableJournal || null;
    const runId = runInfo?.runId || runInfo?.id || null;
    let skipChannels = null;
    if (journal && runId && typeof journal.deliveredChannels === 'function') {
      skipChannels = journal.deliveredChannels(runId);
      if (skipChannels.size === 0) skipChannels = null;
    }
    const result = await deliver(task, deliveryInfo, settings, skipChannels ? { skipChannels } : undefined);
    if (journal && runId) {
      for (const entry of Array.isArray(result?.delivered) ? result.delivered : []) {
        bestEffort('journal-mark-delivered', () => journal.markDelivered(runId, task.id, entry.channel, true), logger);
      }
    }
    if (result && Array.isArray(result.delivered) && result.delivered.length) {
      logger.info(`[dsh-cron] delivered "${task.title}" to: ${result.delivered.map((d) => d.channel).join(', ')}`);
    }
    if (result && Array.isArray(result.failures) && result.failures.length) {
      logger.warn(`[dsh-cron] delivery failures for "${task.title}": ${result.failures.map((f) => `${f.channel}: ${f.error}`).join('; ')}`);
    }
    const delivered = Array.isArray(result?.delivered) ? result.delivered : [];
    const failures = Array.isArray(result?.failures) ? result.failures : [];
    let status = 'skipped';
    if (delivered.length > 0 && failures.length === 0) status = 'delivered';
    else if (delivered.length > 0 && failures.length > 0) status = 'partial';
    else if (delivered.length === 0 && failures.length > 0) status = 'failed';
    return { status, delivered, failures };
  } catch (notifyErr) {
    logger.error('[dsh-cron] notification error:', notifyErr.message);
    return { status: 'failed', delivered: [], failures: [{ channel: 'all', error: notifyErr.message }] };
  }
}

