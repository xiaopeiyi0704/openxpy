// Thin wrappers over the user's own `git`.
import { execFile } from 'node:child_process'

export function git(cwd: string, args: string[], timeout = 15000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0
      resolve({ code, out: String(stdout), err: String(stderr) })
    })
  })
}

export async function gitInfo(cwd: string): Promise<{ isRepo: boolean; branch?: string; changed?: number; remote?: string }> {
  const top = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (top.code !== 0) return { isRepo: false }
  const [branch, status, remote] = await Promise.all([
    git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    git(cwd, ['status', '--porcelain']),
    git(cwd, ['remote', 'get-url', 'origin'])
  ])
  return {
    isRepo: true,
    branch: branch.out.trim() || undefined,
    changed: status.out.split('\n').filter(Boolean).length,
    remote: remote.code === 0 ? remote.out.trim() : undefined
  }
}

/** A fingerprint of the working tree's uncommitted state, to tell whether a chat turn changed anything. */
export async function worktreeFingerprint(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['status', '--porcelain', '-uall'])
  if (r.code !== 0) return null
  const d = await git(cwd, ['diff', 'HEAD', '--stat'])
  return r.out + '\n' + d.out
}

/** Uncommitted changes (tracked diff + untracked file list), capped for prompts. */
export async function worktreeDiff(cwd: string, maxChars = 120_000): Promise<{ diff: string; files: string[] }> {
  const status = await git(cwd, ['status', '--porcelain', '-uall'])
  const files = status.out.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''))
  let diff = (await git(cwd, ['diff', 'HEAD'])).out
  if (!diff.trim()) diff = (await git(cwd, ['diff'])).out // repo without commits yet
  const untracked = status.out.split('\n').filter((l) => l.startsWith('??')).map((l) => l.slice(3))
  if (untracked.length) diff += `\n\nNew untracked files:\n${untracked.map((f) => '  ' + f).join('\n')}\n`
  if (diff.length > maxChars) diff = diff.slice(0, maxChars) + `\n\n[diff truncated at ${maxChars} chars — read files directly for the rest]`
  return { diff, files }
}

export async function cloneRepo(url: string, parentDir: string): Promise<{ ok: boolean; dir?: string; error?: string }> {
  const name = url.replace(/\/+$/, '').split(/[/:]/).pop()!.replace(/\.git$/, '')
  const r = await git(parentDir, ['clone', url, name], 10 * 60_000)
  if (r.code !== 0) return { ok: false, error: r.err.trim() || 'git clone failed' }
  return { ok: true, dir: `${parentDir.replace(/[\\/]+$/, '')}/${name}` }
}

// ---------------- source control (P2) ----------------
import type { GitBranch, GitCommit, GitFileChange, GitStatus } from '@shared/types'
import { shell } from 'electron'
import nodePath from 'node:path'
import { existsSync as exists } from 'node:fs'
import { homedir } from 'node:os'

/** git with no interactive prompts (credential helpers that need a UI still work, terminal prompts fail fast) */
function gitq(cwd: string, args: string[], timeout = 60_000) {
  return git(cwd, ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], timeout)
}

export async function status(cwd: string): Promise<GitStatus> {
  // untracked folders (e.g. a .venv that isn't ignored) show up as one entry, not thousands of files
  const r = await gitq(cwd, ['status', '--porcelain=v1', '-b', '-z', '--untracked-files=normal'])
  if (r.code !== 0) return { isRepo: false, ahead: 0, behind: 0, staged: [], unstaged: [], conflicts: [] }
  const parts = r.out.split('\0')
  const st: GitStatus = { isRepo: true, ahead: 0, behind: 0, staged: [], unstaged: [], conflicts: [] }
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]
    if (!e) continue
    if (e.startsWith('## ')) {
      const head = e.slice(3)
      if (head.startsWith('No commits yet on ')) { st.branch = head.slice(18); st.empty = true; continue }
      const m = head.match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/)
      st.branch = m?.[1]
      st.upstream = m?.[2]
      const ab = m?.[3] || ''
      st.ahead = Number(ab.match(/ahead (\d+)/)?.[1] || 0)
      st.behind = Number(ab.match(/behind (\d+)/)?.[1] || 0)
      continue
    }
    const x = e[0], y = e[1]
    let p = e.slice(3)
    let from: string | undefined
    if (x === 'R' || x === 'C') { from = parts[++i] }
    const ch: GitFileChange = { path: p, from, index: x, work: y }
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) { st.conflicts.push(ch); continue }
    if (x === '?' && y === '?') { st.unstaged.push({ ...ch, index: ' ', work: '?' }); continue }
    if (x !== ' ') st.staged.push(ch)
    if (y !== ' ') st.unstaged.push(ch)
    p = ''
  }
  return st
}

