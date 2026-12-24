// Settings modal controller (provider, key, base URL, model, system prompt).

import { $, escapeHtml } from './util.js';

export function createSettingsController({ getSettings, setSettings, getServerConfig, onChange, fetchModels, toast }) {
  const modal = $('#settingsModal');
  let currentPresetModels = [];
  // Keys are edited per endpoint, so switching provider never sends the old
  // provider's key to the new endpoint.
  let draftKeys = {};
  let activeKeyId = '';

  const providers = () => getServerConfig()?.providers || [];
  const defaultBase = () => getServerConfig()?.defaultBaseUrl || 'https://openrouter.ai/api/v1';
  const defaultModel = () => getServerConfig()?.defaultModel || 'nvidia/nemotron-3.5-lightning:free';
  const cleanBase = (url) =>
    String(url || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/chat\/completions$/i, '');
  const providerForBase = (raw) => providers().find((p) => p.baseUrl && cleanBase(p.baseUrl) === cleanBase(raw)) || null;
  // Known presets are keyed by preset id; every other endpoint gets its own
  // "custom:<baseUrl>" slot so different custom servers never share a key.
  const keyIdFor = (preset, base) =>
    preset && preset.id !== 'custom' ? preset.id : `custom:${cleanBase(base)}`;

  function activateKey(nextId) {
    if (!nextId || nextId === activeKeyId) return;
    const input = $('#setApiKey');
    if (activeKeyId) draftKeys[activeKeyId] = input.value.trim();
    activeKeyId = nextId;
    input.value = draftKeys[nextId] || '';
    input.type = 'password';
    $('#toggleKeyBtn').textContent = 'Show';
  }

  function selectedPlan() {
    return $('#planPaid').checked ? 'paid' : 'free';
  }

  function syncPlanUI() {
    const plan = selectedPlan();
    $('#planFreeCard').classList.toggle('selected', plan === 'free');
    $('#planPaidCard').classList.toggle('selected', plan === 'paid');
  }

  function updatePlanHint() {
    const preset = providerForBase($('#setBaseUrl').value);
    const hint = $('#planHint');
    if (preset?.tiered && preset.tierModels) {
      hint.innerHTML =
        `OpenRouter picks the model automatically: Free → <code>${escapeHtml(preset.tierModels.free)}</code>; ` +
        `Paid → <code>${escapeHtml(preset.tierModels.paid)}</code>.`;
    } else if (preset?.freeOnly) {
      hint.textContent = 'FreeAI models are all free — the plan selection does not change billing here.';
    } else {
      hint.textContent = 'Plan applies to OpenRouter. Other providers use the model you choose in the Model field.';
    }
  }

  function applyPlanModel() {
    const preset = providerForBase($('#setBaseUrl').value);
    if (preset?.tiered && preset.tierModels) {
      const tierModel = preset.tierModels[selectedPlan()];
      if (tierModel) $('#setModel').value = tierModel;
    }
    updatePlanHint();
    syncPlanUI();
  }

  function isFreeModel(preset, id) {
    if (!preset) return false;
    if (preset.freeOnly) return true;
    if (!preset.tiered) return false;
    return /:free$/i.test(id) || /-free$/i.test(id) || (preset.freeModels || []).includes(id);
  }

  function routeModel(preset, plan, id) {
    const model = String(id || '').trim();
    if (!preset?.tiered || !preset.tierModels) return model;
    const free = isFreeModel(preset, model);
    if (!model) return preset.tierModels[plan];
    if (plan === 'free' && !free) return preset.tierModels.free;
    if (plan === 'paid' && free) return preset.tierModels.paid;
    return model;
  }

  function providerHasServerKey(preset) {
    const cfg = getServerConfig();
    if (!preset || !cfg) return false;
    if (cfg.serverKeys && Object.prototype.hasOwnProperty.call(cfg.serverKeys, preset.id)) return Boolean(cfg.serverKeys[preset.id]);
    return Boolean(cfg.serverKey && cleanBase(cfg.defaultBaseUrl) === cleanBase(preset.baseUrl));
  }

  function syncProviderUI() {
    const api = $('#providerApi').checked;
    $('#providerDemoCard').classList.toggle('selected', !api);
    $('#providerApiCard').classList.toggle('selected', api);
    $('#apiFields').classList.toggle('disabled', !api);
    $('#apiFields').setAttribute('aria-hidden', api ? 'false' : 'true');
  }

  function updateKeyPlaceholder(preset) {
    $('#setApiKey').placeholder = preset?.keyPlaceholder || 'API key';
  }

  function updateBaseUrlHint() {
    const hint = $('#baseUrlHint');
    const raw = $('#setBaseUrl').value.trim();
    let url = null;
    try {
      url = new URL(raw);
      if (!/^https?:$/.test(url.protocol)) url = null;
    } catch {
      url = null;
    }
    if (!raw) {
      hint.textContent = `Pick a preset above or paste any OpenAI-compatible base URL, e.g. ${defaultBase()}`;
      return;
    }
    if (!url) {
      hint.textContent = 'That does not look like a valid http(s) URL.';
      return;
    }
    const clean = raw.replace(/\/+$/, '');
    const preset = providers().find((p) => p.baseUrl && p.baseUrl.replace(/\/+$/, '') === clean);
    if (preset?.keyUrl) {
      hint.textContent = `Get a key at ${preset.keyUrl} — requests go to ${clean}/chat/completions and models are listed from ${clean}/models.`;
    } else {
      hint.textContent = `Requests will be sent to ${clean}/chat/completions (OpenAI-compatible chat completions).`;
    }
  }

  function setModelOptions(models) {
    currentPresetModels = models || [];
    $('#modelList').innerHTML = currentPresetModels.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
  }

  function syncPresetSelectFromBaseUrl() {
    const base = cleanBase($('#setBaseUrl').value);
    const match = providers().find((p) => p.baseUrl && cleanBase(p.baseUrl) === base);
    const sel = $('#setPreset');
    const prevId = sel.value;
    if (match) {
      sel.value = match.id;
      setModelOptions(match.models);
      updateKeyPlaceholder(match);
    } else {
      sel.value = 'custom';
      setModelOptions([]);
      updateKeyPlaceholder(null);
    }
    activateKey(keyIdFor(match, base));
    // Switching the endpoint via the Base URL field must not keep a model id
    // that belongs to the previous provider.
    if (match && match.id !== prevId) {
      if (match.tiered && match.tierModels) {
        $('#setModel').value = match.tierModels[selectedPlan()] || match.tierModels.free;
      } else if (match.models?.length) {
        const cur = $('#setModel').value.trim();
        if (!match.models.includes(cur)) $('#setModel').value = match.models[0];
      }
    }
  }

  function fill(values) {
    const presets = providers();
    const sel = $('#setPreset');
    sel.innerHTML = presets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('');

    const s = values;
    $('#providerDemo').checked = s.provider !== 'api';
    $('#providerApi').checked = s.provider === 'api';
    $('#planFree').checked = s.plan !== 'paid';
    $('#planPaid').checked = s.plan === 'paid';
    syncProviderUI();
    syncPlanUI();

    const rawBase = (s.baseUrl || '').trim();
    const base = cleanBase(rawBase || defaultBase());
    const match = presets.find((p) => p.baseUrl && cleanBase(p.baseUrl) === base) || null;
    sel.value = match ? match.id : 'custom';
    setModelOptions(match?.models || []);
    updateKeyPlaceholder(match);

    draftKeys = { ...(s.keys && typeof s.keys === 'object' ? s.keys : {}) };
    activeKeyId = keyIdFor(match, base);
    if (s.apiKey && !draftKeys[activeKeyId]) draftKeys[activeKeyId] = s.apiKey;
    $('#setApiKey').value = draftKeys[activeKeyId] || '';
    $('#setApiKey').type = 'password';
    $('#toggleKeyBtn').textContent = 'Show';
    $('#setBaseUrl').value = rawBase || defaultBase();
    $('#setBaseUrl').placeholder = defaultBase();
    $('#setModel').value = s.model || defaultModel();
    $('#setModel').placeholder = defaultModel();
    $('#setSystemPrompt').value = s.systemPrompt || '';
    $('#loadModelsBtn').disabled = false;
    $('#loadModelsBtn').textContent = 'Load list';

    updatePlanHint();
    $('#serverKeyNote').hidden = !getServerConfig()?.serverKey;
    updateBaseUrlHint();
  }

  function open() {
    fill(getSettings());
    modal.hidden = false;
    const current = providerForBase($('#setBaseUrl').value);
    if ($('#providerApi').checked && !$('#setApiKey').value && !providerHasServerKey(current)) {
      setTimeout(() => $('#setApiKey').focus(), 40);
    }
  }

  function close() {
    modal.hidden = true;
  }

  function defaults() {
    const cfg = getServerConfig();
    return {
      provider: cfg?.serverKey ? 'api' : 'demo',
      apiKey: '',
      baseUrl: cfg?.defaultBaseUrl || 'https://openrouter.ai/api/v1',
      model: cfg?.defaultModel || 'nvidia/nemotron-3.5-lightning:free',
      plan: cfg?.defaultPlan === 'paid' ? 'paid' : 'free',
      systemPrompt: '',
      keys: {},
    };
  }

  function save() {
    const cfg = getServerConfig();
    const provider = $('#providerApi').checked ? 'api' : 'demo';
    const plan = selectedPlan();
    const apiKey = $('#setApiKey').value.trim();
    const baseRaw = $('#setBaseUrl').value.trim();
    const baseUrl = baseRaw.replace(/\/+$/, '') || cfg?.defaultBaseUrl || 'https://openrouter.ai/api/v1';
    const preset = providerForBase(baseUrl);
    let model = $('#setModel').value.trim() || cfg?.defaultModel || 'nvidia/nemotron-3.5-lightning:free';
    const systemPrompt = $('#setSystemPrompt').value.trim();
    model = routeModel(preset, plan, model);
    const serverKey = providerHasServerKey(preset);

    if (provider === 'api') {
      if (!apiKey && !serverKey) {
        toast(
          preset
            ? `Enter a ${preset.label.split(' — ')[0]} API key, or switch to Demo mode.`
            : 'Enter an API key, or switch to Demo mode.',
        );
        $('#setApiKey').focus();
        return;
      }
      try {
        const u = new URL(baseUrl);
        if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
      } catch {
        toast('Base URL must be a valid http(s) URL, e.g. https://openrouter.ai/api/v1');
        $('#setBaseUrl').focus();
        return;
      }
      if (!model) {
        toast('Choose a model name.');
        $('#setModel').focus();
        return;
      }
    }

    const finalKeyId = keyIdFor(preset, baseUrl);
    const keys = { ...(getSettings().keys || {}), ...draftKeys, [finalKeyId]: apiKey };
    const next = { ...getSettings(), provider, apiKey, baseUrl, model, plan, systemPrompt, keys };
    setSettings(next);
    onChange(next);
    close();
    const usingApi = provider === 'api' && Boolean(apiKey || serverKey);
    const planLabel = provider === 'api' && preset?.tiered ? ` · ${plan === 'paid' ? 'Paid' : 'Free'} plan` : '';
    toast(usingApi ? `Connected · ${model}${planLabel}` : 'Demo mode enabled — offline templates');
  }

  async function loadModels() {
    const btn = $('#loadModelsBtn');
    const base = $('#setBaseUrl').value.trim().replace(/\/+$/, '') || defaultBase();
    const apiKey = $('#setApiKey').value.trim();
    const preset = providerForBase(base);
    if (!apiKey && !providerHasServerKey(preset)) {
      toast('Enter an API key first to load the model list.');
      $('#setApiKey').focus();
      return;
    }
    try {
      const u = new URL(base);
      if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
    } catch {
      toast('Base URL must be a valid http(s) URL.');
      $('#setBaseUrl').focus();
      return;
    }
    if (typeof fetchModels !== 'function') {
      toast('Model list loading is not available.');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      const models = await fetchModels(base, apiKey);
      setModelOptions(models);
      const cur = $('#setModel').value.trim();
      if (models.length && (!cur || !models.includes(cur))) {
        const tierModel = preset?.tiered ? preset.tierModels?.[selectedPlan()] : '';
        $('#setModel').value = tierModel && models.includes(tierModel) ? tierModel : models[0];
      }
      toast(models.length ? `Loaded ${models.length} models from ${base}` : 'The endpoint returned no models.');
    } catch (err) {
      toast(err?.message || 'Could not load the model list.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Load list';
    }
  }

  /* ---- events ---- */

  $('#settingsClose').addEventListener('click', close);
  $('#settingsCancel').addEventListener('click', close);
  $('#settingsSave').addEventListener('click', save);
  $('#loadModelsBtn').addEventListener('click', loadModels);

  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) close();
  });

  modal.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      save();
    }
  });

  $('#settingsReset').addEventListener('click', () => {
    fill(defaults());
    toast('Defaults restored — click “Save settings” to apply.');
  });

  $('#providerDemo').addEventListener('change', syncProviderUI);
  $('#providerApi').addEventListener('change', syncProviderUI);

  $('#toggleKeyBtn').addEventListener('click', () => {
    const input = $('#setApiKey');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('#toggleKeyBtn').textContent = show ? 'Hide' : 'Show';
    input.focus();
  });

  $('#setPreset').addEventListener('change', (e) => {
    const preset = providers().find((p) => p.id === e.target.value);
    if (!preset) return;
    setModelOptions(preset.models);
    updateKeyPlaceholder(preset);
    if (preset.baseUrl) $('#setBaseUrl').value = preset.baseUrl;
    else $('#setBaseUrl').value = '';
    if (preset.tiered && preset.tierModels) {
      $('#setModel').value = preset.tierModels[selectedPlan()] || preset.tierModels.free;
    } else if (currentPresetModels.length) {
      const cur = $('#setModel').value.trim();
      if (!currentPresetModels.includes(cur)) $('#setModel').value = currentPresetModels[0];
    } else if (preset.id === 'custom') {
      // keep whatever model the user typed for a custom endpoint
    }
    activateKey(keyIdFor(preset, $('#setBaseUrl').value));
    updatePlanHint();
    syncPlanUI();
    updateBaseUrlHint();
  });

  $('#setBaseUrl').addEventListener('input', () => {
    syncPresetSelectFromBaseUrl();
    updatePlanHint();
    syncPlanUI();
    updateBaseUrlHint();
  });

  for (const id of ['#planFree', '#planPaid']) {
    $(id).addEventListener('change', applyPlanModel);
  }

  return { open, close, isOpen: () => !modal.hidden };
}
