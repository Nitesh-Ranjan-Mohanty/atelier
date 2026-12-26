'use strict';
// Parlament, against fake `claude` and `cursor-agent` programs: a motion, the members speaking, replying and voting, the Clerk's pages in
// the wiki, accepting the decision, starting a coding agent in a terminal, the review, stopping a session, mixing tools, and policy.
// Run as: timeout -k 5 280 node e2e/parlament.js > log 2>&1
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-parlament-'));
const root = path.join(tmp, 'project');
const bin = path.join(tmp, 'bin');
const log = path.join(tmp, 'fake-calls.jsonl');
const step = (text) => console.log('-', text);
// Scrolls the floor of the Parlament card, and nothing else (scrolling into view would pan the canvas), so that an element can be seen in a screenshot.
const bring = async (locator) => {
  await new Promise((ok) => setTimeout(ok, 500)); // the window is drawn again as the events arrive
  await locator.evaluate((el) => { const m = el.closest('.pl-main'); if (m) m.scrollTop += el.getBoundingClientRect().top - m.getBoundingClientRect().top - 12; });
};
let problems; // the accessibility check of the Parlament card, defined once the page has axe in it
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
const file = (name) => path.join(root, name);
const read = (name) => fs.readFileSync(file(name), 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: root }).toString();
const until = async (test, what, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await new Promise((ok) => setTimeout(ok, 100)); }
  throw new Error(`Timed out: ${what}`);
};
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// A program that behaves like the AI tools: headless (-p) it reads a prompt and answers by what the prompt asks; started with no -p, as
// in a terminal, it writes a file to show it ran. A prompt with SLOW in it takes half a minute, so that Stop has something to stop.
const FAKE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const name = path.basename(process.argv[1]);
if (!args.includes('-p')) {
  fs.writeFileSync('agent-ran.txt', JSON.stringify({ tool: name, args, cwd: process.cwd() }));
  console.log('FAKE AGENT ' + name + ' started with: ' + args.join(' '));
  process.exit(0);
}
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', async () => {
  const isResearch = args.includes('--tools') && args.includes('Read');
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool: name, args, research: isResearch, web: args.includes('WebSearch'), restricted: args.includes('--restricted'), deniesEnv: args.includes('Read(**/.env)'), writes: args.includes('Write') || args.includes('Bash') || args.includes('Edit'), answers: prompt.includes('Answer every question, one block each'), questions: (prompt.match(/^Q\\d+ \\(/gm) || []).length, told: prompt.includes('The freeze is in the first quarter'), reopened: prompt.includes('Reopened the decision'), accepted: prompt.includes('On accepting'), facts: prompt.includes('Research, written by an AI tool'), said: prompt.includes('Go deeper on caching'), round2: prompt.includes('This is round 2 of a brainstorm'), vote: prompt.includes('VOTE:'), secret: /supersecretvalue/.test(prompt), token: /ghp_abcdefghijkl/.test(prompt), material: prompt.includes('<material>'), code: prompt.includes('checkSession'), cwd: process.cwd() }) + '\\n');
  if (prompt.includes('SLOW')) await new Promise((ok) => setTimeout(ok, 30000));
  await new Promise((ok) => setTimeout(ok, 150));
  const who = (/^You are (.+?) \\(/.exec(prompt) || [])[1] || '';
  const votes = { Product: 'VOTE: approve', Architect: 'VOTE: amend - keep a migration path', Security: 'VOTE: approve', Quality: 'VOTE: approve', 'The Skeptic': 'VOTE: reject - why now?', 'UX and Docs': 'VOTE: approve' };
  let out;
  if (isResearch && prompt.includes('Answer every question, one block each')) {
    const n = (prompt.match(/^Q\\d+ \\(/gm) || []).length;
    out = Array.from({ length: n }, (_x, i) => '### Q' + (i + 1) + '\\n' + (i === 1 ? 'NOT FOUND: I looked in src/ and docs/.' : i === 2 ? 'FOR THE PERSON: the budget is yours to say.' : 'FOUND: The freeze is in the first quarter (docs/plan.md:3).')).join('\\n\\n');
  } else if (isResearch) out = '## Question\\nHow does the application sign in?\\n\\n## What I found\\n- Maintenix exposes a REST interface (src/auth.js:1).\\n\\n## Sources\\n- src/auth.js';
  else if (prompt.includes('Write the board in Markdown')) out = '## Themes\\n\\n\`\`\`mermaid\\nmindmap\\n  root((Sessions))\\n    Where\\n      Redis\\n      Postgres\\n\`\`\`\\n\\n## Shortlist\\n1. **Cache sessions in memory** - from Product, cheap to try.\\n2. **Move to Postgres** - from Architect.\\n\\n## Open questions\\n- What is the load?\\n\\n## Suggested motions\\nDecide: move sessions to Postgres';
  else if (prompt.includes('Here is the board so far')) out = '## Building\\nBuilding, as ' + who + '.\\n\\n## New ideas\\n1. **' + who + ' second-round idea** - a thing.\\n\\n## Dropping\\nNone.';
  else if (prompt.includes('This is a brainstorm, not a vote')) out = '## Ideas\\n1. **' + who + ' first idea** - what it is, and what would make it fail.\\n\\n## Questions\\n- When?';
  else if (prompt.includes('Write the resolution')) out = '## Decision\\nAdopt the change.\\n\\n## Rationale\\nFewer parts.\\n\\n## Conditions\\n- Architect: keep a migration path\\n\\n## Acceptance criteria\\n- [ ] Sessions survive a restart\\n\\n## Tasks\\n- [ ] Add the table\\n\\n## Dissent\\n- The Skeptic: why now?';
  else if (prompt.includes('Write the minutes')) out = '## Summary\\nIt was carried.\\n\\n## What each member argued\\n- **Product:** users first.';
  else if (prompt.includes('## Criteria')) out = '## Criteria\\n- met: sessions survive\\n\\n## Risks\\nNone.\\n\\nVERDICT: partly';
  else if (prompt.includes('Here is what the other members said')) out = '## Reply\\nI heard the others.\\n\\n## Vote\\nBecause.\\n\\n' + (votes[who] || 'VOTE: abstain');
  else out = '## Position\\n' + who + ' is for it, in principle.\\n\\n## Reasons\\nBecause of ' + who + '.\\n\\n## Concerns\\nA few.\\n\\n## Questions\\nWhen?\\n\\n## What would change my mind\\nEvidence.';
  process.stdout.write(out);
});
`;

(async () => {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(bin);
  for (const name of ['claude', 'cursor-agent']) { fs.writeFileSync(path.join(bin, name), FAKE, { mode: 0o755 }); }
  fs.writeFileSync(file('src/auth.js'), 'function checkSession(id) { return store.get(id); }\nmodule.exports = { checkSession };\n');
  fs.writeFileSync(file('.env'), 'API_TOKEN=supersecretvalue1234567890\n');
  fs.writeFileSync(file('notes.txt'), 'token: ghp_abcdefghijklmnopqrstuvwxyz0123456789\nplain note\n');
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@t');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-qm', 'start');
  fs.appendFileSync(file('src/auth.js'), '// uncommitted: sessions will move\n');

  const launch = async (env = {}) => {
    const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, ...env } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()) && (process.exitCode = 1));
    await page.waitForSelector('#files li');
    return { app, page };
  };
  let { app, page } = await launch();
  const win = page.locator('.card.tool-parlament');
  const palette = async (text) => { await page.keyboard.press('Control+Shift+P'); await page.keyboard.type(text); await page.keyboard.press('Enter'); };

  step('Only Agents is available before folder trust');
  await page.click('#show-parlament');
  await win.locator('#agents-view').waitFor();
  assert.equal(await win.locator('.pl').count(), 0);
  assert.equal(await win.locator('.pl-navigation button:visible').allTextContents().then(labels => labels.includes('Planning')), false);
  await page.click('#trust-folder');
  await page.waitForSelector('#branch:not([hidden])');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.waitFor();
  await win.locator('.pl-welcome', { hasText: 'Put a motion to chartered members' }).waitFor();
  assert.ok(await win.locator('.pl-none', { hasText: 'Create a brief to compare proposals' }).isVisible());

  step('a new motion: a title, the motion, who is called, the material; the form says whose AI tool it is');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  const seats = win.locator('[aria-label="Members to call"] .pl-seat');
  assert.deepStrictEqual(await seats.locator('span').allTextContents(), ['Product', 'Architect', 'Security', 'Quality', 'Operations', 'UX and Docs', 'Designer', 'Engineer', 'Manager', 'Scrum Master', 'The Skeptic']);
  assert.deepStrictEqual(await seats.evaluateAll((n) => n.map((b) => b.getAttribute('aria-pressed'))), ['true', 'true', 'true', 'true', 'false', 'false', 'false', 'false', 'false', 'false', 'true'], 'five are called unless you choose');
  await win.locator('.pl-seat', { hasText: 'UX and Docs' }).click();
  assert.match(await win.locator('.pl-who').textContent(), /will be your Claude Code, which sees only what is on this page and the files you attach/);
  assert.deepStrictEqual(await win.locator('[aria-label="AI tool for the members"] .pl-seat').evaluateAll((n) => n.map((b) => [b.textContent, b.getAttribute('aria-pressed')])), [['Claude Code', 'true'], ['Cursor', 'false']], 'both tools on this machine are offered; no setting was needed');
  assert.match(await win.locator('.pl-who').textContent(), /AI help is off in the settings; choosing a tool here is for this session only/);
  assert.ok(await win.locator('label[for="pl-mix"]').isVisible(), 'two tools are installed, so mixing is offered');
  await win.locator('#pl-title').fill('Move sessions to Postgres');
  await win.locator('button', { hasText: 'Save brief' }).click();
  await win.locator('.pl-problem', { hasText: 'Write the motion' }).waitFor();
  await win.locator('#pl-motion').fill('Replace Redis with Postgres for session storage, so that we run one service fewer.');
  await win.locator('#pl-files').fill('src/auth.js\n.env\nnotes.txt');
  await win.locator('#pl-diff').check();
  await shot(page, 'parlament-new');
  await win.locator('button', { hasText: 'Run planning review' }).click();

  step('the members speak, reply and vote; the session is shown as it goes');
  await win.locator('.pl-head h2', { hasText: 'Move sessions to Postgres' }).waitFor();
  await win.locator('.pl-steps li[aria-current=step]').first().waitFor();
  await win.locator('.pl-head .wk-status', { hasText: /^resolved$/ }).waitFor({ timeout: 60000 });
  assert.deepStrictEqual(await win.locator('.pl-member h4').allTextContents(), ['Product', 'Architect', 'Security', 'Quality', 'UX and Docs', 'Designer', 'Engineer', 'Manager', 'Scrum Master', 'The Skeptic']);
  assert.deepStrictEqual(await win.locator('.pl-member .pl-vote').allTextContents(), ['approve', 'amend', 'approve', 'approve', 'approve', 'reject']);
  assert.ok((await win.locator('.pl-member', { hasText: 'Architect' }).locator('.pl-condition').textContent()).includes('keep a migration path'));
  assert.ok((await win.locator('.pl-member', { hasText: 'Product' }).locator('blockquote').textContent()).includes('is for it, in principle'));
  assert.strictEqual(await win.locator('.pl-member .pl-tool').first().textContent(), 'Claude Code');
  assert.strictEqual(await win.locator('.pl-state.done').count(), 12, 'every speech and every reply is done');
  assert.match(await win.locator('.pl-panel', { hasText: 'The decision' }).textContent(), /Carried: 4 approve, 1 amend, 1 reject\. The chamber recommends to accept/);
  assert.ok(await win.locator('.pl-steps li.done').count() >= 4);
  assert.ok(!(await win.locator('.pl-main').textContent()).includes('null'), 'nothing is drawn as the word null');
  await shot(page, 'parlament-floor');

  step('what the members asked is on screen, and the person answers');
  const asked = win.locator('.pl-panel', { hasText: 'Questions for you' });
  await asked.waitFor();
  assert.match(await asked.locator('h3').textContent(), /Questions for you \(6 open\)/);
  assert.match(await asked.textContent(), /nobody answers them unless you do/);
  assert.deepStrictEqual((await asked.locator('h4').allTextContents()).map((t) => t.trim()), ['Product asks', 'Architect asks', 'Security asks', 'Quality asks', 'UX and Docs asks', 'The Skeptic asks']);
  assert.strictEqual(await asked.locator('.pl-question').count(), 6);
  const archQuestion = asked.locator('.pl-question').nth(1);
  assert.strictEqual(await archQuestion.locator('.pl-asked').textContent(), 'When?');
  await archQuestion.locator('textarea').fill('After the audit, in the first quarter.');
  await archQuestion.locator('button', { hasText: 'Answer' }).click();
  await asked.locator('.pl-answer', { hasText: 'After the audit, in the first quarter.' }).waitFor();
  assert.match(await asked.locator('h3').textContent(), /\(5 open\)/);
  const answerFile = fs.readdirSync(file(`docs/wiki/Parlament/${fs.readdirSync(file('docs/wiki/Parlament'))[0]}/statements`)).find((n) => /-answer\.md$/.test(n));
  assert.match(read(`docs/wiki/Parlament/${fs.readdirSync(file('docs/wiki/Parlament'))[0]}/statements/${answerFile}`), /to: architect[\s\S]*question: When\?[\s\S]*\*\*Architect asked:\*\* When\?/);
  await win.locator('.pl-panel', { hasText: 'Your say' }).locator('.pl-statements li', { hasText: 'answer to Architect' }).waitFor();
  assert.strictEqual(calls().length, 14, 'answering sends nothing');

  step('only advice was asked of the tool: no project access, secrets kept back, the changes and the files in the prompt');
  const made = calls();
  assert.strictEqual(made.length, 14, '6 speeches, 6 replies, the Speaker and the Clerk');
  assert.ok(made.every((c) => c.args.includes('-p') && c.args.includes('--tools') && c.args.includes('')), 'the tool is run with no tools');
  assert.ok(made.every((c) => !c.cwd.startsWith(root)), 'and not in the project');
  assert.ok(made.every((c) => !c.secret && !c.token), 'the secret file and the token never arrived');
  assert.ok(made[0].material && made[0].code, 'the attached file is in the material');
  assert.deepStrictEqual([...new Set(made.map((c) => c.tool))], ['claude']);

  step('the Clerk\'s pages are wiki pages, and the decision is in the decision log, still proposed');
  const session = fs.readdirSync(file('docs/wiki/Parlament'))[0];
  assert.match(session, /^\d{4}-\d{2}-\d{2}-move-sessions-to-postgres$/);
  for (const f of ['index.md', 'motion.md', 'votes.md', 'minutes.md', 'hansard.md', 'speeches/security.md', 'rebuttals/skeptic.md']) assert.ok(fs.existsSync(file(`docs/wiki/Parlament/${session}/${f}`)), f);
  assert.match(read(`docs/wiki/Parlament/${session}/votes.md`), /\| The Skeptic \| claude \| .* \| reject \| why now\? \|/);
  const decisionFile = 'docs/wiki/Decisions/0001-move-sessions-to-postgres.md';
  assert.match(read(decisionFile), /status: proposed/);
  assert.match(read(decisionFile), /recommendation: accept/);
  await page.click('#show-wiki');
  await page.locator('#wiki-view .wk-folder', { hasText: 'Parlament' }).waitFor();
  await page.locator('#wiki-view .wk-item', { hasText: 'Move sessions to Postgres' }).first().waitFor();
  await page.click('#wiki-decisions');
  const log2 = page.locator('.card.tool-decisions');
  await log2.locator('tr', { hasText: 'Move sessions to Postgres' }).locator('.wk-status.s-proposed').waitFor();
  assert.ok((await log2.locator('tr', { hasText: 'Move sessions to Postgres' }).textContent()).includes('Debate:'), 'the log links to the debate');
  await log2.locator('button[title="Close"]').click();
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")'); // the window is brought to the front, not made again
  await win.locator('button', { hasText: /^\s*The record\s*$/ }).click();
  const index = page.locator('.card.code', { has: page.locator(`.title[title="docs/wiki/Parlament/${session}/index.md"]`) });
  await index.locator('.md-preview .wk-header').waitFor();
  assert.ok((await index.locator('.md-preview').textContent()).includes('Carried: 4 approve, 1 amend, 1 reject'));

  step('accepting is a person\'s decision: it asks, then changes the decision page and the session');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('button', { hasText: 'Accept' }).click();
  await win.locator('#pl-reason').waitFor();
  assert.match(await win.locator('.pl-panel', { hasText: 'The decision' }).textContent(), /Anything to say with it\? It is optional/);
  assert.strictEqual(read(decisionFile).includes('status: accepted'), false, 'nothing changes until it is confirmed');
  await win.locator('button', { hasText: 'Cancel' }).click();
  await win.locator('#pl-reason').waitFor({ state: 'detached' });
  await win.locator('button', { hasText: 'Accept' }).click();
  await win.locator('#pl-reason').fill('Go ahead, but keep the old API for two releases.');
  await win.locator('button', { hasText: 'Confirm: accept' }).click();
  await until(() => /status: accepted/.test(read(decisionFile)) && /enacted: .* by /.test(read(decisionFile)), 'the decision is accepted');
  const said = fs.readdirSync(file(`docs/wiki/Parlament/${session}/statements`)).filter((n) => /-accept\.md$/.test(n));
  assert.strictEqual(said.length, 1, 'what the person said with it is on record');
  assert.match(read(`docs/wiki/Parlament/${session}/statements/${said[0]}`), /keep the old API for two releases/);
  await win.locator('.pl-panel', { hasText: 'Your say' }).locator('.pl-statements li', { hasText: 'on accepting' }).waitFor();
  await win.locator('.pl-panel', { hasText: 'You accepted it' }).waitFor();
  assert.match(read(`docs/wiki/Parlament/${session}/index.md`), /status: enacted/);
  assert.ok(calls().length === 14, 'nothing more was asked of the tool');

  step('carry it out: a coding agent starts in a terminal of the project, given the brief');
  await win.locator('.pl-panel h3', { hasText: 'Carry it out' }).waitFor();
  await win.locator('button', { hasText: 'Start Claude Code' }).click();
  await until(() => fs.existsSync(file('agent-ran.txt')), 'the agent ran');
  const ran = JSON.parse(read('agent-ran.txt'));
  assert.strictEqual(ran.tool, 'claude');
  assert.strictEqual(fs.realpathSync(ran.cwd), fs.realpathSync(root), 'in the project');
  assert.strictEqual(ran.args.length, 1);
  assert.ok(ran.args[0].includes(`docs/wiki/Parlament/${session}/handoff.md`) && ran.args[0].startsWith('Read '));
  await page.locator('.xterm-rows', { hasText: 'FAKE AGENT claude started with' }).first().waitFor();
  const brief = read(`docs/wiki/Parlament/${session}/handoff.md`);
  assert.ok(brief.includes('Sessions survive a restart') && brief.includes(`base: ${git('rev-parse', 'HEAD').trim()}`));

  step('the reviewer checks the work against the decision');
  fs.writeFileSync(file('src/sessions.js'), 'module.exports = { store: "postgres" };\n');
  git('add', '-A');
  git('commit', '-qm', 'Use postgres for sessions');
  await win.locator('button', { hasText: 'Review the work' }).waitFor();
  await win.locator('button', { hasText: 'Review the work' }).click();
  await win.locator('.pl-panel', { hasText: 'The reviewer says the work is' }).locator('.pl-vote', { hasText: 'partly' }).waitFor();
  assert.match(read(`docs/wiki/Parlament/${session}/outcome.md`), /\*\*Verdict:\*\* partly\./);
  assert.match(read(`docs/wiki/Parlament/${session}/outcome.md`), /Use postgres for sessions/);
  assert.strictEqual(calls().length, 15);
  await win.locator('.pl-steps li.done', { hasText: 'Carried out and reviewed' }).waitFor();

  step('the Researcher answers the members\' questions from the project, and the person can answer over it');
  await page.click('#show-terminal'); // the terminal panel has taken some of the room
  await page.locator('#panel').waitFor({ state: 'hidden' });
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  problems = () => page.evaluate(async () => (await window.axe.run({ include: ['.card.tool-parlament'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
  const qs = win.locator('.pl-panel', { hasText: 'Questions for you' });
  await qs.waitFor();
  assert.match(await qs.locator('h3').textContent(), /\(5 open\)/);
  assert.ok(await qs.locator('button', { hasText: 'Ask the Researcher to answer the open questions' }).isVisible());
  assert.strictEqual(await qs.locator('button', { hasText: /^\s*Ask the Researcher\s*$/ }).count(), 5, 'one for each open question');
  // One question.
  const productQ = qs.locator('.pl-question').nth(0);
  await productQ.locator('button', { hasText: /^\s*Ask the Researcher\s*$/ }).click();
  await productQ.locator('.pl-answer.ai', { hasText: 'The Researcher, an AI that read the project, found: The freeze is in the first quarter (docs/plan.md:3)' }).waitFor({ timeout: 60000 });
  assert.match(await qs.locator('h3').textContent(), /\(4 open\)/);
  let asks = calls().filter((c) => c.answers);
  assert.strictEqual(asks.length, 1);
  assert.deepStrictEqual([asks[0].questions, asks[0].research, asks[0].restricted, asks[0].deniesEnv, asks[0].writes, asks[0].web], [1, true, true, true, false, false], 'one question, read-only, secrets denied, no web unless asked');
  assert.strictEqual(fs.realpathSync(asks[0].cwd), fs.realpathSync(root), 'it reads the project where it is');
  const statementsDir = file(`docs/wiki/Parlament/${session}/statements`);
  const researcherFiles = () => fs.readdirSync(statementsDir).filter((n) => /-answer\.md$/.test(n) && /by: Researcher/.test(read(`docs/wiki/Parlament/${session}/statements/${n}`)));
  assert.strictEqual(researcherFiles().length, 1);
  assert.match(read(`docs/wiki/Parlament/${session}/statements/${researcherFiles()[0]}`), /tool: claude[\s\S]*finding: found[\s\S]*Written by an AI tool that read the project[\s\S]*first quarter/);
  // The rest, with the web, where some cannot be settled.
  await qs.locator('#pl-qweb').check();
  await qs.locator('button', { hasText: 'Ask the Researcher to answer the open questions' }).click();
  await qs.locator('.pl-note', { hasText: 'did not find it' }).waitFor({ timeout: 60000 });
  asks = calls().filter((c) => c.answers);
  assert.deepStrictEqual([asks.length, asks[1].questions, asks[1].web], [2, 4, true]);
  assert.match(await qs.locator('h3').textContent(), /\(2 open\)/, 'two are still open');
  assert.match(await qs.locator('.pl-note', { hasText: 'did not find it' }).textContent(), /The Researcher looked and did not find it: I looked in src\/ and docs\//);
  assert.match(await qs.locator('.pl-note', { hasText: 'for you to say' }).textContent(), /says this is for you to say: the budget is yours to say\./);
  assert.strictEqual(await qs.locator('.pl-answer.ai').count(), 3);
  assert.strictEqual(await qs.locator('.pl-question:has(.pl-note)').locator('button', { hasText: 'Ask the Researcher again' }).count(), 2);
  assert.strictEqual(researcherFiles().length, 1 + 4, 'what it could not settle is on the record too');
  assert.strictEqual(calls().length, 17, 'two researcher calls and nothing else');
  // The person answers over one of the Researcher's.
  const securityQ = qs.locator('.pl-question').nth(2);
  await securityQ.locator('button', { hasText: 'Answer it yourself instead' }).click();
  await securityQ.locator('textarea').fill('Keys are held by the platform team.');
  await securityQ.locator('button', { hasText: /^Answer$/ }).click();
  await qs.locator('.pl-question').nth(2).locator('.pl-answer:not(.ai)', { hasText: 'Keys are held by the platform team.' }).waitFor();
  assert.strictEqual(await qs.locator('.pl-answer.ai').count(), 2);
  assert.deepStrictEqual(await problems(), [], 'no serious accessibility problems with the questions');
  await bring(qs);
  await shot(page, 'parlament-questions');

  step('a decision that was accepted can be reopened, and the motion carried on');
  assert.ok(await win.locator('button', { hasText: 'Reopen to carry on' }).first().isVisible());
  assert.strictEqual(await win.locator('button', { hasText: /^\s*Repeat review\s*$/ }).count(), 0, 'sitting on a decided motion is not offered');
  await win.locator('#pl-reopen').click();
  await win.locator('#pl-reason').waitFor();
  await win.locator('button', { hasText: 'Cancel' }).click();
  await win.locator('#pl-reason').waitFor({ state: 'detached' });
  assert.match(read(decisionFile), /status: accepted/, 'cancelling changes nothing');
  await win.locator('button', { hasText: 'Reopen to carry on' }).first().click();
  await win.locator('#pl-reason').fill('The load figures came in, and they change things.');
  assert.deepStrictEqual(await problems(), [], 'no serious accessibility problems in the reopening form');
  await win.locator('button', { hasText: 'Confirm: reopen' }).click();
  await until(() => /status: proposed/.test(read(decisionFile)) && /reopened: .* by .*, was accepted/.test(read(decisionFile)) && !/enacted:/.test(read(decisionFile)), 'the decision is proposed again');
  await win.locator('.pl-head .wk-status', { hasText: 'resolved' }).waitFor();
  await win.locator('.pl-panel', { hasText: 'The decision' }).locator('button', { hasText: 'Accept' }).waitFor();
  assert.match(read(`docs/wiki/Parlament/${session}/index.md`), /status: resolved/);
  await win.locator('.pl-panel', { hasText: 'Your say' }).locator('.pl-statements li', { hasText: 'reopened the decision' }).waitFor();
  assert.match(await win.locator('.pl-statements li', { hasText: 'reopened the decision' }).textContent(), /It had been accepted\. The load figures came in/);
  assert.ok(fs.readdirSync(statementsDir).some((n) => /-reopen\.md$/.test(n)));
  assert.ok(fs.readdirSync(statementsDir).some((n) => /-accept\.md$/.test(n)), 'what was said on accepting is still there');
  assert.strictEqual(calls().length, 17, 'reopening sends nothing');
  // Sit again: the members are told it had been accepted, and why it was reopened.
  await win.locator('button', { hasText: /^\s*Repeat review\s*$/ }).click();
  await page.click('dialog.confirm .yes');
  await until(() => calls().length > 17, 'the members sit again');
  await win.locator('.pl-head .wk-status', { hasText: 'resolved' }).waitFor({ timeout: 90000 });
  await until(() => calls().slice(17).filter((c) => !c.research).length >= 12 && !fs.readFileSync(path.join(root, `docs/wiki/Parlament/${session}/index.md`), 'utf8').includes('in session'), 'the second sitting is done');
  const second = calls().slice(17).filter((c) => !c.research && c.vote === false && c.told !== undefined);
  assert.ok(second.length >= 5);
  assert.ok(second.every((c) => c.accepted && c.reopened), 'every member is told what was said on accepting, and that it was reopened');
  assert.ok(second.every((c) => c.told), 'and the Researcher\'s answer');
  assert.strictEqual(fs.readdirSync(file('docs/wiki/Decisions')).filter((n) => /move-sessions-to-postgres/.test(n)).length, 1, 'the same decision, not a second one');
  await win.locator('.pl-panel', { hasText: 'The decision' }).locator('button', { hasText: 'Accept' }).waitFor();
  await win.locator('.pl-panel', { hasText: 'The decision' }).locator('button', { hasText: 'Accept' }).click();
  await win.locator('button', { hasText: 'Confirm: accept' }).click();
  await until(() => /status: accepted/.test(read(decisionFile)), 'it is accepted again');
  await win.locator('.pl-panel', { hasText: 'You accepted it' }).waitFor();
  await bring(win.locator('.pl-panel', { hasText: 'You accepted it' }));
  await shot(page, 'parlament-reopened');
  await page.click('#show-terminal'); // give the terminal panel back, for the steps that follow
  await page.locator('#panel').waitFor();

  step('a session can be stopped part way, and nobody is written down as absent');
  await page.click('#show-terminal'); // the terminal panel has taken some of the room
  await page.locator('#panel').waitFor({ state: 'hidden' });
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('#pl-title').fill('A slow one');
  await win.locator('#pl-motion').fill('SLOW: this motion makes the fake tool wait, so there is time to stop it.');
  await win.locator('button', { hasText: 'Run planning review' }).click();
  await win.locator('.pl-live', { hasText: 'Members are speaking' }).waitFor();
  await win.locator('button', { hasText: 'Stop' }).click();
  await win.locator('.pl-error', { hasText: 'Stopped' }).waitFor();
  const slow = fs.readdirSync(file('docs/wiki/Parlament')).find((n) => /a-slow-one/.test(n));
  assert.ok(!fs.existsSync(file(`docs/wiki/Parlament/${slow}/speeches`)) || fs.readdirSync(file(`docs/wiki/Parlament/${slow}/speeches`)).length === 0, 'no speech page was written');
  await win.locator('.pl-head .wk-status', { hasText: /^motion$/ }).waitFor();
  await win.locator('button', { hasText: /^Run review$/ }).waitFor();
  // The person can speak before anyone is convened; it is on record, and told to the members when they do sit.
  await win.locator('#pl-say').fill('Remember that the budget is fixed.');
  await win.locator('button', { hasText: 'Add to the record' }).click();
  await win.locator('.pl-statements li', { hasText: 'Remember that the budget is fixed.' }).waitFor();
  assert.strictEqual(await win.locator('#pl-say').inputValue(), '', 'the box is empty again');
  const slowSaid = fs.readdirSync(file(`docs/wiki/Parlament/${slow}/statements`));
  assert.strictEqual(slowSaid.length, 1);
  assert.match(read(`docs/wiki/Parlament/${slow}/statements/${slowSaid[0]}`), /type: parlament-statement[\s\S]*Remember that the budget is fixed\./);

  step('different tools for different members, when you ask');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('#pl-title').fill('Adopt feature flags');
  await win.locator('#pl-motion').fill('Put risky changes behind feature flags so they can be turned off without a deploy.');
  await win.locator('#pl-mix').check();
  await win.locator('button', { hasText: 'Run planning review' }).click();
  await win.locator('.pl-head h2', { hasText: 'Adopt feature flags' }).waitFor();
  await win.locator('.pl-head .wk-status', { hasText: /^resolved$/ }).waitFor({ timeout: 60000 });
  assert.deepStrictEqual(await win.locator('.pl-member .pl-tool').allTextContents(), ['Claude Code', 'Cursor', 'Claude Code', 'Cursor', 'Claude Code']);
  assert.ok(calls().some((c) => c.tool === 'cursor-agent'));
  assert.ok(fs.existsSync(file('docs/wiki/Decisions/0002-adopt-feature-flags.md')), 'the next decision number');
  // Sessions are listed, newest first, and can be opened again.
  assert.deepStrictEqual(await win.locator('.pl-session .pl-title').allTextContents(), ['Adopt feature flags', 'A slow one', 'Move sessions to Postgres']);
  await win.locator('.pl-session', { hasText: 'Move sessions to Postgres' }).click();
  await win.locator('.pl-head h2', { hasText: 'Move sessions to Postgres' }).waitFor();
  await win.locator('.pl-head .wk-status', { hasText: 'enacted' }).waitFor();

  step('research: an agent reads the project first, held to reading, and the members debate from what it found');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('#pl-research').waitFor();
  assert.ok(await win.locator('#pl-web').isHidden(), 'the web is a separate question');
  await win.locator('#pl-title').fill('How does the app sign in');
  await win.locator('#pl-motion').fill('Find out how the application signs people in, then decide whether to change it.');
  await win.locator('#pl-research').check();
  await win.locator('#pl-web').waitFor();
  await win.locator('#pl-web').check();
  await win.locator('button', { hasText: 'Run planning review' }).click();
  await win.locator('.pl-head h2', { hasText: 'How does the app sign in' }).waitFor();
  await win.locator('.pl-head .wk-status', { hasText: /^resolved$/ }).waitFor({ timeout: 60000 });
  const researched = calls().filter((c) => c.research && !c.answers);
  assert.strictEqual(researched.length, 1);
  assert.ok(researched[0].restricted && researched[0].deniesEnv && researched[0].web && !researched[0].writes, 'read-only, secrets denied, web because it was asked');
  assert.strictEqual(fs.realpathSync(researched[0].cwd), fs.realpathSync(root), 'it reads the project where it is');
  const order = calls().slice(calls().findIndex((c) => c.research && !c.answers));
  assert.ok(order[0].research && order.slice(1).filter((c) => !c.research).every((c) => c.facts || c.args.includes('-p')), 'the research came first');
  assert.ok(order.slice(1, 7).every((c) => c.facts), 'every member was given what it found');
  const slug = fs.readdirSync(file('docs/wiki/Parlament')).find((n) => /how-does-the-app-sign-in/.test(n));
  assert.match(read(`docs/wiki/Parlament/${slug}/research.md`), /Maintenix exposes a REST interface \(src\/auth\.js:1\)/);
  await win.locator('.pl-steps li', { hasText: 'Research' }).waitFor();
  await win.locator('.pl-panel h3', { hasText: 'Research' }).waitFor();
  await win.locator('.pl-panel', { hasText: 'The researcher has written up what it found' }).locator('button', { hasText: 'Read the research' }).waitFor();
  await win.locator('button', { hasText: 'Research again' }).click();
  await until(() => calls().filter((c) => c.research && !c.answers).length === 2, 'research again');
  await win.locator('.pl-panel', { hasText: 'The researcher has written up' }).waitFor();
  assert.ok(!(await win.locator('.pl-main').textContent()).includes('null'));

  step('a brainstorm: ideas in rounds, a board with a mind map, your steer, and a motion made from it');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('[aria-label="What to do"] .pl-seat', { hasText: 'Brainstorm' }).click();
  await win.locator('h2', { hasText: 'A new brainstorm' }).waitFor();
  assert.ok(await win.locator('label[for="pl-motion"]', { hasText: 'What are we thinking about?' }).isVisible());
  assert.ok(await win.locator('button', { hasText: 'Start brainstorming' }).isVisible() && await win.locator('button', { hasText: 'Save it' }).isVisible());
  await win.locator('#pl-title').fill('Where could session data live');
  await win.locator('#pl-motion').fill('We want to think about where session data could be kept, before deciding anything.');
  await win.locator('[aria-label="What to do"] .pl-seat', { hasText: 'Decide something' }).click();
  assert.strictEqual(await win.locator('#pl-title').inputValue(), 'Where could session data live', 'switching keeps what was typed');
  await win.locator('[aria-label="What to do"] .pl-seat', { hasText: 'Brainstorm' }).click();
  const callsBefore = calls().length;
  await win.locator('button', { hasText: 'Start brainstorming' }).click();
  await win.locator('.pl-head h2', { hasText: 'Where could session data live' }).waitFor();
  await win.locator('.pl-panel h3', { hasText: 'The board, after round 1' }).waitFor({ timeout: 60000 });
  assert.strictEqual(await win.locator('.pl-head .pl-tool', { hasText: 'brainstorm' }).count(), 1);
  assert.strictEqual(await win.locator('.pl-member .pl-vote').count(), 0, 'nobody votes in a brainstorm');
  assert.strictEqual(await win.locator('.pl-member .pl-state', { hasText: 'Reply' }).count(), 0);
  assert.strictEqual(await win.locator('.pl-member .pl-state.done', { hasText: 'Ideas done' }).count(), 5);
  assert.ok((await win.locator('.pl-member', { hasText: 'Product' }).locator('blockquote').textContent()).includes('Product first idea'));
  assert.match(await win.locator('.pl-panel', { hasText: 'The board, after round 1' }).textContent(), /Cache sessions in memory[\s\S]*What is the load\?/);
  await win.locator('.pl-steps li.done', { hasText: 'Round 1 of ideas' }).waitFor();
  assert.ok(win.locator('button', { hasText: 'Another round' }), 'another round is offered');
  const slugB = fs.readdirSync(file('docs/wiki/Parlament')).find((n) => /where-could-session-data-live/.test(n));
  const dirB = `docs/wiki/Parlament/${slugB}`;
  assert.match(read(`${dirB}/board.md`), /```mermaid\nmindmap/);
  assert.ok(fs.existsSync(file(`${dirB}/rounds/round-1/product.md`)) && fs.existsSync(file(`${dirB}/rounds/round-1/board.md`)));
  assert.ok(!fs.existsSync(file('docs/wiki/Decisions/0004-where-could-session-data-live.md')) && !fs.readdirSync(file('docs/wiki/Decisions')).some((n) => /where-could/.test(n)), 'a brainstorm decides nothing');
  const round1 = calls().slice(callsBefore);
  assert.strictEqual(round1.length, 6, 'five members and the Speaker');
  assert.ok(round1.every((c) => !c.vote), 'no vote is asked for');
  // Steer it, and run another round.
  await win.locator('#pl-say').fill('Go deeper on caching, and drop anything that needs a new service.');
  await win.locator('button', { hasText: 'Add to the record' }).click();
  await win.locator('.pl-statements li', { hasText: 'Go deeper on caching' }).waitFor();
  await win.locator('button', { hasText: 'Another round' }).click();
  await win.locator('.pl-panel h3', { hasText: 'The board, after round 2' }).waitFor({ timeout: 60000 });
  const round2 = calls().slice(callsBefore + 6);
  assert.strictEqual(round2.length, 6);
  assert.ok(round2.every((c) => c.said && c.round2), 'the second round heard what the person said and built on the board');
  assert.ok((await win.locator('.pl-member', { hasText: 'Product' }).locator('blockquote').textContent()).includes('second-round idea'));
  assert.ok(fs.existsSync(file(`${dirB}/rounds/round-1/architect.md`)) && fs.existsSync(file(`${dirB}/rounds/round-2/architect.md`)), 'the first round is kept');
  assert.ok(!(await win.locator('.pl-main').textContent()).includes('null'));
  await shot(page, 'parlament-brainstorm');
  // From ideas to a decision.
  await win.locator('button', { hasText: 'Make a motion from this' }).click();
  await win.locator('h2', { hasText: 'New planning brief' }).waitFor();
  assert.strictEqual(await win.locator('#pl-title').inputValue(), 'Decide: Where could session data live');
  assert.match(await win.locator('#pl-motion').inputValue(), /The shortlist was:[\s\S]*Cache sessions in memory[\s\S]*Decide: move sessions to Postgres/);
  assert.ok((await win.locator('#pl-files').inputValue()).endsWith(`${slugB}/board.md`), 'the board is attached');
  assert.strictEqual(await win.locator('[aria-label="What to do"] .pl-seat[aria-pressed=true]').textContent(), 'Decide something');
  await win.locator('button', { hasText: 'Save brief' }).click();
  await win.locator('.pl-head h2', { hasText: 'Decide: Where could session data live' }).waitFor();
  await win.locator('button', { hasText: /^Run review$/ }).waitFor();
  assert.strictEqual(await win.locator('.pl-head .pl-tool', { hasText: 'brainstorm' }).count(), 0);
  assert.match(read(`docs/wiki/Parlament/${fs.readdirSync(file('docs/wiki/Parlament')).find((n) => /decide-where-could/.test(n))}/motion.md`), /board\.md/);

  step('an inquiry: the Researcher answers the members\' questions between the speeches and the replies, and every member hears the answers');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('#pl-inquiry').waitFor();
  assert.ok(await win.locator('#pl-iweb').isHidden(), 'the web is a separate question');
  assert.ok(!(await win.locator('#pl-inquiry').isChecked()), 'it is off unless asked for');
  await win.locator('#pl-title').fill('Should we freeze the schema');
  await win.locator('#pl-motion').fill('Decide whether the database schema should be frozen before the release.');
  await win.locator('#pl-inquiry').check();
  await win.locator('#pl-iweb').waitFor();
  assert.deepStrictEqual(await problems(), [], 'no serious accessibility problems in the form with the inquiry');
  const beforeInquiry = calls().length;
  await win.locator('button', { hasText: 'Run planning review' }).click();
  await win.locator('.pl-head h2', { hasText: 'Should we freeze the schema' }).waitFor();
  await win.locator('.pl-head .wk-status', { hasText: /^resolved$/ }).waitFor({ timeout: 90000 });
  const sitting = calls().slice(beforeInquiry);
  const at = sitting.findIndex((c) => c.answers);
  assert.ok(at > 0, 'the Researcher was asked, after someone had spoken');
  assert.strictEqual(sitting.filter((c) => c.answers).length, 1, 'once, for everybody');
  assert.ok(sitting.slice(0, at).every((c) => !c.vote && !c.told && !c.research), 'the speeches came first, and none of them had the answers');
  const replies = sitting.slice(at + 1).filter((c) => c.vote);
  assert.ok(replies.length === at && replies.every((c) => c.told), 'every member replied knowing what it found');
  assert.deepStrictEqual([sitting[at].research, sitting[at].restricted, sitting[at].deniesEnv, sitting[at].writes, sitting[at].web, sitting[at].questions], [true, true, true, false, false, at], 'read-only, secrets denied, no web unless asked, every question in one run');
  const slugC = fs.readdirSync(file('docs/wiki/Parlament')).find((n) => /should-we-freeze-the-schema/.test(n));
  const dirC = `docs/wiki/Parlament/${slugC}`;
  assert.match(read(`${dirC}/inquiry.md`), /type: parlament-inquiry[\s\S]*### Product\n\n\*\*Asked:\*\* When\?\n\n\*\*Found:\*\* The freeze is in the first quarter/);
  const hansardC = read(`${dirC}/hansard.md`);
  assert.ok(hansardC.indexOf(': speech') < hansardC.indexOf('## Questions put to the Researcher') && hansardC.indexOf('## Questions put to the Researcher') < hansardC.indexOf(': reply and vote'), 'in the order things were said');
  assert.match(read(`${dirC}/minutes.md`), /## The inquiry\n\nThe Researcher answered \d+ of the members' questions before they replied/);
  assert.match(read(`${dirC}/index.md`), /inquiry: true/);
  assert.ok(!/inquiryWeb: true/.test(read(`${dirC}/index.md`)));
  await win.locator('.pl-steps li.done', { hasText: 'Inquiry' }).waitFor();
  await win.locator('button', { hasText: 'The inquiry' }).first().waitFor();
  const qsC = win.locator('.pl-panel', { hasText: 'Questions for you' });
  await qsC.waitFor();
  assert.match(await qsC.locator('h3').textContent(), /\(2 open\)/, 'what it could not settle is still open');
  assert.strictEqual(await qsC.locator('.pl-note').count(), 2);
  assert.strictEqual(await qsC.locator('.pl-answer.ai').count(), at - 2);
  assert.ok(await win.locator('#pl-floor-inquiry').isChecked(), 'it stays on for this session');
  assert.deepStrictEqual(await problems(), [], 'no serious accessibility problems in the floor after an inquiry');
  await bring(qsC);
  await shot(page, 'parlament-inquiry');
  // Switched off for the next sitting from the floor: nobody is asked.
  await win.locator('#pl-floor-inquiry').uncheck();
  const beforeAgain = calls().length;
  await win.locator('button', { hasText: /^\s*Repeat review\s*$/ }).click();
  await page.click('dialog.confirm .yes');
  await until(() => calls().length === beforeAgain + sitting.length - 1 && /status: resolved/.test(read(`${dirC}/index.md`)), 'the second sitting is done');
  assert.ok(calls().slice(beforeAgain).every((c) => !c.answers), 'the Researcher was not asked this time');
  assert.match(read(`${dirC}/index.md`), /inquiry: false/);
  assert.ok(!/## The inquiry/.test(read(`${dirC}/minutes.md`)));

  step('rejecting is a decision too');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await win.locator('.pl-session', { hasText: 'Adopt feature flags' }).click();
  await win.locator('.pl-head h2', { hasText: 'Adopt feature flags' }).waitFor();
  await win.locator('button', { hasText: 'Reject' }).click();
  await win.locator('button', { hasText: 'Confirm: reject' }).click();
  await until(() => /status: rejected/.test(read('docs/wiki/Decisions/0002-adopt-feature-flags.md')), 'rejected');
  await win.locator('.pl-head .wk-status', { hasText: 'closed' }).waitFor();

  step('axe: no serious accessibility problems in the form or the floor');
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  assert.deepStrictEqual(await problems(), []);
  await win.locator('.pl-list button', { hasText: 'New brief' }).click();
  await win.locator('#pl-title').waitFor();
  assert.deepStrictEqual(await problems(), []);
  step('commands and menu');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Parlament');
  await page.locator('dialog#palette li', { hasText: 'Put a motion to the members' }).waitFor();
  assert.ok((await page.locator('dialog#palette li').allTextContents()).some((t) => t.includes('Show Parlament')));
  await page.keyboard.press('Escape');
  await palette('Save all');
  await app.close().catch(() => {});

  step('policy: Parlament off removes it; AI off lets a motion be put but not convened');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'ai.provider': '' }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  await page.click('#show-parlament'); await page.click('.pl-navigation button:text-is("Planning")');
  await page.locator('.card.tool-parlament .pl-list button', { hasText: 'New brief' }).click();
  assert.match(await page.locator('.card.tool-parlament .pl-who').textContent(), /AI is turned off by your organisation/);
  await page.locator('.card.tool-parlament #pl-title').fill('No AI today');
  await page.locator('.card.tool-parlament #pl-motion').fill('A motion that is written but cannot be convened.');
  await page.locator('.card.tool-parlament button', { hasText: 'Save brief' }).click();
  await page.locator('.card.tool-parlament .pl-head h2', { hasText: 'No AI today' }).waitFor();
  const before = calls().length;
  await page.locator('.card.tool-parlament button', { hasText: /^Run review$/ }).click();
  await page.locator('.card.tool-parlament .pl-problem', { hasText: 'AI is turned off' }).waitFor();
  assert.strictEqual(calls().length, before, 'nothing was sent');
  await app.close().catch(() => {});
  fs.writeFileSync(policy, JSON.stringify({ 'parlament.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  assert.strictEqual(await page.locator('#show-parlament').isHidden(), true);
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Parlament: Put a motion');
  await page.keyboard.press('Enter');
  await page.locator('#status', { hasText: 'Parlament is turned off' }).waitFor();
  assert.strictEqual(await page.locator('.card.tool-parlament').count(), 0);
  await page.click('#open-settings');
  const locked = page.locator('#settings input[name="parlament.enabled"]');
  await locked.waitFor();
  assert.ok(await locked.isDisabled() && !(await locked.isChecked()));
  await page.keyboard.press('Escape');

  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('parlament passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
