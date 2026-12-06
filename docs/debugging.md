---
title: Debugging
parent: Features
nav_order: 2
---

# Debugging

Supported: **Python** (debugpy), **Node.js / TypeScript** (js-debug) and **Java** (java-debug in the Java language server).
The debugger downloads itself the first time.

1. Click in the narrow strip **left of the line numbers** → a red dot (breakpoint).
2. Press **🐞** next to a run configuration (or `F5`).
3. When it pauses: variables, call stack, watch expressions, a console to evaluate code, and hover over any name to see its value.

## Special breakpoints (right-click the gutter)

| | |
|---|---|
| **Conditional** | stops only when an expression is true, e.g. `qty > 10` |
| **Logpoint** | prints a message (`total is {total}`) instead of stopping |
| **Snapshot point** | records all variables every time the line runs and **never stops the program** — ideal for servers. See them in Debug → Snapshots, or ask the AI to analyze them |

From a [request flow diagram](architecture) one click puts a breakpoint or snapshot point on **every step** of the flow.

## With the AI

While paused, click **Ask AI about this** or just ask in the chat — the AI reads the paused state (`get_debug_state`),
evaluates expressions (`debug_evaluate`) and reads snapshots (`get_snapshots`).
