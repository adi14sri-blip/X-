# Ximi

**Ximi** is a Kimi-inspired AI chat assistant you can run anywhere Node.js runs. It has a clean sidebar-and-chat UI, streams Markdown answers with code blocks, accepts text/code file attachments, and talks to **OpenRouter** (free and paid models with automatic plan routing), **FreeAI**, **NVIDIA NIM**, **Moonshot Kimi**, **OpenAI** or any OpenAI-compatible chat completions API.

> Ximi is an independent project inspired by the look and feel of modern AI chat apps. It does not bundle any NVIDIA, Kimi/Moonshot, OpenRouter or OpenAI assets or keys — you bring your own API key, or use the built-in offline demo mode.

## Features

- **OpenRouter with automatic free/paid routing** — pick the **Free** plan to use free models (IDs ending in `:free`, default `nvidia/nemotron-3.5-lightning:free`) or the **Paid** plan to use premium models (default `moonshotai/kimi-k3.1-pro`). If the selected model does not fit the active plan, Ximi replaces it with the plan's default automatically. The server enforces the same rule, so a free-plan request can never reach a paid model.
- **FreeAI** — all free models, default `auto/coding:free`, plus `auto/chat:free`, `auto/reasoning:free` and the `cheaperinference/*` list.
- **NVIDIA NIM** — `https://integrate.api.nvidia.com/v1`, default `nvidia/nemotron-3.5-lightning-30b-a3b`, with a live model list fetched from `GET /v1/models` (embedding/guard/rerank/media models are filtered out automatically).
- **Full model picker in chat** — click the model pill in the top bar or the model button in the composer: search, browse the live list, refresh it, and switch models per chat. OpenRouter entries are tagged **Free** or **Paid**; picking one switches the plan to match. Each chat remembers its model.
- **Kimi-style built-in system prompt** — Ximi sends a Kimi-inspired default system prompt (`lib/prompt.mjs`) before your messages: match the user's language, keep Markdown structure light, lead with the answer, prefer plain language, be honest about uncertainty, and don't invent facts. Add your own instructions in Settings → System prompt to replace it.
- **Kimi-style chat UI** — collapsible sidebar with chat history (Today / Yesterday / Previous 7 days / Previous 30 days / Older), search, rename, delete, and `⌘/Ctrl+K` for a new chat.
- **Streaming answers** — replies render live as Markdown (headings, lists, task lists, tables, blockquotes, links, inline code, fenced code blocks with a Copy button). Thinking/reasoning output from reasoning models is shown in a collapsible panel.
- **Other providers** — Moonshot/Kimi (international & China), OpenAI, and a custom Base URL field for any OpenAI-compatible endpoint.
- **Honest Demo mode** — works with no key and no network. Greetings, arithmetic (e.g. `15% of 240`), extractive summaries (`Summarize: …`), starter code, short tech knowledge notes, poems/jokes/ideas. Every demo reply is clearly tagged **Demo response**.
- **File attachments** — attach text/code files (≤ 200 KB each, up to 5) via the paperclip, paste, or drag & drop.
- **Light & dark themes**, export any chat as Markdown, responsive layout for mobile.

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

Never commit real keys. Locally, put secrets in `~/.ximi.env` or a repo-root `.env` file (both are loaded automatically on server start and git-ignored; real environment variables win). In a Codespace, add them as Codespaces secrets, or put them in `~/.ximi.env` inside the Codespace.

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
```

## API

- `GET /api/health` → `{ ok, app, version, mode, time }`
- `GET /api/config` → `{ app, version, serverKey, serverKeys, defaultBaseUrl, defaultModel, defaultProvider, defaultPlan, systemPrompt, systemPromptSource, providers }`
- `POST /api/models` with `{ baseUrl, apiKey?, chatOnly? }` → `{ models: ["…"], source, count }` — proxies `GET {baseUrl}/models` with the typed key or the matching server key; `chatOnly: true` drops embedding/rerank/guard/detection/media models and non-text outputs. Custom endpoints never receive a server key.
- `POST /api/chat` with `{ messages: [{ role: "user" | "assistant", content }], provider: "demo" | "api", apiKey?, baseUrl?, model?, plan?: "free" | "paid", systemPrompt? }` → `text/event-stream` with `data:` frames:
  - `{ type: "meta", mode, model, baseUrl?, plan?, routed?, requestedModel? }` — `model` is the model actually called after plan routing
  - `{ type: "reasoning", text }`
  - `{ type: "delta", text }`
  - `{ type: "finish", reason }`
  - `{ type: "error", message, status? }`
  - `{ type: "done" }`

For OpenRouter, `plan: "free"` with a paid `model` is routed to the free default, and `plan: "paid"` with a free `model` is routed to the paid default. The response `meta` reports the routed model and the originally requested one.

## Built-in Kimi-style prompt

`lib/prompt.mjs` holds Ximi's default system prompt, sent as the first `system` message unless you enter a custom System prompt in Settings. It is a chat adaptation of the built-in agent prompt extracted from the installed Kimi 3.2.25 desktop bundle (the daimon bundle's `system.md`, `coding_default` and `delivering_work_default` sections found in `kernel-bundle.mjs`): match the user's language, keep Markdown structure light, put the answer/findings in the final message, lead with the most important information, use plain language, write code that fits the surrounding code, do not claim unverified checks, say when evidence shows the user is wrong, and treat compaction summaries as accurate. Tool/shell-specific instructions were replaced with chat-appropriate honesty rules because Ximi has no shell or file-editing tools.

Kimi's hosted web-chat prompt is applied server-side by Moonshot and is not present in the desktop client, so it could not be extracted from the installed app.

## Privacy

- Chat history, settings and API keys live in your browser's `localStorage` (`ximi.chats.v2`, `ximi.settings.v2`). Clearing site data removes them.
- In API mode your browser sends the key (if you typed one) to the local Ximi server, which forwards it to the provider endpoint you configured. A key from the server environment is only sent to that provider's matching base URL.
- Attached files are read with `file.text()` in the browser and included only in that message's request.

## License

MIT
