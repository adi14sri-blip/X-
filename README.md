# Ximi

**Ximi** is a Kimi-inspired AI chat assistant you can run anywhere Node.js runs. It has a clean sidebar-and-chat UI, streams Markdown answers with syntax-highlighted code blocks, accepts text/code file attachments, and can talk to **any OpenAI-compatible chat completions API** — including Moonshot's Kimi models.

> Ximi is an independent project inspired by the look and feel of modern AI chat apps. It does not include, redistribute or bundle any Kimi/Moonshot assets or source code — you bring your own API key, or use the built-in offline demo mode.

## Features

- **Kimi-style chat UI** — collapsible sidebar with chat history (Today / Yesterday / Previous 7 days / Previous 30 days / Older), search, rename, delete, and `⌘/Ctrl+K` for a new chat.
- **Streaming answers** — replies render live as Markdown (headings, lists, task lists, tables, blockquotes, links, inline code, fenced code blocks with a Copy button). Thinking/reasoning tags from reasoning models are shown in a collapsible panel.
- **Real models** — connect Moonshot Kimi (`https://api.moonshot.ai/v1` or `https://api.moonshot.cn/v1`), OpenAI, or any custom OpenAI-compatible endpoint. Presets, model name, base URL and an optional system prompt are all in **Settings**.
- **Honest Demo mode** — works with no key and no network. Greetings, arithmetic (e.g. `15% of 240`), extractive summaries (`Summarize: …`), starter code for common languages, short knowledge notes on tech topics, poems/jokes/ideas. Every demo reply is clearly tagged **Demo response**.
- **File attachments** — attach text/code files (≤ 200 KB each, up to 5) via the paperclip, paste, or drag & drop. Contents are read in your browser and included in the message you send.
- **Your key stays in your browser** — the API key is stored in `localStorage` only and forwarded through the local Ximi server to the provider you chose.
- **Light & dark themes**, export any chat as Markdown, responsive layout for mobile.

## Modes

| Mode | What it is | Needs |
| --- | --- | --- |
| **Demo mode** | Offline template responder in `lib/demo.mjs`. Not an LLM. | Nothing |
| **Kimi API / OpenAI-compatible** | Real streamed answers from a model provider. | An API key in Settings, or a key set as an env var on the server |

To use a real model: open **Settings** (gear icon, sidebar mode card, or the model pill in the top bar) → choose **Kimi API** → paste your key from [platform.moonshot.ai](https://platform.moonshot.ai/console/api-keys) (or OpenAI / custom) → pick a preset, model and base URL → **Save settings**.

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
| `XIMI_API_KEY` | Server-side API key fallback. `KIMI_API_KEY`, `MOONSHOT_API_KEY` and `OPENAI_API_KEY` are also accepted |
| `XIMI_BASE_URL` | Default base URL (default `https://api.moonshot.ai/v1`; auto-switches to OpenAI if only `OPENAI_API_KEY` is set) |
| `XIMI_MODEL` | Default model (default `kimi-k2-turbo-preview`) |

Never commit real keys. In a Codespace, add the key as a secret or environment variable rather than editing files.

## GitHub Codespaces

The repo ships with a devcontainer (`.devcontainer/`) that forwards port 3000 and auto-starts the server via `.devcontainer/start.sh`. Open the forwarded port (make it **Public** in the Ports tab if you want to share the URL) and Ximi is ready.

## Project layout

```
server.mjs            Zero-dependency HTTP server: static files, /api/config, /api/chat (SSE)
lib/demo.mjs          Offline demo responder
public/index.html     App shell
public/styles.css     Light/dark theme styles
public/js/app.js      Main frontend controller (chat state, streaming, export, shortcuts)
public/js/settings.js Settings modal logic
public/js/sidebar.js  Chat history sidebar
public/js/attachments.js File attachments
public/js/markdown.js Markdown → HTML renderer
public/js/render.js   Message/empty-state HTML builders
public/js/icons.js    Inline SVG icons
public/js/util.js     Small helpers
```

## API

- `GET /api/health` → `{ ok, app, version, mode, time }`
- `GET /api/config` → `{ app, version, serverKey, defaultBaseUrl, defaultModel, systemPrompt, providers }`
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
- Attached files are read with `FileReader`/`file.text()` in the browser and included only in that message's request.

## License

MIT
