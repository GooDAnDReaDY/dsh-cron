import { executeCreateTask } from './task-create.js';
import { applyTaskPatch, describeTaskPatch } from './task-patch.js';
import { isConfigOwned, configOwnedMessage } from './config-jobs.js';
import { TASK_TYPES } from './runtimes.js';
import { CHANNEL_IDS } from './channels.js';
import { redactTaskSecrets } from './http-utils.js';
import { taskStateScope, sharedStateScope } from './store/task-state.js';

export const LEGACY_TOOL_NAMES = [
  'cron_create_task',
  'cron_schedule_task',
  'cron_list_tasks',
  'cron_pause_task',
  'cron_resume_task',
  'cron_delete_task',
  'cron_get_task',
  'cron_update_task',
  'cron_run_task',
];

export const LEGACY_ACTION_MAP = {
  cron_create_task: 'create',
  create_task: 'create',
  cron_schedule_task: 'create',
  schedule_task: 'create',
  schedule: 'create',
  cron_list_tasks: 'list',
  list_tasks: 'list',
  cron_get_task: 'get',
  get_task: 'get',
  cron_update_task: 'update',
  update_task: 'update',
  cron_pause_task: 'pause',
  pause_task: 'pause',
  cron_resume_task: 'resume',
  resume_task: 'resume',
  cron_run_task: 'run',
  run_task: 'run',
  cron_delete_task: 'delete',
  delete_task: 'delete',
};

export function rejectLegacyTool(toolName) {
  const mapped = LEGACY_ACTION_MAP[toolName] || 'list';
  return {
    success: false,
    message: `Tool "${toolName}" has been removed and consolidated into the unified "cron" tool. Please call "cron" with action: "${mapped}" instead. For simple in-chat reminders, use the built-in "schedule_create" tool.`,
  };
}