export async function stage(cwd: string, paths: string[]): Promise<void> { if (paths.length) await check(gitq(cwd, ['add', '-A', '--', ...paths])) }
export async function stageAll(cwd: string): Promise<void> { await check(gitq(cwd, ['add', '-A'])) }
export async function unstage(cwd: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  const r = await gitq(cwd, ['restore', '--staged', '--', ...paths])
  if (r.code !== 0) await check(gitq(cwd, ['rm', '--cached', '-r', '--', ...paths])) // no HEAD yet
}

/** Throw away local changes. Untracked files go to the OS trash (recoverable), tracked ones are restored from HEAD. */
export async function discard(cwd: string, changes: { path: string; untracked: boolean }[]): Promise<void> {
  const tracked = changes.filter((c) => !c.untracked).map((c) => c.path)
  for (const c of changes.filter((c) => c.untracked)) {
    const p = nodePath.join(cwd, c.path)
    if (exists(p)) await shell.trashItem(p)
  }
  if (tracked.length) await check(gitq(cwd, ['restore', '--staged', '--worktree', '--source=HEAD', '--', ...tracked]))
}

export async function commit(cwd: string, message: string, amend = false): Promise<string> {
  const r = await gitq(cwd, ['commit', '-m', message, ...(amend ? ['--amend'] : [])])
  if (r.code !== 0) {
    const msg = (r.err + r.out).trim()
    if (/Please tell me who you are|user\.email/i.test(msg)) throw new Error('Git doesn\'t know your name/email yet. Set them in Settings → Git, then commit again.')
    throw new Error(msg || 'commit failed')
  }
  return r.out.trim()
}

export async function push(cwd: string): Promise<string> {
  const st = await status(cwd)
  const args = st.upstream ? ['push'] : ['push', '-u', 'origin', st.branch || 'HEAD']
  const r = await gitq(cwd, args, 180_000)
  if (r.code !== 0) throw new Error(friendlyRemoteError(r.err))
  return (r.err + r.out).trim()
}
export async function pull(cwd: string): Promise<string> {
  const r = await gitq(cwd, ['pull', '--no-rebase', '--no-edit'], 180_000)
  if (r.code !== 0) throw new Error(friendlyRemoteError(r.err + r.out))
  return (r.out + r.err).trim()
}
export async function fetchAll(cwd: string): Promise<void> { await gitq(cwd, ['fetch', '--all', '--prune'], 180_000) }

function friendlyRemoteError(err: string): string {
  if (/Authentication failed|could not read Username|Permission denied \(publickey\)|403/i.test(err)) return 'The remote rejected your credentials. Connect your GitHub/Bitbucket account in Settings → Accounts, or check your SSH key.\n\n' + err.trim()
  if (/rejected.*(fetch first|non-fast-forward)/i.test(err)) return 'The remote has commits you don\'t have yet. Click Pull first, then Push again.'
  if (/CONFLICT|Automatic merge failed/i.test(err)) return 'Pull produced merge conflicts. Open the files under "Conflicts", fix them (or ask the AI), then commit.'
  return err.trim() || 'git command failed'
}

async function check(p: Promise<{ code: number; out: string; err: string }>): Promise<void> {
  const r = await p
  if (r.code !== 0) throw new Error((r.err || r.out).trim() || 'git failed')
}

