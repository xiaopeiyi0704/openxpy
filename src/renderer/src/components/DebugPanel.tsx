import { useEffect, useRef, useState } from 'react'
import type { DebugScope, DebugVariable, Snapshot, StackFrame } from '@shared/types'
import { useStore, setState, getState, activeProject, activeSession, debugControl, startDebug, openFile, relPath, draft, addContext, upsertBreakpoint, removeBreakpoint, showMenu, toast } from '../store'

const mod = () => (getState().platform === 'darwin' ? '⌘' : 'Ctrl+')

// ---------------- floating toolbar over the editor ----------------
export function DebugToolbar() {
  const ses = useStore(activeSession)
  if (!ses || ses.status === 'ended') return null
  const paused = ses.status === 'stopped'
  return (
    <div className="debug-toolbar" title={ses.name}>
      <span className={`debug-badge ${ses.status}`}><i className="codicon codicon-debug-alt" /> {paused ? 'Paused' : ses.status === 'starting' ? 'Starting…' : 'Running'}</span>
      {paused
        ? <button className="icon-btn" title="Continue (F5)" onClick={() => debugControl('continue')}><i className="codicon codicon-debug-continue" /></button>
        : <button className="icon-btn" title="Pause (F6)" onClick={() => debugControl('pause')} disabled={ses.status === 'starting'}><i className="codicon codicon-debug-pause" /></button>}
      <button className="icon-btn" title="Step over — run this line (F10)" disabled={!paused} onClick={() => debugControl('next')}><i className="codicon codicon-debug-step-over" /></button>
      <button className="icon-btn" title="Step into — go inside the function (F11)" disabled={!paused} onClick={() => debugControl('stepIn')}><i className="codicon codicon-debug-step-into" /></button>
      <button className="icon-btn" title="Step out — finish this function (Shift+F11)" disabled={!paused} onClick={() => debugControl('stepOut')}><i className="codicon codicon-debug-step-out" /></button>
      <button className="icon-btn" title={`Restart (${mod()}Shift+F5)`} onClick={() => debugControl('restart')}><i className="codicon codicon-debug-restart" /></button>
      <button className="icon-btn stop" title="Stop (Shift+F5)" onClick={() => debugControl('stop')}><i className="codicon codicon-debug-stop" /></button>
    </div>
  )
}

// ---------------- condition / logpoint editor ----------------
export function BreakpointDialog() {
  const dlg = useStore((s) => s.bpDialog)
  const bps = useStore((s) => s.breakpoints)
  const ref = useRef<HTMLInputElement>(null)
  const current = dlg ? bps.find((b) => b.path.toLowerCase() === dlg.path.toLowerCase() && b.line === dlg.line) : undefined
  const [value, setValue] = useState('')
  useEffect(() => {
    if (!dlg) return
    setValue((dlg.kind === 'condition' ? current?.condition : current?.logMessage) || '')
    setTimeout(() => ref.current?.focus(), 0)
  }, [dlg])
  if (!dlg) return null
  const close = () => setState({ bpDialog: null })
  const save = () => {
    upsertBreakpoint(dlg.path, dlg.line, dlg.kind === 'condition' ? { condition: value.trim() || undefined } : { logMessage: value.trim() || undefined, snapshot: false })
    close()
  }
  return (
    <div className="bp-dialog">
      <div className="bp-dialog-head">
        <i className={`codicon codicon-${dlg.kind === 'condition' ? 'debug-breakpoint-conditional' : 'debug-breakpoint-log'}`} />
        {dlg.kind === 'condition' ? 'Stop only when…' : 'Print this message (without stopping)'} <span className="muted">{relPath(dlg.path)}:{dlg.line}</span>
      </div>
      <input ref={ref} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') close() }}
        placeholder={dlg.kind === 'condition' ? 'e.g.  qty > 10   or   sku == "A1"' : 'e.g.  total is {total} for {sku}'} />
      <div className="bp-dialog-foot">
        <span className="muted">{dlg.kind === 'condition' ? 'An expression in the program\'s language.' : 'Put expressions in {braces}.'} Enter to save, Esc to cancel.</span>
        <span className="spacer" />
        <button className="btn small" onClick={close}>Cancel</button>
        <button className="btn small primary" onClick={save}>Save</button>
      </div>
    </div>
  )
}

