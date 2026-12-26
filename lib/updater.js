import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rejectCrossOrigin } from './http-utils.js';
import { logger } from './logger.js';
import { installExact } from './updater-install.js';

export { installExact } from './updater-install.js';

const VERSION_CACHE_MS = 5 * 60_000;
let latestCache = null;

function validProfileName(value) {
  return typeof value === 'string' && value !== '' && value !== '.' && value !== '..' && value !== 'node_modules'
    && !value.includes('/') && !value.includes('\\') && !/[\0-\x1f\x7f]/.test(value);
}

function nonEmptyEnv(name) {
  const value = process.env[name];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function expandHomePath(value) {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return resolve(homedir(), value.slice(2));
  return value;
}

/** Resolve the DSH home with the host CLI's precedence: DSH_HOME, then ~/.dsh. */
export function resolveDshHome(env = process.env) {
  const configured = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim().length > 0
    ? env.DSH_HOME
    : undefined;
  return configured !== undefined ? resolve(expandHomePath(configured)) : resolve(homedir(), '.dsh');
}

function profileNameFromArgv(argv) {
  for (let index = 2; index < argv.length; index += 1) {
    if (argv[index] === '--profile' || argv[index] === '-p') return argv[index + 1];
    if (argv[index]?.startsWith('--profile=')) return argv[index].slice('--profile='.length);
  }
  return argv[2] === 'web' ? 'web' : undefined;
}

function findDshCliEntry() {
  const value = process.argv[1];
  if (value === undefined || value === '') return undefined;
  const entry = value.startsWith('file:') ? fileURLToPath(value) : resolve(process.cwd(), value);
  if (!existsSync(entry)) return undefined;
  for (let directory = dirname(entry); ; directory = dirname(directory)) {
    const manifestPath = resolve(directory, 'package.json');
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        const bin = typeof manifest.bin === 'string'
          ? manifest.bin
          : typeof manifest.bin === 'object' && manifest.bin !== null
            ? manifest.bin.dsh
            : undefined;
        if (manifest.name === '@deepseek-ai/dsh' && typeof bin === 'string'
          && !isAbsolute(bin) && resolve(directory, bin) === resolve(entry)) return entry;
      } catch (readErr) {
        // Continue searching parent directories
        logger.debug?.('[dsh-cron] updater bin probe skipped:', readErr);
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
  }
}

export function runtime() {
  const selected = profileNameFromArgv(process.argv);
  const explicitDirRaw = nonEmptyEnv('DSH_PROFILE_DIR');
  const invalidSelected = selected !== undefined && !validProfileName(selected);
  let conflict = invalidSelected;
  let profileName;
  let profileDir;
  let dshHome;

  if (explicitDirRaw !== undefined) {
    profileDir = resolve(expandHomePath(explicitDirRaw));
    const dirName = basename(profileDir);
    if (validProfileName(selected)) {
      profileName = selected;
      if (dirName !== selected) conflict = true;
    } else {
      profileName = validProfileName(dirName) ? dirName : 'web';
      if (dirName !== profileName) conflict = true;
    }
    const profilesDir = dirname(profileDir);
    if (basename(profilesDir) !== 'profiles') {
      conflict = true;
      dshHome = resolveDshHome();
    } else {
      dshHome = dirname(profilesDir);
    }
  } else {
    dshHome = resolveDshHome();
    profileName = validProfileName(selected) ? selected : 'web';
    profileDir = resolve(dshHome, 'profiles', profileName);
  }

  const cliEntry = conflict ? undefined : findDshCliEntry();
  const target = { profileName, profileDir, dshHome };
  if (conflict) target.profileConflict = true;
  if (cliEntry !== undefined) target.cliEntry = cliEntry;
  return target;
}

export function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value || '').trim());
  if (match === null) return undefined;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4]?.split('.') ?? [],
  };
}

