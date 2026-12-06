// Remote database connections: PostgreSQL, MySQL/MariaDB, Oracle (thin mode, no Instant Client) and SQL Server.
// All drivers are pure JavaScript. Passwords are encrypted with the OS keychain (safeStorage) and never reach the renderer.
import { app, safeStorage } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import type { DbColumn, DbConnection, DbKind, DbResult, DbTable } from '@shared/types'
import { getProject, getProjects, saveProjectDb } from './store'

const DEFAULT_PORT: Record<DbKind, number> = { postgres: 5432, mysql: 3306, oracle: 1521, sqlserver: 1433 }
export const MAX_ROWS = 1000

// ---------------- secrets ----------------
const secretFile = () => path.join(app.getPath('userData'), 'data', 'db-secrets.json')
function readSecrets(): Record<string, string> {
  try { return existsSync(secretFile()) ? JSON.parse(readFileSync(secretFile(), 'utf8')) : {} } catch { return {} }
}
function getPassword(id: string): string {
  const v = readSecrets()[id]
  if (!v) return ''
  try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(v, 'base64')) : Buffer.from(v, 'base64').toString('utf8') } catch { return '' }
}
async function setPassword(id: string, password: string | undefined): Promise<void> {
  const all = readSecrets()
  if (password) all[id] = (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(password) : Buffer.from(password, 'utf8')).toString('base64')
  else delete all[id]
  await fs.mkdir(path.dirname(secretFile()), { recursive: true })
  await fs.writeFile(secretFile(), JSON.stringify(all, null, 2))
}

// ---------------- connections ----------------
export function listConnections(projectId: string): DbConnection[] {
  const secrets = readSecrets()
  return (getProject(projectId)?.db || []).map((c) => ({ ...c, hasPassword: !!secrets[c.id] }))
}

/** password: undefined = keep the saved one, '' = clear it */
export async function saveConnection(projectId: string, conn: DbConnection, password?: string): Promise<DbConnection> {
  const list = getProject(projectId)?.db || []
  const c: DbConnection = { ...conn, id: conn.id || crypto.randomUUID(), port: Number(conn.port) || DEFAULT_PORT[conn.kind] }
  delete c.hasPassword
  if (password !== undefined) await setPassword(c.id, password)
  await saveProjectDb(projectId, list.some((x) => x.id === c.id) ? list.map((x) => (x.id === c.id ? c : x)) : [...list, c])
  await closePool(c.id)
  schemaCache.delete(c.id)
  return { ...c, hasPassword: !!readSecrets()[c.id] }
}

export async function removeConnection(projectId: string, id: string): Promise<void> {
  await saveProjectDb(projectId, (getProject(projectId)?.db || []).filter((c) => c.id !== id))
  await setPassword(id, undefined)
  await closePool(id)
}

function findConn(id: string): DbConnection {
  for (const p of getProjects()) for (const c of p.db || []) if (c.id === id) return c
  throw new Error('Connection not found — it may have been removed')
}

// ---------------- drivers ----------------
interface Driver { query(sql: string, maxRows: number): Promise<DbResult>; close(): Promise<void> }
const pools = new Map<string, Driver>()

async function closePool(id: string): Promise<void> {
  const d = pools.get(id)
  pools.delete(id)
  if (d) await d.close().catch(() => {})
}
export async function closeAll(): Promise<void> { for (const id of [...pools.keys()]) await closePool(id) }

function fmt(v: unknown): unknown {
  if (v === null || v === undefined) return null
  if (v instanceof Date) return v.toISOString()
  if (Buffer.isBuffer(v)) return `<${v.length} bytes>`
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'object') { try { return JSON.stringify(v) } catch { return String(v) } }
  return v
}

