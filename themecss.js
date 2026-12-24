'use strict';
// The colour themes' hook into the style sheets. The sheets are written in one dark palette; this finds every
// place a surface, border, text or accent colour of that palette is used and writes a second rule that reads the
// colour from a variable (--t-bg, --t-border, …) with the original as its fallback. A theme sets the variables on
// <body data-theme>; with none set, nothing changes. Run by build.js, like lightcss.js, so nothing is read at run time.
const { blocks, declarations, splitSelectors, lighten, parseColor, format } = require('./lightcss');

// The palette's colours, by the part of the interface they paint.
const ROLE_OF = {
  '#181818': 'bg',
  '#1f1f1f': 'editorBg',
  '#252526': 'panelBg', '#202020': 'panelBg',
  '#2b2b2b': 'border', '#2d2d2d': 'border', '#333333': 'border',
  '#454545': 'borderStrong', '#3c3c3c': 'borderStrong',
  '#313131': 'inputBg',
  '#2a2d2e': 'hover',
  '#37373d': 'selected',
  '#04395e': 'activeSelection',
  '#0078d4': 'accent', '#0e639c': 'accent',
  '#3794ff': 'link', '#2aaaff': 'link',
  '#cccccc': 'fg', '#d7d7d7': 'fg', '#e7e7e7': 'fg',
  '#9d9d9d': 'fgMuted', '#9c9c9c': 'fgMuted',
  '#8c8c8c': 'fgDim', '#868686': 'fgDim',
};
const ROLES = [...new Set(Object.values(ROLE_OF))];

const COLOR = /#[\da-f]{8}\b|#[\da-f]{6}\b|#[\da-f]{3,4}\b/gi;

/** "#ccc" as "#cccccc"; a colour with transparency is not one of the palette's. */
function normal(token) {
  const t = token.toLowerCase();
  if (/^#[\da-f]{3}$/.test(t)) return `#${[...t.slice(1)].map((c) => c + c).join('')}`;
  return /^#[\da-f]{6}$/.test(t) ? t : null;
}

const scope = (selector, extra) => {
  if (/^body(?![\w-])/.test(selector)) return selector.replace(/^body/, `body[data-theme]${extra}`);
  if (/^(?:html|:root)(?![\w-])/.test(selector)) return `body[data-theme]${extra}`;
  return `body[data-theme]${extra} ${selector}`;
};

/** Each value with its palette colours replaced by variables, falling back to the colour itself or its light counterpart. */
function themed(value, light) {
  let used = false;
  const out = value.replace(COLOR, (token) => {
    const hex = normal(token);
    const role = hex && ROLE_OF[hex];
    if (!role) return token;
    used = true;
    const fallback = light ? format(lighten(parseColor(hex))) : token;
    return `var(--t-${role}, ${fallback})`;
  });
  return used ? out : null;
}

function convertBlocks(css, light) {
  const out = [];
  for (const { prelude, body } of blocks(css)) {
    if (/^@(?:keyframes|font-face|-webkit-keyframes)/.test(prelude)) continue;
    if (prelude.startsWith('@')) {
      const inner = convertBlocks(body, light);
      if (inner.length) out.push(`${prelude} {\n${inner.join('\n')}\n}`);
      continue;
    }
    const decls = declarations(body).filter((d) => !d.value.includes('url(')).map((d) => ({ ...d, value: themed(d.value, light) })).filter((d) => d.value);
    if (!decls.length) continue;
    out.push(`${splitSelectors(prelude).map((s) => scope(s, light ? '.light' : '')).join(', ')} { ${decls.map((d) => `${d.prop}: ${d.value}`).join('; ')}; }`);
  }
  return out;
}

/** The rules that let a theme's variables repaint a dark style sheet (and the light conversion of it). */
function convert(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...convertBlocks(clean, false), ...convertBlocks(clean, true)].join('\n');
}

module.exports = { convert, ROLES, ROLE_OF };
