'use strict';
// A hand-written MCP server over stdio, for the cases a well-behaved SDK server never produces. `node mcp-raw.fixture.js <mode>`.
const mode = process.argv[2];
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
const replies = {};
let buffer = '';
process.stdin.setEncoding('utf8').on('data', (chunk) => {
  buffer += chunk;
  for (let i = buffer.indexOf('\n'); i >= 0; i = buffer.indexOf('\n')) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
const TOOLS = Array.from({ length: 5 }, (_v, n) => ({ name: `tool${n}`, description: `Tool ${n}`, inputSchema: { type: 'object' } }));

function handle(m) {
  if (m.id !== undefined && m.method === undefined) { replies[m.id] = m.error ? { error: m.error.code } : { result: m.result }; return; }
  if (m.method === 'initialize') {
    if (mode === 'badversion') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '1999-01-01', capabilities: {}, serverInfo: { name: 'old', version: '0' } } });
    process.stdout.write('this line is not a message\n');
    send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'raw', version: '1' } } });
    if (mode === 'exit') setTimeout(() => { process.stderr.write('fatal: the database is gone\n'); process.exit(3); }, 100);
    return;
  }
  if (m.method === 'notifications/initialized') {
    // What a server may ask of its client; each must be answered, and the answers are kept for the test to read.
    send({ jsonrpc: '2.0', id: 'ping-1', method: 'ping' });
    send({ jsonrpc: '2.0', id: 'sample-1', method: 'sampling/createMessage', params: { messages: [] } });
    send({ jsonrpc: '2.0', id: 'roots-1', method: 'roots/list' });
    send({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'raw server is up' } });
    return;
  }
  if (m.method === 'tools/list') {
    const start = m.params?.cursor ? Number(m.params.cursor) : 0;
    return send({ jsonrpc: '2.0', id: m.id, result: { tools: TOOLS.slice(start, start + 2), ...(start + 2 < TOOLS.length ? { nextCursor: String(start + 2) } : {}) } });
  }
  if (m.method === 'tools/call' && m.params.name === 'replies') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(replies) }] } });
  if (m.method === 'tools/call' && m.params.name === 'huge') return process.stdout.write(`${'x'.repeat(17 * 1024 * 1024)}\n`);
  if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no ${m.method}` } });
}
