---
title: Plugins
nav_order: 5
---

# Plugins

A plugin is one **`plugin.json`** file. No plugin code runs inside openxpy, so installing a plugin is safe; commands a
plugin adds run as normal processes you can see in the Run panel.

## Where plugins live

| | |
|---|---|
| **Your plugins** | the plugins folder (Settings → Plugins → *Open plugins folder*), one sub-folder per plugin |
| **A project's plugin** | `.openxpy/plugin.json` in the repository — everyone who opens the project gets it |

**Settings → Plugins** lists them, switches them on and off, installs from a Git URL, and *Create a plugin* makes a starter
you can edit. Invalid manifests are shown with the exact error.

## What a plugin can add

```json
{
  "name": "security-review",
  "version": "1.0.0",
  "description": "An extra reviewer, a command, a prompt and a theme",
  "contributes": {
    "roles": [
      { "id": "security", "name": "Security", "tagline": "Finds security holes", "reviewer": true,
        "color": "#f85149", "icon": "shield",
        "prompt": "You are @security: an independent application-security reviewer …" }
    ],
    "commands": [
      { "id": "scan-secrets", "title": "Scan for committed secrets",
        "command": "git grep -nIiE \"(secret|password|token)[[:space:]]*[:=]\" -- .", "context": ["palette", "file"] }
    ],
    "runConfigs": [
      { "name": "Seed database", "command": "python scripts/seed.py", "kind": "task", "group": "Setup", "when": "exists:scripts/seed.py" }
    ],
    "mcpServers": {
      "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }
    },
    "prompts": [ { "title": "Threat model", "text": "Make a short threat model of this project." } ],
    "themes": [ { "id": "high-contrast", "name": "High contrast", "base": "dark", "colors": { "--bg": "#000000", "--accent": "#ffd400" } } ]
  }
}
```

### `roles`

| field | |
|---|---|
| `id` | lower-case, used as `@id` in the chat (built-in names are reserved) |
| `prompt` | the role's instructions. openxpy adds the independence rules, the IDE tools and the verdict format |
| `reviewer` | `true` → also reviews **every change** in the background next to @product, @qa and @release; @boss weighs its report |
| `name`, `tagline`, `color`, `icon` | how it looks ([codicon](https://microsoft.github.io/vscode-codicons/dist/codicon.html) names) |

### `commands`

`command` is a shell command. Variables: `${file}`, `${fileDir}`, `${fileName}`, `${line}`, `${selection}`, `${project}`.
`context`: where it appears — `palette` (command palette), `editor` (editor right-click), `file` (project tree right-click).

### `runConfigs`

Shown in the Run panel. `kind`: `service` (keeps running) or `task`. `group`: `Setup`, `Run`, `Build`, `Test`, `Custom`, …
`when`: `exists:<path>` or `language:<python|java|kotlin|typescript|node|go|rust>`.

### `mcpServers`

Extra tools for the AI, in the same format as Claude Code's `mcpServers` setting. They're allowed for the dev and reviewers.

### `prompts` and `themes`

Prompts appear as suggestions in an empty chat. Themes override the CSS color variables (`--bg`, `--bg-2`, `--bg-3`,
`--text`, `--text-2`, `--border`, `--accent`, …) on top of a `dark` or `light` base; pick them in Settings → Appearance.

A complete example lives in [`examples/plugins/security-review`](https://github.com/xiaopeiyi0704/openxpy/tree/main/examples/plugins/security-review).
