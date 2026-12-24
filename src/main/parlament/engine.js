'use strict';
// Parlament: a motion goes to chartered members, who each speak, answer one another and vote, using the person's own AI tool
// (claude, cursor-agent) with no access to the project but what is put in front of them. The Clerk writes everything up as pages of
// the wiki. The count is only a recommendation: a person enacts a decision, and a coding agent carries it out in a terminal.
// Every page is a file, so a session can be read, changed and committed like the rest of the project, and its state is read back
// from those files rather than kept anywhere else.
const fs = require('node:fs/promises');
const project = require('../project');
const wikilib = require('../../shared/wikilib');
const lib = require('./lib');
const members = require('./members');

const ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]{0,60}$/;
const MAX_FILES = 20;
const MAX_QUESTIONS = 12; // what the Researcher is asked in one run
const FILE_LIMIT = 30000;
const MATERIAL_LIMIT = 100000;
const AGENTS = { claude: 'claude', cursor: 'cursor-agent' };

/**
 * Which AI tool each member uses. One tool for all, unless "mix" is on and several are installed: then they are dealt out in turn, so
 * the members do not all come from the same model. A member's own charter can name a tool, and that wins when it is installed.
 * @param {{ id: string, provider?: string }[]} chamber
 * @param {string[]} available
 * @param {string} chosen
 * @param {boolean} mix
 * @returns {Record<string, string>}
 */
function assign(chamber, available, chosen, mix) {
  const order = [chosen, ...available.filter((p) => p !== chosen)].filter((p) => available.includes(p));
  /** @type {Record<string, string>} */
  const out = {};
  chamber.forEach((m, i) => {
    out[m.id] = m.provider && available.includes(m.provider) ? m.provider : mix && order.length > 1 ? order[i % order.length] : chosen;
  });
  return out;
}

