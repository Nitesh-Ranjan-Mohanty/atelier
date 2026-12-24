// An outline for files that no language server reads: headings, functions and classes found by their
// shape. Rougher than a server, but it works for Markdown, Python, shell, Dockerfiles, YAML and the
// rest when nothing is installed. Pure, so it can be tested without an editor.
import { languageKey } from './languages.mjs';

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'with', 'function', 'new', 'await', 'typeof', 'super']);

/**
 * @param {string} path
 * @param {string} text
 * @returns {{ name: string, kind: string, line: number, col: number, depth: number }[]} lines from 1
 */
export function fallbackSymbols(path, text) {
  const key = languageKey(path);
  const parse = PARSERS[key] ?? PARSERS[GROUP[key]];
  if (!parse) return [];
  const out = [];
  let fenced = false;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < 2000; i++) {
    const line = lines[i];
    if (key === 'md' || key === 'markdown') {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) continue;
    }
    const found = parse(line, i + 1, lines);
    if (found) out.push({ line: i + 1, col: 0, depth: 0, ...found });
  }
  return nest(out, key);
}

const indentOf = (line) => /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length;

// Depth from indentation: a symbol indented more than the one before is inside it.
function nest(list, key) {
  if (key === 'md' || key === 'markdown' || list.some((s) => s.fixedDepth)) return list.map(({ indent, fixedDepth, ...s }) => ({ ...s, depth: fixedDepth ?? s.depth }));
  const stack = [];
  return list.map(({ indent = 0, fixedDepth, ...s }) => {
    while (stack.length && stack.at(-1) >= indent) stack.pop();
    const depth = stack.length;
    stack.push(indent);
    return { ...s, depth };
  });
}

const GROUP = {
  mjs: 'js', cjs: 'js', jsx: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', markdown: 'md', yml: 'yaml', bash: 'sh', zsh: 'sh',
  kt: 'java', cs: 'java', scala: 'java', swift: 'java', php: 'java', dart: 'java', rb: 'rb', mk: 'makefile', ini: 'toml', cfg: 'toml', conf: 'toml',
  scss: 'css', less: 'css', tf: 'hcl', tfvars: 'hcl',
};

