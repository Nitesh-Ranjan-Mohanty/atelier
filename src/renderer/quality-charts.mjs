// Small charts for the Quality window, drawn in SVG and HTML with no library. They follow one
// set of rules: thin marks, hairline grid, direct labels, a readout on hover and on the keyboard,
// and text in the ink colours, never in a series colour.
const SVG = 'http://www.w3.org/2000/svg';
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};
const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };

// Validated against the dark surface (see the data-viz palette): one colour for each kind of issue.
export const TYPE_COLOR = { bug: '#e76624', vulnerability: '#9887ef', hotspot: '#00a888', smell: '#338ced' };
export const INK = { primary: '#efefef', secondary: '#9c9c9c', grid: '#303030', baseline: '#474747', surface: '#1f1f1f' };
const SERIES = '#338ced';

// One readout shared by every chart in the window.
let tip = null;
function tooltip() {
  if (!tip) {
    tip = el('div', { className: 'qw-tip', role: 'tooltip' });
    tip.hidden = true;
    document.body.append(tip);
  }
  return tip;
}
function showTip(x, y, rows, heading) {
  const t = tooltip();
  t.replaceChildren(...(heading ? [el('div', { className: 'qw-tip-head', textContent: heading })] : []), ...rows.map((r) => el('div', { className: 'qw-tip-row' },
    r.color ? el('i', { className: 'qw-tip-key', style: `background:${r.color}` }) : '', el('strong', { textContent: r.value }), el('span', { textContent: r.label }))));
  t.hidden = false;
  const { width, height } = t.getBoundingClientRect();
  t.style.left = `${Math.max(4, Math.min(x + 14, innerWidth - width - 4))}px`;
  t.style.top = `${Math.max(4, Math.min(y + 14, innerHeight - height - 4))}px`;
}
const hideTip = () => { if (tip) tip.hidden = true; };

// Horizontal bars with the value at the tip. rows: [{ label, value, color?, hint?, run? }]
export function barChart(rows, { format = (v) => v.toLocaleString('en'), label = 'Bar chart' } = {}) {
  const box = el('div', { className: 'qw-bars', role: 'list' });
  box.setAttribute('aria-label', label);
  const max = Math.max(1, ...rows.map((r) => r.value));
  for (const r of rows) {
    const row = el(r.run ? 'button' : 'div', { className: 'qw-bar-row', role: 'listitem' });
    if (r.run) row.addEventListener('click', r.run);
    const name = el('span', { className: 'qw-bar-name', textContent: r.label, title: r.label });
    const fill = el('i', { className: 'qw-bar-fill', style: `width:${Math.max(r.value ? 1.5 : 0, (r.value / max) * 100)}%;background:${r.color ?? SERIES}` });
    row.append(name, el('span', { className: 'qw-bar-track' }, fill), el('b', { className: 'qw-bar-value', textContent: format(r.value) }));
    const show = (e) => { const b = row.getBoundingClientRect(); showTip(e.clientX ?? b.left + 40, e.clientY ?? b.bottom, [{ value: format(r.value), label: r.label, color: r.color ?? SERIES }, ...(r.hint ? [{ value: '', label: r.hint }] : [])]); };
    row.addEventListener('pointermove', show);
    row.addEventListener('pointerleave', hideTip);
    row.addEventListener('focus', show);
    row.addEventListener('blur', hideTip);
    box.append(row);
  }
  if (!rows.length) box.append(el('p', { className: 'qw-muted', textContent: 'Nothing to show.' }));
  return box;
}

