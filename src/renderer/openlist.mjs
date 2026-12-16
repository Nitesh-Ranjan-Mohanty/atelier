// The "Open editors" section: every card on the canvas, one click away.
import { codicon, fileIcon } from './icons.mjs';

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

function describe(card) {
  if (card.editor) {
    const slash = card.id.lastIndexOf('/');
    return { kind: 0, name: card.id.slice(slash + 1), detail: card.id.slice(0, Math.max(slash, 0)), icon: () => fileIcon(card.id) };
  }
  if (card.web) return { kind: 1, name: card.url === 'about:blank' ? 'New preview' : card.url, detail: '', icon: () => codicon('globe') };
  return { kind: 2, name: card.term?.title ?? 'terminal', detail: '', icon: () => codicon('terminal') };
}

export function createOpenList({ list, count, cards, gitOf, onJump, onClose }) {
  let active = null;
  let drawn = '';

  function draw() {
    // Files first, by name; the order does not move as you jump around.
    const rows = [...cards.values()]
      .map((card) => ({ card, ...describe(card) }))
      .sort((a, b) => a.kind - b.kind || a.name.localeCompare(b.name) || a.detail.localeCompare(b.detail))
      .map((r) => ({ ...r, git: r.card.editor ? gitOf(r.card.id) : null }));
    // Called on every pan and zoom, so only touch the DOM when something shown has changed.
    const next = JSON.stringify(rows.map((r) => [r.card.id, r.name, r.git, !!r.card.dirty, r.card === active]));
    if (next === drawn) return;
    drawn = next;
    count.textContent = rows.length;
    list.replaceChildren(...rows.map(({ card, name, detail, icon, git }) => {
      const li = el('li', { title: card.editor ? card.id : name });
      li.dataset.card = card.id;
      li.classList.toggle('selected', card === active);
      li.classList.toggle('dirty', !!card.dirty);
      if (git) li.classList.add(`git-${git}`);
      const close = el('button', { title: 'Close' });
      close.append(codicon('close'), codicon('circle-filled'));
      close.addEventListener('click', (e) => { e.stopPropagation(); onClose(card); });
      li.append(close, icon(), el('span', { className: 'name', textContent: name }), el('small', { textContent: detail }));
      if (git && git !== 'I') li.append(el('span', { className: 'badge', textContent: git }));
      li.addEventListener('click', () => onJump(card));
      // Middle click closes, as on a VS Code tab.
      li.addEventListener('auxclick', (e) => { if (e.button === 1) onClose(card); });
      return li;
    }));
    list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  return {
    draw,
    setActive: (card) => { active = card; draw(); },
  };
}
