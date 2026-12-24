// Zero-dependency server tests (node --test). Uses a throwaway HOME so no
// real ~/.ximi.env keys are ever read, and a local mock upstream instead of
// any real provider.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as ximi from '../server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startXimi(t, extraEnv = {}) {
  const port = await freePort();
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ximi-test-home-'));
  const child = spawn(NODE, ['server.mjs'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: home, PORT: String(port), HOST: '127.0.0.1', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`Ximi exited early:\n${logs}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`Ximi did not start:\n${logs}`);
    }
    await delay(40);
  }
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), delay(1500)]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await fs.rm(home, { recursive: true, force: true });
  });
  return { base, home, logs: () => logs };
}

async function startMock(t, handler) {
  const requests = [];
  const sockets = new Set();
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }
    const record = { method: req.method, url: req.url, headers: req.headers, body, raw };
    requests.push(record);
    try {
      await handler(req, res, body, record);
    } catch (err) {
      try {
        res.destroy(err);
      } catch {
        /* ignore */
      }
    }
  });
  srv.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => srv.close(resolve));
  });
  return { base: `http://127.0.0.1:${port}/v1`, port, requests };
}

function writeSse(res, payloads, { end = true } = {}) {
  if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
  for (const payload of payloads) {
    res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`);
  }
  if (end) res.end();
}

function parseSse(text) {
  return text
    .split('\n\n')
    .map((frame) => frame.trim())
    .filter(Boolean)
    .map((frame) => {
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      return JSON.parse(data);
    });
}

async function postChat(base, body, extra = {}) {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...extra,
  });
  const text = await res.text();
  const isSse = (res.headers.get('content-type') || '').includes('text/event-stream');
  return { status: res.status, isSse, text, events: isSse ? parseSse(text) : [], json: isSse ? null : JSON.parse(text) };
}

function text_delta(events) {
  return events
    .filter((e) => e.type === 'delta')
    .map((e) => e.text)
    .join('');
}

/* ------------------------------------------------------------------ */
/* pure helpers                                                        */
/* ------------------------------------------------------------------ */

test('package.json and server.mjs agree on the version', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(ximi.APP_VERSION, pkg.version);
});

test('OpenRouter plan routing: free plan never reaches a paid model', () => {
  const or = ximi.PROVIDERS.find((p) => p.id === 'openrouter');
  assert.deepEqual(ximi.routeModelFor(or, 'free', ''), { model: or.tierModels.free, plan: 'free', routed: true });
  assert.deepEqual(ximi.routeModelFor(or, 'free', 'moonshotai/kimi-k3.1-pro'), {
    model: or.tierModels.free,
    plan: 'free',
    routed: true,
  });
  assert.deepEqual(ximi.routeModelFor(or, 'free', 'z-ai/glm-5.3:free'), {
    model: 'z-ai/glm-5.3:free',
    plan: 'free',
    routed: true,
  });
});

test('OpenRouter plan routing: paid plan switches free/empty picks to a paid model', () => {
  const or = ximi.PROVIDERS.find((p) => p.id === 'openrouter');
  assert.deepEqual(ximi.routeModelFor(or, 'paid', ''), { model: or.tierModels.paid, plan: 'paid', routed: true });
  assert.deepEqual(ximi.routeModelFor(or, 'paid', 'nvidia/nemotron-3.5-lightning:free'), {
    model: or.tierModels.paid,
    plan: 'paid',
    routed: true,
  });
  assert.deepEqual(ximi.routeModelFor(or, 'paid', 'anthropic/claude-sonnet-5.6'), {
    model: 'anthropic/claude-sonnet-5.6',
    plan: 'paid',
    routed: true,
  });
  assert.deepEqual(ximi.routeModelFor(or, 'paid', 'some-new-paid-model'), {
    model: 'some-new-paid-model',
    plan: 'paid',
    routed: true,
  });
});

test('non-tiered providers keep the requested model (or the default when empty)', () => {
  const nvidia = ximi.PROVIDERS.find((p) => p.id === 'nvidia');
  assert.equal(ximi.routeModelFor(nvidia, 'free', 'meta/llama-3.1-8b-instruct').model, 'meta/llama-3.1-8b-instruct');
  assert.equal(ximi.routeModelFor(nvidia, 'free', '').model, ximi.DEFAULT_MODEL);
  assert.equal(ximi.routeModelFor(null, 'free', 'my-model').routed, false);
});

test('OpenRouter is recognised by host even when the pasted Base URL differs', () => {
  assert.equal(ximi.providerForBaseUrl('https://openrouter.ai/api/v1')?.id, 'openrouter');
  assert.equal(ximi.providerForBaseUrl('https://openrouter.ai/api/v1/')?.id, 'openrouter');
  assert.equal(ximi.providerForBaseUrl('https://openrouter.ai/api/v1/chat/completions')?.id, 'openrouter');
  assert.equal(ximi.providerForBaseUrl('https://integrate.api.nvidia.com/v1')?.id, 'nvidia');
  assert.equal(ximi.providerForBaseUrl('https://www.freeai.com/api/v1')?.id, 'freeai');
  assert.equal(ximi.providerForBaseUrl('https://evil.example/openrouter.ai/api/v1'), null);
});

test('Base URL normalization validates http(s) and strips chat/completions', () => {
  assert.equal(ximi.normalizeBaseUrl('https://openrouter.ai/api/v1/chat/completions/'), 'https://openrouter.ai/api/v1');
  assert.equal(ximi.normalizeBaseUrl('http://127.0.0.1:9999/v1'), 'http://127.0.0.1:9999/v1');
  assert.equal(ximi.normalizeBaseUrl('file:///etc/passwd'), null);
  assert.equal(ximi.normalizeBaseUrl('not a url'), null);
  assert.equal(ximi.normalizeBaseUrl('  '), ximi.DEFAULT_BASE_URL);
});

test('message normalization keeps only user/assistant turns ending in a user turn', () => {
  const messages = ximi.normalizeMessages([
    { role: 'system', content: 'ignore me' },
    { role: 'assistant', content: 'orphan' },
    { role: 'user', content: ' hello ' },
    { role: 'assistant', content: 'hi there' },
    { role: 'user', content: 'second question' },
    { role: 'assistant', content: '' },
    { role: 'tool', content: 'nope' },
  ]);
  assert.deepEqual(messages, [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi there' },
    { role: 'user', content: 'second question' },
  ]);
  assert.deepEqual(ximi.normalizeMessages('nope'), []);
});

test('model list parser keeps chat models and drops non-chat/vision-only ones', () => {
  const models = ximi.parseModelList(
    {
      data: [
        { id: 'meta/llama-3.1-8b-instruct' },
        { id: 'nvidia/llama-embedding' },
        { id: 'openai/whisper-large' },
        { id: 'kuaishou/kling-video' },
        { id: 'thinkingmachines/inkling-2-mini' },
        { id: 'google/gemini-image', architecture: { output_modalities: ['image'] } },
        { id: 'models/qwen/qwen3-32b' },
        'deepseek-ai/deepseek-r1',
        { id: 'deepseek-ai/deepseek-r1' },
        { id: '' },
      ],
    },
    { chatOnly: true },
  );
  assert.deepEqual(models, [
    'meta/llama-3.1-8b-instruct',
    'thinkingmachines/inkling-2-mini',
    'qwen/qwen3-32b',
    'deepseek-ai/deepseek-r1',
  ]);
});

/* ------------------------------------------------------------------ */
/* server integration                                                  */
/* ------------------------------------------------------------------ */

test('health and config advertise demo mode when no keys exist', async (t) => {
  const { base } = await startXimi(t);
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.app, 'Ximi');
  assert.equal(health.version, ximi.APP_VERSION);
  assert.equal(health.mode, 'demo');

  const config = await (await fetch(`${base}/api/config`)).json();
  assert.equal(config.serverKey, false);
  assert.equal(config.defaultPlan, 'free');
  assert.ok(config.providers.some((p) => p.id === 'openrouter' && p.tiered));
  assert.ok(config.providers.some((p) => p.id === 'freeai' && p.freeOnly));
  assert.ok(config.systemPrompt.length > 100);
  assert.match(config.systemPromptSource, /Kimi/i);
  assert.deepEqual(config.serverKeys, {
    nvidia: false,
    'moonshot-intl': false,
    'moonshot-cn': false,
    openrouter: false,
    freeai: false,
    openai: false,
  });
});

test('server key in env enables API mode and lets a request omit the client key', async (t) => {
  const mock = await startMock(t, (req, res) => {
    writeSse(res, [{ choices: [{ delta: { content: 'key from server' } }] }, '[DONE]']);
  });
  // A key named for one provider must not leak to another provider's endpoint.
  const { base } = await startXimi(t, { OPENROUTER_API_KEY: 'sk-or-test-server-key' });

  const config = await (await fetch(`${base}/api/config`)).json();
  assert.equal(config.serverKey, true);
  assert.equal(config.serverKeys.openrouter, true);
  assert.equal(config.serverKeys.nvidia, false);

  // No client key + unrelated endpoint => the server must refuse, not borrow OpenRouter's key.
  const refused = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    model: 'mock-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.code, 'NO_API_KEY');
  assert.equal(mock.requests.length, 0);

  // A client-supplied key for the custom endpoint is used normally.
  const ok = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'client-key',
    model: 'mock-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(ok.status, 200);
  assert.equal(text_delta(ok.events), 'key from server');
  assert.equal(mock.requests[0].headers.authorization, 'Bearer client-key');
});

test('demo mode answers without any key and tags the stream as demo', async (t) => {
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'demo',
    messages: [{ role: 'user', content: 'Hello Ximi' }],
  });
  assert.equal(res.status, 200);
  assert.equal(res.events[0].type, 'meta');
  assert.equal(res.events[0].mode, 'demo');
  assert.ok(text_delta(res.events).length > 5);
  assert.deepEqual(res.events.at(-1), { type: 'done' });

  const math = await postChat(base, { provider: 'demo', messages: [{ role: 'user', content: 'What is 15% of 240?' }] });
  assert.match(text_delta(math.events), /36/);
});

test('chat validation returns JSON errors before opening a stream', async (t) => {
  const { base } = await startXimi(t);
  const empty = await postChat(base, { provider: 'demo', messages: [] });
  assert.equal(empty.status, 400);
  assert.match(empty.json.error, /at least one/i);

  const notJson = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(notJson.status, 400);
  assert.match((await notJson.json()).error, /valid JSON/i);

  const unknown = await fetch(`${base}/api/nope`);
  assert.equal(unknown.status, 404);
  const traversal = await fetch(`${base}/..%2f..%2fetc/passwd`);
  assert.ok([200, 403, 404].includes(traversal.status));
  assert.doesNotMatch(await traversal.text(), /root:.*:0:0/);
});

test('streaming upstream SSE: system prompt, reasoning, deltas, finish and auth', async (t) => {
  const mock = await startMock(t, (req, res, body) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer test-key');
    assert.equal(body.stream, true);
    assert.equal(body.model, 'mock-model');
    assert.equal(body.messages[0].role, 'system');
    assert.ok(body.messages[0].content.length > 100);
    assert.equal(body.messages.at(-1).content, 'Say hi');
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking...' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'lo world' }, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'test-key',
    model: 'mock-model',
    messages: [{ role: 'user', content: 'Say hi' }],
  });
  assert.equal(res.status, 200);
  assert.equal(res.events[0].type, 'meta');
  assert.equal(res.events[0].mode, 'api');
  assert.equal(res.events[0].model, 'mock-model');
  assert.equal(text_delta(res.events), 'Hello world');
  assert.equal(
    res.events.filter((e) => e.type === 'reasoning').map((e) => e.text).join(''),
    'thinking...',
  );
  assert.deepEqual(res.events.find((e) => e.type === 'finish'), { type: 'finish', reason: 'stop' });
  assert.deepEqual(res.events.at(-1), { type: 'done' });
  assert.equal(res.events.filter((e) => e.type === 'error').length, 0);
});

test('gateway that ignores stream:true and returns plain JSON is handled', async (t) => {
  const mock = await startMock(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Plain JSON answer' }, finish_reason: 'stop' }],
      }),
    );
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'json-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(text_delta(res.events), 'Plain JSON answer');
  assert.equal(res.events.filter((e) => e.type === 'error').length, 0);
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('last SSE frame without a trailing blank line is not lost', async (t) => {
  const mock = await startMock(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'first ' } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'last' }, finish_reason: 'stop' }] })}`);
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(text_delta(res.events), 'first last');
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('error object inside a 200 SSE stream becomes a visible error', async (t) => {
  const mock = await startMock(t, (req, res, body, record) => {
    writeSse(res, [{ error: { message: 'upstream exploded', code: 500 } }, '[DONE]']);
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const err = res.events.find((e) => e.type === 'error');
  assert.ok(err, 'expected an error event');
  assert.match(err.message, /upstream exploded/);
  assert.doesNotMatch(err.message, /undefined/);
  assert.equal(err.code, 'UPSTREAM_ERROR');
  assert.equal(err.status, 500);
  assert.equal(text_delta(res.events), '');
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('SSE error payload carrying code 402 keeps the credits hint and status', async (t) => {
  const mock = await startMock(t, (req, res) => {
    writeSse(res, [{ error: { message: 'Insufficient credits for this model', code: 402 } }, '[DONE]']);
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'paid-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const err = res.events.find((e) => e.type === 'error');
  assert.ok(err, 'expected an error event');
  assert.equal(err.status, 402);
  assert.equal(err.code, 'INSUFFICIENT_CREDITS');
  assert.match(err.message, /Free plan/);
  assert.match(err.message, /Insufficient credits/);
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('HTTP 402 from a provider explains credits and keeps the status', async (t) => {
  const mock = await startMock(t, (req, res) => {
    res.writeHead(402, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Insufficient credits for this model', code: 402 } }));
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'paid-model',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const err = res.events.find((e) => e.type === 'error');
  assert.equal(err.status, 402);
  assert.equal(err.code, 'INSUFFICIENT_CREDITS');
  assert.match(err.message, /Free plan/);
  assert.match(err.message, /Insufficient credits/);
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('HTTP 401 from upstream maps to a key hint and status', async (t) => {
  const mock = await startMock(t, (req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
  });
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'bad',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const err = res.events.find((e) => e.type === 'error');
  assert.equal(err.status, 401);
  assert.match(err.message, /API key was rejected.*HTTP 401/);
});

test('unreachable upstream produces a visible error instead of hanging', async (t) => {
  const port = await freePort(); // nothing listens here
  const { base } = await startXimi(t);
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: 'k',
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const err = res.events.find((e) => e.type === 'error');
  assert.ok(err);
  assert.equal(err.code, 'UPSTREAM_UNREACHABLE');
  assert.match(err.message, /Could not reach/);
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('a stalled upstream times out with an error instead of spinning forever', async (t) => {
  const mock = await startMock(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial ' } }] })}\n\n`);
    // deliberately never end; the socket is destroyed when the test ends
  });
  const { base } = await startXimi(t, { XIMI_UPSTREAM_TIMEOUT_MS: '350' });
  const started = Date.now();
  const res = await postChat(base, {
    provider: 'api',
    baseUrl: mock.base,
    apiKey: 'k',
    model: 'slow',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 4000, `timeout took too long: ${elapsed}ms`);
  assert.equal(text_delta(res.events), 'partial ');
  const err = res.events.find((e) => e.type === 'error');
  assert.ok(err, 'expected timeout error');
  assert.equal(err.code, 'UPSTREAM_TIMEOUT');
  assert.match(err.message, /stopped responding/);
  assert.deepEqual(res.events.at(-1), { type: 'done' });
});

test('live model list proxy forwards the key, filters non-chat models and maps 401', async (t) => {
  const mock = await startMock(t, (req, res, body, record) => {
    if (record.headers.authorization === 'Bearer bad-key') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
      return;
    }
    assert.equal(req.url, '/v1/models');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        data: [
          { id: 'meta/llama-3.1-8b-instruct' },
          { id: 'nvidia/llama-embedding' },
          { id: 'openai/whisper-large' },
          { id: 'kuaishou/kling-video' },
          { id: 'thinkingmachines/inkling-2-mini' },
          { id: 'google/gemini-image', architecture: { output_modalities: ['image'] } },
        ],
      }),
    );
  });
  const { base } = await startXimi(t);

  const ok = await fetch(`${base}/api/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl: mock.base, apiKey: 'list-key', chatOnly: true }),
  });
  const okJson = await ok.json();
  assert.equal(ok.status, 200);
  assert.deepEqual(okJson.models, ['meta/llama-3.1-8b-instruct', 'thinkingmachines/inkling-2-mini']);
  assert.equal(okJson.count, 2);

  const bad = await fetch(`${base}/api/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl: mock.base, apiKey: 'bad-key', chatOnly: true }),
  });
  assert.equal(bad.status, 401);
  assert.match((await bad.json()).error, /API key was rejected/);

  const noKey = await fetch(`${base}/api/models`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl: 'https://api.openai.com/v1' }),
  });
  assert.equal(noKey.status, 400);
  assert.equal((await noKey.json()).code, 'NO_API_KEY');
});

test('static UI assets are served with the expected type', async (t) => {
  const { base } = await startXimi(t);
  const html = await fetch(`${base}/`);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /Ximi/);
  const js = await fetch(`${base}/js/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(await js.text(), /per-endpoint|Per-endpoint|reconcileKeys/i);
  const spa = await fetch(`${base}/some/client/route`);
  assert.equal(spa.status, 200);
  assert.match(await spa.text(), /<!doctype html/i);
  const missing = await fetch(`${base}/js/nope.js`);
  assert.equal(missing.status, 404);
});
