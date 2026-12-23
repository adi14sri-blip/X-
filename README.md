# Ximi

**Ximi** is a reverse-engineering workbench for the Kimi desktop distribution. It pairs a **Ghidra headless** native analysis pipeline with a static **Electron `app.asar`** scanner and presents the results in a local web UI.

> Ximi is for research and interoperability on a local copy of the Kimi distribution. It does not redistribute Kimi assets or bundled source code.

## What it shows

- **Overview** — target profile, key findings, pipeline status, distribution artifacts.
- **Binaries** — extracted Mach-O artifacts (`Kimi`, `KimiInstaller`, Electron Framework) and the commands to analyze them.
- **Functions** — Ghidra-decompiled pseudocode, AArch64 disassembly, callers and callees for the Kimi launcher.
- **app.asar** — file index, Kimi/API endpoints, domains, dependencies, capability signals, obfuscated bundles, environment variables, IPC channels, secret indicators and a searchable file explorer.
- **Report** — correlated Markdown report with a one-click download.

## Current analysis: Kimi 3.2.25 (arm64)

The bundled data captures the analysis of `kimi_3.2.25.dmg`:

- `Kimi` (`Kimi.app/Contents/MacOS/Kimi`) — 53 KB Electron launcher stub, Mach-O arm64.
  - 9 functions (2 native + 7 import thunks), 11 imports, 8 meaningful strings, 9 segments.
  - Entry calls `electron::fuses::IsRunAsNodeEnabled()` + `getenv("ELECTRON_RUN_AS_NODE")` and dispatches to `ElectronInitializeICUandStartNode()` or `ElectronMain()`.
  - `FUN_1000004c0` guards stdin/stdout/stderr and redirects `EBADF` descriptors to `/dev/null`.
- `app.asar` — 1,953 files (276 MB), 201 runtime dependencies, 10k+ URLs / 419 domains, heavily obfuscated main-process bundle (`out/main/index.js`).
- Signed and notarized by `Beijing Moonshot Technology Co., Ltd (2J9472RW75)`.

## Quick start

Requires **Node.js 20+**. No npm dependencies.

```bash
npm start
# open http://localhost:3000
```

Or with auto-reload:

```bash
npm run dev
```

## GitHub Codespaces

The repo includes `.devcontainer/devcontainer.json`:

- Node 22 + Java 21 devcontainer image
- Port `3000` forwarded with auto-preview
- `postAttachCommand` starts `npm start`

Create/connect to a Codespace from the GitHub UI, or with the GitHub CLI:

```bash
gh auth refresh -h github.com -s codespace
gh codespace create -R adi14sri-blip/X-
gh codespace code -R adi14sri-blip/X-
```

## Analysis pipeline

### 1. Extract binaries from the DMG (macOS)

```bash
hdiutil attach -readonly -nobrowse -mountpoint /tmp/kimi_mnt ~/Downloads/kimi_3.2.25.dmg

mkdir -p ~/Downloads/kimi_extracted
cp "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/MacOS/Kimi" \
   ~/Downloads/kimi_extracted/Kimi
cp "/tmp/kimi_mnt/Kimi Installer.app/Contents/MacOS/Kimi Installer" \
   ~/Downloads/kimi_extracted/KimiInstaller

hdiutil detach /tmp/kimi_mnt
```

### 2. Analyze a Mach-O binary with Ghidra headless

```bash
GHIDRA_HOME=/path/to/ghidra bash scripts/run-ghidra.sh \
  ~/Downloads/kimi_extracted/KimiInstaller data/kimi-installer.json
```

`scripts/run-ghidra.sh` runs `analyzeHeadless` with `scripts/ExportXimi.java` and writes a JSON export (program info, functions, imports, exports, strings, segments). The checked-in `data/program.json` is the curated Ximi fixture for the `Kimi` launcher.

Import settings for manual Ghidra use:

- **Format:** `Mac OS X Mach-O`
- **Language:** `AARCH64:LE:64:AppleSilicon`
- **Compiler:** `default`

### 3. Scan the Electron bundle

```bash
node scripts/scan-asar.mjs \
  "/tmp/kimi_mnt/Kimi Installer.app/Contents/Helpers/Kimi.app/Contents/Resources/app.asar" \
  data/asar-report.json
```

The scanner parses the ASAR header directly, indexes every file, reads `package.json`, and performs regex-based static analysis over bundled JS/JSON. It stores aggregate findings only.

### 4. Restart Ximi

```bash
npm start
```

## Project layout

```text
.
├── server.mjs                  # zero-dependency HTTP server + report builder
├── public/
│   ├── index.html
│   ├── styles.css
│   └── app.js                  # SPA views: overview, binaries, functions, asar, report
├── scripts/
│   ├── run-ghidra.sh           # Ghidra headless orchestration
│   ├── ExportXimi.java         # Ghidra postScript JSON exporter
│   └── scan-asar.mjs           # app.asar parser + static scanner
├── data/
│   ├── program.json            # Kimi launcher analysis fixture
│   └── asar-report.json        # aggregate app.asar scan report
└── .devcontainer/devcontainer.json
```

## API

| Route | Description |
|---|---|
| `GET /api/health` | health probe |
| `GET /api/overview` | summary counts, findings, pipeline, binaries |
| `GET /api/program` | native program, functions, decompilation, disassembly |
| `GET /api/asar` | full aggregate ASAR report |
| `GET /api/report` | `{ markdown, html }` report |
| `GET /api/report.md` | Markdown download |

## Notes & limitations

- Ghidra analysis covers the 53 KB launcher stub. Kimi's actual application logic lives in JavaScript inside `app.asar`, and its main process bundle is heavily obfuscated.
- Regex-based ASAR scanning produces indicators, not proof of vulnerabilities or secrets. Capability counts include library code and minified strings.
- The `KimiInstaller` binary and Electron Framework have not yet been included in the native findings; run the Ghidra pipeline on them to extend coverage.
