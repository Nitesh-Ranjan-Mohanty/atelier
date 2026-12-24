// Abbreviations that expand into markup: ul>li.item*3 becomes a list, and p10 becomes padding: 10px;.
// Pure functions, so they can be tested without an editor. Output is a CodeMirror snippet template:
// ${1}, ${2} are the places Tab visits.

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'button', 'cite', 'code', 'em', 'i', 'kbd', 'label', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var']);
const KNOWN = new Set([...VOID, ...INLINE, 'article', 'aside', 'blockquote', 'body', 'canvas', 'caption', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'html', 'iframe', 'li', 'main', 'nav', 'ol', 'optgroup', 'option', 'p', 'pre', 'script', 'section', 'select', 'style', 'summary', 'table', 'tbody', 'td',
  'template', 'textarea', 'tfoot', 'th', 'thead', 'title', 'tr', 'ul', 'video', 'audio']);
// What a tag with nothing said about it gets.
const DEFAULT_ATTRS = { a: [['href', '']], img: [['src', ''], ['alt', '']], input: [['type', 'text']], link: [['rel', 'stylesheet'], ['href', '']], script: [], form: [['action', '']] };
const CHILD_OF = { ul: 'li', ol: 'li', table: 'tr', thead: 'tr', tbody: 'tr', tfoot: 'tr', tr: 'td', select: 'option', optgroup: 'option', dl: 'dt' };

class Parser {
  constructor(text) { this.s = text; this.i = 0; }
  peek() { return this.s[this.i]; }
  take(re) {
    const m = re.exec(this.s.slice(this.i));
    if (!m) return null;
    this.i += m[0].length;
    return m[0];
  }

  // A balanced stretch up to the closing character, which is consumed.
  until(close) {
    const start = this.i;
    while (this.i < this.s.length && this.s[this.i] !== close) this.i++;
    if (this.i >= this.s.length) throw new Error(`missing ${close}`);
    return this.s.slice(start, this.i++);
  }

  item() {
    if (this.peek() === '(') {
      this.i++;
      const inner = this.chain(')');
      if (this.peek() !== ')') throw new Error('missing )');
      this.i++;
      const node = { group: inner.nodes, count: this.times() };
      return node;
    }
    const node = { tag: this.take(/^[A-Za-z][\w:-]*/), id: '', classes: [], attrs: [], text: null, children: [], count: 1 };
    for (;;) {
      const c = this.peek();
      if (c === '#') { this.i++; node.id = this.take(/^[\w$-]+/) ?? ''; }
      else if (c === '.') { this.i++; node.classes.push(this.take(/^[\w$-]+/) ?? ''); }
      else if (c === '[') { this.i++; node.attrs.push(...attrsOf(this.until(']'))); }
      else if (c === '{') { this.i++; node.text = this.until('}'); }
      else break;
    }
    if (!node.tag && !node.id && !node.classes.length && !node.attrs.length && node.text === null) throw new Error('nothing to expand');
    node.count = this.times();
    return node;
  }

  times() {
    if (this.peek() !== '*') return 1;
    this.i++;
    const n = Number(this.take(/^\d+/));
    if (!n || n > 100) throw new Error('bad count');
    return n;
  }

  // item ( > item | + item | ^ item )*, up to an unmatched close bracket.
  chain(close) {
    const top = [];
    let level = top;
    const path = [];
    let last = this.item();
    level.push(last);
    while (this.i < this.s.length && this.peek() !== close) {
      const c = this.s[this.i++];
      if (c === '>') { path.push(level); level = last.group ? last.group.at(-1).children : last.children; }
      else if (c === '^') { level = path.pop() ?? top; while (this.peek() === '^') { this.i++; level = path.pop() ?? top; } }
      else if (c !== '+') throw new Error(`unexpected ${c}`);
      last = this.item();
      level.push(last);
    }
    return { nodes: top };
  }
}

