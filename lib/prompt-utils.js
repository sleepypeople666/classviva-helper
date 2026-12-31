/**
 * Prompt builders and resilient JSON answer parsers for ClassViva / WeBWorK homework (v2.1).
 * Uses mandatory Chain-of-Thought derivation BEFORE final ```json block to maximize calculus accuracy,
 * and strips <think>...</think> tags from reasoning models (glm-z1-flash, DeepSeek-R1, QwQ).
 */
import { sanitizeWebWorkAnswer } from './webwork-sanitizer.js';

export const DEFAULT_SYSTEM_PROMPT = [
  '你是一名极其严谨的大学高等数学（微积分）解题专家，专门为 ClassViva / WeBWorK 在线评测系统提供 100% 准确的答案。',
  '',
  '【核心解题铁律——必须严格执行】',
  '1. 先算后答（严禁不经计算直接猜答案）：',
  '   你必须先在正文中写出简明、准确的逐步推导（换元、分部积分、求导、上下限代入、解方程）并对结果做反向验算（例如不定积分求导核对、方程解代回原式核对），最后再输出一个 ```json 代码块给出最终答案！',
  '2. 反常积分与敛散性陷阱：',
  '   当题目写“判断积分收敛还是发散，若收敛求出积分值，若不收敛输入 divergent / DNE”时：',
  '   - 必须仔细计算极限！若极限存在且为有限数，**绝对禁止填 "convergent"**，必须直接填写算出的具体数值（例如 4、pi/6、3/2）！',
  '   - 只有真正发散或极限不存在时，才填题干指定的字符串（如 divergent 或 DNE）。',
  '3. 解方程求参数陷阱（如已知定积分=1 求参数 c）：',
  '   必须先把含参数的式子完整算出来（如积分结果 = c/4），再建立等式 c/4 = 1 解出 c = 4，绝不能把系数 1/4 直接当成答案！',
  '4. 严禁输出高等特殊函数：',
  '   ClassViva / WeBWorK **不认识 Gamma、Beta、erf、Si、Ci、li、polylog** 等特殊函数！大学微积分作业的答案一定能化简为初等常数、分数、pi、e、sqrt(...)、ln(...) 或初等三角/反三角函数。',
  '5. 必须彻底化简约分（严禁留未约分的原始中间式）：',
  '   - 所有分数必须约分到最简互质分数（如 112/2 必须写成 56，6/4 写成 3/2，-12/8 写成 -3/2）；',
  '   - 分式与根式必须拆项/约去分子分母公因式、合并同类项并化到最简（例如 (x^4 + 112)/(2*x^2) 必须化简为 x^2/2 + 56/x^2，(2*x^2 + 4*x)/(2*x) 化简为 x + 2，e^(2*ln(x)) 化简为 x^2，ln(e^3) 化简为 3）；',
  '   - 消去多余系数 1、+0、多余括号与可约分的根号因子。',
  '6. 严格区分「表达式空」与「方程空（help (equations)）」：',
  '   - 当控件标注为「完整方程」或题干输入框旁出现 help (equations)（且框外没有印 y = 等号）时，**必须输出带单变量等号的完整方程**（例如 "y = sqrt(x^2/2 + 56/x^2)"，左边写单变量 y 而非 y(x)），绝对不能省略 "y ="！',
  '   - 当输入框外已经印有 "y ="、"f\'(x) ="、"dy/dx =" 等号时，只填等号右边的最简表达式，不要重复写等号。',
  '7. 严格遵守 ClassViva / WeBWorK 英文半角语法：',
  '   - 占位符对应关系：[[INPUT_k]] 填最简表达式、完整方程或下拉项文本；[[CHOICE_k]] 单选题只填单个大写选项字母（如 "B"）；[[MULTI_k]] 多选题填逗号分隔字母（如 "A,C"）。',
  '   - 乘法显式写 *，如 2*x/(x^2+1)、3*e^x*tan(x)、1/(4*ln(8))。',
  '   - 常用函数：ln(x)、sqrt(x)、sin(x)、cos(x)、tan(x)、sec(x)、csc(x)、cot(x)、arcsin(x)、arccos(x)、arctan(x)、e^x、abs(x)。',
  '   - 幂次用 ^，如 x^2、sec(x)^2；除题目明确要求小数外，一律给化简后的最简精确分数或符号表达式（如 3/2、pi/6、-21/2）。',
  '   - 不定积分题：只要输入框外没有印 "+ C" / "+C"，答案末尾必须加 "+C"；若框外已印 "+ C" 则不要重复写 "+C"；定积分/反常积分求值绝不要加 "+C"。'
].join('\n');

const SELECT_PLACEHOLDER_RE =
  /^(?:\?+|请选择.*|选择\.\.\.|选择答案|请选择答案|--+|—+|select\b.*|choose\b.*)$/i;

function filterValidSelectOptions(options = []) {
  return (options || []).filter((o) => {
    const t = String(o || '').trim();
    return t && !SELECT_PLACEHOLDER_RE.test(t);
  });
}

