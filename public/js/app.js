// Ximi — Kimi-style AI chat assistant (browser app, zero dependencies).

import { $, debounce, deriveTitle, shortenMiddle, uid } from './util.js';
import { icon } from './icons.js';
import { emptyStateHtml, conversationHtml, messageHtml } from './render.js';
import { createSettingsController } from './settings.js';
import { createSidebar } from './sidebar.js';
import { createAttachments } from './attachments.js';
import { createModelPicker } from './modelpicker.js';

const LS_CHATS = 'ximi.chats.v2';
const LS_ACTIVE = 'ximi.active.v2';
const LS_SETTINGS = 'ximi.settings.v2';
const DEFAULT_SETTINGS = { provider: 'demo', apiKey: '', baseUrl: '', model: '', systemPrompt: '', plan: 'free', theme: 'light', keys: {} };
const FALLBACK_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const FALLBACK_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';
// Older curated NVIDIA NIM ids — replaced by the current live catalogue.
const LEGACY_NVIDIA_MODELS = new Set([
  'moonshotai/kimi-k2-instruct',
  'moonshotai/kimi-k2-instruct-0905',
  'deepseek-ai/deepseek-v3.1',
  'deepseek-ai/deepseek-r1',
  'deepseek-ai/deepseek-r1-distill-qwen-32b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3-235b-a22b',
  'qwen/qwen2.5-coder-32b-instruct',
  'qwen/qwq-32b',
  'meta/llama-4-maverick-17b-128e-instruct',
  'meta/llama-4-scout-17b-16e-instruct',
  'meta/llama-3.3-70b-instruct',
  'meta/llama-3.1-405b-instruct',
  'meta/llama-3.1-70b-instruct',
  'nvidia/llama-3.3-nemotron-super-49b-v1.5',
  'nvidia/llama-3.1-nemotron-ultra-253b-v1',
  'nvidia/llama-3.1-nemotron-70b-instruct',
  'mistralai/mistral-large-2-instruct',
  'mistralai/mixtral-8x22b-instruct-v0.1',
  'mistralai/codestral-22b-instruct-v0.1',
  'google/gemma-3-27b-it',
]);

let serverConfig = null;
let hadSavedSettings = false;
let chats = [];
let activeId = null;
let settings = { ...DEFAULT_SETTINGS };
let streaming = null; // { chatId, msgId, controller }
let ui = { sidebarOpen: true };
let prevModel = '';
let prevBaseUrl = '';

const appEl = $('#app');
const chatInner = $('#chatInner');
const chatScroll = $('#chatScroll');
const promptEl = $('#prompt');
const sendBtn = $('#sendBtn');

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

let toastTimer = null;
function toast(message) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyText(text, okMessage = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    toast(ok ? okMessage : 'Copy failed — select the text manually.');
    return ok;
  }
}

const isDesktop = () => window.innerWidth > 900;
const activeChat = () => chats.find((c) => c.id === activeId) || null;

/* ------------------------------------------------------------------ */
/* persistence                                                         */
/* ------------------------------------------------------------------ */

function loadLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_CHATS) || '[]');
    if (Array.isArray(raw)) {
      chats = raw
        .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.messages))
        .map((c) => ({
          id: c.id,
          title: typeof c.title === 'string' && c.title ? c.title : 'New chat',
          model: typeof c.model === 'string' ? c.model : '',
          createdAt: Number(c.createdAt) || Date.now(),
          updatedAt: Number(c.updatedAt) || Date.now(),
          messages: c.messages
            .filter((m) => m && typeof m.id === 'string' && (m.role === 'user' || m.role === 'assistant'))
            .map((m) => ({ ...m, streaming: false })),
        }));
    }
  } catch {
    chats = [];
  }

  try {
    const raw = localStorage.getItem(LS_SETTINGS);
    if (raw) {
      hadSavedSettings = true;
      const parsed = JSON.parse(raw);
      settings = { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
  settings.provider = settings.provider === 'api' ? 'api' : 'demo';
  settings.plan = settings.plan === 'paid' ? 'paid' : 'free';
  settings.theme = settings.theme === 'dark' ? 'dark' : 'light';
  for (const key of ['apiKey', 'baseUrl', 'model', 'systemPrompt']) {
    if (typeof settings[key] !== 'string') settings[key] = '';
  }
  // Per-endpoint API keys: { [providerId or "custom:<baseUrl>"]: key }. Older
  // saves only had one apiKey; migrate it to the endpoint it was used with.
  const keys = {};
  if (settings.keys && typeof settings.keys === 'object' && !Array.isArray(settings.keys)) {
    for (const [k, v] of Object.entries(settings.keys)) {
      if (typeof k === 'string' && typeof v === 'string') keys[k] = v.slice(0, 400);
    }
  }
  settings.keys = keys;
  if (settings.apiKey) {
    const keyId = providerKeyId(settings.baseUrl);
    if (!settings.keys[keyId]) settings.keys[keyId] = settings.apiKey;
  } else if (hadSavedSettings) {
    const stored = settings.keys[providerKeyId(settings.baseUrl)];
    if (stored) settings.apiKey = stored;
  }

  activeId = localStorage.getItem(LS_ACTIVE) || null;
  if (activeId && !chats.some((c) => c.id === activeId)) activeId = null;
}

function serializeState() {
  return JSON.stringify(
    chats.map((c) => ({
      id: c.id,
      title: c.title,
      model: c.model || '',
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messages: c.messages
        .filter((m) => !(m.role === 'assistant' && m.streaming && !m.content))
        .map((m) => {
          const copy = { ...m };
          delete copy.streaming;
          if (copy.attachments) copy.attachments = copy.attachments.map((a) => ({ name: a.name, size: a.size }));
          return copy;
        }),
    })),
  );
}

let saveTimer = null;
let quotaWarned = false;
function saveChats(immediate = false) {
  const write = () => {
    try {
      localStorage.setItem(LS_CHATS, serializeState());
      localStorage.setItem(LS_ACTIVE, activeId || '');
    } catch {
      if (!quotaWarned) {
        quotaWarned = true;
        toast('Browser storage is full — older chats may not be saved.');
      }
    }
  };
  clearTimeout(saveTimer);
  if (immediate) write();
  else saveTimer = setTimeout(write, 250);
}

function saveActive() {
  try {
    localStorage.setItem(LS_ACTIVE, activeId || '');
  } catch {
    /* ignore */
  }
}

function saveSettings() {
  try {
    localStorage.setItem(LS_SETTINGS, JSON.stringify(settings));
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------ */
/* mode + theme                                                        */
/* ------------------------------------------------------------------ */

const normalizeBase = (url) =>
  String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');

// Stable id for storing one API key per endpoint: known presets use the preset
// id; any other OpenAI-compatible Base URL gets its own "custom:<url>" slot, so
// switching endpoints never reuses (or leaks) another endpoint's key.
function providerKeyId(baseUrl = currentBaseUrl()) {
  const base = normalizeBase(baseUrl);
  const provider = (serverConfig?.providers || []).find(
    (p) => p.id !== 'custom' && p.baseUrl && normalizeBase(p.baseUrl) === base,
  );
  return provider ? provider.id : `custom:${base}`;
}

// Keep settings.apiKey (the key for the active endpoint) and settings.keys (one
// key per endpoint) in sync, migrating the pre-2.3 single-key layout and any
// custom:<base> keys that were saved before /api/config identified the preset.
function reconcileKeys() {
  if (!serverConfig) return;
  for (const p of serverConfig.providers || []) {
    if (p.id === 'custom' || !p.baseUrl) continue;
    const legacyId = `custom:${normalizeBase(p.baseUrl)}`;
    if (settings.keys[legacyId]) {
      if (!settings.keys[p.id]) settings.keys[p.id] = settings.keys[legacyId];
      delete settings.keys[legacyId];
    }
  }
  const base = normalizeBase(settings.baseUrl || serverConfig.defaultBaseUrl || '');
  if (!base) return;
  const id = providerKeyId(base);
  if (settings.apiKey) settings.keys[id] = settings.apiKey;
  else if (settings.keys[id]) settings.apiKey = settings.keys[id];
  else if (settings.keys.custom && id === 'custom') settings.apiKey = settings.keys.custom;
  saveSettings();
}

async function refreshServerConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) return false;
    serverConfig = await res.json();
    return true;
  } catch {
    return false;
  }
}

function currentBaseUrl() {
  return normalizeBase(settings.baseUrl || serverConfig?.defaultBaseUrl || FALLBACK_BASE_URL);
}

function currentProvider() {
  const base = currentBaseUrl();
  return (serverConfig?.providers || []).find((p) => p.baseUrl && normalizeBase(p.baseUrl) === base) || null;
}

function currentPlan() {
  return settings.plan === 'paid' ? 'paid' : 'free';
}

// Does the server hold a key for the selected provider (or the server default)?
function serverKeyAvailable(provider = currentProvider()) {
  if (!provider || !serverConfig) return false;
  const keys = serverConfig.serverKeys || {};
  if (Object.prototype.hasOwnProperty.call(keys, provider.id)) return Boolean(keys[provider.id]);
  return Boolean(
    serverConfig.serverKey && normalizeBase(serverConfig.defaultBaseUrl) === normalizeBase(provider.baseUrl),
  );
}

function usingApi() {
  return settings.provider === 'api' && Boolean(settings.apiKey.trim() || serverKeyAvailable());
}

function isFreeModel(provider, model) {
  if (!provider) return false;
  if (provider.freeOnly) return true;
  if (!provider.tiered) return false;
  return /:free$/i.test(model) || /-free$/i.test(model) || (provider.freeModels || []).includes(model);
}

// 'free' / 'paid' for tiered providers (OpenRouter), '' when the provider has
// only one tier or no automatic routing.
function modelTier(provider, model) {
  if (!provider?.tiered || !provider.tierModels) return '';
  return isFreeModel(provider, model) ? 'free' : 'paid';
}

// Each chat remembers the model it was started with; new chats use settings.model.
// For tiered providers the selected plan wins: free plan -> a free model, paid
// plan -> a paid model. A selection that already matches the plan is kept.
function rawChatModel(chat = activeChat()) {
  return (chat?.model || settings.model || serverConfig?.defaultModel || FALLBACK_MODEL).trim();
}

function chatModel(chat = activeChat()) {
  const model = rawChatModel(chat);
  const provider = currentProvider();
  if (provider?.tiered && provider.tierModels) {
    const plan = currentPlan();
    const tier = modelTier(provider, model);
    if (!model || (plan === 'free' && tier !== 'free') || (plan === 'paid' && tier === 'free')) {
      return provider.tierModels[plan] || model;
    }
  }
  return model;
}

function modelLabel(chat = activeChat()) {
  if (!usingApi()) return 'Demo mode';
  return chatModel(chat);
}

function modelHost() {
  const raw = settings.baseUrl || serverConfig?.defaultBaseUrl || '';
  try {
    return new URL(raw).host;
  } catch {
    return 'custom endpoint';
  }
}

function updateModeUI() {
  const api = usingApi();
  const chat = activeChat();
  const label = modelLabel(chat);
  const provider = currentProvider();
  const planText = provider?.tiered ? ` · ${currentPlan() === 'paid' ? 'Paid plan' : 'Free plan'}` : '';
  const providerName = provider ? provider.label.split(' — ')[0].split(' (')[0] : modelHost();
  $('#modeTitle').textContent = api ? label : 'Demo mode';
  $('#modeSub').textContent = api
    ? `Connected · ${providerName}${planText}`
    : 'Offline templates · click to connect a model';
  $('#modeDot').classList.toggle('api', api);
  $('#pillDot').classList.toggle('api', api);
  $('#modelPillText').textContent = api ? shortenMiddle(label, 30) : 'Demo mode';
  $('#modelPill').title = api ? `Model: ${label} · ${settings.baseUrl} — click to switch model` : 'Demo mode — click to pick a model or connect a key';
  $('#composerModelText').textContent = api ? shortenMiddle(label, 20) : 'Demo mode';
  $('#composerModel').title = api ? `Model: ${label} · click to switch` : 'Demo mode — click to pick a model or connect a key';
  const hint = $('#demoHintBtn');
  hint.hidden = api;
  if (!api) {
    hint.textContent = serverConfig?.serverKey ? 'Demo mode — click to use the server’s API key' : 'Demo mode — connect a model';
  }
}

function applyTheme() {
  const dark = settings.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('#themeIcon').innerHTML = icon(dark ? 'sun' : 'moon', 15);
  $('#themeLabel').textContent = dark ? 'Light mode' : 'Dark mode';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#101114' : '#ffffff');
}

function toggleTheme() {
  settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
  saveSettings();
  applyTheme();
}

/* ------------------------------------------------------------------ */
/* sidebar layout                                                      */
/* ------------------------------------------------------------------ */

function applySidebar() {
  const desktop = isDesktop();
  appEl.classList.toggle('collapsed', desktop && !ui.sidebarOpen);
  appEl.classList.toggle('sidebar-open', !desktop && ui.sidebarOpen);
  $('#sidebarOverlay').classList.toggle('show', !desktop && ui.sidebarOpen);
}

function closeSidebarOnMobile() {
  if (!isDesktop() && ui.sidebarOpen) {
    ui.sidebarOpen = false;
    applySidebar();
  }
}

/* ------------------------------------------------------------------ */
/* composer state                                                      */
/* ------------------------------------------------------------------ */

function updateComposerState() {
  const attachments = attachmentsCtl.count();
  const hasInput = promptEl.value.trim().length > 0 || attachments > 0;
  const streamingHere = Boolean(streaming && streaming.chatId === activeId);
  if (streamingHere) {
    sendBtn.disabled = false;
    sendBtn.classList.add('stop');
    sendBtn.title = 'Stop generating';
    sendBtn.setAttribute('aria-label', 'Stop generating');
    sendBtn.innerHTML = icon('stop', 16);
  } else {
    sendBtn.classList.remove('stop');
    sendBtn.disabled = streaming ? true : !hasInput;
    sendBtn.title = streaming ? 'Another chat is still generating…' : 'Send';
    sendBtn.setAttribute('aria-label', 'Send message');
    sendBtn.innerHTML = icon('arrowUp', 17);
  }
  $('#attachBtn').disabled = Boolean(streaming);
  $('#composerHint').textContent = streaming
    ? 'Generating… press Stop to cancel'
    : 'Enter to send · Shift+Enter for a new line · paste or drop text files to attach';
}

function autoGrowPrompt() {
  promptEl.style.height = 'auto';
  promptEl.style.height = `${Math.min(promptEl.scrollHeight, 200)}px`;
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */

function isNearBottom() {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 140;
}

function scrollToBottom(force = false) {
  if (force || isNearBottom()) {
    requestAnimationFrame(() => {
      chatScroll.scrollTop = chatScroll.scrollHeight;
    });
  }
}

function updateTitle() {
  const chat = activeChat();
  const title = chat ? chat.title : 'New chat';
  $('#topbarTitle').textContent = title;
  document.title = chat && chat.messages.length ? `${title} · Ximi` : 'Ximi — AI Assistant';
}

function lastAssistantIdOf(chat) {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    if (chat.messages[i].role === 'assistant') return chat.messages[i].id;
  }
  return null;
}

function renderEmptyState() {
  chatInner.classList.add('empty');
  chatInner.innerHTML = emptyStateHtml();
}

function renderConversation() {
  const chat = activeChat();
  if (!chat) return renderEmptyState();
  chatInner.classList.remove('empty');
  chatInner.innerHTML = conversationHtml(chat, lastAssistantIdOf(chat));
}

function renderMain() {
  const chat = activeChat();
  updateTitle();
  updateModeUI();
  if (!chat || !chat.messages.length) renderEmptyState();
  else renderConversation();
  updateComposerState();
}

function refreshMessageDom(chat, msg) {
  const el = chatInner.querySelector(`.msg[data-msg-id="${CSS.escape(msg.id)}"]`);
  if (!el) return;
  const stick = isNearBottom();
  el.outerHTML = messageHtml(msg, { isLastAssistant: msg.id === lastAssistantIdOf(chat) });
  if (stick) chatScroll.scrollTop = chatScroll.scrollHeight;
}

let rafPending = false;
let rafTarget = null;
function scheduleStreamUpdate(chat, msg) {
  rafTarget = { chat, msg };
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    const target = rafTarget;
    rafTarget = null;
    if (!target || activeId !== target.chat.id) return;
    refreshMessageDom(target.chat, target.msg);
  });
}

