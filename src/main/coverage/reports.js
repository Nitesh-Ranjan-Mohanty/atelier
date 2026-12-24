'use strict';
// Coverage that other tools already measured: the files `make test`, `npm test`, `pytest --cov`
// or a pipeline leave behind. Found by common names or by the patterns a team chooses, matched to
// the project's files by how their paths end, and trusted only while the code is unchanged since.
const fs = require('node:fs/promises');
const path = require('node:path');
const { parse } = require('./formats');
const { matcher, DEFAULT_TAGS } = require('../livetests/tiers');

const DEFAULT_PATTERNS = [
  'coverage*.out', '**/coverage*.out', 'cover*.out', '**/cover*.out', '**/lcov.info', '**/lcov*.info', '**/coverage-final.json',
  '**/cobertura*.xml', '**/coverage.xml', '**/jacoco*.xml', '**/clover.xml',
];
const NO_WALK = new Set(['.git', 'node_modules', 'vendor', '.venv', 'venv', '__pycache__', '.next', '.cache', 'target-classes', '.gradle', '.idea']);
const MAX_ENTRIES = 60000;
const MAX_DEPTH = 7;
const MAX_BYTES = 150 * 1024 * 1024;
const SETTLE_MS = 1500; // a file saved while the report was written does not count as changed

const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^[A-Za-z]:/, '');

// Reports named in sonar-project.properties, with the properties' own comma lists.
function fromSonar(text) {
  const out = [];
  for (const row of text.replace(/\\\r?\n\s*/g, '').split('\n')) {
    const m = /^\s*(sonar\.[\w.-]+)\s*[=:]\s*(.*)$/.exec(row);
    if (m && !row.trim().startsWith('#') && /(coverage|lcov|jacoco|cobertura|clover)[\w.-]*report/i.test(m[1])) out.push(...m[2].split(',').map((x) => x.trim()).filter(Boolean));
  }
  return out;
}

// Looks for files by pattern without trusting the project's file list, which leaves out what git ignores.
async function find(root, patterns) {
  const tests = patterns.map((p) => matcher(norm(p)));
  const found = [];
  let seen = 0;
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fs.readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (depth < MAX_DEPTH && !NO_WALK.has(e.name)) await walk(rel, depth + 1); } else if (e.isFile() && tests.some((t) => t.test(rel))) found.push(rel);
    }
  };
  await walk('', 0);
  return found.sort();
}

// Which project file a report's path means. null when none, or when it could be several.
function mapper(files) {
  const byName = new Map();
  for (const rel of files) {
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    byName.set(name, [...(byName.get(name) ?? []), rel]);
  }
  const cache = new Map();
  return (reported) => {
    if (cache.has(reported)) return cache.get(reported);
    const p = norm(reported);
    const candidates = byName.get(p.slice(p.lastIndexOf('/') + 1)) ?? [];
    // The report's path ends with the file's (modules, absolute paths), or the file's ends with the report's (a sub-project).
    const hits = candidates.filter((rel) => p === rel || p.endsWith(`/${rel}`) || rel.endsWith(`/${p}`));
    const best = hits.length > 1 ? hits.filter((rel) => p.endsWith(`/${rel}`) || p === rel).sort((a, b) => b.length - a.length).slice(0, 1) : hits;
    const to = best.length === 1 ? best[0] : null;
    cache.set(reported, to);
    return to;
  };
}

/** @param {{ root: () => string | null, list: () => Promise<string[]>, options: () => { enabled: boolean, patterns: string[], tags: string[], useSonar: boolean }, log?: Function, onChange?: Function }} deps */
function createReports({ root, list, options, log = () => {}, onChange = () => {} }) {
  let current = { sources: [], tiers: { unit: {}, integration: {} }, found: 0 };
  let busy = null;
  let readAt = 0;
  const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const heavy = (rel, tags) => new RegExp(`(?:^|[/._-])(?:${[...tags, ...DEFAULT_TAGS].map(escape).join('|')})(?:[/._-]|$)`, 'i').test(rel);

  async function read() {
    const base = root();
    const opt = options();
    if (!base || !opt.enabled) return { sources: [], tiers: { unit: {}, integration: {} }, found: 0 };
    const named = opt.useSonar ? fromSonar(await fs.readFile(path.join(base, 'sonar-project.properties'), 'utf8').catch(() => '')) : [];
    const reports = await find(base, [...new Set([...opt.patterns, ...named, ...(opt.patterns.length || named.length ? [] : DEFAULT_PATTERNS)])]);
    const map = mapper(await list());
    const tiers = { unit: {}, integration: {} };
    const sources = [];
    for (const rel of reports) {
      const full = path.join(base, rel);
      const info = { path: rel, tier: heavy(rel, opt.tags) ? 'integration' : 'unit', format: '', mtime: 0, files: 0, changed: 0, unmatched: 0, error: '' };
      sources.push(info);
      try {
        const stat = await fs.stat(full);
        info.mtime = stat.mtimeMs;
        if (stat.size > MAX_BYTES) throw new Error('larger than 150 MB');
        const { format, files } = parse(await fs.readFile(full, 'utf8'));
        info.format = format;
        for (const [reported, lines] of Object.entries(files)) {
          const to = map(reported);
          if (!to) { info.unmatched++; continue; }
          // Line numbers of a file edited since are not the ones the report talks about.
          const edited = await fs.stat(path.join(base, to)).then((s) => s.mtimeMs > stat.mtimeMs + SETTLE_MS, () => true);
          if (edited) { info.changed++; continue; }
          info.files++;
          const into = (tiers[info.tier][to] ??= {});
          for (const [n, ran] of Object.entries(lines)) into[n] = into[n] || ran;
        }
      } catch (err) {
        info.error = err.message.slice(0, 160);
      }
    }
    return { sources, tiers, found: sources.filter((s) => !s.error && s.files).length };
  }

  // Never overlaps itself; tells the caller only when something is different.
  function refresh(force = false) {
    if (busy) return busy;
    if (!force && Date.now() - readAt < 10000) return Promise.resolve(false);
    busy = read().then((next) => {
      readAt = Date.now();
      const changed = JSON.stringify(next) !== JSON.stringify(current);
      current = next;
      if (changed) onChange();
      return changed;
    }, (err) => { log('warn', `coverage reports: ${err.message}`); return false; }).finally(() => { busy = null; });
    return busy;
  }

  return { refresh, current: () => current, forget: () => { current = { sources: [], tiers: { unit: {}, integration: {} }, found: 0 }; readAt = 0; } };
}

module.exports = { createReports, fromSonar, mapper, find, DEFAULT_PATTERNS };
