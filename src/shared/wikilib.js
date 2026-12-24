'use strict';
// The wiki, without touching the disk or the page: pages are Markdown files with a front matter block, and everything
// here works on their text. Used by the main process (to index a project's pages) and by the page (to change a status,
// pick a template or draw the decision log), and tested on its own.
const YAML = require('yaml');

const FRONT = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

/** The kinds of page a template makes, and the states each can be in. */
const STATUSES = {
  decision: ['proposed', 'accepted', 'rejected', 'superseded'],
  page: ['draft', 'in review', 'published', 'archived'],
  'parlament-session': ['motion', 'brainstorm', 'in session', 'resolved', 'enacted', 'closed'],
};
const statusesFor = (type) => STATUSES[type] ?? STATUSES.page;

// ---- front matter ----

/** @returns {{ raw: string, body: string, has: boolean }} */
function splitPage(text) {
  const m = FRONT.exec(String(text));
  return m ? { raw: m[1], body: String(text).slice(m[0].length), has: true } : { raw: '', body: String(text), has: false };
}

const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean);
const asText = (v) => (v === null || v === undefined || typeof v === 'object' ? '' : String(v).trim());

/**
 * A page's text as its metadata and body. The metadata is always an object with the same keys, so callers need no checks:
 * title, type, status, labels, date and the links between decisions. Anything else the page says is kept in `extra`.
 * @returns {{ meta: { title: string, type: string, status: string, labels: string[], date: string, supersedes: string, supersededBy: string, session: string, extra: Record<string, any> }, body: string, has: boolean, problem: string | null }}
 */
function parsePage(text) {
  const { raw, body, has } = splitPage(text);
  let data = {};
  let problem = null;
  if (has && raw.trim()) {
    try {
      const parsed = YAML.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
      else problem = 'The front matter is not a list of keys and values';
    } catch (err) {
      problem = `The front matter is not valid: ${String(err.message).split('\n')[0]}`;
    }
  }
  const known = new Set(['title', 'type', 'status', 'labels', 'tags', 'date', 'supersedes', 'superseded_by', 'session']);
  return {
    meta: {
      title: asText(data.title),
      type: asText(data.type).toLowerCase(),
      status: asText(data.status).toLowerCase(),
      labels: asList(data.labels ?? data.tags),
      date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : asText(data.date),
      supersedes: asText(data.supersedes),
      supersededBy: asText(data.superseded_by),
      session: asText(data.session),
      extra: Object.fromEntries(Object.entries(data).filter(([k]) => !known.has(k))),
    },
    body,
    has,
    problem,
  };
}

/**
 * The page's text with some of its metadata changed (a key set to null, undefined or "" is removed), the rest of the front matter
 * left as it was, comments and order included. A page with no front matter gets one. Throws when the present one cannot be read.
 * @param {string} text
 * @param {Record<string, any>} changes keys as written in the file: title, status, labels, superseded_by, …
 */
function withMeta(text, changes) {
  const { raw, body, has } = splitPage(text);
  const doc = has && raw.trim() ? YAML.parseDocument(raw) : new YAML.Document({});
  if (doc.errors.length) throw new Error('The front matter of this page is not valid YAML, so it was left alone');
  if (!doc.contents) doc.contents = doc.createNode({});
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) doc.delete(key);
    else if (Array.isArray(value)) { const seq = doc.createNode(value.map(String)); seq.flow = true; doc.set(key, seq); } else doc.set(key, String(value));
  }
  const out = /** @type {any} */ (doc.contents).items?.length ? doc.toString({ lineWidth: 0 }).trimEnd() : '';
  return out ? `---\n${out}\n---\n${has ? body : body.replace(/^\r?\n/, '')}` : body;
}

// ---- names ----

/** "Use Postgres, not Redis!" -> "use-postgres-not-redis" */
function slugify(text, max = 60) {
  const slug = String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '');
  return slug || 'page';
}

const nameOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => p.slice(0, Math.max(p.lastIndexOf('/'), 0));
const stem = (p) => nameOf(p).replace(/\.[^.]*$/, '');

