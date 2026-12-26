'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash,randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const base = root => path.join(os.homedir(),'.atelier','checks',createHash('sha256').update(fs.realpathSync.native(root)).digest('hex'));
const valid = id => typeof id === 'string' && /^[a-f0-9]{40}$/.test(id);

async function revision(cwd) {
  const git = async (...args) => (await exec('git',args,{cwd,windowsHide:true,timeout:12000})).stdout.trim();
  const id = await git('rev-parse','HEAD');
  if (!valid(id) || await git('status','--porcelain','--untracked-files=normal')) throw Error('Review requires a clean Git checkout');
  return id;
}

function reports(root) {
  const dir = base(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f=>f.endsWith('.json') && valid(f.slice(0,-5))).map(f=>JSON.parse(fs.readFileSync(path.join(dir,f),'utf8')));
}

async function summary(root, id) {
  if (!/^[a-f0-9]{7,40}$/.test(id)) return null;
  const matches = reports(root).filter(r=>r.id.startsWith(id));
  if (matches.length !== 1) return null;
  const r = matches[0];
  let current = false;
  try { current = await revision(r.cwd) === r.id; } catch {}
  return (current ? 'Verified checkout' : 'Historical result only (checkout changed or unavailable)') +
    ' ' + r.id.slice(0,12) + ' · ' + r.at + '\n' + r.result + '\nAutomated checks only. Human review and merge decisions remain separate.';
}

async function run(root, cwd, page, expected) {
  cwd = fs.realpathSync.native(cwd);
  if (!/^[a-z0-9-]+$/.test(page)) throw Error('Invalid page name');
  const id = await revision(cwd);
  if (expected && expected !== id) throw Error('Checkout changed. Register the new revision first.');
  const result = [];
  const dir = base(root);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  for (const task of ['test','build','browser']) {
    try {
      if (task === 'browser') {
        const check = require('./agentbrowser');
        result.push(await check(cwd,page));
      } else {
        const opts = {cwd,timeout:240000,windowsHide:true,maxBuffer:4*1024*1024,env:{...process.env,NO_COLOR:'1',CI:'true'}};
        const {stdout} = process.platform === 'win32'
          ? await exec(path.join(process.env.SystemRoot,'System32','cmd.exe'),['/d','/c','npm.cmd run '+task],opts)
          : await exec('npm',['run',task],opts);
        const n = stdout.match(/Tests\s+(\d+) passed/);
        result.push(task === 'test' && n ? n[1]+' tests passed' : task+' passed');
      }
    } catch (err) {
      result.push(task+' failed'+(err.killed?' (timeout)':''));
      console.error(String(err.message).slice(0,500));
      if (task==='build') break;
    }
  }
  if (await revision(cwd)!==id) throw Error('Checkout changed during checks');
  const report={id,cwd,page,at:new Date().toISOString(),result:result.join(' · ')};
  const tmp=path.join(dir,randomUUID()+'.tmp');
  fs.writeFileSync(tmp,JSON.stringify(report),{mode:0o600});
  fs.renameSync(tmp,path.join(dir,id+'.json'));
  return report;
}

async function lookup(root,text) {
  if (!/\b(recheck|review|verify|checks?)\b/i.test(text)) return null;
  const id = text.match(/\b[a-f0-9]{7,40}\b/i)?.[0];
  return id ? summary(root,id.toLowerCase()) : null;
}
module.exports={reports,run,summary,lookup,revision};
