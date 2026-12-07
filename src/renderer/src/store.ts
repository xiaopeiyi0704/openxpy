import { create } from 'zustand'
import type { Attachment, ChatMessage, Quote, PluginInfo, ApiEndpoint, ApiRequest, DbConnection, Breakpoint, Chat, ChatEvent, ContextItem, DebugSessionState, Diagnostic, GitStatus, LspStatus, Project, Review, RunConfig, RunState, Settings, Snapshot } from '@shared/types'
import { ensureModel, isDirty, saveModel, disposeModel, reloadIfClean, canon } from './monaco'
import { applyKeybindings } from './keys'

export interface DiffSpec { file: string; leftText: string; leftLabel: string; rightText?: string; rightLabel: string }
export interface Tab { path: string; name: string; binary?: boolean; tooLarge?: boolean; diff?: DiffSpec; kind?: 'sql' | 'api' | 'arch' | 'flow'; connId?: string; reqId?: string; flowTarget?: FlowTarget }
export interface UiRole { id: string; name: string; tagline: string; reviewer: boolean; builtin: boolean; color?: string; icon?: string; plugin?: string }
export interface FlowTarget { method?: string; path?: string; file?: string; line?: number }
export interface Reveal { path: string; line?: number; endLine?: number; focus?: boolean; nonce: number }
export type BottomTab = 'run' | 'debug' | 'terminal' | 'problems' | 'hierarchy' | 'ci' | 'reviews' | 'api'
export interface HierarchyReq { file: string; line: number; column: number; dir: 'incoming' | 'outgoing'; nonce: number }
export type Modal = null | 'settings' | 'addProject' | 'quickOpen' | 'commands' | 'openWhere'
export interface MenuItem { label: string; icon?: string; hint?: string; danger?: boolean; disabled?: boolean; action?: () => void; separator?: boolean; children?: MenuItem[] }

type ChatMeta = Omit<Chat, 'messages'>

interface State {
  ready: boolean
  platform: string
  homeDir: string
  settings: Settings
  projects: Project[]
  projectId: string | null

  // chat
  chats: ChatMeta[]
  /** chat tabs open in this project (pinned chats are always shown too) */
  chatTabs: string[]
  chat: Chat | null
  running: Record<string, boolean>
  composerContext: ContextItem[]
  /** files attached to the next message; `attaching` = uploads still being copied */
  composerAttachments: Attachment[]
  attaching: number
  composerQuote: Quote | null
  composerDraft: { text: string; nonce: number } | null

  // editor
  tabs: Tab[]
  activeTab: string | null
  reveal: Reveal | null
  dirty: Record<string, boolean>

  // layout
  showChat: boolean
  /** the chat list column left of the chat */
  showChatList: boolean
  showFiles: boolean
  showBottom: boolean
  bottomTab: BottomTab
  sizes: { chat: number; files: number; bottom: number; chatList: number }
  modal: Modal
  menu: { x: number; y: number; items: MenuItem[] } | null
  /** project switcher popover (anchored under the element that opened it) */
  projectMenu: { x: number; y: number } | null
  /** Settings is recording a new shortcut: global shortcuts pause */
  capturingKey: boolean
  /** API requests open in the bottom work area: their keys (in draftRequests) and the one showing */
  apiTabs: { key: string; method: string; name: string }[]
  apiActive: string | null
  /** "open in this window or a new one?" — the project waiting for the answer */
  openWhere: { projectId: string; name: string } | null
  /** Git panel history limited to one file (null = whole repo) */
  gitHistoryFile: string | null
  toast: { text: string; kind: 'info' | 'error'; nonce: number } | null
  treeNonce: number
  rightTab: 'files' | 'search' | 'git' | 'db' | 'api'

  reviews: Review[]

  // P1
  runConfigs: RunConfig[]
  runs: Record<string, RunState>
  activeRun: string | null
  /** bumps when run output arrives (output itself lives in runOutputs, outside React state) */
  runTick: number
  diagnostics: Record<string, Diagnostic[]>
  lspStatus: Record<string, LspStatus>
  hierarchy: HierarchyReq | null
  runDialog: { config?: RunConfig } | null

  // P2
  breakpoints: Breakpoint[]
  debugSessions: Record<string, DebugSessionState>
  activeDebug: string | null
  /** frame shown in the editor / variables view */
  selectedFrame: { sessionId: string; frameId: number } | null
  snapshots: Snapshot[]
  gitStatus: GitStatus | null
  bpDialog: { path: string; line: number; kind: 'condition' | 'log' } | null

  // P3
  dbConns: DbConnection[]
  dbSuggestions: (DbConnection & { password?: string })[]
  dbDialog: { conn?: DbConnection & { password?: string } } | null
  endpoints: ApiEndpoint[]
  roles: UiRole[]
  plugins: PluginInfo[]
  update: { version: string } | null
  apiRequests: ApiRequest[]
  apiHistory: (ApiRequest & { at: number; status: number })[]
}

const persisted = (() => {
  try { return JSON.parse(localStorage.getItem('openxpy.ui') || '{}') } catch { return {} }
})()

