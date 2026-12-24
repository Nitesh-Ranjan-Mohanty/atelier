// Workbench commands: closing and cycling editors, full screen and zen mode, zoom, help, notifications.
import { infoBox } from './ask.mjs';

/**
 * The files in the order Ctrl+Tab walks them: the one used last first, then the ones used before it, then any
 * that were never used.
 * @param {string[]} recent paths, most recent first
 * @param {string[]} open paths that are open
 */
export function cycleOrder(recent, open) {
  return [...recent.filter((p) => open.includes(p)), ...open.filter((p) => !recent.includes(p))];
}

/** One step along a ring of n places, in a direction (1 or -1). */
export const stepAround = (at, direction, n) => (((at + direction) % n) + n) % n;

/**
 * @param {{ cards: () => any[], active: () => any, closeCard: (card: any) => any, openFile: (path: string) => any, status: (text: string) => void,
 *   recent: () => string[], closed: string[], api: any, ask: any, jump: (card: any) => void, welcome: () => void, notifications: () => string[],
 *   toggleZen: () => void }} deps
 */
export function workbenchCommands({ cards, active, closeCard, openFile, status, recent, closed, api, ask, jump, welcome, notifications, toggleZen }) {
  const editors = () => cards().filter((c) => c.editor || c.diff || c.mirrorOf);
  const closeThese = async (list) => { for (const c of list) await closeCard(c); };
  // While Ctrl is held, each press goes one further along the order the files were used in when it began.
  let cycle = null;
  window.addEventListener('keyup', (e) => { if (e.key === 'Control') cycle = null; });
  window.addEventListener('blur', () => { cycle = null; });
  const cycleBy = (direction) => async () => {
    cycle ??= { order: cycleOrder(recent(), cards().filter((c) => c.editor && !c.mirrorOf).map((c) => c.id)), at: 0 };
    if (cycle.order.length < 2) return status('No other file is open');
    cycle.at = stepAround(cycle.at, direction, cycle.order.length);
    await openFile(cycle.order[cycle.at]);
    const card = cards().find((x) => x.id === cycle.order[cycle.at]);
    if (card) jump(card);
    return undefined;
  };

  return [
    { id: 'editors.closeAll', title: 'View: Close all editors', run: () => closeThese(editors()) },
    { id: 'editors.closeOthers', title: 'View: Close other editors', run: () => closeThese(editors().filter((c) => c !== active())) },
    { id: 'editors.closeSaved', title: 'View: Close saved editors', run: () => closeThese(editors().filter((c) => !c.dirty)) },
    { id: 'editors.reopen', title: 'View: Reopen closed editor', run: async () => { const path = closed.pop(); if (!path) return status('No closed editor to reopen'); await openFile(path); } },
    { id: 'editors.next', title: 'Go: Switch to the editor used before this one', key: 'Ctrl+Tab', run: cycleBy(1) },
    { id: 'editors.previous', title: 'Go: Switch to the editor used after this one', key: 'Ctrl+Shift+Tab', run: cycleBy(-1) },
    { id: 'window.close', title: 'File: Exit', run: () => api.closeWindow() },
    { id: 'window.fullscreen', title: 'View: Toggle full screen', key: 'F11', when: '!debugging', run: () => api.fullScreen() },
    { id: 'view.zen', title: 'View: Toggle zen mode', run: toggleZen },
    { id: 'view.zoomIn', title: 'View: Zoom in', key: 'Ctrl+=', run: () => localStorage.setItem('zoom', String(api.zoom(0.5))) },
    { id: 'view.zoomOut', title: 'View: Zoom out', key: 'Ctrl+-', run: () => localStorage.setItem('zoom', String(api.zoom(-0.5))) },
    { id: 'view.zoomReset', title: 'View: Reset zoom', key: 'Ctrl+0', run: () => localStorage.setItem('zoom', String(api.zoom(0))) },
    { id: 'welcome.show', title: 'Help: Welcome', run: welcome },
    { id: 'help.logs', title: 'Help: Open the log file', run: () => openFile('user:logs/main.log') },
    { id: 'help.devtools', title: 'Help: Toggle developer tools', run: () => api.toggleDevTools() },
    { id: 'help.about', title: 'Help: About', run: async () => {
      const a = await api.about();
      const text = [`Atelier ${a.app}`, `Electron ${a.electron}`, `Chromium ${a.chrome}`, `Node.js ${a.node}`, `V8 ${a.v8}`, a.platform, `Data: ${a.data}`];
      await infoBox('About Atelier', text);
      await api.copyText(text.join('\n'));
    } },
    { id: 'help.accessibility', title: 'Help: Accessibility help', run: () => infoBox('Using Atelier without a mouse or with a screen reader', [
      'Every command is in the command palette (Ctrl+Shift+P) and the menus at the top; Tab moves between controls and Escape closes a window.',
      'In the explorer, the arrow keys move, Enter opens, F2 renames and Delete moves to the trash. Quick open (Ctrl+P) goes to any file by name.',
      'Each file card is an editor: Ctrl+G goes to a line, F12 to a definition, Ctrl+Alt+- goes back. The status line of a card shows the line, indentation, encoding and language; each is a button.',
      'The cards sit on a canvas. Quick open and Go back bring a card into view; Ctrl+Tab switches between the files you used last. "View: Tidy layout" puts the cards in rows.',
      'Colours: "Colour theme" in the palette has high contrast dark and light themes. Settings has line numbers, fonts, cursor style and whitespace display.',
    ]) },
    { id: 'notifications.show', title: 'Notifications: Show earlier messages', run: async () => {
      const list = notifications();
      if (!list.length) return status('No messages yet');
      const pick = await ask('Earlier messages (choose one to copy it)', [...list].reverse().map((text, i) => ({ label: text, detail: i === 0 ? 'latest' : '', value: text })));
      if (pick) await api.copyText(pick);
    } },
  ];
}
