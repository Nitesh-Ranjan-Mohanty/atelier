'use strict';
// A real MCP server, built with the official SDK, for testing the client against: `node mcp-server.fixture.js stdio`, or `http` (prints the port).
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function build() {
  const server = new McpServer({ name: 'fixture', version: '1.2.3' }, { instructions: 'Use the tools for sums and echoes.' });
  server.registerTool('add', { description: 'Adds two numbers', inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } },
    async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }));
  server.registerTool('echo', { description: 'Repeats text', inputSchema: { text: z.string(), mode: z.enum(['plain', 'upper']).optional(), times: z.number().int().optional() } },
    async ({ text, mode, times }) => ({ content: [{ type: 'text', text: Array(times ?? 1).fill(mode === 'upper' ? text.toUpperCase() : text).join(' ') }] }));
  server.registerTool('fail', { description: 'Always fails' }, async () => ({ isError: true, content: [{ type: 'text', text: 'it went wrong' }] }));
  server.registerTool('slow', { description: 'Waits', inputSchema: { ms: z.number() } }, async ({ ms }, extra) => {
    await new Promise((ok, bad) => { const t = setTimeout(ok, ms); extra.signal?.addEventListener('abort', () => { clearTimeout(t); bad(new Error('cancelled')); }); });
    return { content: [{ type: 'text', text: `waited ${ms}` }] };
  });
  server.registerTool('picture', { description: 'Returns an image' }, async () => ({ content: [{ type: 'image', data: PNG, mimeType: 'image/png' }, { type: 'text', text: 'a pixel' }] }));
  server.registerTool('wide', { description: 'Returns every kind of content' }, async () => ({
    content: [{ type: 'text', text: 'text' }, { type: 'resource_link', uri: 'file:///readme', name: 'readme' }, { type: 'resource', resource: { uri: 'file:///embedded', text: 'embedded text', mimeType: 'text/plain' } }],
    structuredContent: { ok: true, n: 3 },
  }));
  server.registerResource('readme', 'file:///readme', { description: 'The readme', mimeType: 'text/plain' }, async (uri) => ({ contents: [{ uri: uri.href, text: 'hello from the readme' }] }));
  server.registerPrompt('greet', { description: 'A greeting', argsSchema: { name: z.string() } }, ({ name }) => ({ messages: [{ role: 'user', content: { type: 'text', text: `Hello ${name}` } }] }));
  return server;
}

if (process.argv[2] === 'http') {
  const server = build();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  server.connect(transport).then(() => {
    const web = http.createServer((req, res) => {
      if (process.env.REQUIRE_TOKEN && req.headers.authorization !== `Bearer ${process.env.REQUIRE_TOKEN}`) { res.writeHead(401, { 'content-type': 'text/plain' }); res.end('no token'); return; }
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => transport.handleRequest(req, res, body ? JSON.parse(body) : undefined));
    });
    web.listen(0, '127.0.0.1', () => process.stdout.write(`listening ${web.address().port}\n`));
  });
} else {
  build().connect(new StdioServerTransport());
}
