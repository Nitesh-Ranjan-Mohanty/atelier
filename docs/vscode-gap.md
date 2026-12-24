# Atelier compared with VS Code

Audit of what VS Code (1.9x, core product, no extensions installed) does that Atelier does not, what is
being closed, and what will never be matched. It was made by reading the code (`src/main`, `src/renderer`),
the README and the tests, and by running the app. Statuses are kept current as work lands.

**Status**: `have` works as in VS Code (or better), `partial` exists but a part of the VS Code behaviour
is missing (said in the note), `missing` does not exist, `non-goal` will not be built, with the reason
in the last section. **Plan** is the batch the work is in (A to G, ranked below); `done` rows say where the
code and its tests are.

Atelier is not a clone. It is a canvas of cards, so VS Code's editor groups, tabs and split panes are
replaced by cards you place (open editors, another view of a file, floating terminals). Those rows are
marked `have` when the card does the same job.

## 1. Editing

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| ED1 | Syntax colouring for common languages | have | `languages.mjs`: JS/TS/JSX, Go, Python, Rust, Java, C-family, shell, SQL, YAML, TOML, Dockerfile, HCL, … | |
| ED2 | Multi-cursor | have | Ctrl+D, Ctrl+Alt+↑/↓, Alt+click, Shift+Alt+I (cursors at line ends), Ctrl+F2 (all occurrences): `editorprefs.mjs`, `editcommands.mjs`; `test/textcommands.test.js`; `e2e/vscode-editor.js` | done (A) |
| ED3 | Column selection | have | Alt+drag (`rectangularSelection` in basicSetup) | |
| ED4 | Move, copy, delete, indent lines; line and block comment | have | Ctrl+Shift+K deletes a line when an editor has focus (Kubernetes keeps it elsewhere): `when` in `commands.mjs` | done (A) |
| ED5 | Auto closing, surround, auto indent, bracket matching | have | basicSetup | |
| ED6 | Bracket pair colourisation | have | `editor.bracketPairColorization`: `editorprefs.mjs` (`bracketMarks`, skips strings and comments); `e2e/vscode-editor.js` | done (A) |
| ED7 | Indent guides | have | `@replit/codemirror-indentation-markers` | |
| ED8 | Folding | have | Fold all / unfold all, fold level 1–7, fold or unfold a region and what is inside, `#region` markers: `textcommands.mjs`; `test/textcommands.test.js` | done (A) |
| ED9 | Minimap | have | `editor.minimap` | |
| ED10 | Sticky scroll | have | `editor.stickyScroll`: `editorprefs.mjs` (`stickyScopes`); `e2e/vscode-editor.js` | done (A) |
| ED11 | Word wrap toggle (Alt+Z) | have | Alt+Z and the View commands: `editcommands.mjs` | done (A) |
| ED12 | Render whitespace, rulers, relative line numbers, cursor style, font family, line height, ligatures | have | `editor.renderWhitespace`, `editor.rulers`, `editor.lineNumbers` (relative), `editor.cursorStyle`, `editor.cursorBlinking`, `editor.fontFamily`, `editor.lineHeight`, `editor.fontLigatures`, `editor.tabSize`…: `editorprefs.mjs`, `settings.mjs` | done (A) |
| ED13 | Expand / shrink selection | have | Shift+Alt+→ / ←: the language server's ranges when there is one, otherwise the syntax tree, then line, then file: `textcommands.mjs`; `test/lspfeatures.test.js`; `e2e/vscode-language.js` | done (A, E) |
| ED14 | Line and text commands: sort, join, dedupe, reverse, trim, transpose, upper/lower/title/snake/camel/kebab case, insert line above/below | have | Sort (3 ways), reverse, join, dedupe, trim, transpose, insert line above, 7 case transforms: `textcommands.mjs`, palette `Edit:`; `test/textcommands.test.js` | done (A) |
| ED15 | Emmet | have | Expand on Tab, plus Emmet: Wrap with abbreviation and Emmet: Remove tag: `emmet.mjs` (`wrapWith`), `linkedtags.mjs`; `test/snippets.test.js` | done (A) |
| ED16 | Snippets | have | The person's snippets (`<language>.json`, `*.code-snippets`, in the settings folder, `.vscode/` and `.atelier/snippets/`), `$TM_FILENAME`, `$CURRENT_YEAR`, choices, Insert Snippet and Configure User Snippets: `src/main/snippets.js`, `usersnippets.mjs`; `test/snippets.test.js`; `e2e/vscode-editor.js` | done (A) |
| ED17 | Find and replace in a file | partial | CodeMirror panel: regex, case, word, replace. No preserve-case, no find-in-selection (library panel) | non-goal (N10) |
| ED18 | Linked editing / auto rename tag | have | `editor.linkedEditing`: renaming an HTML, XML, Vue or JSX tag renames its partner: `linkedtags.mjs`; `test/snippets.test.js`; `e2e/vscode-editor.js` | done (A) |
| ED19 | Format document and selection | have | `lsp.mjs`; on save with `editor.formatOnSave` | |
| ED20 | Format on paste / on type | partial | `editor.formatOnPaste` done (range formatting of what was pasted): `lsp.mjs`; `e2e/vscode-language.js`. Format on type is not (no bundled server offers it) | non-goal (N18) |
| ED21 | Trim trailing whitespace, insert final newline, trim final newlines on save | have | `files.trimTrailingWhitespace`, `files.insertFinalNewline`, `files.trimFinalNewlines` on a save by hand: `editor.mjs` `beforeSave`; `e2e/vscode-editor.js` | done (A) |
| ED22 | Status bar pickers: indentation, end of line, encoding, language mode | have | Click position, indentation, encoding, line ending or language in a card's status line: `statusbar.mjs`; `e2e/vscode-editor.js` | done (A) |
| ED23 | Encodings (UTF-16, Latin-1, Windows-125x, BOM), reopen/save with encoding | have | Detects BOMs, UTF-16 and legacy code pages; reopen with or save with an encoding (22 encodings, single-byte, UTF-8/16); a character that does not fit stops the save. East Asian multi-byte encodings can be read but not written back, so they are not offered: `src/main/encoding.js`; `test/encoding.test.js` | done (A) |
| ED24 | Large files; binary files | have | Files up to 8 MB open; over 1 MB is a large file with colouring, minimap and language server off: `project.js`, `editor.mjs`; `test/encoding.test.js`; `e2e/vscode-editor.js`. Binary files still refuse (see C for pictures) | done (A) |
| ED25 | Image preview | have | A picture opens in a card with zoom, fit and 100%; a file that is not text says so: `imageview.mjs`; `test/history.test.js`; `e2e/vscode-files.js` | done (C) |
| ED26 | Undo, redo, cursor undo | have | history keymap | |
| ED27 | Auto save, hot exit, restore after crash | have | `files.autoSave`, `store.js` backups | |
| ED28 | Completion, hover, signature help, quick fixes | have | `lsp.mjs` | |
| ED29 | Colour decorators and picker | have | `snippets.mjs` `colorSwatches` | |
| ED30 | Code actions on save (`source.organizeImports`, `source.fixAll`) | have | `editor.codeActionsOnSave` (source.organizeImports, source.removeUnusedImports, source.fixAll) on a save by hand: `app.js`; `e2e/vscode-language.js` | done (E) |
| ED31 | Unicode highlight (confusable characters) | partial | control characters are shown; confusables are not | non-goal (N11) |
| ED32 | Inline AI completions | non-goal | Microsoft service | N1 |

