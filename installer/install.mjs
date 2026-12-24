#!/usr/bin/env node
// Ximi Installer — zero-dependency installer/uninstaller for Ximi.app.
//
// Original implementation for Ximi. Its structure (embedded payload, single
// install lock with stale-owner recovery, running-app detection, staging +
// backup + rollback, quarantine strip, local attribution state) is modelled on
// the behaviour reverse-engineered from Kimi Installer (see
// installer/REVERSE_ENGINEERING.md), but it contains no Kimi code/assets and
// deliberately sends no telemetry.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

export const APP_BUNDLE_NAME = 'Ximi.app';
export const BUNDLE_ID = 'com.ximi.chat';
export const INSTALLER_BUNDLE_ID = 'com.ximi.installer';
export const INSTALLER_NAME = 'Ximi Installer';
export const LOCK_FILE_NAME = 'ximi-installer.lock';
export const ATTRIBUTION_FILE_NAME = 'installer-attribution.json';
export const ATTRIBUTION_SCHEMA_VERSION = 1;
export const LOCK_STALE_AFTER_MS = 10 * 60 * 1000;

const EXIT_CODES = {
  ALREADY_INSTALLING: 11,
  APP_RUNNING: 12,
  PERMISSION_DENIED: 13,
  OUT_OF_SPACE: 14,
  ROLLBACK_FAILED: 15,
  INVALID_PAYLOAD: 16,
  NOT_INSTALLED: 17,
  INSTALL_FAILED: 18,
  USAGE: 2,
};

export class InstallerError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'InstallerError';
    this.code = code;
    this.exitCode = EXIT_CODES[code] || 1;
    Object.assign(this, extra);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function exists(p) {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function rmrf(p) {
  await fsp.rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 60 });
}

