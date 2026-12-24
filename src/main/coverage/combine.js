'use strict';
// One picture of coverage for Quality: what live tests measure now, plus what reports say, each
// split by kind of test. A line counts as covered when anything covered it.

/**
 * @param {Record<string, any>} live the live tests' state
 * @param {{ tierLines?: Record<string, Record<string, Record<string, boolean>>> } | null} detail
 * @param {{ sources: any[], tiers: Record<string, Record<string, Record<string, boolean>>>, found: number }} reports
 * @param {(rel: string) => boolean} counts whether a file is source worth a figure
 */
function combine(live, detail, reports, counts) {
  const reported = reports.found > 0;
  if (!live?.on && !reported) return null;
  const files = {};
  const universe = {}; // file -> every line that can be covered
  for (const [rel, f] of Object.entries(live?.on ? live.files ?? {} : {})) {
    if (f.total === undefined) continue;
    files[rel] = { lines: { ...f.lines }, hit: f.hit, total: f.total };
    universe[rel] = new Set(Object.keys(f.lines));
  }
  const tierLines = detail?.tierLines ?? { unit: {}, integration: {} };
  const covered = { unit: {}, integration: {} };
  for (const tier of Object.keys(covered)) {
    for (const [rel, lines] of Object.entries(tierLines[tier] ?? {})) covered[tier][rel] = { ...lines };
    for (const [rel, lines] of Object.entries(reports.tiers[tier] ?? {})) {
      if (!counts(rel)) continue;
      const into = (covered[tier][rel] ??= {});
      for (const [n, ran] of Object.entries(lines)) {
        into[n] = into[n] || ran;
        (universe[rel] ??= new Set()).add(n);
      }
    }
  }
  const total = { hit: 0, lines: 0 };
  const tiers = { unit: { hit: 0, lines: 0, ran: !!live?.tiers?.unit?.ran }, integration: { hit: 0, lines: 0, ran: !!live?.tiers?.integration?.ran } };
  for (const [rel, lines] of Object.entries(universe)) {
    if (!counts(rel)) continue;
    const f = (files[rel] ??= { lines: {}, hit: 0, total: 0 });
    for (const n of lines) {
      const any = covered.unit[rel]?.[n] || covered.integration[rel]?.[n];
      const was = f.lines[n];
      if (any && (was === undefined || was === 'uncovered')) f.lines[n] = 'pass';
      else if (was === undefined) f.lines[n] = 'uncovered';
    }
    const all = Object.values(f.lines);
    f.hit = all.filter((v) => v !== 'uncovered').length;
    f.total = all.length;
    total.hit += f.hit;
    total.lines += f.total;
    for (const tier of ['unit', 'integration']) {
      tiers[tier].lines += lines.size;
      for (const n of lines) if (covered[tier][rel]?.[n]) tiers[tier].hit++;
    }
  }
  for (const tier of ['unit', 'integration']) tiers[tier].ran = tiers[tier].ran || reports.sources.some((s) => s.tier === tier && s.files);
  return { on: true, busy: live?.busy ?? 0, total, tiers, files, reports: reports.sources, stale: live?.stale ?? [], integration: live?.on ? live.integration ?? 0 : 0, integrationRunning: !!live?.integrationRunning, liveOn: !!live?.on };
}

module.exports = { combine };
