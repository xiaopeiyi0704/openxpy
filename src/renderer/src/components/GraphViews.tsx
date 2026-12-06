import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArchGraph, Layer, RequestFlow } from '@shared/types'
import { useStore, activeProject, openFile, openSqlConsole, openApiRequest, requestFromEndpoint, upsertBreakpoint, draft, addContext, toast, setState } from '../store'
import { Markdown } from './Markdown'
import { limitSql } from './DbPanel'

export const LAYER_UI: Record<Layer, { label: string; color: string; icon: string }> = {
  ui: { label: 'UI', color: '#61afef', icon: 'window' },
  api: { label: 'API', color: '#e5c07b', icon: 'plug' },
  service: { label: 'Service', color: '#b47cff', icon: 'gear' },
  data: { label: 'Data access', color: '#3fb950', icon: 'layers' },
  db: { label: 'Database', color: '#f0883e', icon: 'database' },
  external: { label: 'External', color: '#8b949e', icon: 'globe' },
  other: { label: 'Shared / other', color: '#8b949e', icon: 'symbol-namespace' },
  config: { label: 'Entry & config', color: '#6e7681', icon: 'settings' },
  test: { label: 'Tests', color: '#6e7681', icon: 'beaker' }
}
const LANES: Layer[] = ['ui', 'api', 'service', 'data', 'db', 'external', 'other', 'config', 'test']

// ---------------- pan & zoom canvas ----------------
function useCanvas() {
  const [view, setView] = useState({ x: 20, y: 20, k: 1 })
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const touched = useRef(false)
  const props = {
    ref,
    onWheel: (e: React.WheelEvent) => {
      touched.current = true
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const mx = e.clientX - rect.left, my = e.clientY - rect.top
      setView((v) => {
        const k = Math.min(2.5, Math.max(0.25, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
        return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k }
      })
    },
    onPointerDown: (e: React.PointerEvent) => {
      if ((e.target as HTMLElement).closest('.gnode')) return
      touched.current = true
      drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => { const d = drag.current; if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y })) },
    onPointerUp: () => { drag.current = null }
  }
  /** Fit the graph into the canvas now and whenever the canvas is resized, until the user zooms or pans. */
  const useAutoFit = (w: number, h: number, lo: number, hi: number) => {
    const fit = () => {
      const el = ref.current
      if (!el || !w || !el.clientWidth) return
      const k = Math.min(hi, Math.max(lo, Math.min(el.clientWidth / (w + 40), el.clientHeight / (h + 40))))
      setView({ k, x: 20, y: 10 })
    }
    useEffect(() => {
      touched.current = false
      const el = ref.current
      if (!el) return
      const ro = new ResizeObserver(() => { if (!touched.current) fit() })
      ro.observe(el)
      return () => ro.disconnect()
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [w, h])
    return () => { touched.current = false; fit() }
  }
  return { view, setView, props, useAutoFit }
}

interface GNode { id: string; layer: Layer; label: string; sub: string; x: number; y: number; w: number; h: number; path?: string; line?: number; kind: 'module' | 'file' | 'table' | 'flow'; data?: unknown }
interface GEdge { from: string; to: string; kind: string; count: number; label?: string }

