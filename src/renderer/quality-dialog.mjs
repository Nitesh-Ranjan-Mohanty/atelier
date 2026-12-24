// The question asked before issues are closed: why, and a comment. It also says who will see the
// answer, because a decision kept in the repository is read by the whole team.
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};

export const REASONS = [
  { value: 'false-positive', label: 'False positive', hint: 'The code is correct and the finding is wrong.' },
  { value: 'safe', label: 'Reviewed as safe', hint: 'For a hotspot: it was looked at and is fine here.' },
  { value: 'accepted-risk', label: 'Accepted risk', hint: 'It is real, and the team accepts living with it.', risk: true },
  { value: 'wont-fix', label: 'Will not fix', hint: 'It is real, and not worth fixing.', risk: true },
  { value: 'example', label: 'Test or example code', hint: 'The code is not production code.' },
];
export const reasonLabel = (value) => REASONS.find((r) => r.value === value)?.label ?? value;

// Resolves { reason, comment }, or null when cancelled.
// issues: what is being closed. shared: decisions are kept in the repository. The two rules come
// from policy: a comment may be required, and accepting a bug or vulnerability may be forbidden.
export function resolveDialog({ issues, rules, shared, requireComment, allowAcceptedRisk }) {
  const dialog = el('dialog', { className: 'q-resolve' });
  dialog.setAttribute('aria-labelledby', 'q-resolve-title');
  const many = issues.length > 1;
  const first = issues[0];
  const serious = issues.some((i) => i.type === 'bug' || i.type === 'vulnerability');
  const title = many ? `Resolve ${issues.length} issues` : `Resolve: ${rules[first.rule]?.name ?? first.rule}`;
  let reason = issues.every((i) => i.type === 'hotspot') ? 'safe' : 'false-positive';

  const heading = el('h2', { id: 'q-resolve-title', textContent: title });
  const where = el('p', { className: 'q-resolve-where', textContent: many ? `${new Set(issues.map((i) => i.file)).size} files` : `${first.file}:${first.line}` });
  const group = el('div', { className: 'q-reasons', role: 'radiogroup' });
  group.setAttribute('aria-label', 'Reason');
  const comment = el('textarea', { rows: 4, maxLength: 500, placeholder: requireComment ? 'Why? A comment is required here.' : 'Add a comment (optional)', spellcheck: true });
  comment.setAttribute('aria-label', 'Comment');
  const count = el('small', { className: 'q-resolve-count' });
  const note = el('p', { className: 'q-resolve-note', textContent: shared ? 'This is kept in .atelier/quality-decisions.json in the repository, so your whole team sees it and your pipeline can read it.' : 'This is kept on this computer. Turn on shared decisions in settings to keep it with the code.' });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const ok = el('button', { type: 'button', className: 'primary', textContent: many ? `Resolve ${issues.length}` : 'Resolve' });

  const refuse = (r) => !!r.risk && !allowAcceptedRisk && serious;
  const draw = () => {
    group.replaceChildren(...REASONS.map((r) => {
      const input = el('input', { type: 'radio', name: 'reason', value: r.value, checked: reason === r.value, disabled: refuse(r) });
      input.addEventListener('change', () => { reason = r.value; draw(); });
      return el('label', { className: `q-reason ${reason === r.value ? 'on' : ''} ${refuse(r) ? 'off' : ''}` }, input,
        el('span', {}, el('strong', { textContent: r.label }), el('small', { textContent: refuse(r) ? 'Your organisation does not allow accepting bugs or vulnerabilities.' : r.hint })));
    }));
    count.textContent = `${comment.value.length} / 500`;
    ok.disabled = refuse(REASONS.find((r) => r.value === reason)) || (requireComment && !comment.value.trim());
  };
  comment.addEventListener('input', draw);
  draw();
  dialog.append(heading, where, group, comment, count, note, el('div', { className: 'actions' }, cancel, ok));
  document.body.append(dialog);
  return new Promise((resolve) => {
    let answer = null;
    cancel.addEventListener('click', () => dialog.close());
    ok.addEventListener('click', () => { answer = { reason, comment: comment.value.trim() }; dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    // Ctrl+Enter sends it, as in the commit box.
    dialog.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !ok.disabled) ok.click(); });
    dialog.showModal();
    comment.focus();
  });
}
