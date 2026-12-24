'use strict';
// A debug adapter that says what a real one says, with one program that is always at the same place: for testing the
// client without Python or Go. It follows the order a real one does: the launch is answered after configurationDone.
const { encode, frameReader } = require('../../src/main/dap');

let seq = 1;
const send = (message) => process.stdout.write(encode({ seq: seq++, ...message }));
const reply = (req, body = {}) => send({ type: 'response', request_seq: req.seq, success: true, command: req.command, body });
const fail = (req, message) => send({ type: 'response', request_seq: req.seq, success: false, command: req.command, message });
const event = (name, body = {}) => send({ type: 'event', event: name, body });

const state = { program: '/none', launch: null, breakpoints: [], filters: null, line: 3, vars: { x: '41' } };

function handle(req) {
  const a = req.arguments ?? {};
  switch (req.command) {
    case 'initialize':
      reply(req, { supportsConfigurationDoneRequest: true, exceptionBreakpointFilters: [{ filter: 'raised', label: 'Raised' }, { filter: 'uncaught', label: 'Uncaught' }] });
      event('initialized');
      break;
    case 'launch':
    case 'attach':
      state.launch = req;
      state.program = a.program ?? '/attached/program.py';
      break;
    case 'setBreakpoints':
      state.breakpoints = a.breakpoints ?? [];
      state.line = state.breakpoints[0]?.line ?? 3;
      reply(req, { breakpoints: state.breakpoints.map((b) => ({ verified: true, line: b.line })) });
      break;
    case 'setExceptionBreakpoints':
      state.filters = a.filters;
      reply(req);
      break;
    case 'configurationDone':
      reply(req);
      reply(state.launch);
      event('output', { category: 'stdout', output: `started ${JSON.stringify({ args: state.launch.arguments.args, cwd: state.launch.arguments.cwd, env: state.launch.arguments.env, extra: state.launch.arguments.mode })}\n` });
      event('output', { category: 'stderr', output: 'a warning\n' });
      if (state.breakpoints.length || state.launch.arguments.stopOnEntry) event('stopped', { reason: state.breakpoints.length ? 'breakpoint' : 'entry', threadId: 1, allThreadsStopped: true });
      else setTimeout(() => { event('exited', { exitCode: 0 }); event('terminated'); }, 50);
      break;
    case 'threads':
      reply(req, { threads: [{ id: 1, name: 'main' }] });
      break;
    case 'stackTrace':
      reply(req, { stackFrames: [{ id: 1000, name: 'work', source: { path: state.program, name: 'program.py' }, line: state.line, column: 5 }, { id: 1001, name: '<module>', source: { path: state.program }, line: 1, column: 1 }, { id: 1002, name: 'bootstrap', source: { path: '/usr/lib/runpy.py' }, line: 9, column: 1 }] });
      break;
    case 'scopes':
      reply(req, { scopes: [{ name: 'Locals', variablesReference: 11, expensive: false }, { name: 'Globals', variablesReference: 12, expensive: true }] });
      break;
    case 'variables':
      if (a.variablesReference === 11) reply(req, { variables: [{ name: 'x', value: state.vars.x, type: 'int', variablesReference: 0 }, { name: 'user', value: "{'name': 'Ada'}", type: 'dict', variablesReference: 13 }, { name: 'none', value: 'None', type: 'NoneType' }] });
      else if (a.variablesReference === 13) reply(req, { variables: [{ name: 'name', value: "'Ada'", type: 'str' }] });
      else reply(req, { variables: [] });
      break;
    case 'evaluate':
      if (a.expression === 'x + 1') reply(req, { result: String(Number(state.vars.x) + 1), type: 'int', variablesReference: 0 });
      else if (a.expression === 'user') reply(req, { result: "{'name': 'Ada'}", type: 'dict', variablesReference: 13 });
      else if (a.expression === 'context') reply(req, { result: a.context, type: 'str' });
      else if (a.expression === 'filters') reply(req, { result: JSON.stringify(state.filters), type: 'str' });
      else if (a.expression === 'breakpoints') reply(req, { result: JSON.stringify(state.breakpoints), type: 'str' });
      else if (a.context === 'hover' && /=/.test(a.expression)) fail(req, 'would change the program');
      else fail(req, `NameError: name '${a.expression}' is not defined\n  traceback`);
      break;
    case 'setVariable':
      if (a.variablesReference === 11 && a.name === 'x') { state.vars.x = a.value; reply(req, { value: a.value, type: 'int' }); } else reply(req, { value: a.value, type: 'str' });
      break;
    case 'continue':
      reply(req, { allThreadsContinued: true });
      setTimeout(() => { event('exited', { exitCode: 3 }); event('terminated'); }, 50);
      break;
    case 'next':
    case 'stepIn':
    case 'stepOut':
      reply(req);
      state.line++;
      event('stopped', { reason: 'step', threadId: 1 });
      break;
    case 'pause':
      reply(req);
      event('stopped', { reason: 'pause', threadId: 1 });
      break;
    case 'disconnect':
      reply(req);
      setTimeout(() => process.exit(0), 20);
      break;
    default:
      fail(req, `unknown request ${req.command}`);
  }
}

process.stdin.on('data', frameReader(handle));
