import { useEffect, useState } from 'react'
import type { DbConnection, DbKind, DbTable } from '@shared/types'
import { useStore, setState, activeProject, refreshDb, openSqlConsole, showMenu, toast, draft, addContext } from '../store'

const KIND_LABEL: Record<DbKind, string> = { postgres: 'PostgreSQL', mysql: 'MySQL / MariaDB', oracle: 'Oracle', sqlserver: 'SQL Server' }
const KIND_COLOR: Record<DbKind, string> = { postgres: '#336791', mysql: '#e48e00', oracle: '#c74634', sqlserver: '#a91d22' }
const DEFAULT_PORT: Record<DbKind, number> = { postgres: 5432, mysql: 3306, oracle: 1521, sqlserver: 1433 }
const quoteIdent = (kind: DbKind, n: string) => (kind === 'mysql' ? `\`${n}\`` : kind === 'sqlserver' ? `[${n}]` : /^[a-z_][a-z0-9_]*$/.test(n) ? n : `"${n}"`)
export const limitSql = (kind: DbKind, table: string, n = 100) =>
  kind === 'oracle' ? `SELECT * FROM ${table} FETCH FIRST ${n} ROWS ONLY` : kind === 'sqlserver' ? `SELECT TOP ${n} * FROM ${table}` : `SELECT * FROM ${table} LIMIT ${n}`