/** Layered layout: one column per layer, rows ordered to reduce crossings (barycenter, two sweeps). */
function layout(nodes: GNode[], edges: GEdge[], opts: { colW: number; gap: number; rowGap: number; order?: Map<string, number> }): { width: number; height: number; lanes: { layer: Layer; x: number; w: number }[] } {
  const lanes = LANES.filter((l) => nodes.some((n) => n.layer === l))
  const byLane = new Map(lanes.map((l) => [l, nodes.filter((n) => n.layer === l)]))
  const pos = new Map<string, number>()
  for (const l of lanes) byLane.get(l)!.sort((a, b) => (opts.order?.get(a.id) ?? 0) - (opts.order?.get(b.id) ?? 0) || a.label.localeCompare(b.label)).forEach((n, i) => pos.set(n.id, i))
  const nb = (id: string) => edges.filter((e) => e.from === id || e.to === id).map((e) => (e.from === id ? e.to : e.from))
  if (!opts.order) for (let sweep = 0; sweep < 2; sweep++) {
    for (const l of lanes.slice(1)) {
      const list = byLane.get(l)!
      const score = (n: GNode) => { const ns = nb(n.id).filter((x) => pos.has(x)); return ns.length ? ns.reduce((a, x) => a + pos.get(x)!, 0) / ns.length : pos.get(n.id)! }
      list.sort((a, b) => score(a) - score(b)).forEach((n, i) => pos.set(n.id, i))
    }
  }
  let height = 0
  let x = 0
  const laneX: { layer: Layer; x: number; w: number }[] = []
  const MAX_ROWS = 14
  for (const l of lanes) {
    const list = byLane.get(l)!.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!)
    const cols = Math.max(1, Math.ceil(list.length / MAX_ROWS))
    const perCol = Math.ceil(list.length / cols)
    list.forEach((n, i) => {
      const c = Math.floor(i / perCol)
      n.x = x + c * (opts.colW + 16)
      n.y = 40 + (i % perCol) * (n.h + opts.rowGap)
      height = Math.max(height, n.y + n.h + opts.rowGap)
    })
    const w = cols * opts.colW + (cols - 1) * 16
    laneX.push({ layer: l, x, w })
    x += w + opts.gap
  }
  return { width: x, height, lanes: laneX }
}

function EdgePath({ a, b, e, hot, dim }: { a: GNode; b: GNode; e: GEdge; hot: boolean; dim: boolean }) {
  const forward = b.x > a.x
  const x1 = forward ? a.x + a.w : a.x + (b.x === a.x ? a.w : 0)
  const y1 = a.y + a.h / 2
  const x2 = forward ? b.x : b.x === a.x ? b.x + b.w : b.x + b.w
  const y2 = b.y + b.h / 2
  const dx = b.x === a.x ? 60 : Math.max(40, Math.abs(x2 - x1) / 2)
  const d = b.x === a.x ? `M${x1},${y1} C${x1 + dx},${y1} ${x2 + dx},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1 + (forward ? dx : -dx)},${y1} ${x2 - (forward ? dx : -dx)},${y2} ${x2},${y2}`
  const color = e.kind === 'http' ? '#61afef' : e.kind === 'sql' ? '#f0883e' : 'var(--text-3)'
  return (
    <g className={`gedge${hot ? ' hot' : ''}${dim ? ' dim' : ''}`}>
      <path d={d} fill="none" stroke={color} strokeWidth={Math.min(1 + Math.log2(e.count + 1), 5)} strokeDasharray={e.kind === 'http' ? '6 4' : undefined} markerEnd={`url(#arrow-${e.kind})`} />
      {e.label && <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} className="gedge-label">{e.label}</text>}
    </g>
  )
}

