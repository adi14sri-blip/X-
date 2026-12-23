// Settings modal controller (provider, key, base URL, model, system prompt).

import { $, escapeHtml } from './util.js';

export function createSettingsController({ getSettings, setSettings, getServerConfig, onChange, fetchModels, toast }) {
  const modal = $('#settingsModal');
  let currentPresetModels = [];

  const providers = () => getServerConfig()?.providers || [];
  const defaultBase = () => getServerConfig()?.defaultBaseUrl || 'https://integrate.api.nvidia.com/v1';
  const defaultModel = () => getServerConfig()?.defaultModel || 'nvidia/nemotron-3.5-lightning-30b-a3b';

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
    const base = $('#setBaseUrl').value.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    const match = providers().find((p) => p.baseUrl && p.baseUrl.replace(/\/+$/, '') === base);
    const sel = $('#setPreset');
    if (match) {
      sel.value = match.id;
      setModelOptions(match.models);
      updateKeyPlaceholder(match);
    } else {
      sel.value = 'custom';
      updateKeyPlaceholder(null);
    }
  }

  function fill(values) {
    const presets = providers();
    const sel = $('#setPreset');
    sel.innerHTML = presets.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`).join('');

    const s = values;
    $('#providerDemo').checked = s.provider !== 'api';
    $('#providerApi').checked = s.provider === 'api';
    syncProviderUI();

    const base = (s.baseUrl || '').trim().replace(/\/+$/, '');
    const match = presets.find((p) => p.baseUrl && p.baseUrl.replace(/\/+$/, '') === base);
    sel.value = match ? match.id : 'custom';
    setModelOptions(match?.models || []);
    updateKeyPlaceholder(match);

    $('#setApiKey').value = s.apiKey || '';
    $('#setApiKey').type = 'password';
    $('#toggleKeyBtn').textContent = 'Show';
    $('#setBaseUrl').value = s.baseUrl || defaultBase();
    $('#setBaseUrl').placeholder = defaultBase();
    $('#setModel').value = s.model || defaultModel();
    $('#setModel').placeholder = defaultModel();
    $('#setSystemPrompt').value = s.systemPrompt || '';
    $('#loadModelsBtn').disabled = false;
    $('#loadModelsBtn').textContent = 'Load list';

    $('#serverKeyNote').hidden = !getServerConfig()?.serverKey;
    updateBaseUrlHint();
  }

  function open() {
    fill(getSettings());
    modal.hidden = false;
    if ($('#providerApi').checked && !$('#setApiKey').value && !getServerConfig()?.serverKey) {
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
      baseUrl: cfg?.defaultBaseUrl || 'https://integrate.api.nvidia.com/v1',
      model: cfg?.defaultModel || 'nvidia/nemotron-3.5-lightning-30b-a3b',
      systemPrompt: '',
    };
  }

  function save() {
    const cfg = getServerConfig();
    const provider = $('#providerApi').checked ? 'api' : 'demo';
    const apiKey = $('#setApiKey').value.trim();
    const baseRaw = $('#setBaseUrl').value.trim();
    const baseUrl = baseRaw.replace(/\/+$/, '') || cfg?.defaultBaseUrl || 'https://integrate.api.nvidia.com/v1';
    const model = $('#setModel').value.trim() || cfg?.defaultModel || 'nvidia/nemotron-3.5-lightning-30b-a3b';
    const systemPrompt = $('#setSystemPrompt').value.trim();

    if (provider === 'api') {
      if (!apiKey && !cfg?.serverKey) {
        toast('Enter an API key, or switch to Demo mode.');
        $('#setApiKey').focus();
        return;
      }
      try {
        const u = new URL(baseUrl);
        if (!/^https?:$/.test(u.protocol)) throw new Error('protocol');
      } catch {
        toast('Base URL must be a valid http(s) URL, e.g. https://integrate.api.nvidia.com/v1');
        $('#setBaseUrl').focus();
        return;
      }
      if (!model) {
        toast('Choose a model name.');
        $('#setModel').focus();
        return;
      }
    }

    const next = { ...getSettings(), provider, apiKey, baseUrl, model, systemPrompt };
    setSettings(next);
    onChange(next);
    close();
    const usingApi = provider === 'api' && Boolean(apiKey || cfg?.serverKey);
    toast(usingApi ? `Connected · ${model}` : 'Demo mode enabled — offline templates');
  }

  async function loadModels() {
    const btn = $('#loadModelsBtn');
    const base = $('#setBaseUrl').value.trim().replace(/\/+$/, '') || defaultBase();
    const apiKey = $('#setApiKey').value.trim();
    const cfg = getServerConfig();
    if (!apiKey && !cfg?.serverKey) {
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
      if (models.length && (!cur || !models.includes(cur))) $('#setModel').value = models[0];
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
    if (currentPresetModels.length) {
      const cur = $('#setModel').value.trim();
      if (!currentPresetModels.includes(cur)) $('#setModel').value = currentPresetModels[0];
    } else if (preset.id === 'custom') {
      // keep whatever model the user typed for a custom endpoint
    }
    updateBaseUrlHint();
  });

  $('#setBaseUrl').addEventListener('input', () => {
    syncPresetSelectFromBaseUrl();
    updateBaseUrlHint();
  });

  return { open, close, isOpen: () => !modal.hidden };
}
