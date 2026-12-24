'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const encoding = require('../src/main/encoding');
const project = require('../src/main/project');

test('the encoding of a file is told from a byte order mark, valid UTF-8, or the fallback', () => {
  assert.strictEqual(encoding.detect(Buffer.from('plain ascii')), 'utf8');
  assert.strictEqual(encoding.detect(Buffer.from('héllo wörld 日本語')), 'utf8');
  assert.strictEqual(encoding.detect(Buffer.from([0xef, 0xbb, 0xbf, 0x61])), 'utf8bom');
  assert.strictEqual(encoding.detect(Buffer.from([0xff, 0xfe, 0x61, 0x00])), 'utf16le');
  assert.strictEqual(encoding.detect(Buffer.from([0xfe, 0xff, 0x00, 0x61])), 'utf16be');
  assert.strictEqual(encoding.detect(Buffer.from('hi there', 'utf16le')), 'utf16le', 'UTF-16 with no mark is recognised by its zero bytes');
  const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in a legacy code page, not valid UTF-8
  assert.strictEqual(encoding.detect(latin), 'windows1252');
  assert.strictEqual(encoding.detect(latin, 'windows1251'), 'windows1251', 'the fallback is what the person set');
  assert.strictEqual(encoding.detect(latin, 'utf16le'), 'windows1252', 'a Unicode fallback makes no sense for bytes that are not Unicode');
});

test('text round-trips through every encoding that can hold it', () => {
  const samples = { utf8: 'héllo ✓ 日本', utf8bom: 'héllo ✓', utf16le: 'héllo ✓ 日本 😀', utf16be: 'héllo ✓ 😀', windows1252: 'café “quoted” €', iso88591: 'café ñ', windows1251: 'Привет', koi8r: 'Привет', windows1253: 'Γειά', iso885915: 'café €' };
  for (const [id, text] of Object.entries(samples)) {
    const bytes = encoding.encode(text, id);
    assert.strictEqual(encoding.decode(bytes, id), text, id);
  }
  assert.deepStrictEqual([...encoding.encode('é', 'windows1252')], [0xe9]);
  assert.deepStrictEqual([...encoding.encode('Я', 'windows1251')], [0xdf]);
  assert.deepStrictEqual([...encoding.encode('a', 'utf8bom')], [0xef, 0xbb, 0xbf, 0x61]);
  assert.deepStrictEqual([...encoding.encode('a', 'utf16be')], [0xfe, 0xff, 0x00, 0x61]);
});

test('a character the encoding cannot hold stops the save and is named', () => {
  assert.throws(() => encoding.encode('price: €5', 'iso88591'), /"€" cannot be saved in Western \(ISO 8859-1\)/);
  assert.throws(() => encoding.encode('日本', 'windows1252'), /"日" cannot be saved/);
  assert.throws(() => encoding.encode('x', 'nonsense'), /Unknown encoding/);
  assert.ok(encoding.list().some((e) => e.id === 'utf8' && e.label === 'UTF-8'));
});

test('the editor reads a file as what it is and writes it back the same way', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'enc-'));
  fs.writeFileSync(path.join(dir, 'legacy.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  fs.writeFileSync(path.join(dir, 'wide.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi\n', 'utf16le')]));
  fs.writeFileSync(path.join(dir, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bom\n')]));
  fs.writeFileSync(path.join(dir, 'blob.bin'), Buffer.from([1, 2, 0, 3, 0xff]));
  fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(2 * 1024 * 1024));
  fs.writeFileSync(path.join(dir, 'huge.txt'), 'x'.repeat(9 * 1024 * 1024));

  const legacy = await project.read(dir, 'legacy.txt', { detect: true });
  assert.deepStrictEqual([legacy.text, legacy.encoding], ['café\n', 'windows1252']);
  const wide = await project.read(dir, 'wide.txt', { detect: true });
  assert.deepStrictEqual([wide.text, wide.encoding], ['hi\n', 'utf16le']);
  const bom = await project.read(dir, 'bom.txt', { detect: true });
  assert.deepStrictEqual([bom.text, bom.encoding], ['bom\n', 'utf8bom'], 'the mark is not part of the text');

  await project.write(dir, 'legacy.txt', 'café au lait\n', legacy.mtime, 'windows1252');
  assert.deepStrictEqual([...fs.readFileSync(path.join(dir, 'legacy.txt'))].slice(0, 4), [0x63, 0x61, 0x66, 0xe9], 'saved in its own encoding, not converted');
  await project.write(dir, 'bom.txt', 'edited\n', null, 'utf8bom');
  assert.deepStrictEqual([...fs.readFileSync(path.join(dir, 'bom.txt'))].slice(0, 3), [0xef, 0xbb, 0xbf], 'the mark is kept');
  await assert.rejects(project.write(dir, 'legacy.txt', 'snowman ☃\n', null, 'windows1252'), /cannot be saved/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'legacy.txt'), 'latin1').startsWith('café au lait'), true, 'a refused save leaves the file as it was');

  const again = await project.read(dir, 'legacy.txt', { encoding: 'windows1251' });
  assert.strictEqual(again.encoding, 'windows1251', 'reopening with an encoding takes it as given');

  await assert.rejects(project.read(dir, 'blob.bin', { detect: true }), /Binary file/);
  const big = await project.read(dir, 'big.txt', { detect: true, limit: project.EDITOR_BYTES });
  assert.strictEqual(big.large, true, 'over 1 MB opens as a large file');
  assert.strictEqual((await project.read(dir, 'bom.txt', { detect: true, limit: project.EDITOR_BYTES })).large, false);
  await assert.rejects(project.read(dir, 'huge.txt', { detect: true, limit: project.EDITOR_BYTES }), /larger than 8 MB/);
  await assert.rejects(project.read(dir, 'big.txt'), /larger than 1 MB/, 'other readers keep the 1 MB limit');
  assert.strictEqual((await project.read(dir, 'bom.txt')).text, '\ufeffedited\n', 'and read as before: no detection unless asked');
});
