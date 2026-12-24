// Mermaid diagrams, without touching the page or the Mermaid library: the parts that can be tested on their own.
// The kinds of diagram and a starting point for each, which kind a text is, an outline turned into a diagram,
// where files go, what an error says, and the arithmetic of zooming.

/**
 * One entry for each kind a person can start from. `text` is a working diagram, not a skeleton: each one is checked by
 * the real parser in test/diagram.test.js. `icon` is a codicon.
 * @type {{ id: string, name: string, hint: string, icon: string, stem: string, text: string }[]}
 */
export const KINDS = [
  {
    id: 'mindmap', name: 'Mind map', icon: 'type-hierarchy', stem: 'mind-map',
    hint: 'Brainstorm: one idea in the middle, branches for everything it leads to',
    text: `mindmap
  root((What are we trying to do?))
    Why
      Who has this problem?
      What happens if we do nothing?
    Ideas
      The obvious way
      The cheap way
      The bold way
    Questions
      What do we not know yet?
      Who can answer it?
    Risks
      What could go wrong?
      How would we notice?
    First step
      The smallest thing to try this week
`,
  },
  {
    id: 'flowchart', name: 'Flowchart', icon: 'git-compare', stem: 'flow',
    hint: 'Steps and decisions: how something gets from start to finish',
    text: `flowchart TD
  start([Request arrives]) --> check{Is it valid?}
  check -- yes --> work[Do the work]
  check -- no --> reject[Explain what is wrong]
  work --> save[(Save the result)]
  save --> done([Reply])
  reject --> done

  subgraph later [Can wait]
    notify[Tell the person]
    report[Update the report]
  end
  save -.-> later
`,
  },
  {
    id: 'sequence', name: 'Sequence diagram', icon: 'arrow-swap', stem: 'sequence',
    hint: 'Who talks to whom, and in what order',
    text: `sequenceDiagram
  autonumber
  actor Person
  participant App
  participant Server
  participant DB as Database
  Person->>App: Press Save
  App->>Server: POST /items
  activate Server
  Server->>DB: Insert row
  DB-->>Server: Row id
  alt it worked
    Server-->>App: 201 Created
    App-->>Person: Show the new item
  else it failed
    Server-->>App: 500 Error
    App-->>Person: Say what went wrong
  end
  deactivate Server
  Note over App,Server: Both sides keep a log
`,
  },
  {
    id: 'class', name: 'Class diagram', icon: 'symbol-class', stem: 'classes',
    hint: 'Types, what they hold and how they relate',
    text: `classDiagram
  class Order {
    +String id
    +Date placedAt
    +total() Money
    +cancel() void
  }
  class Customer {
    +String name
    +String email
  }
  class Line {
    +int quantity
    +Money price
  }
  class Product {
    +String sku
    +String title
  }
  Customer "1" --> "*" Order : places
  Order "1" *-- "1..*" Line : contains
  Line "*" --> "1" Product : is of
`,
  },
  {
    id: 'state', name: 'State diagram', icon: 'circuit-board', stem: 'states',
    hint: 'The states something can be in and what moves it between them',
    text: `stateDiagram-v2
  [*] --> Draft
  Draft --> Review : submit
  Review --> Draft : changes requested
  Review --> Approved : approve
  Approved --> Published : publish
  Published --> [*]
  state Review {
    [*] --> Waiting
    Waiting --> Reading : picked up
    Reading --> [*]
  }
`,
  },
  {
    id: 'er', name: 'Entity relationship', icon: 'database', stem: 'entities',
    hint: 'Tables or records and how they point at each other',
    text: `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER ||--|{ LINE : contains
  PRODUCT ||--o{ LINE : "is sold as"
  CUSTOMER {
    string id PK
    string name
    string email
  }
  ORDER {
    string id PK
    string customer_id FK
    date placed_at
  }
  LINE {
    string order_id FK
    string product_id FK
    int quantity
  }
  PRODUCT {
    string id PK
    string title
    decimal price
  }
`,
  },
  {
    id: 'timeline', name: 'Timeline', icon: 'history', stem: 'timeline',
    hint: 'What happened or will happen, period by period',
    text: `timeline
  title How the project goes
  section Now
    January : Kick-off : Gather the questions
    February : First prototype
  section Next
    March : Try it with five people : Fix what they find
    April : Decide whether to go on
  section Later
    Summer : Wider release
`,
  },
  {
    id: 'journey', name: 'User journey', icon: 'account', stem: 'journey',
    hint: 'What a person does, step by step, and how they feel about each',
    text: `journey
  title Getting started with the app
  section Find it
    Hear about it: 3: Person
    Read the page: 4: Person
  section First use
    Install it: 2: Person
    Open a project: 4: Person
    Draw a first diagram: 5: Person, Teammate
  section Coming back
    Share it with the team: 5: Person, Teammate
`,
  },
  {
    id: 'gantt', name: 'Gantt chart', icon: 'calendar', stem: 'plan',
    hint: 'A plan over time: tasks, how long they take and what waits for what',
    text: `gantt
  title Plan
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  section Design
    Sketch the flows   :done,    sketch, 2026-01-05, 5d
    Review with users  :active,  review, after sketch, 3d
  section Build
    First version      :         build, after review, 10d
    Tests              :         tests, after review, 8d
  section Ship
    Release            :milestone, after build, 0d
`,
  },
  {
    id: 'gitgraph', name: 'Git graph', icon: 'git-merge', stem: 'branches',
    hint: 'Branches, commits and merges: how work moves',
    text: `gitGraph
  commit id: "start"
  branch feature
  checkout feature
  commit id: "first try"
  commit id: "fix"
  checkout main
  commit id: "hotfix"
  merge feature id: "merge feature"
  commit tag: "v1.0"
`,
  },
  {
    id: 'pie', name: 'Pie chart', icon: 'pie-chart', stem: 'share',
    hint: 'How a whole divides into parts',
    text: `pie showData
  title Where the time goes
  "Meetings" : 12
  "Building" : 38
  "Reviewing" : 16
  "Waiting" : 9
`,
  },
  {
    id: 'quadrant', name: 'Quadrant chart', icon: 'layout', stem: 'priorities',
    hint: 'Rank ideas by effort and value to pick what to do first',
    text: `quadrantChart
  title Which idea first?
  x-axis Low effort --> High effort
  y-axis Low value --> High value
  quadrant-1 Plan it
  quadrant-2 Do it now
  quadrant-3 Maybe later
  quadrant-4 Skip it
  Idea A: [0.2, 0.8]
  Idea B: [0.7, 0.85]
  Idea C: [0.25, 0.25]
  Idea D: [0.8, 0.2]
`,
  },
];

