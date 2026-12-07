// Types shared by the main process, the preload bridge and the renderer.

/** How a model is reached. CLIs run locally as the user's own install; APIs use the user's own key. */
export type ProviderKind = 'claude-cli' | 'anthropic' | 'openai' | 'custom-cli'

export interface ProviderConfig {
  id: string
  name: string
  kind: ProviderKind
  /** claude-cli / custom-cli: executable (default `claude` for claude-cli) */
  command?: string
  /** custom-cli: extra args; the prompt is written to stdin unless an arg contains {prompt} */
  args?: string
  /** anthropic / openai: API base URL (openai kind works with any OpenAI-compatible server, e.g. Ollama) */
  baseUrl?: string
  apiKey?: string
  model?: string
}

/** dev = the main coding assistant; the others are independent reviewers; boss makes the final call. */
/** built-in roles; plugins can add more (e.g. 'security') */
export type RoleId = 'dev' | 'product' | 'qa' | 'release' | 'boss' | (string & {})
export const REVIEWER_ROLES: RoleId[] = ['product', 'qa', 'release']

export type AgentMode = 'sandboxed' | 'full'

export interface Settings {
  providers: ProviderConfig[]
  defaultProvider: string
  /** optional per-role model; a reviewer on a different model is even more independent */
  roleProviders: Partial<Record<RoleId, string>>
  /** run product/qa/release + boss in the background after every turn that changed files */
  autoReview: boolean
  /** open files the AI points at / edits */
  followAi: boolean
  /** sandboxed: edits only inside the project, Bash in OS sandbox. full: no permission checks. */
  agentMode: AgentMode
  /** 'dark' | 'light' | a plugin theme id */
  theme: string
  fontSize: number
  /** plugin ids the user switched off */
  disabledPlugins?: string[]
  /** user keyboard shortcuts: command id → "Mod+Shift+K" ('' = no shortcut); missing = default */
  keybindings?: Record<string, string>
  /** editor preferences */
  editor?: EditorPrefs
  /** chat: what sends a message — Enter (Shift+Enter = new line) or Ctrl/⌘+Enter */
  chatSendKey?: 'enter' | 'mod-enter'
}

export interface EditorPrefs {
  fontFamily?: string
  tabSize?: number
  wordWrap?: boolean
  minimap?: boolean
  /** off | afterDelay (1 s after you stop typing) | onFocusChange (when the window loses focus) */
  autoSave?: 'off' | 'afterDelay' | 'onFocusChange'
  formatOnSave?: boolean
}

export interface Project {
  id: string
  name: string
  path: string
  /** detected on add (and refresh): e.g. python, java, kotlin, node */
  languages: string[]
  /** detected build tools: maven, gradle, npm, pnpm, yarn, poetry, pip, uv ... */
  buildTools: string[]
  gitRemote?: string
  addedAt: number
  /** closed = not in the "open projects" list any more; kept so its chats and settings come back when reopened */
  closed?: boolean
  run?: ProjectRunSettings
  breakpoints?: Breakpoint[]
  db?: DbConnection[]
}

export interface ToolUse {
  name: string
  /** short human summary, e.g. a file path or command */
  detail?: string
  /** absolute path when the tool touched a file */
  file?: string
  line?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  /** which role wrote an assistant message (default dev), or which role a user message was addressed to */
  author?: RoleId
  text: string
  at: number
  tools?: ToolUse[]
  error?: string
  stopped?: boolean
  /** attached IDE context (selection, file) shown as chips */
  context?: ContextItem[]
  /** links this message to a review run */
  reviewId?: string
  attachments?: Attachment[]
  quote?: Quote
}

export interface ContextItem {
  kind: 'selection' | 'file' | 'text'
  label: string
  path?: string
  startLine?: number
  endLine?: number
  text?: string
  language?: string
}

export interface Chat {
  id: string
  projectId: string
  title: string
  /** provider-side session per role (claude-cli --resume) */
  sessions: Partial<Record<RoleId, string>>
  /** pinned chats stay at the left of the chat tabs */
  pinned?: boolean
  /** provider used for the dev role in this chat */
  providerId?: string
  messages: ChatMessage[]
  createdAt: number
  updatedAt: number
}

