/**
 * GitOps synchronization for dsh-cron (#539).
 *
 * Each synced task lives in `<workspace>/.dsh-cron/` as a deterministic pair:
 * `<slug>.yaml` with metadata and `<slug>.prompt.md` with the prompt. Files
 * are written without ever invoking git (commit/push stay with the user), and
 * raw secrets are refused before anything touches disk.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isSafePath } from './path-safety.js';
import { looksLikeSecret, isCredentialUri } from './secrets.js';
import { validateTaskRecord } from './task-schema.js';
import { validateTaskTags, isCodeExecutingTask, RESERVED_TASK_IDS } from './task-transfer.js';
import { validateDAG, getTaskOutgoingTargets, sanitizeDependsOn } from './dag.js';
import { normalizeTaskType } from './runtimes.js';
import { logger } from './logger.js';
import { bestEffort } from './best-effort.js';

export const GITOPS_DIR_NAME = '.dsh-cron';
export const GITOPS_MANIFEST_NAME = '.sync-state.json';
export const GITOPS_MANIFEST_VERSION = 1;
const MAX_GITOPS_FILES = 500;
const MAX_GITOPS_TOTAL_BYTES = 10 * 1024 * 1024;

export class GitopsError extends Error {
  constructor(message, statusCode = 400, code = 'gitops-error') {
    super(message);
    this.name = 'GitopsError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** Configuration fields serialized into GitOps YAML, in deterministic order. */
export const GITOPS_TASK_FIELDS = [
  'id', 'title', 'schedule', 'scheduleText', 'type', 'provider', 'model', 'reasoningEffort',
  'fallbackProvider', 'fallbackModel', 'delivery', 'status', 'tags', 'syncToRepo', 'channels',
  'template', 'env', 'httpHeaders', 'httpBody', 'webhookEnabled', 'webhookToken', 'webhookSecret',
  'webhookDebounceMs', 'webhookTrigger', 'timezone', 'misfirePolicy', 'maxRetries', 'retryBackoffMs',
  'permissionPreset', 'agentPreset', 'captureGitDiff', 'kanbanMode', 'notifyTelegram', 'onlyOnFailure',
  'timeoutSeconds', 'overlapPolicy', 'worktree', 'keepWorktree', 'cwd', 'workspaceId', 'httpMethod',
  'httpUrl', 'sshProfileId', 'sshTarget', 'sshPort', 'sshKeyPath', 'dockerImage', 'pythonPath',
  'nodePath', 'skillName', 'workflowName', 'onSuccess', 'onFailure', 'dependsOn', 'joinPolicy',
  'branchRules', 'elseTask', 'validators', 'requireApproval', 'writeScopes', 'inputHashPaths',
  'skipIfUnchanged', 'wakeTrigger', 'workWindow', 'timeBoxMinutes', 'costLimitUsd', 'maxRunCostUsd',
  'dailyCostLimitUsd', 'tokenLimit', 'slo', 'semanticDiff', 'escalation', 'deliveryMode', 'quietHours',
  'digestSchedule', 'selfHealingCommand', 'autoDiagnose', 'autoHeal', 'fileWatch',
  'heartbeatIntervalSeconds', 'gracePeriodSeconds', 'preflightType', 'preflightTarget',
  'preflightCommand', 'concurrencyGroup', 'priority', 'adaptive', 'swarm',
];

const SECRET_FIELD_NAMES = new Set([
  'webhookToken', 'webhookSecret', 'botToken', 'apiToken', 'ntfyToken', 'pushplusToken',
  'discordToken', 'slackToken', 'giteaToken', 'barkKey', 'password', 'token', 'secret',
  'feishuSecret', 'telegramWebhookSecret', 'authorization', 'cookie', 'x-api-key',
  'x-auth-token', 'apikey', 'access_token', 'refresh_token', 'client_secret',
]);
const SECRET_HEADER_KEYS = /^(authorization|cookie|proxy-authorization|x-api-key|x-auth-token|token|secret)$/i;
const SECRET_ENV_KEYS = /(token|secret|password|passwd|api[-_]?key|credential)/i;
const SECRET_FIELD_NAMES_LOWER = new Set([...SECRET_FIELD_NAMES].map((name) => name.toLowerCase()));
const BODY_SECRET_PATTERN = /(?:password|passwd|secret|token|authorization|api[_-]?key)\s*[:=]\s*[^\s&]+/i;

function isSecretFieldName(key) {
  if (!key) return false;
  return SECRET_FIELD_NAMES.has(key) || SECRET_FIELD_NAMES_LOWER.has(String(key).toLowerCase());
}

const KNOWN_SECRET_TOKEN_PREFIX = /^(?:gh[pousr]_|github_pat_|glpat-|sk[-_]|sk_live_|sk_test_|xox[baprs]-|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|ya29\.)/;

