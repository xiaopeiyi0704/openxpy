---
title: Running & logs
parent: Features
nav_order: 1
---

# Running & logs

## Run configurations — detected for you

| Ecosystem | What you get |
|---|---|
| Node / TS | every `package.json` script (npm, pnpm, yarn, bun), incl. `frontend/`, `backend/` … sub-folders |
| Maven | Spring Boot / Quarkus run, any class with `main()`, compile, test, package, install, clean, dependency tree |
| Gradle | `bootRun` / `run`, build, test, assemble, Android debug APK, clean, tasks |
| Python | FastAPI (uvicorn), Flask, Django, `__main__` scripts, pytest |
| Go, Rust, Docker | run / test / build, `docker compose up / down` |

The **▶** in the top bar runs the main one; the **Run** panel lists everything grouped (Setup, Run, Build, Test, …).
Add your own with **Add command** — name, command, folder, "keeps running" or "runs and finishes", environment variables.

## One-click setup

Yellow **Setup** items appear when something is missing: *Create virtualenv & install dependencies*, *Install dependencies*
(`node_modules`), *Download Gradle / Maven / a JDK*. Downloads go into openxpy's own folder — nothing global changes and no admin
rights are needed. The AI and your runs use them automatically.

## Logs

- Colors, **Errors / Warnings / Info / Debug** filters with counts, text filter, wrap, auto-scroll.
- Clickable stack traces (Python, Java/Kotlin, Node, `file:line`).
- **Fix with AI** sends the failing block to the chat.
- URLs a server prints (e.g. `http://localhost:8080`) become *open in browser* buttons.
- **Watch a log file…** tails any file (it also survives rotation).

The AI can do the same: `list_runs`, `start_run`, `stop_run`, `get_run_output`.
