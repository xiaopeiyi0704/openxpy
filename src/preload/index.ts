import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type { Attachment, Quote, PluginInfo, ArchGraph, RequestFlow, ApiEndpoint, ApiRequest, ApiResponse, DbConnection, DbResult, DbTable, AccountStatus, Breakpoint, CiJob, CiRun, DebugScope, DebugSessionState, DebugVariable, GitBranch, GitCommit, GitFileChange, GitStatus, HostKind, PullRequest, RemoteRepo, Snapshot, StackFrame, AppState, Chat, ChatEvent, ContextItem, Diagnostic, GitInfo, IdeContext, LspLang, LspStatus, OpenRequest, Project, ProjectRunSettings, Review, RunConfig, RunState, Settings, TreeEntry } from '@shared/types'

/** invoke, with Electron's "Error invoking remote method '…': Error:" prefix removed so users see a clean message */
const invoke = (channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(channel, ...args).catch((e: Error) => { throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) })
function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const fn = (_e: IpcRendererEvent, p: T) => cb(p)
  ipcRenderer.on(channel, fn)
  return () => ipcRenderer.removeListener(channel, fn)
}

const api = {
  state: (): Promise<AppState> => invoke('app:state'),
  version: (): Promise<{ version: string; electron: string; node: string; packaged: boolean; platform: string; arch: string }> => invoke('app:version'),
  checkUpdates: (): Promise<{ status: 'dev' | 'ready' | 'checking' | 'latest' | 'error'; version?: string; message?: string }> => invoke('app:checkUpdates'),
  installUpdate: (): Promise<void> => invoke('app:installUpdate'),
  onUpdate: (cb: (p: { version: string }) => void) => on('app:update', cb),
  onOpenProject: (cb: (p: { projectId: string }) => void) => on('app:openProject', cb),
  newWindow: (projectId?: string): Promise<void> => invoke('app:newWindow', projectId),
  setProjectClosed: (id: string, closed: boolean): Promise<Project | undefined> => invoke('project:setClosed', id, closed),
  gitBlameLine: (cwd: string, file: string, line: number): Promise<{ hash: string; author: string; date: number; subject: string } | null> => invoke('git:blameLine', cwd, file, line),
  roles: (projectId?: string): Promise<{ id: string; name: string; tagline: string; reviewer: boolean; builtin: boolean; color?: string; icon?: string; plugin?: string }[]> => invoke('app:roles', projectId),
  pluginsList: (): Promise<PluginInfo[]> => invoke('plugins:list'),
  pluginSetEnabled: (id: string, enabled: boolean): Promise<void> => invoke('plugins:setEnabled', id, enabled),
  pluginInstall: (url: string): Promise<PluginInfo> => invoke('plugins:install', url),
  pluginRemove: (dir: string): Promise<void> => invoke('plugins:remove', dir),
  pluginScaffold: (): Promise<string> => invoke('plugins:scaffold'),
  pluginOpenDir: (): Promise<string> => invoke('plugins:openDir'),
  pluginRun: (projectId: string, pluginId: string, commandId: string, vars: Record<string, string | undefined>): Promise<RunState> => invoke('plugins:run', projectId, pluginId, commandId, vars),
  saveSettings: (s: Settings): Promise<Settings> => invoke('settings:save', s),
  checkCommand: (cmd: string): Promise<boolean> => invoke('settings:checkCommand', cmd),

  pickFolder: (): Promise<string | null> => invoke('project:pickFolder'),
  addProject: (dir: string): Promise<Project> => invoke('project:add', dir),
  cloneProject: (url: string, parent: string): Promise<{ project?: Project; error?: string }> => invoke('project:clone', url, parent),
  removeProject: (id: string): Promise<void> => invoke('project:remove', id),
  refreshProject: (id: string): Promise<Project> => invoke('project:refresh', id),
  renameProject: (id: string, name: string): Promise<Project> => invoke('project:rename', id, name),
  gitInfo: (dir: string): Promise<GitInfo> => invoke('project:git', dir),

  listDir: (dir: string): Promise<TreeEntry[]> => invoke('fs:list', dir),
  readFile: (file: string): Promise<{ text: string; binary: boolean; tooLarge: boolean }> => invoke('fs:read', file),
  writeFile: (file: string, text: string): Promise<void> => invoke('fs:write', file, text),
  createEntry: (file: string, dir: boolean): Promise<void> => invoke('fs:create', file, dir),
  renameEntry: (from: string, to: string): Promise<void> => invoke('fs:rename', from, to),
  trashEntry: (file: string): Promise<void> => invoke('fs:trash', file),
  allFiles: (root: string): Promise<string[]> => invoke('fs:allFiles', root),
  search: (root: string, q: string): Promise<{ file: string; line: number; text: string }[]> => invoke('fs:search', root, q),
  reveal: (file: string): Promise<void> => invoke('fs:reveal', file),
  openExternal: (file: string): Promise<string> => invoke('fs:openExternal', file),

  listChats: (projectId: string): Promise<Omit<Chat, 'messages'>[]> => invoke('chat:list', projectId),
  getChat: (id: string): Promise<(Chat & { running: boolean }) | null> => invoke('chat:get', id),
  createChat: (projectId: string): Promise<Chat> => invoke('chat:create', projectId),
  deleteChat: (id: string): Promise<void> => invoke('chat:delete', id),
  updateChat: (id: string, patch: { title?: string; pinned?: boolean }): Promise<Omit<Chat, 'messages'> | null> => invoke('chat:update', id, patch),
  send: (chatId: string, text: string, context?: ContextItem[], extras?: { attachments?: Attachment[]; quote?: Quote }): Promise<void> => invoke('chat:send', chatId, text, context, extras),
  pickAttachments: (): Promise<Attachment[]> => invoke('att:pick'),
  attachPaths: (paths: string[]): Promise<Attachment[]> => invoke('att:fromPaths', paths),
  attachData: (name: string, base64: string): Promise<Attachment> => invoke('att:fromData', name, base64),
  attachmentThumb: (file: string): Promise<string | null> => invoke('att:thumb', file),
  openAttachment: (file: string): Promise<string> => invoke('att:open', file),
  /** OS path of a File from a drop / paste ('' when it has none, e.g. a screenshot) */
  pathForFile: (f: File): string => { try { return webUtils.getPathForFile(f) } catch { return '' } },
  stop: (chatId: string): Promise<void> => invoke('chat:stop', chatId),
  onChatEvent: (cb: (e: ChatEvent) => void) => on('chat:event', cb),
  onChatRunning: (cb: (p: { chatId: string; running: boolean }) => void) => on('chat:running', cb),
  onChatError: (cb: (p: { chatId: string; error: string }) => void) => on('chat:error', cb),

  listReviews: (projectId: string): Promise<Review[]> => invoke('review:list', projectId),
  runReview: (projectId: string, chatId?: string, request?: string): Promise<void> => invoke('review:run', projectId, chatId, request),
  cancelReview: (projectId: string): Promise<void> => invoke('review:cancel', projectId),
  onReviewUpdate: (cb: (r: Review) => void) => on('review:update', cb),

  createTerminal: (cwd: string, cols: number, rows: number): Promise<number> => invoke('term:create', cwd, cols, rows),
  writeTerminal: (id: number, data: string) => ipcRenderer.send('term:write', id, data),
  resizeTerminal: (id: number, cols: number, rows: number) => ipcRenderer.send('term:resize', id, cols, rows),
  killTerminal: (id: number): Promise<void> => invoke('term:kill', id),
  onTermData: (cb: (p: [number, string]) => void) => {
    const fn = (_e: IpcRendererEvent, id: number, data: string) => cb([id, data])
    ipcRenderer.on('term:data', fn)
    return () => ipcRenderer.removeListener('term:data', fn)
  },
  onTermExit: (cb: (p: [number, number]) => void) => {
    const fn = (_e: IpcRendererEvent, id: number, code: number) => cb([id, code])
    ipcRenderer.on('term:exit', fn)
    return () => ipcRenderer.removeListener('term:exit', fn)
  },

  // run configurations, processes, logs
  runConfigs: (projectId: string): Promise<RunConfig[]> => invoke('run:configs', projectId),
  runSettings: (projectId: string): Promise<ProjectRunSettings | null> => invoke('run:settings', projectId),
  saveRunSettings: (projectId: string, run: ProjectRunSettings): Promise<Project> => invoke('run:saveSettings', projectId, run),
  startRun: (projectId: string, configId: string): Promise<RunState | null> => invoke('run:start', projectId, configId),
  stopRun: (id: string): Promise<void> => invoke('run:stop', id),
  listRuns: (projectId: string): Promise<RunState[]> => invoke('run:list', projectId),
  runOutput: (id: string): Promise<string[]> => invoke('run:output', id),
  clearRun: (id: string): Promise<void> => invoke('run:clear', id),
  addLogFile: (projectId: string, file: string): Promise<RunState> => invoke('run:addLog', projectId, file),
  removeLogFile: (projectId: string, file: string): Promise<void> => invoke('run:removeLog', projectId, file),
  pickLogFile: (): Promise<string | null> => invoke('run:pickLog'),
  onRunOutput: (cb: (p: { id: string; lines: string[] }) => void) => on('run:output', cb),
  onRunState: (cb: (s: RunState) => void) => on('run:state', cb),
  onRunReset: (cb: (p: { id: string }) => void) => on('run:reset', cb),
  onRunRemoved: (cb: (p: { id: string }) => void) => on('run:removed', cb),
  onRunFocus: (cb: (p: { id: string }) => void) => on('run:focus', cb),

  // language servers
  lspOpen: (file: string, text: string) => ipcRenderer.send('lsp:open', file, text),
  lspChange: (file: string, text: string) => ipcRenderer.send('lsp:change', file, text),
  lspSave: (file: string) => ipcRenderer.send('lsp:save', file),
  lspClose: (file: string) => ipcRenderer.send('lsp:close', file),
  lspRequest: (file: string, method: string, params: Record<string, unknown>): Promise<any> => invoke('lsp:request', file, method, params),
  lspRequestRaw: (file: string, method: string, params: unknown): Promise<any> => invoke('lsp:requestRaw', file, method, params),
  lspStatuses: (): Promise<LspStatus[]> => invoke('lsp:statuses'),
  lspSetup: (root: string, lang: LspLang): Promise<void> => invoke('lsp:setup', root, lang),
  lspRestart: (root: string, lang: LspLang): Promise<void> => invoke('lsp:restart', root, lang),
  lspApplyEdit: (edit: unknown, skip: string[]): Promise<string[]> => invoke('lsp:applyEdit', edit, skip),
  onLspStatus: (cb: (s: LspStatus) => void) => on('lsp:status', cb),
  onLspDiagnostics: (cb: (p: { path: string; diagnostics: Diagnostic[] }) => void) => on('lsp:diagnostics', cb),
  onLspFilesChanged: (cb: () => void) => on('lsp:filesChanged', cb),

  // debugging
  debugStart: (projectId: string, configId: string): Promise<DebugSessionState> => invoke('debug:start', projectId, configId),
  debugControl: (id: string, action: string): Promise<void> => invoke('debug:control', id, action),
  debugSessions: (projectId: string): Promise<DebugSessionState[]> => invoke('debug:sessions', projectId),
  debugScopes: (id: string, frameId: number): Promise<DebugScope[]> => invoke('debug:scopes', id, frameId),
  debugVariables: (id: string, ref: number): Promise<DebugVariable[]> => invoke('debug:variables', id, ref),
  debugEvaluate: (id: string, expr: string, frameId: number | undefined, ctx: 'repl' | 'watch' | 'hover'): Promise<{ result: string; ref: number; type?: string }> => invoke('debug:evaluate', id, expr, frameId, ctx),
  debugStack: (id: string, threadId: number): Promise<StackFrame[]> => invoke('debug:stack', id, threadId),
  breakpoints: (projectId: string): Promise<Breakpoint[]> => invoke('debug:breakpoints', projectId),
  setBreakpoints: (projectId: string, file: string, bps: Breakpoint[]): Promise<Breakpoint[]> => invoke('debug:setBreakpoints', projectId, file, bps),
  snapshots: (projectId: string): Promise<Snapshot[]> => invoke('debug:snapshots', projectId),
  clearSnapshots: (projectId: string): Promise<void> => invoke('debug:clearSnapshots', projectId),
  onDebugState: (cb: (s: DebugSessionState) => void) => on('debug:state', cb),
  onBreakpoints: (cb: (p: { projectId: string; breakpoints: Breakpoint[] }) => void) => on('debug:breakpoints', cb),
  onSnapshot: (cb: (p: { projectId: string; snapshot: Snapshot }) => void) => on('debug:snapshot', cb),

  // git
  gitStatus: (cwd: string): Promise<GitStatus> => invoke('git:status', cwd),
  gitStage: (cwd: string, paths: string[]): Promise<void> => invoke('git:stage', cwd, paths),
  gitStageAll: (cwd: string): Promise<void> => invoke('git:stageAll', cwd),
  gitUnstage: (cwd: string, paths: string[]): Promise<void> => invoke('git:unstage', cwd, paths),
  gitDiscard: (cwd: string, changes: { path: string; untracked: boolean }[]): Promise<void> => invoke('git:discard', cwd, changes),
  gitCommit: (cwd: string, msg: string, amend = false): Promise<string> => invoke('git:commit', cwd, msg, amend),
  gitPush: (cwd: string): Promise<string> => invoke('git:push', cwd),
  gitPull: (cwd: string): Promise<string> => invoke('git:pull', cwd),
  gitFetch: (cwd: string): Promise<void> => invoke('git:fetch', cwd),
  gitBranches: (cwd: string): Promise<GitBranch[]> => invoke('git:branches', cwd),
  gitCheckout: (cwd: string, branch: string, create = false): Promise<void> => invoke('git:checkout', cwd, branch, create),
  gitLog: (cwd: string, limit = 100, file?: string): Promise<GitCommit[]> => invoke('git:log', cwd, limit, file),
  gitShow: (cwd: string, rev: string, file: string): Promise<string> => invoke('git:show', cwd, rev, file),
  gitCommitFiles: (cwd: string, hash: string): Promise<GitFileChange[]> => invoke('git:commitFiles', cwd, hash),
  gitIdentity: (cwd: string): Promise<{ name: string; email: string }> => invoke('git:identity', cwd),
  gitSetIdentity: (name: string, email: string): Promise<void> => invoke('git:setIdentity', name, email),
  gitInit: (cwd: string): Promise<void> => invoke('git:init', cwd),
  gitAiMessage: (cwd: string): Promise<string> => invoke('git:aiMessage', cwd),

  // GitHub / Bitbucket
  hostRemote: (cwd: string): Promise<RemoteRepo | null> => invoke('host:remote', cwd),
  hostAccount: (host: HostKind): Promise<AccountStatus> => invoke('host:account', host),
  hostSaveAccount: (host: HostKind, token: string, user?: string): Promise<AccountStatus> => invoke('host:saveAccount', host, token, user),
  hostTokenHelp: (host: HostKind): Promise<void> => invoke('host:tokenHelp', host),
  hostPrs: (cwd: string, state: 'open' | 'all' = 'open'): Promise<{ repo: RemoteRepo | null; prs: PullRequest[] }> => invoke('host:prs', cwd, state),
  hostDefaultBranch: (cwd: string): Promise<string> => invoke('host:defaultBranch', cwd),
  hostCreatePr: (cwd: string, pr: { title: string; body: string; base: string; draft?: boolean }): Promise<string> => invoke('host:createPr', cwd, pr),
  hostAiPr: (cwd: string, base: string): Promise<{ title: string; body: string }> => invoke('host:aiPr', cwd, base),
  ciRuns: (cwd: string, branch?: string): Promise<{ repo: RemoteRepo | null; runs: CiRun[] }> => invoke('host:ciRuns', cwd, branch),
  ciJobs: (cwd: string, runId: string): Promise<CiJob[]> => invoke('host:ciJobs', cwd, runId),
  ciLog: (cwd: string, runId: string, jobId: string): Promise<string> => invoke('host:ciLog', cwd, runId, jobId),
  ciRerun: (cwd: string, runId: string): Promise<void> => invoke('host:ciRerun', cwd, runId),

  // architecture & request flow
  archGraph: (root: string, refresh = false): Promise<ArchGraph> => invoke('graph:arch', root, refresh),
  requestFlow: (root: string, target: { method?: string; path?: string; file?: string; line?: number }): Promise<RequestFlow> => invoke('graph:flow', root, target),
  graphExplain: (root: string, kind: 'arch' | 'flow', payload: string): Promise<string> => invoke('graph:explain', root, kind, payload),
  onShowFlow: (cb: (p: { projectId: string; target: { method?: string; path?: string; file?: string; line?: number } }) => void) => on('graph:showFlow', cb),

  // databases
  dbList: (projectId: string): Promise<DbConnection[]> => invoke('db:list', projectId),
  dbDetect: (projectId: string): Promise<(DbConnection & { password?: string })[]> => invoke('db:detect', projectId),
  dbSave: (projectId: string, conn: DbConnection, password?: string): Promise<DbConnection> => invoke('db:save', projectId, conn, password),
  dbRemove: (projectId: string, id: string): Promise<void> => invoke('db:remove', projectId, id),
  dbTest: (conn: DbConnection, password?: string): Promise<{ ok: boolean; message: string; ms?: number }> => invoke('db:test', conn, password),
  dbSchema: (id: string, refresh = false): Promise<DbTable[]> => invoke('db:schema', id, refresh),
  dbQuery: (id: string, sql: string, maxRows?: number): Promise<DbResult> => invoke('db:query', id, sql, maxRows),
  dbAiSql: (projectPath: string, id: string, question: string, current: string): Promise<string> => invoke('db:aiSql', projectPath, id, question, current),

  // API tester
  apiEndpoints: (root: string, refresh = false): Promise<ApiEndpoint[]> => invoke('api:endpoints', root, refresh),
  apiSend: (req: { method: string; url: string; headers: Record<string, string>; body?: string }): Promise<ApiResponse> => invoke('api:send', req),
  apiLoad: (projectId: string): Promise<{ requests: ApiRequest[]; history: (ApiRequest & { at: number; status: number })[] }> => invoke('api:load', projectId),
  apiSave: (projectId: string, state: { requests: ApiRequest[]; history: (ApiRequest & { at: number; status: number })[] }): Promise<void> => invoke('api:save', projectId, state),
  apiAiFill: (projectPath: string, endpoint: { method: string; path: string; file: string; line: number }, body: string): Promise<string> => invoke('api:aiFill', projectPath, endpoint, body),

  pushIdeContext: (ctx: IdeContext) => ipcRenderer.send('ide:context', ctx),
  onIdeOpen: (cb: (r: OpenRequest) => void) => on('ide:open', cb)
}

export type Api = typeof api
contextBridge.exposeInMainWorld('api', api)
