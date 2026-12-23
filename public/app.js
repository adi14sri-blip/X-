const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const VIEW_LABELS = {
  overview: 'Overview',
  binaries: 'Binaries',
  functions: 'Functions',
  asar: 'app.asar',
  report: 'Report',
};
const VIEWS = Object.keys(VIEW_LABELS);

const state = {
  program: null,
  asar: null,
  overview: null,
  report: null,
  view: 'overview',
  activeFn: '100000460',
  fnKind: 'all',
  fnQuery: '',
  fileQuery: '',
  filePage: 1,
  filesPerPage: 40,
};

const content = $('#content');

/* ---------------- helpers ---------------- */

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const fmtNum = (n) => Number(n || 0).toLocaleString('en-US');

function fmtBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function shortAddr(addr) {
  const raw = String(addr || '').replace(/^0x/i, '');
  return `0x${raw.replace(/^0+/, '') || '0'}`;
}

function truncateMiddle(str, max = 46) {
  const s = String(str);
  if (s.length <= max) return s;
  return `${s.slice(0, max / 2 - 1)}…${s.slice(-max / 2 + 1)}`;
}

function highlightC(code) {
  return esc(code)
    .replace(/(\/\*[\s\S]*?\*\/|\/\/[^\n]*)/g, '<span class="tok-comment">$1</span>')
    .replace(/("(?:[^"\\]|\\.)*")/g, '<span class="tok-string">$1</span>')
    .replace(/\b(void|int|char|undefined8|undefined4|undefined1|stat|FILE|return|if|else|while|for)\b/g, '<span class="tok-key">$1</span>')
    .replace(/\b(_?[A-Za-z_][A-Za-z0-9_]*)\s*(?=\()/g, '<span class="tok-fn">$1</span>');
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

/* ---------------- boot & routing ---------------- */

async function boot() {
  try {
    const [program, asar, overview] = await Promise.all([
      fetchJson('/api/program'),
      fetchJson('/api/asar').catch(() => null),
      fetchJson('/api/overview').catch(() => null),
    ]);
    state.program = program;
    state.asar = asar;
    state.overview = overview;

    const navFns = $('#nav-functions');
    const navAsar = $('#nav-asar');
    if (navFns) navFns.textContent = String(program.functions?.length ?? 0);
    if (navAsar) navAsar.textContent = asar ? fmtNum(asar.archive?.totalFiles ?? 0) : '—';

    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.location.hash = btn.dataset.view;
      });
    });

    content.addEventListener('click', onContentClick);
    content.addEventListener('input', onContentInput);

    window.addEventListener('hashchange', syncRoute);
    syncRoute();
  } catch (err) {
    content.innerHTML = `<div class="card panel-card"><h2>Could not load Ximi data</h2><p class="muted">${esc(err.message)}</p></div>`;
  }
}

