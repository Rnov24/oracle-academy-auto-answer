(() => {
  'use strict';

  if (!document.getElementById('question-Text') || !document.querySelector('.choice-SelectArea')) {
    return;
  }

  const BAR_ID = 'oa-auto-bar';
  const SUBMIT_BTN_ID = 'quiz-submit';
  const COMPLETE_ASSESSMENT_BTN_ID = 'B102388866620266126';
  const FINAL_POPUP_ID = 'assess_title_popup';
  const MUTATION_DEBOUNCE_MS = 120;

  const STATUS_COLORS = {
    info: '#f0f6fc',
    working: '#79c0ff',
    success: '#3fb950',
    error: '#ff7b72'
  };

  let busy = false;
  let lastAutoKey = '';
  let mutationTimer = null;
  let pendingSubmitTimer = null;
  let cachedSettings = { ...DEFAULT_SETTINGS };

  const bar = createBar();

  /**
   * Create a styled floating action button for the control bar.
   * @param {string} label
   * @param {string} bg
   * @returns {HTMLButtonElement}
   */
  function makeButton(label, bg) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    Object.assign(btn.style, {
      background: bg,
      color: '#fff',
      border: 'none',
      borderRadius: '5px',
      padding: '5px 10px',
      cursor: 'pointer',
      fontWeight: '600',
      fontSize: '12px'
    });
    return btn;
  }

  /**
   * Create or replace the floating status & control bar on Oracle Academy Page 190.
   * @returns {{ el: HTMLDivElement, answerBtn: HTMLButtonElement, autoBtn: HTMLButtonElement, status: HTMLSpanElement }}
   */
  function createBar() {
    const existing = document.getElementById(BAR_ID);
    if (existing) existing.remove();

    const el = document.createElement('div');
    el.id = BAR_ID;
    Object.assign(el.style, {
      position: 'fixed',
      right: '16px',
      bottom: '16px',
      zIndex: '99999',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '8px 12px',
      borderRadius: '8px',
      background: '#1f2328',
      color: '#f0f6fc',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '13px',
      boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
      border: '1px solid #30363d'
    });

    const answerBtn = makeButton('Answer', '#2f81f7');
    const autoBtn = makeButton('Auto: OFF', '#30363d');
    const status = document.createElement('span');
    status.textContent = 'Ready';
    Object.assign(status.style, {
      maxWidth: '260px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    });

    answerBtn.addEventListener('click', () => solveCurrent({ manual: true }));
    autoBtn.addEventListener('click', async () => {
      const next = !cachedSettings.autoRun;
      if (!next) clearPendingSubmit();
      await chrome.storage.local.set({ autoRun: next });
    });

    el.append(answerBtn, autoBtn, status);
    document.body.appendChild(el);
    return { el, answerBtn, autoBtn, status };
  }

  /**
   * Sync button labels and disabled state with current settings and busy state.
   */
  function updateBarUI() {
    bar.autoBtn.textContent = cachedSettings.autoRun ? 'Auto: ON' : 'Auto: OFF';
    bar.autoBtn.style.background = cachedSettings.autoRun ? '#238636' : '#30363d';
    bar.answerBtn.disabled = busy;
    bar.answerBtn.style.opacity = busy ? '0.6' : '1';
    bar.answerBtn.style.cursor = busy ? 'wait' : 'pointer';
  }

  /**
   * Update status text and color in the floating bar.
   * @param {string} text
   * @param {'info'|'working'|'success'|'error'} [tone='info']
   */
  function setStatus(text, tone = 'info') {
    bar.status.textContent = text;
    bar.status.style.color = STATUS_COLORS[tone] || STATUS_COLORS.info;
    bar.status.title = text;
  }

  /**
   * Check whether the final "Complete Assessment" confirmation popup is visible.
   * @returns {boolean}
   */
  function isFinalDialogVisible() {
    const popup = document.getElementById(FINAL_POPUP_ID);
    if (!popup) return false;
    const dlg = popup.closest('.ui-dialog') || popup;
    const style = window.getComputedStyle(dlg);
    return (
      !dlg.hidden &&
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      dlg.getAttribute('aria-hidden') !== 'true'
    );
  }

  /**
   * Cancel any queued auto-submit timer.
   */
  function clearPendingSubmit() {
    if (pendingSubmitTimer !== null) {
      clearTimeout(pendingSubmitTimer);
      pendingSubmitTimer = null;
    }
  }

  /**
   * Determine whether the current question allows multiple choices.
   * @param {HTMLElement[]} choiceButtons
   * @returns {boolean}
   */
  function isMultipleChoiceMode(choiceButtons) {
    const onlyOne = document.getElementById('P190_ONLY_ONE_CHOICE')?.value?.trim();
    const hasMultiType = choiceButtons.some((btn) => Number(btn.dataset.responseType) === 2);
    return onlyOne === 'N' || hasMultiType;
  }

  /**
   * Determine whether an APEX choice element is currently selected.
   * @param {HTMLElement} btn
   * @returns {boolean}
   */
  function isChoiceSelected(btn) {
    return (
      btn.querySelector('.qzlab-choice')?.value === 'Y' ||
      btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('aria-pressed') === 'true'
    );
  }

  /**
   * Scrape the active Oracle Academy Page 190 question, choices, and metadata.
   * @returns {{ questionKey: string, choiceButtons: HTMLElement[], payload: object } | null}
   */
  function extractQuestion() {
    const qBody = document.querySelector('#question-Text .t-ContentBlock-body');
    const choiceButtons = Array.from(document.querySelectorAll('#collapse-Choices-reg .choice-SelectArea'));
    if (!qBody || choiceButtons.length === 0) return null;

    let questionText = (qBody.innerText || '').trim();
    if (!questionText) {
      const img = qBody.querySelector('img');
      if (img) questionText = `[Image: ${img.alt || img.src}]`;
    }
    if (!questionText) return null;

    const choices = choiceButtons.map((btn) =>
      (btn.querySelector('.choice-Text')?.innerText || btn.getAttribute('aria-label') || btn.innerText || '').trim()
    );

    const isMultiple = isMultipleChoiceMode(choiceButtons);
    const courseName =
      document.getElementById('P190_CLASS_COURSE_NAME')?.value ||
      document.querySelector('#leadheader h2')?.innerText?.trim() ||
      '';
    const assessmentTitle = document.getElementById('P190_ASSESSMENT_TITLE')?.value || '';
    const choicesTitle =
      document.getElementById('P190_CHOICES_TITLE')?.value ||
      document.getElementById('collapse-Choices-reg_heading')?.innerText?.trim() ||
      '';
    const questionId = document.getElementById('P190_QUESTION_ID')?.value || '';
    const questionKey = extractQuestionKey({ questionId, questionText, choices });

    return {
      questionKey,
      choiceButtons,
      payload: {
        questionId,
        questionKey,
        courseName,
        assessmentTitle,
        choicesTitle,
        questionText,
        choices,
        isMultiple
      }
    };
  }

  /**
   * Click the corresponding choice element(s) for single- or multi-select questions.
   * @param {HTMLElement[]} choiceButtons
   * @param {number[]} answers
   * @param {boolean} isMultiple
   */
  function applyAnswers(choiceButtons, answers, isMultiple) {
    if (!Array.isArray(answers) || answers.length === 0) return;

    if (!isMultiple) {
      const btn = choiceButtons[answers[0] - 1];
      if (btn && btn.id !== COMPLETE_ASSESSMENT_BTN_ID) {
        btn.click();
      }
      return;
    }

    const wanted = new Set(answers);
    choiceButtons.forEach((btn, idx) => {
      if (btn.id === COMPLETE_ASSESSMENT_BTN_ID) return;
      const want = wanted.has(idx + 1);
      const selected = isChoiceSelected(btn);
      if (want !== selected) {
        btn.click();
      }
    });
  }

  /**
   * Safely click the per-question Submit button, never clicking Complete Assessment.
   * @returns {boolean}
   */
  function clickSubmitButton() {
    if (isFinalDialogVisible()) return false;

    const submitBtn = document.getElementById(SUBMIT_BTN_ID);
    if (
      !submitBtn ||
      submitBtn.id === COMPLETE_ASSESSMENT_BTN_ID ||
      submitBtn.closest(`#${FINAL_POPUP_ID}`) ||
      submitBtn.disabled ||
      submitBtn.classList.contains('apex_disabled')
    ) {
      return false;
    }

    submitBtn.click();
    return true;
  }

  /**
   * Schedule automatic question submission after the configured delay.
   * @param {number[]} answers
   */
  function scheduleSubmit(answers) {
    clearPendingSubmit();
    const configuredDelay = Number(cachedSettings.submitDelayMs);
    const delay = Number.isFinite(configuredDelay) && configuredDelay >= 0
      ? configuredDelay
      : DEFAULT_SETTINGS.submitDelayMs;

    pendingSubmitTimer = setTimeout(() => {
      pendingSubmitTimer = null;
      if (isFinalDialogVisible()) {
        setStatus('Paused: final dialog open', 'info');
        return;
      }
      if (clickSubmitButton()) {
        setStatus(`Submitted #${answers.join(', #')}`, 'success');
      }
    }, delay);
  }

  /**
   * Solve the currently visible assessment question via the background service worker.
   * @param {{ manual?: boolean }} [options]
   */
  async function solveCurrent({ manual = false } = {}) {
    if (busy) return;
    if (isFinalDialogVisible()) {
      clearPendingSubmit();
      setStatus('Paused: final dialog open', 'info');
      return;
    }

    const data = extractQuestion();
    if (!data) return;
    if (!manual && data.questionKey === lastAutoKey) return;

    clearPendingSubmit();
    busy = true;
    updateBarUI();
    setStatus('Thinking...', 'working');

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'ASK_AI',
        payload: data.payload
      });

      if (!res || !res.ok) {
        throw new Error(res?.error || 'No response from background');
      }

      if (isFinalDialogVisible()) {
        setStatus('Paused: final dialog open', 'info');
        return;
      }

      lastAutoKey = data.questionKey;
      applyAnswers(data.choiceButtons, res.answers, data.payload.isMultiple);

      const cacheTag = res.cached ? ' (cached)' : '';
      setStatus(`Selected #${res.answers.join(', #')}${cacheTag}`, 'success');

      if (cachedSettings.autoSubmit || cachedSettings.autoRun) {
        scheduleSubmit(res.answers);
      }
    } catch (err) {
      setStatus(err?.message || String(err), 'error');
      if (cachedSettings.autoRun) {
        await chrome.storage.local.set({ autoRun: false });
      }
    } finally {
      busy = false;
      updateBarUI();
    }
  }

  /**
   * Debounce MutationObserver callbacks to avoid redundant solves during partial APEX updates.
   */
  function scheduleAutoSolve() {
    if (mutationTimer !== null) {
      clearTimeout(mutationTimer);
    }
    mutationTimer = setTimeout(() => {
      mutationTimer = null;
      if (cachedSettings.autoRun) {
        solveCurrent();
      }
    }, MUTATION_DEBOUNCE_MS);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      cachedSettings[key] = newValue;
    }
    if (changes.autoRun?.newValue === false) {
      clearPendingSubmit();
    }
    updateBarUI();
    if (changes.autoRun?.newValue === true) {
      solveCurrent();
    }
  });

  const observer = new MutationObserver(() => {
    if (isFinalDialogVisible()) {
      clearPendingSubmit();
      return;
    }
    if (cachedSettings.autoRun) {
      scheduleAutoSolve();
    }
  });

  const qRegion = document.getElementById('question-Text');
  const cRegion = document.getElementById('collapse-Choices-reg');
  const finalDialog = document.getElementById(FINAL_POPUP_ID)?.closest('.ui-dialog') ||
    document.getElementById(FINAL_POPUP_ID);

  if (qRegion) observer.observe(qRegion, { childList: true, subtree: true, characterData: true });
  if (cRegion) observer.observe(cRegion, { childList: true, subtree: true, characterData: true });
  if (finalDialog) {
    observer.observe(finalDialog, {
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'aria-hidden']
    });
  }

  chrome.storage.local.get(DEFAULT_SETTINGS).then((settings) => {
    cachedSettings = settings;
    updateBarUI();
    if (cachedSettings.autoRun) {
      solveCurrent();
    }
  });
})();
