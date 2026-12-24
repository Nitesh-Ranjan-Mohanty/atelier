'use strict';
// Runs the Python analyzer: one file of standard-library Python, started once per batch with
// -I so the project's own modules, site packages and environment cannot influence it.
const { spawn, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const BATCH_FILES = 300;
const BATCH_BYTES = 12 * 1024 * 1024;

function createPyAnalyzer(dataDir, tool = process.platform === 'win32' ? 'python' : 'python3') {
  let ready = null;

  async function prepare() {
    const source = await fs.readFile(path.join(__dirname, 'py', 'analyzer.py'), 'utf8');
    const dir = path.join(dataDir, `quality-py-${crypto.createHash('sha1').update(source).digest('hex').slice(0, 12)}`);
    const script = path.join(dir, 'analyzer.py');
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.writeFile(script, source, { mode: 0o600 });
    // Python 3.8 or newer: the helper uses end positions from the syntax tree.
    await new Promise((ok, fail) => execFile(tool, ['-I', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 3)'], { timeout: 20000 }, (err) => {
      if (!err) return ok();
      fail(new Error(err.code === 'ENOENT' ? 'Python is not installed' : 'Python 3.8 or newer is needed'));
    }));
    return script;
  }

  const run = (script, batch) => new Promise((ok, fail) => {
    const child = spawn(tool, ['-I', script], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let errText = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { errText += d; });
    child.on('error', (err) => { clearTimeout(timer); fail(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code) return fail(new Error(errText.trim().split('\n').at(-1) || `the Python analyzer stopped with code ${code}`));
      try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (err) { fail(err); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(batch));
  });

  return {
    // Resolves to a message when Python cannot be used, so the panel can say so.
    available: () => (ready ??= prepare().then((script) => ({ script }), (err) => ({ error: err.message }))),
    async analyze(files) {
      const found = await this.available();
      if (found.error) throw new Error(found.error);
      const out = [];
      for (let i = 0; i < files.length;) {
        const batch = [];
        let bytes = 0;
        while (i < files.length && batch.length < BATCH_FILES && bytes < BATCH_BYTES) { bytes += files[i].text.length; batch.push(files[i++]); }
        out.push(...await run(found.script, batch));
      }
      return out;
    },
  };
}

module.exports = { createPyAnalyzer };
