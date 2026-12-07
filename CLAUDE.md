# openxpy

Open-source AI-first desktop IDE (Electron + React + TypeScript + Monaco). License Apache-2.0. Repo: github.com/xiaopeiyi0704/openxpy.
Must work on Windows AND macOS. Fixing one OS must not regress the other.

## Run / check / ship
- `npm run dist:dir` → runnable unpacked build in `release/<version>/win-unpacked` (test it like the dev app, with OPENXPY_DATA_DIR + CDP);
  `npm run dist[:win|:mac|:linux]` → installers. Release = push tag `vX.Y.Z` (.github/workflows/release.yml builds all OSes and
  publishes to GitHub Releases; electron-updater reads latest*.yml). Docs = docs/ (Jekyll just-the-docs via docs.yml → Pages).
  `publish`/repo URLs in package.json + docs point at **xiaopeiyi0704/openxpy**.
- Packaging rules: renderer-only libs are devDependencies (Vite bundles them); anything spawned as a separate process must be in
  `asarUnpack` (pyright, typescript-language-server, tsserver5, @lydell/node-pty) — `lsp.ts bundled()` maps app.asar → app.asar.unpacked.
  `electronLanguages` keeps only en-US/zh-CN (−47 MB). Icon: build/icon.svg → `npm run icon` → build/icon.png (rendered by Electron).
- `npm run dev` (hot reload) · `npm run build` · `npm start` (runs the built app) · `npm run typecheck` (main + renderer).
- Isolated profile for testing: `OPENXPY_DATA_DIR=<dir> npx electron . --remote-debugging-port=9333`, then drive and screenshot the
  window with `node --experimental-websocket scripts/cdp.mjs eval "<js>" shot out.png wait 1000 …` (Node 20 needs the flag).
  `.test/` (gitignored) holds the test profile + a sample project.

