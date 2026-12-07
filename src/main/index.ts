import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import path from 'node:path'
import os from 'node:os'
import type { ContextItem, IdeContext, LspLang, OpenRequest, Project, ProjectRunSettings, RunConfig, Settings } from '@shared/types'
import { saveChat, updateProjectRun, projectRun, getProject, initStore, getProjects, getSettings, saveSettings, addProject, removeProject, setProjectClosed, refreshProject, updateProject, listChats, newChat, deleteChat, listReviews } from './store'
import { listDir, readFile, writeFile, createEntry, renameEntry, trashEntry, listAllFiles, searchText } from './files'
import { createTerminal, writeTerminal, resizeTerminal, killTerminal, killAllTerminals } from './terminal'
import { startIdeBridge } from './ideBridge'
import { initChat, getChat, cacheChat, forgetChat, sendMessage, stopMessage, startReview, cancelReview, isRunning, isReviewActive } from './chat'
import { gitInfo, cloneRepo } from './git'
import { loadLoginShellPath, commandExists } from './env'
import { ROLES } from './roles'
import { initRunner, listConfigs, startRun, stopRun, listRuns, runOutput, clearRun, tailLog, untailLog, stopAllRuns, resolveLogPath } from './runner'
import * as lsp from './lsp'
import * as dbg from './debug'
import * as gitx from './git'
import * as hosting from './hosting'
import { quickAsk } from './chat'
import * as db from './db'
import * as apiscan from './apiscan'
import { loadApi, saveApi, type ApiState } from './apistore'
import * as graph from './graph'
import * as plugins from './plugins'
import { pluginRoles } from './plugins'
import { iconPath, initUpdates, checkForUpdates, installUpdate, claimSingleInstance, foldersFromArgv } from './appshell'
import type { DbConnection } from '@shared/types'
import type { Breakpoint, HostKind } from '@shared/types'
import type { SendExtras } from './chat'
import * as attachments from './attachments'

/** The project containing a directory (MCP calls pass the agent's cwd). */
function projectAt(cwd: string): Project {
  const norm = (p: string) => path.resolve(p).toLowerCase().replace(/[\\/]+$/, '')
  const c = norm(cwd)
  const p = getProjects().filter((x) => c === norm(x.path) || c.startsWith(norm(x.path) + path.sep)).sort((a, b) => b.path.length - a.path.length)[0]
  if (!p) throw new Error('No openxpy project contains ' + cwd)
  return p
}

async function findConfig(p: Project, name: string): Promise<RunConfig> {
  const all = await listConfigs(p)
  const n = name.trim().toLowerCase()
  const c = all.find((x) => x.name.toLowerCase() === n) || all.find((x) => x.name.toLowerCase().includes(n)) || all.find((x) => x.command.toLowerCase().includes(n))
  if (!c) throw new Error(`No run configuration named "${name}". Available: ${all.map((x) => x.name).join(', ')}`)
  return c
}

function findDb(p: Project, name: string): DbConnection {
  const list = db.listConnections(p.id)
  const n = (name || '').trim().toLowerCase()
  const c = (n ? list.find((x) => x.name.toLowerCase() === n) || list.find((x) => x.name.toLowerCase().includes(n) || x.database.toLowerCase() === n) : list[0])
  if (!c) throw new Error(list.length ? `No connection named "${name}". Available: ${list.map((x) => x.name).join(', ')}` : 'No database connections in this project yet.')
  return c
}

function runByName(p: Project, name: string): string | null {
  const n = name.trim().toLowerCase()
  const r = listRuns(p.id).find((x) => x.name.toLowerCase() === n) || listRuns(p.id).find((x) => x.name.toLowerCase().includes(n))
  return r?.id ?? null
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '')

// OPENXPY_DATA_DIR: isolated profile (tests, portable installs)
if (process.env.OPENXPY_DATA_DIR) app.setPath('userData', process.env.OPENXPY_DATA_DIR)

let win: BrowserWindow | null = null
let ideContext: IdeContext = { openFiles: [] }

