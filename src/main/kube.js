'use strict';
// Kubernetes. Each cluster is reached through its own `kubectl proxy` on a private socket, so
// kubectl does the signing in and nothing else on the computer can use the connection.
// The context is always named: kubectl's "current context" is never used and never changed.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const YAML = require('yaml');

const home = os.homedir(); // never the opened folder, which must not influence these tools
const MASK = '•••••• (hidden)';

function tool(command, args, { input, timeout = 60000 } = /** @type {{ input?: string, timeout?: number }} */ ({})) {
  return new Promise((ok, fail) => {
    const child = execFile(command, args, { cwd: home, timeout, maxBuffer: 64 * 1024 * 1024 }, (err, out, stderr) => {
      if (!err) return ok(String(out));
      const missing = /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT';
      fail(new Error(missing ? `${command} is not installed` : (String(stderr) || err.message).trim().split('\n').slice(-3).join(' ')));
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}

// ---- checking what the interface sends ----
const word = (value, what) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]([A-Za-z0-9._:-]{0,251}[A-Za-z0-9])?$/.test(value) || value.includes('..')) throw new Error(`Not a valid ${what}`);
  return value;
};
const contextName = (value) => {
  if (typeof value !== 'string' || !value || value.startsWith('-')) throw new Error('Not a valid context');
  return value;
};
// resource: { group, version, plural, namespaced }
function apiPath(resource, namespace, name, sub) {
  const { group = '', version, plural, namespaced } = resource;
  const parts = group ? ['apis', word(group, 'API group'), word(version, 'version')] : ['api', word(version, 'version')];
  if (namespaced && namespace) parts.push('namespaces', word(namespace, 'namespace'));
  else if (namespaced && name) throw new Error('A namespace is needed');
  parts.push(word(plural, 'resource'));
  if (name) parts.push(word(name, 'name'));
  if (sub) parts.push(sub);
  return `/${parts.map(encodeURIComponent).join('/')}`;
}

const isLocal = (server) => {
  try {
    return ['localhost', '127.0.0.1', '0.0.0.0', '[::1]', 'host.docker.internal'].includes(new URL(server).hostname);
  } catch {
    return false;
  }
};
const matches = (name, rules) => rules.some((r) => new RegExp(`^${r.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name));

// Secret values stay hidden until asked for; the copy kubectl keeps in an annotation goes too.
function tidy(object, reveal = false) {
  const o = structuredClone(object);
  if (o.metadata) delete o.metadata.managedFields;
  if (o.kind === 'Secret' && !reveal) {
    for (const part of ['data', 'stringData']) for (const key of Object.keys(o[part] ?? {})) o[part][key] = MASK;
    if (o.metadata?.annotations?.['kubectl.kubernetes.io/last-applied-configuration']) o.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'] = MASK;
  }
  return o;
}

/**
 * @param {{ send: (channel: string, ...args: any[]) => void, audit: (entry: object) => void,
 *   settings: () => { values: Record<string, any>, locked: string[] }, shell: (file: string, args: string[], title: string, cols: number, rows: number) => object }} deps
 */
function createKube({ send, audit, settings, shell }) {
  const links = new Map(); // context -> { socket, child, dir, notes, ready }
  const unlocked = new Set(); // contexts allowed to change until the app closes
  const streams = new Map(); // id -> stop()
  const forwards = new Map(); // id -> { id, context, namespace, target, port, local, child }
  let contexts = null;
  let nextId = 1;

  // ---- contexts and permission ----
  async function list() {
    const raw = JSON.parse(await tool('kubectl', ['config', 'view', '-o', 'json']));
    const servers = new Map((raw.clusters ?? []).map((c) => [c.name, c.cluster?.server ?? '']));
    contexts = new Map((raw.contexts ?? []).map((c) => {
      const server = servers.get(c.context?.cluster) ?? '';
      return [c.name, { name: c.name, server, namespace: c.context?.namespace ?? '', local: isLocal(server) }];
    }));
    return [...contexts.values()].map((c) => ({ ...c, connected: links.has(c.name), writable: writable(c.name) })).sort((a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name));
  }
  const listLocked = () => settings().locked.includes('kubernetes.writableContexts');
  function writable(context) {
    const rules = settings().values['kubernetes.writableContexts'];
    if (matches(context, rules) || unlocked.has(context)) return true;
    return !listLocked() && !!contexts?.get(context)?.local;
  }
  async function known(context) {
    contextName(context);
    if (!contexts?.has(context)) await list();
    const found = contexts.get(context);
    if (!found) throw new Error(`There is no context "${context}" in your kubeconfig`);
    return found;
  }
  function unlock(context, on) {
    if (on && listLocked()) throw new Error('Your organisation decides which clusters can be changed');
    if (on) unlocked.add(context);
    else unlocked.delete(context);
    record(context, on ? 'kube:allow-changes' : 'kube:read-only', []);
    return writable(context);
  }
  const record = (context, operation, details, err) => audit({
    time: new Date().toISOString(), user: os.userInfo().username, repository: `cluster:${context}`, operation, details: details.filter(Boolean),
    result: err ? 'failed' : 'ok', ...(err ? { error: err.message.slice(0, 200) } : {}),
  });
  // Every change passes here: allowed or refused, and written down either way.
  async function change(context, operation, details, work) {
    await known(context);
    try {
      if (!writable(context)) throw new Error(`"${context}" is read-only here. Allow changes first`);
      const result = await work();
      record(context, operation, details);
      return result;
    } catch (err) {
      record(context, operation, details, err);
      throw err;
    }
  }

  // ---- connection ----
  function link(context) {
    const old = links.get(context);
    if (old) return old.ready;
    const entry = { socket: '', child: null, dir: '', notes: '', ready: null };
    links.set(context, entry);
    entry.ready = (async () => {
      if (process.platform === 'win32') throw new Error('The Kubernetes view needs Linux, macOS or WSL');
      await known(context);
      entry.dir = await fs.mkdtemp(path.join(os.tmpdir().length > 70 ? '/tmp' : os.tmpdir(), 'atelier-kube-')); // only this user can enter
      entry.socket = path.join(entry.dir, 's');
      const child = spawn('kubectl', ['proxy', `--context=${context}`, `--unix-socket=${entry.socket}`], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
      entry.child = child;
      // Signing in may ask for a code; kubectl says so on stderr.
      child.stderr.on('data', (d) => {
        const text = String(d);
        entry.notes = (entry.notes + text).slice(-4000);
        const login = /https?:\/\/\S+[\s\S]*?\bcode\s+([A-Z0-9-]{6,})/i.exec(entry.notes);
        if (login && entry.code !== login[1]) {
          entry.code = login[1];
          send('kube:login', context, /https?:\/\/[^\s"']+/.exec(login[0])[0], login[1]);
        }
      });
      await new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(new Error('kubectl did not start in time')), 15000);
        child.stdout.on('data', (d) => { if (/Starting to serve/.test(String(d))) { clearTimeout(timer); ok(null); } });
        child.on('error', (err) => { clearTimeout(timer); fail(/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' ? new Error('kubectl is not installed') : err); });
        child.on('exit', () => { clearTimeout(timer); fail(new Error(entry.notes.trim().split('\n').pop() || 'kubectl stopped')); if (links.get(context) === entry) disconnect(context); });
      });
      return entry;
    })();
    entry.ready.catch(() => { if (links.get(context) === entry) disconnect(context); });
    return entry.ready;
  }
  function disconnect(context) {
    const entry = links.get(context);
    if (!entry) return;
    links.delete(context);
    entry.child?.kill();
    if (entry.dir) fsSync.rmSync(entry.dir, { recursive: true, force: true });
    for (const f of [...forwards.values()]) if (f.context === context) f.child.kill();
  }

  // One HTTP exchange. With onData the answer is streamed and a stop function comes back at once.
  async function exchange(context, url, { method = 'GET', body, type = 'application/json', accept = 'application/json', timeout = 30000, onData, onEnd } = /** @type {any} */ ({})) {
    const entry = await link(context);
    return new Promise((ok, fail) => {
      const req = http.request({ socketPath: entry.socket, path: url, method, headers: { Host: 'localhost', Accept: accept, ...(body === undefined ? {} : { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) }) } }, (res) => {
        const decoder = new StringDecoder('utf8');
        const good = res.statusCode >= 200 && res.statusCode < 300;
        if (good && onData) {
          req.setTimeout(0);
          res.on('data', (d) => onData(decoder.write(d)));
          res.on('close', () => onEnd?.());
          return ok(() => req.destroy());
        }
        let text = '';
        res.on('data', (d) => { text += decoder.write(d); });
        res.on('error', fail);
        res.on('end', () => {
          if (good) return ok(text);
          let message = text.trim();
          try { message = JSON.parse(text).message ?? message; } catch { /* plain text */ }
          if (res.statusCode === 502 || res.statusCode === 503) message = `The cluster cannot be reached: ${entry.notes.trim().split('\n').pop() || message}`.slice(0, 400);
          fail(Object.assign(new Error(message || `The cluster answered ${res.statusCode}`), { status: res.statusCode }));
        });
      });
      // A sign-in with a code takes as long as the person does.
      req.setTimeout(entry.code && !entry.signedIn ? 300000 : timeout, () => req.destroy(new Error('The cluster did not answer in time')));
      req.on('error', fail);
      req.end(body);
    }).then((result) => { entry.signedIn = true; return result; });
  }
  const get = async (context, url, options) => JSON.parse(await exchange(context, url, options));

  // ---- reading ----
  async function connect(context) {
    await known(context);
    const entry = await link(context);
    // Long enough for a sign-in; everything after this is quick.
    const version = await get(context, '/version', { timeout: 300000 });
    entry.signedIn = true;
    const namespaces = await get(context, '/api/v1/namespaces?limit=2000').then((l) => l.items.map((n) => n.metadata.name), () => []);
    return { version: version.gitVersion, namespaces, resources: await discover(context), writable: writable(context), lockable: !listLocked() };
  }

  async function discover(context) {
    const groups = (await get(context, '/apis')).groups.map((g) => ({ group: g.name, version: g.preferredVersion.version, url: `/apis/${g.preferredVersion.groupVersion}` }));
    const lists = await Promise.all([{ group: '', version: 'v1', url: '/api/v1' }, ...groups].map(async (g) => {
      const found = await get(context, g.url).catch(() => null); // one broken extension must not hide the rest
      return (found?.resources ?? []).filter((r) => !r.name.includes('/') && r.verbs.includes('list')).map((r) => ({ group: g.group, version: g.version, plural: r.name, kind: r.kind, namespaced: r.namespaced, watch: r.verbs.includes('watch') }));
    }));
    return lists.flat();
  }

  const TABLE = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json';
  const rowOf = ({ cells, object }) => ({
    uid: object.metadata.uid, name: object.metadata.name, namespace: object.metadata.namespace ?? '', created: object.metadata.creationTimestamp, labels: object.metadata.labels ?? {},
    deleting: !!object.metadata.deletionTimestamp, cells: cells.map((c) => (c === null || c === undefined ? '' : typeof c === 'object' ? JSON.stringify(c) : c)),
  });
  const queryOf = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

  async function table(context, resource, namespace, { labels, fields } = /** @type {any} */ ({})) {
    const data = await get(context, `${apiPath(resource, namespace)}?${queryOf({ labelSelector: labels, fieldSelector: fields })}`, { accept: TABLE });
    if (data.kind !== 'Table') throw new Error('This cluster does not describe that resource as a table');
    return { columns: data.columnDefinitions.map((c) => ({ name: c.name, wide: c.priority > 0 })), rows: (data.rows ?? []).map(rowOf), version: data.metadata.resourceVersion };
  }

  // Sends the whole list, then only what changes, at most four times a second.
  async function watch(context, resource, namespace, options) {
    const id = nextId++;
    let stopped = false;
    let stopStream = null;
    let timer = null;
    let waiting = new Map();
    let pause = 1000;
    const flush = () => {
      timer = null;
      if (stopped || !waiting.size) return;
      send('kube:rows', id, [...waiting.values()]);
      waiting = new Map();
    };
    async function begin(first) {
      const { columns, rows, version } = await table(context, resource, namespace, options);
      if (stopped) return null;
      waiting = new Map();
      if (!first) send('kube:list', id, { columns, rows });
      if (resource.watch) follow(version);
      return { columns, rows };
    }
    function again() {
      if (stopped) return;
      setTimeout(() => !stopped && begin(false).then(() => { pause = 1000; }, (err) => { send('kube:trouble', id, err.message); pause = Math.min(pause * 2, 30000); again(); }), pause);
    }
    function follow(version) {
      let rest = '';
      exchange(context, `${apiPath(resource, namespace)}?${queryOf({ watch: 1, resourceVersion: version, labelSelector: options?.labels, fieldSelector: options?.fields, timeoutSeconds: 600 })}`, {
        accept: TABLE,
        onData: (text) => {
          const lines = (rest + text).split('\n');
          rest = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.type === 'ERROR') return stopStream?.();
            for (const row of event.object.rows ?? []) waiting.set(row.object.metadata.uid, { gone: event.type === 'DELETED', ...rowOf(row) });
          }
          timer ??= setTimeout(flush, 250);
        },
        onEnd: again, // normal after ten minutes, or when the list has moved on
      }).then((stop) => { stopStream = stop; if (stopped) stop(); }, again);
    }
    const first = await begin(true);
    streams.set(id, () => { stopped = true; clearTimeout(timer); stopStream?.(); });
    return { id, ...first };
  }

  async function object(context, resource, namespace, name, reveal = false) {
    const found = await get(context, apiPath(resource, namespace, name));
    if (reveal && found.kind === 'Secret') record(context, 'kube:reveal-secret', [namespace, name]);
    const shown = tidy(found, reveal);
    return { object: shown, yaml: YAML.stringify(shown, { lineWidth: 0 }) };
  }
  const quantity = (q) => {
    const m = /^([\d.]+)(n|u|m|Ki|Mi|Gi|Ti|k|M|G|T)?$/.exec(q ?? '');
    return m ? Number(m[1]) * ({ n: 1e-9, u: 1e-6, m: 1e-3, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, k: 1e3, M: 1e6, G: 1e9, T: 1e12 }[m[2]] ?? 1) : 0;
  };
  // { "namespace/pod": { cpu, memory } }, in cores and bytes; null without a metrics server.
  async function usage(context, what, namespace) {
    const list = await get(context, `/apis/metrics.k8s.io/v1beta1/${what === 'nodes' ? 'nodes' : namespace ? `namespaces/${word(namespace, 'namespace')}/pods` : 'pods'}`).catch(() => null);
    if (!list) return null;
    return Object.fromEntries((list.items ?? []).map((i) => {
      const parts = i.containers?.map((c) => c.usage) ?? [i.usage];
      return [`${i.metadata.namespace ?? ''}/${i.metadata.name}`, { cpu: parts.reduce((n, u) => n + quantity(u.cpu), 0), memory: parts.reduce((n, u) => n + quantity(u.memory), 0) }];
    }));
  }

  // What is wrong with a pod, in a few words, or '' when it is fine.
  function problem(pod) {
    if (pod.metadata.deletionTimestamp) return '';
    const states = [...(pod.status.initContainerStatuses ?? []), ...(pod.status.containerStatuses ?? [])];
    for (const s of states) {
      const waiting = s.state?.waiting?.reason;
      if (waiting && !['ContainerCreating', 'PodInitializing'].includes(waiting)) return waiting;
      if (s.state?.terminated && s.state.terminated.exitCode !== 0) return s.state.terminated.reason ?? 'Error';
    }
    if (pod.status.phase === 'Failed') return pod.status.reason ?? 'Failed';
    if (pod.status.phase === 'Pending' && Date.now() - Date.parse(pod.metadata.creationTimestamp) > 60000) return pod.status.conditions?.find((c) => c.type === 'PodScheduled' && c.status === 'False')?.reason ?? 'Pending';
    if (pod.status.phase === 'Running' && states.some((s) => !s.ready) && Date.now() - Date.parse(pod.status.startTime) > 120000) return 'Not ready';
    return '';
  }
  async function overview(context, namespace) {
    const inside = namespace ? `/namespaces/${word(namespace, 'namespace')}` : '';
    const [nodes, pods, events, nodeUse] = await Promise.all([
      get(context, '/api/v1/nodes').catch(() => ({ items: [] })), get(context, `/api/v1${inside}/pods`),
      get(context, `/api/v1${inside}/events?fieldSelector=${encodeURIComponent('type=Warning')}&limit=500`).catch(() => ({ items: [] })), usage(context, 'nodes'),
    ]);
    const phases = {};
    for (const p of pods.items) phases[p.status.phase] = (phases[p.status.phase] ?? 0) + 1;
    return {
      nodes: nodes.items.map((n) => ({
        name: n.metadata.name, ready: n.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') ?? false, cordoned: !!n.spec.unschedulable,
        cpu: quantity(n.status.allocatable?.cpu), memory: quantity(n.status.allocatable?.memory), used: nodeUse?.[`/${n.metadata.name}`] ?? null,
      })),
      phases,
      total: pods.items.length,
      problems: pods.items.map((p) => ({ name: p.metadata.name, namespace: p.metadata.namespace, why: problem(p), restarts: (p.status.containerStatuses ?? []).reduce((n, s) => n + s.restartCount, 0) })).filter((p) => p.why).slice(0, 100),
      warnings: events.items.map((e) => ({ time: Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp), reason: e.reason, message: e.message, count: e.count ?? 1, namespace: e.metadata.namespace, kind: e.involvedObject.kind, name: e.involvedObject.name }))
        .sort((a, b) => b.time - a.time).slice(0, 50),
    };
  }
  async function events(context, namespace, uid) {
    const at = namespace ? `/namespaces/${word(namespace, 'namespace')}` : '';
    const found = await get(context, `/api/v1${at}/events?fieldSelector=${encodeURIComponent(`involvedObject.uid=${word(uid, 'id')}`)}`);
    return found.items.map((e) => ({ time: Date.parse(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp), type: e.type, reason: e.reason, message: e.message, count: e.count ?? 1 })).sort((a, b) => b.time - a.time);
  }
  // The pods behind a workload or service.
  const podsOf = (context, namespace, labels) => get(context, `/api/v1/namespaces/${word(namespace, 'namespace')}/pods?limit=200&${queryOf({ labelSelector: labels })}`)
    .then((l) => l.items.map((p) => ({ name: p.metadata.name, phase: p.status.phase, why: problem(p), containers: p.spec.containers.map((c) => c.name) })));

  // ---- logs ----
  // pods: [{ name, container }]; lines arrive as [source number, text].
  async function logs(context, namespace, pods, { tail = 500, previous = false, timestamps = false } = {}) {
    if (!Array.isArray(pods) || !pods.length || pods.length > 20) throw new Error('Choose between 1 and 20 pods');
    const id = nextId++;
    const stops = [];
    let stopped = false;
    let batch = [];
    let dropped = 0;
    const timer = setInterval(() => {
      if (!batch.length) return;
      send('kube:logs', id, batch, dropped);
      batch = [];
      dropped = 0;
    }, 150);
    const stop = () => { stopped = true; clearInterval(timer); stops.forEach((s) => s()); };
    streams.set(id, stop);
    const add = (source, line) => { if (batch.length < 5000) batch.push([source, line]); else dropped++; };
    try {
      await Promise.all(pods.map(async ({ name, container }, source) => {
        let rest = '';
        const url = `/api/v1/namespaces/${word(namespace, 'namespace')}/pods/${word(name, 'name')}/log?${queryOf({ container: container && word(container, 'container'), follow: !previous, tailLines: Math.min(Number(tail) || 500, 10000), previous: previous || undefined, timestamps: timestamps || undefined })}`;
        const end = await exchange(context, url, {
          onData: (text) => {
            const lines = (rest + text).split('\n');
            rest = lines.pop();
            for (const line of lines) add(source, line);
          },
          onEnd: () => { if (rest) add(source, rest); if (!stopped) add(source, null); }, // null: this source ended
        });
        stops.push(end);
        if (stopped) end();
      }));
    } catch (err) {
      stop();
      streams.delete(id);
      throw err;
    }
    return id;
  }
  const stop = (id) => { streams.get(id)?.(); streams.delete(id); };

  // ---- changing ----
  const patch = (context, url, body, type = 'application/merge-patch+json') => exchange(context, url, { method: 'PATCH', body: JSON.stringify(body), type });
  const label = (resource, namespace, name) => [`${resource.plural}/${name}`, namespace];

  // The edited text against what the cluster would make of it. Nothing is saved.
  async function parseEdit(context, resource, namespace, name, text) {
    if (text.includes(MASK)) throw new Error('Show the secret values before editing, or they would be replaced by dots');
    const docs = YAML.parseAllDocuments(text);
    if (docs.length !== 1) throw new Error('There must be exactly one object');
    if (docs[0].errors.length) throw new Error(docs[0].errors[0].message.split('\n')[0]);
    const next = docs[0].toJS();
    const now = await get(context, apiPath(resource, namespace, name));
    if (next?.kind !== now.kind || next?.metadata?.name !== name || (next.metadata.namespace ?? '') !== (now.metadata.namespace ?? '') || next.metadata.uid !== now.metadata.uid) throw new Error('The kind, name, namespace and uid cannot be changed here');
    if (!next.metadata.resourceVersion) throw new Error('metadata.resourceVersion is needed, so nobody else\'s change is overwritten');
    return { next, now };
  }
  const put = async (context, resource, namespace, name, next, dry) => JSON.parse(await exchange(context, `${apiPath(resource, namespace, name)}?fieldManager=atelier${dry ? '&dryRun=All' : ''}`, { method: 'PUT', body: JSON.stringify(next) })
    .catch((err) => { throw err.status === 409 ? new Error('It was changed in the meantime. Reload it and edit again') : err; }));

  const writes = {
    async preview(context, resource, namespace, name, text) {
      const { next, now } = await parseEdit(context, resource, namespace, name, text);
      const after = await put(context, resource, namespace, name, next, true);
      const plain = (o) => { const t = tidy(o, true); delete t.metadata.resourceVersion; delete t.metadata.generation; delete t.status; return YAML.stringify(t, { lineWidth: 0 }); };
      return { before: plain(now), after: plain(after) };
    },
    save: (context, resource, namespace, name, text) => change(context, 'kube:edit', label(resource, namespace, name), async () => {
      const { next } = await parseEdit(context, resource, namespace, name, text);
      await put(context, resource, namespace, name, next, false);
    }),
    // uid: only the object that was on screen, not a newer one with the same name.
    remove: (context, resource, namespace, name, uid) => change(context, 'kube:delete', label(resource, namespace, name), () => exchange(context, apiPath(resource, namespace, name), {
      method: 'DELETE', body: JSON.stringify({ kind: 'DeleteOptions', apiVersion: 'v1', propagationPolicy: 'Background', preconditions: { uid: word(uid, 'id') } }),
    })),
    scale: (context, resource, namespace, name, replicas) => change(context, 'kube:scale', [...label(resource, namespace, name), `to ${replicas}`], () => {
      if (!Number.isInteger(replicas) || replicas < 0 || replicas > 1000) throw new Error('Choose between 0 and 1000 replicas');
      return patch(context, apiPath(resource, namespace, name, 'scale'), { spec: { replicas } });
    }),
    restart: (context, resource, namespace, name) => change(context, 'kube:restart', label(resource, namespace, name), () => patch(context, apiPath(resource, namespace, name),
      { spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } } })),
    undoRollout: (context, resource, namespace, name) => change(context, 'kube:rollback', label(resource, namespace, name), () => {
      if (!['deployments', 'statefulsets', 'daemonsets'].includes(resource.plural)) throw new Error('That has no earlier version');
      return tool('kubectl', ['rollout', 'undo', `--context=${context}`, `--namespace=${word(namespace, 'namespace')}`, `${resource.plural}/${word(name, 'name')}`]);
    }),
    suspend: (context, resource, namespace, name, on) => change(context, on ? 'kube:suspend' : 'kube:resume', label(resource, namespace, name), () => patch(context, apiPath(resource, namespace, name), { spec: { suspend: !!on } })),
    trigger: (context, resource, namespace, name) => change(context, 'kube:run-job', label(resource, namespace, name), () => {
      if (resource.plural !== 'cronjobs') throw new Error('Only a CronJob can be run now');
      return tool('kubectl', ['create', 'job', `--context=${context}`, `--namespace=${word(namespace, 'namespace')}`, `--from=cronjob/${word(name, 'name')}`, `${name.slice(0, 40).replace(/[^a-z0-9]+$/, '')}-manual-${Date.now().toString(36)}`]);
    }),
    cordon: (context, name, on) => change(context, on ? 'kube:cordon' : 'kube:uncordon', [name], () => patch(context, `/api/v1/nodes/${encodeURIComponent(word(name, 'name'))}`, { spec: { unschedulable: !!on } })),
    drain: (context, name) => change(context, 'kube:drain', [name], () => tool('kubectl', ['drain', `--context=${context}`, word(name, 'name'), '--ignore-daemonsets', '--delete-emptydir-data', '--timeout=300s'], { timeout: 310000 })),
    helmRollback: (context, namespace, name, revision) => change(context, 'helm:rollback', [name, namespace, `to ${revision}`], () => {
      if (!Number.isInteger(revision) || revision < 1) throw new Error('Not a revision');
      return helm(context, namespace, ['rollback', word(name, 'name'), String(revision), '--wait', '--timeout=4m'], 260000);
    }),
    helmUninstall: (context, namespace, name) => change(context, 'helm:uninstall', [name, namespace], () => helm(context, namespace, ['uninstall', word(name, 'name'), '--wait', '--timeout=4m'], 260000)),
  };

  // A shell inside a container can change anything there, so it counts as a change.
  const exec = (context, namespace, pod, container, cols, rows) => change(context, 'kube:shell', [pod, container, namespace], async () => {
    if (!settings().values['terminal.enabled']) throw new Error('The terminal is turned off');
    return shell('kubectl', ['exec', '-it', `--context=${context}`, `--namespace=${word(namespace, 'namespace')}`, word(pod, 'name'), `--container=${word(container, 'container')}`, '--',
      'sh', '-c', 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'], pod, cols, rows);
  });

  // ---- port forwarding ----
  const shown = ({ child, ...f }) => f;
  async function forward(context, namespace, kind, name, port, local = 0) {
    await known(context);
    if (!['pod', 'service', 'deployment', 'statefulset'].includes(kind)) throw new Error('Ports cannot be forwarded to that');
    for (const p of [port, local]) if (!Number.isInteger(p) || p < 0 || p > 65535) throw new Error('Not a port number');
    const target = `${kind}/${word(name, 'name')}`;
    const child = spawn('kubectl', ['port-forward', `--context=${context}`, `--namespace=${word(namespace, 'namespace')}`, '--address=127.0.0.1', target, `${local || ''}:${port}`], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    const entry = { id: nextId++, context, namespace, target, port, local, child };
    let notes = '';
    await new Promise((ok, fail) => {
      const timer = setTimeout(() => { child.kill(); fail(new Error('The port did not open in time')); }, 30000);
      child.stderr.on('data', (d) => { notes = (notes + d).slice(-1000); });
      child.stdout.on('data', (d) => {
        const m = /Forwarding from 127\.0\.0\.1:(\d+)/.exec(String(d));
        if (m) { entry.local = Number(m[1]); clearTimeout(timer); ok(null); }
      });
      child.on('error', fail);
      child.on('exit', () => {
        clearTimeout(timer);
        fail(new Error(notes.trim().split('\n').pop() || 'The connection ended'));
        if (forwards.delete(entry.id)) send('kube:forwards', [...forwards.values()].map(shown));
      });
    });
    forwards.set(entry.id, entry);
    record(context, 'kube:port-forward', [target, namespace, `port ${port}`]);
    send('kube:forwards', [...forwards.values()].map(shown));
    return shown(entry);
  }

  // ---- helm ----
  const helm = (context, namespace, args, timeout) => tool('helm', [...args, `--kube-context=${context}`, ...(namespace ? [`--namespace=${word(namespace, 'namespace')}`] : [])], { timeout });
  const reads = {
    contexts: list,
    connect,
    async disconnect(context) { disconnect(context); },
    async unlock(context, on) { await known(context); return unlock(context, on); },
    watch, table, object, usage, overview, events, podsOf, logs,
    async stop(id) { stop(id); },
    forward,
    async forwards() { return [...forwards.values()].map(shown); },
    async unforward(id) { forwards.get(id)?.child.kill(); },
    async helmList(context, namespace) {
      await known(context);
      return JSON.parse(await helm(context, namespace, ['list', '--output=json', '--max=1000', '--all', ...(namespace ? [] : ['--all-namespaces'])]));
    },
    async helmHistory(context, namespace, name) { await known(context); return JSON.parse(await helm(context, namespace, ['history', word(name, 'name'), '--output=json', '--max=50'])); },
    // Values and manifests can hold passwords, so reading them is written down.
    async helmGet(context, namespace, name, what, revision) {
      await known(context);
      if (!['values', 'manifest', 'notes'].includes(what)) throw new Error('Not something Helm has');
      const text = await helm(context, namespace, ['get', what, word(name, 'name'), ...(revision ? [`--revision=${Number(revision)}`] : [])]);
      record(context, `helm:read-${what}`, [name, namespace]);
      return what === 'manifest' ? hideSecrets(text) : text;
    },
    // What an assistant needs to explain a broken pod: state, events and the last log lines.
    async evidence(context, namespace, name) {
      const pod = tidy(await get(context, `/api/v1/namespaces/${word(namespace, 'namespace')}/pods/${word(name, 'name')}`));
      const happened = await events(context, namespace, pod.metadata.uid);
      const out = [YAML.stringify({ kind: pod.kind, name, phase: pod.status.phase, conditions: pod.status.conditions, containers: pod.status.containerStatuses, init: pod.status.initContainerStatuses,
        spec: pod.spec.containers.map((c) => ({ name: c.name, image: c.image, command: c.command, resources: c.resources, livenessProbe: c.livenessProbe, readinessProbe: c.readinessProbe })) }),
      `Events:\n${happened.slice(0, 30).map((e) => `${e.type} ${e.reason} x${e.count}: ${e.message}`).join('\n')}`];
      for (const c of pod.status.containerStatuses ?? []) {
        for (const previous of c.restartCount ? [true, false] : [false]) {
          const text = await exchange(context, `/api/v1/namespaces/${namespace}/pods/${name}/log?container=${encodeURIComponent(c.name)}&tailLines=80${previous ? '&previous=true' : ''}`).catch(() => '');
          if (text) out.push(`Last log lines of ${c.name}${previous ? ' before its restart' : ''}:\n${text}`);
        }
      }
      return out.join('\n\n');
    },
  };
  function hideSecrets(manifest) {
    return YAML.parseAllDocuments(manifest).map((d) => d.toJS()).filter(Boolean).map((o) => YAML.stringify(tidy(o), { lineWidth: 0 })).join('---\n');
  }

  const operations = /** @type {Record<string, Function>} */ ({ ...reads, ...writes, exec });
  return {
    run: async (op, ...args) => {
      if (!settings().values['kubernetes.enabled']) throw new Error('The Kubernetes view is turned off');
      if (!Object.hasOwn(operations, op)) throw new Error('Unknown cluster operation');
      return operations[op](...args);
    },
    evidence: (...args) => reads.evidence(...args),
    dispose() {
      for (const id of [...streams.keys()]) stop(id);
      for (const f of forwards.values()) f.child.kill();
      for (const context of [...links.keys()]) disconnect(context);
    },
  };
}

module.exports = { createKube, apiPath, isLocal, tidy, MASK };
