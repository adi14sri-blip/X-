// Installer + app launcher tests (zero-dependency, node --test).
// Everything happens inside a throwaway temp directory and a fake HOME, so the
// real /Applications, ~/.ximi and ~/.ximi.env are never touched.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { build, VERSION } from '../installer/build.mjs';
import {
  parseDownloadId,
  buildAttributionState,
  isLockStale,
  isProcessAlive,
  findBundleProcesses,
  readBundleVersion,
} from '../installer/install.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'installer', 'install.mjs');
const NODE = process.execPath;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HAS_CURL = spawnSync('sh', ['-c', 'command -v curl'], { encoding: 'utf8' }).status === 0;

let TMP;
let PAYLOAD;
let INSTALLER_APP;
let BUILT;

before(async () => {
  TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'ximi-installer-test-'));
  BUILT = await build({ outDir: path.join(TMP, 'dist'), dmg: false, zip: false, quiet: true });
  PAYLOAD = BUILT.payloadApp;
  INSTALLER_APP = BUILT.installerApp;
});

after(async () => {
  if (TMP) await fs.rm(TMP, { recursive: true, force: true });
});

async function tempEnv(name) {
  const dir = await fs.mkdtemp(path.join(TMP, `${name}-`));
  const home = path.join(dir, 'home');
  const appDir = path.join(dir, 'Applications');
  const lock = path.join(dir, 'ximi-installer.lock');
  const stateDir = path.join(home, '.ximi');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(appDir, { recursive: true });
  return {
    dir,
    home,
    appDir,
    lock,
    stateDir,
    target: path.join(appDir, 'Ximi.app'),
    backup: path.join(appDir, '.Ximi.app.backup'),
    env: { PATH: process.env.PATH, HOME: home, XIMI_NO_GUI: '1', XIMI_NO_OPEN: '1' },
  };
}

function cli(args, env, { cliPath = CLI } = {}) {
  const r = spawnSync(NODE, [cliPath, ...args], { env, encoding: 'utf8', timeout: 30_000 });
  let json = null;
  try {
    json = JSON.parse((r.stdout || '').trim());
  } catch {
    /* non-JSON output */
  }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', json };
}

function installArgs(ctx, extra = []) {
  return [
    '--app-dir',
    ctx.appDir,
    '--payload',
    PAYLOAD,
    '--lock',
    ctx.lock,
    '--state-dir',
    ctx.stateDir,
    '--no-open',
    '--json',
    ...extra,
  ];
}

async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      /* not ready */
    }
    await delay(100);
  }
  throw new Error('server did not become healthy');
}

/* ------------------------------------------------------------------ */
/* pure helpers                                                        */
/* ------------------------------------------------------------------ */

test('download id parsing and attribution state mirror the documented fields', () => {
  assert.equal(parseDownloadId('Ximi-2.3.0--downloadid-0c0123456789abcdef0123456789abcdef.dmg'), '0c0123456789abcdef0123456789abcdef');
  assert.equal(parseDownloadId('Ximi-2.3.0.dmg'), null);

  const first = buildAttributionState({
    installId: 'install-1',
    downloadId: 'abc12345',
    sourceFilename: 'Ximi--downloadid-abc12345.dmg',
    targetExisted: false,
    version: '2.3.0',
    installTimeMs: 123,
  });
  assert.equal(first.attribution_state, 'captured');
  assert.equal(first.download_id, 'abc12345');
  assert.equal(first.first_download_id, 'abc12345');
  assert.equal(first.is_new_install, true);
  assert.equal(first.target_existed, false);
  assert.equal(first.telemetry, false);
  assert.equal(first.installer_source, 'mac_dmg_installer');
  assert.equal(first.install_time_ms, 123);

  const upgrade = buildAttributionState({
    previous: first,
    installId: 'install-2',
    targetExisted: true,
    version: '2.4.0',
    previousVersion: '2.3.0',
  });
  assert.equal(upgrade.attribution_state, 'captured');
  assert.equal(upgrade.download_id, 'abc12345');
  assert.equal(upgrade.first_download_id, 'abc12345');
  assert.equal(upgrade.is_new_install, false);
  assert.equal(upgrade.previous_version, '2.3.0');
  assert.equal(upgrade.install_id, 'install-2');

  const missing = buildAttributionState({ installId: 'install-3' });
  assert.equal(missing.attribution_state, 'missing_download_id');
  assert.equal(missing.download_id, null);
  assert.equal(missing.first_download_id, null);
});

