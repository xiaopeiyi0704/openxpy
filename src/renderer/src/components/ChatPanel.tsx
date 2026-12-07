import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, ChatMessage, Quote, RoleId } from '@shared/types'
import { visibleChatTabs, closeChatTab, updateChat, activePlugins, useStore, send, newChat, openChat, deleteChat, openFile, showMenu, setState, getState, draft, relPath, addContext, activeProject, attachFiles, pickAttachments, removeAttachment, quoteMessage } from '../store'
import { Markdown } from './Markdown'
import { Splitter } from './Splitter'
import { roleUi, allRoleIds, reviewerRoleIds, VERDICT_UI, stripVerdict } from './roles'
import { parseVerdictClient } from './verdict'


export function ChatPanel() {
  const showList = useStore((s) => s.showChatList)
  const project = useStore(activeProject)
  const startW = useRef(0)
  if (!project) return <div className="chat-panel"><div className="empty-hint">Add a project to start.</div></div>
  return (
    <div className="chat-split">
      {showList && <>
        <ChatList />
        <Splitter dir="v" onDrag={(d, first) => {
          const s = getState().sizes
          if (first) startW.current = s.chatList
          setState({ sizes: { ...s, chatList: Math.round(Math.max(150, Math.min(420, startW.current + d))) } })
        }} />
      </>}
      <ChatMain />
    </div>
  )
}

type ChatMetaRow = ReturnType<typeof visibleChatTabs>[number]

/** Right-click menu shared by the list and the tabs. */
function chatMenu(e: React.MouseEvent, c: ChatMetaRow, rename: () => void, inTabs: boolean) {
  showMenu(e, [
    { label: 'Rename', icon: 'edit', action: rename },
    { label: c.pinned ? 'Unpin' : 'Pin', icon: c.pinned ? 'pinned-dirty' : 'pin', action: () => void updateChat(c.id, { pinned: !c.pinned }) },
    ...(inTabs && !c.pinned ? [{ label: 'Close tab', icon: 'close', action: () => void closeChatTab(c.id) }] : []),
    { separator: true, label: '' },
    { label: 'Delete chat', icon: 'trash', danger: true, action: () => confirmDelete(c) }
  ])
}
function confirmDelete(c: ChatMetaRow) { if (confirm(`Delete "${c.title}"? This can't be undone.`)) void deleteChat(c.id) }

function RenameInput({ c, done }: { c: ChatMetaRow; done: () => void }) {
  return (
    <input className="chat-tab-input" autoFocus defaultValue={c.title} onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { (e.target as HTMLInputElement).value = c.title; (e.target as HTMLInputElement).blur() } }}
      onBlur={(e) => { const v = e.target.value.trim(); done(); if (v && v !== c.title) void updateChat(c.id, { title: v }) }} />
  )
}

