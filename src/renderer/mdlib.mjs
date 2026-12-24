// Markdown to HTML, without touching the page: the parts that can be tested on their own.
import MarkdownIt from 'markdown-it';
import { wikilinks } from './wikilinks.mjs';

// Github-style anchors: "Hello, World!" -> "hello-world", and repeats get -1, -2.
export function slugger() {
  const seen = new Map();
  return (text) => {
    const base = text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'section';
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

// A [ ] or [x] at the start of a list item becomes a box that cannot be clicked.
function tasks(md) {
  md.core.ruler.after('inline', 'tasks', (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const [open, inline] = [tokens[i - 2], tokens[i]];
      if (inline.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || open.type !== 'list_item_open') continue;
      const first = inline.children?.[0];
      const m = first?.type === 'text' && /^\[([ xX])\]\s+/.exec(first.content);
      if (!m) continue;
      const done = m[1] !== ' ';
      first.content = first.content.slice(m[0].length);
      const box = new state.Token('html_inline', '', 0);
      box.content = `<span class="task${done ? ' done' : ''}" role="img" aria-label="${done ? 'Done' : 'Not done'}"></span>`;
      inline.children.unshift(box);
      open.attrJoin('class', 'task-item');
    }
  });
}

function anchors(md) {
  md.core.ruler.push('anchors', (state) => {
    const slug = slugger();
    state.tokens.forEach((t, i) => {
      if (t.type === 'heading_open') t.attrSet('id', slug(state.tokens[i + 1].children.map((c) => c.content).join('')));
    });
  });
}

export const markdown = new MarkdownIt({ html: true, linkify: true, breaks: false }).use(tasks).use(anchors).use(wikilinks);

// Leading --- ... --- is metadata, not text. Returns the rest and the metadata.
export function splitFrontMatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? { meta: m[1], body: text.slice(m[0].length), skipped: text.slice(0, m[0].length).split('\n').length - 1 } : { meta: '', body: text, skipped: 0 };
}

// The file a relative link or image means, inside the project, or null if it leaves it.
export function resolvePath(from, target) {
  const clean = decodeURIComponent(target.split('#')[0].split('?')[0]);
  const parts = clean.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of clean.split('/')) {
    if (part === '..') { if (!parts.length) return null; parts.pop(); } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export const isMarkdown = (path) => /\.(md|markdown|mdown|mkd)$/i.test(path);
