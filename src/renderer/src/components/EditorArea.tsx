import { useEffect, useRef, useMemo } from 'react'
import { monaco, getModel, isDirty, fsOf } from '../monaco'
import { useStore, closeTab, saveFile, markDirty, showMenu, addContext, draft, relPath, setState, getState, showHierarchy, openFlow, activePlugins, runPluginCommand } from '../store'
import { fileIcon } from './icons'
import { LspBanner } from './RunWidget'
import { attachDebugFeatures } from '../debugEditor'
import { DebugToolbar, BreakpointDialog } from './DebugPanel'
import { SqlConsole } from './SqlConsole'
import { ArchView, FlowView } from './GraphViews'
import { ApiRequestView, MethodBadge } from './ApiPanel'
import { languageFor, ensureModel } from '../monaco'

const viewStates = new Map<string, monaco.editor.ICodeEditorViewState | null>()

function selectionContext(ed: monaco.editor.IStandaloneCodeEditor) {
  const model = ed.getModel()
  const sel = ed.getSelection()
  if (!model || !sel) return null
  const path = fsOf(model)!
  const empty = sel.isEmpty()
  const startLine = empty ? sel.startLineNumber : sel.startLineNumber
  const endLine = empty ? sel.startLineNumber : sel.endLineNumber
  const text = empty ? model.getLineContent(startLine) : model.getValueInRange(sel)
  return { path, startLine, endLine, text, language: model.getLanguageId(), rel: relPath(path) }
}

function askAbout(ed: monaco.editor.IStandaloneCodeEditor, prompt: (where: string) => string, send = false) {
  const c = selectionContext(ed)
  if (!c) return
  const where = `${c.rel}:${c.startLine}${c.endLine !== c.startLine ? `-${c.endLine}` : ''}`
  addContext({ kind: 'selection', label: where, path: c.path, startLine: c.startLine, endLine: c.endLine, text: c.text.slice(0, 20000), language: c.language })
  draft(prompt(where))
  if (send) window.dispatchEvent(new Event('openxpy:send'))
}