/** Every task field the tool accepts; only CORE_PARAM_NAMES are declared top-level. */
export const cronTaskFields = {
  action: {
    type: 'string',
    enum: ['create', 'list', 'get', 'update', 'pause', 'resume', 'run', 'delete', 'state_get', 'state_set', 'state_delete', 'cron_state_get', 'cron_state_set', 'cron_state_delete', 'help'],
    description: 'Operation to perform: "create", "list", "get", "update", "pause", "resume", "run", "delete", "state_get", "state_set", "state_delete" (KV state via options.state/key/value/sharedNamespace), or "help" (lists every advanced task field). For simple reminders in the current chat, use the built-in "schedule_create" tool instead.',
    required: true,
  },
  id: {
    type: 'string',
    description: 'Task ID (required for get, update, pause, resume, run, delete)',
  },
  title: {
    type: 'string',
    description: 'Short task name (for create and update)',
  },
  schedule: {
    type: 'string',
    description: 'Schedule expression: natural language ("every day at 9am", "every weekday at 10am", "in 2 hours", Russian phrases supported), cron ("0 9 * * *"), shorthand ("@daily"), interval ("every 2h"), or one-shot ("in 30m")',
  },
  prompt: {
    type: 'string',
    description: 'Prompt/instruction for the agent at run time or command to execute',
  },
  type: {
    type: 'string',
    enum: TASK_TYPES,
    description: 'Task runtime type: llm | script | node | python | http | ssh | docker | skill | workflow | swarm | digest',
  },
  status: {
    type: 'string',
    enum: ['all', 'active', 'paused', 'completed'],
    description: 'Filter tasks by status (for list action)',
  },
  confirmCodeSwitch: {
    type: 'boolean',
    description: 'Explicit confirmation required when updating a task into a code-executing type (script/node/python/ssh/docker)',
  },
  delivery: {
    type: 'string',
    enum: ['current', 'isolated'],
    description: 'Run mode: current (in current chat) or isolated (separate session)',
  },
  provider: {
    type: 'string',
    description: 'Model provider (optional)',
  },
  model: {
    type: 'string',
    description: 'Model identifier (optional)',
  },
  reasoningEffort: {
    type: 'string',
    description: 'Reasoning effort for the selected model (optional; model default when empty)',
  },
  fallbackModel: {
    type: 'string',
    description: 'Model tried once more when the primary model fails',
  },
  fallbackProvider: {
    type: 'string',
    description: 'Provider for the fallback model (defaults to task provider)',
  },
  inspectOnFailure: {
    type: 'boolean',
    description: 'Diagnose failed runs with a model and store the diagnosis with the run',
  },
  silentRule: {
    type: 'string',
    description: 'Plain-language condition for staying silent on a successful run',
  },
  semanticDiff: {
    type: 'object',
    additionalProperties: true,
    description: 'Semantic change gate: { enabled, model, threshold: "any"|"material", ignoreTimestamps }',
  },
  deliveryMode: {
    type: 'string',
    enum: ['immediate', 'digest', ''],
    description: 'Notification delivery override for this task: immediate, digest, or empty (inherit global)',
  },
  quietHours: {
    type: 'string',
    description: 'Quiet hours window override for this task, e.g. "22:00-08:00" (empty = inherit global)',
  },
  digestSchedule: {
    type: 'string',
    description: 'Digest flush schedule override for this task (cron or hourly/daily/weekly; empty = inherit global)',
  },
  escalation: {
    type: 'object',
    additionalProperties: true,
    description: 'Alert escalation: { notifyAfterFailures, urgentAfterFailures?, notifyOnRecovery }',
  },
  tags: {
    type: 'array',
    description: 'Task tags used for filtering and GitOps selection (e.g. ["ops", "nightly"])',
  },
  syncToRepo: {
    type: 'boolean',
    description: 'Include this task in GitOps repo export without an explicit tag filter',
  },
  timezone: {
    type: 'string',
    description: 'IANA time zone for the schedule, e.g. "Europe/Berlin"',
  },
  notifyTelegram: {
    type: 'boolean',
    description: 'Send the run report to Telegram',
  },
  onlyOnFailure: {
    type: 'boolean',
    description: 'Send reports only for failures',
  },
  timeoutSeconds: {
    type: 'number',
    description: 'Execution time limit in seconds',
  },
  overlapPolicy: {
    type: 'string',
    enum: ['skip', 'queue', 'replace'],
    description: 'Overlap policy: skip | queue | replace',
  },
  misfirePolicy: {
    type: 'string',
    enum: ['skip', 'runOnce', 'catchUpAll'],
    description: 'What to do with a run missed during downtime: skip | runOnce | catchUpAll',
  },
  maxRetries: {
    type: 'number',
    description: 'Automatic retry attempts on failure (0 = off)',
  },
  retryBackoffMs: {
    type: 'number',
    description: 'Base backoff between retries in ms, doubled per attempt',
  },
  permissionPreset: {
    type: 'string',
    enum: ['default', 'read-only', 'workspace-write', 'danger-full-access', 'full'],
    description: 'Permission preset applied to the task session (only used for agent session tasks: llm, skill, workflow); one of: default | read-only | workspace-write | danger-full-access | full',
  },
  captureGitDiff: {
    type: 'boolean',
    description: 'Whether to capture git diff on run completion. Defaults to true for worktree tasks and false for non-worktree tasks.',
  },
  sessionTitle: {
    type: 'string',
    description: 'Custom session title template for isolated agent runs (supports {{date}} placeholder, e.g. "{{date}} [Daily] Report")',
  },
  requireApproval: {
    type: 'boolean',
    description: 'Require explicit human approval before execution (#318)',
  },
  validators: {
    type: 'array',
    description: 'Declarative post-execution validation checks (json, regex, text, exitCode, file); item fields: type, pattern, text, flags, negate, statusKey, expected, path, mustExist, minBytes, target',
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['json', 'regex', 'text', 'exitCode', 'file'] },
        pattern: { type: 'string' },
        text: { type: 'string' },
        negate: { type: 'boolean' },
        statusKey: { type: 'string' },
        expected: { type: 'string' },
        path: { type: 'string' },
        mustExist: { type: 'boolean' },
        minBytes: { type: 'number' },
        target: { type: 'string' },
      },
      additionalProperties: true,
    },
  },
  kanbanMode: {
    type: 'string',
    enum: ['none', 'on_failure', 'always'],
    description: 'Create a dsh-kanban card for runs: none | on_failure | always',
  },
  channels: {
    type: 'array',
    items: { type: 'string', enum: CHANNEL_IDS },
    description: 'Notification channels for this task',
  },
  template: {
    type: 'string',
    description: 'Notification template with {title} {status} {output} {error} {duration} placeholders',
  },
  env: {
    type: 'object',
    additionalProperties: true,
    description: 'Environment variables for external runtimes (KEY: value)',
  },
  cwd: {
    type: 'string',
    description: 'Working directory for the run',
  },
  workspaceId: {
    type: 'string',
    description: 'Workspace bound to the task',
  },
  worktree: {
    type: 'boolean',
    description: 'Run code-modifying agent tasks in an isolated git worktree',
  },
  keepWorktree: {
    type: 'boolean',
    description: 'Keep the created worktree after the run',
  },
  nodePath: {
    type: 'string',
    description: 'Node.js binary for node tasks',
  },
  pythonPath: {
    type: 'string',
    description: 'Python interpreter for python tasks',
  },
  httpMethod: {
    type: 'string',
    description: 'HTTP method for http tasks',
  },
  httpUrl: {
    type: 'string',
    description: 'URL for http tasks',
  },
  httpHeaders: {
    type: 'object',
    additionalProperties: true,
    description: 'Headers for http tasks',
  },
  httpBody: {
    type: 'string',
    description: 'Request body for http tasks',
  },
  sshProfileId: {
    type: 'string',
    description: 'dsh-remote-workspace profile id',
  },
  sshTarget: {
    type: 'string',
    description: 'Fallback user@host when no remote-workspace profile is used',
  },
  sshPort: {
    type: 'number',
    description: 'SSH port',
  },
  sshKeyPath: {
    type: 'string',
    description: 'Private key path',
  },
  dockerImage: {
    type: 'string',
    description: 'Container image for docker tasks',
  },
  skillName: {
    type: 'string',
    description: 'DSH skill name for skill tasks',
  },
  workflowName: {
    type: 'string',
    description: 'DSH workflow name for workflow tasks',
  },
  costLimitUsd: {
    type: 'number',
    description: 'Maximum allowed total cost in USD before auto-pausing',
  },
  maxRunCostUsd: {
    type: 'number',
    description: 'Skip a run when the predicted cost (mean of recent runs) exceeds this USD cap',
  },
  slo: {
    type: 'object',
    description: 'SLO watch: { enabled, successRatePct, minRuns, windowHours, maxAgeMinutes, notifyOnBreach }',
  },
  dailyCostLimitUsd: {
    type: 'number',
    description: 'Maximum allowed daily cost in USD before auto-pausing',
  },
  tokenLimit: {
    type: 'number',
    description: 'Maximum allowed token usage before auto-pausing',
  },
  agentPreset: {
    type: 'string',
    description: 'Agent preset name applied to the task session',
  },
  targetSessionId: {
    type: 'string',
    description: 'Persistent session ID for context continuity',
  },
  targetSessionReset: {
    type: 'string',
    enum: ['never', 'daily', 'weekly'],
    description: 'Context rotation policy for target session: never | daily | weekly',
  },
  onSuccess: {
    type: 'string',
    description: 'Task ID to trigger on successful run',
  },
  onFailure: {
    type: 'string',
    description: 'Task ID to trigger on failed run',
  },
  heartbeatIntervalSeconds: {
    type: 'number',
    description: 'Expected heartbeat interval in seconds (0 = disabled)',
  },
  gracePeriodSeconds: {
    type: 'number',
    description: 'Grace period before alerting on missed heartbeat',
  },
  preflightType: {
    type: 'string',
    enum: ['none', 'http', 'shell', 'command', 'disk'],
    description: 'Pre-flight health check type: none | http | shell | command | disk',
  },
  preflightTarget: {
    type: 'string',
    description: 'Pre-flight check target: URL, shell command, or path:minPercent / path:minMb',
  },
  concurrencyGroup: {
    type: 'string',
    description: 'Named concurrency group to serialize related tasks',
  },
  workWindow: {
    type: 'object',
    additionalProperties: true,
    description: 'Restricted hours or off-peak work window for execution',
  },
  timeBoxMinutes: {
    type: 'number',
    description: 'Maximum wall-clock execution time in minutes before graceful abort',
  },
  wakeTrigger: {
    type: 'object',
    additionalProperties: true,
    description: 'Event-driven wake trigger (file_count, marker_file, or process_exit)',
  },
  writeScopes: {
    type: 'array',
    description: 'Relative directory/file scopes to lock to prevent conflicting concurrent writes',
  },
  inputHashPaths: {
    type: 'array',
    description: 'Relative directory/file paths to check for changes before running',
  },
  skipIfUnchanged: {
    type: 'boolean',
    description: 'Skip running task if inputHashPaths content has not changed since last successful run',
  },
  priority: {
    type: 'number',
    description: 'Task priority (1 = highest, 10 = lowest, default 5)',
  },
  selfHealingCommand: {
    type: 'string',
    description: 'Shell command executed to recover from run failure',
  },
  autoDiagnose: {
    type: 'boolean',
    description: 'Automatically run AI failure diagnosis and store in runbook',
  },
};

