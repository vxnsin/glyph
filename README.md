<p align="center">
  <img src="docs/wordmark.svg" alt="glyph" width="760">
</p>

<p align="center">
  <b>every glyph counts.</b><br>
  A code editor for Windows and macOS with a terminal look. It runs VS Code extensions.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-windows%20%7C%20macos-000?style=flat-square&labelColor=000&color=ff2a2a" alt="platform: windows | macos">
  <img src="https://img.shields.io/badge/core-rust%20%2B%20tauri%202-000?style=flat-square&labelColor=000&color=ff2a2a" alt="core: rust + tauri 2">
  <img src="https://img.shields.io/badge/extensions-open%20vsx-000?style=flat-square&labelColor=000&color=ff2a2a" alt="extensions: open vsx">
  <img src="https://img.shields.io/badge/license-MIT-000?style=flat-square&labelColor=000&color=ff2a2a" alt="license: MIT">
</p>

<p align="center">
  <a href="#install">install</a> ·
  <a href="#features">features</a> ·
  <a href="#vs-code-extensions">extensions</a> ·
  <a href="#language-servers">language servers</a> ·
  <a href="#keys">keys</a> ·
  <a href="#how-it-works">how it works</a>
</p>

![glyph with a rust file open](docs/screenshots/editor.jpg)

