'use strict';
// What the database view does with a SQLite file. Every function takes an open database, so it can
// run in a worker thread (SQLite here is synchronous, and a slow query must not stop the app) and
// be tested on its own. A database is opened read-only unless a change was asked for, so the file
// itself refuses writes rather than the app trying to notice them.
const { skeleton, classify } = require('./sql');

const MAX_TEXT = 100000;

const quote = (name) => {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.length > 256) throw new Error('Not a valid name');
  return `"${name.replaceAll('"', '""')}"`;
};

function open(file, write) {
  // Loaded here, so the app does not start SQLite (and its warning) until a SQLite file is used.
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(file, { readOnly: !write, timeout: 5000 });
}

// A value as the view shows it: text, with NULL kept apart, and a blob by its size.
function show(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return `<${value.length} byte blob>`;
  const text = typeof value === 'string' ? value : String(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function exists(db, table) {
  quote(table);
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('table', 'view') AND name = ?").get(table)) throw new Error(`There is no table ${table}`);
}

function tree(db) {
  const tables = db.prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all();
  const columns = [];
  for (const t of tables) {
    if (columns.length >= 20000) break;
    for (const c of db.prepare('SELECT name FROM pragma_table_info(?)').all(t.name)) columns.push(['main', t.name, c.name]);
  }
  const { v } = /** @type {any} */ (db.prepare('SELECT sqlite_version() AS v').get());
  return { version: v, schemas: [{ name: 'main', tables: tables.map((t) => ({ name: t.name, view: t.type === 'view', rows: -1, size: 0 })) }], columns };
}

function describe(db, table) {
  exists(db, table);
  const info = /** @type {any[]} */ (db.prepare('SELECT * FROM pragma_table_xinfo(?)').all(table));
  const foreign = new Map();
  for (const f of /** @type {any[]} */ (db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(table))) {
    foreign.set(f.id, [...(foreign.get(f.id) ?? []), f]);
  }
  const keys = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  return {
    // hidden: 1 is a column of a virtual table, 2 and 3 are generated.
    columns: info.filter((c) => c.hidden !== 1).map((c) => ({ name: c.name, type: c.type || '', nullable: !c.notnull && !c.pk, default: c.dflt_value, key: c.pk > 0, generated: c.hidden >= 2 })),
    indexes: /** @type {any[]} */ (db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table)).map((r) => r.sql),
    constraints: [
      ...(keys.length ? [{ name: 'primary key', definition: `PRIMARY KEY (${keys.join(', ')})` }] : []),
      ...[...foreign.values()].map((group) => ({ name: `foreign key (${group.map((f) => f.from).join(', ')})`, definition: `REFERENCES ${group[0].table} (${group.map((f) => f.to ?? '?').join(', ')})` })),
    ],
    // Single-column foreign keys can be followed from a cell.
    links: [...foreign.values()].filter((g) => g.length === 1 && g[0].to).map(([f]) => ({ column: f.from, schema: 'main', table: f.table, to: f.to })),
  };
}

/** Runs a statement that gives rows and returns at most `limit` of them, as text. */
function rowsOf(stmt, values, limit) {
  stmt.setReturnArrays(true);
  const out = [];
  let more = false;
  for (const row of stmt.iterate(...values)) {
    if (out.length >= limit) { more = true; break; }
    out.push(/** @type {any[]} */ (row).map(show));
  }
  return { columns: stmt.columns().map((c) => c.name), rows: out, more };
}

function page(db, table, { where = '', match = null, order = '', down = false, offset = 0, limit = 200 } = {}, rows = 1000) {
  exists(db, table);
  const values = [];
  const tests = [];
  if (match) { values.push(String(match.value)); tests.push(`CAST(${quote(match.column)} AS TEXT) = ?`); }
  if (where.trim()) tests.push(`(\n${where}\n)`);
  const size = Math.min(Number(limit) || 200, rows);
  const sql = `SELECT * FROM ${quote(table)}${tests.length ? ` WHERE ${tests.join(' AND ')}` : ''}${order ? ` ORDER BY ${quote(order)} ${down ? 'DESC' : 'ASC'} NULLS LAST` : ''} LIMIT ${size + 1} OFFSET ${Math.max(0, Number(offset) || 0)}`;
  const { columns, rows: found, more } = rowsOf(db.prepare(sql), values, size);
  return { columns, rows: found, more };
}

// The first statement is all SQLite would run, so a second one is refused rather than ignored.
function single(sql) {
  if (skeleton(sql).replace(/;\s*$/, '').includes(';')) throw new Error('Run one statement at a time');
}

/** Runs one statement. With `write`, as one transaction that is undone if it fails. */
function query(db, sql, { write = false, rows = 1000 } = {}) {
  single(sql);
  const kind = classify(sql);
  if (!kind.verb) throw new Error('There is nothing to run');
  const stmt = db.prepare(sql);
  const run = () => {
    if (stmt.columns().length) return { ...rowsOf(stmt, [], rows), command: kind.verb.toUpperCase() };
    const info = stmt.run();
    return { columns: [], rows: [], more: false, count: Number(info.changes), command: kind.verb.toUpperCase() };
  };
  // VACUUM cannot run inside a transaction.
  const done = !write || /^(vacuum|pragma)\b/.test(kind.verb) ? run() : transaction(db, run);
  return { ...done, count: done.count ?? done.rows.length };
}

function transaction(db, work, { undo = false } = {}) {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec(undo ? 'ROLLBACK' : 'COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* nothing was open */ }
    throw err;
  }
}

/** How many rows a statement would change, found by running it and undoing it. */
function preview(db, sql) {
  single(sql);
  const kind = classify(sql);
  let count = null;
  if (kind.countable) count = transaction(db, () => Number(db.prepare(sql).run().changes), { undo: true });
  return { ...kind, count };
}

// SQLite's plan is a list of steps with parents; the view shows a tree like Postgres's.
function plan(db, sql) {
  single(sql);
  const steps = /** @type {any[]} */ (db.prepare(`EXPLAIN QUERY PLAN ${sql.replace(/;\s*$/, '')}`).all());
  const nodes = new Map(steps.map((s) => [s.id, { 'Node Type': s.detail, Plans: [] }]));
  const roots = [];
  for (const s of steps) (nodes.get(s.parent) ?? { Plans: roots }).Plans.push(nodes.get(s.id));
  return { Plan: { 'Node Type': 'Query plan', Plans: roots } };
}

/** The statements for a list of row edits, with ?1, ?2… for the values. */
function statements(table, edits) {
  const name = quote(table);
  return edits.map((edit) => {
    const values = [];
    const param = (v) => { values.push(v); return `?${values.length}`; };
    if (edit.type === 'insert') {
      const given = Object.entries(edit.set);
      return given.length
        ? { text: `INSERT INTO ${name} (${given.map(([col]) => quote(col)).join(', ')}) VALUES (${given.map(([, v]) => param(v)).join(', ')})`, values }
        : { text: `INSERT INTO ${name} DEFAULT VALUES`, values };
    }
    if (!Object.keys(edit.key ?? {}).length) throw new Error('Rows of a table without a primary key cannot be edited here');
    // The same values are used for each "?" of a condition, so number them as they appear.
    const where = (map) => {
      const parts = [];
      for (const [col, v] of Object.entries(map)) {
        if (v === null) parts.push(`${quote(col)} IS NULL`);
        else parts.push(`(${quote(col)} = ${param(v)} OR CAST(${quote(col)} AS TEXT) = ${param(v)})`);
      }
      return parts.join(' AND ');
    };
    if (edit.type === 'delete') return { text: `DELETE FROM ${name} WHERE ${where(edit.key)}`, values };
    if (edit.type !== 'update') throw new Error('Unknown edit');
    const set = Object.entries(edit.set).map(([col, v]) => `${quote(col)} = ${param(v)}`).join(', ');
    // The old values too: a row someone else changed meanwhile is not overwritten.
    return { text: `UPDATE ${name} SET ${set} WHERE ${where({ ...edit.key, ...edit.old })}`, values };
  });
}

function apply(db, table, edits) {
  exists(db, table);
  const list = statements(table, edits);
  transaction(db, () => {
    for (const s of list) {
      if (Number(db.prepare(s.text).run(...s.values).changes) !== 1) throw new Error('A row changed or disappeared since it was read. Nothing was saved; reload and try again');
    }
  });
}

const actions = { tree, describe, page, query, preview, plan, apply };

module.exports = { open, actions, statements, quote, show };