/**
 * Fields declared top-level in the tool schema — the set a create/list/get/
 * update flow needs. Everything else is accepted by name inside `options`,
 * which keeps the model-visible schema small (~70% less) without taking any
 * field away (issue #483, idea from GitHub PR #32 by Peter-Lpt).
 */
export const CORE_PARAM_NAMES = [
  'action',
  'id',
  'title',
  'schedule',
  'prompt',
  'type',
  'status',
  'delivery',
  'provider',
  'model',
  'reasoningEffort',
  'silentRule',
  'timezone',
  'notifyTelegram',
  'channels',
  'template',
  'timeoutSeconds',
  'overlapPolicy',
  'maxRetries',
  'cwd',
  'env',
  'confirmCodeSwitch',
];

/** Shorter descriptions for the always-visible core fields. */
const CORE_DESCRIPTION_OVERRIDES = {
  action: 'Operation to perform.',
  id: 'Task ID (get/update/pause/resume/run/delete).',
  title: 'Task name.',
  schedule: 'Cron expression, natural language ("every 2h", "in 30m"), or @daily.',
  prompt: 'Agent instruction (llm/skill/workflow) or command to execute.',
  type: 'Runtime type.',
  status: 'Status filter (list only).',
  delivery: 'current = this chat, isolated = new session.',
  provider: 'Model provider.',
  model: 'Model id.',
  reasoningEffort: 'Reasoning effort for the selected model (optional; model default when empty).',
  silentRule: 'Stay silent when this condition holds.',
  timezone: 'IANA zone, e.g. "Europe/Berlin".',
  notifyTelegram: 'Send the run report to Telegram.',
  channels: 'Notification channels for this task.',
  template: 'Notification template with {title} {status} {output} {error} {duration}.',
  timeoutSeconds: 'Execution time limit in seconds.',
  overlapPolicy: 'Behaviour when the previous run is still active.',
  maxRetries: 'Retry attempts on failure (0 = off).',
  cwd: 'Working directory.',
  env: 'Environment variables for external runtimes (KEY: value).',
  confirmCodeSwitch: 'Set true to confirm switching to a code-executing type.',
};