// ---------------- the Debug tab ----------------
export function DebugPanel() {
  const ses = useStore(activeSession)
  const configs = useStore((s) => s.runConfigs)
  const [side, setSide] = useState<'console' | 'snapshots' | 'breakpoints'>('console')
  const snapshots = useStore((s) => s.snapshots)
  const bps = useStore((s) => s.breakpoints)

  if (!ses || ses.status === 'ended') {
    const debuggable = configs.filter((c) => c.debug)
    return (
      <div className="debug-panel">
        <div className="debug-empty">
          <div className="debug-steps">
            <div><span className="step">1</span> Click in the narrow strip <b>left of the line numbers</b> to put a <span className="bp-dot" /> breakpoint where you want the program to pause.<br /><small>Right-click there for conditional breakpoints, logpoints and <b>snapshot points</b> (record values without stopping).</small></div>
            <div><span className="step">2</span> Start the program in debug mode:</div>
            <div className="debug-starts">
              {debuggable.map((c) => (
                <button key={c.id} className="btn small" onClick={() => startDebug(c)}><i className="codicon codicon-debug-alt" /> Debug {c.name}</button>
              ))}
              {!debuggable.length && <span className="muted">No debuggable run configuration yet (supported: Python, Node.js, Java). Add one in the Run tab.</span>}
            </div>
            <div><span className="step">3</span> When it pauses, look at variables here, hover over names in the editor, and step with F10 / F11.</div>
          </div>
          <div className="debug-side">
            <SideTabs side={side} setSide={setSide} snaps={snapshots.length} bps={bps.length} />
            {side === 'snapshots' ? <Snapshots /> : <BreakpointList />}
          </div>
        </div>
      </div>
    )
  }

  const st = ses.stopped
  const top = st?.frames.find((f) => f.path)
  return (
    <div className="debug-panel">
      <div className="debug-head">
        <span className={`debug-badge ${ses.status}`}><i className="codicon codicon-debug-alt" /> {ses.name}</span>
        <span className="debug-where">
          {st ? <>Paused {st.reason === 'breakpoint' ? 'at a breakpoint' : st.reason === 'exception' ? 'on an exception' : `(${st.reason})`}{top && <> in <b>{top.name}</b> · <a className="file-link" onClick={() => openFile(top.path!, top.line)}>{relPath(top.path!)}:{top.line}</a></>}{st.description && st.reason === 'exception' && <span className="bad-text"> — {st.description}</span>}</>
            : ses.status === 'starting' ? 'Starting the debugger…' : 'Running — waiting for a breakpoint'}
        </span>
        <span className="spacer" />
        {st && <button className="btn small ai" onClick={() => askAiAboutState()}><i className="codicon codicon-sparkle" /> Ask AI about this</button>}
      </div>
      <div className="debug-body">
        <CallStack frames={st?.frames || []} sessionId={ses.id} />
        <div className="debug-vars">
          {st ? <Variables sessionId={ses.id} /> : <div className="empty-hint">Variables appear here when the program pauses.</div>}
          {st && <Watches sessionId={ses.id} />}
        </div>
        <div className="debug-side">
          <SideTabs side={side} setSide={setSide} snaps={snapshots.length} bps={bps.length} />
          {side === 'console' ? <Console sessionId={ses.id} paused={!!st} /> : side === 'snapshots' ? <Snapshots /> : <BreakpointList />}
        </div>
      </div>
    </div>
  )
}

