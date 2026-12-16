'use strict';
// Reading source: where code can run, whether it parses, and the `//?` value probes.
const ts = require('typescript');

const SCRIPT = /\.[cm]?[jt]sx?$/;

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true,
  /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : /ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS);

// Half-typed code is not worth running: the last results stay until it parses again.
function syntaxError(file, text) {
  if (!SCRIPT.test(file)) return null;
  const source = parse(file, text);
  const found = /** @type {any} */ (source).parseDiagnostics?.[0];
  if (!found) return null;
  return { line: source.getLineAndCharacterOfPosition(found.start).line + 1, message: ts.flattenDiagnosticMessageText(found.messageText, ' ') };
}

const typeOnly = (node) => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)
  || (ts.isImportDeclaration(node) && !!node.importClause?.isTypeOnly)
  || !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword));

// Offsets where execution can be told apart: statements, and the branches inside a line.
function points(file, text) {
  const source = parse(file, text);
  const out = [];
  const add = (node) => out.push({ offset: node.getStart(source), line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
  const visit = (node) => {
    if (typeOnly(node) || (ts.isFunctionDeclaration(node) && node.name?.text === '__atelierProbe')) return;
    if (ts.isEmptyStatement(node)) return;
    if (ts.isStatement(node) && !ts.isBlock(node) && !ts.isFunctionDeclaration(node) && !ts.isImportDeclaration(node)) add(node);
    if (ts.isConditionalExpression(node)) { add(node.whenTrue); add(node.whenFalse); }
    if (ts.isArrowFunction(node) && !ts.isBlock(node.body)) add(node.body);
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) add(node.right);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return out;
}

// Appends the value, then hands it on. Added after the last line, so line numbers do not move.
const PROBE = 'function __atelierProbe(';
const probe = (file) => `\n;${PROBE}l,v){try{const p=process.getBuiltinModule;p('fs').appendFileSync(process.env.ATELIER_VALUES,JSON.stringify([${JSON.stringify(file)},l,p('util').inspect(v,{depth:3,breakLength:Infinity}).slice(0,300)])+'\\n')}catch{}return v}\n`;

// The first line that is not the project's own.
function ownLines(text) {
  const at = text.indexOf(`\n;${PROBE}`);
  return at < 0 ? Infinity : text.slice(0, at).split('\n').length;
}

// `value //?` shows what value was while the tests ran.
function instrument(file, text) {
  if (!SCRIPT.test(file) || !text.includes('//?')) return text;
  const source = parse(file, text);
  const lineOf = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1;
  const wanted = new Set();
  text.split('\n').forEach((line, i) => { if (/\/\/\?\s*$/.test(line)) wanted.add(i + 1); });
  const edits = [];
  const visit = (node) => {
    let expression = null;
    if (ts.isExpressionStatement(node) || ts.isReturnStatement(node)) expression = node.expression;
    else if (ts.isVariableStatement(node)) expression = node.declarationList.declarations.at(-1)?.initializer;
    const line = expression && lineOf(node.getEnd());
    if (expression && wanted.delete(line)) {
      const from = expression.getStart(source);
      // Without a semicolon before it, a line starting with "(" would call the line above.
      const lead = ts.isExpressionStatement(node) ? ';' : '';
      edits.push({ from, to: expression.getEnd(), text: `${lead}__atelierProbe(${line},${text.slice(from, expression.getEnd())})` });
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  let out = text;
  for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return edits.length ? out + probe(file) : out;
}

module.exports = { SCRIPT, syntaxError, points, instrument, ownLines };
