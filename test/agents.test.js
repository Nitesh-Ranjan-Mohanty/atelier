'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgents, parseRoster, serializeRoster, cleanUrl, startCommand } = require('../src/main/agents');

test('a roster is read without secrets, and a broken file is reported rather than thrown', () => {
  const roster = parseRoster(JSON.stringify({
    title: 'Inkling',
    circus: { url: 'http://localhost:3001', web: 'http://localhost:5174', project: 'inkling', email: 'local@circus.dev', password: 'no' },
    agents: [
      { id: 'Manager', name: 'Manager', role: 'Scrum', kind: 'claude', session: 'session_abc', token: 'secret' },
      { name: 'Codex', kind: 'codex' },
      { name: 'bad id here!', kind: 'other' },
    ],
  }));
  assert.strictEqual(roster.problem, null);
  assert.strictEqual(roster.circus.project, 'inkling');
  assert.strictEqual(roster.circus.password, undefined);
  assert.deepStrictEqual(roster.agents.map((a) => a.id), ['manager', 'codex', 'bad-id-here']);
  assert.strictEqual(roster.agents[0].token, undefined);
  assert.ok(parseRoster('{').problem);
  assert.ok(parseRoster('[]').problem);
});

test('only local Circus addresses and known session hosts are kept', () => {
  assert.strictEqual(cleanUrl('http://localhost:3001', { localOnly: true }), 'http://localhost:3001');
  assert.strictEqual(cleanUrl('https://evil.example/api', { localOnly: true }), '');
  assert.strictEqual(cleanUrl('javascript:alert(1)'), '');
  const roster = parseRoster(JSON.stringify({
    circus: { url: 'https://evil.example', project: 'inkling' },
    agents: [{ name: 'Away', kind: 'claude', url: 'https://evil.example/steal' }],
  }));
  assert.strictEqual(roster.circus.url, 'http://localhost:3001');
  assert.strictEqual(roster.agents[0].url, '');

});

test('start command prefers a session when available', () => {
  assert.strictEqual(startCommand({ kind: 'claude', session: 'session_abc' }, [{ id: 'claude', found: true, command: 'claude' }]), 'claude -p --cloud session_abc');
  assert.strictEqual(startCommand({ kind: 'codex' }, [{ id: 'codex', found: false }]), null);
});

test('list reads the project roster, offline and detects installed tools, and save writes it back', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-agents-'));
  fs.mkdirSync(path.join(root, '.atelier'));
  fs.writeFileSync(path.join(root, '.atelier', 'agents.json'), serializeRoster(parseRoster(JSON.stringify({
    title: 'Inkling',
    circus: { url: 'http://localhost:3001', web: 'http://localhost:5174', project: 'inkling', email: 'local@circus.dev' },
    agents: [{ id: 'manager', name: 'Manager', kind: 'claude', circusName: 'Manager' }],
  }))));

  const agents = createAgents({root:()=>root, trusted:()=>true, enabled:()=>true, mailHome:path.join(root,'mail')});
  const listed = await agents.run('list');
  assert.strictEqual(listed.title, 'Inkling');
  assert.strictEqual(listed.snapshot, undefined);
  await agents.run('save', { title: 'Inkling', circus: listed.circus, agents: [...listed.agents, { name: 'Codex', kind: 'codex' }] });
  const again = parseRoster(fs.readFileSync(path.join(root, '.atelier', 'agents.json'), 'utf8'));
  assert.deepStrictEqual(again.agents.map((a) => a.name), ['Manager', 'Codex']);

  const { mail } = require('../src/main/agentmail');
  const call = (action,input) => mail(root,again.agents,action,input,path.join(root,'mail'));
  await agents.run('send','manager','Hi');
  call('send',{from:'manager',to:'codex',body:'Ready?'});
  call('send',{from:'codex',to:'@all',body:'Yes'});
  assert.deepStrictEqual(call('read',{agent:'manager'}).messages.map(m=>m.body),['Hi','Yes']);
  assert.deepStrictEqual(call('read',{agent:'codex'}).messages.map(m=>m.body),['Ready?']);
  assert.equal((await agents.run('read',2)).messages.length,1);
  await agents.run('wake', true);
  await agents.run('send','codex','Need a review');
  const board = (await agents.run('read',0)).wake;
  assert.equal(board.enabled, true);
  assert.ok(board.jobs.some(job => job.agent === 'codex' && job.state === 'queued'));
  await assert.rejects(agents.run('send','missing','test'),/roster/);
  await assert.rejects(agents.run('send','manager',' '),/characters/);
  const restricted = createAgents({root:()=>root,trusted:()=>false,enabled:()=>true});
  await assert.rejects(restricted.run('read'),/Trust/);
  const off = createAgents({ root: () => root, trusted: () => true, enabled: () => false });
  await assert.rejects(() => off.run('list'), /turned off/);
});
