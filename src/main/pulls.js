'use strict';
// Pull requests and their comments, for the repository's own remote: GitHub (including Enterprise
// Server), GitLab (including self-managed) and Bitbucket Cloud.
const { quiet, refName } = require('./gitcore');

const BUILTIN = {
  'bitbucket.org': { kind: 'bitbucket', name: 'Bitbucket', api: 'https://api.bitbucket.org/2.0' },
  'github.com': { kind: 'github', name: 'GitHub', api: 'https://api.github.com' },
  'gitlab.com': { kind: 'gitlab', name: 'GitLab', api: 'https://gitlab.com/api/v4' },
};
// Servers a company runs itself. These are named only in settings (or policy), never by the
// repository, so a repository cannot make the app send a token to a place of its choosing.
const SELF_HOSTED = {
  github: (host) => ({ kind: 'github', name: 'GitHub Enterprise', api: `https://${host}/api/v3` }),
  gitlab: (host) => ({ kind: 'gitlab', name: 'GitLab', api: `https://${host}/api/v4` }),
};
const MAX_COMMENT = 60000;

/** "git.example.com=github" entries as { host: kind }. Anything else is left out. */
function hostMap(entries) {
  /** @type {Record<string, string>} */
  const map = {};
  for (const entry of entries ?? []) {
    const [host, kind] = String(entry).split('=').map((s) => s.trim().toLowerCase());
    if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host ?? '') && Object.hasOwn(SELF_HOSTED, kind) && !Object.hasOwn(BUILTIN, host)) map[host] = kind;
  }
  return map;
}