function coreParameter(name) {
  const field = cronTaskFields[name];
  const description = CORE_DESCRIPTION_OVERRIDES[name] || field.description;
  return { ...field, description };
}

export const cronToolParameters = {
  ...Object.fromEntries(CORE_PARAM_NAMES.map((name) => [name, coreParameter(name)])),
  options: {
    type: 'object',
    additionalProperties: true,
    description:
      'Other task fields by name: runtimes, retries, cost guards, validators, chaining, work windows. Call action: "help" for the full list.',
  },
};

/** Grouping used by `action: "help"`. */
const ADVANCED_FIELD_GROUPS = [
  ['Schedule & policy', [
    'misfirePolicy', 'retryBackoffMs', 'timeBoxMinutes', 'priority', 'concurrencyGroup',
    'workWindow', 'wakeTrigger', 'preflightType', 'preflightTarget',
    'heartbeatIntervalSeconds', 'gracePeriodSeconds',
  ]],
  ['Runtime-specific', [
    'nodePath', 'pythonPath', 'httpMethod', 'httpUrl', 'httpHeaders', 'httpBody',
    'sshProfileId', 'sshTarget', 'sshPort', 'sshKeyPath', 'dockerImage', 'skillName',
    'workflowName',
  ]],
  ['Notifications', ['onlyOnFailure', 'kanbanMode', 'semanticDiff', 'deliveryMode', 'quietHours', 'digestSchedule', 'escalation']],
  ['Session & workspace', [
    'agentPreset', 'targetSessionId', 'targetSessionReset', 'workspaceId', 'worktree',
    'keepWorktree', 'captureGitDiff', 'sessionTitle', 'permissionPreset', 'requireApproval',
  ]],
  ['Cost & diagnosis', [
    'fallbackModel', 'fallbackProvider', 'inspectOnFailure', 'costLimitUsd',
    'dailyCostLimitUsd', 'tokenLimit', 'maxRunCostUsd', 'autoDiagnose', 'selfHealingCommand',
  ]],
  ['Governance', ['validators', 'writeScopes', 'inputHashPaths', 'skipIfUnchanged', 'slo', 'tags', 'syncToRepo']],
  ['Chaining', ['onSuccess', 'onFailure']],
  ['Task state (actions state_get / state_set / state_delete, aliases cron_state_*)', [
    'state', 'key', 'value', 'merge', 'sharedNamespace',
  ]],
];

