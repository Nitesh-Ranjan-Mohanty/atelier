'use strict';
// Postgres and SQLite. Every operation opens its own connection, so nothing one query sets can affect the next.
// Connections are read-only until a person allows changes: a port-forwarded production database
// looks exactly like a local one, so the address is never taken as proof of anything.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { Client } = require('pg');
const { writeAtomic } = require('./store');

const ROWS = 1000;
const TIMEOUT = 60000;
const asText = { getTypeParser: () => (value) => value }; // bigints, dates and numbers exactly as sent

const quote = (name) => {
  if (typeof name !== 'string' || !name || name.includes('\0') || name.length > 63) throw new Error('Not a valid name');
  return `"${name.replaceAll('"', '""')}"`;
};
const relation = (schema, table) => `${quote(schema)}.${quote(table)}`;

const { skeleton, classify } = require('./sql');
const { statements: sqliteStatements } = require('./sqlite-actions');

// A SQLite file is read by a process of its own, since SQLite here is synchronous: a slow query must
// not stop the app, and only killing a process stops one that will not end.
const liteRuns = new Map(); // run -> stop it
/** @param {{ file: string }} c @param {string} action @param {any[]} [args] @param {{ write?: boolean, run?: number }} [options] */
function lite(c, action, args = [], { write = false, run } = {}) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'sqlite-worker.js'), [], {
      execPath: process.execPath, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--no-warnings'],
      // Inside the app, its own Node runs it; options meant for the app must not follow.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
    });
    let stopped = null;
    let answered = false;
    const stop = (why) => { stopped = why; child.kill('SIGKILL'); };
    const timer = setTimeout(() => stop('Stopped: it ran for more than a minute'), TIMEOUT);
    if (run !== undefined) liteRuns.set(run, () => stop('Stopped: cancelled'));
    const done = () => { clearTimeout(timer); if (run !== undefined) liteRuns.delete(run); };
    child.once('message', (/** @type {any} */ m) => {
      answered = true;
      done();
      if (!m.error) return resolve(m.ok);
      const message = /readonly database/.test(m.error.message) ? 'This connection is read-only here. Allow changes first'
        : /not a database/.test(m.error.message) ? 'That file is not a SQLite database' : m.error.message;
      reject(Object.assign(new Error(message), { code: m.error.code }));
    });
    child.once('error', (err) => { done(); reject(err); });
    child.once('exit', () => { done(); if (!answered) reject(new Error(stopped ?? 'The database process ended without an answer')); });
    child.send({ file: c.file, action, args, write });
  });
}

/**
 * @param {{ file: string, secrets: { get: (id: string) => Promise<string | null>, set: (id: string, value: string | null) => Promise<boolean> },
 *   audit: (entry: object) => void, settings: () => { values: Record<string, any>, locked: string[] } }} deps
 */
