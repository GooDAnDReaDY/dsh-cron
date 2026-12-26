import { sanitizeSwarmConfig } from './swarm.js';
import { sanitizeBranchRules } from './branching.js';
import { trackPromptEdit, sanitizePromptHistory } from './prompt-evolver.js';
import { sanitizeAdaptiveConfig } from './adaptive.js';
import { sanitizeValidators } from './validators.js';
import { sanitizeFileWatch } from './task-create.js';
import { sanitizeDependsOn, sanitizeJoinPolicy, validateDAG } from './dag.js';
/**
 * Partial task updates, shared by the HTTP PATCH route and the cron tool (action: 'update')
 * tool (#49).
 *
 * One implementation keeps the whitelist, the type validation, the schedule
 * re-parse and the re-scheduling identical on both surfaces; the HTTP route adds
 * its own cross-origin and confirmation checks on top, while an agent calling the
 * tool acts on the user's explicit instruction.
 */

import { parseScheduleExpression } from './scheduler.js';
import { normalizeTaskType, normalizeReasoningEffort, CODE_EXECUTING_TYPES, EXTERNAL_RUNTIMES } from './runtimes.js';
import { PATCHABLE_TASK_FIELDS, validateTaskType, validateTaskTags } from './task-transfer.js';
import { assertPromptLength, validateTaskRecord } from './task-schema.js';
import { normalizeSloConfig } from './slo.js';
import { normalizeSemanticDiffConfig } from './run-diff.js';
import { pickPatchableFields, restoreTaskSecrets } from './http-utils.js';
import { unknownChannelIds } from './channels.js';
import { normalizeScopes } from './scope-locks.js';
import { normalizeWakeTrigger } from './wake-triggers.js';
import { normalizeWorkWindow } from './work-windows.js';
import { normalizeInputHashPaths } from './input-hash.js';
import { normalizeEscalationConfig, normalizeQuietHours, normalizeDigestSchedule, normalizeTaskDeliveryMode } from './notification-queue.js';
import { isConfigOwned, configOwnedMessage } from './config-jobs.js';

/** True when a patch changes a task into a type that executes code. */
export function isCodeTypeSwitch(current, nextType) {
  if (!current || nextType === undefined) return false;
  const target = normalizeTaskType(nextType);
  return CODE_EXECUTING_TYPES.includes(target) && !CODE_EXECUTING_TYPES.includes(current.type);
}

/** True when a patch introduces code-executing type or shell hooks (#212, #296). */
export function isCodeExecutionIntroduced(current, body) {
  if (!current || !body) return false;
  if (body.type !== undefined && isCodeTypeSwitch(current, body.type)) return true;

  const codeSwarm = (task) => normalizeTaskType(task && task.type) === 'swarm'
    && Array.isArray(task.swarm?.subtasks)
    && task.swarm.subtasks.some((st) => st && CODE_EXECUTING_TYPES.includes(normalizeTaskType(st.type || 'llm')));
  if (body.swarm !== undefined || body.type !== undefined) {
    const nextTask = { ...current, ...(body.type !== undefined ? { type: body.type } : {}), ...(body.swarm !== undefined ? { swarm: body.swarm } : {}) };
    if (codeSwarm(nextTask) && !codeSwarm(current)) return true;
  }

  const isShellPreflight = (t) => t === 'command' || t === 'shell';
  const currentPreflightType = current.preflightType || 'none';
  const nextPreflightType = body.preflightType !== undefined ? body.preflightType : currentPreflightType;

  const currentPreflightTarget = current.preflightTarget || current.preflightCommand || '';
  const bodyPreflightTarget = body.preflightTarget !== undefined ? body.preflightTarget : (body.preflightCommand !== undefined ? body.preflightCommand : '');
  const nextPreflightTarget = (body.preflightTarget !== undefined || body.preflightCommand !== undefined) ? bodyPreflightTarget : currentPreflightTarget;

  const hadPreflight = isShellPreflight(currentPreflightType) && Boolean(String(currentPreflightTarget).trim());
  const hasPreflight = isShellPreflight(nextPreflightType) && Boolean(String(nextPreflightTarget).trim());
  if (hasPreflight && !hadPreflight) return true;

  const hadSelfHealing = Boolean(current.selfHealingCommand && String(current.selfHealingCommand).trim());
  const hasSelfHealing = Boolean(body.selfHealingCommand && String(body.selfHealingCommand).trim());
  if (hasSelfHealing && !hadSelfHealing) return true;

  return false;
}