function SideTabs({ side, setSide, snaps, bps }: { side: string; setSide: (s: 'console' | 'snapshots' | 'breakpoints') => void; snaps: number; bps: number }) {
  return (
    <div className="mini-tabs">
      {activeSession() && activeSession()!.status !== 'ended' && <button className={side === 'console' ? 'on' : ''} onClick={() => setSide('console')}>Console</button>}
      <button className={side === 'snapshots' ? 'on' : ''} onClick={() => setSide('snapshots')}>Snapshots{snaps > 0 && <span className="badge run">{snaps}</span>}</button>
      <button className={side === 'breakpoints' ? 'on' : ''} onClick={() => setSide('breakpoints')}>Breakpoints{bps > 0 && <span className="n-small">{bps}</span>}</button>
    </div>
  )
}

function CallStack({ frames, sessionId }: { frames: StackFrame[]; sessionId: string }) {
  const sel = useStore((s) => s.selectedFrame)
  return (
    <div className="debug-stack">
      <div className="debug-section-title">Call stack</div>
      {!frames.length && <div className="empty-hint">—</div>}
      {frames.map((f, i) => (
        <div key={f.id} className={`frame${sel?.frameId === f.id ? ' active' : ''}${!f.path || f.presentationHint === 'subtle' ? ' dim' : ''}`}
          onClick={() => { setState({ selectedFrame: { sessionId, frameId: f.id } }); if (f.path) void openFile(f.path, f.line) }}>
          {i === 0 && <i className="codicon codicon-debug-stackframe" />}
          <span className="frame-name">{f.name}</span>
          {f.path && <span className="muted">{f.path.split(/[\\/]/).pop()}:{f.line}</span>}
        </div>
      ))}
    </div>
  )
}

function Variables({ sessionId }: { sessionId: string }) {
  const sel = useStore((s) => s.selectedFrame)
  const [scopes, setScopes] = useState<DebugScope[]>([])
  useEffect(() => {
    if (!sel || sel.sessionId !== sessionId) { setScopes([]); return }
    let alive = true
    void window.api.debugScopes(sessionId, sel.frameId).then((s) => alive && setScopes(s)).catch(() => alive && setScopes([]))
    return () => { alive = false }
  }, [sel?.frameId, sessionId])
  return (
    <div className="var-tree">
      <div className="debug-section-title">Variables</div>
      {scopes.map((sc, i) => <VarNode key={sc.name + sc.ref} sessionId={sessionId} v={{ name: sc.name, value: '', ref: sc.ref }} depth={0} scope initiallyOpen={i === 0 && !sc.expensive} />)}
    </div>
  )
}

function VarNode({ sessionId, v, depth, scope, initiallyOpen }: { sessionId: string; v: DebugVariable; depth: number; scope?: boolean; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(!!initiallyOpen)
  const [kids, setKids] = useState<DebugVariable[] | null>(v.children || null)
  useEffect(() => {
    if (open && !kids && v.ref) void window.api.debugVariables(sessionId, v.ref).then(setKids).catch(() => setKids([]))
  }, [open])
  const expandable = !!v.ref || !!v.children?.length
  return (
    <div>
      <div className={`var-row${scope ? ' scope' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => expandable && setOpen(!open)}
        onContextMenu={(e) => showMenu(e, [
          { label: 'Copy value', icon: 'copy', action: () => navigator.clipboard.writeText(v.value) },
          { label: 'Ask AI about this value', icon: 'sparkle', action: () => { addContext({ kind: 'text', label: `${v.name} = …`, text: `${v.name} (${v.type || '?'}) = ${v.value}` }); draft(`While debugging, \`${v.name}\` is \`${v.value.slice(0, 200)}\`. Is that expected? Explain where it comes from (use get_debug_state).`) } }
        ])}>
        <i className={`codicon codicon-${expandable ? (open ? 'chevron-down' : 'chevron-right') : 'blank'} var-toggle`} />
        <span className="var-name">{v.name}</span>
        {!scope && <><span className="var-eq">=</span><span className={`var-value ${valueClass(v)}`} title={v.value}>{v.value}</span>{v.type && <span className="var-type">{v.type}</span>}</>}
      </div>
      {open && kids?.map((k, i) => <VarNode key={k.name + i} sessionId={sessionId} v={k} depth={depth + 1} />)}
    </div>
  )
}

