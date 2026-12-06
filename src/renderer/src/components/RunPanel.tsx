import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RunConfig, RunGroup, RunState } from '@shared/types'
import { startDebug, useStore, setState, getState, activeProject, startRun, stopRun, runOutputs, refreshRuns, showMenu, openFile, draft, addContext, toast } from '../store'
import { ansiSegments, levels, linkify, stripAnsi, type FileRef, type Level } from './ansi'

const GROUP_ORDER: RunGroup[] = ['Setup', 'Run', 'Build', 'Test', 'Custom', 'Scripts', 'Maven', 'Gradle', 'Docker']
const GROUP_ICON: Record<RunGroup, string> = {
  Setup: 'cloud-download', Run: 'play-circle', Build: 'package', Test: 'beaker', Custom: 'star-empty', Scripts: 'symbol-event', Maven: 'library', Gradle: 'tools', Docker: 'vm'
}

export function RunPanel() {
  const project = useStore(activeProject)
  const configs = useStore((s) => s.runConfigs)
  const runs = useStore((s) => s.runs)
  const active = useStore((s) => s.activeRun)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ Maven: true, Gradle: true, Scripts: true, Docker: true })

  useEffect(() => { void refreshRuns() }, [project?.id])
  // pick something sensible to show
  useEffect(() => {
    if (active && (runs[active] || configs.some((c) => c.id === active))) return
    const running = Object.values(runs).find((r) => r.status === 'running')
    const pick = running?.id || configs.find((c) => c.primary)?.id || configs[0]?.id || null
    if (pick !== active) setState({ activeRun: pick })
  }, [configs, runs, active])

  if (!project) return null
  const groups = GROUP_ORDER.map((g) => ({ g, items: configs.filter((c) => c.group === g) })).filter((x) => x.items.length)
  const logs = Object.values(runs).filter((r) => r.kind === 'log')
  const activeCfg = configs.find((c) => c.id === active)
  const activeRun = active ? runs[active] : undefined

  const cfgMenu = (e: React.MouseEvent, c: RunConfig) => {
    const running = runs[c.id]?.status === 'running'
    showMenu(e, [
      running ? { label: 'Stop', icon: 'debug-stop', action: () => stopRun(c.id) } : { label: 'Run', icon: 'play', action: () => startRun(c) },
      ...(c.debug && !running ? [{ label: 'Debug', icon: 'debug-alt', action: () => startDebug(c) }] : []),
      ...(running ? [{ label: 'Restart', icon: 'debug-restart', action: () => startRun(c) }] : []),
      { separator: true, label: '' },
      { label: c.detected ? 'Customize… (save a copy)' : 'Edit…', icon: 'edit', action: () => setState({ runDialog: { config: c } }) },
      { label: 'Duplicate…', icon: 'copy', action: () => setState({ runDialog: { config: { ...c, id: '', name: c.name + ' (copy)', detected: false } } }) },
      { label: 'Copy command', icon: 'clippy', action: () => navigator.clipboard.writeText(c.command) },
      { label: 'Run in terminal instead', icon: 'terminal', action: () => runInTerminal(c) },
      ...(!c.detected ? [{ separator: true, label: '' }, { label: 'Delete', icon: 'trash', danger: true, action: () => deleteConfig(c) }] : [])
    ])
  }

  return (
    <div className="run-panel">
      <div className="run-list">
        <div className="run-list-head">
          <button className="btn small" onClick={() => setState({ runDialog: {} })} title="Add your own command"><i className="codicon codicon-add" /> Add command</button>
          <button className="icon-btn" title="Re-scan the project" onClick={() => { void refreshRuns(); toast('Re-scanned run configurations') }}><i className="codicon codicon-refresh" /></button>
        </div>
        {!configs.length && <div className="empty-hint">Nothing to run was detected. Click <b>Add command</b> and type how you start this project (e.g. <code>npm start</code>).</div>}
        {groups.map(({ g, items }) => (
          <div key={g} className={`run-group${g === 'Setup' ? ' setup' : ''}`}>
            <div className="run-group-head" onClick={() => setCollapsed((s) => ({ ...s, [g]: !s[g] }))}>
              <i className={`codicon codicon-chevron-${collapsed[g] ? 'right' : 'down'}`} />
              <i className={`codicon codicon-${GROUP_ICON[g]}`} /> {g === 'Setup' ? 'Setup — run these first' : g}
              <span className="count">{items.length}</span>
            </div>
            {!collapsed[g] && items.map((c) => {
              const st = runs[c.id]
              const running = st?.status === 'running'
              return (
                <div key={c.id} className={`run-item${active === c.id ? ' active' : ''}`} onClick={() => setState({ activeRun: c.id })} onDoubleClick={() => !running && startRun(c)} onContextMenu={(e) => cfgMenu(e, c)} title={c.command}>
                  <StatusDot st={st} />
                  <div className="run-item-text">
                    <span className="run-name">{c.name}{c.primary && <span className="tag">main</span>}</span>
                    {c.hint && <small>{c.hint}</small>}
                  </div>
                  {running ? (
                    <>
                      <button className="icon-btn" title="Restart" onClick={(e) => { e.stopPropagation(); void startRun(c) }}><i className="codicon codicon-debug-restart" /></button>
                      <button className="icon-btn stop" title="Stop" onClick={(e) => { e.stopPropagation(); stopRun(c.id) }}><i className="codicon codicon-debug-stop" /></button>
                    </>
                  ) : (
                    <>
                      {c.debug && <button className="icon-btn bug" title="Debug (stops at breakpoints)" onClick={(e) => { e.stopPropagation(); void startDebug(c) }}><i className="codicon codicon-debug-alt" /></button>}
                      <button className="icon-btn play" title="Run" onClick={(e) => { e.stopPropagation(); void startRun(c) }}><i className="codicon codicon-play" /></button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ))}
        <div className="run-group">
          <div className="run-group-head static"><i className="codicon codicon-output" /> Log files <span className="count">{logs.length}</span></div>
          {logs.map((r) => (
            <div key={r.id} className={`run-item${active === r.id ? ' active' : ''}`} onClick={() => setState({ activeRun: r.id })} title={r.command}
              onContextMenu={(e) => showMenu(e, [{ label: 'Stop watching', icon: 'close', action: () => window.api.removeLogFile(project.id, r.command!) }, { label: 'Reveal file', icon: 'folder-opened', action: () => window.api.reveal(r.command!) }])}>
              <i className="codicon codicon-file-text run-dot-icon" />
              <div className="run-item-text"><span className="run-name">{r.name}</span><small>{r.command}</small></div>
              <button className="icon-btn" title="Stop watching" onClick={(e) => { e.stopPropagation(); void window.api.removeLogFile(project.id, r.command!) }}><i className="codicon codicon-close" /></button>
            </div>
          ))}
          <button className="link-btn add-log" onClick={async () => {
            const f = await window.api.pickLogFile()
            if (f) { const st = await window.api.addLogFile(project.id, f); setState((s) => ({ runs: { ...s.runs, [st.id]: st }, activeRun: st.id })) }
          }}><i className="codicon codicon-add" /> Watch a log file…</button>
        </div>
      </div>
      <OutputView key={active || 'none'} id={active} cfg={activeCfg} run={activeRun} />
    </div>
  )
}

function StatusDot({ st }: { st?: RunState }) {
  if (!st) return <span className="run-dot idle" />
  if (st.status === 'running') return <span className={`run-dot running${st.kind === 'task' ? ' task' : ''}`} title={st.kind === 'task' ? 'Running…' : 'Running'} />
  if (st.status === 'failed') return <span className="run-dot failed" title={`Failed (exit ${st.exitCode})`} />
  if (st.status === 'stopped') return <span className="run-dot stopped" title="Stopped" />
  return <span className="run-dot ok" title="Finished" />
}

const LEVEL_UI: { id: Level | 'all'; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'error', label: 'Errors' }, { id: 'warn', label: 'Warnings' }, { id: 'info', label: 'Info' }, { id: 'debug', label: 'Debug' }
]

function OutputView({ id, cfg, run }: { id: string | null; cfg?: RunConfig; run?: RunState }) {
  useStore((s) => s.runTick) // re-render on new output
  const project = useStore(activeProject)
  const [level, setLevel] = useState<Level | 'all'>('all')
  const [q, setQ] = useState('')
  const [wrap, setWrap] = useState(true)
  const [follow, setFollow] = useState(true)
  const body = useRef<HTMLDivElement>(null)
  const fileIndex = useRef<string[] | null>(null)

  const lines = (id && runOutputs.get(id)) || []
  const lv = useMemo(() => levels(lines), [lines.length, lines[lines.length - 1]])
  const counts = useMemo(() => lv.reduce((a, l) => { a[l]++; return a }, { error: 0, warn: 0, info: 0, debug: 0 } as Record<Level, number>), [lv])
  const shown = useMemo(() => {
    const ql = q.toLowerCase()
    const out: { i: number; line: string; lv: Level }[] = []
    for (let i = 0; i < lines.length; i++) {
      if (level !== 'all' && lv[i] !== level) continue
      if (ql && !stripAnsi(lines[i]).toLowerCase().includes(ql)) continue
      out.push({ i, line: lines[i], lv: lv[i] })
    }
    return out.slice(-4000)
  }, [lines.length, lines[lines.length - 1], level, q, lv])

  useLayoutEffect(() => { if (follow && body.current) body.current.scrollTop = body.current.scrollHeight }, [shown, follow])

  const openRef = async (ref: FileRef) => {
    if (!project) return
    const sep = project.path.includes('\\') ? '\\' : '/'
    const root = project.path.replace(/[\\/]+$/, '')
    const cwd = cfg?.cwd ? root + sep + cfg.cwd : root
    let file = ref.file
    if (!/^([A-Za-z]:[\\/]|\/)/.test(file)) {
      fileIndex.current ||= await window.api.allFiles(project.path)
      const norm = file.replace(/^\.\//, '').replace(/\\/g, '/')
      const want = ref.javaClass ? ref.javaClass.split('.').slice(0, -1).join('/') + '/' + norm : norm
      const hit = fileIndex.current.find((f) => f === norm || f.endsWith('/' + want)) || fileIndex.current.find((f) => f.endsWith('/' + norm) || f === norm)
      file = hit ? root + sep + hit.replace(/\//g, sep) : cwd + sep + norm.replace(/\//g, sep)
    }
    void openFile(file, ref.line)
  }

  const askAi = () => {
    // the last error block: the first error line of the last cluster of errors, plus the lines after it
    let end = lines.length - 1
    while (end >= 0 && lv[end] !== 'error') end--
    if (end < 0) { draft(`Look at the output of "${run?.name || cfg?.name}" (use get_run_output) and tell me if anything is wrong.`); return }
    let start = end
    while (start > 0 && (lv[start - 1] === 'error' || end - start < 3) && end - start < 80) start--
    const snippet = lines.slice(Math.max(0, start - 3), Math.min(lines.length, end + 4)).map(stripAnsi).join('\n')
    addContext({ kind: 'text', label: `${run?.name || cfg?.name} output`, text: snippet })
    draft(`"${run?.name || cfg?.name}" failed with the error in the attached output. Find the root cause in the code, fix it, then re-run it with start_run and confirm it works.`)
  }

  if (!id) return <div className="run-output empty"><div className="empty-hint">Select something on the left and press <i className="codicon codicon-play" /> to run it.</div></div>

  const running = run?.status === 'running'
  return (
    <div className="run-output">
      <div className="run-toolbar">
        <span className="run-title">{run?.name || cfg?.name}</span>
        {run && <span className={`run-status ${run.status}`}>{run.kind === 'log' ? 'watching' : run.status === 'exited' ? 'finished' : run.status}{run.exitCode ? ` (${run.exitCode})` : ''}</span>}
        {run?.urls.slice(0, 2).map((u) => (
          <button key={u} className="btn small url" onClick={() => window.open(u)} title="Open in browser"><i className="codicon codicon-link-external" /> {u.replace(/^https?:\/\//, '')}</button>
        ))}
        <span className="spacer" />
        {counts.error > 0 && <button className="btn small ai" onClick={askAi} title="Send the error to the AI and let it fix it"><i className="codicon codicon-sparkle" /> Fix with AI</button>}
        {run?.kind !== 'log' && cfg && (running
          ? <><button className="btn small" onClick={() => startRun(cfg)} title="Restart"><i className="codicon codicon-debug-restart" /> Restart</button><button className="btn small danger" onClick={() => stopRun(cfg.id)}><i className="codicon codicon-debug-stop" /> Stop</button></>
          : <>{cfg.debug && <button className="btn small" onClick={() => startDebug(cfg)} title="Run with the debugger (stops at breakpoints)"><i className="codicon codicon-debug-alt" /> Debug</button>}<button className="btn small primary" onClick={() => startRun(cfg)}><i className="codicon codicon-play" /> {run ? 'Run again' : 'Run'}</button></>)}
      </div>
      <div className="run-filterbar">
        <div className="level-chips">
          {LEVEL_UI.map((l) => (
            <button key={l.id} className={`chip ${l.id}${level === l.id ? ' on' : ''}`} onClick={() => setLevel(l.id)}>
              {l.label}{l.id !== 'all' && counts[l.id as Level] > 0 && <span className="n">{counts[l.id as Level]}</span>}
            </button>
          ))}
        </div>
        <input className="run-search" placeholder="Filter lines…" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" />
        <button className={`icon-btn${wrap ? ' on' : ''}`} title="Wrap long lines" onClick={() => setWrap(!wrap)}><i className="codicon codicon-word-wrap" /></button>
        <button className={`icon-btn${follow ? ' on' : ''}`} title="Auto-scroll to the newest line" onClick={() => setFollow(!follow)}><i className="codicon codicon-fold-down" /></button>
        <button className="icon-btn" title="Clear output" onClick={() => window.api.clearRun(id)}><i className="codicon codicon-clear-all" /></button>
      </div>
      <div className={`run-lines${wrap ? ' wrap' : ''}`} ref={body} onScroll={(e) => {
        const el = e.currentTarget
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30
        if (atBottom !== follow) setFollow(atBottom)
      }} onContextMenu={(e) => {
        const sel = window.getSelection()?.toString()
        showMenu(e, [
          { label: 'Ask AI about this', icon: 'sparkle', disabled: !sel, action: () => { addContext({ kind: 'text', label: 'log excerpt', text: sel! }); draft('Explain this log output and what to do about it.') } },
          { label: 'Copy', icon: 'copy', disabled: !sel, action: () => navigator.clipboard.writeText(sel!) },
          { label: 'Copy all', icon: 'copy', action: () => navigator.clipboard.writeText(lines.map(stripAnsi).join('\n')) },
          { label: 'Clear', icon: 'clear-all', action: () => window.api.clearRun(id) }
        ])
      }}>
        {!run && <div className="empty-hint">Not started yet. <button className="link-btn" onClick={() => cfg && startRun(cfg)}>▶ Start it now</button><br /><code>{cfg?.command}</code></div>}
        {shown.map(({ i, line, lv: l }) => (
          <div key={i} className={`log-line ${l}`}>{linkify(ansiSegments(line), openRef)}</div>
        ))}
        {run && !shown.length && lines.length > 0 && <div className="empty-hint">No lines match this filter.</div>}
      </div>
    </div>
  )
}

function runInTerminal(c: RunConfig): void {
  const p = activeProject()
  if (!p) return
  const sep = p.path.includes('\\') ? '\\' : '/'
  window.dispatchEvent(new CustomEvent('openxpy:terminal', { detail: { cwd: c.cwd ? p.path + sep + c.cwd : p.path, command: c.command } }))
}

async function deleteConfig(c: RunConfig): Promise<void> {
  const p = activeProject()
  if (!p || !confirm(`Delete "${c.name}"?`)) return
  const run = (await window.api.runSettings(p.id))!
  run.configs = run.configs.filter((x) => x.id !== c.id)
  await window.api.saveRunSettings(p.id, run)
  await refreshRuns()
}

// ---------------- add / edit dialog ----------------
export function RunDialog() {
  const dlg = useStore((s) => s.runDialog)
  const project = useStore(activeProject)
  const base = dlg?.config
  const [name, setName] = useState(base?.detected ? base.name : base?.name || '')
  const [command, setCommand] = useState(base?.command || '')
  const [cwd, setCwd] = useState(base?.cwd || '')
  const [kind, setKind] = useState<'service' | 'task'>(base?.kind || 'service')
  const [env, setEnv] = useState(Object.entries(base?.env || {}).map(([k, v]) => `${k}=${v}`).join('\n'))
  if (!dlg || !project) return null
  const close = () => setState({ runDialog: null })
  const save = async () => {
    if (!name.trim() || !command.trim()) return toast('Name and command are required', 'error')
    const run = (await window.api.runSettings(project.id))!
    const editingSaved = base && !base.detected && base.id
    const cfg: RunConfig = {
      id: editingSaved ? base!.id : crypto.randomUUID(), name: name.trim(), command: command.trim(), cwd: cwd.trim().replace(/^[\\/]+/, ''), kind,
      group: kind === 'service' ? (base?.group === 'Run' ? 'Run' : 'Custom') : (base?.group && base.group !== 'Setup' ? base.group : 'Custom'),
      detected: false, hint: base?.hint,
      env: Object.fromEntries(env.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))
    }
    run.configs = editingSaved ? run.configs.map((x) => (x.id === cfg.id ? cfg : x)) : [...run.configs, cfg]
    await window.api.saveRunSettings(project.id, run)
    await refreshRuns()
    setState({ activeRun: cfg.id })
    close()
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal" style={{ width: 560 }}>
        <div className="modal-head"><span>{base?.id && !base.detected ? 'Edit command' : 'Add a command'}</span><button className="icon-btn" onClick={close}><i className="codicon codicon-close" /></button></div>
        <div className="modal-body form">
          <label>Name<input autoFocus value={name} placeholder="e.g. Start backend" onChange={(e) => setName(e.target.value)} /></label>
          <label>Command <small>— exactly what you would type in a terminal</small>
            <input value={command} placeholder="e.g. npm run dev   ·   mvn spring-boot:run   ·   python app.py" onChange={(e) => setCommand(e.target.value)} style={{ fontFamily: 'var(--mono)' }} />
          </label>
          <label>Folder <small>— inside the project; leave empty for the project root</small><input value={cwd} placeholder="e.g. backend" onChange={(e) => setCwd(e.target.value)} /></label>
          <div className="kind-pick">
            <button className={kind === 'service' ? 'on' : ''} onClick={() => setKind('service')}><i className="codicon codicon-server-process" /><b>Keeps running</b><small>a server, watcher, dev mode</small></button>
            <button className={kind === 'task' ? 'on' : ''} onClick={() => setKind('task')}><i className="codicon codicon-check" /><b>Runs and finishes</b><small>build, test, script</small></button>
          </div>
          <label>Environment variables <small>— optional, one KEY=value per line</small><textarea rows={3} value={env} onChange={(e) => setEnv(e.target.value)} placeholder={'PORT=8080\nSPRING_PROFILES_ACTIVE=dev'} /></label>
        </div>
        <div className="modal-foot"><span className="spacer" /><button className="btn" onClick={close}>Cancel</button><button className="btn primary" onClick={save}>Save</button></div>
      </div>
    </div>
  )
}
