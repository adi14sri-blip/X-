#!/usr/bin/env node
// Ximi — app.asar static scanner.
// Usage: node scripts/scan-asar.mjs <path-to-app.asar> [out.json]
// Produces aggregate findings only: no bundled source code is written to the report.

import fs from 'node:fs/promises';
import path from 'node:path';

const asarPath = process.argv[2];
const outPath = process.argv[3] || 'data/asar-report.json';
if (!asarPath) {
  console.error('Usage: node scripts/scan-asar.mjs <app.asar> [out.json]');
  process.exit(1);
}

const fd = await fs.open(asarPath, 'r');
const stat = await fd.stat();

async function readAt(offset, length) {
  const buf = Buffer.alloc(length);
  await fd.read(buf, 0, length, offset);
  return buf;
}

const pre = await readAt(0, 16);
const headerPickleSize = pre.readUInt32LE(4);
const headerStringSize = pre.readUInt32LE(12);
const header = JSON.parse((await readAt(16, headerStringSize)).toString('utf8'));
const base = 8 + headerPickleSize;

const files = [];
function walk(node, prefix = '') {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const full = prefix + name;
    if (entry.files) walk(entry, full + '/');
    else {
      files.push({
        path: full,
        size: Number(entry.size || 0),
        offset: entry.offset !== undefined ? Number(entry.offset) : null,
        unpacked: Boolean(entry.unpacked),
        executable: Boolean(entry.executable),
      });
    }
  }
}
walk(header);

const extOf = (p) => {
  const base = p.split('/').pop() || '';
  return base.includes('.') ? base.split('.').pop().toLowerCase() : '(none)';
};

const fileTypes = {};
const topDirs = {};
const sizeByExt = {};
for (const f of files) {
  const e = extOf(f.path);
  fileTypes[e] = (fileTypes[e] || 0) + 1;
  sizeByExt[e] = (sizeByExt[e] || 0) + f.size;
  const top = f.path.includes('/') ? f.path.split('/')[0] : '(root)';
  topDirs[top] = (topDirs[top] || 0) + 1;
}

const totalBytes = files.reduce((a, f) => a + f.size, 0);
const unpackedCount = files.filter((f) => f.unpacked).length;

// ---------- read package.json ----------
let pkg = {};
const pkgFile = files.find((f) => f.path === 'package.json' && f.offset !== null);
if (pkgFile) {
  try {
    pkg = JSON.parse((await readAt(base + pkgFile.offset, pkgFile.size)).toString('utf8'));
  } catch { /* ignore */ }
}

// ---------- scan text files ----------
const TEXT_EXT = new Set(['js', 'mjs', 'cjs', 'json', 'ts', 'html', 'css', 'md', 'txt', 'vue', 'map']);
const MAX_SCAN_SIZE = 24 * 1024 * 1024;

const urlCounts = new Map();
const ipCounts = new Map();
const envCounts = new Map();
const ipcCounts = new Map();
const scannedFiles = [];
let scannedBytes = 0;

