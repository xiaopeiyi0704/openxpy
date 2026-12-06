// Model providers: one interface over agent CLIs (Claude Code, any custom CLI) and HTTP APIs
// (Anthropic, OpenAI-compatible incl. Ollama / LM Studio / vLLM / OpenRouter).
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import type { AgentMode, Attachment, ProviderConfig, ToolUse } from '@shared/types'
import { prepare } from './attachments'
import { resolveCommand } from './env'
import { IDE_TOOL_NAMES, mcpConfigJson } from './ideBridge'
import { projectEnv } from './runner'
import { pluginMcpServers } from './plugins'
import { getProjects } from './store'

/** project that contains a directory (plugins are per project) */
function projectIdAt(cwd: string): string | undefined {
  const c = path.resolve(cwd).toLowerCase()
  return getProjects().filter((p) => c === path.resolve(p.path).toLowerCase() || c.startsWith(path.resolve(p.path).toLowerCase() + path.sep)).sort((a, b) => b.path.length - a.path.length)[0]?.id
}

/** What a run is allowed to do. */
export type Capability =
  | 'agent'      // the dev role: read, edit, run commands (bounded by AgentMode)
  | 'review'     // read-only reviewer: read files + git inspection
  | 'test'       // QA: read-only on source, but may run the project's tests/builds in the sandbox

export interface RunOptions {
  provider: ProviderConfig
  cwd: string
  system: string
  /** the new user turn */
  prompt: string
  /** files the user attached to this turn (images, PDFs, documents …) */
  attachments?: Attachment[]
  /** prior turns, used by providers without server-side sessions */
  history: { role: 'user' | 'assistant'; text: string }[]
  sessionId?: string
  capability: Capability
  agentMode: AgentMode
  signal: AbortSignal
  onText: (delta: string) => void
  onTool: (tool: ToolUse) => void
  onSession: (id: string) => void
}

export interface RunResult { text: string; error?: string }

export function runProvider(o: RunOptions): Promise<RunResult> {
  switch (o.provider.kind) {
    case 'claude-cli': return runClaudeCli(o)
    case 'anthropic': return runAnthropic(o)
    case 'openai': return runOpenAI(o)
    case 'custom-cli': return runCustomCli(o)
    default: return Promise.resolve({ text: '', error: `Unknown provider kind ${(o.provider as ProviderConfig).kind}` })
  }
}

// ---------- helpers ----------
function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || !child.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGTERM')
}

function toolSummary(name: string, input: Record<string, unknown> | undefined, cwd: string): ToolUse {
  const i = input || {}
  const abs = (p: unknown) => (typeof p === 'string' && p ? (path.isAbsolute(p) ? p : path.join(cwd, p)) : undefined)
  const short = name.replace(/^mcp__openxpy__/, 'ide.')
  const file = abs(i.file_path ?? i.notebook_path ?? (name.startsWith('mcp__openxpy__open_file') ? i.path : undefined))
  if (file) return { name: short, detail: path.relative(cwd, file) || file, file, line: Number(i.line ?? i.offset) || undefined }
  const detail = [i.command, i.pattern, i.query, i.url, i.description].find((v) => typeof v === 'string') as string | undefined
  return { name: short, detail: detail?.slice(0, 200) }
}

/** Claude-style content blocks for the new user turn: attachments first, then the text. */
async function userContent(o: RunOptions, agent: boolean): Promise<any[]> {
  if (!o.attachments?.length) return [{ type: 'text', text: o.prompt }]
  const p = await prepare(o.attachments, { pdf: true, images: true, agent })
  return [...p.blocks, { type: 'text', text: withNotes(p.text, o.prompt) }]
}
const withNotes = (notes: string, prompt: string) => (notes ? `${notes}\n\n${prompt}` : prompt)

/** Plain-text prompt for providers that take text only (attachments become notes / inlined text). */
async function textPrompt(o: RunOptions, agent: boolean): Promise<string> {
  if (!o.attachments?.length) return o.prompt
  const p = await prepare(o.attachments, { pdf: false, images: false, agent })
  return withNotes(p.text, o.prompt)
}

function transcript(history: RunOptions['history'], prompt: string): string {
  if (!history.length) return prompt
  const lines = history.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
  return `Conversation so far:\n\n${lines.join('\n\n')}\n\nUser: ${prompt}`
}

// ---------- Claude Code CLI ----------
const READ_CMDS = ['git diff', 'git status', 'git log', 'git show', 'git blame', 'git branch', 'git rev-parse', 'git ls-files',
  'ls', 'dir', 'cat', 'type', 'head', 'tail', 'wc', 'find', 'grep', 'rg', 'pwd', 'tree', 'Get-ChildItem', 'Get-Content', 'Select-String']
