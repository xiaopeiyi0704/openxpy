// Debugging over the Debug Adapter Protocol (DAP).
//   Python → debugpy (adapter over stdio)        Node → js-debug (DAP server over TCP, child sessions)
//   Java   → java-debug inside JDT LS (TCP port handed out by the language server)
// Breakpoints (incl. conditions, logpoints and snapshot points) are stored per project and pushed to every live session.
import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import type { Breakpoint, DebugScope, DebugSessionState, DebugVariable, Project, RunConfig, Snapshot, StackFrame } from '@shared/types'
import { externalRun, projectEnv, splitCommand, venvDir, systemPython, type ExternalRun } from './runner'
import { debugToolPath, installDebugTool, DEBUG_TOOL_LABEL, findJava, installJre, jdtlsDir, installJdtls, type DebugTool } from './toolchain'
import { ensureJavaDebugServer, executeCommand } from './lsp'
import { getProject, saveProjectBreakpoints } from './store'

const IS_WIN = process.platform === 'win32'
type Broadcast = (channel: string, payload: unknown) => void
let broadcast: Broadcast = () => {}
export function initDebug(b: Broadcast): void { broadcast = b }

const canon = (p: string) => (IS_WIN ? p.replace(/^([a-z]):/, (_m, d: string) => d.toUpperCase() + ':').replace(/\//g, '\\') : p)
const samePath = (a?: string, b?: string) => !!a && !!b && (IS_WIN ? canon(a).toLowerCase() === canon(b).toLowerCase() : a === b)

// ---------------- DAP connection ----------------
type Msg = { seq: number; type: 'request' | 'response' | 'event'; command?: string; event?: string; request_seq?: number; success?: boolean; message?: string; body?: any; arguments?: any }

class Dap {
  private buf = Buffer.alloc(0)
  private seq = 1
  private pending = new Map<number, { resolve: (b: any) => void; reject: (e: Error) => void }>()
  onEvent: (event: string, body: any) => void = () => {}
  onRequest: (command: string, args: any) => Promise<any> = async () => ({})
  onClose: () => void = () => {}
  closed = false

  constructor(private write: (data: string) => void) {}

  static stdio(proc: ChildProcess): Dap {
    const d = new Dap((s) => proc.stdin?.writable && proc.stdin.write(s))
    proc.stdout!.on('data', (c: Buffer) => d.feed(c))
    proc.on('exit', () => d.close())
    return d
  }

  static socket(port: number, host = '127.0.0.1'): Promise<Dap> {
    return new Promise((resolve, reject) => {
      const sock = net.connect(port, host)
      const d = new Dap((s) => { if (!sock.destroyed) sock.write(s) })
      sock.on('connect', () => resolve(d))
      sock.on('data', (c: Buffer) => d.feed(c))
      sock.on('error', (e) => { if (!d.closed) reject(e); d.close() })
      sock.on('close', () => d.close())
      d.destroy = () => sock.destroy()
    })
  }
  destroy: () => void = () => {}

  private feed(c: Buffer): void {
    this.buf = Buffer.concat([this.buf, c])
    for (;;) {
      const h = this.buf.indexOf('\r\n\r\n')
      if (h < 0) return
      const m = this.buf.subarray(0, h).toString('ascii').match(/Content-Length:\s*(\d+)/i)
      if (!m) { this.buf = this.buf.subarray(h + 4); continue }
      const len = Number(m[1])
      if (this.buf.length < h + 4 + len) return
      const body = this.buf.subarray(h + 4, h + 4 + len).toString('utf8')
      this.buf = this.buf.subarray(h + 4 + len)
      let msg: Msg
      try { msg = JSON.parse(body) } catch { continue }
      this.dispatch(msg)
    }
  }

  private dispatch(msg: Msg): void {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq!)
      if (!p) return
      this.pending.delete(msg.request_seq!)
      if (msg.success) p.resolve(msg.body || {})
      else p.reject(new Error(msg.message || msg.body?.error?.format || `${msg.command} failed`))
    } else if (msg.type === 'event') this.onEvent(msg.event!, msg.body || {})
    else if (msg.type === 'request') {
      this.onRequest(msg.command!, msg.arguments || {})
        .then((body) => this.send({ type: 'response', request_seq: msg.seq, success: true, command: msg.command, body }))
        .catch((e) => this.send({ type: 'response', request_seq: msg.seq, success: false, command: msg.command, message: String(e.message || e) }))
    }
  }

  private send(m: Omit<Msg, 'seq'>): void {
    const json = JSON.stringify({ ...m, seq: this.seq++ })
    this.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`)
  }

  request<T = any>(command: string, args?: unknown, timeout = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error('debug adapter is gone'))
    const seq = this.seq
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(seq); reject(new Error(`${command} timed out`)) }, timeout)
      this.pending.set(seq, { resolve: (b) => { clearTimeout(t); resolve(b) }, reject: (e) => { clearTimeout(t); reject(e) } })
      this.send({ type: 'request', command, arguments: args })
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const p of this.pending.values()) p.reject(new Error('debug adapter closed'))
    this.pending.clear()
    this.onClose()
  }
}

// ---------------- breakpoints ----------------
export function listBreakpoints(projectId: string): Breakpoint[] { return getProject(projectId)?.breakpoints || [] }

export async function setFileBreakpoints(projectId: string, file: string, bps: Breakpoint[]): Promise<Breakpoint[]> {
  const p = getProject(projectId)
  if (!p) return []
  const others = (p.breakpoints || []).filter((b) => !samePath(b.path, file))
  const mine = bps.map((b) => ({ ...b, path: canon(file), id: b.id || crypto.randomUUID() }))
  await saveProjectBreakpoints(projectId, [...others, ...mine])
  for (const s of sessions.values()) if (s.project.id === projectId) await s.pushBreakpoints(file)
  broadcast('debug:breakpoints', { projectId, breakpoints: getProject(projectId)?.breakpoints || [] })
  return mine
}

// ---------------- sessions ----------------
interface Conn { dap: Dap; threads: Map<number, string>; stopped?: { threadId: number; reason: string; description?: string; frames: StackFrame[] } }

const sessions = new Map<string, Session>()
const snapshots = new Map<string, Snapshot[]>() // projectId -> newest first

class Session {
  id = crypto.randomUUID()
  conns: Conn[] = []
  adapter: ChildProcess | null = null
  run: ExternalRun
  state: DebugSessionState
  ending = false

  constructor(public project: Project, public cfg: RunConfig, public lang: 'python' | 'node' | 'java') {
    this.run = externalRun(project, `debug:${cfg.id}`, `Debug: ${cfg.name}`, cfg.command)
    this.state = { id: this.id, projectId: project.id, name: cfg.name, lang, status: 'starting', threads: [], runId: this.run.state.id }
  }

  emit(): void {
    const stoppedConn = this.conns.find((c) => c.stopped)
    this.state.stopped = stoppedConn?.stopped
    this.state.threads = this.conns.flatMap((c) => [...c.threads.entries()].map(([id, name]) => ({ id, name })))
    if (this.state.status !== 'ended') this.state.status = stoppedConn ? 'stopped' : this.state.status === 'starting' ? 'starting' : 'running'
    broadcast('debug:state', this.state)
  }

  log(text: string): void { this.run.push(text.endsWith('\n') ? text : text + '\n') }

  /** wire a connection: events, reverse requests, configuration handshake */
  async attach(dap: Dap, launchArgs: Record<string, unknown>, request: 'launch' | 'attach' = 'launch'): Promise<Conn> {
    const conn: Conn = { dap, threads: new Map() }
    this.conns.push(conn)
    let configured: () => void
    const initialized = new Promise<void>((r) => { configured = r })
    dap.onEvent = (event, body) => void this.onEvent(conn, event, body, configured)
    dap.onRequest = (cmd, args) => this.onReverseRequest(conn, cmd, args)
    dap.onClose = () => {
      this.conns = this.conns.filter((c) => c !== conn)
      if (!this.conns.length) this.end()
      else this.emit()
    }
    const caps = await dap.request('initialize', {
      clientID: 'openxpy', clientName: 'openxpy', adapterID: this.lang, pathFormat: 'path', linesStartAt1: true, columnsStartAt1: true,
      supportsVariableType: true, supportsVariablePaging: false, supportsRunInTerminalRequest: false, supportsStartDebuggingRequest: true,
      supportsProgressReporting: false, supportsInvalidatedEvent: true, locale: 'en'
    })
    void caps
    // debugpy answers `launch` only after configurationDone, so don't await it before the handshake
    const launched = dap.request(request, launchArgs, 120_000)
    launched.catch((e) => { this.log(`\x1b[31mCould not start the debugger: ${e.message}\x1b[0m`); this.state.error = e.message; this.emit() })
    await Promise.race([initialized, launched.then(() => initialized)])
    for (const file of new Set(listBreakpoints(this.project.id).map((b) => b.path))) await this.pushBreakpoints(file, conn)
    await dap.request('setExceptionBreakpoints', { filters: this.lang === 'node' ? ['uncaught'] : this.lang === 'java' ? ['uncaught'] : ['uncaught'] }).catch(() => {})
    await dap.request('configurationDone', {}).catch(() => {})
    await launched.catch(() => {})
    if (this.state.status === 'starting') { this.state.status = 'running'; this.emit() }
    return conn
  }

  async pushBreakpoints(file: string, only?: Conn): Promise<void> {
    const bps = listBreakpoints(this.project.id).filter((b) => samePath(b.path, file) && b.enabled)
    for (const c of only ? [only] : this.conns) {
      try {
        const res = await c.dap.request('setBreakpoints', {
          source: { path: file, name: path.basename(file) },
          breakpoints: bps.map((b) => ({ line: b.line, condition: b.condition || undefined, logMessage: b.logMessage || undefined })),
          lines: bps.map((b) => b.line), sourceModified: false
        })
        const verified = (res.breakpoints || []) as { verified: boolean; line?: number }[]
        bps.forEach((b, i) => { b.verified = verified[i]?.verified ?? true })
        broadcast('debug:breakpoints', { projectId: this.project.id, breakpoints: listBreakpoints(this.project.id) })
      } catch { /* adapter may reject while starting; retried on next change */ }
    }
  }

  private async onEvent(conn: Conn, event: string, body: any, configured: () => void): Promise<void> {
    if (event === 'initialized') configured()
    else if (event === 'output') {
      if (body.category === 'telemetry') return
      const text: string = body.output || ''
      if (/^(Debugger attached\.|Waiting for the debugger to disconnect\.\.\.)\s*$/.test(text.trim())) return
      this.run.push(body.category === 'stderr' ? `\x1b[31m${text}\x1b[0m` : body.category === 'important' ? `\x1b[33m${text}\x1b[0m` : text)
    } else if (event === 'thread') {
      if (body.reason === 'started') conn.threads.set(body.threadId, `Thread ${body.threadId}`)
      else conn.threads.delete(body.threadId)
      this.emit()
    } else if (event === 'stopped') await this.onStopped(conn, body)
    else if (event === 'continued') { conn.stopped = undefined; this.emit() }
    else if (event === 'terminated' || event === 'exited') {
      if (event === 'exited') this.log(`\x1b[2m— Program exited with code ${body.exitCode}\x1b[0m`)
      if (event === 'terminated') {
        // this target is done: let go of it (node waits for the debugger to detach before it can exit)
        await conn.dap.request('disconnect', { terminateDebuggee: false }, 3000).catch(() => {})
        conn.dap.destroy()
        conn.dap.close()
      }
    }
  }

  private async onStopped(conn: Conn, body: any): Promise<void> {
    const threadId: number = body.threadId ?? [...conn.threads.keys()][0] ?? 1
    let frames: StackFrame[] = []
    try {
      const st = await conn.dap.request('stackTrace', { threadId, startFrame: 0, levels: 60 })
      frames = (st.stackFrames || []).map((f: any) => ({ id: f.id, name: f.name, path: f.source?.path ? canon(f.source.path) : undefined, line: f.line, column: f.column, presentationHint: f.presentationHint }))
    } catch { /* thread gone */ }
    try {
      const th = await conn.dap.request('threads', {})
      for (const t of th.threads || []) conn.threads.set(t.id, t.name)
    } catch { /* */ }
    const top = frames.find((f) => f.path) || frames[0]
    const snap = body.reason === 'breakpoint' && top?.path
      ? listBreakpoints(this.project.id).find((b) => b.snapshot && b.enabled && samePath(b.path, top.path) && b.line === top.line)
      : undefined
    if (snap && top) {
      // snapshot point: record everything, then let the program run on
      const scopes = await this.captureScopes(conn, top.id)
      const s: Snapshot = { id: crypto.randomUUID(), sessionId: this.id, at: Date.now(), path: top.path!, line: top.line, frames: frames.slice(0, 30), scopes }
      const list = snapshots.get(this.project.id) || []
      list.unshift(s)
      snapshots.set(this.project.id, list.slice(0, 200))
      broadcast('debug:snapshot', { projectId: this.project.id, snapshot: s })
      this.log(`\x1b[35m📸 Snapshot at ${path.basename(top.path!)}:${top.line} (${scopes.reduce((n, sc) => n + (sc.variables?.length || 0), 0)} variables captured)\x1b[0m`)
      await conn.dap.request('continue', { threadId }).catch(() => {})
      return
    }
    conn.stopped = { threadId, reason: body.reason, description: body.description || body.text, frames }
    this.emit()
    if (top?.path) broadcast('ide:open', { path: top.path, line: top.line, focus: true })
  }

  private async captureScopes(conn: Conn, frameId: number): Promise<DebugScope[]> {
    const out: DebugScope[] = []
    try {
      const sc = await conn.dap.request('scopes', { frameId })
      for (const s of (sc.scopes || []).slice(0, 3)) {
        if (s.expensive) { out.push({ name: s.name, ref: 0, expensive: true }); continue }
        const vars = await this.variables(conn, s.variablesReference, 1)
        out.push({ name: s.name, ref: 0, variables: vars })
      }
    } catch { /* */ }
    return out
  }

  async variables(conn: Conn, ref: number, depth = 0): Promise<DebugVariable[]> {
    const r = await conn.dap.request('variables', { variablesReference: ref })
    const vars: DebugVariable[] = (r.variables || [])
      .filter((v: any) => !/^(special variables|function variables|__\w+__)$/.test(v.name))
      .slice(0, 200)
      .map((v: any) => ({ name: v.name, value: String(v.value ?? ''), type: v.type, ref: v.variablesReference || 0 }))
    if (depth > 0) for (const v of vars.slice(0, 30)) if (v.ref) { try { v.children = (await this.variables(conn, v.ref, depth - 1)).slice(0, 30) } catch { /* */ } }
    if (depth > 0) for (const v of vars) v.ref = 0 // snapshot values are frozen; references die when the program continues
    return vars
  }

  private async onReverseRequest(_conn: Conn, cmd: string, args: any): Promise<any> {
    if (cmd === 'startDebugging') {
      // js-debug: every real target (the node process, workers, children) gets its own connection to the same server
      void (async () => {
        try {
          const port = (this as any).jsPort as number
          const dap = await Dap.socket(port)
          await this.attach(dap, args.configuration, args.request === 'attach' ? 'attach' : 'launch')
        } catch (e) { this.log(`child session failed: ${(e as Error).message}`) }
      })()
      return {}
    }
    if (cmd === 'runInTerminal') throw new Error('runInTerminal is not supported; use internalConsole')
    return {}
  }

  stoppedConn(): Conn | undefined { return this.conns.find((c) => c.stopped) || this.conns[this.conns.length - 1] }

  async control(action: string): Promise<void> {
    const c = this.stoppedConn()
    if (action === 'stop') return this.stop()
    if (!c) return
    const threadId = c.stopped?.threadId ?? [...c.threads.keys()][0] ?? 1
    const cmd = ({ continue: 'continue', next: 'next', stepIn: 'stepIn', stepOut: 'stepOut', pause: 'pause' } as Record<string, string>)[action]
    if (!cmd) return
    if (cmd !== 'pause') { c.stopped = undefined; this.emit() }
    await c.dap.request(cmd, { threadId }).catch((e) => this.log(`${action} failed: ${e.message}`))
  }

  async stop(): Promise<void> {
    if (this.ending) return
    this.ending = true
    for (const c of [...this.conns]) {
      await c.dap.request('disconnect', { terminateDebuggee: true, restart: false }, 4000).catch(() => {})
      c.dap.destroy()
    }
    setTimeout(() => this.end(), 300)
  }

  end(): void {
    if (this.state.status === 'ended') return
    this.state.status = 'ended'
    this.state.stopped = undefined
    this.run.end(!this.state.error, this.state.error ? 1 : 0)
    if (this.adapter && this.adapter.exitCode === null) {
      if (IS_WIN && this.adapter.pid) spawn('taskkill', ['/pid', String(this.adapter.pid), '/T', '/F'], { windowsHide: true })
      else this.adapter.kill()
    }
    broadcast('debug:state', this.state)
    sessions.delete(this.id)
  }
}

// ---------------- launch configurations ----------------
function abs(root: string, cwd: string, p: string): string { return path.isAbsolute(p) ? p : path.join(root, cwd || '', p) }

/** Which debugger fits this run configuration (null = not debuggable yet). */
export function debugLangOf(project: Project, cfg: RunConfig): 'python' | 'node' | 'java' | null {
  if (cfg.command.startsWith('openxpy:') || cfg.group === 'Setup') return null
  // installers and package managers aren't something you debug
  if (/-m (pip|venv|ensurepip)\b|\b(pip|npm|pnpm|yarn) (install|i|ci|add)\b/.test(cfg.command)) return null
  const t = splitCommand(cfg.command)
  const exe = (t[0] || '').toLowerCase()
  if (/(^|[\\/])(python[\d.]*|py)(\.exe)?$/.test(exe) || /python(\.exe)?$/.test(exe)) return 'python'
  if (/^(npm|pnpm|yarn|bun|node|npx|tsx|ts-node)(\.cmd)?$/.test(exe)) return 'node'
  if (/exec:java/.test(cfg.command) || /spring-boot:run|bootRun|quarkus:dev/.test(cfg.command) || (/^(\.\/)?(mvnw?|gradlew?)(\.cmd|\.bat)?$/.test(exe) && /\brun\b/.test(cfg.command))) {
    return project.languages.includes('java') || project.languages.includes('kotlin') ? 'java' : null
  }
  return null
}

async function needTool(s: Session, tool: DebugTool): Promise<string> {
  const have = debugToolPath(tool)
  if (have) return have
  s.log(`\x1b[36mSetting up the ${DEBUG_TOOL_LABEL[tool]} (one-time download)…\x1b[0m`)
  let last = -10
  return installDebugTool(tool, (pct, msg) => { if (pct - last >= 20 || pct === 100) { last = pct; s.log(msg) } })
}

async function startPython(s: Session): Promise<void> {
  const root = s.project.path
  const debugpyDir = await needTool(s, 'debugpy')
  const tokens = splitCommand(s.cfg.command)
  let i = 1
  if (tokens[0] === 'py' && /^-\d/.test(tokens[1] || '')) i = 2
  const venv = venvDir(root)
  const pyExe = venv ? path.join(venv, IS_WIN ? 'Scripts/python.exe' : 'bin/python') : (tokens[0].includes('/') || tokens[0].includes('\\') ? abs(root, s.cfg.cwd, tokens[0]) : (await systemPython()))
  const rest = tokens.slice(i)
  const launch: Record<string, unknown> = {
    name: s.cfg.name, type: 'python', request: 'launch', cwd: path.join(root, s.cfg.cwd || ''), console: 'internalConsole',
    justMyCode: true, redirectOutput: true, subProcess: true, showReturnValue: true,
    env: { ...s.project.run?.env, ...s.cfg.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }, python: pyExe.split(' ')
  }
  if (rest[0] === '-m') {
    launch.module = rest[1]
    let args = rest.slice(2)
    // auto-reloaders spawn a second process; one clean process is what you want while debugging
    if (rest[1] === 'flask' && !args.includes('--no-reload')) args = [...args, '--no-reload']
    if (rest[1] === 'uvicorn') args = args.filter((a) => a !== '--reload')
    launch.args = args
  } else {
    launch.program = abs(root, s.cfg.cwd, rest[0])
    let args = rest.slice(1)
    if (/manage\.py$/.test(rest[0]) && args[0] === 'runserver' && !args.includes('--noreload')) args = [...args, '--noreload']
    launch.args = args
  }
  const [cmd, ...pre] = pyExe.split(' ')
  const env = { ...projectEnv(root), PYTHONPATH: debugpyDir + (process.env.PYTHONPATH ? path.delimiter + process.env.PYTHONPATH : '') }
  const proc = spawn(cmd, [...pre, '-m', 'debugpy.adapter'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  s.adapter = proc
  proc.stderr!.on('data', (d: Buffer) => { const t = d.toString(); if (/Error|Traceback/.test(t)) s.log(t) })
  await s.attach(Dap.stdio(proc), launch)
}

async function startNode(s: Session): Promise<void> {
  const root = s.project.path
  const server = await needTool(s, 'js-debug')
  const port = await new Promise<number>((r) => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => r(p)) }) })
  const proc = spawn(process.execPath, [server, String(port), '127.0.0.1'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  s.adapter = proc
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => resolve(), 8000)
    proc.stdout!.on('data', (d: Buffer) => { if (/listening/i.test(d.toString())) { clearTimeout(t); resolve() } })
    proc.on('exit', (code) => { clearTimeout(t); reject(new Error(`js-debug exited (${code})`)) })
  })
  ;(s as any).jsPort = port
  const tokens = splitCommand(s.cfg.command)
  const cwd = path.join(root, s.cfg.cwd || '')
  const launch: Record<string, unknown> = {
    name: s.cfg.name, type: 'pwa-node', request: 'launch', cwd, console: 'internalConsole', outputCapture: 'std',
    skipFiles: ['<node_internals>/**'], autoAttachChildProcesses: true, env: { ...s.project.run?.env, ...s.cfg.env }, sourceMaps: true
  }
  if (tokens[0] === 'node') { launch.program = abs(root, s.cfg.cwd, tokens[1]); launch.args = tokens.slice(2) }
  else { launch.runtimeExecutable = IS_WIN && !/\.cmd$/.test(tokens[0]) ? `${tokens[0]}.cmd` : tokens[0]; launch.runtimeArgs = tokens.slice(1) }
  await s.attach(await Dap.socket(port), launch)
}

async function startJava(s: Session): Promise<void> {
  const root = s.project.path
  if (!debugToolPath('java-debug')) await needTool(s, 'java-debug')
  // the debugger runs inside the Java language server, which needs a JDK (not just a JRE): install what's missing
  let last = -10
  const progress = (pct: number, msg: string) => { if (pct - last >= 20 || pct === 100) { last = pct; s.log(msg) } }
  if (!(await findJava())) { s.log('\x1b[36mDownloading a Java JDK for the debugger (one-time)…\x1b[0m'); await installJre(progress) }
  if (!jdtlsDir()) await installJdtls(progress)
  s.log('\x1b[36mPreparing the Java debugger (the project is compiled by the Java language server)…\x1b[0m')
  await ensureJavaDebugServer(root)
  let mainClass = s.cfg.command.match(/-Dexec\.mainClass=([\w.$]+)/)?.[1] || (s.cfg.hint && /^[\w.]+$/.test(s.cfg.hint) && s.cfg.hint.includes('.') ? s.cfg.hint : undefined)
  let projectName: string | undefined
  const mains = (await executeCommand(root, 'java', 'vscode.java.resolveMainClass', [root]).catch(() => [])) as { mainClass: string; projectName: string }[]
  if (mainClass) projectName = mains.find((m) => m.mainClass === mainClass)?.projectName
  else if (mains.length) {
    const pick = mains.find((m) => /Application$|App$|Main$/.test(m.mainClass)) || mains[0]
    mainClass = pick.mainClass; projectName = pick.projectName
  }
  if (!mainClass) throw new Error('No class with a main() method was found to debug')
  const [modulePaths, classPaths] = (await executeCommand(root, 'java', 'vscode.java.resolveClasspath', [mainClass, projectName ?? null])) as [string[], string[]]
  const port = Number(await executeCommand(root, 'java', 'vscode.java.startDebugSession', []))
  if (!port) throw new Error('The Java language server did not start a debug session')
  s.log(`\x1b[2m$ java ${mainClass}  (debug)\x1b[0m`)
  await s.attach(await Dap.socket(port), {
    name: s.cfg.name, type: 'java', request: 'launch', mainClass, projectName, modulePaths, classPaths,
    cwd: path.join(root, s.cfg.cwd || ''), console: 'internalConsole', args: '', vmArgs: '', env: { ...s.project.run?.env, ...s.cfg.env }, stopOnEntry: false
  })
}

export async function startDebug(project: Project, cfg: RunConfig): Promise<DebugSessionState> {
  const lang = debugLangOf(project, cfg)
  if (!lang) throw new Error(`"${cfg.name}" can't be debugged yet (supported: Python, Node.js, Java)`)
  for (const s of sessions.values()) if (s.cfg.id === cfg.id) await s.stop()
  const s = new Session(project, cfg, lang)
  sessions.set(s.id, s)
  s.emit()
  void (async () => {
    try {
      if (lang === 'python') await startPython(s)
      else if (lang === 'node') await startNode(s)
      else await startJava(s)
    } catch (e) {
      s.state.error = (e as Error).message
      s.log(`\x1b[31m${(e as Error).message}\x1b[0m`)
      s.end()
    }
  })()
  return s.state
}

// ---------------- API for IPC / MCP ----------------
const get = (id: string) => sessions.get(id)
export const listSessions = (projectId?: string) => [...sessions.values()].filter((s) => !projectId || s.project.id === projectId).map((s) => s.state)
export async function control(id: string, action: string): Promise<void> {
  const s = get(id)
  if (!s) return
  if (action === 'restart') { const { project, cfg } = s; await s.stop(); setTimeout(() => void startDebug(project, cfg), 600); return }
  await s.control(action)
}

function connFor(id: string) { const s = get(id); return s ? { s, c: s.stoppedConn() } : null }

export async function scopes(id: string, frameId: number): Promise<DebugScope[]> {
  const x = connFor(id)
  if (!x?.c) return []
  const r = await x.c.dap.request('scopes', { frameId })
  return (r.scopes || []).map((sc: any) => ({ name: sc.name, ref: sc.variablesReference, expensive: sc.expensive }))
}
export async function variables(id: string, ref: number): Promise<DebugVariable[]> {
  const x = connFor(id)
  if (!x?.c || !ref) return []
  return x.s.variables(x.c, ref, 0)
}
export async function evaluate(id: string, expression: string, frameId: number | undefined, context: 'repl' | 'watch' | 'hover'): Promise<{ result: string; ref: number; type?: string }> {
  const x = connFor(id)
  if (!x?.c) throw new Error('No debug session')
  const r = await x.c.dap.request('evaluate', { expression, frameId, context })
  return { result: String(r.result ?? ''), ref: r.variablesReference || 0, type: r.type }
}
export async function stackFor(id: string, threadId: number): Promise<StackFrame[]> {
  const x = connFor(id)
  if (!x?.c) return []
  const st = await x.c.dap.request('stackTrace', { threadId, startFrame: 0, levels: 60 })
  return (st.stackFrames || []).map((f: any) => ({ id: f.id, name: f.name, path: f.source?.path ? canon(f.source.path) : undefined, line: f.line, column: f.column }))
}
export const listSnapshots = (projectId: string) => snapshots.get(projectId) || []
export function clearSnapshots(projectId: string): void { snapshots.delete(projectId); broadcast('debug:snapshotsCleared', { projectId }) }
export function stopAllDebug(): void { for (const s of sessions.values()) void s.stop() }

/** Text summary for the AI (MCP get_debug_state). */
export async function describeForAi(projectId: string): Promise<string> {
  const s = [...sessions.values()].find((x) => x.project.id === projectId && x.state.status === 'stopped') || [...sessions.values()].find((x) => x.project.id === projectId)
  if (!s) return 'No debug session is running. Start one from the Run panel (bug icon) or the top bar.'
  const st = s.state
  if (!st.stopped) return `Debug session "${st.name}" is ${st.status}. It is not paused at a breakpoint.`
  const frames = st.stopped.frames.slice(0, 15).map((f, i) => `${i === 0 ? '→' : ' '} ${f.name}  ${f.path ? path.relative(s.project.path, f.path) : ''}:${f.line}`).join('\n')
  let locals = ''
  try {
    const top = st.stopped.frames[0]
    const sc = await scopes(st.id, top.id)
    for (const scope of sc.filter((x) => !x.expensive).slice(0, 2)) {
      const vars = await variables(st.id, scope.ref)
      locals += `\n${scope.name}:\n` + vars.slice(0, 40).map((v) => `  ${v.name}${v.type ? ` (${v.type})` : ''} = ${v.value.slice(0, 200)}`).join('\n')
    }
  } catch { /* */ }
  return `Paused in "${st.name}" (${st.stopped.reason}${st.stopped.description ? `: ${st.stopped.description}` : ''}).\nCall stack:\n${frames}\n${locals}`
}
export async function evaluateForAi(projectId: string, expression: string): Promise<string> {
  const s = [...sessions.values()].find((x) => x.project.id === projectId && x.state.status === 'stopped')
  if (!s?.state.stopped) return 'The program is not paused at a breakpoint, so expressions cannot be evaluated.'
  const r = await evaluate(s.id, expression, s.state.stopped.frames[0]?.id, 'repl')
  return `${expression} = ${r.result}${r.type ? `  (${r.type})` : ''}`
}
export function snapshotsForAi(projectId: string, limit = 10): string {
  const list = listSnapshots(projectId).slice(0, limit)
  if (!list.length) return 'No snapshots captured yet. Add a snapshot point (right-click the editor gutter) and run in debug mode.'
  return list.map((s) => `📸 ${new Date(s.at).toLocaleTimeString()} at ${s.path}:${s.line}\n` + s.scopes.map((sc) => `  ${sc.name}: ` + (sc.variables || []).slice(0, 25).map((v) => `${v.name}=${v.value.slice(0, 120)}`).join(', ')).join('\n')).join('\n\n')
}
