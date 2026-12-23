#!/usr/bin/env node
// Ximi — zero-dependency analysis workbench server.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function readJson(name, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}

function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function inlineMd(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function mdToHtml(md) {
  const lines = md.split('\n');
  const out = [];
  let inCode = false;
  let inList = false;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${inlineMd(para.join(' '))}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  for (const line of lines) {
    if (line.startsWith('```')) {
      flushPara();
      closeList();
      if (inCode) {
        out.push('</code></pre>');
        inCode = false;
      } else {
        out.push('<pre class="report-code"><code>');
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      out.push(escapeHtml(line) + '\n');
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushPara();
      closeList();
      const level = h[1].length;
      out.push(`<h${level}>${inlineMd(h[2])}</h${level}>`);
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      flushPara();
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${inlineMd(li[1])}</li>`);
      continue;
    }
    if (!line.trim()) {
      flushPara();
      closeList();
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  flushPara();
  closeList();
  if (inCode) out.push('</code></pre>');
  return out.join('\n');
}

function buildFindings(program, asar) {
  const findings = [...(program.findings || [])];
  if (asar) {
    const obf = asar.obfuscatedFiles || [];
    if (obf.length) {
      const top = obf[0];
      findings.push({
        severity: 'warning',
        tag: 'app.asar',
        title: 'Main-process JavaScript is heavily obfuscated',
        detail: `${obf.length}+ files contain obfuscator-style _0x identifiers; ${top.path} alone has ${top.matches.toLocaleString()} matches. Deobfuscation is required before meaningful review of the main process logic.`,
      });
    }
    const secretHits = (asar.secretIndicators || []).filter((s) => s.count > 0);
    findings.push({
      severity: secretHits.length ? 'warning' : 'info',
      title: secretHits.length
        ? 'Potential secret-like literals detected in app.asar'
        : 'No obvious hard-coded secret patterns found',
      detail: secretHits.length
        ? secretHits.map((s) => `${s.name}: ${s.count}`).join('; ')
        : 'Static regex scan of bundled JS/JSON found no AWS keys, GitHub tokens, JWTs, private key blocks, or similar patterns. This is not proof of absence.',
      tag: 'app.asar',
    });
  }
  return findings;
}

function buildSummary(program, asar) {
  const realFunctions = (program.functions || []).filter((f) => f.kind === 'real').length;
  const importThunks = (program.functions || []).filter((f) => f.kind === 'import').length;
  return {
    target: program.target,
    counts: {
      functions: (program.functions || []).length,
      realFunctions,
      importThunks,
      imports: (program.imports || []).length,
      strings: (program.strings || []).length,
      segments: (program.segments || []).length,
      asarFiles: asar?.archive?.totalFiles ?? 0,
      asarBytes: asar?.archive?.totalBytes ?? 0,
      asarJsFiles: asar?.archive?.fileTypes?.js ?? 0,
      domains: asar?.scan?.uniqueDomains ?? 0,
      urls: asar?.scan?.uniqueUrls ?? 0,
      endpoints: asar?.endpoints?.length ?? 0,
      envVars: asar?.scan?.uniqueEnvVars ?? 0,
      ipcChannels: asar?.scan?.uniqueIpcChannels ?? 0,
      dependencies: asar?.package?.dependenciesCount ?? 0,
    },
    findings: buildFindings(program, asar),
    binaries: program.binaries || [],
    pipeline: program.pipeline || [],
    asar: asar ? {
      package: asar.package,
      archive: asar.archive,
      scan: asar.scan,
      topDomains: (asar.domains || []).slice(0, 8),
      apiCounts: (asar.apiCounts || []).slice(0, 8),
      secretIndicators: asar.secretIndicators || [],
    } : null,
  };
}

function buildReport(program, asar) {
  const t = program.target || {};
  const findings = buildFindings(program, asar);
  const lines = [];
  lines.push('# Ximi reverse engineering report');
  lines.push('');
  lines.push(`**Target:** ${t.app || 'Kimi'} — ${t.name || 'binary'}`);
  lines.push(`**Bundle:** \`${t.bundleId || 'n/a'}\` · **Version:** ${t.version || 'n/a'}`);
  lines.push(`**Architecture:** ${t.language || 'n/a'} · **Format:** ${t.format || 'n/a'}`);
  lines.push(`**Binary SHA-256:** \`${t.sha256 || 'n/a'}\``);
  lines.push('');
  lines.push('## Executive summary');
  lines.push('');
  lines.push('- The Kimi main executable is a standard Electron launcher stub, not the application logic.');
  lines.push('- The launcher enables `ELECTRON_RUN_AS_NODE` dispatch via the Electron `RunAsNode` fuse check.');
  lines.push('- Application logic and UI are bundled inside `app.asar` as JavaScript.');
  lines.push('- The app is signed and notarized by Beijing Moonshot Technology Co., Ltd.');
  lines.push('');
  lines.push('## Key findings');
  lines.push('');
  for (const f of findings) {
    lines.push(`- **[${String(f.severity || 'info').toUpperCase()}] ${f.title}** — ${f.detail}`);
  }
  lines.push('');
  lines.push('## Native binary analysis (Ghidra)');
  lines.push('');
  lines.push(`- Functions discovered: ${(program.functions || []).length}`);
  lines.push(`- Imports: ${(program.imports || []).length}`);
  lines.push(`- Exports: ${(program.exports || []).length}`);
  lines.push(`- Segments: ${(program.segments || []).length}`);
  lines.push('');
  lines.push('### Functions');
  lines.push('');
  for (const fn of program.functions || []) {
    lines.push(`- \`0x${String(fn.address).replace(/^0x/, '')}\` **${fn.name}** (${fn.kind})`);
  }
  lines.push('');
  lines.push('### Launcher pseudocode');
  lines.push('');
  lines.push('```c');
  const entry = (program.functions || []).find((f) => f.name === 'entry');
  lines.push(entry?.decompiled || '// decompilation unavailable');
  lines.push('```');
  lines.push('');
  if (asar) {
    lines.push('## app.asar analysis');
    lines.push('');
    lines.push(`- Bundled files: ${asar.archive.totalFiles} (${(asar.archive.totalBytes / 1e6).toFixed(1)} MB)`);
    lines.push(`- JavaScript files: ${asar.archive.fileTypes?.js ?? 0}`);
    lines.push(`- npm package: \`${asar.package.name}\` v${asar.package.version} (${asar.package.dependenciesCount} runtime dependencies)`);
    lines.push(`- Unique URLs: ${asar.scan.uniqueUrls} across ${asar.scan.uniqueDomains} domains`);
    lines.push(`- IPC channels identified: ${asar.scan.uniqueIpcChannels}`);
    lines.push(`- Environment variables referenced: ${asar.scan.uniqueEnvVars}`);
    lines.push('');
    lines.push('### Top domains');
    lines.push('');
    for (const d of (asar.domains || []).slice(0, 15)) lines.push(`- \`${d.domain}\` — ${d.count} references`);
    lines.push('');
    lines.push('### Interesting endpoints');
    lines.push('');
    for (const e of (asar.endpoints || []).slice(0, 25)) lines.push(`- \`${e.url}\` — ${e.count} references`);
    lines.push('');
    lines.push('### Capability signals');
    lines.push('');
    for (const a of asar.apiCounts || []) lines.push(`- ${a.name}: ${a.count}`);
    lines.push('');
    lines.push('### Obfuscated bundles');
    lines.push('');
    for (const o of asar.obfuscatedFiles || []) lines.push(`- \`${o.path}\` — ${o.matches.toLocaleString()} obfuscator-style identifiers (${(o.size / 1e6).toFixed(1)} MB)`);
    lines.push('');
    lines.push('### Secret-like indicators');
    lines.push('');
    for (const s of asar.secretIndicators || []) lines.push(`- ${s.name}: ${s.count}`);
    lines.push('');
    if ((asar.targetEndpoints || []).length) {
      lines.push('### Kimi / API endpoints');
      lines.push('');
      for (const e of asar.targetEndpoints.slice(0, 25)) lines.push(`- \`${e.url}\` — ${e.count} references`);
      lines.push('');
    }
  }
  lines.push('## Reproduction pipeline');
  lines.push('');
  lines.push('```bash');
  lines.push('# 1. Extract the Mach-O launcher from the DMG');
  lines.push('hdiutil attach -readonly -nobrowse -mountpoint /tmp/kimi_mnt ~/Downloads/kimi_3.2.25.dmg');
  lines.push('cp "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/MacOS/Kimi" ./Kimi');
  lines.push('');
  lines.push('# 2. Re-run Ghidra headless export');
  lines.push('bash scripts/run-ghidra.sh ./Kimi data/program.json');
  lines.push('');
  lines.push('# 3. Re-scan the Electron app bundle');
  lines.push('node scripts/scan-asar.mjs "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/Resources/app.asar" data/asar-report.json');
  lines.push('```');
  lines.push('');
  lines.push('## Notes & limitations');
  lines.push('');
  lines.push('- Ximi analyzes a local copy of the Kimi distribution for research and interoperability. It does not redistribute Kimi assets or code.');
  lines.push('- Static ASAR regex scanning shows indicators, not proof of vulnerability or malicious behavior.');
  lines.push('- The KimiInstaller binary has not been included in the native findings yet; run the Ghidra pipeline on it to extend coverage.');
  lines.push('');
  return lines.join('\n');
}

async function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function serveStatic(res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  } catch {
    try {
      const data = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(data);
    } catch {
      res.writeHead(404); res.end('Not found');
    }
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = url.pathname;

    if (p === '/api/health') return sendJson(res, 200, { ok: true, app: 'Ximi', time: new Date().toISOString() });

    if (p === '/api/program') {
      const program = await readJson('program.json');
      if (!program) return sendJson(res, 404, { error: 'program.json not found' });
      return sendJson(res, 200, program);
    }

    if (p === '/api/asar') {
      const asar = await readJson('asar-report.json');
      if (!asar) return sendJson(res, 404, { error: 'asar-report.json not found — run scripts/scan-asar.mjs first' });
      return sendJson(res, 200, asar);
    }

    if (p === '/api/overview') {
      const [program, asar] = await Promise.all([readJson('program.json'), readJson('asar-report.json')]);
      if (!program) return sendJson(res, 404, { error: 'program.json not found' });
      return sendJson(res, 200, buildSummary(program, asar));
    }

    if (p === '/api/report.md' || p === '/api/report') {
      const [program, asar] = await Promise.all([readJson('program.json'), readJson('asar-report.json')]);
      if (!program) return sendJson(res, 404, { error: 'program.json not found' });
      const markdown = buildReport(program, asar);
      if (p === '/api/report.md') {
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="ximi-report.md"',
        });
        return res.end(markdown);
      }
      return sendJson(res, 200, { markdown, html: mdToHtml(markdown) });
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API route' });
    return serveStatic(res, p);
  } catch (err) {
    console.error('[ximi] error', err);
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Ximi — Kimi RE Workbench`);
  console.log(`  http://localhost:${PORT}\n`);
});
