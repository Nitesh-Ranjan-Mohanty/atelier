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