export const useStore = create<State>(() => ({
  ready: false,
  platform: 'win32',
  homeDir: '',
  settings: {} as Settings,
  projects: [],
  projectId: null,
  chats: [],
  chatTabs: [],
  chat: null,
  running: {},
  composerContext: [],
  composerAttachments: [],
  attaching: 0,
  composerQuote: null,
  composerDraft: null,
  tabs: [],
  activeTab: null,
  reveal: null,
  dirty: {},
  showChat: persisted.showChat ?? true,
  showChatList: persisted.showChatList ?? true,
  showFiles: persisted.showFiles ?? true,
  showBottom: persisted.showBottom ?? true,
  bottomTab: 'run',
  sizes: { chat: 440, files: 300, bottom: 240, chatList: 220, ...(persisted.sizes || {}) },
  modal: null,
  menu: null,
  toast: null,
  projectMenu: null,
  capturingKey: false,
  apiTabs: [],
  apiActive: null,
  openWhere: null,
  gitHistoryFile: null,
  treeNonce: 0,
  rightTab: 'files',
  reviews: [],
  runConfigs: [],
  runs: {},
  activeRun: null,
  runTick: 0,
  diagnostics: {},
  lspStatus: {},
  hierarchy: null,
  runDialog: null,
  breakpoints: [],
  debugSessions: {},
  activeDebug: null,
  selectedFrame: null,
  snapshots: [],
  gitStatus: null,
  bpDialog: null,
  dbConns: [],
  dbSuggestions: [],
  dbDialog: null,
  endpoints: [],
  roles: [],
  plugins: [],
  update: null,
  apiRequests: [],
  apiHistory: []
}))

const set = useStore.setState
const get = useStore.getState

useStore.subscribe((s, prev) => {
  if (s.sizes !== prev.sizes || s.showChat !== prev.showChat || s.showChatList !== prev.showChatList || s.showFiles !== prev.showFiles || s.showBottom !== prev.showBottom) {
    localStorage.setItem('openxpy.ui', JSON.stringify({ sizes: s.sizes, showChat: s.showChat, showChatList: s.showChatList, showFiles: s.showFiles, showBottom: s.showBottom }))
  }
  if (s.projectId !== prev.projectId && s.projectId) localStorage.setItem('openxpy.project', s.projectId)
})

export const activeProject = (s: State = get()) => s.projects.find((p) => p.id === s.projectId) || null

export function toast(text: string, kind: 'info' | 'error' = 'info'): void {
  set({ toast: { text, kind, nonce: Date.now() } })
}

// ---------- boot ----------
export async function boot(): Promise<void> {
  const st = await window.api.state()
  const wanted = new URLSearchParams(location.search).get('project')
  const last = localStorage.getItem('openxpy.project')
  const open = st.projects.filter((p) => !p.closed)
  const projectId = st.projects.find((p) => p.id === wanted)?.id || open.find((p) => p.id === last)?.id || open[0]?.id || null
  applyKeybindings(st.settings.keybindings)
  set({ ready: true, platform: st.platform, homeDir: st.homeDir, settings: st.settings, projects: st.projects })
  if (projectId) await selectProject(projectId)

  window.api.onChatEvent(onChatEvent)
  window.api.onChatRunning(({ chatId, running }) => set((s) => ({ running: { ...s.running, [chatId]: running } })))
  window.api.onChatError(({ error }) => toast(error, 'error'))
  window.api.onReviewUpdate((r) => {
    if (r.projectId !== get().projectId) return
    set((s) => {
      const i = s.reviews.findIndex((x) => x.id === r.id)
      const reviews = i >= 0 ? s.reviews.map((x) => (x.id === r.id ? r : x)) : [r, ...s.reviews]
      return { reviews }
    })
  })
  initRunEvents()
  initDebugEvents()
  window.api.onUpdate(({ version }) => set({ update: { version } }))
  window.api.onOpenProject(async ({ projectId }) => { set({ projects: (await window.api.state()).projects }); await selectProject(projectId) })
  // another window opened / closed a project → keep this window's list current
  window.addEventListener('focus', async () => set({ projects: (await window.api.state()).projects }))
  window.api.onShowFlow(({ projectId, target }) => { if (projectId === get().projectId) openFlow(target) })
  window.api.onLspFilesChanged(() => { for (const t of get().tabs) void reloadIfClean(t.path) })
  window.api.onIdeOpen((r) => {
    const p = activeProject()
    if (!p || !canon(r.path).toLowerCase().startsWith(canon(p.path).toLowerCase())) return
    if (get().settings.followAi || r.focus) void openFile(r.path, r.line, r.endLine, r.focus)
  })
}

