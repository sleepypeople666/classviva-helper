/**
 * ClassViva / Moodle-WeBWorK content script v2.0:
 * - Detects text inputs, dropdowns (<select>), single-choice (<input type="radio">),
 *   and multi-choice (<input type="checkbox">) questions
 * - Converts MathJax v2, MathJax v3 (MathML), and KaTeX formulas back to clean LaTeX
 * - Extracts diagrams / function plots (<img>, <canvas>, <svg>) as Base64 PNG/JPEG for multimodal AI
 * - Safely fills text inputs, selects dropdowns, clicks radio/checkbox choices, and advances pages in Auto-Pilot mode
 */
(function initClassVivaContentScript() {
  'use strict';

  if (window.__classvivaHelperLoaded) {
    return;
  }
  window.__classvivaHelperLoaded = true;
  const INSTANCE_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const IGNORED_TEXT_INPUT_TYPES = new Set([
    'hidden',
    'submit',
    'button',
    'reset',
    'image',
    'file',
    'checkbox',
    'radio'
  ]);

  const BOILERPLATE_PATTERNS = [
    /预览输入/g,
    /填入答案时[，,]?符号[、, ]?数字等必须用英文输入法[。.]?/g,
    /题目文本/g,
    /清除我的选择/g,
    /Clear my choice/gi
  ];

  const SELECT_PLACEHOLDER_RE =
    /^(?:\?+|请选择.*|选择\.\.\.|选择答案|请选择答案|--+|—+|select\b.*|choose\b.*)$/i;

  function isSelectPlaceholderText(text) {
    const t = String(text || '').trim();
    return !t || SELECT_PLACEHOLDER_RE.test(t);
  }

  function isSelectUnselected(selectEl) {
    if (!selectEl || selectEl.selectedIndex < 0) return true;
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    const selectedText = selectedOpt?.textContent?.trim() || '';
    if (isSelectPlaceholderText(selectedText)) return true;
    if (selectEl.selectedIndex === 0 && (selectEl.value === '' || selectEl.value === '?')) {
      return true;
    }
    return false;
  }

  function showToast(message, durationMs = 2400) {
    let toast = document.getElementById('cvh-toast-banner');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'cvh-toast-banner';
      toast.className = 'cvh-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    requestAnimationFrame(() => {
      toast.classList.add('cvh-toast-show');
    });
    clearTimeout(toast.__cvhTimer);
    toast.__cvhTimer = setTimeout(() => {
      toast.classList.remove('cvh-toast-show');
    }, durationMs);
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function isFlagOrSystemControl(el) {
    if (!el || el.closest('.cvh-inline-bar')) return true;
    if (el.disabled || el.readOnly) return true;
    const name = (el.getAttribute('name') || '').toLowerCase();
    const id = (el.getAttribute('id') || '').toLowerCase();
    if (
      name.includes('sequencecheck') ||
      name.includes(':flagged') ||
      name.includes('_flagged') ||
      id.includes('flagged')
    ) {
      return true;
    }
    return false;
  }

  function isClearChoiceRadio(el) {
    const val = (el.getAttribute('value') || '').trim();
    if (val === '-1') return true;
    const id = el.getAttribute('id');
    if (id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl && /清除我的选择|clear my choice/i.test(lbl.textContent || '')) {
        return true;
      }
    }
    const parentLabel = el.closest('label');
    if (parentLabel && /清除我的选择|clear my choice/i.test(parentLabel.textContent || '')) {
      return true;
    }
    return false;
  }

  function hasPrecedingEqualsSign(ctrl, contentRoot) {
    let cur = ctrl;
    let hops = 0;
    while (cur && cur !== contentRoot && hops < 4) {
      let prev = cur.previousSibling;
      while (prev) {
        const txt = (prev.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt) {
          return txt.endsWith('=');
        }
        prev = prev.previousSibling;
      }
      cur = cur.parentElement;
      hops++;
    }
    return false;
  }

  function inferDependentVariableFromText(text) {
    const s = String(text || '');
    const fracDeriv = /\\(?:d|t)?frac\s*\{\s*d\s*([A-Za-z])\s*\}\s*\{\s*d\s*[A-Za-z]\s*\}/.exec(s);
    if (fracDeriv) return fracDeriv[1];
    const slashDeriv = /\bd\s*([A-Za-z])\s*\/\s*d\s*[A-Za-z]\b/.exec(s);
    if (slashDeriv) return slashDeriv[1];
    if (/\by\s*(?:'|\\prime|\^\{?\\prime\}?)/.test(s) || /\by\s*\(\s*-?\d/.test(s)) {
      return 'y';
    }
    const primeVar = /\b([A-Za-z])\s*(?:'|\\prime)/.exec(s);
    if (primeVar && !/^[fghFGH]$/.test(primeVar[1])) {
      return primeVar[1];
    }
    return 'y';
  }

  function detectEquationInput(ctrl, contentRoot) {
    // If "=" is already printed right before this box (e.g. "y = [____]"), it is an expression slot, NOT full equation
    if (hasPrecedingEqualsSign(ctrl, contentRoot)) {
      return false;
    }

    // 1. Walk forward from ctrl (and its immediate inline wrapper if wrapped in a <span>) looking for "help (equations)"
    let anchor = ctrl;
    for (let up = 0; up < 3 && anchor && anchor !== contentRoot; up++) {
      let sib = anchor.nextSibling;
      let steps = 0;
      while (sib && steps < 5) {
        if (sib.nodeType === 1) {
          const txt = (sib.textContent || '').trim();
          const href = (sib.getAttribute?.('href') || '').toLowerCase();
          if (/help\s*\(\s*equations?\s*\)|方程帮助/i.test(txt) || href.includes('equation')) {
            return true;
          }
          const innerLink = sib.querySelector?.('a');
          if (innerLink) {
            const lTxt = (innerLink.textContent || '').trim();
            const lHref = (innerLink.getAttribute('href') || '').toLowerCase();
            if (/help\s*\(\s*equations?\s*\)|方程帮助/i.test(lTxt) || lHref.includes('equation')) {
              return true;
            }
          }
          if (sib.tagName === 'INPUT' || sib.tagName === 'SELECT' || sib.tagName === 'BR') break;
          steps++;
        } else if (sib.nodeType === 3 && sib.textContent.trim()) {
          if (/help\s*\(\s*equations?\s*\)|方程帮助/i.test(sib.textContent)) return true;
          steps++;
        }
        sib = sib.nextSibling;
      }
      anchor = anchor.parentElement;
    }

    // 2. Fallback: question mentions help (equations) anywhere and this input has no preceding "="
    const hasEqHelpInQuestion =
      /help\s*\(\s*equations?\s*\)/i.test(contentRoot.textContent || '') ||
      Array.from(contentRoot.querySelectorAll('a')).some((a) => {
        const txt = (a.textContent || '').trim();
        const href = (a.getAttribute('href') || '').toLowerCase();
        return /help\s*\(\s*equations?\s*\)/i.test(txt) || href.includes('equation');
      });
    if (hasEqHelpInQuestion) {
      return true;
    }

    return false;
  }

  function isAnyAnswerControl(el) {
    if (isFlagOrSystemControl(el)) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'radio') {
        return !isClearChoiceRadio(el) && isElementVisible(el);
      }
      if (type === 'checkbox') {
        return isElementVisible(el);
      }
      if (IGNORED_TEXT_INPUT_TYPES.has(type)) return false;
      return isElementVisible(el);
    }
    if (tag === 'textarea' || tag === 'select') {
      return isElementVisible(el);
    }
    return false;
  }

  function collectQuestionContainers() {
    // Strategy 1: Standard Moodle / ClassViva .que blocks
    const queNodes = Array.from(document.querySelectorAll('.que'));
    const validQue = queNodes.filter((q) => {
      const scope = q.querySelector('.formulation') || q;
      return Array.from(scope.querySelectorAll('input, textarea, select')).some(isAnyAnswerControl);
    });
    if (validQue.length > 0) {
      return validQue.map((q) => ({
        root: q,
        contentRoot: q.querySelector('.formulation') || q.querySelector('.content') || q
      }));
    }

    // Strategy 2: Standalone .formulation cards
    const formulations = Array.from(document.querySelectorAll('.formulation')).filter((f) =>
      Array.from(f.querySelectorAll('input, textarea, select')).some(isAnyAnswerControl)
    );
    if (formulations.length > 0) {
      return formulations.map((f) => ({ root: f.parentElement || f, contentRoot: f }));
    }

    // Strategy 3: Pure WeBWorK / generic problem blocks
    const generic = Array.from(
      document.querySelectorAll('#problemMainForm .problem-content, .problem-content, .problem')
    ).filter((node) => Array.from(node.querySelectorAll('input, textarea, select')).some(isAnyAnswerControl));
    if (generic.length > 0) {
      return generic.map((node) => ({ root: node, contentRoot: node }));
    }

    // Strategy 4: Fallback whole main/form area if inputs exist
    const mainArea =
      document.querySelector('#responseform, form#problemMainForm, main, [role="main"]') || document.body;
    const inputs = Array.from(mainArea.querySelectorAll('input, textarea, select')).filter(isAnyAnswerControl);
    if (inputs.length > 0) {
      return [{ root: mainArea, contentRoot: mainArea }];
    }

    return [];
  }

  function readQuestionTitle(root, fallbackIndex) {
    const titleEl =
      root.querySelector('.info h3.no, .info .no, .qno, h3.no') ||
      root.querySelector('h2, h3, h4');
    if (titleEl) {
      const raw = titleEl.textContent.replace(/\s+/g, ' ').trim();
      if (raw && raw.length <= 40) return raw;
    }
    return `试题 ${fallbackIndex}`;
  }

  function inferOptionLetter(ctrl, idx) {
    const fallback = String.fromCharCode(65 + (idx % 26));
    // Check explicit value like "A".."H" or "B0" (Be careful: WeBWorK uses B0, B1, A0 -> index-based!)
    const val = (ctrl.getAttribute('value') || '').trim();
    if (/^[A-Z]$/i.test(val)) {
      return val.toUpperCase();
    }

    // Inspect immediate sibling text or associated label for leading "A." / "a." / "(A)"
    let probeText = '';
    const id = ctrl.getAttribute('id');
    if (id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl) probeText = lbl.textContent || '';
    }
    if (!probeText && ctrl.parentElement) {
      const next = ctrl.nextSibling;
      if (next) {
        probeText = (next.textContent || '') + ' ' + (next.nextSibling?.textContent || '');
      }
      if (!probeText.trim()) {
        probeText = ctrl.parentElement.textContent || '';
      }
    }
    const m = /^\s*\(?([A-Za-z])\)?[.)、:：\s]/.exec(probeText);
    if (m) {
      return m[1].toUpperCase();
    }
    return fallback;
  }

  function isFormulaAltImage(img) {
    const cls = (img.className || '').toLowerCase();
    const src = (img.getAttribute('src') || '').toLowerCase();
    const alt = (img.getAttribute('alt') || '').trim();
    return Boolean(
      alt && (cls.includes('tex') || cls.includes('math') || src.includes('tex') || src.includes('mimetex'))
    );
  }

  function findQuestionVisualElements(contentRoot) {
    const visuals = [];
    const candidates = Array.from(contentRoot.querySelectorAll('img, canvas, svg'));

    for (const el of candidates) {
      if (el.closest('.cvh-inline-bar, mjx-container, .MathJax, .MathJax_Display, .katex, button')) {
        continue;
      }
      const tag = el.tagName.toLowerCase();
      if (tag === 'img') {
        if (isFormulaAltImage(el)) continue;
        const rect = el.getBoundingClientRect();
        const w = Math.max(rect.width, el.naturalWidth || 0, Number(el.getAttribute('width')) || 0);
        const h = Math.max(rect.height, el.naturalHeight || 0, Number(el.getAttribute('height')) || 0);
        if (w < 48 || h < 36) continue;
        visuals.push(el);
      } else if (tag === 'canvas') {
        const rect = el.getBoundingClientRect();
        const w = Math.max(rect.width, el.width || 0);
        const h = Math.max(rect.height, el.height || 0);
        if (w < 48 || h < 36) continue;
        visuals.push(el);
      } else if (tag === 'svg') {
        const rect = el.getBoundingClientRect();
        if (rect.width < 64 || rect.height < 48) continue;
        visuals.push(el);
      }
      if (visuals.length >= 4) break;
    }

    return visuals;
  }

  function drawDrawableToDataUrl(drawable, srcW, srcH) {
    const MAX_DIM = 900;
    const scale = Math.min(1, MAX_DIM / Math.max(srcW || 1, srcH || 1));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(drawable, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  }

  async function captureVisualElement(el, label) {
    const tag = el.tagName.toLowerCase();

    if (tag === 'canvas') {
      try {
        const dataUrl = drawDrawableToDataUrl(el, el.width || 300, el.height || 200);
        return { label, mimeType: 'image/png', dataUrl };
      } catch {
        return null;
      }
    }

    if (tag === 'svg') {
      try {
        const xml = new XMLSerializer().serializeToString(el);
        const svgBlob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(svgBlob);
        try {
          const img = new Image();
          await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
          });
          const rect = el.getBoundingClientRect();
          const dataUrl = drawDrawableToDataUrl(img, rect.width || 300, rect.height || 200);
          return { label, mimeType: 'image/png', dataUrl };
        } finally {
          URL.revokeObjectURL(url);
        }
      } catch {
        return null;
      }
    }

    if (tag === 'img') {
      const src = el.currentSrc || el.src;
      if (!src) return null;
      if (src.startsWith('data:image/')) {
        const mimeMatch = /^data:([^;]+);base64,/.exec(src);
        return { label, mimeType: mimeMatch ? mimeMatch[1] : 'image/png', dataUrl: src };
      }

      // 1. Try direct canvas draw if same-origin / CORS clean
      if (el.complete && el.naturalWidth > 0) {
        try {
          const dataUrl = drawDrawableToDataUrl(el, el.naturalWidth, el.naturalHeight);
          return { label, mimeType: 'image/png', dataUrl };
        } catch {
          // Tainted canvas -> fall through to background fetch
        }
      }

      // 2. Ask service worker to fetch image bytes bypassing CORS
      try {
        const resp = await chrome.runtime.sendMessage({
          type: 'CVH_FETCH_IMAGE_DATA_URL',
          url: src
        });
        if (resp?.ok && resp.data?.dataUrl) {
          return { label, mimeType: resp.data.mimeType, dataUrl: resp.data.dataUrl };
        }
      } catch {
        // ignore
      }
    }

    return null;
  }

  function convertMathToLatexInClone(clone) {
    const converter = globalThis.ClassVivaMathML;

    // 1. MathJax v2: <script type="math/tex"> and <script type="math/tex; mode=display">
    const texScripts = Array.from(clone.querySelectorAll('script[type^="math/tex"]'));
    for (const script of texScripts) {
      const type = (script.getAttribute('type') || '').toLowerCase();
      const tex = (script.textContent || '').trim();
      const wrapped = type.includes('display') ? ` $$${tex}$$ ` : ` $${tex}$ `;
      script.replaceWith(document.createTextNode(wrapped));
    }

    clone
      .querySelectorAll(
        '.MathJax, .MathJax_Display, .MathJax_Preview, .MathJax_CHTML, .MJX_Assistive_MathML, span[id^="MathJax-Element-"]'
      )
      .forEach((el) => el.remove());

    // 2. KaTeX blocks
    const katexBlocks = Array.from(clone.querySelectorAll('.katex-display, .katex'));
    for (const block of katexBlocks) {
      if (!clone.contains(block)) continue;
      const ann = block.querySelector('annotation[encoding="application/x-tex"]');
      if (ann && ann.textContent) {
        const isDisplay = block.classList.contains('katex-display');
        const tex = ann.textContent.trim();
        block.replaceWith(document.createTextNode(isDisplay ? ` $$${tex}$$ ` : ` $${tex}$ `));
      }
    }

    // 3. MathJax v3: <mjx-container>
    const mjxContainers = Array.from(clone.querySelectorAll('mjx-container'));
    for (const container of mjxContainers) {
      const ann = container.querySelector('annotation[encoding="application/x-tex"]');
      const isDisplay = container.getAttribute('display') === 'true';
      let tex = '';
      if (ann && ann.textContent) {
        tex = ann.textContent.trim();
      } else {
        const mathNode =
          container.querySelector('mjx-assistive-mml math') || container.querySelector('math');
        if (mathNode && converter) {
          tex = converter.mathMLToLatex(mathNode);
        } else {
          tex = (container.getAttribute('aria-label') || container.textContent || '').trim();
        }
      }
      if (tex) {
        container.replaceWith(document.createTextNode(isDisplay ? ` $$${tex}$$ ` : ` $${tex}$ `));
      }
    }

    // 4. Standalone <math>
    const standaloneMath = Array.from(clone.querySelectorAll('math'));
    for (const mathNode of standaloneMath) {
      if (!clone.contains(mathNode)) continue;
      const tex = converter ? converter.mathMLToLatex(mathNode) : mathNode.textContent.trim();
      if (tex) {
        mathNode.replaceWith(document.createTextNode(` $${tex}$ `));
      }
    }

    // 5. Image-rendered TeX fallback
    const texImgs = Array.from(clone.querySelectorAll('img[alt]'));
    for (const img of texImgs) {
      if (isFormulaAltImage(img)) {
        const alt = (img.getAttribute('alt') || '').trim();
        img.replaceWith(document.createTextNode(` $${alt}$ `));
      }
    }
  }

  function stripTrailingFeedbackLines(lines) {
    const markerIdx = lines.findIndex(
      (line) =>
        line.startsWith('是次提交的结果') ||
        line.startsWith('Results for this submission') ||
        (line.includes('已输入') && line.includes('输入预览') && line.includes('正确答案'))
    );
    if (markerIdx > 0) {
      const head = lines.slice(0, markerIdx);
      if (
        head.some(
          (line) =>
            line.includes('[[INPUT_') || line.includes('[[CHOICE_') || line.includes('[[MULTI_')
        )
      ) {
        return head;
      }
    }
    return lines;
  }

  function extractFormattedText(contentRoot) {
    const clone = contentRoot.cloneNode(true);

    // Strip safe non-question elements only
    clone
      .querySelectorAll(
        '.cvh-inline-bar, .accesshide, .sr-only, style, noscript, button, input[type="button"], input[type="submit"], input[type="reset"], input[type="hidden"]'
      )
      .forEach((el) => el.remove());

    // Replace marked visual diagrams with [图1], [图2] placeholders at exact DOM position
    for (const vis of Array.from(clone.querySelectorAll('[data-cvh-img-label]'))) {
      const lbl = vis.getAttribute('data-cvh-img-label');
      vis.replaceWith(document.createTextNode(` [${lbl}] `));
    }

    // Replace radio & checkbox controls with option markers + group slot headers
    for (const choiceCtrl of Array.from(clone.querySelectorAll('[data-cvh-opt-code]'))) {
      const optCode = choiceCtrl.getAttribute('data-cvh-opt-code');
      const headSlot = choiceCtrl.getAttribute('data-cvh-group-head');
      const headKind = choiceCtrl.getAttribute('data-cvh-group-kind');
      let prefix = '';
      if (headSlot) {
        prefix =
          headKind === 'checkbox'
            ? `\n[[${headSlot}]]（多选题，输出所有正确选项字母并用逗号分隔，如 A,C）：\n`
            : `\n[[${headSlot}]]（单选题，只输出单个正确选项字母，如 B）：\n`;
      }
      choiceCtrl.replaceWith(document.createTextNode(`${prefix}[选项 ${optCode}] `));
    }

    // Remove any leftover clear-choice radios
    clone.querySelectorAll('input[type="radio"], input[type="checkbox"]').forEach((el) => el.remove());

    // Replace tagged text/select answer controls with inline slot markers [[INPUT_k]]
    for (const ctrl of Array.from(clone.querySelectorAll('[data-cvh-slot-key]'))) {
      const slotKey = ctrl.getAttribute('data-cvh-slot-key');
      ctrl.replaceWith(document.createTextNode(` [[${slotKey}]] `));
    }

    convertMathToLatexInClone(clone);

    clone.querySelectorAll('script').forEach((el) => el.remove());

    clone.querySelectorAll('td, th').forEach((cell) => {
      cell.appendChild(document.createTextNode(' '));
    });
    clone.querySelectorAll('br').forEach((br) => br.replaceWith(document.createTextNode('\n')));
    clone.querySelectorAll('p, div, li, tr, label, h1, h2, h3, h4, h5, h6').forEach((block) => {
      block.appendChild(document.createTextNode('\n'));
    });

    let text = clone.textContent || '';
    for (const pattern of BOILERPLATE_PATTERNS) {
      text = text.replace(pattern, '');
    }

    const cleanedLines = stripTrailingFeedbackLines(
      text
        .split('\n')
        .map((line) => line.replace(/[ \t\u00A0]+/g, ' ').trim())
        .filter((line) => line.length > 0)
    );

    if (cleanedLines.length > 0) {
      return cleanedLines.join('\n');
    }

    return (contentRoot.innerText || contentRoot.textContent || '').trim();
  }

  async function scanPageQuestions(includeImages = true) {
    // Clear previous temporary attributes inside document so re-scans stay clean
    document
      .querySelectorAll(
        '[data-cvh-slot], [data-cvh-slot-key], [data-cvh-radio-group], [data-cvh-check-group], [data-cvh-opt-code], [data-cvh-group-head], [data-cvh-group-kind], [data-cvh-img-label]'
      )
      .forEach((el) => {
        el.removeAttribute('data-cvh-slot');
        el.removeAttribute('data-cvh-slot-key');
        el.removeAttribute('data-cvh-radio-group');
        el.removeAttribute('data-cvh-check-group');
        el.removeAttribute('data-cvh-opt-code');
        el.removeAttribute('data-cvh-group-head');
        el.removeAttribute('data-cvh-group-kind');
        el.removeAttribute('data-cvh-img-label');
      });

    const containers = collectQuestionContainers();
    const questions = [];

    for (let idx = 0; idx < containers.length; idx++) {
      const { root, contentRoot } = containers[idx];
      const index = idx + 1;
      const questionId = `Q${index}`;
      root.setAttribute('data-cvh-qid', questionId);

      const allControls = Array.from(contentRoot.querySelectorAll('input, textarea, select')).filter(
        isAnyAnswerControl
      );

      const inputs = [];
      const selectOptions = [];
      const radioGroups = new Map();
      let checkboxList = [];
      let textCounter = 0;
      let choiceCounter = 0;

      for (const ctrl of allControls) {
        const tag = ctrl.tagName.toLowerCase();
        const type = tag === 'input' ? (ctrl.getAttribute('type') || 'text').toLowerCase() : tag;

        if (type === 'radio') {
          const groupName = ctrl.getAttribute('name') || `__radio_${questionId}`;
          if (!radioGroups.has(groupName)) {
            radioGroups.set(groupName, []);
          }
          radioGroups.get(groupName).push(ctrl);
        } else if (type === 'checkbox') {
          checkboxList.push(ctrl);
        } else {
          textCounter++;
          const slotKey = `INPUT_${textCounter}`;
          const fullKey = `${questionId}::${slotKey}`;
          ctrl.setAttribute('data-cvh-slot', fullKey);
          ctrl.setAttribute('data-cvh-slot-key', slotKey);

          const kind =
            tag === 'select'
              ? 'select'
              : detectEquationInput(ctrl, contentRoot)
                ? 'equation'
                : 'text';
          let currentValue = ctrl.value || '';
          if (kind === 'select') {
            if (isSelectUnselected(ctrl)) {
              currentValue = '';
            } else {
              const selectedText = ctrl.options[ctrl.selectedIndex]?.textContent?.trim() || '';
              currentValue = selectedText || ctrl.value || '';
            }
          }

          inputs.push({
            slotKey,
            fullKey,
            kind,
            tag,
            name: ctrl.getAttribute('name') || '',
            currentValue
          });

          if (kind === 'select') {
            const opts = Array.from(ctrl.options)
              .map((o) => o.textContent.trim())
              .filter((t) => !isSelectPlaceholderText(t));
            selectOptions.push({ slotKey, options: opts });
          }
        }
      }

      // Process radio groups -> CHOICE_1, CHOICE_2...
      for (const [, radios] of radioGroups.entries()) {
        choiceCounter++;
        const slotKey = `CHOICE_${choiceCounter}`;
        const fullKey = `${questionId}::${slotKey}`;
        const usedCodes = new Set();
        const optCodes = [];
        let checkedCode = '';

        radios.forEach((r, rIdx) => {
          let code = inferOptionLetter(r, rIdx);
          if (usedCodes.has(code)) {
            code = String.fromCharCode(65 + (rIdx % 26));
          }
          usedCodes.add(code);
          optCodes.push(code);

          r.setAttribute('data-cvh-radio-group', fullKey);
          r.setAttribute('data-cvh-opt-code', code);
          if (rIdx === 0) {
            r.setAttribute('data-cvh-group-head', slotKey);
            r.setAttribute('data-cvh-group-kind', 'radio');
          }
          if (r.checked) {
            checkedCode = code;
          }
        });

        inputs.push({
          slotKey,
          fullKey,
          kind: 'radio',
          tag: 'input',
          options: optCodes,
          currentValue: checkedCode
        });
      }

      // Process checkbox group -> MULTI_1
      if (checkboxList.length > 0) {
        const slotKey = 'MULTI_1';
        const fullKey = `${questionId}::${slotKey}`;
        const usedCodes = new Set();
        const optCodes = [];
        const checkedCodes = [];

        checkboxList.forEach((cb, cIdx) => {
          let code = inferOptionLetter(cb, cIdx);
          if (usedCodes.has(code)) {
            code = String.fromCharCode(65 + (cIdx % 26));
          }
          usedCodes.add(code);
          optCodes.push(code);

          cb.setAttribute('data-cvh-check-group', fullKey);
          cb.setAttribute('data-cvh-opt-code', code);
          if (cIdx === 0) {
            cb.setAttribute('data-cvh-group-head', slotKey);
            cb.setAttribute('data-cvh-group-kind', 'checkbox');
          }
          if (cb.checked) {
            checkedCodes.push(code);
          }
        });

        inputs.push({
          slotKey,
          fullKey,
          kind: 'checkbox',
          tag: 'input',
          options: optCodes,
          currentValue: checkedCodes.join(',')
        });
      }

      // Detect and capture diagrams / images inside the question
      const visualEls = findQuestionVisualElements(contentRoot);
      visualEls.forEach((vis, vIdx) => {
        vis.setAttribute('data-cvh-img-label', `图${vIdx + 1}`);
      });

      const title = readQuestionTitle(root, index);
      const text = extractFormattedText(contentRoot);
      const inferredVar = inferDependentVariableFromText(text);
      const hasEqHelpText = /help\s*\(\s*equations?\s*\)/i.test(text);

      // Second-pass upgrade using extracted text context so wrapped inputs NEVER miss equation mode
      for (const inp of inputs) {
        if (inp.kind === 'text' && hasEqHelpText) {
          const marker = `[[${inp.slotKey}]]`;
          const pos = text.indexOf(marker);
          const before = pos !== -1 ? text.slice(Math.max(0, pos - 24), pos).trim() : '';
          const after = pos !== -1 ? text.slice(pos + marker.length, pos + marker.length + 40).trim() : '';
          if (
            /^help\s*\(\s*equations?\s*\)/i.test(after) ||
            (!before.endsWith('=') && !before.endsWith('=$'))
          ) {
            inp.kind = 'equation';
          }
        }
        if (inp.kind === 'equation') {
          inp.expectedVar = inferredVar;
        }
      }

      const images = [];
      if (includeImages && visualEls.length > 0) {
        for (let vIdx = 0; vIdx < visualEls.length; vIdx++) {
          const captured = await captureVisualElement(visualEls[vIdx], `图${vIdx + 1}`);
          if (captured) {
            images.push(captured);
          }
        }
      }

      questions.push({
        id: questionId,
        index,
        title,
        text,
        inputs,
        selectOptions,
        images,
        imageCount: visualEls.length
      });
    }

    return {
      pageTitle: document.title || 'ClassViva',
      url: window.location.href,
      questions
    };
  }

  function setNativeControlValue(ctrl, rawValue) {
    const val = String(rawValue ?? '');
    const tag = ctrl.tagName.toLowerCase();

    if (tag === 'select') {
      const validOpts = Array.from(ctrl.options).filter(
        (opt) => !isSelectPlaceholderText(opt.textContent)
      );
      const rawTrim = val.trim();
      if (!rawTrim || isSelectPlaceholderText(rawTrim)) {
        return false;
      }
      const normalized = rawTrim.toLowerCase();
      const compact = (s) =>
        String(s || '')
          .trim()
          .toLowerCase()
          .replace(/[\s\u00A0.,，。、;；:：'"“”‘’()（）[\]【】]/g, '');
      const targetCompact = compact(rawTrim);

      let matched =
        validOpts.find(
          (opt) =>
            opt.textContent.trim().toLowerCase() === normalized ||
            opt.value.trim().toLowerCase() === normalized
        ) ||
        validOpts.find(
          (opt) =>
            compact(opt.textContent) === targetCompact ||
            (opt.value.trim() && compact(opt.value) === targetCompact)
        );

      if (!matched && targetCompact.length >= 2) {
        const partialMatches = validOpts.filter((opt) => {
          const optCompact = compact(opt.textContent);
          return optCompact.includes(targetCompact) || targetCompact.includes(optCompact);
        });
        if (partialMatches.length === 1) {
          matched = partialMatches[0];
        }
      }

      if (!matched) {
        return false;
      }
      ctrl.value = matched.value;
    } else if (tag === 'textarea') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(ctrl, val);
      else ctrl.value = val;
    } else {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(ctrl, val);
      else ctrl.value = val;
    }

    ctrl.dispatchEvent(new Event('input', { bubbles: true }));
    ctrl.dispatchEvent(new Event('change', { bubbles: true }));
    ctrl.dispatchEvent(new Event('blur', { bubbles: true }));
    ctrl.classList.add('cvh-filled');
    return true;
  }

  function applyRadioGroupChoice(fullKey, rawValue) {
    const targetCode = String(rawValue ?? '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!targetCode) return false;

    const radios = Array.from(
      document.querySelectorAll(`[data-cvh-radio-group="${CSS.escape(fullKey)}"]`)
    );
    const match =
      radios.find((r) => (r.getAttribute('data-cvh-opt-code') || '').toUpperCase() === targetCode) ||
      (/^\d+$/.test(targetCode) ? radios[Number(targetCode) - 1] : null);

    if (!match) return false;
    match.click();
    match.checked = true;
    match.dispatchEvent(new Event('input', { bubbles: true }));
    match.dispatchEvent(new Event('change', { bubbles: true }));
    match.classList.add('cvh-choice-filled');
    return true;
  }

  function applyCheckboxGroupChoices(fullKey, rawValue) {
    const wanted = new Set(
      String(rawValue ?? '')
        .toUpperCase()
        .split(/[\s,，;；|]+/)
        .map((s) => s.replace(/[^A-Z0-9]/g, ''))
        .filter(Boolean)
    );
    if (wanted.size === 0) return false;

    const boxes = Array.from(
      document.querySelectorAll(`[data-cvh-check-group="${CSS.escape(fullKey)}"]`)
    );
    if (boxes.length === 0) return false;

    let touched = false;
    for (const box of boxes) {
      const code = (box.getAttribute('data-cvh-opt-code') || '').toUpperCase();
      const shouldCheck = wanted.has(code);
      if (Boolean(box.checked) !== shouldCheck) {
        box.click();
        box.checked = shouldCheck;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (shouldCheck) {
        box.classList.add('cvh-choice-filled');
        touched = true;
      }
    }
    return touched;
  }

  async function writePageClipboard(text) {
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
      if (!ok) throw new Error('复制失败');
      return true;
    }
  }

  async function fillAnswersBatch(items, options = {}) {
    const { scrollToFirst = false } = options;
    const ops = [];

    for (const item of items) {
      const answers = item.answers || {};
      for (const [slotKey, value] of Object.entries(answers)) {
        if (value === undefined || value === null || String(value).trim() === '') continue;
        const fullKey = `${item.questionId}::${slotKey}`;

        if (slotKey.startsWith('CHOICE_')) {
          ops.push({ mode: 'radio', fullKey, slotKey, value: String(value), questionId: item.questionId });
          continue;
        }
        if (slotKey.startsWith('MULTI_')) {
          ops.push({ mode: 'checkbox', fullKey, slotKey, value: String(value), questionId: item.questionId });
          continue;
        }

        const ctrl = document.querySelector(`[data-cvh-slot="${CSS.escape(fullKey)}"]`);
        if (ctrl) {
          ops.push({ mode: 'text', ctrl, slotKey, value: String(value), questionId: item.questionId });
        }
      }
    }

    const BATCH = 15;
    const touchedQuestions = new Set();
    const unmatchedSlots = [];
    let filledCount = 0;
    let firstEl = null;

    for (let i = 0; i < ops.length; i += BATCH) {
      const batch = ops.slice(i, i + BATCH);
      await new Promise((resolve) =>
        requestAnimationFrame(() => {
          for (const op of batch) {
            if (op.mode === 'radio') {
              if (applyRadioGroupChoice(op.fullKey, op.value)) {
                filledCount++;
                touchedQuestions.add(op.questionId);
                firstEl ||= document.querySelector(
                  `[data-cvh-radio-group="${CSS.escape(op.fullKey)}"]`
                );
              } else {
                unmatchedSlots.push(`${op.questionId}::${op.slotKey}`);
              }
            } else if (op.mode === 'checkbox') {
              if (applyCheckboxGroupChoices(op.fullKey, op.value)) {
                filledCount++;
                touchedQuestions.add(op.questionId);
                firstEl ||= document.querySelector(
                  `[data-cvh-check-group="${CSS.escape(op.fullKey)}"]`
                );
              } else {
                unmatchedSlots.push(`${op.questionId}::${op.slotKey}`);
              }
            } else if (op.ctrl) {
              if (setNativeControlValue(op.ctrl, op.value)) {
                filledCount++;
                touchedQuestions.add(op.questionId);
                firstEl ||= op.ctrl;
              } else {
                unmatchedSlots.push(`${op.questionId}::${op.slotKey}`);
              }
            }
          }
          resolve();
        })
      );
      if (globalThis.scheduler?.yield) {
        await globalThis.scheduler.yield();
      }
    }

    if (scrollToFirst && firstEl) {
      firstEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    return {
      filledInputs: filledCount,
      expectedInputs: ops.length,
      filledQuestions: touchedQuestions.size,
      unmatchedSlots
    };
  }

  function formatSingleCopyPrompt(question) {
    const slots = question.inputs.map((i) => i.slotKey).join(', ');
    return [
      '请给出以下 ClassViva 题目的精确答案（填空用英文半角 WeBWorK 语法显式写 *；单选只给选项大写字母如 B）：',
      `题目：${question.title}（控件：${slots}）`,
      '',
      question.text
    ].join('\n');
  }

  async function injectInlineButtons(preScanned) {
    const scan = preScanned || (await scanPageQuestions(false));
    if (scan.questions.length === 0) return;

    const BATCH = 10;
    for (let i = 0; i < scan.questions.length; i += BATCH) {
      const batch = scan.questions.slice(i, i + BATCH);
      await new Promise((resolve) =>
        requestAnimationFrame(() => {
          for (const q of batch) {
            const root = document.querySelector(`[data-cvh-qid="${CSS.escape(q.id)}"]`);
            if (!root) continue;
            const target = root.querySelector('.formulation') || root;
            const existingBar = target.querySelector('.cvh-inline-bar');
            if (existingBar) {
              if (existingBar.getAttribute('data-cvh-instance') === INSTANCE_ID) {
                continue;
              }
              existingBar.remove();
            }

            const bar = document.createElement('div');
            bar.className = 'cvh-inline-bar';
            bar.setAttribute('data-cvh-instance', INSTANCE_ID);

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'cvh-btn';
            copyBtn.textContent = '复制题目(LaTeX)';
            copyBtn.addEventListener('click', async () => {
              const latestScan = await scanPageQuestions(false);
              const latest = latestScan.questions.find((item) => item.id === q.id) || q;
              try {
                await writePageClipboard(formatSingleCopyPrompt(latest));
                showToast(`已复制 ${latest.title}（含 LaTeX 公式）`);
              } catch {
                showToast('复制失败，请检查剪贴板权限');
              }
            });

            const solveBtn = document.createElement('button');
            solveBtn.type = 'button';
            solveBtn.className = 'cvh-btn cvh-btn-primary';
            solveBtn.textContent = 'AI 求解并填入';

            const statusPill = document.createElement('span');
            statusPill.className = 'cvh-status-pill';
            statusPill.setAttribute('aria-live', 'polite');

            solveBtn.addEventListener('click', async () => {
              const latestScan = await scanPageQuestions(true);
              const latest = latestScan.questions.find((item) => item.id === q.id) || q;
              solveBtn.disabled = true;
              solveBtn.textContent = '求解中...';
              statusPill.textContent = '';
              statusPill.removeAttribute('data-tone');

              try {
                const resp = await chrome.runtime.sendMessage({
                  type: 'CVH_SOLVE_ONE_FROM_PAGE',
                  question: latest
                });
                if (!resp?.ok) {
                  throw new Error(resp?.error || '求解失败，请先点击浏览器右上角插件图标配置 API');
                }
                const fillRes = await fillAnswersBatch([
                  { questionId: latest.id, answers: resp.result.answers }
                ]);
                statusPill.dataset.tone = 'ok';
                statusPill.textContent = `已自动填好 ${fillRes.filledInputs} 项`;
                showToast(`${latest.title} 已填好 ${fillRes.filledInputs} 项`);
              } catch (err) {
                statusPill.dataset.tone = 'err';
                statusPill.textContent = err instanceof Error ? err.message : String(err);
              } finally {
                solveBtn.disabled = false;
                solveBtn.textContent = 'AI 求解并填入';
              }
            });

            const panelBtn = document.createElement('button');
            panelBtn.type = 'button';
            panelBtn.className = 'cvh-btn';
            panelBtn.textContent = '侧边栏';
            panelBtn.addEventListener('click', async () => {
              try {
                await chrome.runtime.sendMessage({ type: 'CVH_OPEN_SIDE_PANEL' });
              } catch {
                showToast('请点击浏览器工具栏上的插件图标打开侧边栏');
              }
            });

            bar.append(copyBtn, solveBtn, panelBtn, statusPill);
            target.appendChild(bar);
          }
          resolve();
        })
      );
      if (globalThis.scheduler?.yield) {
        await globalThis.scheduler.yield();
      }
    }
  }

  async function waitForMathSettled(maxWaitMs = 900) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const pendingV2 = document.querySelectorAll('.MathJax_Preview:not(:empty)').length;
      const renderedV2 = document.querySelectorAll('.MathJax, .MathJax_CHTML').length;
      const pendingV3 = document.querySelectorAll('mjx-container').length;
      if (pendingV2 === 0 || renderedV2 > 0 || pendingV3 > 0) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  async function triggerAllPreviews(questionIds = []) {
    const roots =
      questionIds.length > 0
        ? questionIds
            .map((qid) => document.querySelector(`[data-cvh-qid="${CSS.escape(qid)}"]`))
            .filter(Boolean)
        : Array.from(document.querySelectorAll('[data-cvh-qid]'));

    for (const root of roots) {
      const buttons = Array.from(
        root.querySelectorAll('button, input[type="button"], input[type="submit"]')
      );
      const previewBtn = buttons.find((btn) => {
        if (btn.closest('.cvh-inline-bar')) return false;
        const label = (btn.textContent || btn.value || '').trim();
        return label.includes('预览输入') || /preview/i.test(label);
      });
      if (previewBtn) {
        previewBtn.click();
        return { clicked: 1 };
      }
    }
    return { clicked: 0 };
  }

  function getControlLabel(el) {
    return (el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  }

  function hasAnyFilledAnswerOnPage() {
    const containers = collectQuestionContainers();
    if (containers.length === 0) {
      return { hasQuestions: false, filledControls: 0, totalControls: 0 };
    }

    let totalControls = 0;
    let filledControls = 0;
    const radioGroups = new Map();
    const checkGroups = new Map();

    for (const { contentRoot } of containers) {
      const ctrls = Array.from(contentRoot.querySelectorAll('input, textarea, select')).filter(
        isAnyAnswerControl
      );
      for (const ctrl of ctrls) {
        const tag = ctrl.tagName.toLowerCase();
        const type = tag === 'input' ? (ctrl.getAttribute('type') || 'text').toLowerCase() : tag;

        if (type === 'radio') {
          const g = ctrl.getAttribute('name') || '__radio';
          radioGroups.set(g, Boolean(radioGroups.get(g) || ctrl.checked));
        } else if (type === 'checkbox') {
          const g = ctrl.getAttribute('name') || '__check';
          checkGroups.set(g, Boolean(checkGroups.get(g) || ctrl.checked));
        } else if (tag === 'select') {
          totalControls++;
          if (!isSelectUnselected(ctrl)) {
            filledControls++;
          }
        } else {
          totalControls++;
          if (String(ctrl.value || '').trim().length > 0) {
            filledControls++;
          }
        }
      }
    }

    for (const checked of radioGroups.values()) {
      totalControls++;
      if (checked) filledControls++;
    }
    for (const checked of checkGroups.values()) {
      totalControls++;
      if (checked) filledControls++;
    }

    return {
      hasQuestions: containers.length > 0 && totalControls > 0,
      filledControls,
      totalControls
    };
  }

  async function waitAndClickConfirmationModal(originBtn, maxWaitMs = 2600) {
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 180));
      const modalCandidates = Array.from(
        document.querySelectorAll(
          '.modal.show .modal-footer button, .modal.in .modal-footer button, .modal-dialog button[data-action="save"], .modal-dialog .btn-primary, .moodle-dialogue-base:not(.moodle-dialogue-hidden) input[type="submit"], .moodle-dialogue-base:not(.moodle-dialogue-hidden) button, .confirmation-dialogue input[type="submit"], .confirmation-buttons .btn-primary'
        )
      ).filter((el) => el !== originBtn && !el.disabled && isElementVisible(el));

      const confirmBtn = modalCandidates.find((el) => {
        const lbl = getControlLabel(el);
        if (/取消|关闭|Cancel|No/i.test(lbl)) return false;
        return (
          /全部提交并结束|提交所有答案|提交|确认|开始|尝试|Submit|Confirm|Start|Yes/i.test(lbl) ||
          el.classList.contains('btn-primary') ||
          el.getAttribute('data-action') === 'save'
        );
      });

      if (confirmBtn) {
        setTimeout(() => confirmBtn.click(), 60);
        return true;
      }
    }
    return false;
  }

  /**
   * Step 1 of one-click solve-and-submit (v2.3):
   * On attempt.php, verify the page actually has filled answers (and optionally 100% full fill in queue mode),
   * then click the real form submit button ("保存答题..." or "下一页").
   */
  async function submitAttemptPageToSummary(options = {}) {
    const { requireFullFill = false } = options;
    const pathname = window.location.pathname;
    if (
      pathname.includes('/mod/quiz/review.php') ||
      pathname.includes('/mod/quiz/view.php') ||
      pathname.includes('/course/view.php')
    ) {
      return {
        action: 'not_attempt_page',
        message: '当前不是做题作答页，未执行提交。'
      };
    }

    // Hard anti-blank-submission guard
    const check = hasAnyFilledAnswerOnPage();
    if (!check.hasQuestions || check.filledControls === 0) {
      return {
        action: 'aborted_empty',
        message:
          '安全拦截：检测到当前做题页未填写任何有效答案（或题目尚未加载完），已阻止自动提交白卷！'
      };
    }

    if (requireFullFill && check.filledControls < check.totalControls) {
      return {
        action: 'aborted_partial',
        filledControls: check.filledControls,
        totalControls: check.totalControls,
        message: `安全拦截：网页仍有 ${check.totalControls - check.filledControls}/${check.totalControls} 个空未填有效答案（含未选下拉框或单选），已暂停队列防止提交残卷！`
      };
    }

    const allActionEls = Array.from(
      document.querySelectorAll(
        'button, input[type="submit"], input[type="button"], a.btn, a.mod_quiz-next-nav'
      )
    ).filter((el) => !el.closest('.cvh-inline-bar') && !el.disabled && isElementVisible(el));

    // Strictly prefer Moodle's real form submit button so all filled inputs are POSTed cleanly
    const formSubmitBtn =
      document.querySelector('#responseform input[type="submit"][name="next"]') ||
      document.querySelector('input[type="submit"][name="next"].mod_quiz-next-nav') ||
      document.querySelector('form input[type="submit"].mod_quiz-next-nav') ||
      allActionEls.find((el) => {
        const lbl = getControlLabel(el);
        if (/预览输入|标记试题|结束回顾|返回|Preview|Flag|Return/i.test(lbl)) return false;
        const isSubmitControl =
          el.tagName === 'BUTTON' ||
          (el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'button'));
        return (
          isSubmitControl &&
          /保存答题|结束测验|完成测验|提交测验|下一页|Finish attempt|Next page/i.test(lbl)
        );
      }) ||
      allActionEls.find((el) => {
        const lbl = getControlLabel(el);
        if (/预览输入|标记试题|结束回顾|返回|Preview|Flag|Return/i.test(lbl)) return false;
        return /保存答题|结束测验|完成测验|提交测验|Finish attempt/i.test(lbl);
      });

    if (!formSubmitBtn) {
      return {
        action: 'no_save_button',
        message: '本页题目已全部填好，但未找到网页「保存答题」按钮，请手动核对后提交。'
      };
    }

    const lbl = getControlLabel(formSubmitBtn) || '保存答题';
    setTimeout(() => formSubmitBtn.click(), 50);
    return {
      action: 'clicked_save_attempt',
      label: lbl
    };
  }

  /**
   * Step 2 of one-click solve-and-submit (v2.2):
   * On summary.php, click "全部提交并结束" and automatically confirm the Moodle modal dialog, then STOP.
   */
  async function clickFinalSubmitOnSummary() {
    const pathname = window.location.pathname;
    const allActionEls = Array.from(
      document.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn')
    ).filter((el) => !el.closest('.cvh-inline-bar') && !el.disabled && isElementVisible(el));

    const finalSubmitBtn =
      allActionEls.find((el) =>
        /全部提交并结束|提交所有答案并结束|提交全部并结束|Submit all and finish/i.test(
          getControlLabel(el)
        )
      ) ||
      (pathname.includes('/mod/quiz/summary.php')
        ? Array.from(
            document.querySelectorAll(
              'form[action*="processattempt.php"] button[type="submit"], form[action*="processattempt.php"] input[type="submit"]'
            )
          ).find((el) => isElementVisible(el) && !/返回|Return/i.test(getControlLabel(el)))
        : null);

    if (!finalSubmitBtn) {
      return {
        action: 'no_final_button',
        message: '未在当前页找到「全部提交并结束」按钮，请手动核对后提交。'
      };
    }

    finalSubmitBtn.click();
    const modalConfirmed = await waitAndClickConfirmationModal(finalSubmitBtn, 2800);
    return {
      action: 'final_submitted',
      label: '全部提交并结束',
      modalConfirmed,
      message: '已自动点击「全部提交并结束」完成交卷！'
    };
  }

  /* ---------------- Chapter Queue Mode Primitives (v2.3) ---------------- */

  function detectCurrentQuizCmid() {
    try {
      const u = new URL(window.location.href);
      if (u.pathname.includes('/mod/quiz/view.php')) {
        const id = u.searchParams.get('id');
        if (id) return id;
      }
      const cmid = u.searchParams.get('cmid');
      if (cmid) return cmid;
    } catch {
      // ignore
    }
    const bodyMatch = /\bcmid-(\d+)\b/.exec(document.body?.className || '');
    if (bodyMatch) return bodyMatch[1];

    const crumbLinks = Array.from(
      document.querySelectorAll('.breadcrumb a[href*="/mod/quiz/view.php?id="]')
    );
    if (crumbLinks.length > 0) {
      const last = crumbLinks[crumbLinks.length - 1];
      const m = /[?&]id=(\d+)/.exec(last.getAttribute('href') || '');
      if (m) return m[1];
    }
    return '';
  }

  function cleanAnchorTitle(el) {
    if (!el) return '';
    const clone = el.cloneNode(true);
    clone.querySelectorAll('.accesshide, .sr-only, .badge, .instancename .accesshide').forEach((n) => n.remove());
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function isQuizItemCompletedInDom(anchorEl) {
    const li = anchorEl.closest('li.activity, .courseindex-item, .activity-item');
    if (!li) return false;
    if (
      li.querySelector(
        '.badge-success, .bg-success, [data-region="completion-info"] .btn-success, .completion-complete, img[src*="completion-auto-y"], img[src*="completion-manual-y"], .courseindex-item-completion .text-success'
      )
    ) {
      return true;
    }
    const completionEl = li.querySelector(
      '[data-region="completion-info"], .completion-info, .activity-completion, .courseindex-item-completion'
    );
    if (completionEl) {
      const txt = `${completionEl.textContent || ''} ${completionEl.getAttribute('aria-label') || ''} ${completionEl.getAttribute('title') || ''}`;
      if (/已完成|完成：|Done:|Completed/i.test(txt) && !/未完成|To do|Not completed/i.test(txt)) {
        return true;
      }
    }
    return false;
  }

  function extractSectionsFromDoc(doc, baseUrl) {
    const sections = [];
    const seenSectionIds = new Set();

    const sectionNodes = Array.from(
      doc.querySelectorAll(
        'li.section[id^="section-"], .course-content li.course-section, .course-content .section, #courseindex .courseindex-section'
      )
    );

    for (let idx = 0; idx < sectionNodes.length; idx++) {
      const sec = sectionNodes[idx];
      const anchors = Array.from(sec.querySelectorAll('a[href*="/mod/quiz/view.php?id="]'));
      if (anchors.length === 0) continue;

      const secId =
        sec.getAttribute('id') ||
        sec.getAttribute('data-id') ||
        sec.getAttribute('data-sectionid') ||
        `sec-${idx + 1}`;
      if (seenSectionIds.has(secId)) continue;
      seenSectionIds.add(secId);

      const titleEl = sec.querySelector(
        '.sectionname, .courseindex-section-title, h2.section-title, h3.sectionname, h2, h3'
      );
      const secTitle = cleanAnchorTitle(titleEl) || `章节 ${sections.length + 1}`;

      const quizzes = [];
      const seenCmids = new Set();
      for (const a of anchors) {
        let absUrl = '';
        try {
          absUrl = new URL(a.getAttribute('href') || '', baseUrl).href;
        } catch {
          continue;
        }
        const m = /\/mod\/quiz\/view\.php\?[^#]*\bid=(\d+)/.exec(absUrl);
        if (!m) continue;
        const cmid = m[1];
        if (seenCmids.has(cmid)) continue;
        seenCmids.add(cmid);

        const title = cleanAnchorTitle(a) || `测验 #${cmid}`;
        quizzes.push({
          cmid,
          title,
          url: absUrl.split('#')[0],
          completed: isQuizItemCompletedInDom(a)
        });
      }

      if (quizzes.length > 0) {
        sections.push({ id: secId, title: secTitle, quizzes });
      }
    }

    // Flat fallback if page lists quizzes outside standard section wrappers
    if (sections.length === 0) {
      const anchors = Array.from(doc.querySelectorAll('a[href*="/mod/quiz/view.php?id="]'));
      const quizzes = [];
      const seenCmids = new Set();
      for (const a of anchors) {
        let absUrl = '';
        try {
          absUrl = new URL(a.getAttribute('href') || '', baseUrl).href;
        } catch {
          continue;
        }
        const m = /\/mod\/quiz\/view\.php\?[^#]*\bid=(\d+)/.exec(absUrl);
        if (!m) continue;
        const cmid = m[1];
        if (seenCmids.has(cmid)) continue;
        seenCmids.add(cmid);
        quizzes.push({
          cmid,
          title: cleanAnchorTitle(a) || `测验 #${cmid}`,
          url: absUrl.split('#')[0],
          completed: isQuizItemCompletedInDom(a)
        });
      }
      if (quizzes.length > 0) {
        sections.push({ id: 'sec-all', title: doc.title || '当前课程测验列表', quizzes });
      }
    }

    return sections;
  }

  function extractJumpMenuQuizzes(doc, baseUrl) {
    const sel = doc.querySelector(
      'select#jump-to-activity, .activity-navigation select[name="jump"], select[name="jump"]'
    );
    if (!sel) return [];

    const sectionsMap = new Map();
    const order = [];
    const seenCmids = new Set();

    const options = Array.from(sel.querySelectorAll('option'));
    for (const opt of options) {
      const val = (opt.value || '').trim();
      if (!val || !val.includes('/mod/quiz/view.php')) continue;
      let absUrl = '';
      try {
        absUrl = new URL(val, baseUrl).href;
      } catch {
        continue;
      }
      const m = /\/mod\/quiz\/view\.php\?[^#]*\bid=(\d+)/.exec(absUrl);
      if (!m) continue;
      const cmid = m[1];
      if (seenCmids.has(cmid)) continue;
      seenCmids.add(cmid);

      const groupLabel =
        opt.parentElement?.tagName === 'OPTGROUP'
          ? (opt.parentElement.getAttribute('label') || '').trim()
          : '';
      const secKey = groupLabel || 'jump-all';
      const secTitle = groupLabel || '课程测验顺序列表';
      if (!sectionsMap.has(secKey)) {
        const secObj = { id: `jump-${order.length + 1}`, title: secTitle, quizzes: [] };
        sectionsMap.set(secKey, secObj);
        order.push(secObj);
      }

      sectionsMap.get(secKey).quizzes.push({
        cmid,
        title: (opt.textContent || '').replace(/\s+/g, ' ').trim() || `测验 #${cmid}`,
        url: absUrl.split('#')[0],
        completed: false
      });
    }

    return order.filter((s) => s.quizzes.length > 0);
  }

  async function expandSeparateSectionPages(courseDoc, baseUrl, existingSections) {
    // Detect Moodle "One section per page" / Moodle 4.4 section.php chapter links
    const rawLinks = Array.from(
      courseDoc.querySelectorAll(
        '.course-content a[href*="/course/section.php"], .course-content a[href*="/course/view.php"][href*="section="], li.section a[href*="/course/section.php"], li.section a[href*="/course/view.php"][href*="section="], .sectionname a[href*="/course/"], a.section-link[href*="/course/"]'
      )
    );

    const sectionPages = [];
    const seenUrls = new Set();
    for (const a of rawLinks) {
      let absUrl = '';
      try {
        absUrl = new URL(a.getAttribute('href') || '', baseUrl).href.split('#')[0];
      } catch {
        continue;
      }
      if (!/\/course\/(?:section\.php\?[^#]*\bid=\d+|view\.php\?[^#]*\bsection=\d+)/i.test(absUrl)) {
        continue;
      }
      if (seenUrls.has(absUrl)) continue;
      seenUrls.add(absUrl);
      sectionPages.push({
        url: absUrl,
        title: cleanAnchorTitle(a) || `章节 ${sectionPages.length + 1}`
      });
      if (sectionPages.length >= 20) break;
    }

    if (sectionPages.length === 0) {
      return existingSections;
    }

    // Only fetch individual section pages if the course root didn't already embed all chapters' quizzes
    const totalExistingQuizzes = existingSections.reduce((sum, s) => sum + s.quizzes.length, 0);
    if (existingSections.length >= sectionPages.length && totalExistingQuizzes >= sectionPages.length) {
      return existingSections;
    }

    const fetchedResults = new Array(sectionPages.length).fill(null);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(5, sectionPages.length) }, async () => {
      while (cursor < sectionPages.length) {
        const i = cursor++;
        const sp = sectionPages[i];
        try {
          const res = await fetch(sp.url, { credentials: 'include' });
          if (!res.ok) continue;
          const htmlText = await res.text();
          const secDoc = new DOMParser().parseFromString(htmlText, 'text/html');
          const extracted = extractSectionsFromDoc(secDoc, sp.url);
          if (extracted.length > 0) {
            const mergedQuizzes = [];
            const seen = new Set();
            for (const ex of extracted) {
              for (const q of ex.quizzes) {
                if (seen.has(q.cmid)) continue;
                seen.add(q.cmid);
                mergedQuizzes.push(q);
              }
            }
            if (mergedQuizzes.length > 0) {
              fetchedResults[i] = {
                id: `secpage-${i + 1}`,
                title: sp.title || extracted[0].title || `章节 ${i + 1}`,
                quizzes: mergedQuizzes
              };
            }
          }
        } catch {
          // ignore individual section error
        }
      }
    });
    await Promise.all(workers);

    const expanded = fetchedResults.filter(Boolean);
    const expandedQuizTotal = expanded.reduce((sum, s) => sum + s.quizzes.length, 0);
    return expandedQuizTotal > totalExistingQuizzes ? expanded : existingSections;
  }

  async function scanChapterQuizzes() {
    const currentCmid = detectCurrentQuizCmid();
    const pathname = window.location.pathname;
    const isReviewPage = pathname.includes('/mod/quiz/review.php');
    let sections = [];
    let sourceUrl = window.location.href;
    let preferredSectionHash = '';

    try {
      const curUrl = new URL(window.location.href);
      if (curUrl.hash && /^#section-\d+$/i.test(curUrl.hash)) {
        preferredSectionHash = curUrl.hash.slice(1);
      }
    } catch {
      // ignore
    }

    // 1. If directly on course root page (/course/view.php without single-section filter), read DOM & expand one-section-per-page links
    if (pathname.includes('/course/view.php') && !/[?&]section=/.test(window.location.search)) {
      sections = extractSectionsFromDoc(document, window.location.href);
      sections = await expandSeparateSectionPages(document, window.location.href, sections);
    } else {
      // 2. Try Moodle 4 Course Index drawer (#courseindex) first
      const courseIndex = document.getElementById('courseindex');
      if (courseIndex) {
        sections = extractSectionsFromDoc(courseIndex, window.location.href);
      }

      // 3. Also inspect Moodle Jump-to-Activity dropdown on view.php if present (already spans all chapters!)
      const jumpSections = extractJumpMenuQuizzes(document, window.location.href);
      const jumpTotal = jumpSections.reduce((s, sec) => s + sec.quizzes.length, 0);
      const curTotal = sections.reduce((s, sec) => s + sec.quizzes.length, 0);
      if (jumpTotal > curTotal) {
        sections = jumpSections;
      }

      // 4. Fetch full course root page (/course/view.php?id=...) and expand per-section pages if needed,
      //    so cross-chapter mode sees Chapter 7, Chapter 8, Chapter 9... even in "One section per page" courses!
      const courseLinks = Array.from(
        document.querySelectorAll(
          '.breadcrumb a[href*="/course/view.php"], .breadcrumb a[href*="/course/section.php"], nav a[href*="/course/view.php"]'
        )
      );
      const sectionHintLink = courseLinks.find((a) =>
        /section\.php|[?&]section=|#section-/i.test(a.getAttribute('href') || '')
      );
      if (sectionHintLink && sectionHintLink.href && !preferredSectionHash) {
        try {
          const su = new URL(sectionHintLink.href);
          if (su.hash && /^#section-\d+$/i.test(su.hash)) {
            preferredSectionHash = su.hash.slice(1);
          }
        } catch {
          // ignore
        }
      }

      if (sections.length < 2) {
        const courseRootAnchor =
          courseLinks.find((a) => {
            const h = a.getAttribute('href') || '';
            return h.includes('/course/view.php') && !/[?&]section=/.test(h);
          }) ||
          courseLinks.find((a) => (a.getAttribute('href') || '').includes('/course/view.php')) ||
          sectionHintLink;

        if (courseRootAnchor && courseRootAnchor.href) {
          let fetchUrl = courseRootAnchor.href;
          try {
            const u = new URL(fetchUrl);
            if (u.pathname.includes('/course/view.php')) {
              u.searchParams.delete('section');
              u.hash = '';
              fetchUrl = u.href;
            }
          } catch {
            // ignore
          }
          sourceUrl = fetchUrl;
          try {
            const res = await fetch(fetchUrl, { credentials: 'include' });
            if (res.ok) {
              const htmlText = await res.text();
              const parsedDoc = new DOMParser().parseFromString(htmlText, 'text/html');
              let fetchedSections = extractSectionsFromDoc(parsedDoc, fetchUrl);
              fetchedSections = await expandSeparateSectionPages(parsedDoc, fetchUrl, fetchedSections);
              const fetchedTotal = fetchedSections.reduce((s, sec) => s + sec.quizzes.length, 0);
              const existingTotal = sections.reduce((s, sec) => s + sec.quizzes.length, 0);
              if (fetchedSections.length > sections.length || fetchedTotal > existingTotal) {
                sections = fetchedSections;
              }
            }
          } catch {
            // ignore fetch failure
          }
        }

        // Last fallback if on /course/section.php and course root fetch failed
        if (sections.length === 0 && pathname.includes('/course/section.php')) {
          sections = extractSectionsFromDoc(document, window.location.href);
        }
      }
    }

    let currentSectionId = '';
    if (currentCmid) {
      const hit = sections.find((s) => s.quizzes.some((q) => q.cmid === currentCmid));
      if (hit) currentSectionId = hit.id;
    }
    if (!currentSectionId && preferredSectionHash) {
      const hit = sections.find((s) => s.id.toLowerCase() === preferredSectionHash.toLowerCase());
      if (hit) currentSectionId = hit.id;
    }
    if (!currentSectionId && sections.length > 0) {
      currentSectionId = sections[0].id;
    }

    return {
      sections,
      currentCmid,
      currentSectionId,
      isReviewPage,
      sourceUrl
    };
  }

  function clickFinishReviewOnReviewPage() {
    const pathname = window.location.pathname;
    if (pathname.includes('/mod/quiz/view.php')) {
      return { action: 'already_on_view', label: '已在作业封面页' };
    }

    // 1. Prefer genuine Moodle "结束回顾" / "Finish review" link in quiz nav block or bottom of review page
    const finishCandidates = Array.from(
      document.querySelectorAll(
        'a.mod_quiz-next-nav, #mod_quiz_navblock a, .othernav a, .submitbtns a, a[href*="/mod/quiz/view.php"], button, input[type="submit"]'
      )
    ).filter((el) => !el.closest('.cvh-inline-bar') && !el.disabled && isElementVisible(el));

    const finishLink = finishCandidates.find((el) =>
      /结束回顾|完成回顾|Finish review/i.test(getControlLabel(el))
    );

    if (finishLink) {
      const targetUrl = finishLink.href || '';
      setTimeout(() => finishLink.click(), 50);
      return { action: 'clicked_finish_review', label: '结束回顾', targetUrl };
    }

    // 2. Fallback: breadcrumb link back to this quiz's view.php
    const crumbQuizLink = Array.from(
      document.querySelectorAll('.breadcrumb a[href*="/mod/quiz/view.php?id="]')
    ).pop();
    if (crumbQuizLink && crumbQuizLink.href) {
      const targetUrl = crumbQuizLink.href;
      setTimeout(() => {
        window.location.href = targetUrl;
      }, 50);
      return { action: 'clicked_finish_review', label: '返回作业页', targetUrl };
    }

    return { action: 'no_finish_review', message: '未找到「结束回顾」按钮' };
  }

  async function findNextQuizOnViewPage(afterCmid = '', visitedCmids = []) {
    const currentCmid = String(afterCmid || detectCurrentQuizCmid() || '');
    const visited = new Set((visitedCmids || []).map(String));
    if (currentCmid) visited.add(currentCmid);

    // 1. Check Moodle "Jump to..." dropdown (select#jump-to-activity) — spans ALL chapters directly!
    const jumpSections = extractJumpMenuQuizzes(document, window.location.href);
    const jumpFlat = [];
    for (const sec of jumpSections) {
      for (const q of sec.quizzes) {
        jumpFlat.push({ ...q, sectionId: sec.id, sectionTitle: sec.title });
      }
    }
    if (jumpFlat.length > 0) {
      const curIdx = currentCmid ? jumpFlat.findIndex((q) => q.cmid === currentCmid) : -1;
      const tail = curIdx !== -1 ? jumpFlat.slice(curIdx + 1) : jumpFlat;
      const nextFromJump = tail.find((q) => !visited.has(q.cmid));
      if (nextFromJump) {
        return { found: true, source: 'jump_menu', quiz: nextFromJump };
      }
    }

    // 2. Check Moodle "Next activity" button (a#next-activity-link) at bottom of view.php
    const nextActLink = document.querySelector(
      'a#next-activity-link, .activity-navigation a[id*="next-activity"]'
    );
    if (nextActLink && nextActLink.href) {
      const m = /\/mod\/quiz\/view\.php\?[^#]*\bid=(\d+)/.exec(nextActLink.href);
      if (m && !visited.has(m[1])) {
        return {
          found: true,
          source: 'next_activity_link',
          quiz: {
            cmid: m[1],
            title: cleanAnchorTitle(nextActLink).replace(/[►→»]+$/g, '').trim() || `测验 #${m[1]}`,
            url: nextActLink.href.split('#')[0],
            sectionId: 'next-chapter',
            sectionTitle: '后续章节'
          }
        };
      }
    }

    // 3. Full multi-section course scan (expands separate chapter pages too!)
    const scanned = await scanChapterQuizzes();
    const flat = [];
    for (const sec of scanned.sections || []) {
      for (const q of sec.quizzes) {
        flat.push({ ...q, sectionId: sec.id, sectionTitle: sec.title });
      }
    }
    if (flat.length > 0) {
      const curIdx = currentCmid ? flat.findIndex((q) => q.cmid === currentCmid) : -1;
      const tail = curIdx !== -1 ? flat.slice(curIdx + 1) : flat;
      const nextFromCourse = tail.find((q) => !visited.has(q.cmid) && !q.completed) ||
        tail.find((q) => !visited.has(q.cmid));
      if (nextFromCourse) {
        return { found: true, source: 'course_scan', quiz: nextFromCourse };
      }
    }

    return { found: false };
  }

  async function waitForQuestionsStable(maxWaitMs = 10000, stableMs = 500) {
    const start = Date.now();
    let lastSig = '';
    let stableSince = 0;

    let mutatedAt = Date.now();
    const observer = new MutationObserver(() => {
      mutatedAt = Date.now();
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }

    try {
      while (Date.now() - start < maxWaitMs) {
        const check = hasAnyFilledAnswerOnPage();
        const qCount = collectQuestionContainers().length;
        const pendingV2 = document.querySelectorAll('.MathJax_Preview:not(:empty)').length;
        const renderedV2 = document.querySelectorAll('.MathJax, .MathJax_CHTML').length;
        const renderedV3 = document.querySelectorAll('mjx-container').length;
        const mathReady = pendingV2 === 0 || renderedV2 > 0 || renderedV3 > 0;

        if (qCount > 0 && check.totalControls > 0 && mathReady) {
          const sig = `${qCount}:${check.totalControls}`;
          if (sig === lastSig) {
            if (stableSince === 0) stableSince = Date.now();
            if (Date.now() - stableSince >= stableMs && Date.now() - mutatedAt >= 200) {
              return { ok: true, questionCount: qCount, controlCount: check.totalControls };
            }
          } else {
            lastSig = sig;
            stableSince = Date.now();
          }
        } else {
          lastSig = '';
          stableSince = 0;
        }
        await new Promise((r) => setTimeout(r, 180));
      }

      // Final check right at deadline
      const finalCheck = hasAnyFilledAnswerOnPage();
      const finalQ = collectQuestionContainers().length;
      if (finalQ > 0 && finalCheck.totalControls > 0) {
        return { ok: true, questionCount: finalQ, controlCount: finalCheck.totalControls };
      }

      return {
        ok: false,
        questionCount: 0,
        controlCount: 0,
        message: '等待题目渲染超时（10 秒内未检测到有效题目控件），已拦截防交白卷。'
      };
    } finally {
      observer.disconnect();
    }
  }

  async function startAttemptOnViewPage() {
    const pathname = window.location.pathname;
    if (pathname.includes('/mod/quiz/attempt.php')) {
      return { action: 'already_in_attempt', label: '已在作答页' };
    }
    if (!pathname.includes('/mod/quiz/view.php')) {
      return {
        action: 'wrong_page',
        message: `当前页面不是作业封面页（${pathname}）`
      };
    }

    const allActionEls = Array.from(
      document.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn')
    ).filter((el) => !el.closest('.cvh-inline-bar') && !el.disabled && isElementVisible(el));

    const startBtn =
      Array.from(
        document.querySelectorAll(
          'form[action*="startattempt.php"] button[type="submit"], form[action*="startattempt.php"] input[type="submit"]'
        )
      ).find((el) => !el.disabled && isElementVisible(el)) ||
      allActionEls.find((el) =>
        /现在试答|尝试测验|开始测验|继续上次试答|继续上一次|再次尝试|重新尝试|Attempt quiz|Continue the last attempt|Continue your attempt|Re-attempt quiz/i.test(
          getControlLabel(el)
        )
      );

    if (!startBtn) {
      return {
        action: 'cannot_start',
        message: '未找到「开始/继续试答」按钮（可能已关闭、未开放或作答次数已用尽）'
      };
    }

    const label = getControlLabel(startBtn) || '开始测验';
    startBtn.click();
    await waitAndClickConfirmationModal(startBtn, 1800);
    return { action: 'started_attempt', label };
  }

  function readReviewScore() {
    let scoreText = '';
    let percent = null;

    const rows = Array.from(
      document.querySelectorAll('table.quizreviewsummary tr, table.generaltable tr')
    );
    for (const row of rows) {
      const th = row.querySelector('th, td.cell.c0');
      const td = row.querySelector('td.cell.c1, td:last-child');
      if (!th || !td || th === td) continue;
      const head = (th.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(?:grade|成绩|得分|分数|总分|mark|marks)$/i.test(head) || /grade|成绩|得分/i.test(head)) {
        const val = (td.textContent || '').replace(/\s+/g, ' ').trim();
        if (val) {
          scoreText = val;
          const pctMatch = /\(\s*(\d+(?:\.\d+)?)\s*%\s*\)/.exec(val);
          if (pctMatch) {
            percent = Number(pctMatch[1]);
          } else {
            const fracMatch = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(val);
            if (fracMatch) {
              const num = Number(fracMatch[1]);
              const den = Number(fracMatch[2]);
              if (den > 0) percent = Math.round((num / den) * 100);
            }
          }
          break;
        }
      }
    }

    const navBtns = Array.from(document.querySelectorAll('a.qnbutton'));
    let correctCount = 0;
    let gradedCount = 0;
    for (const btn of navBtns) {
      if (btn.classList.contains('correct')) {
        correctCount++;
        gradedCount++;
      } else if (btn.classList.contains('incorrect') || btn.classList.contains('partiallycorrect')) {
        gradedCount++;
      }
    }

    if (percent === null && gradedCount > 0) {
      percent = Math.round((correctCount / gradedCount) * 100);
      if (!scoreText) {
        scoreText = `${correctCount}/${gradedCount} 题正确 (${percent}%)`;
      }
    }

    if (!scoreText) {
      scoreText = '已提交（页面未显示分数）';
    }

    return {
      scoreText,
      percent,
      correctCount,
      totalCount: gradedCount || navBtns.length
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'CVH_SCAN_QUESTIONS') {
      (async () => {
        try {
          await waitForMathSettled();
          const data = await scanPageQuestions(message.includeImages !== false);
          await injectInlineButtons(data);
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_SUBMIT_ATTEMPT_PAGE') {
      (async () => {
        try {
          const res = await submitAttemptPageToSummary(message.options || {});
          sendResponse({ ok: true, data: res });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_FINAL_SUBMIT_SUMMARY') {
      (async () => {
        try {
          const res = await clickFinalSubmitOnSummary();
          sendResponse({ ok: true, data: res });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_SCAN_CHAPTER_QUIZZES') {
      (async () => {
        try {
          const data = await scanChapterQuizzes();
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_WAIT_QUESTIONS_STABLE') {
      (async () => {
        try {
          const data = await waitForQuestionsStable(
            Number(message.maxWaitMs) || 10000,
            Number(message.stableMs) || 500
          );
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_VERIFY_PAGE_FILLED') {
      try {
        const data = hasAnyFilledAnswerOnPage();
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (message.type === 'CVH_QUEUE_START_ATTEMPT') {
      (async () => {
        try {
          const data = await startAttemptOnViewPage();
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_READ_REVIEW_SCORE') {
      try {
        const data = readReviewScore();
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (message.type === 'CVH_FINISH_REVIEW') {
      try {
        const data = clickFinishReviewOnReviewPage();
        sendResponse({ ok: true, data });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return false;
    }

    if (message.type === 'CVH_FIND_NEXT_QUIZ_ON_VIEW') {
      (async () => {
        try {
          const data = await findNextQuizOnViewPage(
            message.afterCmid || '',
            message.visitedCmids || []
          );
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_TRIGGER_ALL_PREVIEWS') {
      (async () => {
        try {
          const res = await triggerAllPreviews(message.questionIds || []);
          showToast('已触发网页“预览输入”');
          sendResponse({ ok: true, data: res });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_FILL_ANSWERS') {
      (async () => {
        try {
          const res = await fillAnswersBatch(message.items || [], message.options || {});
          showToast(`已自动填好 ${res.filledQuestions} 题（共 ${res.filledInputs} 项）`);
          sendResponse({ ok: true, data: res });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }

    if (message.type === 'CVH_SCROLL_TO_QUESTION') {
      const root = document.querySelector(`[data-cvh-qid="${CSS.escape(message.questionId || '')}"]`);
      if (root) {
        root.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });

  setTimeout(async () => {
    try {
      await injectInlineButtons();
    } catch {
      // Ignore if page is not a ClassViva quiz view
    }
  }, 800);
})();
