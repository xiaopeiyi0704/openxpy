# Security

## Reporting a vulnerability

Please **do not** open a public issue. Use GitHub's private vulnerability reporting
(Security → *Report a vulnerability*) on this repository. We aim to answer within 3 working days.

## How openxpy protects you

- **AI agent permissions.** By default the agent can only change files inside the open project; on macOS/Linux its shell
  commands run in the OS sandbox, on Windows they are limited to an allowlist. *Full access* must be switched on explicitly.
- **Reviewers can't edit.** Review roles run without edit tools.
- **Local MCP server.** The IDE's tool server listens on `127.0.0.1` only and requires a random per-launch bearer token.
- **Secrets.** API keys, Git tokens and database passwords are encrypted with the OS keychain (Electron `safeStorage`) and
  never sent anywhere except the service they belong to. Database connections can be marked read-only; the AI can only
  run read queries.
- **Plugins are data.** A plugin is a JSON manifest; openxpy never loads plugin code. Commands a plugin adds run as visible
  processes in the Run panel — review a plugin's commands before enabling it, like any script.
- **Downloads.** Language servers, debuggers and build tools are fetched over HTTPS from their official sources
  (Eclipse, JetBrains, Adoptium, Gradle, Apache, PyPI, GitHub releases) into the app's own folder.
