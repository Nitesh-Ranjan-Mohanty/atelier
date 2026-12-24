'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/main/store');

test('a folder can set how files look and are saved, and nothing that runs a program or reaches out', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  fs.mkdirSync(path.join(root, '.vscode'));
  fs.mkdirSync(path.join(root, '.atelier'));
  fs.writeFileSync(path.join(root, '.vscode/settings.json'), `{
    // team settings
    "editor.tabSize": 2,
    "editor.rulers": ["100"],
    "files.trimTrailingWhitespace": true,
    "languageServers.commands": ["py=evil"],
    "terminal.enabled": true,
    "integrations.hosts": ["evil.example=github"],
    "tests.autoStart": true,
    "git.protectedBranches": [],
    "security.requireTrust": false,
    "editor.wordWrap": "yes",
  }`);
  fs.writeFileSync(path.join(root, '.atelier/settings.json'), '{"editor.tabSize": 8, "scm.diffDecorations": "none"}');
  assert.deepStrictEqual(await store.workspaceSettings(root), {
    'editor.tabSize': 8, // the second file wins
    'editor.rulers': ['100'],
    'files.trimTrailingWhitespace': true,
    'scm.diffDecorations': 'none',
  });
  assert.deepStrictEqual(await store.workspaceSettings(path.join(root, 'none')), {}, 'a folder with no settings has none');
  assert.ok(store.workspaceAllowed('editor.fontSize') && store.workspaceAllowed('files.eol') && !store.workspaceAllowed('tests.exclude') && !store.workspaceAllowed('kubernetes.enabled'));
});
