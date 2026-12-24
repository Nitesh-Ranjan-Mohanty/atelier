// Snippets from the person's own files (VS Code's snippet format): which apply to a file, and how a body
// becomes the template the editor inserts. The body's variables ($TM_FILENAME, $CURRENT_YEAR, …) are
// filled in when it is inserted; its tab stops ($1, ${2:text}, ${3|a,b|}) are the editor's own.
import { snippet } from '@codemirror/autocomplete';

let all = [];
let workspace = '';

/** The snippets from the files, and the name of the folder that is open. */
export function setUserSnippets(list, folder = '') {
  all = Array.isArray(list) ? list : [];
  workspace = folder;
}
export const userSnippets = () => all;

// VS Code's names for languages, as the file extensions this editor knows them by.
const SCOPES = {
  javascript: ['js', 'mjs', 'cjs'], javascriptreact: ['jsx'], typescript: ['ts', 'mts', 'cts'], typescriptreact: ['tsx'],
  python: ['py', 'pyi'], go: ['go'], html: ['html', 'htm', 'vue', 'svelte'], css: ['css'], scss: ['scss'], less: ['less'],
  json: ['json', 'jsonc', 'json5', 'geojson'], jsonc: ['json', 'jsonc'], markdown: ['md', 'markdown', 'mdx'], yaml: ['yaml', 'yml'],
  shellscript: ['sh', 'bash', 'zsh', 'ksh'], rust: ['rs'], java: ['java'], c: ['c', 'h'], cpp: ['cpp', 'cc', 'cxx', 'hpp', 'hh'],
  csharp: ['cs'], php: ['php'], ruby: ['rb', 'rake', 'gemspec'], lua: ['lua'], sql: ['sql', 'psql'], dockerfile: ['dockerfile'],
  makefile: ['makefile', 'mk'], toml: ['toml'], xml: ['xml', 'svg', 'xsl', 'xsd'], kotlin: ['kt', 'kts'], swift: ['swift'],
  dart: ['dart'], scala: ['scala', 'sc'], groovy: ['groovy', 'gradle'], terraform: ['tf', 'tfvars'], ini: ['ini', 'cfg', 'conf'],
};

/** The names VS Code gives languages, which name a snippet file (javascript.json). */
export const languageIds = () => Object.keys(SCOPES);

/** Whether a snippet applies to a file whose language key (from languageKey) is `key`. */
export function appliesTo(item, key) {
  if (!item.scope) return true;
  return item.scope.some((id) => id === key || SCOPES[id]?.includes(key) || (id === 'plaintext' && key === null));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n) => String(n).padStart(2, '0');

/**
 * The values of the variables a snippet can use.
 * @param {{ path?: string, selection?: string, line?: number, lineText?: string, word?: string, now?: Date, random?: () => number, uuid?: () => string }} where
 */
export function variablesFor({ path = '', selection = '', line = 1, lineText = '', word = '', now = new Date(), random = Math.random, uuid = () => globalThis.crypto?.randomUUID?.() ?? '' } = {}) {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const hex = () => Math.floor(random() * 0x1000000).toString(16).padStart(6, '0');
  return {
    TM_FILENAME: name,
    TM_FILENAME_BASE: dot > 0 ? name.slice(0, dot) : name,
    TM_DIRECTORY: slash > 0 ? path.slice(0, slash) : '',
    TM_FILEPATH: path,
    RELATIVE_FILEPATH: path,
    WORKSPACE_NAME: workspace,
    TM_LINE_INDEX: String(line - 1),
    TM_LINE_NUMBER: String(line),
    TM_CURRENT_LINE: lineText,
    TM_CURRENT_WORD: word,
    TM_SELECTED_TEXT: selection,
    SELECTION: selection,
    CLIPBOARD: '',
    CURRENT_YEAR: String(now.getFullYear()),
    CURRENT_YEAR_SHORT: String(now.getFullYear()).slice(-2),
    CURRENT_MONTH: two(now.getMonth() + 1),
    CURRENT_MONTH_NAME: MONTHS[now.getMonth()],
    CURRENT_MONTH_NAME_SHORT: MONTHS[now.getMonth()].slice(0, 3),
    CURRENT_DATE: two(now.getDate()),
    CURRENT_DAY_NAME: DAYS[now.getDay()],
    CURRENT_DAY_NAME_SHORT: DAYS[now.getDay()].slice(0, 3),
    CURRENT_HOUR: two(now.getHours()),
    CURRENT_MINUTE: two(now.getMinutes()),
    CURRENT_SECOND: two(now.getSeconds()),
    CURRENT_SECONDS_UNIX: String(Math.floor(now.getTime() / 1000)),
    RANDOM: String(Math.floor(random() * 1e6)).padStart(6, '0'),
    RANDOM_HEX: hex(),
    UUID: uuid(),
    LINE_COMMENT: '//',
    BLOCK_COMMENT_START: '/*',
    BLOCK_COMMENT_END: '*/',
  };
}

