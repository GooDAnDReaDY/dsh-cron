import { logger } from './logger.js';

export function noteSuppressed(label, error) {
  try {
    logger.debug?.(`[dsh-cron] ${label}: ${error?.message ?? error}`);
  } catch (logErr) {
    // Logging must not break guarded operations; retain the error for debugger inspection.
    void logErr;
  }
}

/**
 * Run a non-critical side effect; never throw.
 * Logs at debug when a logger is provided (matches dsh-key-rotation pattern).
 */
export function bestEffort(label, fn, logger) {
  const log = (err) => {
    try {
      logger?.debug?.(`dsh-cron: best-effort ${label}`, err);
    } catch (logErr) {
      // The logger itself must not throw; keep the failure as a debugger value.
      void logErr;
    }
  };
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.then(
        (value) => value,
        (err) => {
          log(err);
          return undefined;
        },
      );
    }
    return result;
  } catch (err) {
    log(err);
    return undefined;
  }
}
