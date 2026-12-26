'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

// One local user, one shared conversation log per canonical project path.
// Agent IDs are routing labels. They do not grant authority or privacy.
function mail(root, agents, action, input = {}, home = path.join(os.homedir(), '.atelier', 'mail')) {
  const { DatabaseSync } = require('node:sqlite');
  const base = fs.realpathSync.native(root);
  const key = createHash('sha256').update(process.platform === 'win32' ? base.toLowerCase() : base).digest('hex');
  const ids = new Set(agents.map(a => a.id));
  ids.add('@you');
  const { from, to, body, after = 0, agent } = input;
  if (action === 'send') {
    if (!ids.has(from) || (to !== '@all' && !ids.has(to)) || from === to) throw new Error('Choose a different roster member or @all');
    if (typeof body !== 'string' || !body.trim() || body.length > 4000) throw new Error('Enter 1 to 4000 characters');
  } else if (!['journal','activity','factory','read','configure','claim','status','finish','fail','retry'].includes(action) || (agent && !ids.has(agent)) || !Number.isSafeInteger(after) || after < 0) {
    throw new Error('Invalid inbox or cursor');
  }
  if (action === 'status' && !fs.existsSync(path.join(home,key+'.sqlite'))) return {enabled:false};
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(home, key + '.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, body TEXT, sent TEXT)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS wake_config (id INTEGER PRIMARY KEY, enabled INTEGER);
      CREATE TABLE IF NOT EXISTS wake_jobs (
        key INTEGER PRIMARY KEY, message INTEGER, agent TEXT, state TEXT DEFAULT 'queued',
        started INTEGER, reply INTEGER, runtime TEXT, UNIQUE(message,agent));
      CREATE UNIQUE INDEX IF NOT EXISTS wake_reply ON wake_jobs(reply);
      CREATE INDEX IF NOT EXISTS wake_state ON wake_jobs(state,agent);
    `);
    const config = db.prepare('SELECT * FROM wake_config WHERE id=1').get();
    const enabled = !!config?.enabled;
    if (action === 'journal') {
      db.exec('CREATE TABLE IF NOT EXISTS factory_journal (id INTEGER PRIMARY KEY, enabled INTEGER)');
      if (typeof input.enabled==='boolean') db.prepare('INSERT OR REPLACE INTO factory_journal VALUES(1,?)').run(+input.enabled);
      return {enabled:!!db.prepare('SELECT enabled FROM factory_journal WHERE id=1').get()?.enabled,
        last:db.prepare('SELECT MAX(id) AS id FROM messages').get().id};
    }
    if (action === 'activity') {
      if (!agent || typeof body!=='string'||!body.trim()||body.length>4000) throw Error('Choose a sender and enter 1 to 4000 characters');
      const result=db.prepare('INSERT INTO messages(sender,recipient,body,sent) VALUES(?,?,?,?)').run(agent,'@activity',body.trim(),new Date().toISOString());
      return {id:result.lastInsertRowid};
    }
    if (action === 'factory') {
      const notify = (to,body) => {
        const row = db.prepare('INSERT INTO messages(sender,recipient,body,sent) VALUES(?,?,?,?)').run(agent,to,body,new Date().toISOString());
        if (enabled && to!=='@activity') db.prepare('INSERT INTO wake_jobs(message,agent) VALUES(?,?)').run(row.lastInsertRowid,to);
      };
      db.exec(input.input.action === 'board' ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const result = require('./factory').factory(db,agents,agent,input.input,notify);
        db.exec('COMMIT');
        return result;
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    }
    if (action === 'configure') {
      db.prepare('INSERT OR REPLACE INTO wake_config VALUES(1,?)').run(+!!input.enabled);
      if (!input.enabled) db.exec("UPDATE wake_jobs SET state='queued',started=NULL WHERE state='running'");
      return;
    }
    if (action === 'retry') {
      db.exec("UPDATE wake_jobs SET state='queued',started=NULL WHERE state IN ('failed','waiting')");
      return;
    }
    if (action === 'status') {
      const counts = db.prepare("SELECT state,count(*) AS n FROM wake_jobs WHERE state!='done' GROUP BY state").all();
      const jobs = db.prepare("SELECT key, message, agent, state FROM wake_jobs WHERE state!='done' ORDER BY key").all();
      return {enabled, jobs, ...Object.fromEntries(counts.map(c=>[c.state,c.n]))};
    }
    if (action === 'claim') {
      if (!enabled) return;
      const now = Date.now();
      db.prepare("UPDATE wake_jobs SET state='failed' WHERE state='running' AND started<?").run(now-120000);
      db.prepare("UPDATE wake_jobs SET state='queued' WHERE state='waiting' AND started<?").run(now-300000);
      const job = db.prepare(`UPDATE wake_jobs SET state='running', started=? WHERE key=(
        SELECT key FROM wake_jobs WHERE state='queued'
          AND agent NOT IN (SELECT agent FROM wake_jobs WHERE state IN ('running','waiting'))
          AND (SELECT count(*) FROM wake_jobs WHERE started>?) < 18
          ORDER BY key LIMIT 1) RETURNING *`).get(now,now-600000);
      if (!job) return;
      return {...job,...db.prepare('SELECT sender,body FROM messages WHERE id=?').get(job.message)};
    }
    if (action === 'fail' || action === 'finish') {
      const {job} = input;
      db.exec('BEGIN IMMEDIATE');
      const change = db.prepare("UPDATE wake_jobs SET state=? WHERE key=? AND started=? AND state='running'")
        .run(action === 'fail' ? (input.waiting ? 'waiting' : 'failed') : 'done',job.key,job.started);
      if (change.changes && action === 'finish') {
        // Automatic responses never enqueue another wake.
        const reply = db.prepare('INSERT INTO messages(sender,recipient,body,sent) VALUES (?,?,?,?)')
          .run(job.agent,job.sender,input.body,new Date().toISOString());
        db.prepare('UPDATE wake_jobs SET reply=?,runtime=? WHERE key=?').run(reply.lastInsertRowid,input.runtime,job.key);
      }
      db.exec('COMMIT');
      return;
    }
    if (action === 'send') {
      db.exec('BEGIN IMMEDIATE');
      const result = db.prepare('INSERT INTO messages(sender,recipient,body,sent) VALUES (?,?,?,?)').run(from,to,body.trim(),new Date().toISOString());
      if (enabled) {
        const enqueue = db.prepare('INSERT INTO wake_jobs(message,agent) VALUES (?,?)');
        for (const id of ids) if (id !== '@you' && id !== from && (id === to || to === '@all')) enqueue.run(result.lastInsertRowid,id);
      }
      db.exec('COMMIT');
      return { id: result.lastInsertRowid };
    }
    const rows = db.prepare("SELECT messages.*, wake_jobs.runtime FROM messages LEFT JOIN wake_jobs ON wake_jobs.reply=messages.id WHERE id > ? AND (? IS NULL OR recipient = ? OR (recipient = '@all' AND sender != ?)) ORDER BY id LIMIT 101")
      .all(after, agent || null, agent || null, agent || null);
    const messages = rows.slice(0,100);
    return { messages, after: messages.at(-1)?.id ?? after, more: rows.length > 100 };
  } finally { db.close(); }
}
module.exports = { mail };
