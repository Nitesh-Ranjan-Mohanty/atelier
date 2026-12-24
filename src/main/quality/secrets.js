'use strict';
// Credentials written into files: known token formats anywhere, and "name = long random value"
// where the name says it is a secret. Messages never repeat the value.

/** @type {[RegExp, string][]} */
const FORMATS = [
  [/AKIA[0-9A-Z]{16}/, 'an AWS access key'],
  [/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----/, 'a private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\b(?:sk|rk)_live_[0-9A-Za-z]{16,}/, 'a Stripe key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a JSON Web Token'],
  [/\b(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\+srv)?|amqps?):\/\/[^\s:/@'"`]+:[^\s@'"`/]{4,}@[^\s'"`]+/, 'a password inside a URL'],
];

const KEYWORD = /(pass(?:word|wd|phrase)?|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential)/i;
// Words after the keyword that make it something other than a secret ("passwordLabel").
const NOT_A_VALUE = /^(?:s)?(?:[_-]?(?:name|ref|label|type|field|path|file|url|uri|header|prompt|policy|manager|store|provider|version|length|expiry|expires|ttl|timeout|regex|pattern|endpoint|placeholder|hint|text|title|message|error|msg|mode|kind|flag|enabled|required|class|selector|env|var|variable|id|key-?name|minlength|maxlength|rules?))+$/i;
const ASSIGN = /(["'`]?)([A-Za-z_][\w.-]*)\1\s*(?::=|=>|[:=])\s*(["'`])([^"'`\s]{8,})\3/g;
const PLACEHOLDER = /(?:example|changeme|change_me|placeholder|your[_-]|dummy|sample|fake|redacted|todo|xxxx|\*\*\*|<[^>]+>|\$\{|\{\{|%[sd]|process\.env|os\.getenv|secrets?\.|vault:)/i;

function entropy(text) {
  const counts = new Map();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) bits -= (n / text.length) * Math.log2(n / text.length);
  return bits;
}

// postgres://postgres:postgres@localhost: a development default, not a leaked secret.
function defaultLogin(url) {
  const m = /^[a-z0-9+.-]+:\/\/([^:@/]+):([^@/]+)@([^/:?#]+)/i.exec(url);
  if (!m) return false;
  const [, user, pass, host] = m;
  return user.toLowerCase() === pass.toLowerCase() || /^(?:password|passwd|admin|root|secret|changeme|test|dev|guest|pass|1234\d*)$/i.test(pass)
    || /^(?:localhost|127\.|0\.0\.0\.0|host\.docker\.internal|.*\.(?:local|test|localhost|example))/i.test(host);
}

function looksSecret(value) {
  if (PLACEHOLDER.test(value) || /^[A-Z][A-Z0-9_]{5,}$/.test(value)) return false; // an environment variable's name
  if (/^[a-z][a-z0-9]*(?:[._:/-][a-z0-9]+)+$/.test(value) && !/\d/.test(value)) return false; // a key, path or slug
  if (/^(?:\/|\.{1,2}\/|https?:\/\/[^@]*$)/.test(value)) return false;
  const bits = entropy(value);
  const mixed = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(value)).length;
  return bits >= 3 && (mixed >= 2 || bits >= 3.6);
}

// text -> issues. Comments are scanned too, because pasted keys in comments are still leaked.
function scanSecrets(text) {
  const issues = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.length > 2000) return;
    for (const [pattern, what] of FORMATS) {
      const m = pattern.exec(line);
      if (m && !PLACEHOLDER.test(m[0]) && !(what.includes('URL') && defaultLogin(m[0]))) issues.push({ rule: 'hardcoded-secret', line: i + 1, col: m.index, endCol: m.index + m[0].length, message: `This looks like ${what}. Remove it and rotate it.` });
    }
    if (issues.at(-1)?.line === i + 1) return;
    ASSIGN.lastIndex = 0;
    for (let m; (m = ASSIGN.exec(line));) {
      const [, , name, , value] = m;
      const k = KEYWORD.exec(name);
      if (!k) continue;
      const after = name.slice(k.index + k[0].length);
      // "tokenizer", "passwordField": the keyword starts a longer word.
      if (/^[a-z]{2,}/.test(after) && !/^s\b/.test(after) && !NOT_A_VALUE.test(after)) continue;
      if (after && NOT_A_VALUE.test(after)) continue;
      if (!looksSecret(value)) continue;
      const col = m.index + m[0].indexOf(value);
      issues.push({ rule: 'hardcoded-secret', line: i + 1, col, endCol: col + value.length, message: `A credential is written into "${name}". Move it out of the code and rotate it.` });
      break;
    }
  });
  return issues;
}

// IP addresses written into strings. Loopback, "any" and netmasks are fine.
const IP = /["'`](?:[a-z][a-z0-9+.-]*:\/\/)?((?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#][^"'`]*)?["'`]/g;
function scanAddresses(text) {
  const issues = [];
  text.split('\n').forEach((line, i) => {
    if (line.length > 2000) return;
    IP.lastIndex = 0;
    for (let m; (m = IP.exec(line));) {
      const octets = m[1].split('.').map(Number);
      if (octets.some((o) => o > 255) || octets[0] === 127 || octets[0] === 0 || octets[0] === 255 || (octets[0] === 169 && octets[1] === 254)) continue;
      issues.push({ rule: 'hardcoded-ip', line: i + 1, col: m.index + 1, endCol: m.index + m[0].length - 1, message: `The address ${m[1]} is written in the code. Put it in configuration.` });
    }
  });
  return issues;
}

module.exports = { scanSecrets, scanAddresses, looksSecret };
