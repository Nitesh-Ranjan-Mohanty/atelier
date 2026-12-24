'use strict';
// Tests a team has set aside: still run and still reported, but a failure no longer fails the
// gate. Every one has a reason, who set it and when, and an end date, so none is forgotten. Kept in
// the app's data folder, or in the repository when decisions are shared, as for quality issues.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeAtomic } = require('../store');
const project = require('../project');

const SHARED = '.atelier/test-quarantine.json';
const REASONS = {
  flaky: 'Flaky',
  defect: 'Known defect',
  environment: 'Environment problem',
  obsolete: 'To be removed',
};
const DAY = 24 * 3600 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;
const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
// eslint-disable-next-line no-control-regex
const KEY = /^[^\u0000-\u001f]{1,400}$/;

const days = (n) => Math.min(MAX_DAYS, Math.max(1, Math.round(Number(n)) || DEFAULT_DAYS));

/** A decision stopped counting once its end date passed. */
const expired = (d, now = Date.now()) => Date.parse(d.expires) <= now;

// The shared file can come from anyone's branch, so only known fields of the right shape are taken.
function clean(data) {
  const out = new Map();
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [key, d] of Object.entries(data)) {
    if (!KEY.test(key) || !d || typeof d !== 'object' || !Object.hasOwn(REASONS, d.reason)) continue;
    const time = Number.isFinite(Date.parse(d.time)) ? d.time : new Date(0).toISOString();
    // A decision without a valid end date lasts the default time from when it was made, so it still ends.
    const expires = Number.isFinite(Date.parse(d.expires)) ? d.expires : new Date(Date.parse(time) + DEFAULT_DAYS * DAY).toISOString();
    out.set(key, { name: text(d.name, 300), unit: text(d.unit, 300), file: text(d.file, 500), reason: d.reason, comment: text(d.comment, 500), user: text(d.user, 100), time: text(time, 40), expires: text(expires, 40) });
  }
  return out;
}

/**
 * A new decision. The end date is a number of days from now, at most 90.
 * @param {{ name?: string, unit?: string, file?: string, reason: string, comment?: string, days?: number }} item
 * @param {string} user
 */
function make({ name, unit, file, reason, comment, days: n }, user, now = Date.now()) {
  if (!Object.hasOwn(REASONS, reason)) throw new Error('Choose a reason');
  return { name: text(name, 300), unit: text(unit, 300), file: text(file, 500), reason, comment: text(comment, 500).trim(), user: text(user, 100), time: new Date(now).toISOString(), expires: new Date(now + days(n) * DAY).toISOString() };
}

// Sorted, one decision a line, so two branches that each add one merge cleanly.
const serialize = (map) => `{\n${[...map].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([key, d]) => `  ${JSON.stringify(key)}: ${JSON.stringify(d)}`).join(',\n')}\n}\n`;

async function readShared(root) {
  let file;
  try {
    file = await project.resolve(root, SHARED);
  } catch {
    return new Map();
  }
  try {
    return clean(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch {
    return new Map();
  }
}

async function writeShared(root, map) {
  const dir = path.join(await fs.realpath(root), path.dirname(SHARED));
  await fs.mkdir(dir).catch((err) => { if (err.code !== 'EEXIST') throw err; });
  await writeAtomic(await project.target(root, SHARED), serialize(map), 0o644); // refuses a folder that links outside
}

const readLocal = async (file) => clean(await fs.readFile(file, 'utf8').then(JSON.parse, () => ({})));

async function writeLocal(file, map) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeAtomic(file, serialize(map), 0o600);
}

/**
 * The decisions for the open folder, kept where the team chose: in the repository, or on this computer.
 * Reads are cheap and the shared file is looked at again when it changes, so a pull brings new decisions.
 * @param {{ dir: string, root: () => string | null, shared: () => boolean, requireComment?: () => boolean }} deps
 */
function createStore({ dir, root, shared, requireComment = () => false }) {
  let map = new Map();
  let loadedFor = '';
  let stamp = 0;
  let checked = 0;
  const local = (r) => path.join(dir, `${crypto.createHash('sha1').update(r).digest('hex').slice(0, 16)}-quarantine.json`);
  const sharedStamp = (r) => fs.stat(path.join(r, SHARED)).then((s) => s.mtimeMs, () => 0);

  async function ensure() {
    const r = root();
    if (!r) { map = new Map(); loadedFor = ''; return map; }
    const share = shared();
    const wanted = `${r}|${share}`;
    const due = share && Date.now() - checked > 3000;
    if (loadedFor === wanted && !(due && (await sharedStamp(r)) !== stamp)) { if (due) checked = Date.now(); return map; }
    map = share ? await readShared(r) : await readLocal(local(r));
    stamp = share ? await sharedStamp(r) : 0;
    checked = Date.now();
    loadedFor = wanted;
    return map;
  }

  const save = async (r) => {
    if (shared()) await writeShared(r, map);
    else await writeLocal(local(r), map);
    stamp = shared() ? await sharedStamp(r) : 0;
  };

  return {
    ensure,
    current: () => map,
    /** @param {{ key: string, name?: string, unit?: string, file?: string, reason: string, comment?: string, days?: number }[]} items */
    async add(items, user) {
      const r = root();
      if (!r) throw new Error('Open a folder first');
      await ensure();
      if (requireComment() && items.some((i) => !String(i.comment ?? '').trim())) throw new Error('A comment is required to set a test aside');
      const next = new Map(map);
      for (const item of items) {
        if (typeof item.key !== 'string' || !KEY.test(item.key)) throw new Error('That test cannot be set aside');
        next.set(item.key, make(item, user));
      }
      map = next;
      await save(r);
      return items.length;
    },
    /** Takes the decisions away, so the tests count again. */
    async remove(keys) {
      const r = root();
      if (!r) throw new Error('Open a folder first');
      await ensure();
      const next = new Map(map);
      let n = 0;
      for (const key of keys) if (next.delete(key)) n++;
      map = next;
      if (n) await save(r);
      return n;
    },
  };
}

module.exports = { createStore, SHARED, REASONS, DEFAULT_DAYS, MAX_DAYS, clean, make, expired, readShared, writeShared, readLocal, writeLocal, serialize };
