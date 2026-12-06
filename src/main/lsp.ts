// Language Server Protocol client + manager. One server per (project root, language).
// Python (pyright) and TypeScript/JavaScript (typescript-language-server) ship inside the app and run on
// Electron's own Node; Java (JDT LS) and Kotlin (kotlin-lsp) are installed on demand by toolchain.ts.
import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import type { Diagnostic, LspLang, LspState, LspStatus } from '@shared/types'
import { getProjects } from './store'
import { venvDir } from './runner'
import { debugToolPath } from './toolchain'
import { JDTLS_JAVA, findJava, installJre, jdtlsDir, installJdtls, jdtlsCommand, kotlinDir, installKotlin, kotlinCommand } from './toolchain'

type Broadcast = (channel: string, payload: unknown) => void
let broadcast: Broadcast = () => {}
export function initLsp(b: Broadcast): void { broadcast = b }

const IS_WIN = process.platform === 'win32'

export function langOf(file: string): LspLang | null {
  const ext = path.extname(file).toLowerCase()
  if (ext === '.py' || ext === '.pyi') return 'python'
  if (['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'].includes(ext)) return 'typescript'
  if (ext === '.java') return 'java'
  if (ext === '.kt' || ext === '.kts') return 'kotlin'
  return null
}

function languageId(file: string): string {
  const ext = path.extname(file).toLowerCase()
  return ({ '.py': 'python', '.pyi': 'python', '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescriptreact',
    '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascriptreact', '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin' } as Record<string, string>)[ext] || 'plaintext'
}

export const toUri = (p: string) => pathToFileURL(p).href
const canon = (p: string) => p.replace(/^([a-z]):/, (_m, d: string) => d.toUpperCase() + ':')
export const fromUri = (u: string) => { try { return canon(fileURLToPath(u)) } catch { return u } }

/** The registered project that contains this file (longest matching root). */
function projectRootOf(file: string): string | null {
  const norm = (p: string) => (IS_WIN ? p.toLowerCase() : p).replace(/[\\/]+$/, '')
  const f = norm(path.resolve(file))
  let best: string | null = null
  for (const p of getProjects()) {
    const r = norm(path.resolve(p.path))
    if ((f === r || f.startsWith(r + path.sep) || f.startsWith(r + '/')) && (!best || r.length > norm(best).length)) best = p.path
  }
  return best
}

// ---------------- JSON-RPC over stdio ----------------
class LspClient {
  proc: ChildProcess | null = null
  private buf = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  capabilities: Record<string, unknown> = {}
  ready: Promise<void> | null = null
  docs = new Map<string, number>() // uri -> version
  state: LspState = 'off'
  /** JDT LS started with the java-debug bundle */
  withDebug = false
  progressTokens = new Map<string | number, string>()

  constructor(public root: string, public lang: LspLang) {}

  status(state: LspState, message?: string, progress?: number): void {
    this.state = state
    const s: LspStatus = { root: this.root, lang: this.lang, state, message, progress }
    statuses.set(key(this.root, this.lang), s)
    broadcast('lsp:status', s)
  }

