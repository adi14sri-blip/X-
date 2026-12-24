#!/usr/bin/env node
// Ximi — zero-dependency Kimi-style AI chat assistant server.
// Serves the browser UI and proxies chat requests to any OpenAI-compatible
// chat completions endpoint (Moonshot / Kimi, OpenAI, custom). Falls back to a
// built-in offline demo responder when no API key is available.

import http from 'node:http';
import fs from 'node:fs/promises';
import { readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDemoReply } from './lib/demo.mjs';
import { DEFAULT_PROMPT_SOURCE, DEFAULT_SYSTEM_PROMPT } from './lib/prompt.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// Optional local secrets file (never committed): ~/.ximi.env or repo .env.
// Existing environment variables always win.
function loadEnvFile(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[m[1]] = value;
  }
}
loadEnvFile(path.join(os.homedir(), '.ximi.env'));
loadEnvFile(path.join(__dirname, '.env'));

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const APP_VERSION = '2.3.0';

// Optional server-side keys (so a Codespace can share keys via secrets/env).
// Provider-specific keys are preferred for their own endpoints; the generic
// XIMI_API_KEY is only used for the default provider.
const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const FREEAI_BASE_URL = 'https://www.freeai.com/api/v1';

const NVIDIA_API_KEY = process.env.NVIDIA_API_KEY || process.env.NVIDIA_NIM_API_KEY || '';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const FREEAI_API_KEY = process.env.FREEAI_API_KEY || '';
const OTHER_KEY = process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY || process.env.OPENAI_API_KEY || '';
const GENERIC_SERVER_KEY = process.env.XIMI_API_KEY || '';
const SERVER_KEY = GENERIC_SERVER_KEY || NVIDIA_API_KEY || OPENROUTER_API_KEY || FREEAI_API_KEY || OTHER_KEY;
const DEFAULT_PLAN = process.env.XIMI_PLAN === 'paid' ? 'paid' : 'free';
const OPENROUTER_MAX_TOKENS = Math.min(32_000, Math.max(256, Number(process.env.XIMI_MAX_TOKENS) || 3072));
// Abort an upstream request that stops producing SSE data for this long, so a
// stalled provider never leaves the chat spinning forever.
const UPSTREAM_IDLE_TIMEOUT_MS = Math.max(0, Number(process.env.XIMI_UPSTREAM_TIMEOUT_MS) || 120_000);

function pickDefaultBaseUrl() {
  if (process.env.XIMI_BASE_URL) return process.env.XIMI_BASE_URL;
  if (OPENROUTER_API_KEY) return OPENROUTER_BASE_URL;
  if (NVIDIA_API_KEY) return NVIDIA_BASE_URL;
  if (FREEAI_API_KEY) return FREEAI_BASE_URL;
  if (process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY) return 'https://api.moonshot.ai/v1';
  if (process.env.OPENAI_API_KEY) return 'https://api.openai.com/v1';
  return OPENROUTER_BASE_URL;
}

const DEFAULT_BASE_URL = pickDefaultBaseUrl();

function pickDefaultModel(baseUrl) {
  if (process.env.XIMI_MODEL) return process.env.XIMI_MODEL;
  if (/openrouter\.ai/i.test(baseUrl)) return DEFAULT_PLAN === 'paid' ? 'moonshotai/kimi-k3.1-pro' : 'nvidia/nemotron-3.5-lightning:free';
  if (/freeai\.com/i.test(baseUrl)) return 'auto/coding:free';
  if (/api\.openai\.com/i.test(baseUrl)) return 'gpt-4o-mini';
  if (/moonshot\.(ai|cn)/i.test(baseUrl)) return 'kimi-k2-turbo-preview';
  return 'nvidia/nemotron-3.5-lightning-30b-a3b';
}

const DEFAULT_MODEL = pickDefaultModel(DEFAULT_BASE_URL);

