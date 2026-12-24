'use strict';
// JUnit XML: the report almost every test tool can write and every pipeline can read. Reports are
// data. The XML is scanned for the few tags needed and never expanded: no entities beyond the five
// built in and numeric ones, no external files, no DOCTYPE.

const MAX_NODES = 2_000_000;
const MAX_DEPTH = 64;
const MAX_TEXT = 4000;
const clip = (text, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max)}…` : text);

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescape(value) {
  return value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (_m, dec, hex, name) => {
    if (name) return NAMED[name];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

function attributes(text) {
  const out = {};
  for (const m of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unescape(m[2] ?? m[3]);
  return out;
}

// A tree of { name, attrs, children, text }. Mistakes in the markup are tolerated where the meaning is clear.
function scan(text) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let nodes = 0;
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</g;
  for (const m of text.matchAll(token)) {
    const top = stack.at(-1);
    if (m[1] !== undefined) top.text += m[1];
    else if (m[3]) {
      if (m[2]) {
        // A closing tag ends the nearest open one of that name; stray closers are ignored.
        for (let i = stack.length - 1; i > 0; i--) if (stack[i].name === m[3]) { stack.length = i; break; }
      } else {
        if (++nodes > MAX_NODES) throw new Error('The report is too large to read');
        const node = { name: m[3], attrs: attributes(m[4]), children: [], text: '' };
        top.children.push(node);
        if (!m[5]) {
          if (stack.length > MAX_DEPTH) throw new Error('The report is nested too deeply');
          stack.push(node);
        }
      }
    } else if (m[6] !== undefined) top.text += unescape(m[6]);
  }
  return root;
}

const seconds = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 1000) : 0; };
const child = (node, name) => node.children.find((c) => c.name === name);
const kids = (node, name) => node.children.filter((c) => c.name === name);
const body = (node) => (node ? clip(`${node.attrs.message ?? ''}${node.attrs.message && node.text.trim() ? '\n' : ''}${node.text.trim()}`.trim()) : '');

/**
 * @param {string} text
 * @returns {{ suites: { name: string, file: string, ms: number, time: string, output: string, tests: { name: string, classname: string, file: string, line: number, ms: number, status: 'pass' | 'fail' | 'skip', error: boolean, message: string, output: string }[] }[] }}
 */
function parseJUnit(text) {
  const tree = scan(text);
  const top = tree.children.find((c) => c.name === 'testsuites' || c.name === 'testsuite');
  if (!top) throw new Error('not a JUnit report');
  const suites = [];
  const visit = (node) => {
    if (node.name === 'testsuite') {
      const cases = kids(node, 'testcase');
      const out = child(node, 'system-out');
      const err = child(node, 'system-err');
      suites.push({
        name: node.attrs.name ?? '', file: node.attrs.file ?? '', ms: seconds(node.attrs.time), time: node.attrs.timestamp ?? '',
        output: clip([out?.text, err?.text].filter(Boolean).join('\n').trim(), 20000),
        tests: cases.map((c) => {
          const failure = child(c, 'failure');
          const error = child(c, 'error');
          const skipped = child(c, 'skipped');
          const log = [child(c, 'system-out')?.text, child(c, 'system-err')?.text].filter(Boolean).join('\n').trim();
          return {
            name: c.attrs.name ?? '', classname: c.attrs.classname ?? '', file: c.attrs.file ?? '', line: Number.isInteger(Number(c.attrs.line)) ? Number(c.attrs.line) : 0, ms: seconds(c.attrs.time),
            status: failure || error ? 'fail' : skipped ? 'skip' : 'pass', error: !!error && !failure,
            message: body(failure ?? error ?? skipped), output: clip(log, 20000),
          };
        }),
      });
    }
    for (const c of node.children) if (c.name === 'testsuite' || c.name === 'testsuites') visit(c);
  };
  visit(top);
  return { suites };
}

// ---- writing ----
// Characters XML 1.0 cannot carry are dropped.
// eslint-disable-next-line no-control-regex
const INVALID = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const esc = (v) => String(v ?? '').replace(INVALID, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const secs = (ms) => ((ms ?? 0) / 1000).toFixed(3);

/**
 * @param {{ name: string, time: string, suites: { name: string, file?: string, ms?: number, output?: string, tests: { name: string, classname?: string, file?: string, line?: number, ms?: number, status: string, message?: string, quarantined?: string }[] }[] }} model
 */
function toJUnit(model) {
  const all = model.suites.flatMap((s) => s.tests);
  const suites = model.suites.map((suite, id) => {
    const tests = suite.tests;
    const cases = tests.map((t) => {
      const attrs = `classname="${esc(t.classname || suite.name)}" name="${esc(t.name)}" time="${secs(t.ms)}"${t.file ? ` file="${esc(t.file)}"` : ''}${t.line ? ` line="${t.line}"` : ''}`;
      // A quarantined failure is reported as skipped, so a pipeline does not stop for a test the team set aside.
      if (t.quarantined) return `    <testcase ${attrs}>\n      <skipped message="${esc(`Quarantined: ${t.quarantined}`)}"/>\n    </testcase>`;
      if (t.status === 'fail') {
        const first = (t.message ?? '').split('\n').find((l) => l.trim()) ?? 'failed';
        return `    <testcase ${attrs}>\n      <failure message="${esc(first.slice(0, 300))}">${esc(t.message ?? '')}</failure>\n    </testcase>`;
      }
      if (t.status === 'skip') return `    <testcase ${attrs}>\n      <skipped${t.message ? ` message="${esc(t.message.slice(0, 300))}"` : ''}/>\n    </testcase>`;
      return `    <testcase ${attrs}/>`;
    });
    const failures = tests.filter((t) => t.status === 'fail' && !t.quarantined).length;
    const skipped = tests.filter((t) => t.status === 'skip' || t.quarantined).length;
    const out = suite.output ? `\n    <system-out>${esc(suite.output)}</system-out>` : '';
    return `  <testsuite name="${esc(suite.name)}" id="${id}" tests="${tests.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${secs(suite.ms)}"${suite.file ? ` file="${esc(suite.file)}"` : ''}>\n${cases.join('\n')}${out}\n  </testsuite>`;
  });
  const failures = all.filter((t) => t.status === 'fail' && !t.quarantined).length;
  const skipped = all.filter((t) => t.status === 'skip' || t.quarantined).length;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${esc(model.name)}" tests="${all.length}" failures="${failures}" errors="0" skipped="${skipped}" time="${secs(model.suites.reduce((n, s) => n + (s.ms ?? 0), 0))}" timestamp="${esc(model.time)}">\n${suites.join('\n')}\n</testsuites>\n`;
}

module.exports = { parseJUnit, toJUnit, scan, unescape };
