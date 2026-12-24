'use strict';
// A SQLite file through the database view's own operations: read-only until allowed, paged tables,
// edits that are reviewed and saved all or nothing, a runaway query that can be stopped, and the
// audit log. Needs no server.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDatabases } = require('../src/main/db');
const { statements } = require('../src/main/sqlite-actions');

async function setup() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ce-sqlite-')));
  const file = path.join(dir, 'shop.db');
  const { DatabaseSync } = require('node:sqlite');
  const seed = new DatabaseSync(file);
  seed.exec(`
    CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT, score REAL, born INT, age2 INT GENERATED ALWAYS AS (born * 2) STORED);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INT REFERENCES customer(id), total NUMERIC);
    CREATE TABLE loose (a INT);
    CREATE VIEW big AS SELECT * FROM orders WHERE total > 100;
    CREATE INDEX customer_name ON customer(name);
    INSERT INTO customer (name, note, score, born) VALUES ('Ada', NULL, 3.0, 1815), ('O''Hara', 'vip', 4.5, 1900);
    INSERT INTO orders (customer, total) VALUES (1, 150), (2, 20);
    INSERT INTO loose VALUES (1), (1);
  `);
  seed.exec('BEGIN');
  for (let i = 3; i <= 1500; i++) seed.prepare('INSERT INTO customer (name, born) VALUES (?, ?)').run(`c${i}`, i);
  seed.exec('COMMIT');
  seed.close();
  const audit = [];
  const state = { values: { 'database.enabled': true, 'database.writableHosts': [] }, locked: [] };
  const db = createDatabases({ file: path.join(dir, 'databases.json'), audit: (e) => audit.push(e), settings: () => state, secrets: { get: async () => null, set: async () => true } });
  return { dir, file, db, go: db.run, audit, state };
}