const PROVIDERS = [
  {
    id: 'nvidia',
    label: 'NVIDIA NIM (build.nvidia.com)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    keyPlaceholder: 'nvapi-…',
    liveModels: true,
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'poolside/laguna-xs-2.1',
      'moonshotai/kimi-k3.1-pro',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'nvidia/nemotron-3.5-bolt-e4b',
      'nvidia/nemotron-3.5-decision-8b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'nvidia/cosmos-reason2-8b',
      'qwen/qwen4-35b-a3b',
      'z-ai/glm-5.3-flash',
      'minimaxai/minimax-m3.1-flash',
      'stepfun-ai/step-5-preview',
      'thinkingmachines/inkling-2-mini',
      'thinkingmachines/inkling-2-small',
      'bigcode/starcoder2-15b',
      'google/gemma-3-12b-it',
      'google/gemma-3-4b-it',
    ],
  },
  {
    id: 'moonshot-intl',
    label: 'Moonshot / Kimi — International',
    baseUrl: 'https://api.moonshot.ai/v1',
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
    keyPlaceholder: 'sk-…',
    liveModels: true,
    models: ['kimi-k2-turbo-preview', 'kimi-k2-thinking', 'kimi-latest', 'moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],
  },
  {
    id: 'moonshot-cn',
    label: 'Moonshot / Kimi — China',
    baseUrl: 'https://api.moonshot.cn/v1',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    keyPlaceholder: 'sk-…',
    liveModels: true,
    models: ['kimi-k2-turbo-preview', 'kimi-k2-thinking', 'kimi-latest', 'moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter — free & paid models',
    baseUrl: OPENROUTER_BASE_URL,
    keyUrl: 'https://openrouter.ai/settings/keys',
    keyPlaceholder: 'sk-or-v1-…',
    liveModels: true,
    tiered: true,
    tierModels: {
      free: 'nvidia/nemotron-3.5-lightning:free',
      paid: 'moonshotai/kimi-k3.1-pro',
    },
    freeModels: [
      'nvidia/nemotron-3.5-lightning:free',
      'z-ai/glm-5.3:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'google/gemma-4-31b-it:free',
      'recursive/flint-v1.1:free',
    ],
    paidModels: [
      'moonshotai/kimi-k3.1-pro',
      'anthropic/claude-sonnet-5.6',
      'anthropic/claude-opus-5.6',
      'openai/gpt-5.4',
      'google/gemini-3.8-flash',
      'deepseek/deepseek-v4.1-flash',
      'z-ai/glm-5.3',
      'qwen/qwen4-max',
      'x-ai/grok-4.7',
    ],
    models: [
      'nvidia/nemotron-3.5-lightning:free',
      'z-ai/glm-5.3:free',
      'nvidia/nemotron-3.5-super-vl:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'google/gemma-4-31b-it:free',
      'recursive/flint-v1.1:free',
      'moonshotai/kimi-k3.1-pro',
      'anthropic/claude-sonnet-5.6',
      'anthropic/claude-opus-5.6',
      'openai/gpt-5.4',
      'google/gemini-3.8-flash',
      'deepseek/deepseek-v4.1-flash',
      'z-ai/glm-5.3',
      'qwen/qwen4-max',
      'x-ai/grok-4.7',
    ],
  },
  {
    id: 'freeai',
    label: 'FreeAI — free models',
    baseUrl: FREEAI_BASE_URL,
    keyUrl: 'https://www.freeai.com',
    keyPlaceholder: 'fai_…',
    liveModels: true,
    freeOnly: true,
    tierModels: {
      free: 'auto/coding:free',
      paid: 'auto/coding:free',
    },
    freeModels: [
      'auto/coding:free',
      'auto/chat:free',
      'auto/reasoning:free',
      'cheaperinference/nemotron-3.5-lightning-free',
      'cheaperinference/glyph-cluster',
      'cheaperinference/beam-contributor',
      'cheaperinference/flint-v1.1',
      'cheaperinference/toolcall',
    ],
    models: [
      'auto/coding:free',
      'auto/chat:free',
      'auto/reasoning:free',
      'cheaperinference/nemotron-3.5-lightning-free',
      'cheaperinference/glyph-cluster',
      'cheaperinference/beam-contributor',
      'cheaperinference/flint-v1.1',
      'cheaperinference/toolcall',
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyPlaceholder: 'sk-…',
    liveModels: true,
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    keyUrl: '',
    keyPlaceholder: 'API key',
    liveModels: true,
    models: [],
  },
];

const DEFAULT_PROVIDER =
  PROVIDERS.find((p) => p.baseUrl && DEFAULT_BASE_URL.replace(/\/+$/, '').startsWith(p.baseUrl.replace(/\/+$/, ''))) || null;

const PROVIDER_ENV_KEYS = {
  nvidia: [NVIDIA_API_KEY],
  openrouter: [OPENROUTER_API_KEY],
  freeai: [FREEAI_API_KEY],
  'moonshot-intl': [process.env.KIMI_API_KEY, process.env.MOONSHOT_API_KEY],
  'moonshot-cn': [process.env.KIMI_API_KEY, process.env.MOONSHOT_API_KEY],
  openai: [process.env.OPENAI_API_KEY],
};

const normalizeBase = (url) =>
  String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');

// Any OpenRouter host counts as OpenRouter even if the user pasted a slightly
// different path, so plan routing and the max_tokens credit cap still apply.
function isOpenRouterBase(baseUrl) {
  try {
    return /(^|\.)openrouter\.ai$/i.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

function providerForBaseUrl(baseUrl) {
  const base = normalizeBase(baseUrl);
  if (!base) return null;
  const exact = PROVIDERS.find((p) => p.baseUrl && normalizeBase(p.baseUrl) === base);
  if (exact) return exact;
  if (isOpenRouterBase(base)) return PROVIDERS.find((p) => p.id === 'openrouter') || null;
  return null;
}

function serverKeyForProvider(provider) {
  if (!provider) return '';
  const direct = (PROVIDER_ENV_KEYS[provider.id] || []).find(Boolean);
  if (direct) return direct;
  // Generic XIMI_API_KEY only applies to the configured default provider and
  // is never borrowed from another provider's named key.
  if (DEFAULT_PROVIDER && provider.id === DEFAULT_PROVIDER.id) return GENERIC_SERVER_KEY;
  return '';
}

// Resolve the key for one request. A key typed in the browser wins; otherwise
// the server key for the matched provider is used. Custom/unknown endpoints
// never receive a server key.
function resolveApiKey(baseUrl, clientKey) {
  const typed = clampString(clientKey, 400).trim();
  if (typed) return typed;
  return serverKeyForProvider(providerForBaseUrl(baseUrl));
}

// OpenRouter models ending in ":free" (or FreeAI's free catalogue) are free;
// every other OpenRouter model is billed as paid.
function isFreeModelFor(provider, model) {
  if (!provider) return false;
  if (provider.freeOnly) return true;
  if (!provider.tiered) return false;
  return /:free$/i.test(model) || /-free$/i.test(model) || (provider.freeModels || []).includes(model);
}

// Automatic tier routing: free plan -> a free model, paid plan -> a paid model.
// A model that already fits the plan is kept (so users can pick any free or any
// paid model); a mismatched or empty choice is replaced by the plan default.
function routeModelFor(provider, plan, requestedModel) {
  const wantPlan = plan === 'paid' ? 'paid' : 'free';
  const model = clampString(requestedModel, 120).trim();
  if (provider?.tiered && provider.tierModels) {
    if (!model) return { model: provider.tierModels[wantPlan], plan: wantPlan, routed: true };
    const free = isFreeModelFor(provider, model);
    if (wantPlan === 'free' && !free) return { model: provider.tierModels.free, plan: wantPlan, routed: true };
    if (wantPlan === 'paid' && free) return { model: provider.tierModels.paid, plan: wantPlan, routed: true };
    return { model, plan: wantPlan, routed: true };
  }
  return { model: model || DEFAULT_MODEL, plan: wantPlan, routed: false };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function sendJson(res, code, obj) {
  if (res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body is too large (limit 8 MB).'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function clampString(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function normalizeMessages(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const m of raw.slice(-60)) {
    if (!m || typeof m !== 'object') continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const content = clampString(m.content, 40_000).trim();
    if (!content) continue;
    out.push({ role: m.role, content });
  }
  // keep the total payload bounded
  let total = 0;
  const kept = [];
  for (let i = out.length - 1; i >= 0; i--) {
    total += out[i].content.length;
    if (total > 160_000 && kept.length) break;
    kept.unshift(out[i]);
  }
  while (kept.length && kept[0].role !== 'user') kept.shift();
  return kept;
}

function normalizeBaseUrl(raw) {
  const fallback = DEFAULT_BASE_URL;
  let value = clampString(raw, 500).trim();
  if (!value) value = fallback;
  value = value.replace(/\/+$/, '');
  // Accept a full /chat/completions URL too.
  value = value.replace(/\/chat\/completions$/i, '');
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return value;
}

function sendEvent(res, obj) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

/* ------------------------------------------------------------------ */
/* demo mode                                                           */
/* ------------------------------------------------------------------ */

async function streamDemo(res, messages, signal) {
  sendEvent(res, { type: 'meta', mode: 'demo', model: 'demo-offline' });
  const reply = buildDemoReply(messages);

  // Stream in small chunks so the UI shows a natural typing effect.
  const chunks = reply.match(/\s*\S+|\s+/g) || [reply];
  let buffer = '';
  let count = 0;
  for (const chunk of chunks) {
    if (signal.aborted || res.writableEnded || res.destroyed) break;
    buffer += chunk;
    count += 1;
    if (count % 2 === 0 || buffer.length > 24) {
      sendEvent(res, { type: 'delta', text: buffer });
      buffer = '';
      await sleep(14);
    }
  }
  if (buffer && !signal.aborted) sendEvent(res, { type: 'delta', text: buffer });
  if (!signal.aborted) {
    sendEvent(res, { type: 'done' });
    res.end();
  }
}

/* ------------------------------------------------------------------ */
/* upstream (OpenAI-compatible) streaming                               */
/* ------------------------------------------------------------------ */

const ERROR_HINTS = {
  400: 'The provider rejected the request. The model name may be invalid for this endpoint.',
  401: 'The API key was rejected. Double-check it in Settings.',
  402: 'Payment required — the provider account has no credits for this model. On OpenRouter, switch to the Free plan or add credits.',
  403: 'Access denied. Your key may not have permission to use this model.',
  404: 'Endpoint or model not found. Check the Base URL and model name.',
  408: 'The provider timed out. Try again in a moment.',
  429: 'Rate limit or quota exceeded. Wait a moment or check your provider balance.',
  500: 'The provider had an internal error. Try again in a moment.',
  502: 'The provider is temporarily unreachable. Try again in a moment.',
  503: 'The provider is overloaded. Try again in a moment.',
  504: 'The provider gateway timed out. Try again in a moment.',
};

function upstreamErrorText(status, detail) {
  const hint = ERROR_HINTS[status] || 'The provider returned an error.';
  const clean = clampString(typeof detail === 'string' ? detail : JSON.stringify(detail), 600);
  return `${hint}${status ? ` (HTTP ${status})` : ''}${clean ? ` — ${clean}` : ''}`;
}

// Some gateways put an HTTP-like status inside an error payload delivered with
// a 200 SSE stream, e.g. { error: { message, code: 402 } }.
function embeddedErrorStatus(json) {
  const raw = json?.error?.status ?? json?.error?.code ?? json?.status;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{3}$/.test(raw) ? Number(raw) : 0;
  return n >= 400 && n <= 599 ? n : 0;
}

function errorDetailFromJson(json) {
  const e = json?.error;
  if (!e) return '';
  if (typeof e === 'string') return e;
  if (typeof e?.message === 'string') return e.message;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

async function streamUpstream(res, { baseUrl, apiKey, model, messages, signal, plan, routed, requestedModel, maxTokens }) {
  const url = `${baseUrl}/chat/completions`;
  sendEvent(res, {
    type: 'meta',
    mode: 'api',
    model,
    baseUrl,
    plan,
    routed: Boolean(routed),
    requestedModel: requestedModel || model,
  });

  // Per-request controller so an idle timeout can abort the upstream fetch
  // without touching the caller's AbortSignal (which also covers client
  // disconnects).
  const runController = new AbortController();
  const forwardAbort = () => runController.abort();
  if (signal.aborted) runController.abort();
  else signal.addEventListener('abort', forwardAbort, { once: true });

  let idleTimer = null;
  let timedOut = false;
  const idleMs = UPSTREAM_IDLE_TIMEOUT_MS;
  const armIdle = () => {
    clearTimeout(idleTimer);
    if (!idleMs) return;
    idleTimer = setTimeout(() => {
      timedOut = true;
      runController.abort();
    }, idleMs);
  };
  const cleanup = () => {
    clearTimeout(idleTimer);
    signal.removeEventListener('abort', forwardAbort);
  };
  const fail = (message, extra = {}) => {
    if (signal.aborted || res.writableEnded || res.destroyed) return;
    sendEvent(res, { type: 'error', message, ...extra });
    sendEvent(res, { type: 'done' });
    res.end();
  };
  const timeoutMessage = () =>
    `The provider stopped responding (no data for ${Math.round(idleMs / 1000)}s). Try again, pick a lighter model, or check the provider status.`;

  let upstream;
  const requestBody = { model, messages, stream: true };
  if (maxTokens) requestBody.max_tokens = maxTokens;
  armIdle();
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://github.com/adi14sri-blip/X-',
        'X-Title': 'Ximi',
      },
      body: JSON.stringify(requestBody),
      signal: runController.signal,
    });
  } catch (err) {
    cleanup();
    if (signal.aborted) return;
    if (timedOut) return fail(timeoutMessage(), { code: 'UPSTREAM_TIMEOUT' });
    const reason = err?.cause?.code || err?.message || 'network error';
    return fail(`Could not reach ${url} (${reason}). Check the Base URL in Settings and your network connection.`, {
      code: 'UPSTREAM_UNREACHABLE',
    });
  }

  if (!upstream.ok) {
    const raw = await upstream.text().catch(() => '');
    cleanup();
    if (signal.aborted) return;
    let detail = raw.slice(0, 600);
    try {
      const parsed = JSON.parse(raw);
      detail = errorDetailFromJson(parsed) || parsed?.message || detail;
    } catch {
      /* keep raw text */
    }
    return fail(upstreamErrorText(upstream.status, detail), {
      status: upstream.status,
      code: upstream.status === 402 ? 'INSUFFICIENT_CREDITS' : 'UPSTREAM_ERROR',
    });
  }

  const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
  const isSse = contentType.includes('text/event-stream');

  // Some gateways ignore stream:true and reply with one JSON document. Handle
  // that instead of treating it as an empty stream (the old "no answer" bug).
  if (!isSse) {
    let raw = '';
    try {
      raw = await upstream.text();
      let json;
      try {
        json = JSON.parse(raw);
      } catch {
        // Content-Type lied and the gateway sent SSE without the right header.
        if (/^\s*(data:|event:|:)/m.test(raw)) {
          cleanup();
          return await consumeSseText(raw);
        }
        cleanup();
        return fail(`The provider returned an unexpected non-streaming response. ${raw.slice(0, 300)}`.trim(), {
          code: 'BAD_UPSTREAM_RESPONSE',
        });
      }
      cleanup();
      if (signal.aborted) return;
      const errText = errorDetailFromJson(json);
      const embedded = errText && !Array.isArray(json?.choices);
      if (embedded) {
        return fail(upstreamErrorText(embeddedErrorStatus(json), errText), {
          code: embeddedErrorStatus(json) === 402 ? 'INSUFFICIENT_CREDITS' : 'UPSTREAM_ERROR',
          ...(embeddedErrorStatus(json) ? { status: embeddedErrorStatus(json) } : {}),
        });
      }
      const choice = json?.choices?.[0];
      const reasoning =
        choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (reasoning) sendEvent(res, { type: 'reasoning', text: String(reasoning) });
      const content = textFromContent(choice?.message?.content ?? choice?.delta?.content ?? choice?.text);
      if (content) sendEvent(res, { type: 'delta', text: content });
      if (choice?.finish_reason) sendEvent(res, { type: 'finish', reason: choice.finish_reason });
      if (!signal.aborted) {
        sendEvent(res, { type: 'done' });
        res.end();
      }
      return;
    } catch (err) {
      cleanup();
      if (signal.aborted) return;
      return fail(`Could not read the provider response: ${err?.message || err}`, { code: 'UPSTREAM_READ_ERROR' });
    }
  }

  async function consumeSseText(text) {
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      const errText = errorDetailFromJson(json);
      if (errText && !Array.isArray(json?.choices)) {
        const errStatus = embeddedErrorStatus(json);
        return fail(upstreamErrorText(errStatus, errText), {
          code: errStatus === 402 ? 'INSUFFICIENT_CREDITS' : 'UPSTREAM_ERROR',
          ...(errStatus ? { status: errStatus } : {}),
        });
      }
      const choice = json?.choices?.[0];
      const delta = choice?.delta || {};
      const reasoning =
        typeof delta.reasoning_content === 'string' && delta.reasoning_content
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : '';
      if (reasoning) sendEvent(res, { type: 'reasoning', text: reasoning });
      const content =
        textFromContent(delta.content) || (typeof choice?.message?.content === 'string' ? choice.message.content : '');
      if (content) sendEvent(res, { type: 'delta', text: content });
      if (choice?.finish_reason) sendEvent(res, { type: 'finish', reason: choice.finish_reason });
    }
    if (!signal.aborted) {
      sendEvent(res, { type: 'done' });
      res.end();
    }
  }

  if (!upstream.body) {
    cleanup();
    return fail('The provider returned an empty response body.', { code: 'BAD_UPSTREAM_RESPONSE' });
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;
  let streamError = '';
  let streamErrorExtra = {};

  // Returns true when the stream should stop (an error payload was seen).
  const handlePayload = (payload) => {
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      return false;
    }
    if (!json || typeof json !== 'object') return false;
    const errText = errorDetailFromJson(json);
    if (errText && !Array.isArray(json.choices)) {
      streamError = upstreamErrorText(embeddedErrorStatus(json), errText);
      streamErrorExtra = {
        code: embeddedErrorStatus(json) === 402 ? 'INSUFFICIENT_CREDITS' : 'UPSTREAM_ERROR',
        ...(embeddedErrorStatus(json) ? { status: embeddedErrorStatus(json) } : {}),
      };
      return true;
    }
    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    if (!choice) return false;
    const delta = choice.delta || {};
    // NVIDIA NIM / DeepSeek reasoning models use reasoning_content; some use reasoning.
    const reasoning =
      typeof delta.reasoning_content === 'string' && delta.reasoning_content
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : typeof choice.message?.reasoning_content === 'string'
            ? choice.message.reasoning_content
            : '';
    if (reasoning) sendEvent(res, { type: 'reasoning', text: reasoning });
    // Some providers emit a final full message instead of a delta.
    let content = textFromContent(delta.content);
    if (!content) content = textFromContent(choice.message?.content) || textFromContent(choice.text);
    if (content) sendEvent(res, { type: 'delta', text: content });
    if (choice.finish_reason) sendEvent(res, { type: 'finish', reason: choice.finish_reason });
    return false;
  };

  const handleLine = (rawLine) => {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith(':')) return false;
    if (!line.startsWith('data:')) return false;
    const payload = line.slice(5).trim();
    if (!payload) return false;
    if (payload === '[DONE]') return true;
    return handlePayload(payload);
  };

  try {
    while (!done) {
      armIdle();
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      armIdle();
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (handleLine(line)) {
          done = true;
          break;
        }
      }
    }
    // Flush any final line that arrived without a trailing newline.
    if (!done && !streamError) {
      buffer += decoder.decode();
      if (buffer.trim()) handleLine(buffer);
    }
    if (streamError) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    }
  } catch (err) {
    if (!signal.aborted && !timedOut && !streamError) {
      streamError = `The response stream was interrupted: ${err?.message || err}`;
      streamErrorExtra = { code: 'STREAM_INTERRUPTED' };
    }
  }

  cleanup();
  if (signal.aborted) return;
  if (!streamError && timedOut) {
    streamError = timeoutMessage();
    streamErrorExtra = { code: 'UPSTREAM_TIMEOUT' };
  }
  if (streamError) sendEvent(res, { type: 'error', message: streamError, ...streamErrorExtra });
  if (!res.writableEnded && !res.destroyed) {
    sendEvent(res, { type: 'done' });
    res.end();
  }
}

