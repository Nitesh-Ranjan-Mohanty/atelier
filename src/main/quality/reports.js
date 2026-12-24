'use strict';
// What leaves the window: SARIF for other tools, CSV for spreadsheets, and a page to print or send.
const { RULES, BY_ID } = require('./rules');
const { REASONS } = require('./decisions');

const level = (v) => (v === 'blocker' || v === 'critical' ? 'error' : v === 'major' ? 'warning' : 'note');
const uri = (file) => file.split('/').map(encodeURIComponent).join('/');

function sarif(result) {
  const used = new Set();
  const row = (i, decision) => {
    used.add(i.rule);
    return {
      ruleId: i.rule, level: level(i.severity), message: { text: i.message },
      locations: [{ physicalLocation: { artifactLocation: { uri: uri(i.file) }, region: { startLine: i.line, startColumn: i.col + 1 } } }],
      partialFingerprints: { atelier: i.fp }, properties: { type: i.type, severity: i.severity, newCode: i.new },
      ...(decision ? { suppressions: [{ kind: 'external', status: 'accepted', justification: [REASONS[decision.reason], decision.comment].filter(Boolean).join(': ') }] } : {}),
    };
  };
  const results = [...result.issues.map((i) => row(i)), ...result.resolved.map((i) => row(i, i.decision))];
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'Atelier Quality', rules: RULES.filter((r) => used.has(r.id)).map((r) => ({ id: r.id, name: r.name, shortDescription: { text: r.name }, fullDescription: { text: r.why }, help: { text: r.fix }, defaultConfiguration: { level: level(r.severity) }, properties: { type: r.type } })) } },
      results,
    }],
  };
}

// A cell that starts like a formula would run in a spreadsheet, so it is made plain text.
const cell = (v) => { const t = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe; };

function csv(result) {
  const head = ['Status', 'Type', 'Severity', 'Rule', 'Message', 'File', 'Line', 'New code', 'Effort (minutes)', 'Reason', 'Comment', 'Decided by', 'Decided at'];
  const row = (i, d) => [d ? 'Resolved' : 'Open', i.type, i.severity, i.rule, i.message, i.file, i.line, i.new ? 'yes' : 'no', i.effort, d ? REASONS[d.reason] : '', d?.comment, d?.user, d?.time];
  return `﻿${[head, ...result.issues.map((i) => row(i)), ...result.resolved.map((i) => row(i, i.decision))].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pct = (v) => (v === null || v === undefined ? 'Not measured' : `${v.toFixed(1)}%`);

function html(result, { name, branch, rev, time }) {
  const { overall: o, fresh: f, gate, base } = result;
  const verdict = { ok: 'Passed', fail: 'Failed', warn: 'Passed, coverage not measured', none: 'No new code to judge' }[gate.status];
  const tally = (key) => { const m = new Map(); for (const i of result.issues) m.set(i[key], (m.get(i[key]) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
  const table = (head, rows) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const worst = result.issues.filter((i) => i.type !== 'smell' || i.severity === 'blocker' || i.severity === 'critical');
  /** @type {[string, string, ((v: any) => string)?][]} */
  const measures = [['Reliability rating', 'reliability'], ['Security rating', 'security'], ['Maintainability rating', 'maintainability'], ['Bugs', 'bugs'], ['Vulnerabilities', 'vulnerabilities'], ['Security hotspots to review', 'hotspots'], ['Code smells', 'smells'], ['Coverage', 'coverage', pct], ['Duplication', 'duplication', pct], ['Lines of code', 'ncloc', (v) => v.toLocaleString('en')]];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Code quality: ${esc(name)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;color:#1b1b1b;max-width:960px;margin:40px auto;padding:0 24px}
h1{font-size:24px;margin:0}h2{font-size:16px;margin:32px 0 8px}.meta{color:#555;margin:4px 0 24px}
.gate{padding:12px 16px;border-left:4px solid #666;background:#f5f5f5;font-weight:600}.gate.ok{border-color:#1a7f4b}.gate.fail{border-color:#b62324}.gate.warn{border-color:#9a6700}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd;vertical-align:top;overflow-wrap:anywhere}th{color:#555;font-weight:600}
@media print{body{margin:0;max-width:none}tr{break-inside:avoid}}
</style></head><body>
<h1>Code quality: ${esc(name)}</h1>
<p class="meta">${esc([branch && `Branch ${branch}`, rev && `commit ${rev.slice(0, 10)}`, new Date(time).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })].filter(Boolean).join(' · '))}</p>
<div class="gate ${esc(gate.status)}">Quality gate: ${esc(verdict)}</div>
${gate.conditions.length ? table(['Condition on new code', 'Result', ''], gate.conditions.map((c) => [c.label, c.display, c.ok === null ? 'Not measured' : c.ok ? 'Met' : 'Not met'])) : ''}
${result.tests ? `<h2>Tests (${result.tests.source === 'ci' ? 'from reports the project’s own runs wrote' : 'run by Atelier'})</h2>${table(['Passed', 'Failed', 'Could not run', 'Skipped', 'Set aside', 'Flaky', 'Time'], [[result.tests.pass, result.tests.fail, result.tests.errors, result.tests.skip, result.tests.quarantined, result.tests.flaky, `${((result.tests.ms ?? 0) / 1000).toFixed(1)} s`]])}` : ''}
<h2>Measures</h2>
${table(['Measure', base ? `New code (${base.label})` : 'New code', 'Overall'], measures.map(([label, key, show = String]) => [label, f ? show(f[key]) : '–', show(o[key])]))}
<h2>Bugs, vulnerabilities, hotspots and critical issues (${worst.length})</h2>
${worst.length ? table(['Severity', 'Type', 'Issue', 'Where'], worst.slice(0, 500).map((i) => [i.severity, i.type, i.message, `${i.file}:${i.line}`])) : '<p>None.</p>'}
${worst.length > 500 ? `<p>${worst.length - 500} more are in the CSV and SARIF reports.</p>` : ''}
<h2>Issues by rule</h2>
${table(['Rule', 'Issues'], tally('rule').slice(0, 40).map(([id, n]) => [BY_ID.get(id)?.name ?? id, n]))}
<h2>Files with the most issues</h2>
${table(['File', 'Issues'], tally('file').slice(0, 25))}
<h2>Resolved by a person (${result.resolved.length})</h2>
${result.resolved.length ? table(['Issue', 'Where', 'Reason', 'By'], result.resolved.map((i) => [i.message, `${i.file}:${i.line}`, [REASONS[i.decision.reason], i.decision.comment].filter(Boolean).join(': '), `${i.decision.user}, ${i.decision.time.slice(0, 10)}`])) : '<p>None.</p>'}
</body></html>
`;
}

module.exports = { sarif, csv, html };
