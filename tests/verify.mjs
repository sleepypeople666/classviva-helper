import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildBatchClipboardPrompt,
  buildSingleQuestionPrompt,
  computeQuestionsFingerprint,
  extractJsonObject,
  parseBatchResponse,
  parseSingleQuestionResponse
} from '../lib/prompt-utils.js';
import { sanitizeChoiceAnswer, sanitizeWebWorkAnswer } from '../lib/webwork-sanitizer.js';
import {
  PROVIDER_PRESETS,
  runWithConcurrency
} from '../lib/ai-client.js';
import { compareSemver } from '../lib/update-checker.js';
import '../lib/mathml-to-latex.js';

const root = path.resolve(import.meta.dirname, '..');

// 1. Validate manifest.json v2.2.0 and referenced files + real PNG dimensions
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3, 'Must be Manifest V3');
assert.equal(manifest.version, '2.5.1', 'Version bumped to 2.5.1');
assert.ok(manifest.permissions.includes('clipboardRead'), 'clipboardRead permission declared');
assert.ok(manifest.permissions.includes('clipboardWrite'), 'clipboardWrite permission declared');
assert.ok(manifest.action, 'action key must exist');
assert.ok(manifest.side_panel?.default_path, 'side_panel.default_path must exist');
assert.ok(fs.existsSync(path.join(root, manifest.side_panel.default_path)), 'side panel HTML exists');
assert.ok(fs.existsSync(path.join(root, manifest.background.service_worker)), 'service worker exists');

for (const [sizeStr, relPath] of Object.entries(manifest.icons)) {
  const expected = Number(sizeStr);
  const full = path.join(root, relPath);
  assert.ok(fs.existsSync(full), `Icon ${relPath} exists`);
  const buf = fs.readFileSync(full);
  assert.deepEqual(buf.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), `${relPath} is PNG`);
  assert.equal(buf.readUInt32BE(16), expected, `${relPath} width=${expected}`);
  assert.equal(buf.readUInt32BE(20), expected, `${relPath} height=${expected}`);
}

for (const cs of manifest.content_scripts) {
  for (const f of [...(cs.js || []), ...(cs.css || [])]) {
    assert.ok(fs.existsSync(path.join(root, f)), `Content script asset ${f} exists`);
  }
}

// 2. Check HTML CSP compliance, strong API recommendation, and domestic-only API tutorial
const html = fs.readFileSync(path.join(root, 'sidepanel/sidepanel.html'), 'utf8');
assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'No inline <script> in sidepanel.html');
assert.ok(!/\son[a-z]+\s*=/i.test(html), 'No inline event handlers in sidepanel.html');
assert.ok(html.includes('强烈建议导入国内 API'), 'UI prominently recommends importing domestic API');
assert.ok(html.includes('https://platform.deepseek.com'), 'Tutorial contains DeepSeek official URL');
assert.ok(html.includes('https://open.bigmodel.cn'), 'Tutorial contains Zhipu official URL');
assert.ok(html.includes('https://www.siliconflow.cn'), 'Tutorial contains SiliconFlow official URL');
assert.ok(!/gemini|aistudio\.google\.com|openrouter/i.test(html), 'Foreign Gemini/OpenRouter recommendations removed from UI');
assert.ok(!PROVIDER_PRESETS.gemini && !PROVIDER_PRESETS.chrome_builtin && !PROVIDER_PRESETS.openrouter, 'Only domestic/local presets retained');

// 3. Syntax check every JS file via node --check
const jsFiles = [
  'background/service-worker.js',
  'content/content.js',
  'lib/mathml-to-latex.js',
  'lib/webwork-sanitizer.js',
  'lib/prompt-utils.js',
  'lib/ai-client.js',
  'lib/update-checker.js',
  'sidepanel/sidepanel.js'
];
for (const rel of jsFiles) {
  execFileSync(process.execPath, ['--check', path.join(root, rel)], { stdio: 'pipe' });
}

