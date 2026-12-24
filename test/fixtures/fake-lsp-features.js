'use strict';
// A language server for the tests of the newer features: it answers highlights, selection ranges, folding, lenses and
// coloured names with fixed data, runs a command that asks the client to apply an edit, and says what a file rename
// changes.
const { frames } = require('../../src/main/lsp');

const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const at = (line, c0, c1) => ({ start: { line, character: c0 }, end: { line, character: c1 } });
let root = '';
let applying = null; // the command waiting for the client to answer applyEdit

const answers = {
  initialize: (p) => {
    root = p.rootUri;
    return { capabilities: {
      semanticTokensProvider: { legend: { tokenTypes: ['function', 'variable'], tokenModifiers: ['declaration', 'readonly'] }, full: true },
      workspace: { fileOperations: { willRename: { filters: [] } } },
    } };
  },
  'textDocument/documentHighlight': () => [{ range: at(0, 6, 9), kind: 3 }, { range: at(2, 0, 3), kind: 2 }, { range: { start: { line: -1, character: 0 }, end: { line: 0, character: 1 } }, kind: 1 }, { nope: true }],
  'textDocument/selectionRange': () => [{ range: at(1, 4, 7), parent: { range: at(1, 0, 20), parent: { range: { start: { line: 0, character: 0 }, end: { line: 5, character: 0 } } } } }],
  'textDocument/linkedEditingRange': () => ({ ranges: [at(0, 1, 4), at(0, 8, 11)] }),
  'textDocument/foldingRange': () => [{ startLine: 0, endLine: 4, kind: 'region' }, { startLine: 2, endLine: 2 }, { startLine: 6, endLine: 3 }, { startLine: 'x' }],
  'textDocument/codeLens': () => [{ range: at(0, 0, 8) }, { range: at(3, 0, 5), command: { title: '1 implementation', command: 'x' } }, { range: at(5, 0, 1) }],
  'codeLens/resolve': (p) => (p.range.start.line === 0 ? { ...p, command: { title: '3 references', command: 'editor.action.showReferences', arguments: [] } } : p),
  // Five numbers each: line (from the last), start (from the last on the same line), length, type, modifiers.
  'textDocument/semanticTokens/full': () => ({ data: [0, 0, 3, 0, 1, 0, 4, 2, 1, 2, 2, 1, 5, 0, 0] }),
  'textDocument/codeAction': (p) => (p.context.only?.[0] === 'source.organizeImports'
    ? [{ title: 'Organize', kind: 'source.organizeImports', command: { title: 'Organize', command: 'fake.organize', arguments: [{ uri: p.textDocument.uri }] } }]
    : [{ title: 'Edit and run', kind: 'quickfix', edit: { changes: { [p.textDocument.uri]: [{ range: at(0, 0, 0), newText: '// ' }] } }, command: { title: 'x', command: 'fake.after' } }, { title: 'Bare', command: 'fake.bare', arguments: [1] }, { title: 'Disabled', kind: 'quickfix', disabled: { reason: 'no' }, command: { command: 'fake.never' } }]),
  'workspace/executeCommand': (p, id) => {
    if (p.command === 'fake.organize') {
      applying = id;
      send({ id: 700, method: 'workspace/applyEdit', params: { edit: { changes: { [p.arguments[0].uri]: [{ range: at(0, 0, 1), newText: 'organized' }] } } } });
      return undefined;
    }
    return null;
  },
  'workspace/willRenameFiles': (p) => ({ changes: { [`${root}/user.ts`]: [{ range: at(0, 17, 25), newText: `./${p.files[0].newUri.split('/').pop().replace(/\.\w+$/, '')}` }] } }),
};

process.stdin.on('data', frames((msg) => {
  if (msg.id === 700 && applying !== null) {
    send({ id: applying, result: { applied: msg.result?.applied === true } });
    applying = null;
    return;
  }
  if (msg.id === undefined) return;
  const answer = answers[msg.method];
  if (!answer) return send({ id: msg.id, error: { code: -32601, message: 'no' } });
  const result = answer(msg.params, msg.id);
  if (result !== undefined) send({ id: msg.id, result });
  return undefined;
}));
