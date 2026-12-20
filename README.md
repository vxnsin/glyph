# glyph

› every glyph counts.

glyph is a code editor for Windows with a Rust core (Tauri) and a CodeMirror 6 front end. It looks like [vensin.dev](https://vensin.dev): black background, one red accent, JetBrains Mono, ASCII effects. It installs VS Code extensions from Open VSX and runs them in a separate Node process that provides the `vscode` API.

![editor](docs/screenshots/editor.jpg)

| | |
|---|---|
| ![start screen](docs/screenshots/start.jpg) | ![source control](docs/screenshots/git.jpg) |
| start screen on a plain launch | source control with GitHub |
| ![extension page](docs/screenshots/extension-page.jpg) | ![discord settings](docs/screenshots/settings-discord.jpg) |
| every extension opens as its own tab | Discord presence settings with a live preview |

The screenshots were taken in the desktop app.

## What it does

- Opens folders and files, with tabs, a file tree using Material icons, editing, saving and a command palette (`ctrl+shift+p`, `ctrl+p` for files, `:` for a line).
- Highlights code with TextMate grammars, using the engine VS Code uses. Grammars for more than 30 languages ship with it.
- Searches and replaces across the whole folder (`ctrl+shift+f`) with match case, whole word, regular expressions (`$1` in the replacement) and include/exclude globs. The search runs in the Rust core, skips `.git`, `node_modules`, `target`, `dist` and binary files, and reads unsaved text from open files. Replacing changes open files in the editor, where you can undo it, and writes closed files straight to disk.
- Splits the editor in two (`ctrl+\`, or "open to the side" on a tab). Both sides can show the same file and stay in sync; each side keeps its own undo history.
- Has a terminal (`` ctrl+` ``) backed by a real pty that runs your default shell.
- Includes a source control view: changes, staging, commits, pull and push, plus a link to the GitHub repo.
- Offers IntelliSense through language servers: completion, hover, diagnostics, go to definition and formatting. When you open a file whose server is missing, a popup in the bottom right offers to install it. That popup has install and ignore buttons and a "don't remind me" box, and it can be closed.
- Comes with 11 color themes and works with any VS Code color or icon theme from Open VSX.
- Shows what you're working on in Discord (Rich Presence). Every line of the presence can be edited with placeholders, and the settings page shows a live preview.
- Adds "open with glyph" to the Explorer context menu for files, folders and folder backgrounds. The installer also registers glyph for "Open with", so it can be the default app for code files. Opening a second file sends it to the window that is already open.
- Opens to a start screen only on a plain launch. Started with a file or folder, it goes straight to the editor.
- Updates itself from GitHub Releases. It checks on start and once a day; installing can happen without asking, but glyph always asks before it restarts.

## Install and run

From source you need:

- Rust (stable). On Windows that means the MSVC toolchain with the "Desktop development with C++" build tools.
- Node.js 18 or newer. The extension host is a Node process, so `node` has to be on `PATH` when glyph runs. npm is also used to install language servers.
- WebView2, which comes with Windows 11. See the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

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
npm run tauri build                              # NSIS installer in src-tauri/target/release/bundle
cargo test --manifest-path src-tauri/Cargo.toml
node scripts/host-smoke.mjs <unpacked extension>...   # runs extensions headless, see below
```

glyph keeps its settings in `~/.glyph/settings.json`, installed extensions in `~/.glyph/extensions/` and language servers installed through npm in `~/.glyph/servers/`. The settings page (`ctrl+,`) edits all of it, including the settings that extensions contribute.

### Explorer integration

The installer adds "open with glyph" for files, folders and the empty space inside a folder, and it registers file types for "Open with". When glyph runs from source, the toggle under settings › windows writes the same context menu entries (current user only, no admin rights). Uninstalling removes them.

### Releases and auto-update

`.github/workflows/release.yml` builds the installer when a `v*` tag is pushed, signs the update bundle and publishes a GitHub release with `latest.json`. The updater reads that file.

Before the first release:

1. Make the repository public. GitHub only serves release files of private repos to signed-in users, so the updater can't see them otherwise.
2. Add two repository secrets: `TAURI_SIGNING_PRIVATE_KEY` with the contents of `~/.tauri/glyph.key`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, left empty. The key stays out of the repo. Without it, nobody can publish an update that glyph will accept.
3. Raise the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then `git tag v0.2.0 && git push --tags`.

## Architecture

```
┌──────────────────────────── tauri window ─────────────────────────────┐
│  web ui (typescript, codemirror 6, xterm.js)                          │
│  tabs · tree · palette · panel · settings · textmate highlighting     │
└──────────────┬───────────────────────────────────────┬────────────────┘
               │ invoke / events                       │ json lines (relayed)
┌──────────────┴──────────────── rust core ────────────┴────────────────┐
│  docs (ropey)  fs  pty  lsp client  ext manager  git  discord  shell  │
└───────┬─────────────────────────┬──────────────────────────┬──────────┘
        │ stdio, content-length    │ stdio, json lines        │ unzip .vsix
   language servers          node extension host        ~/.glyph/extensions
   (rust-analyzer, …)        require("vscode") → shim
```

Why it's built this way:

- **Tauri with a web UI.** The look comes from a website: CSS custom properties, `color-mix()`, stepped animations, an ASCII plasma drawn into `<pre>` elements. A web view gets all of that for free. With a native Rust UI (egui, iced) the style would have to be rebuilt by hand, and some font rendering detail would be lost. Tauri keeps the binary small and gives the Rust side direct access to processes and files.
- **The rope lives in Rust.** Every edit in CodeMirror goes to the core as a change set (UTF-16 offsets, the unit CodeMirror and LSP both use). The core applies it to a `ropey` rope. That rope is what gets saved, and it's what language servers and the extension host see. CodeMirror is the view and the input layer. Conversion between char indices, UTF-16 offsets and LSP positions happens in one place (`src-tauri/src/docs.rs`, with tests).
- **Highlighting with vscode-textmate.** Extensions ship TextMate grammars, and the only way to read them faithfully is the engine VS Code uses: `vscode-textmate` with Oniguruma compiled to WASM. Tokens become CodeMirror decorations with one CSS class per theme color, so switching themes swaps a stylesheet. glyph caches the rule stack for each line, so an edit only re-tokenizes from the changed line down.
- **Themes drive the whole UI.** A VS Code color theme sets the token colors plus a few base colors (`--mo-bg`, `--mo-fg`, `--mo-accent`, the selection). Every grey and accent shade comes from those through `color-mix()`, the way the [mosaic](#credits) component library does it. A theme therefore recolors the title bar, the palette and the menus too.
- **The extension host is plain Node.** Extensions are CommonJS modules that call `require("vscode")`. The host hooks Node's module loader and hands them a shim. It talks to the UI with JSON lines over stdio, and the Rust core starts it and relays the messages. Document open, change and close events come straight from the core, so the host always matches the rope. A crashing extension takes down the host process, not the editor.
- **LSP in Rust, not through extensions.** Most language extensions start their server through `vscode-languageclient`, which needs a large part of the API. glyph has its own small LSP client in the core instead (`src-tauri/src/lsp.rs`) and a catalog of servers (`src/lsp.ts`). A server starts when a file of its language opens. If it exits, pending requests fail right away with the last lines it wrote to stderr.

### Repository layout

```
src/              web ui: editor.ts, textmate.ts, theme.ts, exthost.ts, lsp.ts, presence.ts, updater.ts, ui/*
src-tauri/src/    rust core: docs.rs, fs.rs, pty.rs, lsp.rs, exthost.rs, extensions.rs, git.rs, discord.rs, shell.rs, search.rs
exthost/src/      extension host: host.ts, api.ts (the vscode shim), types.ts, documents.ts
extensions/       built-in extensions: themes, icon theme, grammars
scripts/          icon and theme generators, fetch-builtins.mjs, headless extension smoke test
```

## Language servers

glyph looks for a server on `PATH` first, then in `~/.glyph/servers`. The install button runs the command shown below in the terminal panel, waits until the server can be found and then starts it.

| Language | Server | Installed with |
|---|---|---|
| TypeScript, JavaScript | typescript-language-server (with TypeScript 6; a folder's own `typescript` wins if it has one) | npm |
| HTML / CSS, SCSS, Less / JSON | vscode-langservers-extracted | npm |
| Python | pyright | npm |
| YAML | yaml-language-server | npm |
| Shell | bash-language-server | npm |
| Vue, Svelte, Astro | @vue/language-server, svelte-language-server, @astrojs/language-server | npm |
| PHP | intelephense | npm |
| Dockerfile | dockerfile-language-server-nodejs | npm |
| Prisma, SQL | @prisma/language-server, sql-language-server | npm |
| Rust | rust-analyzer | `rustup component add rust-analyzer` |
| Go | gopls | `go install` |
| C, C++ | clangd | `winget install LLVM.LLVM` |
| TOML | taplo | `cargo install` |
| C# | csharp-ls | `dotnet tool install` |
| Ruby | ruby-lsp | `gem install` |
| Dart, Lua, Zig, Java, Kotlin, Elixir, Swift, Nix | dart, lua-language-server, zls, jdtls, kotlin-language-server, elixir-ls, sourcekit-lsp, nil | the popup says where to get it |

Each entry can be overridden under `lsp.servers` in settings.

Tested in the desktop app: rust-analyzer (hover on `ropey::Rope` shows its docs) and typescript-language-server, installed from the popup with npm, then started automatically, with hover showing types.

## VS Code extensions

Extensions install from a `.vsix` file or from [Open VSX](https://open-vsx.org), through the extensions view on the left. Clicking an extension opens its page as a tab with the README, version, downloads, license and what it contributes. The Microsoft marketplace isn't used, because its terms only allow Microsoft's own products.

### Bundled

| Extension | What it adds |
|---|---|
| `vensin.glyph-theme` | the glyph themes: crimson (default), phosphor, paper |
| Dracula, One Dark Pro, Tokyo Night, Catppuccin, Nord, GitHub, Gruvbox, Rosé Pine | color themes, all MIT, from Open VSX |
| `pkief.material-icon-theme` | file and folder icons |
| VS Code's language extensions (MIT, Microsoft) | grammars and language configuration for Rust, TypeScript, JavaScript, JSON, Markdown, CSS, SCSS, Less, HTML, Python, YAML, Go, C/C++, C#, Java, PHP, Ruby, Lua, Dart, Swift, Shell, PowerShell, Batch, Docker, SQL, Make, Perl, R, F#, Groovy, INI, XML, diff, log |
| `glyph-languages` | language ids for Vue, Svelte, Astro, TOML, Zig, Prisma, Kotlin, Elixir and Nix, so their servers can attach |

`node scripts/fetch-builtins.mjs` downloads these again from Open VSX.

### Tested

| Extension | Kind | Result |
|---|---|---|
| `dracula-theme.theme-dracula` | color theme | installed from Open VSX in the desktop app; the editor and UI switched to it |
| `Tyriar.sort-lines` 1.12.0 | commands, configuration | installed from Open VSX in the desktop app; "sort lines (reverse)" produced the right order. The headless smoke test also passes for `sortLines`, `sortLinesUnique` and `sortLinesLineLength` |
| `wmaurer.change-case` 1.0.0 | commands, quick pick | snake, pascal and constant case work on selections in the headless smoke test |
| VS Code's language extensions | grammars, language config | highlighting checked for Rust, TypeScript and Markdown; comment toggling and bracket pairs come from their `language-configuration.json` |

The smoke test (`scripts/host-smoke.mjs`) starts the real extension host, plays the editor's side of the protocol, runs the commands and compares the resulting text:

```sh
node scripts/host-smoke.mjs path/to/Tyriar.sort-lines-1.12.0/extension path/to/wmaurer.change-case-1.0.0/extension
```

### API coverage

Supported means it behaves like VS Code for the common cases. Partial means it exists, with the gaps listed.

| Area | State | Notes |
|---|---|---|
| Activation | supported | `*`, `onStartupFinished`, `onCommand`, `onLanguage`, `workspaceContains`, implicit activation from contributed commands and languages |
| `contributes` | partial | languages, grammars (with injections and embedded languages), color and icon themes, snippets, commands, keybindings, `editor/context` menus, configuration (shown on the settings page). Not read: views, viewsContainers, debuggers, taskDefinitions, walkthroughs, semantic token rules |
| `commands` | supported | register, registerTextEditorCommand, execute (also editor commands like `workbench.action.files.save`), getCommands, `setContext` |
| `window` | partial | messages with buttons, quick pick (single), input box, status bar items, output channels (incl. log channels), activeTextEditor and its events, showTextDocument, withProgress (status bar only), createTerminal/sendText. Missing: webviews, tree views, decorations, multi-select quick pick UI, notifications with progress |
| `TextEditor` | partial | selections, edit(), insertSnippet, revealRange. `setDecorations` is a no-op |
| `workspace` | partial | workspaceFolders, textDocuments, open/change/save/close events, getConfiguration (get/has/inspect/update), openTextDocument, applyEdit (open and closed files), fs, findFiles (glob subset), asRelativePath. File watchers never fire. No content or file system providers |
| `languages` | partial | completion, hover, definition and document formatting providers, diagnostic collections, getLanguages, match. Missing: code actions, code lens, rename, references, symbols, signature help, semantic tokens, inlay hints, folding ranges |
| `vscode-languageclient` | not supported | extensions that start their language server this way fail to activate. glyph's own LSP client covers those languages instead |
| `env` | partial | clipboard, appName, machineId, shell. `openExternal` opens web and mail links in the browser and copies anything else |
| `extensions` | supported | getExtension, all, exports of activated extensions |
| debug, tasks, scm, tests, notebooks, comments, authentication | missing | calls return inert stubs |
| Web extensions (`browser` entry only) | not supported | their contributions (themes, grammars) still load, their code doesn't run |

Anything the shim doesn't implement goes through a proxy. The call returns something harmless, gets logged under output › extension host, and the extensions view lists it under "api gaps hit". One missing function doesn't kill an extension's whole `activate()`.

## Keys

| Key | Action |
|---|---|
| `ctrl+p` | go to file |
| `ctrl+shift+p` | commands (`>`), `:` for go to line |
| `ctrl+o` | open folder |
| `ctrl+s` / `ctrl+w` | save / close |
| `ctrl+\` / `ctrl+1` / `ctrl+2` | split editor / focus left / focus right |
| `` ctrl+` `` | terminal |
| `ctrl+b` / `ctrl+j` | sidebar / panel |
| `ctrl+shift+e` / `ctrl+shift+f` / `ctrl+shift+g` / `ctrl+shift+x` | files / search / source control / extensions |
| `alt+1` / `alt+2` | editor / settings |
| `ctrl+,` | settings |
| `ctrl+k t` | color theme |
| `f12`, `ctrl+click` | go to definition |
| `shift+alt+f` | format document |

Right-click opens glyph's own menu. Shift+right-click gives the native one.

## Not done yet

- Multi-root workspaces, more than two editor sides.
- The API areas marked missing above, `vscode-languageclient` most of all.
- Semantic highlighting.
- Code signing for the installer, so Windows SmartScreen doesn't warn on first run.
- macOS and Linux builds. The code is cross-platform, but the explorer integration, the release workflow and the tests only cover Windows.

## Credits

The look comes from vensin.dev and its component library mosaic. `src/styles/mosaic.css` and `src/fx/` are copied from mosaic. The bundled `extensions/vscode.*` folders are VS Code's built-in language extensions, MIT licensed by Microsoft (see `LICENSE-vscode.txt` in each folder). The bundled themes and the Material icon theme keep their own MIT licenses in their folders. All of them were downloaded from Open VSX.

made with ♥ by [vensin](https://vensin.dev)

## License

MIT
