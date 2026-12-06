// Static architecture analysis: files → modules → layers (UI / API / Service / Data / DB), import & call edges,
// database tables touched by the code, frontend calls matched to backend endpoints, and request-flow tracing
// from an endpoint (or any function) down to the database. Language-agnostic heuristics, no build needed.
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ApiEndpoint, ArchEdge, ArchFile, ArchGraph, ArchModule, ArchTable, FlowEdge, FlowNode, Layer, RequestFlow } from '@shared/types'
import { IGNORED_DIRS } from './detect'
import { scanEndpoints } from './apiscan'

const EXT = /\.(py|js|jsx|ts|tsx|mjs|cjs|vue|svelte|java|kt|kts|go|rb|php|cs)$/i
const MAX_FILES = 8000
const MAX_SIZE = 500_000

interface Src { rel: string; abs: string; text: string; lang: 'py' | 'js' | 'java' | 'kt' | 'other' }

const langOf = (rel: string): Src['lang'] =>
  /\.py$/.test(rel) ? 'py' : /\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte)$/.test(rel) ? 'js' : /\.java$/.test(rel) ? 'java' : /\.kts?$/.test(rel) ? 'kt' : 'other'

async function readAll(root: string): Promise<Src[]> {
  const out: Src[] = []
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 14 || out.length >= MAX_FILES) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!IGNORED_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(p, depth + 1) }
      else if (EXT.test(e.name) && !/\.d\.ts$|\.min\.js$/.test(e.name)) {
        try {
          const st = await fs.stat(p)
          if (st.size > MAX_SIZE) continue
          const rel = path.relative(root, p).split(path.sep).join('/')
          out.push({ rel, abs: p, text: await fs.readFile(p, 'utf8'), lang: langOf(rel) })
        } catch { /* skip */ }
      }
    }
  }
  await walk(root, 0)
  return out
}

// ---------------- layers ----------------
export const LAYER_ORDER: Layer[] = ['ui', 'api', 'service', 'data', 'db', 'external', 'other', 'config', 'test']