async function readJsonFile(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

function defaultStateDir() {
  return process.env.XIMI_HOME || path.join(os.homedir(), '.ximi');
}

function defaultLogDir() {
  return process.env.XIMI_LOG_DIR || path.join(os.homedir(), 'Library', 'Logs', 'Ximi');
}

export function defaultLockPath() {
  return process.env.XIMI_LOCK_PATH || path.join(os.tmpdir(), LOCK_FILE_NAME);
}

/* ------------------------------------------------------------------ */
/* bundle metadata                                                     */
/* ------------------------------------------------------------------ */

export async function readPlistValue(plistPath, key) {
  let text;
  try {
    text = await fsp.readFile(plistPath, 'utf8');
  } catch {
    return null;
  }
  const re = new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([^<]*)</string>`);
  const m = text.match(re);
  return m ? m[1].trim() : null;
}

export async function readBundleVersion(appPath) {
  return readPlistValue(path.join(appPath, 'Contents', 'Info.plist'), 'CFBundleShortVersionString');
}

export async function validatePayload(payloadDir) {
  const resolved = path.resolve(payloadDir);
  const infoPlist = path.join(resolved, 'Contents', 'Info.plist');
  if (!(await exists(resolved))) {
    throw new InstallerError('INVALID_PAYLOAD', `The installer payload was not found at ${resolved}.`);
  }
  const bundleId = await readPlistValue(infoPlist, 'CFBundleIdentifier');
  const version = await readPlistValue(infoPlist, 'CFBundleShortVersionString');
  const executable = await readPlistValue(infoPlist, 'CFBundleExecutable');
  if (bundleId !== BUNDLE_ID) {
    throw new InstallerError('INVALID_PAYLOAD', `The payload at ${resolved} is not a Ximi app bundle (bundle id: ${bundleId || 'missing'}).`);
  }
  if (!version) {
    throw new InstallerError('INVALID_PAYLOAD', 'The installer package is missing Ximi version information.');
  }
  if (!executable) {
    throw new InstallerError('INVALID_PAYLOAD', 'The installer package is missing its executable name.');
  }
  const required = [
    path.join(resolved, 'Contents', 'MacOS', executable),
    path.join(resolved, 'Contents', 'Resources', 'app', 'server.mjs'),
    path.join(resolved, 'Contents', 'Resources', 'app', 'public', 'index.html'),
  ];
  for (const file of required) {
    if (!(await exists(file))) {
      throw new InstallerError('INVALID_PAYLOAD', `The installer payload is incomplete: missing ${path.relative(resolved, file)}.`);
    }
  }
  return { path: resolved, bundleId, version, executable };
}

export function resolvePayload(explicit) {
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [
        process.env.XIMI_PAYLOAD,
        path.join(SCRIPT_DIR, '..', 'Helpers', APP_BUNDLE_NAME),
        path.join(REPO_ROOT, 'dist', APP_BUNDLE_NAME),
      ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }
  throw new InstallerError(
    'INVALID_PAYLOAD',
    `Could not find the Ximi.app payload (looked in: ${candidates.join(', ')}).`,
  );
}

/* ------------------------------------------------------------------ */
/* lock file                                                           */
/* ------------------------------------------------------------------ */

export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function readLock(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

export function isLockStale(lock, { now = Date.now(), staleAfterMs = LOCK_STALE_AFTER_MS, alive = isProcessAlive } = {}) {
  if (!lock || !Number.isInteger(lock.pid) || lock.pid <= 0) return true;
  if (!alive(lock.pid)) return true;
  const createdAt = Number(lock.createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return true;
  return now - createdAt > staleAfterMs;
}

export function acquireLock(lockPath, { now = Date.now(), staleAfterMs = LOCK_STALE_AFTER_MS, alive = isProcessAlive, pid = process.pid } = {}) {
  const record = { app: INSTALLER_NAME, bundleId: INSTALLER_BUNDLE_ID, pid, createdAt: now, host: os.hostname() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      fs.writeFileSync(lockPath, `${JSON.stringify(record)}\n`, { flag: 'wx', mode: 0o600 });
      return record;
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw new InstallerError('PERMISSION_DENIED', `Could not create the installer lock at ${lockPath}: ${err.message}`);
      }
      const existing = readLock(lockPath);
      if (existing && !isLockStale(existing, { now, staleAfterMs, alive })) {
        throw new InstallerError(
          'ALREADY_INSTALLING',
          `Ximi is already being installed (pid ${existing.pid}). Please wait…`,
          { ownerPid: existing.pid },
        );
      }
      // Stale owner (dead process or old timestamp) or a corrupt lock file.
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if (unlinkErr?.code !== 'ENOENT') {
          throw new InstallerError('PERMISSION_DENIED', `Could not remove a stale installer lock at ${lockPath}: ${unlinkErr.message}`);
        }
      }
    }
  }
  throw new InstallerError('ALREADY_INSTALLING', 'Ximi is already being installed. Please wait…');
}

export function releaseLock(lockPath, pid = process.pid) {
  const current = readLock(lockPath);
  if (current && current.pid === pid) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ */
/* running-app detection                                               */
/* ------------------------------------------------------------------ */

export function defaultListProcesses() {
  const result = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return [];
  const out = [];
  for (const line of result.stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) out.push({ pid: Number(m[1]), command: m[2] });
  }
  return out;
}

function bundleMarkers(targetApp) {
  const target = path.resolve(targetApp);
  const markers = new Set([`${target}${path.sep}Contents${path.sep}`]);
  try {
    markers.add(`${fs.realpathSync(target)}${path.sep}Contents${path.sep}`);
  } catch {
    /* not installed yet */
  }
  return [...markers];
}

export function findBundleProcesses(targetApp, { list = defaultListProcesses, ignorePids = [] } = {}) {
  const markers = bundleMarkers(targetApp);
  const ignore = new Set([process.pid, ...ignorePids]);
  return list().filter((proc) => {
    if (!proc || ignore.has(proc.pid)) return false;
    const command = String(proc.command || '');
    return markers.some((marker) => command.includes(marker));
  });
}

async function ensureNotRunning(target, { force = false, wait = false, waitSeconds = 10, listProcesses = defaultListProcesses } = {}) {
  let procs = findBundleProcesses(target, { list: listProcesses });
  if (!procs.length) return;

  if (force) {
    for (const proc of procs) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await sleep(100);
      procs = findBundleProcesses(target, { list: listProcesses });
      if (!procs.length) return;
    }
    for (const proc of procs) {
      try {
        process.kill(proc.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    await sleep(150);
    procs = findBundleProcesses(target, { list: listProcesses });
    if (!procs.length) return;
  }

  if (wait) {
    const deadline = Date.now() + Math.max(1, waitSeconds) * 1000;
    while (Date.now() < deadline) {
      await sleep(200);
      procs = findBundleProcesses(target, { list: listProcesses });
      if (!procs.length) return;
    }
  }

  const pids = procs.map((p) => p.pid);
  if (wait) {
    throw new InstallerError('APP_RUNNING', `Ximi is still running (pid ${pids.join(', ')}). Quit Ximi, then continue the installation.`, { pids });
  }
  throw new InstallerError(
    'APP_RUNNING',
    `Ximi is running (pid ${pids.join(', ')}). Quit Ximi, then continue the installation, or pass --force to close it.`,
    { pids },
  );
}

/* ------------------------------------------------------------------ */
/* filesystem helpers                                                  */
/* ------------------------------------------------------------------ */

function wrapFsError(err, installDir) {
  if (err instanceof InstallerError) return err;
  const code = err?.code || '';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new InstallerError(
      'PERMISSION_DENIED',
      `Ximi couldn't be installed in ${installDir}. Check that you have permission and try again.`,
      { cause: err },
    );
  }
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new InstallerError('OUT_OF_SPACE', 'Ximi couldn\'t be installed because the disk is full. Free up some space and try again.', {
      cause: err,
    });
  }
  return new InstallerError('INSTALL_FAILED', `Ximi couldn't be installed: ${err?.message || err}`, { cause: err });
}

