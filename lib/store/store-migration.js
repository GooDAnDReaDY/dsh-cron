import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logger } from '../logger.js';

export const CURRENT_SCHEMA_VERSION = 2;

export function runStoreMigrations(data, fromVersion = 1, toVersion = CURRENT_SCHEMA_VERSION) {
  if (!data || typeof data !== 'object') return data;
  let current = { ...data };

  // Migration from version 1 to 2 (Issue #390 & #393)
  if (fromVersion < 2 && toVersion >= 2) {
    if (Array.isArray(current.tasks)) {
      current.tasks = current.tasks.map((task) => {
        if (!task || typeof task !== 'object') return task;
        return {
          ...task,
          maxMemoryMb: task.maxMemoryMb !== undefined ? Number(task.maxMemoryMb) : 0,
          executionTimeoutMs: task.executionTimeoutMs !== undefined
            ? Number(task.executionTimeoutMs)
            : (Number(task.timeoutSeconds) > 0 ? Number(task.timeoutSeconds) * 1000 : 900000),
          maxLogBytesPerRun: task.maxLogBytesPerRun !== undefined ? Number(task.maxLogBytesPerRun) : (5 * 1024 * 1024),
          cpus: task.cpus !== undefined ? Number(task.cpus) : 0,
          maxArchiveMonths: task.maxArchiveMonths !== undefined ? Number(task.maxArchiveMonths) : 6,
        };
      });
    }
    current.schemaVersion = 2;
  }

  return current;
}

export function getDefaultStorePath() {
  return path.join(resolveDefaultDataDir().dir, 'cron', 'tasks.json');
}

// GH #30: package-manager content stores are not durable homes for task data.
// A dependency reshuffle changes the store hash and orphans the directory,
// `pnpm store prune` may delete it outright — either way the task list silently
// disappears. Paths anchored to the process cwd are equally unstable. Both
// classes are rejected before a data directory is chosen.
const UNSAFE_DIR_SEGMENTS = new Set(['.pnpm-store', 'pnpm-store']);

export function isUnsafeDataPath(dirPath) {
  if (!dirPath) return false;
  const parts = String(dirPath).toLowerCase().split(/[\\/]+/).filter(Boolean);
  return parts.some((seg) => UNSAFE_DIR_SEGMENTS.has(seg));
}

function defaultDataDirCandidates() {
  const candidates = [];
  if (process.env.DSH_DATA_DIR) {
    candidates.push({ source: 'DSH_DATA_DIR', dir: process.env.DSH_DATA_DIR });
  }
  if (process.env.DSH_HOME) {
    candidates.push({ source: 'DSH_HOME', dir: path.join(process.env.DSH_HOME, 'data') });
  }
  candidates.push({ source: 'home', dir: path.join(os.homedir(), '.dsh', 'data') });
  return candidates;
}

/**
 * First stable data dir from the DSH_DATA_DIR → DSH_HOME/data → ~/.dsh/data
 * chain (#112). Candidates that are cwd-relative or live inside a package
 * manager content store are skipped with a warning; if every candidate is
 * unstable the user-home anchor is still used (a warned location beats no
 * location), and migrateLegacyStoreData() recovers data from the rejected dir.
 */
export function resolveDefaultDataDir() {
  const candidates = defaultDataDirCandidates();
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate.dir)) {
      logger.warn(`[dsh-cron] ignoring cwd-relative ${candidate.source}="${candidate.dir}" as the data dir; the store path must not depend on the process cwd (GH #30)`);
      continue;
    }
    if (isUnsafeDataPath(candidate.dir)) {
      logger.warn(`[dsh-cron] ignoring ${candidate.source}="${candidate.dir}" as the data dir: the path is inside a package manager content store that can be pruned or orphaned (GH #30)`);
      continue;
    }
    return { dir: candidate.dir, source: candidate.source };
  }
  const fallback = candidates[candidates.length - 1];
  logger.error(`[dsh-cron] no stable data dir available; falling back to "${fallback.dir}" — task data there may be lost by store pruning (GH #30)`);
  return { dir: fallback.dir, source: fallback.source };
}

function copyStoreFile(from, to) {
  fs.copyFileSync(from, to);
  fs.chmodSync(to, 0o600);
}

function copyLegacyArtifacts(fromDir, toDir) {
  const src = path.join(fromDir, 'artifacts');
  const dst = path.join(toDir, 'artifacts');
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  // Artifacts are plain content: dereferencing keeps a planted symlink from
  // surviving migration into the served artifacts dir (audit 2026-11-29).
  fs.cpSync(src, dst, { recursive: true, dereference: true });
}

/**
 * One-time recovery when the effective store file is missing but a rejected
 * (content-store) candidate still holds the data. Validates the legacy
 * tasks.json before adopting it, copies the full set (tasks.json, history
 * archives, artifacts) and only then places the primary file, so a mid-copy
 * failure cannot leave half the data stranded behind the "file exists"
 * early-return on the next boot. The legacy files are left untouched.
 * Returns the source dir or null.
 */
export function migrateLegacyStoreData(filePath) {
  if (fs.existsSync(filePath)) return null;
  const storeDir = path.dirname(filePath);
  fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  for (const candidate of defaultDataDirCandidates()) {
    const legacyStoreDir = path.join(candidate.dir, 'cron');
    if (path.resolve(legacyStoreDir) === path.resolve(storeDir)) continue;
    if (!path.isAbsolute(candidate.dir) || !isUnsafeDataPath(candidate.dir)) continue;
    const legacyFile = path.join(legacyStoreDir, 'tasks.json');
    if (!fs.existsSync(legacyFile)) continue;
    try {
      // Never adopt a corrupted legacy store: initStore would enter read-only
      // mode over it and the next boot would re-migrate the same bad file.
      // A clean start keeps the plugin functional (audit 2026-11-29).
      const raw = fs.readFileSync(legacyFile, 'utf-8');
      JSON.parse(raw);
      for (const name of fs.readdirSync(legacyStoreDir)) {
        if (name === 'tasks.json' || name === 'artifacts') continue;
        if (name.startsWith('tasks-history') && !name.includes('.tmp.')) {
          copyStoreFile(path.join(legacyStoreDir, name), path.join(storeDir, name));
        }
      }
      copyLegacyArtifacts(legacyStoreDir, storeDir);
      // The primary file goes last: its presence marks the migration complete.
      copyStoreFile(legacyFile, filePath);
      logger.warn(`[dsh-cron] migrated cron store data from unstable location "${legacyStoreDir}" to "${storeDir}" (GH #30)`);
      return legacyStoreDir;
    } catch (err) {
      logger.error(`[dsh-cron] failed to migrate cron store data from "${legacyStoreDir}" to "${storeDir}": ${err.message}. The old files are left in place; move them manually to keep the tasks (GH #30)`);
      return null;
    }
  }
  return null;
}