/** Field list printed by `action: "help"`. */
export function buildCronToolHelp() {
  const lines = [
    'Core parameters (top-level): ' + CORE_PARAM_NAMES.join(', ') + '.',
    'Every field below goes inside the "options" object, e.g.',
    '  cron({ action: "create", title: "Nightly build", schedule: "0 2 * * *", prompt: "npm run build", options: { worktree: true } })',
    '',
    ...STATE_ACTION_HELP,
  ];
  const listed = new Set();
  for (const [group, names] of ADVANCED_FIELD_GROUPS) {
    lines.push(group + ':');
    for (const name of names) {
      const field = cronTaskFields[name];
      if (!field) continue;
      listed.add(name);
      lines.push('  ' + name + ': ' + field.description);
    }
    lines.push('');
  }
  const rest = Object.keys(cronTaskFields).filter((name) => !CORE_PARAM_NAMES.includes(name) && !listed.has(name));
  if (rest.length) {
    lines.push('Other:');
    for (const name of rest) lines.push('  ' + name + ': ' + cronTaskFields[name].description);
  }
  return lines.join('\n');
}

/** Flattens the nested `options` object; a top-level argument wins on collision. */
export function flattenToolOptions(args) {
  const nested = args.options;
  if (nested === undefined) return args;
  if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
    throw new TypeError('"options" must be an object');
  }
  const { options: _options, ...rest } = args;
  return { ...nested, ...rest };
}

/** Rejects values that do not match the declared type or enum of their field. */
export function assertFieldTypes(args) {
  for (const name of Object.keys(args)) {
    const value = args[name];
    const field = cronTaskFields[name];
    if (!field || value === undefined || name === 'action' || name === 'options') continue;
    const expected = field.type;
    if (expected === 'boolean' && typeof value !== 'boolean') throw new TypeError(`"${name}" must be a boolean`);
    if (expected === 'number' && !Number.isFinite(value)) throw new TypeError(`"${name}" must be a number`);
    if (expected === 'string' && typeof value !== 'string') throw new TypeError(`"${name}" must be a string`);
    if (expected === 'array' && !Array.isArray(value)) throw new TypeError(`"${name}" must be an array`);
    if (expected === 'object' && (typeof value !== 'object' || value === null || Array.isArray(value))) throw new TypeError(`"${name}" must be an object`);
    if (Array.isArray(field.enum) && !field.enum.includes(value)) throw new TypeError(`"${name}" must be one of: ${field.enum.join(', ')}`);
    if (Array.isArray(value) && Array.isArray(field.items?.enum)) {
      value.forEach((item, index) => {
        if (!field.items.enum.includes(item)) throw new TypeError(`"${name}[${index}]" must be one of: ${field.items.enum.join(', ')}`);
      });
    }
  }
}