// ---------- projects ----------
export async function selectProject(id: string): Promise<void> {
  if (get().projectId === id) return
  localStorage.setItem('openxpy.project', id)
  // close editors of the previous project (keeping unsaved ones would be surprising across projects)
  for (const t of get().tabs) if (!isDirty(t.path)) disposeModel(t.path)
  set({ projectId: id, tabs: [], activeTab: null, chat: null, chats: [], composerContext: [], composerAttachments: [], composerQuote: null, reviews: [], apiTabs: [], apiActive: null, treeNonce: Date.now() })
  const [chats, reviews] = await Promise.all([window.api.listChats(id), window.api.listReviews(id)])
  set({ chats, reviews })
  loadChatTabs()
  void refreshRuns()
  void refreshDebug()
  void refreshGit()
  void refreshDb()
  void loadApiState()
  void refreshPlugins()
  const first = visibleChatTabs()[0] || chats[0]
  if (first) await openChat(first.id)
  else await newChat()
}

export const openProjects = (s: State = get()) => s.projects.filter((p) => !p.closed)

export async function addProjectFromFolder(dir?: string | null): Promise<void> {
  const folder = dir ?? (await window.api.pickFolder())
  if (!folder) return
  const p = await window.api.addProject(folder)
  set((s) => ({ projects: s.projects.some((x) => x.id === p.id) ? s.projects.map((x) => (x.id === p.id ? p : x)) : [...s.projects, p], modal: null }))
  askWhereToOpen(p.id)
}

/** Open a project: straight here when this window is empty or already shows it, otherwise ask "this window or a new one?". */
export function askWhereToOpen(id: string): void {
  const p = get().projects.find((x) => x.id === id)
  if (!p) return
  if (!get().projectId || get().projectId === id) { void openProjectHere(id); return }
  set({ openWhere: { projectId: id, name: p.name }, modal: 'openWhere', projectMenu: null })
}
export async function openProjectHere(id: string): Promise<void> {
  const p = get().projects.find((x) => x.id === id)
  if (p?.closed) await reopenProject(id)
  set({ modal: null, openWhere: null, projectMenu: null })
  await selectProject(id)
}
export async function openProjectInNewWindow(id: string): Promise<void> {
  const p = get().projects.find((x) => x.id === id)
  if (p?.closed) await reopenProject(id)
  set({ modal: null, openWhere: null, projectMenu: null })
  await window.api.newWindow(id)
}
async function reopenProject(id: string): Promise<void> {
  const np = await window.api.setProjectClosed(id, false)
  if (np) set((s) => ({ projects: s.projects.map((x) => (x.id === id ? np : x)) }))
}

/** Close a project: it leaves the open list (its chats stay and come back when reopened). */
export async function closeProject(id: string): Promise<void> {
  const np = await window.api.setProjectClosed(id, true)
  if (np) set((s) => ({ projects: s.projects.map((x) => (x.id === id ? np : x)) }))
  if (get().projectId !== id) return
  const next = openProjects()[0]
  for (const t of get().tabs) if (!isDirty(t.path)) disposeModel(t.path)
  if (next) { set({ projectId: null }); await selectProject(next.id) }
  else set({ projectId: null, tabs: [], activeTab: null, chat: null, chats: [], chatTabs: [], reviews: [] })
}

export function showProjectMenu(el: HTMLElement): void {
  const r = el.getBoundingClientRect()
  set({ projectMenu: { x: r.left, y: r.bottom + 4 } })
}

/** Light ⇄ dark. */
export function toggleTheme(): void {
  const s = get().settings
  void saveSettings({ ...s, theme: s.theme === 'light' ? 'dark' : 'light' })
}

// ---------- git from a file (right-click menus) ----------
export function gitMenuItems(file: string, line?: number): MenuItem[] {
  const p = activeProject()
  if (!p) return []
  return [
    { label: 'Show changes (vs last commit)', icon: 'diff', action: () => void openDiff(file) },
    { label: 'File history', icon: 'history', action: () => showFileHistory(file) },
    ...(line ? [{ label: 'Who changed this line', icon: 'person', action: () => void blameLine(file, line) }] : []),
    { separator: true, label: '' },
    { label: 'Git status (all changes)', icon: 'source-control', action: () => { set({ showFiles: true, rightTab: 'git', gitHistoryFile: null }); void refreshGit() } },
    { label: 'Project history', icon: 'git-commit', action: () => set({ showFiles: true, rightTab: 'git', gitHistoryFile: '' }) }
  ]
}
/** Git panel → History, limited to one file ('' = the whole project). */
export function showFileHistory(file: string): void {
  set({ showFiles: true, rightTab: 'git', gitHistoryFile: file })
}
async function blameLine(file: string, line: number): Promise<void> {
  const p = activeProject()
  if (!p) return
  const b = await window.api.gitBlameLine(p.path, file, line)
  if (!b) { toast('No git history for this line (not committed yet?)'); return }
  if (/^0+$/.test(b.hash)) { toast(`Line ${line}: changed by you, not committed yet`); return }
  toast(`Line ${line}: ${b.author}, ${new Date(b.date).toLocaleDateString()} — "${b.subject}" (${b.hash.slice(0, 7)})`)
}

export async function removeProject(id: string): Promise<void> {
  await window.api.removeProject(id)
  const projects = get().projects.filter((p) => p.id !== id)
  set({ projects })
  if (get().projectId === id) {
    set({ projectId: null })
    if (projects[0]) await selectProject(projects[0].id)
  }
}

