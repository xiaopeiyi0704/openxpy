---
title: Troubleshooting
nav_order: 6
---

# Troubleshooting

**The AI doesn't answer / "not installed".** Follow the three buttons in the chat (install Claude Code, sign in, check again),
or add another model in Settings → Models.

**"Not signed in" errors.** Click **Sign in** in the chat banner (it runs `claude` in the terminal), finish the login, send again.

**The AI can't run a command on Windows.** In *Sandboxed* mode Windows only allows git inspection, file listing and build/test
tools, one command at a time. Switch to *Full access* (Settings → Agent permissions) for trusted projects.

**Java or Kotlin features are missing.** Open a `.java` / `.kt` file and click **Set up Java / Kotlin** in the banner (one-time
download). If it fails, check your internet connection and click again.

**Run configuration fails with "command not found".** Use the yellow **Setup** button (it installs Gradle, Maven, a JDK, the
virtualenv or `node_modules`). Or edit the command in the Run panel (right-click → Customize).

**Pull requests / CI say "not allowed".** Connect your account in Settings → Accounts & Git. The login saved in git on your
computer may have expired.

**Database: "Can't reach host:port".** The database isn't reachable from your computer — check VPN, firewall, host and port.

**macOS says the app can't be opened.** Right-click → Open → Open (only needed once for unsigned builds).

**Where is my data?** Settings, chats and reviews are in the app data folder (`%APPDATA%\openxpy` on Windows,
`~/Library/Application Support/openxpy` on macOS, `~/.config/openxpy` on Linux). Set `OPENXPY_DATA_DIR` to use another folder.

Still stuck? [Open an issue](https://github.com/xiaopeiyi0704/openxpy/issues/new/choose).