function stripQuarantine(target) {
  if (process.platform !== 'darwin') return { stripped: false, reason: 'not-macos' };
  const result = spawnSync('xattr', ['-dr', 'com.apple.quarantine', target], { encoding: 'utf8' });
  return { stripped: result.status === 0, reason: result.status === 0 ? '' : (result.stderr || '').trim().slice(0, 200) };
}

export async function cleanupLegacyStaging(installDir, keep = '') {
  let entries = [];
  try {
    entries = await fsp.readdir(installDir);
  } catch {
    return [];
  }
  const removed = [];
  for (const name of entries) {
    if (!name.startsWith('.Ximi.app.installing')) continue;
    const full = path.join(installDir, name);
    if (path.resolve(full) === path.resolve(keep)) continue;
    await rmrf(full).catch(() => {});
    removed.push(name);
  }
  return removed;
}

export async function copyPayload(payload, dest) {
  await rmrf(dest);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.cp(payload, dest, {
    recursive: true,
    dereference: true,
    force: true,
    preserveTimestamps: true,
  });
  const exe = path.join(dest, 'Contents', 'MacOS', 'Ximi');
  await fsp.chmod(exe, 0o755);
  stripQuarantine(dest);
}

/**
 * Copy the payload to a staging bundle, move any existing app to .backup, then
 * activate the staged bundle. On activation failure the backup is restored.
 * The backup is intentionally retained after success (manual rollback).
 */