test('lock staleness: dead pid, old timestamp and corrupt records are stale; live fresh lock is not', () => {
  const now = 1_000_000;
  const alive = (pid) => pid === 42;
  assert.equal(isLockStale({ pid: 42, createdAt: now - 1000 }, { now, alive }), false);
  assert.equal(isLockStale({ pid: 42, createdAt: now - 11 * 60_000 }, { now, alive }), true);
  assert.equal(isLockStale({ pid: 999, createdAt: now - 1000 }, { now, alive }), true);
  assert.equal(isLockStale(null, { now, alive }), true);
  assert.equal(isLockStale({ pid: 'nope', createdAt: now }, { now, alive }), true);
  assert.equal(isLockStale({ pid: 42, createdAt: now }, { now, alive }), false);
  assert.equal(isProcessAlive(process.pid), true);
  assert.equal(isProcessAlive(999_999_999), false);
});

test('process matching only selects processes running from the target bundle', () => {
  const target = '/Applications/Ximi.app';
  const list = () => [
    { pid: 1, command: '/Applications/Ximi.app/Contents/MacOS/Ximi' },
    { pid: 2, command: 'node /Applications/Ximi.app/Contents/Resources/app/server.mjs' },
    { pid: 3, command: '/Applications/Ximi Installer.app/Contents/MacOS/Ximi Installer' },
    { pid: 4, command: '/Applications/OtherXimi.app/Contents/MacOS/Ximi' },
    { pid: 5, command: 'node /Users/me/X-/server.mjs' },
    { pid: process.pid, command: 'node test/installer.test.mjs /Applications/Ximi.app/Contents/x' },
  ];
  const found = findBundleProcesses(target, { list });
  assert.deepEqual(
    found.map((p) => p.pid),
    [1, 2],
  );
});

/* ------------------------------------------------------------------ */
/* build output                                                        */
/* ------------------------------------------------------------------ */

test('build produces a Ximi.app payload with the matching version and bundled server', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(VERSION, pkg.version);

  assert.equal(await readBundleVersion(PAYLOAD), pkg.version);
  const plist = await fs.readFile(path.join(PAYLOAD, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<string>com\.ximi\.chat<\/string>/);
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>Ximi<\/string>/);

  const launcher = path.join(PAYLOAD, 'Contents', 'MacOS', 'Ximi');
  const stat = await fs.stat(launcher);
  assert.ok(stat.mode & 0o111, 'payload launcher must be executable');
  assert.match(await fs.readFile(launcher, 'utf8'), /Ximi\.app launcher/);

  const bundled = path.join(PAYLOAD, 'Contents', 'Resources', 'app');
  assert.equal(
    await fs.readFile(path.join(bundled, 'server.mjs'), 'utf8'),
    await fs.readFile(path.join(ROOT, 'server.mjs'), 'utf8'),
  );
  for (const rel of ['lib/prompt.mjs', 'lib/demo.mjs', 'public/index.html', 'public/js/app.js', 'public/js/settings.js', 'package.json']) {
    assert.ok(await exists(path.join(bundled, rel)), `missing bundled ${rel}`);
  }
  assert.equal(JSON.parse(await fs.readFile(path.join(bundled, 'package.json'), 'utf8')).version, VERSION);
});

