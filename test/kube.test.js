'use strict';
// Rules are checked always. The rest needs a throwaway cluster holding e2e/kube-fixture.yaml:
//   ATELIER_TEST_KUBECONFIG=<file> npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createKube, apiPath, isLocal, tidy, MASK } = require('../src/main/kube');

test('paths, local clusters and hidden secrets', () => {
  const pods = { group: '', version: 'v1', plural: 'pods', namespaced: true };
  assert.strictEqual(apiPath(pods, 'demo', 'web-1'), '/api/v1/namespaces/demo/pods/web-1');
  assert.strictEqual(apiPath({ group: 'rbac.authorization.k8s.io', version: 'v1', plural: 'clusterroles', namespaced: false }, '', 'system:node'), '/apis/rbac.authorization.k8s.io/v1/clusterroles/system%3Anode');
  for (const bad of ['..', 'a/b', 'x?y', '', '-o', 'a..b', null]) assert.throws(() => apiPath(pods, 'demo', bad || '../x'), /Not a valid/);
  assert.throws(() => apiPath(pods, '', 'web'), /namespace is needed/);
  assert.ok(isLocal('https://localhost:6445') && isLocal('https://127.0.0.1:1'));
  assert.ok(!isLocal('https://localhost.evil.test') && !isLocal('https://x.azmk8s.io:443') && !isLocal(''));
  const secret = { kind: 'Secret', metadata: { annotations: { 'kubectl.kubernetes.io/last-applied-configuration': 'abc' }, managedFields: [] }, data: { a: 'cGFzcw==' } };
  assert.ok(!JSON.stringify(tidy(secret)).match(/cGFzcw|abc|managedFields/));
  assert.strictEqual(tidy(secret).data.a, MASK);
  assert.strictEqual(tidy(secret, true).data.a, 'cGFzcw==');
});

