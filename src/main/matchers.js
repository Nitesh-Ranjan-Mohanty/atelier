'use strict';
// Problem matchers: how the lines a task prints become entries in the Problems view. A matcher is one or more
// patterns (a regular expression and which group of it holds the file, line, message and so on); several patterns
// match a report that spans lines. These are the ones VS Code names ($tsc, $eslint-stylish, ...), and the checking
// of the ones a tasks.json spells out, so what reaches the page is only well-formed text it can run.

const MAX_PATTERN = 600;
const FIELDS = ['file', 'line', 'column', 'endLine', 'endColumn', 'severity', 'message', 'code', 'location'];

/**
 * @typedef {{ regexp: string, loop?: boolean } & Partial<Record<'file' | 'line' | 'column' | 'endLine' | 'endColumn' | 'severity' | 'message' | 'code' | 'location', number>>} Pattern
 * @typedef {{ owner: string, source: string, severity: string, file: { kind: 'relative' | 'absolute' | 'auto', base: string }, patterns: Pattern[] }} Matcher
 */

const BUILTIN = {
  // tsc, plain (src/a.ts(10,5): error TS2322: ...) and the way it prints in a terminal (src/a.ts:10:5 - error TS2322: ...).
  $tsc: [
    { owner: 'typescript', source: 'ts', patterns: [{ regexp: '^([^\\s].*)\\((\\d+|\\d+,\\d+|\\d+,\\d+,\\d+,\\d+)\\):\\s+(error|warning|info)\\s+(TS\\d+)\\s*:\\s*(.*)$', file: 1, location: 2, severity: 3, code: 4, message: 5 }] },
    { owner: 'typescript', source: 'ts', patterns: [{ regexp: '^([^\\s].*?):(\\d+):(\\d+) - (error|warning|info) (TS\\d+): (.*)$', file: 1, line: 2, column: 3, severity: 4, code: 5, message: 6 }] },
  ],
  '$eslint-stylish': [{ owner: 'eslint', source: 'eslint', patterns: [
    { regexp: '^((?:[a-zA-Z]:)*[./\\\\]+.*?)$', file: 1 },
    { regexp: '^\\s+(\\d+):(\\d+)\\s+(error|warning|info)\\s+(.+?)(?:\\s\\s+(.*))?$', line: 1, column: 2, severity: 3, message: 4, code: 5, loop: true },
  ] }],
  '$eslint-compact': [{ owner: 'eslint', source: 'eslint', patterns: [{ regexp: '^(.+):\\sline\\s(\\d+),\\scol\\s(\\d+),\\s(Error|Warning|Info)\\s-\\s(.+?)(?:\\s\\((.+)\\))?$', file: 1, line: 2, column: 3, severity: 4, message: 5, code: 6 }] }],
  $gcc: [{ owner: 'cpp', source: 'gcc', patterns: [{ regexp: '^(.+?):(\\d+):(\\d+):\\s+(warning|error|note|fatal error):\\s+(.*)$', file: 1, line: 2, column: 3, severity: 4, message: 5 }] }],
  $go: [{ owner: 'go', source: 'go', patterns: [{ regexp: '^\\s*(\\S+\\.go):(\\d+)(?::(\\d+))?:\\s+(.*)$', file: 1, line: 2, column: 3, message: 4 }] }],
  $rustc: [{ owner: 'rust', source: 'rustc', patterns: [
    { regexp: '^(warning|error)(?:\\[(.*?)\\])?: (.*)$', severity: 1, code: 2, message: 3 },
    { regexp: '^\\s+--> (.+?):(\\d+):(\\d+)$', file: 1, line: 2, column: 3 },
  ] }],
  // Python's own report: the frame, then the line of code, and the error comes last, so the frame is what is marked.
  $python: [{ owner: 'python', source: 'python', patterns: [{ regexp: '^\\s*File "(.+?)", line (\\d+)(?:, in (.*))?$', file: 1, line: 2, message: 3 }] }],
};

const SEVERITIES = new Set(['error', 'warning', 'info']);

/** One group number: a small whole number or nothing. */
const group = (n) => (Number.isInteger(n) && n >= 1 && n <= 30 ? n : undefined);

function pattern(raw, where, problems) {
  if (!raw || typeof raw !== 'object' || typeof raw.regexp !== 'string' || !raw.regexp || raw.regexp.length > MAX_PATTERN) {
    problems.push(`${where}: a pattern needs a "regexp" (text, up to ${MAX_PATTERN} characters)`);
    return null;
  }
  try {
    new RegExp(raw.regexp);
  } catch {
    problems.push(`${where}: "${raw.regexp.slice(0, 60)}" is not a valid regular expression`);
    return null;
  }
  const out = { regexp: raw.regexp };
  for (const f of FIELDS) if (group(raw[f]) !== undefined) out[f] = group(raw[f]);
  if (raw.loop === true) out.loop = true;
  return out;
}

/** The file location rule: 'relative' (the default, to the folder), 'absolute', or 'autoDetect', or a list ['relative', base]. */
function fileRule(raw) {
  const [kind, base] = Array.isArray(raw) ? raw : [raw];
  const k = kind === 'absolute' ? 'absolute' : kind === 'autoDetect' ? 'auto' : 'relative';
  // The folder it is relative to: nothing for the opened folder; a tasks.json variable is filled in when the task runs.
  return { kind: k, base: typeof base === 'string' && base.length <= 500 && base !== '${workspaceFolder}' ? base : '' };
}

/** A matcher written out in a task, checked. */
function sanitize(raw, where, problems) {
  if (!raw || typeof raw !== 'object') return null;
  const list = Array.isArray(raw.pattern) ? raw.pattern : raw.pattern ? [raw.pattern] : [];
  if (!list.length || list.length > 5) {
    problems.push(`${where}: a problem matcher needs a "pattern" (one, or a list of up to 5)`);
    return null;
  }
  const patterns = list.map((p) => pattern(p, where, problems));
  if (patterns.includes(null)) return null;
  if (!patterns.some((p) => p.message !== undefined) || !patterns.some((p) => p.file !== undefined)) {
    problems.push(`${where}: the patterns need a group for the file and one for the message`);
    return null;
  }
  return {
    owner: typeof raw.owner === 'string' ? raw.owner.slice(0, 40) : 'custom',
    source: typeof raw.source === 'string' ? raw.source.slice(0, 40) : (typeof raw.owner === 'string' ? raw.owner.slice(0, 40) : 'task'),
    severity: SEVERITIES.has(raw.severity) ? raw.severity : '',
    file: fileRule(raw.fileLocation),
    patterns,
  };
}

/** Fills in what a builtin leaves to the default. */
const withDefaults = (m) => ({ severity: '', file: { kind: 'relative', base: '' }, ...m });

/**
 * What a task's "problemMatcher" asks for, as matchers: a name ("$tsc"), a matcher, or a list of either.
 * @param {unknown} raw
 * @param {string} where for the messages
 * @param {string[]} problems
 * @returns {Matcher[]}
 */
function resolve(raw, where, problems) {
  if (raw === undefined || raw === null) return [];
  const out = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 5) : [raw]) {
    if (typeof item === 'string') {
      if (BUILTIN[item]) out.push(...BUILTIN[item].map(withDefaults));
      else problems.push(`${where}: the problem matcher ${item} is not known (known: ${Object.keys(BUILTIN).join(', ')})`);
    } else {
      const found = sanitize(item, where, problems);
      if (found) out.push(found);
    }
  }
  return out;
}

module.exports = { BUILTIN, resolve, sanitize };
