# Atelier

A code editor on an infinite canvas with a built-in browser. Electron, CodeMirror 6.
Icons: [Codicons](https://github.com/microsoft/vscode-codicons) (CC BY 4.0) and
[Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).

## Run

    npm install    # builds the terminal module; needs make, g++ and python3
    npm start -- /path/to/your/project

On WSL it opens as a normal window through WSLg. If Electron reports a missing binary, run
`node node_modules/electron/install.js`.

## Use

- Click a file in the explorer to place it (Ctrl+P finds by fuzzy name).
- Ctrl+Shift+F searches inside files (match case, whole word, regex, files to include). Click a
  result to fly to that line. It reads files as saved on disk.
- **Replace in files:** type what to replace with and every match shows what it would become (in a
  regular expression `$1`, `$<name>` and `$&` work; otherwise the text is used as typed). Replace one
  match, everything in a file, or all (Ctrl+Alt+Enter, after a question). Files with unsaved edits are
  left alone and named, a file that changed since the search is skipped, the whole replace is all or
  nothing, and the undo button puts back what was replaced unless a file was touched since. Open
  files update at once, and every replace is written to the audit log.
- Open editors (top of the explorer) lists every card; click to jump to it, middle-click to close.
- Explorer: git status, right-click for new, rename, trash and copy path; arrows, F2 and Del work from
  the keyboard. Delete only ever moves to the trash.
- Drag the background to pan; Ctrl + scroll over the background or an editor to zoom.
- Code cards: breadcrumbs, minimap, status line; Ctrl+F finds. Double-click the title bar to maximize.
- Ctrl+S saves (and formats first with `editor.formatOnSave`). Lines show imports between open files (JS/TS/CSS relative imports, Go packages).
- Ctrl+` opens the terminal; clicking an address in it opens a preview card. Ctrl+C copies selected
  text (and interrupts when nothing is selected), Ctrl+V pastes, and right-click has both. In a
  program that uses the mouse, hold Shift while selecting.
- A terminal can also float on the canvas (terminal button above it, or the float button on a panel
  tab), and move back without restarting its shell. Closing its card stops the shell.
- "+ Browser" adds a preview. Tick "on save" for servers without hot reload.
- The layout is remembered per folder.

## Live tests

Press the beaker (Ctrl+Shift+T), then **Start**. Tests run as you type, and the results appear in the
margin of each file: green for lines a passing test runs, red for lines a failing test file runs,
amber for lines only partly run, grey for lines no test runs. A failure is written at the end of the
line it happened on; end a line with `//?` to see its value (JavaScript and TypeScript). Only the
tests that use a changed file run again.

The explorer shows the share of lines tests run beside each file and folder, 0% for code no test loads
(Go and JavaScript/TypeScript; test files are not counted), and the panel shows the total.

Runs `node:test`, Vitest, Jest, pytest and Go tests, using the `node` and `go` on your PATH. Vitest needs
`@vitest/coverage-v8` or `-istanbul` installed to colour lines. Python tests run with the project's own
environment (`.venv`, `venv` or `env`) when it has one, otherwise `python3`; `pytest-cov` colours lines.

- Tests are your project's code, so they need a trusted folder and run only after you press Start.
  Turn on "Start live tests when a trusted folder opens" in settings (`tests.autoStart`) to skip that;
  an administrator can lock it off.
- They run in a private copy of the project, so unsaved edits are tried without saving, and files a
  test writes beside itself do not change yours. It is not a sandbox: a test can still reach the rest
  of the computer and the network, as it can from a terminal.
- Files ignored by git are not copied (`node_modules` is linked). Tests that need one, or files outside
  the opened folder, fail there. Imports between workspace packages use the saved files.
- Red is per test file, not per single test.
- Go test files that start with `//go:build unit` run with that tag.
- Administrators: `"tests.enabled": false`, `"tests.timeoutSeconds"`, `"tests.integrationTimeoutSeconds"`, `"tests.exclude"`, `"tests.retries"` and `"tests.readReports"`.

### The Tests tab

The Tests tab of the Quality window is where results are read, not just seen.

- **Numbers.** Pass rate, what is failing, flaky tests, total time and the slowest tests, with the trend over
  recent runs.
- **A list that scales.** Search by test or file, filter by result (failed, could not run, set aside, flaky,
  slower than before, skipped, passed), kind and runner, sort by what needs attention or by time, group
  by file. Each filter shows how many tests it leaves. The main process filters and pages the list, so a
  project with thousands of tests sends the window only what is on screen. Keys: arrows move, `o` opens
  the file, `r` runs it, `q` sets a failure aside, `x` ticks a row.
- **One result in full.** Choose a test for its whole message, where it failed (one click opens the line),
  what the run printed, its earlier results and how long it usually takes, what code its file ran, and
  the command to run it again. *Copy as ticket text* writes it up for an issue tracker.
- **Running.** Run one file, the files you tick, everything, or only the files that failed; stop a run
  that is going. Integration tests still wait for a yes.
- **Flaky tests.** A test is flaky when the same code both passed and failed it, which is told from the
  history kept for the folder (`<data>/quality/…-tests.json`, never in the project). Unsaved edits are
  not history. With `tests.retries` above 0, a file that fails is run again, and a test that then passes
  is reported as passed and flaky. A test that is much slower than it used to be is marked.
- **Set aside.** A failing test can be set aside with a reason (flaky, known defect, environment, to be
  removed), a comment and an end date of at most 90 days. It still runs and is reported, but does not fail
  the gate; when the date passes it counts again. Decisions are kept on this computer, or in
  `.atelier/test-quarantine.json` when `quality.sharedDecisions` is on, one line each so branches merge.
  A comment can be required (`quality.requireComment`). Setting aside and counting again are in the audit log.
- **Reports from other tools.** JUnit XML a pipeline or `mvn test`, `gotestsum` or `pytest --junitxml`
  left behind is found by common names (`junit*.xml`, `TEST-*.xml`, `surefire-reports/`, `test-results/`) or
  by `tests.reports`, and shown the same way under *Reports*, with when it was written and whether
  the code changed since. With nothing running, they are what the tab shows. `tests.readReports` turns it off.
- **Export.** *Export JUnit* saves the results as JUnit XML in your home folder, for pipelines and other
  tools. A failure that is set aside is written as skipped, so a pipeline does not stop for it.

### Integration tests and coverage reports

Nothing here is specific to one project or tool.

- **Recognised by convention.** A test is an integration test when it asks for a build tag such as
  `integration`, `e2e`, `functional`, `acceptance` or `system` (`tests.integrationTags`), or lives under
  `integration/`, `e2e/`, `functional/`, `acceptance/`, or is named `*.integration.*`, `*.e2e.*`,
  `*_integration_test.go`, `test_integration*.py` and the like (`tests.integrationPatterns`). Both lists
  can be replaced. In a Go package that mixes the two, each kind runs only its own tests.
- **Never automatic.** They are listed, but only run when you press the flask button in the tests panel
  (or **Run integration tests** in the Quality window) and confirm. The dialog names what they seem to use
  (containers, a database, a cluster, a cloud service), found by reading the test source. They run one
  group at a time, with `tests.integrationTimeoutSeconds` (900), and without your Kubernetes settings.
  Each run is written to the audit log. Edit code they covered and they are marked out of date; they do not start
  again. To run an integration tag live like unit tests, put it in `tests.goTags`.
- **Reports other tools wrote.** Quality also reads coverage files your own test run left behind: Go
  profiles, lcov, Istanbul `coverage-final.json`, Cobertura and JaCoCo (clover is found but not read). Where
  to look comes from `sonar.*.reportPaths` in `sonar-project.properties` when there is one, otherwise from
  `quality.coverageReports`, otherwise the usual names. A report's tier comes from its path
  (`coverage-functional.out` is integration). A file edited after its report was written is left out,
  because its line numbers may have moved. `quality.readCoverageReports` turns this off.
- The coverage figure, the gate and new-code coverage use everything together: a line counts when live
  unit tests, live integration tests or a report covered it. The Quality window shows each kind and every
  report with its age.

## Quality

The shield (Ctrl+Shift+Q) opens the Quality window on the canvas. It finds problems by reading your
code, as you type, and judges what you changed against a quality gate. It reads files and git only; it
never runs your code, so it starts by itself in a trusted folder (`quality.autoStart`). Unsaved edits
count.

**What it reads.** JavaScript, TypeScript and React, Go, Python, SQL, shell scripts, Dockerfiles,
Kubernetes and Helm manifests and CSS, with about 95 rules, and hard-coded secrets and addresses in any
config file. Tests are held to the same rules unless `quality.analyzeTests` is off. Generated files and
files git ignores are left out. Go and Python are read by small helpers that use those languages' own
parsers (they only parse); without `go` or `python3` those files are only checked for secrets.

**The window** has a tab for each question:

- **Overview**: the gate and what each condition needs; Security, Reliability and Maintainability
  with open issues, A to E ratings and the change since the last commit; coverage, duplication,
  hotspots and accepted issues with their trend; and the rules and files with the most issues.
  *New code* (what differs from where the branch left main, or from the last commit) and *Overall*
  switch every number.
- **Issues**: search, filter by type, severity, language and rule, sort, group by file or rule, select
  several and resolve them together. Each issue shows its code, who last changed the line, why it matters
  and how to fix it, and can be copied as text for a ticket. Up and down move between issues, `o`
  opens the file, `x` ticks one.
- **Hotspots**: security hotspots need a person to look. This tab tracks how many were reviewed.
- **Measures**: every file with its lines, issues, complexity, duplication and coverage; sortable.
- **Duplications**: copied blocks, found across files and ignoring spacing and comments.
- **Trends**: a point for each commit and day, as small charts you can read by pointer or keyboard, or
  as a table. A dashed line marks where the rules changed, so a jump is not mistaken for the code
  getting better or worse.
- **Rules & gate**: turn rules on and off, change how serious they are, set the gate, and choose how
  decisions are kept. *Save for the team* writes `.atelier/quality.json`.
- **Decisions**: what was resolved, why, by whom and when, with *Reopen*.

**Decisions.** An issue is resolved with a reason (false positive, reviewed as safe, accepted risk,
will not fix, test or example code) and a comment. Each one goes in the audit log. With
`quality.sharedDecisions` they are kept in `.atelier/quality-decisions.json`, one line each so branches
merge cleanly, and a pull brings colleagues' decisions in. A decision about code that has since changed
is marked, and can be cleared. To silence a single line, put `NOSONAR`, `atelier-ignore`, `# noqa`,
`//nolint` or `eslint-disable-line` on it, or on the comment line above it.

**The gate.** A change passes when: new bugs and vulnerabilities are within their limits (none, by
default), every new hotspot is reviewed, maintainability on new code is at least the chosen rating,
duplication is at most `quality.maxNewDuplication`, and coverage of new code is at least
`quality.minNewCoverage`. Coverage comes from live tests; when it cannot be measured the gate says so
and does not count it as met.

When there are test results, live or from a report, the gate also holds them to account: at most
`quality.maxFailingTests` failing (default none; a file that could not run counts; tests set aside do not;
-1 leaves the condition out), at most `quality.maxFlakyTests` flaky (off by default), and with
`quality.requireFreshIntegration` the integration tests that were run must still match the code. A project
with no test results is not judged on them. All three can be set in `.atelier/quality.json` as
`gate.maxFailingTests`, `gate.maxFlakyTests` and `gate.requireFreshIntegration`.

**Who decides what.** Strongest first: the administrator's policy file, then `.atelier/quality.json` in
the repository, then your own settings. The file holds the gate, rule severities and exclusions:

    { "gate": { "maxNewBugs": 0, "newMaintainability": "B", "minNewCoverage": 80 },
      "rules": { "disabled": ["nested-ternary"], "severity": { "console-log": "major" } },
      "exclude": ["vendor/**"], "newCodeBase": "origin/main",
      "decisions": { "shared": true, "requireComment": true, "allowAcceptedRisk": false } }

Anything unknown or invalid in it is ignored, and the window says so. With `allowAcceptedRisk` off, a
bug or vulnerability can only be resolved as a false positive. When the folder has a
`sonar-project.properties`, the scope (sources, tests, exclusions) follows it, so what your scanner skips
is skipped here too; turn `quality.useSonarProperties` off to analyze everything. Nothing is sent to a server.
SonarCloud's *automatic analysis* does not read that file; set its exclusions in the SonarCloud project
settings, or switch the project to scanner-based analysis.

**Reports.** *Report* in the window saves a summary page (to read, print or send), a CSV for
spreadsheets, or SARIF 2.1.0 for CI and code-scanning tools, in your home folder.

**In a pipeline.** The same analysis, rules and gate run without the window:

    node bin/atelier-quality.js [folder] [--format text|json|sarif|csv|html] [--out file]
                                [--base ref] [--lcov file] [--go-cover file] [--junit file] [--fail-on-warn]

It exits 1 when the gate fails, 0 when it passes and 2 when it could not run, so a pipeline can use
the status directly. `--lcov` and `--go-cover` supply coverage for the coverage condition. `--junit` takes
test results (a file inside the folder, or a pattern such as `"build/test-results/**/*.xml"`; repeat it for
several) and adds the test conditions to the gate; with `decisions.shared` on, tests set aside in
`.atelier/test-quarantine.json` do not count as failing.

**Limits.** It is a reader, not a data-flow engine: it cannot follow a value from a request to a query
across functions, and it has no type information, so injection findings are about how a query or command
is built. Rules are fixed, not scripted. HTML and Terraform are not analyzed yet. Trends start when you
start: history is kept on this computer, one file for each folder.

## Diagrams

Brainstorm and design flows as [Mermaid](https://mermaid.js.org) diagrams without leaving the app, and with no AI
involved: the text on the left, the drawing on the right, drawn as you type.

- **Files.** `.mmd` and `.mermaid` files open with the drawing beside the text, as Markdown files do. The button in the
  title bar (or *Diagram: Change between editor, split and diagram*) shows the diagram alone or the text alone. The text is
  coloured, and `Ctrl+/` comments a line with `%%`.
- **In Markdown.** A fenced ```` ```mermaid ```` block in the Markdown preview is drawn. If it does not parse, the preview
  says which line of the block is wrong and shows the text, so it can be fixed.
- **The Diagrams view.** The tree button in the activity bar on the left (or *Show diagrams* in the command palette and the View menu) lists
  every Mermaid file in the project with its folder, and the templates below it: one click opens a diagram, or the New diagram window
  with that kind chosen. The **+** starts a new one and the list follows the files you make (it also refreshes when you come back to the window).
- **New diagram.** File menu, the diagram button above the explorer, right-click a folder → *New diagram…*, the welcome page, or
  the command palette (*Diagram: New diagram from a template*, *Diagram: New mind map to brainstorm in*). A window lists the
  kinds, each drawn from the text it starts with, so you see what you get before you choose:
  **mind map** (first, for brainstorming: a question in the middle, branches for why, ideas, questions, risks and a first step),
  flowchart, sequence, class, state, entity relationship, timeline, user journey, Gantt, git graph, pie and quadrant chart (to
  rank ideas by effort and value). Every template is a working diagram, not a skeleton, and is checked by Mermaid's own parser in
  the tests. Pick a name (it starts as `docs/diagrams/mind-map.mmd`, or `mind-map-2.mmd` when that is taken) and the file is
  created and opened. A name in use is refused, nothing is overwritten, and the folder (`diagrams.folder`, or the one you
  right-clicked) is created if it is missing. It works in a folder you have not trusted: a diagram is only ever drawn.
- **From an outline.** Type an indented list (bullets, numbers and `#` headings are fine) and it becomes a mind map: the top line is
  the middle, or the middle is called "Ideas" when there are several top lines. Lines with arrows, `Sign up -> Verify email -> Log in`,
  become a flowchart; `A -yes-> B` puts a word on the arrow, and a name written twice is one box. Three ways in: *From an outline* in the
  New diagram window (drawn as you type), *Diagram: Turn the selected outline into a diagram* in any editor (in a Markdown file the
  result goes in a ```` ```mermaid ```` block), and in a `.mmd` file that holds an outline the preview offers *Make a mind map* or *Make a flowchart*.
  Ctrl+Z brings the outline back.
- **In the preview.** The wheel zooms where the pointer is, dragging moves the drawing, double-click or `0` fits it to the window, `+` and
  `-` zoom, the arrow keys move and `1` is actual size (buttons do the same). Until you move it, it stays fitted as the card is
  resized. **Save as SVG** and **Save as PNG** write `flow.svg` and `flow.png` beside `flow.mmd` (a standalone drawing on the background
  you see; the PNG is twice as large), replacing an earlier export of the same name; **Copy as Markdown** puts the diagram on the clipboard
  as a ```` ```mermaid ```` block. The **Theme** button opens a menu of the app's own (follow the colour theme, light, dark, forest, neutral) and
  remembers it. No native drop-down or save dialog is used.
- **When it does not parse.** The preview says `Line 6, column 10: Expected a node id, got ">"` with a button that goes to the line, the
  line is underlined in the editor, and the last drawing that worked stays, dimmed, so a slip in typing does not blank the page.
- **What it is built on, and what is safe.** Mermaid 13 (MIT), run at its `strict` security level: no scripts, no click handlers, no
  links, and text such as `<img onerror=…>` in a label is shown as text. Labels are drawn as SVG text, not HTML. What it returns
  is cleaned again, drawn inside a shadow root so the styles in a drawing cannot reach the rest of the app, and a diagram's own
  `%%{init}%%` or front matter cannot turn any of that off (`themeCSS`, `themeVariables`, `fontFamily` and `htmlLabels` are ignored there). Nothing in a
  diagram is run, opened or fetched, and the page's content policy would refuse a request anyway. A project cannot choose where
  diagrams go: `diagrams.folder` comes only from your settings or policy.
- **Size.** Mermaid is a development dependency bundled by `build.js` into `dist/mermaid.js` (2.6 MB, about 0.9 MB compressed) that the
  page loads the first time a diagram is drawn, so starting the app does not pay for it and a person who never opens a diagram never loads it.
  The app's own code for this is about 28 KB. The 38 packages it brings are all MIT, and `npm run notices` lists them.
- **Settings and policy.** `diagrams.enabled` (on), `diagrams.folder` (`docs/diagrams`) and `diagrams.theme` (`auto`). An administrator
  who sets `"diagrams.enabled": false` removes the preview, the drawing of Markdown blocks and the templates, and the library is
  never loaded. Creating and exporting a diagram file is an ordinary file operation, so it is not in the audit log.
- **Not included.** Editing by dragging boxes (the text is the source); links and click actions in a diagram (they are what `strict`
  turns off); icon packs for architecture diagrams; templates for the kinds beyond the twelve (Sankey, XY chart, C4, block, kanban,
  requirement and others still draw when you write them); a native Save As dialog (exports go beside the diagram).

## Wiki

A Confluence-style knowledge base inside Atelier, kept as **plain Markdown files in the project you open** (`docs/wiki/`, setting
`wiki.folder`). Being files, it goes through git like the code: pages are reviewed in pull requests, have history and blame, work offline, and read
fine on GitHub or GitLab (Mermaid blocks included).

- **The Wiki view** (the book button in the activity bar, or *Show the wiki*): the pages as a tree of folders, by title, with a status
  dot; a search that finds words in titles, labels, headings and text (best match first); the commonest labels to narrow by; a **+** on each folder.
  It works in a folder you have not trusted.
- **A page** opens with its text and a header in the preview: where it is, its status (click it to change it), labels, date and when it was last
  updated, a table of contents, and, at the foot, the pages that link to it. A page is a Markdown file with an optional front matter block:
  `title`, `type`, `status`, `labels`, `date` and anything else you add, which is kept when Atelier changes a status.
- **Links.** `[[Page title]]`, `[[Page#Heading|words to show]]`, a path such as `[[Runbooks/restore]]`, or an ordinary relative link to a `.md` file. They work in
  any Markdown file of the project, not only in the wiki. A link to a page that does not exist is marked, and clicking it makes the page.
- **Templates** (*Wiki: New page from a template*, the File menu, the **+** buttons): decision record, design document, runbook, meeting notes,
  retrospective, how-to guide and a blank page. Each starts from a real outline. Decisions are numbered (`Decisions/0007-use-postgres.md`) and
  meetings dated.
- **The decision log** (*Wiki: Decision log*): every decision page in a table, newest number first, with its status (proposed, accepted, rejected,
  superseded), date, the debate behind it and what it replaced or was replaced by. Change a status from the table, mark a decision as
  **replacing** an earlier one (both pages are updated: the old one becomes superseded and points forward), start a new decision, or copy the log as a Markdown table.
- **Safety.** The folder comes only from your settings or policy, never from the project's own settings file, and only files inside it
  are pages. Settings `wiki.enabled` and `wiki.folder`; an administrator can set `"wiki.enabled": false`.
- **Not included.** Live co-editing, per-page permissions, comment threads and hosted sharing: review happens through git, as for code.

## Agent Code Factory

Open the circuit board icon in the activity bar. **Board** shows the delivery pipeline. **Planning** compares proposals and keeps the existing planning archive. **Chat** shows shared messages and work updates. **Agents** manages the roster in `.atelier/agents.json`.

1. Create a goal on the board or turn an accepted planning decision into a goal. The Manager publishes a plan.
2. The Scrum Master creates tickets under that goal with priority, acceptance criteria and an assigned worker.
3. Workers start tickets, flag blockers or submit reports with revisions and test evidence. Scrum can unblock and reassign.
4. The Manager requests changes or accepts the report. Close the goal once all its tickets are done.

Agent actions use the roster identity and the current item version. The local operator can perform any board action, recorded as You. A CLI identity is a routing label on a shared machine. Each handoff and its notifications commit together. A report needs a separate acceptance action.

### Project membership

In **Agents**, expand a team member and choose **Remove from this project**. Use the dropdown beside **Team** to restore the same identity or add a missing built-in persona. Removal keeps the roster entry in the project's removed list. Assigned tickets, chat history and the CLI selection survive restoration. Queued auto-replies wait until restoration. Already running CLI sessions remain open.

### Personas and CLI sessions

Choose Codex, Claude Code or Cursor beside each persona. The next session uses that CLI and its role brief. Running sessions keep their current provider. Codex and Claude Code launch with the Atelier MCP server scoped to their identity. Cursor uses the local project CLI. These commands run from the project folder.

- `node /path/to/atelier/bin/atelier-persona.js engineer` starts the Engineer session.
- `node /path/to/atelier/bin/atelier-factory.js engineer board` reads the board. Use `--help` for ticket commands.
- `node /path/to/atelier/bin/atelier-mail.js chat engineer 0` reads the shared conversation. Use `update engineer "Tests passed"` for progress without waking the team or `send engineer manager "Ready for review"` for a direct handoff.
- MCP clients can launch `node /path/to/atelier/bin/atelier-mcp.js PROJECT_FOLDER AGENT_ID`. Use `list_agents`, `list_personas`, `read_chat`, `read_inbox`, `post_update`, `send_message`, `factory_board` and `factory_update`.

### Team startup and design handoff

Choose **Agents → Start all** to open the available Codex, Claude Code and Cursor personas in separate terminals. Review the count and provider usage before confirming. Existing sessions tracked by Atelier are skipped. The green indicator means a terminal is open. It cannot confirm provider authentication. Use **Run agent** on the assigned card for ticket-specific execution.

Use the paperclip on a card or in Chat, drop files on a card or the message field, or paste an image into a message. A card accepts PNG, JPEG, WebP, GIF and PDF attachments up to 8 MB each, five per upload. Click an image for a full preview, zoom or save a copy. Ticket attachments appear in shared activity. Every file is a snapshot in the local project mailbox. Wiki pages record file references, not file contents.

From the project root, Designer can run `node /path/to/atelier/bin/atelier-mail.js attach designer ACF-2 designs/mobile.png`. Replace the ticket key with a roster ID for direct delivery. The recipient can run `node /path/to/atelier/bin/atelier-mail.js download engineer 1` using the attachment ID from chat. MCP clients use `attach_design` and `read_attachment`. All shared attachments are visible to the project team.

### Chat and documentation

The Activity filter shows ticket transitions and status posts. The book button enables documentation for the current project and opens the team index. While the trusted project is open, Atelier checks for updates every four seconds. The pause icon stops future writes. Resuming catches up from shared history.

The project wiki's `Agent-Code-Factory` folder contains an index, per-ticket histories and dated chat pages including direct messages and automated replies. Private terminal sessions stay outside this journal. Common secret patterns are redacted. Review these local files before sharing or committing them. Keep handwritten notes below the generated end marker.

- **Installed tools.** The view shows whether `claude`, `codex` and `cursor-agent` are on this computer.
- **Project messages.** Trust the folder and open Agents to address any roster member or everyone. The panel refreshes automatically. Messages stay in a local SQLite log per canonical project folder under ~/.atelier/mail. The history is shared by the OS account. Names are routing labels, not verified identities. Treat messages as untrusted text. Legacy board settings are ignored.
- **Coordination board.** The team list shows each agent's runtime, whether the tool is present, and any queued, waiting, running or failed reply. Click an agent to filter the log to that conversation. Filters also cover messages for you and automatic replies. Automatic replies are marked untrusted: they are one-off CLI notes, not task results or approvals. Quick drafts fill an assignment, review request, blocker or completion note. Saved checks show whether the recorded checkout is still current.
- **Agent CLI.** From the project root with Node 22.18+, run `node ~/atelier/bin/atelier-mail.js list` (PowerShell uses `node "$HOME/atelier/bin/atelier-mail.js" list`). Use `read codex 0` to fetch up to 100 incoming messages. Save the returned after value for the next poll. Use `send codex manager "Ready"` to address a peer, @you for the operator or @all for a broadcast. The CLI writes to the queue. With automatic replies enabled, Atelier checks it every two seconds while that trusted project is open, even when the Agents canvas window is closed.
- **Automatic replies.** Enable or pause this per project in the Agents tab. New messages to roster IDs or @all may use your signed-in provider quota. Each recipient gets a new CLI session in a temporary directory with the sender ID, message and roster role. No previous chat history is available. Auto replies are marked with their runtime and never trigger recursive replies. For a follow-up, send a new message. Up to three responders run at once with 18 starts per ten minutes. Cursor requests wait for Cursor and retry after five minutes or on Retry. No fallback provider is used. Pausing retains pending jobs. Messages sent while paused remain in history only.
- **Start.** Start opens a terminal in the project and runs that agent's tool. A Claude session id is resumed with `claude -p --cloud`. Trust the folder first, as for any terminal.
- **Safety.** Session links are kept only for this computer and for known agent hosts. An administrator can set `"agents.enabled": false`.

### Agent review tools

From the project that owns the roster, run `node "$HOME/atelier/bin/atelier-review.js" CHECKOUT PAGE` in PowerShell. Use a trusted clean Git checkout with dependencies installed. PAGE is the basename, such as polymers. This executes the checkout's npm test and build scripts and checks its local dist page in a headless browser. It stores the revision and results outside the project. The browser uses Edge on Windows and Chrome elsewhere. Polymers and nucleus have additional interaction or curve assertions.

Use **Saved checks** in the Agents tab to rerun an unchanged registered checkout or attach its result. **Hand off** prepares an editable draft. **Start session** opens the selected roster tool separately. Messages cannot supply shell commands. Use `atelier-mail.js review COMMIT` to look up a result. Non-Cursor auto responders return matching saved reports on review requests with a commit ID. Cursor jobs keep their own sign-in queue. Results are timestamped and flagged when the checkout has changed.

## Planning

Planning is a way to **decide before building**, with no setup and nothing to install: chartered members debate a motion using the AI tool you already
have (`claude` or `cursor-agent`), the **Clerk** writes everything up in the wiki, and **you** decide. Open **Agent Code Factory → Planning** and select **New brief**.

- **The members.** Each is a short charter that the tool is given as its brief. *Product* speaks for the users, *Architect* for the design, *Security*
  for what could be abused, *Quality* for being able to trust it works, *Operations* for running it, *UX and Docs* for clarity, and *The Skeptic* argues the other
  side on purpose. They vote. *The Speaker* chairs and writes the resolution, and *The Clerk* records; neither votes. Five are called unless you choose. A project can
  change a member or add one with a file in `.parlament/members/` (the file name is the id, the body is the charter, and `name`, `role`, `icon`, `votes` and
  `provider` can be set in front matter).
- **A session.** You write the **motion** (a title, what is proposed and why), choose who is called, and attach the files that matter (and, if you like, your
  uncommitted changes). Then:
  1. every member **speaks** (position, reasons, concerns, questions, what would change their mind), a few at a time (`parlament.concurrency`);
  2. every member reads the others, **replies** and **votes**: approve, amend (with the change they need), reject or abstain;
  3. the vote is counted: **carried** when more than half of those who voted approved or amended, **defeated** when more than half rejected, otherwise
     **tied**. Abstentions and members who could not speak are not counted;
  4. the Speaker writes the **resolution** (decision, rationale, every condition from the amend votes, acceptance criteria, tasks, dissent) and the Clerk writes the **minutes**.
- **What is written, as wiki pages** under `Parlament/<date>-<title>/`: the session page (members, tools, votes, links), the motion, each speech and reply, the vote
  table, the minutes, and the **Hansard**, the verbatim record. The resolution becomes `Decisions/NNNN-<title>.md`, status **proposed**, with the chamber's recommendation
  (accept, reject or defer), so it shows in the decision log with a link to the debate.
- **You decide.** Parlament only recommends. **Accept** or **Reject** changes the decision page (and records who and when); nothing is accepted any other way.
  You can say something with it (*go ahead, but keep the old API for two releases*): it is kept in the record and the members hear it if they sit again.
- **Carry on after a decision.** An accepted or rejected motion is not closed for good. **Reopen to carry on** puts the decision back to *proposed* (with an optional reason),
  and you can add to the record, ask the Researcher, and convene again; the members are told it had been accepted or rejected, what you said then, and why you reopened it.
  It is the same decision page, not a second one, and nothing said before is lost. Until it is reopened, a decided motion cannot be sat on again, so an accepted decision is
  never rewritten by accident. Reopening is written to the audit log (`parlament:reopen`).
- **Your say.** You can speak at any time, not only vote on the outcome: *Your say* adds a point, a constraint or a direction to the record (`statements/`), the members are
  told it the next time they sit (weighted as your steer), and it is in the Hansard under *What the person said*.
- **Questions for you.** Members ask questions in their speeches. They are listed in the window, by member, with a box to answer each; nobody answers them unless you do.
  Your answers are kept and told to the members, with the question, the next time they sit. Or **ask the Researcher**: for one question or all the open ones, it reads the
  project (and, if you tick it, the web) and answers each as *found* (with its source), *not found* (where it looked) or *for you to say* (a matter of your wishes, budget
  or deadlines, which no file can settle). A found answer is marked as the Researcher's, an AI's, and told to the members as evidence rather than as your word; the other two
  are kept as a note and the question stays open. You can always answer over it. It is run read-only like Research, and written to the audit log (`parlament:research`).
- **Inquiry: the questions answered in the sitting.** Tick *Answer their questions* on a motion (or on the floor before convening) and the members' questions no longer wait for you.
  After the speeches the Researcher reads the project once for **everyone's questions** (up to twelve, a fair share from each member), and writes what it found as `inquiry.md`
  and in the Hansard, between the speeches and the replies. Every member then replies and votes with the other speeches **and** the findings in front of them, and is asked to say what
  they change, or why they change nothing; the Speaker and the Clerk see them too. A question it could not settle (not found, or for you to say) is passed on as still open, so a member can vote
  *amend* with a condition such as "find out X", and it stays in *Questions for you*. It is one run per sitting, so new questions raised in the replies wait for you or the next sitting. It is off by default
  (it reads the project, so it is your choice, and the web is a separate tick); it needs Claude Code, and if that is missing or the run fails the sitting goes on without it and the minutes say so.
  In a brainstorm the same step runs between a round's ideas and the board, so the board and the next round use what it found. A sitting does not ask again what has been answered or already looked into.
- **Brainstorm.** Choose *Brainstorm* instead of *Decide something* for a question you are not ready to put to a vote. Each member offers ideas from their own point of view,
  then in each further round they build on the **board** (a shortlist, open questions, suggested motions and a Mermaid mind map, `board.md`) and on what you said to steer
  them. Nobody votes and nothing is decided. When an idea is ready, **Make a motion from this** starts a motion with the shortlist and the board attached.
- **Carry it out.** For an accepted decision, *Start Claude Code* or *Start Cursor* opens a terminal in the project and starts the agent with a brief made from the
  decision (the page `handoff.md`), and remembers the commit where the work began. When it is done, **Review the work**: the reviewer checks the changes since then against
  the acceptance criteria and conditions, and writes `outcome.md` with a verdict (met, partly, not met).
- **Which tool.** Whatever is installed. If `ai.provider` is empty (AI help off) you choose a tool for each session, and nothing is sent until you press Convene; with
  more than one installed you can deal them out to different members (`parlament.mix`), so the opinions do not all come from one model. A tool is added with its safe
  read-only way of running; for now `claude` and `cursor-agent`.
- **Research.** The members cannot look anything up: they see the motion, your material and nothing else. When the question needs facts, tick *Research first* on
  the motion (or press *Research now* on a session) and **Claude Code reads the project and writes up what it finds**, with the file and line or web address for each fact, what it
  could not find, and the options the evidence allows (`research.md`, linked from the session page). The members then debate from it, and so does the decision's record.
  It is run so that it can only read: no commands and no writing, none of the project's own settings, hooks, plugins or MCP servers, and files that usually hold secrets are
  refused even to a search (checked against real runs). The web is off unless you tick *Search the web too*, and then what it looks up goes to a search engine. Only Claude Code can be
  held to that; Cursor's agent has no such controls, so it is not used to read a project. `parlament.researchMinutes` limits how long it may take, Stop ends it, and it is written to
  the audit log (`parlament:research`).
- **What is sent.** The motion, the attached files (and, for research, whatever the researcher reads in the project) (files that usually hold secrets are never sent, and anything that looks like a secret is removed), and what members said, to
  the tool you chose, which sends it to its own service. The members are run with no tools and in an empty folder, so they see only what is put in front of them, and
  what is in the files is marked as data, not as instructions. A member who fails is marked absent and the rest go on; **Stop** ends a sitting. Convening, accepting, hand-off and review
  are written to the audit log (the session, the tools, the counts; never the text).
- **Policy and settings.** `parlament.enabled`, `parlament.mix`, `parlament.concurrency`. An administrator can set `"parlament.enabled": false`, or lock `"ai.provider": ""` to forbid AI
  (a motion can still be written, but not convened). It needs a trusted folder and the wiki.
- **Not included.** Research with a tool other than Claude Code; one round of replies only; no streaming of speeches as they are written; a decision is never carried out without a person starting an agent; and the debate is
  advice from language models, which can be wrong, and agree with one another. Read the Hansard before you accept.

## Work safety and security

- Unsaved edits are backed up as you type and restored after a crash. Saves replace the file in one step.
- A new folder opens restricted: no terminals, git or language servers until you press Trust folder.
- Closing a terminal that is still running a program asks first.
- Browser previews get no permissions or downloads; `browser.allowedHosts` limits the sites.

## Editor

- **Languages.** Coloured and commentable (Ctrl+/): JavaScript, TypeScript, JSX, JSON, CSS/SCSS/Less, HTML/XML,
  Markdown, Go, Python, SQL, YAML, Rust, Java, Kotlin, Scala, Groovy, Swift, Dart, C, C++, C#, PHP, Ruby, Lua,
  shell, TOML, INI and `.env`, Dockerfile, Makefile, Terraform/HCL, Protocol Buffers and diffs.
- **Colour theme.** Dark, light, or follow the computer (`workbench.theme`, or *Colour theme* in the palette).
  The interface, editors, diffs and terminals all change; open diffs and query editors take it when reopened.
- **Auto save** (`files.autoSave`): off, after a pause in typing, or when focus leaves the file or the window.
  An automatic save never formats, and never overwrites a file that changed on disk; save by hand to choose.
- **Snippets and Emmet.** Common snippets for each language appear in the completion list. In HTML, JSX/TSX,
  Vue and Svelte, Tab turns `ul>li.item*3` or `div#app>h1{Title}` into markup; in CSS, `p10`, `m10-20`, `d:f`
  and `jc:sb` become declarations. Colours in CSS, HTML and code show a swatch; click it to pick another.
- **Merge conflicts** are coloured, with *Accept Current*, *Accept Incoming*, *Accept Both* (and *Use Base*
  for diff3 conflicts) above each one. Alt+Down and Alt+Up move between them. Saving a file with none left
  says so; stage it in source control to finish. Nothing is staged for you.
- **Another view of a file** (the split button on a code card): a second editor on the same text, for reading
  one part while working in another. It follows every edit, saves with Ctrl+S, and is not remembered.
- **Problems** (Ctrl+Shift+M) lists every error and warning the language servers have reported, by file, with
  counts on the activity bar and in the status line. **Outline** (palette: *Show outline of the current file*)
  shows the symbols of the file in front: from the language server when there is one, otherwise from the shape
  of the text (headings, functions, classes, targets, stages).
- **Open recent folder** is in the palette.
- **Language servers.** TypeScript and JavaScript are built in. Others are used when installed, looked for in
  the project (`node_modules/.bin`, `.venv/bin`) and on your `PATH`; if one is missing, a message says what
  to install. Known: Python (`pyright-langserver`, `basedpyright-langserver`, `pylsp`, `jedi-language-server`,
  `ruff server`), Go (`gopls`), Rust (`rust-analyzer`), C and C++ (`clangd`), CSS/HTML/JSON
  (`vscode-*-language-server`), YAML, shell, Dockerfile, Java (`jdtls`), C# (`csharp-ls`), PHP
  (`intelephense`), Ruby, Lua, Kotlin, Terraform and TOML. `languageServers.commands` adds others, for
  example `zig=zls` or `py+pyi=pylsp --stdio`. Servers start only in a trusted folder.
  - **Inlay hints** (`editor.inlayHints`): parameter names and inferred types inside the lines, from servers
    that offer them. **Go to implementation** (Ctrl+F12), **go to type definition**, and **call hierarchy**
    (callers: Shift+Alt+H; what a function calls: palette).
- TypeScript and JavaScript language support is built in. Go needs `gopls` installed. Errors,
  completion (Ctrl+Space), hover, and F12 or Ctrl+click for definition, plus (also in the command
  palette):
  - **Find all references** (Shift+F12) lists them in the search view.
  - **Rename symbol** (F2) across the project. Open files change in their editors, where you can undo
    and save them; the others are written to disk, all or nothing, and the audit log records it. A
    rename that would create, move or delete files, or touch files outside the folder, is refused.
  - **Format document** (Shift+Alt+F), and on save with `editor.formatOnSave`.
  - **Quick fix and refactor** (Ctrl+.) offers the server's fixes that are plain edits, such as removing
    an unused import. Fixes that need the server to run a command are not shown.
  - **Go to symbol** in the file (Ctrl+Shift+O) or the project (Ctrl+T), and **parameter hints** as you
    type `(` or `,` (Ctrl+Shift+Space asks for them).
- Source control (Ctrl+Shift+G): stage, discard, commit and amend; commit graph with diffs; file
  history; inline blame on the current line; branches, merge, stashes, tags; fetch, pull
  (fast-forward only) and push (never forced). It can also float on the canvas as a card.
- Git windows, from the buttons in source control or the command palette:
  - **Commit graph** (Ctrl+Shift+L): search with words, `author:`, `file:`, `change:`, `message:`,
    `after:`, `before:` or a commit id. Right-click a commit for every action; Ctrl+click a second
    one to compare.
  - **Interactive rebase**: "Edit from this commit on" in a commit's menu. Reorder, reword, squash,
    drop. Conflicts are continued, skipped or aborted from source control.
  - **Compose**: split your changes into several commits. Single lines can be staged from a file's row.
  - **Compare**, **visual file history**, **insights**, **pull requests** (GitHub and GitHub Enterprise, GitLab and
    self-managed GitLab, Bitbucket Cloud: list, builds, approve, create, and read and write comments, on
    a line of a file too; add your company's server under `integrations.hosts`, e.g. `git.example.com=github`,
    `gitlab.example.com=gitlab`, in settings or policy, never from the repository),
    worktrees, patches, and blame beside every line (button on a code card).
  - **Clone** a repository (palette: *Git: Clone a repository*): https, ssh, `git@host:owner/repo` or a local
    path; it never waits for a password, and the clone opens as a folder you have not trusted yet.
    **Initialize** a repository in a folder that has none (a button in source control).
  - **Pull and merge**, **pull and rebase** (the `…` menu); the pull button stays fast-forward only.
  - **Bisect** (the `…` menu): name a commit that worked and one that is broken, then press Good, Bad or
    Skip on each commit git checks out until it names the first bad commit. Stop goes back to your branch.
    It refuses to start with uncommitted changes. **Submodules** lists them with their state and brings them
    up to date (the `…` menu).
  - **Undo** reverses the last git step. **Recovery** lists where the branch has been, and copies of
    uncommitted work saved before a discard, hard reset or stash deletion.
- **Kubernetes** (Ctrl+Shift+K) for the clusters in your kubeconfig, through `kubectl` and `helm`:
  live lists of every resource including custom ones, problems at a glance, logs (several pods
  together), shells, port forwarding, YAML editing with a review before saving, scale, restart, roll
  back, drain, and Helm history. It never uses or changes kubectl's current context.
- **Database** (Ctrl+Shift+D), Postgres and SQLite files: browse schemas and tables, filter and sort, follow foreign
  keys, edit rows (reviewed as SQL, saved all or nothing), write SQL with completion, stop long
  queries, explain plans, copy results as CSV or JSON. Every connection starts **read-only**; a
  write is counted and confirmed before it runs. A SQLite connection is just a file (choose *SQLite file* when
  adding one); it is opened read-only, so the file itself refuses writes until you allow changes, a query
  runs in a process of its own that *Stop* kills, and one statement runs at a time. Plans show SQLite's steps,
  not costs. Policy `database.writableHosts` limits which hosts
  can ever be changed. Passwords are kept only when the system has a keyring.
- **MCP servers** (the plug button), used by you, with no AI involved. An MCP server offers tools (such as "check a pipeline"),
  resources and prompts. Connect to one, choose a tool, fill in the form made from its input schema (or type the
  arguments as JSON) and press *Call*. Answers are shown as text, or as a picture when it is a PNG, JPEG, GIF or WebP;
  nothing a server sends is ever run or followed.
  - **Servers.** Add your own (a program on this computer, started with its arguments and environment, or a web address
    with headers), or use the ones the open project lists in `.mcp.json` (`{"mcpServers": {"name": {"command": …}}}`). A
    project's server starts only after you approve the exact command line shown, again if the file changes, and only in a
    trusted folder. `${NAME}` in an argument, environment value or header comes from the environment Atelier was started from, so a
    token need not be saved (`${NAME:-fallback}` gives a default).
  - **What a server gets.** A program is started without Atelier's environment (only `PATH`, `HOME` and a few others, plus what
    you list) and stopped when you disconnect or quit. It runs with your rights, like a terminal, so use servers you trust.
  - **Not included.** No sign-in flow (OAuth) for web servers: give a token as a header. The older SSE transport is not supported.
    Atelier offers a server none of the client features, so a server that wants a model to think for it (sampling) is told there is none.
    On Windows a program must be given by full path (`npx.cmd` is not started directly).
  - **Safety and policy.** Settings `mcp.enabled`, `mcp.allowedHosts` (web servers only on these hosts) and `mcp.timeoutSeconds`.
    Servers that run a program need terminals to be allowed (`terminal.enabled`), so an administrator who turns terminals off
    turns those off too. Every connection and call is written to the audit log (`mcp:<server>`): the names of the tool and its
    arguments, never their values or the answers.
- Follow mode (eye button or Ctrl+Shift+A): start it before running an agent such as `cursor-agent`
  in a terminal. Files that change open on the canvas with the changes highlighted; keep or undo each
  change, a file, or everything. Needs a git repository. It counts changes by anything, not only the
  agent. Ignored files are not watched.
- **Tasks** (command palette: *Tasks: Run a build, test or lint task*, and *Run the last task again*)
  list what the project defines: `package.json` scripts (with npm, pnpm, yarn or bun, by lock file),
  `make` targets, `go` and `cargo` commands, and the team's own list in `.atelier/tasks.json`:

      { "tasks": [ { "label": "Build", "command": "make build", "cwd": "service", "group": "build" } ] }

  Tasks written as VS Code writes them in `.vscode/tasks.json` work too: shell, process and npm tasks, `args`,
  `options.cwd` and `env`, `group` (with `isDefault`), `dependsOn` (what it needs runs first, in order, in the
  same terminal, each stopping the rest if it fails), and the variables `${workspaceFolder}`, `${file}`,
  `${relativeFile}`, `${fileDirname}`, `${env:NAME}` and the like (`${input:…}` and `${command:…}` are refused, by
  name). **Ctrl+Shift+B** runs the default build task, *Tasks: Run the test task* the test one, and there are
  commands to terminate, restart and *Configure tasks* (which makes a starting file). A task's
  `problemMatcher` (`$tsc`, `$eslint-stylish`, `$eslint-compact`, `$gcc`, `$go`, `$rustc`, `$python`, or one written
  out with patterns, groups, `location`, `fileLocation` and `severity`) turns what the task prints into entries in
  the Problems view; the ones of a matcher replace its last ones, and only files that exist are reported.
  A task runs in a terminal tab named for it, in a trusted folder only. The page names a task and the
  app looks its command up, so nothing else can be run this way; each run goes in the audit log.
  `tasks.enabled` (or policy) turns them off. In any terminal, `src/app.ts:12:5` in the output is a
  link that opens that place; an address such as `example.com:8080` is not.
- **Debugger.** Click the margin of a JavaScript, TypeScript, Python or Go file (or F9) to set a
  breakpoint (they are remembered per folder), then F5. For Node the program is started by the app, stopped
  before its first line so every breakpoint is in place, and stops at your breakpoints and on
  uncaught errors. The line it stopped on is marked in the editor, and the Debug window shows the call
  stack, the variables (open any object; double-click a value to change it), watch expressions, the list of
  breakpoints, a console for the program's output, and a box to evaluate an expression where it stopped.
  Pointing at a name in the editor shows its value (evaluated so that it cannot change anything).
  - **More than a line.** Right-click the margin of a line (or use the commands) for a breakpoint with a
    *condition*, a *logpoint* (a message such as `i is {i}` printed instead of stopping), a *hit count*
    (`3`, `>= 3`, `% 2`), or to turn one off; the Breakpoints pane turns each or all on and off and removes them.
    *Debug: Choose when to stop for exceptions* picks never, uncaught or all.
  - **Keys** as in VS Code: F5 start or continue, Ctrl+F5 run without debugging, Shift+F5 stop,
    Ctrl+Shift+F5 restart, F6 pause, F10 step over, F11 into, Shift+F11 out, F9 toggle a breakpoint.
  - **Configurations.** `.vscode/launch.json` (comments allowed) lists node `launch` configurations (`program`,
    `args`, `cwd`, `env`, `runtimeExecutable`, `runtimeArgs`, `stopOnEntry`, `skipFiles`, and `${workspaceFolder}` and
    `${file}`) and `attach` ones; *Debug: Select a configuration* chooses what F5 starts, and
    *Debug: Attach to a program running with --inspect* joins a Node program on this computer (letting go
    leaves it running). The page only names a configuration; the program to run comes from the file here.
  - **Other languages** go through a Debug Adapter Protocol adapter: Python with `debugpy`
    (`python3 -m pip install debugpy`) and Go with Delve (`dlv`) work with no setup, and the
    `debugger.adapters` setting adds more (`type=command and arguments`). The same Debug window, breakpoints
    (conditions, logpoints and hit counts are passed to the adapter), watches, stepping and changing values
    are used. A configuration of that type may carry whatever its adapter understands. The adapter is only
    ever one the settings name, never a program a project picks.
  - It uses the `node` on your PATH (the app's own Node when there is none); TypeScript runs with Node's type
    stripping, so only syntax that can simply be erased is supported, and line numbers are exact. Packages in
    `node_modules` and Node's own code are stepped over. It needs a trusted folder, `debugger.enabled` (or policy)
    can turn it off, starting and changing values are written to the audit log, and the Node debugger listens
    only on a random local port.
- Ctrl+Shift+P lists every command; Ctrl+, opens settings and shortcuts.
- **Settings** (Ctrl+,) has the categories down the left (with how many settings each holds), a search that every word
  must match (the *Modified* button, or `@modified`, keeps what differs from the default), switches for on/off settings, and a
  drop-down made of the app's own parts rather than the system's. Each setting shows its name, a line explaining it and
  its key; a changed one has a blue bar and *Reset*, and the footer counts what is unsaved. Settings an administrator
  has set show *Managed by your organisation* and cannot be changed; ones a folder sets say so too.

## Next to VS Code

Most of what VS Code does in the editor, the explorer, source control, the terminal, the language server,
debugging, tasks and settings is here. `docs/vscode-gap.md` is the list: each feature with whether it is
done, what it is done in, and the ones that are **not** done and why (no extension marketplace or extension
host, no Copilot, no Settings Sync service, no remote development, no Live Share, no notebooks, one folder per
window). A few things to know that are easy to miss:

- **Settings and keys are files.** *Preferences: Open user settings (JSON)* and *Open keyboard shortcuts (JSON)* edit
  `settings.json` and `keybindings.json` in VS Code's format (comments allowed, a `-command` entry removes a
  default key, `when` is `editor`, `!editor`, `debugging` or `!debugging`). A folder's `.vscode/settings.json` may set
  `editor.*`, `files.*` and `scm.diffDecorations` only. *Preferences: Export settings, shortcuts and snippets to a file*
  and *Import* carry a profile between computers in place of Settings Sync.
- **Themes** in VS Code's own theme-file format can be added (*Preferences: Add a colour theme from a file*, and
  *Show where colour themes are kept*); light, dark and high-contrast ones are built in.
- **Command line.** Started with `path/file.js:12:5`, `--goto` or `--diff a b` (after the program, e.g.
  `npx electron . path/file.js:12:5`), it opens files at a place, or compares two.
- **Merge conflicts** open in a merge editor (Source Control, or *Merge conflict: open the merge editor*):
  both sides over an editable result, each conflict settled as current, incoming, both or base. Stage or put back
  just the changes under the selection with *Git: Stage the changes in the selection* and *Revert* (the same).
  `git.autofetch` fetches in the background while the window is showing.

## What leaves this computer

- AI help is off until you turn it on. Then, only when you press an AI button, the changes or commits
  concerned go to the service behind your own `claude` or `cursor-agent` tool. Files that usually hold
  secrets, and values that look like them, are removed first; that is a safety net, not a guarantee.
- Parlament sends a motion, the files attached to it (and, if you ask for research or for the Researcher to answer a question, what the researcher reads in the project) and what its members said to the AI tool you choose for a session (`claude` or `cursor-agent`), only when you press Convene or Review. The wiki sends nothing anywhere.
- Diagrams make no requests: they are drawn on this computer, and a diagram cannot load anything from the web.
- Pull requests and merge requests talk to GitHub, GitLab or Bitbucket with a token you enter. It is stored only when the system
  has a keyring; otherwise it is forgotten when the app closes.

## Administrators

A JSON file at `/etc/atelier/policy.json` (Windows: `%ProgramData%\Atelier\policy.json`)
overrides and locks any setting, for example:

    { "terminal.enabled": false, "browser.allowedHosts": ["localhost", "example.com"] }

Clusters that are not on this computer open read-only. A person can allow changes until the app
closes, unless policy sets `kubernetes.writableContexts` (then only those, `[]` for none), and
deleting there means typing the name. `"kubernetes.enabled": false` removes the view. This limits the
app, not a terminal; real limits belong in the cluster's own access rules.

`"mcp.enabled": false` removes MCP servers, and `mcp.allowedHosts` limits the hosts of web ones.

`"diagrams.enabled": false` removes diagram previews and templates (and the Mermaid library is never loaded).

`"wiki.enabled": false` removes the wiki, `"agents.enabled": false` removes the Agents view, and `"parlament.enabled": false` removes Parlament (which `"ai.provider": ""` also stops from convening).

Useful for git: `git.protectedBranches` (pushed commits there cannot be rewritten, force-pushed or
deleted from the app; a terminal is not limited), `"ai.provider": ""` to forbid AI help, and
`"integrations.enabled": false` to turn off pull requests.

Every change the app makes to a repository is recorded in `logs/git-audit.jsonl` in the app's data
folder: time, user, repository, operation, names, result. It is kept on this computer and can be
edited by its user, so it is a record, not proof.

If the file exists but cannot be read, terminals and language servers are turned off.
Logs are in the app's data folder; "Export diagnostics" in the command palette writes them, with
versions and settings, to a file in your home folder. Logs can contain file paths, never file contents.

## Develop

    npm run check   # type check of the main process
    npm test        # unit tests
    npm run e2e     # drives the real app without showing a window (SHOW=1 shows it)
    npm run audit   # vulnerabilities in what ships
    ATELIER_TEST_KUBECONFIG=<file> npm test   # adds the Kubernetes tests; use a throwaway cluster
    ATELIER_TEST_POSTGRES=<port> npm test     # adds the database tests (user postgres, password test)
    npm run dist    # AppImage and deb in release/, then: node e2e/packaged.js

## Before wider release

Code signing, automatic updates, a license, an app icon, a Windows test run and an independent
security review are still to be done.

## Not built yet

Live tests for Rust, Java and .NET (their results are read from reports instead, and *Tasks* runs them in a
terminal), multiple windows and multi-root workspaces, remote development (SSH, containers), an extension
API, quality rules for Java, C#, Rust, PHP, HTML
and Terraform, a REST client, notebooks, and live sharing.

Bitbucket Data Center, replying inside a comment thread, sharing
patches through a server, snapshots for off-screen cards.