export const kindById = (id) => KINDS.find((k) => k.id === id);

// ---- what a text is ----

// The first word of a diagram, for every kind Mermaid draws (the ones above and the rest it knows).
const FIRST_WORDS = new Map([
  ['graph', 'flowchart'], ['flowchart', 'flowchart'], ['flowchart-elk', 'flowchart'],
  ['sequenceDiagram', 'sequence'], ['classDiagram', 'class'], ['classDiagram-v2', 'class'],
  ['stateDiagram', 'state'], ['stateDiagram-v2', 'state'], ['erDiagram', 'er'], ['mindmap', 'mindmap'],
  ['timeline', 'timeline'], ['journey', 'journey'], ['gantt', 'gantt'], ['gitGraph', 'gitgraph'],
  ['pie', 'pie'], ['quadrantChart', 'quadrant'],
  ...['requirementDiagram', 'C4Context', 'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment', 'sankey', 'sankey-beta',
    'xychart', 'xychart-beta', 'block', 'block-beta', 'packet', 'packet-beta', 'architecture', 'architecture-beta', 'kanban',
    'radar', 'radar-beta', 'treemap', 'treemap-beta', 'zenuml', 'info', 'venn', 'venn-beta', 'wardley', 'wardley-beta',
    'usecase', 'ishikawa', 'cynefin', 'railroad', 'treeview', 'eventmodeling', 'agentflow', 'json'].map((w) => [w, w]),
]);