function tokenLooksSecret(text) {
  if (typeof text !== 'string') return false;
  const raw = text.trim();
  if (!raw || isCredentialUri(raw)) return false;
  const chunks = raw.split(/\s+/);
  for (const chunk of chunks) {
    const cleaned = chunk.replace(/^["'(\[{]+|[)"'\]},.;]+$/g, '');
    if (!cleaned || isCredentialUri(cleaned)) continue;
    if (looksLikeSecret(cleaned)) return true;
    if (KNOWN_SECRET_TOKEN_PREFIX.test(cleaned)) return true;
    // An all-caps env-var-style name is usually a credential reference; any
    // other long word-like blob is rejected to catch ghp_/sk- tokens even when
    // secrets.js's NAME heuristic would classify them as identifiers.
    if (cleaned.length >= 24 && /^[A-Za-z0-9_]+$/.test(cleaned) && !/^[A-Z][A-Z0-9_]*$/.test(cleaned)) return true;
  }
  return false;
}

function detectStringSecret(value, keyName = '') {
  if (typeof value !== 'string' || !value.trim()) return false;
  const trimmed = value.trim();
  if (isCredentialUri(trimmed)) return false;
  if (isSecretFieldName(keyName)) return true;
  return tokenLooksSecret(trimmed);
}

function walkSecrets(value, fieldPath, findings, keyName = '') {
  if (typeof value === 'string') {
    if (detectStringSecret(value, keyName)) findings.push(fieldPath);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => walkSecrets(item, `${fieldPath}[${idx}]`, findings, keyName));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const childPath = fieldPath ? `${fieldPath}.${key}` : key;
    if (key === 'env' && child && typeof child === 'object' && !Array.isArray(child)) {
      for (const [envKey, envVal] of Object.entries(child)) {
        const raw = String(envVal ?? '').trim();
        if (SECRET_ENV_KEYS.test(envKey)) {
          if (raw && !isCredentialUri(raw)) findings.push(`${childPath}.${envKey}`);
        } else walkSecrets(envVal, `${childPath}.${envKey}`, findings, envKey);
      }
      continue;
    }
    if (key === 'httpHeaders' && typeof child === 'string') {
      const raw = child.trim();
      if (raw) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) walkSecrets(parsed, childPath, findings);
        else if (detectStringSecret(raw, '')) findings.push(childPath);
      }
      continue;
    }
    if (key === 'httpHeaders' && child && typeof child === 'object' && !Array.isArray(child)) {
      for (const [headerKey, headerVal] of Object.entries(child)) {
        const raw = String(headerVal ?? '').trim();
        if (SECRET_HEADER_KEYS.test(headerKey)) {
          if (raw && !isCredentialUri(raw)) findings.push(`${childPath}.${headerKey}`);
        } else walkSecrets(headerVal, `${childPath}.${headerKey}`, findings, headerKey);
      }
      continue;
    }
    if (key === 'httpBody' && typeof child === 'string') {
      const raw = child.trim();
      if (raw) {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = null; }
        if (parsed && typeof parsed === 'object') walkSecrets(parsed, childPath, findings);
        else if ((detectStringSecret(raw, '') || BODY_SECRET_PATTERN.test(raw)) && !raw.includes('credential://')) findings.push(childPath);
      }
      continue;
    }
    if (isSecretFieldName(key) && detectStringSecret(child, key)) {
      findings.push(childPath);
      continue;
    }
    walkSecrets(child, childPath, findings, key);
  }
}

/** Return field paths that contain raw (non-credential://) secrets. */
export function detectRawSecrets(task) {
  const findings = [];
  if (!task || typeof task !== 'object') return findings;
  walkSecrets(task, '', findings);
  return findings;
}

export function selectGitopsTasks(tasks, { tag = '', includeAll = false } = {}) {
  const list = Array.isArray(tasks) ? tasks : [];
  if (includeAll) return list.filter((task) => task && task.id);
  const wantedTag = String(tag || '').trim().toLowerCase();
  if (wantedTag) {
    return list.filter((task) => task && task.id && Array.isArray(task.tags) && task.tags.map((t) => String(t).trim().toLowerCase()).includes(wantedTag));
  }
  return list.filter((task) => task && task.id && task.syncToRepo === true);
}

export function slugifyTask(task) {
  const raw = String((task && (task.id || task.title)) || 'task');
  const slug = raw.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return slug || 'task';
}

function uniqueSlug(task, used) {
  const base = slugifyTask(task);
  let candidate = base;
  let n = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

const GITOPS_CORE_FIELDS = new Set(['id', 'title', 'schedule', 'scheduleText', 'type', 'status']);

// Schema defaults that validation adds when a field is absent. They are
// stripped from the content hash (and from YAML except core fields), so a
// missing field in a hand-written YAML file is equivalent to the task default
// instead of causing a phantom "update" on every plan.
const GITOPS_DEFAULTS = {
  type: 'llm',
  delivery: 'isolated',
  status: 'active',
  tags: [],
  syncToRepo: false,
  inspectOnFailure: false,
  deliveryMode: '',
  quietHours: '',
  digestSchedule: '',
  agentPreset: '',
  timezone: '',
  misfirePolicy: 'skip',
  maxRetries: 0,
  retryBackoffMs: 30000,
  permissionPreset: 'default',
  kanbanMode: 'none',
  channels: [],
  template: '',
  cwd: '',
  workspaceId: '',
  worktree: false,
  keepWorktree: false,
  httpMethod: 'GET',
  httpUrl: '',
  httpBody: '',
  sshProfileId: '',
  sshTarget: '',
  sshPort: 0,
  sshKeyPath: '',
  dockerImage: '',
  pythonPath: '',
  nodePath: '',
  skillName: '',
  workflowName: '',
  webhookEnabled: false,
  webhookToken: '',
  webhookSecret: '',
  webhookDebounceMs: 0,
  onSuccess: '',
  onFailure: '',
  heartbeatIntervalSeconds: 0,
  gracePeriodSeconds: 300,
  preflightType: 'none',
  preflightTarget: '',
  concurrencyGroup: 'default',
  priority: 5,
  selfHealingCommand: '',
  autoDiagnose: false,
  timeoutSeconds: 1800,
  overlapPolicy: 'skip',
  requireApproval: false,
  dependsOn: [],
  joinPolicy: 'all_success',
  skipIfUnchanged: false,
  timeBoxMinutes: 0,
};

function isDefaultValue(key, value) {
  if (!Object.prototype.hasOwnProperty.call(GITOPS_DEFAULTS, key)) return false;
  return JSON.stringify(value) === JSON.stringify(GITOPS_DEFAULTS[key]);
}

function pickTaskConfig(task, { stripDefaults = false, keepCore = false } = {}) {
  const out = {};
  for (const key of GITOPS_TASK_FIELDS) {
    if (task && task[key] !== undefined && task[key] !== null) {
      let value = Array.isArray(task[key])
        ? task[key].map((item) => (item && typeof item === 'object' ? { ...item } : item))
        : (typeof task[key] === 'object' ? JSON.parse(JSON.stringify(task[key])) : task[key]);
      if (key === 'tags') value = validateTaskTags(value);
      if (stripDefaults && !(keepCore && GITOPS_CORE_FIELDS.has(key)) && isDefaultValue(key, value)) continue;
      out[key] = value;
    }
  }
  if (!stripDefaults && out.status === undefined) out.status = 'active';
  return out;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function hashTaskContent(task) {
  const payload = pickTaskConfig(task, { stripDefaults: true });
  payload.prompt = String((task && task.prompt) || '');
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

function formatScalar(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  return JSON.stringify(value);
}

function orderedKeys(obj, root) {
  if (root) {
    const known = GITOPS_TASK_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(obj, key));
    const extra = Object.keys(obj).filter((key) => !GITOPS_TASK_FIELDS.includes(key)).sort();
    return [...known, ...extra];
  }
  return Object.keys(obj).sort();
}

function emitKeyValue(key, value, indent, lines, root = false) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      lines.push(`${pad}${key}: []`);
      return;
    }
    lines.push(`${pad}${key}:`);
    for (const item of value) emitSequenceItem(item, indent + 2, lines);
    return;
  }
  if (value && typeof value === 'object') {
    const keys = orderedKeys(value, root);
    if (keys.length === 0) {
      lines.push(`${pad}${key}: {}`);
      return;
    }
    lines.push(`${pad}${key}:`);
    for (const childKey of keys) emitKeyValue(childKey, value[childKey], indent + 2, lines, root && false);
    return;
  }
  lines.push(`${pad}${key}: ${formatScalar(value)}`);
}

