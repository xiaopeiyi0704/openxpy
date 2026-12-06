// Chat turns (dev or a mentioned role) and the background review pipeline (product/qa/release → boss).
import crypto from 'node:crypto'
import type { Attachment, Chat, ChatEvent, ChatMessage, ContextItem, Quote, ProviderConfig, Review, RoleId, RoleReport } from '@shared/types'
import { REVIEWER_ROLES } from '@shared/types'
import { getProject, getSettings, loadChat, saveChat, saveReview } from './store'
import { runProvider, type Capability } from './providers'
import { getRole, parseMention, parseVerdict, reviewerIds } from './roles'
import { worktreeDiff, worktreeFingerprint } from './git'

type Broadcast = (channel: string, payload: unknown) => void
let broadcast: Broadcast = () => {}
export function initChat(b: Broadcast): void { broadcast = b }

/** Loaded chats are cached so concurrent writers (a reply + a review note) mutate one object. */
const live = new Map<string, Chat>()
const running = new Map<string, AbortController>() // chatId -> current turn
const reviewRuns = new Map<string, AbortController>() // projectId -> current review

export async function getChat(id: string): Promise<Chat | null> {
  const cached = live.get(id)
  if (cached) return cached
  const c = await loadChat(id)
  if (c) { c.sessions ||= {}; live.set(id, c) }
  return c
}
export function cacheChat(c: Chat): void { live.set(c.id, c) }
export function forgetChat(id: string): void { running.get(id)?.abort(); live.delete(id) }
export const isRunning = (chatId: string) => running.has(chatId)

function providerFor(role: RoleId, chat?: Chat): ProviderConfig {
  const s = getSettings()
  const id = (role === 'dev' && chat?.providerId) || s.roleProviders[role] || s.defaultProvider
  return s.providers.find((p) => p.id === id) || s.providers[0]
}

function contextBlock(items: ContextItem[] | undefined): string {
  if (!items?.length) return ''
  return items.map((c) => {
    const where = c.path ? `${c.path}${c.startLine ? `:${c.startLine}${c.endLine && c.endLine !== c.startLine ? `-${c.endLine}` : ''}` : ''}` : c.label
    return c.text ? `<context source="${where}">\n${c.text}\n</context>` : `<context source="${where}" />`
  }).join('\n') + '\n\n'
}

/** A quoted earlier message, the way people quote in chat apps. */
function quoteBlock(q?: Quote): string {
  if (!q) return ''
  const who = q.role === 'user' ? 'my earlier message' : 'your earlier reply'
  const time = new Date(q.at).toTimeString().slice(0, 5)
  const quoted = q.text.split(/\r?\n/).map((l) => '> ' + l).join('\n')
  return `Regarding ${who} (${time}):\n${quoted}\n\n`
}

function capabilityOf(role: RoleId): Capability {
  return role === 'dev' ? 'agent' : role === 'qa' ? 'test' : 'review'
}

/** Providers without file tools need the diff inline. */
const hasTools = (p: ProviderConfig) => p.kind === 'claude-cli'

// ---------- chat turns ----------
export interface SendExtras { attachments?: Attachment[]; quote?: Quote }

