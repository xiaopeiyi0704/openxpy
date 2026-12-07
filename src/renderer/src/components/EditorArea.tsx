import { useEffect, useRef, useMemo } from 'react'
import { monaco, getModel, isDirty, fsOf } from '../monaco'
import { useStore, closeTab, saveFile, markDirty, showMenu, addContext, draft, relPath, setState, getState, showHierarchy, openFlow, activePlugins, runPluginCommand, openApiRequest, requestFromEndpoint, refreshEndpoints, gitMenuItems, type MenuItem } from '../store'
import type { ApiEndpoint } from '@shared/types'
import { canon } from '../monaco'
import { hintFor, keyFor, keyLabel } from '../keys'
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

/** The API endpoint whose handler contains this line (the closest route declared above it in the same file). */
function endpointAt(file: string | undefined, line: number): ApiEndpoint | undefined {
  if (!file) return undefined
  const f = canon(file)
  const here = getState().endpoints.filter((e) => canon(e.file) === f && e.line <= line + 1).sort((a, b) => b.line - a.line)
  return here[0] && line - here[0].line <= 60 ? here[0] : undefined
}
const testApi = (ep: ApiEndpoint) => openApiRequest(requestFromEndpoint(ep))
const flowOfApi = (ep: ApiEndpoint) => openFlow({ method: ep.method, path: ep.path }, `${ep.method} ${ep.path}`)

// CodeLens above every route in the code: "▶ Test API" · "Request flow" — so it's obvious where to test an endpoint
let lensCmds: { test: string; flow: string } | null = null
let lensEmitter: monaco.Emitter<monaco.languages.CodeLensProvider> | null = null
function installApiLenses(ed: monaco.editor.IStandaloneCodeEditor) {
  if (lensCmds) return
  lensCmds = {
    test: ed.addCommand(0, (_a, ep: ApiEndpoint) => testApi(ep)) || '',
    flow: ed.addCommand(0, (_a, ep: ApiEndpoint) => flowOfApi(ep)) || ''
  }
  lensEmitter = new monaco.Emitter<monaco.languages.CodeLensProvider>()
  monaco.languages.registerCodeLensProvider('*', {
    onDidChange: lensEmitter.event,
    provideCodeLenses(model) {
      const file = fsOf(model)
      if (!file || !lensCmds) return { lenses: [], dispose() {} }
      const f = canon(file)
      const lenses = getState().endpoints.filter((e) => canon(e.file) === f && e.line <= model.getLineCount()).flatMap((e) => {
        const range = new monaco.Range(e.line, 1, e.line, 1)
        return [
          { range, command: { id: lensCmds!.test, title: `▶ Test API  ${e.method} ${e.path}`, arguments: [e] } },
          { range, command: { id: lensCmds!.flow, title: 'Request flow', arguments: [e] } }
        ]
      })
      return { lenses, dispose() {} }
    }
  })
  // endpoints load / change after the editor exists → refresh the lenses
  let last = getState().endpoints
  subscribeStore((st) => { if (st.endpoints !== last) { last = st.endpoints; lensEmitter?.fire({} as monaco.languages.CodeLensProvider) } })
}
function subscribeStore(fn: (st: ReturnType<typeof getState>) => void) { useStore.subscribe(fn) }

