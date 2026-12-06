// GitHub + Bitbucket: accounts, pull requests and CI (GitHub Actions / Bitbucket Pipelines).
// Credentials, in order: a token saved in openxpy (encrypted with the OS keychain via safeStorage),
// the GitHub CLI (`gh auth token`), then whatever git's credential manager already has for the host.
import { app, safeStorage } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AccountStatus, CiJob, CiRun, HostKind, PullRequest, RemoteRepo } from '@shared/types'
import { git } from './git'

const secretsFile = () => path.join(app.getPath('userData'), 'data', 'secrets.json')
type Cred = { user?: string; token: string; source: AccountStatus['source'] }
type Saved = Partial<Record<HostKind, { user?: string; token: string }>>

function readSaved(): Saved {
  try {
    if (!existsSync(secretsFile())) return {}
    const raw = JSON.parse(readFileSync(secretsFile(), 'utf8')) as Record<string, string>
    const out: Saved = {}
    for (const [k, v] of Object.entries(raw)) {
      const json = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(v, 'base64')) : Buffer.from(v, 'base64').toString('utf8')
      out[k as HostKind] = JSON.parse(json)
    }
    return out
  } catch { return {} }
}
async function writeSaved(s: Saved): Promise<void> {
  const raw: Record<string, string> = {}
  for (const [k, v] of Object.entries(s)) {
    if (!v) continue
    const json = JSON.stringify(v)
    raw[k] = (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(json) : Buffer.from(json, 'utf8')).toString('base64')
  }
  await fs.mkdir(path.dirname(secretsFile()), { recursive: true })
  await fs.writeFile(secretsFile(), JSON.stringify(raw, null, 2))
}

const HOSTNAME: Record<HostKind, string> = { github: 'github.com', bitbucket: 'bitbucket.org' }

function run(cmd: string, args: string[], input?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = execFile(cmd, args, { timeout: 8000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '' } }, (err, out) => resolve(err ? null : String(out)))
    if (input) { p.stdin?.end(input) }
  })
}

const credCache = new Map<HostKind, Cred | null>()
async function credential(host: HostKind): Promise<Cred | null> {
  if (credCache.has(host)) return credCache.get(host)!
  const saved = readSaved()[host]
  let c: Cred | null = saved ? { ...saved, source: 'token' } : null
  if (!c && host === 'github') {
    const t = (await run('gh', ['auth', 'token']))?.trim()
    if (t) c = { token: t, source: 'gh-cli' }
  }
  if (!c) {
    const out = await run('git', ['credential', 'fill'], `protocol=https\nhost=${HOSTNAME[host]}\n\n`)
    const user = out?.match(/^username=(.*)$/m)?.[1]
    const pass = out?.match(/^password=(.*)$/m)?.[1]
    if (pass) c = { user, token: pass, source: 'git-credential' }
  }
  credCache.set(host, c)
  return c
}

function authHeader(host: HostKind, c: Cred | null): Record<string, string> {
  if (!c) return {}
  if (host === 'github') return { authorization: `Bearer ${c.token}` }
  // Bitbucket: app passwords / API tokens use Basic auth with the username (or Atlassian e-mail)
  return c.user ? { authorization: `Basic ${Buffer.from(`${c.user}:${c.token}`).toString('base64')}` } : { authorization: `Bearer ${c.token}` }
}

/** credentials borrowed from git / gh that the host rejected (stale tokens) — don't send them again this session */
const rejected = new Set<HostKind>()