// 4. Validate preset official signup URLs (no stale deep subpaths)
for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
  if (preset.signupUrl) {
    assert.ok(preset.signupUrl.startsWith('https://'), `${key} signupUrl must be https`);
    assert.ok(!preset.signupUrl.includes('/account/ak'), `${key} signupUrl must not use stale /account/ak`);
    assert.ok(!preset.signupUrl.includes('/usercenter/apikeys'), `${key} signupUrl must not use stale subpath`);
  }
}

// 5. Test MathML -> LaTeX converter
function el(tag, children = [], attrs = {}) {
  const childNodes = children.map((c) =>
    typeof c === 'string' ? { nodeType: 3, nodeValue: c, textContent: c } : c
  );
  return {
    nodeType: 1,
    localName: tag,
    tagName: tag,
    childNodes,
    textContent: childNodes.map((c) => c.textContent).join(''),
    getAttribute: (k) => attrs[k] ?? null
  };
}

const { mathMLToLatex } = globalThis.ClassVivaMathML;
const m1 = el('math', [
  el('mi', ['ln']),
  el('mo', ['(']),
  el('mi', ['x']),
  el('mo', ['+']),
  el('msqrt', [el('msup', [el('mi', ['x']), el('mn', ['2'])]), el('mo', ['\u2212']), el('mn', ['1'])]),
  el('mo', [')'])
]);
assert.equal(mathMLToLatex(m1), '\\ln (x+\\sqrt{x^{2}-1})');

// 6. Test WeBWorK syntax & choice sanitizer
const sanitizeCases = [
  ['$\\frac{1}{\\sqrt{3}}$', 'text', '1/(sqrt(3))'],
  ["f'(x) = 8x - 4", 'text', '8*x - 4'],
  ['\\frac{2x}{x^2+1}', 'text', '(2*x)/(x^2+1)'],
  ['\\frac{1}{2x}', 'text', '1/(2*x)'],
  ['\\frac{1}{x\\ln(8)}', 'text', '1/(x*ln(8))'],
  ['（1，\\ln(2)）', 'text', '(1, ln(2))'],
  ['5\\sec x \\tan x + 3e^x \\tan x + 3e^x \\sec^2 x', 'text', '5*sec(x)*tan(x) + 3*e^x*tan(x) + 3*e^x*sec(x)^2'],
  ['(-infinity, -1/sqrt(3)) U (1/sqrt(3), infinity)', 'text', '(-infinity, -1/sqrt(3)) U (1/sqrt(3), infinity)'],
  ['Gamma(1/2)', 'text', 'Gamma(1/2)'],
  ['x(x+1)', 'text', 'x*(x+1)'],
  ['[选项 B]', 'radio', 'B'],
  ['(h).', 'radio', 'H'],
  ['选项 A 和 C', 'checkbox', 'A,C'],
  ['凹函数', 'select', '凹函数'],
  ['y = sqrt(x^2/2 + 56/x^2)', 'equation', 'y = sqrt(x^2/2 + 56/x^2)'],
  ['$y = \\sqrt{\\frac{x^2}{2} + \\frac{56}{x^2}}$', 'equation', 'y = sqrt((x^2)/2 + 56/(x^2))'],
  ['sqrt(x^2/2 + 56/x^2)', 'equation', 'y = sqrt(x^2/2 + 56/x^2)'],
  ['y(x) = sqrt(x^2/2 + 56/x^2)', 'equation', 'y = sqrt(x^2/2 + 56/x^2)'],
  ['x^2 + y^2 = 25', 'text', 'x^2 + y^2 = 25'],
  ['x', 'text', 'x']
];

for (const [input, kind, expected] of sanitizeCases) {
  const actual = sanitizeWebWorkAnswer(input, kind);
  assert.equal(actual, expected, `Sanitize failed for "${input}" (${kind}): got "${actual}"`);
}
assert.equal(sanitizeWebWorkAnswer('t^2 + 1', 'equation', 'u'), 'u = t^2 + 1');
assert.equal(sanitizeChoiceAnswer('Option D', false), 'D');
assert.equal(sanitizeChoiceAnswer('B, d, B', true), 'B,D');

