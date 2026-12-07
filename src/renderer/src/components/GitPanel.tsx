import { useEffect, useRef, useState } from 'react'
import type { GitBranch, GitCommit, GitFileChange } from '@shared/types'
import { useStore, setState, activeProject, refreshGit, openDiff, openFile, showMenu, toast, draft, addContext, type MenuItem } from '../store'
import { fileIcon } from './icons'

const STATUS: Record<string, { label: string; cls: string }> = {
  M: { label: 'M', cls: 'mod' }, A: { label: 'A', cls: 'add' }, D: { label: 'D', cls: 'del' }, R: { label: 'R', cls: 'ren' }, C: { label: 'C', cls: 'ren' },
  '?': { label: 'U', cls: 'add' }, U: { label: '!', cls: 'del' }, T: { label: 'T', cls: 'mod' }
}

export function GitPanel() {
  const project = useStore(activeProject)
  const st = useStore((s) => s.gitStatus)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const historyFile = useStore((s) => s.gitHistoryFile)
  // "File history" / "Project history" from a right-click menu opens the History section
  useEffect(() => { if (historyFile !== null) setShowHistory(true) }, [historyFile])
  const [newBranch, setNewBranch] = useState<string | null>(null)

  useEffect(() => {
    void refreshGit()
    const f = () => void refreshGit()
    window.addEventListener('focus', f)
    const t = setInterval(f, 5000)
    return () => { window.removeEventListener('focus', f); clearInterval(t) }
  }, [project?.path])

  if (!project) return null
  const cwd = project.path

  const act = async (label: string, fn: () => Promise<unknown>, okMsg?: string) => {
    setBusy(label)
    try { await fn(); if (okMsg) toast(okMsg) } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null); void refreshGit() }
  }

  if (!st) return <div className="empty-hint">Loading…</div>
  if (!st.isRepo) {
    return (
      <div className="git-empty">
        <i className="codicon codicon-source-control" />
        <p>This folder isn't tracked by git yet.</p>
        <button className="btn primary" onClick={() => act('init', () => window.api.gitInit(cwd), 'Git repository created')}>Start tracking changes (git init)</button>
      </div>
    )
  }

  const total = st.staged.length + st.unstaged.length + st.conflicts.length
  const commit = async (andPush: boolean, amend = false) => {
    if (!msg.trim() && !amend) return toast('Write a short message first (or click ✨ to let the AI write it)', 'error')
    await act('commit', async () => {
      if (!st.staged.length) await window.api.gitStageAll(cwd) // nothing picked → commit everything (the common case)
      await window.api.gitCommit(cwd, msg.trim() || (await window.api.gitLog(cwd, 1))[0]?.subject || 'update', amend)
      setMsg('')
      if (andPush) await window.api.gitPush(cwd)
    }, andPush ? 'Committed and pushed' : 'Committed')
  }

  const aiMessage = async () => {
    setAiBusy(true)
    try { setMsg(await window.api.gitAiMessage(cwd)) } catch (e) { toast((e as Error).message, 'error') } finally { setAiBusy(false) }
  }

  const branchMenu = async (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const list: GitBranch[] = await window.api.gitBranches(cwd)
    const local = list.filter((b) => !b.remote)
    const remote = list.filter((b) => b.remote && !local.some((l) => l.name === b.name.replace(/^[^/]+\//, '')))
    const items: MenuItem[] = [
      { label: 'New branch…', icon: 'add', action: () => setNewBranch('') },
      { separator: true, label: '' },
      ...local.slice(0, 20).map((b) => ({ label: b.name, icon: b.current ? 'check' : 'git-branch', hint: b.upstream ? '' : 'local only', action: () => { if (!b.current) void act('switch', () => window.api.gitCheckout(cwd, b.name), `Switched to ${b.name}`) } })),
      ...(remote.length ? [{ separator: true, label: '' }, ...remote.slice(0, 15).map((b) => ({ label: b.name, icon: 'cloud', hint: 'remote', action: () => void act('switch', () => window.api.gitCheckout(cwd, b.name), `Checked out ${b.name}`) }))] : [])
    ]
    setState({ menu: { x: r.left, y: r.bottom + 2, items } })
  }

  const sync = st.upstream
    ? (st.behind ? { label: `Pull ${st.behind}`, icon: 'arrow-down', run: () => act('pull', () => window.api.gitPull(cwd), 'Pulled') }
      : st.ahead ? { label: `Push ${st.ahead}`, icon: 'arrow-up', run: () => act('push', () => window.api.gitPush(cwd), 'Pushed') }
      : { label: 'Up to date', icon: 'check', run: () => act('fetch', () => window.api.gitFetch(cwd)) })
    : { label: 'Publish branch', icon: 'cloud-upload', run: () => act('push', () => window.api.gitPush(cwd), `Published ${st.branch}`) }

  return (
    <div className="git-panel">
      <div className="git-top">
        <button className="git-branch" onClick={branchMenu} title="Switch or create a branch">
          <i className="codicon codicon-git-branch" /> <span>{st.branch || 'HEAD'}</span> <i className="codicon codicon-chevron-down" />
        </button>
        <span className="spacer" />
        <button className={`btn small${st.ahead || st.behind || !st.upstream ? ' primary' : ''}`} disabled={!!busy || st.empty} onClick={sync.run} title={st.upstream ? `Tracking ${st.upstream}` : 'Push this branch to the remote for the first time'}>
          <i className={`codicon codicon-${busy === 'push' || busy === 'pull' || busy === 'fetch' ? 'loading codicon-modifier-spin' : sync.icon}`} /> {sync.label}
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => act('fetch', () => window.api.gitFetch(cwd))}><i className="codicon codicon-refresh" /></button>
      </div>
      {newBranch !== null && (
        <div className="git-newbranch">
          <input autoFocus placeholder="new-branch-name" value={newBranch} onChange={(e) => setNewBranch(e.target.value.replace(/\s+/g, '-'))}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setNewBranch(null)
              if (e.key === 'Enter' && newBranch.trim()) { const b = newBranch.trim(); setNewBranch(null); void act('branch', () => window.api.gitCheckout(cwd, b, true), `Created and switched to ${b}`) }
            }} />
          <span className="muted">Enter to create · your changes come along</span>
        </div>
      )}

      <div className="commit-box">
        <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={msg.includes('\n') ? 4 : 2}
          placeholder={total ? 'What did you change? (Ctrl+Enter to commit)' : 'No changes'}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void commit(false) }} />
        <button className="icon-btn ai-msg" title="Let the AI write the message from your changes" disabled={!total || aiBusy} onClick={aiMessage}>
          <i className={`codicon codicon-${aiBusy ? 'loading codicon-modifier-spin' : 'sparkle'}`} />
        </button>
        <div className="commit-actions">
          <button className="btn primary small grow" disabled={!total || !!busy} onClick={() => commit(false)}>
            <i className="codicon codicon-check" /> Commit{!st.staged.length && total ? ' all' : ''}
          </button>
          <button className="btn small" disabled={!total || !!busy} title="Commit and push in one go" onClick={() => commit(true)}><i className="codicon codicon-cloud-upload" /> & Push</button>
          <button className="icon-btn" title="More" onClick={(e) => showMenu(e, [
            { label: 'Amend last commit', icon: 'edit', action: () => void commit(false, true) },
            { label: 'Stage everything', icon: 'add', action: () => void act('stage', () => window.api.gitStageAll(cwd)) },
            { label: 'Create pull request…', icon: 'git-pull-request-create', action: () => setState({ showBottom: true, bottomTab: 'ci' }) }
          ])}><i className="codicon codicon-ellipsis" /></button>
        </div>
      </div>

      <div className="git-lists">
        {!total && <div className="empty-hint"><i className="codicon codicon-pass" /> Nothing to commit — your work is saved in git.</div>}
        {st.conflicts.length > 0 && <ChangeList title="Conflicts — fix these first" kind="conflict" items={st.conflicts} cwd={cwd} act={act} />}
        {st.staged.length > 0 && <ChangeList title="Staged (will be committed)" kind="staged" items={st.staged} cwd={cwd} act={act} />}
        {st.unstaged.length > 0 && <ChangeList title={st.staged.length ? 'Not staged' : 'Changes'} kind="unstaged" items={st.unstaged} cwd={cwd} act={act} />}
        <div className="git-section-head clickable" onClick={() => setShowHistory(!showHistory)}>
          <i className={`codicon codicon-chevron-${showHistory ? 'down' : 'right'}`} /> History{historyFile ? <span className="history-file" title={historyFile}> · {historyFile.split(/[\\/]/).pop()} <i className="codicon codicon-close" title="Show the whole project" onClick={(e) => { e.stopPropagation(); setState({ gitHistoryFile: '' }) }} /></span> : null}
        </div>
        {showHistory && <History cwd={cwd} file={historyFile || undefined} />}
      </div>
    </div>
  )
}

