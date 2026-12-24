'use strict';
// Writes the licences of everything shipped with the app.
const fs = require('node:fs');
const path = require('node:path');

const lock = require('./package-lock.json');
const BUNDLED = /node_modules\/(@codemirror|@lezer|@replit|@uiw|@xterm|@vscode\/codicons|material-icon-theme|codemirror|crelt|style-mod|w3c-keyname|@marijn|markdown-it|dompurify|entities|linkify-it|mdurl|punycode\.js|uc\.micro|argparse)/;

// Mermaid is bundled too (dist/mermaid.js), with every package it needs, so its whole dependency tree is listed.
const lockPackages = /** @type {Record<string, { dependencies?: Record<string, string> }>} */ (/** @type {unknown} */ (lock.packages));
// The nearest node_modules that has a package, looking where Node would: beside the one that needs it, then up the tree.
function nearest(from, name) {
  for (let base = from; ; base = base.slice(0, Math.max(base.lastIndexOf('/node_modules/'), 0))) {
    const found = `${base}${base ? '/' : ''}node_modules/${name}`;
    if (lockPackages[found]) return found;
    if (!base.includes('/')) return null;
  }
}
function closure(start) {
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir) || !lockPackages[dir]) return;
    seen.add(dir);
    for (const name of Object.keys(lockPackages[dir].dependencies ?? {})) {
      const found = nearest(dir, name);
      if (found) walk(found);
    }
  };
  walk(start);
  return seen;
}
const MERMAID = closure('node_modules/mermaid');
const parts = ['Third-party software in Atelier. Electron ships its own notices (LICENSES.chromium.html).'];
const installed = /** @type {Record<string, { dev?: boolean }>} */ (/** @type {unknown} */ (lock.packages));
for (const [dir, info] of Object.entries(installed)) {
  // Interface libraries are development dependencies that end up bundled, so include them too.
  if (!dir || !fs.existsSync(dir) || (info.dev && !BUNDLED.test(dir) && !MERMAID.has(dir))) continue;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const text = fs.readdirSync(dir).filter((n) => /^(licen[cs]e|copying|notice)/i.test(n))
    .map((n) => fs.readFileSync(path.join(dir, n), 'utf8').trim()).join('\n\n');
  parts.push(`${pkg.name} ${pkg.version} (${pkg.license ?? 'licence not stated'})\n\n${text}`);
}
fs.writeFileSync('THIRD_PARTY_NOTICES.txt', `${parts.join('\n\n----------\n\n')}\n`);
console.log(`${parts.length - 1} packages listed`);
