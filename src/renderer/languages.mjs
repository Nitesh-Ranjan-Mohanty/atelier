// Which language a file is, and how its text is coloured. CodeMirror's own packages cover the web
// languages, Go, Python, SQL and YAML; the rest are small stream tokenizers written here, so a file
// in Rust, Java, C, C#, shell, TOML or a Dockerfile is coloured and can be commented with Ctrl+/.
import { StreamLanguage } from '@codemirror/language';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { go } from '@codemirror/lang-go';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { sql } from '@codemirror/lang-sql';

const words = (text = '') => new Set(text.split(/\s+/).filter(Boolean));
const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*(?:\.(?!\.)[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z]*/;
const IDENT = /^[A-Za-z_$][\w$]*/;
const OPERATOR = /^[+\-*/%=<>!&|^~?:@]+/;

/**
 * One tokenizer for the C family. What differs between the languages is data: words, comment
 * markers, and a few extras such as #directives, @annotations and Rust's lifetimes.
 * @param {{ name: string, keywords: string, types?: string, atoms?: string, line?: string[], block?: boolean,
 *   triple?: boolean, directives?: boolean, annotations?: boolean, lifetimes?: boolean, macros?: boolean,
 *   attributes?: boolean, dollar?: boolean, backtick?: boolean, ci?: boolean }} c
 */
export function clike(c) {
  const keywords = words(c.keywords);
  const types = words(c.types);
  const atoms = words(c.atoms ?? 'true false null');
  const lines = c.line ?? ['//'];
  const fold = (w) => (c.ci ? w.toLowerCase() : w);
  return StreamLanguage.define({
    name: c.name,
    startState: () => ({ block: false, raw: null }),
    token(stream, state) {
      if (state.block) {
        const end = stream.string.indexOf('*/', stream.pos);
        if (end < 0) stream.skipToEnd();
        else { stream.pos = end + 2; state.block = false; }
        return 'comment';
      }
      if (state.raw) {
        const end = stream.string.indexOf(state.raw, stream.pos);
        if (end < 0) stream.skipToEnd();
        else { stream.pos = end + state.raw.length; state.raw = null; }
        return 'string';
      }
      if (stream.eatSpace()) return null;
      if (c.block !== false && stream.match('/*')) {
        state.block = true;
        const end = stream.string.indexOf('*/', stream.pos);
        if (end >= 0) { stream.pos = end + 2; state.block = false; } else stream.skipToEnd();
        return 'comment';
      }
      for (const marker of lines) if (stream.match(marker)) { stream.skipToEnd(); return 'comment'; }
      if (c.triple && (stream.match('"""') || stream.match("'''"))) {
        state.raw = stream.string.slice(stream.pos - 3, stream.pos);
        return 'string';
      }
      if (c.directives && stream.sol() && stream.match(/^#\s*\w+/)) { stream.skipToEnd(); return 'meta'; }
      if (c.attributes && stream.match(/^#!?\[[^\]]*\]/)) return 'meta';
      if (c.annotations && stream.match(/^@[A-Za-z_][\w.]*/)) return 'meta';
      if (c.lifetimes && stream.match(/^'(?:\\.|[^'\\])'/)) return 'string';
      if (c.lifetimes && stream.match(/^'\w+/)) return 'atom';
      if (c.dollar && stream.match(/^\$\w+/)) return 'variableName.special';
      if (stream.match(NUMBER)) return 'number';
      for (const quote of c.backtick ? ['"', "'", '`'] : ['"', "'"]) {
        if (!stream.match(quote)) continue;
        let escaped = false;
        for (let ch = stream.next(); ch != null; ch = stream.next()) {
          if (ch === quote && !escaped) break;
          escaped = !escaped && ch === '\\';
        }
        return 'string';
      }
      if (stream.match(IDENT)) {
        const raw = stream.current();
        const word = fold(raw);
        if (c.macros && stream.peek() === '!' && stream.string[stream.pos + 1] !== '=') return 'macroName';
        if (keywords.has(word)) return 'keyword';
        if (atoms.has(word)) return 'atom';
        if (types.has(raw)) return 'typeName';
        if (/^[A-Z][A-Z0-9_]+$/.test(raw)) return 'constant';
        if (/^[A-Z]/.test(raw)) return 'typeName'; // Foo, and the one letter of a generic T
        return stream.match(/^\s*\(/, false) ? 'variableName.function' : 'variableName';
      }
      if (stream.match(OPERATOR)) return 'operator';
      stream.next();
      return 'punctuation';
    },
    languageData: {
      commentTokens: { line: lines[0], block: c.block === false ? undefined : { open: '/*', close: '*/' } },
      closeBrackets: { brackets: ['(', '[', '{', "'", '"'] },
    },
  });
}

// A language whose lines are mostly decided by what they start with, or by '#' comments.
function simple(name, token, languageData = {}) {
  return StreamLanguage.define({ name, startState: () => ({ raw: null }), token, languageData: { commentTokens: { line: '#' }, ...languageData } });
}

// Strings that end at their closing quote on the same line; returns false when there is no quote.
function quoted(stream) {
  const quote = stream.peek();
  if (quote !== '"' && quote !== "'") return false;
  stream.next();
  let escaped = false;
  for (let ch = stream.next(); ch != null; ch = stream.next()) {
    if (ch === quote && !(escaped && quote === '"')) break;
    escaped = !escaped && ch === '\\';
  }
  return true;
}

const SHELL_KEYWORDS = words('if then else elif fi for while until do done case esac in function select time local export return exit break continue readonly declare typeset unset source alias eval exec trap set shift');
const SHELL_BUILTINS = words('echo cd pwd printf read test true false cat grep sed awk find xargs sort uniq head tail cut tr wc ls cp mv rm mkdir rmdir chmod chown curl wget tar git make npm node python python3 go docker kubectl');

const shell = simple('shell', (stream) => {
  if (stream.eatSpace()) return null;
  if (stream.match(/^#.*/)) return 'comment';
  if (stream.match(/^\$\{[^}]*\}|^\$\(\(?|^\$[\w@*#?$!-]+/)) return 'variableName.special';
  if (quoted(stream)) return 'string';
  if (stream.match(/^--?[A-Za-z][\w-]*/)) return 'attributeName';
  if (stream.match(/^\d+(?![\w.-])/)) return 'number';
  if (stream.match(/^[A-Za-z_][\w.-]*(?==)/)) return 'propertyName';
  if (stream.match(/^[A-Za-z_][\w.-]*/)) {
    const word = stream.current();
    return SHELL_KEYWORDS.has(word) ? 'keyword' : SHELL_BUILTINS.has(word) ? 'variableName.standard' : 'variableName';
  }
  if (stream.match(/^[|&;<>]+|^[=!]=?/)) return 'operator';
  stream.next();
  return 'punctuation';
});

const RUBY_KEYWORDS = words('alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor private protected public lambda proc raise puts');
const ruby = simple('ruby', (stream, state) => {
  if (state.raw) {
    if (stream.sol() && stream.match(/^=end\b.*/)) state.raw = null;
    else stream.skipToEnd();
    return 'comment';
  }
  if (stream.sol() && stream.match(/^=begin\b.*/)) { state.raw = '=end'; return 'comment'; }
  if (stream.eatSpace()) return null;
  if (stream.match(/^#.*/)) return 'comment';
  if (quoted(stream) || stream.match(/^`[^`]*`/)) return 'string';
  if (stream.match(/^:(?:"[^"]*"|[A-Za-z_]\w*[?!=]?)/)) return 'atom';
  if (stream.match(/^@{1,2}\w+|^\$\w+/)) return 'variableName.special';
  if (stream.match(NUMBER)) return 'number';
  if (stream.match(/^[A-Za-z_]\w*[?!]?/)) {
    const word = stream.current();
    if (RUBY_KEYWORDS.has(word)) return 'keyword';
    if (/^(?:true|false|nil)$/.test(word)) return 'atom';
    return /^[A-Z]/.test(word) ? 'typeName' : 'variableName';
  }
  if (stream.match(OPERATOR)) return 'operator';
  stream.next();
  return 'punctuation';
});

const toml = simple('toml', (stream, state) => {
  if (state.raw) {
    const end = stream.string.indexOf(state.raw, stream.pos);
    if (end < 0) stream.skipToEnd();
    else { stream.pos = end + 3; state.raw = null; }
    return 'string';
  }
  if (stream.sol() && stream.match(/^\s*\[\[?[^\]]*\]\]?/)) return 'heading';
  if (stream.eatSpace()) return null;
  if (stream.match(/^#.*/)) return 'comment';
  if (stream.sol() && stream.match(/^(?:"[^"]*"|'[^']*'|[\w.-])+(?=\s*=)/)) return 'propertyName';
  if (stream.match('"""') || stream.match("'''")) { state.raw = stream.string.slice(stream.pos - 3, stream.pos); return 'string'; }
  if (quoted(stream)) return 'string';
  if (stream.match(/^(?:true|false)\b/)) return 'atom';
  if (stream.match(/^\d{4}-\d\d-\d\d[T\d:.Z+-]*|^[+-]?(?:inf|nan)\b/)) return 'number';
  if (stream.match(NUMBER)) return 'number';
  stream.next();
  return 'punctuation';
});

const ini = simple('ini', (stream) => {
  if (stream.sol() && stream.eatSpace()) return null;
  if (stream.sol() && stream.match(/^[#;].*/)) return 'comment';
  if (stream.sol() && stream.match(/^\[[^\]]*\]/)) return 'heading';
  if (stream.sol() && stream.match(/^(?:export\s+)?[\w.\-:]+(?=\s*[=:])/)) return 'propertyName';
  if (stream.eatSpace()) return null;
  if (quoted(stream)) return 'string';
  if (stream.match(/^\$\{?\w+\}?/)) return 'variableName.special';
  if (stream.match(/^(?:true|false|yes|no|on|off)\b/i)) return 'atom';
  if (stream.match(NUMBER)) return 'number';
  stream.next();
  return null;
}, { commentTokens: { line: '#' } });

const DOCKER = words('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL MAINTAINER');
const dockerfile = simple('dockerfile', (stream) => {
  if (stream.sol() && stream.match(/^\s*#.*/)) return 'comment';
  if (stream.eatSpace()) return null;
  if (stream.sol() && stream.match(/^[A-Za-z]+/)) return DOCKER.has(stream.current().toUpperCase()) ? 'keyword' : 'variableName';
  if (stream.match(/^\$\{[^}]*\}|^\$\w+/)) return 'variableName.special';
  if (quoted(stream)) return 'string';
  if (stream.match(/^--[\w-]+/)) return 'attributeName';
  if (stream.match(/^\bAS\b/i)) return 'keyword';
  if (stream.match(NUMBER)) return 'number';
  stream.next();
  return null;
});

const MAKE = words('include sinclude -include ifeq ifneq ifdef ifndef else endif define endef export unexport override vpath');
const makefile = simple('makefile', (stream) => {
  if (stream.eatSpace()) return null;
  if (stream.match(/^#.*/)) return 'comment';
  if (stream.sol() && stream.match(/^[^\s:=#]+(?:\s+[^\s:=#]+)*(?=\s*::?(?!=))/)) return 'variableName.definition';
  if (stream.match(/^\$[({][^)}]*[)}]|^\$[@<^?*%+|]/)) return 'variableName.special';
  if (quoted(stream)) return 'string';
  if (stream.match(/^[A-Za-z_.-][\w.-]*/)) return MAKE.has(stream.current()) ? 'keyword' : 'variableName';
  if (stream.match(/^[:?+]?=|^::?/)) return 'operator';
  stream.next();
  return null;
});

const LUA = words('and break do else elseif end for function goto if in local nil not or repeat return then until while');
const lua = simple('lua', (stream, state) => {
  if (state.raw) {
    const end = stream.string.indexOf(state.raw, stream.pos);
    if (end < 0) stream.skipToEnd();
    else { stream.pos = end + state.raw.length; state.raw = null; }
    return 'comment';
  }
  if (stream.eatSpace()) return null;
  const long = stream.match(/^--\[(=*)\[/);
  if (long) { state.raw = `]${long[1]}]`; const end = stream.string.indexOf(state.raw, stream.pos); if (end >= 0) { stream.pos = end + state.raw.length; state.raw = null; } else stream.skipToEnd(); return 'comment'; }
  if (stream.match(/^--.*/)) return 'comment';
  if (quoted(stream)) return 'string';
  if (stream.match(NUMBER)) return 'number';
  if (stream.match(/^[A-Za-z_]\w*/)) return LUA.has(stream.current()) ? 'keyword' : /^(?:true|false)$/.test(stream.current()) ? 'atom' : 'variableName';
  if (stream.match(OPERATOR)) return 'operator';
  stream.next();
  return 'punctuation';
}, { commentTokens: { line: '--' } });

// Mermaid diagrams: the first word says which kind, then arrows, words in quotes and the few words each kind has of its own.
const MERMAID_KINDS = /^(?:graph|flowchart(?:-elk)?|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4\w+|sankey(?:-beta)?|xychart(?:-beta)?|block(?:-beta)?|packet(?:-beta)?|architecture(?:-beta)?|kanban|radar-beta|treemap(?:-beta)?)\b/;
const MERMAID_WORDS = words('subgraph end direction participant actor autonumber activate deactivate note Note over of left right loop alt else opt par and critical option break rect title section class classDef style linkStyle click call href state branch checkout commit merge cherry-pick tag id type dateFormat axisFormat excludes todayMarker tickInterval accTitle accDescr showData root');
const mermaid = simple('mermaid', (stream, state) => {
  if (stream.eatSpace()) return null;
  if (stream.match(/^%%.*/)) return 'comment';
  if (!state.raw && stream.match(MERMAID_KINDS)) { state.raw = true; return 'keyword'; }
  if (quoted(stream)) return 'string';
  if (stream.match(/^(?:<?[-=.ox]*(?:--+|==+|-\.+-)[>xo]?|[-=]+[>xo)]+|\}o--o?\{?|\|\|--o?\{|\|o--)/)) return 'operator';
  if (stream.match(/^\d[\d.:-]*\w*/)) return 'number';
  if (stream.match(/^[A-Za-z_]\w*(?:-[A-Za-z_]\w*)*/)) return MERMAID_WORDS.has(stream.current()) ? 'keyword' : 'variableName';
  if (stream.match(/^[[\](){}|]+/)) return 'bracket';
  stream.next();
  return 'punctuation';
}, { commentTokens: { line: '%%' } });

// Unified diffs and patches: added and removed lines are told apart by their first character.
const diff = StreamLanguage.define({
  name: 'diff',
  token(stream) {
    const first = stream.sol() ? stream.peek() : null;
    if (first === null) { stream.skipToEnd(); return null; }
    const line = stream.string;
    stream.skipToEnd();
    if (/^(?:\+\+\+|---|diff |index |new file|deleted file|similarity|rename )/.test(line)) return 'meta';
    if (first === '@') return 'heading';
    if (first === '+') return 'inserted';
    if (first === '-') return 'deleted';
    return null;
  },
});

const C_LIKE = {
  rust: clike({ name: 'rust', lifetimes: true, macros: true, attributes: true, keywords: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while union', types: 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box Rc Arc', atoms: 'true false None Some Ok Err' }),
  java: clike({ name: 'java', annotations: true, triple: true, keywords: 'abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try var void volatile while record sealed permits yield', types: 'boolean byte char double float int long short String Object Integer Long List Map Set' }),
  c: clike({ name: 'c', directives: true, keywords: 'auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while', types: 'void char short int long float double signed unsigned size_t bool FILE', atoms: 'true false NULL' }),
  cpp: clike({ name: 'cpp', directives: true, triple: false, keywords: 'alignas alignof and asm auto break case catch class concept const consteval constexpr continue decltype default delete do dynamic_cast else enum explicit export extern for friend goto if inline mutable namespace new noexcept not operator or private protected public register reinterpret_cast requires return sizeof static static_assert static_cast struct switch template this throw try typedef typeid typename union using virtual volatile while', types: 'void bool char short int long float double signed unsigned size_t string vector map set unique_ptr shared_ptr auto', atoms: 'true false nullptr NULL' }),
  csharp: clike({ name: 'csharp', directives: true, annotations: false, triple: true, keywords: 'abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern finally fixed for foreach goto if implicit in interface internal is lock namespace new operator out override params private protected public readonly record ref return sealed sizeof stackalloc static struct switch this throw try typeof unchecked unsafe using var virtual void volatile while yield get set init', types: 'bool byte char decimal double float int long object sbyte short string uint ulong ushort Task List Dictionary' }),
  kotlin: clike({ name: 'kotlin', annotations: true, triple: true, keywords: 'as break class continue do else for fun if in interface is object package return super this throw try typealias val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where abstract actual annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg', types: 'Int Long Short Byte Float Double Boolean Char String Unit Any Nothing List Map Set Array' }),
  swift: clike({ name: 'swift', annotations: true, triple: true, keywords: 'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private precedencegroup protocol public rethrows static struct subscript typealias var break case catch continue default defer do else fallthrough for guard if in repeat return throw switch where while as await is super self Self throws try async actor some any', types: 'Int Double Float Bool String Character Array Dictionary Set Optional Void Any', atoms: 'true false nil' }),
  php: clike({ name: 'php', dollar: true, line: ['//', '#'], keywords: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield', atoms: 'true false null TRUE FALSE NULL', ci: true }),
  dart: clike({ name: 'dart', annotations: true, triple: true, keywords: 'abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory final finally for Function get hide if implements import in interface is late library mixin new on operator part required rethrow return set show static super switch sync this throw try typedef var void while with yield', types: 'int double num bool String List Map Set Future Stream Object' }),
  scala: clike({ name: 'scala', annotations: true, triple: true, keywords: 'abstract case catch class def do else enum export extends final finally for forSome given if implicit import lazy match new object override package private protected return sealed super this throw trait try type val var while with yield using', types: 'Int Long Short Byte Float Double Boolean Char String Unit Any Nothing List Map Set Option Seq', atoms: 'true false null' }),
  groovy: clike({ name: 'groovy', annotations: true, triple: true, dollar: false, keywords: 'abstract as assert break case catch class continue def default do else enum extends final finally for if implements import in instanceof interface new package private protected public return static super switch this throw throws trait try while', types: 'int long double float boolean String Object List Map' }),
  hcl: clike({ name: 'hcl', line: ['#', '//'], keywords: 'resource data variable output module provider locals terraform for_each count depends_on lifecycle dynamic content provisioner backend required_providers required_version moved import check for in if', types: 'string number bool list map set object tuple any' }),
  proto: clike({ name: 'proto', keywords: 'syntax package import option message enum service rpc returns stream oneof map repeated optional required reserved extend extensions to max', types: 'double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes' }),
};

const js = (options) => () => javascript(options);
const stream = (language) => () => language;
const markup = () => html();

/** extension -> [label, extension factory] */
export const LANGS = {
  js: ['JavaScript', js()], mjs: ['JavaScript', js()], cjs: ['JavaScript', js()],
  jsx: ['JavaScript JSX', js({ jsx: true })], ts: ['TypeScript', js({ typescript: true })], mts: ['TypeScript', js({ typescript: true })], cts: ['TypeScript', js({ typescript: true })],
  tsx: ['TypeScript JSX', js({ typescript: true, jsx: true })],
  json: ['JSON', json], jsonc: ['JSON with Comments', json], json5: ['JSON5', json], geojson: ['JSON', json],
  css: ['CSS', css], scss: ['SCSS', css], less: ['Less', css],
  html: ['HTML', markup], htm: ['HTML', markup], vue: ['Vue', markup], svelte: ['Svelte', markup],
  xml: ['XML', markup], svg: ['SVG', markup], xsl: ['XSL', markup], xsd: ['XML Schema', markup], plist: ['Property List', markup], csproj: ['MSBuild', markup], xaml: ['XAML', markup],
  md: ['Markdown', markdown], markdown: ['Markdown', markdown], mdx: ['MDX', markdown],
  go: ['Go', go], py: ['Python', python], pyi: ['Python', python], yaml: ['YAML', yaml], yml: ['YAML', yaml],
  sql: ['SQL', sql], psql: ['SQL', sql],
  rs: ['Rust', stream(C_LIKE.rust)], java: ['Java', stream(C_LIKE.java)],
  c: ['C', stream(C_LIKE.c)], h: ['C', stream(C_LIKE.c)],
  cpp: ['C++', stream(C_LIKE.cpp)], cc: ['C++', stream(C_LIKE.cpp)], cxx: ['C++', stream(C_LIKE.cpp)], hpp: ['C++', stream(C_LIKE.cpp)], hh: ['C++', stream(C_LIKE.cpp)],
  cs: ['C#', stream(C_LIKE.csharp)], kt: ['Kotlin', stream(C_LIKE.kotlin)], kts: ['Kotlin', stream(C_LIKE.kotlin)],
  swift: ['Swift', stream(C_LIKE.swift)], php: ['PHP', stream(C_LIKE.php)], dart: ['Dart', stream(C_LIKE.dart)],
  scala: ['Scala', stream(C_LIKE.scala)], sc: ['Scala', stream(C_LIKE.scala)], groovy: ['Groovy', stream(C_LIKE.groovy)], gradle: ['Gradle', stream(C_LIKE.groovy)],
  tf: ['Terraform', stream(C_LIKE.hcl)], tfvars: ['Terraform', stream(C_LIKE.hcl)], hcl: ['HCL', stream(C_LIKE.hcl)], proto: ['Protocol Buffers', stream(C_LIKE.proto)],
  sh: ['Shell Script', stream(shell)], bash: ['Shell Script', stream(shell)], zsh: ['Shell Script', stream(shell)], ksh: ['Shell Script', stream(shell)],
  rb: ['Ruby', stream(ruby)], rake: ['Ruby', stream(ruby)], gemspec: ['Ruby', stream(ruby)],
  toml: ['TOML', stream(toml)], ini: ['INI', stream(ini)], cfg: ['INI', stream(ini)], conf: ['Config', stream(ini)], properties: ['Properties', stream(ini)], env: ['Environment', stream(ini)],
  lua: ['Lua', stream(lua)], diff: ['Diff', stream(diff)], patch: ['Diff', stream(diff)],
  mmd: ['Mermaid', stream(mermaid)], mermaid: ['Mermaid', stream(mermaid)],
  dockerfile: ['Dockerfile', stream(dockerfile)], makefile: ['Makefile', stream(makefile)], mk: ['Makefile', stream(makefile)],
};

// Files known by their whole name rather than an extension.
const BY_NAME = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
  '.env': 'env', '.bashrc': 'sh', '.zshrc': 'sh', '.profile': 'sh', '.bash_profile': 'sh', '.gitconfig': 'ini', '.editorconfig': 'ini',
  gemfile: 'rb', rakefile: 'rb', 'go.mod': 'ini', 'cargo.lock': 'toml',
};

// Patterns the person chose (files.associations, "*.conf=ini"), checked before the built-in rules.
let associations = [];

/** "*.conf=ini" and "Dockerfile.*=dockerfile" as [{ test(path), key }]; * matches within a name, ** across folders. */
export function parseAssociations(list) {
  const out = [];
  for (const entry of list ?? []) {
    const cut = String(entry).lastIndexOf('=');
    if (cut < 1) continue;
    const pattern = entry.slice(0, cut).trim();
    const key = entry.slice(cut + 1).trim().toLowerCase().replace(/^\./, '');
    if (!pattern || !Object.hasOwn(LANGS, key)) continue;
    const source = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '.*');
    const re = new RegExp(`(?:^|/)${source}$`, 'i');
    out.push({ test: (path) => re.test(path), key });
  }
  return out;
}
export function setAssociations(list) { associations = parseAssociations(list); }

/** One entry for each language name, with a key that selects it, sorted by name; plain text first. */
export function languageChoices() {
  const seen = new Map();
  for (const [key, [name]] of Object.entries(LANGS)) if (!seen.has(name)) seen.set(name, key);
  return [{ name: 'Plain Text', key: null }, ...[...seen].map(([name, key]) => ({ name, key })).sort((a, b) => a.name.localeCompare(b.name))];
}

/** The extension key that names a file's language, or null for plain text. */
export function languageKey(path) {
  for (const a of associations) if (a.test(path)) return a.key;
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) return 'dockerfile';
  if (name.startsWith('.env.')) return 'env';
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  return Object.hasOwn(LANGS, ext) ? ext : null;
}

export const langOf = (path) => LANGS[languageKey(path)] ?? ['Plain Text', () => []];
