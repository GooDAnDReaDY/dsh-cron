import { logStreamer } from '../log-streamer.js';
import { logger } from '../logger.js';
import { bestEffort } from '../best-effort.js';
import { spawn } from 'node:child_process';
import { resolveSystemShell } from '../shell-command.js';
import {
  buildInvocation,
  fetchGuarded,
} from './runtimes.js';

/**
 * Helper to detect context window overflow errors in persistent sessions (#145).
 */
export function isContextOverflowError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('context length') ||
         msg.includes('context window') ||
         msg.includes('maximum context') ||
         msg.includes('too many tokens') ||
         msg.includes('prompt too long') ||
         msg.includes('token limit') ||
         msg.includes('context_length_exceeded') ||
         msg.includes('string_above_max_length');
}

/**
 * Cross-platform process tree killer (#145).
 * On Windows, calls `taskkill /pid <pid> /T /F` to terminate the entire process hierarchy.
 */
export function terminateProcessTree(child, sig = 'SIGTERM', { isPosix = process.platform !== 'win32', execFn } = {}) {
  if (!child || child.killed) return;
  bestEffort('terminate-process-tree', () => {
    if (isPosix && child.pid) {
      bestEffort('kill-posix-pid', () => process.kill(-child.pid, sig));
    } else if (child.pid) {
      if (execFn) {
        bestEffort('exec-taskkill', () => execFn(`taskkill /pid ${child.pid} /T /F`));
        bestEffort('child-kill', () => child.kill(sig));
      } else {
        // Spawning taskkill with an argv array avoids cmd.exe quoting rules.
        // Do NOT call child.kill() here: terminating cmd.exe first detaches the
        // grandchildren, and taskkill can no longer find the process tree (#452).
        bestEffort('spawn-taskkill', () => {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('error', (err) => {
            logger.warn('[dsh-cron] taskkill failed, falling back to child.kill:', err.message);
            bestEffort('child-kill-fallback', () => child.kill(sig));
          });
        });
      }
    }
  });
}

/**
 * Helper to test if an error code or status is transient and eligible for retry (#134).
 */
export function isTransientError(errOrStatus) {
  if (typeof errOrStatus === 'number') {
    return errOrStatus === 429 || errOrStatus === 502 || errOrStatus === 503 || errOrStatus === 504;
  }
  const str = String(errOrStatus?.message || errOrStatus || '').toLowerCase();
  return str.includes('429') || str.includes('too many requests') ||
         str.includes('502') || str.includes('bad gateway') ||
         str.includes('503') || str.includes('service unavailable') ||
         str.includes('504') || str.includes('gateway timeout') ||
         str.includes('econnreset') || str.includes('etimedout');
}

/** HTTP trigger runtime (#7) with transient retry (#134). */
export async function runHttp(task, request, signal, execOptions = {}) {
  const streamRunId = execOptions.runId || `run_${Date.now()}`;
  logStreamer.startStream(task.id, streamRunId);
  logStreamer.appendLog(task.id, `> ${request.method} ${request.url}
`, 'stdout', streamRunId);
  let attempts = 0;
  const maxAttempts = 3;
  while (attempts < maxAttempts) {
    attempts++;
    try {
      const headers = { ...(request.headers || {}) };
      if (execOptions.runId) {
        const hasHeader = (name) => Object.keys(headers).some((key) => key.toLowerCase() === name);
        if (!hasHeader('x-dsh-cron-run-id')) headers['X-DSH-Cron-Run-Id'] = String(execOptions.runId);
        if (!hasHeader('x-dsh-cron-task-id') && task.id) headers['X-DSH-Cron-Task-Id'] = String(task.id);
      }
      const res = await fetchGuarded(request.url, {
        method: request.method,
        headers,
        body: request.body,
        signal,
      });
      const text = await res.text().catch(() => '');
      const summary = `${request.method} ${request.url} -> ${res.status} ${res.statusText || ''}`.trim();
      if (!res.ok) {
        const err = new Error(`${summary}\n${String(text).slice(0, 500)}`);
        if (isTransientError(res.status) && attempts < maxAttempts && !signal?.aborted) {
          logger.warn(`[dsh-cron] HTTP request returned ${res.status}, retrying attempt ${attempts + 1}/${maxAttempts}...`);
          await new Promise((r) => setTimeout(r, attempts * 1000));
          continue;
        }
        throw err;
      }
      return {
        output: `${summary}\n${String(text).trim().slice(0, 4000)}`.trim(),
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
        costUsd: 0,
      };
    } catch (err) {
      if (isTransientError(err) && attempts < maxAttempts && !signal?.aborted) {
        logger.warn(`[dsh-cron] HTTP request failed (${err.message}), retrying attempt ${attempts + 1}/${maxAttempts}...`);
        await new Promise((r) => setTimeout(r, attempts * 1000));
        continue;
      }
      throw err;
    }
  }
}

