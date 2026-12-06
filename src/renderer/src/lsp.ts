// Monaco ⇄ language servers (running in the main process). Providers translate between LSP (0-based) and Monaco (1-based).
import { monaco, getModel, ensureModel, canon, fsOf } from './monaco'
import { openFile, setState, getState, toast } from './store'

const LSP_LANGS = new Set(['python', 'typescript', 'javascript', 'java', 'kotlin'])
const SUPPORTED_EXT = /\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|mts|cts|java|kt|kts)$/i
export const lspSupported = (file: string) => SUPPORTED_EXT.test(file)

export function lspLangOf(file: string): 'python' | 'typescript' | 'java' | 'kotlin' | null {
  const e = file.toLowerCase()
  if (/\.pyi?$/.test(e)) return 'python'
  if (/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(e)) return 'typescript'
  if (/\.java$/.test(e)) return 'java'
  if (/\.kts?$/.test(e)) return 'kotlin'
  return null
}

// ---- conversions ----
type Pos = { line: number; character: number }
type Range = { start: Pos; end: Pos }
const toPos = (p: monaco.IPosition): Pos => ({ line: p.lineNumber - 1, character: p.column - 1 })
const toRange = (r: Range): monaco.IRange => ({ startLineNumber: r.start.line + 1, startColumn: r.start.character + 1, endLineNumber: r.end.line + 1, endColumn: r.end.character + 1 })
const pathOf = (model: monaco.editor.ITextModel) => fsOf(model)!
const fileFromUri = (u: string) => canon(monaco.Uri.parse(u).fsPath)

const K = monaco.languages.CompletionItemKind
const COMPLETION_KIND: Record<number, monaco.languages.CompletionItemKind> = {
  1: K.Text, 2: K.Method, 3: K.Function, 4: K.Constructor, 5: K.Field, 6: K.Variable, 7: K.Class, 8: K.Interface, 9: K.Module, 10: K.Property,
  11: K.Unit, 12: K.Value, 13: K.Enum, 14: K.Keyword, 15: K.Snippet, 16: K.Color, 17: K.File, 18: K.Reference, 19: K.Folder, 20: K.EnumMember,
  21: K.Constant, 22: K.Struct, 23: K.Event, 24: K.Operator, 25: K.TypeParameter
}
const SK = monaco.languages.SymbolKind
const SYMBOL_KIND: Record<number, monaco.languages.SymbolKind> = {
  1: SK.File, 2: SK.Module, 3: SK.Namespace, 4: SK.Package, 5: SK.Class, 6: SK.Method, 7: SK.Property, 8: SK.Field, 9: SK.Constructor, 10: SK.Enum,
  11: SK.Interface, 12: SK.Function, 13: SK.Variable, 14: SK.Constant, 15: SK.String, 16: SK.Number, 17: SK.Boolean, 18: SK.Array, 19: SK.Object,
  20: SK.Key, 21: SK.Null, 22: SK.EnumMember, 23: SK.Struct, 24: SK.Event, 25: SK.Operator, 26: SK.TypeParameter
}

function markup(c: unknown): monaco.IMarkdownString[] {
  if (!c) return []
  if (Array.isArray(c)) return c.flatMap(markup)
  if (typeof c === 'string') return [{ value: c }]
  const o = c as { kind?: string; value?: string; language?: string }
  if (o.language) return [{ value: '```' + o.language + '\n' + o.value + '\n```' }]
  return [{ value: o.value || '' }]
}

function req(model: monaco.editor.ITextModel, method: string, params: Record<string, unknown>) {
  return window.api.lspRequest(pathOf(model), method, params)
}