/* ------------------------------------------------------------------ */
/* chat actions                                                        */
/* ------------------------------------------------------------------ */

function newChat() {
  activeId = null;
  saveActive();
  sidebarCtl.render();
  renderMain();
  closeSidebarOnMobile();
  promptEl.focus();
}

function selectChat(id) {
  if (!chats.some((c) => c.id === id)) return;
  activeId = id;
  saveActive();
  sidebarCtl.render();
  renderMain();
  const chat = activeChat();
  scrollToBottom(true);
  if (chat && chat.messages.length) chatScroll.scrollTop = chatScroll.scrollHeight;
  closeSidebarOnMobile();
}

function renameChat(id) {
  const chat = chats.find((c) => c.id === id);
  if (!chat) return;
  const next = window.prompt('Rename chat', chat.title);
  if (next === null) return;
  const clean = next.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!clean) return;
  chat.title = clean;
  saveChats(true);
  sidebarCtl.render();
  if (id === activeId) updateTitle();
}

function deleteChat(id) {
  const chat = chats.find((c) => c.id === id);
  if (!chat) return;
  if (!window.confirm(`Delete "${chat.title}"? This cannot be undone.`)) return;
  if (streaming?.chatId === id) {
    streaming.controller.abort();
    streaming = null;
  }
  chats = chats.filter((c) => c.id !== id);
  if (activeId === id) activeId = null;
  saveChats(true);
  sidebarCtl.render();
  renderMain();
  toast('Chat deleted');
}