/** The first line that says something: after a BOM, front matter (--- … ---), blank lines and %% comments or directives. */
function firstLine(text) {
  let body = String(text).replace(/^\uFEFF/, '');
  const front = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(body);
  if (front) body = body.slice(front[0].length);
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line && !line.startsWith('%%')) return line;
  }
  return '';
}

/** The kind a Mermaid text starts as ('flowchart', 'mindmap', …), or null when it does not start with one. */
export function kindOf(text) {
  const word = /^[A-Za-z][\w-]*/.exec(firstLine(text))?.[0];
  return (word && FIRST_WORDS.get(word)) ?? null;
}

/** Text that is not a diagram yet, which an outline or a chain of arrows can be turned into. */
export const looksLikeOutline = (text) => String(text).trim() !== '' && kindOf(text) === null;

export const isDiagram = (path) => /\.(mmd|mermaid)$/i.test(path);

/** The language of a Markdown fence that holds a diagram. */
export const isFenceLanguage = (lang) => /^(mermaid|mmd)$/i.test(String(lang).trim());

// ---- an outline becomes a diagram ----

const ARROW = /(?:(?<=\s|^)-{1,2}\s*([^<>\s-][^<>]*?)\s*-{1,2}>|-{1,2}>|=>|→)/;
const BULLET = /^(?:[-*+•]|\d+[.)])(?:\s+|$)/;
const clip = (text) => text.replace(/`/g, "'").replace(/\s+/g, ' ').trim();
const quote = (text) => `"${text.replace(/"/g, '#quot;')}"`;

/** One line split on arrows: the node names in order, and the label (or '') on the arrow before each. */
function chain(line) {
  const names = [];
  const labels = [''];
  let rest = line;
  for (;;) {
    const m = ARROW.exec(rest);
    if (!m) { names.push(clip(rest)); break; }
    names.push(clip(rest.slice(0, m.index)));
    labels.push(clip(m[1] ?? ''));
    rest = rest.slice(m.index + m[0].length);
  }
  return { names, labels };
}