function comparePrerelease(left, right) {
  if (left.length === 0 || right.length === 0) return left.length === right.length ? 0 : left.length === 0 ? 1 : -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const aNumber = BigInt(a);
      const bNumber = BigInt(b);
      if (aNumber !== bNumber) return aNumber > bNumber ? 1 : -1;
      continue;
    }
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a > b ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(currentValue, candidateValue) {
  const current = parseSemver(currentValue);
  const candidate = parseSemver(candidateValue);
  if (current === undefined || candidate === undefined) return false;
  for (let index = 0; index < 3; index += 1) {
    if (candidate.core[index] !== current.core[index]) return candidate.core[index] > current.core[index];
  }
  return comparePrerelease(candidate.prerelease, current.prerelease) > 0;
}

export async function latestVersion(packageName, registry = 'https://registry.npmjs.org') {
  if (latestCache?.packageName === packageName && latestCache.registry === registry && Date.now() < latestCache.expiresAt) {
    return latestCache.version;
  }
  try {
    const cleanReg = registry.replace(/\/$/, '');
    const response = await fetch(`${cleanReg}/${encodeURIComponent(packageName)}/latest`, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return undefined;
    const value = await response.json();
    if (typeof value.version !== 'string' || value.version === '') return undefined;
    latestCache = { packageName, registry, version: value.version, expiresAt: Date.now() + VERSION_CACHE_MS };
    return value.version;
  } catch {
    return undefined;
  }
}

export async function currentVersion(manifestUrl) {
  const raw = await readFile(manifestUrl, 'utf8');
  const value = JSON.parse(raw);
  if (typeof value.version !== 'string' || value.version === '') throw new Error('Cannot read current plugin version.');
  return value.version;
}

export async function getUpdateStatus(options, target = runtime()) {
  const current = await currentVersion(options.manifestUrl);
  const latest = await latestVersion(options.packageName, options.registry ?? 'https://registry.npmjs.org');
  return {
    packageName: options.packageName,
    currentVersion: current,
    ...(latest === undefined ? {} : { latestVersion: latest }),
    latestCheckFailed: latest === undefined,
    updateAvailable: latest !== undefined && isNewerVersion(current, latest),
    profileName: target.profileName,
    canAutoUpdate: target.cliEntry !== undefined,
  };
}

export function registerPluginUpdater(ctx, options) {
  // Resolve the runtime CLI/profile once at registration: the server process
  // argv/env are fixed for its lifetime, and snapshotting keeps the target
  // immutable for the duration of the update endpoint.
  const target = runtime();
  let installing = false;
  return ctx.webServer.register({
    kind: 'exact',
    path: options.endpoint || '/api/dsh-cron/update',
    handler: async (req, res) => {
      try {
        if (req.method === 'GET' || req.method === 'HEAD') {
          const payload = await getUpdateStatus(options, target);
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          });
          res.end(req.method === 'HEAD' ? undefined : JSON.stringify(payload));
          return;
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { allow: 'GET, HEAD, POST' });
          res.end();
          return;
        }
        if (rejectCrossOrigin(req, res)) {
          return;
        }
        if (installing) {
          res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: 'This plugin is already updating.' }));
          return;
        }
        installing = true;
        try {
          const before = await getUpdateStatus(options, target);
          if (before.latestVersion === undefined) {
            res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: 'The latest version is temporarily unavailable.' }));
            return;
          }
          if (!before.updateAvailable) {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ...before, updated: false, message: 'Already up to date.' }));
            return;
          }
          await installExact(target, `${options.packageName}@${before.latestVersion}`, options);
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({
            ...before,
            updated: true,
            updatedVersion: before.latestVersion,
            restartRequired: true,
          }));
        } finally {
          installing = false;
        }
      } catch (error) {
        (ctx.logger || console).warn?.(`[dsh-cron] plugin updater failed: ${String(error)}`);
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Plugin update failed; see server logs.' }));
      }
    },
  });
}
