'use strict';
// Reading and writing text in the encodings people still meet: UTF-8 (with or without a byte order
// mark), UTF-16 and the single-byte code pages. A file is read as what it looks like, and written back
// the same way unless the person picks another. Multi-byte East Asian encodings can be read by the
// platform but not written back byte for byte without conversion tables, so they are not offered.

/** id -> [name shown, label the platform's decoder knows, or null for the ones done by hand] */
const ENCODINGS = {
  utf8: ['UTF-8', null],
  utf8bom: ['UTF-8 with BOM', null],
  utf16le: ['UTF-16 LE', null],
  utf16be: ['UTF-16 BE', null],
  iso88591: ['Western (ISO 8859-1)', null],
  windows1252: ['Western (Windows 1252)', 'windows-1252'],
  iso885915: ['Western (ISO 8859-15)', 'iso-8859-15'],
  windows1250: ['Central European (Windows 1250)', 'windows-1250'],
  iso88592: ['Central European (ISO 8859-2)', 'iso-8859-2'],
  windows1251: ['Cyrillic (Windows 1251)', 'windows-1251'],
  iso88595: ['Cyrillic (ISO 8859-5)', 'iso-8859-5'],
  koi8r: ['Cyrillic (KOI8-R)', 'koi8-r'],
  koi8u: ['Cyrillic (KOI8-U)', 'koi8-u'],
  cp866: ['Cyrillic (CP 866)', 'ibm866'],
  windows1253: ['Greek (Windows 1253)', 'windows-1253'],
  iso88597: ['Greek (ISO 8859-7)', 'iso-8859-7'],
  windows1254: ['Turkish (Windows 1254)', 'windows-1254'],
  windows1255: ['Hebrew (Windows 1255)', 'windows-1255'],
  windows1256: ['Arabic (Windows 1256)', 'windows-1256'],
  windows1257: ['Baltic (Windows 1257)', 'windows-1257'],
  windows1258: ['Vietnamese (Windows 1258)', 'windows-1258'],
  macintosh: ['Western (Mac Roman)', 'macintosh'],
};

const list = () => Object.entries(ENCODINGS).map(([id, [label]]) => ({ id, label }));
const labelOf = (id) => ENCODINGS[id]?.[0] ?? ENCODINGS.utf8[0];
const known = (id) => Object.hasOwn(ENCODINGS, id);

const tables = new Map(); // id -> { chars: string of 256, back: Map char -> byte }

function table(id) {
  if (!tables.has(id)) {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const chars = new TextDecoder(ENCODINGS[id][1]).decode(bytes);
    const back = new Map();
    // The first byte for a character wins; the replacement character means "unassigned".
    [...chars].forEach((c, i) => { if (c !== '\ufffd' && !back.has(c)) back.set(c, i); });
    tables.set(id, { chars: [...chars], back });
  }
  return tables.get(id);
}

/** Bytes that are text in UTF-8, or null. */
function utf8(buf) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    return null;
  }
}

/**
 * Which encoding a file is in: a byte order mark says so; bytes that are valid UTF-8 are UTF-8;
 * anything else is the fallback (a legacy code page).
 * @param {Buffer} buf
 * @param {string} [fallback] what to take for text that is not UTF-8
 * @returns {string} an id
 */
function detect(buf, fallback = 'windows1252') {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf8bom';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf16be';
  // UTF-16 without a mark: ASCII text has a zero in every other byte.
  if (buf.length >= 4 && buf.length % 2 === 0) {
    let even = 0;
    let odd = 0;
    const n = Math.min(buf.length, 512);
    for (let i = 0; i < n; i += 2) { if (buf[i] === 0) even++; if (buf[i + 1] === 0) odd++; }
    if (odd > n / 4 && even === 0) return 'utf16le';
    if (even > n / 4 && odd === 0) return 'utf16be';
  }
  if (utf8(buf) !== null) return 'utf8';
  return known(fallback) && !fallback.startsWith('utf') ? fallback : 'windows1252';
}

/** Whether the bytes are binary (not text in any of the encodings above), judged by control characters. */
function looksBinary(buf, id) {
  if (id.startsWith('utf16')) return false;
  return buf.includes(0);
}

/** The text in a buffer, without any byte order mark. */
function decode(buf, id) {
  if (id === 'utf8') return utf8(buf) ?? buf.toString('utf8');
  if (id === 'utf8bom') return (utf8(buf) ?? buf.toString('utf8')).replace(/^\ufeff/, '');
  if (id === 'utf16le') return buf.toString('utf16le').replace(/^\ufeff/, '');
  if (id === 'utf16be') return Buffer.from(buf).swap16().toString('utf16le').replace(/^\ufeff/, '');
  if (id === 'iso88591') return buf.toString('latin1');
  if (!known(id)) throw new Error(`Unknown encoding ${id}`);
  const { chars } = table(id);
  let out = '';
  for (const byte of buf) out += chars[byte];
  return out;
}

/**
 * The bytes for a text. A character the encoding cannot hold is an error naming it, so a save never
 * silently writes a question mark.
 * @param {string} text
 * @param {string} id
 */
function encode(text, id) {
  if (id === 'utf8') return Buffer.from(text, 'utf8');
  if (id === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  if (id === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (id === 'utf16be') return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  if (!known(id)) throw new Error(`Unknown encoding ${id}`);
  const out = Buffer.alloc([...text].length);
  let i = 0;
  if (id === 'iso88591') {
    for (const c of text) {
      const code = c.codePointAt(0);
      if (code > 255) throw new Error(`"${c}" cannot be saved in ${labelOf(id)}; save as UTF-8 instead`);
      out[i++] = code;
    }
    return out;
  }
  const { back } = table(id);
  for (const c of text) {
    const byte = back.get(c);
    if (byte === undefined) throw new Error(`"${c}" cannot be saved in ${labelOf(id)}; save as UTF-8 instead`);
    out[i++] = byte;
  }
  return out;
}

module.exports = { ENCODINGS, list, labelOf, known, detect, decode, encode, looksBinary };