/** Right-click menu for the code editor: grouped, with submenus, and only what applies at the cursor. */
function editorMenu(ed: monaco.editor.IStandaloneCodeEditor, pluginItems: MenuItem[]): MenuItem[] {
  const model = ed.getModel()
  const pos = ed.getPosition()
  if (!model || !pos) return []
  const file = fsOf(model)
  // Code flow only applies to a function / method / class name (a definition or a call), not to variables
  const w = model.getWordAtPosition(pos)
  const lineText = model.getLineContent(pos.lineNumber)
  const after = w ? lineText.slice(w.endColumn - 1) : ''
  const before = w ? lineText.slice(0, w.startColumn - 1) : ''
  const isCallable = !!w && /^[A-Za-z_$][\w$]*$/.test(w.word) && (
    /^\s*(<[^>()]*>)?\s*\(/.test(after) ||                                        // name( … — a call or a definition
    /\b(def|function|fun|func|fn|class|interface|object|struct|trait|enum)\s+$/.test(before) ||
    /^\s*[:=]\s*(async\s*)?(\([^)]*\)\s*(:\s*[^=]+)?=>|function\b)/.test(after)   // const name = (…) => / function
  )
  const sym = isCallable ? w!.word : undefined
  const sel = ed.getSelection()
  const hasSel = !!sel && !sel.isEmpty()
  const ep = endpointAt(file, pos.lineNumber)
  const run = (id: string) => () => { ed.focus(); void ed.getAction(id)?.run() }
  const mod = getState().platform === 'darwin' ? '⌘' : 'Ctrl+'
  const alt = getState().platform === 'darwin' ? '⌥' : 'Alt+'
  const items: MenuItem[] = []

  if (ep) {
    items.push({ label: `Test this API  ${ep.method} ${ep.path}`, icon: 'send', action: () => testApi(ep) })
    items.push({ separator: true, label: '' })
  }
  items.push({ label: 'Go to', icon: 'go-to-file', children: [
    { label: 'Definition', icon: 'symbol-method', hint: hintFor('editor.action.revealDefinition'), action: run('editor.action.revealDefinition') },
    { label: 'Type definition', icon: 'symbol-class', action: run('editor.action.goToTypeDefinition') },
    { label: 'Implementations', icon: 'symbol-interface', hint: hintFor('editor.action.goToImplementation'), action: run('editor.action.goToImplementation') },
    { label: 'References', icon: 'references', hint: hintFor('editor.action.goToReferences'), action: run('editor.action.goToReferences') },
    { label: 'Symbol in this file…', icon: 'symbol-namespace', hint: hintFor('editor.action.quickOutline'), action: run('editor.action.quickOutline') }
  ] })
  items.push({ label: 'Peek definition', icon: 'eye', hint: hintFor('editor.action.peekDefinition'), action: run('editor.action.peekDefinition') })
  if (sym && file) {
    items.push({ label: 'Code flow', icon: 'type-hierarchy', children: [
      { label: `Who calls ${sym}`, icon: 'call-incoming', hint: hintFor('openxpy.callHierarchy'), action: () => showHierarchy(file, pos.lineNumber, pos.column, 'incoming') },
      { label: `What ${sym} calls`, icon: 'call-outgoing', action: () => showHierarchy(file, pos.lineNumber, pos.column, 'outgoing') },
      { label: 'Request flow diagram (UI → DB)', icon: 'git-merge', action: () => (ep ? flowOfApi(ep) : openFlow({ file, line: pos.lineNumber })) }
    ] })
  }
  items.push({ label: 'AI', icon: 'sparkle', children: [
    { label: 'Ask about this…', icon: 'comment-discussion', hint: hintFor('openxpy.ask'), action: () => askAbout(ed, () => '') },
    { label: 'Explain', icon: 'book', action: () => askAbout(ed, (w) => `Explain the code at ${w}: what it does, why, and anything surprising.`, true) },
    { label: 'Find bugs (@qa)', icon: 'bug', action: () => askAbout(ed, (w) => `@qa check the code at ${w} for bugs and edge cases.`, true) },
    { label: 'Write tests', icon: 'beaker', action: () => askAbout(ed, (w) => `Write tests for the code at ${w}, following this project's existing test setup. Run them.`) },
    { label: 'Improve / refactor…', icon: 'wand', action: () => askAbout(ed, (w) => `Refactor the code at ${w} to be clearer and safer without changing behavior. `) },
    { separator: true, label: '' },
    { label: 'Explain callers & callees', icon: 'type-hierarchy', action: () => askAbout(ed, (w) => `For the function/class at ${w}: list its callers and its callees as file:line (a short tree), and open the most important caller.`, true) },
    { label: 'Trace the request flow', icon: 'git-merge', action: () => askAbout(ed, (w) => `Trace the full request flow through the code at ${w}: from the UI/entry point that triggers it, through routes/controllers/services, down to the database or external calls. Give it as a numbered chain with file:line for every hop, then open the entry point.`, true) }
  ] })
  items.push({ label: 'Refactor', icon: 'tools', children: [
    { label: 'Rename symbol', icon: 'edit', hint: hintFor('editor.action.rename'), action: run('editor.action.rename') },
    { label: 'Change all occurrences', icon: 'replace-all', hint: hintFor('editor.action.changeAll'), action: run('editor.action.changeAll') },
    { label: 'Quick fix…', icon: 'lightbulb', hint: hintFor('editor.action.quickFix'), action: run('editor.action.quickFix') },
    { label: 'Format document', icon: 'list-flat', hint: keyLabel(keyFor('editor.action.formatDocument')), action: run('editor.action.formatDocument') }
  ] })
  if (file && !/^(sql|api|diff|arch|flow):/.test(file)) items.push({ label: 'Git', icon: 'source-control', children: gitMenuItems(file, pos.lineNumber) })
  if (pluginItems.length) items.push({ label: 'Plugins', icon: 'extensions', children: pluginItems })
  items.push({ separator: true, label: '' })
  items.push({ label: hasSel ? 'Add selection to chat' : 'Add this line to chat', icon: 'add', action: () => askAbout(ed, () => getState().composerDraft?.text || '') })
  items.push({ separator: true, label: '' })
  items.push({ label: 'Cut', icon: 'blank', hint: `${mod}X`, disabled: !hasSel, action: () => { ed.focus(); document.execCommand('cut') } })
  items.push({ label: 'Copy', icon: 'blank', hint: `${mod}C`, disabled: !hasSel, action: () => { ed.focus(); document.execCommand('copy') } })
  items.push({ label: 'Paste', icon: 'blank', hint: `${mod}V`, action: async () => {
    const text = await navigator.clipboard.readText().catch(() => '')
    const range = ed.getSelection()
    if (text && range) { ed.focus(); ed.executeEdits('paste', [{ range, text, forceMoveMarkers: true }]); ed.pushUndoStop() }
  } })
  items.push({ separator: true, label: '' })
  items.push({ label: 'Command palette', icon: 'symbol-event', hint: hintFor('app.commandPalette'), action: () => setState({ modal: 'commands' }) })
  return items
}

