# Ximi

**Ximi** is a Kimi-inspired AI chat assistant you can run anywhere Node.js runs. It has a clean sidebar-and-chat UI, streams Markdown answers with code blocks, accepts text/code file attachments, and talks to **NVIDIA NIM** or **any OpenAI-compatible chat completions API** (Moonshot Kimi, OpenAI, custom).

> Ximi is an independent project inspired by the look and feel of modern AI chat apps. It does not include, redistribute or bundle any NVIDIA, Kimi/Moonshot or OpenAI assets or source code — you bring your own API key, or use the built-in offline demo mode.

## Features

- **NVIDIA NIM out of the box** — default base URL `https://integrate.api.nvidia.com/v1`, default model `nvidia/nemotron-3.5-lightning-30b-a3b`, and a **live model list** fetched from `GET /v1/models` with your key (embedding/guard/rerank models are filtered out automatically).
- **Full model picker in chat** — click the model pill in the top bar or the model button in the composer to open the picker: search, browse every model the endpoint offers, refresh the live list, and switch models per chat. Each chat remembers its own model; new chats use the last picked model.
- **Kimi-style chat UI** — collapsible sidebar with chat history (Today / Yesterday / Previous 7 days / Previous 30 days / Older), search, rename, delete, and `⌘/Ctrl+K` for a new chat.
- **Streaming answers** — replies render live as Markdown (headings, lists, task lists, tables, blockquotes, links, inline code, fenced code blocks with a Copy button). Thinking/reasoning output from reasoning models (e.g. DeepSeek R1, QwQ) is shown in a collapsible panel.
- **Other providers** — Settings includes presets for Moonshot/Kimi (international & China), OpenAI, and a custom Base URL field for any OpenAI-compatible endpoint.
- **Honest Demo mode** — works with no key and no network. Greetings, arithmetic (e.g. `15% of 240`), extractive summaries (`Summarize: …`), starter code, short tech knowledge notes, poems/jokes/ideas. Every demo reply is clearly tagged **Demo response**.
- **File attachments** — attach text/code files (≤ 200 KB each, up to 5) via the paperclip, paste, or drag & drop.
- **Your key stays in your browser** — the API key is stored in `localStorage` only and forwarded through the local Ximi server to the provider you chose.
- **Light & dark themes**, export any chat as Markdown, responsive layout for mobile.

## Using NVIDIA NIM

1. Create an API key at [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys) (keys start with `nvapi-`).
2. Open **Settings** → **API mode** → paste the key → keep preset **NVIDIA NIM (build.nvidia.com)** → **Save settings**.
3. Click the model pill (top bar) or the model button (composer) to open the **model picker**. With a valid key it loads the live list from `https://integrate.api.nvidia.com/v1/models`; use the search box, pick a model, and chat.
4. In Settings you can also click **Load list** next to the Model field to autocomplete from the live list, or switch the preset to Moonshot/Kimi, OpenAI or Custom.

Models shown in the curated starter list (the live list from your account is authoritative and overwrites the suggestions once loaded):

- `nvidia/nemotron-3.5-lightning-30b-a3b` (default — fast, reasoning), `nvidia/nemotron-3-ultra-550b-a55b`, `poolside/laguna-xs-2.1`
- `moonshotai/kimi-k3.1-pro`
- `nvidia/nemotron-3.5-super-vl-120b-a12b`, `nvidia/nemotron-3.5-bolt-e4b`, `nvidia/nemotron-3.5-decision-8b`, `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`, `nvidia/cosmos-reason2-8b`
- `qwen/qwen4-35b-a3b`, `z-ai/glm-5.3-flash`, `minimaxai/minimax-m3.1-flash`, `stepfun-ai/step-5-preview`
- `thinkingmachines/inkling-2-mini`, `thinkingmachines/inkling-2-small`, `bigcode/starcoder2-15b`, `google/gemma-3-12b-it`, `google/gemma-3-4b-it`

NVIDIA's catalogue changes over time — the live list fetched with your key is what matters, and older saved model ids are migrated to the current default automatically.

## Modes

| Mode | What it is | Needs |
| --- | --- | --- |
| **Demo mode** | Offline template responder in `lib/demo.mjs`. Not an LLM. | Nothing |
| **API mode** | Real streamed answers from NVIDIA NIM (or another OpenAI-compatible provider). | An API key in Settings, or a key set as an env var on the server |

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
| `NVIDIA_API_KEY` | NVIDIA NIM key (`nvapi-…`). `NVIDIA_NIM_API_KEY` is also accepted. Makes API mode active without typing the key in each browser |
| `XIMI_API_KEY` | Generic server-side key fallback. `KIMI_API_KEY`, `MOONSHOT_API_KEY` and `OPENAI_API_KEY` are also accepted |
| `XIMI_BASE_URL` | Default base URL (default `https://integrate.api.nvidia.com/v1`; follows the env key if it is a Moonshot/OpenAI key) |
| `XIMI_MODEL` | Default model (default `nvidia/nemotron-3.5-lightning-30b-a3b` for NVIDIA NIM) |

Never commit real keys. Locally, put secrets in `~/.ximi.env` or a repo-root `.env` file (both are loaded automatically on server start and git-ignored; real environment variables win). In a Codespace, add `NVIDIA_API_KEY` as a Codespaces secret, or put it in `~/.ximi.env` inside the Codespace.

## GitHub Codespaces

The repo ships with a devcontainer (`.devcontainer/`) that forwards port 3000 and auto-starts the server via `.devcontainer/start.sh`. Open the forwarded port (make it **Public** in the Ports tab if you want to share the URL) and Ximi is ready.

## Project layout

```
server.mjs              Zero-dependency HTTP server: static files, /api/config, /api/models, /api/chat (SSE)
lib/demo.mjs            Offline demo responder
public/index.html       App shell
public/styles.css       Light/dark theme styles
public/js/app.js        Main frontend controller (chat state, streaming, export, shortcuts)
public/js/modelpicker.js Chat model picker with live model list
public/js/settings.js   Settings modal logic
public/js/sidebar.js    Chat history sidebar
public/js/attachments.js File attachments
public/js/markdown.js   Markdown → HTML renderer
public/js/render.js     Message/empty-state HTML builders
public/js/icons.js      Inline SVG icons
public/js/util.js       Small helpers
```

## API

- `GET /api/health` → `{ ok, app, version, mode, time }`
- `GET /api/config` → `{ app, version, serverKey, defaultBaseUrl, defaultModel, defaultProvider, systemPrompt, providers }`
- `POST /api/models` with `{ baseUrl, apiKey?, chatOnly? }` → `{ models: ["…"], source, count }` — proxies `GET {baseUrl}/models` with the key (or the server key); `chatOnly: true` drops embedding/rerank/guard/detection models.
- `POST /api/chat` with `{ messages: [{ role: "user" | "assistant", content }], provider: "demo" | "api", apiKey?, baseUrl?, model?, systemPrompt? }` → `text/event-stream` with `data:` frames:
  - `{ type: "meta", mode, model }`
  - `{ type: "reasoning", text }`
  - `{ type: "delta", text }`
  - `{ type: "finish", reason }`
  - `{ type: "error", message, status? }`
  - `{ type: "done" }`

## Privacy

- Chat history, settings and API keys live in your browser's `localStorage` (`ximi.chats.v2`, `ximi.settings.v2`). Clearing site data removes them.
- In API mode your browser sends the key to the local Ximi server, which forwards it to the provider endpoint you configured. Nothing else is stored server-side.
- Attached files are read with `file.text()` in the browser and included only in that message's request.

## License

MIT