/** State action names (issue #533): both legacy `cron_state_*` and short forms. */
const STATE_ACTION_ALIASES = {
  cron_state_get: 'state_get',
  cron_state_set: 'state_set',
  cron_state_delete: 'state_delete',
};

const STATE_ACTION_HELP = [
  'Task state (KV memory, issue #533):',
  '  action: "state_get"    — read the current task state (or options.key for one key)',
  '  action: "state_set"    — replace with options.state, merge with options.merge: true, or set options.key + options.value',
  '  action: "state_delete" — delete options.key or clear all state when key is omitted',
  '  Aliases: cron_state_get, cron_state_set, cron_state_delete.',
  '  A running task is bound automatically and may only touch its own state;',
  '  pass options.sharedNamespace to use a shared namespace between tasks.',
  '  Prompts interpolate {{state.key}} / {{state.nested.key}}; scripts receive DSH_CRON_STATE_JSON.',
  '',
];

function stateErrorResult(err) {
  return { success: false, message: (err && err.message) || String(err), code: err && err.code };
}

function getStateStore(store) {
  if (store && store.taskState) return store.taskState;
  return null;
}

function resolveStateTarget(store, scheduler, args, exec) {
  const sharedRaw = args.sharedNamespace !== undefined && args.sharedNamespace !== null
    ? String(args.sharedNamespace).trim()
    : '';
  if (sharedRaw) {
    if (args.id) throw new Error('Pass either id or sharedNamespace, not both');
    const scope = sharedStateScope(sharedRaw);
    return { scope, shared: true, label: `shared:${sharedRaw}` };
  }
  let boundTaskId = null;
  let boundAmbiguous = false;
  if (scheduler && typeof scheduler.resolveToolTaskContext === 'function') {
    const ctx = scheduler.resolveToolTaskContext(exec) || {};
    if (ctx.bound) {
      boundAmbiguous = Boolean(ctx.ambiguous);
      boundTaskId = ctx.taskId ? String(ctx.taskId) : null;
    }
  } else if (scheduler && typeof scheduler.resolveToolTaskId === 'function') {
    const id = scheduler.resolveToolTaskId(exec);
    if (id) boundTaskId = String(id);
  }
  const explicitId = args.id !== undefined && args.id !== null ? String(args.id).trim() : '';
  if (boundAmbiguous) {
    throw new Error('Task context is ambiguous for this session; private state access is restricted');
  }
  if (boundTaskId) {
    if (explicitId && explicitId !== boundTaskId) {
      throw new Error('A running task may only access its own state; use options.sharedNamespace for shared state');
    }
    if (store && typeof store.get === 'function' && !store.get(boundTaskId)) {
      throw new Error(`Current task "${boundTaskId}" no longer exists`);
    }
    return { scope: taskStateScope(boundTaskId), taskId: boundTaskId, shared: false, label: `task:${boundTaskId}` };
  }
  if (explicitId) {
    if (store && typeof store.get === 'function' && !store.get(explicitId)) {
      throw new Error(`Task not found: ${explicitId}`);
    }
    return { scope: taskStateScope(explicitId), taskId: explicitId, shared: false, label: `task:${explicitId}` };
  }
  throw new Error('No active task context: provide options.id or options.sharedNamespace');
}