/** Locations → Monaco locations; loads target files as models so peek views can show them. */
async function toLocations(res: any): Promise<monaco.languages.Location[]> {
  if (!res) return []
  const arr = Array.isArray(res) ? res : [res]
  const out: monaco.languages.Location[] = []
  for (const l of arr.slice(0, 200)) {
    const uri = l.targetUri || l.uri
    const range = l.targetSelectionRange || l.targetRange || l.range
    if (!uri || !range) continue
    const file = fileFromUri(uri)
    if (!uri.startsWith('file:')) continue // jdt://, decompiled classes — not openable yet
    if (!getModel(file)) await ensureModel(file).catch(() => null)
    out.push({ uri: monaco.Uri.file(file), range: toRange(range) })
  }
  return out
}

// ---- document sync ----
const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
export function lspTrack(model: monaco.editor.ITextModel): void {
  const file = pathOf(model)
  if (!lspSupported(file)) return
  window.api.lspOpen(file, model.getValue())
  model.onDidChangeContent(() => {
    clearTimeout(syncTimers.get(file))
    syncTimers.set(file, setTimeout(() => window.api.lspChange(file, model.getValue()), 150))
  })
  model.onWillDispose(() => { clearTimeout(syncTimers.get(file)); window.api.lspClose(file) })
}
/** flush a pending change right away (before a request that depends on it) */
function flush(model: monaco.editor.ITextModel): void {
  const file = pathOf(model)
  if (syncTimers.has(file)) { clearTimeout(syncTimers.get(file)); syncTimers.delete(file); window.api.lspChange(file, model.getValue()) }
}