glyph has a Rust core (Tauri) and a CodeMirror 6 front end, and it borrows its look from [vensin.dev](https://vensin.dev): black background, one red accent, JetBrains Mono, ASCII effects. Extensions come from Open VSX and run in a separate Node process that provides the `vscode` API.

| | |
|---|---|
| ![start screen](docs/screenshots/start.jpg) | ![source control](docs/screenshots/git.jpg) |
| start screen on a plain launch | source control with GitHub |
| ![extension page](docs/screenshots/extension-page.jpg) | ![discord settings](docs/screenshots/settings-discord.jpg) |
| every extension opens as its own tab | Discord presence with a live preview |

## Install

Download `glyph_<version>_x64-setup.exe` from [Releases](https://github.com/vxnsin/glyph/releases) and run it. The setup is glyph's own installer, in the same black-and-red terminal style as the editor. It installs to `%LOCALAPPDATA%\glyph` for the current user, so you don't need admin rights (the one exception is the Windows 11 menu entry, see [Windows](#windows)), and asks whether you want a desktop shortcut, the "Open with glyph" Explorer entries and the file type registrations. The setup isn't code-signed, so SmartScreen will warn you the first time. Click "More info", then "Run anyway".

On macOS, download `glyph_<version>_universal.dmg` and drag glyph into Applications. It runs natively on Apple silicon and Intel Macs. The app isn't notarized, so macOS refuses to open it the first time. Run this once:

```sh
xattr -dr com.apple.quarantine /Applications/glyph.app
```

To remove glyph on Windows, go to Settings › Apps, or run `uninstall.exe` in the install folder. Your settings and extensions in `~/.glyph` stay unless you tick the box to delete them. On macOS, move glyph from Applications to the Trash.

glyph updates itself from GitHub Releases. It checks when it starts and once a day after that. When a new version is out, a panel shows its changelog. glyph checks the download against its release key before installing it, then saves your files and closes. On Windows the setup swaps the files, on macOS the app bundle is replaced, and glyph starts again. With `update.autoInstall` on, the download starts by itself, but glyph still asks before restarting.

Extensions run in Node, so `node` (18 or newer) has to be on `PATH`. Language servers installed through glyph use npm.

## Features

### Editing

- Folders and files with tabs, a file tree with Material icons, and a command palette (`ctrl+shift+p`, `ctrl+p` for files, `:` for a line).
- Highlighting with TextMate grammars, using the same engine as VS Code. Grammars for more than 30 languages ship with glyph.
- Split editor (`ctrl+\`, or "open to the side" on a tab). Both sides can show the same file and stay in sync, and each side has its own undo history.
- Search and replace across the folder (`ctrl+shift+f`) with match case, whole word, regex (`$1` in the replacement) and include/exclude globs. The search runs in the Rust core. It skips `.git`, `node_modules`, `target`, `dist` and binary files, and it reads unsaved text from open files. Replacing edits open files in the editor, where you can undo it, and writes closed files straight to disk.

### Files that aren't text

- Images (PNG, JPEG, GIF, WebP, BMP, ICO, SVG) open in a viewer with zoom (`ctrl` + wheel), fit to tab and 1:1. The bar shows the file size and pixel dimensions. An SVG can switch to its source, and "edit" opens it in the editor with a live preview beside it that redraws as you type (`ctrl+k v` toggles it). If the markup breaks mid-edit, the preview keeps the last version that rendered.
- Markdown files get a live preview beside the editor (`ctrl+k v`, the "preview" button or the context menu). It follows your scrolling, colours code blocks with your theme, shows local pictures and opens links to other files in glyph. "full" hides the text. Scripts in the file never run.
- Audio (MP3, WAV, OGG, FLAC, M4A) and video (MP4, WebM, and MOV when WebView2 can decode it) play in a small player with a seek bar and volume. The file streams from disk, so big files open right away.
- ZIP, JAR, VSIX, TAR and TAR.GZ archives open as a list of entries with size and date, and folders expand in place. Clicking a text or image entry shows a read-only preview. "Extract here" unpacks into a folder named after the archive, "extract to…" asks for a folder, and the context menu of an entry or folder unpacks just that part. A progress bar with a cancel button shows how far it got. Entries whose path would land outside the target folder, and links, are skipped and listed afterwards. The Rust core reads and unpacks the archive.
- `.exe`, `.msi`, `.bat` and `.cmd` files get an info page with the size and the version info stored in the file. glyph never starts them by itself; "run…" asks first.
- PDFs open in the webview's own PDF viewer, which has zoom, page navigation and search. The bar above it opens the file in its default app or shows it in Explorer.
- Other binary files get a page with size and type and the same two buttons. A file with an unknown extension is checked for binary content before glyph opens it as text.

### Code intelligence

- Completion, hover, diagnostics, go to definition and formatting through language servers.
- If you open a file and its server is missing, a popup offers to install it. You can ignore it or tell it not to ask again.
- Settings › language servers lists the servers you have installed. Search it to find any of the 324 servers in the catalog by name or language, and install one with a click.

### Tools

- A terminal (`` ctrl+` ``) on a real pty that runs your default shell.
- Source control: changes, staging, commits, pull and push, plus a link to the GitHub repo and the commit graph.
- 11 color themes built in. Any VS Code color or icon theme from Open VSX works too.
- Discord Rich Presence. You can edit every line of it with placeholders, and the settings page shows a live preview.

### GitHub

- Sign in from the GitHub view. glyph shows a code from GitHub's device flow, opens github.com/login/device and waits until you approve it. If you are already logged in with the `gh` CLI, glyph can use that login instead. The token is kept in the Windows Credential Manager or the macOS keychain, never in `settings.json`. The web view never sees it, because every API call goes through the Rust core.
- The GitHub view shows the repo of the open folder: stars, forks, branches, releases, and the latest run of each workflow on your current branch.
- Inline blame puts the author, date and commit message of the cursor line at its end, dimmed. Hover it for the whole commit and links to the commit, the file's history and GitHub. `git.blame.inline` turns it off.
- File history and a commit graph of all branches open as editor tabs. Click a commit to see its diff.
- Pull requests can be filtered by state or to your own. An open one shows the conversation and the changed files, where you can comment on a line, reply to review threads, approve or request changes, and check out its branch. "+ new" opens a pull request from the current branch.
- Issues can be filtered by state, by assigned to you or created by you, and by text or label. Open one to comment, close or reopen it, or link it in your next commit, whose message then starts with `fixes #12:`. `#12` in commit messages and descriptions opens that issue in glyph.
- Under actions you see recent workflow runs and their status. A run lists its jobs and steps, opens the log of the first failed job, and can re-run all jobs, only the failed ones or a single job.

The device flow needs the client ID of a GitHub OAuth app with device flow turned on. Builds read it from `GLYPH_GITHUB_CLIENT_ID` at compile time, and `github.clientId` in settings overrides it.

### Windows

- "Open with glyph" in the Explorer context menu for files, folders and folder backgrounds. On Windows 11 it shows up in the compact menu too, not only under "Show more options". That entry comes from a small packaged extension signed with glyph's own certificate, so the installer asks for admin rights once to let Windows trust that certificate. If you say no, you only get the classic entry. Uninstalling removes the certificate again, which asks once more.
- The installer registers glyph under "Open with", so you can make it the default app for code files. A second file you open goes to the window that's already running.
- A plain launch shows the start screen. If you start glyph with a file or folder, it opens the editor directly.

Settings live in `~/.glyph/settings.json`, extensions in `~/.glyph/extensions/` and npm-installed language servers in `~/.glyph/servers/`. The settings page (`ctrl+,`) edits all of it, including settings that extensions contribute.

## Build from source

You need:

- Rust (stable). On Windows the MSVC toolchain with the "Desktop development with C++" build tools is the usual setup.
- Node.js 18 or newer.
- WebView2, which ships with Windows 11. On macOS, the Xcode command line tools (`xcode-select --install`). See the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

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
npm run build:setup                              # installer in src-tauri/target/release/bundle/setup
npm run tauri build -- --bundles app,dmg         # macOS: .app and .dmg in src-tauri/target/release/bundle
cargo test --manifest-path src-tauri/Cargo.toml
node scripts/host-smoke.mjs <unpacked extension>...   # runs extensions headless
```

When glyph runs from source, the toggle under settings › windows writes the same Explorer context menu entries as the setup. The classic entries only touch the current user. Builds from source don't carry the signed menu package, so they only get the classic entry.

## VS Code extensions

You can install extensions from a `.vsix` file or from [Open VSX](https://open-vsx.org) in the extensions view. Click one and its page opens as a tab with the README, version, downloads, license and what it contributes. glyph doesn't use the Microsoft marketplace, because its terms only allow Microsoft's own products.

Anything the API shim doesn't implement goes through a proxy. The call returns something harmless, gets logged under output › extension host, and the extensions view lists it under "api gaps hit". So one missing function doesn't break an extension's whole `activate()`.

<details>
<summary><b>Bundled extensions</b></summary>

| Extension | What it adds |
|---|---|
| `vensin.glyph-theme` | the glyph themes: crimson (default), phosphor, paper |
| Dracula, One Dark Pro, Tokyo Night, Catppuccin, Nord, GitHub, Gruvbox, Rosé Pine | color themes, all MIT, from Open VSX |
| `pkief.material-icon-theme` | file and folder icons |
| VS Code's language extensions (MIT, Microsoft) | grammars and language configuration for Rust, TypeScript, JavaScript, JSON, Markdown, CSS, SCSS, Less, HTML, Python, YAML, Go, C/C++, C#, Java, PHP, Ruby, Lua, Dart, Swift, Shell, PowerShell, Batch, Docker, SQL, Make, Perl, R, F#, Groovy, INI, XML, diff, log |
| `glyph-languages` | language ids for Vue, Svelte, Astro, TOML, Zig, Prisma, Kotlin, Elixir and Nix, so their servers can attach |

`node scripts/fetch-builtins.mjs` downloads them again from Open VSX.

</details>

<details>
<summary><b>Tested extensions</b></summary>

| Extension | Kind | Result |
|---|---|---|
| `dracula-theme.theme-dracula` | color theme | installed from Open VSX in the desktop app; the editor and UI switched to it |
| `Tyriar.sort-lines` 1.12.0 | commands, configuration | installed from Open VSX in the desktop app; "sort lines (reverse)" gave the right order. The headless smoke test passes for `sortLines`, `sortLinesUnique` and `sortLinesLineLength` |
| `wmaurer.change-case` 1.0.0 | commands, quick pick | snake, pascal and constant case work on selections in the headless smoke test |
| VS Code's language extensions | grammars, language config | highlighting checked for Rust, TypeScript and Markdown; comment toggling and bracket pairs come from their `language-configuration.json` |

The smoke test (`scripts/host-smoke.mjs`) starts the real extension host, plays the editor's side of the protocol, runs the commands and compares the resulting text:

```sh
node scripts/host-smoke.mjs path/to/Tyriar.sort-lines-1.12.0/extension path/to/wmaurer.change-case-1.0.0/extension
```

</details>

<details>
<summary><b>API coverage</b></summary>

Supported means it behaves like VS Code in the common cases. Partial means it exists, and the notes list the gaps.

| Area | State | Notes |
|---|---|---|
| Activation | supported | `*`, `onStartupFinished`, `onCommand`, `onLanguage`, `workspaceContains`, implicit activation from contributed commands and languages |
| `contributes` | partial | languages, grammars (with injections and embedded languages), color and icon themes, snippets, commands, keybindings, `editor/context` menus, configuration (shown on the settings page). Not read: views, viewsContainers, debuggers, taskDefinitions, walkthroughs, semantic token rules |
| `commands` | supported | register, registerTextEditorCommand, execute (also editor commands like `workbench.action.files.save`), getCommands, `setContext` |
| `window` | partial | messages with buttons, quick pick (single), input box, status bar items, output channels (incl. log channels), activeTextEditor and its events, showTextDocument, withProgress (status bar only), createTerminal/sendText. Missing: webviews, tree views, decorations, multi-select quick pick UI, notifications with progress |
| `TextEditor` | partial | selections, edit(), insertSnippet, revealRange. `setDecorations` is a no-op |
| `workspace` | partial | workspaceFolders, textDocuments, open/change/save/close events, getConfiguration (get/has/inspect/update), openTextDocument, applyEdit (open and closed files), fs, findFiles (glob subset), asRelativePath. File watchers never fire. No content or file system providers |
| `languages` | partial | completion, hover, definition and document formatting providers, diagnostic collections, getLanguages, match. Missing: code actions, code lens, rename, references, symbols, signature help, semantic tokens, inlay hints, folding ranges |
| `vscode-languageclient` | not supported | extensions that start their language server this way fail to activate. glyph's own LSP client covers those languages |
| `env` | partial | clipboard, appName, machineId, shell. `openExternal` opens web and mail links in the browser and copies anything else |
| `extensions` | supported | getExtension, all, exports of activated extensions |
| debug, tasks, scm, tests, notebooks, comments, authentication | missing | calls return inert stubs |
| Web extensions (`browser` entry only) | not supported | their contributions (themes, grammars) still load, their code doesn't run |

</details>

## Language servers

glyph runs one server per language. For the common languages it has a default (table below) and looks for it on `PATH` first, then in `~/.glyph/servers`.

Settings › language servers shows what is installed and which languages each server handles. Type in its search box and it searches the whole catalog: every language server in the [mason registry](https://github.com/mason-org/mason-registry), 324 of them, with start commands and file types from [nvim-lspconfig](https://github.com/neovim/nvim-lspconfig). glyph can install 286 of them on Windows and 290 on Apple silicon Macs. npm packages go into `~/.glyph/servers`, pip packages get their own venv there, and cargo, go and dotnet tools install into folders under it. Servers that ship as GitHub releases are downloaded and unpacked with the `curl` and `tar` that come with the system. For the rest, the row links to the project page. The output shows up under output › lsp.

After an install, glyph starts the server once to see that it runs, and leaves it off if it does not. A working one takes over its languages if none of them had a working server yet. Otherwise it waits, and "use" switches those languages to it. `lsp.servers` in settings can still set the server for any language by hand.

`node scripts/make-lsp-catalog.mjs` rebuilds the catalog (`src/lsp-catalog.json`) with current versions.

<details>
<summary><b>Default servers</b></summary>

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

</details>

Tested in the desktop app: rust-analyzer (hovering `ropey::Rope` shows its docs) and typescript-language-server, installed from the popup with npm and started automatically, with hover showing types.

## Keys

On macOS, `cmd` works wherever the table says `ctrl`.

| Key | Action |
|---|---|
| `ctrl+p` | go to file |
| `ctrl+shift+p` | commands (`>`), `:` for go to line |
| `ctrl+o` | open folder |
| `ctrl+s` / `ctrl+w` | save / close |
| `ctrl+\` / `ctrl+1` / `ctrl+2` | split editor / focus left / focus right |
| `` ctrl+` `` | terminal |
| `ctrl+b` / `ctrl+j` | sidebar / panel |
| `ctrl+shift+e` / `f` / `g` / `x` | files / search / source control / extensions |
| `alt+1` / `alt+2` | editor / settings |
| `ctrl+,` | settings |
| `ctrl+k t` | color theme |
| `f12`, `ctrl+click` | go to definition |
| `shift+alt+f` | format document |

Right-click opens glyph's own menu. Shift+right-click opens the native one.

## How it works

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

- **Tauri with a web UI.** The look comes from a website: CSS custom properties, `color-mix()`, stepped animations, an ASCII plasma drawn into `<pre>` elements. A web view gets all of that for free. A native Rust UI (egui, iced) would mean rebuilding the style by hand and losing some font rendering detail. Tauri uses the WebView2 that Windows already has instead of bundling Chromium, which keeps the binary small, and it gives the Rust side direct access to processes and files.
- **The rope lives in Rust.** Every edit in CodeMirror goes to the core as a change set in UTF-16 offsets, the unit CodeMirror and LSP both use. The core applies it to a `ropey` rope, and that rope is what gets saved and what language servers and the extension host see. CodeMirror handles display and input. All conversion between char indices, UTF-16 offsets and LSP positions happens in `src-tauri/src/docs.rs`, which has tests.
- **Highlighting with vscode-textmate.** Extensions ship TextMate grammars, and only VS Code's engine reads them faithfully: `vscode-textmate` with Oniguruma compiled to WASM. Tokens become CodeMirror decorations with one CSS class per theme color, so switching themes swaps a stylesheet. glyph caches the rule stack per line, so an edit only re-tokenizes from the changed line down.
- **Themes color the whole UI.** A VS Code color theme sets the token colors plus a few base colors (`--mo-bg`, `--mo-fg`, `--mo-accent`, the selection). Every grey and accent shade is derived from those with `color-mix()`, the way the [mosaic](#credits) component library does it, so a theme also recolors the title bar, the palette and the menus.
- **The extension host is plain Node.** Extensions are CommonJS modules that call `require("vscode")`. The host hooks Node's module loader and hands them a shim. It talks JSON lines over stdio, and the Rust core starts it and relays its messages. Document open, change and close events come straight from the core, so the host always matches the rope. If an extension crashes, it takes down the host process and the editor keeps running.
- **LSP in Rust.** Most language extensions start their server through `vscode-languageclient`, which needs a large part of the API. glyph has a small LSP client of its own in the core (`src-tauri/src/lsp.rs`) and a catalog of servers (`src/lsp.ts`). A server starts when you open a file in its language. If it exits, pending requests fail right away with the last lines it wrote to stderr.

```
src/              web ui: editor.ts, textmate.ts, theme.ts, exthost.ts, lsp.ts, presence.ts, updater.ts, ui/*, github/*
src-tauri/src/    rust core: docs.rs, fs.rs, pty.rs, lsp.rs, exthost.rs, extensions.rs, git.rs, github.rs, keychain.rs, discord.rs, shell.rs, search.rs
exthost/src/      extension host: host.ts, api.ts (the vscode shim), types.ts, documents.ts
extensions/       built-in extensions: themes, icon theme, grammars
setup/            the windows installer and uninstaller: rust, win32 and gdi, no web view
scripts/          icon, wordmark and theme generators, lsp catalog builder, fetch-builtins.mjs, headless extension smoke test
```

<details>
<summary><b>Releasing</b></summary>

`.github/workflows/release.yml` builds the installer with `scripts/build-setup.mjs` when a `v*` tag is pushed. It signs the setup and publishes a GitHub release with `latest.json`, which the updater reads, and `changelog/<version>.md` as notes. The tag has to match the version in `tauri.conf.json`, and without that changelog file the workflow stops.

The same Markdown file is built into the app, which opens it as a "what's new" tab on the first start after an update. Images go into `changelog/img/` and are linked as `![](img/name.png)`. GIFs work too.

The workflow needs:

1. A public repository. GitHub only serves release files of private repos to signed-in users, so the updater can't reach them otherwise.
2. Two repository secrets: `TAURI_SIGNING_PRIVATE_KEY` with the contents of `~/.tauri/glyph.key`, and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, left empty. The key never goes into the repo. Without it nobody can publish an update that glyph will accept.
3. For the Windows 11 menu entry: `MENU_CERT_PFX`, the base64 of `~/.tauri/glyph-menu.pfx`, and `MENU_CERT_PASSWORD` from `~/.tauri/glyph-menu.password`. `scripts/make-menu-package.mjs` signs `glyph-shell.msix` with it. The public half is `src-tauri/windows/menu/glyph-menu.cer`; a new certificate needs a new `.cer` there with the same subject (`CN=vxnsin`).

To release, write `changelog/<version>.md`, raise the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, then run `git tag v0.2.0 && git push --tags`.

</details>

## Credits

The look comes from vensin.dev and its component library mosaic. `src/styles/mosaic.css` and `src/fx/` are copied from mosaic. The bundled `extensions/vscode.*` folders are VS Code's built-in language extensions, MIT licensed by Microsoft (see `LICENSE-vscode.txt` in each folder). The bundled themes and the Material icon theme keep their own MIT licenses in their folders. All of them came from Open VSX. The language server catalog is generated from the mason registry and nvim-lspconfig, both Apache-2.0.

## License

MIT

<p align="center"><sub>made with ♥ by <a href="https://vensin.dev">vensin</a></sub></p>
