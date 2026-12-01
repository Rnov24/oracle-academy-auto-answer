const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  DEFAULT_SETTINGS,
  PROVIDER_PRESETS,
  normalizeEndpoint,
  extractQuestionKey,
  buildPrompt,
  parseAnswers,
  validateSettings
} = require('./lib.js');
const {
  RETRYABLE_STATUSES,
  createResponseCache,
  makeCacheKey,
  formatApiError,
  fetchWithTimeout,
  fetchWithRetry,
  handleAskAI
} = require('./background.js');

async function runTests() {
  // 1. DEFAULT_SETTINGS & PROVIDER_PRESETS
  assert.equal(DEFAULT_SETTINGS.provider, 'openai');
  assert.equal(DEFAULT_SETTINGS.requestTimeoutMs, 20000);
  assert.equal(DEFAULT_SETTINGS.submitDelayMs, 800);

  const expectedPresets = ['openai', 'anthropic', 'gemini', 'openrouter', 'deepseek', 'ollama', 'custom'];
  for (const key of expectedPresets) {
    const preset = PROVIDER_PRESETS[key];
    assert.ok(preset, `Missing preset: ${key}`);
    assert.equal(preset.id, key);
    assert.ok(typeof preset.label === 'string' && preset.label.length > 0);
    assert.ok(typeof preset.baseUrl === 'string');
    assert.ok(typeof preset.defaultModel === 'string');
    assert.equal(typeof preset.requiresApiKey, 'boolean');
  }
  assert.equal(PROVIDER_PRESETS.openai.baseUrl, 'https://api.openai.com/v1');
  assert.equal(PROVIDER_PRESETS.ollama.baseUrl, 'http://localhost:11434/v1');
  assert.equal(PROVIDER_PRESETS.ollama.requiresApiKey, false);

  // 2. normalizeEndpoint
  assert.equal(normalizeEndpoint(''), 'https://api.openai.com/v1/chat/completions');
  assert.equal(normalizeEndpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(normalizeEndpoint('http://localhost:11434/v1'), 'http://localhost:11434/v1/chat/completions');
  assert.equal(
    normalizeEndpoint('https://openrouter.ai/api/v1/chat/completions'),
    'https://openrouter.ai/api/v1/chat/completions'
  );

  // 3. extractQuestionKey
  const keyA = extractQuestionKey({
    questionId: '101',
    questionText: 'What   is   SQL?',
    choices: ['Structured  Query Language', 'Simple Query List']
  });
  const keyB = extractQuestionKey({
    questionId: '101',
    questionText: 'What is SQL?',
    choices: ['Structured Query Language', 'Simple Query List']
  });
  assert.equal(keyA, keyB);

  const keyPipeA = extractQuestionKey({ questionId: '1', questionText: 'A|B', choices: ['C'] });
  const keyPipeB = extractQuestionKey({ questionId: '1', questionText: 'A', choices: ['B|C'] });
  assert.notEqual(keyPipeA, keyPipeB);

  // 4. validateSettings
  const validDefault = validateSettings(DEFAULT_SETTINGS);
  assert.equal(validDefault.valid, true);
  assert.deepEqual(validDefault.errors, {});
  assert.equal(validDefault.normalized.requestTimeoutMs, 20000);

  const validTrimmed = validateSettings({
    provider: 'ollama',
    baseUrl: ' http://localhost:11434/v1/ ',
    apiKey: '  ',
    model: ' llama3.2 ',
    requestTimeoutMs: '15000',
    submitDelayMs: '500',
    autoSubmit: 1,
    autoRun: 0
  });
  assert.equal(validTrimmed.valid, true);
  assert.equal(validTrimmed.normalized.baseUrl, 'http://localhost:11434/v1');
  assert.equal(validTrimmed.normalized.model, 'llama3.2');
  assert.equal(validTrimmed.normalized.requestTimeoutMs, 15000);
  assert.equal(validTrimmed.normalized.submitDelayMs, 500);
  assert.equal(validTrimmed.normalized.autoSubmit, true);
  assert.equal(validTrimmed.normalized.autoRun, false);

  const invalidAll = validateSettings({
    provider: 'unknown-provider',
    baseUrl: 'ftp://example.com/v1',
    model: '   ',
    requestTimeoutMs: 500,
    submitDelayMs: -10
  });
  assert.equal(invalidAll.valid, false);
  assert.equal(invalidAll.normalized.provider, 'custom');
  assert.ok(invalidAll.errors.baseUrl);
  assert.ok(invalidAll.errors.model);
  assert.ok(invalidAll.errors.requestTimeoutMs);
  assert.ok(invalidAll.errors.submitDelayMs);

  const emptyBaseUrl = validateSettings({ baseUrl: '', model: 'gpt-4o-mini' });
  assert.equal(emptyBaseUrl.valid, false);
  assert.ok(emptyBaseUrl.errors.baseUrl);

  // 5. buildPrompt (single & multi)
  const prompt = buildPrompt({
    courseName: 'Database Programming with SQL – Bahasa Indonesia',
    assessmentTitle: 'Ujian Akhir Kumulatif (S1-S20): DP Database Programming with SQL',
    choicesTitle: 'Choices - Just one correct!',
    questionText: 'Manakah dari pernyataan berikut yang merupakan alasan valid untuk menggunakan tampilan?',
    choices: [
      'Tampilan memberikan kemandirian data...',
      'Tampilan memungkinkan akses ke data...',
      'Tampilan digunakan hanya bila...',
      'Tampilan tidak valid...'
    ],
    isMultiple: false
  });
  assert.match(prompt.system, /valid JSON/);
  assert.match(prompt.user, /Exactly one choice is correct/);
  assert.match(prompt.user, /Choices - Just one correct!/);
  assert.match(prompt.user, /1\. Tampilan memberikan kemandirian data\.\.\./);
  assert.match(prompt.user, /4\. Tampilan tidak valid\.\.\./);

  const multiPrompt = buildPrompt({
    choicesTitle: 'Choices - Choose 2',
    questionText: 'Pilih dua pernyataan yang benar.',
    choices: ['A', 'B', 'C', 'D'],
    isMultiple: true
  });
  assert.match(multiPrompt.user, /Multiple choices are correct/);
  assert.match(multiPrompt.user, /Choices - Choose 2/);

  assert.throws(() => buildPrompt({ questionText: '', choices: ['A'] }), /questionText is required/);
  assert.throws(() => buildPrompt({ questionText: 'Q?', choices: [] }), /non-empty array/);

  // 6. parseAnswers (JSON, fenced JSON, embedded JSON, fallback, edge cases, errors)
  assert.deepEqual(parseAnswers('{"answers":[1]}', 4, false), [1]);
  assert.deepEqual(parseAnswers('```json\n{"answers": [2, 3]}\n```', 4, false), [2]);
  assert.deepEqual(parseAnswers('```\n{"answers": [2, 3, 2, 9]}\n```', 4, true), [2, 3]);
  assert.deepEqual(parseAnswers('Result: {"answer": "3"}', 4, false), [3]);
  assert.deepEqual(parseAnswers('[4, 1]', 4, true), [4, 1]);
  assert.deepEqual(parseAnswers('{"answers": [true, null, "", "2"]}', 4, true), [2]);
  assert.deepEqual(parseAnswers('I think the answer is 4.', 4, false), [4]);
  assert.throws(() => parseAnswers('{"answers":[5]}', 4, false), /No valid choice index/);
  assert.throws(() => parseAnswers('', 4, false), /Empty response/);
  assert.throws(() => parseAnswers('{"answers":[1]}', 0, false), /Invalid choiceCount/);

  // 7. background.js cache, timeout, retry, and structured errors
  assert.equal(RETRYABLE_STATUSES.has(429), true);
  assert.equal(RETRYABLE_STATUSES.has(503), true);
  assert.equal(RETRYABLE_STATUSES.has(401), false);

  const cache = createResponseCache(2);
  const ck1 = makeCacheKey('q1', 'gpt-4o-mini');
  const ck2 = makeCacheKey('q2', 'gpt-4o-mini');
  const ck3 = makeCacheKey('q3', 'gpt-4o-mini');
  cache.set(ck1, { answers: [1] });
  cache.set(ck2, { answers: [2] });
  // Touch ck1 so ck2 becomes least-recently-used
  assert.deepEqual(cache.get(ck1), { answers: [1] });
  cache.set(ck3, { answers: [3] });
  assert.equal(cache.size(), 2);
  assert.equal(cache.get(ck2), null);
  assert.deepEqual(cache.get(ck1), { answers: [1] });
  assert.deepEqual(cache.get(ck3), { answers: [3] });
  cache.clear();
  assert.equal(cache.size(), 0);

  // Structured API errors
  assert.match(
    formatApiError(401, 'Unauthorized', JSON.stringify({ error: { message: 'Invalid API key' } })),
    /Authentication failed \(401\): Invalid API key/
  );
  assert.match(formatApiError(503, 'Service Unavailable', '<html>Busy</html>'), /Provider unavailable \(503\): Busy/);

  // Retry succeeds after 429 and 503
  let retryCalls = 0;
  const retryDelays = [];
  const retryRes = await fetchWithRetry(
    'https://api.openai.com/v1/chat/completions',
    { method: 'POST' },
    {
      timeoutMs: 5000,
      maxRetries: 2,
      baseDelayMs: 10,
      maxDelayMs: 100,
      sleepFn: async (ms) => { retryDelays.push(ms); },
      fetchImpl: async () => {
        retryCalls += 1;
        if (retryCalls === 1) {
          return new Response(JSON.stringify({ error: { message: 'Slow down' } }), { status: 429 });
        }
        if (retryCalls === 2) {
          return new Response('Upstream error', { status: 503 });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"answers":[2]}' } }] }), {
          status: 200
        });
      }
    }
  );
  assert.equal(retryCalls, 3);
  assert.deepEqual(retryDelays, [10, 20]);
  assert.equal(retryRes.status, 200);

  // Non-retryable 401 fails immediately without retry
  let authCalls = 0;
  await assert.rejects(
    () =>
      fetchWithRetry(
        'https://api.openai.com/v1/chat/completions',
        { method: 'POST' },
        {
          maxRetries: 2,
          sleepFn: async () => {},
          fetchImpl: async () => {
            authCalls += 1;
            return new Response(JSON.stringify({ error: { message: 'Bad key' } }), { status: 401 });
          }
        }
      ),
    /Authentication failed \(401\): Bad key/
  );
  assert.equal(authCalls, 1);

  // Exhausted retries on 504 throws structured error
  let exhaustCalls = 0;
  await assert.rejects(
    () =>
      fetchWithRetry(
        'https://api.openai.com/v1/chat/completions',
        { method: 'POST' },
        {
          maxRetries: 1,
          baseDelayMs: 5,
          sleepFn: async () => {},
          fetchImpl: async () => {
            exhaustCalls += 1;
            return new Response('Gateway timeout', { status: 504 });
          }
        }
      ),
    /Provider unavailable \(504\): Gateway timeout/
  );
  assert.equal(exhaustCalls, 2);

  // AbortController timeout test
  await assert.rejects(
    () =>
      fetchWithTimeout(
        'https://api.openai.com/v1/chat/completions',
        { method: 'POST' },
        25,
        (_url, opts) =>
          new Promise((_resolve, reject) => {
            opts.signal.addEventListener('abort', () => {
              const err = new Error('Aborted');
              err.name = 'AbortError';
              reject(err);
            });
          })
      ),
    /Request timed out after 25ms/
  );

  // handleAskAI caches by questionKey + model
  let apiHits = 0;
  const askCache = createResponseCache(10);
  let activeModel = 'gpt-4o-mini';
  const mockStorage = {
    async get() {
      return {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        model: activeModel
      };
    }
  };
  const mockFetch = async () => {
    apiHits += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"answers":[1,3]}' } }] }),
      { status: 200 }
    );
  };

  const payload = {
    questionId: 'q-99',
    questionText: 'Select two valid SQL statements.',
    choices: ['SELECT', 'FOO', 'INSERT', 'BAR'],
    isMultiple: true
  };

  const first = await handleAskAI(payload, { storage: mockStorage, cache: askCache, fetchImpl: mockFetch });
  assert.deepEqual(first, { answers: [1, 3], cached: false });
  assert.equal(apiHits, 1);

  const second = await handleAskAI(payload, { storage: mockStorage, cache: askCache, fetchImpl: mockFetch });
  assert.deepEqual(second, { answers: [1, 3], cached: true });
  assert.equal(apiHits, 1);

  // Changing model produces a cache miss for the same question
  activeModel = 'gpt-4o';
  const third = await handleAskAI(payload, { storage: mockStorage, cache: askCache, fetchImpl: mockFetch });
  assert.deepEqual(third, { answers: [1, 3], cached: false });
  assert.equal(apiHits, 2);

  // 8. manifest.json validity
  const manifest = JSON.parse(fs.readFileSync('./manifest.json', 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.name);
  assert.ok(manifest.version);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.ok(Array.isArray(manifest.host_permissions) && manifest.host_permissions.length > 0);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.deepEqual(manifest.content_scripts[0].js, ['lib.js', 'content.js']);
  assert.ok(fs.existsSync(manifest.background.service_worker));
  assert.ok(fs.existsSync(manifest.action.default_popup));
  for (const script of manifest.content_scripts[0].js) {
    assert.ok(fs.existsSync(script), `Missing content script: ${script}`);
  }

  console.log('All self-checks passed.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