/**
 * #9 reuse-first path: when the task names a dsh-remote-workspace profile,
 * execute through that plugin's `remoteSsh` service so host settings and
 * credentials stay owned by it (we only reference the profile id).
 * Returns null when the service or the profile is unavailable so the caller
 * can fall back to a direct ssh invocation.
 */
export async function runViaRemoteWorkspace(task, signal, ctx) {
  if (!task.sshProfileId || !ctx || typeof ctx.get !== 'function') return null;
  let svc = null;
  svc = bestEffort('get-remoteSsh', () => ctx.get('remoteSsh'));
  if (!svc || typeof svc.exec !== 'function') return null;

  let profile = null;
  profile = bestEffort('get-remoteSsh-profile', () => {
    const remoteProfilesSvc = ctx.get('remoteProfiles');
    if (remoteProfilesSvc && typeof remoteProfilesSvc.list === 'function') {
      const list = remoteProfilesSvc.list();
      if (Array.isArray(list)) {
        const found = list.find((p) => p && p.id === task.sshProfileId);
        if (found) return found;
      }
    }
    const settings = ctx.get('settings');
    if (settings) {
      if (typeof settings.describe === 'function') {
        const desc = settings.describe();
        const entry = Array.isArray(desc) ? desc.find((r) => r && r.ns === 'dsh-remote-workspace') : null;
        const snap = entry ? entry.value : null;
        const profiles = snap && Array.isArray(snap.profiles) ? snap.profiles : [];
        const found = profiles.find((p) => p && p.id === task.sshProfileId);
        if (found) return found;
      }
      if (typeof settings.get === 'function') {
        const snap = settings.get('dsh-remote-workspace');
        const profiles = snap && Array.isArray(snap.profiles) ? snap.profiles : [];
        return profiles.find((p) => p && p.id === task.sshProfileId) || null;
      }
    }
    return null;
  });
  if (!profile) {
    throw new Error(`remote-workspace profile "${task.sshProfileId}" was not found — check dsh-remote-workspace settings, or use sshTarget instead`);
  }
  const res = await svc.exec(profile, String(task.prompt || 'true'), task.cwd || profile.remoteWorkspace || undefined);
  const output = [res && res.stdout, res && res.stderr].filter((x) => x && String(x).trim()).join('\n').trim();
  const code = res && typeof res.code === 'number' ? res.code : 0;
  if (code !== 0) {
    throw new Error(`Remote command exited with code ${code}\n${output}`.slice(0, 4000));
  }
  return {
    output: output || 'Remote command completed with code 0',
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
    costUsd: 0,
  };
}

