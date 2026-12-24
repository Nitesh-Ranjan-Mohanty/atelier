'use strict';
// Mermaid diagrams: the preview beside .mmd files, diagrams in Markdown, starting a new one from a template,
// zoom and export, errors with their line, an outline turned into a diagram, hostile diagrams, and policy.
// Run as: timeout -k 5 240 node e2e/diagrams.js > log 2>&1
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launchApp = require('./launch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-diagrams-'));
const root = path.join(tmp, 'project');
const step = (text) => console.log('-', text);
const shot = (page, name) => page.screenshot({ path: path.join(__dirname, '..', 'dist', `${name}.png`) });
const file = (name) => path.join(root, name);
const until = async (test, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await new Promise((ok) => setTimeout(ok, 100)); }
  throw new Error(`Timed out: ${what}`);
};

const FLOW = 'flowchart LR\n  A[Start] --> B{Ready?}\n  B -- yes --> C[Go]\n  B -- no --> D[Wait]\n';
const HOSTILE = [
  '%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}}}%%',
  'flowchart LR',
  '  A["<img src=x onerror=window.__hacked=1> bold <b>text</b>"] --> B["<script>window.__hacked=2</script>"]',
  '  C["<a href=\'javascript:window.__hacked=3\'>link</a>"] --> B',
  '  click A href "javascript:window.__hacked=4" "tip"',
  '  click B call alert("hacked")',
  '  click C href "https://tracker.example/pixel" _blank',
  '',
].join('\n');

// Styles that try to leave the drawing: through the directive, through front matter and through a class definition.
const BREAKOUT = '} body { display: none !important } #workbench { display: none !important } .x {';
const CSS_INIT = `%%{init: {"themeCSS": ${JSON.stringify(BREAKOUT)}, "fontFamily": "x;} body{display:none !important} .y{", "themeVariables": {"primaryColor": "red;} body{display:none !important} .z{"}}}%%
flowchart LR
  A[Alpha] --> B[Beta]
  classDef boom fill:#f00,color:#fff
  class A boom
`;
const CSS_FRONT = `---
config:
  themeCSS: ${JSON.stringify(BREAKOUT)}
---
flowchart LR
  A[Gamma] --> B[Delta]
`;

