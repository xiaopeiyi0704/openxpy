import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { Review, RoleId } from '@shared/types'
import { useStore, setState, activeProject, getState, draft, openFile, showMenu, closeApiTab, type BottomTab } from '../store'
import { Markdown } from './Markdown'
import { RunPanel } from './RunPanel'
import { ProblemsPanel, HierarchyPanel } from './CodePanels'
import { DebugPanel } from './DebugPanel'
import { CiPanel } from './CiPanel'
import { ApiRequestView, MethodBadge } from './ApiPanel'
import { activeSession } from '../store'
import { roleUi, allRoleIds, reviewerRoleIds, VERDICT_UI, stripVerdict } from './roles'

interface TermTab { key: number; id: number | null; cwd: string; title: string; initial?: string }

/** The tools that open in the bottom panel (picked from the right sidebar or the slim bar when the panel is closed). */
export const PANEL_TOOLS: { id: BottomTab; icon: string; label: string; tip: string }[] = [
  { id: 'run', icon: 'play-circle', label: 'Run', tip: 'Start/stop your app and read its logs' },
  { id: 'debug', icon: 'debug-alt', label: 'Debug', tip: 'Breakpoints, variables, call stack, snapshots' },
  { id: 'terminal', icon: 'terminal', label: 'Terminal', tip: 'Command line in the project folder' },
  { id: 'problems', icon: 'warning', label: 'Problems', tip: 'Errors and warnings in your code' },
  { id: 'ci', icon: 'git-pull-request', label: 'PRs & CI', tip: 'Pull requests and build pipelines' },
  { id: 'reviews', icon: 'checklist', label: 'Reviews', tip: 'Independent @product / @qa / @release reviews and @boss decisions' }
]

/** Live status next to a tool's name: running apps, debugger state, problem counts, last review verdict. */
export function PanelBadge({ id }: { id: BottomTab }) {
  const runs = useStore((s) => s.runs)
  const diags = useStore((s) => s.diagnostics)
  const reviews = useStore((s) => s.reviews)
  const ses = useStore(activeSession)
  if (id === 'run') {
    const n = Object.values(runs).filter((r) => r.status === 'running' && r.kind !== 'log').length
    if (n) return <span className="badge run">{n}</span>
    return Object.values(runs).some((r) => r.status === 'failed') ? <span className="badge err">!</span> : null
  }
  if (id === 'debug') return ses && ses.status !== 'ended' ? <span className={`badge ${ses.status === 'stopped' ? 'warn' : 'run'}`}>{ses.status === 'stopped' ? 'paused' : '●'}</span> : null
  if (id === 'problems') {
    const nErr = Object.values(diags).reduce((n, d) => n + d.filter((x) => x.severity === 'error').length, 0)
    const nWarn = Object.values(diags).reduce((n, d) => n + d.filter((x) => x.severity === 'warning').length, 0)
    return <>{nErr > 0 && <span className="badge err">{nErr}</span>}{nWarn > 0 && <span className="badge warn">{nWarn}</span>}</>
  }
  if (id === 'reviews') {
    if (reviews.some((r) => r.status === 'running')) return <i className="codicon codicon-loading codicon-modifier-spin" />
    const v = reviews[0]?.reports.boss?.verdict
    return v ? <span className={`verdict tiny ${VERDICT_UI[v].cls}`}>{VERDICT_UI[v].label}</span> : null
  }
  return null
}

export function BottomPanel() {
  const tab = useStore((s) => s.bottomTab)
  const hier = useStore((s) => s.hierarchy)
  const tool = PANEL_TOOLS.find((t) => t.id === tab)
  const apiTabs = useStore((s) => s.apiTabs)
  const apiActive = useStore((s) => s.apiActive)
  const title = tab === 'hierarchy'
    ? { icon: hier?.dir === 'outgoing' ? 'call-outgoing' : 'call-incoming', label: 'Code flow' }
    : tab === 'api' ? { icon: 'send', label: 'API test' }
    : { icon: tool?.icon || 'layout-panel', label: tool?.label || '' }
  const switchMenu = (e: React.MouseEvent) => showMenu(e, PANEL_TOOLS.map((t) => ({ label: t.label, icon: t.icon, action: () => setState({ bottomTab: t.id }) })))
  return (
    <div className="bottom-panel">
      <div className="panel-head">
        <button className="panel-title" title="Switch tool" onClick={switchMenu}>
          <i className={`codicon codicon-${title.icon}`} /> {title.label} <PanelBadge id={tab} /> <i className="codicon codicon-chevron-down panel-title-caret" />
        </button>
        {tab === 'api' && (
          <div className="api-tabs">
            {apiTabs.map((t) => (
              <div key={t.key} className={`api-tab${t.key === apiActive ? ' active' : ''}`} title={`${t.method} ${t.name}`} onClick={() => setState({ apiActive: t.key })}
                onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); closeApiTab(t.key) } }}>
                <MethodBadge m={t.method} /><span>{t.name}</span>
                <button title="Close" onClick={(e) => { e.stopPropagation(); closeApiTab(t.key) }}><i className="codicon codicon-close" /></button>
              </div>
            ))}
          </div>
        )}
        <span className="spacer" />
        <button className="icon-btn" title="Hide panel (Ctrl+J)" onClick={() => setState({ showBottom: false })}><i className="codicon codicon-chevron-down" /></button>
      </div>
      <div className="panel-body">
        <div style={{ display: tab === 'terminal' ? 'flex' : 'none' }} className="fill"><Terminals visible={tab === 'terminal'} /></div>
        {tab === 'run' && <RunPanel />}
        {tab === 'debug' && <DebugPanel />}
        {tab === 'problems' && <ProblemsPanel />}
        {tab === 'ci' && <CiPanel />}
        {tab === 'hierarchy' && <HierarchyPanel />}
        {tab === 'reviews' && <Reviews />}
        {tab === 'api' && (apiActive ? <ApiRequestView key={apiActive} tabPath={apiActive} /> : <div className="empty-hint">Open an endpoint: click <b>▶ Test API</b> above a route in the code, or use <b>API</b> in the right sidebar.</div>)}
      </div>
    </div>
  )
}