function syncRoute() {
  const hash = window.location.hash.replace(/^#/, '');
  state.view = VIEWS.includes(hash) ? hash : 'overview';
  $$('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === state.view));
  const crumb = $('#crumb-view');
  if (crumb) crumb.textContent = VIEW_LABELS[state.view];
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function render() {
  if (!state.program) return;
  switch (state.view) {
    case 'overview': renderOverview(); break;
    case 'binaries': renderBinaries(); break;
    case 'functions': renderFunctions(); break;
    case 'asar': renderAsar(); break;
    case 'report': renderReport(); break;
    default: renderOverview();
  }
}

function onContentClick(e) {
  const goto = e.target.closest('[data-goto]');
  if (goto) {
    window.location.hash = goto.dataset.goto;
    return;
  }

  const copy = e.target.closest('[data-copy]');
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copy).then(
      () => toast('Command copied to clipboard'),
      () => toast('Copy failed — select the text manually'),
    );
    return;
  }

  if (state.view === 'functions') {
    const fnRow = e.target.closest('[data-fn]');
    if (fnRow) {
      state.activeFn = fnRow.dataset.fn;
      updateFnList();
      updateFnDetail();
      return;
    }
    const kindBtn = e.target.closest('[data-fn-kind]');
    if (kindBtn) {
      state.fnKind = kindBtn.dataset.fnKind;
      renderFunctions();
      return;
    }
  }

  if (state.view === 'asar') {
    const pageBtn = e.target.closest('[data-file-page]');
    if (pageBtn && !pageBtn.disabled) {
      state.filePage = Number(pageBtn.dataset.filePage);
      const wrap = $('#file-table-wrap');
      if (wrap) wrap.innerHTML = fileTableHtml();
      return;
    }
  }
}

function onContentInput(e) {
  if (e.target.id === 'fn-search') {
    state.fnQuery = e.target.value;
    updateFnList();
    updateFnDetail();
    return;
  }
  if (e.target.id === 'file-search') {
    state.fileQuery = e.target.value;
    state.filePage = 1;
    const wrap = $('#file-table-wrap');
    if (wrap) wrap.innerHTML = fileTableHtml();
  }
}

/* ---------------- overview ---------------- */

function renderOverview() {
  const p = state.program;
  const a = state.asar;
  const o = state.overview || {};
  const counts = o.counts || {};
  const target = p.target;
  const findings = o.findings || p.findings || [];
  const pipeline = o.pipeline || p.pipeline || [];
  const binaries = o.binaries || p.binaries || [];

  const statCards = [
    { label: 'Native functions', value: counts.functions ?? p.functions.length, sub: `${counts.realFunctions ?? 2} with decompiled code · ${counts.importThunks ?? 7} import thunks`, cls: 'accent' },
    { label: 'Imports', value: counts.imports ?? p.imports.length, sub: 'Electron Framework + libSystem', cls: 'cyan' },
    { label: 'app.asar files', value: counts.asarFiles ?? 0, sub: `${fmtBytes(counts.asarBytes ?? 0)} · ${fmtNum(counts.asarJsFiles ?? 0)} JS files`, cls: 'violet' },
    { label: 'Network domains', value: counts.domains ?? 0, sub: `${fmtNum(counts.urls ?? 0)} unique URLs observed`, cls: 'green' },
  ];

  content.innerHTML = `
    <section class="hero card">
      <div class="hero-content">
        <span class="eyebrow">Kimi ${esc(target.version)} · ${esc(target.processor)} · Mach-O</span>
        <h1>Ximi <span class="grad">reverse engineering workbench</span></h1>
        <p>Deconstruct the Kimi desktop distribution. Combine Ghidra native analysis of the Mach-O launcher with static inspection of the Electron <code>app.asar</code> bundle — all in one local workspace.</p>
        <div class="hero-actions">
          <button class="btn btn-primary" data-goto="functions">Inspect functions</button>
          <button class="btn" data-goto="asar">Explore app.asar</button>
          <button class="btn btn-ghost" data-goto="report">Read report</button>
        </div>
      </div>
      <div class="hero-glyph" aria-hidden="true">X</div>
    </section>

    <div class="stat-grid">
      ${statCards.map((s) => `
        <div class="card stat-card ${s.cls}">
          <div class="stat-label">${esc(s.label)}</div>
          <div class="stat-value">${fmtNum(s.value)}</div>
          <div class="stat-sub">${esc(s.sub)}</div>
        </div>`).join('')}
    </div>

    <div class="card pipeline-card">
      <div class="section-title">Analysis pipeline <span class="hint">${pipeline.filter((s) => s.status === 'done').length}/${pipeline.length} stages complete</span></div>
      <div class="pipeline">
        ${pipeline.map((s, i) => `
          <div class="pipe-step">
            <div class="pipe-num">${i + 1}</div>
            <div class="pipe-label">${esc(s.label)}</div>
            <div class="pipe-detail">${esc(s.detail)}</div>
          </div>`).join('')}
      </div>
    </div>

    <div class="two-col">
      <div class="card panel-card">
        <div class="section-title">Key findings <span class="hint">${findings.length} observations</span></div>
        <div class="finding-list">
          ${findings.map((f) => `
            <div class="finding severity-${esc(f.severity || 'info')}">
              <div class="finding-icon">${f.severity === 'warning' ? '!' : f.severity === 'note' ? '◆' : 'i'}</div>
              <div>
                <div class="finding-head">
                  <span class="badge badge-accent">${esc(f.tag || 'finding')}</span>
                  <strong>${esc(f.title)}</strong>
                </div>
                <p>${esc(f.detail)}</p>
              </div>
            </div>`).join('')}
        </div>
      </div>

      <div class="card panel-card">
        <div class="section-title">Target profile</div>
        <dl class="profile-grid">
          <dt>Application</dt><dd>${esc(target.app)} ${esc(target.version)}</dd>
          <dt>Bundle ID</dt><dd>${esc(target.bundleId)}</dd>
          <dt>Format</dt><dd>${esc(target.format)}</dd>
          <dt>Language</dt><dd>${esc(target.language)}</dd>
          <dt>Compiler</dt><dd>${esc(target.compiler)}</dd>
          <dt>Image base</dt><dd>0x${esc(target.imageBase)}</dd>
          <dt>Memory</dt><dd>${fmtBytes(target.memorySize)}</dd>
          <dt>MD5</dt><dd>${esc(target.md5)}</dd>
          <dt>SHA-256</dt><dd>${esc(target.sha256)}</dd>
          <dt>Signing</dt><dd>${target.signed ? 'Developer ID · notarized' : 'unsigned'}</dd>
          <dt>Vendor</dt><dd>${esc(target.vendor)}</dd>
        </dl>
      </div>
    </div>

    <div class="card panel-card" style="margin-bottom:18px">
      <div class="section-title">Distribution artifacts <span class="hint">extracted from kimi_3.2.25.dmg</span></div>
      <div class="artifact-grid">
        ${binaries.map((b) => `
          <div class="artifact-card card">
            <div class="artifact-top">
              <div>
                <div class="artifact-name">${esc(b.name)}</div>
                <div class="artifact-path">${esc(b.path)}</div>
              </div>
              <span class="badge ${b.status === 'analyzed' ? 'badge-green' : b.status === 'pipeline-ready' ? 'badge-cyan' : 'badge'}">${esc(b.status)}</span>
            </div>
            <div class="artifact-summary">${esc(b.summary)}</div>
            <div class="artifact-meta">
              <span class="badge">${esc(b.format)}</span>
              <span class="badge">${fmtBytes(b.size)}</span>
              ${b.functions != null ? `<span class="badge badge-violet">${b.functions} functions</span>` : ''}
              ${b.imports != null ? `<span class="badge">${b.imports} imports</span>` : ''}
            </div>
            ${b.status === 'analyzed' ? `<button class="btn btn-sm" data-goto="functions">Open in Ghidra view</button>` : ''}
          </div>`).join('')}
      </div>
    </div>

    <div class="card panel-card">
      <div class="section-title">Analysis coverage <span class="hint">native + JavaScript</span></div>
      <div class="finding-list">
        <div class="finding severity-info">
          <div class="finding-icon">✓</div>
          <div>
            <div class="finding-head"><span class="badge badge-green">native</span><strong>Ghidra headless export completed</strong></div>
            <p>9 functions, 11 imports, 8 meaningful strings and 9 segments were exported from the Mach-O launcher with AARCH64 Apple Silicon language settings. Two functions were decompiled to C.</p>
          </div>
        </div>
        <div class="finding severity-info">
          <div class="finding-icon">✓</div>
          <div>
            <div class="finding-head"><span class="badge badge-cyan">javascript</span><strong>app.asar statically scanned</strong></div>
            <p>${fmtNum(counts.asarFiles ?? 0)} files indexed; ${fmtNum(counts.asarJsFiles ?? 0)} JavaScript files, ${fmtNum(counts.urls ?? 0)} unique URLs and ${fmtNum(counts.domains ?? 0)} domains aggregated. No bundled source code leaves the local workspace.</p>
          </div>
        </div>
      </div>
    </div>
  `;
}

/* ---------------- binaries ---------------- */

function renderBinaries() {
  const p = state.program;
  const binaries = p.binaries || [];

  content.innerHTML = `
    <div class="view-head">
      <div>
        <h2>Binaries</h2>
        <p>Native Mach-O artifacts extracted from the Kimi DMG. The launcher was imported into Ghidra with language <code>AARCH64:LE:64:AppleSilicon</code>; other binaries are ready for the same pipeline.</p>
      </div>
      <span class="badge badge-green">Ghidra headless ready</span>
    </div>

    <div class="binary-list">
      ${binaries.map((b) => `
        <div class="card binary-card">
          <div>
            <div class="finding-head" style="margin-bottom:4px">
              <h3>${esc(b.name)}</h3>
              <span class="badge ${b.status === 'analyzed' ? 'badge-green' : b.status === 'pipeline-ready' ? 'badge-cyan' : 'badge'}">${esc(b.status)}</span>
            </div>
            <div class="binary-path">${esc(b.path)}</div>
            <p class="binary-summary">${esc(b.summary)}</p>
            <div class="artifact-meta">
              <span class="badge">${esc(b.format)}</span>
              <span class="badge">${fmtBytes(b.size)}</span>
              ${b.sha256 ? `<span class="badge">sha256 ${esc(b.sha256.slice(0, 16))}…</span>` : ''}
            </div>
          </div>
          <div class="binary-side">
            <div class="binary-stats">
              <div class="binary-stat"><b>${b.functions ?? '—'}</b><span>functions</span></div>
              <div class="binary-stat"><b>${b.imports ?? '—'}</b><span>imports</span></div>
            </div>
            ${b.status === 'analyzed'
              ? `<button class="btn btn-primary btn-sm" data-goto="functions">Inspect in Ghidra view</button>`
              : `<button class="btn btn-sm" data-copy="bash scripts/run-ghidra.sh &quot;${esc(b.path)}&quot; data/${esc(b.id)}.json">Copy pipeline command</button>`}
          </div>
        </div>`).join('')}
    </div>

    <div class="card cli-card">
      <div class="section-title">Run the pipeline on another binary <span class="hint">scripts/run-ghidra.sh + scripts/ExportXimi.java</span></div>
      <div class="cli-wrap">
        <pre class="cli-block"><span class="c"># 1. Extract the Mach-O files from the DMG (macOS)</span>
<span class="p">$</span> hdiutil attach -readonly -nobrowse -mountpoint /tmp/kimi_mnt ~/Downloads/kimi_3.2.25.dmg
<span class="p">$</span> mkdir -p ~/Downloads/kimi_extracted
<span class="p">$</span> cp "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/MacOS/Kimi" ~/Downloads/kimi_extracted/Kimi
<span class="p">$</span> cp "/tmp/kimi_mnt/Kimi Installer.app/Contents/MacOS/Kimi Installer" ~/Downloads/kimi_extracted/KimiInstaller

<span class="c"># 2. Analyze a binary with Ghidra headless and export Ximi JSON</span>
<span class="p">$</span> GHIDRA_HOME=/path/to/ghidra bash scripts/run-ghidra.sh ~/Downloads/kimi_extracted/KimiInstaller data/kimi-installer.json

<span class="c"># 3. Scan the Electron app bundle</span>
<span class="p">$</span> node scripts/scan-asar.mjs "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/Resources/app.asar" data/asar-report.json

<span class="c"># 4. Start Ximi</span>
<span class="p">$</span> npm start</pre>
        <div class="artifact-meta">
          <button class="btn btn-sm" data-copy="bash scripts/run-ghidra.sh <binary> data/program.json">Copy Ghidra command</button>
          <button class="btn btn-sm" data-copy="node scripts/scan-asar.mjs <app.asar> data/asar-report.json">Copy ASAR command</button>
        </div>
      </div>
    </div>
  `;
}

/* ---------------- functions ---------------- */

function filteredFunctions() {
  const q = state.fnQuery.trim().toLowerCase();
  return state.program.functions.filter((f) => {
    if (state.fnKind !== 'all' && f.kind !== state.fnKind) return false;
    if (!q) return true;
    return f.name.toLowerCase().includes(q) || String(f.address).toLowerCase().includes(q) || String(f.summary || '').toLowerCase().includes(q);
  });
}

function renderFunctions() {
  const all = state.program.functions;
  const counts = {
    all: all.length,
    real: all.filter((f) => f.kind === 'real').length,
    import: all.filter((f) => f.kind === 'import').length,
  };

  content.innerHTML = `
    <div class="view-head">
      <div>
        <h2>Functions</h2>
        <p>Ghidra-decompiled functions from the Kimi Mach-O launcher. Select a function to view its pseudocode, AArch64 disassembly, callers and callees.</p>
      </div>
      <div class="segmented" role="tablist" aria-label="Function type">
        <button class="seg-btn ${state.fnKind === 'all' ? 'active' : ''}" data-fn-kind="all">All · ${counts.all}</button>
        <button class="seg-btn ${state.fnKind === 'real' ? 'active' : ''}" data-fn-kind="real">Native · ${counts.real}</button>
        <button class="seg-btn ${state.fnKind === 'import' ? 'active' : ''}" data-fn-kind="import">Imports · ${counts.import}</button>
      </div>
    </div>

    <div class="fn-layout">
      <div class="card fn-list-card">
        <div class="search-box">
          <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
          <input id="fn-search" type="search" placeholder="Filter by name or address…" value="${esc(state.fnQuery)}" autocomplete="off" />
        </div>
        <div id="fn-list" class="fn-list"></div>
      </div>
      <div id="fn-detail" class="card fn-detail"></div>
    </div>
  `;

  updateFnList();
  updateFnDetail();
}

function updateFnList() {
  const listEl = $('#fn-list');
  if (!listEl) return;
  const list = filteredFunctions();
  if (!list.some((f) => f.address === state.activeFn) && list.length) {
    state.activeFn = list[0].address;
  }
  if (!list.length) {
    listEl.innerHTML = '<div class="empty-state">No functions match your filter.</div>';
    return;
  }
  listEl.innerHTML = list.map((f) => `
    <button class="fn-row ${f.address === state.activeFn ? 'active' : ''}" data-fn="${esc(f.address)}">
      <span class="kind-dot ${esc(f.kind)}"></span>
      <span class="addr mono">${esc(shortAddr(f.address))}</span>
      <span class="fn-row-name mono">${esc(f.name)}</span>
      <span class="badge ${f.kind === 'real' ? 'badge-accent' : 'badge-cyan'}">${esc(f.kind)}</span>
    </button>`).join('');
}

function updateFnDetail() {
  const el = $('#fn-detail');
  if (!el) return;
  const fn = state.program.functions.find((f) => f.address === state.activeFn);
  if (!fn) {
    el.innerHTML = '<div class="empty-state">Select a function.</div>';
    return;
  }
  const localByAddr = new Map(state.program.functions.map((f) => [f.address, f]));

  const callees = (fn.callees || []).map((c) => {
    const local = localByAddr.get(c.address);
    const inner = `
      <span class="addr">${esc(shortAddr(c.address))}</span>
      <span class="name">${esc(c.name)}</span>
      <span class="badge ${c.external ? 'badge-cyan' : 'badge-green'}" style="margin-left:auto">${c.external ? 'external' : 'local'}</span>`;
    return local
      ? `<button class="call-row" data-fn="${esc(c.address)}">${inner}</button>`
      : `<div class="call-row">${inner}</div>`;
  }).join('') || '<div class="empty-state">No callees recorded.</div>';

  const callers = (fn.callers || []).map((c) => {
    const local = localByAddr.get(c.address);
    const inner = `
      <span class="addr">${esc(shortAddr(c.address))}</span>
      <span class="name">${esc(c.name)}</span>
      <span class="badge badge-green" style="margin-left:auto">local</span>`;
    return local
      ? `<button class="call-row" data-fn="${esc(c.address)}">${inner}</button>`
      : `<div class="call-row">${inner}</div>`;
  }).join('');

  const disasm = fn.disassembly?.length ? `
    <details class="fn-section disasm-details" ${fn.kind === 'real' ? 'open' : ''}>
      <summary>Show AArch64 disassembly · ${fn.disassembly.length} instructions</summary>
      <table class="disasm-table">
        <tbody>
          ${fn.disassembly.map((i) => `<tr><td>${esc(shortAddr(i.address))}</td><td>${esc(i.bytes)}</td><td>${esc(i.instruction)}</td></tr>`).join('')}
        </tbody>
      </table>
    </details>` : '';

  const decompiled = fn.decompiled ? `
    <div class="fn-section">
      <h4>Decompiled pseudocode · Ghidra</h4>
      <pre class="code-block">${highlightC(fn.decompiled)}</pre>
    </div>` : '';

  el.innerHTML = `
    <div class="fn-detail-head">
      <div>
        <div class="fn-addr">${esc(shortAddr(fn.address))} · ${fn.size ? `${fn.size} bytes` : 'thunk'}</div>
        <h3>${esc(fn.name)}</h3>
      </div>
      <div class="artifact-meta">
        <span class="badge ${fn.kind === 'real' ? 'badge-accent' : 'badge-cyan'}">${esc(fn.kind)}</span>
        ${fn.namespace ? `<span class="badge">${esc(fn.namespace)}</span>` : ''}
      </div>
    </div>
    <code class="fn-sig">${esc(fn.signature || fn.name)}</code>
    <p class="fn-summary">${esc(fn.summary || '')}</p>
    ${decompiled}
    ${disasm}
    <div class="fn-section">
      <h4>Callees · ${(fn.callees || []).length}</h4>
      <div class="call-list">${callees}</div>
    </div>
    ${callers ? `
    <div class="fn-section">
      <h4>Callers · ${(fn.callers || []).length}</h4>
      <div class="call-list">${callers}</div>
    </div>` : ''}
  `;
}

/* ---------------- app.asar ---------------- */

function barList(items, { labelKey, valueKey, cls = '', mono = false, max = 12 } = {}) {
  const list = (items || []).slice(0, max);
  if (!list.length) return '<div class="empty-state">No data</div>';
  const peak = Math.max(...list.map((i) => Number(i[valueKey]) || 1), 1);
  return `<div class="bar-list">${list.map((item) => {
    const value = Number(item[valueKey]) || 0;
    const pct = Math.max(3, Math.round((value / peak) * 100));
    return `
      <div class="bar-row">
        <span class="bar-label ${mono ? 'mono' : ''}" title="${esc(item[labelKey])}">${esc(item[labelKey])}</span>
        <span class="bar-val">${fmtNum(value)}</span>
        <div class="bar-track"><div class="bar-fill ${cls}" style="width:${pct}%"></div></div>
      </div>`;
  }).join('')}</div>`;
}

function renderAsar() {
  const a = state.asar;
  if (!a) {
    content.innerHTML = `<div class="card panel-card"><div class="section-title">app.asar report not found</div><p class="muted">Run <code>node scripts/scan-asar.mjs &lt;app.asar&gt; data/asar-report.json</code> to generate it.</p></div>`;
    return;
  }
  const ar = a.archive;
  const sc = a.scan;
  const kimiDomains = (a.domains || []).filter((d) => /(kimi|moonshot)/i.test(d.domain));
  const targetEndpoints = (a.targetEndpoints?.length ? a.targetEndpoints : a.endpoints) || [];
  const secretHits = (a.secretIndicators || []).filter((s) => s.count > 0);

  content.innerHTML = `
    <div class="view-head">
      <div>
        <h2>app.asar explorer</h2>
        <p>Static inspection of the Electron bundle: <code>${esc(a.package.name || 'app')}</code> v${esc(a.package.version || '?')} · ${fmtNum(a.package.dependenciesCount || 0)} runtime dependencies. Aggregates are computed locally by <code>scripts/scan-asar.mjs</code>.</p>
      </div>
      <span class="badge badge-cyan">generated ${esc((a.generatedAt || '').slice(0, 10))}</span>
    </div>

    <div class="stats-strip">
      <div class="card mini-stat"><div class="label">Files</div><div class="value">${fmtNum(ar.totalFiles)}</div></div>
      <div class="card mini-stat"><div class="label">Bundle size</div><div class="value">${fmtBytes(ar.totalBytes)}</div></div>
      <div class="card mini-stat"><div class="label">JS files</div><div class="value">${fmtNum(ar.fileTypes?.js ?? 0)}</div></div>
      <div class="card mini-stat"><div class="label">URLs</div><div class="value">${fmtNum(sc.uniqueUrls)}</div></div>
      <div class="card mini-stat"><div class="label">Domains</div><div class="value">${fmtNum(sc.uniqueDomains)}</div></div>
      <div class="card mini-stat"><div class="label">Dependencies</div><div class="value">${fmtNum(a.package.dependenciesCount)}</div></div>
    </div>

    <div class="asar-grid">
      <div class="card asar-card">
        <div class="section-title">Kimi / API endpoints <span class="hint">${esc(kimiDomains.map((d) => `${d.domain} (${d.count})`).join(' · ') || `${targetEndpoints.length} URLs`)}</span></div>
        <div class="endpoint-list">
          ${targetEndpoints.slice(0, 30).map((e) => `
            <div class="endpoint-row" title="${esc(e.url)}">
              <span class="endpoint-url">${esc(e.url)}</span>
              <span class="endpoint-count">×${fmtNum(e.count)}</span>
            </div>`).join('') || '<div class="empty-state">No endpoints</div>'}
        </div>
      </div>

      <div class="card asar-card">
        <div class="section-title">Top domains <span class="hint">by URL references</span></div>
        ${barList(a.domains, { labelKey: 'domain', valueKey: 'count', max: 14 })}
      </div>

      <div class="card asar-card">
        <div class="section-title">Capability signals <span class="hint">static text matches · noisy</span></div>
        ${barList(a.apiCounts, { labelKey: 'name', valueKey: 'count', cls: 'green', max: 16 })}
      </div>

      <div class="card asar-card">
        <div class="section-title">Obfuscated bundles <span class="hint">_0x… identifier density</span></div>
        <div class="obf-list">
          ${(a.obfuscatedFiles || []).slice(0, 8).map((o) => `
            <div class="obf-row">
              <span class="obf-path" title="${esc(o.path)}">${esc(o.path)}</span>
              <span class="obf-count">${fmtNum(o.matches)} matches</span>
            </div>`).join('') || '<div class="empty-state">No obfuscation indicators</div>'}
        </div>
        <p class="small muted" style="margin:10px 0 0">Large counts of <code>_0x…</code> identifiers indicate JavaScript obfuscation. The main-process bundle must be deobfuscated before its logic can be reviewed.</p>
      </div>

      <div class="card asar-card">
        <div class="section-title">Environment variables <span class="hint">${fmtNum(sc.uniqueEnvVars)} referenced</span></div>
        <div class="chip-wrap" style="max-height:210px;overflow-y:auto">
          ${(a.envVars || []).slice(0, 40).map((v) => `<span class="chip">${esc(v.name)} <span class="muted" style="margin-left:5px">×${v.count}</span></span>`).join('')}
        </div>
      </div>

      <div class="card asar-card">
        <div class="section-title">IPC channels &amp; secret indicators</div>
        <div class="chip-wrap" style="margin-bottom:12px">
          ${(a.ipcChannels || []).map((c) => `<span class="chip">${esc(c.channel)} <span class="muted" style="margin-left:5px">×${c.count}</span></span>`).join('') || '<span class="muted small">No IPC channels matched</span>'}
        </div>
        <div class="chip-wrap">
          ${secretHits.length
            ? secretHits.map((s) => `<span class="chip" style="border-color:rgba(251,191,36,.3)">${esc(s.name)}: ${s.count}</span>`).join('')
            : '<span class="badge badge-green">No hard-coded secret patterns detected</span>'}
        </div>
        <p class="small muted" style="margin:10px 0 0">Static regex scan across ${fmtNum(sc.scannedFiles)} text files (${fmtBytes(sc.scannedBytes)}). Indicators only — not proof of absence or vulnerability.</p>
      </div>

      <div class="card asar-card span-2">
        <div class="section-title">Runtime dependencies <span class="hint">${fmtNum(a.package.dependenciesCount)} packages</span></div>
        <div class="chip-wrap dep-scroll">
          ${(a.package.dependencies || []).map((d) => `<span class="chip">${esc(d)}</span>`).join('')}
        </div>
      </div>

      <div class="card asar-card span-2">
        <div class="section-title">Bundle files <span class="hint">${fmtNum(ar.totalFiles)} files · ${fmtNum(ar.totalUnpackedFiles)} unpacked</span></div>
        <div class="file-toolbar">
          <div class="search-box">
            <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
            <input id="file-search" type="search" placeholder="Search file paths…" value="${esc(state.fileQuery)}" autocomplete="off" />
          </div>
        </div>
        <div id="file-table-wrap">${fileTableHtml()}</div>
      </div>
    </div>
  `;
}

function fileTableHtml() {
  const a = state.asar;
  const q = state.fileQuery.trim().toLowerCase();
  const filtered = a.files.filter((f) => !q || f.path.toLowerCase().includes(q));
  const perPage = state.filesPerPage;
  const pages = Math.max(1, Math.ceil(filtered.length / perPage));
  if (state.filePage > pages) state.filePage = pages;
  if (state.filePage < 1) state.filePage = 1;
  const start = (state.filePage - 1) * perPage;
  const rows = filtered.slice(start, start + perPage);
  const extOf = (p) => {
    const base = p.split('/').pop() || '';
    return base.includes('.') ? base.split('.').pop().toLowerCase() : '—';
  };

  return `
    <table class="file-table">
      <thead><tr><th>Path</th><th>Size</th><th>Type</th></tr></thead>
      <tbody>
        ${rows.map((f) => `
          <tr>
            <td class="path">${esc(f.path)}</td>
            <td class="size">${fmtBytes(f.size)}</td>
            <td class="type">${esc(extOf(f.path))}${f.unpacked ? ' · unpacked' : ''}</td>
          </tr>`).join('') || '<tr><td colspan="3" class="empty-state">No files match your search.</td></tr>'}
      </tbody>
    </table>
    <div class="pager">
      <span>Showing ${filtered.length ? start + 1 : 0}–${Math.min(start + perPage, filtered.length)} of ${fmtNum(filtered.length)} files</span>
      <div class="pager-btns">
        <button class="btn btn-sm" data-file-page="${state.filePage - 1}" ${state.filePage <= 1 ? 'disabled' : ''}>← Prev</button>
        <span class="badge">Page ${state.filePage} / ${pages}</span>
        <button class="btn btn-sm" data-file-page="${state.filePage + 1}" ${state.filePage >= pages ? 'disabled' : ''}>Next →</button>
      </div>
    </div>`;
}

/* ---------------- report ---------------- */

async function renderReport() {
  content.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>Building report…</span></div>';
  try {
    if (!state.report) state.report = await fetchJson('/api/report');
    content.innerHTML = `
      <div class="view-head">
        <div>
          <h2>Report</h2>
          <p>Correlated findings from the Ghidra native analysis and the app.asar static scan, ready to share or archive.</p>
        </div>
        <a class="btn btn-primary" href="/api/report.md" download>Download Markdown</a>
      </div>
      <div class="card report-body">${state.report.html}</div>
    `;
  } catch (err) {
    content.innerHTML = `<div class="card panel-card"><h2>Could not build report</h2><p class="muted">${esc(err.message)}</p></div>`;
  }
}

boot();