/** The same anchors the Markdown preview gives headings, so a link to one works. */
function headingsOf(body) {
  const seen = new Map();
  const found = [];
  let fence = null;
  for (const line of String(body).split(/\r?\n/)) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; continue; }
    if (fence) continue;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const text = m[2].replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();
    const base = text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'section';
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    found.push({ level: m[1].length, text, id: n ? `${base}-${n}` : base });
  }
  return found;
}

/** The title a page goes by: its front matter, else its first heading, else its file name. */
function titleOf(meta, body, path) {
  if (meta.title) return meta.title;
  const first = headingsOf(body).find((h) => h.level === 1);
  if (first) return first.text;
  return stem(path).replace(/^\d{4}-\d{2}-\d{2}-|^\d{3,4}-/, '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

// ---- links ----

const WIKILINK = /\[\[([^\]|#\n]+?)(?:#([^\]|\n]*))?(?:\|([^\]\n]*))?\]\]/g;
const MDLINK = /\]\(\s*<?([^)\s>]+?\.md)(#[^)\s>]*)?>?\s*(?:"[^"]*")?\)/g;

/** The links in a page body, outside code: [[Page]], [[Page#Heading|label]] and relative links to .md files. */
function linksOf(body) {
  /** @type {{ kind: string, target: string, anchor: string, label: string, to?: string | null }[]} */
  const links = [];
  let fence = null;
  for (const line of String(body).split(/\r?\n/)) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; continue; }
    if (fence) continue;
    const plain = line.replace(/`[^`]*`/g, '');
    for (const m of plain.matchAll(WIKILINK)) links.push({ kind: 'wiki', target: m[1].trim(), anchor: m[2]?.trim() ?? '', label: m[3]?.trim() ?? '' });
    for (const m of plain.matchAll(MDLINK)) if (!/^[a-z][a-z0-9+.-]*:/i.test(m[1]) && !m[1].startsWith('//')) links.push({ kind: 'file', target: decodeURIComponentSafe(m[1]), anchor: (m[2] ?? '').replace(/^#/, ''), label: '' });
  }
  return links;
}
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** A path from one file to another, both written from the project's root. */
function relativeHref(from, to) {
  const a = dirOf(from).split('/').filter(Boolean);
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/') || nameOf(to);
}

/** The path a relative link means, from a file; null when it leaves the project. */
function joinPath(from, target) {
  const parts = target.startsWith('/') ? [] : dirOf(from).split('/').filter(Boolean);
  for (const part of target.split('/')) {
    if (part === '..') { if (!parts.length) return null; parts.pop(); } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

// ---- the index ----

/**
 * What the wiki knows about its pages. `files` are { path, text, mtime } for the Markdown files in the wiki folder (paths from the
 * project's root), and the result has each page's title, status and labels, its headings, where its links lead and which pages link to it.
 * @param {{ path: string, text: string, mtime?: number }[]} files
 * @param {string} folder
 */
function buildIndex(files, folder) {
  const base = folder.replace(/\/+$/, '');
  const pages = files.map((f) => {
    const { meta, body, problem } = parsePage(f.text);
    const rel = f.path.startsWith(`${base}/`) ? f.path.slice(base.length + 1) : f.path;
    return {
      path: f.path, rel, title: titleOf(meta, body, f.path), type: meta.type, status: meta.status, labels: meta.labels, date: meta.date,
      supersedes: meta.supersedes, supersededBy: meta.supersededBy, session: meta.session, problem,
      mtime: f.mtime ?? 0, headings: headingsOf(body).map((h) => h.text), links: linksOf(body), backlinks: [],
      text: body.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|[\]()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 8000),
    };
  }).sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true }));
  const find = finder(pages);
  for (const page of pages) {
    const reached = new Set();
    for (const link of page.links) {
      const target = link.kind === 'wiki' ? find(link.target, page.path) : pages.find((p) => p.path === joinPath(page.path, link.target)) ?? null;
      link.to = target ? target.path : null;
      if (target && target !== page && !reached.has(target.path)) { reached.add(target.path); target.backlinks.push({ path: page.path, title: page.title }); }
    }
  }
  return { folder: base, pages };
}

/**
 * Finds a page by what a person wrote in [[ ]]: its path (with or without .md), its title, or its file name, in any capitals.
 * When several fit, the one nearest the page that links wins.
 */
function finder(pages) {
  const keys = (p) => [p.rel.replace(/\.md$/i, ''), p.title, slugify(p.title), stem(p.path)].map((k) => k.toLowerCase());
  return (name, from = '') => {
    const want = String(name).trim().toLowerCase().replace(/\.md$/i, '');
    if (!want) return null;
    const exact = pages.filter((p) => keys(p).includes(want) || keys(p).includes(slugify(want)));
    if (exact.length <= 1) return exact[0] ?? null;
    const near = (p) => { const a = dirOf(from).split('/'); const b = dirOf(p.path).split('/'); let i = 0; while (i < a.length && a[i] === b[i]) i++; return -i; };
    return [...exact].sort((x, y) => near(x) - near(y))[0];
  };
}

// ---- decisions ----

const dateOf = (p) => p.date || '';
const numberOf = (p) => { const m = /(?:^|\/)(\d{3,5})-/.exec(p.rel); return m ? Number(m[1]) : null; };

/** The pages that are decisions: of type decision, or in a Decisions folder. */
const isDecision = (p) => p.type === 'decision' || /^decisions\//i.test(p.rel);

/** The decision log: one row for each decision, newest number first. */
function decisionRows(pages) {
  return pages.filter(isDecision).map((p) => ({
    path: p.path, rel: p.rel, number: numberOf(p), title: p.title, status: p.status || 'proposed', date: dateOf(p), labels: p.labels,
    session: p.session, supersedes: p.supersedes, supersededBy: p.supersededBy,
  })).sort((a, b) => (b.number ?? -1) - (a.number ?? -1) || b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

/** The decision log as a Markdown table, to paste into a page or a pull request. */
function decisionMarkdown(rows) {
  const cell = (t) => String(t).replace(/\|/g, '\\|');
  const lines = ['| # | Decision | Status | Date |', '| --- | --- | --- | --- |'];
  for (const r of rows) lines.push(`| ${r.number === null ? '' : String(r.number).padStart(4, '0')} | [${cell(r.title)}](${r.rel}) | ${r.status} | ${r.date} |`);
  return `${lines.join('\n')}\n`;
}

/** The next decision number, four digits: 0001 for the first. */
function nextDecisionNumber(pages) {
  const top = pages.filter(isDecision).reduce((n, p) => Math.max(n, numberOf(p) ?? 0), 0);
  return String(top + 1).padStart(4, '0');
}

/**
 * What changes when one decision replaces another: the old one is superseded and points forward, the new one points back.
 * @returns {{ path: string, changes: Record<string, string> }[]}
 */
function supersedeEdits(oldPage, newPage, folder) {
  const rel = (p) => (p.rel ?? p.path.slice(folder.replace(/\/+$/, '').length + 1));
  return [
    { path: oldPage.path, changes: { status: 'superseded', superseded_by: rel(newPage) } },
    { path: newPage.path, changes: { supersedes: rel(oldPage) } },
  ];
}

// ---- new pages ----

const pad = (n) => String(n).padStart(2, '0');
/** Today as 2026-12-24, in local time. */
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * The templates for a new page. `text` makes the file's contents from the title and the date; `folder` is where such a page goes in
 * the wiki; numbered ones (decisions) take the next number and dated ones (meetings) start with the date.
 */
const TEMPLATES = [
  {
    id: 'decision', name: 'Decision record', icon: 'law', folder: 'Decisions', numbered: true, type: 'decision',
    hint: 'What was decided and why, so nobody has to ask again',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: decision
status: proposed
labels: []
date: ${date}
---

# ${title}

## Context

What is the situation? What forces are at work: the need, the constraints, what has been tried?

## Options considered

| Option | For | Against |
| --- | --- | --- |
| A | | |
| B | | |

## Decision

What we will do, in one or two sentences.

## Consequences

What becomes easier, what becomes harder, and what we will have to watch.

## Acceptance criteria

- [ ] How we will know this was done properly

## Links

- Related pages: [[Page name]]
`,
  },
  {
    id: 'design', name: 'Design document', icon: 'symbol-structure', folder: 'Architecture', type: 'page',
    hint: 'How something works or will work: goals, the design, risks',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: draft
labels: [design]
date: ${date}
---

# ${title}

## Goals and non-goals

- Goal:
- Not a goal:

## Background

What a reader needs to know first.

## Design

How it works. A diagram helps; use *Diagram: New diagram from a template* and paste the block here.

\`\`\`mermaid
flowchart LR
  A[Request] --> B[Service] --> C[(Store)]
\`\`\`

## Alternatives

What else was considered, and why not.

## Risks and open questions

- 
`,
  },
  {
    id: 'runbook', name: 'Runbook', icon: 'checklist', folder: 'Runbooks', type: 'page',
    hint: 'Steps to run, fix or recover something, written for 3 a.m.',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: draft
labels: [runbook]
date: ${date}
---

# ${title}

**When to use this:** the symptom or alert that sends you here.

## Check first

1. 

## Steps

1. 
2. 

## How to know it worked

- 

## If it did not

Who to ask, and what to tell them.
`,
  },
  {
    id: 'meeting', name: 'Meeting notes', icon: 'comment-discussion', folder: 'Meetings', dated: true, type: 'page',
    hint: 'Who was there, what was said, what happens next',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: published
labels: [meeting]
date: ${date}
---

# ${title}

**Date:** ${date}  
**Present:** 

## Agenda

1. 

## Notes

- 

## Decisions

- 

## Actions

- [ ] Who: what, by when
`,
  },
  {
    id: 'retro', name: 'Retrospective', icon: 'history', folder: 'Meetings', dated: true, type: 'page',
    hint: 'What went well, what did not, what we change',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: published
labels: [retro]
date: ${date}
---

# ${title}

## What went well

- 

## What did not

- 

## What we will change

- [ ] 
`,
  },
  {
    id: 'howto', name: 'How-to guide', icon: 'book', folder: 'Guides', type: 'page',
    hint: 'Steps to get one thing done',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: draft
labels: [guide]
date: ${date}
---

# ${title}

What this helps you do, and what you need before you start.

## Steps

1. 

## Troubleshooting

- 
`,
  },
  {
    id: 'page', name: 'Blank page', icon: 'new-file', folder: '', type: 'page',
    hint: 'A page with a title and nothing else',
    text: (title, date) => `---
title: ${JSON.stringify(title)}
type: page
status: draft
labels: []
date: ${date}
---

# ${title}

`,
  },
];
const templateById = (id) => TEMPLATES.find((t) => t.id === id);

/**
 * Where a new page goes, from its template and title, in the wiki folder: Decisions/0007-use-postgres.md, Meetings/2026-12-24-planning.md,
 * or Guides/deploying.md. A name already taken gets -2, -3, …
 * @param {typeof TEMPLATES[number]} template
 * @param {string} title
 * @param {{ pages: { rel: string }[], folder?: string, date?: string }} options folder: put it here instead of the template's own
 */
function newPagePath(template, title, { pages, folder, date = today() }) {
  const dir = (folder ?? template.folder).replace(/^\/+|\/+$/g, '');
  const taken = new Set(pages.map((p) => p.rel.toLowerCase()));
  const prefix = template.numbered ? `${nextDecisionNumber(pages)}-` : template.dated ? `${date}-` : '';
  const at = (n) => `${dir ? `${dir}/` : ''}${prefix}${slugify(title)}${n > 1 ? `-${n}` : ''}.md`;
  let n = 1;
  while (taken.has(at(n).toLowerCase())) n++;
  return at(n);
}

module.exports = {
  STATUSES, statusesFor, splitPage, parsePage, withMeta, slugify, headingsOf, titleOf, linksOf, relativeHref, joinPath, buildIndex, finder,
  isDecision, decisionRows, decisionMarkdown, nextDecisionNumber, supersedeEdits, today, TEMPLATES, templateById, newPagePath, dirOf, nameOf, stem,
};
