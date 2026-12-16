// Shell sessions, and the panel at the bottom that holds them in tabs. A session's element can move
// between the panel and a canvas card while its shell keeps running.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { codicon } from './icons.mjs';
import { popup, confirmBox } from './ask.mjs';

const THEME = {
  background: '#181818', foreground: '#cccccc', cursor: '#cccccc', selectionBackground: '#264f78',
  black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
};

// xterm reads mouse positions in screen pixels but measures its cells unscaled, so on a zoomed
// canvas a selection would land in the wrong place. Map the pointer back before xterm sees it.
let held = null; // the terminal a drag started in
function unscale(e) {
  const over = e.target instanceof Element ? e.target.closest('.card .xterm') : null;
  if (e.type === 'mousedown') held = over;
  const xterm = held ?? over;
  if (e.type === 'mouseup') held = null;
  const screen = xterm?.querySelector('.xterm-screen');
  if (!screen || (e.type === 'wheel' && e.ctrlKey)) return;
  const box = screen.getBoundingClientRect();
  const z = box.width / screen.offsetWidth;
  if (!z || Math.abs(z - 1) < 0.001) return;
  Object.defineProperties(e, {
    clientX: { value: box.left + (e.clientX - box.left) / z },
    clientY: { value: box.top + (e.clientY - box.top) / z },
  });
}
for (const type of ['mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'wheel']) window.addEventListener(type, unscale, true);

export function createSessions({ api, onLink, report, settings, appKey, menu }) {
  const all = new Map(); // id -> session
  api.onTermData((id, data) => all.get(id)?.term.write(data));
  api.onTermExit((id) => {
    const session = all.get(id);
    if (!session) return;
    all.delete(id);
    session.onExit();
    session.dispose();
  });

  // Starts a shell shown inside parent; null if it could not start.
  return async function start(parent, open) {
    const host = Object.assign(document.createElement('div'), { className: 'term' });
    parent.append(host);
    const term = new Terminal({
      theme: THEME, fontSize: 13, cursorBlink: true, scrollback: settings()['terminal.scrollback'],
      fontFamily: '"Cascadia Code", Consolas, "DejaVu Sans Mono", monospace',
    });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.loadAddon(new WebLinksAddon((_e, url) => onLink(url)));
    term.open(host);
    const fit = () => { if (host.clientHeight > 0) fitter.fit(); };
    const dispose = () => { term.dispose(); host.remove(); };
    fit();

    let id;
    let name;
    try {
      ({ id, name } = await (open ?? api.termCreate)(term.cols, term.rows));
    } catch (err) {
      dispose();
      report(`Could not start a terminal: ${err.message.replace(/^.*?Error: /, '')}`);
      return null;
    }
    term.onData((data) => api.termWrite(id, data));
    term.onResize(({ cols, rows }) => api.termResize(id, cols, rows));
    const copy = () => {
      if (!term.hasSelection()) return false;
      api.copyText(term.getSelection());
      term.clearSelection();
      return true;
    };
    const paste = () => api.readClipboard().then((text) => text && term.paste(text));
    // As in Windows Terminal: Ctrl+C copies when text is selected and interrupts when not.
    const clipboardAction = (e) => {
      if (e.altKey || e.metaKey) return null;
      const { code, ctrlKey: ctrl, shiftKey: shift } = e;
      if (ctrl && code === 'KeyC' && (shift || term.hasSelection())) return copy;
      if (ctrl && !shift && code === 'Insert') return copy;
      if ((ctrl && code === 'KeyV') || (shift && !ctrl && code === 'Insert')) return paste;
      return null;
    };
    term.attachCustomKeyEventHandler((e) => {
      if (appKey(e)) return false; // left for the app
      if (e.type !== 'keydown') return true;
      const action = clipboardAction(e);
      if (!action) return true;
      e.preventDefault(); // or the browser would paste a second time
      action();
      return false;
    });
    host.addEventListener('contextmenu', (e) => popup(menu, e, [
      term.hasSelection() && ['Copy', () => { copy(); term.focus(); }],
      ['Paste', () => { paste(); term.focus(); }],
      ['Select all', () => term.selectAll()],
      ['Clear', () => { term.clear(); term.focus(); }],
    ]));

    const session = {
      title: open ? name : `${name} ${id}`,
      fleeting: !!open, // not started again with the app
      // Asks first when a program is still running.
      confirmKill: async () => !(await api.termBusy(id)) || confirmBox(`${name} ${id} is still running a program. Stop it?`, { ok: 'Stop', danger: true }),
      term,
      host,
      fit,
      dispose,
      focus: () => term.focus(),
      // Stop the shell and remove the terminal.
      kill: () => { all.delete(id); api.termKill(id); dispose(); },
      onExit: () => {}, // set by whoever is showing the session
    };
    all.set(id, session);
    return session;
  };
}

export function createTerminalPanel({ panel, tabs, body, start, onFloat, onShow }) {
  const terms = new Map(); // session -> tab
  let active = null;

  const fit = () => { if (!panel.hidden) active?.fit(); };
  new ResizeObserver(fit).observe(body);

  function activate(session) {
    active = session;
    for (const [other, tab] of terms) {
      other.host.hidden = other !== session;
      tab.classList.toggle('active', other === session);
    }
    fit();
    session?.focus();
  }

  // Take a session out of the panel without stopping it.
  function detach(session) {
    terms.get(session)?.remove();
    if (!terms.delete(session) || active !== session) return;
    const last = [...terms.keys()].at(-1);
    if (last) activate(last);
    else { active = null; show(false); }
  }

  function adopt(session) {
    panel.hidden = false;
    onShow(true);
    body.append(session.host);
    const tab = Object.assign(document.createElement('div'), { className: 'term-tab' });
    const float = Object.assign(document.createElement('button'), { title: 'Float on canvas', className: 'float' });
    float.append(codicon('multiple-windows'));
    const kill = Object.assign(document.createElement('button'), { title: 'Kill terminal' });
    kill.append(codicon('trash'));
    tab.append(codicon('terminal'), session.title, float, kill);
    tab.addEventListener('click', () => activate(session));
    float.addEventListener('click', (e) => { e.stopPropagation(); detach(session); onFloat(session); });
    kill.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!(await session.confirmKill())) return;
      detach(session);
      session.kill();
    });
    tabs.append(tab);
    session.onExit = () => detach(session);
    terms.set(session, tab);
    activate(session);
  }

  async function add() {
    panel.hidden = false;
    onShow(true);
    for (const other of terms.keys()) other.host.hidden = true;
    const session = await start(body);
    if (session) adopt(session);
    else activate(active);
  }

  function show(visible) {
    panel.hidden = !visible;
    onShow(visible);
    if (!visible) return;
    if (!terms.size) add();
    else activate(active);
  }

  return { add, adopt, show, toggle: () => show(panel.hidden) };
}