const PARSERS = {
  md: (line) => {
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    return m && { name: m[2], kind: 'Heading', fixedDepth: m[1].length - 1 };
  },
  py: (line) => {
    const m = /^(\s*)(?:async\s+)?(class|def)\s+(\w+)/.exec(line);
    return m && { name: m[3], kind: m[2] === 'class' ? 'Class' : 'Function', indent: indentOf(m[1]) };
  },
  js: (line) => {
    let m = /^(\s*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(class|interface|enum|namespace|type)\s+(\w+)/.exec(line);
    if (m) return { name: m[3], kind: { class: 'Class', interface: 'Interface', enum: 'Enum', namespace: 'Namespace', type: 'Interface' }[m[2]], indent: indentOf(m[1]) };
    m = /^(\s*)(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/.exec(line);
    if (m) return { name: m[2], kind: 'Function', indent: indentOf(m[1]) };
    m = /^(\s*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>/.exec(line)
      ?? /^(\s*)(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?function/.exec(line);
    if (m) return { name: m[2], kind: 'Function', indent: indentOf(m[1]) };
    // A method: indented, a name and a parameter list, and an opening brace.
    m = /^(\s+)(?:public\s+|private\s+|protected\s+|static\s+|async\s+|get\s+|set\s+|readonly\s+)*(\w+)\s*\([^)]*\)\s*(?::\s*[\w<>[\],\s|]+)?\s*\{\s*$/.exec(line);
    if (m && !KEYWORDS.has(m[2])) return { name: m[2], kind: 'Method', indent: indentOf(m[1]) };
    return null;
  },
  go: (line) => {
    let m = /^func\s+\(\s*\w*\s*\*?(\w+)[^)]*\)\s*(\w+)/.exec(line);
    if (m) return { name: `${m[1]}.${m[2]}`, kind: 'Method', fixedDepth: 0 };
    m = /^func\s+(\w+)/.exec(line);
    if (m) return { name: m[1], kind: 'Function', fixedDepth: 0 };
    m = /^type\s+(\w+)\s+(struct|interface)/.exec(line);
    return m && { name: m[1], kind: m[2] === 'struct' ? 'Struct' : 'Interface', fixedDepth: 0 };
  },
  rs: (line) => {
    const m = /^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|impl|mod|type)\s+(?:<[^>]*>\s*)?([\w:]+(?:<[^>{]*>)?)/.exec(line);
    return m && { name: m[3], kind: { fn: 'Function', struct: 'Struct', enum: 'Enum', trait: 'Interface', impl: 'Class', mod: 'Module', type: 'Interface' }[m[2]], indent: indentOf(m[1]) };
  },
  java: (line) => {
    let m = /^(\s*)(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|data|partial|export)\s+)*(class|interface|enum|record|struct|object|trait|protocol|extension)\s+(\w+)/.exec(line);
    if (m) return { name: m[3], kind: m[2] === 'interface' || m[2] === 'trait' || m[2] === 'protocol' ? 'Interface' : m[2] === 'enum' ? 'Enum' : 'Class', indent: indentOf(m[1]) };
    m = /^(\s*)(?:(?:public|private|protected|internal|static|final|abstract|override|open|suspend|async)\s+)*(?:fun|func|function|def|void|[\w<>[\],?]+)\s+(\w+)\s*\([^;]*\)?\s*(?:\{|=|:|->|where)?\s*$/.exec(line);
    if (m && !KEYWORDS.has(m[2]) && /\b(?:fun|func|function|def|void|public|private|protected|internal|static)\b/.test(line)) return { name: m[2], kind: 'Method', indent: indentOf(m[1]) };
    return null;
  },
  rb: (line) => {
    const m = /^(\s*)(class|module|def)\s+([\w.:]+)/.exec(line);
    return m && { name: m[3], kind: m[2] === 'def' ? 'Method' : m[2] === 'class' ? 'Class' : 'Module', indent: indentOf(m[1]) };
  },
  sh: (line) => {
    const m = /^\s*(?:function\s+([\w:-]+)|([\w:-]+)\s*\(\)\s*\{?)/.exec(line);
    return m && { name: m[1] ?? m[2], kind: 'Function', fixedDepth: 0 };
  },
  yaml: (line) => {
    const m = /^( {0,2})([\w."'/-][^:#]*?):(?:\s|$)/.exec(line);
    return m && { name: m[2].replace(/^["']|["']$/g, ''), kind: 'Key', fixedDepth: m[1].length ? 1 : 0 };
  },
  toml: (line) => {
    const m = /^\s*\[\[?([^\]]+)\]\]?/.exec(line);
    return m && { name: m[1].trim(), kind: 'Module', fixedDepth: 0 };
  },
  css: (line) => {
    const m = /^([^\s@/}][^{}]*?)\s*\{\s*$/.exec(line);
    return m && { name: m[1], kind: 'Class', fixedDepth: 0 };
  },
  hcl: (line) => {
    const m = /^(resource|data|variable|output|module|provider|locals|terraform)\b\s*((?:"[^"]*"\s*)*)/.exec(line);
    return m && { name: `${m[1]} ${m[2].replace(/"/g, '').trim()}`.trim(), kind: 'Module', fixedDepth: 0 };
  },
  dockerfile: (line) => {
    const m = /^FROM\s+\S+(?:\s+AS\s+(\w[\w.-]*))?/i.exec(line);
    return m && { name: m[1] ? `stage ${m[1]}` : line.replace(/^FROM\s+/i, 'from '), kind: 'Module', fixedDepth: 0 };
  },
  makefile: (line) => {
    const m = /^([A-Za-z0-9_.%/-]+)\s*:(?![=:])/.exec(line);
    return m && !m[1].startsWith('.') ? { name: m[1], kind: 'Function', fixedDepth: 0 } : null;
  },
  sql: (line) => {
    const m = /^\s*create\s+(?:or\s+replace\s+)?(table|view|function|procedure|index|type|trigger)\s+(?:if\s+not\s+exists\s+)?([\w."]+)/i.exec(line);
    return m && { name: m[2], kind: m[1].toLowerCase() === 'table' ? 'Struct' : 'Function', fixedDepth: 0 };
  },
};
PARSERS.php = PARSERS.java;