async function open(c: DbConnection, password: string): Promise<Driver> {
  const timeout = 15_000
  if (c.kind === 'postgres') {
    const { Pool } = await import('pg')
    const pool = new Pool({ host: c.host, port: c.port, database: c.database, user: c.user, password, max: 3, connectionTimeoutMillis: timeout, idleTimeoutMillis: 60_000, ssl: c.ssl ? { rejectUnauthorized: false } : undefined, application_name: 'openxpy' })
    pool.on('error', () => {})
    return {
      async query(sql, maxRows) {
        const t = Date.now()
        const client = await pool.connect()
        try {
          const r: any = await client.query({ text: sql, rowMode: 'array' })
          const last = Array.isArray(r) ? r[r.length - 1] : r
          const rows: unknown[][] = (last.rows || []).slice(0, maxRows).map((row: unknown[]) => row.map(fmt))
          return { columns: (last.fields || []).map((f: { name: string }) => f.name), rows, rowCount: last.rows?.length ?? 0, affected: last.fields?.length ? undefined : last.rowCount ?? undefined, truncated: (last.rows?.length ?? 0) > maxRows, ms: Date.now() - t, command: last.command }
        } finally { client.release() }
      },
      close: () => pool.end()
    }
  }
  if (c.kind === 'mysql') {
    const mysql = await import('mysql2/promise')
    const pool = mysql.createPool({ host: c.host, port: c.port, database: c.database || undefined, user: c.user, password, connectionLimit: 3, connectTimeout: timeout, ssl: c.ssl ? { rejectUnauthorized: false } : undefined, dateStrings: true, multipleStatements: false })
    return {
      async query(sql, maxRows) {
        const t = Date.now()
        const [res, fields] = await pool.query({ sql, rowsAsArray: true })
        if (!Array.isArray(res)) return { columns: [], rows: [], rowCount: 0, affected: (res as { affectedRows?: number }).affectedRows, ms: Date.now() - t }
        const rows = (res as unknown[][]).slice(0, maxRows).map((r) => r.map(fmt))
        return { columns: (fields || []).map((f) => f.name), rows, rowCount: res.length, truncated: res.length > maxRows, ms: Date.now() - t }
      },
      close: () => pool.end()
    }
  }
  if (c.kind === 'oracle') {
    const oracledb = (await import('oracledb')).default
    const connectString = c.oracleSid ? `(DESCRIPTION=(ADDRESS=(PROTOCOL=${c.ssl ? 'TCPS' : 'TCP'})(HOST=${c.host})(PORT=${c.port}))(CONNECT_DATA=(SID=${c.database})))` : `${c.ssl ? 'tcps://' : ''}${c.host}:${c.port}/${c.database}`
    const pool = await oracledb.createPool({ user: c.user, password, connectString, poolMin: 0, poolMax: 3, connectTimeout: 15 } as any)
    return {
      async query(sql, maxRows) {
        const t = Date.now()
        const conn = await pool.getConnection()
        try {
          const r: any = await conn.execute(sql.replace(/;\s*$/, ''), [], { outFormat: oracledb.OUT_FORMAT_ARRAY, maxRows: maxRows + 1, autoCommit: true })
          const rows: unknown[][] = (r.rows || []).slice(0, maxRows).map((row: unknown[]) => row.map(fmt))
          return { columns: (r.metaData || []).map((m: { name: string }) => m.name), rows, rowCount: r.rows?.length ?? 0, affected: r.rows ? undefined : r.rowsAffected, truncated: (r.rows?.length ?? 0) > maxRows, ms: Date.now() - t }
        } finally { await conn.close() }
      },
      close: () => pool.close(0)
    }
  }
  const mssql = (await import('mssql')).default
  const pool = await new mssql.ConnectionPool({ server: c.host, port: c.port, database: c.database, user: c.user, password, connectionTimeout: timeout, requestTimeout: 120_000, options: { encrypt: !!c.ssl, trustServerCertificate: true }, pool: { max: 3 } }).connect()
  return {
    async query(sql, maxRows) {
      const t = Date.now()
      const req = pool.request()
      ;(req as any).arrayRowMode = true
      const r: any = await req.query(sql)
      const set = r.recordsets?.[r.recordsets.length - 1]
      const rows: unknown[][] = (set || []).slice(0, maxRows).map((row: unknown[]) => row.map(fmt))
      const columns = set?.columns ? (Array.isArray(set.columns) ? set.columns.map((x: any) => x.name) : Object.keys(set.columns)) : []
      return { columns, rows, rowCount: set?.length ?? 0, affected: set ? undefined : r.rowsAffected?.reduce((a: number, b: number) => a + b, 0), truncated: (set?.length ?? 0) > maxRows, ms: Date.now() - t }
    },
    close: () => pool.close()
  }
}

async function driver(id: string): Promise<{ d: Driver; c: DbConnection }> {
  const c = findConn(id)
  let d = pools.get(id)
  if (!d) { d = await open(c, getPassword(id)); pools.set(id, d) }
  return { d, c }
}

