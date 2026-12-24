// node:test reporter: one marked JSON line per event, so test output cannot be mistaken for it.
const MARK = '\u0001atelier ';
export default async function* reporter(events) {
  for await (const { type, data } of events) {
    // What the tests printed is kept for the person, with the marker made harmless so it cannot pass for an event.
    if (type === 'test:stdout' || type === 'test:stderr') { yield String(data.message).replaceAll('\u0001', '\\u0001'); continue; }
    if (!['test:start', 'test:pass', 'test:fail'].includes(type)) continue;
    const error = data.details?.error;
    const cause = error?.cause ?? error;
    yield `${MARK}${JSON.stringify({
      type, name: data.name, file: data.file, line: data.line, nesting: data.nesting,
      suite: data.details?.type === 'suite', skip: data.skip !== undefined, todo: data.todo !== undefined,
      ms: data.details?.duration_ms,
      message: error && String(cause?.message ?? cause),
      stack: error && String(cause?.stack ?? ''),
    })}\n`;
  }
}