function executeStateAction(action, store, scheduler, args, exec) {
  const stateStore = getStateStore(store);
  if (!stateStore) return { success: false, message: 'Task state store is unavailable' };
  try {
    const target = resolveStateTarget(store, scheduler, args, exec);
    if (action === 'state_get') {
      const meta = stateStore.getStateWithMeta(target.scope);
      const out = {
        success: true,
        scope: target.scope,
        state: meta.state,
        updatedAt: meta.updatedAt,
        keyCount: meta.keyCount,
        sizeBytes: meta.sizeBytes,
        message: `State for ${target.label}: ${meta.keyCount} key(s), ${meta.sizeBytes} bytes`,
      };
      if (args.key !== undefined && args.key !== null && args.key !== '') {
        const key = String(args.key);
        const exists = Object.prototype.hasOwnProperty.call(meta.state, key);
        out.key = key;
        out.exists = exists;
        out.value = exists ? meta.state[key] : null;
        out.message = exists
          ? `State key "${key}" for ${target.label}: ${typeof out.value === 'object' ? JSON.stringify(out.value) : String(out.value)}`
          : `State key "${key}" is not set for ${target.label}`;
      }
      return out;
    }
    if (action === 'state_set') {
      if (args.state !== undefined && args.key !== undefined) {
        return { success: false, message: 'Pass either options.state or options.key/value, not both' };
      }
      let result;
      if (args.state !== undefined) {
        const merge = args.merge === true;
        result = merge
          ? stateStore.updateState(target.scope, args.state, { merge: true })
          : stateStore.setState(target.scope, args.state);
      } else if (args.key !== undefined) {
        if (!Object.prototype.hasOwnProperty.call(args, 'value')) {
          return { success: false, message: 'options.value is required when setting options.key' };
        }
        result = stateStore.setKey(target.scope, String(args.key), args.value);
      } else {
        return { success: false, message: 'Task state_set requires options.state or options.key + options.value' };
      }
      return {
        success: true,
        scope: target.scope,
        keyCount: result.keyCount,
        sizeBytes: result.sizeBytes,
        updatedAt: result.updatedAt,
        message: `State saved for ${target.label} (${result.keyCount} key(s), ${result.sizeBytes} bytes)`,
      };
    }
    if (action === 'state_delete') {
      let result;
      if (args.key !== undefined && args.key !== null && args.key !== '') {
        result = stateStore.deleteKey(target.scope, String(args.key));
        return {
          success: true,
          scope: target.scope,
          keyCount: result.keyCount,
          sizeBytes: result.sizeBytes,
          updatedAt: result.updatedAt,
          message: `Deleted state key "${String(args.key)}" for ${target.label}`,
        };
      }
      result = stateStore.clear(target.scope);
      return {
        success: true,
        scope: target.scope,
        keyCount: 0,
        sizeBytes: result.sizeBytes,
        updatedAt: null,
        message: `Cleared task state for ${target.label}`,
      };
    }
    return { success: false, message: `Unknown state action "${action}"` };
  } catch (err) {
    return stateErrorResult(err);
  }
}