const BUILD_CMDS = ['.venv/Scripts/python.exe', '.venv\\Scripts\\python.exe','.venv/Scripts/python', '.venv/bin/python', 'venv/bin/python', 'venv/Scripts/python.exe',
  'npm', 'npx', 'pnpm', 'yarn', 'bun', 'node', 'python', 'python3', 'py', 'pytest', 'pip', 'uv', 'poetry',
  'mvn', 'mvnw', './mvnw', 'mvnw.cmd', 'gradle', 'gradlew', './gradlew', 'gradlew.bat', 'java', 'javac', 'kotlinc',
  'go', 'cargo', 'dotnet', 'make', 'tsc', 'eslint', 'prettier', 'jest', 'vitest']
/** dev only (never reviewers): routine local git writes */
const GIT_DEV_CMDS = ['git add', 'git stash', 'git checkout', 'git switch', 'git restore', 'git -C']
const shellRules = (cmds: string[]) => cmds.flatMap((c) => [`Bash(${c}:*)`, `PowerShell(${c}:*)`])
const SHELL_NOTE = '\n\nShell rules in this environment: run ONE simple command per call. Do not chain with &&, ;, | or cd — ' +
  'use flags instead (git -C <dir>, npm --prefix <dir>, mvn -f <dir>/pom.xml, pytest <path>). Allowed: git inspection, file listing, ' +
  "and the project's build/test tools (npm, node, python, pytest, mvn, gradle, go, cargo …). Other commands are denied automatically. " +
  "`python` and `pip` already point to the project's virtualenv, and JDK/Maven/Gradle installed by the IDE are on PATH."

async function runClaudeCli(o: RunOptions): Promise<RunResult> {
  const cmd = await resolveCommand(o.provider.command || 'claude')
  const extraMcp = pluginMcpServers(projectIdAt(o.cwd))
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--mcp-config', mcpConfigJson(o.cwd, extraMcp), '--append-system-prompt', o.system]
  // tools of plugin MCP servers are allowed like the IDE's own
  const pluginTools = Object.keys(extraMcp).map((k) => `mcp__${k}`)
  IDE_TOOL_NAMES.push(...pluginTools.filter((t) => !IDE_TOOL_NAMES.includes(t)))
  if (o.provider.model) args.push('--model', o.provider.model)
  // The OS sandbox (which lets Bash run freely but confined) exists on macOS/Linux only. Where it is missing
  // (Windows), unattended runs get an explicit allowlist of read-only + build/test commands instead.
  const sandboxed = process.platform !== 'win32'
  const sandboxSettings = JSON.stringify({ sandbox: { enabled: true, autoAllowBashIfSandboxed: true } })
  const readOnly = ['Read', 'Grep', 'Glob', 'LS', ...shellRules(READ_CMDS), ...IDE_TOOL_NAMES]
  if (o.capability === 'agent') {
    if (o.agentMode === 'full') args.push('--permission-mode', 'bypassPermissions', '--allowedTools', ...IDE_TOOL_NAMES)
    else if (sandboxed) args.push('--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--settings', sandboxSettings, '--allowedTools', ...IDE_TOOL_NAMES)
    else args.push('--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--allowedTools', ...readOnly, ...shellRules([...BUILD_CMDS, ...GIT_DEV_CMDS]))
  } else {
    args.push('--permission-mode', 'default', '--permission-prompts', 'none', '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit')
    if (o.capability === 'test') {
      // QA may run tests/builds; source edits stay disallowed above.
      if (sandboxed) args.push('--settings', sandboxSettings, '--allowedTools', ...readOnly)
      else args.push('--allowedTools', ...readOnly, ...shellRules(BUILD_CMDS))
    } else args.push('--allowedTools', ...readOnly)
  }
  if (!sandboxed && !(o.capability === 'agent' && o.agentMode === 'full')) {
    args[args.indexOf('--append-system-prompt') + 1] += SHELL_NOTE
  }
  if (o.sessionId) args.push('--resume', o.sessionId)

  const content = await userContent(o, true)
  return new Promise((resolve) => {
    const child = spawn(cmd.file, args, { cwd: o.cwd, env: projectEnv(o.cwd), shell: cmd.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
    let reply = ''
    let stderr = ''
    let buf = ''
    let resultError: string | null = null
    let aborted = false
    const seenTools = new Set<string>()
    o.signal.addEventListener('abort', () => { aborted = true; killTree(child) }, { once: true })

    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        let ev: any
        try { ev = JSON.parse(line) } catch { continue }
        if (ev.session_id) o.onSession(ev.session_id)
        if (ev.type === 'stream_event') {
          const e = ev.event
          if (e.type === 'message_start' && reply && !reply.endsWith('\n\n')) { reply += '\n\n'; o.onText('\n\n') }
          else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') { reply += e.delta.text; o.onText(e.delta.text) }
        } else if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          // complete assistant message: tool calls with their full input
          for (const b of ev.message.content) {
            if (b.type === 'tool_use' && !seenTools.has(b.id)) { seenTools.add(b.id); o.onTool(toolSummary(b.name, b.input, o.cwd)) }
          }
        } else if (ev.type === 'result') {
          if (ev.is_error || ev.subtype !== 'success') resultError = ev.result || ev.subtype
          else if (!reply && ev.result) { reply = ev.result; o.onText(ev.result) }
        }
      }
    })
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    child.on('error', (err) => { stderr += err.message })
    child.on('close', (code) => {
      if (aborted) return resolve({ text: reply })
      const error = resultError || (code !== 0 ? stderr.trim() || `claude exited with code ${code}` : undefined)
      resolve({ text: reply, error: error ? String(error).slice(0, 4000) : undefined })
    })
  })
}