function ChangeList({ title, kind, items, cwd, act }: { title: string; kind: 'staged' | 'unstaged' | 'conflict'; items: GitFileChange[]; cwd: string; act: (l: string, fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const sep = cwd.includes('\\') ? '\\' : '/'
  const abs = (p: string) => cwd.replace(/[\\/]+$/, '') + sep + p.replace(/\//g, sep)
  const code = (c: GitFileChange) => (kind === 'staged' ? c.index : kind === 'conflict' ? 'U' : c.work)
  const discard = (list: GitFileChange[]) => {
    if (!confirm(list.length === 1 ? `Throw away your changes to ${list[0].path}? (New files go to the trash.)` : `Throw away ${list.length} changes? (New files go to the trash.)`)) return
    void act('discard', () => window.api.gitDiscard(cwd, list.map((c) => ({ path: c.path, untracked: c.work === '?' }))))
  }
  return (
    <div className="git-section">
      <div className={`git-section-head${kind === 'conflict' ? ' conflict' : ''}`}>
        <span>{title}</span><span className="count">{items.length}</span>
        <span className="spacer" />
        {kind === 'unstaged' && <><button className="icon-btn" title="Discard all" onClick={() => discard(items)}><i className="codicon codicon-discard" /></button><button className="icon-btn" title="Stage all" onClick={() => act('stage', () => window.api.gitStage(cwd, items.map((c) => c.path)))}><i className="codicon codicon-add" /></button></>}
        {kind === 'staged' && <button className="icon-btn" title="Unstage all" onClick={() => act('unstage', () => window.api.gitUnstage(cwd, items.map((c) => c.path)))}><i className="codicon codicon-remove" /></button>}
      </div>
      {items.map((c) => {
        const s = STATUS[code(c)] || STATUS.M
        const name = c.path.split('/').pop()!
        const dir = c.path.slice(0, -name.length - 1)
        const deleted = code(c) === 'D'
        return (
          <div key={kind + c.path} className="change-row" title={c.from ? `${c.from} → ${c.path}` : c.path}
            onClick={() => (code(c) === '?' || code(c) === 'A' ? openFile(abs(c.path)) : deleted ? openDiff(abs(c.path)) : openDiff(abs(c.path)))}
            onContextMenu={(e) => showMenu(e, [
              { label: 'Open changes', icon: 'diff', action: () => void openDiff(abs(c.path)) },
              ...(!deleted ? [{ label: 'Open file', icon: 'go-to-file', action: () => void openFile(abs(c.path)) }] : []),
              ...(kind === 'conflict' ? [{ label: 'Ask AI to resolve this conflict', icon: 'sparkle', action: () => { addContext({ kind: 'file', label: c.path, path: abs(c.path) }); draft(`Resolve the git merge conflict in \`${c.path}\`: keep both sides' intent, remove the conflict markers, then stage the file with git add.`) } }] : []),
              { separator: true, label: '' },
              kind === 'staged' ? { label: 'Unstage', icon: 'remove', action: () => void act('unstage', () => window.api.gitUnstage(cwd, [c.path])) } : { label: 'Stage', icon: 'add', action: () => void act('stage', () => window.api.gitStage(cwd, [c.path])) },
              ...(kind === 'unstaged' ? [{ label: 'Discard changes', icon: 'discard', danger: true, action: () => discard([c]) }] : []),
              ...(c.work === '?' ? [{ label: 'Never track this (add to .gitignore)', icon: 'eye-closed', action: () => void act('ignore', () => addToGitignore(cwd, c.path), `Added ${c.path} to .gitignore`) }] : []),
              { label: 'File history', icon: 'history', action: () => draft(`Summarize the git history of \`${c.path}\` (git log) — who changed what and why.`) }
            ])}>
            {fileIcon(name)}
            <span className={`change-name${deleted ? ' deleted' : ''}`}>{name}</span>
            <span className="change-dir">{dir}</span>
            <span className="change-actions">
              {kind === 'unstaged' && <button className="icon-btn" title="Discard" onClick={(e) => { e.stopPropagation(); discard([c]) }}><i className="codicon codicon-discard" /></button>}
              {kind === 'staged'
                ? <button className="icon-btn" title="Unstage" onClick={(e) => { e.stopPropagation(); void act('unstage', () => window.api.gitUnstage(cwd, [c.path])) }}><i className="codicon codicon-remove" /></button>
                : <button className="icon-btn" title="Stage" onClick={(e) => { e.stopPropagation(); void act('stage', () => window.api.gitStage(cwd, [c.path])) }}><i className="codicon codicon-add" /></button>}
            </span>
            <span className={`change-status ${s.cls}`}>{s.label}</span>
          </div>
        )
      })}
    </div>
  )
}

function History({ cwd, file }: { cwd: string; file?: string }) {
  const [commits, setCommits] = useState<GitCommit[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [files, setFiles] = useState<GitFileChange[]>([])
  const branch = useStore((s) => s.gitStatus?.branch)
  const head = useRef('')
  useEffect(() => { setCommits(null); void window.api.gitLog(cwd, 80, file).then(setCommits) }, [cwd, file, branch, useStore.getState().gitStatus?.ahead])
  useEffect(() => { if (open) void window.api.gitCommitFiles(cwd, open).then(setFiles) }, [open])
  if (!commits) return <div className="empty-hint">Loading…</div>
  if (!commits.length) return <div className="empty-hint">{file ? 'No commits touch this file yet.' : 'No commits yet.'}</div>
  head.current = commits[0].hash
  const sep = cwd.includes('\\') ? '\\' : '/'
  return (
    <div className="history">
      {commits.map((c) => (
        <div key={c.hash}>
          <div className={`commit-row${open === c.hash ? ' open' : ''}`} onClick={() => (file ? void openDiff(file, { leftRev: `${c.hash}^`, rightRev: c.hash, title: `${file.split(/[\\/]/).pop()} — ${c.subject.slice(0, 40)}` }) : setOpen(open === c.hash ? null : c.hash))} title={`${c.hash}\n${c.author} · ${new Date(c.date).toLocaleString()}`}
            onContextMenu={(e) => showMenu(e, [
              { label: 'Copy commit hash', icon: 'copy', action: () => navigator.clipboard.writeText(c.hash) },
              { label: 'Explain this commit (AI)', icon: 'sparkle', action: () => draft(`Explain what commit ${c.short} ("${c.subject}") changed and why (use git show ${c.short}).`) }
            ])}>
            <span className="commit-dot" />
            <span className="commit-subject">{c.subject}</span>
            {c.refs && <span className="commit-refs">{c.refs.split(', ').filter((r) => !r.startsWith('HEAD ->')).slice(0, 2).join(' · ')}</span>}
            <span className="muted">{c.author.split(' ')[0]} · {ago(c.date)}</span>
          </div>
          {open === c.hash && files.map((f) => (
            <div key={f.path} className="change-row nested" onClick={() => openDiff(cwd.replace(/[\\/]+$/, '') + sep + f.path.replace(/\//g, sep), { leftRev: `${c.hash}^`, rightRev: c.hash })}>
              {fileIcon(f.path)}<span className="change-name">{f.path.split('/').pop()}</span><span className="change-dir">{f.path.split('/').slice(0, -1).join('/')}</span>
              <span className={`change-status ${(STATUS[f.index] || STATUS.M).cls}`}>{f.index}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Append a path to the project's .gitignore (creating it if needed). */
async function addToGitignore(cwd: string, rel: string): Promise<void> {
  const sep = cwd.includes('\\') ? '\\' : '/'
  const file = cwd.replace(/[\\/]+$/, '') + sep + '.gitignore'
  let text = ''
  try { text = (await window.api.readFile(file)).text } catch { /* new file */ }
  const entry = '/' + rel.replace(/\\/g, '/').replace(/\/$/, '')
  if (text.split(/\r?\n/).some((l) => l.trim() === entry || l.trim() === entry + '/')) return
  await window.api.writeFile(file, text + (text && !text.endsWith('\n') ? '\n' : '') + entry + '\n')
}

function ago(t: number): string {
  const s = (Date.now() - t) / 1000
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`
  return new Date(t).toLocaleDateString()
}


