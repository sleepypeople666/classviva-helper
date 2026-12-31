import {
  PROVIDER_PRESETS,
  isConfigReady,
  loadConfig,
  runWithConcurrency,
  saveConfig,
  solveQuestionWithAI,
  testApiConnection
} from '../lib/ai-client.js';
import {
  buildBatchClipboardPrompt,
  buildSingleQuestionPrompt,
  computeQuestionsFingerprint,
  parseBatchResponse
} from '../lib/prompt-utils.js';
import {
  checkForExtensionUpdate,
  dismissUpdateVersion
} from '../lib/update-checker.js';
import { sanitizeWebWorkAnswer } from '../lib/webwork-sanitizer.js';

const state = {
  tabId: null,
  pageTitle: '',
  url: '',
  fingerprint: '',
  questions: [],
  results: new Map(),
  config: null,
  batchAbortController: null,
  autoScanTimer: null,
  pendingFinalSubmit: {
    active: false,
    tabId: null,
    questionsDone: 0,
    expiresAt: 0
  },
  queue: {
    active: false,
    busy: false,
    pendingWake: false,
    tabId: null,
    sections: [],
    selectedSectionId: '',
    items: [],
    currentIndex: 0,
    phase: 'IDLE',
    currentAttemptId: '',
    solvedPages: [],
    solvedQuestionsInQuiz: 0,
    enteredViewCmid: '',
    phaseStuckCount: 0,
    lastCompletedCmid: '',
    lastCompletedSectionId: '',
    lastCompletedSectionTitle: '',
    visitedCmids: [],
    crossChapter: true,
    delaySeconds: 5,
    stopOnZero: true,
    stopOnLow: false,
    userEditedSelection: false
  }
};

const els = {
  pageMeta: document.getElementById('page-meta'),
  tabCountBadge: document.getElementById('tab-count-badge'),
  updateBanner: document.getElementById('update-banner'),
  updateBannerTitle: document.getElementById('update-banner-title'),
  updateDownloadLink: document.getElementById('update-download-link'),
  btnDismissUpdate: document.getElementById('btn-dismiss-update'),
  btnCheckUpdateManual: document.getElementById('btn-check-update-manual'),
  queueBanner: document.getElementById('queue-banner'),
  queueBannerTitle: document.getElementById('queue-banner-title'),
  queueBannerSub: document.getElementById('queue-banner-sub'),
  btnStopQueueBanner: document.getElementById('btn-stop-queue-banner'),
  statusBanner: document.getElementById('status-banner'),
  errorBanner: document.getElementById('error-banner'),
  apiRecommendCard: document.getElementById('api-recommend-card'),
  btnRecGuide: document.getElementById('btn-rec-guide'),
  btnRecSettings: document.getElementById('btn-rec-settings'),
  chapterQueuePanel: document.getElementById('chapter-queue-panel'),
  queueCountTag: document.getElementById('queue-count-tag'),
  btnScanQueue: document.getElementById('btn-scan-queue'),
  queueSectionSelect: document.getElementById('queue-section-select'),
  queueCrossChapter: document.getElementById('queue-cross-chapter'),
  queueDelaySec: document.getElementById('queue-delay-sec'),
  queueStopZero: document.getElementById('queue-stop-zero'),
  queueStopLow: document.getElementById('queue-stop-low'),
  btnQueueToggleAll: document.getElementById('btn-queue-toggle-all'),
  queueList: document.getElementById('queue-list'),
  btnStartQueue: document.getElementById('btn-start-queue'),
  btnStopQueue: document.getElementById('btn-stop-queue'),
  emptyState: document.getElementById('empty-state'),
  questionList: document.getElementById('question-list'),
  providerPill: document.getElementById('provider-pill'),
  optSkipFilled: document.getElementById('opt-skip-filled'),
  optAutoSubmit: document.getElementById('opt-auto-submit'),
  btnScanHeader: document.getElementById('btn-scan-header'),
  btnScanEmpty: document.getElementById('btn-scan-empty'),
  btnSolveAll: document.getElementById('btn-solve-all'),
  btnQuickChapterRun: document.getElementById('btn-quick-chapter-run'),
  btnStopSolve: document.getElementById('btn-stop-solve'),
  btnRetryFailed: document.getElementById('btn-retry-failed'),
  btnFillAll: document.getElementById('btn-fill-all'),
  btnPreviewAll: document.getElementById('btn-preview-all'),
  btnQuickCopy: document.getElementById('btn-quick-copy'),
  btnQuickClipboardFill: document.getElementById('btn-quick-clipboard-fill'),
  progressWrap: document.getElementById('progress-wrap'),
  progressLabel: document.getElementById('progress-label'),
  progressCount: document.getElementById('progress-count'),
  solveProgress: document.getElementById('solve-progress'),
  // Manual mode
  btnCopyAllPrompt: document.getElementById('btn-copy-all-prompt'),
  btnCopyUnfilledPrompt: document.getElementById('btn-copy-unfilled-prompt'),
  manualPasteForm: document.getElementById('manual-paste-form'),
  batchJsonInput: document.getElementById('batch-json-input'),
  btnClipboardFillManual: document.getElementById('btn-clipboard-fill-manual'),
  btnParseOnly: document.getElementById('btn-parse-only'),
  // Settings
  settingsForm: document.getElementById('settings-form'),
  btnJumpGuide: document.getElementById('btn-jump-guide'),
  cfgPreset: document.getElementById('cfg-preset'),
  presetGuide: document.getElementById('preset-guide'),
  presetTipText: document.getElementById('preset-tip-text'),
  presetSignupLink: document.getElementById('preset-signup-link'),
  cfgBaseUrl: document.getElementById('cfg-base-url'),
  cfgApiKey: document.getElementById('cfg-api-key'),
  btnToggleKey: document.getElementById('btn-toggle-key'),
  cfgModel: document.getElementById('cfg-model'),
  cfgVisionModel: document.getElementById('cfg-vision-model'),
  cfgConcurrency: document.getElementById('cfg-concurrency'),
  cfgVision: document.getElementById('cfg-vision'),
  cfgAutofill: document.getElementById('cfg-autofill'),
  cfgAutoScan: document.getElementById('cfg-autoscan'),
  cfgFinalSubmit: document.getElementById('cfg-final-submit'),
  cfgExplain: document.getElementById('cfg-explain'),
  btnTestApi: document.getElementById('btn-test-api')
};

const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));

function showStatus(msg) {
  els.errorBanner.hidden = true;
  els.statusBanner.textContent = msg;
  els.statusBanner.hidden = false;
}

function showError(msg) {
  els.statusBanner.hidden = true;
  els.errorBanner.textContent = msg;
  els.errorBanner.hidden = false;
}

function clearBanners() {
  els.statusBanner.hidden = true;
  els.errorBanner.hidden = true;
}

async function writeClipboardText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('写入剪贴板失败');
    return true;
  }
}

function activateTab(targetTab) {
  for (const tab of tabs) {
    const selected = tab === targetTab;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  const targetPanelId = targetTab.getAttribute('aria-controls');
  for (const panel of panels) {
    panel.hidden = panel.id !== targetPanelId;
  }
}

function setupTabs() {
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = tabs[(idx + 1) % tabs.length];
        activateTab(next);
        next.focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        activateTab(prev);
        prev.focus();
      }
    });
  });
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    throw new Error('未找到当前活动标签页。');
  }
  if (!tab.url || (!tab.url.startsWith('http://') && !tab.url.startsWith('https://'))) {
    throw new Error('当前页面不是普通网页（http/https），请切换到 ClassViva 作业页面后再试。');
  }
  return tab;
}

