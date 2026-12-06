// Run configurations (auto-detected + user-saved), the processes they start, and tailed log files.
// Everything a run prints is kept in a ring buffer here, so the UI (and the AI via MCP) can read it any time.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, statSync, watchFile, unwatchFile, openSync, readSync, closeSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type { Project, RunConfig, RunState } from '@shared/types'
import { IGNORED_DIRS } from './detect'
import { commandExists } from './env'
import { toolHome, toolEnv, installBuildTool, TOOL_LABEL, TOOL_SIZE, type BuildTool } from './toolchain'

const IS_WIN = process.platform === 'win32'
const MAX_LINES = 20_000

type Broadcast = (channel: string, payload: unknown) => void
let broadcast: Broadcast = () => {}
export function initRunner(b: Broadcast): void { broadcast = b }

// ---------------- helpers ----------------
const readText = (p: string) => { try { return readFileSync(p, 'utf8') } catch { return '' } }
const has = (root: string, ...p: string[]) => existsSync(path.join(root, ...p))

/** Stable id for a detected config, so its run history survives a re-scan. */
const detectedId = (projectId: string, key: string) => 'd-' + crypto.createHash('sha1').update(projectId + '|' + key).digest('hex').slice(0, 12)

export function venvDir(root: string): string | null {
  for (const d of ['.venv', 'venv', 'env']) {
    const bin = IS_WIN ? path.join(root, d, 'Scripts', 'python.exe') : path.join(root, d, 'bin', 'python')
    if (existsSync(bin)) return path.join(root, d)
  }
  return null
}

let pythonCmd: string | null = null
/** A system python that actually works (on Windows `python` may be the Microsoft Store stub). */
export async function systemPython(): Promise<string> {
  if (pythonCmd) return pythonCmd
  const tries: [string, string[]][] = IS_WIN ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]]
  for (const [cmd, pre] of tries) {
    const ok = await new Promise<boolean>((res) => execFile(cmd, [...pre, '--version'], { windowsHide: true, timeout: 8000 }, (e) => res(!e)))
    if (ok) return (pythonCmd = [cmd, ...pre].join(' '))
  }
  return (pythonCmd = IS_WIN ? 'py -3' : 'python3')
}

async function findFiles(root: string, pred: (rel: string) => boolean, limit = 4000): Promise<string[]> {
  const out: string[] = []
  let seen = 0
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 5 || seen > limit) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (seen++ > limit) return
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(p, depth + 1) }
      else { const rel = path.relative(root, p).split(path.sep).join('/'); if (pred(rel)) out.push(rel) }
    }
  }
  await walk(root, 0)
  return out
}

