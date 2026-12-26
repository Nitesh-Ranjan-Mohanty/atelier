'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {mail} = require('../src/main/agentmail');
const {startWake} = require('../src/main/agentwake');

test('wakes recipients once, preserves Cursor queue across restarts, and never wakes on automatic replies',async t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'atelier-wake-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const roster = [{id:'one',kind:'codex'},{id:'two',kind:'claude'},{id:'three',kind:'cursor'}];
  const db = (op,input={})=>mail(dir,roster,op,input,dir);
  const send = to=>db('send',{from:'one',to,body:'Ping'});
  send('two');
  db('configure',{enabled:true});
  assert.equal(db('claim'),undefined);
  send('@all');
  let auth = false;
  const opts = {root:()=>dir,allowed:()=>true,agents:{readRoster:async()=>({agents:roster})},home:dir,
    run:async a=>{if(a.kind==='cursor'&&!auth) throw Error('Sign-in required'); return 'Hello';}};
  let worker = startWake(opts);
  const step = async()=>{await worker.tick();await new Promise(r=>setImmediate(r));};
  await step(); await step(); await step();
  assert.equal(db('status').waiting,1);
  assert.equal(db('read',{agent:'one'}).messages.length,1);
  worker.stop();
  auth=true;
  worker=startWake(opts);
  db('retry');
  await step(); await step();
  assert.equal(db('read',{agent:'one'}).messages.length,2);
  assert.equal(db('claim'),undefined);
  send('two');
  const job=db('claim');
  assert.equal(db('claim'),undefined);
  db('configure',{enabled:false});
  db('finish',{job,body:'late',runtime:'claude'});
  assert.equal(db('read',{agent:'one'}).messages.length,2);
  worker.stop();
});

test('a desktop shortcut cannot be spawned as a CLI after asynchronous discovery', async () => {
  const {respond} = require('../src/main/agentwake');
  await assert.rejects(respond({kind:'codex'}, {}, async () => 'explorer.exe shell:AppsFolder'), /CLI not installed/);
});

test('reply context includes earlier turns and broadcasts but excludes unrelated and future messages',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-context-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const roster=['one','two','three'].map(id=>({id}));
  const db=(op,input)=>mail(dir,roster,op,input,dir);
  const send=(from,to,body)=>db('send',{from,to,body}).id;
  send('one','two','question');
  send('two','one','answer');
  send('three','two','unrelated');
  send('three','@all','announcement');
  const before=send('one','two','current');
  send('one','two','future');
  const context=db('context',{agent:'two',peer:'one',before});
  assert.deepEqual(context.history.map(m=>m.body),['question','answer','announcement']);
  assert.deepEqual(context.assignments,[]);
});

test('the responder receives send times so it can tell a fresh project report from an old one',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-fresh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const roster=[{id:'researcher',kind:'claude'}];
  const db=(op,input={})=>mail(dir,roster,op,input,dir);
  db('configure',{enabled:true});
  db('activity',{agent:'researcher',body:'Read-only project check passed'});
  db('send',{from:'@you',to:'researcher',body:'can you access now?'});
  let seen;
  const worker=startWake({root:()=>dir,allowed:()=>true,agents:{readRoster:async()=>({agents:roster})},home:dir,
    run:async(_agent,job)=>{seen=job;return 'Yes';}});
  t.after(()=>worker.stop());
  await worker.tick();
  await new Promise(r=>setImmediate(r));
  assert.equal(seen.context.history.at(-1).body,'Read-only project check passed');
  assert.equal(seen.context.history.at(-1).age,'less than a minute ago');
  const {age}=require('../src/main/agentwake');
  assert.equal(age('2026-12-26T10:00:00Z','2026-12-26T10:01:00Z'),'1 minute ago');
  assert.equal(age('2026-12-26T07:00:00Z','2026-12-26T10:00:00Z'),'3 hours ago');
  assert.equal(age('2026-12-23T10:00:00Z','2026-12-26T10:00:00Z'),'3 days ago');
});

test('sources are valid UTF-8 so labels do not show replacement characters',()=>{
  const src=path.join(__dirname,'../src');
  for(const f of fs.readdirSync(src,{recursive:true})){
    if(!/\.(js|mjs|css|html)$/.test(f))continue;
    const bytes=fs.readFileSync(path.join(src,f));
    assert.doesNotThrow(()=>new TextDecoder('utf-8',{fatal:true}).decode(bytes),f);
  }
});