const DEFAULT_FONT = "'JetBrains Mono', 'Cascadia Code', Consolas, 'SF Mono', Menlo, monospace"
let mainEditor: monaco.editor.IStandaloneCodeEditor | null = null

/** Run an editor action on the code editor (used by configurable shortcuts). */
export function runEditorAction(id: string): void { void mainEditor?.getAction(id)?.run() }

/** Save the active file (formatting it first when "Format on save" is on). */
export async function saveActive(): Promise<void> {
  const path = getState().activeTab
  if (!path) return
  const ed = mainEditor
  if (getState().settings.editor?.formatOnSave && ed && fsOf(ed.getModel()) === path) {
    try { await ed.getAction('editor.action.formatDocument')?.run() } catch { /* no formatter for this language */ }
  }
  await saveFile(path)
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
  const pluginMenu = useRef<MenuItem[]>([])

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
      fontFamily: getState().settings.editor?.fontFamily || DEFAULT_FONT,
      fontLigatures: true,
      minimap: { enabled: true, renderCharacters: false, scale: 1 },
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'on',
      renderLineHighlight: 'all',
      scrollBeyondLastLine: false,
      bracketPairColorization: { enabled: true },
      guides: { bracketPairs: 'active' },
      stickyScroll: { enabled: true },
      padding: { top: 6 },
      contextmenu: false
    })
    editor.current = ed
    ;(host.current as unknown as { __editor: unknown }).__editor = ed // automation hook (UI tests)
    decorations.current = ed.createDecorationsCollection()
    attachDebugFeatures(ed)

    mainEditor = ed

    // ---- keyboard shortcuts (the right-click menu is built in editorMenu) ----
    ed.addAction({ id: 'openxpy.ask', label: 'Ask AI about this…', run: (e) => askAbout(e as monaco.editor.IStandaloneCodeEditor, () => '') })
    ed.addAction({
      id: 'openxpy.callHierarchy', label: 'Who calls this',
      run: (e) => { const m = e.getModel(); const p = e.getPosition(); if (m && p) showHierarchy(fsOf(m)!, p.lineNumber, p.column) }
    })
    ed.onContextMenu((e) => {
      const be = e.event.browserEvent
      be.preventDefault()
      const p = e.target.position
      const sel = ed.getSelection()
      if (p && (!sel || sel.isEmpty() || !sel.containsPosition(p))) ed.setPosition(p)
      if (!ed.getModel()) return
      showMenu({ clientX: be.clientX, clientY: be.clientY, preventDefault: () => {} }, editorMenu(ed, pluginMenu.current))
    })
    installApiLenses(ed)
    // keep the "Test API" lenses in sync with the code: re-scan endpoints after a save
    let scan: ReturnType<typeof setTimeout>
    ed.onDidChangeModelContent(() => { clearTimeout(scan); scan = setTimeout(() => { if (!isDirty(fsOf(ed.getModel()) || '')) void refreshEndpoints() }, 1500) })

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
    pluginMenu.current = pluginCmds.map(({ pid, c }) => ({
      label: c.title, icon: 'extensions',
      action: () => {
        const e = editor.current
        if (!e) return
        const m = e.getModel(); const sel = e.getSelection(); const file = fsOf(m)
        void runPluginCommand(pid, c.id, { file, fileDir: file?.replace(/[\\/][^\\/]+$/, ''), fileName: file?.split(/[\\/]/).pop(), line: String(e.getPosition()?.lineNumber || ''), selection: m && sel && !sel.isEmpty() ? m.getValueInRange(sel) : undefined })
      }
    }))
  }, [pluginKey])

  useEffect(() => { editor.current?.updateOptions({ fontSize }) }, [fontSize])
  const prefs = useStore((s) => s.settings.editor)
  useEffect(() => {
    const ed = editor.current
    if (!ed) return
    ed.updateOptions({ fontFamily: prefs?.fontFamily || DEFAULT_FONT, wordWrap: prefs?.wordWrap ? 'on' : 'off', minimap: { enabled: prefs?.minimap !== false, renderCharacters: false, scale: 1 } })
    if (prefs?.tabSize) ed.getModel()?.updateOptions({ tabSize: prefs.tabSize, indentSize: prefs.tabSize })
  }, [prefs, active])
  // auto save: shortly after you stop typing, or when the window loses focus
  useEffect(() => {
    const mode = prefs?.autoSave || 'off'
    if (mode === 'off') return
    const saveDirty = () => { for (const t of getState().tabs) if (!t.kind && !t.diff && isDirty(t.path)) void saveFile(t.path) }
    if (mode === 'onFocusChange') { window.addEventListener('blur', saveDirty); return () => window.removeEventListener('blur', saveDirty) }
    let timer: ReturnType<typeof setTimeout>
    const sub = editor.current?.onDidChangeModelContent(() => { clearTimeout(timer); timer = setTimeout(saveDirty, 1000) })
    return () => { clearTimeout(timer); sub?.dispose() }
  }, [prefs?.autoSave])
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
