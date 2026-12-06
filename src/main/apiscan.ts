// Find HTTP endpoints in a project's source code and build request templates from the request models,
// so the API tester can show "POST /api/orders" with a JSON body that only needs values filled in.
// Static heuristics per framework: Spring (Java/Kotlin), Ktor, FastAPI, Flask, Django REST (basic), Express, NestJS.
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type { ApiEndpoint, ApiParam, ApiResponse, HttpMethod } from '@shared/types'
import { IGNORED_DIRS } from './detect'

const EXT = /\.(java|kt|py|js|ts|mjs|cjs|jsx|tsx)$/i
const MAX_FILES = 6000
const MAX_SIZE = 400_000

interface Src { rel: string; abs: string; text: string; lines: string[] }

async function readSources(root: string): Promise<Src[]> {
  const out: Src[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 12 || out.length >= MAX_FILES) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.') && !/^(test|tests|__tests__|spec)$/.test(e.name)) await walk(p, depth + 1) }
      else if (EXT.test(e.name) && !/\.(test|spec|d)\.[jt]sx?$/.test(e.name)) {
        try {
          const st = await fs.stat(p)
          if (st.size > MAX_SIZE) continue
          const text = await fs.readFile(p, 'utf8')
          out.push({ rel: path.relative(root, p).split(path.sep).join('/'), abs: p, text, lines: text.split('\n') })
        } catch { /* unreadable */ }
      }
    }
  }
  await walk(root, 0)
  return out
}

