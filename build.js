'use strict';
const fs = require('node:fs');
const esbuild = require('esbuild');

// VS Code's codicons for controls, Material file icons for file types.
const FILE_ICONS = ['javascript', 'react', 'react_ts', 'typescript', 'json', 'go', 'python', 'css', 'html',
  'markdown', 'yaml', 'database', 'console', 'git', 'docker', 'nodejs', 'document', 'readme', 'image', 'lock',
  'test-js', 'test-ts'];

fs.mkdirSync('dist/icons', { recursive: true });
for (const f of ['codicon.css', 'codicon.ttf']) fs.copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `dist/${f}`);
fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css');
for (const n of FILE_ICONS) fs.copyFileSync(`node_modules/material-icon-theme/icons/${n}.svg`, `dist/icons/${n}.svg`);

esbuild.buildSync({
  entryPoints: ['src/renderer/app.js'], bundle: true, format: 'iife', minify: true, sourcemap: true,
  outfile: 'dist/app.js', logLevel: 'warning',
});
