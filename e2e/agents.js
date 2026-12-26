'use strict';
// The Agents view: a roster in the project, installed tools, and project messages.
// Run as: node e2e/agents.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-agents-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);
const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };

(async () => {
  put('.atelier/agents.json', JSON.stringify({
    title: 'Demo',
    agents: [
      { id: 'manager', name: 'Manager', role: 'Scrum', kind: 'claude' },
      { id: 'builder', name: 'Builder', role: 'Writes the code', kind: 'cursor' },
    ],
  }, null, 2));

  const launch = async (env = {}) => {
    const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ...env } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    await page.waitForSelector('#show-parlament', { state: env.ATELIER_POLICY ? 'attached' : 'visible' });
    return { app, page };
  };

  step('the Agents view lists the roster');
  let { app, page } = await launch();
  await page.click('#trust-folder');
  await page.waitForSelector('#trust', { state:'hidden' });
  await page.click('#show-parlament');
  await page.click('#acf-board');
  await page.getByRole('button',{name:'New goal',exact:true}).click();
  await page.fill('.acf-form [name=title]','Test feature');
  await page.fill('.acf-form [name=detail]','Verify the board');
  await page.click('.acf-form [type=submit]');
  await page.getByRole('button',{name:'Publish plan',exact:true}).click();
  await page.fill('.acf-form [name=note]','Build and test');
  await page.click('.acf-form [type=submit]');
  await page.getByRole('button',{name:'Add ticket',exact:true}).click();
  await page.fill('.acf-form [name=title]','Test change');
  await page.fill('.acf-form [name=detail]','All tests pass');
  await page.selectOption('.acf-form [name=owner]','builder');
  await page.click('.acf-form [type=submit]');
  await page.getByRole('button',{name:'Start work',exact:true}).waitFor();
  await page.click('#acf-chat');
  await page.locator('.ag-log .ag-activity',{hasText:'ACF-2'}).waitFor();
  await page.locator('.ag-filters [data-filter="activity"]').click();
  await page.locator('.ag-log .ag-activity',{hasText:'Build and test'}).waitFor();
  await page.click('#pl-agents');
  await page.locator('.ag-filters [data-filter="all"]').click();
  await page.locator('#agents-view .ag-item .name', { hasText: 'Manager' }).waitFor();
  assert.deepStrictEqual(await page.locator('#agents-view .ag-item .name').allTextContents(), ['Manager', 'Builder']);
  assert.ok(await page.locator('#show-parlament.active').count() === 1);
  await page.locator('#agents-view .ag-item', { hasText: 'Manager' }).click();
  await page.locator('#agents-view .ag-detail').waitFor();
  const picker = page.getByLabel('Persona for Manager');
  await picker.selectOption('engineer');
  await page.locator('.ag-brief summary',{hasText:'tested changes'}).waitFor();
  assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.atelier/agents.json'))).agents[0].persona,'engineer');
  await picker.selectOption('manager');
  await page.locator('.ag-brief summary',{hasText:'Sets priorities'}).waitFor();
  const provider=page.getByLabel('CLI for Manager');
  assert.equal(await provider.inputValue(),'claude');
  await provider.selectOption('codex');
  await page.locator('.ag-detail .ag-meta',{hasText:'codex'}).waitFor();
  const saved=JSON.parse(fs.readFileSync(path.join(root,'.atelier/agents.json'))).agents;
  assert.deepEqual(saved.map(a=>a.kind),['codex','cursor']);
  assert.equal(saved[0].persona,'manager');
  await provider.selectOption('claude');
  await page.locator('.ag-detail .ag-meta',{hasText:'claude'}).waitFor();
  await page.locator('.ag-filters button', {hasText:'To me'}).click();
  await page.locator('.ag-templates button', {hasText:'Ask review'}).click();
  assert.match(await page.locator('.ag-chat textarea').inputValue(), /Please review/);
  await page.fill('.ag-chat textarea','');
  await page.locator('.ag-filters button', {hasText:'Everyone'}).click();
  await page.locator('.ag-detail button[aria-label="Message"]').click();
  await page.fill('.ag-chat textarea','Test delivery');
  await page.click('.ag-submit button');
  await page.locator('.ag-log article',{hasText:'Test delivery'}).waitFor();
  const invoke = (...args) => JSON.parse(require('node:child_process').execFileSync(process.execPath,
    [path.resolve('bin/atelier-mail.js'), ...args], { cwd:root, encoding:'utf8' }));
  assert.equal(invoke('read','manager').messages.at(-1).body,'Test delivery');
  assert.match(invoke('read','builder').messages[0].body,/ACF-2/);
  invoke('send','manager','builder','Ready for review');
  await page.locator('.ag-log article',{hasText:'Ready for review'}).waitFor({timeout:8000});
  await page.locator('.ag-filters button', {hasText:'Everyone'}).click();
  await page.locator('#agents-view .ag-item', { hasText: 'Builder' }).click();
  await page.locator('.ag-log article',{hasText:'Ready for review'}).waitFor();
  assert.equal(await page.locator('.ag-log article',{hasText:'Test delivery'}).count(), 0);
  await page.locator('.ag-filters button', {hasText:'Everyone'}).click();
  await page.locator('.ag-log button[aria-label="Hand off"]').last().click();
  assert.match(await page.locator('.ag-chat textarea').inputValue(),/Ready for review/);
  assert.equal(await page.locator('.ag-chat select').inputValue(),'');
  assert.ok(await page.locator('.ag-submit button').isDisabled());
  await page.fill('.ag-chat textarea','');
  await page.locator('.ag-log button[aria-label="Reply"]').first().click();
  assert.equal(await page.locator('.ag-chat select').inputValue(),'manager');
  assert.ok(await page.locator('.ag-submit button').isDisabled());
  await page.fill('.ag-chat textarea','Reply test');
  await page.press('.ag-chat textarea','Control+Enter');
  await page.locator('.ag-log article',{hasText:'Reply test'}).waitFor({timeout:5000});
  await page.click('.pl-navigation button:text-is("Planning")');
  await page.locator('.pl').waitFor();
  await page.click('#pl-agents');
  assert.equal(await page.locator('.card.tool-parlament #agents-body').count(),1);
  await page.click('#show-parlament');
  await page.click('#pl-agents');
  assert.equal(await page.locator('.card.tool-parlament').count(),1);
  await page.locator('.tool-parlament header .maximize').click();
  await page.locator('.tool-parlament header .maximize').click();
  for (const width of [900, 620, 450, 320]) {
    await page.locator('.tool-parlament').evaluate((el,w) => el.style.width=w+'px', width);
    for (const tab of ['Board','Planning','Chat','Agents']) {
      await page.locator('.pl-navigation').getByText(tab, { exact:true }).click();
      const overflow = await page.locator('.tool-parlament .body button:visible').evaluateAll(buttons =>
        buttons.filter(b => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1)
          .map(b => b.textContent || b.className));
      assert.deepStrictEqual(overflow, [], tab + ' at ' + width + ': ' + overflow.join(', '));
    }
  }
  assert.ok(await page.locator('#agents-body').evaluate(el => el.scrollWidth <= el.clientWidth));
  await app.close().catch(() => {});

  step('policy can turn the view off');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'agents.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  await page.click('#show-parlament');
  await page.locator('#pl-agents[hidden]').waitFor({ state:'attached', timeout:5000 });
  await app.close().catch(() => {});
  console.log('ok');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
