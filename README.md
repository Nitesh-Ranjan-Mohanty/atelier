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
- Open editors (top of the explorer) lists every card; click to jump to it, middle-click to close.
- Explorer: git status, right-click for new, rename, trash and copy path; arrows, F2 and Del work from
  the keyboard. Delete only ever moves to the trash.
- Drag the background to pan; Ctrl + scroll over the background or an editor to zoom.
- Code cards: breadcrumbs, minimap, status line; Ctrl+F finds. Double-click the title bar to maximize.
- Ctrl+S saves. Lines show imports between open files (JS/TS/CSS relative imports, Go packages).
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

Runs `node:test`, Vitest, Jest and Go tests, using the `node` and `go` on your PATH. Vitest needs
`@vitest/coverage-v8` or `-istanbul` installed to colour lines.

- Tests are your project's code, so they need a trusted folder and run only after you press Start.
- They run in a private copy of the project, so unsaved edits are tried without saving, and files a
  test writes beside itself do not change yours. It is not a sandbox: a test can still reach the rest
  of the computer and the network, as it can from a terminal.
- Files ignored by git are not copied (`node_modules` is linked). Tests that need one, or files outside
  the opened folder, fail there. Imports between workspace packages use the saved files.
- Red is per test file, not per single test.
- Administrators: `"tests.enabled": false`, `"tests.timeoutSeconds"` and `"tests.exclude"`.

## Work safety and security

- Unsaved edits are backed up as you type and restored after a crash. Saves replace the file in one step.
- A new folder opens restricted: no terminals, git or language servers until you press Trust folder.
- Closing a terminal that is still running a program asks first.
- Browser previews get no permissions or downloads; `browser.allowedHosts` limits the sites.

## Editor

- TypeScript and JavaScript language support is built in. Go needs `gopls` installed.
  Errors, completion (Ctrl+Space), hover, and F12 or Ctrl+click for definition.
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
  - **Compare**, **visual file history**, **insights**, **pull requests** (Bitbucket Cloud, GitHub),
    worktrees, patches, and blame beside every line (button on a code card).
  - **Undo** reverses the last git step. **Recovery** lists where the branch has been, and copies of
    uncommitted work saved before a discard, hard reset or stash deletion.
- **Kubernetes** (Ctrl+Shift+K) for the clusters in your kubeconfig, through `kubectl` and `helm`:
  live lists of every resource including custom ones, problems at a glance, logs (several pods
  together), shells, port forwarding, YAML editing with a review before saving, scale, restart, roll
  back, drain, and Helm history. It never uses or changes kubectl's current context.
- **Database** (Ctrl+Shift+D), Postgres: browse schemas and tables, filter and sort, follow foreign
  keys, edit rows (reviewed as SQL, saved all or nothing), write SQL with completion, stop long
  queries, explain plans, copy results as CSV or JSON. Every connection starts **read-only**; a
  write is counted and confirmed before it runs. Policy `database.writableHosts` limits which hosts
  can ever be changed. Passwords are kept only when the system has a keyring.
- Follow mode (eye button or Ctrl+Shift+A): start it before running an agent such as `cursor-agent`
  in a terminal. Files that change open on the canvas with the changes highlighted; keep or undo each
  change, a file, or everything. Needs a git repository. It counts changes by anything, not only the
  agent. Ignored files are not watched.
- Ctrl+Shift+P lists every command; Ctrl+, opens settings and shortcuts.

## What leaves this computer

- AI help is off until you turn it on. Then, only when you press an AI button, the changes or commits
  concerned go to the service behind your own `claude` or `cursor-agent` tool. Files that usually hold
  secrets, and values that look like them, are removed first; that is a safety net, not a guarantee.
- Pull requests talk to Bitbucket or GitHub with a token you enter. It is stored only when the system
  has a keyring; otherwise it is forgotten when the app closes.

## Administrators

A JSON file at `/etc/atelier/policy.json` (Windows: `%ProgramData%\Atelier\policy.json`)
overrides and locks any setting, for example:

    { "terminal.enabled": false, "browser.allowedHosts": ["localhost", "example.com"] }

Clusters that are not on this computer open read-only. A person can allow changes until the app
closes, unless policy sets `kubernetes.writableContexts` (then only those, `[]` for none), and
deleting there means typing the name. `"kubernetes.enabled": false` removes the view. This limits the
app, not a terminal; real limits belong in the cluster's own access rules.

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

Replace in files, rename symbol, comments on pull requests, Bitbucket Data Center, GitLab, sharing
patches through a server, snapshots for off-screen cards.