export function DbPanel() {
  const project = useStore(activeProject)
  const conns = useStore((s) => s.dbConns)
  const suggestions = useStore((s) => s.dbSuggestions)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [schemas, setSchemas] = useState<Record<string, DbTable[] | string>>({})
  const [openTables, setOpenTables] = useState<Record<string, boolean>>({})
  const [filter, setFilter] = useState('')

  useEffect(() => { void refreshDb() }, [project?.id])
  if (!project) return null

  const load = async (c: DbConnection, refresh = false) => {
    setSchemas((s) => ({ ...s, [c.id]: 'loading' }))
    try { const t = await window.api.dbSchema(c.id, refresh); setSchemas((s) => ({ ...s, [c.id]: t })) }
    catch (e) { setSchemas((s) => ({ ...s, [c.id]: `error:${(e as Error).message}` })) }
  }
  const toggle = (c: DbConnection) => {
    const next = !open[c.id]
    setOpen((o) => ({ ...o, [c.id]: next }))
    if (next && !Array.isArray(schemas[c.id])) void load(c)
  }

  const connMenu = (e: React.MouseEvent, c: DbConnection) => showMenu(e, [
    { label: 'New query console', icon: 'terminal', action: () => openSqlConsole(c.id) },
    { label: 'Ask AI to write a query…', icon: 'sparkle', action: () => draft(`Using the database "${c.name}" (look at db_schema first), write a SQL query that `) },
    { label: 'Refresh tables', icon: 'refresh', action: () => { setOpen((o) => ({ ...o, [c.id]: true })); void load(c, true) } },
    { separator: true, label: '' },
    { label: 'Edit connection…', icon: 'edit', action: () => setState({ dbDialog: { conn: c } }) },
    { label: 'Duplicate…', icon: 'copy', action: () => setState({ dbDialog: { conn: { ...c, id: '', name: c.name + ' (copy)', hasPassword: false } } }) },
    { label: 'Remove', icon: 'trash', danger: true, action: async () => { if (confirm(`Remove the connection "${c.name}"? (The database itself is not touched.)`)) { await window.api.dbRemove(project.id, c.id); void refreshDb() } } }
  ])

  const tableMenu = (e: React.MouseEvent, c: DbConnection, t: DbTable) => {
    const full = `${t.schema && c.kind !== 'mysql' && t.schema !== 'public' && t.schema !== 'dbo' ? quoteIdent(c.kind, t.schema) + '.' : ''}${quoteIdent(c.kind, t.name)}`
    const cols = (t.columns || []).map((x) => `${x.name} ${x.type}${x.pk ? ' PK' : ''}`).join(', ')
    showMenu(e, [
      { label: 'Show first 100 rows', icon: 'table', action: () => openSqlConsole(c.id, limitSql(c.kind, full), true) },
      { label: 'Count rows', icon: 'symbol-number', action: () => openSqlConsole(c.id, `SELECT COUNT(*) FROM ${full}`, true) },
      { label: 'New query on this table', icon: 'terminal', action: () => openSqlConsole(c.id, `SELECT ${(t.columns || []).slice(0, 8).map((x) => quoteIdent(c.kind, x.name)).join(', ') || '*'}\nFROM ${full}\nWHERE `) },
      { separator: true, label: '' },
      { label: 'Ask AI about this table', icon: 'sparkle', action: () => { addContext({ kind: 'text', label: `table ${t.name}`, text: `${c.name} (${c.kind}) table ${full}: ${cols}` }); draft(`Explain what the table \`${t.name}\` is for, how it relates to other tables, and where the code reads or writes it.`) } },
      { label: 'Find code that uses this table', icon: 'search', action: () => draft(`Find every place in the code that reads or writes the database table \`${t.name}\`. List them as file:line and open the main one.`) },
      { label: 'Copy name', icon: 'copy', action: () => navigator.clipboard.writeText(full) }
    ])
  }

  const f = filter.trim().toLowerCase()
  return (
    <div className="db-panel">
      <div className="db-head">
        <button className="btn small primary" onClick={() => setState({ dbDialog: {} })}><i className="codicon codicon-add" /> Connect a database</button>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => void refreshDb()}><i className="codicon codicon-refresh" /></button>
      </div>
      {suggestions.map((s, i) => (
        <div key={i} className="db-suggestion">
          <i className="codicon codicon-lightbulb" />
          <div className="grow">
            <b>Found {KIND_LABEL[s.kind]}</b> <span className="muted">in {s.source}</span>
            <small>{s.user ? s.user + '@' : ''}{s.host}:{s.port}/{s.database}</small>
          </div>
          <button className="btn small" onClick={() => setState({ dbDialog: { conn: s } })}>Connect</button>
        </div>
      ))}
      {!conns.length && !suggestions.length && (
        <div className="empty-hint">
          Connect to PostgreSQL, MySQL, Oracle or SQL Server to browse tables and run queries.<br />
          <small>Oracle works without installing Oracle's client software.</small>
        </div>
      )}
      {conns.length > 0 && <input className="db-filter" placeholder="Filter tables…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className="db-tree">
        {conns.map((c) => {
          const sch = schemas[c.id]
          const tables = Array.isArray(sch) ? sch.filter((t) => !f || t.name.toLowerCase().includes(f)) : []
          return (
            <div key={c.id}>
              <div className="db-conn" onClick={() => toggle(c)} onDoubleClick={() => openSqlConsole(c.id)} onContextMenu={(e) => connMenu(e, c)} title={`${c.kind} ${c.user}@${c.host}:${c.port}/${c.database}`}>
                <i className={`codicon codicon-chevron-${open[c.id] ? 'down' : 'right'}`} />
                <i className="codicon codicon-database" style={{ color: KIND_COLOR[c.kind] }} />
                <span className="db-name">{c.name}</span>
                {c.readOnly && <span className="tag" title="Only SELECT-type queries are allowed">read-only</span>}
                <span className="spacer" />
                <button className="icon-btn" title="New query console" onClick={(e) => { e.stopPropagation(); openSqlConsole(c.id) }}><i className="codicon codicon-terminal" /></button>
              </div>
              {open[c.id] && (
                <div className="db-children">
                  {sch === 'loading' && <div className="tree-loading">Loading tables…</div>}
                  {typeof sch === 'string' && sch.startsWith('error:') && (
                    <div className="db-error"><i className="codicon codicon-error" /> {sch.slice(6)} <button className="link-btn" onClick={() => setState({ dbDialog: { conn: c } })}>Edit connection</button></div>
                  )}
                  {Array.isArray(sch) && !sch.length && <div className="tree-loading">No tables</div>}
                  {tables.map((t) => {
                    const k = `${c.id}|${t.schema}.${t.name}`
                    return (
                      <div key={k}>
                        <div className="db-table" onClick={() => setOpenTables((o) => ({ ...o, [k]: !o[k] }))} onDoubleClick={() => openSqlConsole(c.id, limitSql(c.kind, quoteIdent(c.kind, t.name)), true)} onContextMenu={(e) => tableMenu(e, c, t)}>
                          <i className={`codicon codicon-chevron-${openTables[k] ? 'down' : 'right'}`} />
                          <i className={`codicon codicon-${t.kind === 'view' ? 'eye' : 'table'}`} />
                          <span>{t.name}</span>
                          {t.schema && !['public', 'dbo'].includes(t.schema) && c.kind !== 'mysql' && <span className="muted">{t.schema}</span>}
                        </div>
                        {openTables[k] && (t.columns || []).map((col) => (
                          <div key={col.name} className="db-col" title={col.default ? `default ${col.default}` : undefined}>
                            <i className={`codicon codicon-${col.pk ? 'key' : 'symbol-field'}`} />
                            <span>{col.name}</span>
                            <span className="muted">{col.type}{col.nullable ? '' : ' · not null'}</span>
                          </div>
                        ))}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <DbDialog />
    </div>
  )
}

function DbDialog() {
  const dlg = useStore((s) => s.dbDialog)
  const project = useStore(activeProject)
  const base = dlg?.conn
  const [c, setC] = useState<DbConnection>(() => ({ id: '', name: '', kind: 'postgres', host: 'localhost', port: 5432, database: '', user: '' }))
  const [password, setPassword] = useState<string | undefined>(undefined)
  const [url, setUrl] = useState('')
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!dlg) return
    setC(base ? { ...base } : { id: '', name: '', kind: 'postgres', host: 'localhost', port: 5432, database: '', user: '' })
    setPassword((base as { password?: string } | undefined)?.password ?? (base?.id ? undefined : ''))
    setTest(null)
    setUrl('')
  }, [dlg])
  if (!dlg || !project) return null
  const close = () => setState({ dbDialog: null })
  const editing = !!base?.id
  const upd = (p: Partial<DbConnection>) => { setC({ ...c, ...p }); setTest(null) }
  const parseUrl = (u: string) => {
    setUrl(u)
    const m = u.trim().match(/^(?:jdbc:)?([a-z0-9+]+):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?;]+)(?::(\d+))?(?:\/([^?;]*))?/i)
    if (!m) return
    const kind: DbKind = /^postgres/.test(m[1]) ? 'postgres' : /^(mysql|mariadb)/.test(m[1]) ? 'mysql' : /^oracle/.test(m[1]) ? 'oracle' : /^(sqlserver|mssql)/.test(m[1]) ? 'sqlserver' : c.kind
    setC({ ...c, kind, host: m[4], port: Number(m[5]) || DEFAULT_PORT[kind], database: decodeURIComponent(m[6] || ''), user: decodeURIComponent(m[2] || c.user) })
    if (m[3]) setPassword(decodeURIComponent(m[3]))
  }
  const doTest = async () => { setBusy(true); setTest(await window.api.dbTest(c, password)); setBusy(false) }
  const save = async () => {
    if (!c.host || !c.user) return toast('Host and user are required', 'error')
    const name = c.name.trim() || `${c.database || c.kind} (${c.host})`
    setBusy(true)
    const t = await window.api.dbTest(c, password)
    setBusy(false)
    if (!t.ok && !confirm(`Connection test failed:\n${t.message}\n\nSave anyway?`)) { setTest(t); return }
    const saved = await window.api.dbSave(project.id, { ...c, name }, password)
    close()
    await refreshDb()
    toast(`Saved ${saved.name}`)
    openSqlConsole(saved.id)
  }
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className="modal" style={{ width: 560 }}>
        <div className="modal-head"><span>{editing ? 'Edit connection' : 'Connect a database'}</span><button className="icon-btn" onClick={close}><i className="codicon codicon-close" /></button></div>
        <div className="modal-body form">
          <div className="kind-row">
            {(Object.keys(KIND_LABEL) as DbKind[]).map((k) => (
              <button key={k} className={c.kind === k ? 'on' : ''} onClick={() => upd({ kind: k, port: c.port === DEFAULT_PORT[c.kind] ? DEFAULT_PORT[k] : c.port })}>
                <i className="codicon codicon-database" style={{ color: KIND_COLOR[k] }} /> {KIND_LABEL[k]}
              </button>
            ))}
          </div>
          {!editing && <label>Paste a connection URL <small>(optional — fills the fields below)</small><input value={url} onChange={(e) => parseUrl(e.target.value)} placeholder="postgres://user:pass@db.example.com:5432/shop   or   jdbc:mysql://…" /></label>}
          <div className="row">
            <label className="grow">Host<input value={c.host} onChange={(e) => upd({ host: e.target.value.trim() })} placeholder="db.example.com" /></label>
            <label style={{ width: 100 }}>Port<input value={c.port} onChange={(e) => upd({ port: Number(e.target.value) || 0 })} /></label>
          </div>
          <label>{c.kind === 'oracle' ? (c.oracleSid ? 'SID' : 'Service name') : 'Database'}<input value={c.database} onChange={(e) => upd({ database: e.target.value.trim() })} placeholder={c.kind === 'oracle' ? 'ORCLPDB1' : 'shop'} /></label>
          <div className="row">
            <label className="grow">User<input value={c.user} onChange={(e) => upd({ user: e.target.value })} /></label>
            <label className="grow">Password
              <input type="password" value={password ?? ''} placeholder={editing && base?.hasPassword && password === undefined ? '•••••• (saved — leave empty to keep)' : ''} onChange={(e) => { setPassword(e.target.value); setTest(null) }} />
            </label>
          </div>
          <label>Name <small>(how it shows in the list)</small><input value={c.name} onChange={(e) => upd({ name: e.target.value })} placeholder={`${c.database || c.kind} (${c.host})`} /></label>
          <div className="row wrap">
            <label className="inline"><input type="checkbox" checked={!!c.ssl} onChange={(e) => upd({ ssl: e.target.checked })} /> Use SSL</label>
            {c.kind === 'oracle' && <label className="inline"><input type="checkbox" checked={!!c.oracleSid} onChange={(e) => upd({ oracleSid: e.target.checked })} /> Connect with SID (old style)</label>}
            <label className="inline" title="Recommended for production databases"><input type="checkbox" checked={!!c.readOnly} onChange={(e) => upd({ readOnly: e.target.checked })} /> Read-only (block changes — good for production)</label>
          </div>
          {test && <div className={test.ok ? 'db-test ok' : 'db-test bad'}><i className={`codicon codicon-${test.ok ? 'pass' : 'error'}`} /> {test.message}</div>}
          <p className="hint">The password is encrypted with your system's keychain and stays on this computer.</p>
        </div>
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={doTest}>{busy ? 'Testing…' : 'Test connection'}</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{editing ? 'Save' : 'Connect'}</button>
        </div>
      </div>
    </div>
  )
}
