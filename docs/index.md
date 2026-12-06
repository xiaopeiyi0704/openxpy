---
title: Home
nav_order: 1
---

# openxpy

**The open-source AI-first IDE.** Chat with your codebase on the left, a real IDE on the right — and they work together.
Bring your own model: the Claude Code CLI, any Anthropic or OpenAI-compatible API (OpenAI, OpenRouter, Ollama, LM Studio…), or any CLI.

[Download](https://github.com/xiaopeiyi0704/openxpy/releases/latest){: .btn .btn-primary } [Get started](getting-started){: .btn }

## What makes it different

- **Chat ⇄ IDE, both ways.** Ask "where is the order total calculated?" — the AI opens the file and highlights the line.
  Select code, press `Ctrl/⌘+L`, ask about it. The AI can start your app, read its logs, query your database, call your API,
  look at a paused debugger and open diagrams — all visibly, in the IDE.
- **An independent review team.** After every change the AI makes, **@product**, **@qa** and **@release** review it in
  fresh sessions that never see the dev conversation and cannot edit code. **@boss** makes the final call. Add your own
  reviewers (e.g. **@security**) with a [plugin](plugins).
- **Zero config.** Projects are detected (Python, Java, Kotlin, Node/TS, Go, Rust …, Maven, Gradle, npm …). Missing
  virtualenv, `node_modules`, Gradle, Maven, a JDK or a language server? One **Setup** button.
- **Everything a full-stack developer needs in one window:** language intelligence, run & logs, debugging with snapshot
  points, Git, pull requests & CI, a database client, an API tester and architecture / request-flow diagrams.

## Feature tour

| | |
|---|---|
| [Getting started](getting-started) | Install, open a project, connect a model |
| [Running & logs](running) | One-click run configurations, setup, log viewer |
| [Debugging](debugging) | Breakpoints, conditions, logpoints, snapshot points |
| [Git, PRs & CI](git) | Commit, branch, pull requests, GitHub Actions / Bitbucket Pipelines |
| [Databases & APIs](data) | SQL client with AI, API tester with payloads from your code |
| [Architecture & request flow](architecture) | How the project fits together, UI → DB |
| [AI, models & review roles](ai) | Models, agent permissions, the review team, the AI's IDE tools |
| [Plugins](plugins) | Add roles, commands, run configs, AI tools, prompts and themes |
| [Troubleshooting](troubleshooting) | When something doesn't work |
