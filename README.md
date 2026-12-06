<div align="center">

<img src="build/icon.png" width="96" alt="openxpy logo" />

# openxpy

**The open-source, AI-first desktop IDE.**<br/>
Chat on the left, a real IDE on the right — and they work together.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey)
![Bring your own model](https://img.shields.io/badge/LLM-bring%20your%20own-8a63d2)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

[Get started](#get-started) · [Features](#features) · [Docs](docs/index.md) · [Plugins](docs/plugins.md) · [Changelog](CHANGELOG.md)

<img src="docs/images/hero.png" alt="openxpy: chat, editor and the independent review team" width="100%" />

</div>

## Why openxpy

Most AI coding tools bolt a chat box onto an editor. openxpy is built the other way round:

- **The AI drives the IDE.** Ask *"where is the order total calculated?"* and it opens the file at the line. Ask it to fix
  a 500 error and it starts the server, reproduces the bug, reads the logs, fixes the code and verifies the fix — all
  visible in your panels.
- **An independent review team.** After every change, **@product**, **@qa** and **@release** review it in the background,
  each in a fresh session with no edit rights. **@boss** then makes the call: `SHIP`, `FIX` or `DISCUSS`.
- **Bring your own model.** Claude Code CLI, the Anthropic API, any OpenAI-compatible API (OpenAI, OpenRouter, Ollama,
  LM Studio…), or any CLI. Each role can use a different model for a real second opinion.
- **Zero config.** Open a folder. Run configurations, language servers, debuggers, JDKs and databases are detected or
  installed with one click — no JSON files, no admin rights.

## Features

| | |
|---|---|
| 💬 **Chat ⇄ IDE** | `file:line` links everywhere, `Ctrl/⌘+L` to ask about a selection, chat tabs, paste or drop images, PDFs, Office and Keynote files |
| ▶️ **Run** | One-click run for npm, Maven, Gradle, Python, Go, Rust, Docker; readable logs with clickable stack traces and *Fix with AI* |
| 🧠 **Code intelligence** | Python, TypeScript/JavaScript, Java and Kotlin language servers: completion, go to definition, rename, call hierarchy |
| 🐞 **Debug** | Python, Node.js and Java — breakpoints, conditions, logpoints and **snapshot points** that record variables without stopping |
| 🌿 **Git & CI** | Diffs, staging, AI commit messages, GitHub & Bitbucket pull requests, Actions / Pipelines logs |
| 🗄️ **Databases** | PostgreSQL, MySQL, Oracle, SQL Server — browse, query, AI-written SQL, read-only mode for production |
| 📮 **API tester** | Endpoints found in your code (Spring, Ktor, FastAPI, Flask, Express, NestJS) with JSON bodies generated from your models |
| 🗺️ **Architecture & request flow** | See any request travel from the UI through API, services and repositories down to the tables |
| 🧩 **Plugins** | Add reviewer roles, commands, run configs, MCP tools, prompts and themes with a single `plugin.json` — no code |

<img src="docs/images/flow.png" alt="Request flow from the browser to the database" width="100%" />

## Get started

**Install:** download the installer for Windows, macOS or Linux from
[Releases](https://github.com/xiaopeiyi0704/openxpy/releases). The app updates itself.

**Or build from source** (Node 20+ and git):

```bash
git clone https://github.com/xiaopeiyi0704/openxpy.git
cd openxpy
npm install
npm run dev        # start with hot reload
npm run dist       # build an installer for your OS into release/
```

Open a project folder and start chatting. If the Claude Code CLI isn't installed, openxpy walks you through it — or pick
any other model in **Settings → Models**. See [Getting started](docs/getting-started.md).

## Safe by default

- **Sandboxed agent:** the AI edits files only inside the open project. Shell commands run in the OS sandbox on macOS/Linux
  and against an allowlist on Windows. *Full access* is opt-in, per your choice.
- **Reviewers can't edit.** They only read the change and report.
- **Your secrets stay local:** API keys, tokens and database passwords are encrypted with the OS keychain.

## Contributing

Issues and pull requests are welcome. The bar for every change: *would a total beginner get this without reading a manual?*
Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the architecture map in [CLAUDE.md](CLAUDE.md).

If openxpy helps you, a ⭐ helps others find it.

## License

[Apache-2.0](LICENSE)