async function api<T>(host: HostKind, url: string, init: RequestInit = {}): Promise<T> {
  const c = rejected.has(host) ? null : await credential(host)
  const base = host === 'github' ? 'https://api.github.com' : 'https://api.bitbucket.org/2.0'
  const send = (cred: Cred | null) => fetch(url.startsWith('http') ? url : base + url, {
    ...init,
    headers: { accept: host === 'github' ? 'application/vnd.github+json' : 'application/json', 'user-agent': 'openxpy', 'content-type': 'application/json', ...authHeader(host, cred), ...(init.headers as Record<string, string>) }
  })
  let res = await send(c)
  // a stale token from the system's git login: forget it and try anonymously (public repos still work)
  if (res.status === 401 && c && c.source !== 'token') {
    rejected.add(host)
    credCache.set(host, null)
    res = await send(null)
  }
  if (res.status === 401 || res.status === 403) {
    credCache.delete(host)
    const body = await res.text()
    if (/rate limit/i.test(body)) throw new Error(`${host === 'github' ? 'GitHub' : 'Bitbucket'} rate limit reached. Connect your account in Settings → Accounts to get a much higher limit.`)
    throw new Error(`${host === 'github' ? 'GitHub' : 'Bitbucket'} said "not allowed". Connect your account (Settings → Accounts) with access to this repository.`)
  }
  if (res.status === 404) throw new Error(`Not found on ${HOSTNAME[host]} — the repository may be private. Connect your account in Settings → Accounts.`)
  if (!res.ok) throw new Error(`${HOSTNAME[host]} error ${res.status}: ${(await res.text()).slice(0, 300)}`)
  const ct = res.headers.get('content-type') || ''
  return (ct.includes('json') ? res.json() : res.text()) as Promise<T>
}