/**
 * Normalise a patch: whitelist the fields, resolve the type, re-parse the
 * schedule so cron patterns and one-shot markers stay consistent.
 * Returns `{ ok: false, error }` when the merged task would be invalid.
 */
export function buildTaskPatch(current, body) {
  const mergedBody = current ? restoreTaskSecrets(body || {}, current) : (body || {});
  const patch = pickPatchableFields(mergedBody, PATCHABLE_TASK_FIELDS);
  if (patch.type !== undefined) {
    patch.type = normalizeTaskType(patch.type);
    const typeError = validateTaskType(patch.type, { ...current, ...patch });
    if (typeError) return { ok: false, error: typeError };
  }
  if (patch.channels !== undefined) {
    // #121: a typo in a channel id used to be dropped silently, so the client
    // got ok: true and a task that never notified anyone. The refusal lives
    // here so the HTTP route and the tool behave identically.
    const unknown = unknownChannelIds(patch.channels);
    if (unknown.length) {
      return { ok: false, error: 'Unknown channel ids: ' + unknown.join(', '), unknownChannels: unknown };
    }
  }
  if (patch.schedule !== undefined) {
    // An empty schedule would leave an armed task that can never fire.
    if (!String(patch.schedule).trim()) return { ok: false, error: 'Schedule cannot be empty' };
    try {
      const parsed = parseScheduleExpression(patch.schedule);
      const newSchedule = parsed.cronPattern || patch.schedule;
      const scheduleChanged = newSchedule !== current.schedule;
      patch.schedule = newSchedule;
      patch.scheduleText = (body && body.scheduleText) || parsed.humanText;
      patch.oneShot = Boolean(parsed.isOneShot || (body && body.oneShot));
      if (scheduleChanged) {
        patch.nextRunAt = parsed.isOneShot ? parsed.targetTimestamp : (parsed.nextRun || null);
        patch.targetTimestamp = parsed.isOneShot ? parsed.targetTimestamp : null;
      }
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  if (patch.webhookEnabled !== undefined) {
    patch.webhookEnabled = Boolean(patch.webhookEnabled);
  }
  if (patch.webhookToken !== undefined) {
    patch.webhookToken = String(patch.webhookToken).trim();
  }
  if (patch.webhookSecret !== undefined) {
    patch.webhookSecret = String(patch.webhookSecret).trim();
  }
  if (patch.webhookDebounceMs !== undefined) {
    patch.webhookDebounceMs = Math.max(0, Number(patch.webhookDebounceMs) || 0);
  }
  if (patch.requireApproval !== undefined) {
    patch.requireApproval = Boolean(patch.requireApproval);
  }
  if (patch.tags !== undefined) {
    patch.tags = validateTaskTags(patch.tags);
  }
  if (patch.syncToRepo !== undefined) {
    patch.syncToRepo = Boolean(patch.syncToRepo);
  }
  if (patch.dependsOn !== undefined) {
    patch.dependsOn = sanitizeDependsOn(patch.dependsOn);
  }
  if (patch.joinPolicy !== undefined) {
    patch.joinPolicy = sanitizeJoinPolicy(patch.joinPolicy);
  }
  if (patch.fileWatch !== undefined) {
    patch.fileWatch = patch.fileWatch && typeof patch.fileWatch === 'object' ? sanitizeFileWatch(patch.fileWatch) : null;
  }
  if (patch.adaptive !== undefined) {
    patch.adaptive = patch.adaptive ? sanitizeAdaptiveConfig(patch.adaptive) : null;
  }
  if (patch.validators !== undefined) {
    patch.validators = Array.isArray(patch.validators) ? sanitizeValidators(patch.validators) : [];
  }
  if (patch.branchRules !== undefined) {
    patch.branchRules = sanitizeBranchRules(patch.branchRules);
  }
  if (patch.elseTask !== undefined) {
    patch.elseTask = patch.elseTask ? String(patch.elseTask).trim() : null;
  }
  if (patch.autoHeal !== undefined) {
    patch.autoHeal = Boolean(patch.autoHeal);
  }
  if (patch.workWindow !== undefined) {
    patch.workWindow = normalizeWorkWindow(patch.workWindow);
  }
  if (patch.timeBoxMinutes !== undefined) {
    patch.timeBoxMinutes = Math.max(0, Number(patch.timeBoxMinutes) || 0);
  }
  if (patch.wakeTrigger !== undefined) {
    patch.wakeTrigger = normalizeWakeTrigger(patch.wakeTrigger);
  }
  if (patch.writeScopes !== undefined) {
    patch.writeScopes = normalizeScopes(patch.writeScopes);
  }
  if (patch.inputHashPaths !== undefined) {
    patch.inputHashPaths = normalizeInputHashPaths(patch.inputHashPaths);
  }
  if (patch.skipIfUnchanged !== undefined) {
    patch.skipIfUnchanged = Boolean(patch.skipIfUnchanged);
  }
  if (patch.lastInputHash !== undefined) {
    patch.lastInputHash = String(patch.lastInputHash || '').trim();
  }
  if (patch.selfHealing !== undefined && patch.selfHealing && typeof patch.selfHealing === 'object') {
    patch.selfHealing = {
      autoApply: Boolean(patch.selfHealing.autoApply),
      lastPatchedAt: Number(patch.selfHealing.lastPatchedAt) || 0,
      autoPatchesCount: Number(patch.selfHealing.autoPatchesCount) || 0,
    };
  }
  if (patch.prompt !== undefined && current && typeof current.prompt === 'string') {
    // GH #30: reject oversized prompts loudly instead of storing a cut instruction.
    assertPromptLength(patch.prompt);
    const edit = trackPromptEdit(current, patch.prompt, body && body.promptNote ? body.promptNote : 'Manual edit');
    patch.prompt = edit.prompt;
    patch.promptVersion = edit.promptVersion;
    patch.promptHistory = edit.promptHistory;
  } else if (patch.promptHistory !== undefined) {
    patch.promptHistory = sanitizePromptHistory(patch.promptHistory);
  }
  if (patch.costLimitUsd !== undefined) {
    patch.costLimitUsd = patch.costLimitUsd === null ? null : (Number(patch.costLimitUsd) > 0 ? Number(patch.costLimitUsd) : null);
  }
  if (patch.maxRunCostUsd !== undefined) {
    patch.maxRunCostUsd = patch.maxRunCostUsd === null ? null : (Number(patch.maxRunCostUsd) > 0 ? Number(patch.maxRunCostUsd) : null);
  }
  if (patch.slo !== undefined) {
    patch.slo = patch.slo === null ? null : (normalizeSloConfig(patch.slo) || null);
  }
  if (patch.semanticDiff !== undefined) {
    patch.semanticDiff = patch.semanticDiff === null ? null : (normalizeSemanticDiffConfig(patch.semanticDiff) || null);
  }
  if (patch.deliveryMode !== undefined) {
    patch.deliveryMode = normalizeTaskDeliveryMode(patch.deliveryMode);
  }
  if (patch.quietHours !== undefined) {
    patch.quietHours = normalizeQuietHours(patch.quietHours);
  }
  if (patch.digestSchedule !== undefined) {
    patch.digestSchedule = normalizeDigestSchedule(patch.digestSchedule);
  }
  if (patch.escalation !== undefined) {
    patch.escalation = patch.escalation === null ? null : normalizeEscalationConfig(patch.escalation);
  }
  if (patch.dailyCostLimitUsd !== undefined) {
    patch.dailyCostLimitUsd = patch.dailyCostLimitUsd === null ? null : (Number(patch.dailyCostLimitUsd) > 0 ? Number(patch.dailyCostLimitUsd) : null);
  }
  if (patch.tokenLimit !== undefined) {
    patch.tokenLimit = patch.tokenLimit === null ? null : (Number(patch.tokenLimit) > 0 ? Number(patch.tokenLimit) : null);
  }
  if (patch.permissionPreset !== undefined) {
    patch.permissionPreset = ['default', 'read-only', 'workspace-write', 'danger-full-access', 'full'].includes(patch.permissionPreset)
      ? patch.permissionPreset
      : 'default';
  }
  if (patch.captureGitDiff !== undefined) {
    patch.captureGitDiff = Boolean(patch.captureGitDiff);
  } else if (patch.captureDiff !== undefined) {
    patch.captureGitDiff = Boolean(patch.captureDiff);
  }
  const effectiveType = patch.type !== undefined ? normalizeTaskType(patch.type) : normalizeTaskType(current.type);
  if (EXTERNAL_RUNTIMES.includes(effectiveType) && patch.permissionPreset !== undefined) {
    patch.permissionPreset = 'default';
  }
  if (patch.reasoningEffort !== undefined) {
    patch.reasoningEffort = normalizeReasoningEffort(effectiveType, patch.reasoningEffort);
  }
  // Issue #310 / GH #5: strip undefined properties from patch
  for (const k of Object.keys(patch)) {
    if (patch[k] === undefined) {
      delete patch[k];
    }
  }
  return { ok: true, patch };
}

/**
 * Apply a patch to a stored task and re-arm or pause it.
 *
 * Switching a task into a code-executing type is the one change that turns a
 * harmless schedule into code execution, so it needs explicit confirmation on
 * EVERY surface: the HTTP route passes the result of its confirmation header,
 * and the tool exposes its own switch. A prose request in a tool description is
 * not a gate, so the refusal lives here instead.
 *
 * Returns `{ ok: true, task }`, `{ ok: false, error }`, or
 * `{ ok: false, needsConfirmation: true, error }` for that switch.
 */
export function applyTaskPatch({ store, scheduler, id, body, allowCodeSwitch = false }) {
  const current = store.get(id);
  if (!current) return { ok: false, notFound: true, error: 'Task not found' };
  // A task declared in the profile config (#50) is owned by that file: any
  // change made here disappears at the next start, so the refusal lives with
  // the patch logic and covers both the HTTP route and the agent tool.
  if (isConfigOwned(current)) {
    return { ok: false, configOwned: true, error: configOwnedMessage(id) };
  }
  if (isCodeExecutionIntroduced(current, body) && allowCodeSwitch !== true) {
    return {
      ok: false,
      needsConfirmation: true,
      error: `Adding code-executing commands or switching this task to execute code requires explicit confirmation`,
    };
  }
  const built = buildTaskPatch(current, body);
  if (!built.ok) return built;
  if (built.patch.dependsOn !== undefined || built.patch.onSuccess !== undefined || built.patch.branchRules !== undefined || built.patch.elseTask !== undefined) {
    const dagCheck = validateDAG(store?.tasks || {}, { ...current, ...built.patch, id });
    if (!dagCheck.ok) {
      return { ok: false, error: dagCheck.error };
    }
  }
  try {
    const merged = { ...current, ...built.patch, id };
    let validated;
    try {
      validated = validateTaskRecord(merged);
    } catch (validationErr) {
      return { ok: false, error: validationErr.message, status: 400 };
    }
    const task = store.set(validated);
    if (task.status === 'active') scheduler.scheduleTask(task);
    else scheduler.pauseTask(id);
    return { ok: true, task, patch: built.patch };
  } catch (err) {
    return { ok: false, error: 'Failed to persist task patch: ' + err.message, status: 500 };
  }
}

/** Human-readable summary of what changed, for tool output and logs. */
// Secret-bearing fields must never reach the tool output verbatim: the task
// object in the same response is redacted, so the change summary has to be too
// (audit 2026-11-29).
const PATCH_SECRET_KEYS = new Set(['env', 'httpHeaders', 'httpBody', 'webhookToken', 'webhookSecret', 'webhookTrigger']);

export function describeTaskPatch(task, patch) {
  const keys = Object.keys(patch || {}).filter((k) => k !== 'scheduleText');
  if (!keys.length) return 'no changes';
  return keys.map((key) => `${key}=${PATCH_SECRET_KEYS.has(key) ? '[REDACTED]' : JSON.stringify(patch[key])}`).join(', ');
}