function emitSequenceItem(item, indent, lines) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(item)) {
    lines.push(`${pad}- []`);
    return;
  }
  if (item && typeof item === 'object') {
    const keys = orderedKeys(item, false);
    if (keys.length === 0) {
      lines.push(`${pad}- {}`);
      return;
    }
    lines.push(`${pad}-`);
    for (const key of keys) emitKeyValue(key, item[key], indent + 2, lines);
    return;
  }
  lines.push(`${pad}- ${formatScalar(item)}`);
}

/** Deterministic YAML serializer for GitOps task metadata. */
export function serializeGitopsYaml(task) {
  const lines = [];
  const config = pickTaskConfig(task, { stripDefaults: true, keepCore: true });
  if (task && typeof task.promptFile === 'string' && task.promptFile.trim()) {
    config.promptFile = task.promptFile.trim();
  }
  const keys = orderedKeys(config, true);
  for (const key of keys) emitKeyValue(key, config[key], 0, lines, true);
  return lines.join('\n') + '\n';
}

function tokenizeYamlLines(text) {
  const tokens = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    tokens.push({ indent, text: trimmed });
  }
  return tokens;
}

function findKeySeparator(text) {
  let inQuote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuote) {
      if (ch === '\\' && inQuote === '"') { i += 1; continue; }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === ':' && (i + 1 === text.length || text[i + 1] === ' ')) return i;
  }
  return -1;
}

function parseYamlScalar(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (text === '[]') return [];
  if (text === '{}') return {};
  if (text.startsWith('"')) {
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new GitopsError(`Invalid quoted YAML scalar: ${text.slice(0, 60)}`);
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
  if (/^-?\d+$/.test(text)) return parseInt(text, 10);
  if (/^-?\d+\.\d+$/.test(text)) return parseFloat(text);
  if ((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}'))) {
    try {
      return JSON.parse(text);
    } catch (err) {
      void err; // keep plain text when flow-style JSON does not parse
    }
  }
  return text;
}

function parseYamlMap(tokens, startIndex, indent, initial = null) {
  const obj = initial || {};
  let idx = startIndex;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent < indent) break;
    if (tok.indent > indent) throw new GitopsError(`Unexpected YAML indentation near: ${tok.text.slice(0, 60)}`);
    if (tok.text === '-' || tok.text.startsWith('- ')) break;
    const sep = findKeySeparator(tok.text);
    if (sep < 0) throw new GitopsError(`Invalid YAML mapping line: ${tok.text.slice(0, 80)}`);
    const key = tok.text.slice(0, sep).trim().replace(/^['"]|['"]$/g, '');
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
      throw new GitopsError(`Unsafe YAML key: ${key}`);
    }
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new GitopsError(`Duplicate YAML key: ${key}`);
    }
    const rest = tok.text.slice(sep + 1).trim();
    idx += 1;
    if (rest === '') {
      const next = tokens[idx];
      if (next && next.indent > indent) {
        const [value, nextIdx] = parseYamlValue(tokens, idx, next.indent);
        obj[key] = value;
        idx = nextIdx;
      } else {
        obj[key] = null;
      }
    } else {
      obj[key] = parseYamlScalar(rest);
    }
  }
  return [obj, idx];
}