export const cronToolOutput = {
  schema: {
    type: 'object',
    additionalProperties: true,
    properties: {
      success: { type: 'boolean' },
      message: { type: 'string' },
      count: { type: 'number' },
      task: { type: 'object', additionalProperties: true },
      tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  },
  render: (_args, val) => [{ type: 'text', text: val.message || (val.success ? 'Success' : 'Failed') }],
};

export async function executeCronTool(store, scheduler, args = {}, exec = null) {
  // Advanced fields arrive inside `options`; flatten first so every action
  // reads one flat argument object, then reject type/enum mismatches loudly
  // instead of silently coercing them (issue #483).
  args = flattenToolOptions(args);
  assertFieldTypes(args);
  const action = STATE_ACTION_ALIASES[args.action] || args.action;

  if (!action) {
    if (args.schedule && args.prompt) {
      return {
        success: false,
        message: 'Missing "action" parameter. The 9 separate cron tools have been consolidated into "cron". Did you mean action: "create"?',
      };
    }
    return {
      success: false,
      message: 'Parameter "action" is required: "create", "list", "get", "update", "pause", "resume", "run", "delete", or "help". Note: For simple in-chat reminders, use built-in "schedule_create".',
    };
  }

  if (LEGACY_ACTION_MAP[action]) {
    const suggested = LEGACY_ACTION_MAP[action];
    return {
      success: false,
      message: `Action "${action}" is deprecated. The 9 separate tools have been consolidated into the unified "cron" tool. Please use action: "${suggested}".`,
    };
  }

  switch (action) {
    case 'help':
      return { success: true, message: buildCronToolHelp() };

    case 'state_get':
    case 'state_set':
    case 'state_delete':
      return executeStateAction(action, store, scheduler, args, exec);

    case 'create': {
      if (!args.title || !args.schedule || !args.prompt) {
        return {
          success: false,
          message: 'Fields "title", "schedule", and "prompt" are required to create a task.',
        };
      }
      try {
        const created = executeCreateTask(store, scheduler, args);
        await store.flushAsync();
        return created;
      } catch (err) {
        return { success: false, message: err.message };
      }
    }

    case 'list': {
      const tasks = store.list({ status: args.status || 'all' });
      return {
        success: true,
        count: tasks.length,
        tasks: tasks.map((t) => ({
          id: t.id,
          title: t.title,
          schedule: t.scheduleText || t.schedule,
          status: t.status,
          nextRunAt: t.nextRunAt ? new Date(t.nextRunAt).toISOString() : null,
          lastStatus: t.lastStatus,
          totalTokens: t.totalTokens || 0,
          totalCostUsd: t.totalCostUsd || 0,
          oneShot: Boolean(t.oneShot),
        })),
        message: `Total tasks: ${tasks.length}`,
      };
    }

    case 'get': {
      if (!args.id) return { success: false, message: 'Field "id" is required for get action' };
      const task = store.get(args.id);
      if (!task) return { success: false, message: 'Task not found' };
      const summary = [
        `Task "${task.title}" (${task.id})`,
        `type: ${task.type || 'llm'}`,
        `schedule: ${task.scheduleText || task.schedule}`,
        `status: ${task.status}`,
        task.type === 'llm' || !task.type ? `model: ${task.model || '(default)'}${task.fallbackModel ? ` (fallback: ${task.fallbackModel})` : ''}` : null,
        `channels: ${Array.isArray(task.channels) && task.channels.length ? task.channels.join(', ') : '(legacy flags)'}`,
        `prompt: ${String(task.prompt || '').slice(0, 500)}`,
      ].filter(Boolean).join('\n');
      return { success: true, message: summary, task: redactTaskSecrets(task) };
    }

    case 'update': {
      if (!args.id) return { success: false, message: 'Field "id" is required for update action' };
      const { id, confirmCodeSwitch, action: _act, ...patch } = args;
      const result = applyTaskPatch({
        store,
        scheduler,
        id,
        body: patch,
        allowCodeSwitch: confirmCodeSwitch === true,
      });
      if (!result.ok) return { success: false, message: result.error };
      await store.flushAsync();
      return {
        success: true,
        message: `Task "${result.task.title}" updated (${result.task.scheduleText || result.task.schedule}). Changed: ${describeTaskPatch(result.task, result.patch)}`,
        task: redactTaskSecrets(result.task),
      };
    }

    case 'pause': {
      if (!args.id) return { success: false, message: 'Field "id" is required for pause action' };
      if (isConfigOwned(store.get(args.id))) return { success: false, message: configOwnedMessage(args.id) };
      const task = scheduler.pauseTask(args.id);
      if (!task) return { success: false, message: 'Task not found' };
      return { success: true, message: `Task "${task.title}" paused` };
    }

    case 'resume': {
      if (!args.id) return { success: false, message: 'Field "id" is required for resume action' };
      if (isConfigOwned(store.get(args.id))) return { success: false, message: configOwnedMessage(args.id) };
      const task = scheduler.resumeTask(args.id);
      if (!task) return { success: false, message: 'Task not found' };
      return { success: true, message: `Task "${task.title}" resumed (${task.scheduleText})` };
    }

    case 'run': {
      if (!args.id) return { success: false, message: 'Field "id" is required for run action' };
      const task = store.get(args.id);
      if (!task) return { success: false, message: 'Task not found' };
      scheduler.triggerManualRun(args.id);
      return { success: true, message: `Manual run started for task "${task.title}"` };
    }

    case 'delete': {
      if (!args.id) return { success: false, message: 'Field "id" is required for delete action' };
      if (isConfigOwned(store.get(args.id))) return { success: false, message: configOwnedMessage(args.id) };
      scheduler.pauseTask(args.id);
      const ok = store.delete(args.id);
      if (ok) await store.flushAsync();
      return { success: ok, message: ok ? 'Task deleted' : 'Task not found' };
    }

    default:
      return {
        success: false,
        message: `Unknown action "${action}". Allowed actions: create, list, get, update, pause, resume, run, delete, state_get, state_set, state_delete, help.`,
      };
  }
}
