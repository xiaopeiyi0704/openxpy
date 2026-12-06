# Contributing to openxpy

Thanks for helping! openxpy aims to be the AI IDE that anyone can use without reading a manual — so the bar for every change
is **"would a total beginner get this without help?"**: detect instead of configure, one clear button instead of a setup guide,
plain-language errors with a way out (often *Fix with AI*).

## Develop

```bash
npm install
npm run dev          # app with hot reload
npm run typecheck    # main + renderer
npm run dist:dir     # a runnable, unpacked build in release/<version>/
npm run dist         # installers for your OS
```

Requirements: Node 20+ and git. The default model needs the Claude Code CLI; any other provider works too (Settings → Models).

Use a throwaway profile while testing so your own settings stay untouched:

```bash
OPENXPY_DATA_DIR=./.test/data npx electron . --remote-debugging-port=9333
node --experimental-websocket scripts/cdp.mjs eval "document.title" shot screen.png
```

`scripts/cdp.mjs` drives the running window (evaluate JS, screenshots, typing); `window.openxpy` exposes the UI store for tests.

## Where things live

See [CLAUDE.md](CLAUDE.md) for the architecture map (main process modules, IPC, renderer components) and the hard-won rules
(cross-OS paths, language servers, debuggers, packaging).

## Pull requests

- Keep them focused; describe what and why, and how you tested (OS + steps, screenshot for UI changes).
- `npm run typecheck` must pass. Test on Windows **and** macOS when you touch paths, processes or shells — or say which one you couldn't.
- New features: think about the AI too — should it be an MCP tool in `src/main/ideBridge.ts` so the agent can use it?
- Prefer a [plugin](docs/plugins.md) for things that only some users need.

## Code style

TypeScript strict, React function components, no new runtime dependencies without a reason (the installer size matters).
UI text is English and short. Comments explain *why*.

By contributing you agree that your contributions are licensed under the [Apache-2.0 license](LICENSE).
