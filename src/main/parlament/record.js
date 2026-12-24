'use strict';
// One session of Parlament as ONE Markdown page: the front matter holds how it was set up and where it stands (and the decision's status and
// number, so the wiki's decision log can list it), and the body is the whole record in the order things happen: the motion, the research, each
// member's speech, the Researcher's inquiry, each reply and vote, the count, the decision, the minutes, what the person said, the hand-off and
// the outcome. It is pure: `render` makes the text of the page from a record, `parse` reads a record back from it, and the engine keeps nothing
// else.
//
// The page is meant to be read, and may be edited by hand. So:
//  - what the machine needs (who spoke, with which tool, how they voted) is in hidden `<!-- parlament {...} -->` lines, one at the top of each block;
//  - what an AI tool wrote is put under a heading of the page's own with its headings moved down, so that they never read as the page's structure;
//  - parts that are worked out from the rest (the count, the lists of material and members) are written again each time, and a section the
//    page does not know is kept as it was.
const YAML = require('yaml');
const wikilib = require('../../shared/wikilib');
const lib = require('./lib');

const MARK = /^<!-- parlament (\{.*\}) -->\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const FRONT_ORDER = ['title', 'type', 'status', 'labels', 'date', 'by', 'created', 'kind', 'round', 'members', 'files', 'diff', 'research', 'web', 'inquiry', 'inquiryWeb', 'provider', 'mix', 'tools', 'base', 'review', 'decision', 'number', 'recommendation', 'chamber', 'enacted', 'reopened', 'supersedes', 'superseded_by'];

// ---- text ----

/** Which lines are code (fences included), and the fence still open at the end, if any. */
function scan(lines) {
  let fence = null;
  const code = lines.map((line) => {
    const f = FENCE.exec(line);
    if (!fence) {
      if (f && !(f[1][0] === '`' && f[2].includes('`'))) { fence = { ch: f[1][0], n: f[1].length }; return true; }
      return false;
    }
    if (f && f[1][0] === fence.ch && f[1].length >= fence.n && !f[2].trim()) fence = null;
    return true;
  });
  return { code, open: fence ? fence.ch.repeat(fence.n) : null };
}
const linesOf = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n');

/** The headings of `text` moved so that the least is `by` levels below a second-level heading (nothing deeper than the sixth), and a code block left open closed. */
function shift(text, by) {
  const lines = linesOf(text);
  const { code, open } = scan(lines);
  const out = lines.map((line, i) => {
    const m = code[i] ? null : HEADING.exec(line);
    return m ? `${'#'.repeat(Math.min(6, Math.max(m[1].length, 2) + by))}${m[2] ? ` ${m[2]}` : ''}` : line;
  });
  if (open) out.push(open);
  return out.join('\n');
}
/** The reverse of `shift`: headings that were moved down are brought back. */
function unshift(text, by) {
  const lines = linesOf(text);
  const { code } = scan(lines);
  return lines.map((line, i) => {
    const m = code[i] ? null : HEADING.exec(line);
    return m && m[1].length >= 2 + by ? `${'#'.repeat(m[1].length - by)}${m[2] ? ` ${m[2]}` : ''}` : line;
  }).join('\n');
}
/** What an AI tool wrote, safe to put in the page: nothing in it can be taken for one of the page's own markers. */
const safe = (text) => String(text ?? '').replace(/<!--(?=\s*\/?parlament)/gi, '&lt;!--');

/** A hidden line of data. No `<`, `>` or `--` is left in it, so that nothing in it can end the comment. */
function mark(data) {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false));
  return `<!-- parlament ${JSON.stringify(clean).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/--/g, '-\\u002d')} -->`;
}
function marked(line) {
  const m = MARK.exec(line);
  if (!m) return null;
  try { const data = JSON.parse(m[1]); return data && typeof data === 'object' && !Array.isArray(data) ? data : null; } catch { return null; }
}

const clip = (text, n) => (String(text).length > n ? `${String(text).slice(0, n - 1)}…` : String(text));
const cell = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const stamp = (iso) => String(iso ?? '').slice(0, 16).replace('T', ' ');

// ---- the record ----