  start(cmd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; shell?: boolean; initOptions?: unknown }): Promise<void> {
    this.status('starting', 'Starting language server…')
    const proc = spawn(cmd, args, { cwd: this.root, env: opts.env || process.env, shell: opts.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    proc.stdout!.on('data', (d: Buffer) => this.onData(d))
    proc.stderr!.on('data', () => { /* servers are chatty on stderr; ignore */ })
    proc.on('error', (e) => this.status('error', e.message))
    proc.on('exit', (code) => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('language server exited')) }
      this.pending.clear()
      if (this.state !== 'off') this.status('error', `Language server stopped (code ${code}). Click to restart.`)
      if (clients.get(key(this.root, this.lang)) === this) clients.delete(key(this.root, this.lang))
    })
    this.ready = (async () => {
      const res = await this.request('initialize', {
        processId: process.pid,
        clientInfo: { name: 'openxpy', version: app.getVersion() },
        rootUri: toUri(this.root),
        rootPath: this.root,
        workspaceFolders: [{ uri: toUri(this.root), name: path.basename(this.root) }],
        initializationOptions: opts.initOptions,
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          window: { workDoneProgress: true, showMessage: {} },
          workspace: { configuration: true, workspaceFolders: true, applyEdit: true, workspaceEdit: { documentChanges: true }, didChangeConfiguration: { dynamicRegistration: true } },
          textDocument: {
            synchronization: { didSave: true, willSave: false, dynamicRegistration: false },
            completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], insertReplaceSupport: true, resolveSupport: { properties: ['documentation', 'detail'] }, labelDetailsSupport: true }, contextSupport: true },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } } },
            definition: { linkSupport: true }, typeDefinition: { linkSupport: true }, implementation: { linkSupport: true }, references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true }, documentHighlight: {},
            formatting: {}, rangeFormatting: {}, rename: { prepareSupport: true },
            codeAction: { codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'source', 'source.organizeImports'] } } },
            publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] } },
            callHierarchy: {}, typeHierarchy: {}, inlayHint: {}
          }
        }
      }, 120_000) as { capabilities: Record<string, unknown> }
      this.capabilities = res.capabilities || {}
      this.notify('initialized', {})
      this.status('ready')
    })()
    this.ready.catch((e) => this.status('error', String(e.message || e)))
    return this.ready
  }

  private onData(d: Buffer): void {
    this.buf = Buffer.concat([this.buf, d])
    for (;;) {
      const headerEnd = this.buf.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      const header = this.buf.subarray(0, headerEnd).toString('ascii')
      const m = header.match(/Content-Length:\s*(\d+)/i)
      if (!m) { this.buf = this.buf.subarray(headerEnd + 4); continue }
      const len = Number(m[1])
      if (this.buf.length < headerEnd + 4 + len) return
      const body = this.buf.subarray(headerEnd + 4, headerEnd + 4 + len).toString('utf8')
      this.buf = this.buf.subarray(headerEnd + 4 + len)
      try { this.onMessage(JSON.parse(body)) } catch { /* bad frame */ }
    }
  }

  private send(msg: unknown): void {
    if (!this.proc?.stdin?.writable) return
    const json = JSON.stringify(msg)
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`)
  }

  request(method: string, params: unknown, timeout = 30_000): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} timed out`)) }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }
  notify(method: string, params: unknown): void { this.send({ jsonrpc: '2.0', method, params }) }

  private onMessage(msg: { id?: number | string; method?: string; params?: any; result?: unknown; error?: { message: string } }): void {
    if (msg.method && msg.id !== undefined) return this.onServerRequest(msg.id, msg.method, msg.params)
    if (msg.method) return this.onNotification(msg.method, msg.params)
    const p = this.pending.get(msg.id as number)
    if (!p) return
    this.pending.delete(msg.id as number)
    clearTimeout(p.timer)
    if (msg.error) p.reject(new Error(msg.error.message))
    else p.resolve(msg.result)
  }

  private onServerRequest(id: number | string, method: string, params: any): void {
    let result: unknown = null
    if (method === 'workspace/configuration') result = (params.items || []).map((it: { section?: string }) => this.configFor(it.section))
    else if (method === 'workspace/workspaceFolders') result = [{ uri: toUri(this.root), name: path.basename(this.root) }]
    else if (method === 'workspace/applyEdit') { void applyWorkspaceEdit(params.edit).then(() => broadcast('lsp:filesChanged', {})); result = { applied: true } }
    else if (method === 'window/workDoneProgress/create') this.progressTokens.set(params.token, '')
    this.send({ jsonrpc: '2.0', id, result })
  }

  private configFor(section?: string): unknown {
    const venv = venvDir(this.root)
    const py = venv ? path.join(venv, IS_WIN ? 'Scripts/python.exe' : 'bin/python') : undefined
    const all: Record<string, unknown> = {
      python: { pythonPath: py, analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'openFilesOnly', typeCheckingMode: 'basic' } },
      'python.analysis': { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'openFilesOnly', typeCheckingMode: 'basic' },
      pyright: {},
      java: JAVA_SETTINGS
    }
    return section ? (all[section] ?? null) : all
  }

  private onNotification(method: string, params: any): void {
    if (method === 'textDocument/publishDiagnostics') {
      const file = fromUri(params.uri)
      const diags: Diagnostic[] = (params.diagnostics || []).map((d: any) => ({
        path: file, line: d.range.start.line + 1, column: d.range.start.character + 1, endLine: d.range.end.line + 1, endColumn: d.range.end.character + 1,
        severity: (['error', 'error', 'warning', 'info', 'hint'] as const)[d.severity || 1], message: d.message, source: d.source, code: d.code != null ? String(d.code) : undefined
      }))
      if (diags.length) diagStore.set(file, diags); else diagStore.delete(file)
      broadcast('lsp:diagnostics', { path: file, diagnostics: diags })
    } else if (method === '$/progress') {
      const v = params.value || {}
      if (v.kind === 'begin') this.progressTokens.set(params.token, v.title || '')
      const title = this.progressTokens.get(params.token) || v.title || ''
      if (v.kind === 'end') { this.progressTokens.delete(params.token); if (!this.progressTokens.size || [...this.progressTokens.values()].every((t) => !t)) this.status('ready') }
      else if (title) this.status('indexing', [title, v.message].filter(Boolean).join(': '), v.percentage)
    } else if (method === 'language/status' && params?.type === 'Started') this.status('ready')
    else if (method === 'language/status' && params?.message) this.status(this.state === 'ready' ? 'ready' : 'indexing', params.message)
  }

  open(file: string, text: string): void {
    const uri = toUri(file)
    if (this.docs.has(uri)) return this.change(file, text)
    this.docs.set(uri, 1)
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId: languageId(file), version: 1, text } })
  }
  change(file: string, text: string): void {
    const uri = toUri(file)
    if (!this.docs.has(uri)) return this.open(file, text)
    const v = this.docs.get(uri)! + 1
    this.docs.set(uri, v)
    this.notify('textDocument/didChange', { textDocument: { uri, version: v }, contentChanges: [{ text }] })
  }
  save(file: string): void { if (this.docs.has(toUri(file))) this.notify('textDocument/didSave', { textDocument: { uri: toUri(file) } }) }
  close(file: string): void {
    const uri = toUri(file)
    if (!this.docs.delete(uri)) return
    this.notify('textDocument/didClose', { textDocument: { uri } })
  }

  async stop(): Promise<void> {
    this.state = 'off'
    try { await this.request('shutdown', null, 3000); this.notify('exit', null) } catch { /* */ }
    setTimeout(() => { try { this.proc?.kill() } catch { /* */ } }, 1000)
  }
}

