#!/usr/bin/env node
// Ximi — zero-dependency Kimi-style AI chat assistant server.
// Serves the browser UI and proxies chat requests to any OpenAI-compatible
// chat completions endpoint (Moonshot / Kimi, OpenAI, custom). Falls back to a
// built-in offline demo responder when no API key is available.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemoReply } from './lib/demo.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const APP_VERSION = '2.0.0';

// Optional server-side key (so a Codespace can share one key via secrets).
const SERVER_KEY =
  process.env.XIMI_API_KEY ||
  process.env.KIMI_API_KEY ||
  process.env.MOONSHOT_API_KEY ||
  process.env.OPENAI_API_KEY ||
  '';

const DEFAULT_BASE_URL =
  process.env.XIMI_BASE_URL ||
  (process.env.OPENAI_API_KEY && !process.env.KIMI_API_KEY && !process.env.MOONSHOT_API_KEY && !process.env.XIMI_API_KEY
    ? 'https://api.openai.com/v1'
    : 'https://api.moonshot.ai/v1');

const DEFAULT_MODEL = process.env.XIMI_MODEL || 'kimi-k2-turbo-preview';

const PROVIDERS = [
  {
    id: 'moonshot-intl',
    label: 'Moonshot / Kimi — International',
    baseUrl: 'https://api.moonshot.ai/v1',
    models: ['kimi-k2-turbo-preview', 'kimi-k2-thinking', 'kimi-latest', 'moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
  },
  {
    id: 'moonshot-cn',
    label: 'Moonshot / Kimi — China',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-turbo-preview', 'kimi-k2-thinking', 'kimi-latest', 'moonshot-v1-128k', 'moonshot-v1-32k', 'moonshot-v1-8k'],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    baseUrl: '',
    models: [],
    keyUrl: '',
  },
];

const DEFAULT_SYSTEM_PROMPT = [
  'You are Ximi, a friendly, precise AI assistant.',
  'Answer clearly and structure longer answers with Markdown (headings, short lists, tables when useful).',
  'Always tag code blocks with the correct language and keep examples focused.',
  'If you are not sure about something, say so instead of inventing facts.',
  'Reply in the same language the user writes in.',
].join(' ');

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

async function streamUpstream(res, { baseUrl, apiKey, model, messages, signal }) {
  const url = `${baseUrl}/chat/completions`;
  sendEvent(res, { type: 'meta', mode: 'api', model, baseUrl });

  let upstream;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, stream: true }),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    const reason = err?.cause?.code || err?.message || 'network error';
    sendEvent(res, {
      type: 'error',
      message: `Could not reach ${url} (${reason}). Check the Base URL in Settings and your network connection.`,
    });
    sendEvent(res, { type: 'done' });
    res.end();
    return;
  }

  if (!upstream.ok) {
    const raw = await upstream.text().catch(() => '');
    let detail = raw.slice(0, 600);
    try {
      const parsed = JSON.parse(raw);
      detail = parsed?.error?.message || parsed?.message || detail;
    } catch {
      /* keep raw text */
    }
    const hints = {
      400: 'The provider rejected the request. The model name may be invalid for this endpoint.',
      401: 'The API key was rejected. Double-check it in Settings.',
      403: 'Access denied. Your key may not have permission to use this model.',
      404: 'Endpoint or model not found. Check the Base URL and model name.',
      429: 'Rate limit or quota exceeded. Wait a moment or check your provider balance.',
      500: 'The provider had an internal error. Try again in a moment.',
      502: 'The provider is temporarily unreachable. Try again in a moment.',
      503: 'The provider is overloaded. Try again in a moment.',
    };
    sendEvent(res, {
      type: 'error',
      status: upstream.status,
      message: `${hints[upstream.status] || 'The provider returned an error.'} (HTTP ${upstream.status})${detail ? ` — ${detail}` : ''}`,
    });
    sendEvent(res, { type: 'done' });
    res.end();
    return;
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let done = false;

  try {
    while (!done) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });

      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line || !line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') {
          done = true;
          break;
        }
        let json;
        try {
          json = JSON.parse(payload);
        } catch {
          continue;
        }
        const choice = json.choices?.[0];
        const delta = choice?.delta || {};
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          sendEvent(res, { type: 'reasoning', text: delta.reasoning_content });
        }
        if (typeof delta.content === 'string' && delta.content) {
          sendEvent(res, { type: 'delta', text: delta.content });
        }
        if (choice?.finish_reason) {
          sendEvent(res, { type: 'finish', reason: choice.finish_reason });
        }
      }
    }
  } catch (err) {
    if (!signal.aborted) {
      sendEvent(res, { type: 'error', message: `The response stream was interrupted: ${err?.message || err}` });
    }
  }

  if (!signal.aborted && !res.writableEnded) {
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

  const provider = body.provider === 'demo' ? 'demo' : 'api';
  const clientKey = clampString(body.apiKey, 400).trim();
  const apiKey = clientKey || SERVER_KEY;
  const baseUrl = normalizeBaseUrl(body.baseUrl);
  const model = clampString(body.model, 120).trim() || DEFAULT_MODEL;
  const systemPrompt = clampString(body.systemPrompt, 4000).trim() || DEFAULT_SYSTEM_PROMPT;

  if (provider === 'api' && !apiKey) {
    return sendJson(res, 400, {
      error: 'No API key configured. Add one in Settings or switch to Demo mode.',
      code: 'NO_API_KEY',
    });
  }
  if (provider === 'api' && !baseUrl) {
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
    if (provider === 'demo') {
      await streamDemo(res, messages, controller.signal);
    } else {
      const payload = [{ role: 'system', content: systemPrompt }, ...messages];
      await streamUpstream(res, { baseUrl, apiKey, model, messages: payload, signal: controller.signal });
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
      return sendJson(res, 200, {
        app: 'Ximi',
        version: APP_VERSION,
        serverKey: Boolean(SERVER_KEY),
        defaultBaseUrl: DEFAULT_BASE_URL,
        defaultModel: DEFAULT_MODEL,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        providers: PROVIDERS,
      });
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

server.listen(PORT, HOST, () => {
  console.log(`\n  Ximi — AI chat assistant`);
  console.log(`  http://localhost:${PORT}`);
  console.log(`  mode: ${SERVER_KEY ? 'API key detected on server' : 'Demo (no server API key)'}\n`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