const given = process.env.ATELIER_TEST_KUBECONFIG;
test('against a throwaway cluster', { skip: !given && 'no test cluster', timeout: 180000 }, async () => {
  // The same cluster twice: once as it is, once at an address that does not count as local.
  const config = JSON.parse(execFileSync('kubectl', ['--kubeconfig', given, 'config', 'view', '--raw', '-o', 'json']).toString());
  assert.match(config.contexts[0].name, /test/, 'refusing to run on a cluster not named test');
  const [cluster] = config.clusters;
  config.clusters.push({ name: 'far', cluster: { ...cluster.cluster, server: cluster.cluster.server.replace(/\/\/[^:]+/, '//127.0.0.2'), 'tls-server-name': 'localhost' } });
  config.contexts.push({ name: 'far', context: { ...config.contexts[0].context, cluster: 'far' } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-kube-'));
  process.env.KUBECONFIG = path.join(dir, 'config');
  fs.writeFileSync(process.env.KUBECONFIG, JSON.stringify(config), { mode: 0o600 });

  const heard = [];
  const audit = [];
  const values = { 'kubernetes.enabled': true, 'kubernetes.writableContexts': [], 'terminal.enabled': true };
  const state = { values, locked: [] };
  const kube = createKube({ send: (...m) => heard.push(m), audit: (e) => audit.push(e), settings: () => state, shell: (file, args) => ({ file, args }) });
  const go = kube.run;
  const near = config.contexts[0].name;
  const until = async (what, check) => { for (let i = 0; i < 150; i++) { const r = await check(); if (r) return r; await new Promise((ok) => setTimeout(ok, 200)); } throw new Error(`timed out: ${what}`); };
  try {
    assert.deepStrictEqual((await go('contexts')).map((c) => [c.name, c.local, c.writable]), [[near, true, true], ['far', false, false]]);
    await assert.rejects(go('connect', 'nowhere'), /no context/);
    const { resources, namespaces } = await go('connect', near);
    assert.ok(namespaces.includes('demo'));
    const of = (plural) => resources.find((r) => r.plural === plural);
    assert.ok(of('widgets'), 'custom resources are found');
    const socket = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('atelier-kube-')).map((n) => fs.statSync(path.join(os.tmpdir(), n)));
    assert.ok(socket.length && socket.every((s) => (s.mode & 0o077) === 0), 'only this user can use the connection');

    // Read-only cluster: every change is refused before it reaches the cluster, and noted.
    await go('connect', 'far');
    const options = of('configmaps');
    const uid = (await go('object', 'far', options, 'demo', 'options')).object.metadata.uid;
    const refused = [['remove', options, 'demo', 'options', uid], ['scale', of('deployments'), 'demo', 'web', 0], ['restart', of('deployments'), 'demo', 'web'], ['save', options, 'demo', 'options', 'x'],
      ['exec', 'demo', 'chatty', 'main', 80, 24], ['drain', 'x'], ['cordon', 'x', true], ['undoRollout', of('deployments'), 'demo', 'web'], ['helmUninstall', 'demo', 'x'], ['helmRollback', 'demo', 'x', 1], ['trigger', of('cronjobs'), 'demo', 'nightly'], ['suspend', of('cronjobs'), 'demo', 'nightly', true]];
    for (const [op, ...args] of refused) await assert.rejects(go(op, 'far', ...args), /read-only/, op);
    assert.strictEqual(audit.filter((e) => e.result === 'failed' && e.repository === 'cluster:far').length, refused.length);
    state.locked = ['kubernetes.writableContexts'];
    await assert.rejects(go('unlock', 'far', true), /organisation/);
    await assert.rejects(go('restart', near, of('deployments'), 'demo', 'web'), /read-only/, 'a locked list also covers local clusters');
    state.locked = [];
    await go('unlock', 'far', true);
    await go('scale', 'far', of('deployments'), 'demo', 'web', 2);
    await go('unlock', 'far', false);
    await assert.rejects(go('restart', 'far', of('deployments'), 'demo', 'web'), /read-only/);

    // Live list.
    const list = await go('watch', near, of('configmaps'), 'demo', {});
    assert.ok(list.columns.some((c) => c.name === 'Age') && list.rows.some((r) => r.name === 'options'));
    execFileSync('kubectl', ['--context', near, '-n', 'demo', 'create', 'configmap', 'fresh']);
    const rows = () => heard.filter((m) => m[0] === 'kube:rows' && m[1] === list.id).flatMap((m) => m[2]);
    await until('new row', () => rows().some((r) => r.name === 'fresh' && !r.gone));
    const fresh = (await go('object', near, options, 'demo', 'fresh')).object;
    await assert.rejects(go('remove', near, options, 'demo', 'fresh', '00000000-0000-0000-0000-000000000000'), /precondition|uid/i);
    await go('remove', near, options, 'demo', 'fresh', fresh.metadata.uid);
    await until('gone row', () => rows().some((r) => r.name === 'fresh' && r.gone));
    await go('stop', list.id);

    // Editing: a preview changes nothing, and an old copy cannot overwrite a newer one.
    const { yaml } = await go('object', near, options, 'demo', 'options');
    const edited = yaml.replace(/colour: \w+/, `colour: c${Date.now()}`);
    const preview = await go('preview', near, options, 'demo', 'options', edited);
    assert.notStrictEqual(preview.before, preview.after);
    assert.strictEqual((await go('object', near, options, 'demo', 'options')).yaml, yaml);
    await go('save', near, options, 'demo', 'options', edited);
    await assert.rejects(go('save', near, options, 'demo', 'options', edited.replace(/colour: \w+/, 'colour: old')), /changed in the meantime/);
    await assert.rejects(go('save', near, options, 'demo', 'options', edited.replace('name: options', 'name: other')), /cannot be changed here/);

    // Secrets.
    const hidden = await go('object', near, of('secrets'), 'demo', 'login');
    assert.ok(!hidden.yaml.includes('Y29ycmVjd') && hidden.yaml.includes(MASK));
    await assert.rejects(go('save', near, of('secrets'), 'demo', 'login', hidden.yaml), /Show the secret/);
    assert.ok((await go('object', near, of('secrets'), 'demo', 'login', true)).yaml.includes('Y29ycmVjd'));
    assert.ok(audit.some((e) => e.operation === 'kube:reveal-secret'));

    // Logs, problems, port forwarding, shell.
    const phase = (await go('podsOf', near, 'demo', 'app=chatty'))[0]?.phase;
    if (phase === 'Running') {
      const log = await go('logs', near, 'demo', [{ name: 'chatty', container: 'main' }], { tail: 5 });
      await until('log lines', () => heard.filter((m) => m[0] === 'kube:logs' && m[1] === log).flatMap((m) => m[2]).length > 6);
      await go('stop', log);
      await until('problem', async () => (await go('overview', near, 'demo')).problems.some((p) => p.name === 'broken' && /CrashLoop|Error/.test(p.why)));
      assert.match(await kube.evidence(near, 'demo', 'broken'), /cannot open config/);
      await until('web', async () => (await go('podsOf', near, 'demo', 'app=web')).filter((p) => p.phase === 'Running').length >= 2);
      const f = await go('forward', near, 'demo', 'service', 'web', 80);
      assert.match(await (await fetch(`http://127.0.0.1:${f.local}`)).text(), /nginx/i);
      await go('unforward', f.id);
      await until('closed', async () => !(await go('forwards')).length);
    } else console.log('NOT TESTED: logs and port forwarding, because pods are not running');
    const shell = await go('exec', near, 'demo', 'chatty', 'main', 80, 24);
    assert.deepStrictEqual(shell.args.slice(0, 5), ['exec', '-it', `--context=${near}`, '--namespace=demo', 'chatty']);

    await go('trigger', near, of('cronjobs'), 'demo', 'nightly');
    assert.ok((await go('table', near, of('jobs'), 'demo')).rows.some((r) => r.name.startsWith('nightly-manual-')));

    // Helm, with a chart that only makes a secret.
    const chart = path.join(dir, 'chart');
    fs.mkdirSync(path.join(chart, 'templates'), { recursive: true });
    fs.writeFileSync(path.join(chart, 'Chart.yaml'), 'apiVersion: v2\nname: tiny\nversion: 0.1.0\n');
    fs.writeFileSync(path.join(chart, 'templates', 's.yaml'), 'apiVersion: v1\nkind: Secret\nmetadata: { name: tiny }\nstringData: { word: "{{ .Values.word }}" }\n');
    const helm = (...a) => execFileSync('helm', ['--kube-context', near, '-n', 'demo', ...a]).toString();
    for (const word of ['firstword', 'secondword']) helm('upgrade', '--install', 'tiny', chart, '--set', `word=${word}`);
    assert.deepStrictEqual((await go('helmList', near, '')).map((r) => [r.name, r.status, Number(r.revision)]), [['tiny', 'deployed', 2]]);
    assert.ok(!(await go('helmGet', near, 'demo', 'tiny', 'manifest')).includes('secondword'), 'secrets in a manifest are hidden');
    await assert.rejects(go('helmUninstall', 'far', 'demo', 'tiny'), /read-only/);
    await go('helmRollback', near, 'demo', 'tiny', 1);
    assert.strictEqual((await go('helmHistory', near, 'demo', 'tiny')).length, 3);
    assert.match(await go('helmGet', near, 'demo', 'tiny', 'values'), /firstword/);
    await go('helmUninstall', near, 'demo', 'tiny');
    assert.deepStrictEqual(await go('helmList', near, 'demo'), []);
    for (const op of ['change', 'constructor', 'link']) await assert.rejects(go(op), /Unknown cluster operation/);
    values['kubernetes.enabled'] = false;
    await assert.rejects(go('contexts'), /turned off/);
  } finally {
    kube.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
