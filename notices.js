'use strict';
// Writes the licences of everything shipped with the app.
const fs = require('node:fs');
const path = require('node:path');

const lock = require('./package-lock.json');
const BUNDLED = /node_modules\/(@codemirror|@lezer|@replit|@uiw|@xterm|@vscode\/codicons|material-icon-theme|codemirror|crelt|style-mod|w3c-keyname|@marijn)/;
const parts = ['Third-party software in Atelier. Electron ships its own notices (LICENSES.chromium.html).'];
const installed = /** @type {Record<string, { dev?: boolean }>} */ (/** @type {unknown} */ (lock.packages));
for (const [dir, info] of Object.entries(installed)) {
  // Interface libraries are development dependencies that end up bundled, so include them too.
  if (!dir || !fs.existsSync(dir) || (info.dev && !BUNDLED.test(dir))) continue;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const text = fs.readdirSync(dir).filter((n) => /^(licen[cs]e|copying|notice)/i.test(n))
    .map((n) => fs.readFileSync(path.join(dir, n), 'utf8').trim()).join('\n\n');
  parts.push(`${pkg.name} ${pkg.version} (${pkg.license ?? 'licence not stated'})\n\n${text}`);
}
fs.writeFileSync('THIRD_PARTY_NOTICES.txt', `${parts.join('\n\n----------\n\n')}\n`);
console.log(`${parts.length - 1} packages listed`);
