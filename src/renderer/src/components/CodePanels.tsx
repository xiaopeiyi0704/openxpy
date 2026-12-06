import { useEffect, useState } from 'react'
import { useStore, openFile, relPath, draft, addContext } from '../store'
import { prepareHierarchy, hierarchyCalls } from '../lsp'
import { fileIcon } from './icons'

// ---------------- Problems ----------------
export function ProblemsPanel() {
  const diags = useStore((s) => s.diagnostics)
  const [filter, setFilter] = useState<'all' | 'error' | 'warning'>('all')
  const files = Object.entries(diags).map(([f, d]) => [f, d.filter((x) => (filter === 'all' ? x.severity === 'error' || x.severity === 'warning' : x.severity === filter))] as const).filter(([, d]) => d.length)
  const total = files.reduce((n, [, d]) => n + d.length, 0)
  return (
    <div className="problems">
      <div className="problems-head">
        {(['all', 'error', 'warning'] as const).map((f) => <button key={f} className={`chip${filter === f ? ' on' : ''}`} onClick={() => setFilter(f)}>{f === 'all' ? 'Errors & warnings' : f === 'error' ? 'Errors' : 'Warnings'}</button>)}
        <span className="spacer" />
        {total > 0 && <button className="btn small ai" onClick={() => draft('Fix the problems the IDE reports (use get_problems). Explain each fix briefly.')}><i className="codicon codicon-sparkle" /> Fix all with AI</button>}
      </div>
      {!total && <div className="empty-hint"><i className="codicon codicon-pass" /> No problems in open files. (Problems appear as you open files.)</div>}
      <div className="problems-body">
        {files.map(([file, list]) => (
          <div key={file}>
            <div className="search-file">{fileIcon(file)} {relPath(file)} <span className="count">{list.length}</span></div>
            {list.map((d, i) => (
              <div key={i} className="problem" onClick={() => openFile(file, d.line, d.endLine)}>
                <i className={`codicon codicon-${d.severity === 'error' ? 'error' : 'warning'} ${d.severity}`} />
                <span className="problem-msg">{d.message}</span>
                {d.source && <span className="muted">{d.source}{d.code ? `(${d.code})` : ''}</span>}
                <span className="muted">[{d.line}:{d.column}]</span>
                <button className="icon-btn" title="Ask AI to fix this" onClick={(e) => {
                  e.stopPropagation()
                  addContext({ kind: 'text', label: `${relPath(file)}:${d.line}`, path: file, startLine: d.line, text: `${d.severity}: ${d.message}` })
                  draft(`Fix this ${d.severity} at ${relPath(file)}:${d.line}: ${d.message}`)
                }}><i className="codicon codicon-sparkle" /></button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

// ---------------- Call hierarchy ----------------
interface Node { key: string; name: string; detail?: string; kind: number; file: string; line: number; raw: any; children?: Node[]; loading?: boolean; open?: boolean; callLines?: number[] }

const KIND_ICON: Record<number, string> = { 5: 'symbol-class', 6: 'symbol-method', 9: 'symbol-method', 12: 'symbol-function', 13: 'symbol-variable', 7: 'symbol-property', 2: 'symbol-module', 11: 'symbol-interface' }
const fromUri = (u: string) => { try { const url = new URL(u); let p = decodeURIComponent(url.pathname); if (/^\/[A-Za-z]:/.test(p)) p = (p[1].toUpperCase() + p.slice(2)).replace(/\//g, '\\'); return p } catch { return u } }

function toNode(item: any, callLines?: number[]): Node {
  const file = fromUri(item.uri)
  const line = (item.selectionRange || item.range).start.line + 1
  return { key: `${item.uri}:${line}:${item.name}`, name: item.name, detail: item.detail, kind: item.kind, file, line, raw: item, callLines }
}

export function HierarchyPanel() {
  const req = useStore((s) => s.hierarchy)
  const [dir, setDir] = useState<'incoming' | 'outgoing'>('incoming')
  const [roots, setRoots] = useState<Node[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [, force] = useState(0)

  useEffect(() => { if (req) setDir(req.dir) }, [req?.nonce])
  useEffect(() => {
    if (!req) return
    let alive = true
    setBusy(true)
    setRoots(null)
    void prepareHierarchy(req.file, req.line, req.column).then(async (items) => {
      if (!alive) return
      const nodes = items.map((i: any) => toNode(i))
      for (const n of nodes) await expand(n, dir)
      if (alive) { setRoots(nodes); setBusy(false) }
    })
    return () => { alive = false }
  }, [req?.nonce, dir])

  async function expand(n: Node, d = dir): Promise<void> {
    if (n.children) { n.open = !n.open; force((x) => x + 1); return }
    n.loading = true; n.open = true; force((x) => x + 1)
    const calls = await hierarchyCalls(n.file, n.raw, d)
    n.children = calls.map((c: any) => toNode(d === 'incoming' ? c.from : c.to, (c.fromRanges || []).map((r: any) => r.start.line + 1)))
    n.loading = false
    force((x) => x + 1)
  }

  if (!req) return <div className="empty-hint">Right-click a function in the editor → <b>Show Call Hierarchy</b> (or press Ctrl+Alt+H) to see who calls it and what it calls.</div>

  const render = (n: Node, depth: number): React.ReactNode => (
    <div key={n.key + depth}>
      <div className="hier-row" style={{ paddingLeft: 8 + depth * 16 }} onClick={() => openFile(n.file, depth > 0 && dir === 'incoming' && n.callLines?.[0] ? n.callLines[0] : n.line)}>
        <i className={`codicon codicon-${n.loading ? 'loading codicon-modifier-spin' : n.children && !n.children.length ? 'blank' : n.open ? 'chevron-down' : 'chevron-right'} hier-toggle`}
          onClick={(e) => { e.stopPropagation(); void expand(n) }} />
        <i className={`codicon codicon-${KIND_ICON[n.kind] || 'symbol-method'} hier-kind`} />
        <span className="hier-name">{n.name}</span>
        <span className="muted">{n.detail ? n.detail + ' · ' : ''}{relPath(n.file)}:{depth > 0 && dir === 'incoming' && n.callLines?.[0] ? n.callLines[0] : n.line}</span>
      </div>
      {n.open && n.children?.map((c) => render(c, depth + 1))}
      {n.open && n.children && !n.children.length && depth === 0 && <div className="muted" style={{ paddingLeft: 40 }}>{dir === 'incoming' ? 'No callers found.' : 'No calls found.'}</div>}
    </div>
  )

  return (
    <div className="hierarchy">
      <div className="problems-head">
        <button className={`chip${dir === 'incoming' ? ' on' : ''}`} onClick={() => setDir('incoming')}><i className="codicon codicon-call-incoming" /> Callers</button>
        <button className={`chip${dir === 'outgoing' ? ' on' : ''}`} onClick={() => setDir('outgoing')}><i className="codicon codicon-call-outgoing" /> Callees</button>
        <span className="spacer" />
        {roots?.[0] && <button className="btn small ai" onClick={() => draft(`Trace the full request flow through \`${roots[0].name}\` (${relPath(roots[0].file)}:${roots[0].line}) from the UI/entry point down to the database or external calls, as a numbered chain with file:line for every hop.`)}><i className="codicon codicon-sparkle" /> Full request flow (AI)</button>}
      </div>
      <div className="hier-body">
        {busy && <div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Analyzing…</div>}
        {!busy && roots && !roots.length && <div className="empty-hint">No function at the cursor, or the language server is still starting. Put the cursor on a function name and try again.</div>}
        {roots?.map((r) => render(r, 0))}
      </div>
    </div>
  )
}
