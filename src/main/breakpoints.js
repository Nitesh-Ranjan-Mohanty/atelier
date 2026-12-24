'use strict';
// What a breakpoint can be besides a line: one that stops only when an expression is true, one that prints a
// message instead of stopping (a logpoint), one that waits for the Nth time it is reached, or one that is switched
// off. This turns each into the condition the debugger is given, since a condition is how Node's inspector expresses all of them.

const HITS = /^\s*(>=|<=|==|=|>|<|%)?\s*(\d{1,9})\s*$/;

/**
 * A breakpoint as the page may send it: a line number, or an object with a line and what it needs. Anything else is dropped.
 * @param {any} item
 * @returns {{ line: number, condition: string, log: string, hits: string, disabled: boolean } | null}
 */
function normalize(item) {
  const spec = typeof item === 'number' ? { line: item } : item;
  if (!spec || typeof spec !== 'object' || !Number.isInteger(spec.line) || spec.line < 1) return null;
  const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 2000) : '');
  const hits = text(spec.hits);
  return { line: spec.line, condition: text(spec.condition), log: text(spec.log), hits: HITS.test(hits) ? hits : '', disabled: spec.disabled === true };
}

/** A message with expressions in braces ("x is {x + 1}") as a JavaScript template literal. */
function logTemplate(message) {
  const escaped = message.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return `\`${escaped.replace(/\{([^{}]+)\}/g, '${$1}')}\``;
}

/**
 * The expression the inspector evaluates each time the line is reached: the breakpoint stops where it is true.
 * A logpoint prints and answers false, so it never stops. A hit count counts only the times the condition was true.
 * @param {ReturnType<typeof normalize>} spec
 * @param {string} key where it is, to count its hits apart from the others
 * @returns {string} empty when the breakpoint always stops
 */
function conditionFor(spec, key) {
  const parts = [];
  if (spec.condition) parts.push(`(${spec.condition})`);
  const hit = HITS.exec(spec.hits);
  if (hit) {
    const count = `((globalThis.__atelierHits ??= {})[${JSON.stringify(key)}] = (globalThis.__atelierHits[${JSON.stringify(key)}] ?? 0) + 1)`;
    const op = hit[1] ?? '='; // a plain number is the Nth time, as in VS Code
    parts.push(op === '%' ? `(${count} % ${hit[2]} === 0)` : `(${count} ${op === '=' ? '===' : op === '==' ? '===' : op} ${hit[2]})`);
  }
  if (spec.log) parts.push(`(console.log(${logTemplate(spec.log)}), false)`);
  return parts.join(' && ');
}

/** What identifies a breakpoint's condition, so one that changed is put in again. */
const signature = (spec, key) => JSON.stringify([spec.disabled, conditionFor(spec, key)]);

module.exports = { normalize, logTemplate, conditionFor, signature, HITS };