// A few recent values as a line, with no axes: the shape and where it ends. values: numbers or null.
export function sparkline(values, { label, color = SERIES, width = 120, height = 28 } = {}) {
  const real = values.filter((v) => v !== null && v !== undefined);
  const root = svg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'qw-spark', role: 'img', 'aria-label': label ?? 'Trend' });
  if (real.length < 2) { root.setAttribute('aria-label', `${label ?? 'Trend'}: not enough history yet`); root.classList.add('empty'); return root; }
  const lo = Math.min(...real);
  const hi = Math.max(...real);
  const span = hi - lo || 1;
  const pad = 4;
  const at = (v, i) => [pad + (i / (values.length - 1)) * (width - 2 * pad - 4), height - pad - ((v - lo) / span) * (height - 2 * pad)];
  const pts = values.map((v, i) => (v === null || v === undefined ? null : at(v, i))).filter(Boolean);
  root.append(svg('path', { d: pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const [ex, ey] = pts.at(-1);
  root.append(svg('circle', { cx: ex, cy: ey, r: 4, fill: color, stroke: INK.surface, 'stroke-width': 2 }));
  return root;
}

const nice = (max) => { if (max <= 0) return 1; const p = 10 ** Math.floor(Math.log10(max)); const f = max / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; };
const day = (t) => new Date(t).toLocaleDateString('en', { month: 'short', day: 'numeric' });
const stamp = (t) => new Date(t).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });

