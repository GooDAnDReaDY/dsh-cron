import { spawn } from 'node:child_process';

const UPDATE_TIMEOUT_MS = 10 * 60_000;
const PACKAGE_SPEC_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9][A-Za-z0-9._+-]*)?$/;
const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REGISTRY_URL_PATTERN = /^https?:\/\/[A-Za-z0-9._~:/?#[\]@!$()*+,;=%-]+$/i;

/**
 * Install one exact package version into a DSH profile.
 * Every CLI argument is validated in place before the spawn: values that look
 * like options or shell syntax are rejected, the package spec sits after an
 * explicit `--` terminator (CWE-88) and the shell is left disabled.
 */
export async function installExact(target, packageSpec, options = {}) {
  if (!target || target.cliEntry === undefined) throw new Error('Automatic update is unavailable in this runtime.');
  const cliEntry = String(target.cliEntry);
  if (!cliEntry || cliEntry.startsWith('-')) throw new Error('Invalid CLI entry');
  const spec = String(packageSpec ?? '');
  if (spec.startsWith('-') || !PACKAGE_SPEC_PATTERN.test(spec)) {
    throw new Error(`Invalid package spec "${spec}"`);
  }
  const profileName = String(target.profileName ?? '');
  if (profileName.startsWith('-') || !PROFILE_NAME_PATTERN.test(profileName)) {
    throw new Error(`Invalid profile name "${profileName}"`);
  }
  const registry = String(options.registry ?? 'https://registry.npmjs.org/');
  if (!REGISTRY_URL_PATTERN.test(registry)) {
    throw new Error(`Invalid registry URL "${registry}"`);
  }
  // IMPORTANT: As required by #147, do NOT add minimumReleaseAge bypass.
  const args = [
    cliEntry, 'plugin', '--profile', profileName, 'add',
    `--registry=${registry}`,
    '--',
    spec,
  ];
  const childEnv = { ...process.env, NO_COLOR: '1' };
  if (target.dshHome) childEnv.DSH_HOME = target.dshHome;
  if (target.profileDir) childEnv.DSH_PROFILE_DIR = target.profileDir;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: target.profileDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      shell: false,
    });
    let detail = '';
    child.stdout?.on('data', chunk => { detail = (detail + String(chunk)).slice(-4000); });
    child.stderr?.on('data', chunk => { detail = (detail + String(chunk)).slice(-4000); });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Update timed out; use the normal DSH update flow.'));
    }, UPDATE_TIMEOUT_MS);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (code === 0) resolvePromise();
      else reject(new Error(detail.trim() || `Update exited with code ${String(code)}.`));
    });
  });
}
