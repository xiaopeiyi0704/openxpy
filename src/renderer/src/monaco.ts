// Monaco setup: workers, themes, and a model registry keyed by absolute file path.
import * as monaco from 'monaco-editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker?worker'
import CssWorker from 'monaco-editor/language/css/css.worker?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker'

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'json') return new JsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
    if (label === 'typescript' || label === 'javascript') return new TsWorker()
    return new EditorWorker()
  }
}

// Without project-wide type info the TS worker reports bogus "cannot find module" errors; LSP comes in P1.
const tsDefaults = (monaco.languages as any).typescript
if (tsDefaults) {
  for (const d of [tsDefaults.typescriptDefaults, tsDefaults.javascriptDefaults]) {
    d?.setDiagnosticsOptions?.({ noSemanticValidation: true, noSyntaxValidation: false })
    d?.setCompilerOptions?.({ jsx: 2, allowJs: true, target: 99, allowNonTsExtensions: true })
  }
}

monaco.editor.defineTheme('openxpy-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#1e1f22',
    'editor.lineHighlightBackground': '#26282e',
    'editorLineNumber.foreground': '#4b5059',
    'editorLineNumber.activeForeground': '#a1a7b3',
    'editorGutter.background': '#1e1f22',
    'editorIndentGuide.background1': '#2b2d31',
    'editor.selectionBackground': '#214283',
    'editorWidget.background': '#2b2d30',
    'scrollbarSlider.background': '#4e515866'
  }
})
monaco.editor.defineTheme('openxpy-light', { base: 'vs', inherit: true, rules: [], colors: { 'editor.background': '#ffffff' } })

const EXT_LANG: Record<string, string> = {
  kt: 'kotlin', kts: 'kotlin', gradle: 'groovy', groovy: 'groovy', py: 'python', java: 'java', js: 'javascript', mjs: 'javascript',
  cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml',
  xml: 'xml', html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less', sql: 'sql', sh: 'shell', bash: 'shell', zsh: 'shell',
  ps1: 'powershell', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', cs: 'csharp', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', swift: 'swift',
  scala: 'scala', dockerfile: 'dockerfile', toml: 'ini', ini: 'ini', properties: 'ini', env: 'ini', vue: 'html', svelte: 'html',
  graphql: 'graphql', proto: 'protobuf', lua: 'lua', r: 'r', dart: 'dart', tf: 'hcl', bat: 'bat', cmd: 'bat'
}

export function languageFor(file: string): string {
  const base = file.split(/[\\/]/).pop()!.toLowerCase()
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile'
  if (base === 'makefile') return 'plaintext'
  if (base.startsWith('.env')) return 'ini'
  const ext = base.includes('.') ? base.split('.').pop()! : ''
  return EXT_LANG[ext] || 'plaintext'
}

export const uriFor = (file: string) => monaco.Uri.file(file)
/** One spelling per file: Windows drive letters upper-case (Monaco's fsPath lower-cases them, LSP servers vary). */
export const canon = (p: string): string =>
  /^[A-Za-z]:[\\/]/.test(p) ? p.replace(/^([a-z]):/, (_m, d: string) => d.toUpperCase() + ':').replace(/\//g, '\\') : p
export const fsOf = (m: { uri: monaco.Uri } | null | undefined): string | undefined => (m ? canon(m.uri.fsPath) : undefined)

let modelHook: ((m: monaco.editor.ITextModel) => void) | null = null
export const setModelHook = (h: (m: monaco.editor.ITextModel) => void) => { modelHook = h }

/** savedVersion per model, to compute dirty state */
const saved = new Map<string, number>()

export async function ensureModel(file: string): Promise<{ model: monaco.editor.ITextModel | null; binary: boolean; tooLarge: boolean }> {
  const uri = uriFor(file)
  const existing = monaco.editor.getModel(uri)
  if (existing) return { model: existing, binary: false, tooLarge: false }
  const r = await window.api.readFile(file)
  if (r.binary || r.tooLarge) return { model: null, ...r }
  const model = monaco.editor.createModel(r.text, languageFor(file), uri)
  saved.set(file, model.getAlternativeVersionId())
  modelHook?.(model)
  return { model, binary: false, tooLarge: false }
}

export const getModel = (file: string) => monaco.editor.getModel(uriFor(file))
export function isDirty(file: string): boolean {
  const m = getModel(file)
  return !!m && saved.get(file) !== m.getAlternativeVersionId()
}
export async function saveModel(file: string): Promise<void> {
  const m = getModel(file)
  if (!m) return
  await window.api.writeFile(file, m.getValue())
  saved.set(file, m.getAlternativeVersionId())
  window.api.lspSave(file)
}
/** Reload from disk (after the AI edited the file). Keeps unsaved user edits untouched. */
export async function reloadIfClean(file: string): Promise<void> {
  const m = getModel(file)
  if (!m || isDirty(file)) return
  const r = await window.api.readFile(file)
  if (r.binary || r.tooLarge || r.text === m.getValue()) return
  m.pushEditOperations([], [{ range: m.getFullModelRange(), text: r.text }], () => null)
  saved.set(file, m.getAlternativeVersionId())
}
export function disposeModel(file: string): void {
  getModel(file)?.dispose()
  saved.delete(file)
}

export { monaco }
