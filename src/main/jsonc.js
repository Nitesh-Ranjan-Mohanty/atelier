'use strict';
// JSON with comments and trailing commas, which is what VS Code's own files (settings, snippets, tasks,
// launch configurations, themes) are written in. The text is made plain JSON and handed to JSON.parse.

/** The text with comments removed and trailing commas dropped; strings are left exactly as they are. */
function strip(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  // A comma followed only by whitespace and a closing bracket. Strings were copied whole above, but a
  // second pass would see their contents, so this walks the result with the same care.
  let result = '';
  for (let k = 0; k < out.length; k++) {
    const ch = out[k];
    if (ch === '"') {
      let j = k + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === '\\' ? 2 : 1;
      result += out.slice(k, j + 1);
      k = j;
    } else if (ch === ',') {
      let j = k + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] !== '}' && out[j] !== ']') result += ch;
    } else result += ch;
  }
  return result;
}

/** Parses JSON with comments; a byte order mark and an empty file are allowed (an empty file is {}). */
function parse(text, fallback = {}) {
  const plain = strip(String(text).replace(/^\ufeff/, '')).trim();
  return plain ? JSON.parse(plain) : fallback;
}

module.exports = { strip, parse };