function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload)
}

/** A window shows one project; `projectId` picks it for a new window (otherwise the last used one). */
function createWindow(projectId?: string): BrowserWindow {
  const settings = getSettings()
  const prev = BrowserWindow.getFocusedWindow()
  const w = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'openxpy',
    backgroundColor: settings.theme === 'light' ? '#ffffff' : '#1e1f22',
    icon: iconPath(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win = w
  // cascade new windows a little so they don't sit exactly on top of each other
  if (prev) { const [x, y] = prev.getPosition(); w.setPosition(x + 28, y + 28) }
  w.once('ready-to-show', () => w.show())
  w.on('focus', () => { win = w })
  w.on('closed', () => { if (win === w) win = BrowserWindow.getAllWindows()[0] || null })
  // external links open in the system browser, never inside the app
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' } })
  w.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('http://localhost') && !url.startsWith('file:')) { e.preventDefault(); void shell.openExternal(url) } })
  const query = projectId ? { project: projectId } : undefined
  if (process.env.ELECTRON_RENDERER_URL) void w.loadURL(process.env.ELECTRON_RENDERER_URL + (projectId ? `?project=${encodeURIComponent(projectId)}` : ''))
  else void w.loadFile(path.join(__dirname, '../renderer/index.html'), query ? { query } : undefined)
  return w
}

