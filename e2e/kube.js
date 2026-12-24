'use strict';
// The Kubernetes windows, on a throwaway cluster holding e2e/kube-fixture.yaml:
//   ATELIER_TEST_KUBECONFIG=<file> node e2e/kube.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const given = process.env.ATELIER_TEST_KUBECONFIG;
if (!given) { console.log('kubernetes skipped: no test cluster'); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-kube-'));
const step = (text) => console.log('-', text);
const config = JSON.parse(execFileSync('kubectl', ['--kubeconfig', given, 'config', 'view', '--raw', '-o', 'json']).toString());
const near = config.contexts[0].name;
assert.match(near, /test/, 'refusing to run on a cluster not named test');
config.clusters.push({ name: 'far', cluster: { ...config.clusters[0].cluster, server: config.clusters[0].cluster.server.replace(/\/\/[^:]+/, '//127.0.0.2'), 'tls-server-name': 'localhost' } });
config.contexts.push({ name: 'far', context: { ...config.contexts[0].context, cluster: 'far' } });
config['current-context'] = 'far';
const kubeconfig = path.join(tmp, 'config');
fs.writeFileSync(kubeconfig, JSON.stringify(config), { mode: 0o600 });
const kubectl = (...args) => execFileSync('kubectl', ['--kubeconfig', kubeconfig, '--context', near, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });

(async () => {
  kubectl('apply', '-f', path.join(__dirname, 'kube-fixture.yaml'));
  kubectl('-n', 'demo', 'delete', 'configmap', 'made-outside', '--ignore-not-found');
  const root = path.join(tmp, 'project');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'x');
  const app = await launchApp({  args: [root, `--user-data-dir=${tmp}/data`], env: { KUBECONFIG: kubeconfig },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  await page.waitForSelector('#files li');
  const kube = page.locator('.card.tool-kube');
  // Other windows may have moved the canvas away.
  const nav = async (text) => {
    await page.click('#open-list li[data-card="tool:kube"]');
    await kube.locator('.kube-entry', { hasText: new RegExp(`^${text}$`) }).click();
  };
  const row = (name) => kube.locator(`.kube-list .kube-row[data-name="${name}"]`);
  const status = (text) => page.waitForFunction((t) => document.getElementById('status').textContent.includes(t), text);
  const yes = () => page.click('dialog.confirm .yes');
  const proxies = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('atelier-kube-')).length;

  step('nothing is contacted until a cluster is chosen');
  const before = proxies();
  await page.keyboard.press('Control+Shift+K');
  await kube.locator('[data-context="far"] .pill', { hasText: 'read-only' }).waitFor();
  assert.strictEqual(proxies(), before);
  await shot(page, 'kube-choose');

  step('a cluster that is not local is read-only until unlocked by name');
  await kube.locator('[data-context="far"]').click();
  await kube.locator('.kube-lock', { hasText: 'Read-only' }).waitFor();
  await kube.locator('select[title="Namespace"]').selectOption('demo');
  await nav('Config maps');
  await row('options').click();
  await kube.locator('.kube-side .pill', { hasText: 'colour' }).waitFor();
  assert.strictEqual(await kube.locator('.kube-side button', { hasText: 'Delete' }).count(), 0);
  await kube.locator('.kube-lock').click();
  await page.locator('.ask input').fill('wrong');
  await page.keyboard.press('Enter');
  await status('not the name');
  await kube.locator('.kube-lock').click();
  await page.locator('.ask input').fill('far');
  await page.keyboard.press('Enter');
  await kube.locator('.kube-lock.open').waitFor();
  await kube.locator('.kube-side button', { hasText: 'Delete' }).waitFor();
  await shot(page, 'kube-remote');
  await kube.locator('.kube-lock').click();
  await kube.locator('.kube-lock', { hasText: 'Read-only' }).waitFor();
  await kube.locator('.kube-side button', { hasText: 'Delete' }).waitFor({ state: 'detached' });

  step('lists update by themselves; filter and custom resources');
  await kube.locator('.kube-name').click();
  await kube.locator(`[data-context="${near}"]`).click();
  await kube.locator('.tile', { hasText: 'Pods' }).first().waitFor();
  await kube.locator('select[title="Namespace"]').selectOption('demo');
  await nav('Config maps');
  await row('options').waitFor();
  kubectl('-n', 'demo', 'create', 'configmap', 'made-outside', '--from-literal=a=b');
  await row('made-outside').waitFor();
  await kube.locator('input[aria-label="Filter"]').fill('outside');
  await row('options').waitFor({ state: 'detached' });
  await row('made-outside').click();
  await kube.locator('.kube-side button', { hasText: 'Delete' }).click();
  await yes();
  await row('made-outside').waitFor({ state: 'detached' });
  assert.throws(() => kubectl('-n', 'demo', 'get', 'configmap', 'made-outside'));
  await kube.locator('summary', { hasText: 'Custom resources' }).click();
  await nav('Widgets');
  await kube.locator('.kube-list .empty').waitFor();

  step('edit with a review first; secrets stay hidden');
  const value = `c${Date.now()}`;
  await nav('Config maps');
  await row('options').click();
  await kube.locator('.kube-side button', { hasText: 'YAML' }).click();
  const yaml = page.locator('.card.tool-kubeyaml');
  await yaml.locator('.cm-line', { hasText: /colour:/ }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.type(`  colour: ${value}`.trimStart().replace(/^/, (await yaml.locator('.cm-line', { hasText: /colour:/ }).first().textContent()).match(/^\s*/)[0] === '  ' ? '' : '  '));
  await yaml.locator('button', { hasText: 'Review changes' }).click();
  await yaml.locator('.cm-changedLine').first().waitFor();
  await shot(page, 'kube-yaml');
  assert.notStrictEqual(kubectl('-n', 'demo', 'get', 'configmap', 'options', '-o', 'jsonpath={.data.colour}'), value);
  await yaml.locator('button', { hasText: 'Save to cluster' }).click();
  await status('Saved options');
  assert.strictEqual(kubectl('-n', 'demo', 'get', 'configmap', 'options', '-o', 'jsonpath={.data.colour}'), value);
  await yaml.locator('header button[title=Close]').click();
  await nav('Secrets');
  await row('login').click();
  await kube.locator('.kube-side button', { hasText: 'YAML' }).click();
  await yaml.locator('.cm-line', { hasText: 'password: •' }).waitFor();
  await yaml.locator('button', { hasText: 'Show values' }).click();
  await yaml.locator('.cm-line', { hasText: 'Y29ycmVjd' }).waitFor();
  await yaml.locator('header button[title=Close]').click();

  step('scale and restart');
  await nav('Deployments');
  await row('web').click();
  await kube.locator('.kube-side button', { hasText: 'Scale' }).click();
  await page.locator('.ask input').fill('3');
  await page.keyboard.press('Enter');
  await status('Scale to 3: done');
  assert.strictEqual(kubectl('-n', 'demo', 'get', 'deploy', 'web', '-o', 'jsonpath={.spec.replicas}'), '3');
  await kube.locator('.kube-side button', { hasText: 'Restart' }).click();
  await yes();
  await status('Restart: done');
  kubectl('-n', 'demo', 'scale', 'deploy', 'web', '--replicas=2');

  const running = kubectl('-n', 'demo', 'get', 'pod', 'chatty', '-o', 'jsonpath={.status.phase}') === 'Running';
  if (running) {
    step('problems, logs, shell and port forwarding');
    await nav('Overview');
    await kube.locator('td .bad', { hasText: /CrashLoop|Error/ }).first().waitFor({ timeout: 40000 });
    await shot(page, 'kube-overview');
    await kube.locator('tr', { hasText: 'broken' }).first().click();
    await kube.locator('.kube-container .bad').first().waitFor();
    await shot(page, 'kube-pod');
    await row('chatty').click();
    await kube.locator('.kube-side .detail-head', { hasText: 'chatty' }).waitFor();
    await kube.locator('.kube-side .pull-actions').first().locator('button', { hasText: 'Logs' }).click();
    const logs = page.locator('.card.tool-kubelogs');
    await logs.locator('.kube-log > div').nth(3).waitFor();
    const count = await logs.locator('.kube-log > div').count();
    await page.waitForFunction((n) => document.querySelectorAll('.tool-kubelogs .kube-log > div').length > n + 2, count);
    await shot(page, 'kube-logs');
    await logs.locator('header button[title=Close]').click();
    // Closing the logs leaves the canvas where they were; come back to the cluster window.
    await page.click('#open-list li[data-card="tool:kube"]');
    await kube.locator('.kube-side .pull-actions').first().locator('button', { hasText: 'Shell' }).click();
    const shell = page.locator('.card.shell');
    await shell.locator('.xterm-rows').waitFor();
    await page.waitForTimeout(2500);
    await page.keyboard.type('echo in-$(hostname)\n');
    await page.waitForFunction(() => document.querySelector('.card.shell .xterm-rows').textContent.includes('in-chatty'));
    await page.keyboard.type('exit\n');
    await shell.waitFor({ state: 'detached' });
    await nav('Services');
    await row('web').click();
    await kube.locator('.kube-side button', { hasText: 'Forward 80' }).click();
    const pill = kube.locator('.kube-forwards .pill');
    await pill.waitFor();
    const port = /localhost:(\d+)/.exec(await pill.textContent())[1];
    assert.match(await (await fetch(`http://127.0.0.1:${port}`)).text(), /nginx/i);
    await pill.locator('button').last().click();
    await pill.waitFor({ state: 'detached' });
  } else step('SKIPPED logs, shell and port forwarding: pods are not running');

  step('helm, audit log, accessibility');
  await nav('Helm releases');
  await kube.locator('.kube-list').waitFor();
  await kube.locator('button[title="Changes made to this cluster"]').click();
  await page.locator('.card.tool-clusteraudit td', { hasText: 'kube:scale' }).first().waitFor();
  await page.locator('.card.tool-clusteraudit td', { hasText: 'kube:reveal-secret' }).first().waitFor();
  await nav('Overview');
  await kube.locator('.tile').first().waitFor();
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = await page.evaluate(async () => (await window.axe.run({ exclude: ['.cm-editor', '.xterm', 'webview'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(problems, [], problems.join('\n'));
  assert.strictEqual(kubectl('config', 'current-context'), 'far', 'the kubeconfig is never changed');

  await app.close();
  await new Promise((ok) => setTimeout(ok, 500));
  assert.strictEqual(proxies(), before, 'connections end with the app');
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('kubernetes passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