function stopStreaming() {
  if (streaming) streaming.controller.abort();
}

function buildApiMessages(chat) {
  const out = [];
  for (const m of chat.messages) {
    if (m.role === 'user') {
      let content = m.content || '';
      const usable = (m.attachments || []).filter((a) => typeof a.content === 'string' && a.content.trim());
      if (usable.length) {
        content +=
          (content ? '\n\n' : '') +
          usable.map((a) => `Attached file: ${a.name}\n\`\`\`\n${a.content}\n\`\`\``).join('\n\n');
      }
      if (content.trim()) out.push({ role: 'user', content });
    } else if (m.role === 'assistant') {
      if (m.streaming || !m.content || m.error) continue;
      out.push({ role: 'assistant', content: m.content });
    }
  }
  // the turns after the most recent user message must not be sent as history
  while (out.length && out[out.length - 1].role !== 'user') out.pop();
  return out.slice(-30);
}

// Parse one SSE frame. Returns true when the frame was a valid JSON event.
function applyEventFrame(frame, assistantMsg) {
  const data = frame
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).replace(/^ /, ''))
    .join('\n');
  if (!data) return false;
  let ev;
  try {
    ev = JSON.parse(data);
  } catch {
    return false;
  }
  if (!ev || typeof ev !== 'object') return false;
  if (ev.type === 'meta') {
    assistantMsg.mode = ev.mode === 'demo' ? 'demo' : 'api';
    if (ev.model) assistantMsg.model = ev.model;
    if (ev.plan) assistantMsg.plan = ev.plan;
    assistantMsg.routed = Boolean(ev.routed && ev.requestedModel && ev.model && ev.requestedModel !== ev.model);
    if (assistantMsg.routed) assistantMsg.requestedModel = ev.requestedModel;
  } else if (ev.type === 'delta') {
    assistantMsg.content += ev.text || '';
  } else if (ev.type === 'reasoning') {
    assistantMsg.reasoning = (assistantMsg.reasoning || '') + (ev.text || '');
  } else if (ev.type === 'error') {
    assistantMsg.error = ev.message || 'Unknown error';
    assistantMsg.errorStatus = Number.isFinite(ev.status) ? ev.status : 0;
    assistantMsg.errorCode = typeof ev.code === 'string' ? ev.code : '';
  }
  return true;
}