export async function branches(cwd: string): Promise<GitBranch[]> {
  const r = await gitq(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(committerdate:unix)', 'refs/heads', 'refs/remotes'])
  return r.out.split('\n').filter(Boolean).map((l) => {
    const [ref, head, up, date] = l.split('\0')
    const remote = ref.startsWith('refs/remotes/')
    return { name: ref.replace(/^refs\/(heads|remotes)\//, ''), current: head === '*', remote, upstream: up || undefined, lastCommit: Number(date) * 1000 }
  }).filter((b) => !b.name.endsWith('/HEAD'))
}

export async function checkout(cwd: string, branch: string, create = false): Promise<void> {
  if (create) return check(gitq(cwd, ['switch', '-c', branch]))
  const local = branch.replace(/^origin\//, '')
  const r = await gitq(cwd, ['switch', local])
  if (r.code === 0) return
  if (branch.includes('/')) return check(gitq(cwd, ['switch', '--track', branch]))
  if (/would be overwritten|Please commit your changes or stash/i.test(r.err)) throw new Error('You have uncommitted changes that would be overwritten. Commit or stash them first.')
  throw new Error(r.err.trim())
}

export async function log(cwd: string, limit = 100, file?: string): Promise<GitCommit[]> {
  const r = await gitq(cwd, ['log', `-n${limit}`, '--format=%H%x00%h%x00%an%x00%at%x00%s%x00%D', ...(file ? ['--', file] : [])])
  return r.out.split('\n').filter(Boolean).map((l) => {
    const [hash, short, author, at, subject, refs] = l.split('\0')
    return { hash, short, author, date: Number(at) * 1000, subject, refs: refs || undefined }
  })
}

/** The commit that last changed one line (git blame). */
export async function blameLine(cwd: string, file: string, line: number): Promise<{ hash: string; author: string; date: number; subject: string } | null> {
  const rel = nodePath.isAbsolute(file) ? nodePath.relative(cwd, file) : file
  const r = await gitq(cwd, ['blame', '--porcelain', '-L', `${line},${line}`, '--', rel.split(nodePath.sep).join('/')])
  if (r.code !== 0) return null
  const hash = r.out.split(' ')[0]
  const field = (k: string) => r.out.match(new RegExp(`^${k} (.*)$`, 'm'))?.[1] || ''
  return { hash, author: field('author'), date: Number(field('author-time')) * 1000, subject: field('summary') }
}

/** Content of a file at a revision ('' when it doesn't exist there — e.g. a new file). */
export async function showFile(cwd: string, rev: string, file: string): Promise<string> {
  const rel = nodePath.isAbsolute(file) ? nodePath.relative(cwd, file) : file
  const r = await gitq(cwd, ['show', `${rev}:${rel.split(nodePath.sep).join('/')}`])
  return r.code === 0 ? r.out : ''
}

export async function commitFiles(cwd: string, hash: string): Promise<GitFileChange[]> {
  const r = await gitq(cwd, ['show', '--name-status', '--format=', '-z', hash])
  const parts = r.out.split('\0').filter(Boolean)
  const out: GitFileChange[] = []
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i]
    if (/^[RC]\d*$/.test(s)) { out.push({ index: s[0], work: ' ', from: parts[i + 1], path: parts[i + 2] }); i += 2 }
    else { out.push({ index: s[0], work: ' ', path: parts[++i] }) }
  }
  return out
}

export async function stagedDiff(cwd: string, max = 60_000): Promise<string> {
  let d = (await gitq(cwd, ['diff', '--cached'])).out
  if (!d.trim()) d = (await gitq(cwd, ['diff'])).out
  return d.length > max ? d.slice(0, max) + '\n[diff truncated]' : d
}

export async function identity(cwd: string): Promise<{ name: string; email: string }> {
  const [n, e] = await Promise.all([gitq(cwd, ['config', 'user.name']), gitq(cwd, ['config', 'user.email'])])
  return { name: n.out.trim(), email: e.out.trim() }
}
export async function setIdentity(name: string, email: string): Promise<void> {
  const home = homedir()
  if (name) await check(gitq(home, ['config', '--global', 'user.name', name]))
  if (email) await check(gitq(home, ['config', '--global', 'user.email', email]))
}
export async function initRepo(cwd: string): Promise<void> { await check(gitq(cwd, ['init'])) }