export type Verdict = 'pass' | 'concerns' | 'block' | 'ship' | 'fix' | 'discuss'

export interface RoleReport {
  role: RoleId
  status: 'queued' | 'running' | 'done' | 'error'
  verdict?: Verdict
  text: string
  at: number
}

export interface Review {
  id: string
  projectId: string
  chatId?: string
  at: number
  trigger: 'auto' | 'manual'
  /** the user request that led to the change */
  request: string
  files: string[]
  reports: Partial<Record<RoleId, RoleReport>>
  status: 'running' | 'done' | 'error'
}

export interface TreeEntry {
  name: string
  path: string
  dir: boolean
}

export interface GitInfo {
  isRepo: boolean
  branch?: string
  changed?: number
  remote?: string
}

/** Streamed from main to renderer while a chat turn runs. */
export type ChatEvent =
  | { type: 'start'; chatId: string; message: ChatMessage }
  | { type: 'delta'; chatId: string; messageId: string; text: string }
  | { type: 'tool'; chatId: string; messageId: string; tool: ToolUse }
  | { type: 'done'; chatId: string; message: ChatMessage; title: string }

/** Ask the IDE to reveal a location (from the AI via MCP, from chat links, from logs ...). */
export interface OpenRequest {
  path: string
  line?: number
  endLine?: number
  /** focus the editor (false when following the AI in the background) */
  focus?: boolean
}

export interface IdeContext {
  projectId?: string
  activeFile?: string
  cursorLine?: number
  selection?: { startLine: number; endLine: number; text: string }
  openFiles: string[]
}

export interface AppState {
  projects: Project[]
  settings: Settings
  platform: string
  homeDir: string
}

// ---------------- P1: run configurations, processes, logs ----------------
export type RunGroup = 'Setup' | 'Run' | 'Build' | 'Test' | 'Maven' | 'Gradle' | 'Scripts' | 'Docker' | 'Custom'

export interface RunConfig {
  id: string
  name: string
  group: RunGroup
  /** service = long-running (server, watcher); task = runs to completion (build, test, install) */
  kind: 'service' | 'task'
  command: string
  /** relative to the project root ('' = root) */
  cwd: string
  env?: Record<string, string>
  /** auto-detected (regenerated on every scan) vs saved by the user */
  detected: boolean
  /** one-line explanation shown under the name */
  hint?: string
  /** the obvious "play" action for this project */
  primary?: boolean
  /** which debugger can run it (set by the main process) */
  debug?: 'python' | 'node' | 'java'
}

export type RunStatus = 'running' | 'exited' | 'failed' | 'stopped'

export interface RunState {
  /** run id: config id, or `log:<path>` for a tailed log file */
  id: string
  projectId: string
  name: string
  kind: 'service' | 'task' | 'log'
  command?: string
  status: RunStatus
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  /** http URLs seen in the output (e.g. http://localhost:8080) */
  urls: string[]
  lineCount: number
}

export interface ProjectRunSettings {
  /** user-saved run configurations (detected ones are not stored) */
  configs: RunConfig[]
  /** log files to tail in the Run panel (absolute or project-relative) */
  logFiles: string[]
  /** extra env for every run in this project */
  env: Record<string, string>
}

// ---------------- P1: language intelligence ----------------
export type LspLang = 'python' | 'typescript' | 'java' | 'kotlin'
export type LspState = 'off' | 'starting' | 'ready' | 'indexing' | 'needs-setup' | 'installing' | 'error'

export interface LspStatus {
  root: string
  lang: LspLang
  state: LspState
  message?: string
  /** 0-100 while installing / indexing */
  progress?: number
}

export interface Diagnostic {
  path: string
  line: number
  column: number
  endLine: number
  endColumn: number
  severity: 'error' | 'warning' | 'info' | 'hint'
  message: string
  source?: string
  code?: string
}

export interface HierarchyItem {
  name: string
  detail?: string
  kind: number
  path: string
  line: number
  column: number
  /** raw LSP item, passed back for the next expansion */
  raw: unknown
}