/** Fully-qualified names of classes with a main method under src/main/{java,kotlin}. */
async function findMainClasses(root: string): Promise<string[]> {
  const files = await findFiles(root, (r) => /(^|\/)src\/main\/(java|kotlin)\/.+\.(java|kt)$/.test(r), 3000)
  const out: string[] = []
  for (const rel of files) {
    const src = readText(path.join(root, rel))
    const pkg = src.match(/^\s*package\s+([\w.]+)/m)?.[1]
    const base = path.basename(rel).replace(/\.(java|kt)$/, '')
    if (rel.endsWith('.java') && /public\s+static\s+void\s+main\s*\(/.test(src)) out.push(pkg ? `${pkg}.${base}` : base)
    else if (rel.endsWith('.kt') && /^fun\s+main\s*\(/m.test(src)) out.push(`${pkg ? pkg + '.' : ''}${base}Kt`)
  }
  // likely entry points first
  return out.sort((a, b) => Number(/(App|Application|Main)(Kt)?$/.test(b)) - Number(/(App|Application|Main)(Kt)?$/.test(a)))
}

// ---------------- detection ----------------
export async function detectConfigs(project: Project): Promise<RunConfig[]> {
  const root = project.path
  const out: RunConfig[] = []
  const add = (key: string, c: Omit<RunConfig, 'id' | 'detected'>) => out.push({ id: detectedId(project.id, key), detected: true, ...c })

  // ---- Node ----
  const pkgDirs = ['']
  for (const sub of ['frontend', 'web', 'client', 'ui', 'app', 'server', 'backend', 'api']) if (has(root, sub, 'package.json')) pkgDirs.push(sub)
  for (const dir of pkgDirs) {
    const pkgPath = path.join(root, dir, 'package.json')
    if (!existsSync(pkgPath)) continue
    let pkg: { scripts?: Record<string, string> } = {}
    try { pkg = JSON.parse(readText(pkgPath)) } catch { continue }
    const d = path.join(root, dir)
    const pm = existsSync(path.join(d, 'pnpm-lock.yaml')) || has(root, 'pnpm-lock.yaml') ? 'pnpm'
      : existsSync(path.join(d, 'yarn.lock')) || has(root, 'yarn.lock') ? 'yarn'
      : existsSync(path.join(d, 'bun.lockb')) ? 'bun' : 'npm'
    const label = dir ? `${dir}: ` : ''
    if (!existsSync(path.join(d, 'node_modules'))) {
      add(`npm-install:${dir}`, { name: `${label}Install dependencies`, group: 'Setup', kind: 'task', command: `${pm} install`, cwd: dir, hint: 'node_modules is missing — run this first' })
    }
    const scripts = pkg.scripts || {}
    for (const [name, script] of Object.entries(scripts)) {
      if (/^(pre|post)/.test(name) && scripts[name.replace(/^(pre|post)/, '')]) continue
      const isService = /^(dev|start|serve|watch|preview)(:|$)/.test(name) || /\b(vite|next dev|nodemon|webpack serve|ng serve|electron|--watch)\b/.test(script)
      const group = /^test/.test(name) ? 'Test' : /^(build|compile|bundle|dist|package)/.test(name) ? 'Build' : isService ? 'Run' : 'Scripts'
      const cmd = pm === 'npm' ? (name === 'start' || name === 'test' ? `npm ${name}` : `npm run ${name}`) : `${pm} ${name}`
      add(`npm:${dir}:${name}`, { name: `${label}${name}`, group, kind: isService ? 'service' : 'task', command: cmd, cwd: dir, hint: script.slice(0, 120), primary: isService && /^(dev|start)$/.test(name) })
    }
  }

  // ---- Maven ----
  if (has(root, 'pom.xml')) {
    const pom = readText(path.join(root, 'pom.xml'))
    const mvn = has(root, IS_WIN ? 'mvnw.cmd' : 'mvnw') ? (IS_WIN ? 'mvnw.cmd' : './mvnw') : 'mvn'
    if (/spring-boot/.test(pom)) add('mvn:boot', { name: 'Run Spring Boot app', group: 'Run', kind: 'service', command: `${mvn} spring-boot:run`, cwd: '', hint: 'mvn spring-boot:run', primary: true })
    else if (/quarkus/.test(pom)) add('mvn:quarkus', { name: 'Run Quarkus (dev mode)', group: 'Run', kind: 'service', command: `${mvn} quarkus:dev`, cwd: '', hint: 'mvn quarkus:dev', primary: true })
    else {
      // plain Java/Kotlin apps: every class with a main() becomes a runnable entry (via exec-maven-plugin, no pom change needed)
      const mains = await findMainClasses(root)
      mains.slice(0, 6).forEach((cls, i) => add(`mvn:main:${cls}`, {
        name: `Run ${cls.split('.').pop()}`, group: 'Run', kind: 'service', cwd: '', primary: i === 0, hint: cls,
        command: `${mvn} -q compile exec:java -Dexec.mainClass=${cls}`
      }))
    }
    for (const [goal, hint, group] of [
      ['compile', 'Compile the sources', 'Maven'], ['test', 'Run the unit tests', 'Test'], ['package -DskipTests', 'Build the jar/war (skip tests)', 'Build'],
      ['verify', 'Full build with tests and checks', 'Maven'], ['install -DskipTests', 'Install into the local Maven repo', 'Maven'], ['clean', 'Delete target/', 'Maven'],
      ['dependency:tree', 'Show the dependency tree', 'Maven']
    ] as const) add(`mvn:${goal}`, { name: `mvn ${goal.split(' ')[0]}`, group, kind: 'task', command: `${mvn} ${goal}`, cwd: '', hint })
  }

  // ---- Gradle ----
  const gradleFile = ['build.gradle.kts', 'build.gradle'].find((f) => has(root, f))
  if (gradleFile) {
    const build = readText(path.join(root, gradleFile)) + readText(path.join(root, 'app', gradleFile))
    const gw = has(root, 'gradlew') || has(root, 'gradlew.bat') ? (IS_WIN ? 'gradlew.bat' : './gradlew') : 'gradle'
    if (/org\.springframework\.boot/.test(build)) add('gradle:bootRun', { name: 'Run Spring Boot app', group: 'Run', kind: 'service', command: `${gw} bootRun`, cwd: '', hint: 'gradle bootRun', primary: true })
    else if (/\bapplication\b/.test(build)) add('gradle:run', { name: 'Run application', group: 'Run', kind: 'service', command: `${gw} run`, cwd: '', hint: 'gradle run', primary: true })
    if (/com\.android\.application/.test(build)) add('gradle:assembleDebug', { name: 'Build debug APK', group: 'Build', kind: 'task', command: `${gw} assembleDebug`, cwd: '' })
    for (const [task, hint, group] of [
      ['build', 'Compile, test and assemble', 'Build'], ['test', 'Run the tests', 'Test'], ['assemble', 'Build without tests', 'Gradle'],
      ['clean', 'Delete build/', 'Gradle'], ['dependencies', 'Show the dependency tree', 'Gradle'], ['tasks', 'List all Gradle tasks', 'Gradle']
    ] as const) add(`gradle:${task}`, { name: `gradle ${task}`, group, kind: 'task', command: `${gw} ${task}`, cwd: '', hint })
  }

  // ---- Python ----
  const isPython = project.languages.includes('python')
  if (isPython) {
    const venv = venvDir(root)
    const py = venv ? (IS_WIN ? path.join(path.basename(venv), 'Scripts', 'python.exe') : path.join(path.basename(venv), 'bin', 'python')) : await systemPython()
    const reqs = ['requirements.txt', 'requirements-dev.txt'].filter((f) => has(root, f))
    const pyproject = has(root, 'pyproject.toml') ? readText(path.join(root, 'pyproject.toml')) : ''
    if (!venv && (reqs.length || pyproject)) {
      const sys = await systemPython()
      const vpy = IS_WIN ? '.venv\\Scripts\\python.exe' : '.venv/bin/python'
      const install = has(root, 'poetry.lock') ? 'poetry install' : has(root, 'uv.lock') ? 'uv sync'
        : `${sys} -m venv .venv && ${vpy} -m pip install --upgrade pip` + reqs.map((r) => ` && ${vpy} -m pip install -r ${r}`).join('') + (pyproject && !reqs.length ? ` && ${vpy} -m pip install -e .` : '')
      add('py:setup', { name: 'Create virtualenv & install dependencies', group: 'Setup', kind: 'task', command: install, cwd: '', hint: 'One-time setup: creates .venv and installs packages' })
    } else if (venv && reqs.length) {
      add('py:reinstall', { name: 'pip install (update dependencies)', group: 'Scripts', kind: 'task', command: reqs.map((r) => `${py} -m pip install -r ${r}`).join(' && '), cwd: '' })
    }
    const pyFiles = await findFiles(root, (r) => r.endsWith('.py'), 3000)
    if (has(root, 'manage.py')) add('py:django', { name: 'Run Django server', group: 'Run', kind: 'service', command: `${py} manage.py runserver`, cwd: '', primary: true, hint: 'manage.py runserver' })
    let foundWeb = has(root, 'manage.py')
    for (const rel of pyFiles.slice(0, 400)) {
      if (foundWeb) break
      const src = readText(path.join(root, rel))
      const mod = rel.replace(/\.py$/, '').replace(/\//g, '.').replace(/\.__init__$/, '')
      const fast = src.match(/^(\w+)\s*=\s*FastAPI\(/m)
      if (fast) { add('py:fastapi', { name: 'Run FastAPI server', group: 'Run', kind: 'service', command: `${py} -m uvicorn ${mod}:${fast[1]} --reload`, cwd: '', primary: true, hint: `uvicorn ${mod}:${fast[1]}` }); foundWeb = true; continue }
      const flask = src.match(/^(\w+)\s*=\s*Flask\(/m)
      if (flask) { add('py:flask', { name: 'Run Flask server', group: 'Run', kind: 'service', command: `${py} -m flask --app ${mod}:${flask[1]} run --debug`, cwd: '', primary: true, hint: `flask --app ${mod}` }); foundWeb = true }
    }
    for (const rel of pyFiles.filter((r) => /(^|\/)(main|app|run|server|cli|__main__)\.py$/.test(r)).slice(0, 4)) {
      if (/__name__\s*==\s*['"]__main__['"]/.test(readText(path.join(root, rel)))) {
        add(`py:main:${rel}`, { name: `Run ${rel}`, group: 'Run', kind: 'service', command: `${py} ${rel}`, cwd: '', primary: !foundWeb && !out.some((c) => c.primary) })
      }
    }
    if (pyFiles.some((r) => /(^|\/)(tests?\/|test_[^/]*\.py$|[^/]*_test\.py$)/.test(r)) || /pytest/.test(pyproject + reqs.map((r) => readText(path.join(root, r))).join('')))
      add('py:pytest', { name: 'Run tests (pytest)', group: 'Test', kind: 'task', command: `${py} -m pytest -q`, cwd: '' })
  }

  // ---- missing build tools → one-click download (no admin rights, nothing global) ----
  const needTool = async (tool: BuildTool, cmd: string) => !toolHome(tool) && !(await commandExists(cmd))
  const jvm = has(root, 'pom.xml') || !!gradleFile
  if (has(root, 'pom.xml') && !has(root, IS_WIN ? 'mvnw.cmd' : 'mvnw') && (await needTool('maven', 'mvn')))
    add('tool:maven', { name: `Download ${TOOL_LABEL.maven}`, group: 'Setup', kind: 'task', command: 'openxpy:install:maven', cwd: '', hint: `Maven is not installed — one-time download (${TOOL_SIZE.maven})` })
  if (gradleFile && !has(root, 'gradlew') && !has(root, 'gradlew.bat') && (await needTool('gradle', 'gradle')))
    add('tool:gradle', { name: `Download ${TOOL_LABEL.gradle}`, group: 'Setup', kind: 'task', command: 'openxpy:install:gradle', cwd: '', hint: `Gradle is not installed — one-time download (${TOOL_SIZE.gradle})` })
  if (jvm && !process.env.JAVA_HOME && (await needTool('jdk', 'javac')))
    add('tool:jdk', { name: `Download ${TOOL_LABEL.jdk}`, group: 'Setup', kind: 'task', command: 'openxpy:install:jdk', cwd: '', hint: `No Java compiler found — one-time download (${TOOL_SIZE.jdk})` })

  // ---- Go / Rust ----
  if (has(root, 'go.mod')) {
    add('go:run', { name: 'go run .', group: 'Run', kind: 'service', command: 'go run .', cwd: '', primary: !out.some((c) => c.primary) })
    add('go:test', { name: 'go test ./...', group: 'Test', kind: 'task', command: 'go test ./...', cwd: '' })
    add('go:build', { name: 'go build ./...', group: 'Build', kind: 'task', command: 'go build ./...', cwd: '' })
  }
  if (has(root, 'Cargo.toml')) {
    add('cargo:run', { name: 'cargo run', group: 'Run', kind: 'service', command: 'cargo run', cwd: '', primary: !out.some((c) => c.primary) })
    add('cargo:test', { name: 'cargo test', group: 'Test', kind: 'task', command: 'cargo test', cwd: '' })
    add('cargo:build', { name: 'cargo build', group: 'Build', kind: 'task', command: 'cargo build', cwd: '' })
  }

  // ---- Docker ----
  const compose = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yaml', 'compose.yml'].find((f) => has(root, f))
  if (compose) {
    add('docker:up', { name: 'docker compose up', group: 'Docker', kind: 'service', command: `docker compose -f ${compose} up`, cwd: '', hint: 'Start all services' })
    add('docker:down', { name: 'docker compose down', group: 'Docker', kind: 'task', command: `docker compose -f ${compose} down`, cwd: '', hint: 'Stop and remove the containers' })
  }

  // only one primary: prefer Run group
  let primarySeen = false
  for (const c of out) { if (c.primary && !primarySeen) primarySeen = true; else c.primary = false }
  return out
}

/** Detected + saved configs; saved ones override detected ones with the same name. */
export async function listConfigs(project: Project): Promise<RunConfig[]> {
  const saved = project.run?.configs || []
  const fromPlugins = (await import('./plugins')).pluginRunConfigs(project)
  const detected = [...(await detectConfigs(project)), ...fromPlugins].filter((d) => !saved.some((s) => s.name === d.name))
  return [...saved, ...detected]
}

// ---------------- processes ----------------
interface Run {
  state: RunState
  lines: string[]
  child?: ChildProcess
  partial: string
  pendingOut: string[]
  flush?: ReturnType<typeof setTimeout>
  logOffset?: number
  logPath?: string
}
const runs = new Map<string, Run>()

const URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w.-]+\.local)(?::\d{2,5})?(?:\/[^\s'"<>\x1b]*)?/g

function pushText(run: Run, text: string): void {
  const all = run.partial + text.replace(/\r\n/g, '\n')
  const parts = all.split('\n')
  run.partial = parts.pop() || ''
  // handle carriage-return progress lines: keep the text after the last \r
  const lines = parts.map((l) => (l.includes('\r') ? l.slice(l.lastIndexOf('\r') + 1) : l))
  if (!lines.length) return
  for (const l of lines) {
    // eslint-disable-next-line no-control-regex
    const plain = l.replace(/\x1b\[[0-9;]*m/g, '')
    const m = plain.match(URL_RE)
    if (m) for (const u of m) { const url = u.replace('0.0.0.0', 'localhost').replace(/[.,;)]+$/, ''); if (!run.state.urls.includes(url)) { run.state.urls.push(url); emitState(run) } }
  }
  run.lines.push(...lines)
  if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES)
  run.state.lineCount += lines.length
  run.pendingOut.push(...lines)
  if (!run.flush) run.flush = setTimeout(() => {
    run.flush = undefined
    const batch = run.pendingOut.splice(0)
    broadcast('run:output', { id: run.state.id, lines: batch })
  }, 60)
}

function emitState(run: Run): void { broadcast('run:state', run.state) }

function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return
  if (IS_WIN) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else { try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') } }
}

/** Environment for anything that works on the project (runs AND the AI agent): venv + openxpy-installed tools on PATH. */
export function projectEnv(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', ...extra }
  const tools = toolEnv()
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'
  if (tools.path.length) env[pathKey] = tools.path.join(path.delimiter) + path.delimiter + (env[pathKey] || '')
  if (tools.javaHome && !env.JAVA_HOME) env.JAVA_HOME = tools.javaHome
  const venv = venvDir(root)
  if (venv) {
    const bin = path.join(venv, IS_WIN ? 'Scripts' : 'bin')
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'
    env[key] = bin + path.delimiter + (env[key] || '')
    env.VIRTUAL_ENV = venv
  }
  return env
}

function runEnv(project: Project, cfg: RunConfig): NodeJS.ProcessEnv {
  return projectEnv(project.path, { FORCE_COLOR: '1', ...project.run?.env, ...cfg.env })
}

export function startRun(project: Project, cfg: RunConfig): RunState {
  const prev = runs.get(cfg.id)
  if (prev?.child && prev.child.exitCode === null) killTree(prev.child)
  const cwd = path.join(project.path, cfg.cwd || '')
  const state: RunState = { id: cfg.id, projectId: project.id, name: cfg.name, kind: cfg.kind, command: cfg.command, status: 'running', startedAt: Date.now(), urls: [], lineCount: 0 }
  const run: Run = { state, lines: [], partial: '', pendingOut: [] }
  runs.set(cfg.id, run)
  broadcast('run:reset', { id: cfg.id })
  pushText(run, `\x1b[2m$ ${cfg.command}\x1b[0m\x1b[2m   (in ${cwd})\x1b[0m\n`)
  if (!existsSync(cwd)) {
    pushText(run, `Folder not found: ${cwd}\n`)
    state.status = 'failed'; state.endedAt = Date.now(); emitState(run)
    return state
  }
  const internal = cfg.command.match(/^openxpy:install:(gradle|maven|jdk)$/)
  if (internal) {
    const tool = internal[1] as BuildTool
    let last = ''
    installBuildTool(tool, (pct, msg) => { const line = msg.replace(/ d+%$/, ''); if (line !== last || pct % 10 === 0) { last = line; pushText(run, `${msg}
`) } })
      .then((home) => { pushText(run, `\x1b[32m✓ ${TOOL_LABEL[tool]} is ready (${home}). openxpy will use it automatically.\x1b[0m
`); state.status = 'exited'; state.exitCode = 0 })
      .catch((e) => { pushText(run, `\x1b[31m${(e as Error).message}\x1b[0m
Check your internet connection and click Run again.
`); state.status = 'failed'; state.exitCode = 1 })
      .finally(() => { state.endedAt = Date.now(); emitState(run) })
    emitState(run)
    return state
  }
  const child = spawn(cfg.command, { cwd, env: runEnv(project, cfg), shell: true, detached: !IS_WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  run.child = child
  child.stdout?.on('data', (d: Buffer) => pushText(run, d.toString('utf8')))
  child.stderr?.on('data', (d: Buffer) => pushText(run, d.toString('utf8')))
  child.on('error', (e) => pushText(run, `\n${e.message}\n`))
  child.on('close', (code) => {
    if (run.partial) pushText(run, '\n')
    if (state.status === 'running') state.status = code === 0 ? 'exited' : 'failed'
    state.exitCode = code
    state.endedAt = Date.now()
    const secs = ((state.endedAt - state.startedAt) / 1000).toFixed(1)
    const msg = state.status === 'stopped' ? 'Stopped' : code === 0 ? `Finished in ${secs}s` : `Exited with code ${code} after ${secs}s`
    pushText(run, `\x1b[2m— ${msg}\x1b[0m\n`)
    emitState(run)
  })
  emitState(run)
  return state
}

export function stopRun(id: string): void {
  const run = runs.get(id)
  if (!run?.child || run.child.exitCode !== null) return
  run.state.status = 'stopped'
  killTree(run.child)
}

export function stopProjectRuns(projectId: string): void {
  for (const r of runs.values()) if (r.state.projectId === projectId) stopRun(r.state.id)
}
export function stopAllRuns(): void { for (const r of runs.values()) { if (r.child) stopRun(r.state.id); if (r.logPath) unwatchFile(r.logPath) } }

export const listRuns = (projectId: string): RunState[] => [...runs.values()].filter((r) => r.state.projectId === projectId).map((r) => r.state)
export function runOutput(id: string, last = 2000): string[] {
  const r = runs.get(id)
  return r ? r.lines.slice(-last) : []
}
export function clearRun(id: string): void {
  const r = runs.get(id)
  if (r) { r.lines = []; r.state.lineCount = 0; broadcast('run:reset', { id }) }
}

// ---------------- log files ----------------
export function resolveLogPath(project: Project, p: string): string { return path.isAbsolute(p) ? p : path.join(project.path, p) }

export function tailLog(project: Project, file: string): RunState {
  const abs = resolveLogPath(project, file)
  const id = `log:${abs}`
  const existing = runs.get(id)
  if (existing) return existing.state
  const state: RunState = { id, projectId: project.id, name: path.basename(abs), kind: 'log', command: abs, status: 'running', startedAt: Date.now(), urls: [], lineCount: 0 }
  const run: Run = { state, lines: [], partial: '', pendingOut: [], logPath: abs, logOffset: 0 }
  runs.set(id, run)
  const readMore = () => {
    let size = 0
    try { size = statSync(abs).size } catch { return }
    if (size < (run.logOffset || 0)) { run.logOffset = 0; pushText(run, '\x1b[2m— log file was truncated / rotated —\x1b[0m\n') }
    if (size === run.logOffset) return
    // first read: only the last 256 KB
    const start = run.logOffset || Math.max(0, size - 256 * 1024)
    const len = Math.min(size - start, 4 * 1024 * 1024)
    const buf = Buffer.alloc(len)
    const fd = openSync(abs, 'r')
    try { readSync(fd, buf, 0, len, start) } finally { closeSync(fd) }
    run.logOffset = start + len
    pushText(run, buf.toString('utf8'))
  }
  if (!existsSync(abs)) pushText(run, `\x1b[2mWaiting for ${abs} to be created…\x1b[0m\n`)
  readMore()
  watchFile(abs, { interval: 800 }, readMore)
  emitState(run)
  return state
}

export function untailLog(project: Project, file: string): void {
  const abs = resolveLogPath(project, file)
  const id = `log:${abs}`
  unwatchFile(abs)
  runs.delete(id)
  broadcast('run:removed', { id })
}

// ---------------- runs driven by something else (debug sessions) ----------------
export interface ExternalRun { push: (text: string) => void; end: (ok: boolean, code?: number | null) => void; state: RunState }

/** A Run-panel entry whose output is fed by the caller (e.g. a debugger), so logs look the same as a normal run. */
export function externalRun(project: Project, id: string, name: string, command: string, kind: 'service' | 'task' = 'service'): ExternalRun {
  const state: RunState = { id, projectId: project.id, name, kind, command, status: 'running', startedAt: Date.now(), urls: [], lineCount: 0 }
  const run: Run = { state, lines: [], partial: '', pendingOut: [] }
  runs.set(id, run)
  broadcast('run:reset', { id })
  emitState(run)
  return {
    state,
    push: (text) => pushText(run, text),
    end: (ok, code) => {
      if (run.partial) pushText(run, '\n')
      if (state.status === 'running') state.status = ok ? 'exited' : 'failed'
      state.exitCode = code ?? (ok ? 0 : 1)
      state.endedAt = Date.now()
      emitState(run)
    }
  }
}

/** Parse a run command into interpreter + args (used to turn a run configuration into a debug launch). */
export function splitCommand(cmd: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
