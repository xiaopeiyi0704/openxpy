import { useEffect, useMemo, useState } from 'react'
import type { AccountStatus, CiJob, CiRun, PullRequest, RemoteRepo } from '@shared/types'
import { useStore, setState, activeProject, refreshGit, toast, draft, addContext } from '../store'
import { ansiSegments, levels, linkify } from './ansi'

const RUN_ICON: Record<CiRun['status'], string> = { queued: 'clock', running: 'loading codicon-modifier-spin', success: 'pass-filled', failure: 'error', cancelled: 'circle-slash', skipped: 'debug-step-over' }

export function CiPanel() {
  const project = useStore(activeProject)
  const branch = useStore((s) => s.gitStatus?.branch)
  const [repo, setRepo] = useState<RemoteRepo | null | undefined>(undefined)
  const [account, setAccount] = useState<AccountStatus | null>(null)
  const [prs, setPrs] = useState<PullRequest[]>([])
  const [runs, setRuns] = useState<CiRun[]>([])
  const [onlyBranch, setOnlyBranch] = useState(true)
  const [err, setErr] = useState('')
  const [creating, setCreating] = useState(false)
  const [run, setRun] = useState<CiRun | null>(null)
  const [tick, setTick] = useState(0)

  const cwd = project?.path || ''
  useEffect(() => {
    if (!cwd) return
    let alive = true
    void (async () => {
      const r = await window.api.hostRemote(cwd)
      if (!alive) return
      setRepo(r)
      if (!r) return
      setAccount(await window.api.hostAccount(r.host))
      try {
        const [p, c] = await Promise.all([window.api.hostPrs(cwd), window.api.ciRuns(cwd, onlyBranch ? branch : undefined)])
        if (!alive) return
        setPrs(p.prs); setRuns(c.runs); setErr('')
      } catch (e) { if (alive) setErr((e as Error).message) }
    })()
    return () => { alive = false }
  }, [cwd, branch, onlyBranch, tick])

  // keep refreshing while something is running
  useEffect(() => {
    const busy = runs.some((r) => r.status === 'running' || r.status === 'queued')
    const t = setInterval(() => setTick((x) => x + 1), busy ? 15_000 : 60_000)
    return () => clearInterval(t)
  }, [runs])

  if (!project) return null
  if (repo === undefined) return <div className="empty-hint">Loading…</div>
  if (!repo) {
    return (
      <div className="empty-hint ci-empty">
        <p>This project isn't connected to GitHub or Bitbucket (no <code>origin</code> remote on github.com / bitbucket.org).</p>
        <p>To use pull requests and CI here, clone the project from GitHub/Bitbucket (<b>Add project → Clone</b>) or add a remote in the terminal:<br /><code>git remote add origin https://github.com/you/repo.git</code></p>
      </div>
    )
  }
  const hostName = repo.host === 'github' ? 'GitHub' : 'Bitbucket'
  return (
    <div className="ci-panel">
      <div className="ci-head">
        <i className={`codicon codicon-${repo.host === 'github' ? 'github' : 'repo'}`} />
        <a className="file-link" onClick={() => window.open(repo.webUrl)}>{repo.owner}/{repo.repo}</a>
        <span className="spacer" />
        {account?.connected
          ? <span className="acct ok" title={`via ${account.source}`}><i className="codicon codicon-account" /> {account.user}</span>
          : <button className="btn small primary" onClick={() => setState({ modal: 'settings' })}><i className="codicon codicon-plug" /> Connect {hostName}</button>}
        <button className="icon-btn" title="Refresh" onClick={() => setTick((x) => x + 1)}><i className="codicon codicon-refresh" /></button>
      </div>
      {err && <div className="ci-error"><i className="codicon codicon-warning" /> {err}</div>}
      <div className="ci-body">
        <div className="ci-col">
          <div className="git-section-head">
            <span>Pull requests</span><span className="count">{prs.length}</span><span className="spacer" />
            <button className="btn small" onClick={() => setCreating(true)}><i className="codicon codicon-git-pull-request-create" /> New</button>
          </div>
          {creating && <CreatePr cwd={cwd} repo={repo} onDone={(url) => { setCreating(false); if (url) { toast('Pull request created'); window.open(url); setTick((x) => x + 1) } }} />}
          {!prs.length && !creating && <div className="empty-hint">No open pull requests.</div>}
          {prs.map((p) => (
            <div key={p.id} className="pr-row" onClick={() => window.open(p.url)} title="Open in browser">
              <i className={`codicon codicon-${p.state === 'draft' ? 'git-pull-request-draft' : 'git-pull-request'} pr-${p.state}`} />
              <div className="pr-text">
                <span className="pr-title">{p.title}</span>
                <small>#{p.number} · {p.source} → {p.target} · {p.author}</small>
              </div>
              {p.source === branch && <span className="tag">this branch</span>}
            </div>
          ))}
        </div>
        <div className="ci-col wide">
          <div className="git-section-head">
            <span>CI runs</span><span className="spacer" />
            <button className={`chip${onlyBranch ? ' on' : ''}`} onClick={() => setOnlyBranch(true)}>{branch || 'this branch'}</button>
            <button className={`chip${!onlyBranch ? ' on' : ''}`} onClick={() => setOnlyBranch(false)}>All branches</button>
          </div>
          {run ? <RunDetail cwd={cwd} run={run} host={repo.host} back={() => setRun(null)} /> : (
            <>
              {!runs.length && <div className="empty-hint">No CI runs{onlyBranch ? ' for this branch' : ''} yet. They appear here after you push.</div>}
              {runs.map((r) => (
                <div key={r.id} className="ci-row" onClick={() => setRun(r)}>
                  <i className={`codicon codicon-${RUN_ICON[r.status]} ci-${r.status}`} />
                  <div className="pr-text">
                    <span className="pr-title">{r.title || r.name}</span>
                    <small>{r.name} · {r.branch} · {r.commit} · {new Date(r.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{r.durationSec ? ` · ${fmtDur(r.durationSec)}` : ''}</small>
                  </div>
                  <i className="codicon codicon-chevron-right muted" />
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const fmtDur = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`)

function RunDetail({ cwd, run, host, back }: { cwd: string; run: CiRun; host: string; back: () => void }) {
  const [jobs, setJobs] = useState<CiJob[] | null>(null)
  const [job, setJob] = useState<CiJob | null>(null)
  const [log, setLog] = useState<string | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => { void window.api.ciJobs(cwd, run.id).then((j) => { setJobs(j); const failed = j.find((x) => x.status === 'failure'); if (failed) setJob(failed) }).catch((e) => setErr(e.message)) }, [run.id])
  useEffect(() => { if (job) { setLog(null); void window.api.ciLog(cwd, run.id, job.id).then(setLog).catch((e) => setLog(`Could not load the log: ${e.message}`)) } }, [job?.id])
  const lines = useMemo(() => (log || '').split('\n').slice(-3000), [log])
  const lv = useMemo(() => levels(lines), [lines])
  const fixWithAi = () => {
    const errIdx = lv.map((l, i) => (l === 'error' ? i : -1)).filter((i) => i >= 0)
    const from = errIdx.length ? Math.max(0, errIdx[0] - 20) : Math.max(0, lines.length - 120)
    const snippet = lines.slice(from, from + 160).join('\n')
    addContext({ kind: 'text', label: `CI: ${run.name} / ${job?.name}`, text: snippet })
    draft(`The CI job "${job?.name}" in "${run.name}" failed on branch ${run.branch}. The log excerpt is attached. Find the root cause in this codebase, fix it, and run the same check locally (list_runs / start_run) to confirm before I push.`)
  }
  return (
    <div className="ci-detail">
      <div className="ci-detail-head">
        <button className="icon-btn" onClick={back} title="Back"><i className="codicon codicon-arrow-left" /></button>
        <i className={`codicon codicon-${RUN_ICON[run.status]} ci-${run.status}`} />
        <b>{run.title || run.name}</b>
        <span className="spacer" />
        {run.status === 'failure' && host === 'github' && <button className="btn small" onClick={() => window.api.ciRerun(cwd, run.id).then(() => toast('Re-running failed jobs')).catch((e) => toast(e.message, 'error'))}><i className="codicon codicon-debug-restart" /> Re-run failed</button>}
        <button className="btn small" onClick={() => window.open(run.url)}><i className="codicon codicon-link-external" /> Open</button>
      </div>
      {err && <div className="ci-error">{err}</div>}
      <div className="ci-jobs">
        {jobs?.map((j) => (
          <button key={j.id} className={`chip${job?.id === j.id ? ' on' : ''}`} onClick={() => setJob(j)}><i className={`codicon codicon-${RUN_ICON[j.status]} ci-${j.status}`} /> {j.name}</button>
        ))}
        {jobs && !jobs.length && <span className="muted">No jobs.</span>}
      </div>
      {job && (
        <div className="ci-log">
          <div className="ci-log-bar">
            <span className="muted">{job.name} — {lines.length} lines</span><span className="spacer" />
            {(job.status === 'failure' || lv.includes('error')) && <button className="btn small ai" onClick={fixWithAi}><i className="codicon codicon-sparkle" /> Fix with AI</button>}
          </div>
          <div className="run-lines wrap">
            {log === null ? <div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Loading log…</div>
              : lines.map((l, i) => <div key={i} className={`log-line ${lv[i]}`}>{linkify(ansiSegments(l), () => {})}</div>)}
          </div>
        </div>
      )}
    </div>
  )
}

function CreatePr({ cwd, repo, onDone }: { cwd: string; repo: RemoteRepo; onDone: (url?: string) => void }) {
  const st = useStore((s) => s.gitStatus)
  const [base, setBase] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [draftPr, setDraftPr] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { void window.api.hostDefaultBranch(cwd).then(setBase).catch(() => setBase('main')) }, [])
  const ai = async () => {
    setBusy('ai')
    try { const r = await window.api.hostAiPr(cwd, base || 'main'); setTitle(r.title); setBody(r.body) } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }
  const create = async () => {
    if (!title.trim()) return toast('Give the pull request a title (or click ✨)', 'error')
    setBusy('create')
    try {
      if (!st?.upstream || st.ahead) await window.api.gitPush(cwd) // the branch must exist on the remote
      void refreshGit()
      onDone(await window.api.hostCreatePr(cwd, { title: title.trim(), body, base, draft: draftPr }))
    } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }
  const same = st?.branch === base
  return (
    <div className="create-pr form">
      <div className="row"><b>{st?.branch}</b> <i className="codicon codicon-arrow-right" /> <input value={base} onChange={(e) => setBase(e.target.value)} style={{ maxWidth: 160 }} title="Merge into this branch" /></div>
      {same && <div className="bad-text">You're on the target branch. Create a new branch in the Git panel first.</div>}
      <div className="row">
        <input value={title} placeholder="Title" onChange={(e) => setTitle(e.target.value)} />
        <button className="icon-btn" title="Write title & description with AI" disabled={!!busy} onClick={ai}><i className={`codicon codicon-${busy === 'ai' ? 'loading codicon-modifier-spin' : 'sparkle'}`} /></button>
      </div>
      <textarea rows={5} value={body} placeholder="Description (Markdown)" onChange={(e) => setBody(e.target.value)} />
      <div className="row">
        <label className="inline"><input type="checkbox" checked={draftPr} onChange={(e) => setDraftPr(e.target.checked)} /> Draft</label>
        <span className="spacer" />
        <button className="btn small" onClick={() => onDone()}>Cancel</button>
        <button className="btn small primary" disabled={!!busy || same} onClick={create}>{busy === 'create' ? 'Creating…' : `Push & create on ${repo.host === 'github' ? 'GitHub' : 'Bitbucket'}`}</button>
      </div>
    </div>
  )
}
