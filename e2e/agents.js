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
  await page.locator('#acf-assign').click();
  await page.getByRole('button',{name:'Create & assign',exact:true}).waitFor();
  await page.fill('.acf-form [name=title]','Test change');
  await page.fill('.acf-form [name=detail]','All tests pass');
  await page.selectOption('.acf-form [name=owner]','builder');
  await page.click('.acf-form [type=submit]');
  await page.getByRole('button',{name:'Start work',exact:true}).waitFor();
  const design={name:'design.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')};
  const card=page.locator('.acf-card',{hasText:'Test change'});
  await card.locator('input[type=file]').setInputFiles(design);
  await card.locator('.acf-preview').click();
  await page.locator('.acf-viewer img').waitFor();
  assert.ok(await page.locator('.acf-viewer img').evaluate(async img=>{await img.decode();return img.naturalWidth===1}));
  await page.locator('.acf-viewer button',{hasText:'Close'}).click();
  await page.click('#acf-chat');
  const summary=page.locator('.ag-chat-summary');
  await summary.waitFor();
  assert.equal(await page.locator('.ag-wake').isVisible(),false);
  await summary.press('Enter');
  await page.locator('.ag-wake').waitFor();
  await summary.click();
  await page.locator('.ag-wake').waitFor({state:'hidden'});
  assert.ok(await page.locator('.ag-chat textarea').isVisible());
  await page.locator('.ag-log .ag-activity',{hasText:'ACF-2'}).first().waitFor();
  await page.locator('.ag-log .acf-preview').first().waitFor();
  await page.getByRole('button',{name:'Clear view'}).click();
  await page.locator('.ag-log .ag-explain',{hasText:'View cleared'}).waitFor();
  await page.getByRole('button',{name:'Restore history'}).click();
  await page.locator('.ag-find').fill('Build and test');
  await page.locator('.ag-log article',{hasText:'Build and test'}).waitFor();
  await page.locator('.ag-find').fill('');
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
  await page.getByRole('button',{name:'Start all',exact:true}).click();
  await page.locator('dialog.confirm .no').click();
  await page.locator('.ag-filters button', {hasText:'To me'}).click();
  await page.locator('.ag-templates button', {hasText:'Ask review'}).click();
  assert.match(await page.locator('.ag-chat textarea').inputValue(), /Please review/);
  await page.fill('.ag-chat textarea','');
  await page.locator('.ag-filters button', {hasText:'Everyone'}).click();
  await page.locator('.ag-detail button[aria-label="Message"]').click();
  await page.locator('.ag-submit .acf-file').setInputFiles(design);
  await page.fill('.ag-chat textarea','Test delivery');
  await page.click('.ag-submit button.primary');
  await page.locator('.ag-log article',{hasText:'Test delivery'}).waitFor();
  const invoke = (...args) => JSON.parse(require('node:child_process').execFileSync(process.execPath,
    [path.resolve('bin/atelier-mail.js'), ...args], { cwd:root, encoding:'utf8' }));
  assert.equal(invoke('read','manager').messages.at(-1).body,'Test delivery');
  assert.equal(invoke('read','manager').messages.at(-1).attachments[0].name,'design.png');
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
  assert.ok(await page.locator('.ag-submit button.primary').isDisabled());
  await page.fill('.ag-chat textarea','');
  await page.locator('.ag-log button[aria-label="Reply"]').first().click();
  assert.equal(await page.locator('.ag-chat select').inputValue(),'manager');
  assert.ok(await page.locator('.ag-submit button.primary').isDisabled());
  await page.fill('.ag-chat textarea','Reply test');
  await page.press('.ag-chat textarea','Control+Enter');
  await page.locator('.ag-log article',{hasText:'Reply test'}).waitFor({timeout:5000});
  await page.locator('.ag-item[data-id="manager"]').click();
  if(!await page.getByRole('button',{name:'Remove Manager from this project'}).count()) await page.locator('.ag-item[data-id="manager"]').click();
  await page.getByRole('button',{name:'Remove Manager from this project'}).click();
  await page.locator('.ag-item[data-id="manager"]').waitFor({state:'detached'});
  await page.getByLabel('Add or restore a project persona').selectOption('restore:manager');
  await page.locator('.ag-item[data-id="manager"]').waitFor();
  assert.equal(await page.getByLabel('CLI for Manager').inputValue(),'claude');
  await page.locator('.ag-log article',{hasText:'Reply test'}).waitFor();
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
