(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  } else {
    Object.assign(root, exportsObj);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Default extension settings stored in `chrome.storage.local`.
   * @readonly
   */
  const DEFAULT_SETTINGS = Object.freeze({
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    requestTimeoutMs: 20000,
    submitDelayMs: 800,
    autoSubmit: false,
    autoRun: false
  });

  /**
   * Built-in OpenAI-compatible provider presets for popup selection and validation.
   * @readonly
   */
  const PROVIDER_PRESETS = Object.freeze({
    openai: Object.freeze({
      id: 'openai',
      label: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-4o-mini',
      requiresApiKey: true,
      keyPlaceholder: 'sk-...'
    }),
    anthropic: Object.freeze({
      id: 'anthropic',
      label: 'Anthropic (Claude)',
      baseUrl: 'https://api.anthropic.com/v1',
      defaultModel: 'claude-sonnet-4-20250514',
      requiresApiKey: true,
      keyPlaceholder: 'sk-ant-...'
    }),
    gemini: Object.freeze({
      id: 'gemini',
      label: 'Google Gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-2.5-flash',
      requiresApiKey: true,
      keyPlaceholder: 'AIza...'
    }),
    openrouter: Object.freeze({
      id: 'openrouter',
      label: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'openai/gpt-4o-mini',
      requiresApiKey: true,
      keyPlaceholder: 'sk-or-...'
    }),
    deepseek: Object.freeze({
      id: 'deepseek',
      label: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      requiresApiKey: true,
      keyPlaceholder: 'sk-...'
    }),
    ollama: Object.freeze({
      id: 'ollama',
      label: 'Ollama (Local)',
      baseUrl: 'http://localhost:11434/v1',
      defaultModel: 'llama3.2',
      requiresApiKey: false,
      keyPlaceholder: 'Optional for local'
    }),
    custom: Object.freeze({
      id: 'custom',
      label: 'Custom (OpenAI-compatible)',
      baseUrl: '',
      defaultModel: '',
      requiresApiKey: false,
      keyPlaceholder: 'API key (if required)'
    })
  });

  const MIN_TIMEOUT_MS = 1000;
  const MAX_TIMEOUT_MS = 300000;
  const MIN_SUBMIT_DELAY_MS = 0;
  const MAX_SUBMIT_DELAY_MS = 60000;

  /**
   * Collapse runs of whitespace and trim ends for deterministic comparison.
   * @param {unknown} value
   * @returns {string}
   */
  function normalizeWhitespace(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  /**
   * Normalize an OpenAI-compatible base URL into a `/chat/completions` endpoint.
   * @param {string} [baseUrl]
   * @returns {string}
   */
  function normalizeEndpoint(baseUrl) {
    const raw = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    const clean = (raw || DEFAULT_SETTINGS.baseUrl).replace(/\/+$/, '');
    return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
  }

  /**
   * Build a deterministic, collision-free cache/deduplication key for a question.
   * @param {object} [params]
   * @param {string} [params.questionId]
   * @param {string} [params.questionText]
   * @param {string[]} [params.choices]
   * @returns {string}
   */
  function extractQuestionKey(params = {}) {
    const { questionId = '', questionText = '', choices = [] } = params || {};
    const normId = normalizeWhitespace(questionId);
    const normQuestion = normalizeWhitespace(questionText);
    const normChoices = Array.isArray(choices) ? choices.map(normalizeWhitespace) : [];
    return JSON.stringify([normId, normQuestion, normChoices]);
  }

  /**
   * Build system and user messages for an assessment question.
   * @param {object} params
   * @param {string} [params.courseName]
   * @param {string} [params.assessmentTitle]
   * @param {string} [params.choicesTitle]
   * @param {string} params.questionText
   * @param {string[]} params.choices
   * @param {boolean} [params.isMultiple]
   * @returns {{ system: string, user: string }}
   */
  function buildPrompt({
    courseName = '',
    assessmentTitle = '',
    choicesTitle = '',
    questionText = '',
    choices = [],
    isMultiple = false
  } = {}) {
    const cleanQuestion = String(questionText ?? '').trim();
    if (!cleanQuestion) {
      throw new Error('questionText is required to build prompt');
    }
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new Error('choices must be a non-empty array');
    }

    const modeHint = isMultiple
      ? 'Multiple choices are correct. Return ALL correct 1-based numbers as an array (e.g. {"answers":[1,3]}), matching any exact count requested in Rule or Question.'
      : 'Exactly one choice is correct. Return only one 1-based number (e.g. {"answers":[1]}).';

    const system =
      'You are a subject-matter expert taking an online assessment. ' +
      'Reply ONLY with valid JSON of the form {"answers":[1]} (or {"answers":[1,3]} for multi-select) using 1-based choice numbers. ' +
      'No prose, no markdown.';

    const lines = [];
    if (courseName) lines.push(`Course: ${courseName}`);
    if (assessmentTitle) lines.push(`Assessment: ${assessmentTitle}`);
    if (choicesTitle) lines.push(`Rule: ${choicesTitle}`);
    lines.push(`Mode: ${modeHint}`);
    lines.push('');
    lines.push(`Question:\n${cleanQuestion}`);
    lines.push('');
    lines.push('Choices:');
    choices.forEach((choice, i) => lines.push(`${i + 1}. ${choice}`));

    return { system, user: lines.join('\n') };
  }

  /**
   * Parse 1-based choice indices from model output, supporting JSON, fenced JSON, and plain text.
   * @param {string} rawText
   * @param {number} choiceCount
   * @param {boolean} isMultiple
   * @returns {number[]}
   */
  function parseAnswers(rawText, choiceCount, isMultiple) {
    if (!Number.isInteger(choiceCount) || choiceCount < 1) {
      throw new Error(`Invalid choiceCount: ${choiceCount}`);
    }
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw new Error('Empty response from model');
    }

    let parsed;
    const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : rawText).trim();

    try {
      parsed = JSON.parse(candidate);
    } catch {
      const objMatch = candidate.match(/\{[\s\S]*?\}/) || candidate.match(/\{[\s\S]*\}/);
      if (objMatch) {
        try {
          parsed = JSON.parse(objMatch[0]);
        } catch {
          parsed = null;
        }
      }
    }

    let nums = [];
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (Array.isArray(parsed.answers)) {
        nums = parsed.answers;
      } else if (Array.isArray(parsed.answer)) {
        nums = parsed.answer;
      } else if (typeof parsed.answer === 'number' || typeof parsed.answer === 'string') {
        nums = [parsed.answer];
      }
    } else if (Array.isArray(parsed)) {
      nums = parsed;
    } else if (typeof parsed === 'number') {
      nums = [parsed];
    } else {
      // Fallback for plain replies like "2" or "Answer: 1, 3"
      nums = (candidate.match(/\b\d+\b/g) || []).map(Number);
    }

    const seen = new Set();
    const valid = [];
    for (const item of nums) {
      if (typeof item === 'boolean' || item === null || item === '') continue;
      if (typeof item === 'string' && !/^\s*\d+\s*$/.test(item)) continue;
      const n = Number(item);
      if (Number.isInteger(n) && n >= 1 && n <= choiceCount && !seen.has(n)) {
        seen.add(n);
        valid.push(n);
      }
    }

    if (valid.length === 0) {
      throw new Error(`No valid choice index (1..${choiceCount}) in: ${rawText.slice(0, 120)}`);
    }

    return isMultiple ? valid : [valid[0]];
  }

  /**
   * Validate and normalize extension settings before persisting or making API calls.
   * @param {object} [settings]
   * @returns {{ valid: boolean, errors: Record<string, string>, normalized: object }}
   */
  function validateSettings(settings) {
    const input = settings && typeof settings === 'object' ? settings : {};
    const errors = {};

    const rawProvider = typeof input.provider === 'string'
      ? input.provider.trim()
      : DEFAULT_SETTINGS.provider;
    const provider = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, rawProvider)
      ? rawProvider
      : 'custom';

    const hasBaseUrl = Object.prototype.hasOwnProperty.call(input, 'baseUrl');
    const rawBaseUrl = hasBaseUrl ? String(input.baseUrl ?? '').trim() : DEFAULT_SETTINGS.baseUrl;
    let baseUrl = rawBaseUrl.replace(/\/+$/, '');

    if (!rawBaseUrl) {
      errors.baseUrl = 'API Base URL is required.';
    } else {
      try {
        const parsedUrl = new URL(rawBaseUrl);
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          errors.baseUrl = 'API Base URL must use http:// or https://.';
        }
      } catch {
        errors.baseUrl = 'API Base URL must be a valid http:// or https:// URL.';
      }
    }

    const apiKey = typeof input.apiKey === 'string'
      ? input.apiKey.trim()
      : DEFAULT_SETTINGS.apiKey;

    const hasModel = Object.prototype.hasOwnProperty.call(input, 'model');
    const model = hasModel ? String(input.model ?? '').trim() : DEFAULT_SETTINGS.model;
    if (!model) {
      errors.model = 'Model name is required.';
    }

    const rawTimeout = Object.prototype.hasOwnProperty.call(input, 'requestTimeoutMs')
      ? input.requestTimeoutMs
      : DEFAULT_SETTINGS.requestTimeoutMs;
    const requestTimeoutMs = Number(rawTimeout);
    if (
      rawTimeout === '' ||
      rawTimeout === null ||
      !Number.isFinite(requestTimeoutMs) ||
      requestTimeoutMs < MIN_TIMEOUT_MS ||
      requestTimeoutMs > MAX_TIMEOUT_MS
    ) {
      errors.requestTimeoutMs = `Request timeout must be between ${MIN_TIMEOUT_MS} and ${MAX_TIMEOUT_MS} ms.`;
    }

    const rawDelay = Object.prototype.hasOwnProperty.call(input, 'submitDelayMs')
      ? input.submitDelayMs
      : DEFAULT_SETTINGS.submitDelayMs;
    const submitDelayMs = Number(rawDelay);
    if (
      rawDelay === '' ||
      rawDelay === null ||
      !Number.isFinite(submitDelayMs) ||
      submitDelayMs < MIN_SUBMIT_DELAY_MS ||
      submitDelayMs > MAX_SUBMIT_DELAY_MS
    ) {
      errors.submitDelayMs = `Submit delay must be between ${MIN_SUBMIT_DELAY_MS} and ${MAX_SUBMIT_DELAY_MS} ms.`;
    }

    const autoSubmit = Boolean(
      Object.prototype.hasOwnProperty.call(input, 'autoSubmit')
        ? input.autoSubmit
        : DEFAULT_SETTINGS.autoSubmit
    );
    const autoRun = Boolean(
      Object.prototype.hasOwnProperty.call(input, 'autoRun')
        ? input.autoRun
        : DEFAULT_SETTINGS.autoRun
    );

    return {
      valid: Object.keys(errors).length === 0,
      errors,
      normalized: {
        provider,
        baseUrl,
        apiKey,
        model,
        requestTimeoutMs: Number.isFinite(requestTimeoutMs)
          ? Math.round(requestTimeoutMs)
          : DEFAULT_SETTINGS.requestTimeoutMs,
        submitDelayMs: Number.isFinite(submitDelayMs)
          ? Math.round(submitDelayMs)
          : DEFAULT_SETTINGS.submitDelayMs,
        autoSubmit,
        autoRun
      }
    };
  }

  return {
    DEFAULT_SETTINGS,
    PROVIDER_PRESETS,
    normalizeEndpoint,
    extractQuestionKey,
    buildPrompt,
    parseAnswers,
    validateSettings
  };
});