export async function replaceAppPayload(payload, target, { backup, staging, onBeforeActivate } = {}) {
  const installDir = path.dirname(target);
  const backupPath = backup || path.join(installDir, '.Ximi.app.backup');
  const stagingPath = staging || path.join(installDir, `.Ximi.app.installing-${process.pid}`);
  await fsp.mkdir(installDir, { recursive: true });
  await cleanupLegacyStaging(installDir, stagingPath);
  await copyPayload(payload, stagingPath);
  if (onBeforeActivate) await onBeforeActivate(stagingPath);

  const targetExisted = await exists(target);
  if (targetExisted) await rmrf(backupPath);

  let movedOld = false;
  try {
    if (targetExisted) {
      await fsp.rename(target, backupPath);
      movedOld = true;
    }
    try {
      await fsp.rename(stagingPath, target);
    } catch (activateErr) {
      if (movedOld) {
        try {
          await rmrf(target);
          await fsp.rename(backupPath, target);
        } catch (rollbackErr) {
          throw new InstallerError(
            'ROLLBACK_FAILED',
            "The new version couldn't be activated, and the previous version couldn't be restored. Do not continue reinstalling.",
            { cause: activateErr, rollbackError: rollbackErr },
          );
        }
      }
      throw new InstallerError('INSTALL_FAILED', `Could not activate the new Ximi.app: ${activateErr.message}`, {
        cause: activateErr,
      });
    }
  } catch (err) {
    await rmrf(stagingPath).catch(() => {});
    throw err;
  }

  return { targetExisted, backupPath: targetExisted ? backupPath : null, stagingPath, activated: true };
}

export function parseDownloadId(name) {
  const m = String(name || '').match(/--downloadid-([0-9a-z][0-9a-z_-]{7,63})/i);
  return m ? m[1].toLowerCase() : null;
}

function defaultSourceFilename() {
  const argv1 = process.argv[1] || '';
  return path.basename(argv1) || null;
}

export function buildAttributionState({
  previous = null,
  installId,
  downloadId = null,
  sourceFilename = null,
  targetExisted = false,
  version = null,
  previousVersion = null,
  installTimeMs = Date.now(),
} = {}) {
  const prev = previous && typeof previous === 'object' ? previous : {};
  const firstDownloadId = prev.first_download_id || downloadId || null;
  const effectiveDownloadId = downloadId || prev.download_id || null;
  const attributionState = effectiveDownloadId ? 'captured' : 'missing_download_id';
  return {
    schema_version: ATTRIBUTION_SCHEMA_VERSION,
    installer_source: 'mac_dmg_installer',
    installer: INSTALLER_NAME,
    telemetry: false,
    attribution_state: attributionState,
    download_id: effectiveDownloadId,
    first_download_id: firstDownloadId,
    install_id: installId,
    install_time_ms: installTimeMs,
    source_filename: sourceFilename || prev.source_filename || null,
    target_existed: Boolean(targetExisted),
    is_new_install: !targetExisted,
    previous_version: previousVersion || null,
    installed_version: version,
    target: null,
  };
}

function openApp(appPath, { noOpen = false, dryRun = false } = {}) {
  if (dryRun) return { opened: false, reason: 'dry-run' };
  if (noOpen) return { opened: false, reason: 'no-open' };
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = process.platform === 'darwin' ? ['-a', appPath] : [appPath];
  const result = spawnSync(cmd, args, { stdio: 'ignore' });
  if (result.error || result.status !== 0) {
    return { opened: false, reason: result.error?.code || `open exited ${result.status}` };
  }
  return { opened: true, reason: '' };
}

/* ------------------------------------------------------------------ */
/* install / uninstall / status                                        */
/* ------------------------------------------------------------------ */