## 2. Navigation

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| NV1 | Quick Open (Ctrl+P) with recent files, `:line`, `@symbol`, `#symbol`, `>` commands | have | Ctrl+P: recent files first, `file:line`, `:line`, `@symbol`, `#symbol`, `>command`: `quickopen.mjs`; `test/navigation.test.js`; `e2e/vscode-editor.js` | done (A) |
| NV2 | Go to line (Ctrl+G) | have | Ctrl+G: `quickopen.mjs` | done (A) |
| NV3 | Go to symbol in file and workspace | have | Ctrl+Shift+O, Ctrl+T | |
| NV4 | Definition, type definition, implementation, references, call hierarchy | have | Definition, declaration, type definition, implementation, references, call hierarchy. Type hierarchy is not (N17) | done (E) |
| NV5 | Peek definition and references | have | Peek definition (Alt+F12) and peek references under the line, with a preview and Enter to go there: `lspfeatures.mjs`; `test/lspfeatures.test.js`; `e2e/vscode-language.js` | done (E) |
| NV6 | Back / forward / last edit location | have | Go back (Ctrl+Alt+-) and forward (Ctrl+Shift+-): `navhistory.mjs`; `test/navigation.test.js`; `e2e/vscode-editor.js` | done (A) |
| NV7 | Breadcrumbs with symbols | have | Breadcrumbs continue with the symbols the cursor is inside (class > method), from the server or the text's shape: `crumbs.mjs`; `test/navigation.test.js`; `e2e/vscode-language.js` | done (E) |
| NV8 | Outline | have | `outline.mjs` | |
| NV9 | Open editors list | have | `openlist.mjs` | |
| NV10 | Cycle recent editors (Ctrl+Tab), reopen closed editor, close all / others | have | Ctrl+Tab walks the files in the order used, Close other / saved / all editors, Reopen closed editor: `wbcommands.mjs`; `test/workbench.test.js`; `e2e/vscode-workbench.js` | done (B) |
| NV11 | Highlight other occurrences of the symbol | have | Other uses of the name under the cursor are marked (`editor.occurrencesHighlight`): `lspfeatures.mjs`; `e2e/vscode-language.js` | done (E) |
| NV12 | Command palette | have | Palette with `>` from Quick open, fuzzy search, keys shown | done (A) |
| NV13 | Timeline (git history and local history of a file) | have | Timeline: saves made in the app (local history, kept beside the settings, 50 per file) and commits, one list; click to compare with now, arrow to restore: `timeline.mjs`, `src/main/history.js`; `test/history.test.js`; `e2e/vscode-files.js` | done (C) |
| NV14 | Next / previous problem (F8) and change (Alt+F3) | have | F8 / Shift+F8 next and previous problem in the file, Alt+F3 next change: `e2e/vscode-language.js`, `e2e/vscode-scm.js` | done (A, E) |
| NV15 | Code lens (references, implementations) | have | Notes above functions (`editor.codeLens`, off by default, as VS Code's TypeScript ones are): click to see the references or implementations: `lspfeatures.mjs`; `e2e/vscode-language.js` | done (E) |
| NV16 | Document links (Ctrl+click a URL in a file) | have | Ctrl+click on a web address opens it in a browser card: `links.mjs`; `test/navigation.test.js`; `e2e/vscode-editor.js`. Links a language server finds (documentLink) are not used: the bundled server has none | done (E) |
| NV17 | Folding ranges from the language server | have | Folding ranges from the server join the syntax tree's: `lspfeatures.mjs`; `test/lspfeatures.test.js` | done (E) |
| NV18 | Semantic highlighting | have | Names coloured by what they are (`editor.semanticHighlighting`; with a colour theme chosen the theme's colours stay): `lspfeatures.mjs`; `e2e/vscode-language.js` | done (E) |

## 3. Search

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| SR1 | Search in files: regex, case, word, include globs | have | `search.mjs`, `search.js` | |
| SR2 | Replace in files with preview and undo | have | better than VS Code (all-or-nothing, undo) | |
| SR3 | Exclude globs, `search.exclude`, use ignore files toggle | have | Files to exclude, `files.exclude` and `search.exclude`, and a toggle for ignore files: `search.js`, `search.mjs`; `test/files.test.js`; `e2e/vscode-files.js` | done (C) |
| SR4 | Search in open editors, in a chosen folder | have | Search only in open editors; Find in folder from the explorer menu: `e2e/vscode-files.js` | done (C) |
| SR5 | Preserve case when replacing | have | Preserve case, in the preview and in the replace: `search.js` `preserve`; `test/files.test.js` | done (C) |
| SR6 | Search history, collapse all, clear, context lines | partial | Search history (arrow keys), collapse all and clear results are done. Context lines around a match are not | non-goal (N16) |
| SR7 | Search editor, multi-line regex | non-goal | N12 | |

## 4. Explorer and files

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| EX1 | File tree, git status colours, new / rename / trash | have | `explorer.mjs` | |
| EX2 | Multi-select, drag to move, cut / copy / paste, duplicate | have | Ctrl and Shift click, Shift+arrows, Ctrl+A; copy, cut, paste, duplicate; drag to move, Ctrl to copy; one question for several files: `explorer.mjs`, `filesops.mjs`, `project.js`; `test/files.test.js`; `e2e/vscode-files.js` | done (C) |
| EX3 | Reveal in the system file manager, open in terminal, copy path | have | Reveal in the file manager, Open in terminal (starts in that folder), copy path, copy relative path: `explorer.mjs`; `e2e/vscode-terminal.js`, `e2e/vscode-files.js` | done (C, D) |
| EX4 | `files.exclude`, sort order, compact folders | have | `files.exclude` and `explorer.sortOrder` (folders first, mixed, files first, by type). Compact folders are not done (a folder with one child is shown as a level of its own) | done (C) |
| EX5 | Error and warning colours on files and folders | have | Red and amber names and a count on files and the folders around them: `explorer.mjs` `setProblems`; `e2e/vscode-files.js` | done (C) |
| EX6 | Compare two files, with clipboard, with saved | have | Select for compare, Compare with selected, compare two selected, compare two files, with the clipboard, with what is saved, and `--diff a b`: `compare.mjs`; `e2e/vscode-files.js` | done (C) |
| EX7 | Open recent | have | palette | |
| EX8 | Welcome page, getting started | have | The Welcome card (no folder open, or Help: Welcome): start, recent folders, keys; `workbench.startupEditor`: `welcome.mjs`; `e2e/vscode-workbench.js` | done (B) |
| EX9 | Drop files and folders from the system onto the window | have | Drop files or a folder on the window: `dropfiles.mjs`, preload `onDrop`; the plan is tested in `test/workbench.test.js`. The drop event itself comes from the system, so it is not driven by `e2e` | done (B) |
| EX10 | Command line: `code file:line`, `--diff`, `--goto` | have | `atelier file.js:12:5`, `--goto file:line:col`, `--diff a b` (opened by batch C): `src/main/cli.js`; `test/workbench.test.js`; `e2e/vscode-workbench.js` | done (B) |
| EX11 | Multi-root workspaces, `.code-workspace` | non-goal | N6 | |
| EX12 | Multiple windows | non-goal | N6 | |
| EX13 | External changes picked up | have | 2 s poll in `app.js` | |

## 5. Source control

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| SC1 | Stage, unstage, discard, commit, amend, stash, branches, tags, merge, rebase, cherry-pick, revert | have | `scm.mjs`, `git.js`, `gitpro.js` | |
| SC2 | Graph, file history, blame, compare, worktrees, bisect, submodules, patches, recovery, audit log | have | beyond VS Code core | |
| SC3 | Pull requests | have | GitHub, GitLab, Bitbucket (`pulls.js`) | |
| SC4 | Inline conflict resolution | have | `conflicts.mjs` | |
| SC5 | Quick diff: changed lines in the editor margin, with peek and revert | have | Margin marks against what git has staged (blue, green, red), click for the peek and Revert, `scm.diffDecorations`: `quickdiff.mjs`, `git.js` `baseText`; `test/quickdiff.test.js`; `e2e/vscode-scm.js` | done (A) |
| SC6 | Three-way merge editor | have | done (G): the merge editor: current and incoming side by side over an editable result, each conflict settled as current, incoming, both either way round or base, accept all, start over, next and previous, complete (saves and stages). Opened from the conflicts list in Source Control or `Merge conflict: open the merge editor`. `mergemodel.mjs`, `mergeeditor.mjs`, `test/mergeeditor.test.js`, `e2e/vscode-merge.js` |  |
| SC7 | Diff editor: inline or side by side, next change, stage or revert a range | partial | done (G) for the editor: `Git: Stage the changes in the selection` and `Git: Revert the changes in the selection` work on the lines under the cursor or selection (staging uses git's own hunks). The read-only diff view has no buttons for them. `test/quickdiff.test.js`, `e2e/vscode-scm.js` | non-goal (N21) for buttons in the diff view |
| SC8 | Rename branch, publish branch, set upstream, delete remote branch, checkout detached | have | done (G): rename (protected branches refused), publish to a remote (a choice when there are several), follow or stop following a remote branch, delete from the remote, check out a branch or tag with no branch; from the branch list's menu and the palette. `gitbranches.js`, `test/gitbranches.test.js`, `e2e/vscode-merge.js` |  |
| SC9 | Auto fetch | have | done (G): `git.autofetch` and `git.autofetchPeriod` (at least 30 s), only while the window is showing; not written to the audit log |  |

## 6. Terminal

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| TM1 | Integrated terminal, several sessions, links, copy and paste | have | `terminal.mjs` | |
| TM2 | Terminal on the canvas | have | beyond VS Code | |
| TM3 | Profiles / default shell, per-terminal shell choice | have | The shells the system lists and your own `terminal.profiles` (`name=program args`), a default (`terminal.defaultProfile`), a terminal with a profile, `terminal.env`: `src/main/shells.js`; `test/terminal.test.js`; `e2e/vscode-terminal.js` | done (D) |
| TM4 | Split terminal | have | Split terminal (Ctrl+Shift+5): up to four side by side in one tab: `terminal.mjs`; `e2e/vscode-terminal.js` | done (D) |
| TM5 | Rename terminal | have | Rename (double-click the tab, or the command), tab menu: split, rename, move to canvas, kill: `terminal.mjs`; `e2e/vscode-terminal.js` | done (D) |
| TM6 | Find in terminal | have | Ctrl+F in a terminal: next, previous, match case, regular expression, no-results message: `termfind.mjs`; `test/terminal.test.js`; `e2e/vscode-terminal.js` | done (D) |
| TM7 | Run selected text, run active file in terminal | have | Run the selected text (or the line), run the active file with the runner for its language, terminal in the file's folder, clear, kill all: `termfind.mjs`; `test/terminal.test.js`; `e2e/vscode-terminal.js` | done (D) |
| TM8 | Font, cursor and copy-on-select settings | have | `terminal.fontSize`, `terminal.fontFamily`, `terminal.cursorStyle`, `terminal.cursorBlinking`, `terminal.copyOnSelection` apply to open terminals at once: `terminal.mjs`; `e2e/vscode-terminal.js` | done (D) |
| TM9 | Shell integration (command marks, jump between commands) | non-goal | N13 | |
| TM10 | Terminal sessions that survive restart | non-goal | N13 | |

## 7. Debug and tasks

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| DB1 | Node debugger: breakpoints, step, stack, variables, evaluate | have | `debugger.js`, `debug.mjs` | |
| DB2 | Conditional breakpoints, logpoints, hit counts | have | done (F): from the margin menu (right-click) or commands; conditions, logpoints (`{expr}` in a message), hit counts (`3`, `>= 3`, `% 2`), disable. `breakpoints.js`, `debugspec.mjs`, `test/debugfeatures.test.js` against real Node, `e2e/vscode-debug.js` |  |
| DB3 | Watch expressions, set variable value, hover to evaluate | have | done (F): watch expressions, double-click a variable or property to change it, hover shows the value (evaluated without side effects) |  |
| DB4 | Exception breakpoints (all / uncaught) | have | done (F): Never / Uncaught / All, from the Breakpoints pane or `Debug: Choose when to stop for exceptions` |  |
| DB5 | Breakpoints list: enable, disable, remove all | have | done (F): Breakpoints pane lists them, turn each or all on and off, remove one or all |  |
| DB6 | `launch.json` configurations | have | done (F): `.vscode/launch.json` (JSONC) node `launch` and `attach` configurations: program, args, cwd, env, runtimeExecutable, runtimeArgs, stopOnEntry, skipFiles, `${workspaceFolder}`/`${file}` variables; `Debug: Select a configuration`; the page names a configuration and never sends what to run. Other types are named as unsupported |  |
| DB7 | Attach to a running Node process | have | done (F): `Debug: Attach to a program running with --inspect` (localhost only); stopping lets go and leaves the program running |  |
| DB8 | Other languages through the Debug Adapter Protocol | have | done (F): a Debug Adapter Protocol client (`dap.js`) with the same Debug window, breakpoints (conditions, logpoints, hit counts), watches, stepping, changing values and exception modes. Python (`debugpy`) and Go (Delve) are built in and were tried against the real adapters (`test/dap.test.js`; `e2e/vscode-dap.js` for Python); more through the `debugger.adapters` setting. The adapters themselves are not shipped (N19) |  |
| TK1 | Tasks from `package.json`, make, go, cargo, `.atelier/tasks.json` | have | `tasks.js` | |
| TK2 | `.vscode/tasks.json`, `dependsOn`, variables | have | done (F): `.vscode/tasks.json` (JSONC): shell, process and npm tasks, args, `options.cwd/env`, `group` with `isDefault`, `dependsOn` (dependencies run first, in order, one terminal), `${workspaceFolder}`, `${file}`, `${relativeFile}`, `${env:X}`; `${input:}` and `${command:}` are refused by name. `tasks.js`, `test/tasksjson.test.js` |  |
| TK3 | Problem matchers feeding the Problems panel | have | done (F): `$tsc`, `$eslint-stylish`, `$eslint-compact`, `$gcc`, `$go`, `$rustc`, `$python` and matchers written in the file (multi-line patterns, `location`, `fileLocation`, severity); problems replace the last ones of the same owner. Only files that exist are reported. `matchers.js`, `matcher.mjs`, `test/problemmatchers.test.js`, `e2e/vscode-tasks.js` |  |
| TK4 | Run Build Task (Ctrl+Shift+B), Run Test Task, terminate and restart task | have | done (F): Ctrl+Shift+B runs the default build task (or the only one, or asks), `Tasks: Run the test task`, terminate (Ctrl+C, then the terminal is closed if the task ignores it), restart, `Tasks: Configure tasks` makes a starting file. Parallel `dependsOn` runs in order instead |  |

## 8. Language features (from the language server)

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| LS1 | Diagnostics, completion, hover, signature, definition, references, rename, format, code actions, symbols, inlay hints, call hierarchy | have | `lsp.mjs` | |
| LS2 | Organize imports, fix all | have | Organize imports (Shift+Alt+O), remove unused imports, fix all: `lsp.mjs`; `e2e/vscode-language.js` | done (E) |
| LS3 | Document highlight, selection range, folding range, document links, linked editing | have | Document highlight, selection range, folding range, linked editing (by the syntax tree, for HTML and JSX tags; the server's own linked ranges are not used) | done (E) |
| LS4 | Code lens, semantic tokens | have | Code lens and semantic tokens: see NV15 and NV18 | done (E) |
| LS5 | Peek views | have | Peek views: see NV5 | done (E) |
| LS6 | Code actions that run a server command | have | Quick fixes that run a server command are listed, the command runs (only ones the server offered), and edits it asks for are applied: `src/main/lsp.js`; `test/lspfeatures.test.js` | done (E) |
| LS7 | Format on paste and on type | partial | Format on paste done; format on type not (N18) | non-goal (N18) |
| LS8 | Type hierarchy, go to declaration | partial | Go to declaration is done. Type hierarchy is not (N17) | non-goal (N17) |
| LS9 | Update imports when a file is renamed | have | Renaming a file in the explorer changes the imports of it (asks; `files.updateImportsOnMove`): `app.js`, `src/main/lsp.js`; `test/lspfeatures.test.js`; `e2e/vscode-language.js` | done (E) |

## 9. Workbench

| ID | Feature | Status | Evidence and what is missing | Plan |
|----|---------|--------|------------------------------|------|
| WB1 | Settings editor | have | Search, headings, a mark on what you changed, reset to default, `@modified`, only changed values are written: `settings.mjs`; `test/profile.test.js`; `e2e/vscode-workbench.js` | done (B) |
| WB2 | Settings as JSON, workspace settings | have | `user:settings.json` opens in an editor (comments allowed, checked on save, ignored entries named); a folder's `.vscode/settings.json` and `.atelier/settings.json` set editor and files settings, and nothing that runs a program: `store.js`; `test/workspace.test.js`, `test/profile.test.js` | done (B) |
| WB3 | Keyboard shortcuts editor | have | Search by command, key or by pressing a key; record a new key; several keys per command; a clash is shown; reset; `keybindings.json` in VS Code's format with `-command` removals and `when`: `keybindings.mjs`, `shortcuts.mjs`; `test/keybindings.test.js`; `e2e/vscode-workbench.js`. Chords (Ctrl+K Ctrl+S) are not supported | done (B) |
| WB4 | Colour themes | have | Ten built-in themes (Monokai, Solarized, Dracula, One Dark, GitHub, Nord, high contrast) and VS Code theme files (`colors` and `tokenColors`, no `include` or .tmTheme): `themes.mjs`, `theme.mjs`, `themecss.js`; `test/themes.test.js`; `e2e/vscode-workbench.js`. Theme colours reach every window through the palette in the style sheets; colours outside that palette (the red and green of a diff, the amber of a warning) stay as they are | done (B) |
| WB5 | File icon themes | partial | Material Icon Theme only; no choice of icon theme (the VS Code icon theme format needs font and SVG packs that come in extensions) | non-goal (N15) |
| WB6 | Zen mode, full screen, toggle UI parts | have | Zen mode (Escape twice leaves), full screen F11: `wbcommands.mjs`; `e2e/vscode-workbench.js` | done (B) |
| WB7 | Menu bar (File, Edit, Selection, View, Go, Run, Terminal, Help) | have | File, Edit, Selection, View, Go, Run, Terminal, Help, built from the commands, with their current keys: `menus.mjs`; `test/workbench.test.js`; `e2e/vscode-workbench.js` | done (B) |
| WB8 | Status bar | partial | Each card has its own clickable status line (position, selection, indentation, encoding, line ending, language: A); the branch is in Source Control, errors and warnings have a button in the toolbar, and messages show in the status line. There is no single bar along the bottom of the window | non-goal (N20) |
| WB9 | Notifications with history | have | Click the status line, or Notifications: Show earlier messages, to read what went by: `wbcommands.mjs`; `e2e/vscode-workbench.js` | done (B) |
| WB10 | Output panel and logs | have | Help: Open the log file (`user:logs/main.log`, read only), Export diagnostics, Developer tools | done (B) |
| WB11 | Accessibility: high contrast themes, accessibility help, screen reader mode | have | High contrast dark and light themes, Accessibility help, every command in the menus and palette; axe checks in `e2e/features.js`. A screen reader mode setting does not exist: the editor is CodeMirror's, which is built for them | done (B) |
| WB12 | Export and import settings, profiles | have | Export and import of settings, shortcuts and snippets as one file (VS Code Profiles and Sync, by file): `src/main/profile.js`; `test/profile.test.js`; `e2e/vscode-workbench.js` | done (B) |
| WB13 | Workspace Trust | have | ahead of VS Code (policy file) | |
| WB14 | Zoom in and out of the interface | have | Ctrl+= , Ctrl+- , Ctrl+0 zoom the whole window: `wbcommands.mjs`; `e2e/vscode-workbench.js` | done (B) |
| WB15 | Languages other than English | non-goal | N9 | |

## 10. Platform and ecosystem

| ID | Feature | Status | Notes |
|----|---------|--------|-------|
| PL1 | Extension marketplace, extension host, VS Code extensions | non-goal | N2 |
| PL2 | Remote SSH, WSL, Dev Containers, Codespaces, Tunnels | non-goal | N3 |
| PL3 | Settings Sync (Microsoft or GitHub account) | non-goal | N4. Export and import is in B |
| PL4 | Live Share | non-goal | N5 |
| PL5 | Copilot, chat, inline chat | non-goal | N1. AI help through the user's own CLI exists |
| PL6 | Notebooks (Jupyter) | non-goal for kernels | N7 |
| PL7 | Auto update, telemetry | non-goal | N8 |
| PL8 | Web version (vscode.dev) | non-goal | N14 |

## Ranking

Value is how often a person doing daily coding meets the gap. Cost is rough work in this code base.

| Batch | What | Value | Cost |
|-------|------|-------|------|
| A | Editor: quick open, go to line, navigation history, text commands, editor settings, bracket colours, sticky scroll, whitespace, rulers, status bar pickers, encodings, large files, quick diff gutter, user snippets, linked tag editing | very high | medium |
| B | Workbench: settings search and JSON, keyboard shortcuts editor, themes, menu bar, zen and full screen, welcome page, drag and drop, command line, logs, notifications, export and import, accessibility | high | medium |
| C | Search options, explorer file operations, compare, local history and timeline, image preview | high | medium |
| D | Terminal profiles, split, rename, find, run selection | high | low to medium |
| E | Language server features: highlights, selection range, folding, links, organize imports, peek, code lens, semantic tokens, linked editing, symbol breadcrumbs | medium to high | medium to high |
| F | Debugger depth, launch.json, `.vscode/tasks.json`, problem matchers | high | medium to high |
| G | Merge editor, git extras | medium | medium |

## Non-goals

Each is a thing Atelier will not match, with the reason. "Cannot" means it is outside what this project
can do; "not now" means it could be built but costs more than it returns, and is said plainly so it is not
mistaken for done.

| ID | Feature | Why not |
|----|---------|---------|
| N1 | Copilot, chat and inline completions | A Microsoft and GitHub service; there is no API to build on. The app offers AI help through the user's own `claude` or `cursor-agent` tool instead. |
| N2 | Extension marketplace and extension host | The Visual Studio Marketplace is licensed for Microsoft's products only. Running VS Code extensions needs the whole `vscode.*` API (thousands of members, a separate extension host process, webviews). That is a second product. What extensions are commonly used for is built in or configurable here: themes, snippets, language servers (`languageServers.commands`), tasks, debug configurations. |
| N3 | Remote SSH, WSL, Dev Containers, Codespaces, Tunnels | They need a server component installed on the remote side and a file system that is not the local disk. Every module here (`project.js`, git, search, language servers, tests, quality) reads the local disk directly. A terminal on the canvas can already `ssh` or `docker exec`. Cannot, without rewriting the file layer. |
| N4 | Settings Sync | A service run by Microsoft or GitHub. Settings and keyboard shortcuts export to and import from a file (batch B), which can be put in any synced folder. |
| N5 | Live Share | A Microsoft relay service. |
| N6 | Multi-root workspaces and multiple windows | Not now. The opened folder is one global in the main process, used by git, search, language servers, tests, quality, the debugger, tasks and the database view, and the main process sends events to the one window. Doing it right means making every one of them take a root and a window. Opening the parent folder of several projects covers most of what a `.code-workspace` is used for. |
| N7 | Jupyter notebooks with kernels | Running cells needs the Jupyter messaging protocol and kernel management (ZeroMQ), which the app does not ship. |
| N8 | Auto update and telemetry | Auto update needs signed builds and a release server (README: still to do). Telemetry is absent on purpose. |
| N9 | Language packs (translated interface) | The interface strings are written inline in about 16,000 lines; there is no string table to translate. Not now. |
| N10 | Find-in-selection and preserve case inside the single-file find panel | The panel is CodeMirror's own component; replacing it is a rewrite for a small gain. Search in files has preserve case. |
| N11 | Unicode confusable highlighting | Needs the Unicode confusables table (about 6,000 entries); low value outside security review. Control characters are already shown. |
| N12 | Search editor and multi-line search | Search runs line by line in the main process; multi-line needs a different engine. Not now. |
| N13 | Shell integration and sessions that survive restart | Injecting scripts into the user's shell start-up files is fragile and invasive; a running process cannot be re-attached after the app exits. |
| N14 | The browser version | Different runtime. |
| N15 | File icon themes (choice of icon set) | The VS Code icon-theme format points at font and SVG packs that come in extensions; there is one icon set here (Material Icon Theme). Not now. |
| N16 | Context lines around a search match | Search returns one line per match from the main process; showing neighbours needs a different result shape and layout in the results tree. Not now. |
| N17 | Type hierarchy | No language server this app starts offers it (TypeScript's does not), so it could not be tried against a real one. Call hierarchy is done. |
| N18 | Format on type | Few servers offer it and none that is started here was seen to; a request on every typed character on the main path of typing is a risk with nothing to try it on. Format on paste, on save and the whole-file and selection commands are done. |
| N19 | Debug adapters bundled, and browser debugging | The adapters (debugpy, Delve, others) come from the language's own tools or from VS Code extensions, so they are installed by the user, as language servers are; the app says how when one is missing. Debugging a page in the browser card or in Chrome/Edge needs the Chrome DevTools protocol of those targets wired to the preview card and is not built. |
| N20 | One status bar along the bottom of the window | The window is a canvas of cards, so what VS Code puts in one bar sits where it belongs: position, selection, indentation, encoding, line ending and language in each card's own clickable status line; the branch in Source Control; errors and warnings behind a toolbar button; messages in the status line. Moving them would take them away from the card they describe. |
| N21 | Stage and revert buttons inside the read-only diff view | The diff view is for reading and has no edit state to act on. The same work is done from the editor on the lines under the selection (Git: Stage / Revert the changes in the selection), which covers what a person does with those buttons. |