const API_PATTERNS = {
  'safeStorage (OS keychain)': /\bsafeStorage\b/g,
  'keytar / keychain': /\bkeytar\b|keychain/gi,
  'shell.openExternal': /\bshell\.openExternal\b/g,
  'contextBridge': /\bcontextBridge\b/g,
  'ipcRenderer': /\bipcRenderer\b/g,
  'ipcMain': /\bipcMain\b/g,
  'autoUpdater': /\bautoUpdater\b/g,
  'child_process': /\bchild_process\b/g,
  'execSync / exec(': /\bexecSync\b|\bexec\s*\(/g,
  'execFile / spawn / fork': /\bexecFile\b|\.spawn\s*\(|\bfork\s*\(/g,
  'eval / new Function': /\beval\s*\(|\bnew Function\b/g,
  'process.env': /\bprocess\.env\b/g,
  'webSecurity': /\bwebSecurity\b/g,
  'nodeIntegration': /\bnodeIntegration\b/g,
  'contextIsolation': /\bcontextIsolation\b/g,
  'sandbox': /\bsandbox\b/g,
  'setPermissionRequestHandler': /\bsetPermissionRequestHandler\b/g,
  'protocol.handle': /\bprotocol\.handle\b/g,
  'utilityProcess': /\butilityProcess\b/g,
  'loadURL': /\bloadURL\b/g,
  'setWindowOpenHandler': /\bsetWindowOpenHandler\b/g,
  'will-navigate': /will-navigate/g,
  'webRequest': /\bwebRequest\b/g,
  'net.request': /\bnet\.request\b/g,
  'clipboard': /\bclipboard\b/g,
  'desktopCapturer': /\bdesktopCapturer\b/g,
};
const apiCounts = Object.fromEntries(Object.keys(API_PATTERNS).map((k) => [k, 0]));

const SECRET_PATTERNS = {
  'AWS access key': /(?<![A-Za-z0-9+/=])AKIA[0-9A-Z]{16}(?![A-Za-z0-9+/=])/g,
  'GitHub token': /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/g,
  'sk- style API key': /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  'Private key block': /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
  'JWT-like token': /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  'Slack token': /xox[baprs]-[A-Za-z0-9-]{10,}/g,
  'Google API key': /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
};
const secretCounts = Object.fromEntries(Object.keys(SECRET_PATTERNS).map((k) => [k, 0]));

const URL_RE = /\bhttps?:\/\/[^\s"'`<>\\\\)\]}]+/g;
const IP_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const ENV_RE = /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\])/g;
const IPC_RE = /(?:ipcRenderer|ipcMain|ipcRendererInternal)\.(?:invoke|send|on|handle|once|sendSync)\(\s*["'`]([^"'`]{1,120})["'`]/g;
const OBFUSCATION_RE = /_0x[0-9a-f]{4,}/g;
const obfuscatedFiles = [];

const inc = (map, key) => map.set(key, (map.get(key) || 0) + 1);

for (const f of files) {
  const ext = extOf(f.path);
  if (f.unpacked || f.offset === null || !TEXT_EXT.has(ext) || f.size > MAX_SCAN_SIZE) continue;
  let text;
  try {
    text = (await readAt(base + f.offset, f.size)).toString('utf8');
  } catch {
    continue;
  }
  scannedFiles.push({ path: f.path, size: f.size, ext });
  scannedBytes += f.size;

  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0].replace(/[.,;:]+$/, '');
    inc(urlCounts, raw);
  }
  for (const m of text.matchAll(IP_RE)) {
    const ip = m[0];
    if (!ip.startsWith('0.') && !ip.startsWith('127.') && ip !== '255.255.255.255') inc(ipCounts, ip);
  }
  for (const m of text.matchAll(ENV_RE)) inc(envCounts, m[1] || m[2]);
  for (const m of text.matchAll(IPC_RE)) {
    const channel = m[1];
    if (/^[A-Za-z0-9_.:\-\/]{2,100}$/.test(channel)) inc(ipcCounts, channel);
  }
  const obf = text.match(OBFUSCATION_RE);
  if (obf && obf.length >= 25) obfuscatedFiles.push({ path: f.path, size: f.size, matches: obf.length });
  for (const [label, re] of Object.entries(API_PATTERNS)) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) apiCounts[label] += m.length;
  }
  for (const [label, re] of Object.entries(SECRET_PATTERNS)) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) secretCounts[label] += m.length;
  }
}

function domainOf(url) {
  try { return new URL(url).hostname; } catch { return null; }
}

const domainCounts = new Map();
for (const [url, count] of urlCounts) {
  const d = domainOf(url);
  if (d) domainCounts.set(d, (domainCounts.get(d) || 0) + count);
}

const REFERENCE_DOMAINS = new Set([
  'www.w3.org', 'w3.org', 'json-schema.org', 'schema.org', 'reactjs.org', 'react.dev',
  'vuejs.org', 'github.com', 'raw.githubusercontent.com', 'npmjs.com', 'www.npmjs.com',
  'developer.mozilla.org', 'developer.apple.com', 'electronjs.org', 'www.electronjs.org',
  'nodejs.org', 'tc39.es', 'tools.ietf.org', 'datatracker.ietf.org', 'creativecommons.org',
  'opensource.org', 'spdx.org', 'unicode.org', 'www.unicode.org', 'ietf.org',
  'www.apache.org', 'apache.org', 'codemirror.net', 'example.com', 'gateway.example.com',
  'www.kitware.com', 'kitware.com', 'feross.org', 'rive.app', 'scripts.sil.org', 'purl.org',
  'schemas.openxmlformats.org', 'schemas.microsoft.com', 'schemas.khronos.org',
  'hgdownload.soe.ucsc.edu', 'www.gnu.org', 'gnu.org', 'opensource.cirrus.com',
]);

const sortDesc = (map, limit) =>
  [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);

const endpoints = [...urlCounts.entries()]
  .map(([url, count]) => ({ url, count, domain: domainOf(url) }))
  .filter((u) => u.domain && !u.url.includes('${'))
  .sort((a, b) => b.count - a.count || a.url.localeCompare(b.url));

const interestingEndpoints = endpoints
  .filter((u) => !REFERENCE_DOMAINS.has(u.domain))
  .slice(0, 80);

const targetEndpoints = endpoints
  .filter((u) => /(kimi|moonshot)/i.test(u.domain) || (!REFERENCE_DOMAINS.has(u.domain) && /\/(api|v1|v2)\//i.test(u.url)))
  .slice(0, 80);

const packageDeps = Object.keys(pkg.dependencies || {}).sort();

const report = {
  generatedAt: new Date().toISOString(),
  source: path.resolve(asarPath),
  archive: {
    bytes: stat.size,
    totalFiles: files.length,
    totalUnpackedFiles: files.filter((f) => f.unpacked).length,
    totalBytes,
    unpacked: unpackedCount,
    fileTypes,
    sizeByExt,
    topDirs,
  },
  package: {
    name: pkg.name || null,
    version: pkg.version || null,
    main: pkg.main || null,
    author: pkg.author || null,
    description: pkg.description || null,
    dependenciesCount: packageDeps.length,
    dependencies: packageDeps,
  },
  scan: {
    scannedFiles: scannedFiles.length,
    scannedBytes,
    uniqueUrls: urlCounts.size,
    uniqueDomains: domainCounts.size,
    uniqueIps: ipCounts.size,
    uniqueEnvVars: envCounts.size,
    uniqueIpcChannels: ipcCounts.size,
  },
  domains: sortDesc(domainCounts, 40).map(([domain, count]) => ({ domain, count })),
  endpoints: interestingEndpoints,
  targetEndpoints,
  allUrlsTop: endpoints.slice(0, 60),
  obfuscatedFiles: obfuscatedFiles.sort((a, b) => b.matches - a.matches).slice(0, 15),
  ips: sortDesc(ipCounts, 30).map(([ip, count]) => ({ ip, count })),
  envVars: sortDesc(envCounts, 120).map(([name, count]) => ({ name, count })),
  ipcChannels: sortDesc(ipcCounts, 150).map(([channel, count]) => ({ channel, count })),
  apiCounts: Object.entries(apiCounts).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
  secretIndicators: Object.entries(secretCounts).map(([name, count]) => ({ name, count })),
  largestFiles: [...files].sort((a, b) => b.size - a.size).slice(0, 20).map((f) => ({ path: f.path, size: f.size })),
  largestScannedFiles: [...scannedFiles].sort((a, b) => b.size - a.size).slice(0, 20),
  files: files.map((f) => ({ path: f.path, size: f.size, unpacked: f.unpacked })),
};

await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
await fs.writeFile(outPath, JSON.stringify(report, null, 2));
console.log(`Ximi ASAR scan complete: ${files.length} files, ${scannedFiles.length} scanned, ${endpoints.length} URLs, ${domainCounts.size} domains`);
console.log(`Report written to ${outPath}`);
await fd.close();
