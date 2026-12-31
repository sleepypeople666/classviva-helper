/**
 * Automatically normalizes and repairs LLM math outputs into strict ClassViva / WeBWorK ASCII syntax.
 * Handles accidental LaTeX (\frac, \sqrt, \ln, \pi), LHS prefixes (f'(x)=, y=),
 * trig power notation (sin^2(x) -> sin(x)^2), negative exponents (e^-2 -> e^(-2)),
 * full-width Chinese punctuation, and missing explicit multiplication (*).
 */

const KNOWN_FUNCS = [
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'sqrt',
  'sin',
  'cos',
  'tan',
  'sec',
  'csc',
  'cot',
  'log',
  'exp',
  'abs',
  'ln'
];

const FUNC_ALT = KNOWN_FUNCS.join('|');

function readBalancedGroup(str, openIdx, openChar = '{', closeChar = '}') {
  if (str[openIdx] !== openChar) return null;
  let depth = 0;
  for (let i = openIdx; i < str.length; i++) {
    if (str[i] === openChar) depth++;
    else if (str[i] === closeChar) {
      depth--;
      if (depth === 0) {
        return {
          content: str.slice(openIdx + 1, i),
          endIdx: i + 1
        };
      }
    }
  }
  return null;
}

function replaceLatexFracs(input) {
  let str = input;
  let guard = 0;
  while (guard++ < 30) {
    const match = /\\(?:d|t)?frac\s*\{/.exec(str);
    if (!match) break;
    const numStart = match.index + match[0].length - 1;
    const numGroup = readBalancedGroup(str, numStart, '{', '}');
    if (!numGroup) break;

    let denStart = numGroup.endIdx;
    while (denStart < str.length && /\s/.test(str[denStart])) denStart++;
    const denGroup = readBalancedGroup(str, denStart, '{', '}');
    if (!denGroup) break;

    const num = replaceLatexFracs(numGroup.content).trim();
    const den = replaceLatexFracs(denGroup.content).trim();
    const isAtomic = (v) => /^(?:\d+(?:\.\d+)?|[A-Za-z]|pi)$/.test(v);
    const wrapNum = isAtomic(num) ? num : `(${num})`;
    const wrapDen = isAtomic(den) ? den : `(${den})`;
    str = str.slice(0, match.index) + `${wrapNum}/${wrapDen}` + str.slice(denGroup.endIdx);
  }
  return str;
}

function replaceLatexSqrts(input) {
  let str = input;
  let guard = 0;
  while (guard++ < 30) {
    const match = /\\sqrt\s*(?:\[([^\]]+)\])?\s*\{/.exec(str);
    if (!match) break;
    const rootIndex = match[1]?.trim();
    const argStart = match.index + match[0].length - 1;
    const argGroup = readBalancedGroup(str, argStart, '{', '}');
    if (!argGroup) break;

    const inner = replaceLatexSqrts(argGroup.content).trim();
    const replacement = rootIndex ? `(${inner})^(1/(${rootIndex}))` : `sqrt(${inner})`;
    str = str.slice(0, match.index) + replacement + str.slice(argGroup.endIdx);
  }
  return str;
}

function replaceLatexPowers(input) {
  // Convert ^{...} to ^(...) when compound, or ^x when single token
  let str = input;
  let guard = 0;
  while (guard++ < 40) {
    const idx = str.indexOf('^{');
    if (idx === -1) break;
    const grp = readBalancedGroup(str, idx + 1, '{', '}');
    if (!grp) break;
    const inner = grp.content.trim();
    const replacement = /^[A-Za-z0-9]+$/.test(inner) ? `^${inner}` : `^(${inner})`;
    str = str.slice(0, idx) + replacement + str.slice(grp.endIdx);
  }
  return str;
}

function normalizeUnicode(str) {
  return str
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/【/g, '[')
    .replace(/】/g, ']')
    .replace(/，/g, ',')
    .replace(/[－−–—]/g, '-')
    .replace(/＋/g, '+')
    .replace(/[×·⋅]/g, '*')
    .replace(/÷/g, '/')
    .replace(/π/g, 'pi')
    .replace(/∞/g, 'INF')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3')
    .replace(/⁴/g, '^4')
    .replace(/√\s*\(/g, 'sqrt(')
    .replace(/√\s*([A-Za-z0-9]+)/g, 'sqrt($1)');
}

function stripLeadingAssignment(str) {
  // Only strip obvious LHS prefixes like "f'(x) =", "y' =", "dy/dx =", "y =", "h'(2) =", "(x, y) ="
  const trimmed = str.trim();
  const match = /^(?:[A-Za-z]'*\([^)]*\)|d[A-Za-z]\s*\/\s*d[A-Za-z]|[A-Za-z]'*|\(\s*[A-Za-z]\s*,\s*[A-Za-z]\s*\))\s*=\s*(.+)$/.exec(
    trimmed
  );
  return match ? match[1].trim() : trimmed;
}

function fixTrigAndFuncPowers(str) {
  // Handle sin^2(x) -> sin(x)^2 and sin^2 x -> sin(x)^2
  const powerParensRe = new RegExp(`\\b(${FUNC_ALT})\\s*\\^\\s*(\\([^)]+\\)|-?[0-9]+)\\s*\\(([^()]+)\\)`, 'g');
  let out = str.replace(powerParensRe, '$1($3)^$2');

  const powerBareRe = new RegExp(`\\b(${FUNC_ALT})\\s*\\^\\s*(\\([^)]+\\)|-?[0-9]+)\\s+([A-Za-z0-9]+)\\b`, 'g');
  out = out.replace(powerBareRe, '$1($3)^$2');

  // Handle bare function application like "tan x", "ln x", "cos x" (not followed by '(' or '^')
  const bareArgRe = new RegExp(`\\b(${FUNC_ALT})\\s+(?![(^])([A-Za-z0-9]+)\\b`, 'g');
  out = out.replace(bareArgRe, '$1($2)');

  return out;
}

function insertExplicitMultiplication(str) {
  // Protect known identifiers & constants with placeholder tokens during multiplication insertion
  const protectedTokens = [];
  const tokenRegex = new RegExp(`\\b(?:${FUNC_ALT}|pi|DNE|INF|NONE)\\b`, 'g');

  let work = str.replace(tokenRegex, (m) => {
    const id = `\uE000${protectedTokens.length}\uE001`;
    protectedTokens.push(m);
    return id;
  });

  // Insert * between number and variable/token/paren: 2x -> 2*x, 4(x+1) -> 4*(x+1), 9\uE000 -> 9*\uE000
  work = work.replace(/(\d)(?=[A-Za-z(\uE000])/g, '$1*');

  // Insert * between closing paren and opening paren/variable/number/token: )( -> )*(, )x -> )*x
  work = work.replace(/\)(?=[A-Za-z0-9(\uE000])/g, ')*');

  // Insert * between single standalone variable letter and opening paren or function token:
  // e.g., x(x+1) -> x*(x+1), x\uE000 -> x*\uE000 (do NOT split multi-letter identifiers like Gamma(1/2))
  work = work.replace(/(?<![A-Za-z])([A-Za-z])(?=\uE000|\()/g, '$1*');

  // Insert * between space-separated factors like "e^x tan(x)" or "x y" or "sec(x) tan(x)"
  work = work.replace(/([\w)\uE001])\s+(?=[A-Za-z(\uE000])/g, '$1*');

  // Restore protected tokens
  work = work.replace(/\uE000(\d+)\uE001/g, (_m, idx) => protectedTokens[Number(idx)]);

  // Fix e.g. e^(-2) where negative exponent had no parens: ^-2 -> ^(-2), ^-x -> ^(-x)
  work = work.replace(/\^\s*-\s*([A-Za-z0-9]+)/g, '^(-$1)');

  return work;
}

/**
 * Normalizes radio / checkbox choice answers like "[选项 B]", "选项B", "B.", "A, C" -> "B" or "A,C".
 */
export function sanitizeChoiceAnswer(rawValue, isMulti = false) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return '';

  if (!isMulti) {
    // Match "[选项 B]", "Option B", "B.", "(B)", or bare "B"
    const m =
      /(?:选项|option)\s*([A-Z0-9]+)/i.exec(raw) ||
      /^\(?([A-Z])\)?[.)。:：]?$/i.exec(raw) ||
      /\b([A-Z])\b/.exec(raw.toUpperCase());
    return m ? m[1].toUpperCase() : raw.toUpperCase();
  }

  // Multi-select: extract all option letters A-Z
  const letters = Array.from(
    new Set((raw.toUpperCase().match(/\b[A-Z]\b/g) || []).map((c) => c.toUpperCase()))
  );
  return letters.length > 0 ? letters.join(',') : raw.toUpperCase();
}

function sanitizeFormulaExpression(rawExpr) {
  let s = String(rawExpr ?? '').trim();
  if (!s) return '';

  // Preserve single variable or uppercase choice token untouched in expression context
  if (/^[A-Za-z]$/.test(s)) return s;
  if (/^(?:DNE|NONE|-?INF|MINF|NINF|INC|DEC|-?infinity)$/i.test(s)) {
    return /infinity/i.test(s) ? s.toLowerCase() : s.toUpperCase();
  }

  // Strip LaTeX sizing & spacing macros
  s = s
    .replace(/\\left\b|\\right\b|\\big\b|\\Big\b|\\bigg\b|\\Bigg\b/g, '')
    .replace(/\\[,;:! ]/g, ' ')
    .replace(/\\quad\b|\\qquad\b/g, ' ')
    .replace(/\\cdot\b|\\times\b/g, '*')
    .replace(/\\div\b/g, '/')
    .replace(/\\pi\b/g, ' pi ')
    .replace(/\\infty\b/g, ' INF ')
    .replace(/\\text\s*\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\s*\{([^}]*)\}/g, '$1');

  s = replaceLatexFracs(s);
  s = replaceLatexSqrts(s);
  s = replaceLatexPowers(s);

  // Strip remaining backslash before standard function names (\ln -> " ln", \sec -> " sec")
  // Leading space prevents variable-function glue like x\ln(8) -> xln(8)
  const latexFuncRe = new RegExp(`\\\\(${FUNC_ALT})\\b`, 'g');
  s = s.replace(latexFuncRe, ' $1');

  // Remove stray TeX braces if any remain around simple groups
  s = s.replace(/\{([^{}]+)\}/g, '($1)');

  s = fixTrigAndFuncPowers(s);

  // Preserve interval / set-union expressions like "(-infinity, -1/sqrt(3)) U (1/sqrt(3), infinity)"
  if (/(?:\)|])\s*U\s*(?:\(|\[)/.test(s)) {
    return s
      .split(/\s*U\s*/)
      .map((part) => sanitizeFormulaExpression(part.trim()))
      .join(' U ');
  }

  // Keep coordinate tuples / intervals like "(1, ln(2))" or "(-infinity, 0]" cleanly formatted around comma
  if (s.includes(',')) {
    const open = s[0];
    const close = s[s.length - 1];
    const isBracketed = (open === '(' || open === '[') && (close === ')' || close === ']');
    const inner = isBracketed ? s.slice(1, -1) : s;
    const parts = inner.split(',').map((part) => sanitizeFormulaExpression(part.trim()));
    return isBracketed ? `${open}${parts.join(', ')}${close}` : parts.join(', ');
  }

  s = insertExplicitMultiplication(s);

  // Tidy spaces around operators and parentheses while keeping clean syntax
  s = s
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*\*\s*/g, '*')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*\^\s*/g, '^')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^-\s+INF$/, '-INF');

  return s;
}

