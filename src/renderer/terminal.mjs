// Shell sessions, and the panel at the bottom that holds them in tabs. A session's element can move
// between the panel and a canvas card while its shell keeps running.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { codicon } from './icons.mjs';
import { popup, confirmBox } from './ask.mjs';
import { onTheme, terminalTheme } from './theme.mjs';
import { findIn } from './termfind.mjs';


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

// Where a compiler or test runner says a problem is: "src/app.ts:12:5", "./main.go:7". Only file
// names that look like source are taken, so an address such as example.com:8080 is left alone.
const FILE_AT = /(?<![\w/.:@-])((?:\.{1,2}\/|\/)?(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:m?[jt]sx?|cjs|go|py|rs|c|h|cc|cpp|hpp|java|kt|cs|rb|php|json|ya?ml|md|css|s?css|html|sh|sql|vue|svelte)):(\d+)(?::(\d+))?/g;

export function createSessions({ api, onLink, onFile, report, settings, appKey, menu }) {
  const all = new Map(); // id -> session
  // Terminals follow the light or dark theme without restarting their shells.
  onTheme(() => { for (const session of all.values()) session.term.options.theme = terminalTheme(); });
  // Drawing is acknowledged, so the shell is slowed down when the window cannot keep up.
  api.onTermData((id, data) => all.get(id)?.term.write(data, () => api.termAck(id, data.length)));
  api.onTermExit((id) => {
    const session = all.get(id);
    if (!session) return;
    all.delete(id);
    session.onExit();
    session.dispose();
  });

  const FONT = '"Cascadia Code", Consolas, "DejaVu Sans Mono", monospace';
  const looks = (s) => ({ fontSize: Math.min(40, Math.max(6, Number(s['terminal.fontSize']) || 13)), fontFamily: s['terminal.fontFamily'] ? `${s['terminal.fontFamily']}, ${FONT}` : FONT, cursorStyle: s['terminal.cursorStyle'] || 'block', cursorBlink: s['terminal.cursorBlinking'] !== false });

  // Starts a shell shown inside parent; null if it could not start. options say which profile and folder.
  async function start(parent, open, options) {
    const host = Object.assign(document.createElement('div'), { className: 'term' });
    parent.append(host);
    const term = new Terminal({ theme: terminalTheme(), scrollback: settings()['terminal.scrollback'], ...looks(settings()) });
    const fitter = new FitAddon();
    term.loadAddon(fitter);
    term.loadAddon(new WebLinksAddon((_e, url) => onLink(url)));
    term.registerLinkProvider({
      provideLinks(y, done) {
        const line = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
        const links = [...line.matchAll(FILE_AT)].map((m) => ({
          range: { start: { x: m.index + 1, y }, end: { x: m.index + m[0].length, y } },
          text: m[0],
          activate: () => onFile?.(m[1], Number(m[2]), Number(m[3] ?? 1) - 1),
        }));
        done(links.length ? links : undefined);
      },
    });
    term.open(host);
    const fit = () => { if (host.clientHeight > 0) fitter.fit(); };
    const dispose = () => { term.dispose(); host.remove(); };
    fit();

    let id;
    let name;
    try {
      ({ id, name } = await (open ?? ((cols, rows) => api.termCreate(cols, rows, options)))(term.cols, term.rows));
    } catch (err) {
      dispose();
      report(`Could not start a terminal: ${err.message.replace(/^.*?Error: /, '')}`);
      return null;
    }
    term.onData((data) => api.termWrite(id, data));
    // Selecting copies, when that is how the person wants it.
    term.onSelectionChange(() => { if (settings()['terminal.copyOnSelection'] && term.hasSelection()) api.copyText(term.getSelection()); });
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
      // Ctrl+F searches what the terminal shows, as in VS Code.
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyF') { e.preventDefault(); openFind(); return false; }
      const action = clipboardAction(e);
      if (!action) return true;
      e.preventDefault(); // or the browser would paste a second time
      action();
      return false;
    });
    // ---- find ----
    let bar = null;
    const findState = { matchCase: false, regex: false, at: { row: 0, col: -1 } };
    function openFind() {
      if (bar) { bar.querySelector('input').focus(); bar.querySelector('input').select(); return; }
      bar = Object.assign(document.createElement('div'), { className: 'term-find' });
      const input = Object.assign(document.createElement('input'), { placeholder: 'Find', spellcheck: false });
      input.setAttribute('aria-label', 'Find in this terminal');
      const note = Object.assign(document.createElement('span'), { className: 'note' });
      const button = (title, icon, run) => { const b = Object.assign(document.createElement('button'), { type: 'button', title }); b.append(codicon(icon)); b.addEventListener('click', run); return b; };
      const go = (direction) => {
        const buf = term.buffer.active;
        const found = findIn((row) => buf.getLine(row)?.translateToString(true), buf.length, input.value, { ...findState, from: findState.at, direction });
        if (!found) { note.textContent = input.value ? 'No results' : ''; term.clearSelection(); return; }
        note.textContent = '';
        findState.at = { row: found.row, col: direction > 0 ? found.col : found.col };
        term.select(found.col, found.row, found.length);
        term.scrollToLine(Math.max(0, found.row - Math.floor(term.rows / 2)));
      };
      const toggle = (key, icon, title) => { const b = button(title, icon, () => { findState[key] = !findState[key]; b.setAttribute('aria-pressed', String(findState[key])); findState.at = { row: 0, col: -1 }; go(1); }); b.setAttribute('aria-pressed', String(findState[key])); return b; };
      const close = () => { bar.remove(); bar = null; term.clearSelection(); term.focus(); };
      input.addEventListener('input', () => { findState.at = { row: 0, col: -1 }; go(1); });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') { e.preventDefault(); close(); }
      });
      bar.append(input, toggle('matchCase', 'case-sensitive', 'Match case'), toggle('regex', 'regex', 'Use regular expression'), note, button('Previous match (Shift+Enter)', 'arrow-up', () => go(-1)), button('Next match (Enter)', 'arrow-down', () => go(1)), button('Close (Escape)', 'close', close));
      host.append(bar);
      input.focus();
    }

    host.addEventListener('contextmenu', (e) => popup(menu, e, [
      term.hasSelection() && ['Copy', () => { copy(); term.focus(); }],
      ['Paste', () => { paste(); term.focus(); }],
      ['Select all', () => term.selectAll()],
      ['Find…', () => openFind()],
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
      rename: async () => {}, // set by the panel
      write: (text) => api.termWrite(id, text),
      find: openFind,
      clear: () => term.clear(),
    };
    all.set(id, session);
    return session;
  }
  // New font, cursor and colours for every terminal that is open.
  start.applySettings = (s) => {
    for (const session of all.values()) {
      Object.assign(session.term.options, looks(s));
      session.fit();
    }
  };
  return start;
}