/** Turn driver errors into something a beginner can act on. */
export function friendlyDbError(e: unknown, c?: DbConnection): string {
  const err = e as { code?: string; message?: string; errorNum?: number }
  const msg = String(err?.message || e)
  const where = c ? `${c.host}:${c.port}` : 'the server'
  if (err?.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(msg)) return `Can't reach ${where}: nothing is listening there. Is the database running, and are host/port right? (VPN or firewall?)`
  if (err?.code === 'ENOTFOUND' || /ENOTFOUND|getaddrinfo/.test(msg)) return `Unknown host "${c?.host}". Check the spelling, or connect to your VPN.`
  if (err?.code === 'ETIMEDOUT' || /timeout|timed out/i.test(msg)) return `Connecting to ${where} timed out. The host may be behind a firewall or VPN.`
  if (/password authentication failed|Access denied for user|ORA-01017|Login failed for user/i.test(msg)) return 'Wrong user name or password.'
  if (/does not exist|Unknown database|ORA-12514|Cannot open database/i.test(msg) && /database|service/i.test(msg)) return `The database "${c?.database}" doesn't exist on this server (${msg.split('\n')[0]}).`
  if (/no pg_hba\.conf entry|SSL/i.test(msg)) return `The server requires a different SSL setting. Toggle "Use SSL" and try again. (${msg.split('\n')[0]})`
  return msg.split('\n')[0]
}

// ---------------- read-only guard ----------------
const WRITE_RE = /\b(insert|update|delete|merge|upsert|replace|drop|alter|create|truncate|grant|revoke|rename|comment|call|exec|execute|copy|vacuum|lock)\b/i
/** true when the SQL only reads data (SELECT / WITH … SELECT / SHOW / DESCRIBE / EXPLAIN). */
export function isReadOnlySql(sql: string): boolean {
  const s = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:''|[^'])*'/g, "''").trim()
  if (!/^(select|with|show|describe|desc|explain|values|table)\b/i.test(s)) return false
  if (/^explain\s+analy[sz]e/i.test(s)) return !WRITE_RE.test(s.replace(/^explain\s+analy[sz]e/i, ''))
  return !WRITE_RE.test(s.replace(/^(explain|describe|desc)\b/i, ''))
}

export async function runQuery(id: string, sql: string, opts: { maxRows?: number; readOnly?: boolean } = {}): Promise<DbResult> {
  const c = findConn(id)
  const text = sql.trim()
  if (!text) throw new Error('Nothing to run')
  if ((c.readOnly || opts.readOnly) && !isReadOnlySql(text)) {
    throw new Error(c.readOnly ? `"${c.name}" is marked read-only, so only SELECT-type queries can run. Edit the connection to allow changes.` : 'Only read queries (SELECT / WITH / SHOW / EXPLAIN) are allowed here.')
  }
  try {
    const { d } = await driver(id)
    return await d.query(text, opts.maxRows ?? MAX_ROWS)
  } catch (e) {
    // a broken pool (server restarted, network change) is rebuilt next time
    if (/ECONNRESET|terminat|closed|EPIPE/i.test(String((e as Error).message))) await closePool(id)
    throw new Error(friendlyDbError(e, c))
  }
}

export async function testConnection(conn: DbConnection, password?: string): Promise<{ ok: boolean; message: string; ms?: number }> {
  const c = { ...conn, port: Number(conn.port) || DEFAULT_PORT[conn.kind] }
  const pw = password ?? (conn.id ? getPassword(conn.id) : '')
  const t = Date.now()
  let d: Driver | null = null
  try {
    d = await open(c, pw)
    const probe = c.kind === 'oracle' ? 'SELECT banner FROM v$version WHERE ROWNUM = 1' : c.kind === 'sqlserver' ? 'SELECT @@VERSION' : 'SELECT version()'
    const r = await d.query(probe, 1).catch(() => d!.query(c.kind === 'oracle' ? 'SELECT 1 FROM dual' : 'SELECT 1', 1))
    const ver = String(r.rows[0]?.[0] ?? '').split('\n')[0].slice(0, 90)
    return { ok: true, message: `Connected${ver && ver !== '1' ? ` — ${ver}` : ''}`, ms: Date.now() - t }
  } catch (e) {
    return { ok: false, message: friendlyDbError(e, c) }
  } finally { if (d) await d.close().catch(() => {}) }
}

// ---------------- schema ----------------
const schemaCache = new Map<string, { at: number; tables: DbTable[] }>()