// ---------------- manager ----------------
const diagStore = new Map<string, Diagnostic[]>()
export function diagnosticsUnder(root: string): Diagnostic[] {
  const r = path.resolve(root).toLowerCase()
  return [...diagStore.entries()].filter(([f]) => path.resolve(f).toLowerCase().startsWith(r)).flatMap(([, d]) => d)
}
const clients = new Map<string, LspClient>()
const statuses = new Map<string, LspStatus>()
const key = (root: string, lang: LspLang) => `${root}|${lang}`
/** documents the renderer has open, replayed into a server that starts later */
const openDocs = new Map<string, string>() // path -> latest text

function setStatus(root: string, lang: LspLang, state: LspState, message?: string, progress?: number): void {
  const s: LspStatus = { root, lang, state, message, progress }
  statuses.set(key(root, lang), s)
  broadcast('lsp:status', s)
}

const nodeServer = (script: string) => ({ cmd: process.execPath, args: [script, '--stdio'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })

function bundled(rel: string): string {
  // works both in dev (node_modules next to out/) and packaged (asar unpacked)
  const base = path.join(app.getAppPath(), 'node_modules', rel)
  return base.replace('app.asar', 'app.asar.unpacked')
}

async function launch(root: string, lang: LspLang): Promise<LspClient | null> {
  const client = new LspClient(root, lang)
  if (lang === 'python') {
    const s = nodeServer(bundled('pyright/langserver.index.js'))
    clients.set(key(root, lang), client)
    void client.start(s.cmd, s.args, { env: s.env })
  } else if (lang === 'typescript') {
    const projectTs = path.join(root, 'node_modules', 'typescript', 'lib', 'tsserver.js')
    const tsserver = existsSync(projectTs) ? projectTs : bundled('tsserver5/lib/tsserver.js')
    const s = nodeServer(bundled('typescript-language-server/lib/cli.mjs'))
    clients.set(key(root, lang), client)
    void client.start(s.cmd, s.args, { env: s.env, initOptions: { tsserver: { path: tsserver }, preferences: { includeCompletionsForModuleExports: true } } })
  } else if (lang === 'java') {
    const java = await findJava(JDTLS_JAVA)
    const dir = jdtlsDir()
    if (!java || !dir) {
      setStatus(root, lang, 'needs-setup', `Java support needs a one-time download (${!dir ? 'Java language server ~50 MB' : ''}${!dir && !java ? ' + ' : ''}${!java ? `Java ${JDTLS_JAVA} JDK ~200 MB` : ''}).`)
      return null
    }
    const dataDir = path.join(app.getPath('userData'), 'jdtls-workspaces', crypto.createHash('sha1').update(root).digest('hex').slice(0, 16))
    await fs.mkdir(dataDir, { recursive: true })
    const c = jdtlsCommand(java, dir, dataDir)
    clients.set(key(root, lang), client)
    const debugJar = debugToolPath('java-debug')
    client.withDebug = !!debugJar
    void client.start(c.cmd, c.args, { initOptions: { bundles: debugJar ? [debugJar] : [], settings: { java: JAVA_SETTINGS } } })
  } else if (lang === 'kotlin') {
    const dir = kotlinDir()
    if (!dir) { setStatus(root, lang, 'needs-setup', 'Kotlin support needs a one-time download (~370 MB, includes its own Java runtime).'); return null }
    const c = kotlinCommand(dir)
    clients.set(key(root, lang), client)
    void client.start(c.cmd, c.args, { shell: c.shell })
  }
  // replay documents that are already open
  await client.ready?.catch(() => {})
  for (const [file, text] of openDocs) if (projectRootOf(file) === root && langOf(file) === lang) client.open(file, text)
  return client
}

/** never write .project/.classpath/.settings into the user's repo */
const JAVA_SETTINGS = { import: { generatesMetadataFilesAtProjectRoot: false, gradle: { enabled: true }, maven: { enabled: true } }, autobuild: { enabled: true } }

const launching = new Map<string, Promise<LspClient | null>>()
/** Start a server at most once at a time per (root, language). */
function launchOnce(root: string, lang: LspLang): Promise<LspClient | null> {
  const k = key(root, lang)
  if (!launching.has(k)) launching.set(k, launch(root, lang).finally(() => launching.delete(k)))
  return launching.get(k)!
}
async function clientFor(file: string, start = true): Promise<LspClient | null> {
  const lang = langOf(file)
  const root = projectRootOf(file)
  if (!lang || !root) return null
  const k = key(root, lang)
  const c = clients.get(k)
  if (c) { await c.ready?.catch(() => {}); return c.state === 'error' ? null : c }
  if (!start) return null
  const st = statuses.get(k)
  if (st?.state === 'needs-setup' || st?.state === 'installing') return null
  return launchOnce(root, lang)
}

// ---- API used by IPC ----
export async function didOpen(file: string, text: string): Promise<void> {
  openDocs.set(file, text)
  const c = await clientFor(file)
  c?.open(file, text)
}
export async function didChange(file: string, text: string): Promise<void> {
  openDocs.set(file, text)
  const c = await clientFor(file, false)
  c?.change(file, text)
}
export async function didSave(file: string): Promise<void> { (await clientFor(file, false))?.save(file) }
export async function didClose(file: string): Promise<void> {
  openDocs.delete(file)
  ;(await clientFor(file, false))?.close(file)
}

export async function request(file: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  const c = await clientFor(file)
  if (!c) return null
  if (!c.docs.has(toUri(file)) && openDocs.has(file)) c.open(file, openDocs.get(file)!)
  try { return await c.request(method, { textDocument: { uri: toUri(file) }, ...params }, method.startsWith('callHierarchy') || method.includes('references') ? 60_000 : 20_000) }
  catch { return null }
}
/** Requests that carry their own item (callHierarchy/incomingCalls etc.). */
export async function requestRaw(file: string, method: string, params: unknown): Promise<unknown> {
  const c = await clientFor(file)
  if (!c) return null
  try { return await c.request(method, params, 60_000) } catch { return null }
}

export function allStatuses(): LspStatus[] { return [...statuses.values()] }

export async function setupLanguage(root: string, lang: LspLang): Promise<void> {
  const progress = (pct: number, message: string) => setStatus(root, lang, 'installing', message, pct)
  try {
    if (lang === 'java') {
      if (!(await findJava(JDTLS_JAVA))) await installJre(progress)
      if (!jdtlsDir()) await installJdtls(progress)
    } else if (lang === 'kotlin') {
      if (!kotlinDir()) await installKotlin(progress)
    }
    statuses.delete(key(root, lang))
    // start for every project that has this language open
    const roots = new Set([root, ...[...openDocs.keys()].filter((f) => langOf(f) === lang).map(projectRootOf).filter(Boolean) as string[]])
    for (const r of roots) { statuses.delete(key(r, lang)); setStatus(r, lang, 'starting', 'Starting language server…'); await launchOnce(r, lang) }
  } catch (e) {
    setStatus(root, lang, 'needs-setup', `Setup failed: ${(e as Error).message}. Check your internet connection and try again.`)
  }
}

export async function restartLanguage(root: string, lang: LspLang): Promise<void> {
  const k = key(root, lang)
  const c = clients.get(k)
  clients.delete(k)
  statuses.delete(k)
  if (c) await c.stop()
  await new Promise((r) => setTimeout(r, 1500)) // let the old server release its workspace lock
  await launchOnce(root, lang)
}

export function stopAllLsp(): void { for (const c of clients.values()) void c.stop() }

// ---------------- workspace edits (rename, code actions) ----------------
type TextEdit = { range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }

function applyEditsToText(text: string, edits: TextEdit[]): string {
  const lines = text.split('\n')
  const offset = (p: { line: number; character: number }) => {
    let o = 0
    for (let i = 0; i < p.line && i < lines.length; i++) o += lines[i].length + 1
    return o + p.character
  }
  const sorted = [...edits].sort((a, b) => offset(b.range.start) - offset(a.range.start))
  let out = text
  for (const e of sorted) out = out.slice(0, offset(e.range.start)) + e.newText + out.slice(offset(e.range.end))
  return out
}

/** Applies a WorkspaceEdit on disk for files the renderer doesn't have open (open ones are edited in the editor). */
export async function applyWorkspaceEdit(edit: any, skip: Set<string> = new Set()): Promise<string[]> {
  const byFile = new Map<string, TextEdit[]>()
  if (edit?.changes) for (const [uri, edits] of Object.entries(edit.changes)) byFile.set(fromUri(uri), edits as TextEdit[])
  for (const dc of edit?.documentChanges || []) if (dc.textDocument && dc.edits) byFile.set(fromUri(dc.textDocument.uri), dc.edits)
  const touched: string[] = []
  for (const [file, edits] of byFile) {
    if (skip.has(file)) continue
    try {
      const text = await fs.readFile(file, 'utf8')
      await fs.writeFile(file, applyEditsToText(text, edits))
      touched.push(file)
      const c = await clientFor(file, false)
      if (c?.docs.has(toUri(file))) c.change(file, applyEditsToText(text, edits))
    } catch { /* skip unreadable */ }
  }
  return touched
}


/** Run a server command (workspace/executeCommand) on the language server for a project. */
export async function executeCommand(root: string, lang: LspLang, command: string, args: unknown[], timeout = 120_000): Promise<unknown> {
  let c = clients.get(key(root, lang))
  if (!c) { c = (await launchOnce(root, lang)) || undefined }
  if (!c) throw new Error(`The ${lang} language server is not set up yet`)
  await c.ready
  return c.request('workspace/executeCommand', { command, arguments: args }, timeout)
}

/** Make sure JDT LS runs with the java-debug bundle (restart it once if it was started before the debugger was installed). */
export async function ensureJavaDebugServer(root: string): Promise<void> {
  const k = key(root, 'java')
  if (launching.has(k)) await launching.get(k)
  const c = clients.get(k)
  if (c && c.withDebug) await c.ready
  else if (c) await restartLanguage(root, 'java')
  else await launchOnce(root, 'java')
  const n = clients.get(key(root, 'java'))
  if (!n) throw new Error('Java support is not set up yet — open a .java file and click "Set up Java" first')
  await n.ready
  // wait for the project import to finish (status goes back to ready)
  for (let i = 0; i < 240 && n.state !== 'ready'; i++) await new Promise((r) => setTimeout(r, 500))
}
