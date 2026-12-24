'use strict';
// Builds the Go analyzer once (it is a single file using only Go's standard library) and runs it.
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const BATCH_FILES = 400;
const BATCH_BYTES = 16 * 1024 * 1024;

function createGoAnalyzer(dataDir, tool = 'go') {
  let ready = null;

  async function build() {
    const source = await fs.readFile(path.join(__dirname, 'go', 'main.go'), 'utf8');
    const dir = path.join(dataDir, `quality-go-${crypto.createHash('sha1').update(source).digest('hex').slice(0, 12)}`);
    const exe = path.join(dir, process.platform === 'win32' ? 'analyzer.exe' : 'analyzer');
    if (await fs.stat(exe).then(() => true, () => false)) return exe;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(dir, 'main.go'), source);
    await fs.writeFile(path.join(dir, 'go.mod'), 'module atelieranalyzer\n\ngo 1.18\n');
    await new Promise((ok, fail) => execFile(tool, ['build', '-o', exe, '.'], {
      cwd: dir, timeout: 180000, env: { ...process.env, GOWORK: 'off', GOFLAGS: '', GOTOOLCHAIN: 'local', CGO_ENABLED: '0' },
    }, (err, _out, stderr) => (err ? fail(new Error(err.code === 'ENOENT' ? 'Go is not installed' : stderr.split('\n')[0] || err.message)) : ok())));
    return exe;
  }

  const run = (exe, batch) => new Promise((ok, fail) => {
    const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let errText = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 90000);
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { errText += d; });
    child.on('error', (err) => { clearTimeout(timer); fail(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code) return fail(new Error(errText.split('\n')[0] || `the Go analyzer stopped with code ${code}`));
      try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { fail(err); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(batch));
  });

  return {
    // Resolves to a message when Go cannot be used, so the panel can say so.
    available: () => (ready ??= build().then((exe) => ({ exe }), (err) => ({ error: err.message }))),
    // [{ path, text, test }] -> results, in batches.
    async analyze(files) {
      const found = await this.available();
      if (found.error) throw new Error(found.error);
      const out = [];
      for (let i = 0; i < files.length;) {
        const batch = [];
        let bytes = 0;
        while (i < files.length && batch.length < BATCH_FILES && bytes < BATCH_BYTES) { bytes += files[i].text.length; batch.push(files[i++]); }
        out.push(...await run(found.exe, batch));
      }
      return out;
    },
  };
}

module.exports = { createGoAnalyzer };