// ---------------- terminals ----------------
let keySeq = 1
function Terminals({ visible }: { visible: boolean }) {
  const project = useStore(activeProject)
  const [tabs, setTabs] = useState<TermTab[]>([])
  const [active, setActive] = useState<number | null>(null)

  const add = (cwd?: string, initial?: string) => {
    const dir = cwd || getState().projects.find((p) => p.id === getState().projectId)?.path
    if (!dir) return
    const key = keySeq++
    setTabs((t) => [...t, { key, id: null, cwd: dir, title: initial ? initial.slice(0, 24) : dir.split(/[\\/]/).pop() || 'terminal', initial }])
    setActive(key)
  }

  // one terminal per project to start with
  useEffect(() => { if (project && !tabs.some((t) => t.cwd === project.path)) add(project.path) }, [project?.path])

  useEffect(() => {
    const f = (e: Event) => {
      const d = (e as CustomEvent<string | { cwd: string; command?: string }>).detail
      if (typeof d === 'string' || !d) add(d as string | undefined)
      else add(d.cwd, d.command)
      setState({ showBottom: true, bottomTab: 'terminal' })
    }
    window.addEventListener('openxpy:terminal', f)
    return () => window.removeEventListener('openxpy:terminal', f)
  })

  const close = (key: number) => {
    setTabs((all) => {
      const t = all.find((x) => x.key === key)
      if (t?.id) void window.api.killTerminal(t.id)
      const rest = all.filter((x) => x.key !== key)
      setActive((a) => (a === key ? rest[rest.length - 1]?.key ?? null : a))
      return rest
    })
  }

  return (
    <div className="terminals">
      <div className="term-views">
        {tabs.map((t) => (
          <TermView key={t.key} tab={t} visible={visible && active === t.key}
            onId={(id) => {
              setTabs((all) => all.map((x) => (x.key === t.key ? { ...x, id } : x)))
              if (t.initial) setTimeout(() => window.api.writeTerminal(id, t.initial + '\r'), 600)
            }}
            onExit={() => close(t.key)} />
        ))}
        {!tabs.length && <div className="empty-hint">No terminal. <button className="link-btn" onClick={() => add()}>Open one</button></div>}
      </div>
      <div className="term-list">
        <div className="term-list-head">
          <button className="icon-btn" title="New terminal" onClick={() => add()}><i className="codicon codicon-add" /></button>
        </div>
        {tabs.map((t) => (
          <div key={t.key} className={`term-item${active === t.key ? ' active' : ''}`} onClick={() => setActive(t.key)} title={t.cwd}>
            <i className="codicon codicon-terminal" /> <span>{t.title}</span>
            <button className="icon-btn" onClick={(e) => { e.stopPropagation(); close(t.key) }}><i className="codicon codicon-trash" /></button>
          </div>
        ))}
      </div>
    </div>
  )
}

function TermView({ tab, visible, onId, onExit }: { tab: TermTab; visible: boolean; onId: (id: number) => void; onExit: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const fit = useRef<FitAddon | null>(null)
  const idRef = useRef<number | null>(null)
  const light = useStore((s) => s.settings.theme === 'light')

  useEffect(() => {
    const term = new Terminal({
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, Menlo, monospace",
      fontSize: 13,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      theme: light ? { background: '#ffffff', foreground: '#1f2328' } : { background: '#1e1f22', foreground: '#d4d4d4', scrollbarSliderBackground: '#4e515866', selectionBackground: '#214283' }
    })
    const f = new FitAddon()
    fit.current = f
    term.loadAddon(f)
    term.open(host.current!)
    setTimeout(() => f.fit(), 0)
    let disposed = false
    const offData = window.api.onTermData(([id, data]) => { if (id === idRef.current) term.write(data) })
    const offExit = window.api.onTermExit(([id]) => { if (id === idRef.current) onExit() })
    void window.api.createTerminal(tab.cwd, term.cols, term.rows).then((id) => {
      if (disposed) { void window.api.killTerminal(id); return }
      idRef.current = id
      onId(id)
    })
    term.onData((d) => { if (idRef.current) window.api.writeTerminal(idRef.current, d) })
    term.onResize(({ cols, rows }) => { if (idRef.current) window.api.resizeTerminal(idRef.current, cols, rows) })
    // Ctrl/Cmd+C copies when there is a selection; Ctrl+V pastes
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const mod = e.ctrlKey || e.metaKey
      if (mod && e.key === 'c' && term.hasSelection()) { void navigator.clipboard.writeText(term.getSelection()); return false }
      if (mod && e.key === 'v') { void navigator.clipboard.readText().then((t) => idRef.current && window.api.writeTerminal(idRef.current, t)); return false }
      return true
    })
    const ro = new ResizeObserver(() => { try { f.fit() } catch { /* hidden */ } })
    ro.observe(host.current!)
    return () => { disposed = true; ro.disconnect(); offData(); offExit(); term.dispose() }
  }, [])

  useEffect(() => { if (visible) setTimeout(() => { try { fit.current?.fit() } catch { /* */ } }, 0) }, [visible])

  return <div className="term-view" ref={host} style={{ display: visible ? 'block' : 'none' }} />
}