/**
 * @typedef {{ member: string, name: string, provider: string, status: 'published' | 'absent', text: string, failed: string, vote?: string, condition?: string }} Entry
 * @typedef {{ kind: string, by: string, at: string, to: string, toName: string, question: string, tool: string, finding: string, text: string }} Statement
 * @typedef {{
 *   front: Record<string, any>, intro: string, motion: string, research: { text: string, web: boolean, tool: string } | null, speeches: Entry[],
 *   rounds: { n: number, ideas: Entry[], board: string | null }[], inquiry: { text: string, failed: string, web: boolean, tool: string } | null, replies: Entry[],
 *   decision: { text: string } | null, minutes: { summary: string, note: string } | null, statements: Statement[], handoff: boolean,
 *   outcome: { verdict: string, commits: string, review: string } | null, other: { title: string, text: string }[], at: Record<string, number>, problem: string | null
 * }} Record
 */

/** A new record for a motion or a brainstorm that has just been put. */
function blank({ title, motion, kind = 'motion', date, by, created, members, files = [], diff = false, research = false, web = false, inquiry = false, inquiryWeb = false, provider = '' }) {
  const thinking = kind === 'brainstorm';
  const front = {
    title, type: 'parlament-session', status: thinking ? 'brainstorm' : 'motion', labels: ['parlament'], date, by, created, ...(thinking ? { kind: 'brainstorm', round: 0 } : {}),
    members, files, diff: !!diff, ...(research ? { research: true, web: !!web } : {}), ...(inquiry ? { inquiry: true, inquiryWeb: !!inquiryWeb } : {}), ...(provider ? { provider } : {}),
  };
  return { front, intro: '', motion: String(motion).trim(), research: null, speeches: [], rounds: [], inquiry: null, replies: [], decision: null, minutes: null, statements: [], handoff: false, outcome: null, other: [], at: {}, problem: null };
}

/** The entry for a member in a list, replaced if there already is one. Keeps the list in the order they were put. */
function put(list, entry) {
  const i = list.findIndex((e) => e.member === entry.member);
  if (i < 0) list.push(entry); else list[i] = entry;
}

/** The round `n` of a brainstorm, made if it is not there yet. */
function round(r, n) {
  let found = r.rounds.find((x) => x.n === n);
  if (!found) { found = { n, ideas: [], board: null }; r.rounds.push(found); r.rounds.sort((a, b) => a.n - b.n); }
  return found;
}

/**
 * Each voting member's ballot, worked out from what they said: their position, their vote (an abstention when they did not reply) and whether they could speak.
 * @param {Record} r
 * @param {(id: string) => { id: string, name: string, votes?: boolean } | undefined} who
 */
function ballot(r, who) {
  const tools = r.front.tools ?? {};
  const live = (r.front.kind === 'brainstorm' ? [] : r.speeches);
  return (Array.isArray(r.front.members) ? r.front.members : []).map((id) => who(id)).filter((m) => m && m.votes !== false).map((m) => {
    const spoke = live.find((e) => e.member === m.id);
    const replied = r.replies.find((e) => e.member === m.id);
    return {
      id: m.id, name: m.name, provider: String(tools[m.id] ?? spoke?.provider ?? ''), position: spoke && spoke.status !== 'absent' ? lib.position(spoke.text) : '',
      vote: replied && replied.status !== 'absent' ? replied.vote ?? 'abstain' : 'abstain', condition: replied?.condition ?? '', absent: spoke?.status === 'absent' || replied?.status === 'absent',
    };
  });
}

// ---- writing the page ----

function frontText(front) {
  const ordered = {};
  for (const k of FRONT_ORDER) if (front[k] !== undefined && front[k] !== null && front[k] !== '') ordered[k] = front[k];
  for (const [k, v] of Object.entries(front)) if (!(k in ordered) && v !== undefined && v !== null && v !== '') ordered[k] = v;
  const doc = new YAML.Document(ordered);
  YAML.visit(doc, { Pair(_k, pair) { if (['members', 'labels'].includes(String(pair.key?.value)) && YAML.isSeq(pair.value)) pair.value.flow = true; } });
  return doc.toString({ lineWidth: 0 }).trimEnd();
}

/** A block: a hidden line of data, the words the Clerk adds (which are not part of the block's text), then its text. */
function block(data, lead, text) {
  const paras = lead.filter(Boolean).map((p) => String(p).replace(/\n\s*\n+/g, '\n'));
  return [mark({ ...data, lead: paras.length || undefined }), ...paras.map((p) => `\n${p}`), ...(text ? [`\n${text}`] : [])].join('\n');
}

