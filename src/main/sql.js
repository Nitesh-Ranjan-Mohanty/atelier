'use strict';
// Reading SQL well enough to say what a statement is, for every kind of database.

// The statement with comments and quoted text blanked, to see what kind of thing it is.
function skeleton(sql) {
  return String(sql).replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, ' ').trim().toLowerCase();
}
function classify(sql) {
  const s = skeleton(sql);
  const verb = /^\(*\s*([a-z]+)/.exec(s)?.[1] ?? '';
  const writesInside = /\b(insert|update|delete|merge)\b/.test(s);
  const reads = ['select', 'table', 'values', 'show', 'explain'].includes(verb) || (verb === 'with' && !writesInside);
  const cursor = ['select', 'table', 'values'].includes(verb) && !/\binto\b/.test(s) || (verb === 'with' && !writesInside);
  return {
    verb, reads, cursor,
    // Changes many rows at once, or removes a whole thing.
    sweeping: verb === 'drop' || verb === 'truncate' || ((verb === 'update' || verb === 'delete') && !/\bwhere\b/.test(s)),
    countable: ['insert', 'update', 'delete', 'merge'].includes(verb) || (verb === 'with' && writesInside),
    alone: /^(vacuum|create\s+database|drop\s+database|create\s+(unique\s+)?index\s+concurrently|reindex\s+.*concurrently|alter\s+system)/.test(s),
  };
}

module.exports = { skeleton, classify };
