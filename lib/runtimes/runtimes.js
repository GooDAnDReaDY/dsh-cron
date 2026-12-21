import { bestEffort } from '../best-effort.js';
/**
 * Runtime invocation builders for non-LLM task types (#4, #5, #7, #8, #9, #38).
 *
 * Every builder is a pure function returning the process invocation
 * ({ file, args, env }) or the HTTP request description, so the whole matrix
 * is unit-testable without spawning anything.
 */

import fs from 'node:fs';
import path from 'node:path';

export const EXTERNAL_RUNTIMES = ['script', 'node', 'python', 'http', 'ssh', 'docker'];
const AGENT_RUNTIMES = ['llm', 'skill', 'workflow', 'swarm'];
export const TASK_TYPES = [...AGENT_RUNTIMES, ...EXTERNAL_RUNTIMES, 'digest'];

/** Task types that run through an agent session and accept reasoningEffort. */
export const REASONING_EFFORT_TASK_TYPES = ['llm', 'skill', 'workflow'];

/** Types that execute code and therefore need the HTTP confirm header. */
export const CODE_EXECUTING_TYPES = ['script', 'node', 'python', 'ssh', 'docker'];

export function normalizeTaskType(type) {
  return TASK_TYPES.includes(type) ? type : 'llm';
}

/**
 * Normalise a per-task reasoning effort. Empty means "model default";
 * non-agent task types do not carry the field.
 */
