'use strict';
// JavaScript and TypeScript: bugs, vulnerabilities, hotspots and smells from the syntax tree,
// plus the numbers the ratings need and the tokens duplication is found from.
const ts = require('typescript');
const { TEST_RULES } = require('./rules');

const K = ts.SyntaxKind;
const LIMITS = { cognitive: 15, params: 7, lines: 100, nesting: 4, fileLines: 1000, stringTimes: 5, stringLength: 10 };
const LOGICAL = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
const FUNCTIONS = new Set([K.FunctionDeclaration, K.FunctionExpression, K.ArrowFunction, K.MethodDeclaration, K.Constructor, K.GetAccessor, K.SetAccessor]);
const LOOPS = new Set([K.ForStatement, K.ForInStatement, K.ForOfStatement, K.WhileStatement, K.DoStatement]);
const IGNORED_RETURN = new Set(['map', 'filter', 'slice', 'concat', 'trim', 'trimStart', 'trimEnd', 'replace', 'replaceAll', 'toUpperCase', 'toLowerCase', 'flatMap', 'join', 'split', 'indexOf', 'includes', 'startsWith', 'endsWith', 'padStart', 'padEnd', 'charAt', 'substring', 'repeat', 'toFixed', 'toSorted', 'toReversed']);
const NON_INTERACTIVE = new Set(['div', 'span', 'li', 'p', 'section', 'article', 'td', 'tr', 'ul', 'ol', 'img', 'header', 'footer', 'main', 'nav', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const SECRETY = /(token|secret|passw|key|nonce|salt|session|otp)/i;
const LOCAL_URL = /^http:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\]|[^/]*\.(?:local|test|example|invalid|localhost)\b|example\.|www\.w3\.org|schemas\.|purl\.org|json-schema\.org|xmlns|ns\.|java\.sun\.com|maven\.apache\.org)/i;

const kindOf = (file) => (/\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS);
const isLogical = (n) => ts.isBinaryExpression(n) && LOGICAL.has(n.operatorToken.kind);
const unparen = (n) => { while (ts.isParenthesizedExpression(n)) n = n.expression; return n; };

function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h | 0;
}

// Token hashes and their lines, for finding copied code. Comments and spacing do not count.
function tokenize(file, text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, /[jt]sx$/.test(file) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, text);
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const l = [];
  const h = [];
  let line = 0;
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    const at = scanner.getTokenPos();
    while (line + 1 < starts.length && starts[line + 1] <= at) line++;
    l.push(line + 1);
    h.push(hash(scanner.getTokenText()));
  }
  return { l, h };
}

