// Persistence: settings, projects, chats and reviews as JSON under the app's userData dir.
import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type { Breakpoint, DbConnection, Chat, Project, ProjectRunSettings, Review, Settings } from '@shared/types'
import { detectProject } from './detect'

const root = () => path.join(app.getPath('userData'), 'data')
const chatsDir = () => path.join(root(), 'chats')
const reviewsDir = () => path.join(root(), 'reviews')
const configFile = () => path.join(root(), 'config.json')

export const DEFAULT_SETTINGS: Settings = {
  providers: [{ id: 'claude', name: 'Claude Code (CLI)', kind: 'claude-cli', command: 'claude' }],
  defaultProvider: 'claude',
  roleProviders: {},
  autoReview: true,
  followAi: true,
  agentMode: 'sandboxed',
  theme: 'dark',
  fontSize: 13
}

interface ConfigFile { settings: Settings; projects: Project[] }

// Model API keys are encrypted with the OS keychain (safeStorage) on disk: `apiKeyEnc` in config.json, plain only in memory.
type StoredProvider = Settings['providers'][number] & { apiKeyEnc?: string }
const canEncrypt = () => { try { return safeStorage.isEncryptionAvailable() } catch { return false } }
function sealKeys(settings: Settings): Settings {
  if (!canEncrypt()) return settings
  return { ...settings, providers: settings.providers.map((p) => {
    if (!p.apiKey) return p
    const { apiKey, ...rest } = p
    return { ...rest, apiKeyEnc: safeStorage.encryptString(apiKey).toString('base64') } as StoredProvider
  }) }
}
function openKeys(settings: Settings): Settings {
  return { ...settings, providers: settings.providers.map((p) => {
    const { apiKeyEnc, ...rest } = p as StoredProvider
    if (!apiKeyEnc) return p
    try { return { ...rest, apiKey: safeStorage.decryptString(Buffer.from(apiKeyEnc, 'base64')) } } catch { return rest }
  }) }
}
let config: ConfigFile

export function initStore(): void {
  for (const d of [root(), chatsDir(), reviewsDir()]) mkdirSync(d, { recursive: true })
  let raw: Partial<ConfigFile> = {}
  if (existsSync(configFile())) {
    try { raw = JSON.parse(readFileSync(configFile(), 'utf8')) } catch { /* start fresh */ }
  }
  config = {
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    projects: Array.isArray(raw.projects) ? raw.projects : []
  }
  if (!config.settings.providers.length) config.settings.providers = DEFAULT_SETTINGS.providers
  config.settings = openKeys(config.settings)
  // keys saved in plain text by older versions get encrypted now
  if (config.settings.providers.some((p) => p.apiKey) && raw.settings?.providers?.some((p) => p.apiKey)) void saveConfig()
}

/** Atomic write: a crash mid-save never leaves a half-written JSON file. */
async function writeJson(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2))
  await fs.rename(tmp, file)
}
const saveConfig = () => writeJson(configFile(), { ...config, settings: sealKeys(config.settings) })

export const getSettings = (): Settings => config.settings
export const getProjects = (): Project[] => config.projects
export const getProject = (id: string): Project | undefined => config.projects.find((p) => p.id === id)

export async function saveSettings(s: Settings): Promise<Settings> {
  config.settings = { ...DEFAULT_SETTINGS, ...s }
  await saveConfig()
  return config.settings
}

export async function addProject(dir: string): Promise<Project> {
  const abs = path.resolve(dir)
  const existing = config.projects.find((p) => path.resolve(p.path) === abs)
  if (existing) {
    if (existing.closed) { delete existing.closed; await saveConfig() }
    return existing
  }
  const det = await detectProject(abs)
  const project: Project = { id: crypto.randomUUID(), name: path.basename(abs), path: abs, ...det, addedAt: Date.now() }
  config.projects.push(project)
  await saveConfig()
  return project
}

export async function setProjectClosed(id: string, closed: boolean): Promise<Project | undefined> {
  const p = getProject(id)
  if (!p) return
  if (closed) p.closed = true
  else delete p.closed
  await saveConfig()
  return p
}

export async function refreshProject(id: string): Promise<Project | undefined> {
  const p = getProject(id)
  if (!p) return
  Object.assign(p, await detectProject(p.path))
  await saveConfig()
  return p
}

export async function updateProject(id: string, patch: Partial<Pick<Project, 'name'>>): Promise<Project | undefined> {
  const p = getProject(id)
  if (!p) return
  if (patch.name?.trim()) p.name = patch.name.trim()
  await saveConfig()
  return p
}

export async function updateProjectRun(id: string, run: ProjectRunSettings): Promise<Project | undefined> {
  const p = getProject(id)
  if (!p) return
  p.run = run
  await saveConfig()
  return p
}

export async function saveProjectBreakpoints(id: string, bps: Breakpoint[]): Promise<void> {
  const p = getProject(id)
  if (!p) return
  p.breakpoints = bps.map(({ verified: _v, ...b }) => b)
  await saveConfig()
}

export async function saveProjectDb(id: string, list: DbConnection[]): Promise<void> {
  const p = getProject(id)
  if (!p) return
  p.db = list.map(({ hasPassword: _h, ...c }) => c)
  await saveConfig()
}

export const projectRun = (p: Project): ProjectRunSettings => ({ configs: [], logFiles: [], env: {}, ...(p.run || {}) })

export async function removeProject(id: string): Promise<void> {
  config.projects = config.projects.filter((p) => p.id !== id)
  await saveConfig()
}

// ---------- chats ----------
const chatFile = (id: string) => path.join(chatsDir(), `${id.replace(/[^\w-]/g, '')}.json`)

export async function loadChat(id: string): Promise<Chat | null> {
  try { return JSON.parse(await fs.readFile(chatFile(id), 'utf8')) } catch { return null }
}
export const saveChat = (chat: Chat) => writeJson(chatFile(chat.id), chat)
export async function deleteChat(id: string): Promise<void> { await fs.rm(chatFile(id), { force: true }) }

export async function listChats(projectId: string): Promise<Omit<Chat, 'messages'>[]> {
  const files = await fs.readdir(chatsDir()).catch(() => [] as string[])
  const out: Omit<Chat, 'messages'>[] = []
  for (const f of files) {
    if (!f.endsWith('.json')) continue
    try {
      const c: Chat = JSON.parse(await fs.readFile(path.join(chatsDir(), f), 'utf8'))
      if (c.projectId !== projectId) continue
      const { messages: _m, ...meta } = c
      out.push(meta)
    } catch { /* skip broken file */ }
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function newChat(projectId: string): Chat {
  const now = Date.now()
  return { id: crypto.randomUUID(), projectId, title: 'New chat', sessions: {}, messages: [], createdAt: now, updatedAt: now }
}

// ---------- reviews ----------
const reviewFile = (id: string) => path.join(reviewsDir(), `${id.replace(/[^\w-]/g, '')}.json`)
export const saveReview = (r: Review) => writeJson(reviewFile(r.id), r)

export async function listReviews(projectId: string, limit = 50): Promise<Review[]> {
  const files = await fs.readdir(reviewsDir()).catch(() => [] as string[])
  const out: Review[] = []
  for (const f of files) {
    if (!f.endsWith('.json')) continue
    try {
      const r: Review = JSON.parse(await fs.readFile(path.join(reviewsDir(), f), 'utf8'))
      if (r.projectId === projectId) out.push(r)
    } catch { /* skip */ }
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit)
}