/* ------------------------------------------------------------------ */
/* static files                                                        */
/* ------------------------------------------------------------------ */

async function serveStatic(res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html') headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    if (path.extname(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const data = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  }
}

/* ------------------------------------------------------------------ */
/* live model list (GET {baseUrl}/models)                              */
/* ------------------------------------------------------------------ */

function friendlyUpstreamError(status, detail, baseUrl) {
  const hints = {
    400: 'The provider rejected the request. Check the Base URL and model name.',
    401: 'The API key was rejected. Double-check it in Settings.',
    403: 'Access denied. Your key may not have permission to list models.',
    404: 'The models endpoint was not found at this Base URL.',
    429: 'Rate limit or quota exceeded. Wait a moment and try again.',
    500: 'The provider had an internal error. Try again in a moment.',
    502: 'The provider is temporarily unreachable. Try again in a moment.',
    503: 'The provider is overloaded. Try again in a moment.',
  };
  return `${hints[status] || 'The provider returned an error.'} (HTTP ${status})${detail ? ` — ${detail}` : ''}`;
}

// Embedding / reranking / guard / detection / media-generation models are not chat models.
const NON_CHAT_MODEL_RE =
  /(embed|rerank|retriev|clip|guard|detector|moderation|whisper|transcribe|speech|tts|pii|decider|calibration|translate|lyria|imagen|veo|sora|dall-e|flux|stable-diffusion|seedream|seedance|hailuo|runway|udio|suno|eleven)/i;
