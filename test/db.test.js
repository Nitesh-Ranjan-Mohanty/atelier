'use strict';
// Rules are checked always. The rest needs a throwaway Postgres:
//   ATELIER_TEST_POSTGRES=<port> npm test      (user postgres, password test, database postgres)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createDatabases, classify, quote } = require('../src/main/db');

test('what a statement is', () => {
  assert.deepStrictEqual([classify('  -- delete\nselect 1').reads, classify('delete from t').sweeping, classify("delete from t where a = 'x'").sweeping], [true, true, false]);
  assert.ok(classify("update t set a = 'where'").sweeping, 'a word inside text does not count');
  assert.ok(classify('TRUNCATE t').sweeping && classify('drop table t').sweeping);
  const hidden = classify('with d as (delete from t returning *) select * from d');
  assert.deepStrictEqual([hidden.reads, hidden.cursor, hidden.countable], [false, false, true]);
  assert.strictEqual(quote('a"b'), '"a""b"');
  assert.throws(() => quote(''), /valid name/);
});

const port = process.env.ATELIER_TEST_POSTGRES;
test('against a throwaway Postgres', { skip: !port && 'no test database', timeout: 120000 }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ce-db-'));
  const audit = [];
  const vault = new Map();
  const state = { values: { 'database.enabled': true, 'database.writableHosts': [] }, locked: [] };
  const db = createDatabases({ file: path.join(dir, 'databases.json'), audit: (e) => audit.push(e), settings: () => state, secrets: { get: async (id) => vault.get(id) ?? null, set: async (id, v) => { if (v) vault.set(id, v); else vault.delete(id); return true; } } });
  const go = db.run;
  const { id } = await go('save', { name: 'test', host: '127.0.0.1', port, database: 'postgres', user: 'postgres', password: 'test', ssl: 'disable' });
  assert.ok(!(await fs.readFile(path.join(dir, 'databases.json'), 'utf8')).includes('"test","password"') && vault.get(id) === 'test');
  assert.strictEqual((await go('list'))[0].writable, false, 'read-only until allowed, even on this computer');

  let n = 0;
  const q = (sql) => go('query', id, sql, ++n);
  await go('unlock', id, true);
  for (const sql of [
    'drop schema if exists "shop x" cascade', 'create schema "shop x"',
    'create table "shop x".customer (id serial primary key, name text not null, note text)',
    'create table "shop x".orders (id int primary key, customer int references "shop x".customer(id), total numeric, at timestamptz default now())',
    'create table "shop x".loose (a int)', 'create sequence "shop x".s',
    `insert into "shop x".customer (name) select 'c' || g from generate_series(1, 1500) g`,
    'insert into "shop x".orders values (1, 2, 12345678901234567890.5, default)',
  ]) await q(sql);
  await go('unlock', id, false);

  // Read-only: nothing gets through, however it is dressed up.
  for (const sql of [
    'delete from "shop x".customer', 'with d as (delete from "shop x".orders returning *) select * from d', 'create table hack (a int)', "select nextval('\"shop x\".s')",
    'select 1; delete from "shop x".orders', 'commit', 'do $$ begin set transaction read write; delete from "shop x".orders; end $$',
    'do $$ begin delete from "shop x".orders; commit; end $$', "select set_config('transaction_read_only', 'off', true)", 'copy (select 1) to program \'true\'',
  ]) await q(sql).catch(() => {});
  assert.strictEqual((await q('select count(*) from "shop x".orders')).rows[0][0], '1');
  assert.strictEqual((await q('select count(*) from "shop x".customer')).rows[0][0], '1500');
  await assert.rejects(q('delete from "shop x".orders'), /read-only/);
  await assert.rejects(go('apply', id, 'shop x', 'orders', [{ type: 'delete', key: { id: '1' } }]), /read-only/);

  const big = await q('select * from "shop x".customer order by id');
  assert.deepStrictEqual([big.rows.length, big.more, big.columns], [1000, true, ['id', 'name', 'note']]);
  assert.strictEqual((await q('select total from "shop x".orders')).rows[0][0], '12345678901234567890.5');

  const tree = await go('tree', id);
  assert.ok(tree.schemas.find((s) => s.name === 'shop x').tables.some((t) => t.name === 'orders'));
  const info = await go('describe', id, 'shop x', 'orders');
  assert.deepStrictEqual([info.columns.filter((c) => c.key).map((c) => c.name), info.links.map((l) => [l.column, l.table])], [['id'], [['customer', 'customer']]]);
  const page = await go('page', id, 'shop x', 'customer', { where: "name like 'c1%'", order: 'id', down: true, limit: 2 });
  assert.deepStrictEqual([page.rows.length, page.more], [2, true]);
  assert.strictEqual((await go('page', id, 'shop x', 'customer', { match: { column: 'id', value: '2' } })).rows[0][1], 'c2');
  await assert.rejects(go('page', id, 'shop x', 'customer', { where: 'true); delete from "shop x".orders; --' }), /syntax|multiple/i);
  assert.ok((await go('plan', id, 'select * from "shop x".customer where id = 3', true)).Plan['Node Type']);

  // Changes: counted first, rows edited only if unchanged, all or nothing.
  await go('unlock', id, true);
  const preview = await go('preview', id, 'delete from "shop x".customer where id > 1000');
  assert.deepStrictEqual([preview.count, preview.sweeping], [500, false]);
  assert.strictEqual((await q('select count(*) from "shop x".customer')).rows[0][0], '1500', 'the preview undid itself');
  await go('apply', id, 'shop x', 'customer', [{ type: 'update', key: { id: '1' }, old: { name: 'c1' }, set: { name: "O'Hara", note: '' } }, { type: 'insert', set: { name: 'new' } }, { type: 'delete', key: { id: '3' } }]);
  assert.deepStrictEqual((await q('select name, note from "shop x".customer where id = 1')).rows, [["O'Hara", '']]);
  await assert.rejects(go('apply', id, 'shop x', 'customer', [{ type: 'update', key: { id: '4' }, old: { name: 'c4' }, set: { name: 'x' } }, { type: 'update', key: { id: '1' }, old: { name: 'c1' }, set: { name: 'stale' } }]), /changed or disappeared/);
  assert.strictEqual((await q('select name from "shop x".customer where id = 4')).rows[0][0], 'c4', 'nothing of a failed save stays');
  await assert.rejects(go('apply', id, 'shop x', 'loose', [{ type: 'delete', key: {} }]), /primary key/);

  const slow = go('query', id, 'select pg_sleep(30)', 999);
  setTimeout(() => go('cancel', 999), 700);
  await assert.rejects(slow, /cancelled/);

  state.locked = ['database.writableHosts'];
  await assert.rejects(go('unlock', id, true), /organisation/);
  await assert.rejects(q('delete from "shop x".orders'), /read-only/);
  assert.ok(audit.some((e) => e.operation === 'db:edit-rows' && e.result === 'failed') && audit.every((e) => e.repository === 'database:test'));
  for (const op of ['client', 'constructor']) await assert.rejects(go(op), /Unknown/);
  await q('select 1');
  state.locked = [];
  await go('remove', id);
  assert.deepStrictEqual([await go('list'), vault.size], [[], 0]);
  await fs.rm(dir, { recursive: true });
});
