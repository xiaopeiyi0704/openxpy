# Changelog

## 0.1.7

- Theme toggle shows a sun (dark theme) or a moon (light theme).
- The architecture graph moved from the top bar into the right sidebar as **Graph** (between Search and Git) with a new icon.

## 0.1.6

- API tests open in the bottom work area (one tab per request; request and response side by side), from **▶ Test API**
  above a route, **Test this API** in the right-click menu, or the API list in the right sidebar.
- **Peek definition** is its own item in the editor right-click menu.
- **Keyboard shortcuts are yours:** Settings → Keyboard shortcuts lists every command; click a shortcut and press new keys,
  remove it, or reset (one or all). Conflicts are detected and can be reassigned. Menus show your current keys.
- New settings: **Editor** (font, font size, tab size, auto save, format on save, word wrap, minimap) and **Chat**
  (Enter or Ctrl/⌘+Enter sends, follow the AI).
- A small handle on the chat's edge hides the whole chat; a slim *Chat* rail on the left brings it back (also Ctrl+Alt+B).
- The top bar shows a **Settings** button instead of the language tags.

## 0.1.5

- Several projects at once: opening a folder asks **This window** or **New window**. The project switcher (top bar, the project
  name above the file tree, or the Project button) lists open projects — switch, open in a new window, or close (×).
  Closed projects move to *Recently closed* and keep their chats; each window shows its own project.
- Chats always belong to their project: each project has its own chat list and open chat tabs.
- Light / dark theme toggle in the top bar.
- **Git** submenu in the editor and file-tree right-click menus: show changes, file history (Git panel history limited to that
  file; click a commit to see the diff), who changed this line, git status, project history.
- File-tree right-click menu grouped as well (AI ▸, Git ▸, Plugins ▸).

## 0.1.4

- Editor right-click menu reorganized into submenus: **Go to**, **Code flow**, **AI**, **Refactor** (+ Plugins). Code flow
  (who calls this / what it calls / request-flow diagram) only appears on a function or class name.
- Test an API from the code: **▶ Test API** · **Request flow** links above every route, and **Test this API** at the top of the
  right-click menu inside a handler; the request opens with params, headers and a JSON body generated from the model.
- The tools that open in the bottom panel (Run, Debug, Terminal, Problems, PRs & CI, Reviews) moved into the right sidebar next
  to Project/Search/Git/Database/API, wrapping onto more rows; click to open, click again to close. The bottom panel shows only
  the chosen tool with a compact title, so it has more room. Call hierarchy is no longer a permanent tab — it opens on demand.
- The chat list is resizable: drag its right edge.

## 0.1.3

- Chat list column left of the chat: New chat on top, project name + count, pinned chats first, hover to pin /
  rename / delete; open several chats as tabs at the same time. The list button in the tab row hides/shows it.
- The editor keeps at least 420 px when the chat side is wide.
- Request-flow and architecture diagrams re-fit when panels are resized (until you zoom/pan); the flow view has a Fit button.
- Model API keys are now encrypted with the OS keychain in config.json (older plain-text keys are migrated on start).

## 0.1.2

- Attach files to a chat message: **paste** (screenshots, copied files), **drag & drop** from the desktop, or the **+** button.
  Images and PDFs go to the model as-is; text/code/Markdown/CSV are inlined; Word, PowerPoint, Excel and Keynote are converted
  to PDF with LibreOffice when it is installed (text-only fallback for .pptx/.docx/.xlsx otherwise).
- Every message has **Quote** and **Copy** on hover (Quote takes just the selected part if you select some text first).

## 0.1.1

- Chats are tabs: pin, rename (double-click), close (the chat is kept), all chats in the history list; open tabs are restored.
- The main assistant is called **xpy**; @dev is no longer offered as a role card or mention.
- The bottom panel leaves a slim bar with an up arrow and the panel names when it is closed.

## 0.1.0 — first public preview

**Chat ⇄ IDE**
- Chat on the left, IDE on the right; the AI opens files at the line it talks about, every `file:line` is a link.
- Bring your own model: Claude Code CLI, Anthropic API, any OpenAI-compatible API (Ollama, OpenRouter …), any CLI.
- Independent review team after every change: @product, @qa, @release in fresh sessions + @boss's final call.
- 18 IDE tools for the agent over MCP (open files, runs & logs, debugger, databases, HTTP, architecture …).

**Code**
- Monaco editor, project tree, search, quick open, command palette, terminals.
- Language servers: Python (pyright) and TypeScript/JavaScript built in; Java (JDT LS) and Kotlin (kotlin-lsp) one click.
- Completion, hover, go to definition, references, rename, format, quick fixes, problems, call hierarchy.

**Run & debug**
- Zero-config run configurations (npm, Maven, Gradle, Python, Go, Rust, Docker), one-click Setup (virtualenv,
  node_modules, Gradle, Maven, JDK), log viewer with levels, clickable stack traces and *Fix with AI*.
- Debugging for Python, Node.js and Java: breakpoints, conditions, logpoints, **snapshot points**, exception stops.

**Team & data**
- Git panel with AI commit messages; GitHub & Bitbucket pull requests and CI (Actions / Pipelines) with logs.
- Database client for PostgreSQL, MySQL, Oracle and SQL Server with AI-written SQL and read-only connections.
- API tester with endpoints and JSON bodies generated from the code (Spring, Ktor, FastAPI, Flask, Express, NestJS).
- Architecture graph and request-flow diagrams (UI → API → service → data → tables), breakpoints along a flow.

**Platform**
- Installers for Windows, macOS and Linux, automatic updates, declarative plugins (roles, commands, run configs,
  MCP servers, prompts, themes), first-run onboarding.
