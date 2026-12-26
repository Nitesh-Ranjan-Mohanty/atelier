// The Agent Code Factory window: sessions on the left; on the right a form for a new motion, or the floor of a session, where members speak, reply and
// vote, the Clerk's record grows, and a person accepts or rejects what the chamber recommends. Nothing is kept here: the session is
// read back from its pages every time the main process says something changed.
import { codicon } from './icons.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const message = (err) => String(err?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^.*?Error: /, '');
const TOOLS = { claude: 'Claude Code', cursor: 'Cursor' };
const STAGES = { inquiry: "The Researcher is answering the members' questions", answering: 'The Researcher is looking for answers', ideas: 'Members are offering ideas', board: 'The Speaker is writing the board', research: 'The researcher is reading the project', speeches: 'Members are speaking', replies: 'Members are replying and voting', resolution: 'The Speaker and the Clerk are writing it up', review: 'The reviewer is checking the work' };

/**
 * @param {HTMLElement} body
 * @param {{ api: any, wiki: any, openPath: (path: string) => void, confirm: (text: string, options?: any) => Promise<boolean>, report: (text: string) => void,
 *   openFiles: () => string[], startTerminal: (open: (cols: number, rows: number) => Promise<any>) => Promise<unknown> }} ctx
 * @param {{ mode?: string, session?: string }} [args]
 */
