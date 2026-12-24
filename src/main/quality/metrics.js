'use strict';
// Ratings and the quality gate, worked out the way SonarQube does so the numbers mean the same.
const { SEVERITY } = require('./rules');

const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const COST_PER_LINE = 30; // minutes to write one line, the basis of the debt ratio

// The worst open issue decides: any minor is B, major C, critical D, blocker E.
function rate(issues) {
  let worst = -1;
  for (const i of issues) worst = Math.max(worst, i.severity === 'blocker' ? 4 : i.severity === 'critical' ? 3 : i.severity === 'major' ? 2 : i.severity === 'minor' ? 1 : 0);
  return worst < 0 ? 'A' : LETTERS[Math.min(4, worst === 0 ? 1 : worst)];
}

const debtRating = (ratio) => (ratio <= 0.05 ? 'A' : ratio <= 0.1 ? 'B' : ratio <= 0.2 ? 'C' : ratio <= 0.5 ? 'D' : 'E');

// issues: open issues in scope. ncloc: lines of code in scope. dup: duplicated lines in scope.
function summarize(issues, ncloc, dup) {
  const of = (type) => issues.filter((i) => i.type === type);
  const smells = of('smell');
  const debt = smells.reduce((n, i) => n + i.effort, 0);
  const debtRatio = ncloc ? debt / (ncloc * COST_PER_LINE) : 0;
  return {
    ncloc, bugs: of('bug').length, vulnerabilities: of('vulnerability').length, hotspots: of('hotspot').length, smells: smells.length,
    debt, debtRatio,
    reliability: rate(of('bug')), security: rate(of('vulnerability')), maintainability: debtRating(debtRatio),
    duplication: ncloc ? Math.min(100, (dup / ncloc) * 100) : 0,
  };
}

const DEFAULT_GATE = { maxNewBugs: 0, maxNewVulnerabilities: 0, hotspotsReviewed: true, newMaintainability: 'A', minNewCoverage: 80, maxNewDuplication: 3, maxFailingTests: 0, maxFlakyTests: -1, requireFreshIntegration: false };

// What the results of the tests say. Only when there are results: a project nobody has run tests for is not judged on them.
function testConditions(limits, tests) {
  if (!tests) return [];
  const out = [];
  const failing = tests.fail + tests.errors;
  if (limits.maxFailingTests >= 0) {
    out.push({
      id: 'tests', label: limits.maxFailingTests ? `At most ${limits.maxFailingTests} failing tests` : 'No failing tests', value: failing, limit: limits.maxFailingTests,
      display: failing ? `${failing} failing` : `${tests.pass} passed`, ok: failing <= limits.maxFailingTests,
    });
  }
  if (limits.maxFlakyTests >= 0) {
    out.push({
      id: 'flaky', label: limits.maxFlakyTests ? `At most ${limits.maxFlakyTests} flaky tests` : 'No flaky tests', value: tests.flaky, limit: limits.maxFlakyTests,
      display: tests.flaky ? `${tests.flaky} flaky` : 'None', ok: tests.flaky <= limits.maxFlakyTests,
    });
  }
  if (limits.requireFreshIntegration && tests.integration) {
    out.push({
      id: 'integration', label: 'Integration tests match the code', value: tests.stale, display: !tests.integrationRan ? 'Not run' : tests.stale ? `${tests.stale} out of date` : 'Up to date',
      ok: !tests.integrationRan ? null : tests.stale === 0,
    });
  }
  return out;
}

// The gate for new code. A condition that could not be measured says so rather than passing.
function gate(fresh, coverage, options, tests = null) {
  if (!fresh || !fresh.ncloc) return { status: 'none', conditions: [] };
  const limits = { ...DEFAULT_GATE, ...Object.fromEntries(Object.entries(options ?? {}).filter(([k, v]) => k in DEFAULT_GATE && typeof v === typeof DEFAULT_GATE[k])) };
  const most = (id, what, value, limit) => ({ id, label: limit ? `At most ${limit} new ${what}` : `No new ${what}`, value, limit, display: String(value), ok: value <= limit });
  const conditions = [
    most('bugs', 'bugs', fresh.bugs, limits.maxNewBugs),
    most('vulnerabilities', 'vulnerabilities', fresh.vulnerabilities, limits.maxNewVulnerabilities),
    ...(limits.hotspotsReviewed ? [{ id: 'hotspots', label: 'New hotspots reviewed', value: fresh.hotspots, display: fresh.hotspots ? `${fresh.hotspots} to review` : 'All', ok: fresh.hotspots === 0 }] : []),
    { id: 'maintainability', label: limits.newMaintainability === 'A' ? 'Maintainability rating A' : `Maintainability rating ${limits.newMaintainability} or better`, value: fresh.maintainability, limit: limits.newMaintainability, display: fresh.maintainability, ok: LETTERS.indexOf(fresh.maintainability) <= LETTERS.indexOf(limits.newMaintainability) },
    // 0 turns the condition off.
    ...(limits.minNewCoverage > 0 ? [{
      id: 'coverage', label: `Coverage on new code at least ${limits.minNewCoverage}%`, value: coverage, limit: limits.minNewCoverage,
      display: coverage === null ? 'Not measured' : `${coverage.toFixed(1)}%`, ok: coverage === null ? null : coverage >= limits.minNewCoverage,
    }] : []),
    {
      id: 'duplication', label: `Duplication on new code at most ${limits.maxNewDuplication}%`, value: fresh.duplication, limit: limits.maxNewDuplication,
      display: `${fresh.duplication.toFixed(1)}%`, ok: fresh.duplication <= limits.maxNewDuplication,
    },
    ...testConditions(limits, tests),
  ];
  const failed = conditions.some((c) => c.ok === false);
  return { status: failed ? 'fail' : conditions.some((c) => c.ok === null) ? 'warn' : 'ok', conditions };
}

const bySeverity = (a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || a.line - b.line;

module.exports = { summarize, gate, DEFAULT_GATE, rate, debtRating, bySeverity, LETTERS };