function flowchartFrom(lines) {
  const ids = new Map();
  const nodes = [];
  const edges = [];
  const node = (name) => {
    const key = name.toLowerCase();
    if (!ids.has(key)) { ids.set(key, `n${ids.size + 1}`); nodes.push(`  ${ids.get(key)}[${quote(name)}]`); }
    return ids.get(key);
  };
  let longest = 0;
  for (const line of lines) {
    const { names, labels } = chain(line);
    longest = Math.max(longest, names.length);
    for (let i = 0; i < names.length; i++) {
      if (!names[i]) continue;
      const here = node(names[i]);
      // An arrow joins this name to the one before it, unless either is missing.
      if (i > 0 && names[i - 1]) edges.push(`  ${node(names[i - 1])} -->${labels[i] ? `|${labels[i].replace(/[|"]/g, "'")}|` : ''} ${here}`);
    }
  }
  return `flowchart ${longest > 5 ? 'TD' : 'LR'}\n${[...nodes, ...edges].join('\n')}\n`;
}

// Words the mind map can say as they are; anything else is quoted, because brackets and colons mean something there.
const PLAIN = /^[\p{L}\p{N}][\p{L}\p{N} _.,'!?&/+-]*$/u;

function mindmapFrom(entries, root) {
  // The root is the one line that nothing is indented under, or a made-up one over several.
  const top = entries.filter((e) => e.parent === null);
  let first = null;
  let list = entries;
  if (top.length === 1) { [first] = top; list = entries.filter((e) => e !== first); } else first = { text: root, depth: 0, synthetic: true };
  const rootDepth = first.synthetic ? -1 : first.depth;
  let n = 0;
  const out = [`  root((${quote(first.text)}))`];
  for (const e of list) {
    const pad = '  '.repeat(Math.max(1, e.depth - rootDepth) + 1);
    out.push(PLAIN.test(e.text) && !e.text.includes('::') ? `${pad}${e.text}` : `${pad}n${++n}[${quote(e.text)}]`);
  }
  return `mindmap\n${out.join('\n')}\n`;
}

/** Outline lines with the depth each one sits at: by indentation, or by # headings with bullets under them. */
function outline(text) {
  const entries = [];
  const stack = [];
  let base = 0; // what a bullet under a heading is indented by
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('%%')) continue;
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(raw);
    let indent;
    let body;
    if (heading) { indent = (heading[1].length - 1) * 2; body = heading[2].replace(/\s+#+\s*$/, ''); base = indent + 2; } else {
      const lead = /^[ \t]*/.exec(raw)[0].replace(/\t/g, '    ').length;
      indent = base + lead;
      body = raw.trim().replace(BULLET, '');
    }
    const textOnly = clip(body);
    if (!textOnly) continue;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const entry = { text: textOnly, indent, parent: stack.at(-1) ?? null, depth: stack.length };
    stack.push(entry);
    entries.push(entry);
  }
  return entries;
}

/**
 * Turns a quick outline into Mermaid. A line with arrows (A -> B -> C, or A -yes-> B for a label) becomes a flowchart;
 * an indented list (bullets and # headings allowed) becomes a mind map. Returns null when there is nothing to draw.
 * @param {string} text
 * @param {{ root?: string }} [options] root: the name of the middle of a mind map that has no single top line
 * @returns {{ kind: 'flowchart' | 'mindmap', text: string } | null}
 */
export function outlineToMermaid(text, { root = 'Ideas' } = {}) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim().replace(BULLET, '')).filter((l) => l && !l.startsWith('%%'));
  if (!lines.length) return null;
  if (lines.some((l) => ARROW.test(l))) return { kind: 'flowchart', text: flowchartFrom(lines) };
  const entries = outline(text);
  return entries.length ? { kind: 'mindmap', text: mindmapFrom(entries, root) } : null;
}

// ---- files ----

/** "docs/diagrams/flow.mmd" -> "docs/diagrams/flow.svg" */
export const exportPath = (path, ext) => path.replace(/\.[^./]*$/, '') + `.${ext}`;

/** A path in `folder` for a new diagram of this stem that nothing has yet: flow.mmd, flow-2.mmd, … */
export function freePath(folder, stem, taken) {
  const dir = String(folder ?? '').replace(/^\/+|\/+$/g, '');
  const at = (n) => `${dir ? `${dir}/` : ''}${stem}${n > 1 ? `-${n}` : ''}.mmd`;
  let n = 1;
  while (taken(at(n))) n++;
  return at(n);
}

/**
 * What a person typed for a new diagram's file, as a path inside the folder: a bare name goes in `folder`, and
 * .mmd is added unless the name ends in .mmd or .mermaid. Anything that leaves the folder is refused.
 * @returns {{ path: string } | { error: string }}
 */
export function diagramPath(input, folder) {
  let name = String(input ?? '').trim().replace(/^\.\//, '');
  if (!name) return { error: 'Give the file a name' };
  if (name.startsWith('/') || /^[a-z]:[\\/]/i.test(name) || name.includes('\\')) return { error: 'Use a path inside the project, such as docs/diagrams/flow.mmd' };
  if (!name.includes('/')) name = `${String(folder ?? '').replace(/^\/+|\/+$/g, '')}/${name}`.replace(/^\//, '');
  const parts = name.split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '' || /[\u0000-\u001f<>:"|?*]/.test(p))) return { error: 'That is not a usable path' };
  if (parts[0] === '.git') return { error: 'Not inside .git' };
  if (!isDiagram(name)) name = `${name.replace(/\.[^./]*$/, (m) => (/^\.(md|svg|png|txt)$/i.test(m) ? '' : m))}.mmd`;
  return { path: name };
}

/** A Markdown fence around a diagram, longer than any run of backticks inside it. */
export function fence(text) {
  const body = String(text).replace(/\s+$/, '');
  const longest = Math.max(2, ...[...body.matchAll(/`{3,}/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}mermaid\n${body}\n${ticks}\n`;
}

// ---- what went wrong ----

/**
 * An error from Mermaid as something to show: the line it is on (counted in the text that was drawn), the column when known,
 * and a sentence. Mermaid's own errors carry both; older ones only say "on line 3".
 * @returns {{ line: number | null, column: number | null, message: string }}
 */
export function describeError(err, text = '') {
  const whole = String(err?.message ?? err ?? 'The diagram could not be drawn');
  const lines = String(text).split(/\r?\n/);
  const inRange = (n) => Number.isInteger(n) && n >= 1 && n <= Math.max(lines.length, 1);
  let line = inRange(err?.line) ? err.line : null;
  const column = Number.isInteger(err?.column) && err.column >= 1 ? err.column : null;
  if (line === null) {
    const said = /\bline (\d+)/i.exec(whole);
    if (said && inRange(Number(said[1]))) line = Number(said[1]);
  }
  let message = String(err?.shortMessage ?? '').trim();
  if (!message) {
    // Older parsers end with what they expected; Mermaid's own say it in their first line.
    const bare = (l) => l.replace(/^Error at line \d+, column \d+:\s*/, '').replace(/^Parse error on line \d+:\s*/, '').trim();
    message = /^\s*(Expecting .*)$/m.exec(whole)?.[1] ?? whole.split('\n').map(bare).find((l) => l && !/^[-\s]*\^?\s*$/.test(l) && !/^\d+\s*\|/.test(l)) ?? whole;
  }
  if (/no diagram type detected/i.test(whole)) {
    const first = lines.findIndex((l) => l.trim() && !l.trim().startsWith('%%'));
    return { line: first >= 0 ? first + 1 : null, column: null, message: 'This does not start with a diagram type, such as flowchart TD, sequenceDiagram or mindmap' };
  }
  return { line, column, message: message.slice(0, 300) };
}

// ---- looking at it ----

export const ZOOM = { min: 0.1, max: 8 };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The view that shows all of `content` inside `stage`, centred, with `pad` around it. It is not enlarged past `max`,
 * so a small diagram is not blown up. Both are { w, h }.
 * @returns {{ x: number, y: number, z: number }}
 */
export function fitView(content, stage, pad = 24, max = 1.5) {
  if (!(content.w > 0 && content.h > 0 && stage.w > 0 && stage.h > 0)) return { x: 0, y: 0, z: 1 };
  const z = clamp(Math.min((stage.w - pad * 2) / content.w, (stage.h - pad * 2) / content.h), ZOOM.min, max);
  return { x: (stage.w - content.w * z) / 2, y: (stage.h - content.h * z) / 2, z };
}

/** The view after zooming by `factor` with the point (px, py) of the stage staying where it is. */
export function zoomAround(view, px, py, factor) {
  const z = clamp(view.z * factor, ZOOM.min, ZOOM.max);
  return { x: px - ((px - view.x) * z) / view.z, y: py - ((py - view.y) * z) / view.z, z };
}

/** The size a drawing says it is, from its viewBox or its width and height, or null. */
export function svgSize(svg) {
  const tag = /<svg\b[^>]*>/i.exec(String(svg))?.[0] ?? '';
  const box = /\bviewBox\s*=\s*["']\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(tag);
  if (box && Number(box[3]) > 0 && Number(box[4]) > 0) return { w: Number(box[3]), h: Number(box[4]) };
  const num = (name) => { const m = new RegExp(`\\b${name}\\s*=\\s*["']([\\d.]+)(?:px)?["']`, 'i').exec(tag); return m ? Number(m[1]) : 0; };
  const [w, h] = [num('width'), num('height')];
  return w > 0 && h > 0 ? { w, h } : null;
}