// Keep this vendor name boundary-aware: "inkling" contains the letters "kling".
const NON_CHAT_MODEL_EXTRA_RE = /(^|[/_.-])kling([/_.-]|$)/i;

function parseModelList(json, { chatOnly = false } = {}) {
  let list = [];
  if (Array.isArray(json)) list = json;
  else if (Array.isArray(json?.data)) list = json.data;
  else if (Array.isArray(json?.models)) list = json.models;
  else if (Array.isArray(json?.result)) list = json.result;

  const ids = [];
  const seen = new Set();
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.id || item?.name || item?.model || item?.model_name;
    const id = typeof raw === 'string' ? raw.trim().replace(/^models\//, '') : '';
    if (!id || id.length > 160 || seen.has(id)) continue;
    if (chatOnly) {
      if (NON_CHAT_MODEL_RE.test(id) || NON_CHAT_MODEL_EXTRA_RE.test(id)) continue;
      // OpenRouter-style metadata: skip models that cannot output text.
      const outputs = item?.architecture?.output_modalities;
      if (Array.isArray(outputs) && outputs.length && !outputs.includes('text')) continue;
    }
    seen.add(id);
    ids.push(id);
    if (ids.length >= 500) break;
  }
  return ids;
}

async function handleModels(req, res) {
  let body;
  try {
    body = await readBody(req, 32 * 1024);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }

  const baseUrl = normalizeBaseUrl(body.baseUrl);
  if (!baseUrl) {
    return sendJson(res, 400, { error: 'The Base URL is not a valid http(s) URL.' });
  }
  const apiKey = resolveApiKey(baseUrl, body.apiKey);
  if (!apiKey) {
    return sendJson(res, 400, {
      error: 'Add an API key in Settings to load the live model list.',
      code: 'NO_API_KEY',
    });
  }

  const url = `${baseUrl}/models`;
  let upstream;
  try {
    upstream = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    const reason = err?.name === 'TimeoutError' ? 'timed out' : err?.cause?.code || err?.message || 'network error';
    return sendJson(res, 502, {
      error: `Could not reach ${url} (${reason}). Check the Base URL and your network connection.`,
    });
  }

  if (!upstream.ok) {
    const raw = await upstream.text().catch(() => '');
    let detail = raw.slice(0, 400);
    try {
      const parsed = JSON.parse(raw);
      detail = parsed?.error?.message || parsed?.message || parsed?.detail || detail;
    } catch {
      /* keep raw text */
    }
    if (typeof detail === 'object') detail = JSON.stringify(detail).slice(0, 400);
    return sendJson(res, upstream.status === 401 || upstream.status === 403 ? 401 : 502, {
      error: friendlyUpstreamError(upstream.status, detail, baseUrl),
      status: upstream.status,
    });
  }

  let json;
  try {
    json = await upstream.json();
  } catch {
    return sendJson(res, 502, { error: 'The provider returned an unexpected response for the model list.' });
  }

  const models = parseModelList(json, { chatOnly: body.chatOnly === true });
  return sendJson(res, 200, { models, source: baseUrl, count: models.length });
}