export function parlamentTool(body, { api, wiki, openPath, confirm, report, openFiles, startTerminal }, args = {}) {
  let sessions = [];
  let current = null;
  let mode = args.mode === 'new' ? 'new' : 'floor';
  let info = { members: [], defaults: [], available: [], research: [], current: '', mix: false, enabled: true };
  let problem = '';
  let busy = false;
  let turn = 0; // which choice of session is the latest: an answer from an earlier one is dropped
  let looks = 0; // which look at the session on show is the latest: an older look that arrives late is dropped
  let picked = ''; // the tool chosen for the session on show
  let newKind = 'motion'; // what the form makes: a motion to decide, or a brainstorm
  let prefill = null; // text the form starts with (a motion made from a brainstorm)
  let deciding = null; // 'accepted' or 'rejected' while the person is giving a statement with the decision, or 'reopen' while giving the reason to carry on
  let reopenAt = 'panel'; // where the reopening form is drawn: beside the button that was pressed, at the top or in the decision panel
  let drafts = { say: '', reason: '', answers: {}, editing: {}, web: false, inquiry: null, inquiryWeb: null }; // inquiry: null means the session's own choice // what is typed and not yet sent, kept when the window is drawn again

  const list = el('nav', { className: 'pl-list' });
  list.setAttribute('aria-label', 'Planning history');
  const main = el('div', { className: 'pl-main' });
  body.append(el('div', { className: 'pl' }, list, main));

  // What went wrong is shown above whatever is on show, without drawing it again, so a form keeps what was typed in it.
  function showProblem() {
    main.querySelector('.pl-problem')?.remove();
    if (problem) main.prepend(el('p', { className: 'pl-problem', role: 'alert' }, codicon('error'), ` ${problem}`));
    main.scrollTop = 0;
  }
  const attempt = async (work) => {
    problem = '';
    main.querySelector('.pl-problem')?.remove();
    try { return await work(); } catch (err) { problem = message(err); showProblem(); return undefined; }
  };

  async function loadInfo() {
    const [members, providers] = await Promise.all([api.parlament('members'), api.parlament('providers')]);
    info = { ...info, ...members, ...providers };
  }
  async function loadSessions() { sessions = await api.parlament('sessions'); }
  // `auto` is the choice made for the person when the window opens: it must not undo their going to the new-motion form while it loaded.
  async function select(id, auto = false) {
    const mine = ++turn;
    looks++;
    const found = await attempt(() => api.parlament('session', id));
    if (found && mine === turn && !(auto && mode === 'new')) { current = found; mode = 'floor'; picked = ''; deciding = null; drafts.inquiry = null; drafts.inquiryWeb = null; drafts.web = false; draw(); }
  }

  // ---- the list ----

  let lastList = ''; // what the list was last drawn from: drawn again only when that changed, so a click is not lost to a list replaced under the pointer
  function drawList() {
    const shown = JSON.stringify([mode === 'floor' ? current?.id : null, sessions.map((x) => [x.id, x.title, x.status, x.running, x.date])]);
    if (shown === lastList) return;
    lastList = shown;
    const fresh = el('button', { type: 'button', className: 'text primary' }, codicon('add'), 'New brief');
    fresh.addEventListener('click', () => { mode = 'new'; problem = ''; prefill = null; newKind = 'motion'; draw(); });
    const items = sessions.length ? el('ul', { className: 'pl-sessions' }, ...sessions.map((s) => {
      const b = el('button', { type: 'button', className: 'pl-session' }, el('span', { className: 'pl-title', textContent: s.title }),
        el('span', { className: 'pl-meta' }, el('span', { className: `wk-status s-${s.status.replace(/\W+/g, '-')}`, textContent: s.running ? 'sitting…' : s.status }), el('span', { className: 'pl-date', textContent: s.date })));
      if (mode === 'floor' && current?.id === s.id) b.setAttribute('aria-current', 'true');
      b.addEventListener('click', () => select(s.id));
      return el('li', {}, b);
    })) : el('p', { className: 'pl-none', textContent: 'Create a brief to compare proposals.' });
    list.replaceChildren(el('div', { className: 'pl-list-head' }, el('h2', { textContent: 'Sessions' }), fresh), items);
  }

  // ---- a new motion ----

  function drawNew() {
    const thinking = newKind === 'brainstorm';
    const title = el('input', { id: 'pl-title', type: 'text', spellcheck: false, placeholder: thinking ? 'For example: Where could session data live' : 'For example: Use Postgres for sessions', value: prefill?.title ?? '' });
    const motion = el('textarea', { id: 'pl-motion', rows: 7, spellcheck: true, value: prefill?.motion ?? '', placeholder: thinking ? 'What do you want to think about? What is the problem, what have you tried, and what would a good answer look like?' : 'What is proposed, and why? What would change, who is affected, and what is the alternative?' });
    const files = el('textarea', { id: 'pl-files', rows: 3, spellcheck: false, value: prefill?.files ?? '', placeholder: 'Files the members should read, one path a line' });
    const kinds = el('div', { className: 'pl-seats' });
    kinds.setAttribute('role', 'group');
    kinds.setAttribute('aria-label', 'What to do');
    for (const [id, label, icon] of [['motion', 'Review a proposal', 'law'], ['brainstorm', 'Brainstorm', 'lightbulb']]) {
      const b = el('button', { type: 'button', className: 'pl-seat' }, codicon(icon), el('span', { textContent: label }));
      b.setAttribute('aria-pressed', String(newKind === id));
      b.addEventListener('click', () => { prefill = { title: title.value, motion: motion.value, files: files.value }; newKind = id; draw(); });
      kinds.append(b);
    }
    const diff = el('input', { id: 'pl-diff', type: 'checkbox' });
    const chosen = new Set(info.defaults);
    const seats = el('div', { className: 'pl-seats' });
    const voting = info.members.filter((m) => m.votes);
    seats.setAttribute('role', 'group');
    seats.setAttribute('aria-label', 'Members to call');
    for (const m of voting) {
      const b = el('button', { type: 'button', className: 'pl-seat', title: m.role }, codicon(m.icon), el('span', { textContent: m.name }));
      b.setAttribute('aria-pressed', String(chosen.has(m.id)));
      b.addEventListener('click', () => { if (chosen.has(m.id)) chosen.delete(m.id); else chosen.add(m.id); b.setAttribute('aria-pressed', String(chosen.has(m.id))); });
      seats.append(b);
    }
    const attach = el('button', { type: 'button', className: 'text' }, codicon('files'), 'Attach the open files');
    attach.addEventListener('click', () => {
      const have = new Set(files.value.split('\n').map((l) => l.trim()).filter(Boolean));
      for (const f of openFiles()) have.add(f);
      files.value = [...have].join('\n');
    });
    const mix = el('input', { id: 'pl-mix', type: 'checkbox', checked: info.mix });
    const research = el('input', { id: 'pl-research', type: 'checkbox' });
    const web = el('input', { id: 'pl-web', type: 'checkbox' });
    const webLine = el('label', { className: 'pl-check pl-indent', htmlFor: 'pl-web', hidden: true }, web, ' Let it search the web too (what it looks up goes to a search engine)');
    research.addEventListener('change', () => { webLine.hidden = !research.checked; if (!research.checked) web.checked = false; });
    const inquiry = el('input', { id: 'pl-inquiry', type: 'checkbox' });
    const iweb = el('input', { id: 'pl-iweb', type: 'checkbox' });
    const iwebLine = el('label', { className: 'pl-check pl-indent', htmlFor: 'pl-iweb', hidden: true }, iweb, ' Let it search the web too (what it looks up goes to a search engine)');
    inquiry.addEventListener('change', () => { iwebLine.hidden = !inquiry.checked; if (!inquiry.checked) iweb.checked = false; });
    const researching = info.research.length && !info.locked
      ? el('div', { className: 'pl-field' }, el('span', { className: 'pl-label', textContent: 'Facts' }),
        el('label', { className: 'pl-check', htmlFor: 'pl-research' }, research, ` Research first: ${TOOLS[info.research[0]]} reads this project (not files that hold secrets) and writes up what it finds, and the members debate from that`),
        webLine,
        el('label', { className: 'pl-check', htmlFor: 'pl-inquiry' }, inquiry, thinking
          ? ` Answer their questions: after each round the Researcher looks into the questions the members asked, and the board and the next round use what it finds`
          : ` Answer their questions: after the speeches the Researcher looks into the questions the members asked, and every member hears the answers before they reply`),
        iwebLine, el('p', { className: 'pl-hint', textContent: 'The members cannot look anything up themselves; they only see the motion, your material and what the Researcher finds. The Researcher can read, and cannot change anything.' }))
      : el('p', { className: 'pl-hint', textContent: 'Research needs Claude Code, which is not available here, so the members will work only from the motion and the material.' });
    let tool = info.available.includes(info.current) ? info.current : info.available[0] ?? '';
    const who = el('p', { className: 'pl-who' });
    const explain = () => {
      who.textContent = info.locked ? 'AI is turned off by your organisation, so the members cannot be convened. You can still put the motion.'
        : !info.available.length ? 'No AI tool is installed here (claude or cursor-agent), so the members cannot be convened. You can still put the motion.'
          : `The members will be your ${TOOLS[tool] ?? tool}, which sees only what is on this page and the files you attach.${info.current ? '' : ' AI help is off in the settings; choosing a tool here is for this session only.'}`;
    };
    explain();
    const toolChoice = el('div', { className: 'pl-seats' });
    toolChoice.setAttribute('role', 'group');
    toolChoice.setAttribute('aria-label', 'AI tool for the members');
    if (!info.locked && info.available.length > 1) {
      for (const a of info.available) {
        const b = el('button', { type: 'button', className: 'pl-seat' }, codicon('hubot'), el('span', { textContent: TOOLS[a] ?? a }));
        b.setAttribute('aria-pressed', String(a === tool));
        b.addEventListener('click', () => { tool = a; for (const x of toolChoice.children) x.setAttribute('aria-pressed', String(x === b)); explain(); });
        toolChoice.append(b);
      }
    }
    const make = async (andConvene) => {
      if (busy) return;
      busy = true;
      const created = await attempt(() => api.parlament('create', {
        title: title.value, motion: motion.value, files: files.value.split('\n').map((l) => l.trim()).filter(Boolean), diff: diff.checked,
        members: voting.filter((m) => chosen.has(m.id)).map((m) => m.id), provider: tool, research: research.checked, web: web.checked, inquiry: inquiry.checked, inquiryWeb: iweb.checked, kind: newKind,
      }));
      busy = false;
      if (!created) return;
      current = created;
      mode = 'floor';
      prefill = null;
      await loadSessions();
      wiki.refresh();
      draw();
      if (andConvene) await convene(false, mix.checked, tool);
    };
    const put = el('button', { type: 'button', className: 'text' }, thinking ? 'Save it' : 'Save brief');
    const go = el('button', { type: 'button', className: 'text primary' }, codicon('play'), thinking ? 'Start brainstorming' : 'Run planning review');
    put.addEventListener('click', () => make(false));
    go.addEventListener('click', () => make(true));
    const tools = info.available.length > 1
      ? el('label', { className: 'pl-check', htmlFor: 'pl-mix' }, mix, ` Give members different tools (${info.available.map((a) => TOOLS[a] ?? a).join(', ')}), for opinions that do not all come from one model`)
      : null;
    main.replaceChildren(...[
      el('h2', { textContent: thinking ? 'A new brainstorm' : 'New planning brief' }),
      el('div', { className: 'pl-field' }, el('span', { className: 'pl-label', textContent: 'What do you want to do?' }), kinds),
      el('p', { className: 'pl-lead', textContent: thinking
        ? 'Each member offers ideas from their own point of view, then they build on one another. You can add your own and say which to pursue, run another round, and when you are ready turn the best into a motion to decide.'
        : 'The members debate it before anyone builds anything. The Clerk writes everything up as pages of the wiki, and a decision is only accepted when you accept it.' }),
      el('div', { className: 'pl-field' }, el('label', { htmlFor: 'pl-title', textContent: 'Title' }), title),
      el('div', { className: 'pl-field' }, el('label', { htmlFor: 'pl-motion', textContent: thinking ? 'What are we thinking about?' : 'The brief' }), motion),
      el('div', { className: 'pl-field' }, el('span', { className: 'pl-label', id: 'pl-seats-label', textContent: 'Review personas' }), seats,
        el('p', { className: 'pl-hint', textContent: thinking ? 'The Speaker writes the board after each round. Nobody votes in a brainstorm.' : 'The Speaker chairs and writes the resolution, and the Clerk records. Neither votes.' })),
      el('div', { className: 'pl-field' }, el('label', { htmlFor: 'pl-files', textContent: 'Material (optional)' }), files,
        el('div', { className: 'pl-row' }, attach, el('label', { className: 'pl-check', htmlFor: 'pl-diff' }, diff, ' Include my uncommitted changes')),
        el('p', { className: 'pl-hint', textContent: 'Files that usually hold secrets are never sent, and anything that looks like a secret is removed first.' })),
      researching,
      toolChoice.childElementCount ? el('div', { className: 'pl-field' }, el('span', { className: 'pl-label', textContent: 'Which AI tool' }), toolChoice) : null,
      tools,
      who,
      el('div', { className: 'pl-row pl-actions' }, put, go),
    ].filter(Boolean));
    title.focus();
  }

  // ---- the floor ----

  // Convenes a motion, or runs a round of a brainstorm.
  async function convene(again, mix, provider) {
    if (!current) return;
    const thinking = current.kind === 'brainstorm';
    if (again && !thinking && !(await confirm('Convene this session again? The speeches, votes and minutes are written again; the decision page is rewritten.', { ok: 'Repeat review' }))) return;
    const inquiry = drafts.inquiry ?? current.inquiry;
    const choice = { inquiry, inquiryWeb: inquiry && (drafts.inquiryWeb ?? current.inquiryWeb) };
    await attempt(() => api.parlament(thinking ? 'brainstorm' : 'convene', current.id, { ...(mix === undefined ? {} : { mix }), ...(provider ? { provider } : {}), ...choice }));
    drafts.inquiry = null;
    drafts.inquiryWeb = null;
    await refresh();
  }

  // A motion to decide, started from what a brainstorm came to: the shortlist and what it suggested, with the board attached.
  function motionFrom(s) {
    prefill = {
      title: `Decide: ${s.title}`,
      motion: `This comes from the brainstorm "${s.title}", whose board is attached.\n\nThe shortlist was:\n${s.board.shortlist}\n\nIt suggested these decisions:\n${s.board.motions}\n\nWhich should we pursue, and what must be true for it to work?`,
      files: s.pages.board ?? '',
    };
    newKind = 'motion';
    mode = 'new';
    draw();
  }

  // A look at the session on show. It is dropped if another session was chosen meanwhile (a refresh must not undo that choice), or if a newer
  // look, or something the person did, has put the session on show since (an old look that arrives late must not put it back as it was).
  async function refresh() {
    if (!current) return;
    const mine = turn;
    const look = ++looks;
    const id = current.id;
    const found = await api.parlament('session', id).catch(() => null);
    if (found && mine === turn && look === looks && current?.id === id) { current = found; draw(); }
  }

  const voteChip = (v) => el('span', { className: `pl-vote v-${v}`, textContent: v });

  function member(m, s) {
    const sitting = s.running;
    const thinking = s.kind === 'brainstorm';
    const state = (kind, label) => {
      const value = m[kind];
      if (value === 'done') return el('span', { className: 'pl-state done' }, codicon('check'), ` ${label} done`);
      if (value === 'absent') return el('span', { className: 'pl-state absent' }, codicon('circle-slash'), ' could not speak');
      const live = sitting && ((kind === 'speech' && ['speeches', 'ideas'].includes(sitting.stage)) || (kind === 'reply' && sitting.stage === 'replies'));
      return el('span', { className: `pl-state ${live ? 'live' : ''}` }, codicon(live ? 'loading' : 'circle-large-outline'), live ? ' speaking…' : ` ${label} waiting`);
    };
    const read = (folder, text) => {
      const b = el('button', { type: 'button', className: 'pl-read' }, text);
      b.setAttribute('aria-label', `${text}: ${m.name}`);
      b.addEventListener('click', () => openPath(thinking ? `${s.folder}/rounds/round-${s.shownRound}/${m.id}.md` : `${s.folder}/${folder}/${m.id}.md`));
      return b;
    };
    return el('article', { className: 'pl-member' },
      el('header', {}, codicon(m.icon), el('h4', { textContent: m.name }), m.provider ? el('span', { className: 'pl-tool', textContent: TOOLS[m.provider] ?? m.provider }) : null),
      el('p', { className: 'pl-role', textContent: m.role }),
      m.position ? el('blockquote', { textContent: m.position }) : null,
      el('div', { className: 'pl-states' }, state('speech', thinking ? 'Ideas' : 'Speech'), m.speech === 'done' ? read('speeches', 'Read') : null),
      thinking ? null : el('div', { className: 'pl-states' }, state('reply', 'Reply'), m.reply === 'done' ? read('rebuttals', 'Read') : null),
      m.vote ? el('div', { className: 'pl-ballot' }, voteChip(m.vote), m.condition ? el('span', { className: 'pl-condition', textContent: m.condition }) : null) : null);
  }

  function steps(s) {
    if (s.kind === 'brainstorm') {
      const list1 = [['The question', true], ...(s.research || s.pages.research ? [['Research', !!s.pages.research]] : []), [s.round ? `Round ${s.round} of ideas` : 'Ideas', s.round > 0], ...(s.inquiry || s.pages.inquiry ? [['Inquiry', !!s.pages.inquiry || !!s.pages.board]] : []), ['The board', !!s.pages.board]];
      const at1 = list1.findIndex(([, done]) => !done);
      return el('ol', { className: 'pl-steps' }, ...list1.map(([name, done], i) => {
        const li = el('li', { className: done ? 'done' : i === at1 ? 'now' : '' }, codicon(done ? 'pass-filled' : i === at1 ? 'circle-filled' : 'circle-large-outline'), el('span', { textContent: name }));
        if (i === at1) li.setAttribute('aria-current', 'step');
        return li;
      }));
    }
    const voters = s.members.filter((m) => m.voting);
    const spoke = voters.length > 0 && voters.every((m) => m.speech !== 'waiting');
    const replied = voters.length > 0 && voters.every((m) => m.reply !== 'waiting');
    const list2 = [
      ['The brief', true], ...(s.research || s.pages.research ? [['Research', !!s.pages.research]] : []), ['Speeches', spoke], ...(s.inquiry || s.pages.inquiry ? [['Inquiry', !!s.pages.inquiry || replied]] : []), ['Replies and votes', replied], ['Resolution', !!s.decision],
      ['Decision enacted', ['enacted', 'closed'].includes(s.status)], ['Carried out and reviewed', !!s.review],
    ];
    const at = list2.findIndex(([, done]) => !done);
    return el('ol', { className: 'pl-steps' }, ...list2.map(([name, done], i) => {
      const li = el('li', { className: done ? 'done' : i === at ? 'now' : '' }, codicon(done ? 'pass-filled' : i === at ? 'circle-filled' : 'circle-large-outline'), el('span', { textContent: name }));
      if (i === at) li.setAttribute('aria-current', 'step');
      return li;
    }));
  }

  // Accepting or rejecting is the person's, and can come with what they have to say about it.
  async function enact(outcome) {
    const done = await attempt(() => api.parlament('enact', current.id, outcome, drafts.reason));
    if (done) { current = done; looks++; deciding = null; drafts.reason = ''; report(`${current.decision.title} is ${outcome}`); wiki.refresh(); await loadSessions(); draw(); }
  }

  // What the members asked: each question, with a box for the answer, or the Researcher to find it in the project. Nobody else answers them.
  function questionsPanel(s) {
    if (!s.questions.length) return null;
    const open = s.questions.filter((q) => !q.answer);
    const canResearch = info.research.length > 0 && !info.locked;
    const box = el('section', { className: 'pl-panel', id: 'pl-questions' }, el('h3', { textContent: open.length ? `Questions for you (${open.length} open)` : 'Questions for you' }));
    box.append(el('p', { className: 'pl-hint', textContent: s.inquiry
      ? 'Members ask these in their speeches. In each sitting the Researcher looks into them, and what it cannot settle stays here for you. Answers are written into the record, and the members are told them the next time they sit.'
      : 'Members ask these in their speeches, and nobody answers them unless you do, or you ask the Researcher to look in the project. Answers are written into the record, and the members are told them the next time they sit.' }));
    if (open.length) {
      const row = el('div', { className: 'pl-row' });
      if (canResearch) {
        const web = el('input', { id: 'pl-qweb', type: 'checkbox', checked: drafts.web });
        web.addEventListener('change', () => { drafts.web = web.checked; });
        const all = el('button', { type: 'button', className: 'text primary', id: 'pl-ask-all', disabled: !!s.running }, codicon('search'), `Ask the Researcher to answer the open questions`);
        all.addEventListener('click', async () => { await attempt(() => api.parlament('answer', s.id, { web: web.checked })); await refresh(); });
        row.append(all, el('label', { className: 'pl-check', htmlFor: 'pl-qweb' }, web, ' Search the web too'));
      } else row.append(el('span', { className: 'pl-hint', textContent: 'The Researcher needs Claude Code, which is not available here.' }));
      box.append(row);
    }
    for (const member of [...new Set(s.questions.map((q) => q.member))]) {
      const mine = s.questions.filter((q) => q.member === member);
      box.append(el('h4', { className: 'pl-sub' }, codicon(mine[0].icon), ` ${mine[0].name} asks`));
      const ul = el('ul', { className: 'pl-questions' });
      for (const q of mine) {
        const key = `${q.member}|${q.text}`;
        const li = el('li', { className: 'pl-question' }, el('p', { className: 'pl-asked', textContent: q.text }));
        const redo = !!drafts.editing[key];
        if (q.answer) {
          const ai = !!q.answer.ai;
          li.append(el('p', { className: `pl-answer${ai ? ' ai' : ''}` }, codicon(ai ? 'search' : 'check'), ' ', ai ? el('strong', { textContent: 'The Researcher, an AI that read the project, found: ' }) : null, q.answer.text));
          if (ai && !redo) {
            const mineToo = el('button', { type: 'button', className: 'pl-link' }, 'Answer it yourself instead');
            mineToo.setAttribute('aria-label', `Answer ${q.name}'s question yourself instead: ${q.text}`);
            mineToo.addEventListener('click', () => { drafts.editing[key] = true; draw(); });
            li.append(el('div', { className: 'pl-row' }, mineToo, el('span', { className: 'pl-hint', textContent: 'Check its sources before relying on it.' })));
          }
        }
        if (!q.answer || redo) {
          if (q.note) {
            const what = { 'not-found': 'looked and did not find it', 'for-the-person': 'says this is for you to say', unclear: 'did not say whether it found it' }[q.note.finding] ?? 'could not settle it';
            li.append(el('p', { className: 'pl-note' }, codicon('info'), ' ', el('strong', { textContent: `The Researcher ${what}: ` }), q.note.text));
          }
          const area = el('textarea', { rows: 2, spellcheck: true, value: drafts.answers[key] ?? '', placeholder: 'Your answer' });
          area.setAttribute('aria-label', `Your answer to ${q.name}: ${q.text}`);
          area.addEventListener('input', () => { drafts.answers[key] = area.value; });
          const send = el('button', { type: 'button', className: 'text' }, 'Answer');
          send.setAttribute('aria-label', `Send your answer to ${q.name}: ${q.text}`);
          send.addEventListener('click', async () => {
            if (!area.value.trim()) return;
            const done = await attempt(() => api.parlament('statement', s.id, { text: area.value, kind: 'answer', to: q.member, question: q.text }));
            if (done) { current = done; looks++; delete drafts.answers[key]; delete drafts.editing[key]; wiki.refresh(); draw(); }
          });
          const row = el('div', { className: 'pl-row' }, send);
          if (canResearch && !q.answer) {
            const ask = el('button', { type: 'button', className: 'text', disabled: !!s.running }, codicon('search'), q.note ? 'Ask the Researcher again' : 'Ask the Researcher');
            ask.setAttribute('aria-label', `Ask the Researcher to answer ${q.name}'s question: ${q.text}`);
            ask.addEventListener('click', async () => { await attempt(() => api.parlament('answer', s.id, { questions: [{ member: q.member, text: q.text }], web: drafts.web })); await refresh(); });
            row.append(ask);
          }
          li.append(area, row);
        }
        ul.append(li);
      }
      box.append(ul);
    }
    if (!open.length) box.append(el('p', { className: 'pl-hint', textContent: s.kind === 'brainstorm' ? 'All answered. Run another round and the members will build on your answers.' : 'All answered. Convene again if you want the members to respond to the answers.' }));
    return box;
  }

  // Carrying on with a motion that was accepted or rejected: it goes back to proposed, and what was said stays.
  async function reopen() {
    const done = await attempt(() => api.parlament('reopen', current.id, drafts.reason));
    if (done) { current = done; looks++; deciding = null; drafts.reason = ''; report(`${current.decision.title} is open again`); wiki.refresh(); await loadSessions(); draw(); }
  }

  // Asks for the reason to carry on, beside the button that was pressed.
  function askReopen(where) {
    deciding = 'reopen';
    reopenAt = where;
    draw();
    document.getElementById('pl-reason')?.focus({ preventScroll: true });
  }

  function reopenForm(s) {
    const status = s.decision.status;
    const reason = el('textarea', { id: 'pl-reason', rows: 3, spellcheck: true, value: drafts.reason, placeholder: 'For example: the load figures came in, and they change things' });
    reason.setAttribute('aria-label', 'Why you are reopening it (optional)');
    reason.addEventListener('input', () => { drafts.reason = reason.value; });
    return el('section', { className: 'pl-panel' }, el('span', { className: 'pl-label', textContent: `Reopen "${s.decision.title}"` }),
      el('p', { className: 'pl-hint', textContent: `You ${status} it. Reopening puts the decision back to proposed so you can add to the record and convene again; the members are told it had been ${status}, and why you reopened it (optional).` }), reason,
      el('div', { className: 'pl-row' },
        el('button', { type: 'button', className: 'text primary', onclick: () => reopen() }, 'Confirm: reopen'),
        el('button', { type: 'button', className: 'pl-link', onclick: () => { deciding = null; draw(); } }, 'Cancel')));
  }

  // What the person says, at any time: written into the record, and told to the members when they next sit.
  function sayPanel(s) {
    const thinking = s.kind === 'brainstorm';
    const box = el('section', { className: 'pl-panel' }, el('h3', { textContent: 'Your say' }));
    const area = el('textarea', { id: 'pl-say', rows: 3, spellcheck: true, value: drafts.say, placeholder: thinking ? 'Add your own ideas, or say which to pursue and which to drop' : 'Add a point, a constraint or a question for the members' });
    area.setAttribute('aria-label', 'What you want to say to the members');
    area.addEventListener('input', () => { drafts.say = area.value; });
    const add = el('button', { type: 'button', className: 'text' }, codicon('comment'), 'Add to the record');
    add.addEventListener('click', async () => {
      if (!area.value.trim()) return;
      const done = await attempt(() => api.parlament('statement', s.id, { text: area.value, kind: thinking ? 'direction' : 'remark' }));
      if (done) { current = done; looks++; drafts.say = ''; wiki.refresh(); draw(); }
    });
    box.append(el('p', { className: 'pl-hint', textContent: thinking ? 'The members build on what you say in the next round.' : 'It is written into the record, and the members are told it the next time they sit.' }), area, el('div', { className: 'pl-row' }, add));
    if (s.statements.length) {
      box.append(el('ul', { className: 'pl-statements', ariaLabel: 'What you have said' }, ...s.statements.map((x) => el('li', {},
        el('span', { className: 'pl-said-meta', textContent: `${x.by || 'You'}${x.tool ? ' (AI)' : ''} · ${x.kind === 'accept' ? 'on accepting' : x.kind === 'reject' ? 'on rejecting' : x.kind === 'answer' ? (x.tool && x.finding !== 'found' ? `could not settle ${x.toName}'s question` : `answer to ${x.toName}`) : x.kind === 'reopen' ? 'reopened the decision' : x.kind} · ${x.at.slice(0, 16).replace('T', ' ')}` }), el('span', { className: 'pl-said', textContent: x.text })))));
    }
    return box;
  }

  // Where a brainstorm has got to: the shortlist and the questions, and the way on to a decision.
  function boardPanel(s) {
    if (!s.board) return null;
    const box = el('section', { className: 'pl-panel' }, el('h3', { textContent: `The board, after round ${s.round}` }));
    box.append(el('h4', { className: 'pl-sub', textContent: 'Shortlist' }), el('p', { className: 'pl-motion', textContent: s.board.shortlist || 'Nothing yet.' }));
    if (s.board.questions) box.append(el('h4', { className: 'pl-sub', textContent: 'Open questions' }), el('p', { className: 'pl-motion', textContent: s.board.questions }));
    const make = el('button', { type: 'button', className: 'text primary' }, codicon('law'), 'Make a motion from this');
    make.addEventListener('click', () => motionFrom(s));
    box.append(el('div', { className: 'pl-row' }, make, el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.board) }, 'Open the board and its mind map')));
    return box;
  }

  function carryOut(s) {
    const box = el('section', { className: 'pl-panel' }, el('h3', { textContent: 'Carry it out' }));
    if (s.status !== 'enacted') return null;
    const agents = info.available.filter((a) => a === 'claude' || a === 'cursor');
    box.append(el('p', { textContent: s.pages.handoff ? 'A coding agent has been given the brief. When the work is done, ask the reviewer to check it against the decision.' : 'Start a coding agent in a terminal, in this project. It is given a brief made from the decision, and you watch it work.' }));
    const row = el('div', { className: 'pl-row' });
    for (const a of agents) {
      const b = el('button', { type: 'button', className: s.pages.handoff ? 'text' : 'text primary' }, codicon('terminal'), `${s.pages.handoff ? 'Start again with' : 'Start'} ${TOOLS[a]}`);
      b.addEventListener('click', async () => {
        await attempt(() => startTerminal((cols, rows) => api.parlamentTerminal(s.id, a, cols, rows)));
        await refresh();
        wiki.refresh();
      });
      row.append(b);
    }
    if (!agents.length) row.append(el('span', { className: 'pl-hint', textContent: 'Install claude or cursor-agent to start one from here.' }));
    if (s.pages.handoff) {
      const review = el('button', { type: 'button', className: 'text primary', disabled: !!s.running }, codicon('checklist'), s.review ? 'Review again' : 'Review the work');
      review.addEventListener('click', async () => { await attempt(() => api.parlament('review', s.id)); await refresh(); wiki.refresh(); });
      row.append(review);
      row.append(el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.handoff) }, 'The hand-off'));
    }
    box.append(row);
    if (s.review) {
      box.append(el('p', {}, 'The reviewer says the work is ', el('span', { className: `pl-vote v-${s.review === 'met' ? 'approve' : s.review === 'partly' ? 'amend' : 'reject'}`, textContent: s.review }), ' ',
        s.pages.outcome ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.outcome) }, 'Read the review') : null));
    }
    return box;
  }

  // Facts first: an agent reads the project, before anyone is convened.
  function researchPanel(s) {
    if (!info.research.length && !s.pages.research && !s.pages.inquiry) return null;
    const box = el('section', { className: 'pl-panel' }, el('h3', { textContent: 'Research' }));
    box.append(el('p', { textContent: s.pages.research ? 'The researcher has written up what it found, and the members debate from it.' : 'Before the debate, Claude Code can read this project and write up what it finds, so the members work from facts.' }));
    const row = el('div', { className: 'pl-row' });
    if (info.research.length && !info.locked) {
      const web = el('input', { id: 'pl-floor-web', type: 'checkbox', checked: s.web });
      const go = el('button', { type: 'button', className: s.pages.research ? 'text' : 'text primary', disabled: !!s.running }, codicon('search'), s.pages.research ? 'Research again' : 'Research now');
      go.addEventListener('click', async () => { await attempt(() => api.parlament('research', s.id, { web: web.checked })); await refresh(); });
      row.append(go, el('label', { className: 'pl-check', htmlFor: 'pl-floor-web' }, web, ' Search the web too'));
    }
    if (s.pages.research) row.append(el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.research) }, 'Read the research'));
    box.append(row);
    // Whether the Researcher answers the members' questions in the next sitting. It is told to the session when the members are convened.
    if (info.research.length && !info.locked) {
      const thinking = s.kind === 'brainstorm';
      const on = drafts.inquiry ?? s.inquiry;
      const inq = el('input', { id: 'pl-floor-inquiry', type: 'checkbox', checked: on });
      const iw = el('input', { id: 'pl-floor-iweb', type: 'checkbox', checked: !!(drafts.inquiryWeb ?? s.inquiryWeb) });
      const iwLine = el('label', { className: 'pl-check pl-indent', htmlFor: 'pl-floor-iweb', hidden: !on }, iw, ' Search the web too');
      inq.addEventListener('change', () => { drafts.inquiry = inq.checked; iwLine.hidden = !inq.checked; if (!inq.checked) { iw.checked = false; drafts.inquiryWeb = false; } });
      iw.addEventListener('change', () => { drafts.inquiryWeb = iw.checked; });
      box.append(el('div', { className: 'pl-field' },
        el('label', { className: 'pl-check', htmlFor: 'pl-floor-inquiry' }, inq, thinking
          ? ' Answer their questions: after each round the Researcher looks into the questions the members asked, and the board and the next round use what it finds'
          : ' Answer their questions: after the speeches the Researcher looks into the questions the members asked, and every member hears the answers before they reply'),
        iwLine,
        s.pages.inquiry ? el('div', { className: 'pl-row' }, el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.inquiry) }, 'Read the last inquiry')) : null));
    }
    return box;
  }

  // The floor is drawn again only when what it shows has changed: an event that brings nothing new (the end of a sitting, say) must not replace the
  // buttons under the pointer, and when it does have to be drawn again, what is being typed keeps its place.
  let lastFloor = '';
  function replaceFloor(...nodes) {
    const a = document.activeElement;
    const typing = a && main.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') ? { id: a.id, label: a.getAttribute('aria-label'), start: a.selectionStart, end: a.selectionEnd } : null;
    const top = main.scrollTop;
    main.replaceChildren(...nodes);
    main.scrollTop = top;
    if (!typing) return;
    const again = typing.id ? main.querySelector(`#${CSS.escape(typing.id)}`) : [...main.querySelectorAll('textarea, input')].find((x) => typing.label && x.getAttribute('aria-label') === typing.label);
    if (!again) return;
    again.focus({ preventScroll: true });
    try { again.setSelectionRange(typing.start, typing.end); } catch { /* a checkbox has no selection */ }
  }

  function drawFloor() {
    const shown = JSON.stringify([current, deciding, reopenAt, picked, drafts.editing, drafts.inquiry, drafts.inquiryWeb, drafts.web, info.available, info.research, info.locked]);
    if (shown === lastFloor) return;
    lastFloor = shown;
    const s = current;
    if (!s) {
      replaceFloor(el('div', { className: 'pl-welcome' }, codicon('organization'), el('h2', { textContent: 'Agent Code Factory' }),
        el('p', { textContent: 'Put a motion to chartered members, who speak, answer one another and vote with your own AI tool. The Clerk writes it all up in the wiki, and you decide.' })));
      return;
    }
    const sitting = s.running;
    const head = el('header', { className: 'pl-head' }, el('h2', { textContent: s.title }), el('span', { className: `wk-status s-${s.status.replace(/\W+/g, '-')}`, textContent: s.status }), s.kind === 'brainstorm' ? el('span', { className: 'pl-tool', textContent: 'brainstorm' }) : null);
    const thinking = s.kind === 'brainstorm';
    const decided = !!s.decision && ['accepted', 'rejected'].includes(s.decision.status);
    const convening = decided
      ? el('button', { type: 'button', className: 'text primary', disabled: !!sitting }, codicon('debug-restart'), 'Reopen to carry on')
      : el('button', { type: 'button', className: 'text primary', disabled: !!sitting }, codicon(thinking ? 'lightbulb' : 'play'), thinking ? (s.round ? 'Another round' : 'Start brainstorming') : ['motion'].includes(s.status) ? 'Run review' : 'Repeat review');
    if (!picked) picked = info.available.includes(s.provider) ? s.provider : info.available.includes(info.current) ? info.current : info.available[0] ?? '';
    convening.addEventListener('click', () => { if (decided) askReopen('top'); else convene(!thinking && s.status !== 'motion', undefined, picked); });
    const tools = el('div', { className: 'pl-seats' });
    tools.setAttribute('role', 'group');
    tools.setAttribute('aria-label', 'AI tool for the members');
    if (!sitting && !info.locked && info.available.length > 1) {
      for (const a of info.available) {
        const b = el('button', { type: 'button', className: 'pl-seat' }, codicon('hubot'), el('span', { textContent: TOOLS[a] ?? a }));
        b.setAttribute('aria-pressed', String(a === picked));
        b.addEventListener('click', () => { picked = a; for (const x of tools.children) x.setAttribute('aria-pressed', String(x === b)); });
        tools.append(b);
      }
    }
    const stop = el('button', { type: 'button', className: 'text' }, codicon('debug-stop'), 'Stop');
    stop.addEventListener('click', async () => { await attempt(() => api.parlament('stop', s.id)); });
    const actions = el('div', { className: 'pl-row' }, sitting ? stop : convening, tools.childElementCount ? tools : null,
      el('button', { type: 'button', className: 'text', onclick: () => openPath(s.pages.index) }, codicon('book'), 'The record'),
      s.pages.motion ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.motion) }, 'The brief') : null,
      s.pages.votes ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.votes) }, 'Votes') : null,
      s.pages.minutes ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.minutes) }, 'Minutes') : null,
      s.pages.hansard ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.hansard) }, 'Transcript') : null,
      s.pages.inquiry ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.inquiry) }, 'The inquiry') : null,
      s.pages.board ? el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.pages.board) }, 'The board') : null);

    if (s.decision?.status === 'accepted' && args.hasBoard?.()) {
      actions.prepend(el('button',{type:'button',className:'text primary',textContent:'Create delivery goal',
        onclick:()=>args.deliver({title:s.title.slice(0,120),detail:(s.decision.path+'\n'+s.motion).slice(0,1500)})}));
    }
    const live = sitting ? el('p', { className: 'pl-live', role: 'status' }, codicon('loading'), ` ${STAGES[sitting.stage] ?? 'Sitting'}: ${sitting.done} of ${sitting.total}`) : null;
    const error = s.error && !sitting ? el('p', { className: 'pl-error', role: 'alert' }, codicon('error'), ` ${s.error}`) : null;

    let decision = null;
    if (s.decision) {
      const open = el('button', { type: 'button', className: 'pl-link', onclick: () => openPath(s.decision.path) }, 'Open the decision');
      const status = s.decision.status;
      const ask = (outcome) => { deciding = outcome; draw(); };
      let choose;
      if (deciding === 'reopen' && reopenAt === 'panel') choose = reopenForm(s);
      else if (status !== 'proposed') {
        const again = el('button', { type: 'button', className: 'text', id: 'pl-reopen' }, codicon('debug-restart'), 'Reopen to carry on');
        again.addEventListener('click', () => askReopen('panel'));
        choose = el('div', { className: 'pl-field' }, el('p', {}, 'You ', el('strong', { textContent: status }), ' it.'),
          el('div', { className: 'pl-row' }, again, el('span', { className: 'pl-hint', textContent: 'Want to debate it further, or have things changed? Reopening puts the decision back to proposed. Nothing that was said is lost.' })));
      } else if (!deciding) {
        choose = el('div', { className: 'pl-row' },
          el('button', { type: 'button', className: 'text primary', onclick: () => ask('accepted') }, codicon('check'), 'Accept'),
          el('button', { type: 'button', className: 'text', onclick: () => ask('rejected') }, codicon('close'), 'Reject'));
      } else {
        const word = deciding === 'accepted' ? 'accept' : 'reject';
        const reason = el('textarea', { id: 'pl-reason', rows: 3, spellcheck: true, value: drafts.reason, placeholder: deciding === 'accepted' ? 'For example: go ahead, but keep the old API for two releases' : 'For example: too early; we have no load figures yet' });
        reason.setAttribute('aria-label', `Anything to say with your decision to ${word} (optional)`);
        reason.addEventListener('input', () => { drafts.reason = reason.value; });
        choose = el('div', { className: 'pl-field' }, el('span', { className: 'pl-label', textContent: `You are about to ${word} "${s.decision.title}"` }),
          el('p', { className: 'pl-hint', textContent: 'Anything to say with it? It is optional. It is written into the record with your decision, and the members hear it if they sit again.' }), reason,
          el('div', { className: 'pl-row' },
            el('button', { type: 'button', className: deciding === 'accepted' ? 'text primary' : 'text', onclick: () => enact(deciding) }, `Confirm: ${word}`),
            el('button', { type: 'button', className: 'pl-link', onclick: () => { deciding = null; draw(); } }, 'Cancel')));
      }
      decision = el('section', { className: 'pl-panel' }, el('h3', { textContent: 'The decision' }),
        el('p', {}, el('span', { className: `wk-status s-${status}`, textContent: status }), ` ${s.summary}. The chamber recommends to ${s.recommendation}. `, open),
        status === 'proposed' ? el('p', { className: 'pl-hint', textContent: 'Agent Code Factory only recommends. Accepting is yours to do; it changes the decision page and the decision log.' }) : null, choose);
    }
    replaceFloor(...[head, actions, deciding === 'reopen' && reopenAt === 'top' && decided ? reopenForm(s) : null, live, error, steps(s),
      el('section', { className: 'pl-panel' }, el('h3', { textContent: 'The brief' }), el('p', { className: 'pl-motion', textContent: s.motion })), researchPanel(s),
      el('section', { className: 'pl-chamber' }, ...s.members.map((m) => member(m, s))), questionsPanel(s), boardPanel(s), sayPanel(s), decision, carryOut(s)].filter(Boolean));
  }

  function draw() {
    drawList();
    if (mode === 'new') { lastFloor = ''; drawNew(); } else drawFloor();
    showProblem();
  }

  // The main process says when a session's pages changed: while it sits, every member's turn.
  let waiting = false;
  const off = api.onParlament(async (id) => {
    if (waiting) return;
    waiting = true;
    await new Promise((ok) => setTimeout(ok, 120));
    waiting = false;
    loadSessions().then(() => { if (current?.id === id && mode === 'floor') return refresh(); return undefined; }).then(drawList).catch(() => {});
    wiki.refresh();
  });

  (async () => {
    await attempt(loadInfo);
    await attempt(loadSessions);
    if (args.session) { const found = sessions.find((x) => x.id === args.session); if (found) { await select(found.id, true); return; } }
    if (mode !== 'new' && sessions.length && !current) { await select(sessions[0].id, true); return; }
    draw();
  })();
  draw();

  // Asked for again while it is open: the form for a new motion, or just come to the front.
  return { dispose: off, show: (tab) => { if (tab === 'new') { mode = 'new'; problem = ''; draw(); } } };
}
