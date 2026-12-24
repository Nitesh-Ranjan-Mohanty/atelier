'use strict';
// The database window on a SQLite file: connect, browse, follow a key, run SQL read-only, stop a
// runaway query, allow changes, and edit rows. Needs no server.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-sqlite-'));
const file = path.join(tmp, 'shop.db');
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
// Looks at the file the way anyone else would: read-only, from outside the app.
const sql = (text) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { const s = db.prepare(text); s.setReturnArrays(true); return s.all().map((r) => r.map((v) => (v === null ? null : String(v)))); } finally { db.close(); }
};

(async () => {
  const seed = new DatabaseSync(file);
  seed.exec(`CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INT NOT NULL REFERENCES customer(id), total REAL, status TEXT DEFAULT 'open');
    BEGIN;`);
  for (let g = 1; g <= 450; g++) seed.prepare('INSERT INTO customer (name, city) VALUES (?, ?)').run(`customer ${g}`, g % 2 === 0 ? 'Kandy' : null);
  for (let g = 1; g <= 30; g++) seed.prepare('INSERT INTO orders (customer, total) VALUES (?, ?)').run(1 + (g % 9), g * 1.5);
  seed.exec('COMMIT');
  seed.close();

  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`] });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  await page.waitForSelector('#files li');
  const db = page.locator('.card.tool-db');
  const status = (text) => page.waitForFunction((t) => document.getElementById('status').textContent.includes(t), text);
  const yes = () => page.click('dialog.confirm .yes');
  const cell = (r, c) => db.locator(`.db-grid td[data-r="${r}"][data-c="${c}"]`);

  step('add a SQLite connection: the file, nothing else');
  await page.keyboard.press('Control+Shift+D');
  await db.locator('button', { hasText: 'New connection' }).click();
  await db.locator('select[aria-label="Type"]').selectOption('sqlite');
  assert.strictEqual(await db.locator('input[aria-label="Host"]').isVisible(), false, 'no server fields for a file');
  await db.locator('input[aria-label="Name"]').fill('shop');
  await db.locator('input[aria-label="File"]').fill(path.join(tmp, 'missing.db'));
  await db.locator('.db-form button.primary').click();
  await db.locator('.bad', { hasText: 'does not exist' }).waitFor();
  await db.locator('input[aria-label="File"]').fill(file);
  await db.locator('.db-form button.primary').click();
  await db.locator('[data-connection="shop"] small', { hasText: file }).waitFor();
  await db.locator('[data-connection="shop"]').click();
  await db.locator('.kube-lock', { hasText: 'Read-only' }).waitFor();
  await db.locator('small', { hasText: /^SQLite 3\./ }).waitFor();

  step('browse, page, filter, follow a foreign key');
  await db.locator('[data-table="main.customer"]').click();
  await db.locator('.summary', { hasText: '1–200 of more' }).waitFor();
  assert.strictEqual(await cell(0, 2).textContent(), 'NULL');
  await db.locator('button[title="Next rows"]').click();
  await db.locator('.summary', { hasText: '201–400' }).waitFor();
  await db.locator('input[aria-label="Filter rows with SQL"]').fill("city = 'Kandy' and id < 10");
  await page.keyboard.press('Enter');
  await db.locator('.summary', { hasText: '1–4' }).waitFor();
  await db.locator('[data-table="main.orders"]').click();
  await db.locator('.summary', { hasText: '1–30' }).waitFor();
  await cell(0, 1).hover();
  await cell(0, 1).locator('.follow').click();
  await db.locator('.pill', { hasText: 'id = 2' }).waitFor();
  assert.strictEqual(await cell(0, 1).textContent(), 'customer 2');
  await db.locator('.tool-bar button', { hasText: 'Structure' }).click();
  await db.locator('.db-structure td', { hasText: 'PRIMARY KEY (id)' }).waitFor();

  step('a read-only file refuses to write; plans and a runaway query');
  await db.locator('.tool-bar button[title="Write a query"]').click();
  const editor = db.locator('.db-sql .cm-content');
  const run = async (text) => { await editor.fill(text); await page.keyboard.press('Control+Enter'); };
  await run('delete from orders');
  await db.locator('.db-error', { hasText: 'read-only' }).waitFor();
  await run('select 1; select 2');
  await db.locator('.db-error', { hasText: 'one statement' }).waitFor();
  await run('select id, total from orders order by id limit 5');
  await db.locator('.summary', { hasText: '5 rows' }).waitFor();
  await db.locator('button', { hasText: 'Explain' }).click();
  await db.locator('.db-plan strong', { hasText: /SCAN orders/ }).waitFor();
  await run('with recursive r(i) as (select 1 union all select i + 1 from r) select count(*) from r');
  await db.locator('button', { hasText: 'Stop' }).click();
  await db.locator('.db-error', { hasText: 'cancelled' }).waitFor();
  assert.deepStrictEqual(sql('select count(*) from orders'), [['30']]);

  step('allow changes, then writes are counted and confirmed');
  await db.locator('.kube-lock').click();
  await page.locator('dialog.confirm p', { hasText: file }).waitFor();
  await yes();
  await db.locator('.kube-lock.open').waitFor();
  await run('delete from orders where id > 25');
  await page.locator('dialog.confirm p', { hasText: 'It changes 5 rows.' }).waitFor();
  await page.click('dialog.confirm .no');
  assert.deepStrictEqual(sql('select count(*) from orders'), [['30']]);
  await run('delete from orders where id > 25');
  await yes();
  await db.locator('.summary', { hasText: 'DELETE, 5 rows' }).waitFor();
  assert.deepStrictEqual(sql('select count(*) from orders'), [['25']]);

  step('edit, add and delete rows, saved together');
  await db.locator('[data-table="main.customer"]').click();
  await db.locator('.summary', { hasText: '1–200' }).waitFor();
  await cell(0, 1).dblclick();
  await cell(0, 1).locator('input').fill("O'Brien");
  await page.keyboard.press('Enter');
  await cell(1, 2).dblclick();
  await cell(1, 2).locator('button', { hasText: 'NULL' }).click();
  await db.locator('.tool-foot button[title="Add a row"]').click();
  await cell(200, 1).dblclick();
  await cell(200, 1).locator('input').fill('brand new');
  await page.keyboard.press('Enter');
  await cell(199, 1).click();
  await db.locator('.tool-foot button[title="Delete the selected row"]').click();
  await db.locator('.summary', { hasText: '4 rows changed' }).waitFor();
  await db.locator('button', { hasText: 'Review and save' }).click();
  await page.locator('dialog.confirm p', { hasText: 'UPDATE "customer"' }).waitFor();
  assert.ok(!/\?\d/.test(await page.locator('dialog.confirm p').textContent()), 'the values are shown in place of ?1, ?2');
  await shot(page, 'sqlite-review');
  await yes();
  await status('Saved 4 row changes');
  assert.deepStrictEqual(sql('select name, city from customer where id in (1, 2) order by id'), [["O'Brien", null], ['customer 2', null]]);
  assert.deepStrictEqual(sql("select (select count(*) from customer where name = 'brand new'), (select count(*) from customer where id = 200)"), [['1', '0']]);

  step('completion, audit log, and nothing secret kept');
  await db.locator('.tool-bar button[title="Write a query"]').click();
  await editor.fill('');
  await editor.pressSequentially('select * from ord', { delay: 30 });
  await db.locator('.cm-completionLabel', { hasText: /^orders$/ }).first().waitFor();
  await page.keyboard.press('Escape');
  await run('select * from orders order by id');
  await db.locator('.summary', { hasText: '25 rows' }).waitFor();
  await shot(page, 'sqlite-query');
  await db.locator('button[title="Changes made to this database"]').click();
  await page.locator('.card.tool-dbaudit td', { hasText: 'db:edit-rows' }).first().waitFor();
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'databases.json'), 'utf8'));
  assert.deepStrictEqual(saved.map((c) => [c.kind, c.name, c.file]), [['sqlite', 'shop', file]]);

  const child = app.process();
  await Promise.race([app.close(), new Promise((ok) => setTimeout(ok, 10000))]);
  child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('sqlite: ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