export async function runInstall(opts = {}) {
  const payload = resolvePayload(opts.payload);
  const info = await validatePayload(payload);
  const installDir = path.resolve(opts.appDir || '/Applications');
  const target = path.join(installDir, APP_BUNDLE_NAME);
  const backup = path.join(installDir, '.Ximi.app.backup');
  const staging = path.join(installDir, `.Ximi.app.installing-${process.pid}`);
  const stateDir = path.resolve(opts.stateDir || defaultStateDir());
  const lockPath = path.resolve(opts.lock || defaultLockPath());
  const listProcesses = opts.listProcesses || defaultListProcesses;
  const startedAt = Date.now();

  if (opts.dryRun) {
    const running = findBundleProcesses(target, { list: listProcesses });
    return {
      ok: true,
      dryRun: true,
      action: 'install',
      payload,
      installDir,
      target,
      version: info.version,
      targetExists: await exists(target),
      installedVersion: (await exists(target)) ? await readBundleVersion(target) : null,
      runningPids: running.map((p) => p.pid),
      lockPath,
      stateDir,
    };
  }

  try {
    await fsp.mkdir(installDir, { recursive: true });
  } catch (err) {
    throw wrapFsError(err, installDir);
  }

  acquireLock(lockPath);
  try {
    await ensureNotRunning(target, {
      force: Boolean(opts.force),
      wait: Boolean(opts.wait),
      waitSeconds: opts.waitSeconds,
      listProcesses,
    });

    const targetExisted = await exists(target);
    const previousVersion = targetExisted ? await readBundleVersion(target) : null;
    const attributionPath = path.join(stateDir, ATTRIBUTION_FILE_NAME);
    const previousAttribution = await readJsonFile(attributionPath);
    const sourceFilename = opts.sourceFilename || parseSourceFilename(payload);
    const downloadId = parseDownloadId(opts.sourceFilename || '') || parseDownloadId(sourceFilename || '') || previousAttribution?.download_id || null;
    const installId = crypto.randomUUID();

    let replaced;
    try {
      replaced = await replaceAppPayload(payload, target, { backup, staging });
    } catch (err) {
      throw wrapFsError(err, installDir);
    }

    const installedVersion = (await readBundleVersion(target)) || info.version;
    const attribution = buildAttributionState({
      previous: previousAttribution,
      installId,
      downloadId,
      sourceFilename,
      targetExisted,
      version: installedVersion,
      previousVersion,
      installTimeMs: Date.now(),
    });
    attribution.target = target;

    let attributionPersisted = false;
    if (!opts.noAttribution) {
      try {
        await fsp.mkdir(stateDir, { recursive: true });
        const tmp = `${attributionPath}.${process.pid}.tmp`;
        await fsp.writeFile(tmp, `${JSON.stringify(attribution, null, 2)}\n`, { mode: 0o644 });
        await fsp.rename(tmp, attributionPath);
        attributionPersisted = true;
      } catch {
        /* attribution is best-effort; never fail an installed app over it */
      }
    }

    const launch = openApp(target, { noOpen: opts.noOpen });
    return {
      ok: true,
      action: 'install',
      target,
      installDir,
      payload,
      version: installedVersion,
      previousVersion,
      isNewInstall: !targetExisted,
      backupPath: replaced.backupPath,
      backupRetained: Boolean(replaced.backupPath),
      attributionPath: attributionPersisted ? attributionPath : null,
      attributionPersisted,
      attribution,
      downloadId: attribution.download_id,
      installId,
      durationMs: Date.now() - startedAt,
      launch,
    };
  } finally {
    releaseLock(lockPath);
  }
}

function parseSourceFilename(payload) {
  const base = path.basename(payload || '');
  return base && base !== APP_BUNDLE_NAME ? base : null;
}

