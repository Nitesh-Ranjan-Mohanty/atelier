'use strict';
// The list of tests the window shows, worked out here so a project with thousands of tests sends
// the window only what is on screen: filtered, sorted, grouped by file, and cut to a page.

/**
 * @typedef {{ key: string, unit: string, unitLabel: string, file: string, line: number, name: string, suite: string[], state: 'passed' | 'failed' | 'skipped' | 'error' | 'quarantined',
 *   ms: number, tier: string, runner: string, source: string, flaky: boolean, slow: boolean, isNew: boolean, failingSince: number | null, quarantined: any, message: string, kind: 'test' | 'unit' }} Row
 */

const { expired } = require('./quarantine');

const STATES = ['failed', 'error', 'quarantined', 'flaky', 'slow', 'skipped', 'passed'];
const RANK = { error: 0, failed: 1, quarantined: 2, skipped: 5, passed: 6 };
// Failed first, then the ones worth a look.
const rank = (r) => (r.state === 'passed' ? (r.flaky ? 3 : r.slow ? 4 : 6) : RANK[r.state]);
const has = (r, state) => (state === 'flaky' ? r.flaky : state === 'slow' ? r.slow : r.state === state);

const TIER_RANK = (tier) => (tier === 'integration' ? 1 : 0);

const SORTS = {
  status: (a, b) => rank(a) - rank(b) || a.line - b.line || a.name.localeCompare(b.name),
  duration: (a, b) => b.ms - a.ms || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
  file: (a, b) => a.file.localeCompare(b.file) || a.line - b.line,
};

const blankTier = () => ({ total: 0, passed: 0, failed: 0, skipped: 0, quarantined: 0, error: 0, files: 0, ms: 0 });

/**
 * What a row is called, given its result and any decision to set it aside. A decision whose end
 * date has passed no longer protects the test.
 * @param {'pass' | 'fail' | 'skip' | 'error'} status
 * @param {{ expires: string } | null | undefined} decision
 */
function stateOf(status, decision, now = Date.now()) {
  if (status === 'pass') return 'passed';
  if (status === 'skip') return 'skipped';
  if (status === 'error') return 'error';
  return decision && !expired(decision, now) ? 'quarantined' : 'failed';
}

/**
 * @param {Row[]} rows
 * @param {{ q?: string, state?: string, tier?: string, runner?: string, sort?: string, group?: string, limit?: number }} params
 * @param {Map<string, Record<string, any>>} [units] what is known of each unit, added to its group
 */
function query(rows, params = {}, units = new Map()) {
  const q = String(params.q ?? '').trim().toLowerCase();
  const sort = SORTS[params.sort] ? params.sort : 'status';
  const limit = Math.min(2000, Math.max(20, Math.floor(Number(params.limit)) || 300));
  const want = { state: STATES.includes(params.state) ? params.state : '', tier: params.tier || '', runner: params.runner || '' };
  const searched = q ? rows.filter((r) => `${r.name} ${r.unitLabel} ${r.file} ${r.suite.join(' ')}`.toLowerCase().includes(q)) : rows;
  const matches = (r, skip) => (skip === 'state' || !want.state || has(r, want.state)) && (skip === 'tier' || !want.tier || r.tier === want.tier) && (skip === 'runner' || !want.runner || r.runner === want.runner);

  // Each facet counts what is left once the others are applied, so a number is what choosing it gives.
  const facets = { state: {}, tier: {}, runner: {} };
  for (const r of searched) {
    if (matches(r, 'state')) for (const s of STATES) if (has(r, s)) facets.state[s] = (facets.state[s] ?? 0) + 1;
    if (matches(r, 'tier')) facets.tier[r.tier] = (facets.tier[r.tier] ?? 0) + 1;
    if (matches(r, 'runner')) facets.runner[r.runner] = (facets.runner[r.runner] ?? 0) + 1;
  }
  const chosen = searched.filter((r) => matches(r));

  const by = new Map();
  for (const r of chosen) {
    const g = by.get(r.unit) ?? { unit: r.unit, label: r.unitLabel, file: r.file, tier: r.tier, runner: r.runner, rows: [], ms: 0, failed: 0, passed: 0, skipped: 0, quarantined: 0, error: 0, worst: 9 };
    g.rows.push(r);
    g.ms += r.ms;
    g[r.state]++;
    g.worst = Math.min(g.worst, rank(r));
    by.set(r.unit, g);
  }
  let groups = [...by.values()];
  if (params.group === 'none') {
    groups = [{ unit: '', label: '', file: '', tier: '', runner: '', rows: chosen.slice().sort(SORTS[sort]), ms: 0, failed: 0, passed: 0, skipped: 0, quarantined: 0, error: 0, worst: 0 }];
  } else {
    for (const g of groups) g.rows.sort(SORTS[sort === 'file' ? 'status' : sort]);
    const order = { status: (a, b) => a.worst - b.worst || a.label.localeCompare(b.label), duration: (a, b) => b.ms - a.ms, name: (a, b) => a.label.localeCompare(b.label), file: (a, b) => a.file.localeCompare(b.file) || a.label.localeCompare(b.label) };
    // Unit tests first, then integration tests: they are told apart in the list.
    groups.sort((a, b) => TIER_RANK(a.tier) - TIER_RANK(b.tier) || order[sort](a, b));
  }
  // Cut by rows, not groups, so one huge file cannot hide the rest.
  let left = limit;
  const page = [];
  for (const g of groups) {
    if (left <= 0) break;
    const shown = g.rows.slice(0, left);
    left -= shown.length;
    page.push({ ...g, ...(units.get(g.unit) ?? {}), total: g.rows.length, rows: shown });
  }
  // What is in the list, for each kind of test.
  const tiers = { unit: blankTier(), integration: blankTier() };
  for (const r of chosen) {
    const t = tiers[r.tier === 'integration' ? 'integration' : 'unit'];
    t.total++;
    t[r.state]++;
    t.ms += r.ms;
  }
  for (const g of groups) if (g.unit) tiers[g.tier === 'integration' ? 'integration' : 'unit'].files++;
  return { total: chosen.length, shown: limit - left, all: rows.length, facets, tiers, groups: page };
}

module.exports = { query, stateOf, STATES, rank };
