'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAgents, parseRoster, serializeRoster, cleanUrl, startCommand, find } = require('../src/main/agents');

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

test('project removal holds queued replies and restores persona, provider, messages and ticket ownership',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'acf-team-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const api=createAgents({root:()=>root,trusted:()=>true,enabled:()=>true,mailHome:root});
  const {mail}=require('../src/main/agentmail');
  await api.run('save',{agents:[{id:'dev',name:'Builder',persona:'engineer',kind:'cursor'}]});
  const goal=await api.run('factory',{action:'goal',title:'Test',detail:'Target'});
  const plan=await api.run('factory',{action:'plan',id:goal.id,version:goal.version,note:'Plan'});
  await api.run('factory',{action:'ticket',id:plan.id,version:plan.version,owner:'dev',title:'Task',detail:'Criteria'});
  await api.run('wake',true);
  await api.run('send','dev','Hello');
  await api.run('remove','dev');
  const hidden=await api.readRoster();
  assert.equal(hidden.agents.length,0);
  assert.equal(hidden.removed[0].id,'dev');
  assert.equal(mail(root,[],'claim',{},root),undefined);
  assert.equal((await api.run('read',0)).wake.jobs.length,0);
  await assert.rejects(api.run('send','dev','Again'),/roster/);
  await assert.rejects(api.run('start','dev'),/roster/);
  await assert.rejects(api.run('addPersona','engineer'),/available/);
  await api.run('addPersona','manager');
  await api.run('restore','dev');
  const restored=await api.readRoster();
  assert.deepEqual(restored.agents.map(a=>[a.id,a.persona,a.kind]).slice(0,1),[['dev','engineer','cursor']]);
  assert.equal((await api.run('factory',{action:'board'})).items[0].owner,'dev');
  assert.equal(mail(root,restored.agents,'claim',{},root).body,'Hello');
  await assert.rejects(api.run('restore','dev'),/active/);
  const locked=createAgents({root:()=>root,trusted:()=>false,enabled:()=>true});
  await assert.rejects(locked.run('remove','dev'),/trusted/);
});

test('Windows finds the Cursor CLI in Local AppData when PATH does not include it', () => {
  if (process.platform !== 'win32') return;
  const root = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'cursor-agent');
  if (!fs.existsSync(path.join(root, 'agent.cmd')) || !fs.existsSync(path.join(root, 'cursor-agent.cmd'))) return;
  const previous = process.env.PATH;
  process.env.PATH = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  try {
    const agent = find('agent');
    const cursor = find('cursor-agent');
    assert.ok(agent && agent.toLowerCase().startsWith(root.toLowerCase()), agent);
    assert.ok(cursor && fs.existsSync(cursor), cursor);
    assert.ok(fs.existsSync(path.join(path.dirname(cursor), 'node.exe')), 'cursor-agent resolves next to its runtime');
  } finally {
    process.env.PATH = previous;
  }
});
