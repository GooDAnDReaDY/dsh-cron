/**
 * Bounded execution of a user-configured shell command line.
 *
 * Preflight and self-healing commands are intentionally shell lines, so we run
 * them via an explicit `sh -c` / `cmd /c` argv array instead of `exec()`'s
 * implicit shell. The shell binary is resolved from fixed candidates, never
 * from environment variables, and output is capped so a noisy command cannot
 * exhaust memory.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { logger } from './logger.js';

const DEFAULT_MAX_CHARS = 64 * 1024;

/** Resolve the system shell from fixed candidates (never $SHELL / %ComSpec%). */
export function resolveSystemShell() {
  if (process.platform === 'win32') return 'cmd.exe';
  for (const candidate of ['/bin/bash', '/bin/sh']) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch (probeErr) {
      // candidate probe is best-effort; fall through to the next one
      logger.debug?.('[dsh-cron] shell candidate probe skipped:', probeErr);
    }
  }
  return '/bin/sh';
}

/**
 * Run a shell command line and resolve (never reject) with its result.
 * @param {string} command
 * @param {{ timeoutMs?: number, maxChars?: number }} [options]
 * @returns {Promise<{ ok: boolean, code: number|null, signal: string|null, stdout: string, stderr: string, output: string, error: Error|null, timedOut: boolean }>}
 */
export function runShellCommand(command, { timeoutMs = 30000, maxChars = DEFAULT_MAX_CHARS } = {}) {
  const text = String(command ?? '');
  return new Promise((resolve) => {
    const base = { ok: false, code: null, signal: null, stdout: '', stderr: '', output: '', error: null, timedOut: false };
    if (!text.trim()) {
      resolve({ ...base, error: new Error('Empty command') });
      return;
    }
    const isWin = process.platform === 'win32';
    const args = isWin ? ['/d', '/s', '/c', text] : ['-c', text];
    let child;
    try {
      child = spawn(resolveSystemShell(), args, {
        windowsHide: true,
        windowsVerbatimArguments: isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ ...base, error });
      return;
    }

    const limit = Math.max(256, Number(maxChars) || DEFAULT_MAX_CHARS);
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer = null;
    let forceKillTimer = null;
    let forceSettleTimer = null;

    const trim = (value) => (value.length > limit ? value.slice(-limit) : value);
    const clearTimers = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (forceKillTimer) { clearTimeout(forceKillTimer); forceKillTimer = null; }
      if (forceSettleTimer) { clearTimeout(forceSettleTimer); forceSettleTimer = null; }
    };
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      const output = (stdout + (stderr ? '\n' + stderr : '')).trim();
      resolve({
        ...base,
        ok: !error && code === 0,
        code: typeof code === 'number' ? code : null,
        signal: signal || null,
        stdout,
        stderr,
        output,
        error: error || null,
        timedOut,
      });
    };

    if (Number(timeoutMs) > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        try { child.kill('SIGTERM'); } catch (killErr) { logger.debug?.('[dsh-cron] SIGTERM skipped:', killErr); }
        forceKillTimer = setTimeout(() => {
          if (settled) return;
          try { child.kill('SIGKILL'); } catch (killErr) { logger.debug?.('[dsh-cron] SIGKILL skipped:', killErr); }
        }, 1000);
        forceSettleTimer = setTimeout(() => {
          finish(null, 'SIGKILL', new Error('Command timed out'));
        }, 2500);
        if (typeof forceKillTimer.unref === 'function') forceKillTimer.unref();
        if (typeof forceSettleTimer.unref === 'function') forceSettleTimer.unref();
      }, Number(timeoutMs));
      if (typeof timer.unref === 'function') timer.unref();
    }

    child.stdout.on('data', (chunk) => { stdout = trim(stdout + chunk.toString('utf8')); });
    child.stderr.on('data', (chunk) => { stderr = trim(stderr + chunk.toString('utf8')); });
    child.once('error', (error) => finish(null, null, error));
    child.once('close', (code, signal) => finish(code, signal));
  });
}