async function sendToTabWithAutoInject(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ['content/content.css']
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['lib/mathml-to-latex.js', 'content/content.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

function ensureResultRecord(question) {
  if (!state.results.has(question.id)) {
    const initialAnswers = {};
    for (const inp of question.inputs) {
      initialAnswers[inp.slotKey] = inp.currentValue || '';
    }
    const allFilledOnPage =
      question.inputs.length > 0 && question.inputs.every((inp) => Boolean(inp.currentValue?.trim()));
    state.results.set(question.id, {
      answers: initialAnswers,
      explanation: '',
      status: allFilledOnPage ? 'filled' : 'idle',
      error: ''
    });
  }
  return state.results.get(question.id);
}

function isQuestionAlreadyFilledOnPage(question) {
  return question.inputs.length > 0 && question.inputs.every((inp) => Boolean(inp.currentValue?.trim()));
}

function statusLabelOf(status) {
  switch (status) {
    case 'solving':
      return '求解中...';
    case 'solved':
      return '已生成';
    case 'filled':
      return '已填入';
    case 'error':
      return '失败';
    default:
      return '待求解';
  }
}

function updateProviderPill() {
  const cfg = state.config;
  if (!cfg) return;
  const ready = isConfigReady(cfg);
  if (els.apiRecommendCard) {
    els.apiRecommendCard.hidden = ready;
  }
  if (ready) {
    els.providerPill.textContent = `${cfg.model} · ${cfg.concurrency || 2}并发`;
    els.providerPill.dataset.ready = 'true';
  } else {
    els.providerPill.textContent = '未导入 Key（强烈建议配置）';
    els.providerPill.dataset.ready = 'false';
  }
}

function updateSolveButtonLabel() {
  const autoSubmit = Boolean(els.optAutoSubmit?.checked);
  els.btnSolveAll.textContent = autoSubmit ? '一键解完本页并提交' : '一键解完本页';
}

function updateRetryButton() {
  const failedCount = state.questions.filter((q) => state.results.get(q.id)?.status === 'error').length;
  if (failedCount > 0 && !state.batchAbortController && !state.queue.active) {
    els.btnRetryFailed.textContent = `重试失败题 (${failedCount})`;
    els.btnRetryFailed.hidden = false;
  } else {
    els.btnRetryFailed.hidden = true;
  }
}

function updatePresetGuide(presetKey) {
  const preset = PROVIDER_PRESETS[presetKey];
  if (!preset) {
    els.presetGuide.hidden = true;
    return;
  }
  els.presetGuide.hidden = false;
  els.presetTipText.textContent = preset.tip || '';
  if (preset.signupUrl) {
    els.presetSignupLink.href = preset.signupUrl;
    els.presetSignupLink.hidden = false;
  } else {
    els.presetSignupLink.hidden = true;
  }
}

function slotPlaceholderOf(inp) {
  if (inp.kind === 'radio') return `单选字母（可选: ${(inp.options || []).join('/')}）`;
  if (inp.kind === 'checkbox') return `多选字母逗号分隔（如 A,C）`;
  if (inp.kind === 'select') return '下拉菜单项文本';
  if (inp.kind === 'equation') return '完整方程（保留等号，如 y = ...）';
  return '等待求解或手动输入...';
}

function renderQuestions() {
  els.tabCountBadge.textContent = String(state.questions.length);
  els.questionList.textContent = '';
  updateRetryButton();

  if (state.questions.length === 0) {
    els.emptyState.hidden = false;
    return;
  }
  els.emptyState.hidden = true;

  const frag = document.createDocumentFragment();

  for (const q of state.questions) {
    const rec = ensureResultRecord(q);

    const li = document.createElement('li');
    li.className = 'q-card';
    li.dataset.qid = q.id;

    const head = document.createElement('div');
    head.className = 'q-head';

    const headLeft = document.createElement('div');
    headLeft.className = 'q-head-left';

    const title = document.createElement('h3');
    title.className = 'q-title';
    title.textContent = q.title;

    const slotBadge = document.createElement('span');
    slotBadge.className = 'q-tag';
    slotBadge.textContent = `${q.inputs.length} 项`;

    headLeft.append(title, slotBadge);

    const hasChoice = q.inputs.some((i) => i.kind === 'radio' || i.kind === 'checkbox');
    if (hasChoice) {
      const choiceBadge = document.createElement('span');
      choiceBadge.className = 'q-tag q-tag-choice';
      choiceBadge.textContent = q.inputs.some((i) => i.kind === 'checkbox') ? '多选题' : '单选题';
      headLeft.appendChild(choiceBadge);
    }

    const imgCount = q.images?.length || q.imageCount || 0;
    if (imgCount > 0) {
      const imgBadge = document.createElement('span');
      imgBadge.className = 'q-tag q-tag-img';
      imgBadge.textContent = `含 ${imgCount} 图`;
      headLeft.appendChild(imgBadge);
    }

    const stateBadge = document.createElement('span');
    stateBadge.className = 'q-tag';
    stateBadge.dataset.state = rec.status;
    stateBadge.textContent = statusLabelOf(rec.status);
    headLeft.appendChild(stateBadge);

    const locateBtn = document.createElement('button');
    locateBtn.type = 'button';
    locateBtn.className = 'btn btn-secondary btn-sm';
    locateBtn.textContent = '定位';
    locateBtn.addEventListener('click', async () => {
      if (!state.tabId) return;
      try {
        await sendToTabWithAutoInject(state.tabId, {
          type: 'CVH_SCROLL_TO_QUESTION',
          questionId: q.id
        });
      } catch (err) {
        showError(err instanceof Error ? err.message : String(err));
      }
    });

    head.append(headLeft, locateBtn);
    li.appendChild(head);

    const details = document.createElement('details');
    details.className = 'q-details';
    const summary = document.createElement('summary');
    summary.textContent =
      q.images?.length > 0 ? `查看提取的题面、LaTeX 与 ${q.images.length} 张抓取图片` : '查看提取的题面与 LaTeX 公式';
    const pre = document.createElement('pre');
    pre.className = 'q-source-text';
    pre.textContent = q.text;
    details.append(summary, pre);

    if (q.images?.length > 0) {
      const thumbs = document.createElement('div');
      thumbs.className = 'q-thumbs';
      for (const imgData of q.images) {
        const imgEl = document.createElement('img');
        imgEl.className = 'q-thumb-img';
        imgEl.src = imgData.dataUrl;
        imgEl.alt = imgData.label || '题目图片';
        thumbs.appendChild(imgEl);
      }
      details.appendChild(thumbs);
    }

    li.appendChild(details);

    const slotsWrap = document.createElement('div');
    slotsWrap.className = 'q-slots';
    for (const inp of q.inputs) {
      const row = document.createElement('div');
      row.className = 'slot-row';

      const inputId = `ans-${q.id}-${inp.slotKey}`;
      const label = document.createElement('label');
      label.className = 'slot-label';
      label.setAttribute('for', inputId);
      label.textContent = inp.slotKey;

      const inputEl = document.createElement('input');
      inputEl.type = 'text';
      inputEl.id = inputId;
      inputEl.className = 'slot-input';
      inputEl.autocomplete = 'off';
      inputEl.autocapitalize = 'none';
      inputEl.spellcheck = false;
      inputEl.value = rec.answers[inp.slotKey] || '';
      inputEl.placeholder = slotPlaceholderOf(inp);
      inputEl.addEventListener('input', () => {
        rec.answers[inp.slotKey] = inputEl.value;
      });
      inputEl.addEventListener('blur', () => {
        const cleaned = sanitizeWebWorkAnswer(inputEl.value, inp.kind || 'text', inp.expectedVar || 'y');
        if (cleaned !== inputEl.value) {
          inputEl.value = cleaned;
          rec.answers[inp.slotKey] = cleaned;
        }
      });

      row.append(label, inputEl);
      slotsWrap.appendChild(row);
    }
    li.appendChild(slotsWrap);

    if (rec.explanation) {
      const exp = document.createElement('p');
      exp.className = 'q-explanation';
      exp.textContent = rec.explanation;
      li.appendChild(exp);
    }

    if (rec.error) {
      const errP = document.createElement('p');
      errP.className = 'q-error';
      errP.textContent = rec.error;
      li.appendChild(errP);
    }

    const actions = document.createElement('div');
    actions.className = 'q-actions';

    const solveBtn = document.createElement('button');
    solveBtn.type = 'button';
    solveBtn.className = 'btn btn-primary btn-sm';
    solveBtn.textContent = rec.status === 'solving' ? '求解中...' : 'AI 求解';
    solveBtn.disabled = rec.status === 'solving';
    solveBtn.addEventListener('click', () => handleSolveOne(q, undefined, false));

    const fillBtn = document.createElement('button');
    fillBtn.type = 'button';
    fillBtn.className = 'btn btn-success btn-sm';
    fillBtn.textContent = '填入此题';
    fillBtn.addEventListener('click', () => handleFillQuestions([q], true));

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-sm';
    copyBtn.textContent = '复制题目';
    copyBtn.addEventListener('click', async () => {
      try {
        await writeClipboardText(buildSingleQuestionPrompt(q, false));
        showStatus(`已复制 ${q.title} 的提示词（含 LaTeX 公式）。`);
      } catch {
        showError('复制到剪贴板失败。');
      }
    });

    actions.append(solveBtn, fillBtn, copyBtn);
    li.appendChild(actions);

    frag.appendChild(li);
  }

  els.questionList.appendChild(frag);
}

async function scanCurrentTab(silent = false, includeImages = true, explicitTabId = null) {
  if (!silent) clearBanners();
  try {
    const tab = explicitTabId ? await chrome.tabs.get(explicitTabId) : await getActiveTab();
    state.tabId = tab.id;
    const resp = await sendToTabWithAutoInject(tab.id, {
      type: 'CVH_SCAN_QUESTIONS',
      includeImages: Boolean(includeImages && state.config?.enableVision !== false)
    });
    if (!resp?.ok) {
      throw new Error(resp?.error || '扫描页面失败。');
    }

    state.pageTitle = resp.data.pageTitle;
    state.url = resp.data.url;
    const nextQuestions = resp.data.questions || [];
    const nextFingerprint = computeQuestionsFingerprint(nextQuestions);
    const prevFingerprint = state.fingerprint;
    const prevResults = new Map(state.results);

    state.questions = nextQuestions;
    state.fingerprint = nextFingerprint;
    state.results.clear();

    for (const q of state.questions) {
      if (prevFingerprint && prevFingerprint === nextFingerprint && prevResults.has(q.id)) {
        state.results.set(q.id, prevResults.get(q.id));
      } else {
        ensureResultRecord(q);
      }
    }

    els.pageMeta.textContent = `${state.pageTitle}（${state.questions.length} 题 · #${nextFingerprint.slice(0, 6)}）`;
    renderQuestions();

    if (!silent) {
      if (state.questions.length > 0) {
        const totalSlots = state.questions.reduce((acc, q) => acc + q.inputs.length, 0);
        const totalImgs = state.questions.reduce((acc, q) => acc + (q.images?.length || 0), 0);
        const imgNote = totalImgs > 0 ? `，抓取图片 ${totalImgs} 张` : '';
        showStatus(
          `已实时扫描到 ${state.questions.length} 道题（共 ${totalSlots} 项${imgNote}，指纹 #${nextFingerprint.slice(0, 6)}）。`
        );
      } else {
        showStatus('当前页面未发现可作答的填空或选择题。');
      }
    } else if (
      !state.pendingFinalSubmit.active &&
      !state.queue.active &&
      prevFingerprint &&
      prevFingerprint !== nextFingerprint &&
      state.questions.length > 0
    ) {
      showStatus(`检测到网页题目已更新（新指纹 #${nextFingerprint.slice(0, 6)}），已同步最新题面。`);
    }
    return { ok: true, count: state.questions.length, url: state.url };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    state.questions = [];
    state.results.clear();
    renderQuestions();
    if (!silent) {
      showError(errMsg);
    }
    return { ok: false, count: 0, url: '', error: errMsg };
  }
}

async function handleFillQuestions(targetQuestions, scrollToFirst = false, silent = false) {
  if (!silent) clearBanners();
  if (!state.tabId) {
    const errMsg = '请先扫描当前题目页面。';
    if (!silent) showError(errMsg);
    return { ok: false, filledInputs: 0, expectedInputs: 0, filledQuestions: 0, unmatchedSlots: [], error: errMsg };
  }

  const items = [];
  for (const q of targetQuestions) {
    const rec = ensureResultRecord(q);
    const cleanedAnswers = {};
    for (const inp of q.inputs) {
      const k = inp.slotKey;
      const cleaned = sanitizeWebWorkAnswer(rec.answers[k], inp.kind || 'text', inp.expectedVar || 'y');
      if (cleaned) {
        cleanedAnswers[k] = cleaned;
        rec.answers[k] = cleaned;
      }
    }
    if (Object.keys(cleanedAnswers).length > 0) {
      items.push({ questionId: q.id, answers: cleanedAnswers });
    }
  }

  if (items.length === 0) {
    const errMsg = '没有可填入的答案，请先求解或输入答案。';
    if (!silent) showError(errMsg);
    return { ok: false, filledInputs: 0, expectedInputs: 0, filledQuestions: 0, unmatchedSlots: [], error: errMsg };
  }

  try {
    const resp = await sendToTabWithAutoInject(state.tabId, {
      type: 'CVH_FILL_ANSWERS',
      items,
      options: { scrollToFirst }
    });
    if (!resp?.ok) {
      throw new Error(resp?.error || '填入失败。');
    }

    const unmatchedSlots = resp.data.unmatchedSlots || [];
    const unmatchedQids = new Set(unmatchedSlots.map((s) => String(s).split('::')[0]));
    for (const item of items) {
      const rec = state.results.get(item.questionId);
      if (rec && !unmatchedQids.has(item.questionId)) {
        rec.status = 'filled';
      }
    }
    renderQuestions();
    if (!silent) {
      if (unmatchedSlots.length > 0) {
        showError(
          `已填入 ${resp.data.filledInputs} 项，但有 ${unmatchedSlots.length} 项未能匹配网页控件（${unmatchedSlots.join(', ')}），请检查下拉框选项名称！`
        );
      } else {
        showStatus(`已自动填好 ${resp.data.filledQuestions} 题（共 ${resp.data.filledInputs} 项），请核对后手动保存。`);
      }
    }
    return {
      ok: true,
      filledInputs: resp.data.filledInputs || 0,
      expectedInputs: resp.data.expectedInputs || 0,
      filledQuestions: resp.data.filledQuestions || 0,
      unmatchedSlots
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (!silent) showError(errMsg);
    return { ok: false, filledInputs: 0, expectedInputs: 0, filledQuestions: 0, unmatchedSlots: [], error: errMsg };
  }
}

async function handlePreviewAll() {
  clearBanners();
  if (!state.tabId || state.questions.length === 0) {
    showError('请先扫描当前题目页面。');
    return;
  }
  try {
    const resp = await sendToTabWithAutoInject(state.tabId, {
      type: 'CVH_TRIGGER_ALL_PREVIEWS',
      questionIds: state.questions.map((q) => q.id)
    });
    if (!resp?.ok) throw new Error(resp?.error || '触发预览失败。');
    showStatus('已触发网页“预览输入”，可在网页核对渲染公式。');
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function handleSolveOne(question, signal, silentFill = false) {
  const cfg = state.config || (await loadConfig());
  if (!isConfigReady(cfg)) {
    activateTab(tabs[3]);
    showError('尚未配置 AI 接口！请参考下方教程花 1 分钟领一个国内免费 Key（如智谱）或切换免 API 模式。');
    return false;
  }

  const rec = ensureResultRecord(question);
  rec.status = 'solving';
  rec.error = '';
  renderQuestions();

  try {
    const solved = await solveQuestionWithAI(question, cfg, signal);
    rec.answers = { ...rec.answers, ...solved.answers };
    rec.explanation = solved.explanation || '';
    rec.status = 'solved';
    renderQuestions();

    if (cfg.autoFillAfterSolve && state.tabId) {
      const fillRes = await handleFillQuestions([question], false, silentFill);
      const expectedCount = question.inputs?.length || 1;
      if (!fillRes.ok || fillRes.filledInputs === 0 || (fillRes.unmatchedSlots?.length || 0) > 0) {
        rec.status = 'error';
        rec.error =
          fillRes.error ||
          (fillRes.unmatchedSlots?.length
            ? `有 ${fillRes.unmatchedSlots.length} 项答案未匹配到网页控件（如下拉项文字不一致）：${fillRes.unmatchedSlots.join(', ')}`
            : `仅填入 ${fillRes.filledInputs}/${expectedCount} 项，请检查。`);
        renderQuestions();
        return false;
      }
    }
    return true;
  } catch (err) {
    if (err?.name === 'AbortError') {
      rec.status = 'idle';
      rec.error = '已取消求解。';
      renderQuestions();
      return false;
    }
    rec.status = 'error';
    rec.error = err instanceof Error ? err.message : String(err);
    renderQuestions();
    return false;
  }
}

async function runBatchSolve(targets, { silentSummary = false } = {}) {
  if (!silentSummary) clearBanners();
  if (targets.length === 0) {
    if (!silentSummary) {
      showStatus('没有待求解的题目；若要重做已有内容的题，请取消勾选“仅解空白未填题”。');
    }
    return { total: 0, okCount: 0, failCount: 0, aborted: false };
  }

  const cfg = await loadConfig();
  state.config = cfg;
  updateProviderPill();

  if (!isConfigReady(cfg)) {
    activateTab(tabs[3]);
    showError('强烈建议先导入国内 API Key（智谱 0 元免费或 DeepSeek，看下方教程 1 分钟搞定），即可一键解完并自动交卷！');
    return { total: targets.length, okCount: 0, failCount: targets.length, aborted: true };
  }

  const controller = new AbortController();
  state.batchAbortController = controller;

  const concurrency = Math.max(1, Math.min(5, Number(cfg.concurrency) || 2));
  els.btnSolveAll.disabled = true;
  els.btnStopSolve.hidden = false;
  els.btnRetryFailed.hidden = true;
  els.progressWrap.hidden = false;
  els.solveProgress.max = targets.length;
  els.solveProgress.value = 0;
  els.progressLabel.textContent = `${concurrency} 并发求解中...`;
  els.progressCount.textContent = `0 / ${targets.length}`;

  let doneCount = 0;
  let okCount = 0;

  try {
    await runWithConcurrency(
      targets,
      concurrency,
      async (q) => {
        if (controller.signal.aborted) return;
        const ok = await handleSolveOne(q, controller.signal, true);
        doneCount++;
        if (ok) okCount++;
        els.solveProgress.value = doneCount;
        els.progressCount.textContent = `${doneCount} / ${targets.length}`;
      },
      controller.signal
    );

    const failCount = targets.length - okCount;
    const aborted = controller.signal.aborted;

    if (!silentSummary) {
      if (aborted) {
        showStatus(`已停止：完成 ${okCount} / ${targets.length} 题。`);
      } else if (failCount > 0) {
        showStatus(`完成 ${okCount} / ${targets.length} 题，${failCount} 题失败（可点「重试失败题」单独重跑）。`);
      } else {
        showStatus(`全部 ${okCount} 题已自动求解并填好！请核对后点击网页「保存答题」。`);
      }
    }

    return { total: targets.length, okCount, failCount, aborted };
  } finally {
    state.batchAbortController = null;
    els.btnSolveAll.disabled = Boolean(state.queue.active);
    els.btnStopSolve.hidden = true;
    els.progressWrap.hidden = true;
    updateRetryButton();
  }
}

function delayMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function disarmPendingSubmit() {
  state.pendingFinalSubmit = {
    active: false,
    tabId: null,
    questionsDone: 0,
    expiresAt: 0
  };
}

async function submitSummaryPageNow(tabId, questionsDone = 0) {
  showStatus('正在自动点击「全部提交并结束」并确认弹窗...');
  try {
    const resp = await sendToTabWithAutoInject(tabId, {
      type: 'CVH_FINAL_SUBMIT_SUMMARY'
    });
    if (!resp?.ok) {
      throw new Error(resp?.error || '触发「全部提交并结束」失败。');
    }
    const { action, message } = resp.data || {};
    if (action === 'final_submitted') {
      const donePrefix = questionsDone > 0 ? `本页 ${questionsDone} 题已全部填好并` : '已';
      showStatus(`${donePrefix}自动点击「全部提交并结束」完成交卷！请查看结果后手动选择下一套作业。`);
      return true;
    }
    showStatus(message || '未找到「全部提交并结束」按钮，请手动核对后提交。');
    return false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/message port closed|Receiving end does not exist/i.test(msg)) {
      const donePrefix = questionsDone > 0 ? `本页 ${questionsDone} 题已全部填好并` : '已';
      showStatus(`${donePrefix}自动提交完成！请查看判题结果后手动选择下一套作业。`);
      return true;
    }
    showError(`自动点击「全部提交并结束」失败：${msg}，请手动点击网页按钮提交。`);
    return false;
  }
}

async function triggerAutoSubmitAfterSolve(questionsDone) {
  if (!state.tabId) return;
  clearTimeout(state.autoScanTimer);
  showStatus(`全部 ${questionsDone} 题已填好并通过校验，正在自动点击「保存答题」...`);

  // Arm one-shot summary handler BEFORE clicking so fast redirects never miss it
  state.pendingFinalSubmit = {
    active: true,
    tabId: state.tabId,
    questionsDone,
    expiresAt: Date.now() + 30000
  };

  try {
    const resp = await sendToTabWithAutoInject(state.tabId, {
      type: 'CVH_SUBMIT_ATTEMPT_PAGE'
    });
    if (!resp?.ok) {
      disarmPendingSubmit();
      showError(`题目已填好，但点击「保存答题」失败：${resp?.error || '未知错误'}，请手动点击网页保存/提交。`);
      return;
    }

    const { action, label, message } = resp.data || {};
    if (action === 'clicked_save_attempt') {
      showStatus(
        `全部 ${questionsDone} 题已填好，已自动点击「${label || '保存答题'}」，进入概要页后将自动点击「全部提交并结束」...`
      );
      return;
    }

    disarmPendingSubmit();
    if (action === 'aborted_empty') {
      showError(message || '安全拦截：未检测到已填答案，已取消自动提交！');
    } else {
      showStatus(message || `全部 ${questionsDone} 题已填好，请手动点击网页保存/提交。`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/message port closed|Receiving end does not exist/i.test(msg)) {
      // Page already started navigating from attempt.php -> summary.php; keep one-shot armed
      showStatus(`全部 ${questionsDone} 题已填好，正在前往概要页自动点击「全部提交并结束」...`);
      return;
    }
    disarmPendingSubmit();
    showError(`题目已填好，但自动保存时出错：${msg}，请手动提交。`);
  }
}

async function handleSolveAll() {
  clearBanners();
  disarmPendingSubmit();

  const shouldAutoSubmit = Boolean(els.optAutoSubmit?.checked);

  // If user is already standing on summary.php and clicks the button, finish final submit directly
  try {
    const tab = await getActiveTab();
    state.tabId = tab.id;
    if ((tab.url || '').includes('/mod/quiz/summary.php')) {
      if (shouldAutoSubmit) {
        await submitSummaryPageNow(tab.id, 0);
      } else {
        showStatus('当前是尝试概要页；如需自动交卷，请勾选「解完自动提交」后再点此按钮。');
      }
      return;
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return;
  }

  const scanRes = await scanCurrentTab(false, true);
  if (!scanRes.ok || scanRes.count === 0) {
    return;
  }

  const skipFilled = els.optSkipFilled.checked;
  const targets = state.questions.filter((q) => {
    if (!skipFilled) return true;
    const rec = ensureResultRecord(q);
    return rec.status !== 'filled' && !isQuestionAlreadyFilledOnPage(q);
  });

  if (targets.length === 0) {
    showStatus('当前页所有题目都已有答案，未重新求解也未自动提交；若要重做请取消勾选「仅解空白未填题」。');
    return;
  }

  const res = await runBatchSolve(targets, { silentSummary: shouldAutoSubmit });

  if (!shouldAutoSubmit) {
    return;
  }

  if (res.aborted) {
    showStatus(`已停止：完成 ${res.okCount} / ${targets.length} 题（未自动提交）。`);
    return;
  }

  if (res.failCount > 0 || res.okCount === 0) {
    showError(
      `本页完成 ${res.okCount} / ${targets.length} 题，有 ${res.failCount} 题失败或未匹配控件，已自动拦截交卷防止漏填！点「重试失败题」修好后再提交。`
    );
    return;
  }

  await triggerAutoSubmitAfterSolve(res.okCount);
}

async function handleRetryFailed() {
  disarmPendingSubmit();
  const failed = state.questions.filter((q) => state.results.get(q.id)?.status === 'error');
  const res = await runBatchSolve(failed);
  if (
    els.optAutoSubmit?.checked &&
    !res.aborted &&
    res.failCount === 0 &&
    res.okCount > 0 &&
    state.questions.every((q) => state.results.get(q.id)?.status === 'filled')
  ) {
    await triggerAutoSubmitAfterSolve(state.questions.length);
  }
}

/* ---------------- Strict Chapter Queue Mode (v2.3 FSM + 0% Circuit Breaker) ---------------- */

function parseMoodleUrlInfo(urlStr) {
  try {
    const u = new URL(urlStr || '');
    return {
      pathname: u.pathname,
      attemptId: u.searchParams.get('attempt') || '',
      cmid: u.pathname.includes('/mod/quiz/view.php')
        ? u.searchParams.get('id') || ''
        : u.searchParams.get('cmid') || '',
      page: u.searchParams.get('page') || '0'
    };
  } catch {
    return { pathname: '', attemptId: '', cmid: '', page: '0' };
  }
}

function queueStatusText(status) {
  switch (status) {
    case 'running':
      return '进行中';
    case 'done':
      return '已完成';
    case 'tripped':
      return '熔断暂停';
    case 'error':
      return '报错暂停';
    case 'skipped':
      return '已跳过';
    default:
      return '待做';
  }
}

function queuePhaseText(phase) {
  switch (phase) {
    case 'NAVIGATE_TO_QUIZ':
      return '正在打开目标作业...';
    case 'ENTER_ATTEMPT':
      return '正在进入作答页面...';
    case 'WAIT_AND_SOLVE':
      return '等待题目渲染并深度求解...';
    case 'SAVE_ATTEMPT':
    case 'AFTER_SAVE_ATTEMPT':
      return '全满校验通过，正在保存作答...';
    case 'SUBMIT_SUMMARY':
      return '正在概要页确认「全部提交并结束」...';
    case 'CHECK_REVIEW':
      return '正在读取判题得分并校验熔断...';
    case 'FINISH_REVIEW':
      return '正在点击「结束回顾」返回作业封面页...';
    case 'ADVANCE_AFTER_REVIEW':
      return '已结束回顾，正在定位下一套 / 下一章作业...';
    default:
      return '等待中';
  }
}

async function persistChapterQueueSession() {
  try {
    await chrome.storage.session.set({
      cvhChapterQueue: {
        active: state.queue.active,
        tabId: state.queue.tabId,
        currentIndex: state.queue.currentIndex,
        phase: state.queue.phase,
        currentAttemptId: state.queue.currentAttemptId,
        solvedQuestionsInQuiz: state.queue.solvedQuestionsInQuiz
      }
    });
  } catch {
    // ignore
  }
}

function updateQueueUI() {
  const q = state.queue;
  const selectedItems = q.items.filter((it) => it.selected);
  const doneCount = selectedItems.filter((it) => it.status === 'done').length;

  if (q.items.length === 0) {
    els.queueCountTag.textContent = '未读取';
  } else {
    els.queueCountTag.textContent = q.active
      ? `执行中 ${doneCount}/${selectedItems.length}`
      : `已选 ${selectedItems.length}/${q.items.length} 套`;
  }

  els.btnStartQueue.disabled = q.active || selectedItems.length === 0;
  els.btnStopQueue.hidden = !q.active;
  els.btnScanQueue.disabled = q.active;
  els.queueSectionSelect.disabled = q.active;
  els.queueCrossChapter.disabled = q.active;
  els.queueDelaySec.disabled = q.active;
  els.queueStopZero.disabled = q.active;
  els.queueStopLow.disabled = q.active;
  els.btnQueueToggleAll.hidden = q.items.length === 0;
  els.btnQueueToggleAll.disabled = q.active;
  els.btnSolveAll.disabled = q.active || Boolean(state.batchAbortController);
  els.btnQuickChapterRun.disabled = q.active || Boolean(state.batchAbortController);

  if (q.active) {
    const curItem = q.items[q.currentIndex];
    els.queueBanner.hidden = false;
    els.queueBannerTitle.textContent = `顺着章节答题 (${doneCount}/${selectedItems.length}) · ${curItem ? curItem.title : '收尾中'}`;
    els.queueBannerSub.textContent = queuePhaseText(q.phase);
  } else {
    els.queueBanner.hidden = true;
  }

  renderQueueList();
}

function renderQueueList() {
  const q = state.queue;
  els.queueList.textContent = '';
  if (q.items.length === 0) return;

  const frag = document.createDocumentFragment();
  let lastSectionId = '';
  const showChapterHeaders = new Set(q.items.map((it) => it.sectionId)).size > 1;

  q.items.forEach((item, idx) => {
    if (showChapterHeaders && item.sectionId && item.sectionId !== lastSectionId) {
      lastSectionId = item.sectionId;
      const divider = document.createElement('li');
      divider.className = 'queue-chapter-divider';
      divider.textContent = `📁 ${item.sectionTitle || '章节'}`;
      frag.appendChild(divider);
    }

    const li = document.createElement('li');
    li.className = 'queue-item';
    li.dataset.status = item.status;

    const lbl = document.createElement('label');
    lbl.className = 'queue-item-label';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(item.selected);
    cb.disabled = q.active;
    cb.addEventListener('change', () => {
      item.selected = cb.checked;
      q.userEditedSelection = true;
      if (item.selected && (item.status === 'skipped' || item.status === 'error' || item.status === 'tripped')) {
        item.status = 'pending';
      }
      updateQueueUI();
    });

    const titleSpan = document.createElement('span');
    titleSpan.className = 'queue-item-title';
    titleSpan.textContent = `${idx + 1}. ${item.title}`;

    lbl.append(cb, titleSpan);

    const meta = document.createElement('div');
    meta.className = 'queue-item-meta';

    const tag = document.createElement('span');
    tag.className = 'q-tag';
    if (item.status === 'done') tag.dataset.state = 'filled';
    else if (item.status === 'running') tag.dataset.state = 'solving';
    else if (item.status === 'error' || item.status === 'tripped') tag.dataset.state = 'error';
    tag.textContent = queueStatusText(item.status);
    meta.appendChild(tag);

    if (item.scoreText) {
      const score = document.createElement('span');
      score.className = 'queue-score';
      score.textContent = item.scoreText;
      meta.appendChild(score);
    } else if (item.completedOnSite && item.status === 'pending') {
      const doneHint = document.createElement('span');
      doneHint.className = 'queue-score';
      doneHint.textContent = '站内已标完成';
      meta.appendChild(doneHint);
    }

    li.append(lbl, meta);
    frag.appendChild(li);
  });

  els.queueList.appendChild(frag);
}

function selectQueueSection(sectionId, currentCmid = '', isReviewPage = false) {
  const sections = state.queue.sections || [];
  const startSecIdx = Math.max(
    0,
    sections.findIndex((s) => s.id === sectionId)
  );
  const startSec = sections[startSecIdx];
  if (!startSec) {
    state.queue.selectedSectionId = '';
    state.queue.items = [];
    updateQueueUI();
    return;
  }

  state.queue.selectedSectionId = startSec.id;
  const crossChapter = Boolean(els.queueCrossChapter?.checked);
  const includedSections = crossChapter ? sections.slice(startSecIdx) : [startSec];

  const flat = [];
  for (const sec of includedSections) {
    for (const q of sec.quizzes) {
      flat.push({
        ...q,
        sectionId: sec.id,
        sectionTitle: sec.title
      });
    }
  }

  const curIdx = currentCmid ? flat.findIndex((q) => q.cmid === currentCmid) : -1;
  const anyUnfinished = flat.some((q) => !q.completed);

  state.queue.items = flat.map((q, idx) => {
    let defaultSelected = true;
    if (curIdx !== -1) {
      if (idx < curIdx) {
        defaultSelected = false;
      } else if (idx === curIdx) {
        // If user is ALREADY sitting on review.php of this quiz, don't redo it by default — proceed after finishing review!
        defaultSelected = !isReviewPage;
      } else {
        defaultSelected = anyUnfinished ? !q.completed : true;
      }
    } else if (anyUnfinished) {
      defaultSelected = !q.completed;
    }
    return {
      cmid: q.cmid,
      title: q.title,
      url: q.url,
      sectionId: q.sectionId,
      sectionTitle: q.sectionTitle,
      completedOnSite: Boolean(q.completed),
      selected: defaultSelected,
      status: idx === curIdx && isReviewPage ? 'done' : 'pending',
      scoreText: idx === curIdx && isReviewPage ? '当前已回顾' : ''
    };
  });
  state.queue.userEditedSelection = false;

  updateQueueUI();
}

async function handleScanChapterQueue(silent = false) {
  if (!silent) clearBanners();
  els.btnScanQueue.disabled = true;
  els.btnScanQueue.textContent = '正在读取全课章节...';
  try {
    const tab = await getActiveTab();
    state.tabId = tab.id;
    const resp = await sendToTabWithAutoInject(tab.id, {
      type: 'CVH_SCAN_CHAPTER_QUIZZES'
    });
    if (!resp?.ok) {
      throw new Error(resp?.error || '读取章节作业列表失败。');
    }

    const {
      sections = [],
      currentCmid = '',
      currentSectionId = '',
      isReviewPage = false
    } = resp.data || {};
    state.queue.sections = sections;

    els.queueSectionSelect.textContent = '';
    if (sections.length === 0) {
      els.queueSectionSelect.hidden = true;
      state.queue.items = [];
      updateQueueUI();
      if (!silent || !isReviewPage) {
        showError('当前页面未解析到章节测验清单，请先打开 ClassViva 课程章节页或任意一份测验后再点「顺着章节自动答题」。');
      }
      return { ok: false, isReviewPage, currentCmid, chosenCount: 0 };
    }

    for (const sec of sections) {
      const opt = document.createElement('option');
      opt.value = sec.id;
      opt.textContent = `从 ${sec.title} 起（${sec.quizzes.length} 套）`;
      els.queueSectionSelect.appendChild(opt);
    }
    els.queueSectionSelect.hidden = false;
    const targetSecId = currentSectionId || sections[0].id;
    els.queueSectionSelect.value = targetSecId;
    selectQueueSection(targetSecId, currentCmid, isReviewPage);

    const chosenCount = state.queue.items.filter((it) => it.selected).length;
    const chapterCount = new Set(state.queue.items.filter((it) => it.selected).map((it) => it.sectionId)).size;
    if (!silent) {
      if (isReviewPage && chosenCount === 0) {
        showStatus(
          `当前位于本章最后一套的回顾页；直接点「顺着章节自动答题」会自动点击「结束回顾」并尝试发现下一章继续做！`
        );
      } else {
        showStatus(
          `已读取 ${sections.length} 个章节，已默认选中接下来 ${chapterCount} 个章节共 ${chosenCount} 套作业，直接点「顺着章节自动答题」即可开跑！`
        );
      }
    }
    return { ok: true, isReviewPage, currentCmid, chosenCount };
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return { ok: false, isReviewPage: false, currentCmid: '', chosenCount: 0 };
  } finally {
    els.btnScanQueue.disabled = state.queue.active;
    els.btnScanQueue.textContent = '读取全课章节清单';
  }
}

async function runQueueCountdown(seconds, buildMsg) {
  const total = Math.max(1, Math.round(Number(seconds) || 5));
  for (let rem = total; rem > 0; rem--) {
    if (!state.queue.active) return false;
    const text = buildMsg(rem);
    els.queueBannerSub.textContent = text;
    showStatus(text);
    await delayMs(1000);
  }
  return Boolean(state.queue.active);
}

async function stopChapterQueue(reasonMessage = '', isError = false) {
  state.queue.active = false;
  state.queue.busy = false;
  state.queue.pendingWake = false;
  state.queue.phase = 'IDLE';
  state.batchAbortController?.abort();
  updateQueueUI();
  updateRetryButton();
  await persistChapterQueueSession();
  if (reasonMessage) {
    if (isError) showError(reasonMessage);
    else showStatus(reasonMessage);
  }
}

function findNextRunnableQueueIndex(fromIndex) {
  for (let i = fromIndex; i < state.queue.items.length; i++) {
    const it = state.queue.items[i];
    if (it.selected && it.status !== 'done' && it.status !== 'skipped') {
      return i;
    }
  }
  return -1;
}

async function runChapterQueueStep() {
  const q = state.queue;
  if (!q.active) return;
  if (q.busy) {
    q.pendingWake = true;
    return;
  }
  q.busy = true;
  q.pendingWake = false;

  try {
    const cfg = await loadConfig();
    state.config = { ...cfg, autoFillAfterSolve: true };

    // Loop allows immediate same-page transitions (e.g. NAVIGATE_TO_QUIZ -> ENTER_ATTEMPT -> WAIT_AND_SOLVE -> SAVE_ATTEMPT)
    // while breaking whenever a browser navigation must complete first.
    while (q.active) {
      let tab;
      try {
        tab = await chrome.tabs.get(q.tabId);
      } catch {
        await stopChapterQueue('目标 ClassViva 标签页已关闭，章节队列已停止。', true);
        return;
      }
      state.tabId = tab.id;
      const urlInfo = parseMoodleUrlInfo(tab.url || '');

      // PHASE 8: FINISH_REVIEW -> ALWAYS click "结束回顾" on review.php so we cleanly exit review to view.php!
      if (q.phase === 'FINISH_REVIEW') {
        if (urlInfo.pathname.includes('/mod/quiz/view.php')) {
          q.phase = 'ADVANCE_AFTER_REVIEW';
          updateQueueUI();
          continue;
        }

        q.phase = 'ADVANCE_AFTER_REVIEW';
        updateQueueUI();
        await persistChapterQueueSession();

        let finResp;
        try {
          finResp = await sendToTabWithAutoInject(q.tabId, { type: 'CVH_FINISH_REVIEW' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/message port closed|Receiving end does not exist/i.test(msg)) {
            return; // expected navigation to view.php
          }
          // Non-fatal: still advance via queue or view fallback
          continue;
        }

        if (finResp?.ok && finResp.data?.action === 'clicked_finish_review') {
          showStatus('已自动点击「结束回顾」，返回作业封面页后继续下一套/下一章...');
          return; // wait for view.php complete
        }
        continue;
      }

      // PHASE 9: ADVANCE_AFTER_REVIEW -> cleanly on view.php! Pick next quiz from queue OR discover next chapter right from view.php!
      if (q.phase === 'ADVANCE_AFTER_REVIEW') {
        await delayMs(450);
        if (!q.active) return;

        let nextIdx = findNextRunnableQueueIndex(q.currentIndex);

        // If pre-scanned queue ended AND cross-chapter mode is enabled, inspect view.php's Jump-to menu,
        // "Next activity" button, and separate section pages to discover the NEXT CHAPTER automatically!
        if (nextIdx === -1 && q.crossChapter) {
          els.queueBannerSub.textContent = '已结束回顾，正在查找下一章节作业...';
          try {
            const discoverResp = await sendToTabWithAutoInject(q.tabId, {
              type: 'CVH_FIND_NEXT_QUIZ_ON_VIEW',
              afterCmid: q.lastCompletedCmid || urlInfo.cmid || '',
              visitedCmids: q.visitedCmids
            });
            if (discoverResp?.ok && discoverResp.data?.found && discoverResp.data.quiz) {
              const discovered = discoverResp.data.quiz;
              const existingIdx = q.items.findIndex((it) => it.cmid === discovered.cmid);
              if (existingIdx !== -1) {
                q.items[existingIdx].selected = true;
                if (q.items[existingIdx].status !== 'done') {
                  q.items[existingIdx].status = 'pending';
                }
                nextIdx = existingIdx;
              } else {
                q.items.push({
                  cmid: discovered.cmid,
                  title: discovered.title,
                  url: discovered.url,
                  sectionId: discovered.sectionId || 'next-chapter',
                  sectionTitle: discovered.sectionTitle || '下一章节',
                  completedOnSite: false,
                  selected: true,
                  status: 'pending',
                  scoreText: ''
                });
                nextIdx = q.items.length - 1;
              }
              updateQueueUI();
            }
          } catch {
            // ignore discovery failure
          }
        }

        if (nextIdx !== -1) {
          const nextItem = q.items[nextIdx];
          const isNextChapter =
            Boolean(q.lastCompletedSectionId) &&
            Boolean(nextItem.sectionId) &&
            nextItem.sectionId !== q.lastCompletedSectionId;

          if (isNextChapter) {
            const keepGoing = await runQueueCountdown(2, (rem) =>
              `🎉 已结束回顾！${rem} 秒后自动进入下一章《${nextItem.sectionTitle || '下一章'}》· ${nextItem.title}...`
            );
            if (!keepGoing) return;
          }

          q.currentIndex = nextIdx;
          q.phase = 'NAVIGATE_TO_QUIZ';
          updateQueueUI();
          await persistChapterQueueSession();
          continue;
        }

        const doneItems = q.items.filter((it) => it.selected && it.status === 'done');
        const skippedItems = q.items.filter((it) => it.selected && it.status === 'skipped');
        const skipNote = skippedItems.length > 0 ? `，跳过不可作答 ${skippedItems.length} 套` : '';
        await stopChapterQueue(
          `已结束回顾，顺着章节自动答题全部完成！共成功提交 ${doneItems.length} 套作业${skipNote}（后续未发现更多未完成测验）。`,
          false
        );
        return;
      }

      const idx = findNextRunnableQueueIndex(q.currentIndex);
      if (idx === -1) {
        const doneItems = q.items.filter((it) => it.selected && it.status === 'done');
        const skippedItems = q.items.filter((it) => it.selected && it.status === 'skipped');
        const skipNote = skippedItems.length > 0 ? `，跳过不可作答 ${skippedItems.length} 套` : '';
        await stopChapterQueue(
          `章节队列全部完成！共成功提交 ${doneItems.length} 套作业${skipNote}。`,
          false
        );
        return;
      }

      if (idx !== q.currentIndex) {
        q.currentIndex = idx;
      }
      const item = q.items[q.currentIndex];
      item.status = 'running';
      updateQueueUI();
      await persistChapterQueueSession();

      // PHASE 1: NAVIGATE_TO_QUIZ -> jump deterministically to item.url (or reuse if already inside this exact quiz)
      if (q.phase === 'NAVIGATE_TO_QUIZ') {
        q.currentAttemptId = '';
        q.solvedPages = [];
        q.solvedQuestionsInQuiz = 0;
        q.enteredViewCmid = '';
        q.phaseStuckCount = 0;

        if (urlInfo.pathname.includes('/mod/quiz/attempt.php') && urlInfo.cmid === item.cmid) {
          q.phase = 'WAIT_AND_SOLVE';
          updateQueueUI();
          continue;
        }
        if (urlInfo.pathname.includes('/mod/quiz/view.php') && urlInfo.cmid === item.cmid) {
          q.phase = 'ENTER_ATTEMPT';
          updateQueueUI();
          continue;
        }

        q.phase = 'ENTER_ATTEMPT';
        updateQueueUI();
        await persistChapterQueueSession();
        await chrome.tabs.update(q.tabId, { url: item.url });
        return; // wait for tabs.onUpdated(complete)
      }

      // PHASE 2: ENTER_ATTEMPT -> on view.php of item.cmid, click start/continue attempt ONCE
      if (q.phase === 'ENTER_ATTEMPT') {
        if (urlInfo.pathname.includes('/mod/quiz/attempt.php')) {
          q.phase = 'WAIT_AND_SOLVE';
          q.phaseStuckCount = 0;
          updateQueueUI();
          continue;
        }
        if (!urlInfo.pathname.includes('/mod/quiz/view.php')) {
          q.phaseStuckCount += 1;
          if (q.phaseStuckCount > 2) {
            item.status = 'error';
            await stopChapterQueue(
              `安全暂停：打开《${item.title}》后未进入封面页（当前为 ${urlInfo.pathname || '未知页面'}）。`,
              true
            );
            return;
          }
          await chrome.tabs.update(q.tabId, { url: item.url });
          return;
        }

        if (q.enteredViewCmid === item.cmid) {
          item.status = 'error';
          await stopChapterQueue(
            `《${item.title}》点击开始试答后仍停留在封面页（可能作答次数已用尽或需手动确认），队列已暂停。`,
            true
          );
          return;
        }

        // Advance expected phase BEFORE clicking in case form submit closes port immediately
        q.enteredViewCmid = item.cmid;
        q.phase = 'WAIT_AND_SOLVE';
        q.phaseStuckCount = 0;
        updateQueueUI();
        await persistChapterQueueSession();

        let startResp;
        try {
          startResp = await sendToTabWithAutoInject(q.tabId, { type: 'CVH_QUEUE_START_ATTEMPT' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/message port closed|Receiving end does not exist/i.test(msg)) {
            return; // expected navigation to attempt.php
          }
          item.status = 'error';
          await stopChapterQueue(`进入《${item.title}》失败：${msg}`, true);
          return;
        }

        if (!startResp?.ok) {
          item.status = 'error';
          await stopChapterQueue(startResp?.error || `进入《${item.title}》失败。`, true);
          return;
        }

        const startAction = startResp.data?.action;
        if (startAction === 'already_in_attempt') {
          continue;
        }
        if (startAction === 'cannot_start') {
          item.status = 'skipped';
          item.scoreText = '不可作答(已跳过)';
          q.currentIndex += 1;
          q.phase = 'NAVIGATE_TO_QUIZ';
          updateQueueUI();
          continue;
        }
        return; // wait for attempt.php complete
      }

      // PHASE 3: WAIT_AND_SOLVE -> MUST be on attempt.php, wait for DOM stability, solve ALL, verify 100% full fill!
      if (q.phase === 'WAIT_AND_SOLVE') {
        if (!urlInfo.pathname.includes('/mod/quiz/attempt.php')) {
          if (
            (urlInfo.pathname.includes('/mod/quiz/summary.php') ||
              urlInfo.pathname.includes('/mod/quiz/review.php')) &&
            q.solvedQuestionsInQuiz === 0
          ) {
            item.status = 'error';
            await stopChapterQueue(
              `安全拦截：《${item.title}》未完成解题却跳转到了非作答页（${urlInfo.pathname}），已立刻停止队列，绝不提交白卷！`,
              true
            );
            return;
          }
          q.phaseStuckCount += 1;
          if (q.phaseStuckCount > 2) {
            item.status = 'error';
            await stopChapterQueue(
              `安全暂停：等待进入《${item.title}》做题页超时，已停止队列。`,
              true
            );
            return;
          }
          return;
        }

        q.phaseStuckCount = 0;
        if (urlInfo.attemptId) {
          q.currentAttemptId = urlInfo.attemptId;
        }
        const pageKey = `${q.currentAttemptId || 'att'}::${urlInfo.page}`;

        // 3a. Wait for DOM + MathJax stability (MutationObserver + 500ms stable window, up to 10s)
        els.queueBannerSub.textContent = '等待题目与公式稳定渲染...';
        const stableResp = await sendToTabWithAutoInject(q.tabId, {
          type: 'CVH_WAIT_QUESTIONS_STABLE',
          maxWaitMs: 10000,
          stableMs: 500
        });
        if (!q.active) return;
        if (!stableResp?.ok || !stableResp.data?.ok) {
          item.status = 'error';
          await stopChapterQueue(
            `安全拦截：《${item.title}》${stableResp?.data?.message || stableResp?.error || '题目未渲染就绪'}，已停止队列，绝不交白卷！`,
            true
          );
          return;
        }

        // 3b. Live-scan questions on this attempt page
        const scanRes = await scanCurrentTab(true, true, q.tabId);
        if (!q.active) return;
        if (!scanRes.ok || scanRes.count === 0) {
          item.status = 'error';
          await stopChapterQueue(
            `安全拦截：《${item.title}》扫描题目失败（${scanRes.error || '0 题'}），已停止队列，绝不交白卷！`,
            true
          );
          return;
        }

        // 3c. Solve & fill all target questions
        const skipFilled = els.optSkipFilled.checked;
        const targets = state.questions.filter((question) => {
          if (!skipFilled) return true;
          return !isQuestionAlreadyFilledOnPage(question);
        });

        if (targets.length > 0) {
          els.queueBannerSub.textContent = `正在深度解题（本页 ${targets.length} 题）...`;
          const solveRes = await runBatchSolve(targets, { silentSummary: true });
          if (!q.active || solveRes.aborted) return;

          if (solveRes.failCount > 0 || solveRes.okCount === 0) {
            item.status = 'error';
            await stopChapterQueue(
              `《${item.title}》有 ${solveRes.failCount} 道题求解或填框失败，已自动暂停队列防止漏填交卷！`,
              true
            );
            return;
          }
        }

        // 3d. Hard Full-Fill DOM Gate before unlocking SAVE_ATTEMPT!
        const verifyResp = await sendToTabWithAutoInject(q.tabId, {
          type: 'CVH_VERIFY_PAGE_FILLED'
        });
        if (!q.active) return;
        const filledControls = verifyResp?.data?.filledControls || 0;
        const totalControls = verifyResp?.data?.totalControls || 0;
        if (!verifyResp?.ok || totalControls === 0 || filledControls < totalControls) {
          item.status = 'error';
          await stopChapterQueue(
            `安全拦截：《${item.title}》网页核验发现仍有 ${Math.max(1, totalControls - filledControls)}/${totalControls} 个空未填有效答案（含未选下拉框/单选），已暂停队列绝不交残卷！`,
            true
          );
          return;
        }

        q.solvedQuestionsInQuiz += state.questions.length;
        if (!q.solvedPages.includes(pageKey)) {
          q.solvedPages.push(pageKey);
        }
        q.phase = 'SAVE_ATTEMPT';
        updateQueueUI();
        await persistChapterQueueSession();
        continue;
      }

      // PHASE 4: SAVE_ATTEMPT -> ONLY unlocked when solvedQuestionsInQuiz > 0 & DOM 100% filled!
      if (q.phase === 'SAVE_ATTEMPT') {
        if (q.solvedQuestionsInQuiz <= 0) {
          item.status = 'error';
          await stopChapterQueue('安全拦截：未检测到有效解题记录，禁止执行保存！', true);
          return;
        }

        q.phase = 'AFTER_SAVE_ATTEMPT';
        updateQueueUI();
        await persistChapterQueueSession();

        let saveResp;
        try {
          saveResp = await sendToTabWithAutoInject(q.tabId, {
            type: 'CVH_SUBMIT_ATTEMPT_PAGE',
            options: { requireFullFill: true }
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/message port closed|Receiving end does not exist/i.test(msg)) {
            return; // expected navigation to next page or summary.php
          }
          item.status = 'error';
          await stopChapterQueue(`保存《${item.title}》失败：${msg}`, true);
          return;
        }

        if (!saveResp?.ok) {
          item.status = 'error';
          await stopChapterQueue(saveResp?.error || `保存《${item.title}》失败。`, true);
          return;
        }

        const act = saveResp.data?.action;
        if (act === 'aborted_empty' || act === 'aborted_partial' || act === 'no_save_button' || act === 'not_attempt_page') {
          item.status = 'error';
          await stopChapterQueue(saveResp.data?.message || '保存步骤被安全拦截，队列已暂停。', true);
          return;
        }
        return; // wait for next page or summary.php
      }

      // PHASE 5: AFTER_SAVE_ATTEMPT -> decide whether multi-page attempt continues or summary.php submits
      if (q.phase === 'AFTER_SAVE_ATTEMPT') {
        if (urlInfo.pathname.includes('/mod/quiz/attempt.php')) {
          const nextPageKey = `${urlInfo.attemptId || q.currentAttemptId || 'att'}::${urlInfo.page}`;
          if (!q.solvedPages.includes(nextPageKey)) {
            q.phase = 'WAIT_AND_SOLVE';
            q.phaseStuckCount = 0;
            updateQueueUI();
            continue;
          }
          q.phaseStuckCount += 1;
          if (q.phaseStuckCount > 2) {
            item.status = 'error';
            await stopChapterQueue(`《${item.title}》点击保存后未翻页或跳转到概要页，队列已暂停。`, true);
            return;
          }
          return;
        }

        if (urlInfo.pathname.includes('/mod/quiz/summary.php')) {
          if (q.solvedQuestionsInQuiz <= 0) {
            item.status = 'error';
            await stopChapterQueue('安全拦截：概要页缺少解题记录，拒绝交卷！', true);
            return;
          }
          if (q.currentAttemptId && urlInfo.attemptId && urlInfo.attemptId !== q.currentAttemptId) {
            item.status = 'error';
            await stopChapterQueue(
              `安全拦截：概要页 attemptId (${urlInfo.attemptId}) 与刚解完的 (${q.currentAttemptId}) 不一致，已阻止误交！`,
              true
            );
            return;
          }
          q.phase = 'SUBMIT_SUMMARY';
          updateQueueUI();
          continue;
        }

        if (urlInfo.pathname.includes('/mod/quiz/review.php')) {
          q.phase = 'CHECK_REVIEW';
          updateQueueUI();
          continue;
        }

        item.status = 'error';
        await stopChapterQueue(`保存后跳转到了意外页面（${urlInfo.pathname}），队列已暂停。`, true);
        return;
      }

      // PHASE 6: SUBMIT_SUMMARY -> on summary.php, verify solvedQuestionsInQuiz > 0, click "全部提交并结束" + modal
      if (q.phase === 'SUBMIT_SUMMARY') {
        if (!urlInfo.pathname.includes('/mod/quiz/summary.php') || q.solvedQuestionsInQuiz <= 0) {
          item.status = 'error';
          await stopChapterQueue('安全拦截：不满足概要页提交条件，队列已停止。', true);
          return;
        }

        await delayMs(500);
        if (!q.active) return;

        q.phase = 'CHECK_REVIEW';
        updateQueueUI();
        await persistChapterQueueSession();

        let subResp;
        try {
          subResp = await sendToTabWithAutoInject(q.tabId, {
            type: 'CVH_FINAL_SUBMIT_SUMMARY'
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/message port closed|Receiving end does not exist/i.test(msg)) {
            return; // expected redirect to review.php
          }
          item.status = 'error';
          await stopChapterQueue(`《${item.title}》交卷失败：${msg}`, true);
          return;
        }

        if (!subResp?.ok || subResp.data?.action !== 'final_submitted') {
          item.status = 'error';
          await stopChapterQueue(
            subResp?.data?.message || subResp?.error || `未找到「全部提交并结束」按钮，队列已暂停。`,
            true
          );
          return;
        }
        return; // wait for review.php complete
      }

      // PHASE 7: CHECK_REVIEW -> read grade, apply 0% / <60% Circuit Breaker, then cool down 1.5s & advance
      if (q.phase === 'CHECK_REVIEW') {
        if (!urlInfo.pathname.includes('/mod/quiz/review.php')) {
          if (urlInfo.pathname.includes('/mod/quiz/summary.php')) {
            q.phaseStuckCount += 1;
            if (q.phaseStuckCount > 2) {
              item.status = 'error';
              await stopChapterQueue(`《${item.title}》点击「全部提交并结束」后未进入成绩页，请手动确认。`, true);
              return;
            }
            return;
          }
          // Some quizzes redirect straight to view.php after submit (no review page)
          item.status = 'done';
          item.scoreText = '已提交';
          if (item.cmid && !q.visitedCmids.includes(item.cmid)) {
            q.visitedCmids.push(item.cmid);
          }
          q.lastCompletedCmid = item.cmid || urlInfo.cmid || '';
          q.lastCompletedSectionId = item.sectionId || '';
          q.lastCompletedSectionTitle = item.sectionTitle || '';
          q.currentIndex += 1;
          q.phase = 'ADVANCE_AFTER_REVIEW';
          updateQueueUI();
          const keepGoing = await runQueueCountdown(q.delaySeconds, (rem) =>
            `《${item.title}》已提交，${rem} 秒后自动寻找并进入下一套 / 下一章...`
          );
          if (!keepGoing) return;
          continue;
        }

        await delayMs(700);
        if (!q.active) return;

        let score = { scoreText: '已提交', percent: null };
        try {
          const scoreResp = await sendToTabWithAutoInject(q.tabId, {
            type: 'CVH_READ_REVIEW_SCORE'
          });
          if (scoreResp?.ok && scoreResp.data) {
            score = scoreResp.data;
          }
        } catch {
          // ignore
        }

        item.scoreText = score.scoreText || '已提交';

        // Circuit breaker 1: 0% score -> IMMEDIATE HARD STOP right on review.php so user inspects!
        if (q.stopOnZero && score.percent !== null && score.percent === 0) {
          item.status = 'tripped';
          await stopChapterQueue(
            `🚨 0 分熔断报警：《${item.title}》得分为 ${item.scoreText}！已立刻停止顺章队列，防止浪费后面作业的作答次数，请先排查该套错因！`,
            true
          );
          return;
        }

        // Circuit breaker 2: optional <60% score -> pause!
        if (q.stopOnLow && score.percent !== null && score.percent < 60) {
          item.status = 'tripped';
          await stopChapterQueue(
            `⚠️ 低分熔断：《${item.title}》得分为 ${item.scoreText}（低于 60%），已暂停队列供你检查。`,
            true
          );
          return;
        }

        item.status = 'done';
        if (item.cmid && !q.visitedCmids.includes(item.cmid)) {
          q.visitedCmids.push(item.cmid);
        }
        q.lastCompletedCmid = item.cmid || urlInfo.cmid || '';
        q.lastCompletedSectionId = item.sectionId || '';
        q.lastCompletedSectionTitle = item.sectionTitle || '';
        q.currentIndex += 1;
        q.phase = 'FINISH_REVIEW';
        updateQueueUI();
        await persistChapterQueueSession();

        // Wait a few seconds on review.php so the user sees the grade, then click "结束回顾" and advance!
        const nextPreviewIdx = findNextRunnableQueueIndex(q.currentIndex);
        const nextPreview = nextPreviewIdx !== -1 ? q.items[nextPreviewIdx] : null;
        const willSwitchChapter =
          (nextPreview && nextPreview.sectionId !== item.sectionId) ||
          (!nextPreview && q.crossChapter);
        const waitSec = willSwitchChapter ? q.delaySeconds + 2 : q.delaySeconds;

        const keepGoing = await runQueueCountdown(waitSec, (rem) =>
          nextPreview
            ? `《${item.title}》已完成（${item.scoreText}），${rem} 秒后自动点击「结束回顾」并进入《${nextPreview.title}》...`
            : q.crossChapter
              ? `🎉 本套《${item.title}》已完成（${item.scoreText}）！${rem} 秒后自动点击「结束回顾」并寻找下一章继续做...`
              : `《${item.title}》已完成（${item.scoreText}），${rem} 秒后自动点击「结束回顾」收尾...`
        );
        if (!keepGoing) return;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await stopChapterQueue(`章节队列运行异常：${msg}`, true);
  } finally {
    q.busy = false;
    if (q.active && q.pendingWake) {
      q.pendingWake = false;
      setTimeout(() => {
        runChapterQueueStep();
      }, 300);
    }
  }
}

async function handleStartChapterQueue(startOptions = {}) {
  const { startFromFinishReview = false, reviewCmid = '' } = startOptions;
  clearBanners();
  disarmPendingSubmit();

  const cfg = await loadConfig();
  state.config = cfg;
  updateProviderPill();

  if (!isConfigReady(cfg)) {
    activateTab(tabs[3]);
    showError('启动「顺着章节自动答题」需要先导入国内 API Key（智谱 0 元免费 / DeepSeek，看下方教程 1 分钟搞定）。');
    return;
  }

  const crossChapter = Boolean(els.queueCrossChapter?.checked);
  const selectedCount = state.queue.items.filter((it) => it.selected).length;
  if (selectedCount === 0 && !(startFromFinishReview && crossChapter)) {
    showError('请先勾选至少 1 套要自动完成的作业。');
    return;
  }

  let tab;
  try {
    tab = await getActiveTab();
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
    return;
  }

  // Reset errored/tripped selected items back to pending when user restarts queue
  for (const it of state.queue.items) {
    if (it.selected && (it.status === 'error' || it.status === 'tripped')) {
      it.status = 'pending';
      it.scoreText = '';
    }
  }

  const tabUrlInfo = parseMoodleUrlInfo(tab.url || '');
  const onReviewNow = startFromFinishReview || tabUrlInfo.pathname.includes('/mod/quiz/review.php');
  const currentReviewCmid = String(reviewCmid || tabUrlInfo.cmid || '');
  const currentReviewItem = currentReviewCmid
    ? state.queue.items.find((it) => it.cmid === currentReviewCmid)
    : null;

  state.queue.active = true;
  state.queue.busy = false;
  state.queue.pendingWake = false;
  state.queue.tabId = tab.id;
  state.queue.currentIndex = 0;
  state.queue.phase = onReviewNow ? 'FINISH_REVIEW' : 'NAVIGATE_TO_QUIZ';
  state.queue.currentAttemptId = '';
  state.queue.solvedPages = [];
  state.queue.solvedQuestionsInQuiz = 0;
  state.queue.enteredViewCmid = '';
  state.queue.phaseStuckCount = 0;
  state.queue.lastCompletedCmid = onReviewNow ? currentReviewCmid : '';
  state.queue.lastCompletedSectionId = onReviewNow ? currentReviewItem?.sectionId || '' : '';
  state.queue.lastCompletedSectionTitle = onReviewNow ? currentReviewItem?.sectionTitle || '' : '';
  state.queue.visitedCmids = onReviewNow && currentReviewCmid ? [currentReviewCmid] : [];
  state.queue.crossChapter = crossChapter;
  state.queue.delaySeconds = Math.max(2, Number(els.queueDelaySec?.value) || 5);
  state.queue.stopOnZero = Boolean(els.queueStopZero.checked);
  state.queue.stopOnLow = Boolean(els.queueStopLow.checked);

  if (els.chapterQueuePanel) {
    els.chapterQueuePanel.open = true;
  }
  updateQueueUI();
  await persistChapterQueueSession();
  await runChapterQueueStep();
}

async function handleQuickChapterRun() {
  clearBanners();
  const cfg = await loadConfig();
  state.config = cfg;
  updateProviderPill();
  if (!isConfigReady(cfg)) {
    activateTab(tabs[3]);
    showError('启动「顺着章节自动答题」需要先导入国内 API Key（智谱 0 元免费 / DeepSeek，看下方教程 1 分钟搞定）。');
    return;
  }

  // If user didn't manually curate a queue yet (or queue is empty / already finished), auto-scan from current page!
  const hasPendingCustom =
    state.queue.userEditedSelection &&
    state.queue.items.some((it) => it.selected && it.status !== 'done');

  let startOpts = {};
  if (!hasPendingCustom) {
    const scanInfo = await handleScanChapterQueue(true);
    const crossChapter = Boolean(els.queueCrossChapter?.checked);
    if (!scanInfo.ok && !(scanInfo.isReviewPage && crossChapter)) {
      return;
    }
    if (scanInfo.isReviewPage) {
      startOpts = {
        startFromFinishReview: true,
        reviewCmid: scanInfo.currentCmid
      };
    } else if (scanInfo.chosenCount === 0) {
      showError('当前章节及后续未检测到待作答的测验，请在下方清单手动勾选需要重做的套题。');
      return;
    }
  }

  await handleStartChapterQueue(startOpts);
}

/* ---------------- Clipboard Zero-API Mode ---------------- */

async function copyBatchPrompt(onlyUnfilled) {
  clearBanners();
  await scanCurrentTab(true, false);
  const list = onlyUnfilled
    ? state.questions.filter((q) => !isQuestionAlreadyFilledOnPage(q))
    : state.questions;

  if (list.length === 0) {
    showError(onlyUnfilled ? '当前页没有未填题目。' : '当前页未扫描到题目，请先切到作业页点重新扫描。');
    return;
  }

  const prompt = buildBatchClipboardPrompt(list, state.questions);
  try {
    await writeClipboardText(prompt);
    showStatus(`已实时提取并复制 ${list.length} 道题（指纹 #${state.fingerprint.slice(0, 6)}）！发给 AI 后点「剪贴板填框」即可回填。`);
  } catch {
    showError('写入剪贴板失败，请重试。');
  }
}

async function applyPastedBatch(fillImmediately) {
  clearBanners();
  await scanCurrentTab(true, false);
  if (state.questions.length === 0) {
    showError('当前页未扫描到题目，请先切到 ClassViva 作业页。');
    return;
  }

  try {
    const parsedMap = parseBatchResponse(els.batchJsonInput.value, state.questions);
    const matchedIds = Object.keys(parsedMap);
    if (matchedIds.length === 0) {
      throw new Error('JSON 中未匹配到当前页题号（如 Q1、Q2），请检查键名是否一致。');
    }

    const matchedQuestions = [];
    for (const q of state.questions) {
      if (parsedMap[q.id]) {
        const rec = ensureResultRecord(q);
        rec.answers = { ...rec.answers, ...parsedMap[q.id] };
        rec.status = 'solved';
        rec.error = '';
        matchedQuestions.push(q);
      }
    }
    renderQuestions();

    if (fillImmediately) {
      await handleFillQuestions(matchedQuestions, true);
    } else {
      activateTab(tabs[0]);
      showStatus(`已解析 ${matchedQuestions.length} 道题到列表（指纹校验通过）。`);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
}

async function readClipboardAndFill() {
  clearBanners();
  await scanCurrentTab(true, false);
  if (state.questions.length === 0) {
    showError('当前页未扫描到题目，请先切到 ClassViva 作业页并点击重新扫描。');
    return;
  }

  let clipText = '';
  try {
    clipText = await navigator.clipboard.readText();
  } catch {
    activateTab(tabs[1]);
    els.batchJsonInput.focus();
    showError('请按 Ctrl+V 粘贴到下方文本框再点击填入。');
    return;
  }

  if (!clipText || !clipText.trim()) {
    showError('剪贴板为空，请先复制 AI 返回的 JSON 答案。');
    return;
  }

  els.batchJsonInput.value = clipText;
  await applyPastedBatch(true);
}

/* ---------------- Settings ---------------- */

function populateSettingsForm(cfg) {
  els.cfgPreset.value = PROVIDER_PRESETS[cfg.preset] ? cfg.preset : 'zhipu';
  els.cfgBaseUrl.value = cfg.baseUrl || '';
  els.cfgApiKey.value = cfg.apiKey || '';
  els.cfgModel.value = cfg.model || '';
  els.cfgVisionModel.value = cfg.visionModel || '';
  els.cfgConcurrency.value = String(cfg.concurrency || 2);
  els.cfgVision.checked = cfg.enableVision !== false;
  els.cfgAutofill.checked = cfg.autoFillAfterSolve !== false;
  els.cfgAutoScan.checked = cfg.autoScanOnNavigate !== false;
  els.cfgFinalSubmit.checked = cfg.autoFinalSubmit !== false;
  els.optAutoSubmit.checked = cfg.autoFinalSubmit !== false;
  els.cfgExplain.checked = Boolean(cfg.includeExplanation);
  updateSolveButtonLabel();
  updatePresetGuide(els.cfgPreset.value);
}

function readSettingsFromForm() {
  return {
    preset: els.cfgPreset.value,
    protocol: 'openai',
    baseUrl: els.cfgBaseUrl.value.trim(),
    apiKey: els.cfgApiKey.value.trim(),
    model: els.cfgModel.value.trim(),
    visionModel: els.cfgVisionModel.value.trim(),
    concurrency: Number(els.cfgConcurrency.value) || 2,
    enableVision: els.cfgVision.checked,
    autoFillAfterSolve: els.cfgAutofill.checked,
    triggerPreviewAfterFill: false,
    autoScanOnNavigate: els.cfgAutoScan.checked,
    autoFinalSubmit: els.cfgFinalSubmit.checked,
    autoNextHomework: false,
    includeExplanation: els.cfgExplain.checked
  };
}

function scheduleAutoScan() {
  if (state.queue.active) return;
  if (state.config?.autoScanOnNavigate === false) return;
  if (state.batchAbortController) return;
  clearTimeout(state.autoScanTimer);
  state.autoScanTimer = setTimeout(async () => {
    await scanCurrentTab(true, true);
  }, 850);
}

function setupEvents() {
  els.btnScanHeader.addEventListener('click', () => scanCurrentTab(false, true));
  els.btnScanEmpty.addEventListener('click', () => scanCurrentTab(false, true));
  els.btnSolveAll.addEventListener('click', handleSolveAll);
  els.btnQuickChapterRun.addEventListener('click', handleQuickChapterRun);
  els.btnRetryFailed.addEventListener('click', handleRetryFailed);
  els.btnStopSolve.addEventListener('click', () => {
    disarmPendingSubmit();
    if (state.queue.active) {
      stopChapterQueue('已手动停止顺着章节自动答题。', false);
    } else {
      state.batchAbortController?.abort();
    }
  });
  els.btnScanQueue.addEventListener('click', () => handleScanChapterQueue(false));
  els.queueSectionSelect.addEventListener('change', () => {
    selectQueueSection(els.queueSectionSelect.value);
  });
  els.queueCrossChapter.addEventListener('change', () => {
    if (state.queue.sections.length > 0) {
      selectQueueSection(els.queueSectionSelect.value || state.queue.selectedSectionId);
    }
  });
  els.btnQueueToggleAll.addEventListener('click', () => {
    if (state.queue.active || state.queue.items.length === 0) return;
    const allChecked = state.queue.items.every((it) => it.selected);
    for (const it of state.queue.items) {
      it.selected = !allChecked;
    }
    state.queue.userEditedSelection = true;
    updateQueueUI();
  });
  els.btnStartQueue.addEventListener('click', () => handleStartChapterQueue());
  els.btnStopQueue.addEventListener('click', () => stopChapterQueue('已手动停止章节队列。', false));
  els.btnStopQueueBanner.addEventListener('click', () => stopChapterQueue('已手动停止章节队列。', false));
  els.optAutoSubmit.addEventListener('change', async () => {
    const checked = els.optAutoSubmit.checked;
    els.cfgFinalSubmit.checked = checked;
    updateSolveButtonLabel();
    state.config = await saveConfig({ autoFinalSubmit: checked });
  });
  els.btnFillAll.addEventListener('click', () => handleFillQuestions(state.questions, true));
  els.btnPreviewAll.addEventListener('click', handlePreviewAll);
  els.btnQuickCopy.addEventListener('click', () => copyBatchPrompt(false));
  els.btnQuickClipboardFill.addEventListener('click', readClipboardAndFill);

  els.providerPill.addEventListener('click', () => {
    activateTab(isConfigReady(state.config) ? tabs[2] : tabs[3]);
  });
  els.btnRecGuide?.addEventListener('click', () => activateTab(tabs[3]));
  els.btnRecSettings?.addEventListener('click', () => activateTab(tabs[2]));
  els.btnJumpGuide.addEventListener('click', () => activateTab(tabs[3]));
  els.btnDismissUpdate?.addEventListener('click', async () => {
    const ver = els.updateBanner?.dataset.version || '';
    if (els.updateBanner) els.updateBanner.hidden = true;
    if (ver) await dismissUpdateVersion(ver);
  });
  els.btnCheckUpdateManual?.addEventListener('click', () => runUpdateCheck(true));

  els.btnCopyAllPrompt.addEventListener('click', () => copyBatchPrompt(false));
  els.btnCopyUnfilledPrompt.addEventListener('click', () => copyBatchPrompt(true));
  els.btnClipboardFillManual.addEventListener('click', readClipboardAndFill);

  els.manualPasteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    await applyPastedBatch(true);
  });
  els.btnParseOnly.addEventListener('click', () => applyPastedBatch(false));

  els.cfgPreset.addEventListener('change', () => {
    const key = els.cfgPreset.value;
    const preset = PROVIDER_PRESETS[key];
    updatePresetGuide(key);
    if (!preset) return;
    if (preset.baseUrl) els.cfgBaseUrl.value = preset.baseUrl;
    if (preset.model) els.cfgModel.value = preset.model;
    els.cfgVisionModel.value = preset.visionModel || '';
  });

  els.btnToggleKey.addEventListener('click', () => {
    const showing = els.cfgApiKey.type === 'text';
    els.cfgApiKey.type = showing ? 'password' : 'text';
    els.btnToggleKey.setAttribute('aria-pressed', String(!showing));
    els.btnToggleKey.textContent = showing ? '显示' : '隐藏';
  });

  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanners();
    const next = await saveConfig(readSettingsFromForm());
    state.config = next;
    els.optAutoSubmit.checked = next.autoFinalSubmit !== false;
    updateSolveButtonLabel();
    updateProviderPill();
    showStatus('设置已保存！现在可切到「自动做题」点击「一键解完本页并提交」。');
  });

  els.btnTestApi.addEventListener('click', async () => {
    clearBanners();
    els.btnTestApi.disabled = true;
    els.btnTestApi.textContent = '测试中...';
    try {
      const cfg = readSettingsFromForm();
      const ans = await testApiConnection(cfg);
      showStatus(`连接成功！测试定积分返回：${ans}（记得点一下「保存设置」）`);
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      els.btnTestApi.disabled = false;
      els.btnTestApi.textContent = '测试连接';
    }
  });

  chrome.tabs.onActivated.addListener(() => {
    if (state.queue.active) return;
    disarmPendingSubmit();
    scheduleAutoScan();
  });

  chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
    if (changeInfo.status !== 'complete') return;

    // Strict Chapter Queue FSM wakeup (scoped exclusively to the queue's target ClassViva tab!)
    if (state.queue.active && state.queue.tabId === tabId) {
      clearTimeout(state.autoScanTimer);
      await delayMs(350);
      await runChapterQueueStep();
      return;
    }

    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active || active.id !== tabId) return;
    state.tabId = tabId;

    // One-shot final submit handler: ONLY fires on summary.php immediately after "一键解完本页并提交" clicked "保存答题"
    if (state.pendingFinalSubmit.active && state.pendingFinalSubmit.tabId === tabId) {
      const pending = { ...state.pendingFinalSubmit };
      disarmPendingSubmit();

      const tabUrl = active.url || '';
      if (Date.now() <= pending.expiresAt) {
        if (tabUrl.includes('/mod/quiz/summary.php')) {
          clearTimeout(state.autoScanTimer);
          await delayMs(500);
          await submitSummaryPageNow(tabId, pending.questionsDone);
          return;
        }
        if (tabUrl.includes('/mod/quiz/review.php')) {
          showStatus(
            `本页 ${pending.questionsDone} 题已自动提交完成！请核对成绩后手动点选下一套作业。`
          );
          return;
        }
        if (tabUrl.includes('/mod/quiz/attempt.php')) {
          await delayMs(800);
          await scanCurrentTab(true, true);
          showStatus(
            `已保存上一页（${pending.questionsDone} 题）并进入下一页，如需继续请再点一次「一键解完本页并提交」。`
          );
          return;
        }
      }
    }

    scheduleAutoScan();
  });
}

async function runUpdateCheck(manual = false) {
  const currentVersion = chrome.runtime.getManifest?.()?.version || '2.5.1';
  if (manual && els.btnCheckUpdateManual) {
    els.btnCheckUpdateManual.disabled = true;
    els.btnCheckUpdateManual.textContent = '检查中...';
  }
  try {
    const info = await checkForExtensionUpdate(currentVersion, manual);
    if (info?.hasUpdate && els.updateBanner) {
      els.updateBanner.dataset.version = info.latestVersion;
      els.updateBannerTitle.textContent = `发现新版本 v${info.latestVersion}（当前 v${currentVersion}）`;
      els.updateDownloadLink.href = info.releaseUrl || info.downloadUrl;
      els.updateBanner.hidden = false;
      if (manual) {
        showStatus(`发现新版本 v${info.latestVersion}！请点击顶部「去下载 ↗」获取新版压缩包。`);
      }
    } else if (manual) {
      if (info && info.hasUpdate === false) {
        showStatus(`当前已是最新版本（v${currentVersion}）。`);
      } else {
        showStatus(`暂时无法连接 GitHub 检查更新（不影响正常做题），可稍后手动打开 Releases 查看。`);
      }
    }
  } finally {
    if (manual && els.btnCheckUpdateManual) {
      els.btnCheckUpdateManual.disabled = false;
      els.btnCheckUpdateManual.textContent = '立即检查 GitHub 新版本';
    }
  }
}

async function init() {
  setupTabs();
  setupEvents();
  state.config = await loadConfig();
  populateSettingsForm(state.config);
  updateProviderPill();
  await scanCurrentTab(true, true);
  // Quiet background update check (cached 6h, never blocks solving)
  runUpdateCheck(false);
}

init();
