'use strict';
// Runs one SQLite action in a process of its own and sends back the answer. A process, not a
// thread, because SQLite here is synchronous: only killing a process stops a query that will not end,
// and a transaction left open by it is undone when the file is next opened.
const { open, actions } = require('./sqlite-actions');

process.once('message', (/** @type {any} */ message) => {
  const { file, action, args, write } = message;
  let db;
  let reply;
  try {
    if (!Object.hasOwn(actions, action)) throw new Error('Unknown database operation');
    db = open(file, write);
    reply = { ok: /** @type {Record<string, Function>} */ (actions)[action](db, ...args) };
  } catch (err) {
    reply = { error: { message: err.message, code: err.code ?? err.errcode } };
  }
  try { db?.close(); } catch { /* already closed */ }
  process.send?.(reply, () => process.exit(0));
});