function attrsOf(text) {
  const out = [];
  for (const m of text.matchAll(/([\w:@.-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) out.push([m[1], m[2] ?? m[3] ?? m[4] ?? '']);
  return out;
}

const number = (text, n) => text.replace(/\$+/g, (d) => String(n).padStart(d.length, '0'));
const escapeSnippet = (text) => text.replace(/[\\${}]/g, (c) => `\\${c}`);

/**
 * @param {string} abbreviation
 * @param {{ jsx?: boolean }} [options]
 * @returns {string | null} a snippet template, or null when this is not an abbreviation
 */
export function expandMarkup(abbreviation, { jsx = false } = {}) {
  const text = abbreviation.trim();
  if (!text || /\s/.test(text.replace(/\{[^}]*\}|\[[^\]]*\]/g, ''))) return null;
  // A lone word is only an abbreviation when it is a tag; otherwise Tab should do what it always does.
  if (/^[A-Za-z][\w:-]*$/.test(text) && !KNOWN.has(text)) return null;
  let tree;
  try {
    const parser = new Parser(text);
    tree = parser.chain(null);
    if (parser.i < text.length) return null;
  } catch {
    return null;
  }
  let stop = 0;
  const lines = [];

  function emit(nodes, depth, parent, into) {
    for (const node of nodes) {
      for (let n = 1; n <= node.count; n++) {
        if (node.group) { emit(node.group, depth, parent, into); continue; }
        const tag = node.tag ?? (CHILD_OF[parent] ?? (INLINE.has(parent) ? 'span' : 'div'));
        const classes = node.classes.map((c) => number(c, n));
        const attrs = [...(node.id ? [['id', number(node.id, n)]] : []), ...(classes.length ? [[jsx ? 'className' : 'class', classes.join(' ')]] : []),
          ...node.attrs.map(([k, v]) => [k, number(v, n)])];
        for (const [k, v] of DEFAULT_ATTRS[tag] ?? []) if (!attrs.some(([name]) => name === k)) attrs.push([k, v]);
        const open = `<${tag}${attrs.map(([k, v]) => ` ${k}="${v === '' && !node.attrs.some(([name]) => name === k) ? `\${${++stop}}` : escapeSnippet(v)}"`).join('')}`;
        const pad = '  '.repeat(depth);
        if (VOID.has(tag)) { into.push(`${pad}${open}${jsx ? ' />' : '>'}`); continue; }
        const body = node.text === null ? null : escapeSnippet(number(node.text, n));
        if (!node.children.length) {
          into.push(`${pad}${open}>${body ?? `\${${++stop}}`}</${tag}>`);
          continue;
        }
        const inner = [];
        if (body !== null) inner.push(`${pad}  ${body}`);
        emit(node.children, depth + 1, tag, inner);
        into.push(`${pad}${open}>`, ...inner, `${pad}</${tag}>`);
      }
    }
  }
  emit(tree.nodes, 0, '', lines);
  return lines.join('\n');
}

// Property abbreviations: the letters before a number or a keyword.
const CSS = {
  m: 'margin', mt: 'margin-top', mr: 'margin-right', mb: 'margin-bottom', ml: 'margin-left',
  p: 'padding', pt: 'padding-top', pr: 'padding-right', pb: 'padding-bottom', pl: 'padding-left',
  w: 'width', h: 'height', miw: 'min-width', maw: 'max-width', mih: 'min-height', mah: 'max-height',
  t: 'top', r: 'right', b: 'bottom', l: 'left', z: 'z-index', fz: 'font-size', fw: 'font-weight', lh: 'line-height',
  bd: 'border', bdrs: 'border-radius', br: 'border-radius', g: 'gap', op: 'opacity', c: 'color', bg: 'background', bgc: 'background-color',
  ff: 'font-family', ta: 'text-align', td: 'text-decoration', tt: 'text-transform', cur: 'cursor', ov: 'overflow', fl: 'flex', gtc: 'grid-template-columns', gtr: 'grid-template-rows',
};
const CSS_WORDS = {
  d: { '': 'display', n: 'none', b: 'block', f: 'flex', g: 'grid', i: 'inline', ib: 'inline-block', if: 'inline-flex' },
  pos: { '': 'position', a: 'absolute', r: 'relative', f: 'fixed', s: 'sticky', st: 'static' },
  jc: { '': 'justify-content', c: 'center', sb: 'space-between', sa: 'space-around', fs: 'flex-start', fe: 'flex-end' },
  ai: { '': 'align-items', c: 'center', s: 'stretch', fs: 'flex-start', fe: 'flex-end' },
  fd: { '': 'flex-direction', c: 'column', r: 'row' },
  ta: { '': 'text-align', c: 'center', l: 'left', r: 'right', j: 'justify' },
  fw: { '': 'font-weight', b: 'bold', n: 'normal' },
  ov: { '': 'overflow', h: 'hidden', a: 'auto', s: 'scroll' },
  cur: { '': 'cursor', p: 'pointer', d: 'default' },
  bxz: { '': 'box-sizing', bb: 'border-box', cb: 'content-box' },
};
const SHORTHAND = { df: 'display: flex;', dg: 'display: grid;', dn: 'display: none;', db: 'display: block;', aic: 'align-items: center;', jcc: 'justify-content: center;', jcsb: 'justify-content: space-between;', posa: 'position: absolute;', posr: 'position: relative;' };

/** Expands a CSS abbreviation such as p10-20, mt-4, w100p, d:f or df into a declaration; null if it is none. */
export function expandCss(abbreviation) {
  const text = abbreviation.trim();
  if (SHORTHAND[text]) return SHORTHAND[text];
  let m = /^([a-z]+):([a-z]*)$/.exec(text);
  if (m && CSS_WORDS[m[1]]?.[m[2]]) return `${CSS_WORDS[m[1]]['']}: ${CSS_WORDS[m[1]][m[2]]};`;
  // The first value may be negative (mt-4); a dash between values only separates them (m10-20).
  m = /^([a-z]+?)(-?\d+(?:\.\d+)?)(p|e|r|vh|vw|%)?((?:-\d+(?:\.\d+)?(?:p|e|r|vh|vw|%)?)*)$/.exec(text);
  if (!m) return null;
  const property = CSS[m[1]];
  if (!property) return null;
  const unitOf = (unit, n) => (property === 'opacity' || property === 'z-index' || property === 'font-weight' || property === 'flex' ? '' : unit === 'p' ? '%' : unit === 'e' ? 'em' : unit === 'r' ? 'rem' : unit ?? (n === 0 ? '' : 'px'));
  const values = [`${m[2]}${unitOf(m[3], Number(m[2]))}`];
  for (const more of m[4].matchAll(/-(\d+(?:\.\d+)?)(p|e|r|vh|vw|%)?/g)) values.push(`${more[1]}${unitOf(more[2], Number(more[1]))}`);
  return `${property}: ${values.join(' ')};`;
}

/** The abbreviation just before the cursor, and where it starts. */
export function abbreviationBefore(lineText, column) {
  const before = lineText.slice(0, column);
  const m = /(?:^|[\s>}])([\w.#*+^()[\]{}$:=@"'!%>-]+(?:\{[^}]*\})?)$/.exec(before);
  if (!m) return null;
  let abbreviation = m[1];
  // A tag that was just closed is not part of it: <p>ul>li.
  const cut = abbreviation.lastIndexOf('}');
  if (cut >= 0 && !/\{[^}]*$/.test(abbreviation.slice(0, cut + 1)) && cut === abbreviation.length - 1 && !abbreviation.includes('{')) abbreviation = abbreviation.slice(cut + 1);
  return { text: abbreviation, from: column - abbreviation.length };
}

/**
 * Wraps text in what an abbreviation makes: `ul>li` around "one" gives a list with one item. The text goes
 * between the first pair of tags that has a place to type; other places (such as an href) stay empty.
 * @param {string} abbreviation
 * @param {string} text
 * @param {{ jsx?: boolean }} [options]
 * @returns {{ text: string, cursor: number | null } | null} the new text, and where to put the cursor (the first empty place, if any)
 */
export function wrapWith(abbreviation, text, options = {}) {
  const template = expandMarkup(abbreviation.trim(), options);
  if (!template) return null;
  const places = [...template.matchAll(/\$\{(\d+)(?::([^}]*))?\}/g)];
  const content = places.find((m) => template[m.index - 1] === '>' && template.slice(m.index + m[0].length).startsWith('<'));
  if (!content) return null;
  let out = '';
  let last = 0;
  let cursor = null;
  for (const m of places) {
    out += template.slice(last, m.index);
    last = m.index + m[0].length;
    if (m === content) {
      if (text.includes('\n')) {
        // Several lines go on lines of their own, one level in.
        const lineStart = out.lastIndexOf('\n') + 1;
        const indent = /^\s*/.exec(out.slice(lineStart))[0];
        out += `\n${indent}  ${text.split('\n').join(`\n${indent}  `)}\n${indent}`;
      } else out += text;
    } else {
      if (cursor === null && !m[2]) cursor = out.length;
      out += m[2] ?? '';
    }
  }
  out += template.slice(last);
  return { text: out, cursor };
}
