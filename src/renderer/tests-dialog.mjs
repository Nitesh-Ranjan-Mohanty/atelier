// The question asked before a failing test is set aside: why, for how long, and a comment. A test
// that is set aside still runs and is still reported; it only stops failing the gate, and the end
// date means it comes back by itself.
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (/^(?:aria-|data-)/.test(k) || k === 'role') n.setAttribute(k, v); else n[k] = v; }
  n.append(...kids);
  return n;
};

export const REASONS = [
  { value: 'flaky', label: 'Flaky', hint: 'It passes and fails on the same code. It needs fixing, but should not block others.' },
  { value: 'defect', label: 'Known defect', hint: 'The test is right and the code is wrong. A ticket tracks it.' },
  { value: 'environment', label: 'Environment problem', hint: 'It fails here for a reason outside the code: a service, a machine, a setting.' },
  { value: 'obsolete', label: 'To be removed', hint: 'The test no longer says anything true and will be deleted.' },
];
export const reasonLabel = (value) => REASONS.find((r) => r.value === value)?.label ?? value;
const DAYS = [[7, '7 days'], [14, '14 days'], [30, '30 days'], [60, '60 days'], [90, '90 days']];

// Resolves { reason, comment, days }, or null when cancelled.
// rows: what is being set aside. shared: decisions are kept in the repository. requireComment comes from policy.
export function quarantineDialog({ rows, shared, requireComment }) {
  const dialog = el('dialog', { className: 'q-resolve' });
  dialog.setAttribute('aria-labelledby', 'q-quarantine-title');
  const many = rows.length > 1;
  let reason = rows.every((r) => r.flaky) ? 'flaky' : 'defect';
  const heading = el('h2', { id: 'q-quarantine-title', textContent: many ? `Set aside ${rows.length} tests` : 'Set this test aside' });
  const where = el('p', { className: 'q-resolve-where', textContent: many ? `${new Set(rows.map((r) => r.unitLabel)).size} files` : `${rows[0].unitLabel} › ${[...rows[0].suite, rows[0].name].join(' › ')}` });
  const group = el('div', { className: 'q-reasons', role: 'radiogroup' });
  group.setAttribute('aria-label', 'Reason');
  const comment = el('textarea', { rows: 3, maxLength: 500, placeholder: requireComment ? 'Why, and where it is tracked. A comment is required here.' : 'Why, and where it is tracked (optional)', spellcheck: true });
  comment.setAttribute('aria-label', 'Comment');
  // Buttons, not a dropdown, so no native popup window is opened.
  let length = 30;
  const days = el('div', { className: 'qw-seg small', role: 'group', 'aria-label': 'It counts as failing again after' });
  const drawDays = () => days.replaceChildren(...DAYS.map(([v, t]) => {
    const b = el('button', { type: 'button', textContent: t, className: length === v ? 'on' : '' });
    b.setAttribute('aria-pressed', String(length === v));
    b.addEventListener('click', () => { length = v; drawDays(); });
    return b;
  }));
  drawDays();
  const note = el('p', { className: 'q-resolve-note', textContent: `${shared ? 'This is kept in .atelier/test-quarantine.json in the repository, so your whole team sees it and your pipeline can read it.' : 'This is kept on this computer. Turn on shared decisions in settings to keep it with the code.'} The test keeps running and is reported; it just does not fail the gate until the date.` });
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const ok = el('button', { type: 'button', className: 'primary', textContent: many ? `Set aside ${rows.length}` : 'Set aside' });

  const draw = () => {
    group.replaceChildren(...REASONS.map((r) => {
      const input = el('input', { type: 'radio', name: 'reason', value: r.value, checked: reason === r.value });
      input.addEventListener('change', () => { reason = r.value; draw(); });
      return el('label', { className: `q-reason ${reason === r.value ? 'on' : ''}` }, input, el('span', {}, el('strong', { textContent: r.label }), el('small', { textContent: r.hint })));
    }));
    ok.disabled = requireComment && !comment.value.trim();
  };
  comment.addEventListener('input', draw);
  draw();
  dialog.append(heading, where, group, comment, el('div', { className: 'qw-pick q-days' }, el('span', { textContent: 'It counts as failing again after' }), days), note, el('div', { className: 'actions' }, cancel, ok));
  document.body.append(dialog);
  return new Promise((resolve) => {
    let answer = null;
    cancel.addEventListener('click', () => dialog.close());
    ok.addEventListener('click', () => { answer = { reason, comment: comment.value.trim(), days: length }; dialog.close(); });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(answer); });
    dialog.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !ok.disabled) ok.click(); });
    dialog.showModal();
    comment.focus();
  });
}