// Cognitive complexity, as SonarSource defines it: +1 for each break in the flow, plus one
// more for each level it is nested in; runs of the same && / || count once.
// With sonar, as SonarJS scores it: a function answers only for its own code (functions inside
// it are scored on their own), and || , ?? and `condition && <element/>` cost nothing.
function complexity(fn, sonar = false) {
  let total = 0;
  let deep = null;
  const nest = (node, level) => ts.forEachChild(node, (c) => walk(c, level));
  const walk = (node, level, elseIf = false) => {
    switch (node.kind) {
      case K.IfStatement: {
        const n = /** @type {ts.IfStatement} */ (node);
        total += elseIf ? 1 : 1 + level;
        if (!elseIf && level >= LIMITS.nesting) deep ??= node;
        walk(n.expression, level);
        walk(n.thenStatement, level + 1);
        if (n.elseStatement) {
          if (ts.isIfStatement(n.elseStatement)) walk(n.elseStatement, level, true);
          else { total += 1; walk(n.elseStatement, level + 1); }
        }
        return;
      }
      case K.ConditionalExpression: {
        const n = /** @type {ts.ConditionalExpression} */ (node);
        total += 1 + level;
        walk(n.condition, level);
        walk(n.whenTrue, level + 1);
        walk(n.whenFalse, level + 1);
        return;
      }
      case K.ForStatement: case K.ForInStatement: case K.ForOfStatement: case K.WhileStatement: case K.DoStatement:
      case K.SwitchStatement: case K.CatchClause:
        total += 1 + level;
        if (level >= LIMITS.nesting) deep ??= node;
        nest(node, level + 1);
        return;
      case K.BreakStatement: case K.ContinueStatement:
        if (/** @type {ts.BreakOrContinueStatement} */ (node).label) total += 1;
        return;
      case K.BinaryExpression:
        if (isLogical(node)) {
          const ops = [];
          const leaves = [];
          const flat = (e) => {
            if (isLogical(e)) { flat(e.left); ops.push(e.operatorToken.kind); flat(e.right); } else leaves.push(e);
          };
          flat(node);
          if (sonar) {
            let shown = node.right;
            while (ts.isParenthesizedExpression(shown)) shown = shown.expression;
            const element = ts.isJsxElement(shown) || ts.isJsxSelfClosingElement(shown) || ts.isJsxFragment(shown);
            const and = K.AmpersandAmpersandToken;
            if (!element) total += ops.filter((k, i) => k === and && ops[i - 1] !== and).length;
          } else total += 1 + ops.filter((k, i) => i && k !== ops[i - 1]).length;
          for (const leaf of leaves) walk(leaf, level);
          return;
        }
        break;
      default:
        if (FUNCTIONS.has(node.kind) && node !== fn) { if (!sonar) nest(node, level + 1); return; }
    }
    nest(node, level);
  };
  if (fn.body) walk(fn.body, 0);
  return { total, deep };
}

function cyclomatic(root) {
  let n = 0;
  const visit = (node) => {
    switch (node.kind) {
      case K.IfStatement: case K.ForStatement: case K.ForInStatement: case K.ForOfStatement: case K.WhileStatement:
      case K.DoStatement: case K.CatchClause: case K.ConditionalExpression: case K.CaseClause: n++; break;
      case K.BinaryExpression: if (isLogical(node)) n++; break;
      default:
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return n;
}

// Is this identifier a use of a variable, rather than a name being declared or a property key?
function isReference(id) {
  const p = id.parent;
  if (!p) return true;
  if ((ts.isPropertyAccessExpression(p) || ts.isQualifiedName(p)) && (/** @type {any} */ (p).name === id || /** @type {any} */ (p).right === id)) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodSignature(p)
    || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p)) && p.name === id) return false;
  if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isClassDeclaration(p) || ts.isTypeParameterDeclaration(p)
    || ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isFunctionExpression(p)) && p.name === id) return false;
  if (ts.isBindingElement(p) && (p.name === id || p.propertyName === id)) return false;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  return true;
}

