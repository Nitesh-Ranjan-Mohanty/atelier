'use strict';
// SQL, read statement by statement. Comments and string contents are blanked before any pattern
// is tried, so a keyword inside a string or a comment never counts. PostgreSQL-flavoured, but the
// rules are the ones that hold in any dialect.
const { hash } = require('./js');

const hit = (rule, line, col, endCol, message) => ({ rule, line, col, endCol, message });
const PLACEHOLDER = /(?:example|changeme|change_me|placeholder|your[_-]|dummy|sample|fake|redacted|todo|xxxx|\*\*\*|<[^>]+>|\$\{|:\w+|\?)/i;

// Same length as the text, so offsets map back: comments and string contents become spaces.
function blank(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '-' && next === '-') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++; }
      i--;
    } else if (c === '/' && next === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { out += text[i] === '\n' ? '\n' : ' '; i++; }
      out += '  ';
      i++;
    } else if (c === "'") {
      out += c;
      for (i++; i < text.length; i++) {
        if (text[i] === "'" && text[i + 1] === "'") { out += '  '; i++; continue; }
        if (text[i] === "'") break;
        out += text[i] === '\n' ? '\n' : ' ';
      }
      out += "'";
    } else out += c;
  }
  return out;
}

function analyzeSql(text) {
  const bare = blank(text);
  const lines = text.split('\n');
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineAt = (offset) => { let lo = 0; let hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; } return lo + 1; };
  const colAt = (offset) => offset - starts[lineAt(offset) - 1];
  const issues = [];
  const flag = (rule, offset, length, message) => issues.push(hit(rule, lineAt(offset), colAt(offset), colAt(offset) + length, message));

  // Comments: open TODOs.
  for (const m of text.matchAll(/(?:--|\/\*)[^\n]*?\b(TODO|FIXME|XXX|HACK)\b[^\n]*/g)) {
    if (bare.slice(m.index, m.index + 2).trim() === '' ) flag('todo', m.index, m[0].length, `${m[1]}: ${m[0].replace(/^(?:--|\/\*)\s*/, '').slice(0, 80)}`);
  }

  // Statements end at ; outside strings and comments.
  let from = 0;
  const statements = [];
  for (let i = 0; i <= bare.length; i++) {
    if (i === bare.length || bare[i] === ';') {
      if (bare.slice(from, i).trim()) statements.push([from, i]);
      from = i + 1;
    }
  }
  for (const [a, b] of statements) {
    const s = bare.slice(a, b);
    const original = text.slice(a, b);
    const at = (m) => a + m.index + (m[0].length - m[0].trimStart().length);
    for (const m of s.matchAll(/\bSELECT\s+(?:DISTINCT\s+)?(?:[\w."]+\.)?\*/gi)) {
      if (!/\bEXISTS\s*\(\s*$/i.test(s.slice(0, m.index))) flag('sql-select-star', a + m.index, m[0].length, 'Name the columns instead of SELECT *: it breaks when a column is added or reordered and reads more than is needed.');
    }
    for (const m of s.matchAll(/\bDELETE\s+FROM\s+[\w."]+|\bUPDATE\s+[\w."]+(?:\s+(?:AS\s+)?\w+)?\s+SET\b/gi)) {
      const rest = s.slice(m.index);
      if (!/\bWHERE\b/i.test(rest) && !/\bCURRENT\s+OF\b/i.test(rest)) flag('sql-no-where', a + m.index, m[0].length, `${m[0].split(/\s/)[0].toUpperCase()} has no WHERE, so it changes every row.`);
    }
    const destructive = /\bTRUNCATE\b|\bDROP\s+(?:DATABASE|SCHEMA)\b|\bDROP\s+[^;]*\bCASCADE\b/i.exec(s);
    if (destructive) flag('sql-destructive', at(destructive), destructive[0].length, `${destructive[0].trim().split(/\s+/).slice(0, 2).join(' ').toUpperCase()} destroys data or what depends on it. Make sure it cannot run against the wrong database.`);
    const grant = /\bGRANT\s+ALL\b|\bGRANT\b[^;]*\bTO\s+PUBLIC\b/i.exec(s);
    if (grant) flag('sql-grant-all', at(grant), grant[0].length, 'This grants far more than needed (ALL, or to every user). Give each role only the rights it uses.');
    for (const m of original.matchAll(/\b(?:(?:CREATE|ALTER)\s+(?:USER|ROLE)\b[^;']*?\bPASSWORD|IDENTIFIED\s+BY)\s+'([^']{4,})'/gi)) {
      if (!PLACEHOLDER.test(m[1])) flag('hardcoded-secret', a + m.index, m[0].length, 'A password is written into this statement. Set it from a secret outside the code and rotate it.');
    }
    if (/^\s*(?:WITH\b[\s\S]*?\bSELECT\b|SELECT\b)/i.test(s)) {
      const j = /\bFROM\s+[\w."]+(?:\s+(?:AS\s+)?(?!(?:WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|CROSS|FULL|ON|GROUP|ORDER|LIMIT|UNION|HAVING|LATERAL)\b)\w+)?\s*,\s*(?!LATERAL\b|UNNEST\b)[\w."]+/i.exec(s);
      if (j) flag('sql-implicit-join', a + j.index, j[0].length, 'Tables are joined with a comma. Use JOIN ... ON, which keeps the join condition apart from the filter.');
    }
    for (const m of original.matchAll(/\bI?LIKE\s+'%/gi)) flag('sql-leading-wildcard', a + m.index, m[0].length, "A pattern that starts with % cannot use an index, so the whole table is read.");
    for (const m of s.matchAll(/\b(?:ORDER|GROUP)\s+BY\s+\d+\b/gi)) flag('sql-positional-order', a + m.index, m[0].length, 'Ordering or grouping by column number breaks silently when the select list changes. Use the column name.');
    for (const m of s.matchAll(/\bINSERT\s+INTO\s+[\w."]+\s+(?:VALUES|SELECT)\b/gi)) flag('sql-insert-no-columns', a + m.index, m[0].length, 'INSERT without a column list depends on the table\'s column order, and breaks when a column is added.');
    for (const m of s.matchAll(/\bNOT\s+IN\s*\(\s*SELECT\b/gi)) flag('sql-not-in-subquery', a + m.index, m[0].length, 'NOT IN returns nothing if the subquery yields a NULL. Use NOT EXISTS.');
    for (const m of s.matchAll(/\b(?:WHERE|AND|OR|ON|HAVING)\b[^;]*?(?:[^<>=!]=|<>|!=)\s*NULL\b/gi)) flag('sql-null-compare', a + m.index, m[0].length, '= NULL and <> NULL are never true. Use IS NULL or IS NOT NULL.');
  }

  const strings = new Map();
  for (const m of text.matchAll(/'((?:[^']|'')+)'/g)) {
    if (bare[m.index] === "'" && m[1].length >= 10 && !/\s{2,}|\n/.test(m[1])) strings.set(m[1], [...(strings.get(m[1]) ?? []), m.index]);
  }
  for (const [value, offsets] of strings) {
    if (offsets.length >= 5) flag('duplicate-string', offsets[0], value.length + 2, `The text '${value.slice(0, 30)}${value.length > 30 ? '…' : ''}' appears ${offsets.length} times.`);
  }

  // Tokens for duplication, and the lines that hold code.
  const l = [];
  const h = [];
  for (const m of bare.matchAll(/[A-Za-z_][\w$]*|\d+(?:\.\d+)?|'[^']*'|\S/g)) {
    l.push(lineAt(m.index));
    h.push(hash(m[0].toLowerCase()));
  }
  return { issues, tokens: { l, h }, codeLines: [...new Set(l)], lines: lines.length };
}

module.exports = { analyzeSql };