export async function sendMessage(chatId: string, rawText: string, context?: ContextItem[], extras: SendExtras = {}): Promise<void> {
  const chat = await getChat(chatId)
  if (!chat) throw new Error('Chat not found')
  if (running.has(chatId)) throw new Error('This chat is already working on a reply')
  const project = getProject(chat.projectId)
  if (!project) throw new Error('Project not found')

  const { role, text } = parseMention(rawText, chat.projectId)
  const provider = providerFor(role, chat)
  const settings = getSettings()

  const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text: rawText, at: Date.now(), ...(role !== 'dev' ? { author: role } : {}), ...(context?.length ? { context } : {}), ...(extras.attachments?.length ? { attachments: extras.attachments } : {}), ...(extras.quote ? { quote: extras.quote } : {}) }
  // history for API providers: this role's own thread only (reviewers stay independent from dev's thread)
  const history = chat.messages
    .filter((m) => !m.error && ((m.author || 'dev') === role))
    .map((m) => ({ role: m.role, text: m.text }))
  chat.messages.push(userMsg)
  if (chat.title === 'New chat') chat.title = (text.trim() || extras.attachments?.map((a) => a.name).join(', ') || '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'New chat'
  chat.updatedAt = Date.now()
  await saveChat(chat)

  const reply: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', author: role, text: '', at: Date.now(), tools: [] }
  emit({ type: 'start', chatId, message: { ...userMsg } })
  emit({ type: 'start', chatId, message: { ...reply } })

  let prompt = contextBlock(context) + quoteBlock(extras.quote) + text
  if (role !== 'dev' && role !== 'boss') {
    // A manually called reviewer gets the current changes as its starting point.
    const { diff, files } = await worktreeDiff(project.path, hasTools(provider) ? 20_000 : 120_000)
    if (files.length) prompt += `\n\n---\nCurrent uncommitted changes in the project (${files.length} files):\n\`\`\`diff\n${diff}\n\`\`\``
  }
  if (role === 'boss') prompt += await latestReviewDigest(chat)

  const before = role === 'dev' ? await worktreeFingerprint(project.path) : null
  const ctrl = new AbortController()
  running.set(chatId, ctrl)
  broadcast('chat:running', { chatId, running: true })
  const result = await runProvider({
    provider, cwd: project.path, system: getRole(role, project.id).system, prompt, history, attachments: extras.attachments,
    sessionId: chat.sessions[role], capability: capabilityOf(role), agentMode: settings.agentMode, signal: ctrl.signal,
    onText: (d) => { reply.text += d; emit({ type: 'delta', chatId, messageId: reply.id, text: d }) },
    onTool: (t) => { reply.tools!.push(t); emit({ type: 'tool', chatId, messageId: reply.id, tool: t }) },
    onSession: (id) => { chat.sessions[role] = id }
  })
  running.delete(chatId)
  broadcast('chat:running', { chatId, running: false })
  if (result.error) {
    reply.error = result.error
    // a dead session (e.g. CLI session pruned) shouldn't brick the chat: start fresh next time
    if (/session|resume/i.test(result.error)) delete chat.sessions[role]
  }
  if (ctrl.signal.aborted) reply.stopped = true
  if (!reply.tools!.length) delete reply.tools
  reply.at = Date.now()
  chat.messages.push(reply)
  chat.updatedAt = Date.now()
  await saveChat(chat)
  emit({ type: 'done', chatId, message: reply, title: chat.title })

  if (role === 'dev' && !result.error && !ctrl.signal.aborted && settings.autoReview && before !== null) {
    const after = await worktreeFingerprint(project.path)
    if (after !== before) void startReview(project.id, { chatId, request: text, trigger: 'auto' })
  }
}

export function stopMessage(chatId: string): void { running.get(chatId)?.abort() }

function emit(e: ChatEvent): void { broadcast('chat:event', e) }

async function latestReviewDigest(chat: Chat): Promise<string> {
  const last = [...chat.messages].reverse().find((m) => m.reviewId)
  if (!last?.reviewId) return ''
  const { listReviews } = await import('./store')
  const r = (await listReviews(chat.projectId)).find((x) => x.id === last.reviewId)
  if (!r) return ''
  const parts = reviewerIds(chat.projectId).map((id) => r.reports[id]).filter(Boolean).map((rep) => `### @${rep!.role}\n${rep!.text}`)
  return parts.length ? `\n\n---\nLatest independent review reports:\n\n${parts.join('\n\n')}` : ''
}