const valueClass = (v: DebugVariable) => /^['"]/.test(v.value) ? 'str' : /^-?\d/.test(v.value) ? 'num' : /^(true|false|True|False|None|null|undefined|nil)$/.test(v.value) ? 'kw' : ''

function Watches({ sessionId }: { sessionId: string }) {
  const sel = useStore((s) => s.selectedFrame)
  const [list, setList] = useState<string[]>(() => JSON.parse(localStorage.getItem('openxpy.watches') || '[]'))
  const [vals, setVals] = useState<Record<string, string>>({})
  const [input, setInput] = useState('')
  useEffect(() => { localStorage.setItem('openxpy.watches', JSON.stringify(list)) }, [list])
  useEffect(() => {
    let alive = true
    void (async () => {
      const out: Record<string, string> = {}
      for (const w of list) {
        try { out[w] = (await window.api.debugEvaluate(sessionId, w, sel?.frameId, 'watch')).result } catch (e) { out[w] = `⚠ ${(e as Error).message.slice(0, 80)}` }
      }
      if (alive) setVals(out)
    })()
    return () => { alive = false }
  }, [list, sel?.frameId, sessionId])
  return (
    <div className="watches">
      <div className="debug-section-title">Watch</div>
      {list.map((w) => (
        <div key={w} className="var-row" style={{ paddingLeft: 20 }}>
          <span className="var-name">{w}</span><span className="var-eq">=</span><span className="var-value">{vals[w] ?? '…'}</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={() => setList(list.filter((x) => x !== w))}><i className="codicon codicon-close" /></button>
        </div>
      ))}
      <input className="watch-input" placeholder="+ Add an expression to watch" value={input} onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && input.trim()) { setList([...list.filter((x) => x !== input.trim()), input.trim()]); setInput('') } }} />
    </div>
  )
}

function Console({ sessionId, paused }: { sessionId: string; paused: boolean }) {
  const sel = useStore((s) => s.selectedFrame)
  const [lines, setLines] = useState<{ q: string; a: string; err?: boolean }[]>([])
  const [input, setInput] = useState('')
  const [hist, setHist] = useState<string[]>([])
  const [hi, setHi] = useState(-1)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => { body.current?.scrollTo(0, body.current.scrollHeight) }, [lines])
  const run = async () => {
    const q = input.trim()
    if (!q) return
    setInput(''); setHist([q, ...hist.filter((h) => h !== q)].slice(0, 50)); setHi(-1)
    try { const r = await window.api.debugEvaluate(sessionId, q, sel?.frameId, 'repl'); setLines((l) => [...l, { q, a: r.result }]) }
    catch (e) { setLines((l) => [...l, { q, a: (e as Error).message, err: true }]) }
  }
  return (
    <div className="debug-console">
      <div className="console-lines" ref={body}>
        {!lines.length && <div className="empty-hint">{paused ? 'Type an expression and press Enter, e.g. the name of a variable.' : 'Pause the program (breakpoint) to evaluate expressions. Program output is in the Run tab.'}</div>}
        {lines.map((l, i) => <div key={i}><div className="console-q">› {l.q}</div><div className={`console-a${l.err ? ' err' : ''}`}>{l.a}</div></div>)}
      </div>
      <input className="console-input" disabled={!paused} placeholder={paused ? 'Evaluate…' : 'Available while paused'} value={input} onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void run()
          if (e.key === 'ArrowUp' && hist.length) { const n = Math.min(hi + 1, hist.length - 1); setHi(n); setInput(hist[n]) }
          if (e.key === 'ArrowDown') { const n = hi - 1; setHi(n); setInput(n >= 0 ? hist[n] : '') }
        }} />
    </div>
  )
}