## Layout
- `src/shared/types.ts`: every type shared across processes (Settings, Project, Chat, Review, events).
- `src/main/`: Electron main process.
  - `attachments.ts`: chat attachments (uploads dir; images/PDF as content blocks, text inlined, Office/Keynote → PDF via
    LibreOffice `soffice` when installed, OOXML text fallback).
  - `index.ts`: window and all IPC handlers (names `area:verb`).
  - `store.ts`: JSON persistence in userData/data (`config.json`, `chats/`, `reviews/`), atomic writes. Provider API keys are
    stored as `apiKeyEnc` (safeStorage) on disk and are plain only in memory.
  - `providers.ts`: model layer. `claude-cli` (stream-json, `--resume`, MCP, permission args per capability), `anthropic`,
    `openai` (any compatible base URL), `custom-cli` (stdin or `{prompt}` arg).
  - `roles.ts`: role system prompts (dev, product, qa, release, boss), `@mention` parsing, verdict parsing (`VERDICT:` / `DECISION:` last line).
  - `chat.ts`: chat turns plus the review pipeline. After a dev turn that changed the git worktree fingerprint, reviewers run
    in parallel in fresh sessions, then boss; boss's message is appended to the chat.
  - `ideBridge.ts`: localhost MCP server (streamable HTTP, JSON responses, bearer token) exposing `open_file`, `get_ide_context`, `list_runs`, `start_run`, `stop_run`, `get_run_output`, `get_problems`,
    `get_debug_state`, `debug_evaluate`, `get_snapshots`.
  - `terminal.ts` (node-pty via `@lydell/node-pty` prebuilds), `files.ts`, `git.ts`, `detect.ts`, `env.ts` (login-shell PATH on mac, `where` resolution on Windows).
  - `runner.ts`: run-config detection (npm/Maven/Gradle/Python/Go/Rust/Docker/main classes), processes (ring buffer 20k lines,
    URL detection, killTree), log-file tailing, internal `openxpy:install:<tool>` commands, `projectEnv()` (venv + tool bins on PATH,
    used by runs AND the AI agent).
  - `lsp.ts`: JSON-RPC LSP client + manager (one server per project root + language), diagnostics store, workspace edits.
    Python/TS servers run on Electron's own Node (`ELECTRON_RUN_AS_NODE`); TS uses the project's tsserver if present, else `tsserver5`
    (an npm alias of typescript@5 — TS 7 has no tsserver.js).
  - `toolchain.ts`: on-demand downloads into userData/tools (JDT LS, kotlin-lsp, Temurin JRE `JDTLS_JAVA`, Gradle, Maven, JDK 21),
    extracted with the OS `tar` (System32\tar.exe on Windows handles zip).
  - `debug.ts`: DAP client (stdio/TCP framing, reverse requests), sessions per run config (Python: `python -m debugpy.adapter` with
    tools/debugpy on PYTHONPATH; Node: js-debug `dapDebugServer.js` over TCP with child sessions via `startDebugging`; Java:
    `vscode.java.startDebugSession` in JDT LS + resolveMainClass/resolveClasspath). Breakpoints live on the project
    (`project.breakpoints`), snapshot points = breakpoints that capture scopes and auto-continue. Output goes to a Run-panel
    entry via `runner.externalRun()`.
  - `hosting.ts`: GitHub/Bitbucket REST (PRs, Actions/Pipelines, jobs, logs). Credentials: saved token (safeStorage) → `gh auth token`
    → `git credential fill`; a borrowed token that gets 401 is marked `rejected` and requests retry anonymously.
  - `db.ts`: remote DB connections (pg, mysql2, oracledb thin, mssql — all pure JS, lazy-imported), pools per connection,
    `isReadOnlySql` guard (read-only connections + every AI query), schema via information_schema / user_tab_columns,
    `detectConnections` (.env URLs/DB_* vars, Spring datasource), passwords in data/db-secrets.json via safeStorage.
  - `apiscan.ts`: static endpoint scan (Spring/Ktor/FastAPI/Flask/Express/NestJS) + request-model → JSON template, `sendHttp`.
    `nextSignature` reads balanced parameter lists (annotations contain parentheses). `apistore.ts`: saved requests + history.
  - `graph.ts`: static architecture + request flow. Layers by path/name heuristics (`classify`), imports per language
    (Python modules incl. `from pkg import mod`, JS/TS relative + tsconfig `paths` aliases, JVM FQCN + same-package), tables via
    SQL-in-string-literals (must look like SQL, not prose) + ORM decls + Firestore/Mongo `.collection(CONST)`, fetch/axios →
    endpoint matching. `traceFrom`: a node per cross-file hop; same-file helpers fold into the caller, config/other utilities
    skipped unless they touch data, ≤32 nodes / 6 hops. Views: `GraphViews.tsx` (own SVG layered layout, lanes wrap at 14 rows,
    >10 tables collapse into one node).
  - `git.ts` also has the source-control ops (status -z with `--untracked-files=normal`, stage, discard→trash, commit, push -u, …).
  - `plugins.ts`: declarative plugin.json (userData/plugins/<name>/ and <project>/.openxpy/plugin.json): roles (reviewer roles join
    every review via `reviewerIds`), commands (${file}/${selection}… expanded, run through runner), runConfigs (`when: exists:/language:`),
    mcpServers (merged into --mcp-config + allowed), prompts, themes (CSS vars). No plugin code is ever executed.
  - `appshell.ts`: window icon, electron-updater (packaged only), single-instance lock, `openxpy <folder>` argv.
- `src/preload/index.ts`: the `window.api` bridge (typed; `index.d.ts`). `invoke` strips Electron's "Error invoking remote method" prefix.
- `src/renderer/src/`: React UI. `store.ts` (zustand, all actions; `window.openxpy` exposes it for CDP tests), `monaco.ts` (workers, themes, model registry keyed by abs path, `canon()`),
  `lsp.ts` (Monaco providers ⇄ LSP), `components/RunPanel.tsx` + `ansi.tsx` (run list, log viewer, stack-trace links), `RunWidget.tsx` (top-bar ▶, LSP status/banner), `CodePanels.tsx` (Problems, Call Hierarchy),
  `components/` (ChatPanel, EditorArea, FileTree+Search, BottomPanel with terminals + reviews, Dialogs: settings/add project/palette).

## Rules learned
- The Windows Claude CLI has no OS sandbox: `autoAllowBashIfSandboxed` does nothing and every shell call is auto-denied. Windows
  therefore uses explicit allowlists (`READ_CMDS`, `BUILD_CMDS`, `GIT_DEV_CMDS` in providers.ts). Compound commands (`cd x && …`)
  are still denied, so `SHELL_NOTE` tells the model to use one command per call.