// ---------------- P2: debugging ----------------
export interface Breakpoint {
  id: string
  path: string
  line: number
  enabled: boolean
  /** only stop when this expression is true */
  condition?: string
  /** logpoint: print this message ({expr} interpolated) instead of stopping */
  logMessage?: string
  /** snapshot point: capture stack + variables, then continue automatically */
  snapshot?: boolean
  /** set by the adapter: false when the line could not be bound */
  verified?: boolean
}

export interface StackFrame { id: number; name: string; path?: string; line: number; column: number; presentationHint?: string }
export interface DebugVariable { name: string; value: string; type?: string; ref: number; children?: DebugVariable[] }
export interface DebugScope { name: string; ref: number; expensive?: boolean; variables?: DebugVariable[] }

export interface DebugSessionState {
  id: string
  projectId: string
  name: string
  lang: 'python' | 'node' | 'java'
  status: 'starting' | 'running' | 'stopped' | 'ended'
  /** where execution is paused */
  stopped?: { threadId: number; reason: string; description?: string; frames: StackFrame[] }
  threads: { id: number; name: string }[]
  /** the Run panel entry that shows this session's output */
  runId: string
  error?: string
}

export interface Snapshot {
  id: string
  sessionId: string
  at: number
  path: string
  line: number
  frames: StackFrame[]
  /** top frame scopes with variables (2 levels deep) */
  scopes: DebugScope[]
}

// ---------------- P2: git ----------------
export interface GitFileChange {
  path: string
  /** for renames */
  from?: string
  /** M A D R ? U (unmerged) */
  index: string
  work: string
}

export interface GitStatus {
  isRepo: boolean
  branch?: string
  upstream?: string
  ahead: number
  behind: number
  staged: GitFileChange[]
  unstaged: GitFileChange[]
  conflicts: GitFileChange[]
  /** HEAD has no commits yet */
  empty?: boolean
}

export interface GitCommit { hash: string; short: string; author: string; date: number; subject: string; refs?: string }
export interface GitBranch { name: string; current: boolean; remote: boolean; upstream?: string; lastCommit?: number }

// ---------------- P2: GitHub / Bitbucket ----------------
export type HostKind = 'github' | 'bitbucket'
export interface RemoteRepo { host: HostKind; owner: string; repo: string; webUrl: string }

export interface PullRequest {
  id: number
  number: number
  title: string
  author: string
  state: 'open' | 'merged' | 'closed' | 'declined' | 'draft'
  source: string
  target: string
  url: string
  updatedAt: number
  checks?: 'success' | 'failure' | 'pending' | 'none'
}

export interface CiRun {
  id: string
  name: string
  branch: string
  status: 'queued' | 'running' | 'success' | 'failure' | 'cancelled' | 'skipped'
  url: string
  startedAt: number
  durationSec?: number
  commit?: string
  title?: string
}

export interface CiJob { id: string; name: string; status: CiRun['status']; url?: string }

export interface AccountStatus { host: HostKind; connected: boolean; user?: string; source?: 'token' | 'git-credential' | 'gh-cli'; error?: string }

// ---------------- P3: databases (remote connections) ----------------
export type DbKind = 'postgres' | 'mysql' | 'oracle' | 'sqlserver'

export interface DbConnection {
  id: string
  name: string
  kind: DbKind
  host: string
  port: number
  database: string
  user: string
  /** never sent to the renderer; `hasPassword` tells the UI one is saved */
  hasPassword?: boolean
  ssl?: boolean
  /** Oracle: service name (default) or SID */
  oracleSid?: boolean
  /** read-only: block INSERT/UPDATE/DELETE/DDL from openxpy (recommended for production) */
  readOnly?: boolean
  /** where it was found when auto-detected, e.g. ".env (DATABASE_URL)" */
  source?: string
}

export interface DbColumn { name: string; type: string; nullable?: boolean; pk?: boolean; default?: string }
export interface DbTable { schema: string; name: string; kind: 'table' | 'view'; columns?: DbColumn[] }

export interface DbResult {
  columns: string[]
  rows: unknown[][]
  rowCount: number
  /** rows affected by INSERT/UPDATE/DELETE */
  affected?: number
  truncated?: boolean
  ms: number
  command?: string
}

// ---------------- P3: API tester ----------------
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'