export function EditorArea() {
  const tabs = useStore((s) => s.tabs)
  const active = useStore((s) => s.activeTab)
  const reveal = useStore((s) => s.reveal)
  const dirty = useStore((s) => s.dirty)
  const fontSize = useStore((s) => s.settings.fontSize)
  const theme = useStore((s) => s.settings.theme)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const decorations = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)
  const activeTab = tabs.find((t) => t.path === active)
  const diffHost = useRef<HTMLDivElement>(null)
  const diffEd = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const diffModels = useRef<monaco.editor.ITextModel[]>([])

  // side-by-side diff tabs (git changes, commits)
  useEffect(() => {
    const spec = activeTab?.diff
    if (!spec) return
    if (!diffEd.current) diffEd.current = monaco.editor.createDiffEditor(diffHost.current!, { automaticLayout: true, renderSideBySide: true, originalEditable: false, fontSize: getState().settings.fontSize || 13, fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, Menlo, monospace", minimap: { enabled: false }, renderOverviewRuler: true, ignoreTrimWhitespace: false })
    let cancelled = false
    void (async () => {
      const lang = languageFor(spec.file)
      const original = monaco.editor.createModel(spec.leftText, lang)
      const modified = spec.rightText != null ? monaco.editor.createModel(spec.rightText, lang) : (await ensureModel(spec.file).catch(() => null))?.model || monaco.editor.createModel('', lang)
      if (cancelled) { original.dispose(); return }
      const old = diffModels.current
      diffEd.current!.setModel({ original, modified })
      diffModels.current = spec.rightText != null ? [original, modified] : [original]
      old.forEach((m) => m.dispose())
    })()
    return () => { cancelled = true }
  }, [activeTab?.path])

  // create the single editor instance once
  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      model: null,
      theme: getState().settings.theme === 'light' ? 'openxpy-light' : 'openxpy-dark',
      automaticLayout: true,
      fontSize: getState().settings.fontSize || 13,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, 'SF Mono', Menlo, monospace",
      fontLigatures: true,
      minimap: { enabled: true, renderCharacters: false, scale: 1 },
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'all',
      scrollBeyondLastLine: false,
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active' },
      stickyScroll: { enabled: true },
      padding: { top: 6 }
    })
    editor.current = ed
    decorations.current = ed.createDecorationsCollection()
    attachDebugFeatures(ed)

    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const p = fsOf(ed.getModel())
      if (p) void saveFile(p)
    })

    // ---- right-click → AI actions (chat ⇄ IDE) ----
    const actions: [string, string, string, (ed: monaco.editor.IStandaloneCodeEditor) => void, number[]?][] = [
      ['openxpy.ask', 'Ask AI about this…', '1_ai', (e) => askAbout(e, () => ''), [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL]],
      ['openxpy.explain', 'AI: Explain this code', '1_ai', (e) => askAbout(e, (w) => `Explain the code at ${w}: what it does, why, and anything surprising.`, true)],
      ['openxpy.callers', 'AI: Show callers / callees', '1_ai', (e) => askAbout(e, (w) => `For the function/class at ${w}: list its callers and its callees as file:line (a short tree), and open the most important caller.`, true)],
      ['openxpy.flow', 'AI: Trace request flow (UI → DB)', '1_ai', (e) => askAbout(e, (w) => `Trace the full request flow through the code at ${w}: from the UI/entry point that triggers it, through routes/controllers/services, down to the database or external calls. Give it as a numbered chain with file:line for every hop, then open the entry point.`, true)],
      ['openxpy.bugs', 'AI: Find bugs here (@qa)', '1_ai', (e) => askAbout(e, (w) => `@qa check the code at ${w} for bugs and edge cases.`, true)],
      ['openxpy.tests', 'AI: Write tests for this', '1_ai', (e) => askAbout(e, (w) => `Write tests for the code at ${w}, following this project's existing test setup. Run them.`)],
      ['openxpy.refactor', 'AI: Improve / refactor…', '1_ai', (e) => askAbout(e, (w) => `Refactor the code at ${w} to be clearer and safer without changing behavior. `)],
      ['openxpy.addctx', 'Add Selection to Chat', '2_ctx', (e) => askAbout(e, () => getState().composerDraft?.text || '')]
    ]
    ed.addAction({
      id: 'openxpy.callHierarchy', label: 'Show Call Hierarchy', contextMenuGroupId: 'navigation', contextMenuOrder: 1.6,
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyH],
      run: (e) => { const m = e.getModel(); const p = e.getPosition(); if (m && p) showHierarchy(fsOf(m)!, p.lineNumber, p.column) }
    })
    ed.addAction({
      id: 'openxpy.flowDiagram', label: 'Show Request Flow (diagram)', contextMenuGroupId: 'navigation', contextMenuOrder: 1.8,
      run: (e) => { const m = e.getModel(); const p = e.getPosition(); if (m && p) openFlow({ file: fsOf(m)!, line: p.lineNumber }) }
    })
    ed.addAction({
      id: 'openxpy.callees', label: 'Show Callees (what this calls)', contextMenuGroupId: 'navigation', contextMenuOrder: 1.7,
      run: (e) => { const m = e.getModel(); const p = e.getPosition(); if (m && p) showHierarchy(fsOf(m)!, p.lineNumber, p.column, 'outgoing') }
    })
    actions.forEach(([id, label, group, run, keybindings], i) =>
      ed.addAction({ id, label, contextMenuGroupId: group, contextMenuOrder: i, keybindings, run: () => run(ed) }))

    let t: ReturnType<typeof setTimeout>
    const pushContext = () => {
      clearTimeout(t)
      t = setTimeout(() => {
        const s = getState()
        const sel = ed.getSelection()
        const model = ed.getModel()
        window.api.pushIdeContext({
          projectId: s.projectId || undefined,
          activeFile: fsOf(model),
          cursorLine: ed.getPosition()?.lineNumber,
          selection: model && sel && !sel.isEmpty() ? { startLine: sel.startLineNumber, endLine: sel.endLineNumber, text: model.getValueInRange(sel).slice(0, 20000) } : undefined,
          openFiles: s.tabs.map((x) => x.path)
        })
      }, 250)
    }
    ed.onDidChangeCursorSelection(pushContext)
    ed.onDidChangeModel(pushContext)
    ed.onDidChangeModelContent(() => {
      const p = fsOf(ed.getModel())
      if (p) markDirty(p, isDirty(p))
    })
    return () => ed.dispose()
  }, [])

  // plugin commands in the editor's right-click menu (re-registered when plugins change)
  const pluginsAll = useStore((s) => s.plugins)
  const pluginsProject = useStore((s) => s.projectId)
  const pluginCmds = useMemo(() => activePlugins({ ...getState(), plugins: pluginsAll, projectId: pluginsProject }).flatMap((p) => (p.manifest.contributes?.commands || []).filter((c) => c.context?.includes('editor')).map((c) => ({ pid: p.id, c }))), [pluginsAll, pluginsProject])
  const pluginKey = pluginCmds.map((x) => x.pid + x.c.id).join('|')
  useEffect(() => {
    const ed = editor.current
    if (!ed) return
    const subs = pluginCmds.map(({ pid, c }, i) => ed.addAction({
      id: `plugin.${pid}.${c.id}`, label: c.title, contextMenuGroupId: '3_plugins', contextMenuOrder: i,
      run: (e) => {
        const m = e.getModel(); const sel = e.getSelection(); const file = fsOf(m)
        void runPluginCommand(pid, c.id, { file, fileDir: file?.replace(/[\\/][^\\/]+$/, ''), fileName: file?.split(/[\\/]/).pop(), line: String(e.getPosition()?.lineNumber || ''), selection: m && sel && !sel.isEmpty() ? m.getValueInRange(sel) : undefined })
      }
    }))
    return () => subs.forEach((s) => s.dispose())
  }, [pluginKey])

  useEffect(() => { editor.current?.updateOptions({ fontSize }) }, [fontSize])
  useEffect(() => { setTimeout(() => monaco.editor.setTheme(document.documentElement.dataset.theme === 'light' ? 'openxpy-light' : 'openxpy-dark'), 0) }, [theme])

  // switch model when the active tab changes
  useEffect(() => {
    const ed = editor.current
    if (!ed) return
    const cur = ed.getModel()
    if (cur) viewStates.set(fsOf(cur)!, ed.saveViewState())
    const model = active && activeTab && !activeTab.binary && !activeTab.tooLarge && !activeTab.diff && !activeTab.kind ? getModel(active) : null
    if (model !== cur) {
      ed.setModel(model)
      if (model && active) { const vs = viewStates.get(active); if (vs) ed.restoreViewState(vs) }
    }
  }, [active, activeTab])

  // reveal a location (from chat links, the AI's open_file tool, search, logs ...)
  useEffect(() => {
    const ed = editor.current
    if (!ed || !reveal || reveal.path !== active) return
    const model = ed.getModel()
    if (!model || model !== getModel(reveal.path)) return
    if (reveal.line) {
      const start = Math.min(Math.max(1, reveal.line), model.getLineCount())
      const end = Math.min(Math.max(start, reveal.endLine || start), model.getLineCount())
      ed.revealRangeInCenterIfOutsideViewport(new monaco.Range(start, 1, end, 1), monaco.editor.ScrollType.Smooth)
      ed.setPosition({ lineNumber: start, column: 1 })
      decorations.current?.set([{ range: new monaco.Range(start, 1, end, 1), options: { isWholeLine: true, className: 'reveal-line', linesDecorationsClassName: 'reveal-gutter' } }])
      const nonce = reveal.nonce
      setTimeout(() => { if (getState().reveal?.nonce === nonce) decorations.current?.clear() }, 2600)
    }
    if (reveal.focus) ed.focus()
  }, [reveal, active])

  const tabMenu = (e: React.MouseEvent, path: string) => showMenu(e, [
    { label: 'Close', icon: 'close', action: () => closeTab(path) },
    { label: 'Close Others', icon: 'close-all', action: () => getState().tabs.filter((t) => t.path !== path).forEach((t) => closeTab(t.path)) },
    { label: 'Close All', icon: 'close-all', action: () => getState().tabs.forEach((t) => closeTab(t.path)) },
    { separator: true, label: '' },
    { label: 'Ask AI about this file', icon: 'sparkle', action: () => { addContext({ kind: 'file', label: relPath(path), path }); draft(`Explain \`${relPath(path)}\`.`) } },
    { label: 'Copy Path', icon: 'copy', action: () => navigator.clipboard.writeText(path) },
    { label: 'Copy Relative Path', icon: 'copy', action: () => navigator.clipboard.writeText(relPath(path)) },
    { label: 'Reveal in Project', icon: 'target', action: () => setState({ rightTab: 'files', showFiles: true }) }
  ])

  const crumbs = active ? relPath(active).split('/') : []

  return (
    <div className="editor-area">
      {tabs.length > 0 && (
        <div className="tabbar" onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY }}>
          {tabs.map((t) => (
            <div
              key={t.path}
              className={`tab${t.path === active ? ' active' : ''}${dirty[t.path] ? ' dirty' : ''}`}
              onClick={() => setState({ activeTab: t.path })}
              onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.path) } }}
              onContextMenu={(e) => tabMenu(e, t.path)}
              title={t.path}
            >
              {t.kind === 'sql' ? <i className="codicon codicon-database tree-icon" style={{ color: '#6cb6ff' }} /> : t.kind === 'arch' ? <i className="codicon codicon-type-hierarchy tree-icon" style={{ color: '#b47cff' }} /> : t.kind === 'flow' ? <i className="codicon codicon-git-merge tree-icon" style={{ color: '#e5c07b' }} /> : t.kind === 'api' ? <MethodBadge m={t.name.split(' ')[0]} /> : fileIcon(t.name)}
              <span className="tab-name">{t.kind === 'api' ? t.name.split(' ').slice(1).join(' ') : t.name}</span>
              <button className="tab-close" onClick={(e) => { e.stopPropagation(); closeTab(t.path) }}>
                <i className="codicon codicon-close" />
              </button>
            </div>
          ))}
        </div>
      )}
      {active && !activeTab?.diff && !activeTab?.kind && <LspBanner />}
      {active && !activeTab?.diff && !activeTab?.kind && (
        <div className="breadcrumbs">
          {crumbs.map((c, i) => <span key={i}>{i > 0 && <i className="codicon codicon-chevron-right" />}{c}</span>)}
        </div>
      )}
      <div className="editor-host" ref={host} style={{ display: activeTab && !activeTab.binary && !activeTab.tooLarge && !activeTab.diff && !activeTab.kind ? 'block' : 'none' }} />
      {tabs.filter((t) => t.kind).map((t) => (
        <div key={t.path} className="tool-tab" style={{ display: t.path === active ? 'flex' : 'none' }}>
          {t.kind === 'sql' ? <SqlConsole tabPath={t.path} connId={t.connId!} /> : t.kind === 'api' ? <ApiRequestView tabPath={t.path} /> : t.kind === 'arch' ? <ArchView /> : <FlowView tabPath={t.path} target={t.flowTarget!} />}
        </div>
      ))}
      <div className="editor-host" ref={diffHost} style={{ display: activeTab?.diff ? 'block' : 'none' }} />
      {activeTab?.diff && <div className="diff-labels"><span>{activeTab.diff.leftLabel}</span><span>{activeTab.diff.rightLabel}{activeTab.diff.rightText == null ? ' (editable)' : ''}</span></div>}
      <DebugToolbar />
      <BreakpointDialog />
      {activeTab && (activeTab.binary || activeTab.tooLarge) && (
        <div className="welcome">
          <p>{activeTab.binary ? 'Binary file — not shown in the editor.' : 'File is too large to open in the editor.'}</p>
          <button className="btn" onClick={() => window.api.openExternal(activeTab.path)}>Open with system app</button>
        </div>
      )}
      {!activeTab && <Welcome />}
    </div>
  )
}

function Welcome() {
  const mod = getState().platform === 'darwin' ? '⌘' : 'Ctrl+'
  const tabs = useStore((s) => s.tabs)
  const rows: [string, string][] = [
    ['Go to file', `${mod}P`], ['Command palette', `${mod}Shift+P`], ['Ask AI about selection', `${mod}L`],
    ['Search in project', `${mod}Shift+F`], ['Toggle terminal', `${mod}J`], ['Toggle project files', `${mod}B`], ['Settings', `${mod},`]
  ]
  return (
    <div className="welcome">
      <div className="welcome-logo">open<span>xpy</span></div>
      <div className="welcome-sub">Chat on the left. Code on the right. They talk to each other.</div>
      <div className="shortcuts">
        {rows.map(([a, b]) => <div key={a} className="shortcut"><span>{a}</span><kbd>{b}</kbd></div>)}
      </div>
      {tabs.length === 0 && <div className="welcome-tip">Tip: ask in chat <em>"where is login handled?"</em> — the AI opens the file and jumps to the line.</div>}
    </div>
  )
}
