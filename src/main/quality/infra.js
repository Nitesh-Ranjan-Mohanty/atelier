'use strict';
// Files that are not programs but still hold bugs and risks: Dockerfiles, Kubernetes and Helm
// manifests, and style sheets. Each is read line by line; none needs a parser.

const code = (lines) => lines.flatMap((l, i) => (l.trim() && !l.trim().startsWith('#') ? [i + 1] : []));
const hit = (rule, line, col, endCol, message) => ({ rule, line, col, endCol, message });

// ---- Dockerfile ----
function analyzeDocker(text) {
  const lines = text.split('\n');
  const issues = [];
  // An instruction can continue on the next line with a trailing backslash.
  const steps = [];
  for (let i = 0; i < lines.length; i++) {
    const first = i;
    let body = lines[i];
    while (/\\\s*$/.test(body) && i + 1 < lines.length) body = `${body.replace(/\\\s*$/, ' ')}${lines[++i].trim().startsWith('#') ? '' : lines[i]}`;
    const m = /^\s*([A-Za-z]+)\s+(.*)$/.exec(body);
    if (m && !body.trim().startsWith('#')) steps.push({ op: m[1].toUpperCase(), args: m[2].trim(), line: first + 1, text: lines[first] });
  }
  const stages = new Set();
  let last = null; // the final stage: its FROM and the last USER in it
  for (const s of steps) {
    if (s.op === 'FROM') {
      const m = /^(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(s.args);
      if (m) {
        const [, image, name] = m;
        const pinned = image.includes('@sha256:') || /:[^/]+$/.test(image);
        if (!/^scratch$/i.test(image) && !stages.has(image) && !image.includes('$') && (!pinned || /:latest$/i.test(image))) {
          issues.push(hit('docker-latest-tag', s.line, s.text.indexOf(image), s.text.indexOf(image) + image.length, `${image} ${pinned ? 'uses the latest tag' : 'has no tag, which means latest'}. Pin a version so builds repeat.`));
        }
        if (name) stages.add(name.toLowerCase());
        last = { line: s.line, user: null, userLine: 0 };
      }
    } else if (s.op === 'USER' && last) {
      last.user = s.args.split(/[\s:]/)[0];
      last.userLine = s.line;
    } else if (s.op === 'ADD' && !/\.(?:tar|tgz|gz|bz2|xz|zip)\b/i.test(s.args)) {
      issues.push(hit('docker-add', s.line, 0, 3, /^\S*https?:/.test(s.args) ? 'ADD from a URL cannot be checked. Download with a verified checksum in RUN, then COPY.' : 'Use COPY: ADD also unpacks archives and fetches URLs, which is rarely meant.'));
    } else if (s.op === 'EXPOSE' && /(?:^|\s)22(?:\/tcp)?(?:\s|$)/.test(s.args)) {
      issues.push(hit('docker-ssh-port', s.line, 0, s.text.length, 'Port 22 is for SSH. A container should not run an SSH server; use exec or logs.'));
    } else if (s.op === 'RUN') {
      if (/(?:curl|wget)\b[^|;&]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/.test(s.args)) issues.push(hit('docker-pipe-shell', s.line, 0, s.text.length, 'A download is piped straight into a shell, so whatever the server sends runs as root. Download, verify a checksum, then run.'));
      if (/\bchmod\s+(?:-R\s+)?(?:0?777|a\+rwx)\b/.test(s.args)) issues.push(hit('docker-chmod-777', s.line, 0, s.text.length, 'World-writable permissions let any process in the container change these files.'));
      if (/\bapt(?:-get)?\s+install\b/.test(s.args) && !/--no-install-recommends/.test(s.args)) issues.push(hit('docker-apt', s.line, 0, s.text.length, 'apt-get install without --no-install-recommends pulls in packages you did not ask for, which makes the image larger.'));
    }
  }
  if (last && (!last.user || /^(?:root|0)$/i.test(last.user))) {
    issues.push(hit('docker-root-user', last.userLine || last.line, 0, (lines[(last.userLine || last.line) - 1] ?? '').length, last.user ? 'The container runs as root. Add a USER with no special rights.' : 'No USER is set, so the container runs as root. Add a USER with no special rights.'));
  }
  return { issues, codeLines: code(lines) };
}

// ---- Kubernetes and Helm manifests ----
const isManifest = (text) => /^apiVersion:/m.test(text) && /^kind:/m.test(text);

function analyzeK8s(text) {
  const lines = text.split('\n');
  const issues = [];
  const indent = (l) => l.length - l.trimStart().length;
  const templated = (l) => l.includes('{{');
  const flag = (rule, i, message) => issues.push(hit(rule, i + 1, indent(lines[i]), lines[i].length, message));

  lines.forEach((l, i) => {
    if (l.trim().startsWith('#') || templated(l)) return;
    if (/^\s*privileged:\s*true\b/.test(l)) flag('k8s-privileged', i, 'A privileged container has nearly the rights of the node it runs on.');
    else if (/^\s*host(?:Network|PID|IPC):\s*true\b/.test(l)) flag('k8s-host-access', i, 'Sharing the node\'s network, process or IPC namespace lets this pod see and affect everything else on the node.');
    else if (/^\s*hostPath:/.test(l)) flag('k8s-host-access', i, 'A hostPath volume gives the pod access to the node\'s file system.');
    else if (/^\s*allowPrivilegeEscalation:\s*true\b/.test(l)) flag('k8s-escalation', i, 'allowPrivilegeEscalation lets a process gain more rights than its parent. Set it to false.');
    else if (/^\s*(?:runAsNonRoot:\s*false|runAsUser:\s*"?0"?)\s*(?:#.*)?$/.test(l)) flag('k8s-root', i, 'The container is set to run as root. Run as a non-root user.');
    else if (/^\s*-\s*["']?(?:ALL|SYS_ADMIN|NET_ADMIN|SYS_MODULE|SYS_PTRACE)["']?\s*$/.test(l) && lines.slice(Math.max(0, i - 4), i).some((p) => /^\s*add:/.test(p))) flag('k8s-capabilities', i, 'This Linux capability is close to full root. Drop it and add only what is needed.');
  });

  // Containers, one list item at a time.
  for (let h = 0; h < lines.length; h++) {
    const m = /^(\s*)(containers|initContainers):\s*$/.exec(lines[h]);
    if (!m) continue;
    let itemIndent = -1;
    let start = -1;
    const items = [];
    for (let i = h + 1; i <= lines.length; i++) {
      const l = lines[i] ?? '';
      if (i < lines.length && (!l.trim() || l.trim().startsWith('#'))) continue;
      const here = i < lines.length ? indent(l) : -1;
      if (itemIndent < 0 && i < lines.length && l.trimStart().startsWith('-')) itemIndent = here;
      const startsItem = itemIndent >= 0 && here === itemIndent && l.trimStart().startsWith('-');
      if (start >= 0 && (startsItem || here < itemIndent || i === lines.length || (here <= indent(lines[h]) && !l.trimStart().startsWith('-')))) { items.push([start, i]); start = -1; }
      if (itemIndent < 0 || (here < itemIndent && i < lines.length) || i === lines.length) { if (itemIndent >= 0) break; if (here <= indent(lines[h])) break; }
      if (startsItem) start = i;
    }
    for (const [from, to] of items) {
      const block = lines.slice(from, to);
      const joined = block.join('\n');
      block.forEach((l, k) => {
        const im = /^\s*-?\s*image:\s*["']?([^\s"'#]+)/.exec(l);
        if (!im || templated(l)) return;
        const image = im[1];
        const tag = image.includes('@sha256:') ? 'digest' : /:[^/]+$/.test(image) ? image.slice(image.lastIndexOf(':') + 1) : '';
        if (!tag || tag === 'latest') flag('k8s-latest-image', from + k, `${image} ${tag ? 'uses the latest tag' : 'has no tag, which means latest'}. Pin a version so deployments repeat.`);
      });
      if (!/\bresources:/.test(joined) && !templated(joined)) flag('k8s-no-limits', from, 'This container sets no resource requests or limits, so it can starve its neighbours.');
    }
  }
  return { issues, codeLines: code(lines) };
}

// ---- CSS ----
function analyzeCss(text) {
  const issues = [];
  const lines = text.split('\n');
  // Comments become spaces, so offsets and line numbers stay put.
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const lineOf = (offset) => clean.slice(0, offset).split('\n').length;
  const seen = new Map(); // scope + selector -> first line
  const NESTING = /^@(?:media|supports|layer|container|document|scope)\b/i;

  const block = (from, end, scope) => {
    // Everything between from and end is declarations and nested blocks.
    let i = from;
    let chunk = from;
    while (i < end) {
      const c = clean[i];
      if (c === '{') {
        const selector = clean.slice(chunk, i).trim();
        let depth = 1;
        let j = i + 1;
        while (j < end && depth) { if (clean[j] === '{') depth++; else if (clean[j] === '}') depth--; j++; }
        const inner = [i + 1, j - 1];
        if (selector.startsWith('@')) {
          if (NESTING.test(selector)) block(inner[0], inner[1], `${scope}${selector}|`);
        } else if (selector) {
          const key = `${scope}${selector.replace(/\s+/g, ' ')}`;
          const line = lineOf(chunk + clean.slice(chunk).search(/\S/));
          if (seen.has(key)) issues.push(hit('css-duplicate-selector', line, 0, selector.length, `The selector "${selector.slice(0, 40)}" is already used on line ${seen.get(key)}. Merge the rules.`));
          else seen.set(key, line);
          rule(inner[0], inner[1], selector, line);
        }
        i = j;
        chunk = i;
      } else if (c === ';' || c === '}') {
        i++;
        chunk = i;
      } else i++;
    }
  };

  const rule = (from, to, selector, line) => {
    const body = clean.slice(from, to);
    const raw = text.slice(from, to);
    if (!body.trim() && !raw.trim()) issues.push(hit('css-empty-block', line, 0, selector.length, `The rule for "${selector.slice(0, 40)}" is empty.`));
    const seenProps = new Map();
    let at = from;
    for (const decl of body.split(';')) {
      const start = at;
      at += decl.length + 1;
      const m = /^\s*([-\w]+)\s*:\s*([^]*?)\s*$/.exec(decl);
      if (!m) continue;
      const [, prop, value] = m;
      const dline = lineOf(start + decl.search(/\S/));
      const fancy = /-(?:webkit|moz|ms|o)-|var\(|env\(|calc\(|clamp\(|min\(|max\(/;
      const before = seenProps.get(prop.toLowerCase());
      if (before !== undefined && (before === value || !(fancy.test(before) || fancy.test(value)))) {
        issues.push(hit('css-duplicate-property', dline, 0, lines[dline - 1]?.length, `"${prop}" is set twice in this rule, so the first value is ignored.`));
      }
      seenProps.set(prop.toLowerCase(), value);
      for (const c of value.replace(/url\([^)]*\)/gi, '').matchAll(/#([0-9a-f]+)\b/gi)) {
        if (![3, 4, 6, 8].includes(c[1].length)) issues.push(hit('css-invalid-color', dline, 0, lines[dline - 1]?.length, `#${c[1]} is not a valid colour: hex colours have 3, 4, 6 or 8 digits.`));
      }
    }
  };

  block(0, clean.length, '');
  const codeLines = lines.flatMap((l, i) => (clean.split('\n')[i].trim() ? [i + 1] : []));
  return { issues, codeLines };
}

module.exports = { analyzeDocker, analyzeK8s, analyzeCss, isManifest };