function createDatabases({ file, secrets, audit, settings }) {
  const unlocked = new Set();
  const passwords = new Map(); // id -> password, for this run
  const running = new Map(); // run id -> { connection, pid }

  const all = async () => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return [];
    }
  };
  const save = async (list) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, JSON.stringify(list, null, 2));
  };
  async function find(id) {
    const found = (await all()).find((c) => c.id === id);
    if (!found) throw new Error('No such connection');
    return found;
  }
  const locked = () => settings().locked.includes('database.writableHosts');
  const allowedByPolicy = (c) => !locked() || settings().values['database.writableHosts'].includes(c.host);
  const writable = (c) => unlocked.has(c.id) && allowedByPolicy(c);
  const record = (c, operation, details, error) => audit({
    time: new Date().toISOString(), user: os.userInfo().username, repository: `database:${c.name}`, operation, details,
    result: error ? 'failed' : 'ok', ...(error ? { error: error.message.slice(0, 200) } : {}),
  });

  async function client(c) {
    const password = passwords.get(c.id) ?? (await secrets.get(c.id)) ?? undefined;
    const link = new Client({
      host: c.host, port: c.port, database: c.database, user: c.user, password,
      ssl: c.ssl === 'disable' ? false : { rejectUnauthorized: c.ssl === 'verify' },
      connectionTimeoutMillis: 10000, application_name: 'Atelier', types: asText,
    });
    link.on('error', () => {}); // a dropped connection fails the query instead
    await link.connect().catch((err) => { throw new Error(`Could not connect to ${c.host}:${c.port}: ${err.message}`); });
    return link;
  }
  // The extended protocol takes exactly one statement, so nothing can be tacked on after a COMMIT.
  const one = (link, text, values = []) => link.query({ text, values, rowMode: 'array', queryMode: 'extended' });

  async function session(c, { write = false } = {}, work) {
    const link = await client(c);
    try {
      await link.query(`SET statement_timeout = ${TIMEOUT}`);
      await link.query(write ? 'BEGIN' : 'BEGIN READ ONLY');
      // Once a query has run, the transaction can no longer be switched to read-write.
      await link.query('SELECT 1');
      const result = await work(link);
      await link.query(write ? 'COMMIT' : 'ROLLBACK');
      return result;
    } catch (err) {
      await link.query('ROLLBACK').catch(() => {});
      throw explain(err);
    } finally {
      await link.end().catch(() => {});
    }
  }
  function explain(err) {
    if (err.code === '25006') return new Error('This connection is read-only here. Allow changes first');
    if (err.code === '57014') return new Error('Stopped: cancelled, or it ran for more than a minute');
    const extra = [err.detail, err.hint].filter(Boolean).join(' ');
    return Object.assign(new Error(extra ? `${err.message}. ${extra}` : err.message), { code: err.code, position: err.position });
  }
  const rows = async (link, text, values) => (await one(link, text, values)).rows;

  const shape = (result, more) => ({
    columns: (result.fields ?? []).map((f) => f.name), rows: (result.rows ?? []).slice(0, ROWS), count: result.rowCount ?? result.rows?.length ?? 0,
    command: result.command, more: more || (result.rows?.length ?? 0) > ROWS,
  });

  const operations = {
    async list() {
      return (await all()).map((c) => ({ kind: 'postgres', ...c, writable: writable(c), lockable: allowedByPolicy(c) }));
    },
    async save(input) {
      const list = await all();
      if (input.kind === 'sqlite') {
        const file = path.resolve(String(input.file ?? '').trim().replace(/^~(?=$|\/)/, os.homedir()));
        const name = String(input.name ?? '').trim();
        if (!name || !String(input.file ?? '').trim()) throw new Error('A name and a file are needed');
        if (!(await fs.stat(file).then((s) => s.isFile(), () => false))) throw new Error('That file does not exist');
        const made = { id: input.id || crypto.randomUUID(), kind: 'sqlite', name, file, host: 'localhost', port: 0, database: path.basename(file), user: '', ssl: 'disable' };
        await lite(made, 'tree'); // is it a database at all?
        unlocked.delete(made.id);
        await save([...list.filter((x) => x.id !== made.id), made].sort((a, b) => a.name.localeCompare(b.name)));
        return { id: made.id, kept: true };
      }
      const c = {
        id: input.id || crypto.randomUUID(), name: String(input.name ?? '').trim(), host: String(input.host ?? '').trim(), port: Number(input.port || 5432),
        database: String(input.database ?? '').trim(), user: String(input.user ?? '').trim(), ssl: ['disable', 'require', 'verify'].includes(input.ssl) ? input.ssl : 'disable',
      };
      if (!c.name || !c.host || !c.database || !c.user) throw new Error('Name, host, database and user are needed');
      if (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535) throw new Error('Not a port number');
      // A changed server must be unlocked again.
      unlocked.delete(c.id);
      let kept = true;
      if (input.password) {
        passwords.set(c.id, String(input.password));
        kept = await secrets.set(c.id, String(input.password));
      }
      await save([...list.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name)));
      return { id: c.id, kept };
    },
    async remove(id) {
      await find(id);
      passwords.delete(id);
      unlocked.delete(id);
      await secrets.set(id, null);
      await save((await all()).filter((x) => x.id !== id));
    },
    async unlock(id, on) {
      const c = await find(id);
      if (on && !allowedByPolicy(c)) throw new Error('Your organisation decides which databases can be changed');
      if (on) unlocked.add(id);
      else unlocked.delete(id);
      record(c, on ? 'db:allow-changes' : 'db:read-only', []);
      return writable(c);
    },

    async tree(id) {
      const c = await find(id);
      if (c.kind === 'sqlite') return lite(c, 'tree');
      return session(c, {}, async (link) => {
        const found = await rows(link, `SELECT n.nspname, c.relname, c.relkind, c.reltuples::bigint, pg_total_relation_size(c.oid)
          FROM pg_namespace n LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind IN ('r','p','v','m','f')
          WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' ORDER BY 1, 2`);
        const schemas = new Map();
        for (const [schema, name, kind, estimate, size] of found) {
          if (!schemas.has(schema)) schemas.set(schema, []);
          if (name) schemas.get(schema).push({ name, view: kind === 'v' || kind === 'm', rows: Math.max(-1, Number(estimate)), size: Number(size) });
        }
        const columns = await rows(link, `SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE table_schema !~ '^pg_' AND table_schema <> 'information_schema' ORDER BY 1, 2, ordinal_position LIMIT 20000`);
        const [[version]] = await rows(link, 'SHOW server_version');
        return { version, schemas: [...schemas].map(([name, tables]) => ({ name, tables })), columns };
      });
    },
    async describe(id, schema, table) {
      const c = await find(id);
      if (c.kind === 'sqlite') return lite(c, 'describe', [table]);
      const name = relation(schema, table);
      return session(c, {}, async (link) => ({
        columns: (await rows(link, `SELECT a.attname, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
            COALESCE(array_position(i.indkey::int2[], a.attnum) IS NOT NULL, false), a.attgenerated <> '' OR a.attidentity = 'a'
          FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
          WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [name]))
          .map(([n, type, nullable, fallback, key, generated]) => ({ name: n, type, nullable: nullable === 't', default: fallback, key: key === 't', generated: generated === 't' })),
        indexes: (await rows(link, 'SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid = $1::regclass', [name])).map((r) => r[0]),
        constraints: (await rows(link, 'SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY contype, conname', [name])).map(([n, def]) => ({ name: n, definition: def })),
        // Single-column foreign keys can be followed from a cell.
        links: (await rows(link, `SELECT a.attname, n.nspname, c.relname, fa.attname FROM pg_constraint k
          JOIN pg_class c ON c.oid = k.confrelid JOIN pg_namespace n ON n.oid = c.relnamespace
          JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1] JOIN pg_attribute fa ON fa.attrelid = k.confrelid AND fa.attnum = k.confkey[1]
          WHERE k.conrelid = $1::regclass AND k.contype = 'f' AND array_length(k.conkey, 1) = 1`, [name])).map(([column, s, t, to]) => ({ column, schema: s, table: t, to })),
      }));
    },
    // where is SQL the person typed; it runs in a read-only transaction like any query.
    async page(id, schema, table, { where = '', match = null, order = '', down = false, offset = 0, limit = 200 } = {}) {
      const file = await find(id);
      if (file.kind === 'sqlite') return lite(file, 'page', [table, { where, match, order, down, offset, limit }, ROWS]);
      const values = [];
      const tests = [];
      if (match) { values.push(match.value); tests.push(`${quote(match.column)}::text = $${values.length}`); }
      if (where.trim()) tests.push(`(\n${where}\n)`);
      const sql = `SELECT * FROM ${relation(schema, table)}${tests.length ? ` WHERE ${tests.join(' AND ')}` : ''}${order ? ` ORDER BY ${quote(order)} ${down ? 'DESC' : 'ASC'} NULLS LAST` : ''} LIMIT ${Math.min(Number(limit) || 200, ROWS) + 1} OFFSET ${Math.max(0, Number(offset) || 0)}`;
      return session(await find(id), {}, async (link) => {
        const result = await one(link, sql, values);
        const size = Math.min(Number(limit) || 200, ROWS);
        return { columns: result.fields.map((f) => f.name), rows: result.rows.slice(0, size), more: result.rows.length > size };
      });
    },

    // run: a number the caller chooses, to be able to cancel.
    async query(id, sql, run) {
      const c = await find(id);
      const kind = classify(sql);
      if (!kind.verb) throw new Error('There is nothing to run');
      if (c.kind === 'sqlite') {
        const write = writable(c);
        const started = Date.now();
        try {
          const result = await lite(c, 'query', [sql, { write, rows: ROWS }], { write, run });
          if (write && !kind.reads) record(c, 'db:query', [sql.trim().slice(0, 200), `${result.count} rows`]);
          return { ...result, ms: Date.now() - started };
        } catch (err) {
          if (write && !kind.reads) record(c, 'db:query', [sql.trim().slice(0, 200)], err);
          throw err;
        }
      }
      if (kind.verb === 'copy') throw new Error('COPY is not run from here. Use Export on the results');
      const write = writable(c);
      const started = Date.now();
      const work = async (link) => {
        running.set(run, { connection: c, pid: link.processID });
        if (kind.cursor) {
          await one(link, `DECLARE atelier NO SCROLL CURSOR FOR ${sql.replace(/;\s*$/, '')}`);
          const result = await one(link, `FETCH ${ROWS + 1} FROM atelier`);
          return shape({ ...result, rowCount: Math.min(result.rows.length, ROWS), command: 'SELECT' });
        }
        return shape(await one(link, sql));
      };
      try {
        let result;
        if (write && kind.alone) {
          const link = await client(c);
          try { result = await work(link); } catch (err) { throw explain(err); } finally { await link.end().catch(() => {}); }
        } else result = await session(c, { write }, work);
        if (write && !kind.reads) record(c, 'db:query', [sql.trim().slice(0, 200), `${result.count} rows`]);
        return { ...result, ms: Date.now() - started };
      } catch (err) {
        if (write && !kind.reads) record(c, 'db:query', [sql.trim().slice(0, 200)], err);
        throw err;
      } finally {
        running.delete(run);
      }
    },
    // What a statement would do, before it is run: how many rows it changes, then undone.
    async preview(id, sql) {
      const c = await find(id);
      const kind = classify(sql);
      const result = { ...kind, writable: writable(c), count: null };
      if (c.kind === 'sqlite') {
        if (result.writable && kind.countable) result.count = (await lite(c, 'preview', [sql], { write: true })).count;
        return result;
      }
      if (result.writable && kind.countable) {
        const link = await client(c);
        try {
          await link.query(`SET statement_timeout = ${TIMEOUT}`);
          await link.query('BEGIN');
          result.count = (await one(link, sql)).rowCount;
        } catch (err) {
          throw explain(err);
        } finally {
          await link.query('ROLLBACK').catch(() => {});
          await link.end().catch(() => {});
        }
      }
      return result;
    },
    async cancel(run) {
      if (liteRuns.has(run)) {
        liteRuns.get(run)();
        return true;
      }
      const found = running.get(run);
      if (!found) return false;
      const link = await client(found.connection);
      try { await link.query('SELECT pg_cancel_backend($1)', [found.pid]); } finally { await link.end().catch(() => {}); }
      return true;
    },
    async plan(id, sql, analyze = false) {
      const c = await find(id);
      if (c.kind === 'sqlite') return lite(c, 'plan', [sql]);
      return session(c, {}, async (link) => {
        const [[json]] = await rows(link, `EXPLAIN (FORMAT JSON${analyze ? ', ANALYZE, BUFFERS' : ''}) ${sql.replace(/;\s*$/, '')}`);
        return JSON.parse(json)[0];
      });
    },

    // edits: [{ type: 'update' | 'delete' | 'insert', key: {col: old}, old: {col: old}, set: {col: value or null} }]
    statements(schema, table, edits) {
      const name = relation(schema, table);
      return edits.map((edit) => {
        const values = [];
        const param = (v) => { values.push(v); return `$${values.length}`; };
        const same = (map) => Object.entries(map).map(([col, v]) => (v === null ? `${quote(col)} IS NULL` : `${quote(col)}::text = ${param(v)}`)).join(' AND ');
        if (edit.type === 'insert') {
          const given = Object.entries(edit.set);
          return given.length ? { text: `INSERT INTO ${name} (${given.map(([col]) => quote(col)).join(', ')}) VALUES (${given.map(([, v]) => param(v)).join(', ')})`, values } : { text: `INSERT INTO ${name} DEFAULT VALUES`, values };
        }
        if (!Object.keys(edit.key ?? {}).length) throw new Error('Rows of a table without a primary key cannot be edited here');
        if (edit.type === 'delete') return { text: `DELETE FROM ${name} WHERE ${same(edit.key)}`, values };
        if (edit.type !== 'update') throw new Error('Unknown edit');
        const set = Object.entries(edit.set).map(([col, v]) => `${quote(col)} = ${param(v)}`).join(', ');
        // The old values too: a row someone else changed meanwhile is not overwritten.
        return { text: `UPDATE ${name} SET ${set} WHERE ${same({ ...edit.key, ...edit.old })}`, values };
      });
    },
    // The statements a save would run, to show before it does.
    async reviewStatements(id, schema, table, edits) {
      const c = await find(id);
      return c.kind === 'sqlite' ? sqliteStatements(table, edits) : operations.statements(schema, table, edits);
    },
    async apply(id, schema, table, edits) {
      const c = await find(id);
      if (!writable(c)) throw new Error('This connection is read-only here. Allow changes first');
      if (!Array.isArray(edits) || !edits.length || edits.length > 1000) throw new Error('Nothing to save, or too much at once');
      if (c.kind === 'sqlite') {
        const summary = [table, ...['update', 'insert', 'delete'].map((t) => `${edits.filter((e) => e.type === t).length} ${t}`)];
        try {
          await lite(c, 'apply', [table, edits], { write: true });
          record(c, 'db:edit-rows', summary);
        } catch (err) {
          record(c, 'db:edit-rows', summary, err);
          throw err;
        }
        return;
      }
      const statements = operations.statements(schema, table, edits);
      const summary = [`${schema}.${table}`, ...['update', 'insert', 'delete'].map((t) => `${edits.filter((e) => e.type === t).length} ${t}`)];
      try {
        await session(c, { write: true }, async (link) => {
          for (const s of statements) {
            const result = await one(link, s.text, s.values);
            if (result.rowCount !== 1) throw new Error('A row changed or disappeared since it was read. Nothing was saved; reload and try again');
          }
        });
        record(c, 'db:edit-rows', summary);
      } catch (err) {
        record(c, 'db:edit-rows', summary, err);
        throw err;
      }
    },
  };

  return {
    async run(op, ...args) {
      if (!settings().values['database.enabled']) throw new Error('The database view is turned off');
      if (!Object.hasOwn(operations, op)) throw new Error('Unknown database operation');
      return operations[op](...args);
    },
    forget() { passwords.clear(); unlocked.clear(); },
  };
}

module.exports = { createDatabases, classify, skeleton, quote };