const lineOf = (text: string, idx: number) => text.slice(0, idx).split('\n').length
const joinPath = (...parts: string[]) => ('/' + parts.filter(Boolean).map((p) => p.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')).replace(/\/+/g, '/') || '/'
const id = (m: string, p: string, f: string) => crypto.createHash('sha1').update(`${m} ${p} ${f}`).digest('hex').slice(0, 12)

// ---------------- request models → JSON templates ----------------
type Field = { name: string; type: string }

/** placeholder value for a type name from any of the supported languages */
function placeholder(type: string, models: Map<string, Field[]>, depth: number): unknown {
  const t = type.replace(/\s+/g, '').replace(/\?$/, '').replace(/^Optional\[(.+)\]$/, '$1').replace(/^Optional<(.+)>$/, '$1')
  const inner = t.match(/^(?:List|Set|Collection|Iterable|Array|list|set|Sequence|MutableList)[<[](.+)[>\]]$/)?.[1] || t.match(/^(.+)\[\]$/)?.[1]
  if (inner) return [placeholder(inner, models, depth)]
  if (/^(Map|dict|Dict|Record|HashMap)\b/.test(t)) return {}
  if (/^(String|str|string|CharSequence|UUID|uuid|char|Character|EmailStr|HttpUrl|AnyUrl)$/i.test(t)) return /uuid/i.test(t) ? '00000000-0000-0000-0000-000000000000' : ''
  if (/^(int|Integer|long|Long|short|Short|byte|Byte|BigInteger|number|Number|PositiveInt|conint.*)$/.test(t)) return 0
  if (/^(float|Float|double|Double|BigDecimal|Decimal|condecimal.*|confloat.*)$/.test(t)) return 0.0
  if (/^(bool|boolean|Boolean)$/.test(t)) return false
  if (/^(LocalDate|date|Date)$/.test(t)) return '2026-01-01'
  if (/^(LocalDateTime|datetime|Instant|OffsetDateTime|ZonedDateTime|Timestamp)$/.test(t)) return '2026-01-01T00:00:00Z'
  if (/^(any|Any|Object|object|unknown|JsonNode)$/.test(t)) return null
  const model = models.get(t)
  if (model && depth < 3) return Object.fromEntries(model.map((f) => [f.name, placeholder(f.type, models, depth + 1)]))
  return ''
}

/** Request/response models declared anywhere in the project: Java classes/records, Kotlin data classes, Pydantic, TS classes/interfaces. */
function collectModels(srcs: Src[]): Map<string, Field[]> {
  const models = new Map<string, Field[]>()
  for (const s of srcs) {
    if (s.rel.endsWith('.java')) {
      for (const m of s.text.matchAll(/\brecord\s+(\w+)\s*\(([^)]*)\)/g)) {
        models.set(m[1], m[2].split(',').map((p) => p.trim().replace(/@\w+(\([^)]*\))?\s*/g, '').split(/\s+/)).filter((x) => x.length >= 2).map((x) => ({ type: x[x.length - 2], name: x[x.length - 1] })))
      }
      for (const m of s.text.matchAll(/\bclass\s+(\w+)[^{]*\{/g)) {
        const body = s.text.slice(m.index! + m[0].length, s.text.indexOf('\n}', m.index!) > 0 ? s.text.indexOf('\n}', m.index!) : undefined)
        const fields: Field[] = []
        for (const f of body.matchAll(/^\s*(?:@[\w.]+(?:\([^)]*\))?\s*)*(?:private|protected|public)\s+(?!static|final\s+static)(?:final\s+)?([\w.<>\[\], ?]+?)\s+(\w+)\s*(?:=[^;]*)?;/gm)) fields.push({ type: f[1].trim(), name: f[2] })
        if (fields.length) models.set(m[1], fields)
      }
    } else if (s.rel.endsWith('.kt')) {
      for (const m of s.text.matchAll(/\bdata\s+class\s+(\w+)\s*\(([\s\S]*?)\)\s*(?:[:{]|$)/gm)) {
        models.set(m[1], [...m[2].matchAll(/(?:val|var)\s+(\w+)\s*:\s*([\w.<>?, ]+?)\s*(?:=|,|$)/gm)].map((f) => ({ name: f[1], type: f[2].trim() })))
      }
    } else if (s.rel.endsWith('.py')) {
      for (const m of s.text.matchAll(/^class\s+(\w+)\s*\(([^)]*)\)\s*:\s*\n((?:[ \t]+.*\n?|\s*\n)*)/gm)) {
        if (!/BaseModel|Schema|TypedDict|dataclass|SQLModel/.test(m[2] + s.text.slice(Math.max(0, m.index! - 40), m.index!))) continue
        const fields = [...m[3].matchAll(/^[ \t]+(\w+)\s*:\s*([^=\n#]+)/gm)].filter((f) => !f[1].startsWith('_') && f[1] !== 'model_config' && f[1] !== 'Config').map((f) => ({ name: f[1], type: f[2].trim() }))
        if (fields.length) models.set(m[1], fields)
      }
    } else if (/\.(ts|tsx)$/.test(s.rel)) {
      for (const m of s.text.matchAll(/\b(?:class|interface)\s+(\w+)[^{]*\{([^}]*)\}/g)) {
        const fields = m[2].split(/[;\n]/).map((part) => part.trim().match(/^(?:@[\w.]+\([^)]*\)\s*)*(?:readonly\s+|public\s+|private\s+)?(\w+)\??\s*!?:\s*([^=]+?)\s*(?:=.*)?$/)).filter((f): f is RegExpMatchArray => !!f && !/\(/.test(f[0])).map((f) => ({ name: f[1], type: f[2].trim() }))
        if (fields.length) models.set(m[1], fields)
      }
    }
  }
  return models
}

const json = (v: unknown) => JSON.stringify(v, null, 2)

/** The next method/function after `from`: its name and its full parameter list (parentheses balanced). */
function nextSignature(text: string, from: number, nameRe = /(\w+)\s*\(/g): { name: string; args: string } | null {
  // skip annotations/decorators like @RequestParam(...) that come before the name
  let i = from
  for (;;) {
    nameRe.lastIndex = i
    const m = nameRe.exec(text)
    if (!m) return null
    const before = text.slice(Math.max(0, m.index - 1), m.index)
    const open = m.index + m[0].length - 1
    let depth = 0
    let j = open
    for (; j < text.length; j++) {
      if (text[j] === '(') depth++
      else if (text[j] === ')') { depth--; if (depth === 0) break }
    }
    if (before === '@' || /^(if|for|while|switch|catch|return)$/.test(m[1])) { i = j + 1; continue }
    return { name: m[1], args: text.slice(open + 1, j) }
  }
}
const pathParams = (p: string): ApiParam[] => [...p.matchAll(/\{(\w+)(?::[^}]*)?\}|<(?:\w+:)?(\w+)>|:(\w+)/g)].map((m) => ({ name: m[1] || m[2] || m[3], in: 'path' as const, required: true }))
/** normalise Flask <int:id>, Express :id → {id} */
const normPath = (p: string) => p.replace(/<(?:\w+:)?(\w+)>/g, '{$1}').replace(/:(\w+)/g, '{$1}')

// ---------------- frameworks ----------------
function spring(s: Src, models: Map<string, Field[]>): ApiEndpoint[] {
  if (!/@(Rest)?Controller|@RequestMapping/.test(s.text)) return []
  const out: ApiEndpoint[] = []
  const classMap = s.text.match(/@RequestMapping\(\s*(?:value\s*=\s*|path\s*=\s*)?\{?\s*"([^"]*)"[^)]*\)\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:open\s+)?(?:abstract\s+)?class/)?.[1] || ''
  const re = /@(Get|Post|Put|Delete|Patch|Request)Mapping\s*(\(([^)]*)\))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s.text))) {
    const args = m[3] || ''
    // skip the class-level @RequestMapping
    const after = s.text.slice(m.index + m[0].length, m.index + m[0].length + 300)
    if (/^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public\s+)?(?:open\s+)?(?:abstract\s+)?class\b/.test(after)) continue
    const sub = args.match(/(?:value|path)?\s*=?\s*\{?\s*"([^"]*)"/)?.[1] || ''
    let method: HttpMethod = (m[1] === 'Request' ? (args.match(/RequestMethod\.(\w+)/)?.[1] || 'GET') : m[1]).toUpperCase() as HttpMethod
    if (!['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) method = 'GET'
    const full = joinPath(classMap, sub)
    const found = nextSignature(s.text, m.index + m[0].length)
    const sig = found ? [null, found.name, found.args] as const : null
    const params: ApiParam[] = pathParams(full)
    let bodyTemplate: string | undefined
    let bodyType: string | undefined
    if (sig) {
      for (const q of sig[2].matchAll(/@RequestParam(?:\(([^)]*)\))?\s+(?:final\s+)?(?:(\w+)\s*:\s*([\w<>?]+)|([\w<>?]+)\s+(\w+))/g)) {
        const name = q[1]?.match(/"(\w+)"/)?.[1] || q[2] || q[5]
        params.push({ name, in: 'query', type: q[3] || q[4], required: !/required\s*=\s*false/.test(q[1] || '') })
      }
      for (const h of sig[2].matchAll(/@RequestHeader\(\s*(?:value\s*=\s*|name\s*=\s*)?"([^"]+)"/g)) params.push({ name: h[1], in: 'header' })
      const b = sig[2].match(/@RequestBody\s+(?:@\w+\s+)*(?:final\s+)?(?:(\w+)\s*:\s*([\w<>?.]+)|([\w<>?.]+)\s+\w+)/)
      if (b) { bodyType = (b[2] || b[3]).replace(/\?$/, ''); bodyTemplate = json(placeholder(bodyType, models, 0)) }
    }
    out.push({ id: id(method, full, s.rel), method, path: full, framework: 'Spring', file: s.abs, line: lineOf(s.text, m.index), handler: sig?.[1], params, bodyTemplate, bodyType })
  }
  return out
}

function ktor(s: Src): ApiEndpoint[] {
  if (!s.rel.endsWith('.kt') || !/routing\s*\{|Route\./.test(s.text)) return []
  const out: ApiEndpoint[] = []
  for (const m of s.text.matchAll(/\b(get|post|put|delete|patch)\s*\(\s*"([^"]*)"\s*\)\s*\{/g)) {
    // walk outward through route("…") { blocks above for the prefix
    const before = s.text.slice(0, m.index)
    const prefixes = [...before.matchAll(/route\s*\(\s*"([^"]*)"\s*\)\s*\{/g)].map((r) => r[1])
    const full = normPath(joinPath(...prefixes.slice(-2), m[2]))
    out.push({ id: id(m[1], full, s.rel), method: m[1].toUpperCase() as HttpMethod, path: full, framework: 'Ktor', file: s.abs, line: lineOf(s.text, m.index!), params: pathParams(full) })
  }
  return out
}

function fastapi(s: Src, models: Map<string, Field[]>): ApiEndpoint[] {
  if (!s.rel.endsWith('.py') || !/FastAPI|APIRouter/.test(s.text)) return []
  const prefixes = new Map<string, string>()
  for (const r of s.text.matchAll(/^(\w+)\s*=\s*APIRouter\(([^)]*)\)/gm)) prefixes.set(r[1], r[2].match(/prefix\s*=\s*["']([^"']*)/)?.[1] || '')
  const out: ApiEndpoint[] = []
  for (const m of s.text.matchAll(/^@(\w+)\.(get|post|put|delete|patch)\(\s*["']([^"']*)["']/gm)) {
    const full = joinPath(prefixes.get(m[1]) || '', m[3])
    const def = s.text.slice(m.index!).match(/(?:async\s+)?def\s+(\w+)\s*\(([\s\S]*?)\)\s*(?:->[^:]+)?:/)
    const params: ApiParam[] = pathParams(full)
    let bodyTemplate: string | undefined
    let bodyType: string | undefined
    for (const a of (def?.[2] || '').split(/,(?![^[(]*[\])])/)) {
      const pm = a.trim().match(/^(\w+)\s*:\s*([\w\[\], .|]+?)\s*(=\s*(.+))?$/)
      if (!pm || ['self', 'request', 'db', 'session', 'response', 'background_tasks'].includes(pm[1]) || /Depends\(/.test(pm[4] || '')) continue
      if (params.some((p) => p.name === pm[1])) continue
      const type = pm[2].replace(/\|\s*None/, '').trim()
      if (models.has(type) || /Body\(/.test(pm[4] || '')) { bodyType = type; bodyTemplate = json(placeholder(type, models, 0)) }
      else if (/Header\(/.test(pm[4] || '')) params.push({ name: pm[1].replace(/_/g, '-'), in: 'header', type })
      else params.push({ name: pm[1], in: 'query', type, required: !pm[3] })
    }
    out.push({ id: id(m[2], full, s.rel), method: m[2].toUpperCase() as HttpMethod, path: full, framework: 'FastAPI', file: s.abs, line: lineOf(s.text, m.index!), handler: def?.[1], params, bodyTemplate, bodyType })
  }
  return out
}

/** keys a handler reads from a JSON body: data["x"], data.get("x"), body.x, req.body.x, { a, b } = req.body */
function bodyKeys(code: string, lang: 'py' | 'js'): string[] {
  const keys = new Set<string>()
  if (lang === 'py') {
    const vars = new Set(['request.json', 'request.get_json()'])
    for (const v of code.matchAll(/(\w+)\s*=\s*request\.(?:get_json\([^)]*\)|json)(?!\w)/g)) vars.add(v[1])
    for (const v of vars) {
      const esc = v.replace(/[.()]/g, (c) => '\\' + c)
      for (const k of code.matchAll(new RegExp(`${esc}\\[\\s*["'](\\w+)["']\\s*\\]|${esc}\\.get\\(\\s*["'](\\w+)["']`, 'g'))) keys.add(k[1] || k[2])
    }
  } else {
    for (const k of code.matchAll(/req(?:uest)?\.body\.(\w+)/g)) keys.add(k[1])
    for (const k of code.matchAll(/\{([^{}]+)\}\s*=\s*req(?:uest)?\.body/g)) for (const n of k[1].split(',')) { const name = n.trim().split(/[:=\s]/)[0]; if (/^\w+$/.test(name)) keys.add(name) }
  }
  return [...keys]
}

/** example value for a body key, guessed from how the handler converts it */
function guessValue(code: string, key: string): unknown {
  const k = key.replace(/[.*+?^${}()|[\]\\]/g, (c) => '\\' + c)
  const around = new RegExp(`(int|float|bool|Number|parseInt|parseFloat|Boolean|Decimal)\\s*\\(\\s*[\\w.]*(?:\\[\\s*["']${k}["']\\s*\\]|\\.get\\(\\s*["']${k}["']|\\.${k}\\b)`)
  const m = code.match(around)
  if (!m) return ''
  if (/^(int|parseInt|Number)$/.test(m[1])) return 0
  if (/^(float|parseFloat|Decimal)$/.test(m[1])) return 0.0
  return false
}

function handlerBody(text: string, from: number, lang: 'py' | 'js'): string {
  if (lang === 'py') {
    const rest = text.slice(from)
    const def = rest.match(/def\s+\w+[^\n]*\n/)
    if (!def) return ''
    const start = from + def.index! + def[0].length
    const lines = text.slice(start).split('\n')
    const body: string[] = []
    for (const l of lines) { if (l.trim() && !/^[ \t]/.test(l)) break; body.push(l) }
    return body.join('\n')
  }
  return text.slice(from, from + 2500)
}

function flask(s: Src): ApiEndpoint[] {
  if (!s.rel.endsWith('.py') || !/Flask|Blueprint/.test(s.text)) return []
  const prefixes = new Map<string, string>()
  for (const b of s.text.matchAll(/^(\w+)\s*=\s*Blueprint\(([^)]*)\)/gm)) prefixes.set(b[1], b[2].match(/url_prefix\s*=\s*["']([^"']*)/)?.[1] || '')
  const out: ApiEndpoint[] = []
  for (const m of s.text.matchAll(/^@(\w+)\.(route|get|post|put|delete|patch)\(\s*["']([^"']*)["']([^)]*)\)/gm)) {
    const methods = m[2] === 'route' ? (m[4].match(/methods\s*=\s*[[(]([^\])]*)/)?.[1].match(/\w+/g) || ['GET']) : [m[2]]
    const full = normPath(joinPath(prefixes.get(m[1]) || '', m[3]))
    const code = handlerBody(s.text, m.index!, 'py')
    const keys = bodyKeys(code, 'py')
    const handler = s.text.slice(m.index!).match(/def\s+(\w+)/)?.[1]
    const queries = [...code.matchAll(/request\.args\.get\(\s*["'](\w+)["']/g)].map((q) => ({ name: q[1], in: 'query' as const }))
    for (const meth of methods) {
      const method = meth.toUpperCase() as HttpMethod
      out.push({
        id: id(method, full, s.rel), method, path: full, framework: 'Flask', file: s.abs, line: lineOf(s.text, m.index!), handler, params: [...pathParams(m[3]).map((p) => ({ ...p })), ...queries],
        bodyTemplate: keys.length && method !== 'GET' ? json(Object.fromEntries(keys.map((k) => [k, guessValue(code, k)]))) : undefined
      })
    }
  }
  return out
}

function express(s: Src): ApiEndpoint[] {
  if (!/\.(js|ts|mjs|cjs)$/.test(s.rel) || !/express|Router\(|fastify|hono|koa/i.test(s.text)) return []
  const out: ApiEndpoint[] = []
  for (const m of s.text.matchAll(/\b(app|router|server|api|\w+Router)\.(get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g)) {
    const full = normPath(m[3])
    const code = handlerBody(s.text, m.index!, 'js')
    const keys = bodyKeys(code, 'js')
    const method = m[2].toUpperCase() as HttpMethod
    out.push({ id: id(method, full, s.rel), method, path: full, framework: 'Express', file: s.abs, line: lineOf(s.text, m.index!), params: pathParams(full), bodyTemplate: keys.length && method !== 'GET' ? json(Object.fromEntries(keys.map((k) => [k, guessValue(code, k)]))) : undefined })
  }
  return out
}

function nest(s: Src, models: Map<string, Field[]>): ApiEndpoint[] {
  if (!s.rel.endsWith('.ts') || !/@Controller\(/.test(s.text)) return []
  const base = s.text.match(/@Controller\(\s*['"`]?([^'"`)]*)['"`]?\s*\)/)?.[1] || ''
  const out: ApiEndpoint[] = []
  for (const m of s.text.matchAll(/@(Get|Post|Put|Delete|Patch)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g)) {
    const full = normPath(joinPath(base, m[2] || ''))
    const found = nextSignature(s.text, m.index! + m[0].length)
    const sig = found ? [null, found.name, found.args] as const : null
    const params: ApiParam[] = pathParams(full)
    let bodyTemplate: string | undefined
    let bodyType: string | undefined
    for (const q of (sig?.[2] || '').matchAll(/@Query\(\s*['"`](\w+)['"`]\s*\)\s*\w+\??\s*:\s*(\w+)/g)) params.push({ name: q[1], in: 'query', type: q[2] })
    const b = (sig?.[2] || '').match(/@Body\(\)\s*\w+\s*:\s*(\w+)/)
    if (b) { bodyType = b[1]; bodyTemplate = json(placeholder(b[1], models, 0)) }
    out.push({ id: id(m[1], full, s.rel), method: m[1].toUpperCase() as HttpMethod, path: full, framework: 'NestJS', file: s.abs, line: lineOf(s.text, m.index!), handler: sig?.[1], params, bodyTemplate, bodyType })
  }
  return out
}

const cache = new Map<string, { at: number; list: ApiEndpoint[] }>()
export async function scanEndpoints(root: string, refresh = false): Promise<ApiEndpoint[]> {
  const hit = cache.get(root)
  if (hit && !refresh && Date.now() - hit.at < 30_000) return hit.list
  const srcs = await readSources(root)
  const models = collectModels(srcs)
  const list: ApiEndpoint[] = []
  for (const s of srcs) list.push(...spring(s, models), ...ktor(s), ...fastapi(s, models), ...flask(s), ...express(s), ...nest(s, models))
  const seen = new Set<string>()
  const unique = list.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
  unique.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  cache.set(root, { at: Date.now(), list: unique })
  return unique
}

// ---------------- sending requests ----------------
export async function sendHttp(req: { method: string; url: string; headers: Record<string, string>; body?: string }): Promise<ApiResponse> {
  const t = Date.now()
  try {
    let url = req.url.trim()
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url
    const res = await fetch(url, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method.toUpperCase()) || !req.body ? undefined : req.body,
      signal: AbortSignal.timeout(120_000),
      redirect: 'follow'
    })
    const buf = Buffer.from(await res.arrayBuffer())
    const contentType = res.headers.get('content-type') || ''
    const textual = /json|text|xml|html|javascript|csv|yaml|x-www-form/i.test(contentType) || !contentType
    return {
      status: res.status, statusText: res.statusText, ms: Date.now() - t, size: buf.length, contentType,
      headers: [...res.headers.entries()],
      body: textual ? buf.subarray(0, 5_000_000).toString('utf8') : `<${buf.length} bytes of ${contentType}>`
    }
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } }
    const code = err.cause?.code
    const msg = code === 'ECONNREFUSED' ? 'Connection refused — is the server running? Start it from the Run panel.'
      : code === 'ENOTFOUND' ? 'Unknown host. Check the URL.'
      : err.name === 'TimeoutError' ? 'The server did not answer within 2 minutes.'
      : err.message
    return { status: 0, statusText: 'Error', ms: Date.now() - t, size: 0, headers: [], body: '', contentType: '', error: msg }
  }
}