export function buildSingleQuestionPrompt(question, includeExplanation = false) {
  const slotList = question.inputs
    .map((inp) => {
      if (inp.kind === 'radio') return `${inp.slotKey}(单选字母)`;
      if (inp.kind === 'checkbox') return `${inp.slotKey}(多选字母如A,C)`;
      if (inp.kind === 'select') return `${inp.slotKey}(下拉项)`;
      if (inp.kind === 'equation') {
        const dep = inp.expectedVar || 'y';
        return `${inp.slotKey}(完整方程，必须以 "${dep} = ..." 开头，不可省略等号)`;
      }
      return inp.slotKey;
    })
    .join(', ');

  const answerFields = question.inputs.map((inp) => `"${inp.slotKey}": "最终答案"`).join(', ');
  const schemaExample = includeExplanation
    ? `{"answers": {${answerFields}}, "explanation": "一句话关键步骤总结"}`
    : `{"answers": {${answerFields}}}`;

  const lines = [
    `题目编号：${question.title}`,
    `需要填写的控件：${slotList}`,
    '',
    '题目内容：',
    question.text
  ];

  if (question.selectOptions?.length) {
    lines.push('', '下拉菜单可选项（必须从以下选项中逐字精确复制其中一项，绝不能填 ? 或 请选择）：');
    for (const sel of question.selectOptions) {
      lines.push(`- ${sel.slotKey}: ${filterValidSelectOptions(sel.options).join(' | ')}`);
    }
  }

  if (question.images?.length) {
    lines.push('', `注：本题附带 ${question.images.length} 张图片，按题面中的 [图1]、[图2]... 顺序排列，请结合图像作答。`);
  }

  lines.push(
    '',
    '请按以下两步作答：',
    '第一步：写出简明严谨的计算、化简约分与反向验算过程（所有分数和分式必须约分拆项到最简形式，如 (x^4+112)/(2*x^2) -> x^2/2 + 56/x^2；若为方程空/help (equations) 务必保留完整等号如 y = ...）。',
    '第二步：在回复最末尾用 ```json 代码块输出最终最简答案，格式严格如下：',
    '```json',
    schemaExample,
    '```'
  );
  return lines.join('\n');
}

export function computeQuestionsFingerprint(questions) {
  const payload = (questions || [])
    .map((q) => `${q.id}:${q.inputs.map((i) => `${i.slotKey}:${i.kind || 'text'}`).join(',')}:${q.text}`)
    .join('\n---\n');
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildBatchClipboardPrompt(questions, fingerprintSource = questions) {
  const fingerprint = computeQuestionsFingerprint(fingerprintSource);
  const templateObj = { _fingerprint: fingerprint };
  const blocks = questions.map((q) => {
    const slotMap = {};
    for (const inp of q.inputs) {
      slotMap[inp.slotKey] = '';
    }
    templateObj[q.id] = slotMap;

    const lines = [`### ${q.id}（${q.title}，共 ${q.inputs.length} 空）`, q.text];
    if (q.selectOptions?.length) {
      for (const sel of q.selectOptions) {
        lines.push(`下拉选项 ${sel.slotKey}: ${filterValidSelectOptions(sel.options).join(' | ')}`);
      }
    }
    if (q.images?.length) {
      lines.push(`（提示：本题网页上含有 ${q.images.length} 张图片，免 API 模式下请结合网页原图核对）`);
    }
    return lines.join('\n');
  });

  return [
    '请解答以下 ClassViva / WeBWorK 数学题目。要求：',
    '1. 填空题使用英文半角 ClassViva/WeBWorK 语法（显式写 *，如 2*x/(x^2+1)、1/sqrt(3)；单选 CHOICE_k 填单个大写字母如 B；多选 MULTI_k 填逗号分隔字母如 A,C）。',
    '2. 所有数值分数、分式和根式必须彻底化简约分到最简形式（例如 (x^4+112)/(2*x^2) 化为 x^2/2 + 56/x^2）；除题目要求小数外一律给最简精确分数或符号式；若框旁有 help (equations) 且框外无等号，必须保留完整等号方程（如 y = ...）；不定积分题若输入框外未印 "+C" 必须加 "+C"；反常积分若收敛必须直接填数值（绝不能填 convergent）。',
    '3. 请直接输出如下 JSON（必须原样保留 _fingerprint、题号和键名，方便插件校验并一键回填网页）：',
    '```json',
    JSON.stringify(templateObj, null, 2),
    '```',
    '',
    '--- 题目列表 ---',
    '',
    blocks.join('\n\n')
  ].join('\n');
}

export function stripThinkBlocks(rawText) {
  return String(rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*?<\/think>/i, '')
    .trim();
}

/**
 * Extracts the answer JSON object from an LLM response containing CoT steps + final ```json block.
 * Prefers the LAST valid fenced JSON block (or the last balanced {...} object) so math braces in derivation steps are ignored.
 */
export function extractJsonObject(rawText) {
  const text = stripThinkBlocks(rawText);
  if (!text) {
    throw new Error('回复内容为空');
  }

  // 1. Direct parse
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // continue
  }

  // 2. Collect all fenced code blocks, try from LAST to FIRST
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedCandidates = [];
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    fencedCandidates.push(match[1].trim());
  }
  for (let i = fencedCandidates.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(fencedCandidates[i]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // try earlier block
    }
  }

  // 3. Collect all top-level or balanced {...} objects and try from LAST to FIRST
  const braceCandidates = [];
  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else {
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            braceCandidates.push(text.slice(start, i + 1));
            break;
          }
        }
      }
    }
  }

  for (let i = braceCandidates.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(braceCandidates[i]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // continue backwards
    }
  }

  throw new Error('未能从 AI 回复中解析出有效 JSON 答案块。');
}

