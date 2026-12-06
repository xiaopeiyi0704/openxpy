// A tiny MCP server (streamable HTTP, JSON responses) on localhost that gives any MCP-capable agent CLI
// tools to drive the IDE: open a file at a line, read what the user is looking at / has selected.
// The agent CLI connects with a per-launch bearer token, so other local processes can't use it.
import http from 'node:http'
import crypto from 'node:crypto'
import path from 'node:path'
import { existsSync } from 'node:fs'
import type { IdeContext, OpenRequest } from '@shared/types'

type Handlers = {
  open: (req: OpenRequest) => void
  context: () => IdeContext
  /** run configurations / processes of the project that contains cwd */
  runs: (cwd: string) => Promise<string>
  startRun: (cwd: string, name: string) => Promise<string>
  stopRun: (cwd: string, name: string) => Promise<string>
  output: (cwd: string, name: string, lines: number, filter?: string) => Promise<string>
  problems: (cwd: string) => Promise<string>
  debugState: (cwd: string) => Promise<string>
  debugEvaluate: (cwd: string, expr: string) => Promise<string>
  snapshots: (cwd: string) => Promise<string>
  dbList: (cwd: string) => Promise<string>
  architecture: (cwd: string) => Promise<string>
  flow: (cwd: string, method?: string, path?: string, file?: string, line?: number) => Promise<string>
  showFlow: (cwd: string, method?: string, path?: string, file?: string, line?: number) => Promise<string>
  dbSchema: (cwd: string, name: string, table?: string) => Promise<string>
  dbQuery: (cwd: string, name: string, sql: string) => Promise<string>
  apiList: (cwd: string) => Promise<string>
  httpSend: (cwd: string, method: string, url: string, headers: Record<string, string>, body?: string) => Promise<string>
}

const TOKEN = crypto.randomBytes(24).toString('hex')
let port = 0
let handlers: Handlers | null = null