test('build embeds the payload in Ximi Installer.app (Contents/Helpers layout)', async () => {
  const plist = await fs.readFile(path.join(INSTALLER_APP, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<string>com\.ximi\.installer<\/string>/);
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>Ximi Installer<\/string>/);

  const resources = path.join(INSTALLER_APP, 'Contents', 'Resources');
  const embedded = path.join(INSTALLER_APP, 'Contents', 'Helpers', 'Ximi.app');
  assert.ok(await exists(path.join(resources, 'install.mjs')));
  assert.equal(await fs.readFile(path.join(resources, 'install.mjs'), 'utf8'), await fs.readFile(CLI, 'utf8'));
  assert.equal(await readBundleVersion(embedded), VERSION);
  assert.ok(await exists(path.join(embedded, 'Contents', 'Resources', 'app', 'server.mjs')));

  const exe = path.join(INSTALLER_APP, 'Contents', 'MacOS', 'Ximi Installer');
  assert.ok((await fs.stat(exe)).mode & 0o111);
  const script = await fs.readFile(exe, 'utf8');
  assert.match(script, /Resources"/);
  assert.match(script, /exec "\$NODE_BIN" "\$RES_DIR\/install\.mjs" "\$@"/);
});

test('Ximi Installer.app launcher resolves its embedded payload', async () => {
  const ctx = await tempEnv('launcher-status');
  const exe = path.join(INSTALLER_APP, 'Contents', 'MacOS', 'Ximi Installer');
  const r = spawnSync(exe, ['--status', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir], {
    env: ctx.env,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const json = JSON.parse(r.stdout);
  assert.equal(json.installed, false);
  assert.equal(json.payloadVersion, VERSION);
});

/* ------------------------------------------------------------------ */
/* install lifecycle                                                   */
/* ------------------------------------------------------------------ */

test('lifecycle: status -> dry-run -> install -> upgrade -> uninstall -> purge', async () => {
  const ctx = await tempEnv('lifecycle');
  const downloadId = '0c0123456789abcdef0123456789abcdef';
  const sourceName = `Ximi-${VERSION}--downloadid-${downloadId}.dmg`;

  // status before install
  let r = cli(['--status', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--payload', PAYLOAD], ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.installed, false);
  assert.equal(r.json.target, ctx.target);
  assert.equal(r.json.payloadVersion, VERSION);
  assert.deepEqual(r.json.runningPids, []);

  // dry run must not touch anything
  r = cli(installArgs(ctx, ['--dry-run']), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.dryRun, true);
  assert.equal(r.json.targetExists, false);
  assert.equal(await exists(ctx.target), false);
  assert.equal(await exists(ctx.lock), false);

  // install
  r = cli(installArgs(ctx, ['--source-filename', sourceName]), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  const first = r.json;
  assert.equal(first.ok, true);
  assert.equal(first.action, 'install');
  assert.equal(first.version, VERSION);
  assert.equal(first.isNewInstall, true);
  assert.equal(first.previousVersion, null);
  assert.equal(first.backupPath, null);
  assert.equal(first.attributionPersisted, true);
  assert.equal(first.downloadId, downloadId);
  assert.equal(first.installId, first.attribution.install_id);
  assert.equal(first.launch.opened, false);
  assert.equal(first.launch.reason, 'no-open');

  assert.ok(await exists(ctx.target));
  assert.equal(await readBundleVersion(ctx.target), VERSION);
  assert.ok(await exists(path.join(ctx.target, 'Contents', 'Resources', 'app', 'server.mjs')));
  assert.ok((await fs.stat(path.join(ctx.target, 'Contents', 'MacOS', 'Ximi'))).mode & 0o111);
  assert.equal(await exists(ctx.lock), false, 'lock must be released after install');
  assert.equal(await exists(path.join(ctx.appDir, `.Ximi.app.installing-${process.pid}`)), false);
  assert.equal(await exists(path.join(ctx.appDir, '.Ximi.app.installing')), false);

  const attributionPath = path.join(ctx.stateDir, 'installer-attribution.json');
  assert.ok(await exists(attributionPath));
  const attribution = JSON.parse(await fs.readFile(attributionPath, 'utf8'));
  assert.equal(attribution.attribution_state, 'captured');
  assert.equal(attribution.download_id, downloadId);
  assert.equal(attribution.first_download_id, downloadId);
  assert.equal(attribution.is_new_install, true);
  assert.equal(attribution.telemetry, false);
  assert.equal(attribution.installed_version, VERSION);
  assert.equal(attribution.source_filename, sourceName);
  assert.equal(attribution.target, ctx.target);

  // status after install
  r = cli(['--status', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--payload', PAYLOAD], ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.installed, true);
  assert.equal(r.json.installedVersion, VERSION);
  assert.equal(r.json.backupExists, false);
  assert.equal(r.json.attribution.install_id, first.installId);

  // Simulate an older installed version, then upgrade over it.
  const oldVersion = '2.0.0-test';
  const installedPlist = path.join(ctx.target, 'Contents', 'Info.plist');
  const plistText = (await fs.readFile(installedPlist, 'utf8')).replace(
    /<key>CFBundleShortVersionString<\/key>\s*<string>[^<]*<\/string>/,
    `<key>CFBundleShortVersionString</key>\n  <string>${oldVersion}</string>`,
  );
  await fs.writeFile(installedPlist, plistText);
  assert.equal(await readBundleVersion(ctx.target), oldVersion);

  // Second install without a download id should keep the first one.
  const plainArgs = installArgs(ctx);
  r = cli(plainArgs, ctx.env);
  assert.equal(r.status, 0, r.stderr);
  const second = r.json;
  assert.equal(second.isNewInstall, false);
  assert.equal(second.previousVersion, oldVersion);
  assert.equal(second.version, VERSION);
  assert.equal(second.backupPath, ctx.backup);
  assert.ok(await exists(ctx.backup), 'previous version backup should be retained');
  assert.equal(await readBundleVersion(ctx.backup), oldVersion);
  assert.equal(await readBundleVersion(ctx.target), VERSION);
  assert.equal(await exists(ctx.lock), false);
  assert.notEqual(second.installId, first.installId);

  const attr2 = JSON.parse(await fs.readFile(attributionPath, 'utf8'));
  assert.equal(attr2.download_id, downloadId);
  assert.equal(attr2.first_download_id, downloadId);
  assert.equal(attr2.is_new_install, false);
  assert.equal(attr2.previous_version, oldVersion);
  assert.equal(attr2.attribution_state, 'captured');

  // Uninstall (keeps ~/.ximi attribution)
  const homeEnvFile = path.join(ctx.home, '.ximi.env');
  await fs.writeFile(homeEnvFile, 'OPENROUTER_API_KEY=test\n');
  r = cli(['--uninstall', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir], ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(await exists(ctx.target), false);
  assert.equal(await exists(ctx.backup), false);
  assert.ok(await exists(attributionPath), 'attribution state stays without --purge');
  assert.ok(await exists(homeEnvFile));

  // Uninstalling again reports NOT_INSTALLED
  r = cli(['--uninstall', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir], ctx.env);
  assert.equal(r.status, 17);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error.code, 'NOT_INSTALLED');

  // Reinstall, create logs, then uninstall --purge
  r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  const logsDir = path.join(ctx.home, 'Library', 'Logs', 'Ximi');
  await fs.mkdir(logsDir, { recursive: true });
  await fs.writeFile(path.join(logsDir, 'server.log'), 'log\n');
  r = cli(['--uninstall', '--purge', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir], ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.purge, true);
  assert.equal(await exists(ctx.target), false);
  assert.equal(await exists(ctx.stateDir), false);
  assert.equal(await exists(logsDir), false);
  assert.ok(await exists(homeEnvFile), '--purge must not delete the secrets env file');
});

test('human-readable install output works without --json', async () => {
  const ctx = await tempEnv('human');
  const r = cli(['--app-dir', ctx.appDir, '--payload', PAYLOAD, '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--no-open', '--quiet'], ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '');
  assert.ok(await exists(ctx.target));

  const human = cli(['--status', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--payload', PAYLOAD], ctx.env);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, new RegExp(`Ximi ${VERSION.replace(/\./g, '\\.')} is installed at`));
});

/* ------------------------------------------------------------------ */
/* running app guards                                                  */
/* ------------------------------------------------------------------ */

test('running app blocks install/uninstall until --force, or install waits with --wait', async () => {
  const ctx = await tempEnv('running');
  let r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 0, r.stderr);

  const marker = `${ctx.target}/Contents/MacOS/Ximi`;
  const dummy = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)', marker], { stdio: 'ignore' });
  try {
    await delay(150);
    assert.equal(isProcessAlive(dummy.pid), true);

    // Blocked
    r = cli(installArgs(ctx), ctx.env);
    assert.equal(r.status, 12, r.stderr);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'APP_RUNNING');
    assert.ok(r.json.error.pids.includes(dummy.pid));
    assert.equal(await exists(ctx.lock), false, 'lock released on failure');
    assert.equal(await readBundleVersion(ctx.target), VERSION);

    // Uninstall is blocked too
    const un = cli(['--uninstall', '--json', '--app-dir', ctx.appDir, '--lock', ctx.lock, '--state-dir', ctx.stateDir], ctx.env);
    assert.equal(un.status, 12);
    assert.equal(un.json.error.code, 'APP_RUNNING');
    assert.ok(await exists(ctx.target));

    // --force terminates it and installs anyway
    r = cli(installArgs(ctx, ['--force']), ctx.env);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json.ok, true);
    await delay(150);
    assert.equal(isProcessAlive(dummy.pid), false, 'dummy app should have been terminated');
  } finally {
    try {
      dummy.kill('SIGKILL');
    } catch {
      /* already dead */
    }
  }

  // --wait lets a slow-quitting app finish on its own
  const quitter = spawn(NODE, ['-e', 'setTimeout(() => process.exit(0), 700)', marker], { stdio: 'ignore' });
  try {
    await delay(120);
    const started = Date.now();
    r = cli(installArgs(ctx, ['--wait', '--wait-seconds', '5']), ctx.env);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(Date.now() - started >= 300, 'installer should have waited for the app to quit');
    assert.equal(r.json.ok, true);
    // spawnSync above blocked this event loop, so let Node reap the exited child before checking.
    await Promise.race([new Promise((resolve) => quitter.once('exit', resolve)), delay(2000)]);
    assert.equal(isProcessAlive(quitter.pid), false);
  } finally {
    try {
      quitter.kill('SIGKILL');
    } catch {
      /* already dead */
    }
  }
});

/* ------------------------------------------------------------------ */
/* lock behaviour                                                      */
/* ------------------------------------------------------------------ */

test('a fresh lock owned by a live process blocks and is left untouched', async () => {
  const ctx = await tempEnv('lock-live');
  await fs.writeFile(ctx.lock, JSON.stringify({ app: 'Ximi Installer', pid: process.pid, createdAt: Date.now() }));
  const r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 11, r.stderr);
  assert.equal(r.json.error.code, 'ALREADY_INSTALLING');
  assert.equal(r.json.error.ownerPid, process.pid);
  assert.equal(await exists(ctx.target), false);
  assert.ok(await exists(ctx.lock), "another owner's active lock must not be removed");
});

test('stale locks (dead owner, expired age) are recovered and removed', async () => {
  const ctx = await tempEnv('lock-stale');
  await fs.writeFile(ctx.lock, JSON.stringify({ pid: 999_999_999, createdAt: Date.now() }));
  let r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(await exists(ctx.lock), false, 'installer releases the lock it acquired after recovering a stale one');

  // Expired timestamp even though the recorded pid is alive (recycled pid).
  await fs.writeFile(ctx.lock, JSON.stringify({ pid: process.pid, createdAt: Date.now() - 11 * 60_000 }));
  r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(await exists(ctx.lock), false);

  // Corrupt lock file
  await fs.writeFile(ctx.lock, 'not-json');
  r = cli(installArgs(ctx), ctx.env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(await exists(ctx.lock), false);
});

/* ------------------------------------------------------------------ */
/* error handling                                                      */
/* ------------------------------------------------------------------ */

test('invalid payload and unknown options fail cleanly with JSON errors', async () => {
  const ctx = await tempEnv('bad-payload');
  let r = cli(
    ['--app-dir', ctx.appDir, '--payload', path.join(ctx.dir, 'nope.app'), '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--json'],
    ctx.env,
  );
  assert.equal(r.status, 16);
  assert.equal(r.json.error.code, 'INVALID_PAYLOAD');
  assert.equal(await exists(ctx.lock), false);

  // A directory that is not a Ximi bundle
  await fs.mkdir(path.join(ctx.dir, 'fake.app', 'Contents'), { recursive: true });
  r = cli(['--app-dir', ctx.appDir, '--payload', path.join(ctx.dir, 'fake.app'), '--lock', ctx.lock, '--state-dir', ctx.stateDir, '--json'], ctx.env);
  assert.equal(r.status, 16);
  assert.equal(r.json.error.code, 'INVALID_PAYLOAD');
  assert.match(r.json.error.message, /not a Ximi app bundle/);

  r = cli(['--bogus', '--json'], ctx.env);
  assert.equal(r.status, 2);
  assert.equal(r.json.error.code, 'USAGE');

  r = cli(['--purge', '--json'], ctx.env);
  assert.equal(r.status, 2);
  assert.equal(r.json.error.code, 'USAGE');

  const help = cli(['--help'], ctx.env);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Ximi Installer/);
  assert.match(help.stdout, /--uninstall/);
});

test('read-only install directory maps to PERMISSION_DENIED without leaking a lock', async (t) => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    t.skip('root ignores directory permissions');
    return;
  }
  const ctx = await tempEnv('readonly');
  await fs.chmod(ctx.appDir, 0o555);
  try {
    const r = cli(installArgs(ctx), ctx.env);
    assert.equal(r.status, 13, `stderr: ${r.stderr}\nstdout: ${r.stdout}`);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.code, 'PERMISSION_DENIED');
    assert.match(r.json.error.message, /couldn't be installed/);
    assert.match(r.json.error.message, /permission/);
    assert.equal(await exists(ctx.target), false);
    assert.equal(await exists(ctx.lock), false, 'lock must be released after a permission failure');
  } finally {
    await fs.chmod(ctx.appDir, 0o755);
  }
});

/* ------------------------------------------------------------------ */
/* Ximi.app launcher                                                   */
/* ------------------------------------------------------------------ */

test('Ximi.app launcher starts the bundled server, serves the UI, and stops on SIGTERM', async (t) => {
  if (!HAS_CURL) {
    t.skip('curl not available');
    return;
  }
  const ctx = await tempEnv('app-launch');
  const port = await freePort();
  const launcher = path.join(PAYLOAD, 'Contents', 'MacOS', 'Ximi');
  const logDir = path.join(ctx.dir, 'logs');
  const child = spawn(launcher, [], {
    env: {
      PATH: process.env.PATH,
      HOME: ctx.home,
      PORT: String(port),
      XIMI_NO_OPEN: '1',
      XIMI_NO_GUI: '1',
      XIMI_NODE: NODE,
      XIMI_LOG_DIR: logDir,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  try {
    const health = await waitForHealth(port);
    assert.equal(health.ok, true);
    assert.equal(health.app, 'Ximi');
    assert.equal(health.version, VERSION);

    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /Ximi/);
    const config = await (await fetch(`http://127.0.0.1:${port}/api/config`)).json();
    assert.equal(config.version, VERSION);
    assert.ok(await exists(path.join(logDir, 'server.log')));

    // A second launch reuses the running server and exits 0 without starting another.
    const second = spawnSync(launcher, [], {
      env: {
        PATH: process.env.PATH,
        HOME: ctx.home,
        PORT: String(port),
        XIMI_NO_OPEN: '1',
        XIMI_NO_GUI: '1',
        XIMI_NODE: NODE,
        XIMI_LOG_DIR: logDir,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(second.status, 0, second.stderr);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), delay(4000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  assert.equal(child.exitCode === null ? null : child.exitCode, 0, `stderr: ${stderr}`);

  // The bundled server must be gone once the launcher exits.
  let down = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (!res.ok) down = true;
    } catch {
      down = true;
    }
    if (down) break;
    await delay(100);
  }
  assert.equal(down, true, 'server should stop when the launcher exits');
});