function registerIpc(): void {
  const h = ipcMain.handle.bind(ipcMain)
  // app / settings / projects
  h('app:state', () => ({ projects: getProjects(), settings: getSettings(), platform: process.platform, homeDir: os.homedir() }))
  h('app:version', () => ({ version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, packaged: app.isPackaged, platform: process.platform, arch: process.arch }))
  h('app:checkUpdates', () => checkForUpdates())
  h('app:installUpdate', () => installUpdate())
  h('app:roles', (_e, projectId?: string) => [
    ...Object.values(ROLES).map(({ id, name, tagline }) => ({ id, name, tagline, reviewer: ['product', 'qa', 'release'].includes(id), builtin: true })),
    ...pluginRoles(projectId).map((r) => ({ id: r.id, name: r.name, tagline: r.tagline || '', reviewer: !!r.reviewer, color: r.color, icon: r.icon, plugin: r.plugin, builtin: false }))
  ])
  // plugins
  h('plugins:list', () => plugins.listPlugins())
  h('plugins:setEnabled', async (_e, id: string, enabled: boolean) => {
    const s = getSettings()
    const off = new Set(s.disabledPlugins || [])
    if (enabled) off.delete(id); else off.add(id)
    await saveSettings({ ...s, disabledPlugins: [...off] })
  })
  h('plugins:install', (_e, url: string) => plugins.installFromGit(url))
  h('plugins:remove', (_e, dir: string) => plugins.removePlugin(dir))
  h('plugins:scaffold', () => plugins.scaffold())
  h('plugins:openDir', async () => { await (await import('node:fs/promises')).mkdir(plugins.pluginsDir(), { recursive: true }); return shell.openPath(plugins.pluginsDir()) })
  h('plugins:run', async (_e, projectId: string, pluginId: string, commandId: string, vars: Record<string, string | undefined>) => {
    const p = getProject(projectId)
    const pl = plugins.activePlugins(projectId).find((x) => x.id === pluginId)
    const cmd = pl?.manifest.contributes?.commands?.find((c) => c.id === commandId)
    if (!p || !pl || !cmd) throw new Error('Plugin command not found')
    const command = plugins.expandCommand(cmd.command, { project: p.path, ...vars })
    const st = startRun(p, { id: `plugin:${pl.manifest.name}:${cmd.id}`, name: cmd.title, command, cwd: '', kind: 'task', group: 'Custom', detected: true })
    broadcast('run:focus', { id: st.id })
    return st
  })
  h('settings:save', (_e, s: Settings) => saveSettings(s))
  h('settings:checkCommand', (_e, cmd: string) => commandExists(cmd))
  h('project:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
  h('project:add', (_e, dir: string) => addProject(dir))
  h('project:clone', async (_e, url: string, parent: string) => {
    const r = await cloneRepo(url, parent)
    if (!r.ok || !r.dir) return { error: r.error }
    return { project: await addProject(r.dir) }
  })
  h('project:remove', (_e, id: string) => removeProject(id))
  h('project:setClosed', (_e, id: string, closed: boolean) => setProjectClosed(id, closed))
  h('app:newWindow', (_e, projectId?: string) => { createWindow(projectId) })
  h('project:refresh', (_e, id: string) => refreshProject(id))
  h('project:rename', (_e, id: string, name: string) => updateProject(id, { name }))
  h('project:git', (_e, dir: string) => gitInfo(dir))
  // files
  h('fs:list', (_e, dir: string) => listDir(dir))
  h('fs:read', (_e, file: string) => readFile(file))
  h('fs:write', (_e, file: string, text: string) => writeFile(file, text))
  h('fs:create', (_e, file: string, dir: boolean) => createEntry(file, dir))
  h('fs:rename', (_e, from: string, to: string) => renameEntry(from, to))
  h('fs:trash', (_e, file: string) => trashEntry(file))
  h('fs:allFiles', (_e, root: string) => listAllFiles(root))
  h('fs:search', (_e, root: string, q: string) => searchText(root, q))
  h('fs:reveal', (_e, file: string) => shell.showItemInFolder(file))
  h('fs:openExternal', (_e, file: string) => shell.openPath(file))
  // chats
  h('chat:list', (_e, projectId: string) => listChats(projectId))
  h('chat:get', async (_e, id: string) => {
    const c = await getChat(id)
    return c ? { ...c, running: isRunning(id) } : null
  })
  h('chat:create', (_e, projectId: string) => { const c = newChat(projectId); cacheChat(c); return c })
  h('chat:delete', async (_e, id: string) => { forgetChat(id); await deleteChat(id) })
  h('chat:update', async (_e, id: string, patch: { title?: string; pinned?: boolean }) => {
    const c = await getChat(id)
    if (!c) return null
    if (typeof patch.title === 'string' && patch.title.trim()) c.title = patch.title.trim().slice(0, 80)
    if (typeof patch.pinned === 'boolean') c.pinned = patch.pinned
    await saveChat(c)
    const { messages: _m, ...meta } = c
    return meta
  })
  h('chat:send', (_e, chatId: string, text: string, context?: ContextItem[], extras?: SendExtras) => {
    // fire and forget: progress streams over chat:event
    sendMessage(chatId, text, context, extras || {}).catch((err) => broadcast('chat:error', { chatId, error: String(err.message || err) }))
  })
  h('chat:stop', (_e, chatId: string) => stopMessage(chatId))
  // chat attachments
  h('att:pick', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], title: 'Attach files' })
    return r.canceled ? [] : attachments.fromPaths(r.filePaths)
  })
  h('att:fromPaths', (_e, paths: string[]) => attachments.fromPaths(paths))
  h('att:fromData', (_e, name: string, base64: string) => attachments.fromData(name, base64))
  h('att:thumb', (_e, file: string) => attachments.thumbnail(file))
  h('att:open', (_e, file: string) => shell.openPath(file))
  // reviews
  h('review:list', async (_e, projectId: string) => (await listReviews(projectId)).map((r) => (r.status === 'running' && !isReviewActive(projectId)
    ? { ...r, status: 'error' as const, reports: Object.fromEntries(Object.entries(r.reports).map(([k, v]) => [k, v && v.status !== 'done' ? { ...v, status: 'error' as const, text: v.text || 'Interrupted (openxpy was closed).' } : v])) }
    : r)))
  h('review:run', (_e, projectId: string, chatId?: string, request?: string) => { void startReview(projectId, { chatId, request, trigger: 'manual' }) })
  h('review:cancel', (_e, projectId: string) => cancelReview(projectId))
  // terminals
  h('term:create', (e, cwd: string, cols: number, rows: number) => createTerminal(e.sender, cwd, cols, rows))
  ipcMain.on('term:write', (_e, id: number, data: string) => writeTerminal(id, data))
  ipcMain.on('term:resize', (_e, id: number, cols: number, rows: number) => resizeTerminal(id, cols, rows))
  h('term:kill', (_e, id: number) => killTerminal(id))
  // run configurations / processes / logs
  h('run:configs', async (_e, projectId: string) => {
    const p = getProject(projectId)
    if (!p) return []
    return (await listConfigs(p)).map((c) => ({ ...c, debug: dbg.debugLangOf(p, c) || undefined }))
  })
  h('run:settings', (_e, projectId: string) => { const p = getProject(projectId); return p ? projectRun(p) : null })
  h('run:saveSettings', async (_e, projectId: string, run: ProjectRunSettings) => {
    const p = await updateProjectRun(projectId, run)
    if (p) for (const f of run.logFiles) tailLog(p, f)
    return p
  })
  h('run:start', async (_e, projectId: string, configId: string) => {
    const p = getProject(projectId)
    if (!p) return null
    const c = (await listConfigs(p)).find((x) => x.id === configId)
    return c ? startRun(p, c) : null
  })
  h('run:stop', (_e, id: string) => stopRun(id))
  h('run:list', (_e, projectId: string) => {
    const p = getProject(projectId)
    if (p) for (const f of projectRun(p).logFiles) tailLog(p, f)
    return listRuns(projectId)
  })
  h('run:output', (_e, id: string) => runOutput(id, 20_000))
  h('run:clear', (_e, id: string) => clearRun(id))
  h('run:addLog', async (_e, projectId: string, file: string) => {
    const p = getProject(projectId)
    if (!p) return
    const r = projectRun(p)
    if (!r.logFiles.includes(file)) r.logFiles.push(file)
    await updateProjectRun(projectId, r)
    return tailLog(p, file)
  })
  h('run:removeLog', async (_e, projectId: string, file: string) => {
    const p = getProject(projectId)
    if (!p) return
    const r = projectRun(p)
    r.logFiles = r.logFiles.filter((f) => resolveLogPath(p, f) !== resolveLogPath(p, file))
    await updateProjectRun(projectId, r)
    untailLog(p, file)
  })
  h('run:pickLog', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Logs', extensions: ['log', 'txt', 'out', '*'] }] })
    return r.canceled ? null : r.filePaths[0]
  })
  // language servers
  ipcMain.on('lsp:open', (_e, file: string, text: string) => void lsp.didOpen(file, text))
  ipcMain.on('lsp:change', (_e, file: string, text: string) => void lsp.didChange(file, text))
  ipcMain.on('lsp:save', (_e, file: string) => void lsp.didSave(file))
  ipcMain.on('lsp:close', (_e, file: string) => void lsp.didClose(file))
  h('lsp:request', (_e, file: string, method: string, params: Record<string, unknown>) => lsp.request(file, method, params))
  h('lsp:requestRaw', (_e, file: string, method: string, params: unknown) => lsp.requestRaw(file, method, params))
  h('lsp:statuses', () => lsp.allStatuses())
  h('lsp:setup', (_e, root: string, lang: LspLang) => { void lsp.setupLanguage(root, lang) })
  h('lsp:restart', (_e, root: string, lang: LspLang) => lsp.restartLanguage(root, lang))
  h('lsp:applyEdit', (_e, edit: unknown, skip: string[]) => lsp.applyWorkspaceEdit(edit, new Set(skip)))
  // debugging
  h('debug:start', async (_e, projectId: string, configId: string) => {
    const p = getProject(projectId)
    if (!p) throw new Error('Project not found')
    const c = (await listConfigs(p)).find((x) => x.id === configId)
    if (!c) throw new Error('Run configuration not found')
    return dbg.startDebug(p, c)
  })
  h('debug:control', (_e, id: string, action: string) => dbg.control(id, action))
  h('debug:sessions', (_e, projectId: string) => dbg.listSessions(projectId))
  h('debug:scopes', (_e, id: string, frameId: number) => dbg.scopes(id, frameId))
  h('debug:variables', (_e, id: string, ref: number) => dbg.variables(id, ref))
  h('debug:evaluate', (_e, id: string, expr: string, frameId: number | undefined, ctx: 'repl' | 'watch' | 'hover') => dbg.evaluate(id, expr, frameId, ctx))
  h('debug:stack', (_e, id: string, threadId: number) => dbg.stackFor(id, threadId))
  h('debug:breakpoints', (_e, projectId: string) => dbg.listBreakpoints(projectId))
  h('debug:setBreakpoints', (_e, projectId: string, file: string, bps: Breakpoint[]) => dbg.setFileBreakpoints(projectId, file, bps))
  h('debug:snapshots', (_e, projectId: string) => dbg.listSnapshots(projectId))
  h('debug:clearSnapshots', (_e, projectId: string) => dbg.clearSnapshots(projectId))
  // git
  h('git:status', (_e, cwd: string) => gitx.status(cwd))
  h('git:stage', (_e, cwd: string, paths: string[]) => gitx.stage(cwd, paths))
  h('git:stageAll', (_e, cwd: string) => gitx.stageAll(cwd))
  h('git:unstage', (_e, cwd: string, paths: string[]) => gitx.unstage(cwd, paths))
  h('git:discard', (_e, cwd: string, changes: { path: string; untracked: boolean }[]) => gitx.discard(cwd, changes))
  h('git:commit', (_e, cwd: string, msg: string, amend: boolean) => gitx.commit(cwd, msg, amend))
  h('git:push', (_e, cwd: string) => gitx.push(cwd))
  h('git:pull', (_e, cwd: string) => gitx.pull(cwd))
  h('git:fetch', (_e, cwd: string) => gitx.fetchAll(cwd))
  h('git:branches', (_e, cwd: string) => gitx.branches(cwd))
  h('git:checkout', (_e, cwd: string, branch: string, create: boolean) => gitx.checkout(cwd, branch, create))
  h('git:log', (_e, cwd: string, limit: number, file?: string) => gitx.log(cwd, limit, file))
  h('git:show', (_e, cwd: string, rev: string, file: string) => gitx.showFile(cwd, rev, file))
  h('git:blameLine', (_e, cwd: string, file: string, line: number) => gitx.blameLine(cwd, file, line))
  h('git:commitFiles', (_e, cwd: string, hash: string) => gitx.commitFiles(cwd, hash))
  h('git:identity', (_e, cwd: string) => gitx.identity(cwd))
  h('git:setIdentity', (_e, name: string, email: string) => gitx.setIdentity(name, email))
  h('git:init', (_e, cwd: string) => gitx.initRepo(cwd))
  h('git:aiMessage', async (_e, cwd: string) => {
    const diff = await gitx.stagedDiff(cwd)
    if (!diff.trim()) throw new Error('Nothing to describe — no changes')
    const recent = (await gitx.log(cwd, 8)).map((c) => c.subject).join('\n')
    const text = await quickAsk(cwd, 'You write git commit messages. Reply with ONLY the commit message, no quotes, no code fences, no commentary.',
      `Write a commit message for this diff. First line: imperative summary under 72 characters. If the change is non-trivial, add a blank line and 1-4 short bullet lines explaining why. Match the style of these recent commits:\n${recent}\n\nDiff:\n${diff}`)
    return text.replace(/^```\w*\n?|```$/g, '').trim()
  })
  // GitHub / Bitbucket
  h('host:remote', (_e, cwd: string) => hosting.remoteOf(cwd))
  h('host:account', (_e, host: HostKind) => hosting.accountStatus(host))
  h('host:saveAccount', (_e, host: HostKind, token: string, user?: string) => hosting.saveAccount(host, token, user))
  h('host:tokenHelp', (_e, host: HostKind) => shell.openExternal(hosting.TOKEN_HELP[host]))
  h('host:prs', (_e, cwd: string, state: 'open' | 'all') => hosting.listPullRequests(cwd, state))
  h('host:defaultBranch', (_e, cwd: string) => hosting.defaultBranch(cwd))
  h('host:createPr', (_e, cwd: string, pr: { title: string; body: string; base: string; draft?: boolean }) => hosting.createPullRequest(cwd, pr))
  h('host:ciRuns', (_e, cwd: string, branch?: string) => hosting.listCiRuns(cwd, branch))
  h('host:ciJobs', (_e, cwd: string, runId: string) => hosting.listCiJobs(cwd, runId))
  h('host:ciLog', (_e, cwd: string, runId: string, jobId: string) => hosting.ciJobLog(cwd, runId, jobId))
  h('host:ciRerun', (_e, cwd: string, runId: string) => hosting.rerunCi(cwd, runId))
  h('host:aiPr', async (_e, cwd: string, base: string) => {
    const commits = (await gitx.git(cwd, ['log', '--format=- %s', `origin/${base}..HEAD`])).out || (await gitx.log(cwd, 10)).map((c) => '- ' + c.subject).join('\n')
    const diff = (await gitx.git(cwd, ['diff', `origin/${base}...HEAD`])).out.slice(0, 60_000)
    const text = await quickAsk(cwd, 'You write pull request descriptions. Reply with ONLY: first line = PR title (under 70 chars), blank line, then a Markdown body with "## What" and "## Why" sections and a short "## How to test". No code fences around the whole reply.',
      `Commits:\n${commits}\n\nDiff:\n${diff}`)
    const [title, ...rest] = text.trim().split('\n')
    return { title: title.replace(/^#+\s*|^title:\s*/i, '').trim(), body: rest.join('\n').trim() }
  })
  // architecture & request flow
  h('graph:arch', (_e, root: string, refresh: boolean) => graph.buildArchitecture(root, refresh))
  h('graph:flow', (_e, root: string, target: { method?: string; path?: string; file?: string; line?: number }) => graph.requestFlow(root, target))
  h('graph:explain', async (_e, root: string, kind: 'arch' | 'flow', payload: string) => quickAsk(root,
    'You are a senior architect explaining a codebase to a new teammate. Be concrete and brief. Use Markdown with short sections. Reference files as path:line where known.',
    kind === 'arch'
      ? `Here is a static analysis of this project's architecture. Explain it: what the main parts are, how a typical request moves through them, where data is stored, and 2-4 risks or smells you notice (circular dependencies, layers skipped, god modules). Read files if you need to.\n\n${payload}`
      : `Here is a request flow traced statically through this project. Explain it step by step in plain language (what each hop does, what data is read/written), then point out gaps or risks (missing validation, missing error handling, N+1 queries). Read the files to verify and fill in gaps the static analysis missed.\n\n${payload}`))
  // databases
  h('db:list', (_e, projectId: string) => db.listConnections(projectId))
  h('db:detect', (_e, projectId: string) => db.detectConnections(projectId))
  h('db:save', (_e, projectId: string, conn: DbConnection, password?: string) => db.saveConnection(projectId, conn, password))
  h('db:remove', (_e, projectId: string, id: string) => db.removeConnection(projectId, id))
  h('db:test', (_e, conn: DbConnection, password?: string) => db.testConnection(conn, password))
  h('db:schema', (_e, id: string, refresh: boolean) => db.schema(id, refresh))
  h('db:query', (_e, id: string, sql: string, maxRows?: number) => db.runQuery(id, sql, { maxRows }))
  h('db:aiSql', async (_e, projectPath: string, id: string, question: string, current: string) => {
    const schemaText = await db.schemaForAi(id)
    const text = await quickAsk(projectPath, 'You write SQL. Reply with ONLY the SQL statement, no explanation, no code fences.',
      `Database schema:\n${schemaText}\n\n${current.trim() ? `Current query in the editor:\n${current}\n\n` : ''}Write one SQL query for: ${question}\nPrefer a LIMIT (or the dialect's equivalent) of 100 rows for open-ended selects.`)
    return text.replace(/^\s*```\w*\n?|```\s*$/g, '').trim()
  })
  // API tester
  h('api:endpoints', (_e, root: string, refresh: boolean) => apiscan.scanEndpoints(root, refresh))
  h('api:send', (_e, req: { method: string; url: string; headers: Record<string, string>; body?: string }) => apiscan.sendHttp(req))
  h('api:load', (_e, projectId: string) => loadApi(projectId))
  h('api:save', (_e, projectId: string, state: ApiState) => saveApi(projectId, state))
  h('api:aiFill', async (_e, projectPath: string, endpoint: { method: string; path: string; file: string; line: number }, body: string) => {
    const text = await quickAsk(projectPath, 'You fill API request bodies with realistic example values. Reply with ONLY the JSON, no code fences.',
      `Endpoint: ${endpoint.method} ${endpoint.path} (handler at ${endpoint.file}:${endpoint.line} — read it if needed).\nFill this JSON body with realistic, valid example values that this handler will accept. Keep every key; add required keys the template misses.\n${body || '{}'}`)
    return text.replace(/^\s*```\w*\n?|```\s*$/g, '').trim()
  })
  // IDE context pushed from the renderer, read by the AI through the MCP bridge
  ipcMain.on('ide:context', (_e, ctx: IdeContext) => { ideContext = ctx })
}

/** open folders given on the command line as projects (and switch to the last one) */
async function openFolders(folders: string[]): Promise<void> {
  for (const f of folders) {
    const p = await addProject(f)
    const target = BrowserWindow.getFocusedWindow() || win
    target?.webContents.send('app:openProject', { projectId: p.id })
  }
}

const primary = claimSingleInstance((folders) => void openFolders(folders))
if (!primary) app.quit()

app.whenReady().then(async () => {
  if (!primary) return
  loadLoginShellPath()
  initStore()
  initChat(broadcast)
  initRunner(broadcast)
  dbg.initDebug(broadcast)
  lsp.initLsp(broadcast)
  await startIdeBridge({
    open: (req: OpenRequest) => broadcast('ide:open', req),
    context: () => ideContext,
    runs: async (cwd) => {
      const p = projectAt(cwd)
      const states = listRuns(p.id)
      const lines = (await listConfigs(p)).map((c) => {
        const st = states.find((x) => x.id === c.id)
        return `- ${c.name} [${c.group}, ${c.kind}] \`${c.command}\`${st ? ` — ${st.status}${st.urls.length ? ' ' + st.urls.join(' ') : ''}` : ''}`
      })
      const logs = states.filter((x) => x.kind === 'log').map((x) => `- ${x.name} [log file] ${x.command}`)
      return [...lines, ...logs].join('\n') || 'No run configurations detected.'
    },
    startRun: async (cwd, name) => {
      const p = projectAt(cwd)
      const c = await findConfig(p, name)
      startRun(p, c)
      broadcast('run:focus', { id: c.id })
      return `Started "${c.name}" (${c.command}). Read its output with get_run_output.`
    },
    stopRun: async (cwd, name) => {
      const p = projectAt(cwd)
      const id = runByName(p, name)
      if (!id) throw new Error(`"${name}" is not running`)
      stopRun(id)
      return `Stopped "${name}".`
    },
    output: async (cwd, name, lines, filter) => {
      const p = projectAt(cwd)
      const id = runByName(p, name)
      if (!id) throw new Error(`No output for "${name}" — it has not been started. Use list_runs / start_run.`)
      const st = listRuns(p.id).find((x) => x.id === id)!
      let out = runOutput(id, 20_000).map(stripAnsi)
      if (filter) out = out.filter((l) => l.toLowerCase().includes(filter.toLowerCase()))
      return `[${st.name}: ${st.status}${st.exitCode != null ? ` (exit ${st.exitCode})` : ''}${st.urls.length ? ' ' + st.urls.join(' ') : ''}]\n` + out.slice(-lines).join('\n')
    },
    architecture: async (cwd) => graph.architectureForAi(projectAt(cwd).path),
    flow: async (cwd, method, p, file, line) => {
      const pr = projectAt(cwd)
      return graph.flowForAi(await graph.requestFlow(pr.path, { method, path: p, file: file ? (path.isAbsolute(file) ? file : path.join(pr.path, file)) : undefined, line }), pr.path)
    },
    showFlow: async (cwd, method, p, file, line) => {
      const pr = projectAt(cwd)
      broadcast('graph:showFlow', { projectId: pr.id, target: { method, path: p, file: file ? (path.isAbsolute(file) ? file : path.join(pr.path, file)) : undefined, line } })
      return 'Opened the request-flow diagram in the IDE.'
    },
    dbList: async (cwd) => {
      const list = db.listConnections(projectAt(cwd).id)
      return list.length ? list.map((c) => `- ${c.name}: ${c.kind} ${c.user}@${c.host}:${c.port}/${c.database}${c.readOnly ? ' (read-only)' : ''}`).join('\n') : 'No database connections. The user can add one in the Database panel (right side).'
    },
    dbSchema: async (cwd, name, table) => db.schemaForAi(findDb(projectAt(cwd), name).id, table),
    dbQuery: async (cwd, name, sql) => {
      const c = findDb(projectAt(cwd), name)
      const r = await db.runQuery(c.id, sql, { maxRows: 200, readOnly: true })
      if (!r.columns.length) return `OK (${r.affected ?? 0} rows affected, ${r.ms} ms)`
      const lines = [r.columns.join(' | '), ...r.rows.map((row) => row.map((v) => (v === null ? 'NULL' : String(v).slice(0, 120))).join(' | '))]
      return `${r.rowCount} rows${r.truncated ? ' (first 200 shown)' : ''}, ${r.ms} ms\n` + lines.join('\n')
    },
    apiList: async (cwd) => {
      const list = await apiscan.scanEndpoints(projectAt(cwd).path)
      return list.length ? list.map((e) => `${e.method} ${e.path}  [${e.framework}] ${path.relative(projectAt(cwd).path, e.file)}:${e.line}${e.bodyType ? ` body: ${e.bodyType}` : ''}`).join('\n') : 'No HTTP endpoints were found in the source code.'
    },
    httpSend: async (_cwd, method, url, headers, body) => {
      const r = await apiscan.sendHttp({ method, url, headers: { ...(body && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type') ? { 'content-type': 'application/json' } : {}), ...headers }, body })
      if (r.error) return `Request failed: ${r.error}`
      return `HTTP ${r.status} ${r.statusText} (${r.ms} ms, ${r.size} bytes)\n${r.headers.filter(([k]) => /content-type|location|set-cookie/i.test(k)).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${r.body.slice(0, 20000)}`
    },
    debugState: async (cwd) => dbg.describeForAi(projectAt(cwd).id),
    debugEvaluate: async (cwd, expr) => dbg.evaluateForAi(projectAt(cwd).id, expr),
    snapshots: async (cwd) => dbg.snapshotsForAi(projectAt(cwd).id),
    problems: async (cwd) => {
      const p = projectAt(cwd)
      const d = lsp.diagnosticsUnder(p.path).filter((x) => x.severity === 'error' || x.severity === 'warning')
      return d.length ? d.map((x) => `${path.relative(p.path, x.path)}:${x.line}:${x.column} ${x.severity}: ${x.message}`).join('\n') : 'No problems reported for open files.'
    }
  })
  registerIpc()
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  createWindow()
  win?.webContents.once('did-finish-load', () => { void openFolders(foldersFromArgv(process.argv)); void initUpdates(broadcast) })
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('window-all-closed', () => {
  killAllTerminals()
  stopAllRuns()
  dbg.stopAllDebug()
  void db.closeAll()
  lsp.stopAllLsp()
  if (process.platform !== 'darwin') app.quit()
})