// A line chart over time with a crosshair. series: [{ key, name, color }]; points: [{ t, rev, branch,
// profile, values: { [key]: number|null } }]. reference: { value, label } draws a dashed target.
export function lineChart({ title, series, points, format = (v) => v.toLocaleString('en'), max: fixedMax, reference, label, whole = false }) {
  const W = 480;
  const H = 170;
  const m = { l: 40, r: 56, t: 14, b: 24 };
  const wrap = el('figure', { className: 'qw-chart' });
  wrap.append(el('figcaption', {}, el('span', { textContent: title })));
  if (series.length > 1) wrap.firstChild.append(el('span', { className: 'qw-legend' }, ...series.map((s) => el('span', {}, el('i', { style: `background:${s.color}` }), s.name))));
  const real = points.filter((p) => series.some((s) => p.values[s.key] !== null && p.values[s.key] !== undefined));
  if (!real.length) { wrap.append(el('p', { className: 'qw-muted', textContent: 'No data yet.' })); return wrap; }
  const values = real.flatMap((p) => series.map((s) => p.values[s.key]).filter((v) => v !== null && v !== undefined));
  // Counts of a few things get a tick for each whole number, not 1, 1 and 0.
  const high = Math.max(...values, reference?.value ?? 0);
  const top = fixedMax ?? (whole && high <= 4 ? Math.max(1, Math.ceil(high)) : nice(high));
  const ticks = whole && top <= 4 ? Array.from({ length: top + 1 }, (_, i) => i / top) : [0, 0.5, 1];
  const t0 = real[0].t;
  const t1 = real.at(-1).t;
  const x = (t) => m.l + (real.length === 1 || t1 === t0 ? (W - m.l - m.r) / 2 : ((t - t0) / (t1 - t0)) * (W - m.l - m.r));
  const y = (v) => m.t + (1 - v / top) * (H - m.t - m.b);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'qw-line', role: 'img', tabindex: 0 });
  root.setAttribute('aria-label', label ?? `${title}: ${series.map((s) => `${s.name} ${format(real.at(-1).values[s.key] ?? 0)}`).join(', ')} at the last analysis of ${real.length}. Use the arrow keys to read each analysis.`);
  for (const f of ticks) {
    const v = top * f;
    root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: f === 0 ? INK.baseline : INK.grid, 'stroke-width': 1 }));
    root.append(svg('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'qw-tick' }, document.createTextNode(format(v))));
  }
  for (const [i, p] of [[0, real[0]], [real.length - 1, real.at(-1)]]) {
    if (i === 0 || real.length > 1) root.append(svg('text', { x: x(p.t), y: H - 6, 'text-anchor': i === 0 ? 'start' : 'end', class: 'qw-tick' }, document.createTextNode(day(p.t))));
  }
  if (reference) {
    root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y(reference.value), y2: y(reference.value), stroke: INK.secondary, 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }));
    root.append(svg('text', { x: W - m.r + 4, y: y(reference.value) + 4, class: 'qw-tick' }, document.createTextNode(reference.label)));
  }
  // Where the rules changed, so a jump is not mistaken for the code getting better or worse.
  real.forEach((p, i) => {
    if (i && p.profile !== real[i - 1].profile) {
      root.append(svg('line', { x1: x(p.t), x2: x(p.t), y1: m.t, y2: H - m.b, stroke: INK.secondary, 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }));
      root.append(svg('text', { x: x(p.t) + 4, y: m.t + 8, class: 'qw-tick' }, document.createTextNode('Rules changed')));
    }
  });
  for (const s of series) {
    const line = real.map((p) => [p, p.values[s.key]]).filter(([, v]) => v !== null && v !== undefined);
    if (series.length === 1 && line.length > 1) root.append(svg('path', { d: `${line.map(([p, v], i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(v).toFixed(1)}`).join(' ')} L${x(line.at(-1)[0].t)} ${y(0)} L${x(line[0][0].t)} ${y(0)} Z`, fill: s.color, opacity: 0.1 }));
    if (line.length > 1) root.append(svg('path', { d: line.map(([p, v], i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)} ${y(v).toFixed(1)}`).join(' '), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    const [lp, lv] = line.at(-1);
    root.append(svg('circle', { cx: x(lp.t), cy: y(lv), r: 4, fill: s.color, stroke: INK.surface, 'stroke-width': 2 }));
  }
  const cross = svg('line', { y1: m.t, y2: H - m.b, stroke: INK.secondary, 'stroke-width': 1, visibility: 'hidden' });
  const dots = series.map((s) => svg('circle', { r: 4.5, fill: s.color, stroke: INK.surface, 'stroke-width': 2, visibility: 'hidden' }));
  root.append(cross, ...dots);
  let index = real.length - 1;
  const point = (i, pointer) => {
    index = Math.max(0, Math.min(real.length - 1, i));
    const p = real[index];
    cross.setAttribute('x1', x(p.t));
    cross.setAttribute('x2', x(p.t));
    cross.setAttribute('visibility', 'visible');
    series.forEach((s, k) => {
      const v = p.values[s.key];
      dots[k].setAttribute('visibility', v === null || v === undefined ? 'hidden' : 'visible');
      if (v !== null && v !== undefined) { dots[k].setAttribute('cx', x(p.t)); dots[k].setAttribute('cy', y(v)); }
    });
    const box = root.getBoundingClientRect();
    showTip(pointer?.x ?? box.left + (x(p.t) / W) * box.width, pointer?.y ?? box.top + 20,
      series.map((s) => ({ value: p.values[s.key] === null || p.values[s.key] === undefined ? 'n/a' : format(p.values[s.key]), label: s.name, color: s.color })),
      `${stamp(p.t)}${p.rev ? ` · ${p.rev.slice(0, 7)}` : ''}`);
  };
  const leave = () => { hideTip(); cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); };
  root.addEventListener('pointermove', (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    real.forEach((p, i) => { if (Math.abs(x(p.t) - px) < Math.abs(x(real[best].t) - px)) best = i; });
    point(best, { x: e.clientX, y: e.clientY });
  });
  root.addEventListener('pointerleave', leave);
  root.addEventListener('focus', () => point(index));
  root.addEventListener('blur', leave);
  root.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -1e9, End: 1e9 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    point(index + step);
  });
  wrap.append(root);
  return wrap;
}

// The same data as a table, for anyone who would rather read than hover, and for screen readers.
export function pointTable(points, columns) {
  const table = el('table', { className: 'qw-table' });
  table.append(el('thead', {}, el('tr', {}, el('th', { textContent: 'Analyzed' }), el('th', { textContent: 'Commit' }), ...columns.map((c) => el('th', { textContent: c.name })))));
  const body = el('tbody');
  for (const p of [...points].reverse()) {
    body.append(el('tr', {}, el('td', { textContent: stamp(p.t) }), el('td', { textContent: p.rev ? p.rev.slice(0, 7) : '' }),
      ...columns.map((c) => el('td', { className: 'num', textContent: p.values[c.key] === null || p.values[c.key] === undefined ? '–' : c.format(p.values[c.key]) }))));
  }
  table.append(body);
  return table;
}
