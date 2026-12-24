'use strict';
// A language server that answers every question with something fixed, to test how answers are used.
const { frames } = require('../../src/main/lsp');

const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const at = (line, c0, c1) => ({ start: { line, character: c0 }, end: { line, character: c1 } });
let root = '';

const answers = {
  initialize: (p) => { root = p.rootUri; return { capabilities: {} }; },
  'textDocument/references': (p) => [
    { uri: p.textDocument.uri, range: at(1, 6, 9) },
    { uri: p.textDocument.uri, range: at(0, 6, 9) },
    { uri: 'file:///elsewhere/x.ts', range: at(0, 0, 1) },
  ],
  'textDocument/prepareRename': () => ({ range: at(0, 6, 9), placeholder: 'abc' }),
  'textDocument/rename': (p) => ({
    documentChanges: [
      { textDocument: { uri: p.textDocument.uri, version: 1 }, edits: [{ range: at(0, 6, 9), newText: p.newName }] },
      { textDocument: { uri: `${root}/other.ts`, version: null }, edits: [{ range: at(0, 0, 3), newText: p.newName }] },
    ],
  }),
  'textDocument/formatting': () => [{ range: at(0, 0, 0), newText: '  ' }],
  'textDocument/signatureHelp': () => ({
    signatures: [{ label: 'add(a: number, b: number): number', parameters: [{ label: 'a: number' }, { label: [16, 25] }], activeParameter: 1 }],
  }),
  'textDocument/documentSymbol': () => [
    { name: 'Box', kind: 5, range: at(0, 0, 9), selectionRange: at(0, 6, 9), children: [{ name: 'size', kind: 8, range: at(1, 2, 8), selectionRange: at(1, 2, 6) }] },
  ],
  'workspace/symbol': (p) => [
    { name: p.query, kind: 12, containerName: 'mod', location: { uri: `${root}/a.ts`, range: at(2, 4, 8) } },
    { name: 'far', kind: 12, location: { uri: 'file:///elsewhere/far.ts', range: at(0, 0, 1) } },
  ],
  'textDocument/codeAction': (p) => [
    { title: 'Remove unused', kind: 'quickfix', isPreferred: true, edit: { changes: { [p.textDocument.uri]: [{ range: at(0, 0, 4), newText: '' }] } } },
    { title: 'Needs a command', kind: 'quickfix', command: { title: 'x', command: 'run' } },
    { title: 'Resolved later', kind: 'refactor', data: 7 },
    { title: 'Bare command', command: 'do.it' },
    { title: 'Outside', edit: { changes: { 'file:///elsewhere/x.ts': [{ range: at(0, 0, 1), newText: '' }] } } },
  ],
  'codeAction/resolve': (p) => ({ ...p, edit: { changes: { [`${root}/a.ts`]: [{ range: at(0, 0, 1), newText: 'Z' }] } } }),
};

process.stdin.on('data', frames((msg) => {
  if (msg.id === undefined) return;
  const answer = answers[msg.method];
  send(answer ? { id: msg.id, result: answer(msg.params) } : { id: msg.id, error: { code: -32601, message: 'no' } });
}));