function Snapshots() {
  const snaps = useStore((s) => s.snapshots)
  const project = useStore(activeProject)
  const [open, setOpen] = useState<string | null>(null)
  if (!snaps.length) return <div className="empty-hint">No snapshots yet.<br />Right-click the gutter → <b>Add snapshot point</b>, then run in Debug mode. Every time that line runs, its variables are recorded here — the program never stops.</div>
  return (
    <div className="snapshots">
      <div className="snap-actions">
        <button className="btn small ai" onClick={() => draft('Look at the captured snapshots (get_snapshots) and tell me what they show — anything unexpected?')}><i className="codicon codicon-sparkle" /> Analyze with AI</button>
        <button className="link-btn" onClick={() => project && window.api.clearSnapshots(project.id).then(() => setState({ snapshots: [] }))}>Clear</button>
      </div>
      {snaps.map((s) => <SnapshotItem key={s.id} s={s} open={open === s.id} toggle={() => setOpen(open === s.id ? null : s.id)} />)}
    </div>
  )
}

function SnapshotItem({ s, open, toggle }: { s: Snapshot; open: boolean; toggle: () => void }) {
  return (
    <div className="snap">
      <div className="snap-head" onClick={toggle}>
        <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
        <i className="codicon codicon-device-camera" />
        <span>{s.path.split(/[\\/]/).pop()}:{s.line}</span>
        <span className="muted">{new Date(s.at).toLocaleTimeString()}</span>
        <span className="spacer" />
        <button className="icon-btn" title="Go to line" onClick={(e) => { e.stopPropagation(); void openFile(s.path, s.line) }}><i className="codicon codicon-go-to-file" /></button>
      </div>
      {open && (
        <div className="snap-body">
          {s.scopes.map((sc) => (
            <div key={sc.name}>
              <div className="debug-section-title">{sc.name}</div>
              {(sc.variables || []).map((v, i) => <VarNode key={v.name + i} sessionId="" v={v} depth={0} />)}
            </div>
          ))}
          <div className="debug-section-title">Stack</div>
          {s.frames.slice(0, 8).map((f) => <div key={f.id} className="frame dim" onClick={() => f.path && openFile(f.path, f.line)}><span className="frame-name">{f.name}</span>{f.path && <span className="muted">{f.path.split(/[\\/]/).pop()}:{f.line}</span>}</div>)}
        </div>
      )}
    </div>
  )
}

function BreakpointList() {
  const bps = useStore((s) => s.breakpoints)
  if (!bps.length) return <div className="empty-hint">No breakpoints. Click left of a line number in the editor to add one.</div>
  return (
    <div className="bp-list">
      {bps.map((b) => (
        <div key={b.id || b.path + b.line} className="bp-row" onClick={() => openFile(b.path, b.line)}>
          <input type="checkbox" checked={b.enabled} onClick={(e) => e.stopPropagation()} onChange={() => upsertBreakpoint(b.path, b.line, { enabled: !b.enabled })} />
          <span className={`bp-dot ${b.snapshot ? 'snapshot' : b.logMessage ? 'log' : b.condition ? 'cond' : ''}`} />
          <span className="bp-file">{relPath(b.path)}:{b.line}</span>
          <span className="muted">{b.snapshot ? 'snapshot' : b.logMessage ? `log: ${b.logMessage}` : b.condition ? `if ${b.condition}` : ''}</span>
          <span className="spacer" />
          <button className="icon-btn" title="Remove" onClick={(e) => { e.stopPropagation(); removeBreakpoint(b.path, b.line) }}><i className="codicon codicon-close" /></button>
        </div>
      ))}
    </div>
  )
}

function askAiAboutState(): void {
  const ses = activeSession()
  const top = ses?.stopped?.frames.find((f) => f.path)
  if (top?.path) addContext({ kind: 'file', label: `${relPath(top.path)}:${top.line}`, path: top.path, startLine: top.line })
  draft('The program is paused in the debugger. Look at the current state (get_debug_state, and debug_evaluate if you need more) and explain what is happening here and whether anything looks wrong.')
  toast('Added the debug context to the chat — press Send')
}