function parseYamlSequence(tokens, startIndex, indent) {
  const arr = [];
  let idx = startIndex;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.indent !== indent || !(tok.text === '-' || tok.text.startsWith('- '))) break;
    const rest = tok.text === '-' ? '' : tok.text.slice(2).trim();
    idx += 1;
    if (rest === '') {
      const next = tokens[idx];
      if (next && next.indent > indent) {
        const [value, nextIdx] = parseYamlValue(tokens, idx, next.indent);
        arr.push(value);
        idx = nextIdx;
      } else {
        arr.push(null);
      }
      continue;
    }
    const sep = findKeySeparator(rest);
    if (sep > 0 && !rest.startsWith('"') && !rest.startsWith("'")) {
      const key = rest.slice(0, sep).trim().replace(/^['"]|['"]$/g, '');
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw new GitopsError(`Unsafe YAML key: ${key}`);
      }
      const valText = rest.slice(sep + 1).trim();
      const initial = {};
      if (valText === '') {
        const next = tokens[idx];
        if (next && next.indent > indent + 2) {
          const [nested, nextIdx] = parseYamlValue(tokens, idx, next.indent);
          initial[key] = nested;
          idx = nextIdx;
        } else initial[key] = null;
      } else {
        initial[key] = parseYamlScalar(valText);
      }
      const [obj, nextIdx] = parseYamlMap(tokens, idx, indent + 2, initial);
      arr.push(obj);
      idx = nextIdx;
    } else {
      arr.push(parseYamlScalar(rest));
    }
  }
  return [arr, idx];
}

function parseYamlValue(tokens, startIndex, indent) {
  const tok = tokens[startIndex];
  if (!tok) return [null, startIndex];
  if (tok.text === '-' || tok.text.startsWith('- ')) return parseYamlSequence(tokens, startIndex, indent);
  return parseYamlMap(tokens, startIndex, indent);
}