- Reviewers must stay independent: fresh session per review, only request + diff, `--disallowedTools Edit Write …`.
- Paths: on Windows always go through `canon()` (renderer) / `fromUri` (main): upper-case drive letter, backslashes. Monaco's
  `uri.fsPath` lower-cases the drive and LSP servers send `file:///d%3A/...`, so raw paths silently miss tabs/dirty/diagnostics.
- Downloads: count bytes inside the pipeline (async generator); a separate `'data'` listener starts the flow early and drops chunks.
- JDT LS must run with `generatesMetadataFilesAtProjectRoot: false` or it writes .project/.classpath/.settings into the user's repo.
  Latest JDT LS needs Java 25 (`JDTLS_JAVA`); its config_* dir logs the real error when it exits at startup.
- Testing: close the app with `window.close()` (not taskkill) or spawned servers survive and keep the CDP port busy; use a fresh
  `--remote-debugging-port` per launch. Pass paths with forward slashes from bash into CDP evals (backslashes get eaten).
- java-debug needs the `jdk.jdi` module: JDT LS must run on a JDK (findJava checks `--list-modules`); openxpy downloads Temurin JDK 25.
  Metadata files: pass `-Djava.import.generatesMetadataFilesAtProjectRoot=false` as a JVM arg — the init option alone is ignored.
- Never start the same language server twice for one root: always go through `launchOnce` (two JDT LS on one workspace = lock failure).
- js-debug: on a target's `terminated` event send `disconnect` and drop that connection, otherwise node prints "Waiting for the
  debugger to disconnect" forever. debugpy answers `launch` only after `configurationDone` — don't await it before the handshake.
- Windows Git Bash: even quoted heredocs (`<<'EOF'`) collapse `\\` to `\` here, so escapes in generated JS/TS break (backspace chars,
  raw ESC). Write patch scripts with the Write tool, never via heredoc/`node -e`. `.test/fixctl.js` repairs raw control chars in src/.
- SQL consoles / API requests are editor tabs with `kind: 'sql' | 'api'` (path `sql:<conn>:<n>` / `api:<id>`), rendered by
  SqlConsole / ApiRequestView; drafts live in `draftRequests` so edits survive tab switches.
- `window.prompt()` does not exist in Electron — use inline inputs. CDP `Input.insertText` can't type into Monaco (EditContext);
  UI tests set editor text via the `__editor` hook on the MonacoBox host element.
- In patch scripts, `String.replace` treats `$&`/`$1` in the replacement specially — use split/join or a replacer function.
- zustand selectors must return stable references: never `useStore((s) => list.flatMap(...))` — React 19 loops forever and the
  window goes blank. Select the stable slice (`s.plugins`) and derive with useMemo.
- Multi-window: `createWindow(projectId)` loads the renderer with `?project=<id>`; `win` = last focused window (dialogs use it).
  Events that target one project (`ide:open`, `app:openProject`) must not switch every window — filter by project / send to the
  focused window. Projects are never deleted on close: `closed: true` keeps the id, so chats come back on reopen.
- Shortcuts: every command + default key lives in `renderer/src/keys.ts` (KEY_COMMANDS); user overrides in settings.keybindings.
  App-scope keys run in App.tsx useGlobalKeys; `openxpy.*` editor commands are dispatched there too (Monaco keybinding rules
  don't reach addAction commands); Monaco built-ins are remapped via `monaco.editor.addKeybindingRules` (`-id` removes the default).
  Menus show keys via `hintFor(id)` — never hard-code a key label. API tests live in the bottom panel (`bottomTab: 'api'`, apiTabs).
- UI text in English; handle IME (`isComposing`) on Enter.
- UX rule (Peiyi): show things on demand, not as permanent clutter. The editor right-click menu is ours (`contextmenu: false`,
  `editorMenu()` in EditorArea.tsx): grouped submenus (Go to / Code flow / AI / Refactor / Plugins); Code flow only on a
  function/class name; `Test this API` on top inside a route handler; CodeLens `▶ Test API · Request flow` above routes.
  Menus support `children` (submenus) via `MenuItem`. Bottom-panel tools are listed once in `PANEL_TOOLS` (BottomPanel.tsx) and
  picked from the right-sidebar tool hub (`togglePanel`) or the slim bar; the panel itself has no tab row.