test('a SQLite file: connect, browse, edit, and stop a runaway query', { timeout: 120000 }, async () => {
  const { dir, file, go, audit, state } = await setup();
  try {
    await assert.rejects(go('save', { kind: 'sqlite', name: 'x', file: path.join(dir, 'missing.db') }), /does not exist/);
    await fs.writeFile(path.join(dir, 'notes.txt'), 'this is not a database, it is far longer than the sixteen bytes of a header'.repeat(10));
    await assert.rejects(go('save', { kind: 'sqlite', name: 'x', file: path.join(dir, 'notes.txt') }), /not a SQLite database/);
    await assert.rejects(go('save', { kind: 'sqlite', name: '', file }), /name and a file/);
    const { id } = await go('save', { kind: 'sqlite', name: 'shop', file });
    const [saved] = await go('list');
    assert.deepStrictEqual([saved.kind, saved.name, saved.host, saved.writable, saved.file], ['sqlite', 'shop', 'localhost', false, file]);

    // The tree: tables and views, no internals, with their columns for completion.
    const tree = await go('tree', id);
    assert.match(tree.version, /^3\./);
    assert.deepStrictEqual(tree.schemas.map((s) => [s.name, s.tables.map((t) => [t.name, t.view])]), [['main', [['big', true], ['customer', false], ['loose', false], ['orders', false]]]]);
    assert.ok(tree.columns.some(([s, t, c]) => s === 'main' && t === 'orders' && c === 'total'));
    const info = await go('describe', id, 'main', 'customer');
    assert.deepStrictEqual(info.columns.map((c) => [c.name, c.type, c.nullable, c.key, c.generated]), [
      ['id', 'INTEGER', false, true, false], ['name', 'TEXT', false, false, false], ['note', 'TEXT', true, false, false],
      ['score', 'REAL', true, false, false], ['born', 'INT', true, false, false], ['age2', 'INT', true, false, true]]);
    assert.deepStrictEqual(info.indexes, ['CREATE INDEX customer_name ON customer(name)']);
    assert.deepStrictEqual((await go('describe', id, 'main', 'orders')).links, [{ column: 'customer', schema: 'main', table: 'customer', to: 'id' }]);
    assert.deepStrictEqual((await go('describe', id, 'main', 'orders')).constraints.map((c) => c.definition), ['PRIMARY KEY (id)', 'REFERENCES customer (id)']);
    await assert.rejects(go('describe', id, 'main', 'nope'), /no table nope/);

    // Pages: sorted, filtered, followed by key, and cut at a limit, with NULL kept apart from text.
    const first = await go('page', id, 'main', 'customer', { limit: 2 });
    assert.deepStrictEqual([first.columns, first.rows, first.more], [['id', 'name', 'note', 'score', 'born', 'age2'], [['1', 'Ada', null, '3', '1815', '3630'], ['2', "O'Hara", 'vip', '4.5', '1900', '3800']], true]);
    assert.deepStrictEqual((await go('page', id, 'main', 'customer', { match: { column: 'id', value: '2' } })).rows.map((r) => r[1]), ["O'Hara"]);
    assert.deepStrictEqual((await go('page', id, 'main', 'customer', { where: "name like 'c1%' and born > 1400", order: 'born', down: true, limit: 3 })).rows.map((r) => r[1]), ['c1500', 'c1499', 'c1498']);
    assert.deepStrictEqual((await go('page', id, 'main', 'customer', { order: 'note', limit: 1 })).rows[0][1], "O'Hara", 'NULLs last');
    await assert.rejects(go('page', id, 'main', 'customer; drop table customer'), /no table/);

    // SQL: read-only here, one statement at a time, the first 1000 rows, and plans as a tree.
    let n = 0;
    const q = (sql) => go('query', id, sql, ++n);
    assert.deepStrictEqual((await q('select count(*) from customer')).rows, [['1500']]);
    const big = await q('select id from customer');
    assert.deepStrictEqual([big.rows.length, big.more, big.columns], [1000, true, ['id']]);
    await assert.rejects(q("insert into loose values (9)"), /read-only here/);
    await assert.rejects(q('drop table loose'), /read-only here/);
    await assert.rejects(q('select 1; select 2'), /one statement/);
    await assert.rejects(q('select * from nope'), /no such table/);
    assert.deepStrictEqual((await q("select ';' as semi -- ;")).rows, [[';']], 'a semicolon in text or a comment is not a second statement');
    const plan = await go('plan', id, 'select * from customer where name = \'Ada\'');
    assert.match(JSON.stringify(plan), /SEARCH customer USING INDEX customer_name/);
    assert.strictEqual(plan.Plan['Node Type'], 'Query plan');

    // Changes need to be allowed first; then a statement is counted, undone in the preview, and kept.
    await assert.rejects(go('apply', id, 'main', 'customer', [{ type: 'delete', key: { id: '1' } }]), /read-only here/);
    assert.strictEqual((await go('preview', id, 'delete from loose')).count, null, 'no count while read-only');
    assert.strictEqual(await go('unlock', id, true), true);
    assert.strictEqual((await go('preview', id, 'delete from loose where a = 1')).count, 2);
    assert.strictEqual((await q('select count(*) from loose')).rows[0][0], '2', 'the preview undid itself');
    const dml = await q("update customer set note = 'x' where id <= 3");
    assert.deepStrictEqual([dml.count, dml.rows, dml.command], [3, [], 'UPDATE']);
    await q('create table made (a int)');
    assert.strictEqual((await q('select count(*) from made')).rows[0][0], '0');
    await assert.rejects(q('insert into customer (id, name) values (1, \'dup\')'), /UNIQUE|constraint/i);

    // Edits: shown as SQL first, then saved all or nothing, a row someone changed meanwhile is not overwritten.
    const review = await go('reviewStatements', id, 'main', 'customer', [{ type: 'update', key: { id: '2' }, old: { name: "O'Hara" }, set: { name: 'Ó Hara' } }, { type: 'delete', key: { id: '3' } }, { type: 'insert', set: { name: 'New', score: null } }]);
    assert.deepStrictEqual(review.map((s) => s.values), [['Ó Hara', '2', '2', "O'Hara", "O'Hara"], ['3', '3'], ['New', null]]);
    assert.match(review[0].text, /^UPDATE "customer" SET "name" = \?1 WHERE \("id" = \?2 OR CAST\("id" AS TEXT\) = \?3\) AND/);
    await go('apply', id, 'main', 'customer', [
      { type: 'update', key: { id: '2' }, old: { name: "O'Hara" }, set: { name: 'Ó Hara', score: '5' } },
      { type: 'update', key: { id: '1' }, old: { score: '3' }, set: { note: null } },
      { type: 'delete', key: { id: '3' } },
      { type: 'insert', set: { name: 'New', score: null } },
    ]);
    assert.deepStrictEqual((await q('select id, name, score, note from customer where id in (1, 2, 3) or name = \'New\' order by id')).rows, [['1', 'Ada', '3', null], ['2', 'Ó Hara', '5', 'x'], ['1501', 'New', null, null]]);
    const before = (await q('select count(*) from customer')).rows[0][0];
    await assert.rejects(go('apply', id, 'main', 'customer', [
      { type: 'update', key: { id: '4' }, old: { name: 'c4' }, set: { name: 'changed' } },
      { type: 'update', key: { id: '5' }, old: { name: 'someone else' }, set: { name: 'x' } },
    ]), /changed or disappeared/);
    assert.deepStrictEqual([(await q('select name from customer where id = 4')).rows[0][0], (await q('select count(*) from customer')).rows[0][0]], ['c4', before], 'nothing of a failed save stays');
    await assert.rejects(go('apply', id, 'main', 'loose', [{ type: 'delete', key: {} }]), /without a primary key/);
    assert.strictEqual(await go('unlock', id, false), false);
    await assert.rejects(q('delete from loose'), /read-only here/);

    // Policy decides which hosts may ever be changed; a file is on this computer.
    state.values['database.writableHosts'] = ['db.example.com'];
    state.locked = ['database.writableHosts'];
    await assert.rejects(go('unlock', id, true), /organisation decides/);
    state.values['database.writableHosts'] = ['localhost'];
    assert.strictEqual(await go('unlock', id, true), true);
    state.locked = [];
    await go('unlock', id, false);

    // A query that never ends is stopped, and so is one that runs too long; the app stays responsive.
    const slow = 'with recursive r(i) as (select 1 union all select i + 1 from r) select count(*) from r';
    const running = q(slow);
    const run = n;
    await new Promise((ok) => setTimeout(ok, 300));
    assert.strictEqual(await go('cancel', run), true);
    await assert.rejects(running, /cancelled/);
    assert.strictEqual(await go('cancel', 12345), false);
    assert.strictEqual((await q('select 1')).rows[0][0], '1', 'the file is fine afterwards');

    // The log has what was changed, never what was only read.
    const logged = audit.filter((e) => e.repository === 'database:shop').map((e) => `${e.operation}:${e.result}`);
    assert.ok(logged.includes('db:allow-changes:ok') && logged.includes('db:edit-rows:ok') && logged.includes('db:edit-rows:failed') && logged.includes('db:query:ok'));
    assert.ok(!audit.some((e) => /select count/.test(JSON.stringify(e))), 'reads are not logged');
    assert.ok(!(await fs.readFile(path.join(dir, 'databases.json'), 'utf8')).includes('password'));
    await go('remove', id);
    assert.deepStrictEqual(await go('list'), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('row edits become statements with numbered values', () => {
  assert.deepStrictEqual(statements('t', [{ type: 'insert', set: {} }]), [{ text: 'INSERT INTO "t" DEFAULT VALUES', values: [] }]);
  assert.deepStrictEqual(statements('we"ird', [{ type: 'delete', key: { a: null, 'b"c': '1' } }]), [{ text: 'DELETE FROM "we""ird" WHERE "a" IS NULL AND ("b""c" = ?1 OR CAST("b""c" AS TEXT) = ?2)', values: ['1', '1'] }]);
  assert.throws(() => statements('t', [{ type: 'update', key: { a: '1' }, set: {} }, { type: 'nope', key: { a: '1' } }]), /Unknown edit/);
  assert.throws(() => statements('', [{ type: 'insert', set: {} }]), /valid name/);
});