/** All chats of the project: New chat on top, pinned first, then most recent; hover for pin / rename / delete. */
function ChatList() {
  const chats = useStore((s) => s.chats)
  const chat = useStore((s) => s.chat)
  const runningMap = useStore((s) => s.running)
  const project = useStore(activeProject)
  const [editing, setEditing] = useState<string | null>(null)
  const listW = useStore((s) => s.sizes.chatList)
  const rows = useMemo(() => {
    const all = chat && !chats.some((c) => c.id === chat.id) ? [chat, ...chats] : chats
    return [...all].sort((x, y) => Number(!!y.pinned) - Number(!!x.pinned) || y.updatedAt - x.updatedAt)
  }, [chats, chat])
  return (
    <div className="chat-side" style={{ width: listW }}>
      <button className="chat-side-new" onClick={() => void newChat()}><i className="codicon codicon-add" /> New chat</button>
      <div className="chat-side-head"><span>{project?.name}</span><span className="count">{rows.length}</span></div>
      <div className="chat-side-list">
        {rows.map((c) => (
          <div key={c.id} className={`chat-side-row${c.id === chat?.id ? ' active' : ''}${c.pinned ? ' pinned' : ''}`} title={c.title}
            onClick={() => c.id !== chat?.id && void openChat(c.id)} onDoubleClick={() => setEditing(c.id)}
            onContextMenu={(e) => chatMenu(e, c, () => setEditing(c.id), false)}>
            {c.pinned && <i className="codicon codicon-pinned chat-tab-pin" />}
            {runningMap[c.id] && <span className="run-dot running task" />}
            {editing === c.id ? <RenameInput c={c} done={() => setEditing(null)} /> : <span className="chat-side-title">{c.title}</span>}
            {editing !== c.id && (
              <span className="chat-side-acts">
                <button title={c.pinned ? 'Unpin' : 'Pin to top'} onClick={(e) => { e.stopPropagation(); void updateChat(c.id, { pinned: !c.pinned }) }}><i className={`codicon codicon-${c.pinned ? 'pinned-dirty' : 'pin'}`} /></button>
                <button title="Rename" onClick={(e) => { e.stopPropagation(); setEditing(c.id) }}><i className="codicon codicon-edit" /></button>
                <button title="Delete" className="danger" onClick={(e) => { e.stopPropagation(); confirmDelete(c) }}><i className="codicon codicon-trash" /></button>
              </span>
            )}
          </div>
        ))}
        {rows.length === 0 && <div className="empty-hint">No chats yet</div>}
      </div>
    </div>
  )
}

function ChatMain() {
  const chat = useStore((s) => s.chat)
  const chats = useStore((s) => s.chats)
  const running = useStore((s) => (s.chat ? !!s.running[s.chat.id] : false))
  const project = useStore(activeProject)
  const reviews = useStore((s) => s.reviews)
  const listRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)

  const latestReview = reviews.find((r) => !chat || r.chatId === chat.id || !r.chatId)

  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat?.messages])

  if (!project) return null

  return (
    <div className="chat-panel">
      <ChatTabs />
      <div className="chat-list" ref={listRef} onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
      }}>
        <Onboarding />
        {!chat?.messages.length && <EmptyChat />}
        {chat?.messages.map((m) => <Message key={m.id} m={m} />)}
        {running && <div className="thinking"><span className="dot" /><span className="dot" /><span className="dot" /></div>}
        {latestReview && latestReview.status === 'running' && latestReview.chatId === chat?.id && (
          <div className="review-running" onClick={() => setState({ showBottom: true, bottomTab: 'reviews' })}>
            <i className="codicon codicon-loading codicon-modifier-spin" /> Independent review in progress — @product, @qa, @release are checking the change…
          </div>
        )}
      </div>
      <Composer running={running} />
    </div>
  )
}

/** First-run help: the default model is the Claude Code CLI — make installing and signing in one click each. */
function Onboarding() {
  const settings = useStore((s) => s.settings)
  const chat = useStore((s) => s.chat)
  const platform = useStore((s) => s.platform)
  const [missing, setMissing] = useState(false)
  const prov = settings.providers?.find((p) => p.id === settings.defaultProvider)
  const isClaude = prov?.kind === 'claude-cli'
  const check = () => { if (isClaude) void window.api.checkCommand(prov!.command || 'claude').then((ok) => setMissing(!ok)) }
  useEffect(check, [prov?.id, prov?.command])
  const lastErr = [...(chat?.messages || [])].reverse().find((m) => m.role === 'assistant')?.error || ''
  const needsLogin = isClaude && /not logged in|please run \/login|invalid api key|authentication|401|OAuth/i.test(lastErr)
  if (!isClaude || (!missing && !needsLogin)) return null
  const term = (command: string) => window.dispatchEvent(new CustomEvent('openxpy:terminal', { detail: { cwd: getState().homeDir, command } }))
  const install = platform === 'win32' ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash'
  return (
    <div className="onboarding">
      <div className="onb-title"><i className="codicon codicon-rocket" /> {missing ? 'One step before the AI can help' : 'Sign in to Claude'}</div>
      {missing ? (
        <>
          <p>openxpy talks to AI through the <b>Claude Code</b> app, which isn't installed on this computer yet.</p>
          <div className="onb-steps">
            <button className="btn primary small" onClick={() => term(install)}><i className="codicon codicon-cloud-download" /> 1. Install Claude Code</button>
            <button className="btn small" onClick={() => term('claude')}><i className="codicon codicon-account" /> 2. Sign in</button>
            <button className="btn small" onClick={check}><i className="codicon codicon-refresh" /> 3. Check again</button>
          </div>
          <p className="muted">Steps 1 and 2 run in the terminal below — follow what it says. Prefer an API key (OpenAI, Anthropic, a local Ollama…)? <button className="link-btn" onClick={() => setState({ modal: 'settings' })}>Use another model</button></p>
        </>
      ) : (
        <>
          <p>Claude Code is installed but not signed in.</p>
          <div className="onb-steps"><button className="btn primary small" onClick={() => term('claude')}><i className="codicon codicon-account" /> Sign in</button><button className="link-btn" onClick={() => setState({ modal: 'settings' })}>Use another model</button></div>
        </>
      )}
    </div>
  )
}