// 7. Test radio/checkbox + multimodal prompt builder & parsers
const choiceAndImageQuestion = {
  id: 'Q1',
  index: 1,
  title: '试题 1',
  text: '求积分的部分分式分解正确形式 [图1]\n[[CHOICE_1]]\n[选项 A] ...\n[选项 B] ...',
  inputs: [{ slotKey: 'CHOICE_1', kind: 'radio', options: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] }],
  images: [{ label: '图1', mimeType: 'image/png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }]
};

const singlePrompt = buildSingleQuestionPrompt(choiceAndImageQuestion, false);
assert.ok(singlePrompt.includes('CHOICE_1(单选字母)'), 'Single prompt labels radio slot');
assert.ok(singlePrompt.includes('附带 1 张图片'), 'Single prompt mentions attached images');

const selectQuestion = {
  id: 'Q1',
  index: 1,
  title: '试题 1',
  text: '判断方程类型 [[INPUT_1]]',
  inputs: [{ slotKey: 'INPUT_1', kind: 'select' }],
  selectOptions: [{ slotKey: 'INPUT_1', options: ['请选择', '?', '可分离变量方程', '线性方程'] }]
};
const selectPrompt = buildSingleQuestionPrompt(selectQuestion, false);
assert.ok(selectPrompt.includes('可分离变量方程 | 线性方程'), 'Select prompt keeps real options');
assert.ok(!selectPrompt.includes('- INPUT_1: 请选择'), 'Select prompt strips 请选择 placeholder');

const equationQuestion = {
  id: 'Q1',
  index: 1,
  title: '试题 1',
  text: "求解初值问题: y' = (x^2 - y^2)/(x*y), y(2) = 4\n[[INPUT_1]] help (equations)",
  inputs: [{ slotKey: 'INPUT_1', kind: 'equation', expectedVar: 'y' }]
};
const eqPrompt = buildSingleQuestionPrompt(equationQuestion, false);
assert.ok(eqPrompt.includes('完整方程，必须以 "y = ..." 开头'), 'Equation prompt explicitly requires y = ...');
assert.ok(eqPrompt.includes('化简约分'), 'Prompt enforces fraction & algebraic simplification');
const parsedMissingY = parseSingleQuestionResponse(
  '```json\n{"answers": {"INPUT_1": "sqrt(x^2/2 + 56/x^2)"}}\n```',
  equationQuestion.inputs
);
assert.equal(
  parsedMissingY.answers.INPUT_1,
  'y = sqrt(x^2/2 + 56/x^2)',
  'Parser auto-prepends y = when AI omits it on equation slot'
);

const parsedChoice = parseSingleQuestionResponse(
  '<think>先算集合 {x | x > 0} 上的部分分式分解...</think>\n第一步：分母含 (x-3)^3 与不可约二次因式，故选 B。\n```json\n{"answers": {"CHOICE_1": "[选项 B]"}}\n```',
  choiceAndImageQuestion.inputs
);
assert.equal(parsedChoice.answers.CHOICE_1, 'B');

// Ensure Zhipu default preset uses reasoning model glm-z1-flash
assert.equal(PROVIDER_PRESETS.zhipu.model, 'glm-z1-flash');

const multiQuestion = {
  id: 'Q2',
  index: 2,
  title: '试题 2',
  text: '多选题 [[MULTI_1]]',
  inputs: [{ slotKey: 'MULTI_1', kind: 'checkbox', options: ['A', 'B', 'C', 'D'] }]
};
const fp = computeQuestionsFingerprint([choiceAndImageQuestion, multiQuestion]);
const batchParsed = parseBatchResponse(
  JSON.stringify({
    _fingerprint: fp,
    Q1: { CHOICE_1: 'b.' },
    Q2: { MULTI_1: ['A', 'C'] }
  }),
  [choiceAndImageQuestion, multiQuestion]
);
assert.equal(batchParsed.Q1.CHOICE_1, 'B');
assert.equal(batchParsed.Q2.MULTI_1, 'A,C');

// 8. Test concurrency pool bounds & content.js safety invariants
let active = 0;
let peak = 0;
await runWithConcurrency([1, 2, 3, 4, 5, 6], 3, async () => {
  active++;
  peak = Math.max(peak, active);
  await new Promise((r) => setTimeout(r, 12));
  active--;
});
assert.ok(peak <= 3 && peak >= 2);

const contentJs = fs.readFileSync(path.join(root, 'content/content.js'), 'utf8');
const sidepanelJs = fs.readFileSync(path.join(root, 'sidepanel/sidepanel.js'), 'utf8');
assert.ok(!contentJs.includes('.im-controls'), 'Must not strip .im-controls container');
assert.ok(!contentJs.includes('.isConnected'), 'Must not rely on .isConnected in detached clones');
assert.ok(contentJs.includes('CVH_SUBMIT_ATTEMPT_PAGE'), 'One-click submit attempt handler exists');
assert.ok(contentJs.includes('CVH_FINAL_SUBMIT_SUMMARY'), 'One-click final submit summary handler exists');
assert.ok(contentJs.includes('CVH_SCAN_CHAPTER_QUIZZES'), 'Chapter queue scanner handler exists');
assert.ok(contentJs.includes('CVH_WAIT_QUESTIONS_STABLE'), 'DOM stability waiter exists');
assert.ok(contentJs.includes('CVH_VERIFY_PAGE_FILLED'), 'Full-fill DOM verifier exists');
assert.ok(contentJs.includes('CVH_READ_REVIEW_SCORE'), 'Review score reader for circuit breaker exists');
assert.ok(contentJs.includes('CVH_FINISH_REVIEW'), 'Finish Review clicker exists');
assert.ok(contentJs.includes('CVH_FIND_NEXT_QUIZ_ON_VIEW'), 'Next quiz/chapter discovery on view.php exists');
assert.ok(contentJs.includes('expandSeparateSectionPages'), 'Expands one-section-per-page Moodle chapters');
assert.ok(contentJs.includes('全部提交并结束'), 'Matches exact ClassViva/Moodle final submit button label');
assert.ok(contentJs.includes('请选择'), 'Recognizes Chinese dropdown placeholder 请选择 as empty');
assert.ok(contentJs.includes('aborted_empty'), 'Has anti-blank-submission hard guard');
assert.ok(contentJs.includes('aborted_partial'), 'Has anti-partial-submission full-fill hard guard');
assert.ok(!html.includes('btn-start-autopilot'), 'Old blind cruise button stays removed');
assert.ok(html.includes('opt-auto-submit'), 'Toolbar auto-submit toggle exists');
assert.ok(html.includes('chapter-queue-panel'), 'Collapsible chapter queue panel exists');
assert.ok(html.includes('btn-quick-chapter-run'), 'Main toolbar has one-click cross-chapter auto-solve button');
assert.ok(html.includes('queue-cross-chapter'), 'Cross-chapter continuation toggle exists');
assert.ok(html.includes('queue-delay-sec'), 'Configurable wait delay selector exists');
assert.ok(html.includes('queue-stop-zero'), '0% score circuit breaker toggle exists');
assert.ok(sidepanelJs.includes('runChapterQueueStep'), 'Strict chapter queue FSM exists in sidepanel.js');
assert.ok(sidepanelJs.includes('runQueueCountdown'), 'Live per-second countdown exists between quizzes/chapters');
assert.ok(sidepanelJs.includes('CHECK_REVIEW'), 'FSM checks review score before advancing');
assert.ok(sidepanelJs.includes('FINISH_REVIEW'), 'FSM explicitly clicks 结束回顾 after review');
assert.ok(sidepanelJs.includes('ADVANCE_AFTER_REVIEW'), 'FSM discovers and enters next quiz/chapter from view.php');
assert.ok(html.includes('update-banner'), 'Update notification banner exists in sidepanel.html');
assert.ok(html.includes('edge://extensions/'), 'Edge extension update guide included in sidepanel.html');

// 9. Test semver comparison for GitHub update checker
assert.equal(compareSemver('v2.5.1', '2.5.0'), 1);
assert.equal(compareSemver('2.10.0', '2.5.1'), 1);
assert.equal(compareSemver('v2.5.1', '2.5.1'), 0);
assert.equal(compareSemver('2.4.9', '2.5.1'), -1);

console.log('ALL EXTENSION v2.5.1 CHECKS PASSED!');
