#!/usr/bin/env node
// Build script for the Ximi macOS app payload and Ximi Installer.app.
// Zero npm dependencies; uses only Node built-ins plus macOS hdiutil/ditto when
// creating distributable archives. On other platforms it still builds both
// .app bundles (and can skip DMG/zip).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER_SRC = path.join(ROOT, 'installer');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
export const VERSION = PKG.version;

const log = (quiet, ...args) => {
  if (!quiet) console.log(...args);
};

async function exists(p) {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function writeFile(file, data, mode) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, data);
  if (mode) await fsp.chmod(file, mode);
}

async function renderTemplate(file, vars) {
  const text = await fsp.readFile(file, 'utf8');
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => (key in vars ? String(vars[key]) : match));
}

async function copyTree(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.cp(src, dest, { recursive: true, dereference: true, force: true });
}

/* ------------------------------------------------------------------ */
/* Ximi.app (payload)                                                  */
/* ------------------------------------------------------------------ */

export async function buildPayloadApp(outDir) {
  const app = path.join(outDir, 'Ximi.app');
  await fsp.rm(app, { recursive: true, force: true });
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources', 'app');
  const vars = { VERSION, BUILD: VERSION };

  await writeFile(
    path.join(contents, 'Info.plist'),
    await renderTemplate(path.join(INSTALLER_SRC, 'payload', 'app-Info.plist.tmpl'), vars),
  );
  await writeFile(path.join(contents, 'PkgInfo'), 'APPL????');

  // Launcher
  await copyTree(path.join(INSTALLER_SRC, 'payload', 'launcher.sh'), path.join(contents, 'MacOS', 'Ximi'));
  await fsp.chmod(path.join(contents, 'MacOS', 'Ximi'), 0o755);

  // Bundled web app (the same zero-dependency server as the repo).
  await writeFile(
    path.join(resources, 'package.json'),
    JSON.stringify(
      {
        name: 'ximi',
        version: VERSION,
        private: true,
        type: 'module',
        description: PKG.description,
        scripts: { start: 'node server.mjs' },
        engines: PKG.engines,
      },
      null,
      2,
    ) + '\n',
  );
  await copyTree(path.join(ROOT, 'server.mjs'), path.join(resources, 'server.mjs'));
  await copyTree(path.join(ROOT, 'lib'), path.join(resources, 'lib'));
  await copyTree(path.join(ROOT, 'public'), path.join(resources, 'public'));
  for (const extra of ['README.md', 'LICENSE', 'LICENSE.md']) {
    if (await exists(path.join(ROOT, extra))) {
      await copyTree(path.join(ROOT, extra), path.join(resources, extra));
    }
  }
  return app;
}

/* ------------------------------------------------------------------ */
/* Ximi Installer.app                                                  */
/* ------------------------------------------------------------------ */

export async function buildInstallerApp(outDir, payloadApp) {
  const app = path.join(outDir, 'Ximi Installer.app');
  await fsp.rm(app, { recursive: true, force: true });
  const contents = path.join(app, 'Contents');
  const vars = { VERSION, BUILD: VERSION };

  await writeFile(
    path.join(contents, 'Info.plist'),
    await renderTemplate(path.join(INSTALLER_SRC, 'app', 'installer-Info.plist.tmpl'), vars),
  );
  await writeFile(path.join(contents, 'PkgInfo'), 'APPL????');

  await copyTree(path.join(INSTALLER_SRC, 'app', 'launcher.sh'), path.join(contents, 'MacOS', 'Ximi Installer'));
  await fsp.chmod(path.join(contents, 'MacOS', 'Ximi Installer'), 0o755);

  await copyTree(path.join(INSTALLER_SRC, 'install.mjs'), path.join(contents, 'Resources', 'install.mjs'));
  await fsp.chmod(path.join(contents, 'Resources', 'install.mjs'), 0o755);

  // Embedded payload, mirroring the Kimi Installer layout (Contents/Helpers).
  await copyTree(payloadApp, path.join(contents, 'Helpers', 'Ximi.app'));
  return app;
}

/* ------------------------------------------------------------------ */
/* archives (best-effort, macOS tools)                                 */
/* ------------------------------------------------------------------ */

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}

export async function buildZip(outDir, installerApp) {
  const zipPath = path.join(outDir, `Ximi-Installer-${VERSION}.zip`);
  await fsp.rm(zipPath, { force: true });
  if (process.platform === 'darwin' && run('which', ['ditto']).status === 0) {
    const r = run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', installerApp, zipPath]);
    if (r.status === 0 && (await exists(zipPath))) return zipPath;
  }
  if (run('which', ['zip']).status === 0) {
    const r = run('zip', ['-qr', zipPath, path.basename(installerApp)], { cwd: path.dirname(installerApp) });
    if (r.status === 0 && (await exists(zipPath))) return zipPath;
  }
  log(true, 'Could not create zip (ditto/zip unavailable).');
  return null;
}