const TOOLS = [
  {
    name: 'open_file',
    description:
      'Open a file in the user\'s IDE editor and scroll to / highlight a line range. Use this whenever you point the user ' +
      'at code (the place you found, the function you explain, the line you changed) so they see it immediately. ' +
      'Paths may be absolute or relative to the project root.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path (absolute, or relative to the project root)' },
        line: { type: 'number', description: '1-based line to reveal' },
        endLine: { type: 'number', description: 'Optional 1-based last line of the range to highlight' }
      },
      required: ['path']
    }
  },
  {
    name: 'get_ide_context',
    description:
      'What the user is looking at in the IDE right now: the active file, cursor line, current selection (text) and open tabs. ' +
      'Call this when the user says "this", "here", "the selected code" etc.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'list_runs',
    description: "List the project's run configurations (servers, builds, tests, Maven/Gradle/npm tasks) with their status (running / exited / failed), " +
      'and any URLs they serve. Use this before starting or debugging the app.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'start_run',
    description: 'Start (or restart) a run configuration by name, e.g. "Run Spring Boot app", "mvn test", "dev". The user sees it in the IDE Run panel. ' +
      'Prefer this over running long-lived servers in your own shell.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  },
  {
    name: 'stop_run',
    description: 'Stop a running configuration by name.',
    inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  },
  {
    name: 'get_run_output',
    description: 'Read the latest output/log lines of a run configuration or a tailed log file (by name). Use it to check whether a server started, ' +
      'read errors and stack traces, or verify a build/test result.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        lines: { type: 'number', description: 'How many of the last lines (default 200, max 2000)' },
        filter: { type: 'string', description: 'Optional case-insensitive text to keep only matching lines (e.g. "error")' }
      },
      required: ['name']
    }
  },
  {
    name: 'get_problems',
    description: "Compiler / type-checker diagnostics (errors and warnings) that the IDE's language servers currently report for open files.",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_debug_state',
    description: 'If the user is debugging: where the program is paused (reason, call stack with file:line) and the local variables of the top frame. ' +
      'Use it when the user asks "why is this value wrong", "what is happening here" during a debug session.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'debug_evaluate',
    description: 'Evaluate an expression in the paused program (top stack frame), e.g. "order.total", "len(items)", "user.getRoles()".',
    inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] }
  },
  {
    name: 'get_architecture',
    description: 'A static map of the project: modules grouped into layers (UI / API / Service / Data), their dependencies, HTTP endpoints and the database tables the code touches. Use it to orient yourself in an unfamiliar codebase.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_request_flow',
    description: 'Trace a request through the code: from the UI that calls an endpoint, through handler → services → repositories, down to the database tables (static analysis). ' +
      'Give either method+path of an endpoint (e.g. POST /api/orders) or file+line of a function.',
    inputSchema: { type: 'object', properties: { method: { type: 'string' }, path: { type: 'string' }, file: { type: 'string' }, line: { type: 'number' } } }
  },
  {
    name: 'show_request_flow',
    description: 'Open the request-flow DIAGRAM for an endpoint or function in the user\'s IDE (same arguments as get_request_flow). Use it when explaining a flow so the user can see it.',
    inputSchema: { type: 'object', properties: { method: { type: 'string' }, path: { type: 'string' }, file: { type: 'string' }, line: { type: 'number' } } }
  },
  {
    name: 'list_databases',
    description: 'The database connections the user configured in the IDE (PostgreSQL, MySQL, Oracle, SQL Server).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'db_schema',
    description: 'Tables and columns of a database connection (or one table). Use before writing SQL.',
    inputSchema: { type: 'object', properties: { connection: { type: 'string', description: 'Connection name (default: the first one)' }, table: { type: 'string' } } }
  },
  {
    name: 'run_sql',
    description: 'Run a READ-ONLY SQL query (SELECT / WITH / SHOW / EXPLAIN) on a database connection and get the rows (max 200). ' +
      'Writes are blocked here — if data must change, show the SQL to the user instead.',
    inputSchema: { type: 'object', properties: { connection: { type: 'string' }, sql: { type: 'string' } }, required: ['sql'] }
  },
  {
    name: 'list_api_endpoints',
    description: 'HTTP endpoints found in the project source (method, path, framework, handler file:line, request body type).',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'send_http_request',
    description: 'Send an HTTP request (e.g. to the app running locally — see list_runs for its URL) and get status, key headers and body.',
    inputSchema: {
      type: 'object',
      properties: { method: { type: 'string' }, url: { type: 'string' }, headers: { type: 'object', additionalProperties: { type: 'string' } }, body: { type: 'string', description: 'Raw body, usually JSON' } },
      required: ['method', 'url']
    }
  },
  {
    name: 'get_snapshots',
    description: 'Variables captured by snapshot points (breakpoints that record state without stopping the program). Newest first.',
    inputSchema: { type: 'object', properties: {} }
  }
]

/** cwd of the agent that owns the connection is passed as a query param so relative paths resolve. */
type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }
async function callTool(name: string, args: Record<string, unknown>, cwd: string): Promise<ToolResult> {
  const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError } : {}) })
  if (!handlers) return text('IDE is not ready', true)
  if (name === 'open_file') {
    const raw = String(args.path || '')
    if (!raw) return text('path is required', true)
    const abs = path.isAbsolute(raw) ? raw : path.join(cwd, raw)
    if (!existsSync(abs)) return text(`File not found: ${abs}`, true)
    const line = Number(args.line) || undefined
    const endLine = Number(args.endLine) || undefined
    handlers.open({ path: abs, line, endLine, focus: false })
    return text(`Opened ${abs}${line ? `:${line}` : ''} in the IDE.`)
  }
  if (name === 'get_ide_context') return text(JSON.stringify(handlers.context(), null, 2))
  try {
    if (name === 'list_runs') return text(await handlers.runs(cwd))
    if (name === 'start_run') return text(await handlers.startRun(cwd, String(args.name || '')))
    if (name === 'stop_run') return text(await handlers.stopRun(cwd, String(args.name || '')))
    if (name === 'get_run_output') return text(await handlers.output(cwd, String(args.name || ''), Math.min(Number(args.lines) || 200, 2000), args.filter ? String(args.filter) : undefined))
    if (name === 'get_problems') return text(await handlers.problems(cwd))
    if (name === 'get_debug_state') return text(await handlers.debugState(cwd))
    if (name === 'debug_evaluate') return text(await handlers.debugEvaluate(cwd, String(args.expression || '')))
    if (name === 'get_snapshots') return text(await handlers.snapshots(cwd))
    if (name === 'list_databases') return text(await handlers.dbList(cwd))
    if (name === 'get_architecture') return text(await handlers.architecture(cwd))
    if (name === 'get_request_flow' || name === 'show_request_flow') {
      const a = [args.method ? String(args.method).toUpperCase() : undefined, args.path ? String(args.path) : undefined, args.file ? String(args.file) : undefined, Number(args.line) || undefined] as const
      if (name === 'show_request_flow') await handlers.showFlow(cwd, ...a)
      return text(await handlers.flow(cwd, ...a))
    }
    if (name === 'db_schema') return text(await handlers.dbSchema(cwd, String(args.connection || ''), args.table ? String(args.table) : undefined))
    if (name === 'run_sql') return text(await handlers.dbQuery(cwd, String(args.connection || ''), String(args.sql || '')))
    if (name === 'list_api_endpoints') return text(await handlers.apiList(cwd))
    if (name === 'send_http_request') return text(await handlers.httpSend(cwd, String(args.method || 'GET').toUpperCase(), String(args.url || ''), (args.headers as Record<string, string>) || {}, args.body != null ? (typeof args.body === 'string' ? args.body : JSON.stringify(args.body)) : undefined))
  } catch (e) { return text((e as Error).message, true) }
  return text(`Unknown tool: ${name}`, true)
}

