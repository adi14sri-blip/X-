// Chat model picker: search across curated models and the provider's live
// GET {baseUrl}/models list (NVIDIA NIM, Moonshot, OpenAI or custom).

import { $, escapeHtml, escapeAttr } from './util.js';
import { icon } from './icons.js';

const LS_MODELS = 'ximi.models.v1';
const FRESH_MS = 10 * 60 * 1000;

const normalizeBase = (url) =>
  String(url || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url || 'custom endpoint';
  }
}

export function modelTag(id) {
  const s = String(id || '').toLowerCase();
  if (/deepseek-r1|qwq|thinking|reasoning|magistral/.test(s)) return 'reasoning';
  if (/coder|codestral|codegemma|devstral/.test(s)) return 'code';
  if (/(^|[/_.-])(vl|vision|llava|pixtral)([/_.-]|$)/.test(s)) return 'vision';
  if (/kimi/.test(s)) return 'Kimi';
  if (/gpt-oss/.test(s)) return 'open';
  return '';
}

function providerTier(provider, id) {
  if (!provider?.tiered) return '';
  const free = /:free$/i.test(id) || /-free$/i.test(id) || (provider.freeModels || []).includes(id);
  return free ? 'free' : 'paid';
}

export function createModelPicker({ getSettings, getServerConfig, getActiveChatModel, isUsingApi, onSelect, fetchModels, toast, openSettings }) {
  const layer = $('#modelPickerLayer');
  const listEl = $('#mpList');
  const searchEl = $('#mpSearch');
  const countEl = $('#mpCount');
  const sourceEl = $('#mpSource');
  const noteEl = $('#mpNote');
  const refreshBtn = $('#mpRefresh');
  const refreshText = $('#mpRefreshText');

  let catalog = {};
  try {
    const raw = JSON.parse(localStorage.getItem(LS_MODELS) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) catalog = raw;
  } catch {
    catalog = {};
  }

  let loading = false;
  let liveError = '';
  let query = '';

  function persist() {
    try {
      localStorage.setItem(LS_MODELS, JSON.stringify(catalog));
    } catch {
      /* storage full or disabled — live list just won't persist */
    }
  }

  function currentBase() {
    const s = getSettings();
    return normalizeBase(s.baseUrl || getServerConfig()?.defaultBaseUrl || '');
  }

  function currentProvider() {
    const base = currentBase();
    const providers = getServerConfig()?.providers || [];
    return providers.find((p) => p.baseUrl && normalizeBase(p.baseUrl) === base) || null;
  }

  function candidates() {
    const base = currentBase();
    const entry = catalog[base];
    const live = Array.isArray(entry?.models) ? entry.models : null;
    const curated = currentProvider()?.models || [];
    const selected = (getActiveChatModel() || '').trim();
    let list;
    if (live && live.length) {
      const liveSet = new Set(live);
      list = [...new Set([selected, ...curated.filter((m) => liveSet.has(m)), ...live].filter(Boolean))];
    } else {
      list = [...new Set([selected, ...curated].filter(Boolean))];
    }
    return { base, live, curated, selected, list };
  }

  function visibleItems() {
    const { list } = candidates();
    const provider = currentProvider();
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((m) => {
      const tier = providerTier(provider, m);
      return (
        m.toLowerCase().includes(q) ||
        modelTag(m).toLowerCase().includes(q) ||
        (tier && `${tier} ${tier === 'free' ? 'free plan' : 'paid plan'}`.includes(q))
      );
    });
  }

  function itemHtml(id, selected) {
    const tag = modelTag(id);
    const tier = providerTier(currentProvider(), id);
    return (
      `<button class="mp-item${selected ? ' selected' : ''}" type="button" role="option" aria-selected="${selected ? 'true' : 'false'}" data-model="${escapeAttr(id)}" title="${escapeAttr(id)}">` +
      `<span class="mp-item-main"><span class="mp-item-name">${escapeHtml(id)}</span>` +
      (tag || tier
        ? `<span class="mp-item-tags">${tag ? `<span class="mp-tag">${escapeHtml(tag)}</span>` : ''}${tier ? `<span class="mp-tag tier-${tier}">${tier === 'free' ? 'Free' : 'Paid'}</span>` : ''}</span>`
        : '') +
      `</span>` +
      `<span class="mp-check">${selected ? icon('check', 15) : ''}</span>` +
      `</button>`
    );
  }

  function render() {
    if (layer.hidden) return;
    const api = isUsingApi();
    const { base, live, selected, list } = candidates();
    const host = hostOf(base);
    const provider = currentProvider();
    const providerLabel = provider?.label || host;
    const items = visibleItems();
    const q = query.trim().toLowerCase();
    const plan = getSettings().plan === 'paid' ? 'paid' : 'free';
    const planSuffix = provider?.tiered ? ` · ${plan === 'paid' ? 'Paid' : 'Free'} plan` : '';

    // header source line
    if (live && live.length) {
      sourceEl.textContent = `Live from ${host} · ${live.length} model${live.length === 1 ? '' : 's'}${planSuffix}`;
    } else if (loading) {
      sourceEl.textContent = `Loading models from ${host}…`;
    } else if (!api) {
      sourceEl.textContent = `${providerLabel} · suggested models`;
    } else if (!provider?.models?.length) {
      sourceEl.textContent = `${host} · refresh to load models`;
    } else {
      sourceEl.textContent = `${provider?.tiered ? `${providerLabel} · ` : host + ' · '}suggested models${planSuffix}`;
    }

    // note (demo mode, live error, or automatic plan routing)
    if (!api) {
      noteEl.hidden = false;
      noteEl.className = 'mp-note';
      noteEl.innerHTML =
        `${icon('sparkle', 14)}<span><strong>Demo mode is on.</strong> Replies use offline templates for now — your choice is remembered and used as soon as you connect an API key.</span>`;
    } else if (liveError) {
      noteEl.hidden = false;
      noteEl.className = 'mp-note warn';
      noteEl.innerHTML = `${icon('alert', 14)}<span>${escapeHtml(liveError)}</span>`;
    } else if (provider?.tiered) {
      noteEl.hidden = false;
      noteEl.className = 'mp-note';
      noteEl.innerHTML =
        `${icon('sparkle', 14)}<span><strong>${plan === 'paid' ? 'Paid' : 'Free'} plan is on.</strong> ` +
        (plan === 'paid'
          ? 'Free-tagged models switch you to the Free plan; anything else is billed to your OpenRouter credits.'
          : 'Paid-tagged models switch you to the Paid plan; every other choice uses a free OpenRouter model.') +
        `</span>`;
    } else {
      noteEl.hidden = true;
      noteEl.innerHTML = '';
    }

    // list
    if (loading && !items.length) {
      listEl.innerHTML = `<div class="mp-empty"><span class="mp-spinner"></span>Loading models…</div>`;
    } else if (!items.length) {
      const message = q
        ? `No models match “${escapeHtml(query.trim())}”.`
        : !api
          ? 'No suggested models for this provider. Switch the preset in Settings, or connect an API key.'
          : 'No models yet. Click “Refresh list” to fetch them, or type a model name in Settings.';
      listEl.innerHTML = `<div class="mp-empty">${message}</div>`;
    } else {
      listEl.innerHTML = items.map((id) => itemHtml(id, id === selected)).join('');
    }

    countEl.textContent = q ? `${items.length} of ${list.length}` : list.length ? `${list.length}` : '';
    refreshBtn.disabled = loading;
    refreshBtn.classList.toggle('spin', loading);
    refreshText.textContent = loading ? 'Refreshing…' : 'Refresh list';
  }

  async function loadModels(force = false) {
    if (loading) return;
    const base = currentBase();
    if (!base) {
      liveError = 'Set a valid Base URL in Settings first.';
      render();
      return;
    }
    const entry = catalog[base];
    const hasCache = Array.isArray(entry?.models) && entry.models.length > 0;
    if (!force && hasCache && Date.now() - Number(entry.fetchedAt || 0) < FRESH_MS) {
      liveError = '';
      render();
      return;
    }

    const s = getSettings();
    const apiKey = (s.apiKey || '').trim();
    loading = true;
    liveError = '';
    render();

    try {
      const models = await fetchModels(base, apiKey);
      if (!Array.isArray(models)) throw new Error('The endpoint returned an unexpected model list.');
      catalog[base] = { models, fetchedAt: Date.now() };
      persist();
      liveError = '';
    } catch (err) {
      const msg = err?.message || String(err);
      if (hasCache) {
        if (force) toast(msg);
      } else {
        liveError = msg;
        if (force) toast(msg);
      }
    } finally {
      loading = false;
      render();
    }
  }

  function open() {
    liveError = '';
    query = '';
    searchEl.value = '';
    layer.hidden = false;
    render();
    requestAnimationFrame(() => {
      if (!layer.hidden) searchEl.focus({ preventScroll: true });
    });
    if (isUsingApi()) loadModels(false);
    else render();
  }

  function close() {
    layer.hidden = true;
    query = '';
  }

  function choose(model) {
    if (!model) return;
    onSelect(model);
    close();
  }

  /* ---- events ---- */

  $('#modelPickerBackdrop').addEventListener('click', close);
  $('#mpClose').addEventListener('click', close);
  $('#mpSettings').addEventListener('click', () => {
    close();
    openSettings();
  });

  refreshBtn.addEventListener('click', () => {
    if (!isUsingApi()) {
      toast('Connect an API key to load the live model list.');
      return;
    }
    loadModels(true);
  });

  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    render();
  });

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = listEl.querySelector('.mp-item');
      if (first) choose(first.dataset.model);
    } else if (e.key === 'ArrowDown') {
      const first = listEl.querySelector('.mp-item');
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  listEl.addEventListener('click', (e) => {
    const item = e.target.closest('[data-model]');
    if (item) choose(item.dataset.model);
  });

  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...listEl.querySelectorAll('.mp-item')];
    const idx = items.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx - 1);
    items[next].focus();
  });

  return { open, close, render, isOpen: () => !layer.hidden, loadModels };
}