export async function saveSettings(s: Settings): Promise<void> {
  const saved = await window.api.saveSettings(s)
  applyKeybindings(saved.keybindings)
  set({ settings: saved })
}

// ---------- chat ----------
const tabsKey = () => `openxpy.chatTabs.${get().projectId}`
function saveChatTabs(tabs: string[]): void {
  set({ chatTabs: tabs })
  localStorage.setItem(tabsKey(), JSON.stringify(tabs))
}
/** restore the open chat tabs of the current project (only chats that still exist) */
export function loadChatTabs(): void {
  let saved: string[] = []
  try { saved = JSON.parse(localStorage.getItem(tabsKey()) || '[]') } catch { /* fresh */ }
  const ids = new Set(get().chats.map((c) => c.id))
  set({ chatTabs: saved.filter((id) => ids.has(id)) })
}

export async function openChat(id: string): Promise<void> {
  const c = await window.api.getChat(id)
  if (!c) return
  const { running, ...chat } = c
  set((s) => ({ chat, running: { ...s.running, [id]: running } }))
  if (!get().chatTabs.includes(id)) saveChatTabs([...get().chatTabs, id])
}

export async function newChat(): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  const current = get().chat
  if (current && current.projectId === pid && !current.messages.length) { if (!get().chatTabs.includes(current.id)) saveChatTabs([...get().chatTabs, current.id]); return } // reuse the empty one
  const chat = await window.api.createChat(pid)
  set((s) => ({ chat, chats: [chat, ...s.chats] }))
  saveChatTabs([...get().chatTabs, chat.id])
}

/** Close a chat tab (the chat is kept — reopen it from "All chats"). */
export async function closeChatTab(id: string): Promise<void> {
  const tabs = get().chatTabs
  const i = tabs.indexOf(id)
  const rest = tabs.filter((x) => x !== id)
  saveChatTabs(rest)
  if (get().chat?.id === id) {
    // the active chat is always shown, so leave it out when choosing which tab to show next
    const visible = visibleChatTabs({ ...get(), chat: null }).filter((c) => c.id !== id)
    const next = visible[Math.min(Math.max(i, 0), visible.length - 1)]
    if (next) await openChat(next.id)
    else { set({ chat: null }); await newChat() }
  }
}

export async function deleteChat(id: string): Promise<void> {
  await window.api.deleteChat(id)
  set((s) => ({ chats: s.chats.filter((c) => c.id !== id) }))
  saveChatTabs(get().chatTabs.filter((x) => x !== id))
  if (get().chat?.id === id) {
    set({ chat: null })
    const next = visibleChatTabs()[0] || get().chats[0]
    if (next) await openChat(next.id)
    else await newChat()
  }
}

export async function updateChat(id: string, patch: { title?: string; pinned?: boolean }): Promise<void> {
  const meta = await window.api.updateChat(id, patch)
  if (!meta) return
  set((s) => ({ chats: s.chats.map((c) => (c.id === id ? { ...c, ...meta } : c)), chat: s.chat?.id === id ? { ...s.chat, ...meta } : s.chat }))
}

/** what the tab bar shows: pinned chats first, then the open tabs, the active chat always included */
export function visibleChatTabs(s: State = get()): ChatMeta[] {
  const byId = new Map(s.chats.map((c) => [c.id, c]))
  if (s.chat && !byId.has(s.chat.id)) byId.set(s.chat.id, s.chat)
  const pinned = s.chats.filter((c) => c.pinned)
  const open = s.chatTabs.map((id) => byId.get(id)).filter((c): c is ChatMeta => !!c && !c.pinned)
  if (s.chat && !s.chat.pinned && !open.some((c) => c.id === s.chat!.id)) open.push(s.chat)
  return [...pinned, ...open]
}

export async function send(text: string): Promise<void> {
  const { chat, composerContext, composerAttachments, composerQuote, attaching } = get()
  if (!chat || attaching || (!text.trim() && !composerAttachments.length)) return
  set({ composerContext: [], composerAttachments: [], composerQuote: null })
  const extras = composerAttachments.length || composerQuote ? { attachments: composerAttachments.length ? composerAttachments : undefined, quote: composerQuote || undefined } : undefined
  await window.api.send(chat.id, text, composerContext.length ? composerContext : undefined, extras)
}

// ---------- attachments & quotes ----------
const fileToBase64 = (f: Blob): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''))
  r.onerror = () => reject(r.error)
  r.readAsDataURL(f)
})