const TOOL = { claude: 'Claude Code', cursor: 'Cursor' };

function entryBlock(heading, data, lead, text) {
  return `### ${heading}\n\n${block(data, lead, text)}\n`;
}

function renderEntry(e, stage) {
  const label = stage === 'reply' ? `${e.name}${e.status === 'absent' ? '' : `: ${e.vote ?? 'abstain'}`}` : e.name;
  const data = { member: e.member, name: e.name, stage, provider: e.provider, status: e.status === 'absent' ? 'absent' : undefined, failed: e.status === 'absent' ? e.failed : undefined, vote: e.status === 'absent' ? undefined : e.vote, condition: e.status === 'absent' ? undefined : e.condition };
  return e.status === 'absent'
    ? entryBlock(label, data, [`_${e.name} could not speak: ${e.failed || 'no reason was given'}._`], '')
    : entryBlock(label, data, [], shift(safe(e.text), 2));
}

const byChamber = (order) => (a, b) => (order.indexOf(a.member) < 0 ? 99 : order.indexOf(a.member)) - (order.indexOf(b.member) < 0 ? 99 : order.indexOf(b.member));

/**
 * The text of the page.
 * @param {Record} r
 * @param {{ members?: { id: string, name: string, role?: string, votes?: boolean }[] }} [options] the members, for their names
 */