/** Non-LLM runtimes: shell, Node.js, Python, HTTP, SSH, Docker (#4 #5 #7 #8 #9). */
export async function runExternal(task, runtime, signal, execOptions = {}, { ctx = null, resolveCwdFn = null } = {}) {
  if (runtime === 'ssh' && task.sshProfileId) {
    const viaService = await runViaRemoteWorkspace(task, signal, ctx);
    if (viaService) return viaService;
    if (!task.sshTarget) {
      throw new Error('SSH task needs either a working dsh-remote-workspace profile (sshProfileId) or an sshTarget');
    }
  }
  const cwd = resolveCwdFn ? resolveCwdFn(task) : (task.cwd || process.cwd());
  // Durable-run identity also reaches runtimes whose env is built at
  // invocation time (docker -e args): merge it into the task env copy.
  const runIdentity = execOptions?.runId
    ? { DSH_CRON_RUN_ID: String(execOptions.runId), DSH_CRON_TASK_ID: String(task.id || '') }
    : null;
  const invocationTask = runIdentity
    ? { ...task, env: { ...(task.env && typeof task.env === 'object' ? task.env : {}), ...runIdentity } }
    : task;
  const invocation = buildInvocation({ ...invocationTask, type: runtime }, cwd);
  if (invocation.http) return runHttp(task, invocation.http, signal, execOptions);

  const { spawn } = await import('node:child_process');
  return new Promise((resolve, reject) => {
    let child = null;
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let truncated = false;
    // Issue #393: maxLogBytesPerRun cap (default 5MB)
    const maxLogBytes = Number(task.maxLogBytesPerRun) > 0 ? Number(task.maxLogBytesPerRun) : 5 * 1024 * 1024;
    const isPosix = process.platform !== 'win32';

    // Issue #393: Execution timeout guardrail (default 15 minutes = 900,000ms, or task.executionTimeoutMs / timeoutSeconds)
    const rawTimeoutMs = Number(task.executionTimeoutMs) > 0
      ? Number(task.executionTimeoutMs)
      : (Number(task.timeoutSeconds) > 0 ? Number(task.timeoutSeconds) * 1000 : 15 * 60 * 1000);
    const effectiveTimeoutMs = Math.min(rawTimeoutMs, 2147483647);

    let timeoutTimer = null;
    let forceKillTimer = null;

    const killProcessTree = (sig = 'SIGTERM') => {
      terminateProcessTree(child, sig, { isPosix });
    };

    const cleanupTimers = () => {
      if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
      if (forceKillTimer) { clearTimeout(forceKillTimer); forceKillTimer = null; }
    };

    if (effectiveTimeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        logger.warn(`[dsh-cron] task "${task.title || task.id}" timed out after ${effectiveTimeoutMs}ms, sending SIGTERM`);
        killProcessTree('SIGTERM');
        forceKillTimer = setTimeout(() => {
          if (!settled) {
            logger.warn(`[dsh-cron] task "${task.title || task.id}" force killing with SIGKILL`);
            killProcessTree('SIGKILL');
          }
        }, 3000);
        if (typeof forceKillTimer.unref === 'function') forceKillTimer.unref();
      }, effectiveTimeoutMs);
      if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();
    }

    const abortHandler = () => {
      cleanupTimers();
      killProcessTree('SIGTERM');
      setTimeout(() => killProcessTree('SIGKILL'), 300);
    };

    if (signal) {
      if (signal.aborted) {
        cleanupTimers();
        return reject(signal.reason || new Error('Command aborted'));
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    const runEnv = { ...invocation.env };
    if (execOptions?.prevOutput !== undefined) {
      runEnv.DSH_PREV_OUTPUT = String(execOptions.prevOutput);
    }
    // Durable-run identity: scripts can correlate retries, write idempotent
    // side effects and log against one run (growth pack).
    if (execOptions?.runId) {
      runEnv.DSH_CRON_RUN_ID = String(execOptions.runId);
      runEnv.DSH_CRON_TASK_ID = String(task.id || '');
    }
    const streamRunId = execOptions?.runId || `run_${Date.now()}`;
    logStreamer.startStream(task.id, streamRunId);
    const options = {
      cwd,
      env: runEnv,
      detached: isPosix,
      stdio: ['ignore', 'pipe', 'pipe'],
    };

    if (invocation.file) {
      child = spawn(invocation.file, invocation.args || [], options);
    } else {
      let command = invocation.shellCommand;
      if (isPosix && Number(task.maxMemoryMb) > 0) {
        command = `ulimit -v ${Number(task.maxMemoryMb) * 1024} 2>/dev/null || true; ${command}`;
      }
      const shellPath = resolveSystemShell();
      const shellArgs = isPosix ? ['-c', command] : ['/d', '/s', '/c', command];
      // The command is already a fully formed shell line. Letting Node quote it
      // again corrupts embedded double quotes on Windows (cmd sees the escaped
      // quote as a literal and cuts the argument), so pass argv verbatim there.
      child = spawn(shellPath, shellArgs, {
        ...options,
        windowsHide: true,
        windowsVerbatimArguments: !isPosix,
      });
    }

    child.stdout.on('data', (chunk) => {
      const remaining = maxLogBytes - (stdout.length + stderr.length);
      const text = chunk.toString('utf-8');
      if (remaining > 0) {
        if (text.length <= remaining) {
          stdout += text;
          if (!truncated) logStreamer.appendLog(task.id, text, 'stdout', streamRunId);
        } else {
          stdout += text.slice(0, remaining);
          if (!truncated) {
            truncated = true;
            const note = `\n[TRUNCATED: log output exceeded maxLogBytesPerRun (${Math.round(maxLogBytes / 1024 / 1024)}MB)]`;
            stdout += note;
            logStreamer.appendLog(task.id, text.slice(0, remaining) + note, 'stdout', streamRunId);
          }
        }
      } else if (!truncated) {
        truncated = true;
        const note = `\n[TRUNCATED: log output exceeded maxLogBytesPerRun (${Math.round(maxLogBytes / 1024 / 1024)}MB)]`;
        stdout += note;
        logStreamer.appendLog(task.id, note, 'stdout', streamRunId);
      }
    });

    child.stderr.on('data', (chunk) => {
      const remaining = maxLogBytes - (stdout.length + stderr.length);
      const text = chunk.toString('utf-8');
      if (remaining > 0) {
        if (text.length <= remaining) {
          stderr += text;
          if (!truncated) logStreamer.appendLog(task.id, text, 'stderr', streamRunId);
        } else {
          stderr += text.slice(0, remaining);
          if (!truncated) {
            truncated = true;
            const note = `\n[TRUNCATED: log output exceeded maxLogBytesPerRun (${Math.round(maxLogBytes / 1024 / 1024)}MB)]`;
            stderr += note;
            logStreamer.appendLog(task.id, text.slice(0, remaining) + note, 'stderr', streamRunId);
          }
        }
      } else if (!truncated) {
        truncated = true;
        const note = `\n[TRUNCATED: log output exceeded maxLogBytesPerRun (${Math.round(maxLogBytes / 1024 / 1024)}MB)]`;
        stderr += note;
        logStreamer.appendLog(task.id, note, 'stderr', streamRunId);
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (signal) signal.removeEventListener('abort', abortHandler);
      logStreamer.completeStream(task.id, { status: 'error', error: err.message, exitCode: 1 }, streamRunId);
      reject(err);
    });

    child.on('close', (code, sig) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      if (signal) signal.removeEventListener('abort', abortHandler);

      if (timedOut) {
        logStreamer.completeStream(task.id, { status: 'timeout', error: `Execution timed out after ${effectiveTimeoutMs}ms`, exitCode: 124 }, streamRunId);
        return reject(new Error(`Execution timed out after ${effectiveTimeoutMs}ms (SIGTERM/SIGKILL sent)`));
      }

      if (signal && signal.aborted) {
        return reject(signal.reason || new Error('Command aborted'));
      }

      if (code !== 0 && code !== null) {
        const detail = String(stderr || '').trim();
        const msg = `${runtime} task exited with code ${code}`;
        return reject(new Error(detail ? `${msg}\n${detail}` : msg));
      }

      const out = (stdout || stderr || '').trim();
      resolve({
        output: out || `${runtime} task completed with code 0`,
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
        costUsd: 0,
      });
    });
  });
}

