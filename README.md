# glyph

A code editor with a terminal look that runs VS Code extensions. The core is Rust (Tauri), the UI is CodeMirror 6 styled like [vensin.dev](https://vensin.dev): black, a red accent, JetBrains Mono, ASCII effects. Extensions run in a separate Node process that provides the `vscode` API.

![editor](docs/screenshots/editor.jpg)

| | |
|---|---|
| ![palette](docs/screenshots/palette.jpg) | ![phosphor theme and extensions view](docs/screenshots/phosphor-extensions.jpg) |
| command palette (rofi style) | phosphor theme, extensions view |

![welcome screen](docs/screenshots/welcome.jpg)

> The screenshots come from the browser preview (`npm run dev` without Tauri), which runs the real UI on a small in-memory demo folder. The terminal and the extension host need the desktop app.

## Status

Version 0.1. It opens folders and files, edits, saves, highlights with TextMate grammars, switches themes, has a file tree, tabs, a command palette, a terminal panel and an extensions view with Open VSX search. The extension host runs real extensions from Open VSX, but the `vscode` API is only partly there. See the [compatibility section](#vs-code-extensions) for what works and what doesn't.

So far the UI has been checked in the browser preview and the extension host headlessly with real extensions. The full desktop build (Rust core, terminal, language servers) hasn't been run end to end yet.

## Install and run

You need:

- Rust (stable). On Windows that means the MSVC toolchain with the "Desktop development with C++" build tools.
- Node.js 18 or newer. The extension host is a Node process, so `node` has to be on `PATH` when glyph runs.
- WebView2 on Windows (preinstalled on Windows 11), WebKitGTK on Linux. See the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
git clone https://github.com/vxnsin/glyph.git
cd glyph
npm install
npm start          # builds the extension host, then runs `tauri dev`
```

Other scripts:

```sh
npm run dev        # UI only, in the browser, with demo files (no rust needed)
npm run typecheck  # tsc for the UI and for the extension host
npm run tauri build
cargo test --manifest-path src-tauri/Cargo.toml
node scripts/host-smoke.mjs <unpacked extension>...   # runs extensions headless, see below
```

Settings live in `~/.glyph/settings.json`, installed extensions in `~/.glyph/extensions/`.

## Architecture

```
┌──────────────────────────── tauri window ─────────────────────────────┐
│  web ui (typescript, codemirror 6, xterm.js)                          │
│  tabs · tree · palette · panel · statusbar · textmate highlighting    │
└──────────────┬───────────────────────────────────────┬────────────────┘
               │ invoke / events                       │ json lines (relayed)
┌──────────────┴──────────────── rust core ────────────┴────────────────┐
│  docs (ropey)   fs   pty (portable-pty)   lsp client   ext manager    │
└───────┬─────────────────────────┬──────────────────────────┬──────────┘
        │ stdio, content-length    │ stdio, json lines        │ unzip .vsix
   language servers          node extension host        ~/.glyph/extensions
   (rust-analyzer, …)        require("vscode") → shim
```

Why it's built this way:

- **Tauri with a web UI.** The look comes from a website: CSS custom properties, `color-mix()`, stepped animations, an ASCII plasma drawn into `<pre>` elements. A web view gets all of that for free. A native Rust UI (egui, iced) would have meant rebuilding the style by hand and losing font rendering details. Tauri keeps the binary small and gives the Rust side direct access to processes and files.
- **The rope lives in Rust.** Every edit in CodeMirror goes to the core as a change set (UTF-16 offsets, the same unit CodeMirror and LSP use). The core applies it to a `ropey` rope, which is what gets saved and what language servers and the extension host see. CodeMirror is the view and the input layer. Conversion between char indices, UTF-16 offsets and LSP positions happens in one place (`src-tauri/src/docs.rs`, with tests).
- **Highlighting with vscode-textmate.** Extensions ship TextMate grammars, and the only way to read them faithfully is the engine VS Code uses: `vscode-textmate` with Oniguruma compiled to WASM. Tokens become CodeMirror decorations with one CSS class per theme color, so switching themes swaps a stylesheet. Rule stacks are cached per line, so an edit only re-tokenizes from the changed line down.
- **Themes drive the whole UI.** A VS Code color theme sets the token colors plus five base tokens (`--mo-bg`, `--mo-fg`, `--mo-accent`, …). Every grey and accent shade is derived from those with `color-mix()`, the same way the [mosaic](#credits) component library does it, so a theme also recolors the title bar, the palette and the context menu.
- **The extension host is plain Node.** Extensions are CommonJS modules that call `require("vscode")`. The host hooks Node's module loader and hands them a shim. It talks to the UI with JSON lines over stdio. The Rust core starts it and relays messages. Document open/change/close events go straight from the core, so the host always matches the rope. A crashing extension takes down the host process, not the editor.
- **LSP in Rust, not through extensions.** Most language extensions start their server via `vscode-languageclient`, which needs a large part of the API. glyph has its own small LSP client in the core instead (`src-tauri/src/lsp.rs`). Servers are configured in settings and start when a file of that language opens, if the command is on `PATH`. Completion, hover, diagnostics, go to definition and formatting are wired up.

### Repository layout

```
src/              web ui: editor.ts, textmate.ts, theme.ts, exthost.ts, lsp.ts, ui/*
src-tauri/src/    rust core: docs.rs, fs.rs, pty.rs, lsp.rs, exthost.rs, extensions.rs
exthost/src/      extension host: host.ts, api.ts (the vscode shim), types.ts, documents.ts
extensions/       built-in extensions: glyph themes + VS Code's language basics
scripts/          icon generator, headless extension smoke test
```

## VS Code extensions

Extensions install from a `.vsix` file or from [Open VSX](https://open-vsx.org) (search box in the extensions view, or "install from open vsx by id" in the palette). The Microsoft marketplace isn't used; its terms only allow Microsoft's own products.

### Tested

| Extension | Kind | Result |
|---|---|---|
| `vscode.rust`, `vscode.typescript`, `vscode.javascript`, `vscode.json`, `vscode.markdown`, `vscode.css`, `vscode.html`, `vscode.python`, `vscode.yaml`, `vscode.go`, `vscode.cpp`, `vscode.shellscript`, `vscode.powershell`, `vscode.ini`, `vscode.xml` (from Open VSX, bundled) | grammars, language config, snippets | highlighting checked for Rust and TypeScript in the browser preview; comment toggling and bracket pairs come from their `language-configuration.json` |
| `vensin.glyph-theme` (bundled) | color themes | crimson, phosphor and paper switch the editor and the UI |
| `Tyriar.sort-lines` 1.12.0 | commands, configuration | `sortLines`, `sortLinesUnique` and `sortLinesLineLength` produce the right edits in the headless smoke test |
| `wmaurer.change-case` 1.0.0 | commands, quick pick | snake, pascal and constant case work on selections in the headless smoke test |

The smoke test (`scripts/host-smoke.mjs`) starts the real extension host, plays the editor's side of the protocol, runs the commands and compares the resulting text:

```sh
node scripts/host-smoke.mjs path/to/Tyriar.sort-lines-1.12.0/extension path/to/wmaurer.change-case-1.0.0/extension
```

### API coverage

Supported means it behaves like VS Code for the common cases. Partial means it exists, with the gaps listed.

| Area | State | Notes |
|---|---|---|
| Activation | supported | `*`, `onStartupFinished`, `onCommand`, `onLanguage`, `workspaceContains`, implicit activation from contributed commands and languages |
| `contributes` | partial | languages, grammars (with injections and embedded languages), themes, snippets, commands, keybindings, `editor/context` menus, configuration defaults. Not read: views, viewsContainers, debuggers, taskDefinitions, walkthroughs, icon themes, semantic token rules |
| `commands` | supported | register, registerTextEditorCommand, execute (also editor commands like `workbench.action.files.save`), getCommands, `setContext` |
| `window` | partial | messages with buttons, quick pick (single), input box, status bar items, output channels (incl. log channels), activeTextEditor and its events, showTextDocument, withProgress (status bar only), createTerminal/sendText. Missing: webviews, tree views, decorations, multi-select quick pick UI, notifications with progress |
| `TextEditor` | partial | selections, edit(), insertSnippet, revealRange. `setDecorations` is a no-op |
| `workspace` | partial | workspaceFolders, textDocuments, open/change/save/close events, getConfiguration (get/has/inspect/update), openTextDocument, applyEdit (open and closed files), fs, findFiles (glob subset), asRelativePath. File watchers never fire. No content or file system providers |
| `languages` | partial | completion, hover, definition and document formatting providers, diagnostic collections, getLanguages, match. Missing: code actions, code lens, rename, references, symbols, signature help, semantic tokens, inlay hints, folding ranges |
| `vscode-languageclient` | not supported | extensions that start their language server this way fail to activate. Configure the server under `lsp.servers` instead |
| `env` | partial | clipboard, appName, machineId, shell. `openExternal` copies the link instead of opening it |
| `extensions` | supported | getExtension, all, exports of activated extensions |
| debug, tasks, scm, tests, notebooks, comments, authentication | missing | calls return inert stubs |
| Web extensions (`browser` entry only) | not supported | their contributions (themes, grammars) still load, their code doesn't run |

Anything the shim doesn't implement goes through a proxy. The call returns something harmless, gets logged under output › extension host, and shows up in the extensions view as "api gaps hit". One missing function doesn't kill an extension's whole `activate()`.

## Keys

| Key | Action |
|---|---|
| `ctrl+p` | go to file |
| `ctrl+shift+p` | commands (`>`), `:` for go to line |
| `ctrl+o` | open folder |
| `ctrl+s` / `ctrl+w` | save / close |
| `` ctrl+` `` | terminal |
| `ctrl+b` / `ctrl+j` | sidebar / panel |
| `ctrl+shift+x` | extensions |
| `ctrl+k t` | color theme |
| `f12`, `ctrl+click` | go to definition |
| `shift+alt+f` | format document |
| `ctrl+,` | settings.json |

Right-click opens glyph's own menu. Shift+right-click gives the native one.

## Not done yet

- Split editors, a search panel across files, git integration.
- Multi-root workspaces.
- The API areas marked missing above, `vscode-languageclient` most of all.
- Icon themes and semantic highlighting.
- Signed installers and auto-update.

## Credits

The look comes from vensin.dev and its component library mosaic. `src/styles/mosaic.css` and `src/fx/` are copied from mosaic. The bundled `extensions/vscode.*` folders are VS Code's built-in language extensions, MIT licensed by Microsoft (see `LICENSE-vscode.txt` in each folder), downloaded from Open VSX.

## License

MIT