function analyzeJs(rel, text, { test = false, sonar = false } = {}) {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, kindOf(rel));
  if (/** @type {any} */ (source).parseDiagnostics?.length) {
    const d = /** @type {any} */ (source).parseDiagnostics[0];
    return { error: `${rel}:${source.getLineAndCharacterOfPosition(d.start).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}` };
  }
  const issues = [];
  const at = (p) => source.getLineAndCharacterOfPosition(p);
  const add = (rule, node, message, range = {}) => {
    if (test && !TEST_RULES.has(rule)) return;
    const from = range.start ?? node.getStart(source);
    const a = at(from);
    const b = at(range.end ?? node.getEnd());
    issues.push({ rule, line: a.line + 1, col: a.character, endCol: b.line === a.line ? b.character : undefined, message });
  };
  const src = (n) => n.getText(source);
  const refs = new Map();
  const imports = [];
  const locals = [];
  const strings = new Map();
  let functions = 0;
  let cognitive = 0;
  const underFunction = (n) => { for (let p = n.parent; p; p = p.parent) if (FUNCTIONS.has(p.kind)) return true; return false; };
  const nameOf = (fn) => {
    if (fn.name) return fn.name.getText(source);
    const p = fn.parent;
    if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) return p.name.getText(source);
    return 'This function';
  };
  const exported = (statement) => !!ts.getModifiers?.(statement)?.some((m) => m.kind === K.ExportKeyword || m.kind === K.DeclareKeyword);
  const lineHints = /(^|\/)(scripts?|bin|cli|tools?|e2e)\//.test(rel);

  const visit = (node) => {
    if (ts.isIdentifier(node) && isReference(node)) refs.set(node.text, (refs.get(node.text) ?? 0) + 1);
    switch (node.kind) {
      case K.IfStatement: {
        const n = /** @type {ts.IfStatement} */ (node);
        const chained = ts.isIfStatement(n.parent) && n.parent.elseStatement === n;
        if (!chained) {
          const seen = new Map();
          for (let c = n; c; c = ts.isIfStatement(c.elseStatement) ? c.elseStatement : undefined) {
            const t = src(c.expression);
            if (seen.has(t)) add('identical-conditions', c.expression, `This condition is the same as the one on line ${seen.get(t)}, so this branch can never run.`);
            else seen.set(t, at(c.expression.getStart(source)).line + 1);
            if (!c.elseStatement || !ts.isIfStatement(c.elseStatement)) break;
          }
        }
        if (n.elseStatement && !ts.isIfStatement(n.elseStatement) && src(n.thenStatement).replace(/\s+/g, '') === src(n.elseStatement).replace(/\s+/g, '') && src(n.thenStatement).length > 4) {
          add('duplicate-branch', n.elseStatement, 'Both branches do exactly the same thing.');
        }
        const cond = unparen(n.expression);
        if (ts.isBinaryExpression(cond) && cond.operatorToken.kind === K.EqualsToken && !ts.isParenthesizedExpression(n.expression)) add('assign-in-condition', cond, 'An assignment is used as the condition. Did you mean ===?');
        if (cond.kind === K.TrueKeyword || cond.kind === K.FalseKeyword) add('constant-condition', cond, `The condition is always ${cond.kind === K.TrueKeyword}.`);
        break;
      }
      case K.WhileStatement: case K.DoStatement: {
        const cond = unparen(/** @type {ts.WhileStatement} */ (node).expression);
        if (ts.isBinaryExpression(cond) && cond.operatorToken.kind === K.EqualsToken && !ts.isParenthesizedExpression(/** @type {ts.WhileStatement} */ (node).expression)) add('assign-in-condition', cond, 'An assignment is used as the condition. Did you mean ===?');
        break;
      }
      case K.ConditionalExpression: {
        const p = node.parent;
        const outer = ts.isParenthesizedExpression(p) ? p.parent : p;
        // One report for a whole chain: at the first level that nests, not at every one below it.
        const nestedInOuter = ts.isConditionalExpression(outer) && !(ts.isConditionalExpression(outer.parent) || (ts.isParenthesizedExpression(outer.parent) && ts.isConditionalExpression(outer.parent.parent)));
        if (nestedInOuter) add('nested-ternary', node, 'Conditional expressions are nested. Use if / else or a lookup.');
        break;
      }
      case K.SwitchStatement: {
        const seen = new Set();
        for (const c of /** @type {ts.SwitchStatement} */ (node).caseBlock.clauses) {
          if (!ts.isCaseClause(c)) continue;
          const t = src(c.expression);
          if (seen.has(t)) add('duplicate-case', c.expression, `The case ${t} is already handled above.`);
          seen.add(t);
        }
        break;
      }
      case K.BinaryExpression: {
        const n = /** @type {ts.BinaryExpression} */ (node);
        const op = n.operatorToken.kind;
        const same = src(n.left) === src(n.right) && !/[(`]/.test(src(n.left)) && !/^[\d.'"]/.test(src(n.left));
        const compare = [K.EqualsEqualsEqualsToken, K.ExclamationEqualsEqualsToken, K.EqualsEqualsToken, K.ExclamationEqualsToken, K.LessThanToken, K.GreaterThanToken, K.LessThanEqualsToken, K.GreaterThanEqualsToken].includes(op);
        const isNaNSide = (e) => (ts.isIdentifier(e) && e.text === 'NaN') || (ts.isPropertyAccessExpression(e) && e.name.text === 'NaN' && src(e.expression) === 'Number');
        if (compare && (isNaNSide(n.left) || isNaNSide(n.right))) add('nan-compare', n, 'Nothing is equal to NaN, not even NaN. Use Number.isNaN().');
        // v !== v is how NaN has always been tested for, so that one is left alone. v === v is a slip.
        else if (same && op !== K.ExclamationEqualsEqualsToken && op !== K.ExclamationEqualsToken && (compare || LOGICAL.has(op) || op === K.MinusToken || op === K.SlashToken)) add('self-compare', n, `Both sides of ${n.operatorToken.getText(source)} are the same expression.`);
        if (op === K.EqualsEqualsToken || op === K.ExclamationEqualsToken) {
          const nullish = (e) => e.kind === K.NullKeyword || (ts.isIdentifier(e) && e.text === 'undefined');
          if (!nullish(n.left) && !nullish(n.right)) add('loose-equality', n.operatorToken, `Use ${op === K.EqualsEqualsToken ? '===' : '!=='} instead of ${n.operatorToken.getText(source)}.`);
        }
        if ((op === K.GreaterThanEqualsToken || op === K.LessThanToken) && /^(?:0|0\.0)$/.test(src(n.right)) && /\.(?:length|size)$/.test(src(n.left))) add('collection-size', n, `A length is never negative, so this is always ${op === K.GreaterThanEqualsToken}.`);
        if (op === K.EqualsToken) {
          const left = src(n.left);
          if (/\.(?:innerHTML|outerHTML)$/.test(left) && !ts.isStringLiteral(n.right) && !ts.isNoSubstitutionTemplateLiteral(n.right)) add('innerhtml', n, `Setting ${left.split('.').pop()} from a variable can run script in the page. Use textContent.`);
          if (left === 'process.env.NODE_TLS_REJECT_UNAUTHORIZED' && /^['"`]0['"`]$/.test(src(n.right))) add('tls-disabled', n, 'Certificate checking is turned off for the whole process.');
        }
        break;
      }
      case K.CatchClause: {
        const block = /** @type {ts.CatchClause} */ (node).block;
        if (!block.statements.length && !text.slice(block.getStart(source) + 1, block.getEnd() - 1).trim()) add('empty-catch', block, 'This catch block is empty, so the error disappears. Handle it or say why it is ignored.');
        break;
      }
      case K.Block: case K.SourceFile: case K.CaseClause: case K.DefaultClause: case K.ModuleBlock: {
        const list = /** @type {ts.Block} */ (node).statements ?? /** @type {ts.CaseClause} */ (node).statements;
        for (let i = 0; i < list.length - 1; i++) {
          if ([K.ReturnStatement, K.ThrowStatement, K.BreakStatement, K.ContinueStatement].includes(list[i].kind)) {
            const next = list.slice(i + 1).find((s) => s.kind !== K.FunctionDeclaration && s.kind !== K.EmptyStatement && s.kind !== K.InterfaceDeclaration && s.kind !== K.TypeAliasDeclaration);
            if (next) add('unreachable-code', next, 'This code can never run: the statement above always leaves the block.');
            break;
          }
        }
        break;
      }
      case K.VariableStatement: {
        const n = /** @type {ts.VariableStatement} */ (node);
        if (!(n.declarationList.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) && !exported(n)) add('var-declaration', n.declarationList, 'Use let or const instead of var.', { end: n.declarationList.getStart(source) + 3 });
        if (!exported(n) && !ts.isSourceFile(n.parent) || (!exported(n) && ts.isSourceFile(n.parent))) {
          for (const d of n.declarationList.declarations) if (ts.isIdentifier(d.name) && !d.name.text.startsWith('_')) locals.push({ name: d.name.text, node: d.name, what: 'variable' });
        }
        break;
      }
      case K.FunctionDeclaration: {
        const n = /** @type {ts.FunctionDeclaration} */ (node);
        if (n.name && n.body && !exported(n) && !ts.getModifiers?.(n)?.some((m) => m.kind === K.DefaultKeyword) && !n.name.text.startsWith('_') && n.name.text !== '__atelierProbe') locals.push({ name: n.name.text, node: n.name, what: 'function' });
        break;
      }
      case K.DebuggerStatement: add('debugger', node, 'Remove this debugger statement.'); break;
      case K.ImportDeclaration: {
        const clause = /** @type {ts.ImportDeclaration} */ (node).importClause;
        if (clause) {
          if (clause.name && clause.name.text !== 'React') imports.push({ name: clause.name.text, node: clause.name });
          const b = clause.namedBindings;
          if (b && ts.isNamespaceImport(b)) imports.push({ name: b.name.text, node: b.name });
          else if (b) for (const e of /** @type {ts.NamedImports} */ (b).elements) imports.push({ name: e.name.text, node: e.name });
        }
        break;
      }
      case K.NewExpression: {
        const n = /** @type {ts.NewExpression} */ (node);
        if (ts.isIdentifier(n.expression) && n.expression.text === 'Function' && n.arguments?.length) add('eval', n, 'new Function runs text as code.');
        break;
      }
      case K.ExpressionStatement: {
        const e = unparen(/** @type {ts.ExpressionStatement} */ (node).expression);
        let pure = false;
        if (ts.isCallExpression(e)) {
          if (ts.isPropertyAccessExpression(e.expression)) {
            const receiver = src(e.expression.expression);
            // Class.filter(...) and $.map(...) are libraries that may act when called.
            pure = IGNORED_RETURN.has(e.expression.name.text) && !/^(?:this|super)$/.test(receiver) && !/^[A-Z$]/.test(receiver);
          }
          pure ||= /^(?:Object\.(?:keys|values|entries)|Math\.\w+|JSON\.stringify)$/.test(src(e.expression));
        }
        if (pure) add('ignored-return', e, `The result of ${src(/** @type {ts.CallExpression} */ (e).expression).split('.').pop()}() is not used, and the call changes nothing.`);
        break;
      }
      case K.CallExpression: {
        const n = /** @type {ts.CallExpression} */ (node);
        const callee = src(n.expression);
        if (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'map' && /x$/.test(rel) && n.arguments[0] && (ts.isArrowFunction(n.arguments[0]) || ts.isFunctionExpression(n.arguments[0]))) {
          const fn = /** @type {ts.ArrowFunction} */ (n.arguments[0]);
          let out = ts.isBlock(fn.body) ? fn.body.statements.filter(ts.isReturnStatement).at(-1)?.expression : fn.body;
          out = out && unparen(out);
          if (out && ts.isJsxFragment(out)) add('jsx-missing-key', out, 'A fragment cannot have a key. Use <Fragment key={...}> in a list.');
          else if (out && (ts.isJsxElement(out) || ts.isJsxSelfClosingElement(out))) {
            const open = ts.isJsxElement(out) ? out.openingElement : out;
            if (!open.attributes.properties.some((a) => ts.isJsxSpreadAttribute(a) || (ts.isJsxAttribute(a) && a.name.getText(source) === 'key'))) add('jsx-missing-key', open.tagName, 'Each item in a list needs a unique key prop.');
          }
        }
        if (/^\w+\.(?:setHeader|header|set|append)$/.test(callee) && n.arguments[0] && /^['"]access-control-allow-origin['"]$/i.test(src(n.arguments[0])) && n.arguments[1] && /^['"]\*['"]$/.test(src(n.arguments[1]))) add('cors-wildcard', n, 'Access-Control-Allow-Origin: * lets any website read responses.');
        const first = n.arguments[0];
        const dynamic = (e) => !!e && (ts.isTemplateExpression(e) || (ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken && (!ts.isStringLiteral(e.left) || !ts.isStringLiteral(e.right))) || ts.isIdentifier(e) || ts.isCallExpression(e));
        // A constant (TIMEOUT, a number) cannot carry input, so it does not make a query unsafe.
        const fixed = (e) => ts.isNumericLiteral(e) || ts.isStringLiteral(e) || (ts.isIdentifier(e) && /^[A-Z][A-Z0-9_]*$/.test(e.text)) || (ts.isPropertyAccessExpression(e) && /^[A-Z][A-Z0-9_]*$/.test(e.name.text));
        const dynamicText = (e) => !!e && ((ts.isTemplateExpression(e) && e.templateSpans.some((sp) => !fixed(sp.expression)))
          || (ts.isBinaryExpression(e) && e.operatorToken.kind === K.PlusToken && !(fixed(e.left) && fixed(e.right))));
        if (callee === 'eval') add('eval', n, 'eval runs text as code.');
        else if ((callee === 'setTimeout' || callee === 'setInterval') && first && (ts.isStringLiteral(first) || ts.isTemplateExpression(first))) add('eval', first, `${callee} with a string runs it as code. Pass a function.`);
        else if (dynamic(first) && (/^(?:cp|child_?process|childProcess)\.(?:exec|execSync)$/.test(callee) || (/^(?:exec|execSync)$/.test(callee) && /child_process/.test(text)))) add('command-injection', n, 'The command is built from variable text. Use execFile with an argument list.');
        else if (/\b(?:spawn|spawnSync|execFile|execFileSync)$/.test(callee) && n.arguments.some((a) => ts.isObjectLiteralExpression(a) && /shell\s*:\s*true/.test(src(a)))) add('shell-command', n, 'The command runs through a shell.');
        else if (/\.(?:query|execute|raw|queryRaw|\$queryRawUnsafe|\$executeRawUnsafe)$/.test(callee) && dynamicText(first) && !ts.isIdentifier(unparen(first))) add('sql-injection', first, 'The query is built by joining text. Use placeholders and pass the values separately.');
        else if (/(?:^|\.)create(?:Hash|Hmac)$/.test(callee) && first && /^['"](?:md5|sha1|md4)['"]$/i.test(src(first))) add('weak-hash', first, `${src(first).replace(/['"]/g, '')} is not safe for passwords or signatures.`);
        else if (callee === 'Math.random') {
          let name = null;
          for (let p = n.parent, i = 0; p && i < 4 && !name; p = p.parent, i++) {
            if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name) name = p.name.getText(source);
            else if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.EqualsToken) name = src(p.left);
          }
          if (name && SECRETY.test(name)) add('insecure-random', n, `Math.random is predictable, and the result goes into "${name}". Use crypto.randomBytes.`);
        } else if (/^document\.write(?:ln)?$/.test(callee) || /\.insertAdjacentHTML$/.test(callee)) add('innerhtml', n, 'Writing HTML from text can run script in the page.');
        else if (!lineHints && /^console\.(?:log|debug|trace|dir)$/.test(callee)) add('console-log', n, `Remove this ${callee} call, or use the project logger.`);
        break;
      }
      case K.JsxSelfClosingElement: case K.JsxOpeningElement: {
        const n = /** @type {ts.JsxOpeningLikeElement} */ (node);
        const tag = n.tagName.getText(source);
        const attrs = n.attributes.properties;
        const has = (name) => attrs.some((a) => ts.isJsxAttribute(a) && a.name.getText(source) === name);
        const spread = attrs.some((a) => ts.isJsxSpreadAttribute(a));
        const value = (name) => { const a = attrs.find((x) => ts.isJsxAttribute(x) && x.name.getText(source) === name); return a && ts.isJsxAttribute(a) && a.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : null; };
        if (tag === 'img' && !has('alt') && !spread) add('jsx-img-alt', n.tagName, '<img> needs an alt attribute: a description, or alt="" if it is decoration.');
        if (tag === 'a' && value('target') === '_blank' && !spread && !/noopener/.test(value('rel') ?? '') && !(has('rel') && value('rel') === null)) add('target-blank', n, 'target="_blank" without rel="noopener noreferrer" lets the new page control this one.');
        if (NON_INTERACTIVE.has(tag) && has('onClick') && !spread && !has('role') && !has('tabIndex') && !has('onKeyDown') && !has('onKeyUp') && !has('onKeyPress') && !has('aria-hidden')) add('jsx-click-key', n.tagName, `<${tag}> has onClick but cannot be reached or used with the keyboard. Use a <button>.`);
        break;
      }
      case K.RegularExpressionLiteral:
        // A group that repeats inside, and is itself repeated: (a+)+, (.*)*, (\\w+\\s?)*
        if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/.test(node.getText(source))) add('regex-redos', node, 'A repeated group inside a repeated group can take exponential time on crafted input.');
        break;
      case K.JsxAttribute:
        if (/** @type {ts.JsxAttribute} */ (node).name.getText(source) === 'dangerouslySetInnerHTML') add('innerhtml', node, 'dangerouslySetInnerHTML inserts unescaped HTML.');
        break;
      case K.PropertyAssignment: {
        const n = /** @type {ts.PropertyAssignment} */ (node);
        if (n.name.getText(source) === 'origin' && /^['"]\*['"]$/.test(src(n.initializer)) && /cors/i.test(text)) add('cors-wildcard', n, 'origin: "*" lets any website read responses.');
        if (n.name.getText(source) === 'rejectUnauthorized' && n.initializer.kind === K.FalseKeyword) add('tls-disabled', n, 'rejectUnauthorized: false turns certificate checking off.');
        break;
      }
      case K.StringLiteral: case K.NoSubstitutionTemplateLiteral: {
        const n = /** @type {ts.StringLiteral} */ (node);
        const p = n.parent;
        const plain = ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p) || ts.isLiteralTypeNode(p) || ts.isJsxAttribute(p) || ts.isCaseClause(p)
          || (ts.isPropertyAssignment(p) && p.name === n) || (ts.isElementAccessExpression(p));
        if (/^http:\/\/[^\s/]/i.test(n.text) && !LOCAL_URL.test(n.text) && !plain) add('http-url', n, 'Use https:// instead of http://.');
        if (!plain && ts.isStringLiteral(n) && n.text.length >= LIMITS.stringLength && !/\s{2,}|\n/.test(n.text)) strings.set(n.text, [...(strings.get(n.text) ?? []), n]);
        break;
      }
      default:
    }
    if (FUNCTIONS.has(node.kind) && !underFunction(node)) {
      const fn = /** @type {ts.FunctionLikeDeclaration} */ (node);
      if (fn.body) {
        functions++;
        const name = nameOf(fn);
        const c = complexity(fn, sonar);
        cognitive += c.total;
        const where = fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn);
        const range = where === fn ? { end: fn.getStart(source) + 1 } : {};
        if (c.total > LIMITS.cognitive) add('cognitive-complexity', where, `${name} has a cognitive complexity of ${c.total}, over the allowed ${LIMITS.cognitive}.`, range);
        if (c.deep) add('deep-nesting', c.deep, `This is nested more than ${LIMITS.nesting} levels deep.`, { end: c.deep.getStart(source) + 5 });
        const lines = at(fn.getEnd()).line - at(fn.getStart(source)).line + 1;
        if (lines > LIMITS.lines) add('function-length', where, `${name} is ${lines} lines long, over the allowed ${LIMITS.lines}.`, range);
        const params = fn.parameters.filter((p) => !(ts.isIdentifier(p.name) && p.name.text === 'this')).length;
        if (params > LIMITS.params) add('too-many-params', where, `${name} takes ${params} parameters, over the allowed ${LIMITS.params}.`, range);
      }
    }
    // Sonar also scores each function written inside another; the outer one no longer includes it.
    if (sonar && FUNCTIONS.has(node.kind) && underFunction(node) && /** @type {ts.FunctionLikeDeclaration} */ (node).body) {
      const fn = /** @type {ts.FunctionLikeDeclaration} */ (node);
      const c = complexity(fn, true);
      cognitive += c.total;
      const where = fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn);
      if (c.total > LIMITS.cognitive) add('cognitive-complexity', where, `${nameOf(fn)} has a cognitive complexity of ${c.total}, over the allowed ${LIMITS.cognitive}.`, where === fn ? { end: fn.getStart(source) + 1 } : {});
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  for (const i of imports) if (!refs.has(i.name)) add('unused-import', i.node, `"${i.name}" is imported but never used.`);
  for (const l of locals) if (!refs.has(l.name) && !test) add('unused-variable', l.node, `The ${l.what} "${l.name}" is never used.`);
  for (const [value, nodes] of strings) {
    if (nodes.length >= LIMITS.stringTimes) add('duplicate-string', nodes[0], `The text "${value.slice(0, 30)}${value.length > 30 ? '…' : ''}" appears ${nodes.length} times. Use a constant.`);
  }

  // Comments: open TODOs, and code that was commented out instead of deleted.
  const lines = text.split('\n');
  const codeLine = /(?:;\s*$|[{}(\[]\s*$|^\s*[})\]]|=>|^\s*(?:const|let|var|return|import|export|await|throw|if|for|while|function|class|else)\b|^\s*[\w$.]+\s*=\s*\S|^\s*[\w$.]+\([^)]*\)\s*;?\s*$)/;
  const comment = (l) => /^\s*\/\/(?!\/)/.test(l) && !/^\s*\/\/\s*(?:eslint|tslint|@ts-|prettier|istanbul|c8|region|endregion|#|\?|atelier|noqa)/.test(l);
  for (let i = 0; i < lines.length; i++) {
    const todo = /(?:\/\/|\/\*|^\s*\*)\s*.*?\b(TODO|FIXME|XXX|HACK)\b/.exec(lines[i]);
    if (todo) add('todo', source, `${todo[1]}: ${lines[i].slice(todo.index).replace(/^(?:\/\/|\/\*|\*)\s*/, '').slice(0, 80)}`, { start: source.getPositionOfLineAndCharacter(i, Math.max(0, todo.index)), end: source.getPositionOfLineAndCharacter(i, lines[i].length) });
    if (!comment(lines[i]) || !codeLine.test(lines[i].replace(/^\s*\/\/ ?/, ''))) continue;
    // A run of comment lines that each look like code, which also parses as code.
    let j = i;
    while (j < lines.length && comment(lines[j]) && codeLine.test(lines[j].replace(/^\s*\/\/ ?/, ''))) j++;
    const body = lines.slice(i, j).map((l) => l.replace(/^\s*\/\/ ?/, '')).join('\n');
    const parsed = ts.createSourceFile('c.ts', body, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    if (!(/** @type {any} */ (parsed).parseDiagnostics?.length) && parsed.statements.length) {
      add('commented-code', source, 'This comment is code. Delete it; version control remembers.', { start: source.getPositionOfLineAndCharacter(i, lines[i].indexOf('//')), end: source.getPositionOfLineAndCharacter(j - 1, lines[j - 1].length) });
    }
    i = j - 1;
  }

  const tokens = tokenize(rel, text);
  const codeLines = [...new Set(tokens.l)];
  if (!test && codeLines.length > LIMITS.fileLines) add('file-length', source, `This file has ${codeLines.length} lines of code, over the allowed ${LIMITS.fileLines}.`, { start: 0, end: 1 });
  return { issues, tokens, codeLines, functions, cognitive, cyclomatic: cyclomatic(source) };
}

module.exports = { analyzeJs, tokenize, hash, LIMITS };
