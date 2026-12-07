---
title: Getting started
nav_order: 2
---

# Getting started

## 1. Install

Download the installer for your system from the [latest release](https://github.com/xiaopeiyi0704/openxpy/releases/latest):

| System | File |
|---|---|
| Windows 10/11 | `openxpy-Setup-x.y.z.exe` |
| macOS (Apple Silicon / Intel) | `openxpy-x.y.z-arm64.dmg` / `openxpy-x.y.z-x64.dmg` |
| Linux | `openxpy-x.y.z-x86_64.AppImage` or `.deb` |

openxpy updates itself: new versions download in the background and install when you restart.

> **macOS:** builds that aren't signed yet show "can't be opened". Right-click the app → **Open** → **Open** once.
> **Windows:** SmartScreen may warn about a new app — click **More info → Run anyway**.

> All shortcuts can be changed in **Settings → Keyboard shortcuts**.

## 2. Open a project

Click **Open a project folder** (or **Clone from GitHub / Bitbucket** and paste a URL). From a terminal you can also run
`openxpy path/to/project`.

Opening another folder asks **This window** or **New window**. Click the project name (top bar or above the file tree) to
switch between open projects, open one in a new window, or close it — closed projects keep their chats under *Recently closed*.
Chats belong to their project.

openxpy detects the languages and build tools and offers what to run. If something is missing (a Python virtualenv,
`node_modules`, Gradle, Maven, a JDK), a yellow **Setup** button appears in the top bar — click it.

## 3. Connect a model

By default openxpy uses the **Claude Code CLI** on your computer. If it isn't installed, the chat shows three buttons:
**Install Claude Code**, **Sign in**, **Check again** — they run the official installer and login in the built-in terminal.

Prefer something else? **Settings → Models → Add model**: Anthropic API, OpenAI, OpenRouter, Ollama (local), LM Studio,
Codex CLI, Gemini CLI or any command-line tool. Each review role can use a different model.

## 4. Try it

- Ask in the chat: *"Give me a tour of this project"* — the AI explains and opens the important files.
- Press **▶** in the top bar to run the app; errors in the log get a **Fix with AI** button.
- Click the purple **architecture** button in the top bar to see how the project fits together.

## Keyboard

| | Windows / Linux | macOS |
|---|---|---|
| Go to file | `Ctrl+P` | `⌘P` |
| Command palette | `Ctrl+Shift+P` | `⌘⇧P` |
| Ask AI about the selection | `Ctrl+L` | `⌘L` |
| Search in project | `Ctrl+Shift+F` | `⌘⇧F` |
| Toggle panel / files | `Ctrl+J` / `Ctrl+B` | `⌘J` / `⌘B` |
| Debug / continue · step over · into · out · stop | `F5` · `F10` · `F11` · `Shift+F11` · `Shift+F5` | same |
| Who calls this (Code flow) | `Ctrl+Alt+H` | `⌘⌥H` |