export async function runUninstall(opts = {}) {
  const installDir = path.resolve(opts.appDir || '/Applications');
  const target = path.join(installDir, APP_BUNDLE_NAME);
  const backup = path.join(installDir, '.Ximi.app.backup');
  const stateDir = path.resolve(opts.stateDir || defaultStateDir());
  const lockPath = path.resolve(opts.lock || defaultLockPath());
  const listProcesses = opts.listProcesses || defaultListProcesses;
  const logsDir = defaultLogDir();

  const targetExists = await exists(target);
  const backupExists = await exists(backup);
  if (!targetExists && !backupExists && !opts.purge) {
    throw new InstallerError('NOT_INSTALLED', `Ximi is not installed at ${target}.`);
  }
  if (opts.dryRun) {
    return {
      ok: true,
      dryRun: true,
      action: 'uninstall',
      target,
      targetExists,
      backupExists,
      purge: Boolean(opts.purge),
      stateDir,
      logsDir,
    };
  }

  acquireLock(lockPath);
  try {
    await ensureNotRunning(target, {
      force: Boolean(opts.force),
      wait: Boolean(opts.wait),
      waitSeconds: opts.waitSeconds,
      listProcesses,
    });
    const removed = [];
    try {
      if (await exists(target)) {
        await rmrf(target);
        removed.push(target);
      }
      if (await exists(backup)) {
        await rmrf(backup);
        removed.push(backup);
      }
      await cleanupLegacyStaging(installDir);
    } catch (err) {
      throw wrapFsError(err, installDir);
    }
    const purged = [];
    if (opts.purge) {
      for (const dir of [stateDir, logsDir]) {
        const resolved = path.resolve(dir);
        // Never purge filesystem roots or the home directory itself.
        if (resolved === path.parse(resolved).root || resolved === path.resolve(os.homedir())) continue;
        if (await exists(resolved)) {
          await rmrf(resolved).catch(() => {});
          purged.push(resolved);
        }
      }
    }
    return {
      ok: true,
      action: 'uninstall',
      target,
      targetExisted: targetExists,
      backupExisted: backupExists,
      removed,
      purge: Boolean(opts.purge),
      purged,
      envFileKept: path.join(os.homedir(), '.ximi.env'),
    };
  } finally {
    releaseLock(lockPath);
  }
}