async function runAssistant(chat, assistantMsg) {
  streaming = { chatId: chat.id, msgId: assistantMsg.id, controller: new AbortController() };
  updateComposerState();

  const wantsApi = settings.provider === 'api';

  try {
    // The first /api/config load can fail while a remote server is waking up.
    // Retry before giving up so a server key is not silently treated as absent.
    if (wantsApi && !settings.apiKey.trim() && !serverKeyAvailable()) {
      await refreshServerConfig();
      reconcileKeys();
      updateModeUI();
      if (!serverKeyAvailable()) {
        const provider = currentProvider();
        const label = provider ? provider.label.split(' — ')[0] : currentBaseUrl() || 'this endpoint';
        throw new Error(
          `API mode is on, but no API key is available for ${label}. Open Settings to add a key, or switch to Demo mode.`,
        );
      }
    }

    const body = {
      messages: buildApiMessages(chat),
      provider: wantsApi ? 'api' : 'demo',
      apiKey: settings.apiKey.trim(),
      baseUrl: settings.baseUrl.trim() || serverConfig?.defaultBaseUrl || '',
      model: wantsApi ? chatModel(chat) : 'demo-offline',
      plan: currentPlan(),
      systemPrompt: settings.systemPrompt.trim(),
    };

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: streaming.controller.signal,
    });
    if (!res.ok) {
      let message = `Request failed (HTTP ${res.status})`;
      try {
        const data = await res.json();
        if (data?.error) message = data.error;
      } catch {
        /* keep generic message */
      }
      throw new Error(message);
    }
    if (!res.body) throw new Error('Streaming is not supported in this browser.');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const drainFrames = () => {
      buffer = buffer.replace(/\r\n/g, '\n');
      let idx;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, idx).replace(/\r/g, '');
        buffer = buffer.slice(idx + 2);
        if (applyEventFrame(frame, assistantMsg)) scheduleStreamUpdate(chat, assistantMsg);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      drainFrames();
    }
    buffer += decoder.decode();
    drainFrames();
    // Trailing frame without the final blank line (proxy cut the connection
    // right after the last delta): still apply it so the answer is not lost.
    if (buffer.trim() && applyEventFrame(buffer, assistantMsg)) scheduleStreamUpdate(chat, assistantMsg);
  } catch (err) {
    if (err?.name === 'AbortError') assistantMsg.stopped = true;
    else assistantMsg.error = err?.message || String(err);
  } finally {
    assistantMsg.streaming = false;
    if (!assistantMsg.content && !assistantMsg.error && !assistantMsg.stopped) {
      assistantMsg.error = 'The model returned an empty response. Try again or pick another model in Settings.';
    }
    if (streaming?.msgId === assistantMsg.id) streaming = null;
    chat.updatedAt = Date.now();
    saveChats(true);
    updateComposerState();
    sidebarCtl.render();
    if (activeId === chat.id) {
      refreshMessageDom(chat, assistantMsg);
      if (isNearBottom()) chatScroll.scrollTop = chatScroll.scrollHeight;
    }
  }
}

