// Snippets offered while typing, Tab to expand an abbreviation (div.a>p*2, p10), and colour swatches.
import { snippetCompletion, snippet } from '@codemirror/autocomplete';
import { keymap, Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { abbreviationBefore, expandCss, expandMarkup } from './emmet.mjs';
import { userCompletions } from './usersnippets.mjs';

// label, template, what it is. ${1} are the places Tab visits.
const SETS = {
  js: [
    ['log', 'console.log(${1});', 'console.log'],
    ['fn', 'function ${1:name}(${2}) {\n\t${3}\n}', 'function'],
    ['afn', 'const ${1:name} = (${2}) => {\n\t${3}\n};', 'arrow function'],
    ['async', 'async function ${1:name}(${2}) {\n\t${3}\n}', 'async function'],
    ['if', 'if (${1:condition}) {\n\t${2}\n}', 'if'],
    ['ife', 'if (${1:condition}) {\n\t${2}\n} else {\n\t${3}\n}', 'if / else'],
    ['for', 'for (let ${1:i} = 0; ${1:i} < ${2:array}.length; ${1:i}++) {\n\t${3}\n}', 'for loop'],
    ['forof', 'for (const ${1:item} of ${2:items}) {\n\t${3}\n}', 'for of'],
    ['try', 'try {\n\t${1}\n} catch (${2:err}) {\n\t${3}\n}', 'try / catch'],
    ['class', 'class ${1:Name} {\n\tconstructor(${2}) {\n\t\t${3}\n\t}\n}', 'class'],
    ['imp', "import ${1:name} from '${2:module}';", 'import'],
    ['impn', "import { ${1} } from '${2:module}';", 'named import'],
    ['desc', "describe('${1:what}', () => {\n\tit('${2:does}', () => {\n\t\t${3}\n\t});\n});", 'describe / it'],
    ['test', "test('${1:does}', async () => {\n\t${2}\n});", 'test'],
    ['prom', 'new Promise((resolve, reject) => {\n\t${1}\n})', 'Promise'],
  ],
  go: [
    ['iferr', 'if err != nil {\n\treturn ${1:err}\n}', 'if err != nil'],
    ['func', 'func ${1:name}(${2}) ${3:error} {\n\t${4}\n}', 'function'],
    ['method', 'func (${1:r} *${2:Type}) ${3:Name}(${4}) ${5:error} {\n\t${6}\n}', 'method'],
    ['main', 'func main() {\n\t${1}\n}', 'main'],
    ['struct', 'type ${1:Name} struct {\n\t${2}\n}', 'struct'],
    ['iface', 'type ${1:Name} interface {\n\t${2}\n}', 'interface'],
    ['for', 'for ${1:i} := 0; ${1:i} < ${2:n}; ${1:i}++ {\n\t${3}\n}', 'for loop'],
    ['forr', 'for ${1:_}, ${2:v} := range ${3:items} {\n\t${4}\n}', 'for range'],
    ['test', 'func Test${1:Name}(t *testing.T) {\n\t${2}\n}', 'test'],
    ['tt', 'tests := []struct {\n\tname string\n\t${1}\n}{\n\t{name: "${2}"},\n}\nfor _, tt := range tests {\n\tt.Run(tt.name, func(t *testing.T) {\n\t\t${3}\n\t})\n}', 'table test'],
    ['go', 'go func() {\n\t${1}\n}()', 'goroutine'],
    ['sel', 'select {\ncase ${1:v} := <-${2:ch}:\n\t${3}\ncase <-${4:ctx.Done()}:\n\t${5}\n}', 'select'],
  ],
  py: [
    ['def', 'def ${1:name}(${2}):\n\t${3:pass}', 'function'],
    ['class', 'class ${1:Name}:\n\tdef __init__(self${2}):\n\t\t${3:pass}', 'class'],
    ['ifmain', "if __name__ == '__main__':\n\t${1:main()}", 'main guard'],
    ['try', 'try:\n\t${1}\nexcept ${2:Exception} as ${3:e}:\n\t${4:raise}', 'try / except'],
    ['with', "with open(${1:path}) as ${2:f}:\n\t${3}", 'with open'],
    ['for', 'for ${1:item} in ${2:items}:\n\t${3}', 'for'],
    ['test', 'def test_${1:name}():\n\t${2:assert True}', 'pytest test'],
    ['dc', '@dataclass\nclass ${1:Name}:\n\t${2:field}: ${3:str}', 'dataclass'],
  ],
  rs: [
    ['fn', 'fn ${1:name}(${2}) -> ${3:()} {\n\t${4}\n}', 'function'],
    ['struct', 'struct ${1:Name} {\n\t${2}\n}', 'struct'],
    ['impl', 'impl ${1:Type} {\n\t${2}\n}', 'impl'],
    ['match', 'match ${1:value} {\n\t${2:pattern} => ${3},\n\t_ => ${4},\n}', 'match'],
    ['test', '#[test]\nfn ${1:name}() {\n\t${2}\n}', 'test'],
    ['derive', '#[derive(${1:Debug, Clone})]', 'derive'],
    ['println', 'println!("${1}", ${2});', 'println!'],
  ],
  java: [
    ['main', 'public static void main(String[] args) {\n\t${1}\n}', 'main'],
    ['sout', 'System.out.println(${1});', 'println'],
    ['class', 'public class ${1:Name} {\n\t${2}\n}', 'class'],
    ['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${3}\n}', 'for'],
    ['try', 'try {\n\t${1}\n} catch (${2:Exception} ${3:e}) {\n\t${4}\n}', 'try / catch'],
    ['test', '@Test\nvoid ${1:name}() {\n\t${2}\n}', 'JUnit test'],
  ],
  c: [
    ['main', 'int main(int argc, char **argv) {\n\t${1}\n\treturn 0;\n}', 'main'],
    ['inc', '#include <${1:stdio.h}>', 'include'],
    ['for', 'for (int ${1:i} = 0; ${1:i} < ${2:n}; ${1:i}++) {\n\t${3}\n}', 'for'],
    ['struct', 'typedef struct {\n\t${1}\n} ${2:Name};', 'struct'],
  ],
  sh: [
    ['shebang', '#!/usr/bin/env bash\nset -euo pipefail\n${1}', 'bash script header'],
    ['if', 'if [ ${1:condition} ]; then\n\t${2}\nfi', 'if'],
    ['for', 'for ${1:item} in ${2:list}; do\n\t${3}\ndone', 'for'],
    ['func', '${1:name}() {\n\t${2}\n}', 'function'],
    ['case', 'case "${1:\\$var}" in\n\t${2:pattern}) ${3} ;;\n\t*) ${4} ;;\nesac', 'case'],
  ],
  html: [
    ['!', '<!DOCTYPE html>\n<html lang="${1:en}">\n<head>\n\t<meta charset="UTF-8">\n\t<meta name="viewport" content="width=device-width, initial-scale=1.0">\n\t<title>${2:Document}</title>\n</head>\n<body>\n\t${3}\n</body>\n</html>', 'HTML5 page'],
    ['html5', '<!DOCTYPE html>\n<html lang="${1:en}">\n<head>\n\t<meta charset="UTF-8">\n\t<title>${2:Document}</title>\n</head>\n<body>\n\t${3}\n</body>\n</html>', 'HTML5 page'],
    ['link:css', '<link rel="stylesheet" href="${1:style.css}">', 'stylesheet'],
    ['script:src', '<script src="${1}"></script>', 'script'],
  ],
  css: [
    ['flex', 'display: flex;\nalign-items: ${1:center};\njustify-content: ${2:center};', 'flex centre'],
    ['grid', 'display: grid;\ngrid-template-columns: ${1:repeat(3, 1fr)};\ngap: ${2:1rem};', 'grid'],
    ['media', '@media (max-width: ${1:600px}) {\n\t${2}\n}', 'media query'],
    ['center', 'position: absolute;\ntop: 50%;\nleft: 50%;\ntransform: translate(-50%, -50%);', 'absolute centre'],
    ['ellipsis', 'overflow: hidden;\ntext-overflow: ellipsis;\nwhite-space: nowrap;', 'truncate text'],
    ['var', 'var(--${1:name})', 'custom property'],
  ],
  md: [
    ['link', '[${1:text}](${2:url})', 'link'],
    ['img', '![${1:alt}](${2:url})', 'image'],
    ['code', '```${1:lang}\n${2}\n```', 'code block'],
    ['table', '| ${1:a} | ${2:b} |\n| --- | --- |\n| ${3} | ${4} |', 'table'],
    ['task', '- [ ] ${1}', 'task'],
  ],
  yaml: [
    ['deployment', 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${1:app}\nspec:\n  replicas: ${2:1}\n  selector:\n    matchLabels:\n      app: ${1:app}\n  template:\n    metadata:\n      labels:\n        app: ${1:app}\n    spec:\n      containers:\n        - name: ${1:app}\n          image: ${3:image}', 'Kubernetes Deployment'],
    ['service', 'apiVersion: v1\nkind: Service\nmetadata:\n  name: ${1:app}\nspec:\n  selector:\n    app: ${1:app}\n  ports:\n    - port: ${2:80}\n      targetPort: ${3:8080}', 'Kubernetes Service'],
    ['configmap', 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${1:config}\ndata:\n  ${2:key}: ${3:value}', 'Kubernetes ConfigMap'],
  ],
  rb: [
    ['def', 'def ${1:name}(${2})\n\t${3}\nend', 'method'],
    ['class', 'class ${1:Name}\n\tdef initialize(${2})\n\t\t${3}\n\tend\nend', 'class'],
    ['each', '${1:items}.each do |${2:item}|\n\t${3}\nend', 'each'],
  ],
  php: [
    ['class', 'class ${1:Name}\n{\n\tpublic function __construct(${2})\n\t{\n\t\t${3}\n\t}\n}', 'class'],
    ['fn', 'function ${1:name}(${2})\n{\n\t${3}\n}', 'function'],
    ['foreach', 'foreach (${1:$items} as ${2:$item}) {\n\t${3}\n}', 'foreach'],
  ],
};
const SET_OF = {
  js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', mts: 'js', cts: 'js', go: 'go', py: 'py', rs: 'rs', java: 'java', kt: 'java', cs: 'java',
  c: 'c', h: 'c', cpp: 'c', cc: 'c', hpp: 'c', sh: 'sh', bash: 'sh', zsh: 'sh', html: 'html', htm: 'html', vue: 'html', svelte: 'html',
  css: 'css', scss: 'css', less: 'css', md: 'md', markdown: 'md', yaml: 'yaml', yml: 'yaml', rb: 'rb', php: 'php',
};

/** The built-in snippets for a language key: [{ label, template, detail }]. */
export function builtinSnippets(key) {
  return (SETS[SET_OF[key]] ?? []).map(([label, template, detail]) => ({ label, template, detail }));
}

/**
 * A completion source offering the snippets for a language key from languageKey(): the built-in ones
 * and the person's own (from their snippet files, which can change while the editor is open).
 */
export function snippetSource(key, path = '') {
  const set = SETS[SET_OF[key]] ?? [];
  const built = set.map(([label, template, detail]) => snippetCompletion(template, { label, detail, type: 'snippet', boost: -2 }));
  return (context) => {
    const word = context.matchBefore(/[\w!:-]+/);
    if (!word || (word.from === word.to && !context.explicit)) return null;
    const options = [...built, ...userCompletions(key, path)];
    if (!options.length) return null;
    return { from: word.from, options, validFor: /^[\w!:-]*$/ };
  };
}

// Prose in Markdown is left alone, so Tab there keeps meaning indent.
const MARKUP = new Set(['html', 'htm', 'vue', 'svelte', 'jsx', 'tsx', 'xml', 'svg']);
const STYLE = new Set(['css', 'scss', 'less']);

/** Tab expands an abbreviation before the cursor, in markup and style files. */
export function expandOnTab(key) {
  if (!MARKUP.has(key) && !STYLE.has(key)) return [];
  return Prec.high(keymap.of([{
    key: 'Tab',
    run(view) {
      const range = view.state.selection.main;
      if (!range.empty) return false;
      const line = view.state.doc.lineAt(range.head);
      const found = abbreviationBefore(line.text, range.head - line.from);
      if (!found) return false;
      const template = STYLE.has(key) ? expandCss(found.text) : expandMarkup(found.text, { jsx: key === 'jsx' || key === 'tsx' });
      if (!template) return false;
      const from = line.from + found.from;
      // Keep the line's own indentation on every line the expansion adds.
      const indent = /^\s*/.exec(line.text)[0];
      const indented = template.replace(/\n/g, `\n${indent}`);
      snippet(indented)(view, null, from, range.head);
      return true;
    },
  }]));
}

// ---- colour swatches ----
const HEX = /#(?:[\da-fA-F]{8}|[\da-fA-F]{6}|[\da-fA-F]{3,4})(?![\w-])/g;
const FUNCTION_COLOR = /\b(?:rgba?|hsla?)\([^)\n]{3,40}\)/g;

class Swatch extends WidgetType {
  constructor(color, from, to) { super(); this.color = color; this.from = from; this.to = to; }
  eq(other) { return other.color === this.color && other.from === this.from && other.to === this.to; }
  toDOM(view) {
    const holder = document.createElement('span');
    holder.className = 'cm-swatch';
    holder.style.setProperty('--swatch', this.color);
    holder.title = 'Pick a colour';
    const input = document.createElement('input');
    input.type = 'color';
    input.tabIndex = -1;
    const hex = /^#([\da-f]{3,4})$/i.exec(this.color);
    input.value = hex ? `#${[...hex[1].slice(0, 3)].map((c) => c + c).join('')}` : /^#[\da-f]{6}/i.test(this.color) ? this.color.slice(0, 7) : '#000000';
    // The alpha of an 8-digit colour is kept when the colour changes.
    const alpha = /^#[\da-f]{8}$/i.test(this.color) ? this.color.slice(7) : '';
    input.addEventListener('change', () => view.dispatch({ changes: { from: this.from, to: this.to, insert: input.value + alpha }, userEvent: 'input.color' }));
    holder.append(input);
    return holder;
  }
  ignoreEvent() { return true; }
}

function swatches(view) {
  const ranges = [];
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.sliceDoc(from, to);
    for (const m of text.matchAll(HEX)) {
      const start = from + m.index;
      // In a style sheet only real colour values count; #fade can be an id selector.
      const node = tree.resolveInner(start + 1, 1).name;
      if (/Selector|IdName|Id$/.test(node)) continue;
      ranges.push(Decoration.widget({ widget: new Swatch(m[0], start, start + m[0].length), side: -1 }).range(start));
    }
    for (const m of text.matchAll(FUNCTION_COLOR)) {
      const start = from + m.index;
      ranges.push(Decoration.widget({ widget: new Swatch(m[0], start, start + m[0].length), side: -1 }).range(start));
    }
  }
  return Decoration.set(ranges, true);
}

const SWATCHED = new Set(['css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'svg', 'js', 'jsx', 'ts', 'tsx', 'mjs', 'json', 'md']);

export function colorSwatches(key) {
  if (!SWATCHED.has(key)) return [];
  return ViewPlugin.fromClass(class {
    constructor(view) { this.decorations = swatches(view); }
    update(update) { if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = swatches(update.view); }
  }, { decorations: (plugin) => plugin.decorations });
}
