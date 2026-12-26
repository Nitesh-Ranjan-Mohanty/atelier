// The settings dialog: categories on the left, the settings on the right, and a footer that says what is unsaved.
// Values set by company policy are shown but cannot be changed.
import { codicon } from './icons.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};

// Settings where 0 means something (none allowed, or off), and the top of a percentage.
const ZERO_OK = new Set(['editor.lineHeight', 'quality.maxNewBugs', 'quality.maxNewVulnerabilities', 'quality.minNewCoverage', 'quality.maxNewDuplication']);
const PERCENT = new Set(['quality.minNewCoverage', 'quality.maxNewDuplication']);
// -1 leaves the condition out.
const OFF_OK = new Set(['quality.maxFailingTests', 'quality.maxFlakyTests']);
const lowest = (key) => (OFF_OK.has(key) ? -1 : ZERO_OK.has(key) || key === 'tests.retries' ? 0 : key === 'files.autoSaveDelay' ? 200 : 1);

const FIELDS = [
  ['editor.fontSize', 'Editor font size', 'number'],
  ['editor.minimap', 'Show minimap', 'boolean'],
  ['editor.wordWrap', 'Wrap long lines', 'boolean'],
  ['editor.formatOnSave', 'Format a file with its language server when it is saved', 'boolean'],
  ['editor.inlayHints', 'Show parameter names and types inside the code (language servers that offer them)', 'boolean'],
  ['editor.tabSize', 'Tab size (columns a tab is drawn as)', 'number'],
  ['editor.detectIndentation', 'Follow the indentation each file already uses', 'boolean'],
  ['editor.insertSpaces', 'Tab inserts spaces (when indentation is not detected)', 'boolean'],
  ['editor.lineNumbers', 'Line numbers', 'choice', [['on', 'On'], ['relative', 'Relative to the cursor'], ['off', 'Off']]],
  ['editor.renderWhitespace', 'Show spaces and tabs', 'choice', [['none', 'Never'], ['boundary', 'At the edges and in runs'], ['selection', 'In the selection'], ['trailing', 'At the end of lines'], ['all', 'Always']]],
  ['editor.rulers', 'Rulers: columns for a vertical line, e.g. 80, 120', 'list'],
  ['editor.fontFamily', 'Editor font (empty: the default monospace)', 'text'],
  ['editor.lineHeight', 'Line height (0: automatic; under 8 times the font size, otherwise pixels)', 'number'],
  ['editor.fontLigatures', 'Font ligatures', 'boolean'],
  ['editor.cursorStyle', 'Cursor', 'choice', [['line', 'Line'], ['line-thin', 'Thin line'], ['block', 'Block'], ['underline', 'Underline']]],
  ['editor.cursorBlinking', 'Cursor blinking', 'choice', [['blink', 'Blink'], ['solid', 'Solid']]],
  ['editor.bracketPairColorization', 'Colour matching brackets by nesting', 'boolean'],
  ['editor.guides.indentation', 'Indentation guides', 'boolean'],
  ['editor.stickyScroll', 'Keep the blocks around the first visible line pinned at the top', 'boolean'],
  ['editor.folding', 'Code folding', 'boolean'],
  ['editor.highlightActiveLine', 'Highlight the line the cursor is on', 'boolean'],
  ['editor.scrollBeyondLastLine', 'Scroll past the last line', 'boolean'],
  ['editor.autoClosingBrackets', 'Close brackets and quotes automatically', 'boolean'],
  ['editor.occurrencesHighlight', 'Mark other uses of the name under the cursor', 'boolean'],
  ['editor.semanticHighlighting', 'Colour names by what they are (language servers that offer it)', 'boolean'],
  ['editor.codeLens', 'Notes above functions, such as how many places use them (TypeScript and others that offer it)', 'boolean'],
  ['editor.formatOnPaste', 'Format what is pasted, with the language server', 'boolean'],
  ['editor.codeActionsOnSave', 'Run on a save by hand: source.organizeImports, source.removeUnusedImports, source.fixAll (comma separated)', 'list'],
  ['files.updateImportsOnMove', 'Change the imports of a file when it is renamed in the explorer', 'choice', [['prompt', 'Ask'], ['always', 'Always'], ['never', 'Never']]],
  ['editor.linkedEditing', 'Renaming a tag renames the other one (HTML, XML, JSX)', 'boolean'],
  ['scm.diffDecorations', 'Mark changed lines in the margin', 'choice', [['gutter', 'In the margin'], ['none', 'Off']]],
  ['workbench.theme', 'Colour theme', 'choice', [['dark', 'Dark'], ['light', 'Light'], ['system', 'Follow the computer']]],
  ['workbench.colorTheme', 'Colour theme (an id; the command "Preferences: Color Theme" lists them; empty: dark or light as chosen above)', 'text'],
  ['workbench.localHistory', 'Keep each save of a file, to see and bring back earlier versions (Timeline)', 'boolean'],
  ['workbench.startupEditor', 'When no folder is open', 'choice', [['welcomePage', 'Show the Welcome page'], ['none', 'Show nothing']]],
  ['files.autoSave', 'Save files automatically', 'choice', [['off', 'Off'], ['afterDelay', 'After a pause in typing'], ['onFocusChange', 'When focus leaves the file or the window']]],
  ['files.autoSaveDelay', 'Auto save pause (milliseconds)', 'number'],
  ['files.trimTrailingWhitespace', 'Trim trailing spaces when a file is saved', 'boolean'],
  ['files.insertFinalNewline', 'End a saved file with a line break', 'boolean'],
  ['files.trimFinalNewlines', 'Remove blank lines at the end of a saved file', 'boolean'],
  ['files.eol', 'Line endings of a new file', 'choice', [['auto', 'Whatever the file has (LF if none)'], ['lf', 'LF'], ['crlf', 'CRLF']]],
  ['files.associations', 'Language by file name, e.g. *.conf=ini, Dockerfile.*=dockerfile', 'list'],
  ['files.exclude', 'Files the explorer and search leave out, e.g. **/*.pyc, **/__pycache__', 'list'],
  ['search.exclude', 'More files that only search leaves out, e.g. **/dist', 'list'],
  ['explorer.sortOrder', 'Order of files in the explorer', 'choice', [['default', 'Folders first, by name'], ['mixed', 'Files and folders together, by name'], ['filesFirst', 'Files first, by name'], ['type', 'By type, then name']]],
  ['git.inlineBlame', 'Show who last changed the current line', 'boolean'],
  ['git.autofetch', 'Fetch from the remotes every few minutes', 'boolean'],
  ['git.autofetchPeriod', 'Seconds between automatic fetches (at least 30)', 'number'],
  ['git.protectedBranches', 'Protected branches (* matches anything)', 'list'],
  ['git.autolinks', 'Issue links, e.g. ABC- https://tracker.example/browse/ABC-<num>', 'list'],
  ['integrations.enabled', 'Pull requests and merge requests (GitHub, GitLab, Bitbucket)', 'boolean'],
  ['integrations.hosts', 'Self-hosted servers for them, e.g. git.example.com=github, gitlab.example.com=gitlab', 'list'],
  ['ai.provider', 'AI assistant, through its command-line tool', 'choice', [['', 'Off'], ['claude', 'Claude Code'], ['cursor', 'Cursor']]],
  ['kubernetes.enabled', 'Kubernetes', 'boolean'],
  ['kubernetes.writableContexts', 'Clusters that can be changed, besides local ones', 'list'],
  ['database.enabled', 'Database view', 'boolean'],
  ['mcp.enabled', 'MCP servers: tools you call yourself, with no AI involved', 'boolean'],
  ['mcp.allowedHosts', 'Hosts an MCP server may be reached on over HTTP, e.g. mcp.example.com (empty: any)', 'list'],
  ['mcp.timeoutSeconds', 'Seconds before an MCP tool call is given up on', 'number'],
  ['diagrams.enabled', 'Mermaid diagrams: preview .mmd files, draw ```mermaid blocks in Markdown, and start from templates', 'boolean'],
  ['diagrams.folder', 'Folder in the project for new diagrams', 'text'],
  ['wiki.enabled', 'Wiki: the project\'s Markdown pages in a folder, with a page tree, search and a decision log', 'boolean'],
  ['wiki.folder', 'Folder in the project for the wiki', 'text'],
  ['agents.enabled', 'Agents: the project\'s agents in one place, with installed tools and local project messages', 'boolean'],
  ['parlament.enabled', 'Agent Code Factory: members debate a motion with your own AI tool (claude, cursor-agent) and the Clerk writes it up in the wiki', 'boolean'],
  ['parlament.mix', 'Agent Code Factory: give members different AI tools, when more than one is installed', 'boolean'],
  ['parlament.concurrency', 'Agent Code Factory: members asked at the same time', 'number'],
  ['parlament.researchMinutes', 'Agent Code Factory: minutes the researcher may spend reading the project before it is given up on', 'number'],
  ['diagrams.theme', 'Diagram theme: auto (follows the colour theme), default, dark, forest or neutral', 'text'],
  ['terminal.enabled', 'Allow terminals', 'boolean'],
  ['debugger.enabled', 'Debugger (Node programs, and other languages through debug adapters)', 'boolean'],
  ['debugger.adapters', 'Debug adapters for other languages, e.g. python=python3 -m debugpy.adapter or go=dlv dap (type = command; Python and Go are built in)', 'list'],
  ['tasks.enabled', 'Tasks: run the scripts and make targets a project defines', 'boolean'],
  ['terminal.scrollback', 'Terminal scrollback lines', 'number'],
  ['terminal.defaultProfile', 'Shell for new terminals (a profile name such as zsh; empty: the system shell; "Terminal: Select default profile" lists them)', 'text'],
  ['terminal.profiles', 'More shells, comma separated: zsh=/bin/zsh or pwsh=pwsh -NoLogo (name = program and arguments)', 'list'],
  ['terminal.env', 'Variables added to every terminal, comma separated: KEY=value', 'list'],
  ['terminal.fontSize', 'Terminal font size', 'number'],
  ['terminal.fontFamily', 'Terminal font (empty: the default monospace)', 'text'],
  ['terminal.cursorStyle', 'Terminal cursor', 'choice', [['block', 'Block'], ['underline', 'Underline'], ['bar', 'Bar']]],
  ['terminal.cursorBlinking', 'Terminal cursor blinks', 'boolean'],
  ['terminal.copyOnSelection', 'Copy what is selected in a terminal at once', 'boolean'],
  ['browser.allowedHosts', 'Sites previews may open (comma separated, empty for any)', 'list'],
  ['security.requireTrust', 'Ask before trusting a folder', 'boolean'],
  ['languageServers.enabled', 'Language servers', 'boolean'],
  ['languageServers.commands', 'More language servers, comma separated: py+pyi=pylsp or zig=zls --stdio (extensions = command)', 'list'],
  ['quality.enabled', 'Code quality analysis', 'boolean'],
  ['quality.autoStart', 'Analyze when a trusted folder opens', 'boolean'],
  ['quality.maxNewBugs', 'Quality gate: new bugs allowed', 'number'],
  ['quality.maxNewVulnerabilities', 'Quality gate: new vulnerabilities allowed', 'number'],
  ['quality.hotspotsReviewed', 'Quality gate: every new security hotspot must be reviewed', 'boolean'],
  ['quality.newMaintainability', 'Quality gate: lowest maintainability rating on new code', 'choice', [['A', 'A (best)'], ['B', 'B'], ['C', 'C'], ['D', 'D'], ['E', 'E (any)']]],
  ['quality.minNewCoverage', 'Quality gate: minimum coverage of new code (%, 0 turns it off)', 'number'],
  ['quality.maxNewDuplication', 'Quality gate: maximum duplication of new code (%)', 'number'],
  ['quality.maxFailingTests', 'Quality gate: failing tests allowed (-1 leaves it out)', 'number'],
  ['quality.maxFlakyTests', 'Quality gate: flaky tests allowed (-1 leaves it out)', 'number'],
  ['quality.requireFreshIntegration', 'Quality gate: integration tests that were run must match the code', 'boolean'],
  ['quality.sharedDecisions', 'Keep quality decisions, and tests set aside, in the repository, for the team', 'boolean'],
  ['quality.requireComment', 'A comment is required to resolve a quality issue', 'boolean'],
  ['quality.allowAcceptedRisk', 'Bugs and vulnerabilities can be accepted as a risk', 'boolean'],
  ['quality.severities', 'Rule severities changed (rule=severity, comma separated)', 'list'],
  ['quality.analyzeTests', 'Hold test code to the same quality rules as the rest', 'boolean'],
  ['quality.useSonarProperties', 'Take scope from sonar-project.properties, when the project has one', 'boolean'],
  ['quality.newCodeBase', 'Git ref new code is measured from (empty: where the branch left main)', 'text'],
  ['quality.disabledRules', 'Quality rules turned off (rule ids, comma separated)', 'list'],
  ['quality.exclude', 'Files quality analysis ignores, e.g. vendor/**', 'list'],
  ['tests.enabled', 'Live tests', 'boolean'],
  ['tests.autoStart', 'Start live tests when a trusted folder opens', 'boolean'],
  ['tests.runOnType', 'Run tests as you type (otherwise on save)', 'boolean'],
  ['tests.timeoutSeconds', 'Seconds before a test run is stopped', 'number'],
  ['tests.goTags', 'Go build tags for live tests (empty: unit, when tests use it)', 'list'],
  ['tests.integrationTimeoutSeconds', 'Seconds before an integration test run is stopped', 'number'],
  ['tests.integrationTags', 'Go build tags that mark integration tests (empty: integration, e2e, functional, …)', 'list'],
  ['tests.integrationPatterns', 'Paths that mark integration tests, e.g. **/integration/** (empty: usual folders and names)', 'list'],
  ['quality.readCoverageReports', 'Use coverage reports the project’s own tests wrote', 'boolean'],
  ['quality.coverageReports', 'Coverage report files, e.g. **/lcov.info (empty: sonar-project.properties, else usual names)', 'list'],
  ['tests.exclude', 'Files live tests ignore, e.g. e2e/**', 'list'],
  ['tests.retries', 'Runs again a test file that failed, this many times; a test that then passes is reported as flaky', 'number'],
  ['tests.readReports', 'Show JUnit reports the project’s own test runs wrote', 'boolean'],
  ['tests.reports', 'JUnit report files, e.g. build/test-results/**/*.xml (empty: junit*.xml, TEST-*.xml, surefire-reports, …)', 'list'],
];