async function sendMessage(textOverride) {
  if (streaming) {
    toast('Please wait for the current reply to finish, or press Stop.');
    return;
  }
  const fromOverride = typeof textOverride === 'string';
  const text = (fromOverride ? textOverride : promptEl.value).trim();
  const attachments = attachmentsCtl.take();
  if (!text && !attachments.length) {
    attachmentsCtl.render();
    return;
  }

  let chat = activeChat();
  if (!chat) {
    chat = {
      id: uid(),
      title: 'New chat',
      model: chatModel(null),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    };
    chats.unshift(chat);
    activeId = chat.id;
  }

  const now = Date.now();
  if (chat.title === 'New chat' || !chat.title) chat.title = deriveTitle(text || attachments[0]?.name || 'New chat');
  chat.messages.push({
    id: uid(),
    role: 'user',
    content: text,
    attachments: attachments.length ? attachments : undefined,
    createdAt: now,
  });
  const assistantMsg = {
    id: uid(),
    role: 'assistant',
    content: '',
    reasoning: '',
    model: usingApi() ? chatModel(chat) : 'Demo mode',
    mode: usingApi() ? 'api' : 'demo',
    createdAt: now + 1,
    streaming: true,
  };
  chat.messages.push(assistantMsg);
  chat.updatedAt = now;

  if (!fromOverride) {
    promptEl.value = '';
    autoGrowPrompt();
  }
  updateComposerState();
  saveChats();
  sidebarCtl.render();
  renderMain();
  scrollToBottom(true);

  await runAssistant(chat, assistantMsg);
}

async function regenerate(msgId) {
  if (streaming) return;
  const chat = activeChat();
  if (!chat) return;
  const idx = chat.messages.findIndex((m) => m.id === msgId);
  if (idx === -1 || chat.messages[idx].role !== 'assistant') return;

  chat.messages = chat.messages.slice(0, idx);
  if (!chat.messages.length || chat.messages[chat.messages.length - 1].role !== 'user') {
    saveChats(true);
    renderMain();
    return;
  }
  const assistantMsg = {
    id: uid(),
    role: 'assistant',
    content: '',
    reasoning: '',
    model: usingApi() ? chatModel(chat) : 'Demo mode',
    mode: usingApi() ? 'api' : 'demo',
    createdAt: Date.now(),
    streaming: true,
  };
  chat.messages.push(assistantMsg);
  chat.updatedAt = Date.now();
  saveChats();
  sidebarCtl.render();
  renderMain();
  scrollToBottom(true);

  await runAssistant(chat, assistantMsg);
}