// ---------- custom CLI (Codex, Gemini CLI, aider, ollama run ...) ----------
function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}

async function runCustomCli(o: RunOptions): Promise<RunResult> {
  if (!o.provider.command) return { text: '', error: 'This provider has no command configured (Settings → Models).' }
  const cmd = await resolveCommand(o.provider.command)
  const full = `${o.system}\n\n${transcript(o.history, await textPrompt(o, true))}`
  let usedPlaceholder = false
  const args = splitArgs(o.provider.args || '').map((a) => (a.includes('{prompt}') ? ((usedPlaceholder = true), a.replace('{prompt}', full)) : a))
  return new Promise((resolve) => {
    const child = spawn(cmd.file, args, { cwd: o.cwd, env: process.env, shell: cmd.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    if (usedPlaceholder) child.stdin.end()
    else child.stdin.end(full)
    let text = ''
    let stderr = ''
    let aborted = false
    o.signal.addEventListener('abort', () => { aborted = true; killTree(child) }, { once: true })
    child.stdout.on('data', (d: Buffer) => { const s = d.toString('utf8'); text += s; o.onText(s) })
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8') })
    child.on('error', (err) => { stderr += err.message })
    child.on('close', (code) => {
      if (aborted) return resolve({ text })
      resolve({ text, error: code !== 0 ? (stderr.trim() || `${o.provider.command} exited with code ${code}`).slice(0, 4000) : undefined })
    })
  })
}

// ---------- HTTP APIs (chat only for now; agent tools over API come later) ----------
async function* sseLines(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line.startsWith('data:')) yield line.slice(5).trim()
    }
  }
}

const API_NOTE =
  '\n\n(You are connected through an API without file tools: you cannot read or edit files yourself. Work from what the user ' +
  'pastes or attaches. When you reference code, write locations as `path/to/file.ext:line` so the IDE can link them.)'

async function runAnthropic(o: RunOptions): Promise<RunResult> {
  const base = (o.provider.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '')
  const messages = [...o.history.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: await userContent(o, false) }]
  let text = ''
  try {
    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      signal: o.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': o.provider.apiKey || '', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: o.provider.model || 'claude-sonnet-5-5', max_tokens: 16000, system: o.system + API_NOTE, messages, stream: true })
    })
    if (!res.ok) return { text: '', error: `Anthropic API ${res.status}: ${(await res.text()).slice(0, 2000)}` }
    for await (const data of sseLines(res)) {
      let ev: any
      try { ev = JSON.parse(data) } catch { continue }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; o.onText(ev.delta.text) }
      if (ev.type === 'error') return { text, error: ev.error?.message || 'API error' }
    }
    return { text }
  } catch (e) {
    if (o.signal.aborted) return { text }
    return { text, error: (e as Error).message }
  }
}

/** OpenAI-compatible: images as data URLs, everything else as text. */
async function openAiContent(o: RunOptions): Promise<string | any[]> {
  if (!o.attachments?.length) return o.prompt
  const p = await prepare(o.attachments, { pdf: false, images: true, agent: false })
  const parts: any[] = p.blocks.flatMap((b) => (b.type === 'image' ? [{ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } }] : []))
  parts.push({ type: 'text', text: withNotes(p.text, o.prompt) })
  return parts
}

async function runOpenAI(o: RunOptions): Promise<RunResult> {
  const base = (o.provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')
  const messages = [{ role: 'system', content: o.system + API_NOTE }, ...o.history.map((m) => ({ role: m.role, content: m.text })), { role: 'user', content: await openAiContent(o) }]
  let text = ''
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (o.provider.apiKey) headers.authorization = `Bearer ${o.provider.apiKey}`
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST', signal: o.signal, headers,
      body: JSON.stringify({ model: o.provider.model || 'gpt-4o', messages, stream: true })
    })
    if (!res.ok) return { text: '', error: `API ${res.status}: ${(await res.text()).slice(0, 2000)}` }
    for await (const data of sseLines(res)) {
      if (data === '[DONE]') break
      let ev: any
      try { ev = JSON.parse(data) } catch { continue }
      const d = ev.choices?.[0]?.delta?.content
      if (d) { text += d; o.onText(d) }
    }
    return { text }
  } catch (e) {
    if (o.signal.aborted) return { text }
    return { text, error: (e as Error).message }
  }
}
