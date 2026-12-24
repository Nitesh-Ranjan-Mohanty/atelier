'use strict';
// The light theme, made from the dark one. The style sheets are written in dark colours; for every rule
// that sets a colour this writes a second rule, scoped to body.light, with the colour turned over.
// Run by build.js; nothing is read at run time.

function parseColor(text) {
  let m = /^#([\da-f]{3,8})$/i.exec(text);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(text);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : +m[4] };
  return null;
}

function toHsl({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

function fromHsl({ h, s, l }) {
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return { r: f(0), g: f(8), b: f(4) };
}

const hex = (n) => n.toString(16).padStart(2, '0');

/** Whether a colour is the blue (or other bright accent) that stays the same in both themes. */
function isAccent(c) {
  const { s, l } = toHsl(c);
  // Saturated, mid-dark, and dark enough that white text on it can be read: the blue buttons, not amber.
  return s > 0.45 && l >= 0.3 && l <= 0.5 && c.a === 1 && contrast(c, { r: 255, g: 255, b: 255 }) >= 3;
}

// How readable text is on a background (WCAG): 4.5 is the least for ordinary text.
function luminance({ r, g, b }) {
  const channel = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
// The darkest surface text is likely to sit on in the light theme (a hovered or selected row), so text that
// reads on it reads on every lighter one.
const WORST_SURFACE = { r: 0xd0, g: 0xd0, b: 0xd4 };

/** A dark-theme colour as its light-theme counterpart; accents stay, shadows stay black. */
function lighten(c) {
  const { h, s, l } = toHsl(c);
  if (c.a < 1 && l < 0.05) return c; // a shadow or a dim overlay is black in both
  if (isAccent(c)) return c;
  let next;
  if (l < 0.35) next = 1 - l * 0.6; // surfaces and borders: nearly white, still in the same order
  else if (l <= 0.65) next = s > 0.45 ? l : 1 - l; // mid greys flip; bright colours keep their weight
  else next = s > 0.45 ? Math.max(0.2, l - 0.3) : Math.max(0.12, 1 - l); // text and bright colours go dark enough to read
  let out = fromHsl({ h, s, l: next });
  // Anything that was light enough to be text in the dark theme must be readable as text now.
  if (l >= 0.35) {
    for (let step = 0; step < 40 && next > 0.08 && contrast(out, WORST_SURFACE) < 4.5; step++) {
      next -= 0.01;
      out = fromHsl({ h, s, l: next });
    }
  }
  return { ...out, a: c.a };
}

function format(c) {
  const alpha = c.a < 1 ? hex(Math.round(c.a * 255)) : '';
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}${alpha}`;
}

const COLOR = /#[\da-f]{8}\b|#[\da-f]{6}\b|#[\da-f]{3,4}\b|rgba?\([^)]*\)/gi;
// Not global, so testing with it leaves no position behind.
const HAS_COLOR = new RegExp(COLOR.source, 'i');
const mapColors = (value) => value.replace(COLOR, (text) => {
  const c = parseColor(text);
  return c ? format(lighten(c)) : text;
});

// Declarations split on ';', but not inside brackets or quotes.
function declarations(body) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map((d) => d.trim()).filter(Boolean).map((d) => {
    const colon = d.indexOf(':');
    return colon < 0 ? null : { prop: d.slice(0, colon).trim(), value: d.slice(colon + 1).trim() };
  }).filter(Boolean);
}

// The top-level { } blocks of a style sheet, with what comes before each.
function blocks(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let prelude = css.slice(i, open);
    const semi = prelude.lastIndexOf(';');
    if (semi >= 0) prelude = prelude.slice(semi + 1);
    let depth = 1;
    let j = open + 1;
    let quote = null;
    while (j < css.length && depth) {
      const ch = css[j];
      if (quote) { if (ch === '\\') j++; else if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
      j++;
    }
    out.push({ prelude: prelude.trim(), body: css.slice(open + 1, j - 1) });
    i = j;
  }
  return out;
}

function splitSelectors(list) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(' || list[i] === '[') depth++;
    else if (list[i] === ')' || list[i] === ']') depth--;
    else if (list[i] === ',' && depth === 0) { out.push(list.slice(start, i)); start = i + 1; }
  }
  out.push(list.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

const scope = (selector) => (/^body(?![\w-])/.test(selector) ? selector.replace(/^body/, 'body.light') : /^(?:html|:root)(?![\w-])/.test(selector) ? `body.light` : `body.light ${selector}`);
const isWhite = (value) => { const c = parseColor(value.trim()); return !!c && c.a === 1 && toHsl(c).l > 0.9 && toHsl(c).s < 0.1; };

function convertBlocks(css) {
  const out = [];
  for (const { prelude, body } of blocks(css)) {
    if (/^@(?:keyframes|font-face|-webkit-keyframes)/.test(prelude)) continue;
    if (prelude.startsWith('@')) {
      const inner = convertBlocks(body);
      if (inner.length) out.push(`${prelude} {\n${inner.join('\n')}\n}`);
      continue;
    }
    const decls = declarations(body).filter((d) => !d.value.includes('url(') && HAS_COLOR.test(d.value));
    if (!decls.length) continue;
    // White text on a blue button stays white.
    const onAccent = declarations(body).some((d) => /^background/.test(d.prop) && [...d.value.matchAll(COLOR)].some((m) => { const c = parseColor(m[0]); return c && isAccent(c); }));
    const kept = decls.map((d) => (d.prop === 'color' && onAccent && isWhite(d.value) ? `${d.prop}: ${d.value}` : `${d.prop}: ${mapColors(d.value)}`));
    // A rule that only changes the background to a blue or deep red inherits its text colour from another
    // rule, which is dark here; it must say white.
    if (onAccent && !declarations(body).some((d) => d.prop === 'color')) kept.push('color: #fff');
    out.push(`${splitSelectors(prelude).map(scope).join(', ')} { ${kept.join('; ')}; }`);
  }
  return out;
}

/** The rules that turn a dark style sheet into the light theme. */
function convert(css) {
  return convertBlocks(css.replace(/\/\*[\s\S]*?\*\//g, '')).join('\n');
}

module.exports = { convert, lighten, parseColor, format, contrast, blocks, declarations, splitSelectors };