function classify(s: Src, endpoints: number): Layer {
  const r = s.rel.toLowerCase()
  const base = r.split('/').pop()!
  if (/(^|\/)(tests?|__tests__|spec|e2e)\//.test(r) || /(^test_.*\.py|_test\.(py|go)|\.(test|spec)\.[jt]sx?|tests?\.(java|kt))$/.test(base)) return 'test'
  if (endpoints > 0 || /(controller|router|routes?|endpoint|resource|handler|api)s?\b|views\.py$|urls\.py$/.test(base.replace(/\.\w+$/, '')) || /(^|\/)(controllers?|routers?|routes|api|handlers|endpoints|resources)\//.test(r)) {
    if (s.lang !== 'js' || endpoints > 0 || !/\.(tsx|jsx|vue|svelte)$/.test(r)) return 'api'
  }
  if (/\.(tsx|jsx|vue|svelte)$/.test(r) || (s.lang === 'js' && /(^|\/)(components?|pages|views|ui|frontend|client|web|public|renderer|screens|app\/routes|hooks|layouts|widgets)\//.test(r))) return 'ui'
  if (/(repo|repository|repositories|dao|model|models|entity|entities|schema|schemas|db|database|migrations?|orm|mapper|persistence|store|dal)\b/.test(r)) return 'data'
  if (/(service|services|usecase|use_cases?|domain|manager|logic|core|business|workflow|interactor)\b/.test(r)) return 'service'
  if (/(config|settings|env|setup|bootstrap|main|app|index|server|application|program|wsgi|asgi|manage)\.\w+$/.test(base) || /(^|\/)(config|conf|settings)\//.test(r)) return 'config'
  if (/\b(select|insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i.test(s.text) && /["'`]/.test(s.text)) return 'data'
  return 'other'
}

// ---------------- imports ----------------
function buildResolver(srcs: Src[], root: string) {
  const byRel = new Map(srcs.map((s) => [s.rel, s]))
  // python modules: a/b/c.py → a.b.c (also without a leading src/)
  const pyMods = new Map<string, string>()
  for (const s of srcs) if (s.lang === 'py') {
    const mod = s.rel.replace(/\.py$/, '').replace(/\/__init__$/, '').split('/').join('.')
    pyMods.set(mod, s.rel)
    for (const prefix of ['src.', 'app.', 'backend.', 'server.']) if (mod.startsWith(prefix)) pyMods.set(mod.slice(prefix.length), s.rel)
  }
  // java/kotlin: fully-qualified class name → file
  const jvm = new Map<string, string>()
  const jvmByPkg = new Map<string, { cls: string; rel: string }[]>()
  for (const s of srcs) if (s.lang === 'java' || s.lang === 'kt') {
    const pkg = s.text.match(/^\s*package\s+([\w.]+)/m)?.[1] || ''
    const classes = new Set([path.basename(s.rel).replace(/\.\w+$/, ''), ...[...s.text.matchAll(/\b(?:class|interface|object|enum|record)\s+(\w+)/g)].map((m) => m[1])])
    for (const c of classes) {
      jvm.set(pkg ? `${pkg}.${c}` : c, s.rel)
      const list = jvmByPkg.get(pkg) || []
      list.push({ cls: c, rel: s.rel })
      jvmByPkg.set(pkg, list)
    }
  }
  // TypeScript path aliases (tsconfig "paths"), e.g. "@shared/*": ["./src/shared/*"]
  const aliases: [string, string][] = []
  try {
    const fsSync = require('node:fs') as typeof import('node:fs')
    for (const f of fsSync.readdirSync(root).filter((x: string) => /^tsconfig.*\.json$/.test(x))) {
      const text = fsSync.readFileSync(path.join(root, f), 'utf8')
      let cfg: { compilerOptions?: { paths?: Record<string, string[]> } }
      // plain JSON first; "@shared/*" contains "/*", so only strip whole-line comments + trailing commas as a fallback
      try { cfg = JSON.parse(text) } catch { cfg = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/,\s*([}\]])/g, '$1')) }
      const paths = (cfg.compilerOptions?.paths || {}) as Record<string, string[]>
      for (const [k, v] of Object.entries(paths)) if (v[0]) aliases.push([k.replace(/\*$/, ''), v[0].replace(/^\.\//, '').replace(/\*$/, '')])
    }
  } catch { /* no or invalid tsconfig */ }
  const jsExt = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.jsx']

  return function imports(s: Src): string[] {
    const out = new Set<string>()
    const dir = path.posix.dirname(s.rel)
    if (s.lang === 'py') {
      const pkg = s.rel.replace(/\.py$/, '').split('/').slice(0, -1)
      for (const m of s.text.matchAll(/^[ \t]*from\s+(\.*)([\w.]*)\s+import\s+(\([^)]*\)|[^\n#]+)|^[ \t]*import\s+([\w.]+)/gm)) {
        if (m[4]) { const hit = pyMods.get(m[4]) || pyMods.get(m[4].split('.').slice(0, -1).join('.')); if (hit) out.add(hit); continue }
        let base = m[2]
        if (m[1]) base = [...pkg.slice(0, pkg.length - (m[1].length - 1)), ...(m[2] ? [m[2]] : [])].join('.')
        let subHit = false
        // `from app import repo` → app/repo.py
        for (const name of (m[3] || '').replace(/[()\n]/g, ' ').split(',').map((x) => x.trim().split(/\s+as\s+/)[0].trim())) {
          const sub = pyMods.get(base ? `${base}.${name}` : name)
          if (sub) { out.add(sub); subHit = true }
        }
        const hit = pyMods.get(base)
        if (hit && !subHit) out.add(hit)
      }
    } else if (s.lang === 'js') {
      for (const m of s.text.matchAll(/(?:import\s[^'"`]*?from\s*|import\s*\(\s*|require\s*\(\s*|export\s[^'"`]*?from\s*)['"`]([^'"`]+)['"`]/g)) {
        let spec = m[1]
        const alias = aliases.find(([k]) => spec.startsWith(k))
        if (alias) spec = path.posix.join(alias[1], spec.slice(alias[0].length))
        else if (spec.startsWith('@/')) spec = path.posix.join('src', spec.slice(2))
        else if (spec.startsWith('~/')) spec = path.posix.join('src', spec.slice(2))
        else if (spec.startsWith('.')) spec = path.posix.normalize(path.posix.join(dir, spec))
        else continue
        for (const e of jsExt) {
          const cand = spec.replace(/\.(js|jsx)$/, '') + e
          if (byRel.has(cand)) { out.add(cand); break }
          if (byRel.has(spec + e)) { out.add(spec + e); break }
        }
      }
    } else if (s.lang === 'java' || s.lang === 'kt') {
      for (const m of s.text.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)/gm)) {
        const hit = jvm.get(m[1]) || jvm.get(m[1].split('.').slice(0, -1).join('.'))
        if (hit && hit !== s.rel) out.add(hit)
      }
      // same package: no import needed, so look for the class names
      const pkg = s.text.match(/^\s*package\s+([\w.]+)/m)?.[1] || ''
      for (const { cls, rel } of jvmByPkg.get(pkg) || []) if (rel !== s.rel && new RegExp(`\\b${cls}\\b`).test(s.text)) out.add(rel)
    }
    out.delete(s.rel)
    void root
    return [...out]
  }
}

// ---------------- database tables ----------------
const NOT_TABLES = new Set(['select', 'where', 'set', 'values', 'the', 'a', 'an', 'into', 'from', 'join', 'table', 'dual', 'as', 'on', 'and', 'or', 'not', 'null', 'if', 'exists', 'lateral', 'unnest', 'json_table', 'generate_series', 'information_schema', 'pg_catalog', 'sqlite_master', 'it', 'this', 'that', 'your', 'my', 'our', 'their', 'there', 'here', 'when', 'then', 'which', 'what', 'with'])

/** tables a piece of code reads/writes: SQL in strings + common ORM declarations. */
export function tablesIn(text: string, fileText?: string): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  const add = (t: string, op: string) => {
    // the database's own catalog isn't part of the app's data model
    if (/^["`[]?(information_schema|pg_catalog|sys|mysql|performance_schema)["`\]]?\./i.test(t)) return
    const name = t.replace(/["`[\]]/g, '').split('.').pop()!.toLowerCase()
    if (/^(pg_|user_(tab|cons|views|ind)|all_|dba_|v\$|sqlite_)/.test(name)) return
    if (!/^[a-z_][a-z0-9_]{1,60}$/.test(name) || NOT_TABLES.has(name)) return
    if (!found.has(name)) found.set(name, new Set())
    found.get(name)!.add(op)
  }
  // only look inside string literals (avoids prose and identifiers)
  for (const lit of text.matchAll(/"""([\s\S]*?)"""|'''([\s\S]*?)'''|`([^`]*)`|"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)) {
    const sql = lit[1] ?? lit[2] ?? lit[3] ?? lit[4] ?? lit[5] ?? ''
    if (!/\b(select|insert|update|delete|create\s+table|merge)\b/i.test(sql)) continue
    // real SQL, not prose ("Delete a parent … from automatic matching"): it starts like a statement or a fragment,
    // or it uses upper-case keywords the way SQL is usually written
    const t = sql.trim()
    const looksSql = /^(select\s[\s\S]*\bfrom\b|insert\s+(or\s+\w+\s+)?into\b|update\s+\S+\s+set\b|delete\s+from\b|with\s+\w+\s+as\s*\(|create\s+table\b|merge\s+into\b|(from|join|where|and|set|values)\s)/i.test(t) ||
      /\b(SELECT|FROM|INSERT INTO|UPDATE|DELETE FROM|JOIN)\b/.test(sql)
    if (!looksSql) continue
    for (const m of sql.matchAll(/\b(from|join)\s+([`"[]?[\w.]+[`"\]]?)/gi)) add(m[2], /delete\s+from/i.test(sql.slice(Math.max(0, m.index! - 12), m.index! + 4)) ? 'DELETE' : 'SELECT')
    for (const m of sql.matchAll(/\binsert\s+(?:or\s+\w+\s+)?into\s+([`"[]?[\w.]+[`"\]]?)/gi)) add(m[1], 'INSERT')
    for (const m of sql.matchAll(/\bupdate\s+([`"[]?[\w.]+[`"\]]?)\s+set\b/gi)) add(m[1], 'UPDATE')
    for (const m of sql.matchAll(/\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([`"[]?[\w.]+[`"\]]?)/gi)) add(m[1], 'CREATE')
  }
  for (const m of text.matchAll(/@Table\(\s*(?:name\s*=\s*)?"(\w+)"/g)) add(m[1], 'ORM')
  for (const m of text.matchAll(/__tablename__\s*=\s*["'](\w+)["']/g)) add(m[1], 'ORM')
  for (const m of text.matchAll(/@Entity\b[\s\S]{0,200}?class\s+(\w+)/g)) if (!/@Table\(/.test(text)) add(m[1].replace(/([a-z])([A-Z])/g, '$1_$2'), 'ORM')
  for (const m of text.matchAll(/models\.Model\)\s*:|class\s+(\w+)\(models\.Model\)/g)) if (m[1]) add(m[1], 'ORM')
  // document stores (Firestore / MongoDB): .collection("x"), .collection(CONST), db["x"], get_collection("x")
  const consts = new Map<string, string>()
  for (const m of (fileText || text).matchAll(/^\s*(_?[A-Z][A-Z0-9_]*)\s*(?::\s*\w+\s*)?=\s*["'](\w+)["']/gm)) consts.set(m[1], m[2])
  const docOps = (body: string) => {
    const ops: string[] = []
    if (/\.(get|stream|find|find_one|where|exists|aggregate|count_documents)\s*\(/.test(body)) ops.push('READ')
    if (/\.(set|update|update_one|update_many|insert_one|insert_many|add|replace_one|upsert)\s*\(/.test(body) || /batch\.set\(/.test(body)) ops.push('WRITE')
    if (/\.(delete|delete_one|delete_many|remove)\s*\(/.test(body)) ops.push('DELETE')
    return ops.length ? ops : ['ACCESS']
  }
  const collRefs = [...text.matchAll(/\.(?:collection|get_collection|collection_group)\(\s*(?:["'](\w+)["']|([A-Z_][A-Z0-9_]*))\s*\)|\bdb\[\s*["'](\w+)["']\s*\]/g)]
  for (const m of collRefs) {
    const name = m[1] || m[3] || (m[2] && consts.get(m[2]))
    if (name) for (const op of docOps(text)) add(name, op)
  }
  // a method that just returns the collection (`self._collection()`): resolve it from the whole file
  if (!collRefs.length && fileText && /\b_?(collection|col|coll)\s*\(\s*\)/.test(text)) {
    for (const m of fileText.matchAll(/\.(?:collection|get_collection)\(\s*(?:["'](\w+)["']|([A-Z_][A-Z0-9_]*))\s*\)/g)) {
      const name = m[1] || (m[2] && consts.get(m[2]))
      if (name) for (const op of docOps(text)) add(name, op)
    }
  }
  return found
}

// ---------------- frontend → backend calls ----------------
interface HttpCall { method: string; url: string; line: number }
function httpCalls(s: Src): HttpCall[] {
  if (s.lang !== 'js') return []
  const out: HttpCall[] = []
  const lineAt = (i: number) => s.text.slice(0, i).split('\n').length
  for (const m of s.text.matchAll(/\bfetch\(\s*(['"`])([^'"`]+)\1([^)]{0,300})/g)) {
    out.push({ method: (m[3].match(/method\s*:\s*['"`](\w+)/)?.[1] || 'GET').toUpperCase(), url: m[2], line: lineAt(m.index!) })
  }
  for (const m of s.text.matchAll(/\b(?:axios|http|api|client|request|\$http|ky)\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/gi)) {
    out.push({ method: m[1].toUpperCase(), url: m[3], line: lineAt(m.index!) })
  }
  return out
}

function matchEndpoint(call: HttpCall, endpoints: ApiEndpoint[]): ApiEndpoint | undefined {
  const url = call.url.replace(/^https?:\/\/[^/]+/, '').replace(/\$\{[^}]+\}/g, 'X').split('?')[0]
  const cands = endpoints.filter((e) => {
    const re = new RegExp('(^|/)' + e.path.replace(/^\//, '').replace(/[.*+?^$()|[\]\\]/g, (c) => '\\' + c).replace(/\\?\{\w+\\?\}/g, '[^/]+') + '/?$')
    return re.test(url)
  })
  return cands.find((e) => e.method === call.method) || cands[0]
}

// ---------------- architecture ----------------
const graphCache = new Map<string, { at: number; g: ArchGraph }>()

export async function buildArchitecture(root: string, refresh = false): Promise<ArchGraph> {
  const hit = graphCache.get(root)
  if (hit && !refresh && Date.now() - hit.at < 60_000) return hit.g
  const t0 = Date.now()
  const srcs = await readAll(root)
  const endpoints = await scanEndpoints(root, refresh).catch(() => [] as ApiEndpoint[])
  const epByFile = new Map<string, number>()
  for (const e of endpoints) { const rel = path.relative(root, e.file).split(path.sep).join('/'); epByFile.set(rel, (epByFile.get(rel) || 0) + 1) }

  const imports = buildResolver(srcs, root)
  const files: ArchFile[] = srcs.map((s) => ({ id: s.rel, rel: s.rel, path: s.abs, layer: classify(s, epByFile.get(s.rel) || 0), module: '', lines: s.text.split('\n').length, endpoints: epByFile.get(s.rel) || 0 }))
  const fileById = new Map(files.map((f) => [f.id, f]))

  // modules = directories, at the deepest level that still keeps the picture readable (≤ 40 modules)
  const dirOf = (rel: string, depth: number) => { const parts = rel.split('/').slice(0, -1); return parts.slice(0, depth).join('/') || '.' }
  let depth = 1
  for (let d = 1; d <= 5; d++) { if (new Set(files.filter((f) => f.layer !== 'test').map((f) => dirOf(f.rel, d))).size <= 40) depth = d; else break }
  for (const f of files) f.module = dirOf(f.rel, depth)

  // edges
  const fileEdges: ArchEdge[] = []
  const tableMap = new Map<string, ArchTable>()
  for (const s of srcs) {
    for (const to of imports(s)) fileEdges.push({ from: s.rel, to, count: 1, kind: 'import' })
    for (const call of httpCalls(s)) {
      const ep = matchEndpoint(call, endpoints)
      if (ep) { const rel = path.relative(root, ep.file).split(path.sep).join('/'); if (rel !== s.rel) fileEdges.push({ from: s.rel, to: rel, count: 1, kind: 'http' }) }
    }
    if (fileById.get(s.rel)?.layer === 'test') continue
    for (const [t, ops] of tablesIn(s.text, s.text)) {
      const tb = tableMap.get(t) || { name: t, ops: [], files: [] }
      for (const op of ops) if (!tb.ops.includes(op)) tb.ops.push(op)
      if (!tb.files.includes(s.rel)) tb.files.push(s.rel)
      tableMap.set(t, tb)
      fileEdges.push({ from: s.rel, to: `table:${t}`, count: 1, kind: 'sql' })
    }
  }

  const modMap = new Map<string, ArchModule>()
  for (const f of files) {
    const m = modMap.get(f.module) || { id: f.module, name: f.module === '.' ? '(root)' : f.module.split('/').pop()!, dir: f.module, layer: 'other' as Layer, files: [], endpoints: 0, lines: 0 }
    m.files.push(f.id); m.endpoints += f.endpoints; m.lines += f.lines
    modMap.set(f.module, m)
  }
  // a module's layer = the most common layer among its files (tests only if all are tests)
  for (const m of modMap.values()) {
    const count = new Map<Layer, number>()
    for (const id of m.files) { const l = fileById.get(id)!.layer; count.set(l, (count.get(l) || 0) + (l === 'test' ? 0.1 : l === 'config' || l === 'other' ? 0.6 : 1)) }
    m.layer = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0]
  }

  const agg = new Map<string, ArchEdge>()
  for (const e of fileEdges) {
    const from = fileById.get(e.from)?.module
    const to = e.to.startsWith('table:') ? e.to : fileById.get(e.to)?.module
    if (!from || !to || from === to) continue
    const k = `${from}→${to}→${e.kind}`
    const cur = agg.get(k)
    if (cur) cur.count++
    else agg.set(k, { from, to, count: 1, kind: e.kind })
  }

  const g: ArchGraph = {
    root, files, modules: [...modMap.values()], tables: [...tableMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
    edges: [...agg.values()], fileEdges,
    stats: { files: files.length, lines: files.reduce((n, f) => n + f.lines, 0), languages: [...new Set(srcs.map((s) => s.lang).filter((l) => l !== 'other'))], endpoints: endpoints.length, ms: Date.now() - t0 }
  }
  graphCache.set(root, { at: Date.now(), g })
  return g
}

/** Short text version for the AI. */
export async function architectureForAi(root: string): Promise<string> {
  const g = await buildArchitecture(root)
  const byLayer = (l: Layer) => g.modules.filter((m) => m.layer === l)
  const lines = [`${g.stats.files} files, ${g.stats.lines} lines, ${g.stats.endpoints} HTTP endpoints, ${g.tables.length} database tables.`]
  for (const l of LAYER_ORDER) {
    const mods = byLayer(l)
    if (mods.length && l !== 'test') lines.push(`${l.toUpperCase()}: ${mods.map((m) => `${m.dir} (${m.files.length} files${m.endpoints ? `, ${m.endpoints} endpoints` : ''})`).join('; ')}`)
  }
  if (g.tables.length) lines.push(`TABLES: ${g.tables.map((t) => `${t.name} [${t.ops.join('/')}] ← ${t.files.slice(0, 3).join(', ')}`).join('; ')}`)
  lines.push('DEPENDENCIES (module → module, count):')
  for (const e of g.edges.filter((x) => !x.to.startsWith('table:')).sort((a, b) => b.count - a.count).slice(0, 60)) lines.push(`  ${e.from} → ${e.to} (${e.count}${e.kind === 'http' ? ', HTTP' : ''})`)
  return lines.join('\n')
}

// ---------------- functions & calls (for request flow) ----------------
interface Fn { name: string; cls?: string; rel: string; abs: string; line: number; body: string; lang: Src['lang'] }

function bodyFrom(text: string, start: number, lang: Src['lang']): string {
  if (lang === 'py') {
    const lineStart = text.lastIndexOf('\n', start) + 1
    const indent = (text.slice(lineStart).match(/^[ \t]*/)?.[0] || '').length
    const rest = text.slice(start).split('\n')
    const out = [rest[0]]
    let started = false
    for (const l of rest.slice(1)) {
      if (!l.trim()) { out.push(l); continue }
      const ind = l.match(/^[ \t]*/)![0].length
      if (ind <= indent && started) break
      if (ind <= indent && !/^\s*[)\]]/.test(l)) break
      started = true
      out.push(l)
    }
    return out.join('\n')
  }
  const open = text.indexOf('{', start)
  if (open < 0 || open - start > 600) return text.slice(start, start + 400)
  let depth = 0
  for (let i = open; i < text.length && i - open < 60_000; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') { depth--; if (depth === 0) return text.slice(start, i + 1) }
  }
  return text.slice(start, open + 4000)
}

const DEF_RE: Record<string, RegExp> = {
  py: /^[ \t]*(?:async\s+)?def\s+(\w+)\s*\(/gm,
  js: /(?:^|[\s;])(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*\(|(?:^|[\s;])(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|^[ \t]+(?:public\s+|private\s+|protected\s+|static\s+|async\s+|readonly\s+)*(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{/gm,
  java: /^[ \t]*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|static|final|synchronized|abstract|default)\s+)*(?:<[^>]+>\s*)?[\w<>[\],.? ]+\s+(\w+)\s*\([^)]*\)\s*(?:throws\s+[\w., ]+)?\s*\{/gm,
  kt: /\bfun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/g
}
const SKIP_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor', 'super', 'this', 'new', 'else', 'try', 'do', 'with', 'synchronized'])

function indexFunctions(srcs: Src[]): Map<string, Fn[]> {
  const byName = new Map<string, Fn[]>()
  for (const s of srcs) {
    const re = DEF_RE[s.lang]
    if (!re) continue
    re.lastIndex = 0
    for (const m of s.text.matchAll(re)) {
      const name = m[1] || m[2] || m[3]
      if (!name || SKIP_NAMES.has(name)) continue
      const start = m.index! + (m[0].length - m[0].trimStart().length)
      const before = s.text.slice(0, start)
      const cls = [...before.matchAll(/\b(?:class|object|interface)\s+(\w+)/g)].pop()?.[1]
      const fn: Fn = { name, cls, rel: s.rel, abs: s.abs, line: before.split('\n').length, body: bodyFrom(s.text, start, s.lang), lang: s.lang }
      const list = byName.get(name) || []
      list.push(fn)
      byName.set(name, list)
    }
  }
  return byName
}

const COMMON_CALLS = new Set(['print', 'len', 'str', 'int', 'float', 'list', 'dict', 'set', 'range', 'isinstance', 'map', 'filter', 'jsonify', 'log', 'info', 'debug', 'warn', 'error', 'push', 'get', 'set', 'has', 'then', 'catch', 'json', 'parse', 'stringify', 'toString', 'equals', 'format', 'append', 'join', 'split', 'replace', 'trim', 'keys', 'values', 'items', 'add', 'remove', 'size', 'length', 'println', 'printf', 'valueOf', 'of', 'require', 'super', 'execute', 'commit', 'fetchone', 'fetchall', 'cursor', 'query', 'run', 'send', 'status', 'raise', 'Error', 'ValueError', 'Exception', 'RuntimeException', 'IllegalArgumentException', 'Optional', 'List', 'Map'])

/** Trace from a function down through the project's own code to database tables.
 *  A diagram node = a hop into ANOTHER file; helper calls inside the same file are folded into their caller,
 *  and pure utilities (config/other layers that never touch data) are left out so the main path stays readable. */
async function traceFrom(root: string, srcs: Src[], fns: Map<string, Fn[]>, imports: (s: Src) => string[], start: Fn, flow: { nodes: FlowNode[]; edges: FlowEdge[]; gaps: string[] }, fileLayer: Map<string, Layer>): Promise<void> {
  const srcByRel = new Map(srcs.map((s) => [s.rel, s]))
  const importsOf = new Map<string, Set<string>>()
  const imp = (rel: string) => { if (!importsOf.has(rel)) importsOf.set(rel, new Set(imports(srcByRel.get(rel)!))); return importsOf.get(rel)! }
  const fnId = (f: Fn) => `fn:${f.rel}:${f.line}`
  const nodeIds = new Set<string>()
  const visited = new Set<string>()
  const MAX_NODES = 32
  const MAX_HOPS = 6
  const addNode = (f: Fn) => {
    const id = fnId(f)
    if (nodeIds.has(id)) return id
    nodeIds.add(id)
    const layer = fileLayer.get(f.rel) || 'other'
    flow.nodes.push({ id, kind: 'function', layer: layer === 'config' || layer === 'other' ? (start === f ? 'api' : 'service') : layer, label: f.cls ? `${f.cls}.${f.name}` : f.name, detail: f.rel, path: f.abs, line: f.line })
    return id
  }
  const addEdge = (from: string, to: string, label?: string) => { if (from !== to && !flow.edges.some((e) => e.from === from && e.to === to)) flow.edges.push({ from, to, label }) }
  const touchesData = (f: Fn) => tablesIn(f.body, srcByRel.get(f.rel)?.text).size > 0
  let skipped = 0

  // owner = the diagram node this function's activity is drawn on
  const queue: { fn: Fn; owner: string; hops: number }[] = [{ fn: start, owner: addNode(start), hops: 0 }]
  while (queue.length) {
    const { fn, owner, hops } = queue.shift()!
    if (visited.has(fnId(fn))) continue
    visited.add(fnId(fn))
    // database access in this function
    for (const [t, ops] of tablesIn(fn.body, srcByRel.get(fn.rel)?.text)) {
      const tid = `db:${t}`
      if (!flow.nodes.some((n) => n.id === tid)) flow.nodes.push({ id: tid, kind: 'db', layer: 'db', label: t, detail: [...ops].join(', ') })
      else { const n = flow.nodes.find((x) => x.id === tid)!; n.detail = [...new Set([...(n.detail || '').split(', ').filter(Boolean), ...ops])].join(', ') }
      addEdge(owner, tid, [...ops].join(', '))
    }
    // outgoing HTTP from the backend (other services)
    for (const m of fn.body.matchAll(/\b(?:requests|httpx|axios|restTemplate|webClient|http|session|client)\.(get|post|put|delete|patch|getForObject|postForObject|exchange)\s*\(\s*(?:f?["'`]([^"'`]+))?/g)) {
      if (!m[2] || !/^(https?:|\/)/.test(m[2])) continue
      const eid = `ext:${m[2]}`
      if (!flow.nodes.some((n) => n.id === eid)) flow.nodes.push({ id: eid, kind: 'external', layer: 'external', label: m[2].replace(/^https?:\/\//, '').slice(0, 60), detail: m[1].toUpperCase() })
      addEdge(owner, eid, m[1].toUpperCase())
    }
    // calls to the project's own functions
    const callNames = new Set<string>()
    const bodyNoDef = fn.body.slice(fn.body.indexOf('(') + 1)
    for (const m of bodyNoDef.matchAll(/(?:\b(\w+)\s*\.\s*)?\b(\w+)\s*\(/g)) {
      const name = m[2]
      if (SKIP_NAMES.has(name) || COMMON_CALLS.has(name) || name === fn.name) continue
      callNames.add(name)
    }
    for (const name of callNames) {
      const cands = (fns.get(name) || []).filter((c) => fileLayer.get(c.rel) !== 'test')
      if (!cands.length) continue
      // prefer: same file, then files this file imports, then a single unique definition
      const myImports = imp(fn.rel)
      const same = cands.filter((c) => c.rel === fn.rel)
      const imported = cands.filter((c) => myImports.has(c.rel))
      const pick = same.length ? same : imported.length ? imported : cands.length <= 2 ? cands : []
      if (!pick.length) { if (flow.gaps.length < 12) flow.gaps.push(`${fn.name}() calls ${name}(), which is defined in ${cands.length} places — not sure which one`); continue }
      for (const target of pick.slice(0, 2)) {
        if (visited.has(fnId(target))) { if (nodeIds.has(fnId(target))) addEdge(owner, fnId(target)); continue }
        if (target.rel === fn.rel) { queue.push({ fn: target, owner, hops }); continue } // same file: fold into the caller
        const layer = fileLayer.get(target.rel) || 'other'
        if ((layer === 'config' || layer === 'other') && !touchesData(target)) { skipped++; continue } // utilities
        if (hops + 1 > MAX_HOPS || nodeIds.size >= MAX_NODES) { if (!flow.gaps.some((g) => g.startsWith('The flow continues'))) flow.gaps.push('The flow continues deeper than shown (kept to the main path). Click a step to follow it in the code.'); continue }
        const tid = addNode(target)
        addEdge(owner, tid)
        queue.push({ fn: target, owner: tid, hops: hops + 1 })
      }
    }
  }
  void root
  void skipped
}

/** Request flow for an endpoint (method + path) or for the function at file:line. */
export async function requestFlow(root: string, target: { method?: string; path?: string; file?: string; line?: number }): Promise<RequestFlow> {
  const srcs = await readAll(root)
  const endpoints = await scanEndpoints(root).catch(() => [] as ApiEndpoint[])
  const fns = indexFunctions(srcs)
  const imports = buildResolver(srcs, root)
  const fileLayer = new Map<string, Layer>()
  const epByFile = new Map<string, number>()
  for (const e of endpoints) { const rel = path.relative(root, e.file).split(path.sep).join('/'); epByFile.set(rel, (epByFile.get(rel) || 0) + 1) }
  for (const s of srcs) fileLayer.set(s.rel, classify(s, epByFile.get(s.rel) || 0))

  const flow: RequestFlow = { title: '', start: target, nodes: [], edges: [], gaps: [] }
  let endpoint: ApiEndpoint | undefined
  if (target.path) {
    endpoint = endpoints.find((e) => e.path === target.path && (!target.method || e.method === target.method.toUpperCase())) ||
      endpoints.find((e) => matchEndpoint({ method: (target.method || 'GET').toUpperCase(), url: target.path!, line: 0 }, [e]))
    if (!endpoint) { flow.title = `${target.method || ''} ${target.path}`.trim(); flow.gaps.push(`No endpoint ${target.method || ''} ${target.path} was found in the code.`); return flow }
  } else if (target.file && target.line) {
    const rel = path.relative(root, target.file).split(path.sep).join('/')
    endpoint = endpoints.find((e) => path.relative(root, e.file).split(path.sep).join('/') === rel && Math.abs(e.line - target.line!) <= 3)
  }

  // the starting function
  let start: Fn | undefined
  const relOf = (abs: string) => path.relative(root, abs).split(path.sep).join('/')
  if (endpoint) {
    const rel = relOf(endpoint.file)
    const inFile = [...fns.values()].flat().filter((f) => f.rel === rel && f.line >= endpoint!.line).sort((a, b) => a.line - b.line)
    start = (endpoint.handler && inFile.find((f) => f.name === endpoint!.handler)) || inFile[0]
  } else if (target.file && target.line) {
    const rel = relOf(target.file)
    const inFile = [...fns.values()].flat().filter((f) => f.rel === rel && f.line <= target.line!).sort((a, b) => b.line - a.line)
    start = inFile.find((f) => f.line + f.body.split('\n').length >= target.line!) || inFile[0]
  }
  if (!start) { flow.title = 'Request flow'; flow.gaps.push('Could not find the function to start from. Put the cursor inside a function or pick an endpoint.'); return flow }
  flow.title = endpoint ? `${endpoint.method} ${endpoint.path}` : `${start.cls ? start.cls + '.' : ''}${start.name}()`

  // upstream: UI code that calls this endpoint
  if (endpoint) {
    const httpId = `http:${endpoint.method} ${endpoint.path}`
    flow.nodes.push({ id: httpId, kind: 'http', layer: 'api', label: `${endpoint.method} ${endpoint.path}`, detail: endpoint.framework })
    for (const s of srcs) {
      if (fileLayer.get(s.rel) === 'test') continue
      for (const call of httpCalls(s)) {
        if (matchEndpoint(call, [endpoint]) !== endpoint) continue
        const caller = [...fns.values()].flat().filter((f) => f.rel === s.rel && f.line <= call.line).sort((a, b) => b.line - a.line)[0]
        const id = `ui:${s.rel}:${call.line}`
        flow.nodes.push({ id, kind: 'ui', layer: 'ui', label: caller ? caller.name : path.basename(s.rel), detail: s.rel, path: s.abs, line: call.line })
        flow.edges.push({ from: id, to: httpId, label: call.method })
      }
    }
    if (!flow.nodes.some((n) => n.kind === 'ui')) flow.gaps.push('No frontend code calling this endpoint was found in this project (the UI may live in another repository).')
    await traceFrom(root, srcs, fns, imports, start, flow, fileLayer)
    flow.edges.push({ from: httpId, to: `fn:${start.rel}:${start.line}` })
  } else {
    await traceFrom(root, srcs, fns, imports, start, flow, fileLayer)
  }
  if (!flow.nodes.some((n) => n.kind === 'db')) flow.gaps.push('No database access was found along this path (it may use an ORM method or a query defined elsewhere).')
  return flow
}

export function flowForAi(f: RequestFlow, root: string): string {
  const name = (id: string) => f.nodes.find((n) => n.id === id)
  const lines = [`Request flow: ${f.title}`]
  for (const n of f.nodes) lines.push(`- [${n.layer}] ${n.label}${n.path ? ` — ${path.relative(root, n.path)}:${n.line}` : n.detail ? ` (${n.detail})` : ''}`)
  lines.push('Calls:')
  for (const e of f.edges) lines.push(`  ${name(e.from)?.label} → ${name(e.to)?.label}${e.label ? ` (${e.label})` : ''}`)
  if (f.gaps.length) lines.push('Not resolved statically:', ...f.gaps.map((g) => `  - ${g}`))
  return lines.join('\n')
}