/** Attach dropped / pasted files. Files with a path on disk are copied by main; pasted data (screenshots) is uploaded. */
export async function attachFiles(files: File[]): Promise<void> {
  if (!files.length) return
  set((s) => ({ attaching: s.attaching + files.length, showChat: true }))
  for (const f of files) {
    try {
      const p = window.api.pathForFile(f)
      let att: Attachment[]
      if (p) att = await window.api.attachPaths([p])
      else {
        const ext = (f.type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/\W.*$/, '')
        const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '-')
        const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${stamp}.${ext}`
        att = [await window.api.attachData(name, await fileToBase64(f))]
      }
      set((s) => ({ composerAttachments: [...s.composerAttachments, ...att] }))
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      set((s) => ({ attaching: s.attaching - 1 }))
    }
  }
}

export async function pickAttachments(): Promise<void> {
  try {
    const att = await window.api.pickAttachments()
    if (att.length) set((s) => ({ composerAttachments: [...s.composerAttachments, ...att] }))
  } catch (e) { toast((e as Error).message, 'error') }
}

export function removeAttachment(id: string): void {
  set((s) => ({ composerAttachments: s.composerAttachments.filter((a) => a.id !== id) }))
}

export function quoteMessage(m: ChatMessage, text = m.text): void {
  set({ composerQuote: { text: text.trim().slice(0, 4000), role: m.role, at: m.at }, showChat: true })
  window.dispatchEvent(new Event('openxpy:focus-composer'))
}

function onChatEvent(e: ChatEvent): void {
  const s = get()
  // keep chat list titles fresh
  if (e.type === 'done') set({ chats: s.chats.map((c) => (c.id === e.chatId ? { ...c, title: e.title, updatedAt: Date.now() } : c)) })
  if (e.type === 'tool' && e.tool.file && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.tool.name)) {
    // the AI changed a file: refresh it if open, and follow it if enabled
    setTimeout(() => void reloadIfClean(e.tool.file!), 300)
    refreshGitSoon()
  }
  if (e.type === 'done') { for (const t of s.tabs) void reloadIfClean(t.path); refreshGitSoon() }
  if (!s.chat || s.chat.id !== e.chatId) return
  const msgs = s.chat.messages
  let messages = msgs
  if (e.type === 'start') messages = msgs.some((m) => m.id === e.message.id) ? msgs : [...msgs, e.message]
  else if (e.type === 'delta') messages = msgs.map((m) => (m.id === e.messageId ? { ...m, text: m.text + e.text } : m))
  else if (e.type === 'tool') messages = msgs.map((m) => (m.id === e.messageId ? { ...m, tools: [...(m.tools || []), e.tool] } : m))
  else if (e.type === 'done') messages = msgs.some((m) => m.id === e.message.id) ? msgs.map((m) => (m.id === e.message.id ? e.message : m)) : [...msgs, e.message]
  set({ chat: { ...s.chat, messages, ...(e.type === 'done' ? { title: e.title } : {}) } })
}

export function addContext(item: ContextItem): void {
  set((s) => ({ composerContext: [...s.composerContext.filter((c) => !(c.path === item.path && c.startLine === item.startLine && c.kind === item.kind)), item], showChat: true }))
}

/** Put text in the composer (e.g. from a right-click action), optionally sending it right away. */
export function draft(text: string): void {
  set({ composerDraft: { text, nonce: Date.now() }, showChat: true })
}

// ---------- runs ----------
/** run id -> output lines (kept outside React state for speed) */
export const runOutputs = new Map<string, string[]>()
const MAX_UI_LINES = 20_000

export async function refreshRuns(): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  const [configs, runs] = await Promise.all([window.api.runConfigs(pid), window.api.listRuns(pid)])
  for (const r of runs) if (!runOutputs.has(r.id)) runOutputs.set(r.id, await window.api.runOutput(r.id))
  set({ runConfigs: configs, runs: Object.fromEntries(runs.map((r) => [r.id, r])), runTick: Date.now() })
}

export async function startRun(cfg: RunConfig): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  runOutputs.set(cfg.id, [])
  set({ activeRun: cfg.id, showBottom: true, bottomTab: 'run' })
  await window.api.startRun(pid, cfg.id)
}

export function stopRun(id: string): void { void window.api.stopRun(id) }

export const isRunning = (id: string) => get().runs[id]?.status === 'running'

function initRunEvents(): void {
  window.api.onRunOutput(({ id, lines }) => {
    const buf = runOutputs.get(id) || []
    buf.push(...lines)
    if (buf.length > MAX_UI_LINES) buf.splice(0, buf.length - MAX_UI_LINES)
    runOutputs.set(id, buf)
    set({ runTick: Date.now() })
  })
  window.api.onRunReset(({ id }) => { runOutputs.set(id, []); set({ runTick: Date.now() }) })
  window.api.onRunState((r) => {
    if (r.projectId !== get().projectId) return
    const was = get().runs[r.id]?.status
    set((s) => ({ runs: { ...s.runs, [r.id]: r } }))
    // a finished task (install, build) can change what is runnable (venv created, node_modules installed …)
    if (r.kind === 'task' && was === 'running' && r.status !== 'running') void refreshRuns()
  })
  window.api.onRunRemoved(({ id }) => {
    runOutputs.delete(id)
    set((s) => { const runs = { ...s.runs }; delete runs[id]; return { runs, activeRun: s.activeRun === id ? null : s.activeRun } })
  })
  window.api.onRunFocus(({ id }) => set({ activeRun: id, showBottom: true, bottomTab: 'run' }))
}

/** Open a bottom-panel tool, or close the panel when that tool is already showing. */
export function togglePanel(tab: BottomTab): void {
  const s = get()
  if (s.showBottom && s.bottomTab === tab) set({ showBottom: false })
  else set({ showBottom: true, bottomTab: tab })
}

export function showHierarchy(file: string, line: number, column: number, dir: 'incoming' | 'outgoing' = 'incoming'): void {
  set({ hierarchy: { file, line, column, dir, nonce: Date.now() }, showBottom: true, bottomTab: 'hierarchy' })
}

// ---------- debugging ----------
export async function refreshDebug(): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  const [breakpoints, sessions, snapshots] = await Promise.all([window.api.breakpoints(pid), window.api.debugSessions(pid), window.api.snapshots(pid)])
  set({ breakpoints, snapshots, debugSessions: Object.fromEntries(sessions.map((x) => [x.id, x])) })
}

export async function startDebug(cfg: RunConfig): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  try {
    const st = await window.api.debugStart(pid, cfg.id)
    set((s) => ({ debugSessions: { ...s.debugSessions, [st.id]: st }, activeDebug: st.id, activeRun: st.runId, showBottom: true, bottomTab: 'debug' }))
  } catch (e) { toast((e as Error).message, 'error') }
}

export const activeSession = (s: State = get()): DebugSessionState | null =>
  (s.activeDebug && s.debugSessions[s.activeDebug]) || Object.values(s.debugSessions).find((x) => x.status !== 'ended') || null

export function debugControl(action: 'continue' | 'next' | 'stepIn' | 'stepOut' | 'pause' | 'stop' | 'restart'): void {
  const ses = activeSession()
  if (ses) void window.api.debugControl(ses.id, action)
}

const bpSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
export function breakpointsFor(file: string): Breakpoint[] { return get().breakpoints.filter((b) => bpSame(b.path, file)) }

async function saveFileBreakpoints(file: string, list: Breakpoint[]): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  set((s) => ({ breakpoints: [...s.breakpoints.filter((b) => !bpSame(b.path, file)), ...list] }))
  await window.api.setBreakpoints(pid, file, list)
}

/** Click in the gutter: add a breakpoint, or remove the one that is there. */
export function toggleBreakpoint(file: string, line: number): void {
  const list = breakpointsFor(file)
  const hit = list.find((b) => b.line === line)
  void saveFileBreakpoints(file, hit ? list.filter((b) => b !== hit) : [...list, { id: '', path: file, line, enabled: true }])
}

export function upsertBreakpoint(file: string, line: number, patch: Partial<Breakpoint>): void {
  const list = breakpointsFor(file)
  const hit = list.find((b) => b.line === line)
  const next = hit ? list.map((b) => (b === hit ? { ...b, ...patch } : b)) : [...list, { id: '', path: file, line, enabled: true, ...patch }]
  void saveFileBreakpoints(file, next)
}

export function removeBreakpoint(file: string, line: number): void {
  void saveFileBreakpoints(file, breakpointsFor(file).filter((b) => b.line !== line))
}

/** Keep breakpoints on the right lines while the user edits above them. */
export function shiftBreakpoints(file: string, fromLine: number, delta: number): void {
  if (!delta) return
  const list = breakpointsFor(file)
  if (!list.some((b) => b.line > fromLine)) return
  void saveFileBreakpoints(file, list.map((b) => (b.line > fromLine ? { ...b, line: Math.max(1, b.line + delta) } : b)))
}

function initDebugEvents(): void {
  window.api.onDebugState((st) => {
    if (st.projectId !== get().projectId) return
    const prev = get().debugSessions[st.id]
    set((s) => ({ debugSessions: { ...s.debugSessions, [st.id]: st }, activeDebug: st.status === 'ended' && s.activeDebug === st.id ? s.activeDebug : st.id }))
    if (st.stopped && (!prev?.stopped || prev.stopped.frames[0]?.id !== st.stopped.frames[0]?.id)) {
      set({ selectedFrame: { sessionId: st.id, frameId: st.stopped.frames[0]?.id }, showBottom: true, bottomTab: 'debug' })
    }
    if (!st.stopped && get().selectedFrame?.sessionId === st.id) set({ selectedFrame: null })
  })
  window.api.onBreakpoints(({ projectId, breakpoints }) => { if (projectId === get().projectId) set({ breakpoints }) })
  window.api.onSnapshot(({ projectId, snapshot }) => {
    if (projectId !== get().projectId) return
    set((s) => ({ snapshots: [snapshot, ...s.snapshots].slice(0, 200) }))
    toast(`📸 Snapshot captured at ${snapshot.path.split(/[\\/]/).pop()}:${snapshot.line}`)
  })
}

// ---------- git ----------
let gitTimer: ReturnType<typeof setTimeout> | null = null
export async function refreshGit(): Promise<void> {
  const p = activeProject()
  if (!p) return
  const st = await window.api.gitStatus(p.path).catch(() => null)
  set({ gitStatus: st })
}
/** coalesce bursts (saves, AI edits) into one refresh */
export function refreshGitSoon(): void {
  if (gitTimer) clearTimeout(gitTimer)
  gitTimer = setTimeout(() => { gitTimer = null; void refreshGit() }, 400)
}

/** Open a side-by-side diff (left = HEAD or a commit, right = working copy or a commit). */
export async function openDiff(file: string, opts: { leftRev?: string; rightRev?: string; title?: string } = {}): Promise<void> {
  const p = activeProject()
  if (!p) return
  const leftRev = opts.leftRev || 'HEAD'
  const leftText = await window.api.gitShow(p.path, leftRev, file)
  const rightText = opts.rightRev ? await window.api.gitShow(p.path, opts.rightRev, file) : undefined
  const key = `diff:${opts.rightRev || 'work'}:${file}`
  const name = (opts.title || file.split(/[\\/]/).pop()) + (opts.rightRev ? ` (${opts.rightRev.slice(0, 7)})` : ' ↔ HEAD')
  const diff: DiffSpec = { file, leftText, leftLabel: leftRev.slice(0, 7), rightText, rightLabel: opts.rightRev ? opts.rightRev.slice(0, 7) : 'Working copy' }
  const tabs = get().tabs.filter((t) => t.path !== key)
  set({ tabs: [...tabs, { path: key, name, diff }], activeTab: key })
}

// ---------- databases ----------
export async function refreshDb(): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  const [dbConns, dbSuggestions] = await Promise.all([window.api.dbList(pid), window.api.dbDetect(pid).catch(() => [])])
  set({ dbConns, dbSuggestions })
}

/** initial text for consoles opened from a table / the AI (read once by the console) */
export const consoleInit = new Map<string, { sql: string; run?: boolean }>()
let consoleSeq = 1
export function openSqlConsole(connId: string, sql = '', run = false): void {
  const conn = get().dbConns.find((c) => c.id === connId)
  if (!conn) return
  const path = `sql:${connId}:${consoleSeq++}`
  consoleInit.set(path, { sql, run })
  set((s) => ({ tabs: [...s.tabs, { path, name: `${conn.name}`, kind: 'sql', connId }], activeTab: path }))
}

// ---------- plugins ----------
export async function refreshPlugins(): Promise<void> {
  const pid = get().projectId || undefined
  const [plugins, roles] = await Promise.all([window.api.pluginsList(), window.api.roles(pid)])
  set({ plugins, roles })
}
/** enabled + valid plugins for the open project */
export function activePlugins(s: State = get()): PluginInfo[] {
  return s.plugins.filter((p) => p.enabled && !p.errors.length && (p.scope === 'global' || p.projectId === s.projectId))
}
export async function runPluginCommand(pluginId: string, commandId: string, vars: Record<string, string | undefined> = {}): Promise<void> {
  const pid = get().projectId
  if (!pid) return
  try { await window.api.pluginRun(pid, pluginId, commandId, vars); set({ showBottom: true, bottomTab: 'run' }) } catch (e) { toast((e as Error).message, 'error') }
}

// ---------- architecture & request flow ----------
export function openArchitecture(): void {
  const path = 'arch:'
  set((s) => ({ tabs: s.tabs.some((t) => t.path === path) ? s.tabs : [...s.tabs, { path, name: 'Architecture', kind: 'arch' }], activeTab: path }))
}
let flowSeq = 1
export function openFlow(target: FlowTarget, title?: string): void {
  const key = target.path ? `${target.method || ''} ${target.path}` : `${target.file}:${target.line}`
  const existing = get().tabs.find((t) => t.kind === 'flow' && JSON.stringify(t.flowTarget) === JSON.stringify(target))
  if (existing) { set({ activeTab: existing.path }); return }
  const path = `flow:${flowSeq++}`
  const name = title || (target.path ? key.trim() : (target.file || '').split(/[\\/]/).pop() + ':' + target.line)
  set((s) => ({ tabs: [...s.tabs, { path, name: `Flow: ${name}`, kind: 'flow', flowTarget: target }], activeTab: path }))
}

// ---------- API tester ----------
export async function loadApiState(): Promise<void> {
  const p = activeProject()
  if (!p) return
  const [st, endpoints] = await Promise.all([window.api.apiLoad(p.id), window.api.apiEndpoints(p.path).catch(() => [])])
  set({ apiRequests: st.requests, apiHistory: st.history, endpoints })
}
export async function refreshEndpoints(): Promise<void> {
  const p = activeProject()
  if (p) set({ endpoints: await window.api.apiEndpoints(p.path, true) })
}
function persistApi(): void {
  const p = activeProject()
  if (p) void window.api.apiSave(p.id, { requests: get().apiRequests, history: get().apiHistory })
}
export function upsertApiRequest(r: ApiRequest): void {
  set((s) => ({ apiRequests: s.apiRequests.some((x) => x.id === r.id) ? s.apiRequests.map((x) => (x.id === r.id ? r : x)) : [...s.apiRequests, r] }))
  persistApi()
}
export function deleteApiRequest(id: string): void {
  set((s) => ({ apiRequests: s.apiRequests.filter((x) => x.id !== id) }))
  persistApi()
}
export function pushApiHistory(r: ApiRequest, status: number): void {
  set((s) => ({ apiHistory: [{ ...r, at: Date.now(), status }, ...s.apiHistory].slice(0, 50) }))
  persistApi()
}

/** live requests being edited in tabs (unsaved edits survive tab switches) */
export const draftRequests = new Map<string, ApiRequest>()

/** The best guess for where the app runs: a URL from a running service, else the framework's default port. */
export function guessBaseUrl(framework?: string): string {
  const running = Object.values(get().runs).filter((r) => r.status === 'running' && r.urls.length)
  if (running[0]) return running[0].urls[0].replace(/\/+$/, '')
  const port = ({ Spring: 8080, Ktor: 8080, FastAPI: 8000, Django: 8000, Flask: 5000, Express: 3000, NestJS: 3000 } as Record<string, number>)[framework || ''] || 8080
  return `http://localhost:${port}`
}

/** API tests open in the bottom work area (one tab per request), with room for request + response side by side. */
export function openApiRequest(req: ApiRequest): void {
  const key = `api:${req.id}`
  if (!get().apiTabs.some((t) => t.key === key)) draftRequests.set(key, req)
  set((s) => ({
    apiTabs: s.apiTabs.some((t) => t.key === key) ? s.apiTabs : [...s.apiTabs, { key, method: req.method, name: req.name }],
    apiActive: key, showBottom: true, bottomTab: 'api',
    sizes: s.sizes.bottom < 320 ? { ...s.sizes, bottom: Math.min(360, Math.round(window.innerHeight * 0.45)) } : s.sizes
  }))
}
export function closeApiTab(key: string): void {
  set((s) => {
    const apiTabs = s.apiTabs.filter((t) => t.key !== key)
    const apiActive = s.apiActive === key ? apiTabs[apiTabs.length - 1]?.key || null : s.apiActive
    return { apiTabs, apiActive, ...(apiTabs.length ? {} : { bottomTab: 'run' as BottomTab, showBottom: false }) }
  })
  draftRequests.delete(key)
}

export function requestFromEndpoint(e: ApiEndpoint): ApiRequest {
  const base = guessBaseUrl(e.framework)
  return {
    id: 'ep-' + e.id, name: e.path, method: e.method, url: base + e.path, endpointId: e.id,
    headers: e.params.filter((p) => p.in === 'header').map((p) => ({ key: p.name, value: '', on: true })),
    query: e.params.filter((p) => p.in === 'query').map((p) => ({ key: p.name, value: '', on: !!p.required })),
    body: e.bodyTemplate || (['POST', 'PUT', 'PATCH'].includes(e.method) ? '{\n  \n}' : ''),
    bodyKind: e.bodyTemplate || ['POST', 'PUT', 'PATCH'].includes(e.method) ? 'json' : 'none',
    auth: { kind: 'none' }
  }
}

// ---------- editor ----------
export async function openFile(rawPath: string, line?: number, endLine?: number, focus = true): Promise<void> {
  const path = canon(rawPath)
  const name = path.split(/[\\/]/).pop() || path
  let tabs = get().tabs
  if (!tabs.some((t) => t.path === path)) {
    const r = await ensureModel(path).catch(() => null)
    if (!r) { toast(`Cannot open ${name}`, 'error'); return }
    tabs = [...get().tabs, { path, name, binary: r.binary, tooLarge: r.tooLarge }]
  }
  set({ tabs, activeTab: path, reveal: { path, line, endLine, focus, nonce: Date.now() } })
}

export async function saveFile(path: string): Promise<void> {
  try {
    await saveModel(path)
    set((s) => ({ dirty: { ...s.dirty, [path]: false } }))
    refreshGitSoon()
  } catch (err) {
    toast(`Save failed: ${(err as Error).message}`, 'error')
  }
}

export function closeTab(path: string): void {
  if (isDirty(path) && !confirm(`${path.split(/[\\/]/).pop()} has unsaved changes. Close anyway?`)) return
  disposeModel(path)
  const tabs = get().tabs
  const i = tabs.findIndex((t) => t.path === path)
  const next = tabs.filter((t) => t.path !== path)
  const active = get().activeTab === path ? (next[i] || next[i - 1] || null)?.path ?? null : get().activeTab
  set((s) => ({ tabs: next, activeTab: active, dirty: { ...s.dirty, [path]: false } }))
}

export function markDirty(path: string, dirty: boolean): void {
  if (get().dirty[path] !== dirty) set((s) => ({ dirty: { ...s.dirty, [path]: dirty } }))
}

export function showMenu(e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]): void {
  e.preventDefault()
  set({ menu: { x: e.clientX, y: e.clientY, items } })
}

export const relPath = (abs: string): string => {
  const p = activeProject()
  if (!p) return abs
  const root = p.path.replace(/[\\/]+$/, '')
  return abs.startsWith(root) ? abs.slice(root.length + 1).replace(/\\/g, '/') : abs
}

export const setState = set
export const getState = get
