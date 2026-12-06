---
title: Git, PRs & CI
parent: Features
nav_order: 3
---

# Git, pull requests & CI

## Git panel (right side)

- Changes with side-by-side diffs; stage, unstage, discard (new files go to the trash, so it's recoverable).
- **Commit all** / **Commit & Push** in one click; **✨** writes the commit message from your changes.
- Switch or create branches, pull, push, publish a new branch, history with per-commit diffs.
- Merge conflicts are listed first, with **Ask AI to resolve**. Untracked folders: **Never track this** adds them to `.gitignore`.

## Pull requests & CI (bottom panel → PRs & CI)

Works with **GitHub** and **Bitbucket**:

- Open pull requests; **New** creates one — ✨ writes the title and description, and your branch is pushed for you.
- **GitHub Actions / Bitbucket Pipelines** runs for your branch, their jobs and logs. A failed job has **Fix with AI**;
  GitHub runs can be re-run.

## Accounts

openxpy first reuses what your computer already has — the login saved by git, or the GitHub CLI. Public repositories work
without any login. For private repositories (and CI logs, which both hosts only show to signed-in users) go to
**Settings → Accounts & Git** and paste a token; the button there opens the right page to create one. Tokens are encrypted
with your system keychain.
