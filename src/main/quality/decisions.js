'use strict';
// What people decided about issues: a false positive, a risk they accept, a hotspot reviewed as
// safe. Kept in the app's data folder, or in the repository so a team and its pipeline share them.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../store');
const project = require('../project');

const SHARED = '.atelier/quality-decisions.json';
const REASONS = {
  'false-positive': 'False positive',
  safe: 'Reviewed as safe',
  'accepted-risk': 'Accepted risk',
  'wont-fix': 'Will not fix',
  example: 'Test or example code',
};
// Reasons written by the first version.
const OLD = { 'false positive': 'false-positive', 'accepted risk': 'accepted-risk', 'will not fix': 'wont-fix', 'test or example code': 'example' };
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

// The shared file can come from anyone's branch, so only known fields of the right shape are taken.
function clean(data) {
  const out = new Map();
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [fp, d] of Object.entries(data)) {
    if (!/^[0-9a-f]{12}$/.test(fp) || !d || typeof d !== 'object') continue;
    const reason = Object.hasOwn(OLD, d.reason) ? OLD[d.reason] : d.reason;
    if (!Object.hasOwn(REASONS, reason)) continue;
    out.set(fp, {
      rule: text(d.rule, 60), file: text(d.file, 500), line: Number.isInteger(d.line) ? d.line : 1, message: text(d.message, 300),
      reason, comment: text(d.comment, 500), user: text(d.user, 100), time: text(d.time, 40),
    });
  }
  return out;
}

// Accepting a risk can be forbidden by policy; saying that a finding is wrong, or safe, cannot.
const allowed = (decision, type, options) => options.allowAcceptedRisk !== false || (type !== 'bug' && type !== 'vulnerability') || decision.reason === 'false-positive' || decision.reason === 'example';

async function readShared(root) {
  let file;
  try {
    file = await project.resolve(root, SHARED);
  } catch {
    return { raw: '', map: new Map() };
  }
  const raw = await fs.readFile(file, 'utf8');
  try {
    return { raw, map: clean(JSON.parse(raw)) };
  } catch {
    return { raw, map: new Map(), broken: true };
  }
}

// Sorted, one decision a line, so two branches that each add one merge cleanly.
const serialize = (map) => `{\n${[...map].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([fp, d]) => `  ${JSON.stringify(fp)}: ${JSON.stringify(d)}`).join(',\n')}\n}\n`;

async function writeShared(root, map) {
  const dir = path.join(await fs.realpath(root), path.dirname(SHARED));
  await fs.mkdir(dir).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  const body = serialize(map);
  await writeAtomic(await project.target(root, SHARED), body, 0o644); // refuses a folder that links outside
  return body;
}

async function readLocal(file) {
  return clean(await fs.readFile(file, 'utf8').then(JSON.parse, () => ({})));
}

async function writeLocal(file, map) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeAtomic(file, serialize(map), 0o600);
}

// ---- history ----
const MAX_POINTS = 500;
const readHistory = (file) => fs.readFile(file, 'utf8').then(JSON.parse).then((h) => (Array.isArray(h) ? h.filter((p) => p && typeof p.time === 'string') : []), () => []);

// One point for each commit and day; later results the same day replace it.
function addPoint(history, point) {
  const last = history.at(-1);
  const same = last && last.rev === point.rev && last.branch === point.branch && last.profile === point.profile && last.time.slice(0, 10) === point.time.slice(0, 10);
  if (same && JSON.stringify({ ...last, time: 0 }) === JSON.stringify({ ...point, time: 0 })) return null;
  return [...(same ? history.slice(0, -1) : history), point].slice(-MAX_POINTS);
}
const digest = (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 10);

module.exports = { SHARED, REASONS, clean, allowed, readShared, writeShared, readLocal, writeLocal, readHistory, addPoint, digest };