export interface ApiParam { name: string; in: 'path' | 'query' | 'header'; type?: string; required?: boolean }

export interface ApiEndpoint {
  id: string
  method: HttpMethod
  path: string
  /** e.g. Spring, FastAPI, Flask, Express, NestJS, Ktor, Django */
  framework: string
  file: string
  line: number
  handler?: string
  params: ApiParam[]
  /** JSON skeleton built from the request DTO / model, with placeholder values to fill in */
  bodyTemplate?: string
  bodyType?: string
}

export interface ApiRequest {
  id: string
  name: string
  method: HttpMethod
  url: string
  headers: { key: string; value: string; on: boolean }[]
  query: { key: string; value: string; on: boolean }[]
  body: string
  bodyKind: 'json' | 'text' | 'form' | 'none'
  auth?: { kind: 'none' | 'bearer' | 'basic'; token?: string; user?: string; pass?: string }
  endpointId?: string
}

export interface ApiResponse {
  status: number
  statusText: string
  ms: number
  size: number
  headers: [string, string][]
  body: string
  contentType: string
  error?: string
}

// ---------------- P4: architecture graph & request flow ----------------
export type Layer = 'ui' | 'api' | 'service' | 'data' | 'db' | 'external' | 'config' | 'other' | 'test'

export interface ArchFile { id: string; rel: string; path: string; layer: Layer; module: string; lines: number; endpoints: number }
export interface ArchModule { id: string; name: string; dir: string; layer: Layer; files: string[]; endpoints: number; lines: number }
export interface ArchTable { name: string; ops: string[]; files: string[] }
export interface ArchEdge { from: string; to: string; count: number; kind: 'import' | 'http' | 'sql' }

export interface ArchGraph {
  root: string
  files: ArchFile[]
  modules: ArchModule[]
  tables: ArchTable[]
  /** module-level edges (module id → module id or table:<name>) */
  edges: ArchEdge[]
  /** file-level edges (file id → file id or table:<name>) */
  fileEdges: ArchEdge[]
  stats: { files: number; lines: number; languages: string[]; endpoints: number; ms: number }
}

export interface FlowNode {
  id: string
  kind: 'ui' | 'http' | 'function' | 'db' | 'external'
  layer: Layer
  label: string
  /** class / module the function lives in, or SQL ops for tables */
  detail?: string
  path?: string
  line?: number
}
export interface FlowEdge { from: string; to: string; label?: string }
export interface RequestFlow {
  title: string
  start: { method?: string; path?: string; file?: string; line?: number }
  nodes: FlowNode[]
  edges: FlowEdge[]
  /** things the static analysis could not resolve (shown as hints, sent to AI on "Complete with AI") */
  gaps: string[]
}

// ---------------- P5: plugins ----------------
export interface PluginRole { id: string; name: string; tagline?: string; prompt: string; reviewer?: boolean; color?: string; icon?: string }
export interface PluginCommand { id: string; title: string; command: string; context?: ('palette' | 'editor' | 'file')[]; when?: string }
export interface PluginRunConfig { name: string; command: string; kind?: 'service' | 'task'; group?: RunGroup; cwd?: string; hint?: string; when?: string }
export interface PluginTheme { id: string; name: string; base: 'dark' | 'light'; colors: Record<string, string> }
export interface PluginManifest {
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  contributes?: {
    roles?: PluginRole[]
    commands?: PluginCommand[]
    runConfigs?: PluginRunConfig[]
    /** same shape as Claude Code's mcpServers config */
    mcpServers?: Record<string, unknown>
    prompts?: { title: string; text: string }[]
    themes?: PluginTheme[]
  }
}
export interface PluginInfo {
  id: string
  scope: 'global' | 'project'
  projectId?: string
  dir: string
  manifest: PluginManifest
  enabled: boolean
  errors: string[]
}

// ---------------- chat attachments & quotes ----------------
export type AttachmentKind = 'image' | 'pdf' | 'text' | 'office' | 'other'
export interface Attachment { id: string; name: string; kind: AttachmentKind; mediaType: string; size: number; path: string }
export interface Quote { text: string; role: 'user' | 'assistant'; at: number }