function render(r, { members = [] } = {}) {
  const f = r.front;
  const known = new Map();
  for (const e of [...r.speeches, ...r.replies, ...r.rounds.flatMap((x) => x.ideas)]) known.set(e.member, e.name);
  const who = (id) => members.find((m) => m.id === id) ?? { id, name: known.get(id) ?? id };
  const thinking = f.kind === 'brainstorm';
  const order = Array.isArray(f.members) ? f.members : [];
  const rows = ballot(r, who);
  const voted = rows.filter((x) => !x.absent && r.replies.some((e) => e.member === x.id));
  const count = voted.length ? lib.tally(rows.filter((x) => !x.absent)) : null;
  const decision = f.decision ? String(f.decision) : '';
  const out = [];

  out.push(`# ${thinking ? 'Brainstorm' : 'Motion'}: ${f.title}`);
  out.push(`**Status:** ${f.status}.${count ? ` ${lib.describeTally(count)}.` : ''}${decision ? ` Decision: ${decision}.` : ''}`);
  if (r.intro.trim()) out.push(r.intro.trim());

  out.push(`## The motion\n\n${block({ kind: 'motion' }, [], shift(safe(r.motion), 1))}`);
  const material = [...(Array.isArray(f.files) ? f.files : []).map((p) => `- \`${p}\``), ...(f.diff ? ['- The uncommitted changes in the project'] : [])];
  if (material.length) out.push(`## Material\n\n${material.join('\n')}`);
  const called = order.map((id) => who(id).name);
  if (called.length) out.push(`## Members called\n\n${called.map((n) => `- ${n}`).join('\n')}`);

  if (r.research) {
    out.push(`## Research\n\n${block({ tool: r.research.tool, web: r.research.web }, [`_Written by an AI tool that read this project${r.research.web ? ' and searched the web' : ''}, for the members to debate from. Check the sources before relying on it._`], shift(safe(r.research.text), 1))}`);
  }
  if (thinking) {
    for (const x of r.rounds) {
      const parts = [...x.ideas].sort(byChamber(order)).map((e) => renderEntry(e, 'ideas'));
      if (x.board !== null) parts.push(entryBlock('The board', { board: true, round: x.n }, [`_Written by the Speaker from what the members offered, and what the person said, after round ${x.n}._`], shift(safe(x.board), 2)));
      out.push(`## Round ${x.n}\n\n${parts.join('\n')}`);
    }
  } else if (r.speeches.length) {
    out.push(`## Speeches\n\n${[...r.speeches].sort(byChamber(order)).map((e) => renderEntry(e, 'speech')).join('\n')}`);
  }
  if (r.inquiry) {
    const i = r.inquiry;
    out.push(`## Inquiry\n\n${block({ tool: i.tool, web: i.web, failed: i.failed }, [i.failed
      ? `_The members' questions were to be put to the Researcher before the replies, but the inquiry did not run: ${i.failed}_`
      : `_The members' questions, and what the Researcher, an AI tool that read this project${i.web ? ' and searched the web' : ''}, found before they replied. Check its sources before relying on it. A question it could not settle is still open._`], i.failed ? '' : shift(safe(i.text), 1))}`);
  }
  if (!thinking && r.replies.length) out.push(`## Replies and votes\n\n${[...r.replies].sort(byChamber(order)).map((e) => renderEntry(e, 'reply')).join('\n')}`);
  if (count) {
    const lines = ['| Member | Tool | Position | Vote | Condition or reason |', '| --- | --- | --- | --- | --- |',
      ...rows.map((x) => `| ${cell(x.name)} | ${cell(TOOL[x.provider] ?? x.provider)} | ${cell(x.position)} | ${x.vote}${x.absent ? ' (absent)' : ''} | ${cell(x.condition)} |`)];
    out.push(`## Votes\n\n**${lib.describeTally(count)}.** The chamber recommends to ${lib.RECOMMEND[count.outcome]}.\n\n${lines.join('\n')}`);
  }
  if (r.decision && decision) {
    const verb = !count ? 'could not settle' : count.outcome === 'carried' ? 'carried' : count.outcome === 'defeated' ? 'defeated' : 'could not settle';
    const state = decision === 'proposed'
      ? `Parlament ${verb} this motion.${count ? ` ${lib.describeTally(count)}.` : ''} The chamber recommends to ${f.recommendation ?? (count ? lib.RECOMMEND[count.outcome] : 'defer')}; it stays **proposed** until a person enacts it.`
      : `Parlament ${verb} this motion.${count ? ` ${lib.describeTally(count)}.` : ''} It is **${decision}**${f.enacted ? ` (${f.enacted})` : ''}.${f.reopened ? ` Reopened: ${f.reopened}.` : ''}`;
    out.push(`## Decision\n\n${block({}, [`> ${state}`], shift(safe(r.decision.text), 1))}`);
  }
  if (r.minutes) {
    const attended = rows.filter((x) => !x.absent).map((x) => x.name);
    const absent = rows.filter((x) => x.absent).map((x) => x.name);
    const head = `**Present:** ${attended.join(', ') || 'nobody'}.${absent.length ? ` **Absent:** ${absent.join(', ')}.` : ''}${count ? `\n**Vote:** ${lib.describeTally(count)}.` : ''}`;
    out.push(`## Minutes\n\n${block({ note: r.minutes.note }, [head, r.minutes.note ? `_${r.minutes.note}_` : ''], shift(safe(r.minutes.summary), 1))}`);
  }
  if (r.statements.length) {
    const kinds = { remark: 'said', accept: 'on accepting', reject: 'on rejecting', direction: 'direction', reopen: 'reopened the decision' };
    out.push(`## What the person said\n\n${r.statements.map((s) => {
      const what = s.kind === 'answer' ? `answer to ${s.toName || 'a member'}${s.tool && s.finding && s.finding !== 'found' ? ' (could not settle it)' : ''}` : kinds[s.kind] ?? s.kind;
      const notes = { 'not-found': 'The Researcher looked and did not find it', 'for-the-person': 'The Researcher says this is for the person to say', unclear: 'The Researcher did not say whether it found this' };
      const lead = [s.kind === 'answer' ? `**${s.toName} asked:** ${s.question}` : '', s.tool ? `_Written by an AI tool that read the project${notes[s.finding] ? `. ${notes[s.finding]}` : ''}. Check its sources._` : ''];
      return entryBlock(`${s.by}: ${what} (${stamp(s.at)})`, { kind: s.kind, by: s.by, at: s.at, to: s.to, toName: s.toName, question: s.question, tool: s.tool, finding: s.tool ? s.finding || 'found' : undefined }, lead, shift(safe(s.text), 2));
    }).join('\n')}`);
  }
  if (r.handoff) {
    out.push(`## Hand-off\n\n${block({ handoff: true }, [], `You are carrying out the decision in the **Decision** section above, which Parlament recommended and a person enacted. Read it, then do the work.\n\n### How to work\n\n- Do what the decision and its tasks say, and nothing else. Leave unrelated code alone.\n- Meet every acceptance criterion and every condition. If one cannot be met, stop and say why instead of working around it.\n- Keep the changes small and reviewable, and run the project's tests.\n- When you finish, list the commits or files you changed, and tick off the criteria you met.${f.base ? `\n\nThe work began at commit \`${f.base}\`.` : ''}`)}`);
  }
  if (r.outcome) {
    const o = r.outcome;
    const commits = o.commits ? `**Commits since the hand-off**\n${o.commits.split('\n').map((l) => `- ${l}`).join('\n')}` : '**Commits since the hand-off:** none.';
    out.push(`## Outcome\n\n${block({ verdict: o.verdict, commits: o.commits }, [`**Verdict:** ${o.verdict || 'the reviewer gave none'}.`, commits], shift(safe(o.review), 1))}`);
  }
  for (const x of r.other) out.push(`## ${x.title}\n\n${x.text.trim()}`.trimEnd());

  return `---\n${frontText(f)}\n---\n\n${out.join('\n\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

// ---- reading the page ----

/** The text of a block: what is after its hidden line, without the words the Clerk added. */
function textOf(lines, data) {
  let rest = lines;
  let skip = Number(data?.lead) || 0;
  while (skip > 0) {
    let i = 0;
    while (i < rest.length && !rest[i].trim()) i++;
    while (i < rest.length && rest[i].trim()) i++;
    rest = rest.slice(i);
    skip--;
  }
  return rest.join('\n').trim();
}

/** A section with a block: its data, and its text (the section is not marked when a person wrote it by hand: then all of it is text). */
function blobOf(lines) {
  const first = lines.findIndex((l) => l.trim());
  const data = first >= 0 ? marked(lines[first]) : null;
  if (!data) return { data: {}, text: lines.join('\n').trim() };
  return { data, text: textOf(lines.slice(first + 1), data) };
}

/** The blocks of a section of entries: each starts at a hidden line (and its heading, just above), and goes on to the next one's heading. */
function entriesOf(lines, start) {
  const { code } = scan(lines);
  const marks = [];
  lines.forEach((l, i) => { if (!code[i] && marked(l)) marks.push(i); });
  const headingAt = (i) => { let j = i - 1; while (j >= 0 && !lines[j].trim()) j--; return j >= 0 && !code[j] && /^ {0,3}###\s/.test(lines[j]) ? j : i; };
  return marks.map((at, k) => {
    const end = k + 1 < marks.length ? Math.max(at + 1, headingAt(marks[k + 1])) : lines.length;
    const data = marked(lines[at]) ?? {};
    return { data, text: textOf(lines.slice(at + 1, end), data), line: start + headingAt(at) };
  });
}

function entry(b, stage) {
  const d = b.data;
  const absent = d.status === 'absent';
  const e = { member: String(d.member ?? ''), name: String(d.name ?? d.member ?? ''), provider: String(d.provider ?? ''), status: absent ? 'absent' : 'published', text: absent ? '' : unshift(b.text, 2), failed: absent ? String(d.failed ?? '') : '' };
  if (stage === 'reply' && !absent) { e.vote = String(d.vote ?? 'abstain'); e.condition = String(d.condition ?? ''); }
  return e;
}

/**
 * The record in a page's text. Never throws: what cannot be read is left out.
 * @param {string} text
 * @returns {Record}
 */
function parse(text) {
  const { raw, body, has } = wikilib.splitPage(text);
  let front = {};
  let problem = null;
  if (has && raw.trim()) {
    try {
      const v = YAML.parse(raw);
      if (v && typeof v === 'object' && !Array.isArray(v)) front = v; else problem = 'The front matter is not a list of keys and values';
    } catch (err) { problem = `The front matter is not valid: ${String(err.message).split('\n')[0]}`; }
  }
  if (front.date instanceof Date) front.date = front.date.toISOString().slice(0, 10);
  const offset = has ? String(text).slice(0, String(text).length - body.length).split('\n').length - 1 : 0;
  const lines = linesOf(body);
  const { code } = scan(lines);
  const heads = [];
  lines.forEach((l, i) => { const m = !code[i] && HEADING.exec(l); if (m && m[1].length === 2) heads.push({ i, title: (m[2] ?? '').trim() }); });

  /** @type {Record} */
  const r = { front, intro: '', motion: '', research: null, speeches: [], rounds: [], inquiry: null, replies: [], decision: null, minutes: null, statements: [], handoff: false, outcome: null, other: [], at: {}, problem };
  const line = (i) => offset + i + 1;
  const upto = heads[0]?.i ?? lines.length;
  const h1 = lines.findIndex((l, i) => i < upto && !code[i] && /^# /.test(l));
  r.intro = lines.slice(0, upto).filter((l, i) => i !== h1 && !/^\*\*Status:\*\*/.test(l)).join('\n').trim();
  r.at.record = 1;

  heads.forEach((h, k) => {
    const sec = lines.slice(h.i + 1, k + 1 < heads.length ? heads[k + 1].i : lines.length);
    const title = h.title.toLowerCase();
    const first = line(h.i);
    const rounds = /^round\s+(\d+)\b/i.exec(h.title);
    if (title === 'the motion') { const b = blobOf(sec); r.motion = unshift(b.text, 1); r.at.motion = first; }
    else if (['material', 'members called', 'votes'].includes(title)) { if (title === 'votes') r.at.votes = first; }
    else if (title === 'research') { const b = blobOf(sec); r.research = { text: unshift(b.text, 1), web: b.data.web === true, tool: String(b.data.tool ?? '') }; r.at.research = first; }
    else if (title === 'speeches') {
      r.at.speeches = first;
      for (const b of entriesOf(sec, h.i + 1).map((x) => ({ ...x, line: line(x.line) }))) { const e = entry(b, 'speech'); if (e.member) { r.speeches.push(e); r.at[`speech:${e.member}`] = b.line; } }
    } else if (rounds) {
      const n = Number(rounds[1]);
      const x = { n, ideas: [], board: null };
      for (const b of entriesOf(sec, h.i + 1).map((y) => ({ ...y, line: line(y.line) }))) {
        if (b.data.board) { x.board = unshift(b.text, 2); r.at.board = b.line; } else { const e = entry(b, 'ideas'); if (e.member) { x.ideas.push(e); r.at[`ideas:${n}:${e.member}`] = b.line; } }
      }
      r.rounds.push(x);
    } else if (title === 'inquiry') { const b = blobOf(sec); r.inquiry = { text: unshift(b.text, 1), failed: String(b.data.failed ?? ''), web: b.data.web === true, tool: String(b.data.tool ?? '') }; r.at.inquiry = first; }
    else if (title === 'replies and votes') {
      r.at.replies = first;
      for (const b of entriesOf(sec, h.i + 1).map((x) => ({ ...x, line: line(x.line) }))) { const e = entry(b, 'reply'); if (e.member) { r.replies.push(e); r.at[`reply:${e.member}`] = b.line; } }
    } else if (title === 'decision') { const b = blobOf(sec); r.decision = { text: unshift(b.text, 1) }; r.at.decision = first; }
    else if (title === 'minutes') { const b = blobOf(sec); r.minutes = { summary: unshift(b.text, 1), note: String(b.data.note ?? '') }; r.at.minutes = first; }
    else if (title === 'what the person said') {
      r.at.statements = first;
      for (const b of entriesOf(sec, h.i + 1)) {
        const d = b.data;
        r.statements.push({ kind: String(d.kind ?? 'remark'), by: String(d.by ?? ''), at: String(d.at ?? ''), to: String(d.to ?? ''), toName: String(d.toName ?? ''), question: String(d.question ?? ''), tool: String(d.tool ?? ''), finding: d.tool ? String(d.finding ?? 'found') : '', text: unshift(b.text, 2) });
      }
    } else if (title === 'hand-off') { r.handoff = true; r.at.handoff = first; }
    else if (title === 'outcome') { const b = blobOf(sec); r.outcome = { verdict: String(b.data.verdict ?? ''), commits: String(b.data.commits ?? ''), review: unshift(b.text, 1) }; r.at.outcome = first; }
    else r.other.push({ title: h.title, text: sec.join('\n').trim() });
  });
  r.rounds.sort((a, b) => a.n - b.n);
  return r;
}

module.exports = { blank, put, round, ballot, render, parse, shift, unshift, scan, mark, marked };
