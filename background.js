if (typeof importScripts === 'function') {
  importScripts('lib.js');
}

(function (root, factory) {
  const exportsObj = factory(
    typeof require === 'function' ? require('./lib.js') : root
  );
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  } else {
    Object.assign(root, exportsObj);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (lib) {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    normalizeEndpoint,
    extractQuestionKey,
    buildPrompt,
    parseAnswers,
    validateSettings
  } = lib;

  const RETRYABLE_STATUSES = Object.freeze(new Set([429, 502, 503, 504]));
  const DEFAULT_CACHE_MAX_SIZE = 200;
  const DEFAULT_MAX_RETRIES = 2;
  const DEFAULT_BASE_DELAY_MS = 600;
  const DEFAULT_MAX_DELAY_MS = 8000;

  /**
   * Create a bounded, clearable in-memory LRU cache for assessment answers.
   * @param {number} [maxSize=200]
   */
  function createResponseCache(maxSize = DEFAULT_CACHE_MAX_SIZE) {
    const limit = Number.isInteger(maxSize) && maxSize > 0 ? maxSize : DEFAULT_CACHE_MAX_SIZE;
    const store = new Map();

    return {
      get(key) {
        if (!store.has(key)) return null;
        const entry = store.get(key);
        // Refresh LRU order on read
        store.delete(key);
        store.set(key, entry);
        return { answers: [...entry.answers] };
      },
      set(key, value) {
        if (!key || !value || !Array.isArray(value.answers)) return;
        if (store.has(key)) {
          store.delete(key);
        } else if (store.size >= limit) {
          const oldestKey = store.keys().next().value;
          store.delete(oldestKey);
        }
        store.set(key, { answers: [...value.answers] });
      },
      delete(key) {
        return store.delete(key);
      },
      clear() {
        store.clear();
      },
      size() {
        return store.size;
      }
    };
  }

  const sessionCache = createResponseCache(DEFAULT_CACHE_MAX_SIZE);

  /**
   * Build the cache key combining questionKey and model.
   * @param {string} questionKey
   * @param {string} model
   * @returns {string}
   */
  function makeCacheKey(questionKey, model) {
    return `${String(model || '').trim()}::${String(questionKey || '')}`;
  }

  /**
   * Sleep helper for bounded retry backoff.
   * @param {number} ms
   * @returns {Promise<void>}
   */
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Format an HTTP error response into a clean, actionable user-facing message.
   * @param {number} status
   * @param {string} statusText
   * @param {string} rawBody
   * @returns {string}
   */
  function formatApiError(status, statusText, rawBody) {
    let detail = '';
    if (typeof rawBody === 'string' && rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody);
        detail =
          parsed?.error?.message ||
          parsed?.message ||
          (typeof parsed?.error === 'string' ? parsed.error : '');
      } catch {
        const compact = rawBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        detail = compact.slice(0, 180);
      }
    }
    const cleanDetail = (detail || statusText || 'Unknown error').trim();

    if (status === 401 || status === 403) {
      return `Authentication failed (${status}): ${cleanDetail}. Check your API key.`;
    }
    if (status === 429) {
      return `Rate limited (429): ${cleanDetail}`;
    }
    if (status === 502 || status === 503 || status === 504) {
      return `Provider unavailable (${status}): ${cleanDetail}`;
    }
    return `API error (${status}): ${cleanDetail}`;
  }

  /**
   * Parse bounded Retry-After header or fall back to exponential backoff.
   * @param {Response} res
   * @param {number} attempt
   * @param {number} baseDelayMs
   * @param {number} maxDelayMs
   * @returns {number}
   */
  function computeRetryDelayMs(res, attempt, baseDelayMs, maxDelayMs) {
    const retryAfter = res?.headers?.get?.('retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(maxDelayMs, Math.round(seconds * 1000));
      }
    }
    return Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
  }

  /**
   * Execute a single fetch request with an AbortController timeout.
   * @param {string} url
   * @param {RequestInit} options
   * @param {number} timeoutMs
   * @param {typeof fetch} fetchImpl
   * @returns {Promise<Response>}
   */
  async function fetchWithTimeout(url, options, timeoutMs, fetchImpl = fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await fetchImpl(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(`Request timed out after ${timeoutMs}ms.`);
      }
      throw new Error(`Network error: ${err?.message || String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch with AbortController timeout and bounded exponential backoff for transient 429/502/503/504 errors.
   * @param {string} url
   * @param {RequestInit} options
   * @param {object} [config]
   * @returns {Promise<Response>}
   */
  async function fetchWithRetry(url, options, config = {}) {
    const {
      timeoutMs = DEFAULT_SETTINGS.requestTimeoutMs,
      maxRetries = DEFAULT_MAX_RETRIES,
      baseDelayMs = DEFAULT_BASE_DELAY_MS,
      maxDelayMs = DEFAULT_MAX_DELAY_MS,
      fetchImpl = fetch,
      sleepFn = sleep
    } = config;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const res = await fetchWithTimeout(url, options, timeoutMs, fetchImpl);
      if (res.ok) {
        return res;
      }

      const rawBody = await res.text().catch(() => '');
      const errMsg = formatApiError(res.status, res.statusText, rawBody);

      if (!RETRYABLE_STATUSES.has(res.status) || attempt >= maxRetries) {
        throw new Error(errMsg);
      }

      const delayMs = computeRetryDelayMs(res, attempt, baseDelayMs, maxDelayMs);
      await sleepFn(delayMs);
    }
  }

  /**
   * Extract string text from chat completion message content (string or structured parts).
   * @param {unknown} content
   * @returns {string}
   */
  function extractMessageText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part === 'string' ? part : part?.text || ''))
        .join('\n')
        .trim();
    }
    return '';
  }

  /**
   * Handle an ASK_AI request: validate settings, check session cache, query provider, and parse answers.
   * @param {object} payload
   * @param {object} [deps]
   * @returns {Promise<{ answers: number[], cached: boolean }>}
   */
  async function handleAskAI(payload, deps = {}) {
    if (!payload || !Array.isArray(payload.choices) || payload.choices.length === 0) {
      throw new Error('Invalid question payload: missing choices.');
    }

    const storage = deps.storage || (typeof chrome !== 'undefined' ? chrome.storage?.local : null);
    const cache = deps.cache || sessionCache;
    const rawSettings = storage ? await storage.get(DEFAULT_SETTINGS) : { ...DEFAULT_SETTINGS };

    const validation = validateSettings(rawSettings);
    if (!validation.valid) {
      const firstError = Object.values(validation.errors)[0] || 'Invalid extension settings.';
      throw new Error(`${firstError} Open the extension popup to configure it.`);
    }

    const settings = validation.normalized;
    const endpoint = normalizeEndpoint(settings.baseUrl);
    const questionKey = payload.questionKey || extractQuestionKey(payload);
    const cacheKey = makeCacheKey(questionKey, settings.model);

    const cached = cache.get(cacheKey);
    if (cached) {
      return { answers: cached.answers, cached: true };
    }

    const { system, user } = buildPrompt(payload);
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey) {
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }

    const res = await fetchWithRetry(
      endpoint,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: settings.model,
          temperature: 0,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        })
      },
      {
        timeoutMs: settings.requestTimeoutMs,
        fetchImpl: deps.fetchImpl || fetch,
        sleepFn: deps.sleepFn || sleep,
        ...(deps.retryConfig || {})
      }
    );

    let data;
    try {
      data = await res.json();
    } catch {
      throw new Error('Invalid JSON response received from API.');
    }

    const rawContent = extractMessageText(data?.choices?.[0]?.message?.content);
    const answers = parseAnswers(rawContent, payload.choices.length, Boolean(payload.isMultiple));

    cache.set(cacheKey, { answers });
    return { answers, cached: false };
  }

  /**
   * Clear the in-memory session response cache.
   */
  function clearResponseCache() {
    sessionCache.clear();
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg?.type === 'CLEAR_CACHE') {
        clearResponseCache();
        sendResponse({ ok: true });
        return false;
      }

      if (msg?.type !== 'ASK_AI') return;

      handleAskAI(msg.payload)
        .then((result) => sendResponse({ ok: true, ...result }))
        .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

      return true;
    });
  }

  return {
    RETRYABLE_STATUSES,
    createResponseCache,
    makeCacheKey,
    formatApiError,
    fetchWithTimeout,
    fetchWithRetry,
    handleAskAI,
    clearResponseCache
  };
});
