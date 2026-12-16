// The settings dialog. Values set by company policy are shown but cannot be changed.
const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

const FIELDS = [
  ['editor.fontSize', 'Editor font size', 'number'],
  ['editor.minimap', 'Show minimap', 'boolean'],
  ['editor.wordWrap', 'Wrap long lines', 'boolean'],
  ['git.inlineBlame', 'Show who last changed the current line', 'boolean'],
  ['git.protectedBranches', 'Protected branches (* matches anything)', 'list'],
  ['git.autolinks', 'Issue links, e.g. ABC- https://tracker.example/browse/ABC-<num>', 'list'],
  ['integrations.enabled', 'Pull requests from Bitbucket and GitHub', 'boolean'],
  ['ai.provider', 'AI assistant, through its command-line tool', 'choice', [['', 'Off'], ['claude', 'Claude Code'], ['cursor', 'Cursor']]],
  ['kubernetes.enabled', 'Kubernetes', 'boolean'],
  ['kubernetes.writableContexts', 'Clusters that can be changed, besides local ones', 'list'],
  ['database.enabled', 'Database view', 'boolean'],
  ['terminal.enabled', 'Allow terminals', 'boolean'],
  ['terminal.scrollback', 'Terminal scrollback lines', 'number'],
  ['browser.allowedHosts', 'Sites previews may open (comma separated, empty for any)', 'list'],
  ['security.requireTrust', 'Ask before trusting a folder', 'boolean'],
  ['languageServers.enabled', 'Language servers', 'boolean'],
  ['tests.enabled', 'Live tests', 'boolean'],
  ['tests.runOnType', 'Run tests as you type (otherwise on save)', 'boolean'],
  ['tests.timeoutSeconds', 'Seconds before a test run is stopped', 'number'],
  ['tests.exclude', 'Files live tests ignore, e.g. e2e/**', 'list'],
];

export function createSettings({ api, commands, onChange }) {
  const dialog = el('dialog', { id: 'settings' });
  dialog.setAttribute('aria-label', 'Settings');
  document.body.append(dialog);

  async function open() {
    const { values, locked, policyError } = await api.settings();
    const form = el('form', { method: 'dialog' });
    const reads = [];
    const row = (text, box, isLocked) => {
      const label = el('label');
      box.disabled = isLocked;
      label.append(el('span', { textContent: isLocked ? `${text} (set by your organisation)` : text }), box);
      form.append(label);
    };
    form.append(el('h2', { textContent: 'Settings' }));
    if (policyError) form.append(el('p', { className: 'error', textContent: `${policyError}. Restricted defaults apply.` }));
    for (const [key, text, type, choices] of FIELDS) {
      const box = el(type === 'choice' ? 'select' : 'input', { name: key });
      if (type === 'boolean') Object.assign(box, { type: 'checkbox', checked: values[key] });
      else if (type === 'number') Object.assign(box, { type: 'number', value: values[key], min: 1, max: key === 'editor.fontSize' ? 40 : 100000 });
      else if (type === 'choice') {
        box.append(...choices.map(([value, label]) => el('option', { value, textContent: label })));
        box.value = values[key];
      } else box.value = values[key].join(', ');
      row(text, box, locked.includes(key));
      reads.push([key, () => type === 'boolean' ? box.checked : type === 'number' ? Math.max(1, Number(box.value) || values[key])
        : type === 'choice' ? box.value : box.value.split(',').map((s) => s.trim()).filter(Boolean)]);
    }
    form.append(el('h2', { textContent: 'Keyboard shortcuts' }));
    const keys = commands.all().map((c) => {
      const box = el('input', { value: values.keybindings[c.id] ?? '', placeholder: c.key || 'none' });
      row(c.title, box, locked.includes('keybindings'));
      return [c, box];
    });
    const actions = el('div', { className: 'actions' });
    const cancel = el('button', { type: 'button', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dialog.close());
    actions.append(cancel, el('button', { textContent: 'Save', className: 'primary' }));
    form.append(actions);
    form.addEventListener('submit', async () => {
      const changes = Object.fromEntries(reads.map(([key, read]) => [key, read()]));
      changes.keybindings = Object.fromEntries(keys.filter(([, box]) => box.value.trim()).map(([c, box]) => [c.id, box.value.trim()]));
      onChange(await api.saveSettings(changes));
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  return { open };
}