export function normalizeReasoningEffort(taskType, value) {
  if (!REASONING_EFFORT_TASK_TYPES.includes(normalizeTaskType(taskType))) return '';
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/**
 * Split a leading script path from trailing CLI arguments.
 * Quoted segments are preserved as single arguments.
 */
export function splitCommandLine(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { path: '', args: [] };
  const tokens = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) || [];
  const clean = tokens.map((t) => t.replace(/^["']|["']$/g, ''));
  return { path: clean[0] || '', args: clean.slice(1) };
}

function looksLikeScriptFile(token, extensions) {
  if (!token) return false;
  const ext = path.extname(token).toLowerCase();
  if (extensions.includes(ext)) return true;
  try {
    return fs.existsSync(token) && fs.statSync(token).isFile();
  } catch {
    return false;
  }
}

/** #5: resolve a Node.js invocation (inline code or a .js/.mjs/.cjs file). */
export function buildNodeInvocation(task, cwd) {
  const nodeExecutable = task.nodePath || process.execPath;
  const { path: filePath, args } = splitCommandLine(task.prompt);
  const flags = [];
  if (Number(task.maxMemoryMb) > 0) {
    flags.push(`--max-old-space-size=${Number(task.maxMemoryMb)}`);
  }
  if (looksLikeScriptFile(filePath, ['.js', '.mjs', '.cjs'])) {
    return { file: nodeExecutable, args: [...flags, filePath, ...args] };
  }
  const code = String(task.prompt || '');
  const isEsm = /\bimport\s|\bexport\s/.test(code);
  const nodeArgs = isEsm ? [...flags, '--input-type=module', '-e', code] : [...flags, '-e', code];
  return { file: nodeExecutable, args: nodeArgs };
}

/** Find the Python interpreter, preferring a task virtualenv, then the workspace one. */
function detectPython(task, cwd) {
  if (task.pythonPath) return task.pythonPath;
  const candidates = [];
  if (process.env.VIRTUAL_ENV) {
    candidates.push(path.join(process.env.VIRTUAL_ENV, 'bin', 'python'));
    candidates.push(path.join(process.env.VIRTUAL_ENV, 'Scripts', 'python.exe'));
  }
  const base = cwd || process.cwd();
  candidates.push(path.join(base, '.venv', 'bin', 'python'));
  candidates.push(path.join(base, '.venv', 'Scripts', 'python.exe'));
  candidates.push(path.join(base, 'venv', 'bin', 'python'));
  for (const candidate of candidates) {
    const exists = bestEffort('check-python-candidate', () => fs.existsSync(candidate));
    if (exists) return candidate;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

/** #4: resolve a Python invocation (inline code or a .py file). */
export function buildPythonInvocation(task, cwd) {
  const interpreter = detectPython(task, cwd);
  const { path: filePath, args } = splitCommandLine(task.prompt);
  if (looksLikeScriptFile(filePath, ['.py'])) {
    return { file: interpreter, args: [filePath, ...args] };
  }
  return { file: interpreter, args: ['-c', String(task.prompt || '')] };
}

/** #427: Validate hostnames against cloud provider metadata and link-local IP addresses. */
export function isCloudMetadataHost(hostname) {
  if (!hostname || typeof hostname !== 'string') return false;
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === '169.254.169.254' ||
    h.startsWith('169.254.') ||
    h === '100.100.100.200' ||
    h === 'fd00:ec2::254' ||
    h === 'metadata.google.internal' ||
    h === 'metadata.azure.com' ||
    h.endsWith('.internal.cloudapp.net')
  ) {
    return true;
  }
  return false;
}

/**
 * Fetch with manual redirect handling so every hop (including redirect targets)
 * is checked against the cloud-metadata SSRF guard (#427, #497).
 */
export async function fetchGuarded(url, options = {}, fetchFn = globalThis.fetch, maxRedirects = 5) {
  let current = new URL(String(url));
  let currentOptions = { ...options };
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const host = current.hostname.toLowerCase();
    if (isCloudMetadataHost(host)) {
      throw new Error(`Access to cloud metadata endpoint "${host}" is restricted`);
    }
    const res = await fetchFn(current.toString(), { ...currentOptions, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(res.status)) return res;
    const location = res.headers?.get?.('location');
    if (!location) return res;
    if (hop === maxRedirects) throw new Error('Too many redirects');
    const next = new URL(location, current);
    currentOptions = redirectOptionsForStatus(res.status, currentOptions);
    current = next;
  }
  throw new Error('Too many redirects');
}

function redirectOptionsForStatus(status, options) {
  const method = String(options.method || 'GET').toUpperCase();
  if (status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD')) {
    const headers = options.headers && typeof options.headers === 'object' && !(options.headers instanceof Headers)
      ? { ...options.headers }
      : options.headers;
    if (headers && typeof headers === 'object' && !(headers instanceof Headers)) {
      delete headers['content-type'];
      delete headers['Content-Type'];
      delete headers['content-length'];
      delete headers['Content-Length'];
    }
    const { body: _body, ...rest } = options;
    void _body;
    return { ...rest, method: 'GET', headers };
  }
  return options;
}

/** #7: build the HTTP trigger request description. */
export function buildHttpRequest(task) {
  const raw = String(task.httpUrl || task.prompt || '').trim();
  if (!raw) throw new Error('HTTP task requires a URL (httpUrl or prompt)');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid HTTP URL: ${raw}`);
  }
  const hostname = url.hostname.toLowerCase();
  if (isCloudMetadataHost(hostname)) {
    throw new Error(`Access to cloud metadata endpoint "${hostname}" is restricted`);
  }
  let headers = {};
  if (task.httpHeaders) {
    if (typeof task.httpHeaders === 'object') {
      headers = { ...task.httpHeaders };
    } else {
      try {
        headers = JSON.parse(String(task.httpHeaders));
      } catch {
        throw new Error('httpHeaders must be a JSON object');
      }
    }
  }
  const method = String(task.httpMethod || 'GET').toUpperCase();
  const body = task.httpBody !== undefined && task.httpBody !== '' ? String(task.httpBody) : undefined;
  return { url: url.toString(), method, headers, body };
}

/** #9: build a remote SSH invocation. */
export function buildSshInvocation(task) {
  const target = String(task.sshTarget || '').trim();
  if (!target) throw new Error('SSH task requires sshTarget (user@host)');
  const args = [];
  if (task.sshPort) args.push('-p', String(Number(task.sshPort)));
  if (task.sshKeyPath) args.push('-i', String(task.sshKeyPath));
  args.push(target, String(task.prompt || 'true'));
  return { file: 'ssh', args };
}

/** #8/#226: build Docker run invocation without leaking host process secrets into container. */
export function buildDockerInvocation(task, explicitEnv) {
  const image = String(task.dockerImage || '').trim();
  if (!image) throw new Error('Docker task requires dockerImage');
  const args = ['run', '--rm'];

  // Issue #226: isolate container environment. If explicitEnv is passed directly
  // (e.g. test or explicit invocation), use it; otherwise use task.env only.
  let envMap = explicitEnv;
  if (!envMap) {
    envMap = {};
    if (task && task.env && typeof task.env === 'object') {
      for (const [k, v] of Object.entries(task.env)) {
        if (v !== null && v !== undefined) envMap[k] = String(v);
      }
    }
  }

  for (const [key, value] of Object.entries(envMap)) {
    if (key === 'PATH' || key === 'HOME') continue; // container owns those
    if (value === null || value === undefined) continue;
    args.push('-e', `${key}=${value}`);
  }
  if (Number(task.maxMemoryMb) > 0) args.push(`--memory=${Number(task.maxMemoryMb)}m`);
  if (Number(task.cpus) > 0) args.push(`--cpus=${Number(task.cpus)}`);
  if (task.cwd) args.push('-v', `${task.cwd}:/workspace`, '-w', '/workspace');
  args.push(image, 'sh', '-lc', String(task.prompt || 'true'));
  return { file: 'docker', args, env: envMap };
}

/** #38: merge task env vars over the base environment. */
export function buildEnv(task, baseEnv) {
  const env = { ...(baseEnv || process.env) };
  if (task && task.env && typeof task.env === 'object') {
    for (const [key, value] of Object.entries(task.env)) {
      if (value === null || value === undefined) delete env[key];
      else env[key] = String(value);
    }
  }
  return env;
}

/**
 * Dispatch an external (non-LLM) runtime to its invocation.
 * Returns { file, args } plus an optional `http` descriptor for the fetch path.
 */
export function buildInvocation(task, cwd, baseEnv) {
  const type = normalizeTaskType(task.type);
  const env = buildEnv(task, baseEnv);
  switch (type) {
    case 'node':
      return { type, env, ...buildNodeInvocation(task, cwd) };
    case 'python':
      return { type, env, ...buildPythonInvocation(task, cwd) };
    case 'http':
      return { type, env, http: buildHttpRequest(task) };
    case 'ssh':
      return { type, env, ...buildSshInvocation(task) };
    case 'docker': {
      // Issue #226: do not pass full host process.env into docker run
      const dockerInvocation = buildDockerInvocation(task, task.env);
      return { type, env: dockerInvocation.env, file: dockerInvocation.file, args: dockerInvocation.args };
    }
    case 'script':
    default:
      return { type: 'script', env, file: null, args: null, shellCommand: String(task.prompt || '') };
  }
}