async function pool(items, limit, stopped, worker) {
  let next = 0;
  const lane = async () => {
    while (next < items.length && !stopped()) await worker(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
}

/** The text of the motion, as it was written: what is under the heading and above the material. */
function motionOf(text) {
  const { body } = wikilib.parsePage(text);
  return body.trimStart().replace(/^#[^\n]*\n+/, '').split(/\n## Material\b/)[0].trim();
}

const quoteFor = (s) => (process.platform === 'win32' ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, "'\\''")}'`);

/**
 * @param {{ root: () => string | null, trusted: () => boolean, settings: () => Record<string, any>, wikiFolder: () => string,
 *   wiki: { read: () => Promise<{ pages: any[] }> }, complete: (provider: string, prompt: string) => Promise<string>, available: () => string[],
 *   redact: (text: string) => string, withheld: (file: string) => boolean, git: (cwd: string, args: string[]) => Promise<string>,
 *   audit: (entry: any) => void, onChange: (id: string) => void, cancel: () => void, user: () => string, locked?: () => string[], now?: () => Date,
 *   research?: (provider: string, prompt: string, options: { cwd: string, web: boolean, timeoutMs: number }) => Promise<string>, researchers?: () => string[] }} deps
 */
function createParlament(deps) {
  const { root, trusted, settings, wiki, complete, available, redact, withheld, git, audit, onChange, cancel, user } = deps;
  const now = deps.now ?? (() => new Date());
  const locked = deps.locked ?? (() => []);
  const running = new Map(); // id -> { stage, done, total, stopped, error, promise }

  const base = () => { const r = root(); if (!r) throw new Error('Open a folder first'); return r; };
  const folder = (id) => `${deps.wikiFolder()}/Parlament/${id}`;
  const sessionRoot = () => `${deps.wikiFolder()}/Parlament`;
  const wikiRel = (path) => path.slice(deps.wikiFolder().length + 1);
  const today = () => wikilib.today(now());
  const guard = (id) => { if (!ID.test(String(id))) throw new Error('That is not a session'); return String(id); };

  const exists = (rel) => project.resolve(base(), rel).then(() => true, () => false);
  const readText = async (rel) => (await project.read(base(), rel)).text;
  const write = (rel, text) => project.save(base(), rel, text);
  const tell = (id) => { try { onChange(id); } catch { /* the page may be gone */ } };

  function need({ ai = false } = {}) {
    if (settings()['parlament.enabled'] === false) throw new Error('Parlament is turned off');
    if (settings()['wiki.enabled'] === false) throw new Error('Parlament writes to the wiki, which is turned off');
    if (!trusted()) throw new Error('Trust this folder to use this');
    // With no tool chosen in the settings, a person may still choose one for a session; only an organisation's policy rules that out.
    if (ai && !settings()['ai.provider'] && locked().includes('ai.provider')) throw new Error('AI is turned off by your organisation, so Parlament cannot be convened');
  }

  /** The AI tool to use: the one asked for, else the session's, else the one in the settings; it must be installed. */
  function chooseTool(...wanted) {
    const asked = wanted.find(Boolean) || settings()['ai.provider'];
    if (!asked) throw new Error('Choose which AI tool the members use');
    if (!available().includes(asked)) throw new Error(`${AGENTS[asked] ?? asked} is not installed here. Install it, or choose another tool`);
    return asked;
  }

  // ---- reading a session back from its pages ----

  async function readSession(idIn) {
    const id = guard(idIn);
    const dir = folder(id);
    if (!(await exists(`${dir}/index.md`))) throw new Error('There is no such session');
    const { meta } = wikilib.parsePage(await readText(`${dir}/index.md`));
    const cfg = meta.extra ?? {};
    const all = await members.load(root());
    const chamber = (Array.isArray(cfg.members) ? cfg.members : []).map((m) => all.find((x) => x.id === m)).filter(Boolean);
    const tools = typeof cfg.tools === 'object' && cfg.tools ? cfg.tools : {};
    const kind = cfg.kind === 'brainstorm' ? 'brainstorm' : 'motion';
    const round = Number(cfg.round) || 0;
    const sitting = running.get(id);
    const shownRound = (sitting && !sitting.finished && sitting.round) || round; // while a round is on, its pages are the ones that count
    const rows = [];
    for (const m of chamber) {
      const row = { id: m.id, name: m.name, role: m.role, icon: m.icon, voting: m.votes, provider: String(tools[m.id] ?? ''), speech: 'waiting', reply: kind === 'brainstorm' ? 'none' : 'waiting', vote: null, condition: '', position: '' };
      const spoke = kind === 'brainstorm' ? `${dir}/rounds/round-${shownRound}/${m.id}.md` : `${dir}/speeches/${m.id}.md`;
      if (shownRound > 0 || kind === 'motion') if (await exists(spoke)) {
        const text = await readText(spoke);
        const p = wikilib.parsePage(text);
        row.speech = p.meta.status === 'absent' ? 'absent' : 'done';
        row.position = kind === 'brainstorm' ? lib.firstIdea(p.body) : lib.position(p.body);
      }
      if (kind === 'motion' && await exists(`${dir}/rebuttals/${m.id}.md`)) {
        const p = wikilib.parsePage(await readText(`${dir}/rebuttals/${m.id}.md`));
        row.reply = p.meta.status === 'absent' ? 'absent' : 'done';
        row.vote = String(p.meta.extra?.vote ?? 'abstain');
        row.condition = String(p.meta.extra?.condition ?? '');
      } else if (row.speech === 'absent' && kind === 'motion') row.reply = 'absent';
      rows.push(row);
    }
    // What the members asked the person: the questions in their speeches (or in their ideas, round by round), and the answers given so far.
    const statements = await readStatements(dir);
    const questions = [];
    for (const m of chamber) {
      const files = kind === 'brainstorm' ? Array.from({ length: Math.max(round, shownRound) }, (_x, i) => `${dir}/rounds/round-${i + 1}/${m.id}.md`) : [`${dir}/speeches/${m.id}.md`];
      const seen = new Set();
      for (const f of files) {
        if (!(await exists(f))) continue;
        const p = wikilib.parsePage(await readText(f));
        if (p.meta.status === 'absent') continue;
        for (const text of lib.questionsOf(p.body)) {
          if (seen.has(text)) continue;
          seen.add(text);
          // The latest answer that settles it stands, whoever gave it; a Researcher's "not found" leaves it open, with a note.
          const mine = statements.filter((x) => x.kind === 'answer' && x.to === m.id && x.question === text);
          const settled = mine.filter((x) => !x.tool || x.finding === 'found').at(-1);
          const note = mine.filter((x) => x.tool && x.finding !== 'found' && (!settled || x.at > settled.at)).at(-1);
          const shape = (x) => ({ text: x.text, at: x.at, file: x.file, by: x.by, ai: x.tool });
          questions.push({ member: m.id, name: m.name, icon: m.icon, text, answer: settled ? shape(settled) : null, note: note ? { ...shape(note), finding: note.finding } : null });
        }
      }
    }
    const voted = rows.filter((r) => r.voting && r.vote);
    const count = voted.length ? lib.tally(voted) : null;
    const decisionRel = typeof cfg.decision === 'string' ? cfg.decision : '';
    let decision = null;
    if (decisionRel && await exists(`${deps.wikiFolder()}/${decisionRel}`)) {
      const d = wikilib.parsePage(await readText(`${deps.wikiFolder()}/${decisionRel}`));
      decision = { path: `${deps.wikiFolder()}/${decisionRel}`, rel: decisionRel, title: d.meta.title, status: d.meta.status };
    }
    const pages = {};
    for (const name of ['motion', 'index', 'research', 'inquiry', 'board', 'votes', 'minutes', 'hansard', 'handoff', 'outcome']) if (await exists(`${dir}/${name}.md`)) pages[name] = `${dir}/${name}.md`;
    const run = running.get(id);
    let board = null;
    if (pages.board) {
      const sections = lib.sectionsOf(wikilib.parsePage(await readText(pages.board)).body);
      board = { shortlist: sections.shortlist ?? '', questions: sections['open questions'] ?? '', motions: sections['suggested motions'] ?? '' };
    }
    return {
      id, folder: dir, title: meta.title, date: meta.date, status: meta.status, members: rows, tally: count, recommendation: count ? lib.RECOMMEND[count.outcome] : null,
      summary: count ? lib.describeTally(count) : '', decision, pages, files: Array.isArray(cfg.files) ? cfg.files.map(String) : [], diff: cfg.diff === true,
      provider: String(cfg.provider ?? ''), mix: cfg.mix === true, research: cfg.research === true, web: cfg.web === true, inquiry: cfg.inquiry === true, inquiryWeb: cfg.inquiryWeb === true, base: String(cfg.base ?? ''), review: String(cfg.review ?? ''),
      motion: pages.motion ? motionOf(await readText(pages.motion)) : '',
      kind, round, shownRound, board, statements, questions,
      running: run && !run.finished ? { stage: run.stage, done: run.done, total: run.total } : null, error: run?.error ?? '',
    };
  }

  /** What the person has said in a session, oldest first. */
  async function readStatements(dir) {
    let names = [];
    try { names = await fs.readdir(await project.resolve(base(), `${dir}/statements`)); } catch { return []; }
    const out = [];
    for (const name of names.filter((n) => /\.md$/i.test(n)).sort()) {
      try {
        const p = wikilib.parsePage(await readText(`${dir}/statements/${name}`));
        out.push({ file: `${dir}/statements/${name}`, by: String(p.meta.extra?.by ?? ''), kind: String(p.meta.extra?.kind ?? 'remark'), at: String(p.meta.extra?.at ?? ''), to: String(p.meta.extra?.to ?? ''), toName: String(p.meta.extra?.toName ?? ''), question: String(p.meta.extra?.question ?? ''), tool: String(p.meta.extra?.tool ?? ''), finding: p.meta.extra?.tool ? String(p.meta.extra?.finding ?? 'found') : '', text: p.body.trimStart().replace(/^#[^\n]*\n+/, '').replace(/^\*\*[^\n]*? asked:\*\*[^\n]*\n+/, '').replace(/^_Written by an AI tool[^\n]*_\n+/, '').trim() });
      } catch { /* a page that cannot be read is skipped */ }
    }
    return out;
  }

  /** Writes the session's home page from what is on disk now. `change` overrides the status or adds front matter. */
  async function writeIndex(id, change = {}) {
    const st = await readSession(id);
    const old = wikilib.parsePage(await readText(`${folder(id)}/index.md`));
    const cfg = { ...old.meta.extra, ...(change.extra ?? {}) };
    const tools = Object.fromEntries(st.members.map((m) => [m.id, m.provider]).filter(([, p]) => p));
    const live = running.get(id);
    const at = (live && !live.finished && live.round) || Number(cfg.round) || 0; // the round on, or the last one
    const rows = st.members.map((m) => ({ ...m, speechHref: st.kind === 'brainstorm' ? `rounds/round-${at}/${m.id}.md` : undefined }));
    const text = lib.indexPage({
      title: st.title, date: st.date, status: change.status ?? st.status, members: rows, count: st.tally,
      decision: st.decision ? { href: wikilib.relativeHref(`${folder(id)}/index.md`, st.decision.path) } : null,
      session: { handoff: !!st.pages.handoff, outcome: !!st.pages.outcome, research: !!st.pages.research, inquiry: !!st.pages.inquiry, board: !!st.pages.board, statements: st.statements.length },
      extra: { by: old.meta.extra?.by ?? user(), ...cfg, tools: Object.keys(tools).length ? tools : cfg.tools },
    });
    await write(`${folder(id)}/index.md`, text);
  }

  // ---- the operations the page can ask for ----

  async function chamberList() {
    const all = await members.load(root());
    return { members: all.map(({ id, name, role, icon, votes, charter, provider, builtin, source }) => ({ id, name, role, icon, votes, charter, provider: provider ?? '', builtin, source: source ?? '' })), defaults: members.DEFAULT_CHAMBER };
  }

  async function sessions() {
    const r = base();
    let names = [];
    try { names = await fs.readdir(await project.resolve(r, sessionRoot())); } catch { return []; }
    const out = [];
    for (const id of names.filter((n) => ID.test(n))) {
      try {
        const { meta } = wikilib.parsePage(await readText(`${sessionRoot()}/${id}/index.md`));
        out.push({ id, title: meta.title || id, status: meta.status, date: meta.date || id.slice(0, 10), created: String(meta.extra?.created ?? ''), running: !!running.get(id) && !running.get(id).finished });
      } catch { /* a folder with no index is not a session */ }
    }
    // Newest first: by when it was put, then by its name.
    return out.sort((a, b) => (b.created || b.date).localeCompare(a.created || a.date) || b.id.localeCompare(a.id));
  }

  /** Puts a motion on the order paper: writes its pages. Nothing is sent anywhere yet. */
  async function create({ title, motion, files = [], members: ids, diff = false, provider = '', research = false, web = false, inquiry = false, inquiryWeb = false, kind = 'motion' }) {
    need();
    const thinking = kind === 'brainstorm';
    const r = base();
    const name = String(title ?? '').trim().replace(/\s+/g, ' ');
    const text = String(motion ?? '').trim();
    if (!name || name.length > 140) throw new Error(`Give the ${thinking ? 'brainstorm' : 'motion'} a title of up to 140 characters`);
    if (text.length < 10 || text.length > 20000) throw new Error(thinking ? 'Write what is to be thought about (at least a sentence)' : 'Write the motion: what is proposed and why (at least a sentence)');
    const all = await members.load(root());
    const chamber = (Array.isArray(ids) && ids.length ? ids : members.DEFAULT_CHAMBER).map((m) => all.find((x) => x.id === m)).filter(Boolean);
    if (!chamber.some((m) => m.votes)) throw new Error('Call at least one member who votes');
    const attached = [];
    for (const f of (Array.isArray(files) ? files : []).slice(0, MAX_FILES)) {
      const rel = String(f).replace(/^\.?\/+/, '');
      const full = await project.resolve(r, rel);
      if (!(await fs.stat(full)).isFile()) throw new Error(`${rel} is not a file`);
      attached.push(rel);
    }
    const date = today();
    const first = lib.sessionId(name, date);
    let unique = first;
    for (let n = 2; await exists(`${folder(unique)}/index.md`); n++) unique = `${first}-${n}`;
    await write(`${folder(unique)}/motion.md`, lib.motionPage({ title: name, motion: text, files: attached, diff: !!diff, members: chamber, date, by: user(), kind: thinking ? 'brainstorm' : 'motion' }));
    await write(`${folder(unique)}/index.md`, lib.indexPage({
      title: name, date, status: thinking ? 'brainstorm' : 'motion', members: chamber.map((m) => ({ id: m.id, name: m.name, role: m.role, provider: '', speech: 'waiting', reply: thinking ? 'none' : 'waiting', vote: null })),
      count: null, decision: null, session: {}, extra: { by: user(), created: now().toISOString(), ...(thinking ? { kind: 'brainstorm', round: 0 } : {}), members: chamber.map((m) => m.id), files: attached, diff: !!diff, ...(research ? { research: true, web: !!web } : {}), ...(inquiry ? { inquiry: true, inquiryWeb: !!inquiryWeb } : {}), ...(Object.hasOwn(AGENTS, provider) ? { provider } : {}) },
    }));
    tell(unique);
    return readSession(unique);
  }

  async function material(cfg) {
    const r = base();
    const parts = [];
    for (const rel of cfg.files ?? []) {
      if (withheld(rel)) { parts.push(`### ${rel}\n[contents withheld: this kind of file usually holds secrets]`); continue; }
      try {
        const { text } = await project.read(r, rel);
        parts.push(`### ${rel}\n${redact(text.slice(0, FILE_LIMIT))}${text.length > FILE_LIMIT ? '\n[cut]' : ''}`);
      } catch (err) { parts.push(`### ${rel}\n[could not be read: ${String(err.message).split('\n')[0]}]`); }
    }
    if (cfg.diff) {
      const patch = await git(r, ['diff', 'HEAD', '--stat', '--patch']).catch(() => '');
      parts.push(`### The uncommitted changes\n${patch.trim() ? redact(patch.slice(0, 40000)) : '(there are none)'}`);
    }
    return parts.join('\n\n').slice(0, MATERIAL_LIMIT);
  }

  /** The tool that can do research (read the project, change nothing), or a sentence on why there is none. */
  function researchTool() {
    const tools = (deps.researchers?.() ?? []).filter((p) => available().includes(p));
    if (!tools.length || !deps.research) throw new Error('Research needs Claude Code. It is the one tool that can be kept from changing the project and from reading files that hold secrets, and it is not installed here');
    return tools[0];
  }

  /** An AI tool reads the project (and, if allowed, the web) and writes up what it finds, as the research page of the session. Returns the text. */
  async function doResearch(id, st, web, run) {
    const tool = researchTool();
    run.stage = 'research';
    run.done = 0;
    run.total = 1;
    tell(id);
    const all = await members.load(root());
    const minutes = Math.max(1, Math.min(60, Number(settings()['parlament.researchMinutes']) || 10));
    const answer = await deps.research(tool, lib.researchPrompt({ member: all.find((m) => m.id === 'researcher'), title: st.title, motion: st.motion, web, said: lib.statementsBlock(st.statements) }), { cwd: base(), web, timeoutMs: minutes * 60000 });
    if (run.stopped) throw new Error('Stopped');
    const text = lib.cleanAnswer(answer);
    await write(`${folder(id)}/research.md`, lib.researchPage({ title: st.title, text, session: `${wikiRel(folder(id))}/index.md`, web, tool }));
    run.done = 1;
    return text;
  }

  /** Research on its own, before anyone is convened. Runs on; the page follows by events. */
  async function researchOnly(idIn, options = {}) {
    need({ ai: true });
    const id = guard(idIn);
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is busy');
    const st = await readSession(id);
    const tool = researchTool();
    const web = options.web === true;
    const run = { stage: 'research', done: 0, total: 1, stopped: false, error: '', finished: false };
    running.set(id, run);
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:research', details: [id, tool, web ? 'project and web' : 'project only'], result: 'sent' });
    run.promise = (async () => {
      try {
        await doResearch(id, st, web, run);
        await writeIndex(id, { extra: { research: true, web } });
      } catch (err) {
        run.error = String(err.message ?? err).split('\n')[0].slice(0, 300);
      } finally {
        run.finished = true;
        tell(id);
      }
    })();
    tell(id);
    return { started: true };
  }

  /** What the person says in a session: written down as a page, and told to the members the next time they sit. */
  async function say(idIn, { text, kind = 'remark', to = '', question = '' }) {
    const id = guard(idIn);
    const words = String(text ?? '').trim();
    if (!words) throw new Error('Write what you want to say');
    if (words.length > 4000) throw new Error('Keep a statement to 4000 characters. Put anything longer in a file and attach it to the motion');
    if (!['remark', 'direction', 'accept', 'reject', 'answer'].includes(kind)) throw new Error('That is not a kind of statement');
    const st = await readSession(id); // the session must exist
    let toName = '';
    if (kind === 'answer') {
      const asked = st.questions.find((q) => q.member === to && q.text === String(question).trim());
      if (!asked) throw new Error('That question is not one of this session\'s');
      toName = asked.name;
    }
    await writeStatement(id, { by: user(), kind, text: words, to, toName, question: String(question).trim() });
    await writeIndex(id);
    tell(id);
  }

  /** One statement page. Numbered in the order said, so that two in the same moment keep their order whatever their kinds. */
  async function writeStatement(id, fields) {
    const at = now().toISOString();
    const stamp = at.replace(/[:.]/g, '-');
    let n = (await readStatements(folder(id))).length + 1;
    let file;
    do { file = `${folder(id)}/statements/${stamp}-${String(n++).padStart(3, '0')}-${fields.kind}.md`; } while (await exists(file));
    await write(file, lib.statementPage({ ...fields, session: `${wikiRel(folder(id))}/index.md`, at }));
  }

  /**
   * The Researcher answers the members' questions: it reads the project (and, if allowed, the web), and what it finds is written as answers marked as its own.
   * A question it cannot settle stays open, with a note. The person can always answer over it. Runs on; the answers follow by events.
   * @param {{ questions?: { member: string, text: string }[], web?: boolean }} options which questions (default: every open one)
   */
  async function answerQuestions(idIn, options = {}) {
    need({ ai: true });
    const id = guard(idIn);
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is busy');
    const st = await readSession(id);
    researchTool();
    const web = options.web === true;
    let picked;
    if (Array.isArray(options.questions) && options.questions.length) {
      picked = options.questions.map((w) => st.questions.find((q) => q.member === w?.member && q.text === String(w?.text ?? '').trim()) ?? null);
      if (picked.includes(null)) throw new Error('That question is not one of this session\'s');
    } else picked = st.questions.filter((q) => !q.answer);
    picked = lib.pickFairly(picked, MAX_QUESTIONS);
    if (!picked.length) throw new Error('There are no open questions');
    const run = { stage: 'answering', done: 0, total: picked.length, stopped: false, error: '', finished: false };
    running.set(id, run);
    run.promise = (async () => {
      try {
        await inquire(id, st, picked, web, run, '');
        await writeIndex(id);
      } catch (err) {
        run.error = String(err.message ?? err).split('\n')[0].slice(0, 300);
      } finally {
        run.finished = true;
        tell(id);
      }
    })();
    tell(id);
    return { started: true };
  }

  /**
   * The Researcher reads the project (and, if allowed, the web) and answers the questions, in one run. Each answer is written as a statement marked as its own,
   * and what it found is returned. `when` says in the audit log that this was part of a sitting.
   */
  async function inquire(id, st, picked, web, run, when) {
    const tool = researchTool();
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:research', details: [id, tool, `answers ${picked.length} question${picked.length === 1 ? '' : 's'}`, web ? 'project and web' : 'project only', ...(when ? [when] : [])], result: 'sent' });
    const all = await members.load(root());
    const minutes = Math.max(1, Math.min(60, Number(settings()['parlament.researchMinutes']) || 10));
    const reply = await deps.research(tool, lib.answerPrompt({ member: all.find((m) => m.id === 'researcher'), title: st.title, motion: st.motion, web, said: lib.statementsBlock(st.statements), questions: picked }), { cwd: base(), web, timeoutMs: minutes * 60000 });
    if (run.stopped) throw new Error('Stopped');
    const found = lib.parseAnswers(lib.cleanAnswer(reply), picked.length);
    if (!found.size) throw new Error('The Researcher did not answer in a form that could be used. Try again, or answer the questions yourself');
    const rows = [];
    for (const [i, q] of picked.entries()) {
      const a = found.get(i + 1);
      if (!a) continue;
      await writeStatement(id, { by: 'Researcher', kind: 'answer', text: a.text, to: q.member, toName: q.name, question: q.text, tool, finding: a.finding });
      rows.push({ name: q.name, member: q.member, question: q.text, finding: a.finding, text: a.text });
      run.done = i + 1;
    }
    return { rows, tool };
  }

  /**
   * Part of a sitting, after the members have spoken: the questions they asked that nobody has answered or looked into go to the Researcher, once. The findings are
   * written as the inquiry page and returned to be put before the members. If it cannot run the sitting goes on without it, and the page says why.
   */
  async function runInquiry(id, run, web) {
    run.stage = 'inquiry';
    run.done = 0;
    run.total = 0;
    tell(id);
    const st = await readSession(id);
    const picked = lib.pickFairly(st.questions.filter((q) => !q.answer && !q.note), MAX_QUESTIONS);
    if (!picked.length) return { rows: [], failed: '', ran: false };
    run.total = picked.length;
    tell(id);
    const session = `${wikiRel(folder(id))}/index.md`;
    try {
      const got = await inquire(id, st, picked, web, run, 'in a sitting');
      await write(`${folder(id)}/inquiry.md`, lib.inquiryPage({ title: st.title, rows: got.rows, session, web, tool: got.tool }));
      await writeIndex(id);
      return { rows: got.rows, failed: '', ran: true };
    } catch (err) {
      if (run.stopped) throw err;
      const failed = String(err.message ?? err).split('\n')[0].slice(0, 300);
      await write(`${folder(id)}/inquiry.md`, lib.inquiryPage({ title: st.title, rows: [], session, web, failed }));
      await writeIndex(id);
      return { rows: [], failed, ran: false };
    }
  }

  /** A round of a brainstorm: every member offers ideas (or builds on the board, after the first round), and the Speaker writes the board. */
  async function brainstorm(idIn, options = {}) {
    need({ ai: true });
    const id = guard(idIn);
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is already sitting');
    const st = await readSession(id);
    if (st.kind !== 'brainstorm') throw new Error('This is a motion, which the members debate and vote on. Convene it instead');
    const chamber = st.members.filter((m) => m.voting);
    if (!chamber.length) throw new Error('Nobody is called to this brainstorm');
    const installed = available();
    const chosen = chooseTool(options.provider, st.provider);
    const mix = options.mix ?? settings()['parlament.mix'] === true;
    const all = await members.load(root());
    const tools = assign(chamber.map((m) => ({ id: m.id, provider: all.find((x) => x.id === m.id)?.provider })), installed, chosen, mix);
    const speaker = all.find((m) => m.id === 'speaker');
    const wantResearch = options.research ?? (st.research && !st.pages.research);
    const web = options.web ?? st.web;
    const wantInquiry = options.inquiry ?? st.inquiry;
    const inquiryWeb = wantInquiry && (options.inquiryWeb ?? st.inquiryWeb);
    if (wantResearch) researchTool();
    const round = st.round + 1;
    const run = { stage: wantResearch ? 'research' : 'ideas', round, done: 0, total: chamber.length, stopped: false, error: '', finished: false };
    running.set(id, run);
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:brainstorm', details: [id, `round ${round}`, `${chamber.length} members`, ...new Set(Object.values(tools)), `${st.files.length} files`], result: 'sent' });
    run.promise = (async () => {
      try {
        await think(id, st, chamber, all, tools, speaker, run, chosen, { research: wantResearch, web, inquiry: wantInquiry, inquiryWeb }, round);
      } catch (err) {
        await writeIndex(id, { status: 'brainstorm' }).catch(() => {});
        run.error = String(err.message ?? err).split('\n')[0].slice(0, 300);
      } finally {
        run.finished = true;
        tell(id);
      }
    })();
    tell(id);
    return { started: true };
  }

  async function think(id, st, chamber, all, tools, speaker, run, chosen, extra, round) {
    const limit = Math.max(1, Math.min(8, Number(settings()['parlament.concurrency']) || 3));
    const dir = folder(id);
    const session = `${wikiRel(dir)}/index.md`;
    const mat = await gather(id, st, extra, run);
    const said = lib.statementsBlock(st.statements);
    const previous = st.pages.board ? wikilib.parsePage(await readText(st.pages.board)).body.trimStart().replace(/^#[^\n]*\n+/, '').replace(/^After round[^\n]*\n+/, '') : '';
    await writeIndex(id, { status: 'in session', extra: { provider: chosen, mix: new Set(Object.values(tools)).size > 1, tools, inquiry: extra.inquiry === true, inquiryWeb: extra.inquiryWeb === true } });
    tell(id);
    run.stage = 'ideas';
    run.total = chamber.length;
    run.done = 0;
    const gave = new Map();
    const failures = [];
    await pool(chamber, limit, () => run.stopped, async (m) => {
      const member = all.find((x) => x.id === m.id);
      const file = `${dir}/rounds/round-${round}/${m.id}.md`;
      try {
        const base0 = { member, title: st.title, motion: st.motion, material: mat, said };
        const prompt = previous ? lib.buildPrompt({ ...base0, board: previous, round }) : lib.ideasPrompt(base0);
        const text = lib.cleanAnswer(await complete(tools[m.id], prompt));
        gave.set(m.id, text);
        await write(file, lib.speechPage({ session, member, provider: tools[m.id], text, kind: 'ideas', round }));
      } catch (err) {
        if (run.stopped) return;
        const why = String(err.message ?? err).split('\n')[0].slice(0, 200);
        failures.push(why);
        await write(file, lib.speechPage({ session, member, provider: tools[m.id], failed: why, kind: 'ideas', round }));
      }
      run.done++;
      await writeIndex(id);
      tell(id);
    });
    if (run.stopped) throw new Error('Stopped');
    if (!gave.size) throw new Error(`No member could offer ideas: ${failures[0] ?? 'the tool gave no answer'}`);

    // The questions raised in the ideas go to the Researcher, so that the board, and the next round, work from what it found.
    const inquiry = extra.inquiry ? await runInquiry(id, run, extra.inquiryWeb === true) : { rows: [], failed: '', ran: false };

    run.stage = 'board';
    run.total = 1;
    run.done = 0;
    const contributions = chamber.filter((m) => gave.has(m.id)).map((m) => ({ name: m.name, text: gave.get(m.id) }));
    const written = await complete(chosen, lib.boardPrompt({ member: speaker, title: st.title, motion: st.motion, contributions, said, round, previous, inquiry: lib.inquiryBlock(inquiry.rows) })).then(lib.cleanAnswer).catch(() => null);
    if (run.stopped) throw new Error('Stopped');
    const text = written ?? `## Themes\n\nThe Speaker could not write the board. Read what each member offered.\n\n## Shortlist\n\n${contributions.map((c, i) => `${i + 1}. **${lib.firstIdea(c.text)}** - from ${c.name}`).join('\n')}\n\n## Open questions\n\nNone were collected.\n\n## Suggested motions\n\nDecide: which of these ideas to pursue\n`;
    const board = lib.boardPage({ title: st.title, round, text, session });
    await write(`${dir}/rounds/round-${round}/board.md`, board);
    await write(`${dir}/board.md`, board);
    await writeIndex(id, { status: 'brainstorm', extra: { round, provider: chosen, tools } });
  }

  /** Convenes the chamber: speeches, replies and votes, then the Clerk and the Speaker write it up. Runs on; the page follows by events. */
  async function convene(idIn, options = {}) {
    need({ ai: true });
    const id = guard(idIn);
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is already sitting');
    const st = await readSession(id);
    if (st.kind === 'brainstorm') throw new Error('This is a brainstorm, which has rounds of ideas and no vote. Run a round, or turn it into a motion to decide');
    // A sitting rewrites the decision, so an accepted or rejected one is never sat on again by accident: the person reopens it first.
    if (st.decision && ['accepted', 'rejected'].includes(st.decision.status)) throw new Error(`You ${st.decision.status} this decision. Reopen it to carry on; the record, and what you said, stay`);
    const chamber = st.members.filter((m) => m.voting);
    if (!chamber.length) throw new Error('No member of this session votes');
    const installed = available();
    const chosen = chooseTool(options.provider, st.provider);
    const mix = options.mix ?? settings()['parlament.mix'] === true;
    const all = await members.load(root());
    const tools = assign(chamber.map((m) => ({ id: m.id, provider: all.find((x) => x.id === m.id)?.provider })), installed, chosen, mix);
    const speaker = all.find((m) => m.id === 'speaker');
    const clerk = all.find((m) => m.id === 'clerk');
    // Research first when it was asked for and has not been done; research already on the page is used either way.
    const wantResearch = options.research ?? (st.research && !st.pages.research);
    const web = options.web ?? st.web;
    const wantInquiry = options.inquiry ?? st.inquiry;
    const inquiryWeb = wantInquiry && (options.inquiryWeb ?? st.inquiryWeb);
    if (wantResearch) researchTool();
    const run = { stage: wantResearch ? 'research' : 'speeches', done: 0, total: chamber.length, stopped: false, error: '', finished: false };
    running.set(id, run);
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:convene', details: [id, `${chamber.length} members`, ...new Set(Object.values(tools)), `${st.files.length} files${st.diff ? ' and the changes' : ''}`], result: 'sent' });
    run.promise = (async () => {
      try {
        await sit(id, st, chamber, all, tools, speaker, clerk, run, chosen, { research: wantResearch, web, inquiry: wantInquiry, inquiryWeb });
      } catch (err) {
        // The page goes back to a motion before the error is shown, so nobody sees the error beside a status that still says it is sitting.
        await writeIndex(id, { status: 'motion' }).catch(() => {});
        run.error = String(err.message ?? err).split('\n')[0].slice(0, 300);
      } finally {
        run.finished = true;
        tell(id);
      }
    })();
    tell(id);
    return { started: true };
  }

  /** What the members are given besides the motion: the research (done now, or already on the page), the files, the changes. */
  async function gather(id, st, extra, run) {
    let facts = '';
    if (extra.research) {
      audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:research', details: [id, researchTool(), extra.web ? 'project and web' : 'project only'], result: 'sent' });
      facts = await doResearch(id, st, extra.web === true, run);
      await writeIndex(id, { extra: { research: true, web: extra.web === true } });
    } else if (st.pages.research) {
      facts = wikilib.parsePage(await readText(st.pages.research)).body.trimStart().replace(/^#[^\n]*\n+/, '').replace(/^Written by an AI tool[^\n]*\n+/, '');
    }
    return `${facts ? `### Research, written by an AI tool that read the project\n${facts.slice(0, 40000)}\n\n` : ''}${await material({ files: st.files, diff: st.diff })}`;
  }

  async function sit(id, st, chamber, all, tools, speaker, clerk, run, chosen, extra) {
    const limit = Math.max(1, Math.min(8, Number(settings()['parlament.concurrency']) || 3));
    const motion = st.motion;
    const dir = folder(id);
    const mat = await gather(id, st, extra, run);
    const said = lib.statementsBlock(st.statements);
    run.total = chamber.length;
    run.done = 0;
    const asked = (m) => ({ member: all.find((x) => x.id === m.id), title: st.title, motion, material: mat, said });
    const spoken = new Map(); // id -> text
    const failures = [];
    await writeIndex(id, { status: 'in session', extra: { provider: chosen, mix: new Set(Object.values(tools)).size > 1, tools, inquiry: extra.inquiry === true, inquiryWeb: extra.inquiryWeb === true } });
    tell(id);

    run.stage = 'speeches';
    await pool(chamber, limit, () => run.stopped, async (m) => {
      const member = all.find((x) => x.id === m.id);
      try {
        const text = lib.cleanAnswer(await complete(tools[m.id], lib.speechPrompt(asked(m))));
        spoken.set(m.id, text);
        await write(`${dir}/speeches/${m.id}.md`, lib.speechPage({ session: `${wikiRel(dir)}/index.md`, member, provider: tools[m.id], text, kind: 'speech' }));
      } catch (err) {
        if (run.stopped) return;
        const why = String(err.message ?? err).split('\n')[0].slice(0, 200);
        failures.push(why);
        await write(`${dir}/speeches/${m.id}.md`, lib.speechPage({ session: `${wikiRel(dir)}/index.md`, member, provider: tools[m.id], failed: why, kind: 'speech' }));
      }
      run.done++;
      await writeIndex(id);
      tell(id);
    });
    if (run.stopped) throw new Error('Stopped');
    if (!spoken.size) throw new Error(`No member could speak: ${failures[0] ?? 'the tool gave no answer'}`);

    // The questions the members asked go to the Researcher, once, and every member hears the findings before replying.
    const inquiry = extra.inquiry ? await runInquiry(id, run, extra.inquiryWeb === true) : { rows: [], failed: '', ran: false };
    const inquiryText = lib.inquiryBlock(inquiry.rows);

    run.stage = 'replies';
    run.done = 0;
    run.total = spoken.size;
    const speeches = chamber.filter((m) => spoken.has(m.id)).map((m) => ({ name: m.name, text: spoken.get(m.id) }));
    const replies = new Map();
    await pool(chamber.filter((m) => spoken.has(m.id)), limit, () => run.stopped, async (m) => {
      const member = all.find((x) => x.id === m.id);
      try {
        const text = lib.cleanAnswer(await complete(tools[m.id], lib.rebuttalPrompt({ ...asked(m), speeches, inquiry: inquiryText })));
        replies.set(m.id, text);
        await write(`${dir}/rebuttals/${m.id}.md`, lib.speechPage({ session: `${wikiRel(dir)}/index.md`, member, provider: tools[m.id], text, kind: 'reply' }));
      } catch (err) {
        if (run.stopped) return;
        const why = String(err.message ?? err).split('\n')[0].slice(0, 200);
        await write(`${dir}/rebuttals/${m.id}.md`, lib.speechPage({ session: `${wikiRel(dir)}/index.md`, member, provider: tools[m.id], failed: why, kind: 'reply' }));
      }
      run.done++;
      await writeIndex(id);
      tell(id);
    });
    if (run.stopped) throw new Error('Stopped');

    run.stage = 'resolution';
    const fresh = await readSession(id);
    const rows = fresh.members.filter((m) => m.voting).map((m) => ({
      name: m.name, provider: m.provider, position: m.position, vote: m.vote ?? 'abstain', condition: m.condition, absent: m.speech === 'absent' || m.reply === 'absent',
    }));
    const count = lib.tally(rows.filter((r) => !r.absent));
    const replyList = chamber.filter((m) => replies.has(m.id)).map((m) => ({ name: m.name, text: lib.withoutVote(replies.get(m.id)) }));
    await write(`${dir}/votes.md`, lib.votesPage({ title: st.title, rows, count, session: `${wikiRel(dir)}/index.md` }));
    // In the order things were said: every speech, then every reply.
    const entries = [
      ...chamber.map((m) => ({ name: m.name, kind: 'speech', provider: tools[m.id], text: spoken.get(m.id), failed: spoken.has(m.id) ? '' : 'could not speak' })),
      ...(inquiry.rows.length ? [{ name: 'The Researcher', kind: 'inquiry', text: lib.inquiryText(inquiry.rows) }] : []),
      ...chamber.filter((m) => replies.has(m.id)).map((m) => ({ name: m.name, kind: 'reply', provider: tools[m.id], text: lib.withoutVote(replies.get(m.id)) })),
    ];
    await write(`${dir}/hansard.md`, lib.hansardPage({ title: st.title, motion, entries, session: `${wikiRel(dir)}/index.md`, statements: st.statements }));

    const context = { title: st.title, motion, speeches, replies: replyList, rows, count, said, inquiry: inquiryText };
    const [resolutionText, summaryText] = await Promise.all([
      complete(chosen, lib.resolutionPrompt({ member: speaker, ...context })).then(lib.cleanAnswer).catch(() => null),
      complete(chosen, lib.minutesPrompt({ member: clerk, ...context })).then(lib.cleanAnswer).catch(() => null),
    ]);
    if (run.stopped) throw new Error('Stopped');
    const resolution = resolutionText ?? `## Decision\n\nThe Speaker could not write the resolution. The chamber's count was: ${lib.describeTally(count)}. It recommends to ${lib.RECOMMEND[count.outcome]}.\n\n## Rationale\n\nSee the minutes and the Hansard.\n\n## Conditions\n\n${rows.filter((r) => r.condition && r.vote === 'amend').map((r) => `- ${r.name}: ${r.condition}`).join('\n') || 'None.'}\n\n## Acceptance criteria\n\n- [ ] To be written\n\n## Tasks\n\n- [ ] To be written\n\n## Dissent\n\n${rows.filter((r) => r.vote === 'reject').map((r) => `- ${r.name}: ${r.condition || 'rejected'}`).join('\n') || 'None.'}\n`;

    // The decision, numbered after the ones already in the wiki.
    const pages = (await wiki.read()).pages;
    const number = wikilib.nextDecisionNumber(pages);
    const decisionRel = st.decision?.rel ?? `Decisions/${number}-${wikilib.slugify(st.title)}.md`; // a second sitting rewrites the same decision
    const decisionPath = `${deps.wikiFolder()}/${decisionRel}`;
    const links = [{ text: 'The session', href: wikilib.relativeHref(decisionPath, `${dir}/index.md`) }, { text: 'Votes', href: wikilib.relativeHref(decisionPath, `${dir}/votes.md`) },
      { text: 'Minutes', href: wikilib.relativeHref(decisionPath, `${dir}/minutes.md`) }, { text: 'Hansard', href: wikilib.relativeHref(decisionPath, `${dir}/hansard.md`) }];
    await write(decisionPath, lib.decisionPage({ title: st.title, date: today(), session: `${wikiRel(dir)}/index.md`, count, resolution, rows, links }));
    await write(`${dir}/minutes.md`, lib.minutesPage({
      title: st.title, summary: summaryText ?? lib.plainSummary({ rows, count }), rows, count, session: `${wikiRel(dir)}/index.md`,
      decisionHref: { title: st.title, href: wikilib.relativeHref(`${dir}/minutes.md`, decisionPath) },
      attended: rows.filter((r) => !r.absent).map((r) => r.name), absent: rows.filter((r) => r.absent).map((r) => r.name),
      note: !extra.inquiry ? '' : inquiry.failed ? `The Researcher was to answer the members' questions before they replied, but the inquiry did not run: ${inquiry.failed}` : inquiry.ran ? `The Researcher answered ${inquiry.rows.length} of the members' questions before they replied: ${inquiry.rows.filter((r) => r.finding === 'found').length} found, ${inquiry.rows.filter((r) => r.finding !== 'found').length} left open. See [the inquiry](inquiry.md).` : 'The members asked no questions that were still open, so the Researcher was not asked.',
    }));
    await writeIndex(id, { status: 'resolved', extra: { decision: decisionRel } });
  }

  function stop(idIn) {
    const run = running.get(guard(idIn));
    if (!run || run.finished) return { stopped: false };
    run.stopped = true;
    cancel();
    return { stopped: true };
  }

  /** A person's decision: accept the recommendation, or not. Parlament proposes; this is the only way a decision is accepted. */
  async function enact(idIn, outcome, statement = '') {
    need();
    const id = guard(idIn);
    if (!['accepted', 'rejected'].includes(outcome)) throw new Error('A decision is accepted or rejected');
    const st = await readSession(id);
    if (!st.decision) throw new Error('This session has no decision yet');
    if (String(statement ?? '').trim()) await say(id, { text: statement, kind: outcome === 'accepted' ? 'accept' : 'reject' });
    const text = await readText(st.decision.path);
    await write(st.decision.path, wikilib.withMeta(text, { status: outcome, enacted: `${today()} by ${user()}` }));
    await writeIndex(id, { status: outcome === 'accepted' ? 'enacted' : 'closed' });
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:enact', details: [id, outcome], result: 'ok' });
    tell(id);
    return readSession(id);
  }

  /**
   * Carry on with a motion after it was accepted or rejected: the decision goes back to proposed, the session to resolved, and what was said stays.
   * The reopening is a statement on the record, so the members are told when they sit again that it had been decided, and why it was reopened.
   */
  async function reopen(idIn, reason = '') {
    need();
    const id = guard(idIn);
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is busy');
    const st = await readSession(id);
    if (!st.decision || !['accepted', 'rejected'].includes(st.decision.status)) throw new Error('Only a decision that has been accepted or rejected can be reopened');
    const why = String(reason ?? '').trim();
    if (why.length > 4000) throw new Error('Keep it to 4000 characters');
    const was = st.decision.status;
    await writeStatement(id, { by: user(), kind: 'reopen', text: `It had been ${was}.${why ? ` ${why}` : ''}` });
    const text = await readText(st.decision.path);
    await write(st.decision.path, wikilib.withMeta(text, { status: 'proposed', enacted: '', reopened: `${today()} by ${user()}, was ${was}` }));
    await writeIndex(id, { status: 'resolved' });
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:reopen', details: [id, was], result: 'ok' });
    tell(id);
    return readSession(id);
  }

  /** The brief for a coding agent, and the command that starts one. Also remembers where the work began, so it can be reviewed. */
  async function handoff(idIn, agent) {
    need();
    const id = guard(idIn);
    if (!Object.hasOwn(AGENTS, agent)) throw new Error('Choose claude or cursor');
    const st = await readSession(id);
    if (!st.decision || st.decision.status !== 'accepted') throw new Error('Enact the decision (accept it) before handing it over');
    const decisionText = wikilib.parsePage(await readText(st.decision.path)).body;
    const head = (await git(base(), ['rev-parse', 'HEAD']).catch(() => '')).trim();
    const file = `${st.folder}/handoff.md`;
    await write(file, lib.handoffPage({ title: st.title, decisionText, decisionHref: wikilib.relativeHref(file, st.decision.path), sessionHref: 'index.md', base: head }));
    await writeIndex(id, { extra: { base: head } });
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:handoff', details: [id, AGENTS[agent]], result: 'ok' });
    tell(id);
    return { file, command: `${AGENTS[agent]} ${quoteFor(`Read ${file} and carry out the decision in it.`)}`, title: `Parlament: ${st.title}`.slice(0, 60) };
  }

  /** The reviewer checks the changes since the hand-off against the decision. */
  async function review(idIn, options = {}) {
    need({ ai: true });
    const id = guard(idIn);
    const st = await readSession(id);
    if (!st.pages.handoff) throw new Error('Hand the decision to an agent first, so there is something to review');
    if (running.get(id) && !running.get(id).finished) throw new Error('This session is busy');
    const chosen = chooseTool(options.provider, st.provider);
    const r = base();
    const baseRev = st.base || 'HEAD';
    const diff = redact((await git(r, ['diff', baseRev, '--stat', '--patch']).catch(() => '')).slice(0, 60000));
    const commits = (await git(r, ['log', '--format=%h %s', `${baseRev}..HEAD`]).catch(() => '')).trim();
    const all = await members.load(root());
    const reviewer = all.find((m) => m.id === 'quality') ?? all[0];
    const decision = wikilib.parsePage(await readText(st.decision.path)).body;
    const run = { stage: 'review', done: 0, total: 1, stopped: false, error: '', finished: false };
    running.set(id, run);
    audit({ time: now().toISOString(), user: user(), repository: root(), operation: 'parlament:review', details: [id, chosen, `${diff.length} characters of changes`], result: 'sent' });
    tell(id);
    try {
      const answer = lib.cleanAnswer(await complete(chosen, lib.reviewPrompt({ member: reviewer, title: st.title, decision, diff, commits })));
      const verdict = lib.parseVerdict(answer);
      await write(`${st.folder}/outcome.md`, lib.outcomePage({ title: st.title, verdict, review: answer, commits, base: st.base, session: `${wikiRel(st.folder)}/index.md` }));
      await writeIndex(id, { extra: { review: verdict ?? 'none' } });
    } catch (err) {
      run.error = String(err.message ?? err).split('\n')[0].slice(0, 300);
      throw err;
    } finally {
      run.finished = true;
      tell(id);
    }
    return readSession(id);
  }

  return {
    /** The ops the page may ask for. */
    async run(op, ...args) {
      if (op === 'members') { need(); return chamberList(); }
      if (op === 'providers') { return { available: available(), research: (deps.researchers?.() ?? []).filter((p) => available().includes(p)), current: settings()['ai.provider'] || '', locked: !settings()['ai.provider'] && locked().includes('ai.provider'), mix: settings()['parlament.mix'] === true, enabled: settings()['parlament.enabled'] !== false }; }
      if (op === 'sessions') { need(); return sessions(); }
      if (op === 'session') { need(); return readSession(args[0]); }
      if (op === 'create') return create(args[0] ?? {});
      if (op === 'convene') return convene(args[0], args[1] ?? {});
      if (op === 'research') return researchOnly(args[0], args[1] ?? {});
      if (op === 'answer') return answerQuestions(args[0], args[1] ?? {});
      if (op === 'stop') return stop(args[0]);
      if (op === 'enact') return enact(args[0], args[1], args[2]);
      if (op === 'reopen') return reopen(args[0], args[1]);
      if (op === 'statement') { need(); return say(args[0], args[1] ?? {}).then(() => readSession(args[0])); }
      if (op === 'brainstorm') return brainstorm(args[0], args[1] ?? {});
      if (op === 'handoff') return handoff(args[0], args[1]);
      if (op === 'review') return review(args[0], args[1] ?? {});
      throw new Error('Unknown Parlament action');
    },
    /** Resolves when the session has finished sitting (for tests). */
    idle: (id) => running.get(id)?.promise ?? Promise.resolve(),
    readSession,
  };
}

module.exports = { createParlament, assign, motionOf, quoteFor };