export async function runStatus(opts = {}) {
  const installDir = path.resolve(opts.appDir || '/Applications');
  const target = path.join(installDir, APP_BUNDLE_NAME);
  const backup = path.join(installDir, '.Ximi.app.backup');
  const stateDir = path.resolve(opts.stateDir || defaultStateDir());
  const lockPath = path.resolve(opts.lock || defaultLockPath());
  const listProcesses = opts.listProcesses || defaultListProcesses;
  const installed = await exists(target);
  let payloadVersion = null;
  try {
    payloadVersion = (await validatePayload(resolvePayload(opts.payload))).version;
  } catch {
    payloadVersion = null;
  }
  return {
    ok: true,
    action: 'status',
    target,
    installed,
    installedVersion: installed ? await readBundleVersion(target) : null,
    payloadVersion,
    backupExists: await exists(backup),
    runningPids: findBundleProcesses(target, { list: listProcesses }).map((p) => p.pid),
    lock: readLock(lockPath),
    lockPath,
    stateDir,
    attribution: await readJsonFile(path.join(stateDir, ATTRIBUTION_FILE_NAME)),
  };
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

export const HELP_TEXT = `Ximi Installer ${process.env.npm_package_version || ''}`.trim() + `

Installs the embedded Ximi.app into /Applications (or --app-dir).

Usage:
  Ximi Installer [install] [options]
  Ximi Installer --uninstall [--purge] [options]
  Ximi Installer --status [--json]

Options:
  --app-dir <dir>          Install destination (default: /Applications)
  --payload <Ximi.app>     Payload app bundle (default: embedded Helpers/Ximi.app)
  --state-dir <dir>        Where installer-attribution.json is kept (default: ~/.ximi)
  --lock <file>            Installer lock file (default: <tmp>/ximi-installer.lock)
  --source-filename <name> Original download name (for --downloadid-<id> capture)
  --force                  Close a running Ximi before installing/uninstalling
  --wait                   Wait for a running Ximi to quit (default 10s)
  --wait-seconds <n>       How long --wait waits
  --no-open                Do not launch Ximi after a successful install
  --no-attribution         Do not write installer-attribution.json
  --dry-run                Show what would happen without changing anything
  --uninstall              Remove Ximi.app (also removes the retained backup)
  --purge                  With --uninstall: also remove ~/.ximi state and logs
  --status                 Print installed/running/lock state
  --json                   Machine-readable output
  --quiet                  Suppress the human summary
  -h, --help               Show this help
  -V, --version            Show installer version

Environment: XIMI_INSTALL_DIR, XIMI_HOME, XIMI_LOCK_PATH, XIMI_PAYLOAD,
             XIMI_NO_GUI=1 (never show Finder alerts), XIMI_NO_OPEN=1.

Exit codes: 0 ok, 1 error, 2 usage, 11 already installing, 12 app running,
            13 permission denied, 14 disk full, 15 rollback failed,
            16 invalid payload, 17 not installed, 18 install failed.
`;

export function parseArgs(argv) {
  const opts = { command: 'install', waitSeconds: 10 };
  const takeValue = (i, name) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new InstallerError('USAGE', `${name} requires a value.`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case 'install':
        opts.command = 'install';
        break;
      case '--uninstall':
        opts.uninstall = true;
        break;
      case '--purge':
        opts.purge = true;
        break;
      case '--status':
        opts.status = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--wait':
        opts.wait = true;
        break;
      case '--wait-seconds': {
        const n = Number(takeValue(i, arg));
        i++;
        if (!Number.isFinite(n) || n < 1) throw new InstallerError('USAGE', '--wait-seconds must be a positive number.');
        opts.waitSeconds = n;
        break;
      }
      case '--no-open':
        opts.noOpen = true;
        break;
      case '--no-attribution':
        opts.noAttribution = true;
        break;
      case '--quiet':
        opts.quiet = true;
        break;
      case '--app-dir':
        opts.appDir = takeValue(i, arg);
        i++;
        break;
      case '--payload':
        opts.payload = takeValue(i, arg);
        i++;
        break;
      case '--lock':
        opts.lock = takeValue(i, arg);
        i++;
        break;
      case '--state-dir':
        opts.stateDir = takeValue(i, arg);
        i++;
        break;
      case '--source-filename':
        opts.sourceFilename = takeValue(i, arg);
        i++;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-V':
      case '--version':
        opts.version = true;
        break;
      default:
        throw new InstallerError('USAGE', `Unknown option: ${arg}. Run with --help for usage.`);
    }
  }
  if (opts.uninstall && opts.status) throw new InstallerError('USAGE', 'Choose either --uninstall or --status, not both.');
  if (opts.uninstall) opts.command = 'uninstall';
  else if (opts.status) opts.command = 'status';
  if (opts.purge && opts.command !== 'uninstall') throw new InstallerError('USAGE', '--purge is only valid with --uninstall.');
  if (!opts.appDir && process.env.XIMI_INSTALL_DIR) opts.appDir = process.env.XIMI_INSTALL_DIR;
  if (!opts.payload && process.env.XIMI_PAYLOAD) opts.payload = process.env.XIMI_PAYLOAD;
  if (!opts.lock && process.env.XIMI_LOCK_PATH) opts.lock = process.env.XIMI_LOCK_PATH;
  if (!opts.stateDir && process.env.XIMI_HOME) opts.stateDir = process.env.XIMI_HOME;
  return opts;
}

function humanSummary(result) {
  if (result.action === 'status') {
    const lines = [];
    lines.push(result.installed ? `Ximi ${result.installedVersion || ''} is installed at ${result.target}.` : `Ximi is not installed at ${result.target}.`);
    if (result.runningPids.length) lines.push(`Running: pid ${result.runningPids.join(', ')}`);
    if (result.backupExists) lines.push('A previous version backup (.Ximi.app.backup) is present.');
    lines.push(result.attribution ? `Attribution state: ${result.attribution.attribution_state} (install ${result.attribution.install_id})` : 'No attribution state yet.');
    return lines.join('\n');
  }
  if (result.dryRun) {
    return `Dry run: would ${result.action} ${result.target}${result.version ? ` (version ${result.version})` : ''}. Nothing was changed.`;
  }
  if (result.action === 'uninstall') {
    return result.removed.length
      ? `Removed: ${result.removed.join(', ')}${result.purged.length ? `\nPurged: ${result.purged.join(', ')}` : ''}`
      : 'Nothing to remove.';
  }
  const lines = [];
  if (result.isNewInstall) lines.push(`Ximi ${result.version} has been installed to ${result.target}.`);
  else lines.push(`Ximi has been updated${result.previousVersion ? ` from ${result.previousVersion}` : ''} to ${result.version} at ${result.target}.`);
  if (result.launch?.opened) lines.push('Opening…');
  else lines.push('Open it manually from Applications (or run `open -a Ximi`).');
  if (result.backupPath) lines.push(`Previous version kept at ${result.backupPath}`);
  return lines.join('\n');
}

