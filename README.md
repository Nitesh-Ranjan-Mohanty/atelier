# Canvas Editor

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
- Open editors (top of the explorer) lists every card; click to jump to it, middle-click to close.
- Explorer: git status, right-click for new, rename, trash and copy path; arrows, F2 and Del work from
  the keyboard. Delete only ever moves to the trash.
- Drag the background to pan; Ctrl + scroll over the background or an editor to zoom.
- Code cards: breadcrumbs, minimap, status line; Ctrl+F finds. Double-click the tab bar to maximize.
- Ctrl+S saves. Lines show imports between open files (JS/TS/CSS relative imports, Go packages).
- Ctrl+` opens the terminal; clicking an address in it opens a preview card. Ctrl+Shift+C and V copy and
  paste.
- A terminal can also float on the canvas (terminal button above it, or the float button on a panel
  tab), and move back without restarting its shell. Closing its card stops the shell.
- "+ Browser" adds a preview. Tick "on save" for servers without hot reload.
- The layout is remembered per folder.

## Test

    npm test       # file safety and import graph
    npm run e2e    # drives the real app, needs a display

## Not built yet

Search across files, language server (errors, go to definition), installers,
snapshots for off-screen cards.