function exportChat() {
  const chat = activeChat();
  if (!chat || !chat.messages.length) {
    toast('Nothing to export yet — send a message first.');
    return;
  }
  const lines = [`# ${chat.title}`, '', `_Exported from Ximi · ${new Date().toLocaleString()}_`, ''];
  for (const m of chat.messages) {
    if (m.role === 'user') {
      lines.push('## You', '', m.content || '');
      for (const a of m.attachments || []) lines.push('', `> Attached file: ${a.name} (${a.size} bytes)`);
    } else if (m.role === 'assistant') {
      if (!m.content) continue;
      lines.push('', '## Ximi', '', m.content);
      if (m.reasoning) lines.push('', '<details><summary>Reasoning</summary>', '', m.reasoning, '', '</details>');
    }
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const slug = (chat.title || 'ximi-chat')
    .replace(/[^\w\d-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  link.href = url;
  link.download = `${slug || 'ximi-chat'}.md`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Chat exported as Markdown');
}

/* ------------------------------------------------------------------ */
/* controllers                                                         */
/* ------------------------------------------------------------------ */

const sidebarCtl = createSidebar({
  getChats: () => chats,
  getActiveId: () => activeId,
  onSelect: selectChat,
  onNew: newChat,
  onRename: renameChat,
  onDelete: deleteChat,
});

const attachmentsCtl = createAttachments({
  onChange: updateComposerState,
  toast,
  isBusy: () => Boolean(streaming),
});

async function fetchModelList(baseUrl, apiKey) {
  const res = await fetch('/api/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, apiKey, chatOnly: true }),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new Error(data?.error || `Could not load models (HTTP ${res.status}).`);
  return Array.isArray(data?.models) ? data.models : [];
}

function applyModelChoice(model) {
  const clean = String(model || '').trim();
  if (!clean) return;
  settings.model = clean;
  // Picking a free or paid OpenRouter model also switches the plan so the
  // automatic tier routing keeps using the model the user just chose.
  const tier = modelTier(currentProvider(), clean);
  if (tier) settings.plan = tier;
  saveSettings();
  const chat = activeChat();
  if (chat) {
    chat.model = clean;
    saveChats();
  }
  prevModel = clean;
  updateModeUI();
  updateComposerState();
  if (usingApi()) {
    const planLabel = tier ? `${tier === 'paid' ? 'Paid' : 'Free'} plan · ` : '';
    toast(`${planLabel}${shortenMiddle(clean, 34)}`);
  } else {
    toast(`Saved ${shortenMiddle(clean, 30)} — connect an API key to use it`);
  }
}

const settingsCtl = createSettingsController({
  getSettings: () => settings,
  setSettings: (next) => {
    settings = next;
    saveSettings();
  },
  getServerConfig: () => serverConfig,
  onChange: (next) => {
    const chat = activeChat();
    const endpointChanged = normalizeBase(next.baseUrl) !== normalizeBase(prevBaseUrl);
    if (chat && next.model && (next.model !== prevModel || endpointChanged)) {
      chat.model = next.model;
      saveChats(true);
    }
    prevModel = next.model;
    prevBaseUrl = next.baseUrl;
    updateModeUI();
    updateComposerState();
  },
  fetchModels: fetchModelList,
  toast,
});

const modelPickerCtl = createModelPicker({
  getSettings: () => settings,
  getServerConfig: () => serverConfig,
  getActiveChatModel: () => chatModel(),
  isUsingApi: usingApi,
  onSelect: applyModelChoice,
  fetchModels: fetchModelList,
  toast,
  openSettings: () => settingsCtl.open(),
});

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

sendBtn.addEventListener('click', () => {
  if (streaming) stopStreaming();
  else sendMessage();
});

promptEl.addEventListener('input', () => {
  autoGrowPrompt();
  updateComposerState();
});

promptEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (streaming) {
      toast('Please wait for the current reply to finish, or press Stop.');
      return;
    }
    sendMessage();
  }
});

chatInner.addEventListener('click', (e) => {
  const copyCode = e.target.closest('[data-copy-code]');
  if (copyCode) {
    const codeEl = document.getElementById(copyCode.dataset.copyCode);
    if (!codeEl) return;
    copyText(codeEl.textContent || '', 'Code copied').then((ok) => {
      if (!ok || !copyCode.isConnected) return;
      copyCode.classList.add('copied');
      copyCode.innerHTML = `${icon('check', 13)}<span>Copied</span>`;
      setTimeout(() => {
        if (!copyCode.isConnected) return;
        copyCode.classList.remove('copied');
        copyCode.innerHTML = `${icon('copy', 13)}<span>Copy</span>`;
      }, 1600);
    });
    return;
  }

  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    const { action, msgId } = actionEl.dataset;
    const chat = activeChat();
    const msg = chat?.messages.find((m) => m.id === msgId);
    if (action === 'copy-msg') {
      if (msg?.content) copyText(msg.content, 'Message copied');
      return;
    }
    if (action === 'regenerate' || action === 'retry') {
      regenerate(msgId);
      return;
    }
    if (action === 'open-settings') {
      settingsCtl.open();
      return;
    }
  }

  const suggestion = e.target.closest('[data-prompt]');
  if (suggestion) {
    const prompt = suggestion.dataset.prompt || '';
    if (suggestion.dataset.fill === 'true') {
      promptEl.value = prompt;
      autoGrowPrompt();
      updateComposerState();
      promptEl.focus();
      promptEl.setSelectionRange(prompt.length, prompt.length);
    } else {
      sendMessage(prompt);
    }
  }
});