function Defs() {
  return (
    <defs>
      {[['import', 'var(--text-3)'], ['http', '#61afef'], ['sql', '#f0883e'], ['call', 'var(--text-3)']].map(([k, c]) => (
        <marker key={k} id={`arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill={c} /></marker>
      ))}
    </defs>
  )
}

// ---------------- architecture ----------------
export function ArchView() {
  const project = useStore(activeProject)
  const conns = useStore((s) => s.dbConns)
  const [g, setG] = useState<ArchGraph | null>(null)
  const [err, setErr] = useState('')
  const [level, setLevel] = useState<'modules' | 'files'>('modules')
  const [focus, setFocus] = useState<string | null>(null) // module drilled into
  const [sel, setSel] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [showTests, setShowTests] = useState(false)
  const [explain, setExplain] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { view, props, useAutoFit } = useCanvas()

  const load = async (refresh = false) => {
    if (!project) return
    setBusy(true); setErr('')
    try {
      const r = await window.api.archGraph(project.path, refresh)
      setG(r)
      if (!refresh) setLevel(r.files.filter((f) => f.layer !== 'test').length <= 45 ? 'files' : 'modules')
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  useEffect(() => { void load() }, [project?.path])

  const { nodes, edges, size } = useMemo(() => {
    if (!g) return { nodes: [] as GNode[], edges: [] as GEdge[], size: { width: 0, height: 0, lanes: [] as { layer: Layer; x: number; w: number }[] } }
    const fileById = new Map(g.files.map((f) => [f.id, f]))
    const nodes: GNode[] = []
    let edges: GEdge[] = []
    const tablesUsed = new Set<string>()
    if (level === 'modules' && !focus) {
      for (const m of g.modules) {
        if (!showTests && m.layer === 'test') continue
        nodes.push({ id: m.id, layer: m.layer, label: m.name, sub: `${m.dir === '.' ? '' : m.dir + ' · '}${m.files.length} file${m.files.length > 1 ? 's' : ''}${m.endpoints ? ` · ${m.endpoints} endpoints` : ''}`, x: 0, y: 0, w: 210, h: 46, kind: 'module', data: m })
      }
      const ids = new Set(nodes.map((n) => n.id))
      edges = g.edges.filter((e) => ids.has(e.from) && (ids.has(e.to) || e.to.startsWith('table:'))).map((e) => ({ ...e }))
    } else {
      const inFocus = (fid: string) => !focus || fileById.get(fid)?.module === focus
      const keep = new Set<string>()
      for (const f of g.files) if ((showTests || f.layer !== 'test') && inFocus(f.id)) keep.add(f.id)
      // when drilled into a module, also show its direct neighbours
      if (focus) for (const e of g.fileEdges) { if (keep.has(e.from) && fileById.has(e.to)) keep.add(e.to); if (keep.has(e.to) && fileById.has(e.from) && inFocus(e.to)) keep.add(e.from) }
      for (const id of keep) {
        const f = fileById.get(id)!
        if (!showTests && f.layer === 'test') continue
        nodes.push({ id, layer: f.layer, label: f.rel.split('/').pop()!, sub: `${f.rel.split('/').slice(0, -1).join('/') || '.'} · ${f.lines} lines${f.endpoints ? ` · ${f.endpoints} endpoints` : ''}`, x: 0, y: 0, w: 210, h: 46, kind: 'file', path: f.path, data: f })
      }
      const ids = new Set(nodes.map((n) => n.id))
      edges = g.fileEdges.filter((e) => ids.has(e.from) && (ids.has(e.to) || e.to.startsWith('table:'))).map((e) => ({ ...e }))
    }
    for (const e of edges) if (e.to.startsWith('table:')) tablesUsed.add(e.to)
    const used = g.tables.filter((t) => tablesUsed.has(`table:${t.name}`))
    if (used.length > 10) {
      // too many to draw one by one: one node for the whole data store, the list is in the side panel
      nodes.push({ id: 'tables:*', layer: 'db', label: `${used.length} tables`, sub: 'click to see them all', x: 0, y: 0, w: 170, h: 46, kind: 'table', data: { name: '*', ops: [], files: [], all: used } })
      const merged = new Map<string, GEdge>()
      for (const e of edges) {
        if (!e.to.startsWith('table:')) continue
        const k = e.from
        const cur = merged.get(k)
        if (cur) cur.count += e.count
        else merged.set(k, { ...e, to: 'tables:*' })
      }
      edges = [...edges.filter((e) => !e.to.startsWith('table:')), ...merged.values()]
    } else for (const t of used) nodes.push({ id: `table:${t.name}`, layer: 'db', label: t.name, sub: t.ops.join(' · '), x: 0, y: 0, w: 170, h: 40, kind: 'table', data: t })
    const size = layout(nodes, edges, { colW: 210, gap: 90, rowGap: 14 })
    return { nodes, edges, size }
  }, [g, level, focus, showTests])

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const ql = q.trim().toLowerCase()
  const hits = new Set(ql ? nodes.filter((n) => `${n.label} ${n.sub}`.toLowerCase().includes(ql)).map((n) => n.id) : [])
  const neighbours = useMemo(() => {
    if (!sel) return null
    const s = new Set([sel])
    for (const e of edges) { if (e.from === sel) s.add(e.to); if (e.to === sel) s.add(e.from) }
    return s
  }, [sel, edges])
  const selNode = sel ? byId.get(sel) : undefined

  const fit = useAutoFit(size.width, size.height, 0.6, 1.2)

  const explainIt = async () => {
    if (!project || !g) return
    setExplain('')
    try {
      const lines = [`${g.stats.files} files, ${g.stats.lines} lines, ${g.stats.endpoints} endpoints.`, ...g.modules.filter((m) => m.layer !== 'test').map((m) => `[${m.layer}] ${m.dir}: ${m.files.length} files`), ...g.edges.map((e) => `${e.from} → ${e.to} (${e.count}, ${e.kind})`)]
      setExplain(await window.api.graphExplain(project.path, 'arch', lines.join('\n')))
    } catch (e) { setExplain(`⚠ ${(e as Error).message}`) }
  }

  if (!project) return null
  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <b><i className="codicon codicon-type-hierarchy" /> Architecture</b>
        {g && <span className="muted">{g.stats.files} files · {g.stats.lines.toLocaleString()} lines · {g.stats.endpoints} endpoints · {g.tables.length} tables</span>}
        {focus && <button className="chip on" onClick={() => { setFocus(null); setSel(null) }}><i className="codicon codicon-arrow-left" /> All · {focus}</button>}
        <span className="spacer" />
        {!focus && <div className="level-chips"><button className={`chip${level === 'modules' ? ' on' : ''}`} onClick={() => setLevel('modules')}>Modules</button><button className={`chip${level === 'files' ? ' on' : ''}`} onClick={() => setLevel('files')}>Files</button></div>}
        <label className="inline muted"><input type="checkbox" checked={showTests} onChange={(e) => setShowTests(e.target.checked)} /> tests</label>
        <input className="run-search" placeholder="Find…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="icon-btn" title="Fit to screen" onClick={fit}><i className="codicon codicon-screen-full" /></button>
        <button className="icon-btn" title="Re-analyze" onClick={() => void load(true)}><i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'refresh'}`} /></button>
        <button className="btn small ai" onClick={explainIt}><i className="codicon codicon-sparkle" /> Explain this architecture</button>
      </div>
      <div className="graph-main">
        <div className="graph-canvas" {...props} onClick={(e) => { if (e.target === e.currentTarget || (e.target as Element).tagName === 'svg') setSel(null) }}>
          {err && <div className="ci-error">{err}</div>}
          {g && !nodes.length && <div className="empty-hint">No source files found.</div>}
          <svg width="100%" height="100%">
            <Defs />
            <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
              {size.lanes.map((l) => (
                <g key={l.layer}>
                  <rect x={l.x - 14} y={0} width={l.w + 28} height={Math.max(size.height, 200)} rx={10} className="lane-bg" />
                  <text x={l.x} y={22} className="lane-title" fill={LAYER_UI[l.layer].color}>{LAYER_UI[l.layer].label.toUpperCase()}</text>
                </g>
              ))}
              {edges.map((e, i) => {
                const a = byId.get(e.from), b = byId.get(e.to)
                if (!a || !b) return null
                const hot = !!neighbours && neighbours.has(e.from) && neighbours.has(e.to) && (e.from === sel || e.to === sel)
                return <EdgePath key={i} a={a} b={b} e={e} hot={hot} dim={!!neighbours && !hot} />
              })}
              {nodes.map((n) => (
                <g key={n.id} className={`gnode${sel === n.id ? ' sel' : ''}${neighbours && !neighbours.has(n.id) ? ' dim' : ''}${hits.has(n.id) ? ' hit' : ''}`} transform={`translate(${n.x},${n.y})`}
                  onClick={(e) => { e.stopPropagation(); setSel(n.id) }}
                  onDoubleClick={() => { if (n.kind === 'module') { setFocus(n.id); setSel(null) } else if (n.path) void openFile(n.path) }}>
                  <rect width={n.w} height={n.h} rx={7} className="gnode-box" />
                  <rect width={4} height={n.h} rx={2} fill={LAYER_UI[n.layer].color} />
                  <text x={12} y={19} className="gnode-label">{n.label.length > 26 ? n.label.slice(0, 25) + '…' : n.label}</text>
                  <text x={12} y={35} className="gnode-sub">{n.sub.length > 34 ? n.sub.slice(0, 33) + '…' : n.sub}</text>
                </g>
              ))}
            </g>
          </svg>
          <div className="graph-legend">
            <span><i style={{ background: 'var(--text-3)' }} /> imports / calls</span>
            <span><i className="dash" /> HTTP (frontend → backend)</span>
            <span><i style={{ background: '#f0883e' }} /> reads / writes table</span>
            <span className="muted">scroll to zoom · drag to move · double-click to open</span>
          </div>
        </div>
        {(selNode || explain !== null) && (
          <div className="graph-side">
            {explain !== null && (
              <div className="graph-explain">
                <div className="git-section-head"><span>AI explanation</span><span className="spacer" /><button className="icon-btn" onClick={() => setExplain(null)}><i className="codicon codicon-close" /></button></div>
                {explain === '' ? <div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Reading the project…</div> : <div className="md-wrap"><Markdown text={explain} /></div>}
              </div>
            )}
            {selNode && g && <NodeDetails n={selNode} g={g} edges={edges} byId={byId} conns={conns.map((c) => ({ id: c.id, kind: c.kind }))} drill={() => { setFocus(selNode.id); setSel(null) }} />}
          </div>
        )}
      </div>
    </div>
  )
}

function NodeDetails({ n, g, edges, byId, conns, drill }: { n: GNode; g: ArchGraph; edges: GEdge[]; byId: Map<string, GNode>; conns: { id: string; kind: 'postgres' | 'mysql' | 'oracle' | 'sqlserver' }[]; drill: () => void }) {
  const out = edges.filter((e) => e.from === n.id)
  const inc = edges.filter((e) => e.to === n.id)
  const fileById = new Map(g.files.map((f) => [f.id, f]))
  const files = n.kind === 'module' ? (n.data as { files: string[] }).files.map((id) => fileById.get(id)!).filter(Boolean) : n.kind === 'table' ? (n.data as { files: string[] }).files.map((id) => fileById.get(id)!).filter(Boolean) : []
  const label = (id: string) => byId.get(id)?.label || id.replace(/^table:/, '')
  const allTables = (n.data as { all?: { name: string; ops: string[]; files: string[] }[] }).all
  return (
    <div className="node-details">
      <div className="git-section-head"><span style={{ color: LAYER_UI[n.layer].color }}>{LAYER_UI[n.layer].label}</span></div>
      <div className="nd-title">{n.kind === 'table' && <i className="codicon codicon-database" />} {n.label}</div>
      <div className="muted nd-sub">{n.sub}</div>
      <div className="nd-actions">
        {n.kind === 'module' && <button className="btn small" onClick={drill}><i className="codicon codicon-zoom-in" /> Show its files</button>}
        {n.path && <button className="btn small" onClick={() => openFile(n.path!)}><i className="codicon codicon-go-to-file" /> Open</button>}
        {n.kind === 'table' && !allTables && conns[0] && <button className="btn small" onClick={() => openSqlConsole(conns[0].id, limitSql(conns[0].kind, n.label), true)}><i className="codicon codicon-table" /> Show rows</button>}
        <button className="btn small ai" onClick={() => draft(n.kind === 'table' ? `Explain the database table \`${n.label}\`: what it stores and which code reads or writes it.` : `Explain what \`${n.kind === 'module' ? (n.data as { dir: string }).dir : (n.data as { rel: string }).rel}\` does, what depends on it and what it depends on (use get_architecture).`)}><i className="codicon codicon-sparkle" /> Ask AI</button>
      </div>
      {out.length > 0 && <><div className="debug-section-title">Uses ({out.length})</div>{out.map((e, i) => <div key={i} className="nd-row" onClick={() => byId.get(e.to)?.path && openFile(byId.get(e.to)!.path!)}><i className={`codicon codicon-${e.kind === 'sql' ? 'database' : e.kind === 'http' ? 'globe' : 'arrow-right'}`} /> {label(e.to)} {e.count > 1 && <span className="muted">×{e.count}</span>}</div>)}</>}
      {inc.length > 0 && <><div className="debug-section-title">Used by ({inc.length})</div>{inc.map((e, i) => <div key={i} className="nd-row" onClick={() => byId.get(e.from)?.path && openFile(byId.get(e.from)!.path!)}><i className="codicon codicon-arrow-left" /> {label(e.from)} {e.count > 1 && <span className="muted">×{e.count}</span>}</div>)}</>}
      {allTables && <><div className="debug-section-title">Tables & collections ({allTables.length})</div>{allTables.map((t) => <div key={t.name} className="nd-row" title={t.files.join('\n')} onClick={() => conns[0] && openSqlConsole(conns[0].id, limitSql(conns[0].kind, t.name), true)}><i className="codicon codicon-database" /> {t.name} <span className="muted">{t.ops.join(' · ')} · {t.files.length} file{t.files.length > 1 ? 's' : ''}</span></div>)}</>}
      {files.length > 0 && <><div className="debug-section-title">Files ({files.length})</div>{files.slice(0, 80).map((f) => <div key={f.id} className="nd-row" onClick={() => openFile(f.path)}><span className="nd-dot" style={{ background: LAYER_UI[f.layer].color }} /> {f.rel}</div>)}</>}
    </div>
  )
}

// ---------------- request flow ----------------
export function FlowView({ tabPath, target }: { tabPath: string; target: { method?: string; path?: string; file?: string; line?: number } }) {
  const project = useStore(activeProject)
  const endpoints = useStore((s) => s.endpoints)
  const [flow, setFlow] = useState<RequestFlow | null>(null)
  const [err, setErr] = useState('')
  const [explain, setExplain] = useState<string | null>(null)
  const { view, props, useAutoFit } = useCanvas()

  const load = async () => {
    if (!project) return
    setErr('')
    try { setFlow(await window.api.requestFlow(project.path, target)) } catch (e) { setErr((e as Error).message) }
  }
  useEffect(() => { void load() }, [tabPath])

  const { nodes, edges, size } = useMemo(() => {
    if (!flow) return { nodes: [] as GNode[], edges: [] as GEdge[], size: { width: 0, height: 0, lanes: [] as { layer: Layer; x: number; w: number }[] } }
    // order = discovery order (BFS from the UI / endpoint), which reads top-to-bottom
    const order = new Map(flow.nodes.map((n, i) => [n.id, i]))
    const nodes: GNode[] = flow.nodes.map((n) => ({
      id: n.id, layer: n.layer === 'config' || n.layer === 'other' ? 'service' : n.layer, label: n.label, kind: 'flow',
      sub: n.kind === 'db' ? `table · ${n.detail || ''}` : n.kind === 'http' ? `HTTP endpoint${n.detail ? ' · ' + n.detail : ''}` : n.kind === 'external' ? `external · ${n.detail || ''}` : `${(n.detail || '').split('/').slice(-2).join('/')}${n.line ? ':' + n.line : ''}`,
      x: 0, y: 0, w: 220, h: 50, path: n.path, line: n.line, data: n
    }))
    const edges: GEdge[] = flow.edges.map((e) => ({ from: e.from, to: e.to, kind: e.to.startsWith('db:') ? 'sql' : e.to.startsWith('http:') ? 'http' : 'call', count: 1, label: e.label }))
    const size = layout(nodes, edges, { colW: 220, gap: 110, rowGap: 22, order })
    return { nodes, edges, size }
  }, [flow])
  const byId = new Map(nodes.map((n) => [n.id, n]))

  const fit = useAutoFit(size.width, size.height, 0.35, 1.1)

  const endpoint = flow?.start.path ? endpoints.find((e) => e.path === flow.start.path && (!flow.start.method || e.method === flow.start.method)) : undefined
  const fnNodes = flow?.nodes.filter((n) => n.kind === 'function' && n.path && n.line) || []

  const breakpointsAlong = () => {
    // the first line inside each function, so it stops when the function runs (not when it is defined)
    for (const n of fnNodes) upsertBreakpoint(n.path!, n.line! + 1, { enabled: true })
    toast(`Added ${fnNodes.length} breakpoints along the flow — start the app with 🐞 Debug and send the request`)
  }
  const snapshotsAlong = () => {
    for (const n of fnNodes) upsertBreakpoint(n.path!, n.line! + 1, { enabled: true, snapshot: true })
    toast(`Added ${fnNodes.length} snapshot points — values are recorded at every hop without stopping`)
  }
  const flowText = () => !flow ? '' : [`Request flow: ${flow.title}`, ...flow.nodes.map((n) => `- [${n.layer}] ${n.label}${n.path ? ` — ${n.path}:${n.line}` : n.detail ? ` (${n.detail})` : ''}`), 'Edges:', ...flow.edges.map((e) => `  ${byId.get(e.from)?.label} → ${byId.get(e.to)?.label}${e.label ? ` (${e.label})` : ''}`), ...(flow.gaps.length ? ['Unresolved:', ...flow.gaps.map((g) => `  - ${g}`)] : [])].join('\n')
  const explainIt = async () => {
    if (!project || !flow) return
    setExplain('')
    try { setExplain(await window.api.graphExplain(project.path, 'flow', flowText())) } catch (e) { setExplain(`⚠ ${(e as Error).message}`) }
  }

  return (
    <div className="graph-view">
      <div className="graph-toolbar">
        <b><i className="codicon codicon-git-merge" /> Request flow</b>
        <span className="flow-title">{flow?.title}</span>
        <span className="spacer" />
        {endpoint && <button className="btn small" onClick={() => openApiRequest(requestFromEndpoint(endpoint))} title="Open this endpoint in the API tester"><i className="codicon codicon-send" /> Try it</button>}
        {fnNodes.length > 0 && <button className="btn small" onClick={breakpointsAlong} title="A breakpoint at every step of the flow"><i className="codicon codicon-debug-breakpoint" /> Breakpoints on each step</button>}
        {fnNodes.length > 0 && <button className="btn small" onClick={snapshotsAlong} title="Record variables at every step without stopping"><i className="codicon codicon-device-camera" /> Snapshot each step</button>}
        <button className="icon-btn" title="Fit to screen" onClick={fit}><i className="codicon codicon-screen-full" /></button>
        <button className="icon-btn" title="Re-analyze" onClick={() => void load()}><i className="codicon codicon-refresh" /></button>
        <button className="btn small ai" onClick={explainIt}><i className="codicon codicon-sparkle" /> Explain this flow</button>
      </div>
      <div className="graph-main">
        <div className="graph-canvas" {...props}>
          {err && <div className="ci-error">{err}</div>}
          {!flow && !err && <div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Tracing…</div>}
          <svg width="100%" height="100%">
            <Defs />
            <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
              {size.lanes.map((l) => (
                <g key={l.layer}>
                  <rect x={l.x - 14} y={0} width={l.w + 28} height={Math.max(size.height, 200)} rx={10} className="lane-bg" />
                  <text x={l.x} y={22} className="lane-title" fill={LAYER_UI[l.layer].color}>{LAYER_UI[l.layer].label.toUpperCase()}</text>
                </g>
              ))}
              {edges.map((e, i) => { const a = byId.get(e.from), b = byId.get(e.to); return a && b ? <EdgePath key={i} a={a} b={b} e={e} hot={false} dim={false} /> : null })}
              {nodes.map((n) => (
                <g key={n.id} className={`gnode flow ${(n.data as { kind: string }).kind}`} transform={`translate(${n.x},${n.y})`} onClick={() => n.path && openFile(n.path, n.line)} style={{ cursor: n.path ? 'pointer' : 'default' }}>
                  <rect width={n.w} height={n.h} rx={8} className="gnode-box" />
                  <rect width={4} height={n.h} rx={2} fill={LAYER_UI[n.layer].color} />
                  <text x={12} y={21} className="gnode-label">{n.label.length > 28 ? n.label.slice(0, 27) + '…' : n.label}</text>
                  <text x={12} y={38} className="gnode-sub">{n.sub.length > 36 ? n.sub.slice(0, 35) + '…' : n.sub}</text>
                </g>
              ))}
            </g>
          </svg>
          {flow && flow.gaps.length > 0 && (
            <div className="flow-gaps">
              <b><i className="codicon codicon-info" /> Not resolved automatically</b>
              {flow.gaps.slice(0, 5).map((g, i) => <div key={i}>• {g}</div>)}
              <button className="btn small ai" onClick={() => { addContext({ kind: 'text', label: `flow ${flow.title}`, text: flowText() }); draft(`Complete this request flow: read the code and fill in what the static analysis could not resolve, from the UI down to the database. Then open the diagram again with show_request_flow if you can improve it.`); setState({ showChat: true }) }}><i className="codicon codicon-sparkle" /> Complete with AI</button>
            </div>
          )}
        </div>
        {explain !== null && (
          <div className="graph-side">
            <div className="graph-explain">
              <div className="git-section-head"><span>AI explanation</span><span className="spacer" /><button className="icon-btn" onClick={() => setExplain(null)}><i className="codicon codicon-close" /></button></div>
              {explain === '' ? <div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Reading the code along the flow…</div> : <div className="md-wrap"><Markdown text={explain} /></div>}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