/** Parse the YAML document emitted by serializeGitopsYaml. */
export function parseGitopsYaml(text) {
  const tokens = tokenizeYamlLines(text);
  if (tokens.length === 0) return {};
  const [value, nextIndex] = parseYamlValue(tokens, 0, tokens[0].indent);
  if (nextIndex < tokens.length) {
    throw new GitopsError(`Unexpected YAML content near: ${tokens[nextIndex].text.slice(0, 60)}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new GitopsError('GitOps YAML must be a mapping');
  }
  return value;
}

function resolvedRoot(rootDir) {
  if (!rootDir || typeof rootDir !== 'string') throw new GitopsError('Workspace root is required');
  const safe = isSafePath(rootDir, 'Workspace root');
  if (!safe.safe) throw new GitopsError(safe.error || 'Unsafe workspace root');
  const resolved = safe.resolved;
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new GitopsError('Workspace directory does not exist', 404);
  }
  if (!stat.isDirectory()) throw new GitopsError('Workspace root is not a directory');
  return resolved;
}

function gitopsDirPath(rootDir) {
  const root = resolvedRoot(rootDir);
  const dir = path.join(root, GITOPS_DIR_NAME);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new GitopsError('Unsafe GitOps directory path');
  if (fs.existsSync(dir)) {
    const realRoot = fs.realpathSync(root);
    const realDir = fs.realpathSync(dir);
    if (realDir !== path.join(realRoot, GITOPS_DIR_NAME)) {
      throw new GitopsError('GitOps directory escapes the workspace root');
    }
  }
  return dir;
}

function safePathInside(baseDir, relative) {
  const rel = String(relative || '').trim();
  if (!rel) throw new GitopsError('Path is empty');
  if (rel.includes('\0') || path.isAbsolute(rel)) throw new GitopsError('Unsafe path');
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, rel);
  if (resolved !== resolvedBase && !resolved.startsWith(resolvedBase + path.sep)) {
    throw new GitopsError('Path escapes the .dsh-cron directory');
  }
  return resolved;
}

function readTextFileBounded(filePath, label, maxBytes = 512 * 1024) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) throw new GitopsError(`${label} is not a regular file`);
  if (stat.size > maxBytes) throw new GitopsError(`${label} is too large (${stat.size} bytes)`, 413);
  return fs.readFileSync(filePath, 'utf8');
}

function writeAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    bestEffort('gitops-unlink-tmp', () => { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); });
    throw err;
  }
}

function readManifest(dir) {
  const file = path.join(dir, GITOPS_MANIFEST_NAME);
  if (!fs.existsSync(file)) return { version: GITOPS_MANIFEST_VERSION, tasks: Object.create(null) };
  const realDir = fs.realpathSync(dir);
  const realFile = fs.realpathSync(file);
  if (!realFile.startsWith(realDir + path.sep)) {
    throw new GitopsError('GitOps manifest escapes the .dsh-cron directory');
  }
  try {
    const raw = JSON.parse(readTextFileBounded(file, 'GitOps manifest', 1024 * 1024));
    const source = raw && raw.tasks && typeof raw.tasks === 'object' && !Array.isArray(raw.tasks) ? raw.tasks : {};
    const tasks = Object.create(null);
    for (const [id, entry] of Object.entries(source)) {
      if (!entry || typeof entry !== 'object') continue;
      if (typeof entry.slug !== 'string' || typeof entry.lastSyncedHash !== 'string') continue;
      tasks[id] = { slug: entry.slug, lastSyncedHash: entry.lastSyncedHash };
    }
    return { version: raw.version || GITOPS_MANIFEST_VERSION, tasks };
  } catch (err) {
    throw new GitopsError(`GitOps manifest is invalid: ${err.message}`);
  }
}

function writeManifest(dir, manifest) {
  const maxChars = 500 * 1024;
  const content = JSON.stringify(manifest, null, 2) + '\n';
  if (content.length > maxChars) throw new GitopsError('GitOps manifest is too large', 413);
  writeAtomic(path.join(dir, GITOPS_MANIFEST_NAME), content);
}

function validateYamlTaskShape(raw, slug) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GitopsError(`Invalid task YAML for "${slug}"`);
  }
  const id = String(raw.id || '').trim();
  if (!id) throw new GitopsError(`Task YAML "${slug}.yaml" has no id`);
  if (RESERVED_TASK_IDS.includes(id)) throw new GitopsError(`Task id "${id}" is reserved`);
  if (!String(raw.title || '').trim()) throw new GitopsError(`Task "${id}" has no title`);
  if (!String(raw.schedule || '').trim()) throw new GitopsError(`Task "${id}" has no schedule`);
  const promptFile = String(raw.promptFile || '').trim();
  if (!promptFile) throw new GitopsError(`Task "${id}" has no promptFile`);
  return { id, promptFile };
}

function taskFromYaml(raw, prompt) {
  const task = { prompt: String(prompt || ''), type: normalizeTaskType(raw.type) };
  for (const key of GITOPS_TASK_FIELDS) {
    if (raw[key] !== undefined && raw[key] !== null) task[key] = raw[key];
  }
  task.id = String(raw.id).trim();
  task.title = String(raw.title).trim();
  task.schedule = String(raw.schedule).trim();
  task.scheduleText = raw.scheduleText !== undefined && raw.scheduleText !== null && String(raw.scheduleText).trim()
    ? String(raw.scheduleText).trim()
    : task.schedule;
  task.type = normalizeTaskType(raw.type);
  if (raw.tags !== undefined && raw.tags !== null) task.tags = validateTaskTags(raw.tags);
  return task;
}

/** Read and validate the `.dsh-cron` directory without touching the store. */
export function readGitopsFiles(rootDir) {
  const dir = gitopsDirPath(rootDir);
  const files = new Map();
  const manifest = readManifest(dir);
  if (!fs.existsSync(dir)) return { dir, files, manifest };
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.yaml'))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (entries.length > MAX_GITOPS_FILES) {
    throw new GitopsError(`Too many task YAML files in .dsh-cron (max ${MAX_GITOPS_FILES})`, 413);
  }
  const countedPaths = new Set();
  let totalBytes = 0;
  const accountBytes = (filePath, label) => {
    if (countedPaths.has(filePath)) return;
    countedPaths.add(filePath);
    totalBytes += fs.statSync(filePath).size;
    if (totalBytes > MAX_GITOPS_TOTAL_BYTES) {
      throw new GitopsError(`GitOps directory content exceeds ${MAX_GITOPS_TOTAL_BYTES} bytes (${label})`, 413);
    }
  };
  const promptCache = new Map();
  for (const entry of entries) {
    const slug = entry.name.slice(0, -'.yaml'.length);
    const yamlPath = safePathInside(dir, entry.name);
    accountBytes(yamlPath, entry.name);
    const yamlText = readTextFileBounded(yamlPath, `Task YAML "${entry.name}"`, 512 * 1024);
    const raw = parseGitopsYaml(yamlText);
    const secretFindings = detectRawSecrets(raw);
    if (secretFindings.length > 0) {
      throw new GitopsError(`Raw secret detected in "${entry.name}": ${secretFindings[0]}`);
    }
    const { id, promptFile } = validateYamlTaskShape(raw, slug);
    if (files.has(id)) throw new GitopsError(`Duplicate task id "${id}" in GitOps directory`);
    const promptPath = safePathInside(dir, promptFile);
    if (!fs.existsSync(promptPath) || !fs.statSync(promptPath).isFile()) {
      throw new GitopsError(`Prompt file missing for task "${id}": ${promptFile}`);
    }
    const realDir = fs.realpathSync(dir);
    const realPrompt = fs.realpathSync(promptPath);
    if (!realPrompt.startsWith(realDir + path.sep)) {
      throw new GitopsError(`Prompt file escapes the .dsh-cron directory: ${promptFile}`);
    }
    accountBytes(promptPath, promptFile);
    let prompt = promptCache.get(promptPath);
    if (prompt === undefined) {
      prompt = readTextFileBounded(promptPath, `Prompt file for task "${id}"`, 1024 * 1024);
      promptCache.set(promptPath, prompt);
    }
    if (detectStringSecret(prompt, '')) {
      throw new GitopsError(`Raw secret detected in prompt for task "${id}"`);
    }
    const task = taskFromYaml(raw, prompt);
    files.set(id, { task, slug, yamlPath, promptPath });
  }
  return { dir, files, manifest };
}

function prepareYamlMetadata(task, slug) {
  const config = pickTaskConfig(task);
  config.promptFile = `./${slug}.prompt.md`;
  return config;
}

/**
 * Export selected tasks into `<workspace>/.dsh-cron`. Selection: a tag when
 * given, otherwise tasks with `syncToRepo: true` (or all when includeAll).
 */
export function exportGitopsTasks({ tasks, rootDir, tag = '', includeAll = false }) {
  const taskList = Array.isArray(tasks) ? tasks : [];
  const selected = selectGitopsTasks(taskList, { tag, includeAll })
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const dir = gitopsDirPath(rootDir);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = readManifest(dir);
  const existingYamlSlugs = new Set(fs.readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => name.slice(0, -'.yaml'.length)));
  const manifestSlugs = new Map();
  for (const [id, item] of Object.entries(manifest.tasks)) {
    if (item && typeof item.slug === 'string') manifestSlugs.set(item.slug, id);
  }
  const fileContainsTaskId = (filePath, taskId) => {
    try {
      if (!fs.existsSync(filePath)) return false;
      const raw = parseGitopsYaml(readTextFileBounded(filePath, 'Existing task YAML', 512 * 1024));
      return String(raw.id || '').trim() === String(taskId);
    } catch {
      return false;
    }
  };
  const usedSlugs = new Set();
  const chooseSlug = (task) => {
    const previous = manifest.tasks[task.id];
    if (previous && typeof previous.slug === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(previous.slug) && !usedSlugs.has(previous.slug)) {
      const owner = manifestSlugs.get(previous.slug);
      const existingPath = safePathInside(dir, `${previous.slug}.yaml`);
      const free = (!existingYamlSlugs.has(previous.slug) || fileContainsTaskId(existingPath, task.id))
        && (!owner || owner === task.id);
      if (free) {
        usedSlugs.add(previous.slug);
        return previous.slug;
      }
    }
    const base = slugifyTask(task);
    let candidate = base;
    let n = 2;
    while (usedSlugs.has(candidate) || existingYamlSlugs.has(candidate) || manifestSlugs.has(candidate)) {
      candidate = `${base}-${n}`;
      n += 1;
    }
    usedSlugs.add(candidate);
    return candidate;
  };
  const exported = [];
  for (const task of selected) {
    const findings = detectRawSecrets(task);
    if (detectStringSecret(String(task.prompt || ''), '')) findings.push('prompt');
    if (findings.length > 0) {
      throw new GitopsError(`Refusing to export task "${task.id}": raw secret detected in ${findings[0]}`);
    }
    const slug = chooseSlug(task);
    const prompt = String(task.prompt || '');
    const meta = prepareYamlMetadata(task, slug);
    const yaml = serializeGitopsYaml(meta);
    const yamlPath = safePathInside(dir, `${slug}.yaml`);
    const promptPath = safePathInside(dir, `${slug}.prompt.md`);
    writeAtomic(yamlPath, yaml);
    writeAtomic(promptPath, prompt);
    const previous = manifest.tasks[task.id];
    if (previous && previous.slug && previous.slug !== slug) {
      try {
        const oldYaml = safePathInside(dir, `${previous.slug}.yaml`);
        if (fileContainsTaskId(oldYaml, task.id)) {
          fs.unlinkSync(oldYaml);
          const oldPrompt = safePathInside(dir, `${previous.slug}.prompt.md`);
          if (fs.existsSync(oldPrompt)) fs.unlinkSync(oldPrompt);
        }
      } catch (err) {
        logger.debug?.('[dsh-cron] gitops stale file cleanup skipped:', err);
      }
    }
    const hash = hashTaskContent({ ...task, prompt });
    manifest.tasks[task.id] = { slug, lastSyncedHash: hash };
    exported.push({ id: task.id, title: task.title || task.id, slug });
  }
  const sortedManifest = { version: GITOPS_MANIFEST_VERSION, tasks: Object.create(null) };
  for (const id of Object.keys(manifest.tasks).sort()) {
    const item = manifest.tasks[id];
    sortedManifest.tasks[id] = { slug: item.slug, lastSyncedHash: item.lastSyncedHash };
  }
  writeManifest(dir, sortedManifest);
  return { ok: true, dir, count: exported.length, exported };
}

function exportCandidates(taskList, files, options) {
  const selected = selectGitopsTasks(taskList, options).slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return selected.map((task) => {
    const existing = files.get(task.id);
    const slug = existing ? existing.slug : slugifyTask(task);
    let status = 'new';
    if (existing) status = hashTaskContent(task) === hashTaskContent(existing.task) ? 'same' : 'changed';
    return { taskId: task.id, title: task.title || task.id, slug, status };
  });
}

/**
 * Dry-run comparison between the store and `.dsh-cron`.
 * Actions are from the Pull perspective: create / update / delete / conflict /
 * unchanged. `exportCandidates` previews the Store→Files direction.
 */
export function planGitopsSync({ tasks, rootDir, tag = '', includeAll = false, preloaded = null }) {
  const taskList = Array.isArray(tasks) ? tasks : [];
  const { dir, files, manifest } = preloaded && preloaded.files instanceof Map ? preloaded : readGitopsFiles(rootDir);
  const storeById = new Map(taskList.filter((task) => task && task.id).map((task) => [task.id, task]));
  const items = [];
  const counts = { create: 0, update: 0, delete: 0, conflict: 0, unchanged: 0 };
  const push = (item) => {
    items.push(item);
    counts[item.action] = (counts[item.action] || 0) + 1;
  };
  for (const [id, entry] of files) {
    const fileTask = entry.task;
    const stored = storeById.get(id);
    const fileHash = hashTaskContent(fileTask);
    const manifestHash = manifest.tasks[id] && manifest.tasks[id].lastSyncedHash ? String(manifest.tasks[id].lastSyncedHash) : null;
    const codeExecuting = isCodeExecutingTask(fileTask);
    if (!stored) {
      push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'create', codeExecuting });
      continue;
    }
    const storeHash = hashTaskContent(stored);
    if (fileHash === storeHash) {
      push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'unchanged', codeExecuting });
      continue;
    }
    if (stored.managedBy === 'config') {
      push({ taskId: id, slug: entry.slug, title: stored.title || id, action: 'conflict', reason: 'task is declared in profile config', codeExecuting });
      continue;
    }
    if (manifestHash) {
      const fileChanged = fileHash !== manifestHash;
      const storeChanged = storeHash !== manifestHash;
      if (fileChanged && storeChanged) {
        push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'conflict', reason: 'both UI and file changed since last sync', codeExecuting });
      } else if (fileChanged) {
        push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'update', codeExecuting });
      } else if (storeChanged) {
        push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'conflict', reason: 'UI changed since last sync; file is unchanged', codeExecuting });
      } else {
        push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'unchanged', codeExecuting });
      }
    } else {
      push({ taskId: id, slug: entry.slug, title: fileTask.title, action: 'conflict', reason: 'no lastSyncedHash for existing task', codeExecuting });
    }
  }
  for (const [id, stored] of storeById) {
    if (files.has(id)) continue;
    const manifestEntry = manifest.tasks[id];
    if (!manifestEntry) continue;
    push({ taskId: id, slug: manifestEntry.slug || slugifyTask(stored), title: stored.title || id, action: 'delete', codeExecuting: isCodeExecutingTask(stored) });
  }
  return {
    ok: true,
    dir,
    counts,
    items,
    conflicts: items.filter((item) => item.action === 'conflict'),
    exportCandidates: exportCandidates(taskList, files, { tag, includeAll }),
  };
}

function mergedUpdatedTask(current, fileTask) {
  const next = { ...current, ...pickTaskConfig(fileTask), prompt: String(fileTask.prompt || ''), id: current.id };
  if (fileTask.status === undefined) next.status = current.status || 'active';
  next.updatedAt = Date.now();
  return next;
}

/**
 * Apply Pull (Files → Store). Conflicts require explicit resolution:
 * `resolveConflicts[taskId]` = 'file' (take file) or 'ui' (keep store and
 * rewrite the file pair). `deleteMissing` defaults to false.
 */
export async function importGitopsTasks({
  store,
  scheduler,
  rootDir,
  tag = '',
  includeAll = false,
  deleteMissing = false,
  resolveConflicts = {},
  preloaded = null,
  precomputedPlan = null,
}) {
  const tasks = typeof store.list === 'function' ? store.list({ status: 'all' }) : [];
  const loaded = preloaded && preloaded.files instanceof Map ? preloaded : readGitopsFiles(rootDir);
  const { dir, files, manifest } = loaded;
  const plan = precomputedPlan || planGitopsSync({ tasks, rootDir, tag, includeAll, preloaded: loaded });
  const resolutions = resolveConflicts && typeof resolveConflicts === 'object' ? resolveConflicts : {};
  const resolutionFor = (taskId) => (Object.prototype.hasOwnProperty.call(resolutions, taskId) ? resolutions[taskId] : undefined);
  const unresolved = plan.conflicts.filter((item) => !['ui', 'file'].includes(resolutionFor(item.taskId)));
  if (unresolved.length > 0) {
    return {
      ok: false,
      error: `Unresolved GitOps conflict(s): ${unresolved.map((item) => item.taskId).join(', ')}`,
      conflicts: plan.conflicts,
      plan,
    };
  }

  const skipped = [];
  const toExportUi = [];
  const writeManifestUpdates = {};
  const ops = [];

  for (const item of plan.items) {
    const entry = files.get(item.taskId);
    const stored = store.get(item.taskId);
    if (item.action === 'unchanged') continue;
    if (item.action === 'create') {
      const record = { ...pickTaskConfig(entry.task), prompt: String(entry.task.prompt || ''), id: item.taskId };
      if (!record.status) record.status = 'active';
      record.createdAt = Date.now();
      record.updatedAt = Date.now();
      ops.push({ type: 'create', id: item.taskId, record });
      writeManifestUpdates[item.taskId] = { slug: entry.slug, lastSyncedHash: hashTaskContent(entry.task) };
      continue;
    }
    if (item.action === 'update') {
      ops.push({ type: 'update', id: item.taskId, record: mergedUpdatedTask(stored, entry.task) });
      writeManifestUpdates[item.taskId] = { slug: entry.slug, lastSyncedHash: hashTaskContent(entry.task) };
      continue;
    }
    if (item.action === 'conflict') {
      if (stored && stored.managedBy === 'config') {
        skipped.push({ taskId: item.taskId, reason: 'config-owned' });
        continue;
      }
      const choice = resolutionFor(item.taskId);
      if (choice === 'file') {
        ops.push({ type: 'update', id: item.taskId, record: mergedUpdatedTask(stored, entry.task) });
        writeManifestUpdates[item.taskId] = { slug: entry.slug, lastSyncedHash: hashTaskContent(entry.task) };
      } else if (choice === 'ui') {
        const uiTask = { ...stored, slug: entry.slug };
        toExportUi.push(uiTask);
        writeManifestUpdates[item.taskId] = { slug: entry.slug, lastSyncedHash: hashTaskContent(stored) };
      }
      continue;
    }
    if (item.action === 'delete') {
      if (!deleteMissing) {
        skipped.push({ taskId: item.taskId, reason: 'deleteMissing=false' });
        continue;
      }
      if (stored && stored.managedBy === 'config') {
        skipped.push({ taskId: item.taskId, reason: 'config-owned' });
        continue;
      }
      ops.push({ type: 'delete', id: item.taskId });
      writeManifestUpdates[item.taskId] = null;
    }
  }

  // Validate every record, keep-UI file pair and the resulting DAG before any
  // store mutation so a bad file cannot leave a half-applied import behind.
  for (const op of ops) {
    if (op.type === 'delete') continue;
    try {
      op.valid = validateTaskRecord(op.record);
    } catch (err) {
      throw new GitopsError(`Task "${op.id}" validation failed: ${err.message}`, 400);
    }
  }
  for (const uiTask of toExportUi) {
    const findings = detectRawSecrets(uiTask);
    if (detectStringSecret(String(uiTask.prompt || ''), '')) findings.push('prompt');
    if (findings.length > 0) {
      throw new GitopsError(`Refusing to export task "${uiTask.id}": raw secret detected in ${findings[0]}`, 400);
    }
  }
  const projected = new Map(tasks.filter((task) => task && task.id).map((task) => [task.id, task]));
  const deletedIds = new Set();
  const touchedProjectedIds = new Set();
  for (const op of ops) {
    if (op.type === 'delete') {
      projected.delete(op.id);
      deletedIds.add(op.id);
    } else {
      projected.set(op.id, op.valid);
      touchedProjectedIds.add(op.id);
    }
  }
  for (const task of projected.values()) {
    if (!task || !task.id) continue;
    const targets = new Set([
      ...getTaskOutgoingTargets(task),
      ...sanitizeDependsOn(task.dependsOn),
    ]);
    for (const target of targets) {
      if (!target || projected.has(target)) continue;
      if (touchedProjectedIds.has(task.id) || deletedIds.has(target)) {
        throw new GitopsError(`Task "${task.id}" references missing target task "${target}"`, 400);
      }
    }
  }
  const dagCheck = validateDAG(projected);
  if (!dagCheck.ok) throw new GitopsError(`Import would create an invalid DAG: ${dagCheck.error}`, 400);

  const nextManifest = { version: GITOPS_MANIFEST_VERSION, tasks: Object.create(null) };
  for (const id of Object.keys(manifest.tasks).sort()) {
    nextManifest.tasks[id] = { ...manifest.tasks[id] };
  }
  for (const [id, value] of Object.entries(writeManifestUpdates)) {
    if (value === null) delete nextManifest.tasks[id];
    else nextManifest.tasks[id] = value;
  }
  if (JSON.stringify(nextManifest, null, 2).length > 500 * 1024) {
    throw new GitopsError('GitOps manifest is too large', 413);
  }

  const created = [];
  const updated = [];
  const deleted = [];
  const touched = [];
  const snapshots = new Map();
  const snapshotBefore = (id) => {
    if (snapshots.has(id)) return;
    const task = store.get(id);
    let history;
    if (store.history && typeof store.history.get === 'function') {
      const runs = store.history.get(id);
      history = Array.isArray(runs) ? [...runs] : [];
    }
    let state;
    if (typeof store.getTaskState === 'function') state = store.getTaskState(id);
    snapshots.set(id, { task: task ? { ...task } : null, history, state });
  };
  const rollback = async () => {
    for (const id of [...touched].reverse()) {
      const snap = snapshots.get(id);
      if (!snap) continue;
      try {
        if (snap.task) store.set({ ...snap.task });
        else if (typeof store.delete === 'function') store.delete(id);
        if (snap.history !== undefined && store.history && typeof store.history.set === 'function') {
          if (snap.history.length > 0) store.history.set(id, [...snap.history]);
          else store.history.delete(id);
        }
        if (snap.state && Object.keys(snap.state).length > 0 && typeof store.setTaskState === 'function') {
          store.setTaskState(id, snap.state);
        } else if (typeof store.clearTaskState === 'function') {
          store.clearTaskState(id);
        }
      } catch (rollbackErr) {
        logger.warn(`[dsh-cron] GitOps rollback failed for task "${id}":`, rollbackErr?.message || rollbackErr);
      }
    }
    if (typeof store.flushAsync === 'function') {
      try { await store.flushAsync(); } catch (flushErr) { logger.warn('[dsh-cron] GitOps rollback flush failed:', flushErr?.message || flushErr); }
    }
    for (const id of touched) {
      try {
        const saved = store.get(id);
        if (!saved) continue;
        if (saved.status === 'active' && typeof scheduler?.scheduleTask === 'function') scheduler.scheduleTask(saved);
        else if (typeof scheduler?.pauseTask === 'function') scheduler.pauseTask(id);
      } catch (rescheduleErr) {
        logger.warn(`[dsh-cron] GitOps rollback reschedule failed for task "${id}":`, rescheduleErr?.message || rescheduleErr);
      }
    }
  };

  try {
    for (const op of ops) {
      snapshotBefore(op.id);
      if (op.type === 'delete') {
        if (scheduler && typeof scheduler.pauseTask === 'function') {
          try {
            scheduler.pauseTask(op.id);
          } catch (pauseErr) {
            logger.debug?.(`[dsh-cron] GitOps pause before delete skipped for "${op.id}":`, pauseErr?.message || pauseErr);
          }
        }
        if (typeof store.delete === 'function') store.delete(op.id);
        touched.push(op.id);
        deleted.push(op.id);
      } else {
        store.set(op.valid);
        touched.push(op.id);
        if (op.type === 'create') created.push(op.id);
        else updated.push(op.id);
      }
    }
    // Keep-UI resolutions write the store side back to the file pair explicitly.
    for (const task of toExportUi) {
      const slug = task.slug || slugifyTask(task);
      const meta = prepareYamlMetadata(task, slug);
      writeAtomic(safePathInside(dir, `${slug}.yaml`), serializeGitopsYaml(meta));
      writeAtomic(safePathInside(dir, `${slug}.prompt.md`), String(task.prompt || ''));
    }
    if (typeof store.flushAsync === 'function') await store.flushAsync();
    writeManifest(dir, nextManifest);
  } catch (err) {
    await rollback();
    throw err;
  }

  for (const id of [...created, ...updated]) {
    try {
      const saved = store.get(id);
      if (!saved) continue;
      if (saved.status === 'active' && typeof scheduler?.scheduleTask === 'function') scheduler.scheduleTask(saved);
      else if (typeof scheduler?.pauseTask === 'function') scheduler.pauseTask(id);
    } catch (rescheduleErr) {
      logger.warn(`[dsh-cron] GitOps reschedule failed for task "${id}":`, rescheduleErr?.message || rescheduleErr);
    }
  }
  return {
    ok: true,
    created: created.length,
    updated: updated.length,
    deleted: deleted.length,
    skipped,
    conflictsResolved: plan.conflicts.length,
    createdIds: created,
    updatedIds: updated,
    deletedIds: deleted,
    plan,
  };
}