// ---------- background review ----------
export async function startReview(projectId: string, opts: { chatId?: string; request?: string; trigger: 'auto' | 'manual' }): Promise<Review | null> {
  const project = getProject(projectId)
  if (!project) return null
  reviewRuns.get(projectId)?.abort() // a newer change supersedes a review in progress
  const ctrl = new AbortController()
  reviewRuns.set(projectId, ctrl)

  const { diff, files } = await worktreeDiff(project.path)
  const request = opts.request?.trim() || 'Review the current uncommitted changes.'
  const now = Date.now()
  const review: Review = {
    id: crypto.randomUUID(), projectId, chatId: opts.chatId, at: now, trigger: opts.trigger, request, files,
    reports: Object.fromEntries([...reviewerIds(projectId), 'boss'].map((r) => [r, { role: r, status: 'queued', text: '', at: now } as RoleReport])),
    status: 'running'
  }
  if (!files.length) {
    review.status = 'done'
    for (const r of Object.values(review.reports)) { r!.status = 'done'; r!.text = 'No uncommitted changes to review.' }
    await saveReview(review)
    broadcast('review:update', review)
    return review
  }
  const push = async () => { await saveReview(review); broadcast('review:update', review) }
  await push()

  const brief = `The user asked the dev team for:\n"""\n${request}\n"""\n\nThe dev team has finished and these files changed (uncommitted):\n${files.map((f) => '- ' + f).join('\n')}\n\n`

  const runRole = async (role: RoleId, prompt: string): Promise<void> => {
    const report = review.reports[role]!
    report.status = 'running'
    await push()
    const provider = providerFor(role)
    let last = 0
    const res = await runProvider({
      provider, cwd: project.path, system: getRole(role, project.id).system, prompt, history: [], capability: capabilityOf(role),
      agentMode: getSettings().agentMode, signal: ctrl.signal,
      onText: (d) => { report.text += d; if (Date.now() - last > 400) { last = Date.now(); broadcast('review:update', review) } },
      onTool: () => {}, onSession: () => {}
    })
    report.status = res.error ? 'error' : 'done'
    if (res.error) report.text += `\n\n[error] ${res.error}`
    report.verdict = parseVerdict(report.text)
    report.at = Date.now()
    await push()
  }

  const reviewerPrompt = (role: RoleId) =>
    brief + (hasTools(providerFor(role))
      ? `Inspect the changes yourself (git diff, read the files and their callers). Diff for orientation:\n\`\`\`diff\n${diff.slice(0, 30_000)}\n\`\`\``
      : `The full diff:\n\`\`\`diff\n${diff}\n\`\`\``) +
    `\n\nReview this change strictly within your domain as @${role}.`

  try {
    await Promise.all(reviewerIds(projectId).map((r) => runRole(r, reviewerPrompt(r))))
    if (ctrl.signal.aborted) throw new Error('superseded')
    const reports = reviewerIds(projectId).map((r) => `### @${r} — ${review.reports[r]!.verdict?.toUpperCase() || 'NO VERDICT'}\n${review.reports[r]!.text}`).join('\n\n')
    await runRole('boss', `${brief}Independent reports:\n\n${reports}\n\nMake the final call.`)
    review.status = 'done'
  } catch {
    review.status = 'error'
    for (const r of Object.values(review.reports)) if (r!.status !== 'done') { r!.status = 'error'; r!.text ||= 'Superseded by a newer change.' }
  }
  if (reviewRuns.get(projectId) === ctrl) reviewRuns.delete(projectId)
  await push()

  // The boss's decision lands in the chat so the user (and dev) see it in the conversation.
  if (review.status === 'done' && opts.chatId) {
    const chat = await getChat(opts.chatId)
    const boss = review.reports.boss!
    if (chat) {
      const msg: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', author: 'boss', text: boss.text, at: Date.now(), reviewId: review.id }
      chat.messages.push(msg)
      chat.updatedAt = Date.now()
      await saveChat(chat)
      emit({ type: 'done', chatId: chat.id, message: msg, title: chat.title })
    }
  }
  return review
}

export function cancelReview(projectId: string): void { reviewRuns.get(projectId)?.abort() }
export const isReviewActive = (projectId: string) => reviewRuns.has(projectId)

/** One-off question to the default model (commit messages, PR descriptions). Read-only, no session. */
export async function quickAsk(cwd: string, system: string, prompt: string): Promise<string> {
  const provider = providerFor('dev')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 120_000)
  const r = await runProvider({ provider, cwd, system, prompt, history: [], capability: 'review', agentMode: getSettings().agentMode, signal: ctrl.signal, onText: () => {}, onTool: () => {}, onSession: () => {} })
  clearTimeout(timer)
  if (r.error) throw new Error(r.error)
  return r.text.trim()
}