(async () => {
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(file('flow.mmd'), FLOW);
  fs.writeFileSync(file('hostile.mmd'), HOSTILE);
  fs.writeFileSync(file('css-init.mmd'), CSS_INIT);
  fs.writeFileSync(file('css-front.mmd'), CSS_FRONT);
  fs.writeFileSync(file('ideas.mmd'), 'Launch plan\n  Marketing\n    Blog post\n    Video (short)\n  Product\n    Fix the install: first\n');
  fs.writeFileSync(file('steps.mmd'), 'Sign up -> Verify email -> Log in\nVerify email -no code-> Resend\n');
  fs.writeFileSync(file('plain.txt'), 'nothing to see\n');
  fs.writeFileSync(file('README.md'), `# Notes

A good one:

\`\`\`mermaid
pie showData
  title Pets
  "Dogs" : 4
  "Cats" : 6
\`\`\`

A broken one:

\`\`\`mermaid
flowchart LR
  A --> B
  B -->> C
\`\`\`

A hostile one:

\`\`\`mermaid
${HOSTILE}\`\`\`

Not a diagram:

\`\`\`js
const a = 1;
\`\`\`
`);
  fs.writeFileSync(file('brainstorm.md'), '# Brainstorm\n\nPlan\n  One\n  Two\n');

  const requests = [];
  const launch = async (env = {}) => {
    const app = await launchApp({ args: [root, `--user-data-dir=${tmp}/data`], env: { XDG_DATA_HOME: `${tmp}/xdg`, ...env } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    page.on('pageerror', (e) => { console.error('page error:', e); process.exitCode = 1; });
    page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()) && (process.exitCode = 1));
    page.on('request', (r) => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
    await page.waitForSelector('#files li');
    return { app, page };
  };
  let { app, page } = await launch();
  const card = (name) => page.locator('.card.code', { has: page.locator(`.title[title="${name}"]`) });
  const palette = async (text) => {
    await page.keyboard.press('Control+Shift+P');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const transform = (c) => c.locator('.dg-canvas').evaluate((n) => new DOMMatrix(getComputedStyle(n).transform));
  const zoomText = (c) => c.locator('.dg-zoom').textContent();

  step('the library is not loaded until a diagram is drawn; the folder is not trusted and that does not matter');
  assert.strictEqual(await page.evaluate(() => typeof window.AtelierMermaid), 'undefined');
  assert.strictEqual(await page.locator('script[src*="mermaid"]').count(), 0);
  await page.waitForSelector('#trust:not([hidden])');

  step('a .mmd file opens with its diagram beside it');
  await page.click('#files li[data-path="flow.mmd"]');
  const flow = card('flow.mmd');
  await flow.locator('.dg-stage svg').waitFor();
  assert.ok(await flow.locator('.cm-editor').isVisible() && await flow.locator('.dg-preview').isVisible());
  assert.strictEqual(await page.evaluate(() => typeof window.AtelierMermaid?.default?.render), 'function');
  const text = await flow.locator('.dg-stage svg').textContent();
  for (const word of ['Start', 'Ready?', 'Go', 'Wait', 'yes']) assert.ok(text.includes(word), `${word} is drawn`);
  assert.strictEqual(await flow.locator('.dg-stage svg foreignObject').count(), 0, 'plain SVG text, no HTML');
  assert.strictEqual(await flow.locator('.dg-stage svg').getAttribute('role'), 'img');
  assert.match(await flow.locator('.dg-stage svg').getAttribute('aria-label'), /Flowchart diagram/);
  await flow.locator('.cm-line', { hasText: 'flowchart LR' }).waitFor();
  assert.ok(await flow.locator('.cm-content .tok-keyword, .cm-content [class*="ͼ"]').count() > 0, 'the text is coloured');
  await shot(page, 'diagram-flow');

  step('it follows typing, and the view can be changed');
  await flow.locator('.cm-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('  D --> E[Added live]\n');
  await flow.locator('.dg-stage svg text', { hasText: 'Added live' }).waitFor();
  // Ctrl+/ comments with %%, and the drawing follows.
  await flow.locator('.cm-line', { hasText: 'B -- no' }).click();
  await page.keyboard.press('Control+/');
  await flow.locator('.cm-line', { hasText: '%% B -- no' }).waitFor();
  await until(async () => (await flow.locator('.dg-stage svg text', { hasText: 'Wait' }).count()) === 0, 'a commented line is no longer drawn');
  await page.keyboard.press('Control+/');
  await flow.locator('.dg-stage svg text', { hasText: 'Wait' }).waitFor();
  const mode = flow.locator('.md-mode');
  await mode.click();
  assert.ok(await flow.locator('.dg-preview').isVisible() && !(await flow.locator('.cm-editor').isVisible()), 'diagram only');
  assert.match(await mode.getAttribute('aria-label'), /Diagram only/);
  await mode.click();
  assert.ok(!(await flow.locator('.dg-preview').isVisible()) && await flow.locator('.cm-editor').isVisible(), 'editor only');
  await palette('Diagram: Change between');
  assert.ok(await flow.locator('.dg-preview').isVisible() && await flow.locator('.cm-editor').isVisible(), 'back to both');

  step('zoom, pan and fit');
  const stage = flow.locator('.dg-stage');
  assert.match(await zoomText(flow), /^\d+%$/);
  await flow.locator('button[aria-label="Fit to window"]').click();
  const fitted = parseInt(await zoomText(flow), 10);
  await flow.locator('button[aria-label="Zoom in"]').click();
  const bigger = parseInt(await zoomText(flow), 10);
  assert.ok(bigger > fitted, `zoom in: ${fitted}% -> ${bigger}%`);
  await flow.locator('button[aria-label="Zoom out"]').click();
  await flow.locator('button[aria-label="Zoom out"]').click();
  assert.ok(parseInt(await zoomText(flow), 10) < fitted, 'zoom out');
  await flow.getByRole('button', { name: /actual size/i }).click();
  assert.strictEqual(await zoomText(flow), '100%');
  const box = await stage.boundingBox();
  const before = await transform(flow);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 70, box.y + box.height / 2 + 40, { steps: 4 });
  await page.mouse.up();
  const after = await transform(flow);
  assert.ok(Math.abs(after.e - before.e - 70) < 2 && Math.abs(after.f - before.f - 40) < 2, 'dragging moves the diagram');
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.wheel(0, -400);
  await until(async () => parseInt(await zoomText(flow), 10) > 100, 'the wheel zooms');
  await stage.focus();
  await page.keyboard.press('0');
  assert.ok(parseInt(await zoomText(flow), 10) <= 150, '0 fits the diagram to the window');
  await page.keyboard.press('+');
  await page.keyboard.press('ArrowLeft');
  await stage.dblclick();
  assert.ok((await transform(flow)).a > 0, 'double-click fits again');

  step('a text that does not parse says which line, keeps the last drawing, and goes to the line');
  await flow.locator('.cm-line').first().click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('  X -->> Y\n');
  const error = flow.locator('.dg-message.error');
  await error.waitFor();
  assert.match(await error.textContent(), /Line 6, column \d+: .*Expected a node id/);
  assert.ok(await stage.evaluate((n) => n.classList.contains('stale')), 'the last drawing stays, dimmed');
  assert.ok(await flow.locator('.dg-stage svg').count() === 1);
  await flow.locator('.cm-lintRange-error').first().waitFor();
  await page.keyboard.press('Control+Home');
  await flow.locator('button.dg-action', { hasText: 'Go to line 6' }).click();
  await page.keyboard.type('!');
  assert.ok((await flow.locator('.cm-line', { hasText: 'X -->> Y' }).textContent()).startsWith('!') || (await flow.locator('.cm-line', { hasText: '!' }).count()) > 0, 'the cursor went to line 6');
  await shot(page, 'diagram-error');
  await page.keyboard.press('Backspace');
  await flow.locator('.cm-line', { hasText: 'X -->> Y' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.press('Delete');
  await error.waitFor({ state: 'hidden' });
  assert.ok(!(await stage.evaluate((n) => n.classList.contains('stale'))), 'drawn again once it is right');
  assert.strictEqual(await flow.locator('.cm-lintRange-error').count(), 0, 'the underline goes');

  step('export as SVG and PNG, and copy as a Markdown block');
  await flow.locator('button[aria-label="Save as SVG next to this file"]').click();
  await until(() => fs.existsSync(file('flow.svg')), 'flow.svg is written');
  const svg = fs.readFileSync(file('flow.svg'), 'utf8');
  assert.ok(svg.startsWith('<?xml') && svg.includes('<svg') && svg.includes('Added live'), 'a standalone drawing');
  assert.ok(!/<script|foreignObject|onerror|javascript:/i.test(svg));
  assert.match(svg, /width="\d+"/);
  await flow.locator('button[aria-label="Save as PNG next to this file"]').click();
  await until(() => fs.existsSync(file('flow.png')), 'flow.png is written');
  const png = fs.readFileSync(file('flow.png'));
  assert.ok(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'a PNG');
  assert.ok(png.readUInt32BE(16) > 200 && png.readUInt32BE(20) > 100, `a picture of a useful size (${png.readUInt32BE(16)}x${png.readUInt32BE(20)})`);
  assert.ok(png.length > 4000, 'with something drawn in it');
  await page.locator('#status', { hasText: 'Saved flow.png' }).waitFor();
  await flow.locator('button[aria-label="Copy as a Markdown code block"]').click();
  await until(async () => (await page.evaluate(() => window.api.readClipboard())).startsWith('```mermaid\nflowchart LR'), 'the Markdown block is copied');
  const copied = await page.evaluate(() => window.api.readClipboard());
  assert.ok(copied.includes('Added live') && copied.trimEnd().endsWith('```'));

  step('the theme: a menu of the app\'s own, remembered in the settings');
  const themeBefore = await flow.locator('.dg-stage svg').evaluate((n) => n.outerHTML.length + n.getAttribute('class'));
  await flow.locator('button[aria-label="Theme"]').click();
  const items = await page.locator('#menu li').allTextContents();
  assert.ok(items.some((t) => /Forest/.test(t)) && items.some((t) => /Light/.test(t)) && items.some((t) => /Follow the colour theme/.test(t)), items.join('|'));
  assert.strictEqual(await page.locator('select').count(), 0, 'no native drop-down anywhere');
  await page.locator('#menu li', { hasText: 'Forest' }).click();
  const saved = path.join(tmp, 'data', 'settings.json');
  await until(() => fs.existsSync(saved) && /"diagrams.theme": "forest"/.test(fs.readFileSync(saved, 'utf8')), 'the theme is saved');
  await until(async () => (await flow.locator('.dg-stage svg').evaluate((n) => n.outerHTML.length + n.getAttribute('class'))) !== themeBefore, 'the diagram is drawn again');
  await flow.locator('button[aria-label="Theme"]').click();
  await page.locator('#menu li', { hasText: 'Follow the colour theme' }).click();

  step('a hostile diagram does nothing: no script, no link, no request, only text');
  await page.click('#files li[data-path="hostile.mmd"]');
  const hostile = card('hostile.mmd');
  await hostile.locator('.dg-stage svg').waitFor();
  await page.waitForTimeout(500);
  assert.strictEqual(await page.evaluate(() => window.__hacked ?? null), null);
  const found = await hostile.locator('.dg-canvas').evaluate((n) => ['script', 'foreignObject', 'a', 'a[href]', 'image', 'iframe', '[onerror]', '[onclick]', '[onload]', 'img', 'b'].filter((s) => n.shadowRoot.querySelector(s) || n.querySelector(s)));
  assert.deepStrictEqual(found, []);
  assert.ok(await hostile.locator('.dg-canvas').evaluate((n) => n.shadowRoot.mode === 'open' && n.shadowRoot.innerHTML.length > 500), 'the drawing is in a shadow root');
  assert.ok(!(await hostile.locator('.dg-canvas').evaluate((n) => n.shadowRoot.innerHTML)).includes('javascript:'));
  const shown = await hostile.locator('.dg-stage svg').textContent();
  assert.ok(shown.includes('onerror') || shown.includes('bold'), 'the markup shows as text');
  await hostile.locator('.dg-stage').click({ position: { x: 20, y: 20 } });
  assert.strictEqual(await page.evaluate(() => window.__hacked ?? null), null);
  assert.deepStrictEqual(requests, [], 'nothing was fetched');
  await hostile.locator('button[title="Close"]').click().catch(() => {});

  step('styles in a diagram cannot reach the rest of the app: directive, front matter and class definitions');
  const intact = () => page.evaluate(() => {
    const shown = (e) => !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 100;
    return shown(document.body) && shown(document.getElementById('workbench')) && shown(document.getElementById('files'));
  });
  const stylesBefore = await page.evaluate(() => document.querySelectorAll('style').length);
  for (const name of ['css-init.mmd', 'css-front.mmd']) {
    await page.click(`#files li[data-path="${name}"]`);
    const c = card(name);
    await c.locator('.dg-stage svg text').first().waitFor();
    await page.waitForTimeout(600);
    assert.ok(await intact(), `${name}: the app is still all there`);
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('style').length), stylesBefore, `${name}: no style was left in the page`);
    const css = await c.locator('.dg-canvas').evaluate((n) => [...n.shadowRoot.querySelectorAll('style')].map((e) => e.textContent).join('\n'));
    assert.ok(!/body\s*\{\s*display/.test(css), `${name}: the breakout is not in the drawing's styles`);
    await c.locator('button[title="Close"]').click().catch(() => {});
  }
  assert.strictEqual(await page.locator('.card.code[class*="css"]').count(), 0);

  step('an outline in a .mmd file offers to become a diagram, and undo brings it back');
  await page.click('#files li[data-path="ideas.mmd"]');
  const ideas = card('ideas.mmd');
  await ideas.locator('.dg-message.info').waitFor();
  assert.match(await ideas.locator('.dg-message.info').textContent(), /not a diagram yet.*mind map/);
  assert.strictEqual(await ideas.locator('.dg-stage svg').count(), 0);
  await ideas.locator('button.dg-action', { hasText: 'Make a mind map' }).click();
  await ideas.locator('.dg-stage svg').waitFor();
  assert.ok((await ideas.locator('.dg-stage svg').textContent()).includes('Fix the install: first'), 'a colon in the text is kept');
  assert.ok((await ideas.locator('.dg-stage svg').textContent()).includes('Video (short)'), 'so are brackets');
  await ideas.locator('.cm-line', { hasText: 'mindmap' }).waitFor();
  await ideas.locator('.cm-line').first().click();
  await page.keyboard.press('Control+z');
  await ideas.locator('.cm-line', { hasText: 'Launch plan' }).waitFor();
  await ideas.locator('.dg-message.info').waitFor();

  step('arrows become a flowchart');
  await page.click('#files li[data-path="steps.mmd"]');
  const steps = card('steps.mmd');
  await steps.locator('button.dg-action', { hasText: 'Make a flowchart' }).click();
  await steps.locator('.dg-stage svg text', { hasText: 'Verify email' }).first().waitFor();
  assert.ok((await steps.locator('.dg-stage svg').textContent()).includes('no code'), 'a label on an arrow');
  await shot(page, 'diagram-outline');

  step('only Mermaid files get one');
  await page.click('#files li[data-path="plain.txt"]');
  await card('plain.txt').locator('.cm-editor').waitFor();
  assert.strictEqual(await card('plain.txt').locator('.dg-preview').count(), 0);

  step('the Diagrams view in the side bar lists the diagrams of the project, and starts one from a template');
  await page.click('#show-diagrams');
  const side = page.locator('#diagrams-view');
  await side.waitFor();
  assert.ok(await page.locator('#show-diagrams.active').count() === 1 && await page.locator('#explorer-view').isHidden());
  const sideNames = () => side.locator('ul[aria-label="Diagrams in this project"] .name').allTextContents();
  await until(async () => (await sideNames()).includes('steps.mmd'), 'the diagrams are listed');
  assert.deepStrictEqual((await sideNames()).filter((n) => ['flow.mmd', 'hostile.mmd', 'ideas.mmd', 'steps.mmd', 'css-init.mmd', 'css-front.mmd'].includes(n)).length, 6);
  assert.ok(!(await sideNames()).some((n) => /README|plain/.test(n)), 'only Mermaid files');
  assert.match(await side.locator('.dg-side-title .count').first().textContent(), /^\d+$/);
  await side.locator('ul[aria-label="Diagrams in this project"] button', { hasText: 'css-front.mmd' }).click();
  await card('css-front.mmd').locator('.dg-stage svg').waitFor();
  const templates = side.locator('ul[aria-label="Templates"] button');
  assert.strictEqual(await templates.count(), 13);
  await templates.filter({ hasText: 'Gantt chart' }).click();
  const newTool = page.locator('.card.tool-diagrams');
  await newTool.waitFor();
  assert.strictEqual(await newTool.locator('.dgn-kind[aria-pressed=true] strong').textContent(), 'Gantt chart');
  await newTool.locator('.dgn-preview svg').waitFor();
  await page.click('#diagrams-new');
  await newTool.locator('.dgn-kind[aria-pressed=true] strong', { hasText: 'Mind map' }).waitFor();
  await templates.filter({ hasText: 'From an outline' }).click();
  await newTool.locator('.dgn-kind[aria-pressed=true] strong', { hasText: 'From an outline' }).waitFor();
  await newTool.locator('button[title="Close"]').click();
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const sideProblems = await page.evaluate(async () => (await window.axe.run({ include: ['#diagrams-view'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`));
  assert.deepStrictEqual(sideProblems, []);
  await shot(page, 'diagram-side');
  await page.click('#show-explorer');
  await page.locator('#files li[data-path="docs"]').waitFor();

  step('diagrams in a Markdown file: drawn, errors with the line, hostile ones harmless');
  await page.click('#files li[data-path="README.md"]');
  const readme = card('README.md');
  const preview = readme.locator('.md-preview');
  await preview.locator('.dg-fence svg').first().waitFor();
  await preview.locator('.dg-fence.failed').waitFor();
  assert.strictEqual(await preview.locator('.dg-fence').count(), 3);
  assert.ok((await preview.locator('.dg-fence svg').first().textContent()).includes('Dogs'));
  assert.match(await preview.locator('.dg-fence-error').first().textContent(), /Line 3 of this diagram: .*Expected a node id/);
  assert.ok((await preview.locator('.dg-fence.failed pre code').first().textContent()).includes('B -->> C'), 'the text stays so it can be fixed');
  assert.strictEqual(await preview.locator('pre code.language-js').count(), 1, 'other code blocks are left alone');
  await page.waitForTimeout(500);
  assert.strictEqual(await page.evaluate(() => window.__hacked ?? null), null);
  const inMarkdown = await preview.evaluate((p) => ['script', 'foreignObject', 'a[href]', '[onerror]', '[onclick]', 'img[src*="tracker"]']
    .filter((s) => p.querySelector(`.dg-fence ${s}`) || [...p.querySelectorAll('.dg-fence-body')].some((h) => h.shadowRoot?.querySelector(s))));
  assert.deepStrictEqual(inMarkdown, []);
  assert.deepStrictEqual(requests, []);
  await shot(page, 'diagram-markdown');

  step('an outline in a Markdown file becomes a ```mermaid block');
  await page.click('#files li[data-path="brainstorm.md"]');
  const brainstorm = card('brainstorm.md');
  await brainstorm.locator('.cm-line', { hasText: /^Plan$/ }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+Control+End');
  await palette('Diagram: Turn the selected outline');
  await brainstorm.locator('.cm-line', { hasText: '```mermaid' }).first().waitFor();
  await brainstorm.locator('.md-preview .dg-fence svg text', { hasText: 'Plan' }).first().waitFor();
  await page.keyboard.press('Control+s');
  await until(() => fs.readFileSync(file('brainstorm.md'), 'utf8').includes('```mermaid\nmindmap\n  root(("Plan"))\n    One\n    Two\n```'), 'the block is saved');
  await palette('Diagram: Turn the selected outline'); // nothing is selected now
  await page.locator('#status', { hasText: 'Select an outline first' }).waitFor();

  step('the New diagram window: every kind has a real starting point, drawn');
  await palette('Diagram: New diagram from a template');
  const tool = page.locator('.card.tool-diagrams');
  await tool.waitFor();
  const kinds = tool.locator('.dgn-kind');
  const count = await kinds.count();
  assert.ok(count >= 12, `${count} kinds`);
  const names = await kinds.locator('strong').allTextContents();
  for (const wanted of ['Mind map', 'Flowchart', 'Sequence diagram', 'Class diagram', 'State diagram', 'Entity relationship', 'Timeline', 'User journey', 'Gantt chart', 'Git graph', 'Pie chart', 'From an outline']) assert.ok(names.includes(wanted), wanted);
  assert.strictEqual(names[0], 'Mind map', 'the brainstorming one first');
  assert.strictEqual(await kinds.first().getAttribute('aria-pressed'), 'true');
  for (let i = 0; i < count - 1; i++) {
    await kinds.nth(i).click();
    await tool.locator('.dgn-preview svg').waitFor();
    await tool.locator('.dgn-preview svg').evaluate((n, wanted) => { if (!n.getAttribute('aria-label').startsWith(wanted)) throw new Error(`${n.getAttribute('aria-label')} is not ${wanted}`); }, names[i]);
    assert.strictEqual(await tool.locator('.dgn-note.error').count(), 0, `${names[i]} draws`);
    assert.ok((await tool.locator('.dgn-preview svg text').count()) >= 3, `${names[i]} has words in it`);
  }
  assert.strictEqual(await page.locator('select').count(), 0, 'no native drop-down');
  await kinds.nth(0).click();
  await tool.locator('.dgn-preview svg text', { hasText: 'Risks' }).waitFor(); // long labels wrap into several lines, so look for a short one
  assert.strictEqual(await tool.locator('#dgn-file').inputValue(), 'docs/diagrams/mind-map.mmd');
  await shot(page, 'diagram-new');

  step('axe: no serious accessibility problems in the preview, the fences and the new diagram window');
  await page.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const problems = async (selectors) => page.evaluate(async (include) => (await window.axe.run({ include, exclude: ['.cm-editor'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(', ')}`), selectors);
  assert.deepStrictEqual(await problems([['.card.tool-diagrams']]), []);
  assert.deepStrictEqual(await problems([['.card.diagram .dg-preview']]), []);
  assert.deepStrictEqual(await problems([['.md-preview']]), []);

  step('creating one: a file in docs/diagrams, opened, with the template');
  await tool.locator('#dgn-file').fill('');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  await tool.locator('.dgn-problem', { hasText: 'Give the file a name' }).waitFor();
  await tool.locator('#dgn-file').fill('../escape.mmd');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  await tool.locator('.dgn-problem', { hasText: /project/ }).or(tool.locator('.dgn-problem', { hasText: /usable path/ })).waitFor();
  await tool.locator('#dgn-file').fill('docs/diagrams/mind-map.mmd');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  const made = card('docs/diagrams/mind-map.mmd');
  await made.locator('.dg-stage svg').waitFor();
  assert.ok(fs.readFileSync(file('docs/diagrams/mind-map.mmd'), 'utf8').startsWith('mindmap\n  root((What are we trying to do?))'));
  assert.strictEqual(await page.locator('.card.tool-diagrams').count(), 0, 'the window closed');
  assert.ok(!fs.existsSync(path.join(tmp, 'escape.mmd')) && !fs.existsSync(file('escape.mmd')));
  assert.ok((await made.locator('.dg-stage svg').textContent()).includes('Risks'));

  step('a second one gets a free name; a name in use is refused; the explorer button and folder menu open it too');
  await page.click('#new-diagram');
  await tool.waitFor();
  await until(async () => (await tool.locator('#dgn-file').inputValue()) === 'docs/diagrams/mind-map-2.mmd', 'the first free name is offered');
  await tool.locator('#dgn-file').fill('docs/diagrams/mind-map.mmd');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  await tool.locator('.dgn-problem', { hasText: 'already exists' }).waitFor();
  assert.strictEqual(fs.readFileSync(file('docs/diagrams/mind-map.mmd'), 'utf8').split('\n')[1], '  root((What are we trying to do?))', 'nothing was overwritten');
  await tool.locator('button[title="Close"]').click();
  await page.locator('#files li[data-path="docs"]').click({ button: 'right' });
  await page.locator('#menu li', { hasText: 'New diagram…' }).click();
  await until(async () => (await tool.locator('#dgn-file').inputValue()) === 'docs/mind-map.mmd', 'the folder is the one that was right-clicked');
  await tool.locator('.dgn-kind', { hasText: 'Pie chart' }).click();
  await tool.locator('.dgn-preview svg').waitFor();
  assert.strictEqual(await tool.locator('#dgn-file').inputValue(), 'docs/share.mmd');
  await tool.locator('#dgn-file').fill('pies');
  await tool.locator('#dgn-file').press('Enter');
  await card('docs/pies.mmd').locator('.dg-stage svg').waitFor(); // a bare name goes in the folder that was chosen
  assert.ok(fs.readFileSync(file('docs/pies.mmd'), 'utf8').startsWith('pie showData'));

  step('from an outline: typed, drawn as you go, saved as a mind map');
  await palette('Diagram: New mind map');
  await tool.waitFor();
  await tool.locator('.dgn-kind', { hasText: 'From an outline' }).click();
  await tool.locator('textarea').fill('Trip\n  Before\n    Book trains\n  During\n    Walk (a lot)\n');
  await tool.locator('.dgn-preview svg text', { hasText: 'Walk (a lot)' }).waitFor();
  await tool.locator('textarea').fill('Sign up -> Verify -> Log in\n');
  await tool.locator('.dgn-preview svg text', { hasText: 'Log in' }).waitFor();
  await tool.locator('textarea').fill('Trip\n  Before\n    Book trains\n');
  await tool.locator('.dgn-preview svg text', { hasText: 'Book trains' }).waitFor();
  await tool.locator('#dgn-file').fill('trip');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  await card('docs/diagrams/trip.mmd').locator('.dg-stage svg').waitFor();
  assert.strictEqual(fs.readFileSync(file('docs/diagrams/trip.mmd'), 'utf8'), 'mindmap\n  root(("Trip"))\n    Before\n      Book trains\n');

  step('settings: a folder for new diagrams, and the dialog lists them');
  await page.click('#open-settings');
  await page.locator('#settings input[name="diagrams.folder"]').waitFor();
  assert.ok(await page.locator('#settings input[name="diagrams.enabled"]').isChecked());
  await page.locator('#settings input[type="search"]').fill('diagrams');
  assert.ok(await page.locator('#settings h3', { hasText: 'Diagrams' }).isVisible());
  await page.locator('#settings input[name="diagrams.folder"]').fill('notes/maps');
  await page.locator('#settings button.primary').click();
  await page.click('#new-diagram');
  await tool.waitFor();
  assert.strictEqual(await tool.locator('#dgn-file').inputValue(), 'notes/maps/mind-map.mmd');
  await tool.locator('#dgn-file').fill('hello');
  await tool.locator('button', { hasText: 'Create and open' }).click();
  await card('notes/maps/hello.mmd').locator('.dg-stage svg').waitFor();

  step('the side bar list follows the files made since, and the command opens it');
  await palette('Show diagrams');
  await side.waitFor();
  await until(async () => { const found = await sideNames(); return ['hello.mmd', 'trip.mmd', 'mind-map.mmd'].every((n) => found.includes(n)); }, 'the new files are listed');
  const where = await side.locator('ul[aria-label="Diagrams in this project"] button', { hasText: 'hello.mmd' }).locator('small').textContent();
  assert.strictEqual(where, 'notes/maps', 'with the folder beside the name');
  await page.click('#show-explorer');
  await page.locator('#files li[data-path="docs"]').waitFor();

  step('light colour theme: diagrams follow it');
  await palette('Colour theme: dark');
  await page.locator('dialog.ask li', { hasText: 'Light' }).click();
  await page.waitForFunction(() => document.body.classList.contains('light'));
  await until(async () => (await card('notes/maps/hello.mmd').locator('.dg-stage').evaluate((n) => getComputedStyle(n).backgroundColor)) !== 'rgb(31, 31, 31)', 'the stage is light');
  await card('notes/maps/hello.mmd').locator('.dg-stage svg').waitFor();
  await shot(page, 'diagram-light');
  await palette('Colour theme: dark');
  await page.locator('dialog.ask li', { hasText: 'Dark' }).click();

  step('the commands are in the palette and the menu');
  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('Diagram:');
  await page.locator('dialog#palette li', { hasText: 'Change between editor, split and diagram' }).waitFor();
  const listed = await page.locator('dialog#palette li').allTextContents();
  for (const wanted of ['New diagram from a template', 'New mind map', 'Turn the selected outline', 'Change between editor, split and diagram', 'Show diagrams']) assert.ok(listed.some((t) => t.includes(wanted)), wanted);
  await page.keyboard.press('Escape');
  await page.locator('#menubar button', { hasText: 'File' }).click();
  assert.ok((await page.locator('#menu li').allTextContents()).some((t) => /New diagram/.test(t)));
  await page.keyboard.press('Escape');

  assert.deepStrictEqual(requests, [], 'no request left the computer');
  await palette('Save all');
  await page.waitForFunction(() => !document.querySelector('.card.dirty'));
  await app.close().catch(() => {});

  step('company policy can turn diagrams off: no preview, no templates, Markdown shows the text');
  const policy = path.join(tmp, 'policy.json');
  fs.writeFileSync(policy, JSON.stringify({ 'diagrams.enabled': false }));
  ({ app, page } = await launch({ ATELIER_POLICY: policy }));
  assert.strictEqual(await page.locator('#new-diagram').isHidden(), true);
  assert.strictEqual(await page.locator('#show-diagrams').isHidden(), true, 'no button in the side bar either');
  await page.click('#files li[data-path="flow.mmd"]');
  await card('flow.mmd').locator('.cm-editor').waitFor();
  assert.strictEqual(await card('flow.mmd').locator('.dg-preview').count(), 0);
  assert.strictEqual(await card('flow.mmd').locator('.md-mode').count(), 0);
  await page.click('#files li[data-path="README.md"]');
  await card('README.md').locator('.md-preview pre code.language-mermaid').first().waitFor();
  assert.strictEqual(await card('README.md').locator('.dg-fence').count(), 0);
  await palette('Diagram: New diagram from a template');
  await page.locator('#status', { hasText: 'Diagrams are turned off' }).waitFor();
  assert.strictEqual(await page.locator('.card.tool-diagrams').count(), 0);
  assert.strictEqual(await page.evaluate(() => typeof window.AtelierMermaid), 'undefined', 'the library never loaded');
  await page.click('#open-settings');
  const box2 = page.locator('#settings input[name="diagrams.enabled"]');
  await box2.waitFor();
  assert.ok(await box2.isDisabled() && !(await box2.isChecked()), 'locked by policy');
  await page.keyboard.press('Escape');

  await app.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('diagrams passed');
  process.exit(process.exitCode ?? 0);
})().catch((e) => { console.error(e); process.exit(1); });