export async function buildDmg(outDir, { installerApp, payloadApp }) {
  if (process.platform !== 'darwin' || run('which', ['hdiutil']).status !== 0) return null;
  const stage = path.join(outDir, '.dmg-stage');
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });
  await copyTree(installerApp, path.join(stage, 'Ximi Installer.app'));
  await copyTree(payloadApp, path.join(stage, 'Ximi.app'));
  await fsp.symlink('/Applications', path.join(stage, 'Applications'));
  await fsp.writeFile(
    path.join(stage, 'README.txt'),
    [
      `Ximi ${VERSION} — macOS installer`,
      '',
      '1. Double-click "Ximi Installer" to install Ximi into /Applications.',
      '2. Ximi opens in your browser when installation finishes.',
      '   (You can also drag "Ximi" to Applications yourself.)',
      '',
      'Requirements: macOS 12 or newer and Node.js 20 or newer (https://nodejs.org).',
      'If macOS blocks an unsigned build: right-click the app > Open, or run',
      '  xattr -dr com.apple.quarantine "/Applications/Ximi Installer.app"',
      '',
      'OpenRouter / FreeAI / NVIDIA keys are added in Ximi Settings, or placed in',
      '~/.ximi.env with chmod 600. No keys are bundled and Ximi sends no telemetry.',
      '',
    ].join('\n'),
  );
  const dmgPath = path.join(outDir, `Ximi-${VERSION}.dmg`);
  await fsp.rm(dmgPath, { force: true });
  const r = run('hdiutil', ['create', '-volname', `Ximi ${VERSION}`, '-srcfolder', stage, '-ov', '-format', 'UDZO', dmgPath]);
  await fsp.rm(stage, { recursive: true, force: true });
  if (r.status !== 0 || !(await exists(dmgPath))) {
    log(true, `hdiutil failed: ${(r.stderr || r.stdout || '').trim().slice(0, 300)}`);
    return null;
  }
  return dmgPath;
}

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

export async function build({ outDir = path.join(ROOT, 'dist'), dmg = true, zip = true, quiet = false } = {}) {
  const out = path.resolve(outDir);
  await fsp.mkdir(out, { recursive: true });

  // Remove only artifacts this script owns, so a custom out dir with other
  // files is never wiped.
  for (const name of await fsp.readdir(out)) {
    if (
      name === 'Ximi.app' ||
      name === 'Ximi Installer.app' ||
      name === '.dmg-stage' ||
      /^Ximi-.*\.(dmg|zip)$/.test(name)
    ) {
      await fsp.rm(path.join(out, name), { recursive: true, force: true });
    }
  }

  const payloadApp = await buildPayloadApp(out);
  const installerApp = await buildInstallerApp(out, payloadApp);
  log(quiet, `Built payload   ${path.relative(process.cwd(), payloadApp) || payloadApp}`);
  log(quiet, `Built installer ${path.relative(process.cwd(), installerApp) || installerApp}`);

  const artifacts = { outDir: out, version: VERSION, payloadApp, installerApp, dmg: null, zip: null, sha256: {}, quiet };
  if (zip) {
    artifacts.zip = await buildZip(out, installerApp);
    if (artifacts.zip) {
      artifacts.sha256[path.basename(artifacts.zip)] = await sha256File(artifacts.zip);
      log(quiet, `Built zip       ${artifacts.zip}`);
    }
  }
  if (dmg) {
    artifacts.dmg = await buildDmg(out, { installerApp, payloadApp });
    if (artifacts.dmg) {
      artifacts.sha256[path.basename(artifacts.dmg)] = await sha256File(artifacts.dmg);
      log(quiet, `Built dmg       ${artifacts.dmg}`);
    } else if (process.platform !== 'darwin') {
      log(quiet, 'Skipped DMG (hdiutil is macOS-only).');
    }
  }
  return artifacts;
}

function parseBuildArgs(argv) {
  const opts = { outDir: path.join(ROOT, 'dist'), dmg: true, zip: true, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out') opts.outDir = path.resolve(argv[++i] || '');
    else if (arg === '--no-dmg') opts.dmg = false;
    else if (arg === '--no-zip') opts.zip = false;
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node installer/build.mjs [--out <dir>] [--no-dmg] [--no-zip] [--quiet]');
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  return opts;
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  build(parseBuildArgs(process.argv.slice(2))).then(
    (artifacts) => {
      if (!artifacts.quiet) {
        for (const [name, hash] of Object.entries(artifacts.sha256)) console.log(`sha256 ${hash}  ${name}`);
      }
    },
    (err) => {
      console.error(err?.stack || err);
      process.exitCode = 1;
    },
  );
}
