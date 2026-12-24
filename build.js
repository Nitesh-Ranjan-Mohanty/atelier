'use strict';
const fs = require('node:fs');
const esbuild = require('esbuild');
const { convert } = require('./lightcss');
const themeCss = require('./themecss');

// VS Code's codicons for controls, Material file icons for file types.
const FILE_ICONS = ['javascript', 'react', 'react_ts', 'typescript', 'json', 'go', 'python', 'css', 'html',
  'markdown', 'yaml', 'database', 'console', 'git', 'docker', 'nodejs', 'document', 'readme', 'image', 'lock',
  'test-js', 'test-ts', 'mermaid'];

fs.mkdirSync('dist/icons', { recursive: true });
for (const f of ['codicon.css', 'codicon.ttf']) fs.copyFileSync(`node_modules/@vscode/codicons/dist/${f}`, `dist/${f}`);
fs.copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css');
for (const n of FILE_ICONS) fs.copyFileSync(`node_modules/material-icon-theme/icons/${n}.svg`, `dist/icons/${n}.svg`);

esbuild.buildSync({
  entryPoints: ['src/renderer/app.js'], bundle: true, format: 'iife', minify: true, sourcemap: true,
  outfile: 'dist/app.js', logLevel: 'warning',
});

// Mermaid is large (about 2.5 MB), so it is a bundle of its own that the page loads when it first draws a diagram.
esbuild.buildSync({
  entryPoints: ['src/renderer/mermaid-entry.mjs'], bundle: true, format: 'iife', globalName: 'AtelierMermaid', minify: true,
  legalComments: 'none', outfile: 'dist/mermaid.js', logLevel: 'warning',
});

// The light theme: every rule that sets a colour, turned over and scoped to body.light. The sheets are
// read in the order the page loads them, so the cascade is the same.
const sheets = [...fs.readFileSync('src/renderer/index.html', 'utf8').matchAll(/<link rel="stylesheet" href="([\w-]+\.css)">/g)].map((m) => m[1]);
const dark = sheets.map((f) => fs.readFileSync(`src/renderer/${f}`, 'utf8')).join('\n');
fs.writeFileSync('dist/light.css', `body.light { color-scheme: light; }\n${convert(dark)}\n`);
// Colour themes: the same rules, reading their colours from variables a theme sets.
fs.writeFileSync('dist/themed.css', `${themeCss.convert(dark)}\n`);