export async function schema(id: string, refresh = false): Promise<DbTable[]> {
  const hit = schemaCache.get(id)
  if (hit && !refresh && Date.now() - hit.at < 10 * 60_000) return hit.tables
  const c = findConn(id)
  let sql: string
  if (c.kind === 'postgres') {
    sql = `SELECT c.table_schema, c.table_name, CASE WHEN t.table_type = 'VIEW' THEN 'view' ELSE 'table' END, c.column_name, c.data_type, c.is_nullable,
      EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k ON tc.constraint_name = k.constraint_name AND tc.table_schema = k.table_schema
              WHERE tc.constraint_type = 'PRIMARY KEY' AND k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name), c.column_default
      FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'pg_toast%'
      ORDER BY c.table_schema, c.table_name, c.ordinal_position`
  } else if (c.kind === 'mysql') {
    sql = `SELECT c.table_schema, c.table_name, IF(t.table_type = 'VIEW', 'view', 'table'), c.column_name, c.column_type, c.is_nullable, c.column_key = 'PRI', c.column_default
      FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = ${c.database ? `'${c.database.replace(/'/g, "''")}'` : 'DATABASE()'} ORDER BY c.table_name, c.ordinal_position`
  } else if (c.kind === 'oracle') {
    sql = `SELECT USER, c.table_name, CASE WHEN v.view_name IS NULL THEN 'table' ELSE 'view' END, c.column_name, c.data_type, c.nullable,
      CASE WHEN EXISTS (SELECT 1 FROM user_constraints uc JOIN user_cons_columns ucc ON uc.constraint_name = ucc.constraint_name
                        WHERE uc.constraint_type = 'P' AND ucc.table_name = c.table_name AND ucc.column_name = c.column_name) THEN 1 ELSE 0 END, NULL
      FROM user_tab_columns c LEFT JOIN user_views v ON v.view_name = c.table_name ORDER BY c.table_name, c.column_id`
  } else {
    sql = `SELECT c.TABLE_SCHEMA, c.TABLE_NAME, CASE WHEN t.TABLE_TYPE = 'VIEW' THEN 'view' ELSE 'table' END, c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE,
      CASE WHEN EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON tc.CONSTRAINT_NAME = k.CONSTRAINT_NAME
                        WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME) THEN 1 ELSE 0 END, c.COLUMN_DEFAULT
      FROM INFORMATION_SCHEMA.COLUMNS c JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
      ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION`
  }
  const r = await runQuery(id, sql, { maxRows: 50_000 })
  const byTable = new Map<string, DbTable>()
  for (const [sch, tbl, kind, col, type, nullable, pk, def] of r.rows as [string, string, 'table' | 'view', string, string, string, unknown, unknown][]) {
    const k = `${sch}.${tbl}`
    let t = byTable.get(k)
    if (!t) { t = { schema: sch, name: tbl, kind, columns: [] }; byTable.set(k, t) }
    t.columns!.push({ name: col, type, nullable: nullable === 'YES' || nullable === 'Y', pk: pk === true || pk === 1 || pk === '1' || pk === 't', default: def == null ? undefined : String(def) } as DbColumn)
  }
  const tables = [...byTable.values()]
  schemaCache.set(id, { at: Date.now(), tables })
  return tables
}

/** Compact schema text for the AI (only what's needed to write SQL). */
export async function schemaForAi(id: string, table?: string): Promise<string> {
  const c = findConn(id)
  const tables = (await schema(id)).filter((t) => !table || t.name.toLowerCase() === table.toLowerCase() || `${t.schema}.${t.name}`.toLowerCase() === table.toLowerCase())
  if (!tables.length) return table ? `No table "${table}" in ${c.name}.` : `No tables found in ${c.name}.`
  return `${c.name} (${c.kind}${c.readOnly ? ', read-only' : ''}):\n` + tables.slice(0, 300).map((t) =>
    `${t.schema}.${t.name}${t.kind === 'view' ? ' (view)' : ''}: ` + (t.columns || []).map((col) => `${col.name} ${col.type}${col.pk ? ' PK' : ''}${col.nullable ? '' : ' NOT NULL'}`).join(', ')).join('\n')
}

// ---------------- detection from project config ----------------
type Found = DbConnection & { password?: string }