// ---------------- reviews ----------------
function Reviews() {
  const reviews = useStore((s) => s.reviews)
  const project = useStore(activeProject)
  const chatId = useStore((s) => s.chat?.id)
  const [sel, setSel] = useState<string | null>(null)
  const review = reviews.find((r) => r.id === sel) || reviews[0]
  const [role, setRole] = useState<RoleId>('boss')

  if (!project) return null
  return (
    <div className="reviews">
      <div className="review-list">
        <div className="review-list-head">
          <button className="btn small primary" onClick={() => window.api.runReview(project.id, chatId)} title="Run product, QA and release review on the current uncommitted changes">
            <i className="codicon codicon-play" /> Review now
          </button>
          {reviews[0]?.status === 'running' && <button className="btn small" onClick={() => window.api.cancelReview(project.id)}>Cancel</button>}
        </div>
        {!reviews.length && <div className="empty-hint">No reviews yet. They run automatically after the AI changes files (Settings → Roles).</div>}
        {reviews.map((r) => (
          <div key={r.id} className={`review-item${review?.id === r.id ? ' active' : ''}`} onClick={() => setSel(r.id)}>
            <div className="review-item-top">
              <ReviewDots r={r} />
              <span className="review-time">{new Date(r.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div className="review-req">{r.request}</div>
          </div>
        ))}
      </div>
      {review && (
        <div className="review-detail">
          <div className="review-roles">
            {[...reviewerRoleIds(), 'boss'].map((rid) => {
              const rep = review.reports[rid]
              return (
                <button key={rid} className={`review-role${role === rid ? ' active' : ''}`} onClick={() => setRole(rid)} style={{ ['--role' as string]: roleUi(rid).color }}>
                  <i className={`codicon codicon-${roleUi(rid).icon}`} /> {roleUi(rid).name}
                  {rep?.status === 'running' && <i className="codicon codicon-loading codicon-modifier-spin" />}
                  {rep?.status === 'queued' && <span className="muted">queued</span>}
                  {rep?.verdict && <span className={`verdict tiny ${VERDICT_UI[rep.verdict].cls}`}>{VERDICT_UI[rep.verdict].label}</span>}
                </button>
              )
            })}
            <span className="spacer" />
            {review.files.length > 0 && <span className="muted">{review.files.length} files</span>}
          </div>
          <div className="review-body">
            {review.files.length > 0 && role !== 'boss' && (
              <div className="review-files">{review.files.slice(0, 30).map((f) => (
                <button key={f} className="link-btn" onClick={() => openFile(project.path.replace(/[\\/]+$/, '') + (project.path.includes('\\') ? '\\' : '/') + f.replace(/\//g, project.path.includes('\\') ? '\\' : '/'))}>{f}</button>
              ))}</div>
            )}
            <Markdown text={stripVerdict(review.reports[role]?.text || '') || (review.reports[role]?.status === 'queued' ? '_Waiting for the reviewers…_' : '_Working…_')} />
            {role === 'boss' && review.reports.boss?.verdict && review.reports.boss.verdict !== 'ship' && (
              <button className="btn primary small" onClick={() => draft(`Please fix the must-fix items from @boss's decision:\n\n${stripVerdict(review.reports.boss!.text)}`)}>
                <i className="codicon codicon-tools" /> Send fixes to Dev
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function ReviewDots({ r }: { r: Review }) {
  return (
    <span className="review-dots">
      {[...reviewerRoleIds(), 'boss'].map((rid) => {
        const rep = r.reports[rid]
        const st = rep?.status === 'running' || rep?.status === 'queued' ? 'busy' : rep?.verdict ? VERDICT_UI[rep.verdict].cls : rep?.status === 'error' ? 'bad' : 'idle'
        return <span key={rid} className={`role-dot ${st}`} title={`${roleUi(rid).name}: ${rep?.verdict || rep?.status}`} style={{ ['--role' as string]: roleUi(rid).color }}><i className={`codicon codicon-${roleUi(rid).icon}`} /></span>
      })}
    </span>
  )
}