/**
 * Main sanitizer for a single ClassViva / WeBWorK answer string.
 * @param {string} rawValue
 * @param {string} slotKind 'text' | 'equation' | 'select' | 'radio' | 'checkbox'
 * @param {string} expectedVar Dependent variable for equation slots (defaults to 'y')
 */
export function sanitizeWebWorkAnswer(rawValue, slotKind = 'text', expectedVar = 'y') {
  if (slotKind === 'radio') return sanitizeChoiceAnswer(rawValue, false);
  if (slotKind === 'checkbox') return sanitizeChoiceAnswer(rawValue, true);
  if (slotKind === 'select') return String(rawValue ?? '').trim();

  let s = String(rawValue ?? '').trim();
  if (!s) return '';

  // Remove wrapping backticks or LaTeX math delimiters
  s = s
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/, '')
    .replace(/^`+|`+$/g, '')
    .replace(/^\$\$|\$\$$/g, '')
    .replace(/^\$|\$$/g, '')
    .replace(/^\\\(|\\\)$/g, '')
    .replace(/^\\\[|\\\]$/g, '')
    .trim();

  // Single matching uppercase letter (A, B, C, D...) or WeBWorK keywords: return cleanly untouched
  if (/^[A-Z]$/.test(s)) return s;
  if (/^(?:DNE|NONE|-?INF|MINF|NINF|INC|DEC|-?infinity|divergent|convergent)$/i.test(s)) {
    if (/infinity|divergent|convergent/i.test(s)) return s.toLowerCase();
    return s.toUpperCase();
  }

  s = normalizeUnicode(s);

  // Equation slots (e.g. help (equations) differential/implicit equations):
  // MUST preserve "=" and variable case, normalize "y(x) =" -> "y =", and AUTO-PREPEND "y =" if AI forgot it!
  if (slotKind === 'equation') {
    const depVar = /^[A-Za-z]$/.test(String(expectedVar || '').trim())
      ? String(expectedVar).trim()
      : 'y';
    const eqIdx = s.indexOf('=');
    if (eqIdx !== -1) {
      let rawLhs = s.slice(0, eqIdx).trim();
      // Normalize function notation LHS like "y(x) = ..." or "y(t) = ..." to bare variable "y = ..."
      const fnLhs = /^([A-Za-z])\s*\(\s*[A-Za-z]\s*\)$/.exec(rawLhs);
      if (fnLhs) {
        rawLhs = fnLhs[1];
      }
      const lhs = sanitizeFormulaExpression(rawLhs);
      const rhs = sanitizeFormulaExpression(s.slice(eqIdx + 1));
      return `${lhs} = ${rhs}`;
    }
    const rhsOnly = sanitizeFormulaExpression(s);
    if (!rhsOnly) return '';
    return `${depVar} = ${rhsOnly}`;
  }

  s = stripLeadingAssignment(s);

  // If an implicit equation remains after stripLeadingAssignment (e.g. "x^2 + y^2 = 25"), sanitize both sides cleanly
  const eqIdx = s.indexOf('=');
  if (eqIdx !== -1) {
    const lhs = sanitizeFormulaExpression(s.slice(0, eqIdx));
    const rhs = sanitizeFormulaExpression(s.slice(eqIdx + 1));
    return `${lhs} = ${rhs}`;
  }

  return sanitizeFormulaExpression(s);
}