// ---- providers ----
let installed = false
export function installLsp(): void {
  if (installed) return
  installed = true

  // The built-in TS worker only sees one file at a time; the real tsserver (via LSP) replaces it.
  const ts = (monaco.languages as any).typescript
  for (const d of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
    d?.setModeConfiguration?.({ completionItems: false, hovers: false, documentSymbols: false, definitions: false, references: false, documentHighlights: false,
      rename: false, diagnostics: false, documentRangeFormattingEdits: false, signatureHelp: false, onTypeFormattingEdits: false, codeActions: false, inlayHints: false })
  }

  // Go-to-definition into another file → open it as a tab
  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      const sel = selectionOrPosition as monaco.IRange | monaco.IPosition | undefined
      const line = sel ? ('startLineNumber' in sel ? sel.startLineNumber : sel.lineNumber) : undefined
      const end = sel && 'endLineNumber' in sel ? sel.endLineNumber : undefined
      void openFile(canon(resource.fsPath), line, end)
      return true
    }
  })

  for (const lang of LSP_LANGS) {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.', ':', '<', '"', "'", '/', '@', '('],
      async provideCompletionItems(model, position, ctx) {
        flush(model)
        const res = await req(model, 'textDocument/completion', { position: toPos(position), context: { triggerKind: ctx.triggerKind + 1, triggerCharacter: ctx.triggerCharacter } })
        if (!res) return { suggestions: [] }
        const items: any[] = Array.isArray(res) ? res : res.items || []
        const word = model.getWordUntilPosition(position)
        const defaultRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
        return {
          incomplete: !Array.isArray(res) && !!res.isIncomplete,
          suggestions: items.slice(0, 500).map((it) => {
            const edit = it.textEdit
            const range = edit ? (edit.range ? toRange(edit.range) : { insert: toRange(edit.insert), replace: toRange(edit.replace) }) : defaultRange
            return {
              label: it.labelDetails ? { label: it.label, detail: it.labelDetails.detail, description: it.labelDetails.description } : it.label,
              kind: COMPLETION_KIND[it.kind] ?? K.Text,
              detail: it.detail,
              documentation: it.documentation ? markup(it.documentation)[0] : undefined,
              insertText: edit?.newText ?? it.insertText ?? it.label,
              insertTextRules: it.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
              range: range as monaco.IRange,
              sortText: it.sortText, filterText: it.filterText, preselect: it.preselect,
              additionalTextEdits: it.additionalTextEdits?.map((e: any) => ({ range: toRange(e.range), text: e.newText })),
              commitCharacters: it.commitCharacters,
              _raw: it
            } as monaco.languages.CompletionItem
          })
        }
      },
      async resolveCompletionItem(item) {
        const raw = (item as any)._raw
        if (!raw || item.documentation) return item
        const model = monaco.editor.getModels().find((m) => fsOf(m) === getState().activeTab)
        if (!model) return item
        const r = await window.api.lspRequestRaw(pathOf(model), 'completionItem/resolve', raw)
        if (r) { item.documentation = r.documentation ? markup(r.documentation)[0] : item.documentation; item.detail = r.detail || item.detail }
        return item
      }
    })

    monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, position) {
        flush(model)
        const r = await req(model, 'textDocument/hover', { position: toPos(position) })
        if (!r?.contents) return null
        return { contents: markup(r.contents), range: r.range ? toRange(r.range) : undefined }
      }
    })

    monaco.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: ['(', ','],
      async provideSignatureHelp(model, position) {
        flush(model)
        const r = await req(model, 'textDocument/signatureHelp', { position: toPos(position) })
        if (!r?.signatures?.length) return null
        return {
          value: {
            activeSignature: r.activeSignature || 0, activeParameter: r.activeParameter || 0,
            signatures: r.signatures.map((s: any) => ({
              label: s.label, documentation: s.documentation ? markup(s.documentation)[0] : undefined,
              parameters: (s.parameters || []).map((p: any) => ({ label: p.label, documentation: p.documentation ? markup(p.documentation)[0] : undefined }))
            }))
          },
          dispose() {}
        }
      }
    })

    for (const [register, method] of [
      [monaco.languages.registerDefinitionProvider, 'textDocument/definition'],
      [monaco.languages.registerImplementationProvider, 'textDocument/implementation'],
      [monaco.languages.registerTypeDefinitionProvider, 'textDocument/typeDefinition']
    ] as const) {
      (register as any)(lang, {
        async [method === 'textDocument/definition' ? 'provideDefinition' : method === 'textDocument/implementation' ? 'provideImplementation' : 'provideTypeDefinition'](model: monaco.editor.ITextModel, position: monaco.Position) {
          flush(model)
          return toLocations(await req(model, method, { position: toPos(position) }))
        }
      })
    }

    monaco.languages.registerReferenceProvider(lang, {
      async provideReferences(model, position, context) {
        flush(model)
        return toLocations(await req(model, 'textDocument/references', { position: toPos(position), context: { includeDeclaration: context.includeDeclaration } }))
      }
    })

    monaco.languages.registerDocumentHighlightProvider(lang, {
      async provideDocumentHighlights(model, position) {
        const r = await req(model, 'textDocument/documentHighlight', { position: toPos(position) })
        return (r || []).map((h: any) => ({ range: toRange(h.range), kind: (h.kind || 1) - 1 }))
      }
    })

    monaco.languages.registerDocumentSymbolProvider(lang, {
      async provideDocumentSymbols(model) {
        const r = await req(model, 'textDocument/documentSymbol', {})
        const conv = (s: any): monaco.languages.DocumentSymbol => ({
          name: s.name, detail: s.detail || '', kind: SYMBOL_KIND[s.kind] ?? SK.Variable, tags: [],
          range: toRange(s.range || s.location.range), selectionRange: toRange(s.selectionRange || s.range || s.location.range),
          children: (s.children || []).map(conv)
        })
        return (r || []).map(conv)
      }
    })

    monaco.languages.registerDocumentFormattingEditProvider(lang, {
      async provideDocumentFormattingEdits(model, options) {
        flush(model)
        const r = await req(model, 'textDocument/formatting', { options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } })
        return (r || []).map((e: any) => ({ range: toRange(e.range), text: e.newText }))
      }
    })

    monaco.languages.registerRenameProvider(lang, {
      async provideRenameEdits(model, position, newName) {
        flush(model)
        const r = await req(model, 'textDocument/rename', { position: toPos(position), newName })
        if (!r) return { edits: [], rejectReason: 'Rename is not available here' }
        // edits for files open in the editor go through Monaco (undoable); the rest are written to disk
        const open = new Set(getState().tabs.map((t) => t.path))
        const edits: monaco.languages.IWorkspaceTextEdit[] = []
        const collect = (uri: string, list: any[]) => {
          const file = fileFromUri(uri)
          if (!open.has(file)) return
          for (const e of list) edits.push({ resource: monaco.Uri.file(file), textEdit: { range: toRange(e.range), text: e.newText }, versionId: undefined })
        }
        if (r.changes) for (const [u, l] of Object.entries(r.changes)) collect(u, l as any[])
        for (const dc of r.documentChanges || []) if (dc.textDocument) collect(dc.textDocument.uri, dc.edits)
        const written = await window.api.lspApplyEdit(r, [...open])
        if (written.length) toast(`Renamed in ${written.length} more file${written.length > 1 ? 's' : ''} on disk`)
        return { edits }
      }
    })

    monaco.languages.registerCodeActionProvider(lang, {
      async provideCodeActions(model, range, context) {
        const r = await req(model, 'textDocument/codeAction', {
          range: { start: toPos({ lineNumber: range.startLineNumber, column: range.startColumn }), end: toPos({ lineNumber: range.endLineNumber, column: range.endColumn }) },
          context: { diagnostics: context.markers.map((m) => ({ range: { start: { line: m.startLineNumber - 1, character: m.startColumn - 1 }, end: { line: m.endLineNumber - 1, character: m.endColumn - 1 } }, message: m.message, severity: m.severity === 8 ? 1 : m.severity === 4 ? 2 : 3 })) }
        })
        const actions = (r || []).filter((a: any) => a.edit).slice(0, 30).map((a: any) => {
          const edits: monaco.languages.IWorkspaceTextEdit[] = []
          const add = (uri: string, list: any[]) => { for (const e of list) edits.push({ resource: monaco.Uri.file(fileFromUri(uri)), textEdit: { range: toRange(e.range), text: e.newText }, versionId: undefined }) }
          if (a.edit.changes) for (const [u, l] of Object.entries(a.edit.changes)) add(u, l as any[])
          for (const dc of a.edit.documentChanges || []) if (dc.textDocument) add(dc.textDocument.uri, dc.edits)
          return { title: a.title, kind: a.kind, isPreferred: a.isPreferred, edit: { edits } }
        })
        return { actions, dispose() {} }
      }
    })
  }

  // ---- diagnostics ----
  window.api.onLspDiagnostics(({ path, diagnostics }) => {
    setState((s) => ({ diagnostics: { ...s.diagnostics, [path]: diagnostics } }))
    const model = getModel(path)
    if (!model) return
    monaco.editor.setModelMarkers(model, 'lsp', diagnostics.map((d) => ({
      startLineNumber: d.line, startColumn: d.column, endLineNumber: d.endLine, endColumn: d.endColumn, message: d.message, source: d.source, code: d.code,
      severity: d.severity === 'error' ? monaco.MarkerSeverity.Error : d.severity === 'warning' ? monaco.MarkerSeverity.Warning : d.severity === 'info' ? monaco.MarkerSeverity.Info : monaco.MarkerSeverity.Hint
    })))
  })
  window.api.onLspStatus((s) => setState((st) => ({ lspStatus: { ...st.lspStatus, [`${s.root}|${s.lang}`]: s } })))
  void window.api.lspStatuses().then((list) => setState({ lspStatus: Object.fromEntries(list.map((s) => [`${s.root}|${s.lang}`, s])) }))
}

// ---- call hierarchy ----
export async function prepareHierarchy(file: string, line: number, column: number) {
  const r = await window.api.lspRequest(file, 'textDocument/prepareCallHierarchy', { position: { line: line - 1, character: column - 1 } })
  return Array.isArray(r) ? r : r ? [r] : []
}
export async function hierarchyCalls(file: string, item: unknown, dir: 'incoming' | 'outgoing') {
  const r = await window.api.lspRequestRaw(file, dir === 'incoming' ? 'callHierarchy/incomingCalls' : 'callHierarchy/outgoingCalls', { item })
  return (r || []) as any[]
}