function rpcResult(id: unknown, result: unknown) { return { jsonrpc: '2.0', id, result } }
function rpcError(id: unknown, code: number, message: string) { return { jsonrpc: '2.0', id, error: { code, message } } }

async function handleRpc(msg: { id?: unknown; method?: string; params?: Record<string, unknown> }, cwd: string): Promise<unknown | null> {
  const { id, method, params = {} } = msg
  if (id === undefined || id === null) return null // notification
  switch (method) {
    case 'initialize':
      return rpcResult(id, {
        protocolVersion: (params.protocolVersion as string) || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'openxpy-ide', version: '0.1.0' }
      })
    case 'ping': return rpcResult(id, {})
    case 'tools/list': return rpcResult(id, { tools: TOOLS })
    case 'tools/call':
      return rpcResult(id, await callTool(String(params.name), (params.arguments as Record<string, unknown>) || {}, cwd))
    default: return rpcError(id, -32601, `Method not found: ${method}`)
  }
}

export function startIdeBridge(h: Handlers): Promise<void> {
  handlers = h
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname !== '/mcp') { res.writeHead(404).end(); return }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) { res.writeHead(401).end(); return }
    if (req.method === 'GET') { res.writeHead(405).end(); return } // no server-initiated stream
    if (req.method === 'DELETE') { res.writeHead(200).end(); return }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let body = ''
    req.on('data', (c) => { body += c; if (body.length > 5e6) req.destroy() })
    req.on('end', async () => {
      let parsed: unknown
      try { parsed = JSON.parse(body) } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(rpcError(null, -32700, 'Parse error')))
        return
      }
      const cwd = url.searchParams.get('cwd') || process.cwd()
      const batch = Array.isArray(parsed) ? parsed : [parsed]
      const replies = (await Promise.all(batch.map((m) => handleRpc(m as never, cwd)))).filter((r) => r !== null)
      if (!replies.length) { res.writeHead(202).end(); return }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'openxpy' })
      res.end(JSON.stringify(Array.isArray(parsed) ? replies : replies[0]))
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    port = (server.address() as { port: number }).port
    resolve()
  }))
}

/** --mcp-config JSON for claude-cli (and other CLIs that accept the same shape). */
export function mcpConfigJson(cwd: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    mcpServers: {
      ...extra,
      openxpy: {
        type: 'http',
        url: `http://127.0.0.1:${port}/mcp?cwd=${encodeURIComponent(cwd)}`,
        headers: { Authorization: `Bearer ${TOKEN}` }
      }
    }
  })
}

export const IDE_TOOL_NAMES = TOOLS.map((t) => `mcp__openxpy__${t.name}`)