function appleScriptString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
}

export function guiAlert(title, message, critical = false) {
  if (process.platform !== 'darwin' || process.env.XIMI_NO_GUI === '1') return;
  const script = `display alert ${appleScriptString(title)} message ${appleScriptString(message)} as ${critical ? 'critical' : 'informational'}`;
  spawnSync('/usr/bin/osascript', ['-e', script], { stdio: 'ignore' });
}

export async function main(argv = process.argv.slice(2), io = console) {
  const interactive = Boolean(process.stdout.isTTY);
  const wantsJson = argv.includes('--json');
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (wantsJson) io.log(JSON.stringify({ ok: false, error: { code: err.code || 'USAGE', message: err.message } }, null, 2));
    else io.error(`error: ${err.message}`);
    if (!interactive && !wantsJson) guiAlert(INSTALLER_NAME, err.message, true);
    return err.exitCode || 2;
  }
  if (opts.help) {
    io.log(HELP_TEXT);
    return 0;
  }
  if (opts.version) {
    let version = '';
    try {
      version = fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8');
      version = JSON.parse(version).version;
    } catch {
      /* bundled installer: use payload version */
    }
    if (!version) {
      try {
        version = (await validatePayload(resolvePayload(opts.payload))).version;
      } catch {
        version = 'unknown';
      }
    }
    io.log(version);
    return 0;
  }

  try {
    let result;
    if (opts.command === 'status') result = await runStatus(opts);
    else if (opts.command === 'uninstall') result = await runUninstall(opts);
    else result = await runInstall(opts);

    if (opts.json) io.log(JSON.stringify(result, null, 2));
    else if (!opts.quiet) io.log(humanSummary(result));

    if (!interactive && !opts.json && !opts.dryRun) {
      if (result.action === 'install') {
        const message = result.launch?.opened
          ? `Ximi ${result.version} has been installed. Opening…`
          : `Ximi ${result.version} has been installed. Open it from Applications.`;
        guiAlert(INSTALLER_NAME, message);
      } else if (result.action === 'uninstall') {
        guiAlert(INSTALLER_NAME, 'Ximi has been uninstalled.');
      }
    }
    return 0;
  } catch (err) {
    const known = err instanceof InstallerError;
    const code = err?.code || 'INSTALL_FAILED';
    const message = err?.message || String(err);
    if (opts.json) {
      io.log(
        JSON.stringify(
          {
            ok: false,
            error: { code, message, ...(err?.pids ? { pids: err.pids } : {}), ...(err?.ownerPid ? { ownerPid: err.ownerPid } : {}) },
          },
          null,
          2,
        ),
      );
    } else {
      io.error(`Ximi Installer: ${message}`);
      if (!known) io.error(err?.stack || '');
    }
    if (!interactive && !opts.json) guiAlert(INSTALLER_NAME, message, true);
    return err?.exitCode || 1;
  }
}

// Normalize both paths with realpath: when a launcher invokes the script via a
// path containing "..", the raw argv[1] URL would not equal import.meta.url.
function canonicalFileUrl(p) {
  try {
    return pathToFileURL(fs.realpathSync(p)).href;
  } catch {
    return pathToFileURL(path.resolve(p)).href;
  }
}

const isMain = process.argv[1] && canonicalFileUrl(process.argv[1]) === canonicalFileUrl(fileURLToPath(import.meta.url));
if (isMain) {
  main().then((code) => {
    process.exitCode = code;
  });
}
