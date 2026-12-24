// What clicking a part of a card's status line does: choose indentation, line endings, encoding
// or language, as VS Code's status bar does.
import { convertIndentation, detectIndentation, run } from './textcommands.mjs';
import { languageChoices } from './languages.mjs';

const SIZES = [1, 2, 3, 4, 6, 8];

/**
 * @param {{ ask: (title: string, items: { label: string, detail?: string, value: any }[]) => Promise<any>, api: any,
 *   report: (text: string) => void, goToLine: () => void,
 *   reopen: (card: any, encoding: string) => Promise<void>, saveWith: (card: any, encoding: string) => Promise<void>,
 *   associate: (card: any, key: string) => Promise<void> }} deps
 */
export function createStatusPickers({ ask, api, report, goToLine, reopen, saveWith, associate }) {
  async function indentation(card, editor) {
    const now = editor.indent();
    const action = await ask('Select action', [
      { label: 'Indent using spaces', value: 'spaces' },
      { label: 'Indent using tabs', value: 'tabs' },
      { label: 'Change tab display size', detail: `now ${now.size}`, value: 'size' },
      { label: 'Convert indentation to spaces', value: 'to-spaces' },
      { label: 'Convert indentation to tabs', value: 'to-tabs' },
      { label: 'Detect indentation from content', value: 'detect' },
    ]);
    if (!action) return;
    const size = async (title) => {
      const n = await ask(title, SIZES.map((v) => ({ label: String(v), detail: v === now.size ? 'current' : '', value: v })));
      return n ?? null;
    };
    if (action === 'spaces' || action === 'tabs') {
      const n = await size(action === 'spaces' ? 'Select tab size for indenting with spaces' : 'Select tab display size');
      if (n) editor.setIndent({ insertSpaces: action === 'spaces', size: n });
    } else if (action === 'size') {
      const n = await size('Select tab display size');
      if (n) editor.setIndent({ insertSpaces: now.insertSpaces, size: n });
    } else if (action === 'detect') {
      editor.setIndent(detectIndentation(card.id, card.text()));
    } else {
      const to = action === 'to-spaces' ? 'spaces' : 'tabs';
      if (!run(card.editor, convertIndentation, to, now.size)) report('Nothing to convert');
      editor.setIndent({ insertSpaces: to === 'spaces', size: now.size });
    }
  }

  async function eol(card, editor) {
    const next = await ask('Select end of line sequence', [
      { label: 'LF', detail: editor.eol() === '\n' ? 'current' : '', value: '\n' },
      { label: 'CRLF', detail: editor.eol() === '\r\n' ? 'current' : '', value: '\r\n' },
    ]);
    if (next) editor.setEol(next);
  }

  async function encoding(card, editor) {
    const action = await ask('Select action', [
      { label: 'Reopen with encoding', detail: 'read the file again as another encoding', value: 'reopen' },
      { label: 'Save with encoding', detail: 'write the file as another encoding', value: 'save' },
    ]);
    if (!action) return;
    const all = await api.encodings();
    const chosen = await ask(action === 'reopen' ? 'Select an encoding to reopen with' : 'Select an encoding to save with',
      all.map((e) => ({ label: e.label, detail: e.id === editor.encoding().id ? 'current' : '', value: e.id })));
    if (!chosen) return;
    if (action === 'reopen') await reopen(card, chosen);
    else await saveWith(card, chosen);
  }

  async function language(card, editor) {
    const choices = languageChoices();
    const now = editor.language();
    const key = await ask('Select language mode', [
      { label: 'Auto detect', detail: 'by the file name', value: { auto: true } },
      ...choices.map((c) => ({ label: c.name, detail: c.name === now.name ? 'current' : '', value: { key: c.key } })),
    ]);
    if (!key) return;
    if (key.auto) editor.setLanguage(undefined);
    else editor.setLanguage(key.key);
    if (!key.auto && key.key) {
      const ext = card.id.includes('.') ? card.id.slice(card.id.lastIndexOf('.')) : '';
      if (ext && (await ask(`Make every ${ext} file ${choices.find((c) => c.key === key.key)?.name}?`, [{ label: 'Only this file', value: 'no' }, { label: `Every ${ext} file`, value: 'yes' }])) === 'yes') await associate(card, key.key);
    }
  }

  return (kind, editor, card) => {
    if (!card) return undefined;
    if (kind === 'position') return goToLine();
    if (kind === 'indentation') return indentation(card, editor);
    if (kind === 'eol') return eol(card, editor);
    if (kind === 'encoding') return encoding(card, editor);
    if (kind === 'language') return language(card, editor);
    return undefined;
  };
}
