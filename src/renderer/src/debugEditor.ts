// Breakpoints in the gutter, the current execution line, and hover-to-see-values while paused.
import { monaco, fsOf } from './monaco'
import { useStore, getState, setState, toggleBreakpoint, upsertBreakpoint, removeBreakpoint, breakpointsFor, shiftBreakpoints, showMenu, activeSession, toast } from './store'

const GUTTER = new Set([monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN, monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS])

export function attachDebugFeatures(ed: monaco.editor.IStandaloneCodeEditor): void {
  ed.updateOptions({ glyphMargin: true })
  const bpDecos = ed.createDecorationsCollection()
  const execDecos = ed.createDecorationsCollection()
  const hoverDeco = ed.createDecorationsCollection()

  // hover hint: a faint dot where a click would add a breakpoint
  ed.onMouseMove((e) => {
    if (e.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN && e.target.position) {
      const line = e.target.position.lineNumber
      const file = fsOf(ed.getModel())
      if (file && !breakpointsFor(file).some((b) => b.line === line)) {
        hoverDeco.set([{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'bp-glyph hint' } }])
        return
      }
    }
    hoverDeco.clear()
  })
  ed.onMouseLeave(() => hoverDeco.clear())

  ed.onMouseDown((e) => {
    // a click in the narrow strip left of the line numbers toggles a breakpoint (like IntelliJ / VS Code)
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !e.target.position || e.event.rightButton) return
    const file = fsOf(ed.getModel())
    if (file) toggleBreakpoint(file, e.target.position.lineNumber)
  })

  ed.onContextMenu((e) => {
    if (!GUTTER.has(e.target.type) || !e.target.position) return
    const file = fsOf(ed.getModel())
    if (!file) return
    const line = e.target.position.lineNumber
    const bp = breakpointsFor(file).find((b) => b.line === line)
    e.event.preventDefault()
    e.event.stopPropagation()
    showMenu({ clientX: e.event.posx, clientY: e.event.posy, preventDefault: () => {} }, [
      ...(bp ? [] : [{ label: 'Add breakpoint', icon: 'debug-breakpoint', hint: 'click', action: () => toggleBreakpoint(file, line) }]),
      { label: bp?.condition ? 'Edit condition…' : 'Add conditional breakpoint…', icon: 'debug-breakpoint-conditional', action: () => setState({ bpDialog: { path: file, line, kind: 'condition' } }) },
      { label: bp?.logMessage ? 'Edit logpoint…' : 'Add logpoint (print, don\'t stop)…', icon: 'debug-breakpoint-log', action: () => setState({ bpDialog: { path: file, line, kind: 'log' } }) },
      { label: bp?.snapshot ? 'Snapshot point ✓' : 'Add snapshot point (capture, don\'t stop)', icon: 'device-camera', action: () => { upsertBreakpoint(file, line, { snapshot: !bp?.snapshot, logMessage: undefined }); if (!bp?.snapshot) toast('Snapshot point added: values are recorded every time this line runs (in Debug mode)') } },
      ...(bp ? [
        { separator: true, label: '' },
        { label: bp.enabled ? 'Disable' : 'Enable', icon: bp.enabled ? 'circle-slash' : 'pass', action: () => upsertBreakpoint(file, line, { enabled: !bp.enabled }) },
        { label: 'Remove', icon: 'trash', danger: true, action: () => removeBreakpoint(file, line) }
      ] : [])
    ])
  })

  // keep breakpoints attached to their code while lines are inserted/removed above them
  ed.onDidChangeModelContent((e) => {
    const file = fsOf(ed.getModel())
    if (!file) return
    for (const c of e.changes) {
      const removed = c.range.endLineNumber - c.range.startLineNumber
      const added = (c.text.match(/\n/g) || []).length
      if (added !== removed) shiftBreakpoints(file, c.range.startLineNumber, added - removed)
    }
  })

  const render = () => {
    const s = getState()
    const file = fsOf(ed.getModel())
    if (!file) { bpDecos.clear(); execDecos.clear(); return }
    const session = activeSession(s)
    bpDecos.set(breakpointsFor(file).map((b) => {
      const kind = b.snapshot ? 'snapshot' : b.logMessage ? 'log' : b.condition ? 'cond' : 'plain'
      const tip = b.snapshot ? 'Snapshot point: records variables, never stops' : b.logMessage ? `Logpoint: ${b.logMessage}` : b.condition ? `Breakpoint if ${b.condition}` : 'Breakpoint'
      return {
        range: new monaco.Range(b.line, 1, b.line, 1),
        options: {
          glyphMarginClassName: `bp-glyph ${kind}${b.enabled ? '' : ' disabled'}${b.verified === false && session ? ' unverified' : ''}`,
          glyphMarginHoverMessage: { value: tip + (b.enabled ? '' : ' (disabled)') + (b.verified === false && session ? ' — not bound (no code on this line?)' : '') },
          stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
        }
      }
    }))
    // execution line (top frame, or the frame picked in the call stack)
    const st = session?.stopped
    const sel = s.selectedFrame
    const frame = st && (st.frames.find((f) => sel && f.id === sel.frameId) || st.frames.find((f) => f.path) || st.frames[0])
    if (frame?.path && frame.path.toLowerCase() === file.toLowerCase()) {
      const top = frame === st!.frames.find((f) => f.path)
      execDecos.set([{
        range: new monaco.Range(frame.line, 1, frame.line, 1),
        options: { isWholeLine: true, className: top ? 'exec-line' : 'exec-line frame', glyphMarginClassName: top ? 'exec-glyph' : 'exec-glyph frame', zIndex: 10 }
      }])
    } else execDecos.clear()
  }
  render()
  useStore.subscribe((s, p) => { if (s.breakpoints !== p.breakpoints || s.debugSessions !== p.debugSessions || s.selectedFrame !== p.selectedFrame || s.activeTab !== p.activeTab) render() })
  ed.onDidChangeModel(render)
}

/** Hovering a name while paused shows its value (all languages). */
let hoverInstalled = false
export function installDebugHover(): void {
  if (hoverInstalled) return
  hoverInstalled = true
  for (const lang of ['python', 'javascript', 'typescript', 'java', 'kotlin']) {
    monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, position) {
        const ses = activeSession()
        if (!ses?.stopped) return null
        const word = model.getWordAtPosition(position)
        if (!word) return null
        // include a dotted prefix: hovering `total` in `order.total` evaluates `order.total`
        const line = model.getLineContent(position.lineNumber)
        let start = word.startColumn - 1
        while (start > 0 && /[\w.$]/.test(line[start - 1])) start--
        const expr = line.slice(start, word.endColumn - 1).replace(/^\.+/, '')
        if (!expr || /^\d/.test(expr)) return null
        const frameId = getState().selectedFrame?.frameId ?? ses.stopped.frames[0]?.id
        try {
          const r = await window.api.debugEvaluate(ses.id, expr, frameId, 'hover')
          return { range: new monaco.Range(position.lineNumber, start + 1, position.lineNumber, word.endColumn), contents: [{ value: `\`${expr}\` = \`${r.result.slice(0, 1000).replace(/`/g, "'")}\`${r.type ? `  _(${r.type})_` : ''}` }] }
        } catch { return null }
      }
    })
  }
}
