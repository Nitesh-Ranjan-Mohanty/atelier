'use strict';
// Pull requests from Bitbucket Cloud and GitHub, for the repository's own remote.
const { quiet, refName } = require('./gitcore');

const HOSTS = {
  'bitbucket.org': { kind: 'bitbucket', name: 'Bitbucket', api: 'https://api.bitbucket.org/2.0' },
  'github.com': { kind: 'github', name: 'GitHub', api: 'https://api.github.com' },
};

function parseRemote(url) {
  const m = /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/(?:[^@/]*@)?|[^@/]+@)(?:ssh\.|www\.)?([^:/]+)(?::\d+)?[:/]+([\w.~-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  const host = m && HOSTS[m[1].toLowerCase()];
  return host ? { ...host, host: m[1].toLowerCase(), owner: m[2], repo: m[3], web: `https://${m[1].toLowerCase()}/${m[2]}/${m[3]}` } : null;
}

/** @param {{ fetch: typeof fetch, credentials: (host: string) => Promise<{ user: string, token: string } | null>, apiBase?: string }} deps */
function createPulls({ fetch, credentials, apiBase }) {
  async function remote(root) {
    const names = (await quiet(root, ['remote'])).split('\n').filter(Boolean);
    for (const name of ['origin', ...names.filter((n) => n !== 'origin')]) {
      const found = parseRemote(await quiet(root, ['remote', 'get-url', name]));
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
    throw new Error(`${at.name}: ${data?.error?.message ?? data?.message ?? `error ${response.status}`}`);
  }

  const base = (at) => (at.kind === 'github' ? `/repos/${at.owner}/${at.repo}/pulls` : `/repositories/${at.owner}/${at.repo}/pullrequests`);
  const need = async (root) => {
    const at = await remote(root);
    if (!at) throw new Error('No Bitbucket or GitHub remote here');
    return at;
  };
  const number = (id) => {
    if (!Number.isInteger(id) || id < 1) throw new Error('Not a pull request');
    return id;
  };

  return {
    remote,
    async check(root) {
      const at = await need(root);
      await call(at, `${base(at)}?${at.kind === 'github' ? 'per_page=1' : 'pagelen=1'}`);
    },
    async list(root) {
      const at = await need(root);
      const me = await call(at, '/user').catch(() => null); // needs a scope the token may lack
      if (at.kind === 'github') {
        const all = await call(at, `${base(at)}?state=open&per_page=100&sort=updated&direction=desc`);
        return all.map((p) => ({
          id: p.number, title: p.title, author: p.user?.login ?? '', url: p.html_url, from: p.head.ref, to: p.base.ref, fork: p.head.repo?.full_name !== p.base.repo?.full_name,
          draft: !!p.draft, updated: Date.parse(p.updated_at), comments: null, approvals: null, changesRequested: null,
          mine: !!me && p.user?.login === me.login, waiting: !!me && (p.requested_reviewers ?? []).some((r) => r.login === me.login),
        }));
      }
      const out = [];
      for (let page = 1; page <= 4; page++) {
        const data = await call(at, `${base(at)}?state=OPEN&pagelen=50&page=${page}&fields=%2Bvalues.participants,%2Bvalues.reviewers`);
        for (const p of data.values ?? []) {
          const people = p.participants ?? [];
          const mine = !!me && p.author?.uuid === me.uuid;
          const self = me && people.find((x) => x.user?.uuid === me.uuid);
          out.push({
            id: p.id, title: p.title, author: p.author?.display_name ?? '', url: p.links?.html?.href ?? `${at.web}/pull-requests/${p.id}`, from: p.source.branch.name, to: p.destination.branch.name,
            fork: !!p.source.repository && p.source.repository.full_name !== p.destination.repository?.full_name,
            draft: !!p.draft, updated: Date.parse(p.updated_on), comments: p.comment_count ?? 0,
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
        const p = await call(at, `${base(at)}/${number(id)}`);
        const runs = await call(at, `/repos/${at.owner}/${at.repo}/commits/${p.head.sha}/check-runs?per_page=50`);
        return (runs.check_runs ?? []).map((r) => ({ name: r.name, url: r.html_url, state: r.status !== 'completed' ? 'running' : ['success', 'neutral', 'skipped'].includes(r.conclusion) ? 'passed' : 'failed' }));
      }
      const data = await call(at, `${base(at)}/${number(id)}/statuses?pagelen=50`);
      return (data.values ?? []).map((s) => ({ name: s.name ?? s.key, url: s.url, state: { SUCCESSFUL: 'passed', INPROGRESS: 'running' }[s.state] ?? 'failed' }));
    },
    async approve(root, id) {
      const at = await need(root);
      await (at.kind === 'github' ? call(at, `${base(at)}/${number(id)}/reviews`, { method: 'POST', body: { event: 'APPROVE' } }) : call(at, `${base(at)}/${number(id)}/approve`, { method: 'POST' }));
    },
    async create(root, { title, description, from, to, draft }) {
      const at = await need(root);
      await refName(root, from);
      await refName(root, to);
      if (!title?.trim()) throw new Error('A pull request needs a title');
      const made = at.kind === 'github'
        ? await call(at, base(at), { method: 'POST', body: { title, body: description, head: from, base: to, draft: !!draft } })
        : await call(at, base(at), { method: 'POST', body: { title, description, source: { branch: { name: from } }, destination: { branch: { name: to } }, draft: !!draft } });
      return made.html_url ?? made.links?.html?.href ?? at.web;
    },
  };
}

module.exports = { createPulls, parseRemote };