/** @param {string} url @param {Record<string, string>} [extra] hosts from settings, see hostMap */
function parseRemote(url, extra = {}) {
  const m = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|[^@/]+@)(?:ssh\.|www\.)?([^:/]+)(?::\d+)?[:/]+((?:[\w.~-]+\/)*[\w.~-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const host = m[1].toLowerCase();
  const found = Object.hasOwn(BUILTIN, host) ? BUILTIN[host] : Object.hasOwn(extra, host) ? SELF_HOSTED[extra[host]]?.(host) : null;
  // Only GitLab has groups inside groups.
  if (!found || (found.kind !== 'gitlab' && m[2].includes('/'))) return null;
  return { ...found, host, owner: m[2], repo: m[3], web: `https://${host}/${m[2]}/${m[3]}` };
}

/**
 * @param {{ fetch: typeof fetch, credentials: (host: string) => Promise<{ user: string, token: string } | null>,
 *   apiBase?: string, hosts?: () => string[] }} deps
 */
function createPulls({ fetch, credentials, apiBase, hosts = () => [] }) {
  async function remote(root) {
    const extra = hostMap(hosts());
    const names = (await quiet(root, ['remote'])).split('\n').filter(Boolean);
    for (const name of ['origin', ...names.filter((n) => n !== 'origin')]) {
      const found = parseRemote(await quiet(root, ['remote', 'get-url', name]), extra);
      if (found) return { ...found, api: apiBase ?? found.api };
    }
    return null;
  }

  async function call(at, path, { method = 'GET', body } = /** @type {{ method?: string, body?: object }} */ ({})) {
    const login = await credentials(at.host);
    if (!login) throw new Error(`Connect to ${at.name} first`);
    const response = await fetch(`${at.api}${path}`, {
      method,
      // The token goes to this host only, never along a redirect.
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: login.user ? `Basic ${Buffer.from(`${login.user}:${login.token}`).toString('base64')}` : `Bearer ${login.token}`,
      },
      body: body && JSON.stringify(body),
    }).catch((err) => { throw new Error(`Could not reach ${at.name}: ${err.message}`); });
    const text = await response.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* not every answer has a body */ }
    if (response.ok) return data;
    if (response.status === 401) throw new Error(`${at.name} did not accept the token`);
    if (response.status === 403) throw new Error(`The token is not allowed to do this on ${at.name}`);
    if (response.status === 404) throw new Error(`${at.name} has no such repository, or the token cannot see it`);
    throw new Error(`${at.name}: ${data?.error?.message ?? (typeof data?.message === 'string' ? data.message : null) ?? `error ${response.status}`}`);
  }

  // Where things are, on each kind of server.
  const gh = (at, rest = '') => `/repos/${at.owner}/${at.repo}${rest}`;
  const gl = (at, rest = '') => `/projects/${encodeURIComponent(`${at.owner}/${at.repo}`)}${rest}`;
  const bb = (at, rest = '') => `/repositories/${at.owner}/${at.repo}${rest}`;

  const need = async (root) => {
    const at = await remote(root);
    if (!at) throw new Error('No GitHub, GitLab or Bitbucket remote here');
    return at;
  };
  const number = (id) => {
    if (!Number.isInteger(id) || id < 1) throw new Error('Not a pull request');
    return id;
  };
  const time = (text) => Date.parse(text) || 0;

  /** @returns {{ body: string, path: string | null, line: number | null }} */
  function checkComment({ body, path, line } = /** @type {any} */ ({})) {
    if (typeof body !== 'string' || !body.trim()) throw new Error('A comment needs some text');
    if (body.length > MAX_COMMENT) throw new Error('That comment is too long');
    if (path === undefined || path === null || path === '') return { body: body.trim(), path: null, line: null };
    if (typeof path !== 'string' || path.includes('\0') || path.length > 500 || !Number.isInteger(line) || line < 1) throw new Error('A comment on a file needs the file and a line number');
    return { body: body.trim(), path: path.replace(/^\.?\//, ''), line };
  }

  return {
    remote,
    async check(root) {
      const at = await need(root);
      if (at.kind === 'github') await call(at, `${gh(at, '/pulls')}?per_page=1`);
      else if (at.kind === 'gitlab') await call(at, `${gl(at, '/merge_requests')}?per_page=1`);
      else await call(at, `${bb(at, '/pullrequests')}?pagelen=1`);
    },
    async list(root) {
      const at = await need(root);
      const me = await call(at, '/user').catch(() => null); // needs a scope the token may lack
      if (at.kind === 'github') {
        const all = await call(at, `${gh(at, '/pulls')}?state=open&per_page=100&sort=updated&direction=desc`);
        return all.map((p) => ({
          id: p.number, title: p.title, author: p.user?.login ?? '', url: p.html_url, from: p.head.ref, to: p.base.ref, fork: p.head.repo?.full_name !== p.base.repo?.full_name,
          draft: !!p.draft, updated: time(p.updated_at), comments: null, approvals: null, changesRequested: null,
          mine: !!me && p.user?.login === me.login, waiting: !!me && (p.requested_reviewers ?? []).some((r) => r.login === me.login),
        }));
      }
      if (at.kind === 'gitlab') {
        const all = await call(at, `${gl(at, '/merge_requests')}?state=opened&per_page=100&order_by=updated_at&sort=desc`);
        return all.map((p) => {
          const mine = !!me && p.author?.id === me.id;
          return {
            id: p.iid, title: p.title, author: p.author?.username ?? '', url: p.web_url, from: p.source_branch, to: p.target_branch,
            fork: p.source_project_id !== p.target_project_id, draft: !!(p.draft ?? p.work_in_progress), updated: time(p.updated_at),
            comments: p.user_notes_count ?? 0, approvals: null, changesRequested: null,
            mine, waiting: !mine && !!me && (p.reviewers ?? []).some((r) => r.id === me.id),
          };
        });
      }
      const out = [];
      for (let page = 1; page <= 4; page++) {
        const data = await call(at, `${bb(at, '/pullrequests')}?state=OPEN&pagelen=50&page=${page}&fields=%2Bvalues.participants,%2Bvalues.reviewers`);
        for (const p of data.values ?? []) {
          const people = p.participants ?? [];
          const mine = !!me && p.author?.uuid === me.uuid;
          const self = me && people.find((x) => x.user?.uuid === me.uuid);
          out.push({
            id: p.id, title: p.title, author: p.author?.display_name ?? '', url: p.links?.html?.href ?? `${at.web}/pull-requests/${p.id}`, from: p.source.branch.name, to: p.destination.branch.name,
            fork: !!p.source.repository && p.source.repository.full_name !== p.destination.repository?.full_name,
            draft: !!p.draft, updated: time(p.updated_on), comments: p.comment_count ?? 0,
            approvals: people.filter((x) => x.approved).length, changesRequested: people.some((x) => x.state === 'changes_requested'),
            mine, waiting: !mine && !!self && self.role === 'REVIEWER' && !self.approved && self.state !== 'changes_requested',
          });
        }
        if (!data.next) break;
      }
      return out.sort((a, b) => b.updated - a.updated);
    },
    async builds(root, id) {
      const at = await need(root);
      if (at.kind === 'github') {
        const p = await call(at, gh(at, `/pulls/${number(id)}`));
        const runs = await call(at, gh(at, `/commits/${p.head.sha}/check-runs?per_page=50`));
        return (runs.check_runs ?? []).map((r) => ({ name: r.name, url: r.html_url, state: r.status !== 'completed' ? 'running' : ['success', 'neutral', 'skipped'].includes(r.conclusion) ? 'passed' : 'failed' }));
      }
      if (at.kind === 'gitlab') {
        const runs = await call(at, gl(at, `/merge_requests/${number(id)}/pipelines?per_page=20`));
        return (runs ?? []).map((r) => ({
          name: `pipeline #${r.id}`, url: r.web_url,
          state: ['success'].includes(r.status) ? 'passed' : ['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled'].includes(r.status) ? 'running' : 'failed',
        }));
      }
      const data = await call(at, `${bb(at, `/pullrequests/${number(id)}/statuses`)}?pagelen=50`);
      return (data.values ?? []).map((s) => ({ name: s.name ?? s.key, url: s.url, state: { SUCCESSFUL: 'passed', INPROGRESS: 'running' }[s.state] ?? 'failed' }));
    },
    async approve(root, id) {
      const at = await need(root);
      if (at.kind === 'github') await call(at, gh(at, `/pulls/${number(id)}/reviews`), { method: 'POST', body: { event: 'APPROVE' } });
      else if (at.kind === 'gitlab') await call(at, gl(at, `/merge_requests/${number(id)}/approve`), { method: 'POST' });
      else await call(at, bb(at, `/pullrequests/${number(id)}/approve`), { method: 'POST' });
    },
    async create(root, { title, description, from, to, draft }) {
      const at = await need(root);
      await refName(root, from);
      await refName(root, to);
      if (!title?.trim()) throw new Error('A pull request needs a title');
      if (at.kind === 'github') {
        const made = await call(at, gh(at, '/pulls'), { method: 'POST', body: { title, body: description, head: from, base: to, draft: !!draft } });
        return made.html_url ?? at.web;
      }
      if (at.kind === 'gitlab') {
        const made = await call(at, gl(at, '/merge_requests'), { method: 'POST', body: { title: draft ? `Draft: ${title}` : title, description, source_branch: from, target_branch: to } });
        return made.web_url ?? at.web;
      }
      const made = await call(at, bb(at, '/pullrequests'), { method: 'POST', body: { title, description, source: { branch: { name: from } }, destination: { branch: { name: to } }, draft: !!draft } });
      return made.links?.html?.href ?? at.web;
    },

    /**
     * The conversation on a pull request, oldest first: general comments, reviews with a message,
     * and comments on a line of a file (with `path` and `line`).
     * @returns {Promise<{ id: string, author: string, body: string, time: number, path: string | null, line: number | null, url: string, replyTo: string | null, outdated: boolean }[]>}
     */
    async comments(root, id) {
      const at = await need(root);
      const n = number(id);
      const one = (c) => ({ path: null, line: null, replyTo: null, outdated: false, ...c });
      let found;
      if (at.kind === 'github') {
        const [talk, inline, reviews] = await Promise.all([
          call(at, `${gh(at, `/issues/${n}/comments`)}?per_page=100`),
          call(at, `${gh(at, `/pulls/${n}/comments`)}?per_page=100`),
          call(at, `${gh(at, `/pulls/${n}/reviews`)}?per_page=100`).catch(() => []),
        ]);
        found = [
          ...talk.map((c) => one({ id: `c${c.id}`, author: c.user?.login ?? '', body: c.body ?? '', time: time(c.created_at), url: c.html_url })),
          ...inline.map((c) => one({ id: `r${c.id}`, author: c.user?.login ?? '', body: c.body ?? '', time: time(c.created_at), url: c.html_url, path: c.path, line: c.line ?? c.original_line ?? null, outdated: c.line == null, replyTo: c.in_reply_to_id ? `r${c.in_reply_to_id}` : null })),
          ...reviews.filter((r) => r.body?.trim()).map((r) => one({ id: `v${r.id}`, author: r.user?.login ?? '', body: r.body, time: time(r.submitted_at), url: r.html_url })),
        ];
      } else if (at.kind === 'gitlab') {
        const threads = await call(at, `${gl(at, `/merge_requests/${n}/discussions`)}?per_page=100`);
        found = (threads ?? []).flatMap((t) => (t.notes ?? []).filter((c) => !c.system).map((c, i) => one({
          id: `n${c.id}`, author: c.author?.username ?? '', body: c.body ?? '', time: time(c.created_at), url: `${at.web}/-/merge_requests/${n}#note_${c.id}`,
          path: c.position?.new_path ?? null, line: c.position?.new_line ?? c.position?.old_line ?? null, outdated: !!c.position && c.position.new_line == null,
          replyTo: i === 0 ? null : `n${t.notes[0].id}`,
        })));
      } else {
        const data = await call(at, `${bb(at, `/pullrequests/${n}/comments`)}?pagelen=100`);
        found = (data.values ?? []).filter((c) => !c.deleted).map((c) => one({
          id: `b${c.id}`, author: c.user?.display_name ?? '', body: c.content?.raw ?? '', time: time(c.created_on), url: c.links?.html?.href ?? `${at.web}/pull-requests/${n}`,
          path: c.inline?.path ?? null, line: c.inline?.to ?? c.inline?.from ?? null, outdated: !!c.inline && c.inline.to == null, replyTo: c.parent?.id ? `b${c.parent.id}` : null,
        }));
      }
      return found.sort((a, b) => a.time - b.time);
    },

    /** Adds a comment: a general one, or on a line of a file when `path` and `line` are given. */
    async comment(root, id, input) {
      const { body, path, line } = checkComment(input);
      const at = await need(root);
      const n = number(id);
      if (at.kind === 'github') {
        if (!path) return void (await call(at, gh(at, `/issues/${n}/comments`), { method: 'POST', body: { body } }));
        const p = await call(at, gh(at, `/pulls/${n}`));
        return void (await call(at, gh(at, `/pulls/${n}/comments`), { method: 'POST', body: { body, commit_id: p.head.sha, path, line, side: 'RIGHT' } }));
      }
      if (at.kind === 'gitlab') {
        if (!path) return void (await call(at, gl(at, `/merge_requests/${n}/notes`), { method: 'POST', body: { body } }));
        const refs = (await call(at, gl(at, `/merge_requests/${n}`))).diff_refs;
        if (!refs) throw new Error('GitLab has not prepared this merge request for comments on lines yet');
        return void (await call(at, gl(at, `/merge_requests/${n}/discussions`), { method: 'POST', body: { body, position: { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: path, old_path: path, new_line: line } } }));
      }
      await call(at, bb(at, `/pullrequests/${n}/comments`), { method: 'POST', body: { content: { raw: body }, ...(path ? { inline: { path, to: line } } : {}) } });
    },
  };
}

module.exports = { createPulls, parseRemote, hostMap };
