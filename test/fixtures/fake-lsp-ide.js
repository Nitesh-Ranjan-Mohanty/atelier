'use strict';
// A language server for the registry tests: it reports what it was told about a file, and answers the
// newer questions (inlay hints, implementations, call hierarchy) with fixed data.
const { frames } = require('../../src/main/lsp');

const send = (message) => {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const at = (line, c0, c1) => ({ start: { line, character: c0 }, end: { line, character: c1 } });
let root = '';
const opened = {};
let configuration = null;

const answers = {
  initialize: (p) => { root = p.rootUri; return { capabilities: {} }; },
  // Who started this server, with which arguments, and what it was told about each file.
  'textDocument/hover': (p) => ({ contents: JSON.stringify({ args: process.argv.slice(2), opened: opened[p.textDocument.uri], configuration }) }),
  'textDocument/inlayHint': () => [
    { position: { line: 0, character: 5 }, label: 'count:', kind: 2, paddingRight: true },
    { position: { line: 1, character: 2 }, label: [{ value: ': ' }, { value: 'number' }], kind: 1 },
    { position: { line: -1, character: 0 }, label: 'bad' },
    { position: { line: 2, character: 0 }, label: '' },
  ],
  'textDocument/implementation': () => [{ uri: `${root}/impl.py`, range: at(4, 2, 6) }],
  'textDocument/typeDefinition': () => [{ targetUri: 'file:///elsewhere/t.py', targetRange: at(0, 0, 1), targetSelectionRange: at(0, 0, 1) }],
  'textDocument/prepareCallHierarchy': (p) => [{ name: 'f', kind: 12, uri: p.textDocument.uri, range: at(0, 0, 5), selectionRange: at(0, 4, 5) }],
  'callHierarchy/incomingCalls': () => [
    { from: { name: 'g', uri: `${root}/a.py`, range: at(2, 0, 9), selectionRange: at(2, 4, 5) }, fromRanges: [at(3, 4, 5), at(5, 4, 5)] },
    { from: { name: 'far', uri: 'file:///elsewhere/x.py', range: at(0, 0, 1), selectionRange: at(0, 0, 1) }, fromRanges: [at(0, 0, 1)] },
  ],
  'callHierarchy/outgoingCalls': () => [{ to: { name: 'h', uri: `${root}/a.py`, range: at(6, 0, 9), selectionRange: at(6, 4, 5) }, fromRanges: [at(1, 2, 3)] }],
};

process.stdin.on('data', frames((msg) => {
  if (msg.method === 'textDocument/didOpen') opened[msg.params.textDocument.uri] = msg.params.textDocument.languageId;
  if (msg.method === 'initialized') send({ id: 900, method: 'workspace/configuration', params: { items: [{ section: 'gopls' }, { section: 'other' }] } });
  if (msg.id === 900) configuration = msg.result;
  if (msg.id === undefined) return;
  const answer = answers[msg.method];
  send(answer ? { id: msg.id, result: answer(msg.params) } : { id: msg.id, error: { code: -32601, message: 'no' } });
}));