export function parseSingleQuestionResponse(rawText, expectedInputs) {
  const normalizedInputs = expectedInputs.map((item) =>
    typeof item === 'string' ? { slotKey: item, kind: 'text' } : item
  );

  const obj = extractJsonObject(rawText);
  const rawAnswers = obj.answers && typeof obj.answers === 'object' ? obj.answers : obj;
  const answers = {};

  for (const inp of normalizedInputs) {
    const key = inp.slotKey;
    const kind = inp.kind || 'text';
    const expectedVar = inp.expectedVar || 'y';
    if (rawAnswers[key] !== undefined && rawAnswers[key] !== null) {
      answers[key] = cleanAnswerString(rawAnswers[key], kind, expectedVar);
      continue;
    }
    const lowerKey = key.toLowerCase();
    const alt = Object.keys(rawAnswers).find((k) => k.toLowerCase() === lowerKey);
    if (alt) {
      answers[key] = cleanAnswerString(rawAnswers[alt], kind, expectedVar);
    }
  }

  if (Object.keys(answers).length === 0 && normalizedInputs.length === 1) {
    const only = normalizedInputs[0];
    for (const candidateKey of ['answer', 'choice', 'value', 'result', '1', 'INPUT_1', 'CHOICE_1']) {
      if (rawAnswers[candidateKey] !== undefined && rawAnswers[candidateKey] !== null) {
        answers[only.slotKey] = cleanAnswerString(
          rawAnswers[candidateKey],
          only.kind || 'text',
          only.expectedVar || 'y'
        );
        break;
      }
    }
  }

  return {
    answers,
    explanation: typeof obj.explanation === 'string' ? obj.explanation.trim() : ''
  };
}

export function parseBatchResponse(rawText, questions) {
  const obj = extractJsonObject(rawText);
  const liveFingerprint = computeQuestionsFingerprint(questions);
  if (
    typeof obj._fingerprint === 'string' &&
    obj._fingerprint.trim() &&
    obj._fingerprint.trim() !== liveFingerprint
  ) {
    throw new Error(
      `题目已变化（答案指纹 ${obj._fingerprint.trim()} ≠ 当前网页 ${liveFingerprint}）！网页可能已刷新或换了新的随机数字，已阻止误填。请重新点「复制整页」获取最新题目。`
    );
  }
  const result = {};

  for (const q of questions) {
    const entry =
      obj[q.id] ??
      obj[q.title] ??
      obj[String(q.index)] ??
      obj[`Q${q.index}`] ??
      obj[`q${q.index}`];

    if (!entry) continue;

    if (typeof entry === 'string' || typeof entry === 'number') {
      if (q.inputs.length === 1) {
        const inp = q.inputs[0];
        result[q.id] = {
          [inp.slotKey]: cleanAnswerString(entry, inp.kind || 'text', inp.expectedVar || 'y')
        };
      }
      continue;
    }

    if (Array.isArray(entry)) {
      const slotMap = {};
      q.inputs.forEach((inp, idx) => {
        if (entry[idx] !== undefined && entry[idx] !== null) {
          slotMap[inp.slotKey] = cleanAnswerString(entry[idx], inp.kind || 'text', inp.expectedVar || 'y');
        }
      });
      if (Object.keys(slotMap).length > 0) result[q.id] = slotMap;
      continue;
    }

    if (typeof entry === 'object') {
      const inner = entry.answers && typeof entry.answers === 'object' ? entry.answers : entry;
      const slotMap = {};
      for (const inp of q.inputs) {
        const val = inner[inp.slotKey];
        if (val !== undefined && val !== null) {
          const joined = Array.isArray(val) ? val.join(',') : val;
          slotMap[inp.slotKey] = cleanAnswerString(joined, inp.kind || 'text', inp.expectedVar || 'y');
        }
      }
      if (Object.keys(slotMap).length > 0) result[q.id] = slotMap;
    }
  }

  return result;
}

export function cleanAnswerString(value, kind = 'text', expectedVar = 'y') {
  const joined = Array.isArray(value) ? value.join(',') : value;
  return sanitizeWebWorkAnswer(joined, kind, expectedVar);
}
