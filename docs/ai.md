---
title: AI, models & review roles
nav_order: 4
---

# AI, models & review roles

## Models

**Settings → Models**. Built in:

| Kind | Notes |
|---|---|
| Claude Code CLI (default) | Full agent: reads and edits files, runs commands, drives the IDE |
| Anthropic API | your API key |
| OpenAI-compatible | OpenAI, OpenRouter, DeepSeek, **Ollama** (`http://localhost:11434/v1`), LM Studio, vLLM … |
| Any CLI | e.g. `codex exec {prompt}`, `gemini -p {prompt}`; the prompt goes to stdin unless an argument contains `{prompt}` |

API models chat and help with code; the full agent (editing files, running tools) currently needs an agent CLI.

## Agent permissions (Settings → Agent permissions)

- **Sandboxed (default):** edits only inside the open project. macOS/Linux: shell commands run in the OS sandbox.
  Windows: shell commands are limited to git inspection, file listing and the project's build/test tools.
- **Full access:** no permission checks — only for projects you trust.

## The review team

After every turn in which the AI changed files, **@product** (does it solve the real need, UX), **@qa** (bugs, regressions,
security, runs tests) and **@release** (builds everywhere, dependencies, config, migrations) review the change — each in a
**fresh session** that sees only your request and the actual diff, never the dev conversation, and cannot edit code.
**@boss** weighs the reports and decides **SHIP**, **FIX** (one click sends the must-fix list back to the dev) or **DISCUSS**.

Call any of them yourself: `@qa check the payment flow`. Give each role its own model in **Settings → Roles & reviews** —
a reviewer on a different model is an even more independent second opinion. Add more reviewers with [plugins](plugins).

## The AI's IDE tools (MCP)

openxpy runs a local MCP server that the agent uses to work in your IDE — you see everything it does:

`open_file`, `get_ide_context`, `list_runs`, `start_run`, `stop_run`, `get_run_output`, `get_problems`, `get_debug_state`,
`debug_evaluate`, `get_snapshots`, `list_databases`, `db_schema`, `run_sql` (read-only), `list_api_endpoints`,
`send_http_request`, `get_architecture`, `get_request_flow`, `show_request_flow`.