/** Chat tabs: pinned chats first; double-click to rename; right-click to pin, rename, close or delete. */
function ChatTabs() {
  const chats = useStore((s) => s.chats)
  const chatTabs = useStore((s) => s.chatTabs)
  const chat = useStore((s) => s.chat)
  const runningMap = useStore((s) => s.running)
  const tabs = useMemo(() => visibleChatTabs({ ...getState(), chats, chatTabs, chat }), [chats, chatTabs, chat])
  const [editing, setEditing] = useState<string | null>(null)
  const showList = useStore((s) => s.showChatList)
  const barRef = useRef<HTMLDivElement>(null)
  useEffect(() => { barRef.current?.querySelector('.chat-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [chat?.id])

  const menu = (e: React.MouseEvent, c: (typeof tabs)[number]) => chatMenu(e, c, () => setEditing(c.id), true)

  return (
    <div className="chat-tabs-row">
      <button className={`icon-btn chat-list-toggle${showList ? ' on' : ''}`} title={showList ? 'Hide chat list' : 'Show all chats'} onClick={() => setState({ showChatList: !showList })}><i className="codicon codicon-list-unordered" /></button>
      <div className="chat-tabs" ref={barRef} onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY }}>
        {tabs.map((c) => (
          <div key={c.id} className={`chat-tab${c.id === chat?.id ? ' active' : ''}${c.pinned ? ' pinned' : ''}`} title={c.title}
            onClick={() => c.id !== chat?.id && void openChat(c.id)} onDoubleClick={() => setEditing(c.id)} onContextMenu={(e) => menu(e, c)}
            onMouseDown={(e) => { if (e.button === 1 && !c.pinned) { e.preventDefault(); void closeChatTab(c.id) } }}>
            {c.pinned && <i className="codicon codicon-pinned chat-tab-pin" />}
            {runningMap[c.id] && <span className="run-dot running task" />}
            {editing === c.id ? <RenameInput c={c} done={() => setEditing(null)} /> : <span className="chat-tab-title">{c.title}</span>}
            {!c.pinned && editing !== c.id && (
              <button className="chat-tab-close" title="Close tab (the chat is kept)" onClick={(e) => { e.stopPropagation(); void closeChatTab(c.id) }}><i className="codicon codicon-close" /></button>
            )}
          </div>
        ))}
        <button className="chat-tab-new" title="New chat" onClick={() => void newChat()}><i className="codicon codicon-add" /></button>
      </div>
      <ReviewStrip />
    </div>
  )
}

function ReviewStrip() {
  const review = useStore((s) => s.reviews[0])
  if (!review) return null
  return (
    <div className="review-strip" title="Latest independent review — click for details" onClick={() => setState({ showBottom: true, bottomTab: 'reviews' })}>
      {[...reviewerRoleIds(), 'boss'].map((r) => {
        const rep = review.reports[r]
        const st = rep?.status === 'running' || rep?.status === 'queued' ? 'busy' : rep?.verdict ? VERDICT_UI[rep.verdict].cls : rep?.status === 'error' ? 'bad' : 'idle'
        return <span key={r} className={`role-dot ${st}`} style={{ ['--role' as string]: roleUi(r).color }}><i className={`codicon codicon-${roleUi(r).icon}`} /></span>
      })}
    </div>
  )
}

function Message({ m }: { m: ChatMessage }) {
  const role = m.author || 'dev'
  const ui = roleUi(role)
  if (m.role === 'user') {
    return (
      <div className="msg user">
        {m.context && m.context.length > 0 && (
          <div className="ctx-chips">{m.context.map((c, i) => <ContextChip key={i} label={c.label} onClick={() => c.path && openFile(c.path, c.startLine, c.endLine)} />)}</div>
        )}
        {m.quote && <QuoteBox q={m.quote} />}
        {m.attachments && m.attachments.length > 0 && <div className="att-list">{m.attachments.map((a) => <AttachmentChip key={a.id} a={a} />)}</div>}
        {m.text && <div className="bubble">{m.text}</div>}
        <MsgFoot m={m} />
      </div>
    )
  }
  const verdict = role !== 'dev' ? parseVerdictClient(m.text) : undefined
  return (
    <div className="msg assistant">
      <div className="msg-head">
        <span className="avatar" style={{ background: ui.color }}><i className={`codicon codicon-${ui.icon}`} /></span>
        <span className="msg-author">{ui.name}</span>
        {m.reviewId && <span className="msg-sub">final call on the independent review</span>}
        {verdict && <span className={`verdict ${VERDICT_UI[verdict].cls}`}>{VERDICT_UI[verdict].label}</span>}
      </div>
      {m.tools && m.tools.some((t) => t.name !== 'ToolSearch') && <ToolTrail tools={m.tools.filter((t) => t.name !== 'ToolSearch')} />}
      <Markdown text={role === 'dev' ? m.text : stripVerdict(m.text)} />
      {m.error && <div className="msg-error"><i className="codicon codicon-error" /> {m.error}</div>}
      {m.stopped && <div className="msg-note">Stopped</div>}
      {(m.text || m.error) && <MsgFoot m={m} text={role === 'dev' ? m.text : stripVerdict(m.text)} />}
      {m.reviewId && (
        <div className="msg-actions">
          {verdict && verdict !== 'ship' && (
            <button className="btn primary small" onClick={() => draft(`Please fix the must-fix items from @boss's decision:\n\n${stripVerdict(m.text)}`)}>
              <i className="codicon codicon-tools" /> Send fixes to Dev
            </button>
          )}
          <button className="btn small" onClick={() => setState({ showBottom: true, bottomTab: 'reviews' })}><i className="codicon codicon-checklist" /> View reports</button>
        </div>
      )}
    </div>
  )
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** Hover row under every message: time · Quote · Copy (quotes the selection if part of the message is selected). */
function MsgFoot({ m, text = m.text }: { m: ChatMessage; text?: string }) {
  const [copied, setCopied] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const selectionInside = (): string => {
    const sel = window.getSelection()
    const host = ref.current?.parentElement
    if (!sel || sel.isCollapsed || !host || !host.contains(sel.anchorNode)) return ''
    return sel.toString().trim()
  }
  return (
    <div className="msg-foot" ref={ref}>
      <span className="msg-time">{hhmm(m.at)}</span>
      <button title="Quote this message in your reply (or just the selected part)" onMouseDown={(e) => e.preventDefault()} onClick={() => quoteMessage(m, selectionInside() || text)}>Quote</button>
      <button title="Copy as text" onClick={async () => {
        await navigator.clipboard.writeText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      }}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  )
}

function QuoteBox({ q, onRemove }: { q: Quote; onRemove?: () => void }) {
  return (
    <div className="quote-box">
      <div className="quote-head">
        <i className="codicon codicon-quote" /> {q.role === 'user' ? 'You' : 'xpy'} · {hhmm(q.at)}
        {onRemove && <button className="quote-x" title="Remove quote" onClick={onRemove}><i className="codicon codicon-close" /></button>}
      </div>
      <div className="quote-text">{q.text}</div>
    </div>
  )
}

const thumbs = new Map<string, Promise<string | null>>()
const ATT_ICON: Record<Attachment['kind'], string> = { image: 'file-media', pdf: 'file-pdf', text: 'file-code', office: 'file', other: 'file-binary' }
function fmtSize(n: number): string { return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB` }

function AttachmentChip({ a, onRemove }: { a: Attachment; onRemove?: () => void }) {
  const [thumb, setThumb] = useState<string | null>(null)
  useEffect(() => {
    if (a.kind !== 'image') return
    let p = thumbs.get(a.path)
    if (!p) { p = window.api.attachmentThumb(a.path); thumbs.set(a.path, p) }
    let alive = true
    void p.then((t) => alive && setThumb(t))
    return () => { alive = false }
  }, [a.path, a.kind])
  const ext = a.name.includes('.') ? a.name.split('.').pop()!.toUpperCase() : ''
  return (
    <div className={`att-chip${thumb ? ' has-thumb' : ''}`} title={`${a.name} · ${fmtSize(a.size)} — click to open`} onClick={() => void window.api.openAttachment(a.path)}>
      {thumb ? <img src={thumb} alt="" /> : <span className={`att-icon k-${a.kind}`}><i className={`codicon codicon-${ATT_ICON[a.kind]}`} /></span>}
      {!thumb && <span className="att-meta"><span className="att-name">{a.name}</span><small>{[ext, fmtSize(a.size)].filter(Boolean).join(' · ')}</small></span>}
      {onRemove && <button className="att-x" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove() }}><i className="codicon codicon-close" /></button>}
    </div>
  )
}

function ToolTrail({ tools }: { tools: NonNullable<ChatMessage['tools']> }) {
  const [open, setOpen] = useState(false)
  const shown = open ? tools : tools.slice(-4)
  return (
    <div className="tool-trail">
      {tools.length > 4 && <button className="link-btn" onClick={() => setOpen(!open)}>{open ? 'Show less' : `+${tools.length - 4} more steps`}</button>}
      {shown.map((t, i) => (
        <div key={i} className={`tool-row${t.file ? ' clickable' : ''}`} onClick={() => t.file && openFile(t.file, t.line)}>
          <i className={`codicon codicon-${toolIcon(t.name)}`} />
          <span className="tool-name">{t.name}</span>
          {t.detail && <span className="tool-detail">{t.detail}</span>}
        </div>
      ))}
    </div>
  )
}

function toolIcon(name: string): string {
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return 'edit'
  if (name === 'Read') return 'eye'
  if (name === 'Bash') return 'terminal'
  if (/Grep|Glob|LS/.test(name)) return 'search'
  if (name.startsWith('ide.')) return 'go-to-file'
  if (/Web/.test(name)) return 'globe'
  if (name === 'Task' || name === 'Agent') return 'organization'
  return 'tools'
}

function ContextChip({ label, onRemove, onClick }: { label: string; onRemove?: () => void; onClick?: () => void }) {
  return (
    <span className="ctx-chip" onClick={onClick} title={label}>
      <i className="codicon codicon-file-code" /> <span>{label}</span>
      {onRemove && <button onClick={(e) => { e.stopPropagation(); onRemove() }}><i className="codicon codicon-close" /></button>}
    </span>
  )
}

function EmptyChat() {
  const project = useStore(activeProject)
  const pluginsAll = useStore((s) => s.plugins)
  const pluginsProject = useStore((s) => s.projectId)
  const pluginPrompts = useMemo(() => activePlugins({ ...getState(), plugins: pluginsAll, projectId: pluginsProject }).flatMap((p) => p.manifest.contributes?.prompts || []), [pluginsAll, pluginsProject])
  const ideas = [
    ...pluginPrompts.map((p) => p.text),
    'Give me a tour of this project: architecture, entry points, and how a request flows through it.',
    'Where is the main business logic? Open the most important file.',
    'How do I build and run this project locally?',
    'Find likely bugs in the most recently changed code.'
  ]
  return (
    <div className="chat-empty">
      <div className="chat-empty-title">What are we building in <b>{project?.name}</b>?</div>
      <div className="team">
        {allRoleIds().map((r) => (
          <div key={r} className="team-member" onClick={() => r !== 'dev' && draft(`@${r} `)} title={r === 'dev' ? 'Default — just type' : `Call @${r}`}>
            <span className="avatar" style={{ background: roleUi(r).color }}><i className={`codicon codicon-${roleUi(r).icon}`} /></span>
            <div><b>@{r}</b><small>{roleUi(r).tagline}</small></div>
          </div>
        ))}
      </div>
      <div className="team-note">@product, @qa and @release are independent reviewers: after every change they check the work in the background, and @boss makes the final call.</div>
      <div className="ideas">
        {ideas.map((t) => <button key={t} className="idea" onClick={() => draft(t)}>{t}</button>)}
      </div>
    </div>
  )
}

function Composer({ running }: { running: boolean }) {
  const ctx = useStore((s) => s.composerContext)
  const atts = useStore((s) => s.composerAttachments)
  const attaching = useStore((s) => s.attaching)
  const quote = useStore((s) => s.composerQuote)
  const draftReq = useStore((s) => s.composerDraft)
  const chatId = useStore((s) => s.chat?.id)
  const [text, setText] = useState('')
  const [mention, setMention] = useState<{ q: string; idx: number } | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    if (!draftReq) return
    setText(draftReq.text)
    setTimeout(() => {
      const el = ta.current
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) }
    }, 0)
  }, [draftReq])

  useEffect(() => {
    const f = () => doSend()
    window.addEventListener('openxpy:send', f)
    return () => window.removeEventListener('openxpy:send', f)
  })

  useEffect(() => {
    const f = () => setTimeout(() => ta.current?.focus(), 0)
    window.addEventListener('openxpy:focus-composer', f)
    return () => window.removeEventListener('openxpy:focus-composer', f)
  }, [])

  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 260) + 'px'
  }, [text])

  const candidates = useMemo(() => {
    if (!mention) return []
    return allRoleIds().filter((r) => r.startsWith(mention.q.toLowerCase()))
  }, [mention])

  const doSend = () => {
    const t = (ta.current?.value ?? text).trim()
    const s = getState()
    if (running || s.attaching || (!t && !s.composerAttachments.length)) return
    setText('')
    setMention(null)
    void send(t)
  }

  const onChange = (v: string, caret: number) => {
    setText(v)
    const before = v.slice(0, caret)
    const m = before.match(/(?:^|\s)@(\w*)$/)
    setMention(m ? { q: m[1], idx: 0 } : null)
  }

  const pickMention = (r: RoleId) => {
    const el = ta.current!
    const caret = el.selectionStart
    const before = text.slice(0, caret).replace(/@\w*$/, `@${r} `)
    const v = before + text.slice(caret)
    setText(v)
    setMention(null)
    setTimeout(() => { el.focus(); el.setSelectionRange(before.length, before.length) }, 0)
  }

  const mod = getState().platform === 'darwin' ? '⌘' : 'Ctrl+'

  return (
    <div
      className={`composer${dragOver ? ' drag' : ''}`}
      onDragOver={(e) => {
        const t = e.dataTransfer.types
        if (t.includes('text/openxpy-path') || t.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragOver(true) }
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
      onDrop={(e) => {
        setDragOver(false)
        // a file from the project tree → code context; files from the desktop / Finder / Explorer → attachments
        const p = e.dataTransfer.getData('text/openxpy-path')
        if (p) { e.preventDefault(); addContext({ kind: 'file', label: relPath(p), path: p }); return }
        if (e.dataTransfer.files.length) { e.preventDefault(); void attachFiles([...e.dataTransfer.files]) }
      }}
    >
      {dragOver && <div className="drop-hint"><i className="codicon codicon-cloud-upload" /> Drop to attach</div>}
      {quote && <QuoteBox q={quote} onRemove={() => setState({ composerQuote: null })} />}
      {(atts.length > 0 || attaching > 0) && (
        <div className="att-list">
          {atts.map((a) => <AttachmentChip key={a.id} a={a} onRemove={() => removeAttachment(a.id)} />)}
          {attaching > 0 && <div className="att-chip pending"><span className="att-icon"><i className="codicon codicon-loading codicon-modifier-spin" /></span><span className="att-meta"><span className="att-name">Attaching…</span></span></div>}
        </div>
      )}
      {ctx.length > 0 && (
        <div className="ctx-chips">
          {ctx.map((c, i) => (
            <ContextChip key={i} label={c.label} onClick={() => c.path && openFile(c.path, c.startLine, c.endLine)}
              onRemove={() => setState({ composerContext: getState().composerContext.filter((_, j) => j !== i) })} />
          ))}
        </div>
      )}
      {mention && candidates.length > 0 && (
        <div className="mention-pop">
          {candidates.map((r, i) => (
            <div key={r} className={`mention-row${i === mention.idx ? ' active' : ''}`} onMouseDown={(e) => { e.preventDefault(); pickMention(r) }}>
              <span className="avatar small" style={{ background: roleUi(r).color }}><i className={`codicon codicon-${roleUi(r).icon}`} /></span>
              <b>@{r}</b><small>{roleUi(r).tagline}</small>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        value={text}
        placeholder={`Ask, or tell the AI what to build…  @ to call a role · ${mod}L adds selected code`}
        onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
        onPaste={(e) => {
          // screenshots, copied images and files copied in Explorer / Finder become attachments; plain text pastes as usual
          const files = [...e.clipboardData.files]
          if (!files.length) return
          e.preventDefault()
          void attachFiles(files)
        }}
        onKeyDown={(e) => {
          if (mention && candidates.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const d = e.key === 'ArrowDown' ? 1 : -1
              setMention({ ...mention, idx: (mention.idx + d + candidates.length) % candidates.length })
              return
            }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(candidates[mention.idx]); return }
            if (e.key === 'Escape') { setMention(null); return }
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            const modEnter = getState().settings.chatSendKey === 'mod-enter'
            if (modEnter ? e.ctrlKey || e.metaKey : !e.shiftKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); doSend() }
          }
        }}
        rows={1}
      />
      <div className="composer-bar">
        <button className="icon-btn attach-btn" title="Attach files — images, PDF, Word, PowerPoint, Keynote, text, code … (or paste / drop them here)" onClick={() => void pickAttachments()}><i className="codicon codicon-add" /></button>
        <ModelPicker />
        <span className="spacer" />
        {running
          ? <button className="btn danger small" onClick={() => chatId && window.api.stop(chatId)}><i className="codicon codicon-debug-stop" /> Stop</button>
          : <button className="btn primary small" disabled={attaching > 0 || (!text.trim() && !atts.length)} onClick={doSend}><i className="codicon codicon-send" /> Send</button>}
      </div>
    </div>
  )
}

function ModelPicker() {
  const settings = useStore((s) => s.settings)
  const p = settings.providers?.find((x) => x.id === settings.defaultProvider)
  return (
    <button className="model-pick" title="Change model (Settings → Models)" onClick={(e) => showMenu(e, [
      ...settings.providers.map((pr) => ({
        label: pr.name, icon: pr.id === settings.defaultProvider ? 'check' : 'blank',
        action: () => { void window.api.saveSettings({ ...settings, defaultProvider: pr.id }).then((s) => setState({ settings: s })) }
      })),
      { separator: true, label: '' },
      { label: 'Manage models…', icon: 'settings-gear', action: () => setState({ modal: 'settings' }) }
    ])}>
      <i className="codicon codicon-hubot" /> {p?.name || 'No model'} <i className="codicon codicon-chevron-down" />
    </button>
  )
}

function timeAgo(t: number): string {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}
