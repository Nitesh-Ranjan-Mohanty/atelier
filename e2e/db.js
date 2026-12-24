'use strict';
// The database window, against a throwaway Postgres:
//   ATELIER_TEST_POSTGRES=<port> node e2e/db.js      (user postgres, password test)
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');
const launchApp = require('./launch');

const port = process.env.ATELIER_TEST_POSTGRES;
if (!port) { console.log('database skipped: no test database'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-db-'));
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
const sql = async (text) => {
  const c = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'test', database: 'postgres' });
  await c.connect();
  try { return (await c.query({ text, rowMode: 'array' })).rows; } finally { await c.end(); }
};

(async () => {
  await sql(`drop schema if exists shop cascade; create schema shop;
    create table shop.customer (id serial primary key, name text not null, city text);
    create table shop.orders (id serial primary key, customer int not null references shop.customer(id), total numeric(10,2), status text default 'open');
    insert into shop.customer (name, city) select 'customer ' || g, case when g % 2 = 0 then 'Kandy' end from generate_series(1, 450) g;
    insert into shop.orders (customer, total) select 1 + g % 9, g * 1.5 from generate_series(1, 30) g;`);
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  await page.waitForSelector('#files li');
  const db = page.locator('.card.tool-db');
  const status = (text) => page.waitForFunction((t) => document.getElementById('status').textContent.includes(t), text);
  const yes = () => page.click('dialog.confirm .yes');
  const cell = (r, c) => db.locator(`.db-grid td[data-r="${r}"][data-c="${c}"]`);

  step('add a connection');
  await page.keyboard.press('Control+Shift+D');
  await db.locator('button', { hasText: 'New connection' }).click();
  for (const [label, value] of [['Name', 'shop'], ['Host', '127.0.0.1'], ['Port', port], ['Password', 'wrong']]) await db.locator(`input[aria-label="${label}"]`).fill(value);
  await db.locator('.db-form button.primary').click();
  await db.locator('[data-connection="shop"]').click();
  await db.locator('.bad', { hasText: 'password authentication failed' }).waitFor();
  await db.locator('.pull-actions button', { hasText: 'Edit' }).click();
  await db.locator('input[aria-label="Password"]').fill('test');
  await db.locator('.db-form button.primary').click();
  await db.locator('[data-connection="shop"]').click();
  await db.locator('.kube-lock', { hasText: 'Read-only' }).waitFor();

  step('browse, page, filter, follow a foreign key');
  await db.locator('[data-table="shop.customer"]').click();
  await db.locator('.summary', { hasText: '1–200 of more' }).waitFor();
  assert.strictEqual(await cell(0, 2).textContent(), 'NULL');
  await db.locator('button[title="Next rows"]').click();
  await db.locator('.summary', { hasText: '201–400' }).waitFor();
  await db.locator('input[aria-label="Filter rows with SQL"]').fill("city = 'Kandy' and id < 10");
  await page.keyboard.press('Enter');
  await db.locator('.summary', { hasText: '1–4' }).waitFor();
  await db.locator('[data-table="shop.orders"]').click();
  await db.locator('.summary', { hasText: '1–30' }).waitFor();
  assert.ok((await db.locator('.tool-foot').textContent()).includes('Read-only'));
  await cell(0, 1).hover();
  await cell(0, 1).locator('.follow').click();
  await db.locator('.pill', { hasText: 'id = 2' }).waitFor();
  assert.strictEqual(await cell(0, 1).textContent(), 'customer 2');
  await db.locator('.tool-bar button', { hasText: 'Structure' }).click();
  await db.locator('.db-structure td', { hasText: 'PRIMARY KEY (id)' }).waitFor();

  step('a read-only connection refuses to write');
  await db.locator('.tool-bar button[title="Write a query"]').click();
  const editor = db.locator('.db-sql .cm-content');
  const run = async (text) => { await editor.fill(text); await page.keyboard.press('Control+Enter'); };
  await run('delete from shop.orders');
  await db.locator('.db-error', { hasText: 'read-only' }).waitFor();
  await run('select id, total from shop.orders order by id limit 5');
  await db.locator('.summary', { hasText: '5 rows' }).waitFor();
  await db.locator('button', { hasText: 'Explain' }).click();
  await db.locator('.db-plan strong', { hasText: 'Limit' }).waitFor();
  await run('select pg_sleep(20)');
  await db.locator('button', { hasText: 'Stop' }).click();
  await db.locator('.db-error', { hasText: 'cancelled' }).waitFor();
  assert.strictEqual((await sql('select count(*) from shop.orders'))[0][0], '30');

  step('allow changes, then writes are counted and confirmed');
  await db.locator('.kube-lock').click();
  await yes();
  await db.locator('.kube-lock.open').waitFor();
  await run('delete from shop.orders where id > 25');
  await page.locator('dialog.confirm p', { hasText: 'It changes 5 rows.' }).waitFor();
  await page.click('dialog.confirm .no');
  assert.strictEqual((await sql('select count(*) from shop.orders'))[0][0], '30');
  await run('delete from shop.orders where id > 25');
  await yes();
  await db.locator('.summary', { hasText: 'DELETE, 5 rows' }).waitFor();
  assert.strictEqual((await sql('select count(*) from shop.orders'))[0][0], '25');

  step('edit, add and delete rows, saved together');
  await db.locator('[data-table="shop.customer"]').click();
  await db.locator('.summary', { hasText: '1–200' }).waitFor();
  await cell(0, 1).dblclick();
  await cell(0, 1).locator('input').fill("O'Brien");
  await page.keyboard.press('Enter');
  await cell(1, 2).dblclick();
  await cell(1, 2).locator('button', { hasText: 'NULL' }).click();
  await db.locator('.tool-foot button[title="Add a row"]').click();
  const added = 200;
  await cell(added, 1).dblclick();
  await cell(added, 1).locator('input').fill('brand new');
  await page.keyboard.press('Enter');
  await cell(199, 1).click();
  await db.locator('.tool-foot button[title="Delete the selected row"]').click();
  await db.locator('.summary', { hasText: '4 rows changed' }).waitFor();
  await shot(page, 'db-edit');
  await db.locator('button', { hasText: 'Review and save' }).click();
  await page.locator('dialog.confirm p', { hasText: 'UPDATE "shop"."customer"' }).waitFor();
  await shot(page, 'db-review');
  await yes();
  await status('Saved 4 row changes');
  assert.deepStrictEqual(await sql("select name, city from shop.customer where id in (1,2) order by id"), [["O'Brien", null], ['customer 2', null]]);
  assert.deepStrictEqual(await sql("select (select count(*) from shop.customer where name = 'brand new'), (select count(*) from shop.customer where id = 200)"), [['1', '0']]);

  step('completion, results, audit log, accessibility');
  await db.locator('.tool-bar button[title="Write a query"]').click();
  await editor.fill('');
  await editor.pressSequentially('select * from shop.ord', { delay: 30 });
  await db.locator('.cm-completionLabel', { hasText: /^orders$/ }).first().waitFor();
  await page.keyboard.press('Escape');
  await run('select * from shop.orders order by id');
  await db.locator('.summary', { hasText: '25 rows' }).waitFor();
  await shot(page, 'db-query');
  await db.locator('button[title="Changes made to this database"]').click();
  await page.locator('.card.tool-dbaudit td', { hasText: 'db:edit-rows' }).first().waitFor();
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => (await window.axe.run({ exclude: ['.cm-editor', '.xterm', 'webview'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(problems, [], problems.join('\n'));
  const saved = fs.readFileSync(path.join(tmp, 'data', 'databases.json'), 'utf8');
  assert.ok(saved.includes('"shop"') && !saved.includes('password'), 'no password beside the connection');

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('database passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