/* ------------------------------------------------------------------ */
/* chat route                                                          */
/* ------------------------------------------------------------------ */

async function handleChat(req, res) {
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.message });
  }

  const messages = normalizeMessages(body.messages);
  if (!messages.length) {
    return sendJson(res, 400, { error: 'Send at least one non-empty user message.' });
  }
  const last = messages[messages.length - 1];
  if (last.role !== 'user') {
    return sendJson(res, 400, { error: 'The last message must come from the user.' });
  }

  const mode = body.provider === 'demo' ? 'demo' : 'api';
  const baseUrl = normalizeBaseUrl(body.baseUrl);
  const apiProvider = providerForBaseUrl(baseUrl);
  const apiKey = resolveApiKey(baseUrl, body.apiKey);
  const plan = body.plan === 'paid' ? 'paid' : body.plan === 'free' ? 'free' : DEFAULT_PLAN;
  const requestedModel = clampString(body.model, 120).trim();
  const routed = routeModelFor(apiProvider, plan, requestedModel);
  const model = routed.model;
  const systemPrompt = clampString(body.systemPrompt, 4000).trim() || DEFAULT_SYSTEM_PROMPT;

  if (mode === 'api' && !apiKey) {
    return sendJson(res, 400, {
      error: 'No API key configured. Add one in Settings or switch to Demo mode.',
      code: 'NO_API_KEY',
    });
  }
  if (mode === 'api' && !baseUrl) {
    return sendJson(res, 400, { error: 'The Base URL in Settings is not a valid http(s) URL.' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const controller = new AbortController();
  let clientGone = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientGone = true;
      controller.abort();
    }
  });

  try {
    if (mode === 'demo') {
      await streamDemo(res, messages, controller.signal);
    } else {
      const payload = [{ role: 'system', content: systemPrompt }, ...messages];
      await streamUpstream(res, {
        baseUrl,
        apiKey,
        model,
        messages: payload,
        signal: controller.signal,
        plan: apiProvider?.tiered ? plan : undefined,
        routed: routed.routed,
        requestedModel,
        // OpenRouter reserves credit against max_tokens; a finite cap keeps
        // free-tier keys (and low-balance paid accounts) usable.
        maxTokens: apiProvider?.tiered ? OPENROUTER_MAX_TOKENS : 0,
      });
    }
  } catch (err) {
    if (!clientGone) {
      console.error('[ximi] chat error:', err);
      sendEvent(res, { type: 'error', message: `Unexpected server error: ${err?.message || err}` });
      sendEvent(res, { type: 'done' });
    }
  } finally {
    if (!res.writableEnded && !clientGone) res.end();
  }
}