function fromUrl(url: string, source: string): Found | null {
  const m = url.trim().replace(/^["']|["']$/g, '').match(/^(?:jdbc:)?([a-z0-9+]+):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?;]+)(?::(\d+))?(?:\/([^?;]*))?/i)
  if (!m) return null
  const scheme = m[1].toLowerCase()
  const kind: DbKind | null = /^postgres/.test(scheme) ? 'postgres' : /^(mysql|mariadb)/.test(scheme) ? 'mysql' : /^(sqlserver|mssql)/.test(scheme) ? 'sqlserver' : /^oracle/.test(scheme) ? 'oracle' : null
  if (!kind) return null
  let database = decodeURIComponent(m[6] || '')
  if (kind === 'sqlserver') database = url.match(/databaseName=([^;]+)/i)?.[1] || database
  return { id: '', name: `${database || kind} (${m[4]})`, kind, host: m[4], port: Number(m[5]) || DEFAULT_PORT[kind], database, user: decodeURIComponent(m[2] || ''), password: m[3] ? decodeURIComponent(m[3]) : undefined, source }
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*[=:]\s*(.*)\s*$/)
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
  }
  return out
}

/** Look for database settings in the usual places so connecting is one click. */
export async function detectConnections(projectId: string): Promise<Found[]> {
  const p = getProject(projectId)
  if (!p) return []
  const found: Found[] = []
  const read = (rel: string) => { try { return readFileSync(path.join(p.path, rel), 'utf8') } catch { return '' } }
  for (const f of ['.env', '.env.local', '.env.development', '.env.dev', 'backend/.env', 'server/.env', 'api/.env']) {
    const env = parseEnv(read(f))
    for (const [k, v] of Object.entries(env)) if (/(DATABASE|DB)_?URL$|_DSN$|^DATABASE_URI$/i.test(k) && v) { const c = fromUrl(v, `${f} (${k})`); if (c) found.push(c) }
    const host = env.DB_HOST || env.POSTGRES_HOST || env.MYSQL_HOST || env.PGHOST
    if (host) {
      const kind: DbKind = env.MYSQL_HOST || /mysql/i.test(env.DB_CONNECTION || env.DB_ENGINE || '') ? 'mysql' : /oracle/i.test(env.DB_ENGINE || '') ? 'oracle' : /sqlsrv|mssql/i.test(env.DB_CONNECTION || '') ? 'sqlserver' : 'postgres'
      found.push({
        id: '', kind, host, name: `${env.DB_NAME || env.POSTGRES_DB || env.MYSQL_DATABASE || env.DB_DATABASE || kind} (${host})`,
        port: Number(env.DB_PORT || env.POSTGRES_PORT || env.MYSQL_PORT || env.PGPORT) || DEFAULT_PORT[kind],
        database: env.DB_NAME || env.DB_DATABASE || env.POSTGRES_DB || env.MYSQL_DATABASE || env.PGDATABASE || '',
        user: env.DB_USER || env.DB_USERNAME || env.POSTGRES_USER || env.MYSQL_USER || env.PGUSER || '',
        password: env.DB_PASSWORD || env.DB_PASS || env.POSTGRES_PASSWORD || env.MYSQL_PASSWORD || env.PGPASSWORD, source: f
      })
    }
  }
  // Spring Boot
  for (const f of ['src/main/resources/application.properties', 'src/main/resources/application-dev.properties', 'src/main/resources/application.yml', 'src/main/resources/application.yaml', 'src/main/resources/application-dev.yml']) {
    const text = read(f)
    if (!text) continue
    const url = text.match(/(?:spring\.datasource\.url\s*[=:]|^\s*url\s*:)\s*["']?(jdbc:[^\s"']+)/m)?.[1]
    if (!url || /\$\{/.test(url)) continue
    const c = fromUrl(url, f)
    if (!c) continue
    c.user = text.match(/(?:spring\.datasource\.username\s*[=:]|^\s*username\s*:)\s*["']?([^\s"'#]+)/m)?.[1] || c.user
    const pw = text.match(/(?:spring\.datasource\.password\s*[=:]|^\s*password\s*:)\s*["']?([^\s"'#]+)/m)?.[1]
    if (pw && !/\$\{/.test(pw)) c.password = pw
    found.push(c)
  }
  // drop ones that are already saved and duplicates
  const saved = p.db || []
  const seen = new Set<string>()
  return found.filter((c) => {
    const k = `${c.kind}|${c.host}|${c.port}|${c.database}|${c.user}`
    if (seen.has(k) || saved.some((s) => `${s.kind}|${s.host}|${s.port}|${s.database}|${s.user}` === k)) return false
    seen.add(k)
    return !['localhost-placeholder'].includes(c.host)
  })
}