$('#collapseBtn').addEventListener('click', () => {
  ui.sidebarOpen = false;
  applySidebar();
});
$('#menuBtn').addEventListener('click', () => {
  ui.sidebarOpen = !ui.sidebarOpen;
  applySidebar();
});
$('#sidebarOverlay').addEventListener('click', () => {
  ui.sidebarOpen = false;
  applySidebar();
});
$('#themeBtn').addEventListener('click', toggleTheme);
$('#exportBtn').addEventListener('click', exportChat);
$('#modelPill').addEventListener('click', () => modelPickerCtl.open());
$('#composerModel').addEventListener('click', () => modelPickerCtl.open());
for (const id of ['#settingsBtn', '#modeCard']) {
  $(id).addEventListener('click', () => settingsCtl.open());
}
$('#demoHintBtn').addEventListener('click', () => {
  if (!serverConfig?.serverKey) {
    settingsCtl.open();
    return;
  }
  // If the saved endpoint has no server key, fall back to the server default.
  if (!serverKeyAvailable()) {
    settings.baseUrl = serverConfig.defaultBaseUrl || '';
    settings.model = serverConfig.defaultModel || FALLBACK_MODEL;
    settings.plan = serverConfig.defaultPlan === 'paid' ? 'paid' : 'free';
    settings.apiKey = settings.keys[providerKeyId(settings.baseUrl)] || '';
  }
  const serverPlan = serverConfig.defaultPlan === 'paid' ? 'paid' : 'free';
  // When the click will use the server's key (no personal key saved for this
  // endpoint), align the plan with the server's default. Otherwise a leftover
  // Paid choice from Demo mode can hit a key-less-credit account and 402.
  if (!settings.apiKey && settings.plan !== serverPlan) {
    settings.plan = serverPlan;
    settings.model = serverConfig.defaultModel || FALLBACK_MODEL;
  }
  const legacy = LEGACY_NVIDIA_MODELS.has(settings.model);
  if (!settings.model || legacy) settings.model = serverConfig.defaultModel || FALLBACK_MODEL;
  settings.provider = 'api';
  saveSettings();
  prevModel = settings.model;
  prevBaseUrl = settings.baseUrl;
  const chat = activeChat();
  if (chat) {
    chat.model = chatModel(chat);
    saveChats(true);
  }
  updateModeUI();
  updateComposerState();
  if (modelPickerCtl.isOpen()) modelPickerCtl.render();
  toast(`Connected · ${shortenMiddle(chatModel(), 34)}`);
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    newChat();
    return;
  }
  if (e.key === 'Escape') {
    if (modelPickerCtl.isOpen()) {
      modelPickerCtl.close();
      return;
    }
    if (settingsCtl.isOpen()) {
      settingsCtl.close();
      return;
    }
    if (streaming) {
      stopStreaming();
      return;
    }
    if (!isDesktop() && ui.sidebarOpen) {
      ui.sidebarOpen = false;
      applySidebar();
    }
  }
});

window.addEventListener('resize', debounce(applySidebar, 80));

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  loadLocal();
  applyTheme();
  ui.sidebarOpen = isDesktop();
  applySidebar();
  sidebarCtl.render();
  renderMain();
  attachmentsCtl.render();
  autoGrowPrompt();

  if (!(await refreshServerConfig())) serverConfig = null;

  if (serverConfig) {
    if (!settings.baseUrl) settings.baseUrl = serverConfig.defaultBaseUrl || FALLBACK_BASE_URL;
    if (!settings.model) settings.model = serverConfig.defaultModel || FALLBACK_MODEL;
    if (serverConfig.serverKey && !hadSavedSettings) {
      settings.provider = 'api';
      settings.plan = serverConfig.defaultPlan === 'paid' ? 'paid' : 'free';
    }
    reconcileKeys();
    // Saved NVIDIA settings from older builds may point at retired model ids.
    if (/integrate\.api\.nvidia\.com/i.test(normalizeBase(settings.baseUrl))) {
      let chatsChanged = false;
      if (LEGACY_NVIDIA_MODELS.has(settings.model)) {
        settings.model = serverConfig.defaultModel || FALLBACK_MODEL;
        saveSettings();
      }
      for (const c of chats) {
        if (c.model && LEGACY_NVIDIA_MODELS.has(c.model)) {
          c.model = settings.model;
          chatsChanged = true;
        }
      }
      if (chatsChanged) saveChats(true);
    }
  } else {
    if (!settings.baseUrl) settings.baseUrl = FALLBACK_BASE_URL;
    if (!settings.model) settings.model = FALLBACK_MODEL;
    toast('Could not reach the Ximi server — check that it is running.');
  }

  prevModel = settings.model;
  prevBaseUrl = settings.baseUrl;
  updateModeUI();
  updateComposerState();
  if (isDesktop()) promptEl.focus({ preventScroll: true });
}

init();