/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const p = url.pathname;

    if (p === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        app: 'Ximi',
        version: APP_VERSION,
        mode: SERVER_KEY ? 'api' : 'demo',
        time: new Date().toISOString(),
      });
    }

    if (p === '/api/config') {
      const serverKeys = {};
      for (const provider of PROVIDERS) {
        if (provider.id !== 'custom') serverKeys[provider.id] = Boolean(serverKeyForProvider(provider));
      }
      return sendJson(res, 200, {
        app: 'Ximi',
        version: APP_VERSION,
        serverKey: Boolean(SERVER_KEY),
        serverKeys,
        defaultBaseUrl: DEFAULT_BASE_URL,
        defaultModel: DEFAULT_MODEL,
        defaultProvider: DEFAULT_PROVIDER?.id || 'custom',
        defaultPlan: DEFAULT_PLAN,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        systemPromptSource: DEFAULT_PROMPT_SOURCE,
        providers: PROVIDERS,
      });
    }

    if (p === '/api/models' && req.method === 'POST') {
      return handleModels(req, res);
    }

    if (p === '/api/chat' && req.method === 'POST') {
      return handleChat(req, res);
    }

    if (p.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'Unknown API route' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Method not allowed');
    }

    return serveStatic(res, p);
  } catch (err) {
    console.error('[ximi] request error:', err);
    sendJson(res, 500, { error: String(err?.message || err) });
  }
});

