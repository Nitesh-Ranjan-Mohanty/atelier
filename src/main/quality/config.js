'use strict';
// Where the quality settings come from, strongest first: the administrator's policy file, the
// repository's .atelier/quality.json that a team keeps with its code and its pipeline reads, then
// the person's own settings. The same rules feed the window and the command line.
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../store');
const project = require('../project');
const { BY_ID, SEVERITY } = require('./rules');

const FILE = '.atelier/quality.json';
const LETTERS = ['A', 'B', 'C', 'D', 'E'];
const REASON_OK = (v) => typeof v === 'boolean';

// Each shared setting: the file's name for it, the app setting it overrides, and what it must be.
/** @type {[string, string, (v: any) => boolean, ((v: any) => any)?][]} */
const SPEC = [
  ['gate.maxNewBugs', 'quality.maxNewBugs', (v) => Number.isInteger(v) && v >= 0 && v <= 1e6],
  ['gate.maxNewVulnerabilities', 'quality.maxNewVulnerabilities', (v) => Number.isInteger(v) && v >= 0 && v <= 1e6],
  ['gate.hotspotsReviewed', 'quality.hotspotsReviewed', REASON_OK],
  ['gate.newMaintainability', 'quality.newMaintainability', (v) => LETTERS.includes(v)],
  ['gate.minNewCoverage', 'quality.minNewCoverage', (v) => typeof v === 'number' && v >= 0 && v <= 100],
  ['gate.maxNewDuplication', 'quality.maxNewDuplication', (v) => typeof v === 'number' && v >= 0 && v <= 100],
  ['gate.maxFailingTests', 'quality.maxFailingTests', (v) => Number.isInteger(v) && v >= -1 && v <= 1e6],
  ['gate.maxFlakyTests', 'quality.maxFlakyTests', (v) => Number.isInteger(v) && v >= -1 && v <= 1e6],
  ['gate.requireFreshIntegration', 'quality.requireFreshIntegration', REASON_OK],
  ['rules.disabled', 'quality.disabledRules', (v) => Array.isArray(v) && v.length < 500 && v.every((x) => typeof x === 'string' && BY_ID.has(x))],
  ['rules.severity', 'quality.severities', (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, s]) => BY_ID.has(k) && SEVERITY.includes(s)), (v) => Object.entries(v).map(([k, s]) => `${k}=${s}`)],
  ['exclude', 'quality.exclude', (v) => Array.isArray(v) && v.length < 200 && v.every((x) => typeof x === 'string' && x.length < 300)],
  ['newCodeBase', 'quality.newCodeBase', (v) => typeof v === 'string' && v.length < 200 && !v.startsWith('-')],
  ['analyzeTests', 'quality.analyzeTests', REASON_OK],
  ['useSonarProperties', 'quality.useSonarProperties', REASON_OK],
  ['decisions.shared', 'quality.sharedDecisions', REASON_OK],
  ['decisions.requireComment', 'quality.requireComment', REASON_OK],
  ['decisions.allowAcceptedRisk', 'quality.allowAcceptedRisk', REASON_OK],
];
const get = (o, p) => p.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);

// The file comes from the repository, so anything unknown or of the wrong kind is dropped, and
// says so, rather than trusted.
async function readRepo(root) {
  let raw;
  try {
    raw = await fs.readFile(await project.resolve(root, FILE), 'utf8');
  } catch (err) {
    return { settings: {}, found: false, problems: err.code === 'ENOENT' ? [] : [`${FILE} could not be read`] };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { settings: {}, found: true, problems: [`${FILE} is not valid JSON, so it is ignored`] };
  }
  const settings = {};
  const problems = [];
  for (const [name, key, ok, convert] of SPEC) {
    const v = get(data, name);
    if (v === undefined) continue;
    if (ok(v)) settings[key] = convert ? convert(v) : v;
    else problems.push(`${FILE}: "${name}" is not valid and was left out`);
  }
  return { settings, found: true, problems };
}

// The effective value of every setting, and who decided it.
function resolve(values, locked, repo) {
  const out = {};
  const source = {};
  for (const [, key] of SPEC) {
    if (locked.includes(key)) source[key] = 'policy';
    else if (Object.hasOwn(repo.settings, key)) { out[key] = repo.settings[key]; source[key] = 'repository'; continue; }
    else source[key] = 'you';
    out[key] = values[key];
  }
  return { values: out, source };
}

// Engine options from effective settings.
function toOptions(v) {
  return {
    disabled: new Set(v['quality.disabledRules']), severities: v['quality.severities'], exclude: v['quality.exclude'],
    maxNewBugs: v['quality.maxNewBugs'], maxNewVulnerabilities: v['quality.maxNewVulnerabilities'], hotspotsReviewed: v['quality.hotspotsReviewed'],
    newMaintainability: v['quality.newMaintainability'], minNewCoverage: v['quality.minNewCoverage'], maxNewDuplication: v['quality.maxNewDuplication'],
    maxFailingTests: v['quality.maxFailingTests'], maxFlakyTests: v['quality.maxFlakyTests'], requireFreshIntegration: v['quality.requireFreshIntegration'],
    newCodeBase: v['quality.newCodeBase'], analyzeTests: v['quality.analyzeTests'], useSonarProperties: v['quality.useSonarProperties'],
    sharedDecisions: v['quality.sharedDecisions'], requireComment: v['quality.requireComment'], allowAcceptedRisk: v['quality.allowAcceptedRisk'],
  };
}

// Writes the repository file from settings, so a team can share what one person tuned.
async function writeRepo(root, values) {
  const out = {};
  const put = (p, v) => { const keys = p.split('.'); let o = out; for (const k of keys.slice(0, -1)) o = (o[k] ??= {}); o[keys.at(-1)] = v; };
  for (const [name, key, , convert] of SPEC) {
    let v = values[key];
    if (key === 'quality.severities') v = Object.fromEntries((v ?? []).map((x) => x.split('=')));
    if (convert && key !== 'quality.severities') v = convert(v);
    if (v !== undefined) put(name, v);
  }
  const dir = path.join(await fs.realpath(root), path.dirname(FILE));
  await fs.mkdir(dir).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  const text = `${JSON.stringify(out, null, 2)}\n`;
  await writeAtomic(await project.target(root, FILE), text, 0o644);
  return text;
}

module.exports = { FILE, SPEC, readRepo, resolve, toOptions, writeRepo };