export function createTerminalPanel({ panel, tabs, body, start, onFloat, onShow, menu, ask }) {
  // A tab is a group of terminals shown next to each other (a split); the group on show fills the panel.
  const groups = []; // { tab, sessions: [] }
  let active = null;
  let focused = null; // the terminal that last had the keys
  const MAX_SPLIT = 4;

  const groupOf = (session) => groups.find((g) => g.sessions.includes(session));
  const label = (group) => group.sessions.map((s) => s.title).join(' | ');
  const fit = () => { if (!panel.hidden) for (const s of active?.sessions ?? []) s.fit(); };
  new ResizeObserver(fit).observe(body);

  function activate(group, session) {
    active = group;
    for (const g of groups) {
      for (const s of g.sessions) s.host.hidden = g !== group;
      g.tab.classList.toggle('active', g === group);
    }
    body.classList.toggle('split', !!group && group.sessions.length > 1);
    fit();
    const target = session && group?.sessions.includes(session) ? session : group?.sessions.includes(focused) ? focused : group?.sessions.at(-1);
    target?.focus();
  }

  function retitle(group) {
    group.tab.querySelector('.name').textContent = label(group);
  }

  // Take a session out of the panel without stopping it.
  function detach(session) {
    const group = groupOf(session);
    if (!group) return;
    group.sessions.splice(group.sessions.indexOf(session), 1);
    if (group.sessions.length) {
      retitle(group);
      if (active === group) activate(group);
      return;
    }
    group.tab.remove();
    groups.splice(groups.indexOf(group), 1);
    if (active !== group) return;
    active = null;
    if (groups.length) activate(groups.at(-1));
    else show(false);
  }

  function track(session, group) {
    session.host.addEventListener('focusin', () => { focused = session; });
    session.onExit = () => detach(session);
    session.rename = async () => {
      const name = await ask('Name of this terminal', null, session.title);
      if (!name) return;
      session.title = name;
      retitle(group);
    };
  }

  // A session joins the panel as a tab of its own, or (with a group) beside the terminals already there.
  function adopt(session, into) {
    panel.hidden = false;
    onShow(true);
    body.append(session.host);
    let group = into;
    if (!group) {
      const tab = Object.assign(document.createElement('div'), { className: 'term-tab' });
      const float = Object.assign(document.createElement('button'), { title: 'Float on canvas', className: 'float' });
      float.append(codicon('multiple-windows'));
      const kill = Object.assign(document.createElement('button'), { title: 'Kill terminal' });
      kill.append(codicon('trash'));
      tab.append(codicon('terminal'), Object.assign(document.createElement('span'), { className: 'name' }), float, kill);
      group = { tab, sessions: [] };
      tab.addEventListener('click', () => activate(group));
      tab.addEventListener('dblclick', () => (focused && group.sessions.includes(focused) ? focused : group.sessions[0])?.rename());
      tab.addEventListener('contextmenu', (e) => popup(menu, e, [
        ['Split', () => split(group)],
        ['Rename…', () => (group.sessions.includes(focused) ? focused : group.sessions[0])?.rename()],
        ['Move to canvas', () => { const s = group.sessions.includes(focused) ? focused : group.sessions.at(-1); detach(s); onFloat(s); }],
        ['Kill', () => killGroup(group)],
      ]));
      float.addEventListener('click', (e) => { e.stopPropagation(); const s = group.sessions.includes(focused) ? focused : group.sessions.at(-1); detach(s); onFloat(s); });
      kill.addEventListener('click', async (e) => { e.stopPropagation(); await killGroup(group); });
      tabs.append(tab);
      groups.push(group);
    }
    group.sessions.push(session);
    track(session, group);
    retitle(group);
    activate(group, session);
  }

  async function killGroup(group) {
    for (const s of [...group.sessions]) {
      if (!(await s.confirmKill())) return;
      detach(s);
      s.kill();
    }
  }

  // With a function, the shell comes from it (a task, say); an event from a click is ignored.
  async function add(open, options) {
    panel.hidden = false;
    onShow(true);
    for (const g of groups) for (const s of g.sessions) s.host.hidden = true;
    const session = await start(body, typeof open === 'function' ? open : undefined, options);
    if (session) adopt(session);
    else activate(active);
    return session;
  }

  // Another terminal next to the one in front, in the same tab.
  async function split(group = active, options) {
    if (!group) return add(undefined, options);
    if (group.sessions.length >= MAX_SPLIT) return null;
    const session = await start(body, undefined, options);
    if (session) adopt(session, group);
    return session;
  }

  function show(visible) {
    panel.hidden = !visible;
    onShow(visible);
    if (!visible) return;
    if (!groups.length) add();
    else activate(active ?? groups.at(-1));
  }

  const sessions = () => groups.flatMap((g) => g.sessions);
  return {
    add,
    adopt: (session) => adopt(session),
    show,
    toggle: () => show(panel.hidden),
    split: (options) => split(active, options),
    /** The terminal that has the keys: the one last used in the tab on show. */
    current: () => (active?.sessions.includes(focused) ? focused : active?.sessions.at(-1) ?? null),
    rename: () => (active?.sessions.includes(focused) ? focused : active?.sessions.at(-1))?.rename(),
    sessions,
    killAll: async () => { for (const g of [...groups]) await killGroup(g); },
  };
}