// Compare real paths: Node resolves import.meta.url through symlinks (e.g.
// /var -> /private/var on macOS), while process.argv[1] keeps the invoked path.
function canonicalFileUrl(p) {
  try {
    return pathToFileURL(realpathSync(p)).href;
  } catch {
    return pathToFileURL(path.resolve(p)).href;
  }
}

const isMainModule = process.argv[1] && canonicalFileUrl(process.argv[1]) === canonicalFileUrl(fileURLToPath(import.meta.url));

if (isMainModule) {
  server.listen(PORT, HOST, () => {
    console.log(`\n  Ximi — AI chat assistant`);
    console.log(`  http://localhost:${PORT}`);
    console.log(`  provider default: ${DEFAULT_BASE_URL} (model: ${DEFAULT_MODEL}, plan: ${DEFAULT_PLAN})`);
    console.log(`  mode: ${SERVER_KEY ? 'API key detected on server' : 'Demo (no server API key)'}\n`);
  });

  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

export {
  APP_VERSION,
  PROVIDERS,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  DEFAULT_PLAN,
  serverKeyForProvider,
  providerForBaseUrl,
  resolveApiKey,
  isFreeModelFor,
  routeModelFor,
  normalizeBaseUrl,
  normalizeMessages,
  parseModelList,
  errorDetailFromJson,
  upstreamErrorText,
};
