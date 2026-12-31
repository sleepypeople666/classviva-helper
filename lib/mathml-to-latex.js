/**
 * Lightweight MathML-to-LaTeX converter for ClassViva / Moodle (MathJax v2 & v3, KaTeX).
 * Attaches to globalThis.ClassVivaMathML so it works both in content scripts and Node tests.
 */
(function initMathMLConverter(globalObj) {
  'use strict';

  const OPERATOR_MAP = {
    '\u2212': '-', // minus sign
    '\u00D7': '\\times ',
    '\u00B7': '\\cdot ',
    '\u22C5': '\\cdot ',
    '\u00F7': '\\div ',
    '\u2264': '\\le ',
    '\u2265': '\\ge ',
    '\u2260': '\\ne ',
    '\u2248': '\\approx ',
    '\u221E': '\\infty ',
    '\u2202': '\\partial ',
    '\u222B': '\\int ',
    '\u2211': '\\sum ',
    '\u220F': '\\prod ',
    '\u03C0': '\\pi ',
    '\u03B8': '\\theta ',
    '\u03B1': '\\alpha ',
    '\u03B2': '\\beta ',
    '\u03B3': '\\gamma ',
    '\u03B4': '\\delta ',
    '\u03BB': '\\lambda ',
    '\u03BC': '\\mu ',
    '\u03C3': '\\sigma ',
    '\u03C6': '\\phi ',
    '\u03C9': '\\omega ',
    '\u0394': '\\Delta ',
    '\u03A9': '\\Omega ',
    '\u2032': "'",
    '\u2033': "''",
    '\u2061': '', // function application invisible char
    '\u2062': '', // invisible times
    '\u2063': '', // invisible separator
    '\u00A0': ' '
  };

  function normalizeText(str) {
    let out = '';
    for (const ch of String(str || '')) {
      if (Object.prototype.hasOwnProperty.call(OPERATOR_MAP, ch)) {
        out += OPERATOR_MAP[ch];
      } else {
        out += ch;
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function childElements(node) {
    if (!node || !node.childNodes) return [];
    const list = [];
    for (const child of node.childNodes) {
      if (child.nodeType === 1) list.push(child);
    }
    return list;
  }

  function tagNameOf(node) {
    return String(node.localName || node.tagName || '').toLowerCase().replace(/^.*:/, '');
  }

  function convertNode(node) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return normalizeText(node.nodeValue);
    }
    if (node.nodeType !== 1) return '';

    const tag = tagNameOf(node);
    const kids = childElements(node);

    switch (tag) {
      case 'math':
      case 'mrow':
      case 'mstyle':
      case 'mpadded':
      case 'mphantom':
      case 'merror':
      case 'menclose': {
        if (kids.length === 0) return normalizeText(node.textContent);
        return kids.map(convertNode).join('');
      }
      case 'semantics': {
        for (const child of kids) {
          if (tagNameOf(child) === 'annotation') {
            const enc = (child.getAttribute?.('encoding') || '').toLowerCase();
            if (enc.includes('tex') || enc.includes('latex')) {
              return (child.textContent || '').trim();
            }
          }
        }
        return kids.length > 0 ? convertNode(kids[0]) : normalizeText(node.textContent);
      }
      case 'annotation':
      case 'annotation-xml':
        return '';
      case 'mi':
      case 'mn':
      case 'mo':
      case 'mtext':
      case 'ms': {
        const text = normalizeText(node.textContent);
        if (!text) return '';
        if (tag === 'mtext') return `\\text{${text}}`;
        if (tag === 'mi' && /^[a-z]{2,}$/i.test(text)) {
          const funcs = new Set([
            'sin', 'cos', 'tan', 'sec', 'csc', 'cot',
            'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
            'ln', 'log', 'exp', 'lim', 'det', 'max', 'min'
          ]);
          if (funcs.has(text.toLowerCase())) return `\\${text.toLowerCase()} `;
        }
        return text;
      }
      case 'mfrac': {
        const num = convertNode(kids[0]) || '';
        const den = convertNode(kids[1]) || '';
        return `\\frac{${num}}{${den}}`;
      }
      case 'msqrt': {
        const inner = kids.map(convertNode).join('');
        return `\\sqrt{${inner}}`;
      }
      case 'mroot': {
        const base = convertNode(kids[0]) || '';
        const index = convertNode(kids[1]) || '';
        return `\\sqrt[${index}]{${base}}`;
      }
      case 'msup': {
        const base = convertNode(kids[0]) || '';
        const sup = convertNode(kids[1]) || '';
        if (sup === "'" || sup === "''") return `${base}${sup}`;
        return `${base}^{${sup}}`;
      }
      case 'msub': {
        const base = convertNode(kids[0]) || '';
        const sub = convertNode(kids[1]) || '';
        return `${base}_{${sub}}`;
      }
      case 'msubsup': {
        const base = convertNode(kids[0]) || '';
        const sub = convertNode(kids[1]) || '';
        const sup = convertNode(kids[2]) || '';
        return `${base}_{${sub}}^{${sup}}`;
      }
      case 'mover': {
        const base = convertNode(kids[0]) || '';
        const over = convertNode(kids[1]) || '';
        if (over === '-' || over === '\u00AF') return `\\overline{${base}}`;
        if (over === '\u2192') return `\\vec{${base}}`;
        return `${base}^{${over}}`;
      }
      case 'munder': {
        const base = convertNode(kids[0]) || '';
        const under = convertNode(kids[1]) || '';
        return `${base}_{${under}}`;
      }
      case 'munderover': {
        const base = convertNode(kids[0]) || '';
        const under = convertNode(kids[1]) || '';
        const over = convertNode(kids[2]) || '';
        return `${base}_{${under}}^{${over}}`;
      }
      case 'mfenced': {
        const open = node.getAttribute?.('open') ?? '(';
        const close = node.getAttribute?.('close') ?? ')';
        const sep = node.getAttribute?.('separators') ?? ',';
        const parts = kids.map(convertNode);
        return `${open}${parts.join(sep.charAt(0) || ',')}${close}`;
      }
      case 'mtable': {
        const rows = kids.map(convertNode).filter(Boolean);
        return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
      }
      case 'mtr': {
        const cells = kids.map(convertNode);
        return cells.join(' & ');
      }
      case 'mtd': {
        return kids.map(convertNode).join('');
      }
      case 'mspace':
        return ' ';
      default:
        if (kids.length > 0) return kids.map(convertNode).join('');
        return normalizeText(node.textContent);
    }
  }

  function mathMLToLatex(mathNode) {
    const raw = convertNode(mathNode);
    return raw.replace(/\s{2,}/g, ' ').trim();
  }

  globalObj.ClassVivaMathML = {
    mathMLToLatex,
    normalizeText
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
