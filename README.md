# Ximi

**Ximi** is a Kimi-inspired AI chat assistant you can run anywhere Node.js runs. It has a clean sidebar-and-chat UI, streams Markdown answers with code blocks, accepts text/code file attachments, and talks to **OpenRouter** (free and paid models with automatic plan routing), **FreeAI**, **NVIDIA NIM**, **Moonshot Kimi**, **OpenAI** or any OpenAI-compatible chat completions API.

> Ximi is an independent project inspired by the look and feel of modern AI chat apps. It does not bundle any NVIDIA, Kimi/Moonshot, OpenRouter or OpenAI assets or keys — you bring your own API key, or use the built-in offline demo mode.

## What's new in 2.3.0

- **Fixed the "no answer" cases** — per-endpoint API keys end cross-provider key leaks (the main cause of silent failures after switching provider); upstream idle timeouts, SSE `error` payloads, non-SSE JSON replies, missing trailing SSE frames and 401/402 responses now surface as clear errors or still deliver the answer. Details in [Modes](#modes) and the [API](#api) notes.
- **Fixed the silent 402 trap** — clicking the demo-mode "use server key" hint with a leftover Paid plan now resets to the server's default plan/model when no personal key is saved.
- **New: Ximi Installer** — `Ximi.app`, `Ximi Installer.app`, zip and DMG built from source with zero npm dependencies; install, upgrade, backup, rollback-safe activation, status and uninstall. See [macOS app & Ximi Installer](#macos-app--ximi-installer).
- **Tests** — `npm test` runs 37 zero-dependency server and installer tests against local mock upstreams and temp directories.

## Features

- **OpenRouter with automatic free/paid routing** — pick the **Free** plan to use free models (IDs ending in `:free`, default `nvidia/nemotron-3.5-lightning:free`) or the **Paid** plan to use premium models (default `moonshotai/kimi-k3.1-pro`). If the selected model does not fit the active plan, Ximi replaces it with the plan's default automatically. The server enforces the same rule, so a free-plan request can never reach a paid model.
- **FreeAI** — all free models, default `auto/coding:free`, plus `auto/chat:free`, `auto/reasoning:free` and the `cheaperinference/*` list.
- **NVIDIA NIM** — `https://integrate.api.nvidia.com/v1`, default `nvidia/nemotron-3.5-lightning-30b-a3b`, with a live model list fetched from `GET /v1/models` (embedding/guard/rerank/media models are filtered out automatically).
- **Full model picker in chat** — click the model pill in the top bar or the model button in the composer: search, browse the live list, refresh it, and switch models per chat. OpenRouter entries are tagged **Free** or **Paid**; picking one switches the plan to match. Each chat remembers its model.
- **One API key per endpoint** — keys are saved per provider (and per custom Base URL). Switching from OpenRouter to FreeAI (or to another custom server) shows that endpoint's own key and never sends a previous provider's key to the new endpoint. Older single-key saves are migrated automatically.
- **Honest, visible failures** — a stalled upstream times out (default 120 s, `XIMI_UPSTREAM_TIMEOUT_MS`); HTTP 401/402/4xx/5xx, SSE `error` payloads, plain-JSON replies from gateways that ignore `stream: true`, and a missing API key all appear as a readable error in the chat instead of an endless spinner or an empty reply.
- **Kimi-style built-in system prompt** — Ximi sends a Kimi-inspired default system prompt (`lib/prompt.mjs`) before your messages: match the user's language, keep Markdown structure light, lead with the answer, prefer plain language, be honest about uncertainty, and don't invent facts. Add your own instructions in Settings → System prompt to replace it.
- **Kimi-style chat UI** — collapsible sidebar with chat history (Today / Yesterday / Previous 7 days / Previous 30 days / Older), search, rename, delete, and `⌘/Ctrl+K` for a new chat.
- **Streaming answers** — replies render live as Markdown (headings, lists, task lists, tables, blockquotes, links, inline code, fenced code blocks with a Copy button). Thinking/reasoning output from reasoning models is shown in a collapsible panel.
- **Other providers** — Moonshot/Kimi (international & China), OpenAI, and a custom Base URL field for any OpenAI-compatible endpoint.
- **Honest Demo mode** — works with no key and no network. Greetings, arithmetic (e.g. `15% of 240`), extractive summaries (`Summarize: …`), starter code, short tech knowledge notes, poems/jokes/ideas. Every demo reply is clearly tagged **Demo response**.
- **File attachments** — attach text/code files (≤ 200 KB each, up to 5) via the paperclip, paste, or drag & drop.
- **Light & dark themes**, export any chat as Markdown, responsive layout for mobile.
- **macOS app + Ximi Installer** — build a standalone `Ximi.app` and an original `Ximi Installer.app` (plus `.zip`/`.dmg` on macOS) from the same zero-dependency codebase. See [macOS app & Ximi Installer](#macos-app--ximi-installer).

## OpenRouter plans (free vs paid)

OpenRouter requests run in one of two plans, chosen in **Settings → Plan**:

| Plan | What it does | Default model | Behaviour |
| --- | --- | --- | --- |
| **Free** | Only free OpenRouter models (IDs ending in `:free`) | `nvidia/nemotron-3.5-lightning:free` | If the chosen model is paid (or empty), Ximi substitutes the free default before calling OpenRouter. |
| **Paid** | Paid OpenRouter models billed to your credits | `moonshotai/kimi-k3.1-pro` | If the chosen model is free (or empty), Ximi substitutes the paid default before calling OpenRouter. |

- Picking a **Free**-tagged model in the model picker switches the plan to Free; picking a **Paid**-tagged model switches it to Paid.
- OpenRouter requests send a finite `max_tokens` (default `3072`, override with `XIMI_MAX_TOKENS`) because OpenRouter reserves credit against the requested output size.
- The Paid plan needs OpenRouter credits. If OpenRouter rejects a paid request for insufficient credits, Ximi shows that error with the HTTP status; switch to the Free plan to keep chatting without credits.
- Free OpenRouter models have daily request limits and can be rate-limited by upstream providers; pick another Free-tagged model if one returns HTTP 429.

FreeAI models are all free, so the plan toggle does not change billing there.

## Using the providers

1. Open **Settings** → **API mode**.
2. Pick a **Provider preset**: OpenRouter, FreeAI, NVIDIA NIM, Moonshot/Kimi, OpenAI or custom, and paste the matching key (or leave it empty when a server key is configured).
3. Pick a **Plan** for OpenRouter and a **Model** (use **Load list** or the in-chat model picker to fetch the live catalogue), then **Save settings**.

Each endpoint keeps its own key: switching presets swaps the key field to that provider's saved key, and typing a different custom Base URL starts a fresh key slot for that URL. Choosing **Custom** clears the preset URL so you can type your own. If API mode has no usable key for the selected endpoint, Ximi says so directly and links back to Settings instead of sending an empty request.

Get keys here:

- OpenRouter — [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys) (`sk-or-v1-…`)
- FreeAI — [freeai.com](https://www.freeai.com) (`fai_…`)
- NVIDIA NIM — [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys) (`nvapi-…`)
- Moonshot/Kimi — [platform.moonshot.ai](https://platform.moonshot.ai/console/api-keys) or [platform.moonshot.cn](https://platform.moonshot.cn/console/api-keys)
- OpenAI — [platform.openai.com/api-keys](https://platform.openai.com/api-keys)

## Modes

| Mode | What it is | Needs |
| --- | --- | --- |
| **Demo mode** | Offline template responder in `lib/demo.mjs`. Not an LLM. | Nothing |
| **API mode** | Real streamed answers from OpenRouter, FreeAI, NVIDIA NIM or another OpenAI-compatible provider. | An API key in Settings, or a matching key set as an env var/secret on the server |

## Quick start

Requires **Node.js 20+**. Zero npm dependencies.

```bash
node server.mjs
# open http://localhost:3000
```

or

```bash
npm start        # production
npm run dev      # auto-restart on file changes
```

Environment variables (all optional):

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default `3000`) |
| `HOST` | Bind address (default `0.0.0.0`) |
| `OPENROUTER_API_KEY` | OpenRouter key (`sk-or-v1-…`). Enables the OpenRouter free/paid plans. |
| `FREEAI_API_KEY` | FreeAI key (`fai_…`). |
| `NVIDIA_API_KEY` | NVIDIA NIM key (`nvapi-…`); `NVIDIA_NIM_API_KEY` is also accepted. |
| `KIMI_API_KEY` / `MOONSHOT_API_KEY` | Moonshot/Kimi key. |
| `OPENAI_API_KEY` | OpenAI key. |
| `XIMI_API_KEY` | Generic server-side key used only for the default provider (when no provider-specific key is set). |
| `XIMI_BASE_URL` | Default base URL. Otherwise: OpenRouter if `OPENROUTER_API_KEY` is set, then NVIDIA NIM, then FreeAI, then Moonshot, then OpenAI, else OpenRouter. |
| `XIMI_MODEL` | Default model. Otherwise chosen per provider/plan (e.g. `nvidia/nemotron-3.5-lightning:free` for OpenRouter Free, `moonshotai/kimi-k3.1-pro` for OpenRouter Paid). |
| `XIMI_PLAN` | Default plan for OpenRouter: `free` (default) or `paid`. |
| `XIMI_MAX_TOKENS` | `max_tokens` cap sent to OpenRouter (default `3072`, clamped 256–32000). |
| `XIMI_UPSTREAM_TIMEOUT_MS` | Idle timeout while waiting for an upstream provider (default `120000` ms). On timeout the partial reply is kept and a visible timeout error is shown. |

Never commit real keys. Locally, put secrets in `~/.ximi.env` or a repo-root `.env` file (both are loaded automatically on server start and git-ignored; real environment variables win). In a Codespace, add them as Codespaces secrets, or put them in `~/.ximi.env` inside the Codespace.

## macOS app & Ximi Installer

Ximi ships its own installer, written from scratch in zero-dependency Node.js. It builds a self-contained **`Ximi.app`** (launcher + bundled server + web UI) and a **`Ximi Installer.app`** that embeds the payload under `Contents/Helpers/Ximi.app`.

Requirements: **macOS 12+** and **Node.js 20+** on the machine that runs Ximi and the installer (`brew install node` or [nodejs.org](https://nodejs.org)). The installer copies the app; it does not bundle a Node runtime.

```bash
npm run build:installer        # -> dist/Ximi.app, dist/Ximi Installer.app, dist/Ximi-2.3.0.zip and dist/Ximi-2.3.0.dmg on macOS
node installer/build.mjs --out /some/dir --no-dmg --no-zip --quiet
```

Build outputs:

- `dist/Ximi.app` — double-click to start Ximi; it picks the first free port from `PORT` (default 3000) up to 3009, reuses an already-running Ximi server, opens your browser, and stops the server when the app quits.
- `dist/Ximi Installer.app` — installs the embedded payload to `/Applications`; if launched from Finder without a terminal it shows native alerts and opens Ximi when done.
- `dist/Ximi-<version>.dmg` — disk image containing `Ximi Installer.app`, a copy of `Ximi.app`, and an `/Applications` drop link.

### Install, upgrade, rollback and uninstall

```bash
# Install or upgrade (from the built app or from the repo)
open "dist/Ximi Installer.app"
node installer/install.mjs --no-open

# From inside the built installer app bundle
"dist/Ximi Installer.app/Contents/MacOS/Ximi Installer" --status

node installer/install.mjs --status          # what is installed / running / previous backup
node installer/install.mjs --dry-run         # show what would happen, change nothing
node installer/install.mjs --json            # machine-readable result
node installer/install.mjs --uninstall       # remove Ximi.app and the retained backup
node installer/install.mjs --uninstall --purge   # also remove ~/.ximi state and ~/Library/Logs/Ximi
```

What the installer does, in order:

1. Validates the embedded `Ximi.app` payload (bundle id `com.ximi.chat`, version, executable, bundled server and UI).
2. Takes an atomic install lock (`<tmp>/ximi-installer.lock`). A live lock stops a second installation; dead-process, corrupt or older-than-10-minutes locks are recovered automatically.
3. Refuses to overwrite a running Ximi (`APP_RUNNING`, exit 12). Use `--force` to close it, or `--wait [--wait-seconds N]` to wait for it to quit.
4. Copies the payload to a staging bundle (`.Ximi.app.installing-<pid>`), strips `com.apple.quarantine`, moves any existing `Ximi.app` to `.Ximi.app.backup`, and activates the staged bundle. If activation fails the previous version is restored; if even that fails you get `ROLLBACK_FAILED` (exit 15). On success the previous-version backup is kept (so you can roll back manually by moving it back).
5. Writes a local, telemetry-free `installer-attribution.json` to `~/.ximi` (override with `XIMI_HOME` / `--state-dir`) with fields such as `install_id`, `download_id`, `first_download_id`, `attribution_state` (`captured` / `missing_download_id`), `source_filename`, `installer_source: "mac_dmg_installer"` and `"telemetry": false`. A `--downloadid-<id>` suffix in the download filename (or `--source-filename`) is captured and preserved across later upgrades. Pass `--no-attribution` to skip it.
6. Opens `/Applications/Ximi.app` unless `--no-open` is given.

Options: `--app-dir <dir>` (default `/Applications`), `--payload <Ximi.app>`, `--lock <file>`, `--state-dir <dir>`, `--source-filename <name>`, `--force`, `--wait`, `--wait-seconds <n>`, `--no-open`, `--no-attribution`, `--dry-run`, `--uninstall`, `--purge`, `--status`, `--json`, `--quiet`, `--help`, `--version`. Environment overrides: `XIMI_INSTALL_DIR`, `XIMI_HOME`, `XIMI_LOCK_PATH`, `XIMI_PAYLOAD`, `XIMI_NO_GUI`, `XIMI_NO_OPEN`, `XIMI_NODE`, `XIMI_LOG_DIR`.

Exit codes: `0` ok, `1` unexpected error, `2` usage, `11` already installing, `12` app running, `13` permission denied, `14` disk full, `15` rollback failed, `16` invalid payload, `17` not installed, `18` install failed.

Notes:

- The builds are not code-signed or notarized. If Gatekeeper blocks a downloaded copy, right-click the app → **Open**, or run `xattr -dr com.apple.quarantine "~/Downloads/Ximi Installer.app"` (the installer itself strips quarantine from the `Ximi.app` it installs).
- The installer makes **no network requests** and has no telemetry, updater service or background helper. The only files it writes outside the install directory are the lock file, the optional attribution JSON and (when Ximi runs) its logs in `~/Library/Logs/Ximi`.
- Ximi itself reads provider keys from your browser's Settings or from `~/.ximi.env` / server environment variables; none are included in the built app or the repository.
- `installer/REVERSE_ENGINEERING.md` documents the Kimi 3.2.25 installer analysis that inspired the installer's flow (lock, running-app guard, staging/backup/rollback, quarantine strip, attribution), and lists what Ximi intentionally leaves out (telemetry, WebBridge helper, Kimi assets).

## GitHub Codespaces

The repo ships with a devcontainer (`.devcontainer/`) that forwards port 3000 (public by default via `portsAttributes.visibility`) and auto-starts the server via `.devcontainer/start.sh`. Open the forwarded port and Ximi is ready; change `visibility` to `private` if you don't want the URL to be publicly reachable. Codespaces stop after their idle timeout; reopening the Codespace or starting it from the dashboard brings the server back via `postStartCommand`.

## Project layout

```
server.mjs              Zero-dependency HTTP server: static files, /api/config, /api/models, /api/chat (SSE), plan routing
lib/prompt.mjs          Kimi-style built-in system prompt
lib/demo.mjs            Offline demo responder
public/index.html       App shell
public/styles.css       Light/dark theme styles
public/js/app.js        Main frontend controller (chat state, streaming, export, shortcuts)
public/js/modelpicker.js Chat model picker with live model list and Free/Paid tags
public/js/settings.js   Settings modal logic (provider, plan, key, base URL, model, prompt)
public/js/sidebar.js    Chat history sidebar
public/js/attachments.js File attachments
public/js/markdown.js   Markdown → HTML renderer
public/js/render.js     Message/empty-state HTML builders
public/js/icons.js      Inline SVG icons
public/js/util.js       Small helpers
installer/install.mjs   Zero-dependency CLI installer (install/upgrade/rollback-friendly backup/status/uninstall, lock, running-app guard, attribution)
installer/build.mjs     Builds dist/Ximi.app and dist/Ximi Installer.app (+ zip/dmg) from the repo
installer/payload/      Ximi.app Info.plist template and launcher
installer/app/          Ximi Installer.app Info.plist template and launcher
installer/REVERSE_ENGINEERING.md  Kimi 3.2.25 installer/app findings and Ximi design mapping
test/                   Zero-dependency node:test suites (server + mock upstreams, installer lifecycle + bundled launcher)
```

## Tests

```bash
npm test        # node --test test/ — 37 tests, no network and no real API keys
```

- `test/server.test.mjs` — plan routing, base-URL/message/model-list helpers, and a real local server process against local mock upstreams (SSE streaming, plain-JSON replies, trailing frames, SSE `error` payloads, HTTP 401/402, unreachable upstream, idle timeout, `/api/models` proxy, server-key isolation).
- `test/installer.test.mjs` — builds the apps into a temp directory, then tests install → upgrade (backup retained) → uninstall → purge, dry-run, status, attribution/download-id handling, lock blocking and stale-lock recovery, running-app guards (`APP_RUNNING`, `--force`, `--wait`), permission errors, invalid payloads, the bundler/installer launchers, and that `Ximi.app` starts the bundled server and stops it on `SIGTERM`.

## API

- `GET /api/health` → `{ ok, app, version, mode, time }`
- `GET /api/config` → `{ app, version, serverKey, serverKeys, defaultBaseUrl, defaultModel, defaultProvider, defaultPlan, systemPrompt, systemPromptSource, providers }`
- `POST /api/models` with `{ baseUrl, apiKey?, chatOnly? }` → `{ models: ["…"], source, count }` — proxies `GET {baseUrl}/models` with the typed key or the matching server key; `chatOnly: true` drops embedding/rerank/guard/detection/media models and non-text outputs. Custom endpoints never receive a server key.
- `POST /api/chat` with `{ messages: [{ role: "user" | "assistant", content }], provider: "demo" | "api", apiKey?, baseUrl?, model?, plan?: "free" | "paid", systemPrompt? }` → `text/event-stream` with `data:` frames:
  - `{ type: "meta", mode, model, baseUrl?, plan?, routed?, requestedModel? }` — `model` is the model actually called after plan routing
  - `{ type: "reasoning", text }`
  - `{ type: "delta", text }`
  - `{ type: "finish", reason }`
  - `{ type: "error", message, status?, code? }` — emitted for upstream HTTP errors, SSE `error` payloads, unreachable hosts and idle timeouts; the stream still ends with `{ type: "done" }`
  - `{ type: "done" }`

Upstream compatibility: Ximi asks for `stream: true`, but if a gateway answers with a single JSON chat-completion object instead of SSE, or omits the final blank line after the last frame, the answer is still delivered. Partial replies received before an error or timeout are kept and flagged as incomplete in the UI. `errorStatus`/`errorCode` are stored with the assistant message so a 402 (insufficient credits) is distinguishable from a 401 (bad key) or a network failure.

For OpenRouter, `plan: "free"` with a paid `model` is routed to the free default, and `plan: "paid"` with a free `model` is routed to the paid default. The response `meta` reports the routed model and the originally requested one. A reconnecting/retried demo-mode "connect" click uses the server's default plan and model when no personal key is saved, so a leftover Paid selection cannot trigger a 402 on a credit-less server key.

## Built-in Kimi-style prompt

`lib/prompt.mjs` holds Ximi's default system prompt, sent as the first `system` message unless you enter a custom System prompt in Settings. It is a chat adaptation of the built-in agent prompt extracted from the installed Kimi 3.2.25 desktop bundle (the daimon bundle's `system.md`, `coding_default` and `delivering_work_default` sections found in `kernel-bundle.mjs`): match the user's language, keep Markdown structure light, put the answer/findings in the final message, lead with the most important information, use plain language, write code that fits the surrounding code, do not claim unverified checks, say when evidence shows the user is wrong, and treat compaction summaries as accurate. Tool/shell-specific instructions were replaced with chat-appropriate honesty rules because Ximi has no shell or file-editing tools.

Kimi's hosted web-chat prompt is applied server-side by Moonshot and is not present in the desktop client, so it could not be extracted from the installed app.

## Privacy

- Chat history, settings and API keys live in your browser's `localStorage` (`ximi.chats.v2`, `ximi.settings.v2`); keys are stored per endpoint in `settings.keys`. Clearing site data removes them.
- In API mode your browser sends the key for the selected endpoint (if you typed one) to the local Ximi server, which forwards it only to the provider endpoint you configured. A key from the server environment is only sent to that provider's matching base URL; custom endpoints never receive a server key.
- The Ximi Installer makes no network requests. Its optional attribution file stays in `~/.ximi` and explicitly records `telemetry: false`.
- Attached files are read with `file.text()` in the browser and included only in that message's request.

## License

MIT