export { FIELDS };

const CATEGORIES = {
  editor: 'Editor', files: 'Files', explorer: 'Files', workbench: 'Workbench', git: 'Source control', scm: 'Source control', integrations: 'Source control', terminal: 'Terminal',
  debugger: 'Debugger', tasks: 'Tasks', browser: 'Browser previews', security: 'Security', languageServers: 'Language servers', ai: 'AI help',
  kubernetes: 'Kubernetes', database: 'Database', mcp: 'MCP servers', quality: 'Quality', tests: 'Live tests', search: 'Search', diagrams: 'Diagrams', wiki: 'Wiki', agents: 'Agents', parlament: 'Agent Code Factory',
};
/** The heading a setting is listed under. */
export const categoryOf = (key) => CATEGORIES[key.split('.')[0]] ?? 'Other';

export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A setting's words as a name and, when it has one, an explanation to show beneath it: "Tab size (columns a tab is drawn as)"
 * is the name "Tab size" and the hint "Columns a tab is drawn as"; "Rulers: columns for a line" splits at the colon. Words that do not
 * read that way stay whole, as the name.
 * @param {string} text
 * @returns {{ name: string, hint: string }}
 */
export function splitText(text) {
  const m = /^([^(]{3,70}?) \((.+)\)$/s.exec(text) ?? /^([^(]{3,70}?): (.+)$/s.exec(text);
  if (!m) return { name: text, hint: '' };
  return { name: m[1].trim(), hint: m[2].trim().replace(/^./, (c) => c.toUpperCase()) };
}

// Headings in the order a person reaches for them: the editor first, what an administrator sets last.
const ORDER = ['Editor', 'Files', 'Workbench', 'Search', 'Source control', 'Terminal', 'Debugger', 'Tasks', 'Language servers', 'Browser previews',
  'Diagrams', 'Wiki', 'Agent Code Factory', 'Quality', 'Live tests', 'Kubernetes', 'Database', 'MCP servers', 'AI help', 'Security'];

/** The settings by heading, each heading once, in the order above (headings it does not know come last). */
export function groupFields(fields) {
  const groups = new Map();
  for (const field of fields) {
    const category = categoryOf(field[0]);
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(field);
  }
  const rank = (c) => (ORDER.includes(c) ? ORDER.indexOf(c) : ORDER.length);
  return new Map([...groups].sort((a, b) => rank(a[0]) - rank(b[0])));
}

/**
 * The settings a search keeps: every word must be in the setting's words, its name or its heading;
 * "@modified" keeps the ones that differ from their default.
 * @param {typeof FIELDS} fields
 * @param {string} query
 * @param {(key: string) => boolean} isModified
 */
export function filterFields(fields, query, isModified = () => false) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const onlyModified = words.includes('@modified');
  const terms = words.filter((w) => w !== '@modified');
  return fields.filter(([key, text]) => {
    if (onlyModified && !isModified(key)) return false;
    const hay = `${text} ${key} ${categoryOf(key)}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/**
 * What to write when the dialog is saved: values that changed and differ from the default are set, and
 * values that changed back to the default are removed from the file, so the file holds only what is the person's own.
 * @param {Record<string, any>} before the values in force
 * @param {Record<string, any>} after what the dialog shows
 * @param {Record<string, any>} defaults
 */
export function changesFor(before, after, defaults) {
  const changes = {};
  const resets = [];
  for (const key of Object.keys(after)) {
    if (sameValue(before[key], after[key])) continue;
    if (sameValue(after[key], defaults[key])) resets.push(key);
    else changes[key] = after[key];
  }
  return { changes, resets };
}

/**
 * A drop-down made of the app's own parts: a button that opens a list inside the dialog. (The system's <select> opens a window of its
 * own, which misbehaves on some desktops.) `input` is where the value lives; it sends "input" when a choice is made.
 */
function choiceControl(form, key, choices, id) {
  const input = el('input', { type: 'hidden', name: key });
  const text = el('span', { className: 'choice-text' });
  const trigger = el('button', { type: 'button', className: 'choice-trigger', id }, text, codicon('chevron-down'));
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const options = choices.map(([value, label]) => {
    const li = el('li', { textContent: label, tabIndex: -1 });
    li.setAttribute('role', 'option');
    li.dataset.value = value;
    return li;
  });
  const list = el('ul', { className: 'choice-list', hidden: true }, ...options);
  list.setAttribute('role', 'listbox');
  const node = el('div', { className: 'choice' }, input, trigger, list);
  const sync = () => {
    text.textContent = choices.find(([v]) => v === input.value)?.[1] ?? input.value;
    for (const li of options) li.setAttribute('aria-selected', String(li.dataset.value === input.value));
  };
  const close = (refocus) => {
    list.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (refocus) trigger.focus();
  };
  const show = () => {
    if (trigger.disabled) return;
    list.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const at = options.find((li) => li.dataset.value === input.value) ?? options[0];
    at.focus();
    at.scrollIntoView({ block: 'nearest' });
  };
  const pick = (li) => {
    input.value = li.dataset.value;
    sync();
    close(true);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  trigger.addEventListener('click', () => (list.hidden ? show() : close(false)));
  trigger.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(); } });
  // The row is a <label>; a click on a choice must not also press the button it labels.
  list.addEventListener('click', (e) => { e.preventDefault(); const li = e.target.closest('li'); if (li) pick(li); });
  list.addEventListener('keydown', (e) => {
    const at = options.indexOf(document.activeElement);
    const go = (n) => { e.preventDefault(); options[Math.max(0, Math.min(options.length - 1, n))].focus(); };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(options.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (at >= 0) pick(options[at]); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } else if (e.key === 'Tab') close(false);
  });
  form.addEventListener('pointerdown', (e) => { if (!node.contains(e.target)) close(false); });
  return { input, node, sync, setDisabled: (d) => { input.disabled = d; trigger.disabled = d; } };
}

/**
 * The settings dialog: every setting, searchable, with what differs from the default marked and a way back to it.
 * @param {{ api: any, onChange: (config: any) => void, openJson: () => void, openShortcuts: () => void,
 *   exportSettings: () => void, importSettings: () => void }} deps
 */
export function createSettings({ api, onChange, openJson, openShortcuts, exportSettings, importSettings }) {
  const dialog = el('dialog', { id: 'settings' });
  dialog.setAttribute('aria-label', 'Settings');
  document.body.append(dialog);

  async function open(query = '') {
    const { values, locked, policyError, defaults = {}, workspace = [] } = await api.settings();
    const form = el('form', { method: 'dialog' });
    const reads = new Map(); // key -> () => current value in the dialog
    const rows = []; // { key, node, field, heading }

    // ---- the top: title, tools, search ----
    const search = el('input', { type: 'search', placeholder: 'Search settings', spellcheck: false, value: query, title: 'Every word must match. "@modified" shows only what differs from the default' });
    search.setAttribute('aria-label', 'Search settings');
    const count = el('span', { className: 'settings-count' });
    const tool = (icon, text, title, run) => {
      const b = el('button', { type: 'button', title }, codicon(icon), text);
      b.addEventListener('click', () => { dialog.close(); run(); });
      return b;
    };
    const tools = el('div', { className: 'settings-tools' },
      tool('json', 'settings.json', 'Edit the settings as text', openJson), tool('keyboard', 'Keyboard shortcuts', 'Change keyboard shortcuts', openShortcuts),
      tool('export', 'Export', 'Save settings, shortcuts and snippets to a file', exportSettings), tool('cloud-download', 'Import', 'Read them from such a file', importSettings));
    const chip = el('button', { type: 'button', className: 'chip', textContent: 'Modified', title: 'Show only the settings that differ from their default' });
    chip.setAttribute('aria-pressed', 'false');
    const head = el('header', { className: 'settings-head' },
      el('div', { className: 'settings-title' }, el('h2', { textContent: 'Settings' }), count), tools,
      el('div', { className: 'settings-searchrow' }, el('div', { className: 'settings-search' }, codicon('search'), search), chip));
    form.append(head);

    const shownLocked = FIELDS.filter(([k]) => locked.includes(k)).length;
    if (policyError) form.append(el('p', { className: 'settings-note error', role: 'alert' }, codicon('error'), `${policyError}. Restricted defaults apply.`));
    if (shownLocked) form.append(el('p', { className: 'settings-note' }, codicon('lock'), `${shownLocked} setting${shownLocked === 1 ? ' is' : 's are'} managed by your organisation and cannot be changed here.`));

    // ---- the middle: categories and settings ----
    const main = el('div', { className: 'settings-main' });
    const nav = el('nav', { className: 'settings-nav' });
    nav.setAttribute('aria-label', 'Setting categories');
    const navList = el('ul');
    nav.append(navList);
    const body = el('div', { className: 'settings-body' });
    const empty = el('div', { className: 'settings-empty', hidden: true }, el('p', { textContent: 'No setting matches' }));
    const clear = el('button', { type: 'button', className: 'text', textContent: 'Clear the search' });
    empty.append(clear);
    body.append(empty);
    main.append(nav, body);
    form.append(main);

    // ---- the bottom: what is unsaved, and the buttons ----
    const status = el('span', { className: 'settings-status', role: 'status' });
    const actions = el('div', { className: 'actions' });
    const cancel = el('button', { type: 'button', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dialog.close());
    actions.append(status, cancel, el('button', { textContent: 'Save', className: 'primary' }));
    form.append(actions);

    let onEdit = () => {};
    const navItems = new Map(); // heading text -> { li, button, number, heading }
    let heading = null;
    for (const [category, fields] of groupFields(FIELDS)) {
      heading = el('h3', { textContent: category });
      body.append(heading);
      const number = el('span', { className: 'count' });
      const button = el('button', { type: 'button' }, el('span', { textContent: category }), number);
      const li = el('li', {}, button);
      navList.append(li);
      const entry = { li, button, number, heading };
      navItems.set(category, entry);
      button.addEventListener('click', () => {
        body.scrollTop += entry.heading.getBoundingClientRect().top - body.getBoundingClientRect().top;
        setActive(category);
      });

      for (const field of fields) {
        const [key, text, type, choices] = field;
        const { name, hint } = splitText(text);
        const id = `set-${key.replace(/[^\w]/g, '-')}`;
        const byFolder = workspace.includes(key);
        const isLocked = locked.includes(key) || byFolder;
        let box;
        let control;
        let choice = null;
        if (type === 'choice') {
          choice = choiceControl(form, key, choices, id);
          box = choice.input;
          control = choice.node;
          box.value = values[key];
          choice.sync();
          choice.setDisabled(isLocked);
        } else {
          box = el('input', { name: key, id });
          if (type === 'boolean') { Object.assign(box, { type: 'checkbox', checked: values[key] }); box.setAttribute('role', 'switch'); } else if (type === 'number') Object.assign(box, { type: 'number', value: values[key], min: lowest(key), max: key === 'editor.fontSize' ? 40 : PERCENT.has(key) ? 100 : 100000 });
          else if (type === 'text') box.value = values[key];
          else box.value = values[key].join(', ');
          box.disabled = isLocked;
          control = box;
        }
        const focusable = choice ? control.querySelector('button') : box;
        focusable.setAttribute('aria-labelledby', `${id}-name`);
        if (hint) focusable.setAttribute('aria-describedby', `${id}-hint`);

        const read = () => (type === 'boolean' ? box.checked : type === 'number' ? (box.value === '' || !Number.isFinite(Number(box.value)) ? values[key] : Math.min(PERCENT.has(key) ? 100 : 100000, Math.max(lowest(key), Number(box.value))))
          : type === 'choice' ? box.value : type === 'text' ? box.value.trim() : box.value.split(',').map((x) => x.trim()).filter(Boolean));
        const write = (v) => {
          if (type === 'boolean') box.checked = !!v;
          else if (type === 'list') box.value = (v ?? []).join(', ');
          else box.value = v ?? '';
          choice?.sync();
        };
        reads.set(key, read);

        const label = el('label', { className: 'setting' });
        const reset = el('button', { type: 'button', className: 'reset', title: 'Back to the default', hidden: true }, codicon('discard'), 'Reset');
        reset.setAttribute('aria-label', `Reset ${key} to its default`);
        const badge = isLocked ? el('span', { className: 'badge', title: byFolder ? "Set by this folder's .vscode/settings.json" : 'Set by your organisation' }, codicon('lock'), byFolder ? 'Set by this folder' : 'Managed by your organisation') : null;
        const words = el('div', { className: 'words' },
          el('span', { className: 'name-line' }, el('span', { className: 'name', id: `${id}-name`, textContent: name }), badge, reset),
          hint ? el('span', { className: 'hint', id: `${id}-hint`, textContent: hint }) : null,
          el('small', { textContent: key }));
        const mark = () => {
          const changed = !sameValue(read(), defaults[key]);
          label.classList.toggle('modified', changed);
          reset.hidden = !changed || isLocked;
          onEdit();
        };
        reset.addEventListener('click', () => { write(defaults[key]); mark(); });
        box.addEventListener('input', mark);
        box.addEventListener('change', mark);
        mark();
        label.append(words, control);
        body.append(label);
        rows.push({ key, node: label, field, heading });
      }
    }
    const setActive = (category) => { for (const [c, item] of navItems) { if (c === category) item.button.setAttribute('aria-current', 'true'); else item.button.removeAttribute('aria-current'); } };
    // The category whose heading is at the top of what is shown.
    const spy = () => {
      const top = body.getBoundingClientRect().top;
      let current = null;
      for (const [c, item] of navItems) if (!item.heading.hidden && (current === null || item.heading.getBoundingClientRect().top - top <= 48)) current = c;
      if (current !== null) setActive(current);
    };
    let waiting = false;
    body.addEventListener('scroll', () => { if (!waiting) { waiting = true; requestAnimationFrame(() => { waiting = false; spy(); }); } });

    const modified = (key) => !sameValue(reads.get(key)(), defaults[key]);
    const refilter = () => {
      const keep = new Set(filterFields(FIELDS, search.value, modified).map(([k]) => k));
      const shownHeadings = new Set();
      const perCategory = new Map();
      for (const row of rows) {
        const show = keep.has(row.key);
        row.node.hidden = !show;
        if (show) { shownHeadings.add(row.heading); const c = categoryOf(row.key); perCategory.set(c, (perCategory.get(c) ?? 0) + 1); }
      }
      for (const row of rows) row.heading.hidden = !shownHeadings.has(row.heading);
      for (const [c, item] of navItems) { const n = perCategory.get(c) ?? 0; item.li.hidden = n === 0; item.number.textContent = String(n); }
      empty.hidden = keep.size > 0;
      count.textContent = keep.size === FIELDS.length ? `${FIELDS.length} settings` : `${keep.size} of ${FIELDS.length} settings`;
      chip.setAttribute('aria-pressed', String(/(^|\s)@modified(\s|$)/i.test(search.value)));
      spy();
    };
    search.addEventListener('input', refilter);
    // Enter in the search box must not save the dialog.
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    chip.addEventListener('click', () => {
      const on = /(^|\s)@modified(\s|$)/i.test(search.value);
      search.value = on ? search.value.replace(/(^|\s)@modified(?=\s|$)/gi, '').trim() : `${search.value.trim()} @modified`.trim();
      refilter();
    });
    clear.addEventListener('click', () => { search.value = ''; refilter(); search.focus(); });

    const pending = () => {
      const after = {};
      for (const [key, read] of reads) if (!locked.includes(key) && !workspace.includes(key)) after[key] = read();
      return changesFor(values, after, defaults);
    };
    onEdit = () => {
      const { changes, resets } = pending();
      const n = Object.keys(changes).length + resets.length;
      status.textContent = n ? `${n} unsaved change${n === 1 ? '' : 's'}` : 'No unsaved changes';
      status.classList.toggle('unsaved', n > 0);
    };
    refilter();
    onEdit();

    form.addEventListener('submit', async () => {
      const { changes, resets } = pending();
      onChange(await api.saveSettings(changes, resets));
    });
    dialog.replaceChildren(form);
    dialog.showModal();
    spy(); // positions are known only once it is shown
    search.focus();
  }

  return { open };
}
