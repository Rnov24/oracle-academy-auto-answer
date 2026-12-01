(function () {
  'use strict';

  const FIELD_IDS = [
    'provider',
    'baseUrl',
    'apiKey',
    'model',
    'requestTimeoutMs',
    'submitDelayMs',
    'autoSubmit',
    'autoRun'
  ];

  const VALIDATED_FIELDS = ['baseUrl', 'model', 'requestTimeoutMs', 'submitDelayMs'];

  let statusTimer = null;

  /**
   * Look up a DOM element by ID.
   * @param {string} id
   * @returns {HTMLElement | null}
   */
  function getEl(id) {
    return document.getElementById(id);
  }

  /**
   * Populate the Provider Preset `<select>` from `PROVIDER_PRESETS` exported by `lib.js`.
   * @param {HTMLSelectElement} selectEl
   */
  function populateProviderOptions(selectEl) {
    selectEl.textContent = '';
    Object.values(PROVIDER_PRESETS).forEach((preset) => {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.label;
      selectEl.appendChild(option);
    });
  }

  /**
   * Find a preset matching the provided base URL, or fall back to `'custom'`.
   * @param {string} baseUrl
   * @returns {string}
   */
  function detectPresetForBaseUrl(baseUrl) {
    const cleaned = String(baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();
    if (!cleaned) return 'custom';

    const match = Object.values(PROVIDER_PRESETS).find(
      (preset) => preset.id !== 'custom' && preset.baseUrl.toLowerCase() === cleaned
    );
    return match ? match.id : 'custom';
  }

  /**
   * Update API key placeholder and helper hint to reflect the selected preset.
   * @param {string} providerId
   */
  function syncPresetMetadata(providerId) {
    const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.custom;
    const apiKeyEl = getEl('apiKey');
    const apiKeyHintEl = getEl('apiKeyHint');

    if (apiKeyEl) {
      apiKeyEl.placeholder = preset.keyPlaceholder || 'sk-...';
    }
    if (apiKeyHintEl) {
      apiKeyHintEl.textContent = preset.requiresApiKey
        ? `API key required for ${preset.label}. Stored locally in Chrome.`
        : 'API key optional for local/custom endpoints. Stored locally in Chrome.';
    }
  }

  /**
   * Clear inline validation errors across all validated inputs.
   */
  function clearFieldErrors() {
    for (const id of VALIDATED_FIELDS) {
      const inputEl = getEl(id);
      const errorEl = getEl(`error-${id}`);
      if (inputEl) inputEl.removeAttribute('aria-invalid');
      if (errorEl) errorEl.textContent = '';
    }
  }

  /**
   * Display inline validation errors next to matching inputs and focus the first invalid field.
   * @param {Record<string, string>} errors
   */
  function renderFieldErrors(errors) {
    clearFieldErrors();
    let firstInvalidEl = null;

    for (const [field, message] of Object.entries(errors || {})) {
      const inputEl = getEl(field);
      const errorEl = getEl(`error-${field}`);
      if (inputEl) {
        inputEl.setAttribute('aria-invalid', 'true');
        if (!firstInvalidEl) firstInvalidEl = inputEl;
      }
      if (errorEl) {
        errorEl.textContent = message;
      }
    }

    if (firstInvalidEl) {
      firstInvalidEl.focus();
    }
  }

  /**
   * Update the inline status message with automatic timeout clearing for non-error states.
   * @param {string} message
   * @param {'success' | 'warning' | 'error' | 'info'} [tone='info']
   * @param {number} [durationMs=2500]
   */
  function setStatus(message, tone = 'info', durationMs = 2500) {
    const statusEl = getEl('status');
    if (!statusEl) return;

    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }

    statusEl.textContent = message;
    if (message) {
      statusEl.dataset.tone = tone;
    } else {
      delete statusEl.dataset.tone;
    }

    if (message && durationMs > 0) {
      statusTimer = setTimeout(() => {
        statusEl.textContent = '';
        delete statusEl.dataset.tone;
        statusTimer = null;
      }, durationMs);
    }
  }

  /**
   * Read raw form values from popup controls.
   * @returns {object}
   */
  function readFormValues() {
    const values = {};
    for (const id of FIELD_IDS) {
      const el = getEl(id);
      if (!el) continue;
      if (el.type === 'checkbox') {
        values[id] = el.checked;
      } else {
        values[id] = el.value;
      }
    }
    return values;
  }

  /**
   * Resolve the provider preset ID that matches loaded/saved settings.
   * @param {object} settings
   * @returns {string}
   */
  function resolveProviderForSettings(settings) {
    const rawProvider = settings?.provider;
    const baseUrl = String(settings?.baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();

    if (rawProvider === 'custom') {
      return 'custom';
    }
    if (
      rawProvider &&
      Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, rawProvider) &&
      PROVIDER_PRESETS[rawProvider].baseUrl.toLowerCase() === baseUrl
    ) {
      return rawProvider;
    }
    return detectPresetForBaseUrl(baseUrl);
  }

  /**
   * Populate popup controls from normalized extension settings.
   * @param {object} settings
   */
  function writeFormValues(settings) {
    const resolvedProvider = resolveProviderForSettings(settings);

    for (const id of FIELD_IDS) {
      const el = getEl(id);
      if (!el) continue;
      if (el.type === 'checkbox') {
        el.checked = Boolean(settings[id]);
      } else if (id === 'provider') {
        el.value = resolvedProvider;
      } else {
        el.value = settings[id] ?? '';
      }
    }

    syncPresetMetadata(resolvedProvider);
  }

  /**
   * Auto-fill Base URL and suggested Model when a built-in provider preset is selected.
   * @param {string} providerId
   */
  function applyProviderPreset(providerId) {
    const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.custom;
    const baseUrlEl = getEl('baseUrl');
    const modelEl = getEl('model');

    if (preset.baseUrl && baseUrlEl) {
      baseUrlEl.value = preset.baseUrl;
    }
    if (preset.defaultModel && modelEl) {
      modelEl.value = preset.defaultModel;
    }

    syncPresetMetadata(preset.id);
    clearFieldErrors();
    setStatus('');
  }

  /**
   * Toggle visibility of the API key input between masked and plain text.
   */
  function toggleApiKeyVisibility() {
    const apiKeyEl = getEl('apiKey');
    const toggleBtn = getEl('toggleApiKey');
    if (!apiKeyEl || !toggleBtn) return;

    const isMasked = apiKeyEl.type === 'password';
    apiKeyEl.type = isMasked ? 'text' : 'password';
    toggleBtn.textContent = isMasked ? 'Hide' : 'Show';
    toggleBtn.setAttribute('aria-pressed', String(isMasked));
    toggleBtn.setAttribute('aria-label', isMasked ? 'Hide API key' : 'Show API key');
  }

  /**
   * Validate form inputs via `validateSettings` and persist valid settings to `chrome.storage.local`.
   * @param {SubmitEvent} event
   */
  async function handleSave(event) {
    event.preventDefault();
    const rawValues = readFormValues();
    const validation = validateSettings(rawValues);

    if (!validation.valid) {
      renderFieldErrors(validation.errors);
      setStatus('Please fix the highlighted fields before saving.', 'error', 0);
      return;
    }

    clearFieldErrors();
    const normalized = validation.normalized;

    try {
      await chrome.storage.local.set(normalized);
      writeFormValues(normalized);

      const preset = PROVIDER_PRESETS[normalized.provider];
      if (preset && preset.requiresApiKey && !normalized.apiKey) {
        setStatus(`Saved. Note: ${preset.label} usually requires an API key.`, 'warning', 4000);
      } else {
        setStatus('Settings saved.', 'success', 2200);
      }
    } catch (err) {
      setStatus(`Failed to save settings: ${err?.message || String(err)}`, 'error', 0);
    }
  }

  /**
   * Request the background service worker to clear its in-memory response cache.
   */
  async function handleClearCache() {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'CLEAR_CACHE' });
      if (response?.ok) {
        setStatus('Session answer cache cleared.', 'info', 2200);
      } else {
        setStatus('Could not clear session cache.', 'error', 3000);
      }
    } catch (err) {
      setStatus(`Cache clear failed: ${err?.message || String(err)}`, 'error', 3000);
    }
  }

  /**
   * Initialize popup UI, wire event listeners, and load stored settings.
   */
  async function initPopup() {
    const formEl = getEl('settingsForm');
    const providerEl = getEl('provider');
    const baseUrlEl = getEl('baseUrl');
    const toggleBtn = getEl('toggleApiKey');
    const clearCacheBtn = getEl('clearCacheBtn');

    if (!formEl || !providerEl) return;

    populateProviderOptions(providerEl);

    providerEl.addEventListener('change', (event) => {
      applyProviderPreset(event.target.value);
    });

    if (baseUrlEl) {
      baseUrlEl.addEventListener('input', () => {
        const detected = detectPresetForBaseUrl(baseUrlEl.value);
        if (providerEl.value !== detected) {
          providerEl.value = detected;
          syncPresetMetadata(detected);
        }
      });
    }

    for (const id of VALIDATED_FIELDS) {
      const inputEl = getEl(id);
      if (!inputEl) continue;
      inputEl.addEventListener('input', () => {
        inputEl.removeAttribute('aria-invalid');
        const errorEl = getEl(`error-${id}`);
        if (errorEl) errorEl.textContent = '';
      });
    }

    if (toggleBtn) {
      toggleBtn.addEventListener('click', toggleApiKeyVisibility);
    }

    if (clearCacheBtn) {
      clearCacheBtn.addEventListener('click', handleClearCache);
    }

    formEl.addEventListener('submit', handleSave);

    try {
      const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
      writeFormValues(stored);
    } catch (err) {
      writeFormValues(DEFAULT_SETTINGS);
      setStatus(`Failed to load saved settings: ${err?.message || String(err)}`, 'error', 0);
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', initPopup);
  }
})();