// ---------------- repo detection ----------------
export async function remoteOf(cwd: string): Promise<RemoteRepo | null> {
  const r = await git(cwd, ['remote', 'get-url', 'origin'])
  if (r.code !== 0) return null
  const url = r.out.trim()
  const m = url.match(/(github\.com|bitbucket\.org)[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/i)
  if (!m) return null
  const host: HostKind = m[1].toLowerCase() === 'github.com' ? 'github' : 'bitbucket'
  return { host, owner: m[2], repo: m[3], webUrl: `https://${HOSTNAME[host]}/${m[2]}/${m[3]}` }
}

async function currentBranch(cwd: string): Promise<string> { return (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() }

// ---------------- accounts ----------------
export async function accountStatus(host: HostKind): Promise<AccountStatus> {
  const c = await credential(host)
  if (!c) return { host, connected: false }
  try {
    if (host === 'github') {
      const u = await api<{ login: string }>(host, '/user')
      return { host, connected: true, user: u.login, source: c.source }
    }
    const u = await api<{ username?: string; display_name?: string }>(host, '/user')
    return { host, connected: true, user: u.username || u.display_name, source: c.source }
  } catch (e) {
    const stale = rejected.has(host) && c.source !== 'token'
    return { host, connected: false, source: c.source, error: stale ? `The ${host === 'github' ? 'GitHub' : 'Bitbucket'} login saved in git on this computer has expired. Connect with a token below (public repositories still work without one).` : (e as Error).message }
  }
}

export async function saveAccount(host: HostKind, token: string, user?: string): Promise<AccountStatus> {
  const s = readSaved()
  if (token.trim()) s[host] = { token: token.trim(), user: user?.trim() || undefined }
  else delete s[host]
  await writeSaved(s)
  credCache.delete(host)
  rejected.delete(host)
  return accountStatus(host)
}

export const TOKEN_HELP: Record<HostKind, string> = {
  github: 'https://github.com/settings/tokens/new?scopes=repo,workflow,read:org&description=openxpy',
  bitbucket: 'https://id.atlassian.com/manage-profile/security/api-tokens'
}

// ---------------- pull requests ----------------
export async function listPullRequests(cwd: string, state: 'open' | 'all' = 'open'): Promise<{ repo: RemoteRepo | null; prs: PullRequest[] }> {
  const repo = await remoteOf(cwd)
  if (!repo) return { repo, prs: [] }
  if (repo.host === 'github') {
    const list = await api<any[]>('github', `/repos/${repo.owner}/${repo.repo}/pulls?state=${state}&per_page=50&sort=updated&direction=desc`)
    return {
      repo,
      prs: list.map((p) => ({
        id: p.id, number: p.number, title: p.title, author: p.user?.login || '', url: p.html_url, source: p.head?.ref, target: p.base?.ref,
        state: p.draft ? 'draft' : p.merged_at ? 'merged' : p.state === 'closed' ? 'closed' : 'open', updatedAt: Date.parse(p.updated_at)
      }))
    }
  }
  const q = state === 'open' ? '?state=OPEN' : '?state=OPEN&state=MERGED&state=DECLINED'
  const res = await api<{ values: any[] }>('bitbucket', `/repositories/${repo.owner}/${repo.repo}/pullrequests${q}&pagelen=50`)
  return {
    repo,
    prs: res.values.map((p) => ({
      id: p.id, number: p.id, title: p.title, author: p.author?.display_name || '', url: p.links?.html?.href, source: p.source?.branch?.name, target: p.destination?.branch?.name,
      state: p.state === 'MERGED' ? 'merged' : p.state === 'DECLINED' ? 'declined' : 'open', updatedAt: Date.parse(p.updated_on)
    }))
  }
}

export async function defaultBranch(cwd: string): Promise<string> {
  const repo = await remoteOf(cwd)
  if (repo?.host === 'github') return (await api<{ default_branch: string }>('github', `/repos/${repo.owner}/${repo.repo}`)).default_branch
  if (repo?.host === 'bitbucket') return (await api<{ mainbranch?: { name: string } }>('bitbucket', `/repositories/${repo.owner}/${repo.repo}`)).mainbranch?.name || 'main'
  return 'main'
}

export async function createPullRequest(cwd: string, pr: { title: string; body: string; base: string; draft?: boolean }): Promise<string> {
  const repo = await remoteOf(cwd)
  if (!repo) throw new Error('This project has no GitHub/Bitbucket remote called "origin"')
  if (!(await credential(repo.host))) throw new Error(`Connect your ${repo.host === 'github' ? 'GitHub' : 'Bitbucket'} account first (Settings → Accounts)`)
  const head = await currentBranch(cwd)
  if (head === pr.base) throw new Error(`You are on "${head}", the same branch the PR would merge into. Create a new branch first.`)
  if (repo.host === 'github') {
    const r = await api<{ html_url: string }>('github', `/repos/${repo.owner}/${repo.repo}/pulls`, { method: 'POST', body: JSON.stringify({ title: pr.title, body: pr.body, head, base: pr.base, draft: !!pr.draft }) })
    return r.html_url
  }
  const r = await api<{ links: { html: { href: string } } }>('bitbucket', `/repositories/${repo.owner}/${repo.repo}/pullrequests`, {
    method: 'POST', body: JSON.stringify({ title: pr.title, description: pr.body, source: { branch: { name: head } }, destination: { branch: { name: pr.base } }, close_source_branch: true })
  })
  return r.links.html.href
}

// ---------------- CI ----------------
const ghStatus = (status: string, conclusion: string | null): CiRun['status'] =>
  status === 'queued' || status === 'waiting' || status === 'pending' ? 'queued'
    : status !== 'completed' ? 'running'
    : conclusion === 'success' ? 'success' : conclusion === 'cancelled' ? 'cancelled' : conclusion === 'skipped' || conclusion === 'neutral' ? 'skipped' : 'failure'

const bbStatus = (state: any): CiRun['status'] => {
  const n = state?.name
  const r = state?.result?.name || state?.stage?.name
  if (n === 'PENDING') return 'queued'
  if (n === 'IN_PROGRESS' || n === 'RUNNING') return 'running'
  if (r === 'SUCCESSFUL') return 'success'
  if (r === 'STOPPED') return 'cancelled'
  if (r === 'NOT_RUN' || r === 'SKIPPED') return 'skipped'
  return n === 'COMPLETED' ? 'failure' : 'queued'
}

export async function listCiRuns(cwd: string, branch?: string): Promise<{ repo: RemoteRepo | null; runs: CiRun[] }> {
  const repo = await remoteOf(cwd)
  if (!repo) return { repo, runs: [] }
  if (repo.host === 'github') {
    const q = branch ? `&branch=${encodeURIComponent(branch)}` : ''
    const r = await api<{ workflow_runs: any[] }>('github', `/repos/${repo.owner}/${repo.repo}/actions/runs?per_page=25${q}`)
    return {
      repo,
      runs: r.workflow_runs.map((w) => ({
        id: String(w.id), name: w.name, branch: w.head_branch, status: ghStatus(w.status, w.conclusion), url: w.html_url,
        startedAt: Date.parse(w.run_started_at || w.created_at), durationSec: w.status === 'completed' ? (Date.parse(w.updated_at) - Date.parse(w.run_started_at || w.created_at)) / 1000 : undefined,
        commit: w.head_sha?.slice(0, 7), title: w.display_title
      }))
    }
  }
  const r = await api<{ values: any[] }>('bitbucket', `/repositories/${repo.owner}/${repo.repo}/pipelines/?sort=-created_on&pagelen=25`)
  const runs = r.values.map((p) => ({
    id: p.uuid, name: `Pipeline #${p.build_number}`, branch: p.target?.ref_name || '', status: bbStatus(p.state), url: `${repo.webUrl}/pipelines/results/${p.build_number}`,
    startedAt: Date.parse(p.created_on), durationSec: p.duration_in_seconds || undefined, commit: p.target?.commit?.hash?.slice(0, 7), title: p.target?.commit?.message?.split('\n')[0]
  }))
  return { repo, runs: branch ? runs.filter((x) => x.branch === branch) : runs }
}

export async function listCiJobs(cwd: string, runId: string): Promise<CiJob[]> {
  const repo = await remoteOf(cwd)
  if (!repo) return []
  if (repo.host === 'github') {
    const r = await api<{ jobs: any[] }>('github', `/repos/${repo.owner}/${repo.repo}/actions/runs/${runId}/jobs?per_page=100`)
    return r.jobs.map((j) => ({ id: String(j.id), name: j.name, status: ghStatus(j.status, j.conclusion), url: j.html_url }))
  }
  const r = await api<{ values: any[] }>('bitbucket', `/repositories/${repo.owner}/${repo.repo}/pipelines/${encodeURIComponent(runId)}/steps/`)
  return r.values.map((s) => ({ id: s.uuid, name: s.name || 'Step', status: bbStatus(s.state) }))
}

export async function ciJobLog(cwd: string, runId: string, jobId: string): Promise<string> {
  const repo = await remoteOf(cwd)
  if (!repo) return ''
  // both hosts only hand out CI logs to signed-in users, even for public repositories
  if (!(await credential(repo.host)) || rejected.has(repo.host)) {
    throw new Error(`${repo.host === 'github' ? 'GitHub' : 'Bitbucket'} only shows CI logs to signed-in users. Connect your account in Settings → Accounts & Git, or click Open to see it in the browser.`)
  }
  let text: string
  if (repo.host === 'github') text = await api<string>('github', `/repos/${repo.owner}/${repo.repo}/actions/jobs/${jobId}/logs`)
  else text = await api<string>('bitbucket', `/repositories/${repo.owner}/${repo.repo}/pipelines/${encodeURIComponent(runId)}/steps/${encodeURIComponent(jobId)}/log`, { headers: { accept: 'text/plain, */*' } })
  // GitHub prefixes every line with a timestamp; strip it for readability
  return String(text).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /gm, '')
}

export async function rerunCi(cwd: string, runId: string): Promise<void> {
  const repo = await remoteOf(cwd)
  if (repo?.host !== 'github') throw new Error('Re-running is available for GitHub Actions; for Bitbucket use "Open in browser".')
  await api('github', `/repos/${repo.owner}/${repo.repo}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' })
}