// Braces in a value would be read as a place to type.
const safe = (value) => String(value).replace(/[{}]/g, '');

/**
 * A snippet body as the editor's template: tab stops numbered, choices reduced to their first value, variables
 * replaced by their values, and the final cursor place ($0) kept.
 * @param {string | string[]} body
 * @param {Record<string, string>} variables
 */
export function toTemplate(body, variables) {
  let text = Array.isArray(body) ? body.join('\n') : String(body);
  const LITERAL = '\u0001';
  text = text.replace(/\\\$/g, LITERAL);
  // ${3|a,b,c|} offers a choice; the first one stands in.
  text = text.replace(/\$\{(\d+)\|([^|}]*)(?:\|[^}]*)?\|\}/g, (_m, n, list) => `\${${n}:${list.split(',')[0].replace(/[{}]/g, '')}}`);
  // ${NAME}, ${NAME:default} and ${NAME/regex/format/}: the transform is dropped, the variable is kept.
  text = text.replace(/\$\{([A-Za-z_][A-Za-z_0-9]*)(?:\/[^}]*|:([^{}]*))?\}/g, (_m, name, fallback) => (Object.hasOwn(variables, name) ? safe(variables[name]) : fallback ?? name));
  text = text.replace(/\$([A-Za-z_][A-Za-z_0-9]*)/g, (_m, name) => (Object.hasOwn(variables, name) ? safe(variables[name]) : name));
  // $1 is ${1}; $0 is the end.
  text = text.replace(/\$(\d+)/g, (_m, n) => `\${${n}}`);
  return text.replaceAll(LITERAL, '$');
}

/** The completions for a language: one for each prefix of each snippet that applies. */
export function userCompletions(key, path, view) {
  const out = [];
  for (const item of all) {
    if (!appliesTo(item, key)) continue;
    for (const prefix of item.prefixes) {
      out.push({
        label: prefix,
        detail: item.description,
        type: 'snippet',
        boost: 1,
        info: item.body.length > 400 ? `${item.body.slice(0, 400)}…` : item.body,
        apply: (v, completion, from, to) => {
          const state = (v ?? view).state;
          const range = state.selection.main;
          const line = state.doc.lineAt(range.head);
          const vars = variablesFor({ path, selection: state.sliceDoc(range.from, range.to), line: line.number, lineText: line.text });
          snippet(toTemplate(item.body, vars))(v, completion, from, to);
        },
      });
    }
  }
  return out;
}

/** Inserts a snippet at the cursor (or over the selection). */
export function insertSnippet(view, item, path) {
  const range = view.state.selection.main;
  const line = view.state.doc.lineAt(range.head);
  const vars = variablesFor({ path, selection: view.state.sliceDoc(range.from, range.to), line: line.number, lineText: line.text });
  snippet(toTemplate(item.body, vars))(view, null, range.from, range.to);
}
