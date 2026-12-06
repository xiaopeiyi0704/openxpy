import { useEffect, useMemo, useRef, useState } from 'react'
import type { DbResult, DbTable } from '@shared/types'
import { monaco } from '../monaco'
import { useStore, getState, consoleInit, activeProject, toast, draft, addContext, showMenu, setState } from '../store'
import { Splitter } from './Splitter'

// ---- schema-aware completion (one provider for all consoles) ----
const consoleConn = new Map<string, string>() // model uri -> connection id
const schemaCache = new Map<string, DbTable[]>()
let completionInstalled = false
function installSqlCompletion(): void {
  if (completionInstalled) return
  completionInstalled = true
  monaco.languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    async provideCompletionItems(model, position) {
      const connId = consoleConn.get(model.uri.toString())
      if (!connId) return { suggestions: [] }
      let tables = schemaCache.get(connId)
      if (!tables) { tables = await window.api.dbSchema(connId).catch(() => []); schemaCache.set(connId, tables) }
      const word = model.getWordUntilPosition(position)
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn)
      const before = model.getLineContent(position.lineNumber).slice(0, word.startColumn - 1)
      const dotted = before.match(/(\w+)\.$/)?.[1]
      const K = monaco.languages.CompletionItemKind
      if (dotted) {
        const t = tables.find((x) => x.name.toLowerCase() === dotted.toLowerCase())
        // alias: `o.` → look for "orders o" in the text
        const alias = t || tables.find((x) => new RegExp(`\\b${x.name}\\s+(?:as\\s+)?${dotted}\\b`, 'i').test(model.getValue()))
        return { suggestions: (alias?.columns || []).map((c) => ({ label: c.name, kind: K.Field, detail: c.type, insertText: c.name, range })) }
      }
      const kw = ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'ON', 'AND', 'OR', 'COUNT(*)', 'DISTINCT', 'INSERT INTO', 'UPDATE', 'SET', 'DELETE FROM', 'VALUES', 'AS', 'HAVING', 'IN', 'IS NULL', 'IS NOT NULL', 'LIKE', 'DESC', 'ASC']
      return {
        suggestions: [
          ...tables.map((t) => ({ label: t.name, kind: K.Class, detail: `${t.kind} · ${(t.columns || []).length} columns`, insertText: t.name, range })),
          ...tables.flatMap((t) => (t.columns || []).map((c) => ({ label: c.name, kind: K.Field, detail: `${t.name}.${c.name} ${c.type}`, insertText: c.name, range, sortText: 'z' + c.name }))),
          ...kw.map((k) => ({ label: k, kind: K.Keyword, insertText: k, range, sortText: 'zz' + k }))
        ]
      }
    }
  })
}

/** the statement under the cursor (statements separated by ';' or blank lines) */
function statementAt(model: monaco.editor.ITextModel, pos: monaco.Position): string {
  const text = model.getValue()
  const offset = model.getOffsetAt(pos)
  let start = 0
  let end = text.length
  let inStr: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inStr) { if (ch === inStr) inStr = null; continue }
    if (ch === "'" || ch === '"') { inStr = ch; continue }
    const boundary = ch === ';' || (ch === '\n' && text[i + 1] === '\n')
    if (!boundary) continue
    if (i < offset) start = i + 1
    else { end = i; break }
  }
  return text.slice(start, end).trim()
}

/** split a script into statements on ';' and blank lines (quotes respected) */
export function splitStatements(text: string): string[] {
  const out: string[] = []
  let cur = ''
  let inStr: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inStr) { cur += ch; if (ch === inStr) inStr = null; continue }
    if (ch === "'" || ch === '"') { inStr = ch; cur += ch; continue }
    if (ch === ';' || (ch === '\n' && text[i + 1] === '\n')) { if (cur.trim()) out.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out.filter((s) => !/^(--[^\n]*\n?\s*)+$/.test(s))
}

const DANGER = /^\s*(drop|truncate|alter)\b|^\s*(delete|update)\b(?![\s\S]*\bwhere\b)/i

export function SqlConsole({ tabPath, connId }: { tabPath: string; connId: string }) {
  const conn = useStore((s) => s.dbConns.find((c) => c.id === connId))
  const conns = useStore((s) => s.dbConns)
  const project = useStore(activeProject)
  const host = useRef<HTMLDivElement>(null)
  const ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const [cid, setCid] = useState(connId)
  const [result, setResult] = useState<DbResult | null>(null)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [ran, setRan] = useState('')
  const [edH, setEdH] = useState(220)
  const [ask, setAsk] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const startH = useRef(0)

  const run = async (sqlIn?: string) => {
    const e = ed.current
    if (!e) return
    const sel = e.getSelection()
    const model = e.getModel()!
    const sql = sqlIn ?? (sel && !sel.isEmpty() ? model.getValueInRange(sel) : statementAt(model, e.getPosition()!))
    if (!sql.trim()) return toast('Write a query first (or ask the AI ✨)', 'error')
    if (DANGER.test(sql) && !confirm(`This will change or delete data${/\bwhere\b/i.test(sql) ? '' : ' in EVERY row (there is no WHERE)'}:\n\n${sql.slice(0, 300)}\n\nRun it?`)) return
    setRunning(true); setError(''); setRan(sql)
    const parts = splitStatements(sql)
    try {
      let last = null
      for (const [i, part] of parts.entries()) {
        setRan(part)
        try { last = await window.api.dbQuery(cid, part) } catch (err) { throw new Error(parts.length > 1 ? `Statement ${i + 1} of ${parts.length}: ${(err as Error).message}` : (err as Error).message) }
      }
      setResult(last)
    } catch (err) { setResult(null); setError((err as Error).message) } finally { setRunning(false) }
  }
  const runRef = useRef(run)
  runRef.current = run

  useEffect(() => {
    installSqlCompletion()
    const init = consoleInit.get(tabPath)
    consoleInit.delete(tabPath)
    const model = monaco.editor.createModel(init?.sql || '', 'sql')
    consoleConn.set(model.uri.toString(), connId)
    const e = monaco.editor.create(host.current!, {
      model, theme: getState().settings.theme === 'light' ? 'openxpy-light' : 'openxpy-dark', automaticLayout: true, minimap: { enabled: false },
      fontSize: getState().settings.fontSize || 13, fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, Menlo, monospace", scrollBeyondLastLine: false,
      lineNumbersMinChars: 3, padding: { top: 6 }, wordBasedSuggestions: 'off', quickSuggestions: { other: true, strings: false, comments: false }
    })
    ed.current = e
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => void runRef.current())
    e.addCommand(monaco.KeyCode.F5, () => void runRef.current(e.getModel()!.getValue()))
    if (!init?.sql) e.focus()
    if (init?.run) setTimeout(() => void runRef.current(init.sql), 50)
    return () => { consoleConn.delete(model.uri.toString()); e.dispose(); model.dispose() }
  }, [])
  useEffect(() => { const m = ed.current?.getModel(); if (m) consoleConn.set(m.uri.toString(), cid) }, [cid])

  const aiWrite = async () => {
    if (!ask.trim() || !project) return
    setAiBusy(true)
    try {
      const sql = await window.api.dbAiSql(project.path, cid, ask.trim(), ed.current?.getValue() || '')
      const e = ed.current!
      const model = e.getModel()!
      const prev = model.getValue().replace(/\s*$/, '')
      const text = prev ? (/;$/.test(prev) ? prev : prev + ';') + '\n\n' + sql : sql
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null)
      const last = model.getLineCount()
      e.setPosition({ lineNumber: last, column: 1 })
      e.revealLine(last)
      setAsk('')
      toast('The AI wrote the query — check it, then press Ctrl+Enter to run')
    } catch (err) { toast((err as Error).message, 'error') } finally { setAiBusy(false) }
  }

  if (!conn) return <div className="welcome"><p>This connection was removed.</p></div>
  return (
    <div className="sql-console">
      <div className="sql-toolbar">
        <select value={cid} onChange={(e) => setCid(e.target.value)} title="Database connection">
          {conns.map((c) => <option key={c.id} value={c.id}>{c.name}{c.readOnly ? ' (read-only)' : ''}</option>)}
        </select>
        <button className="btn small primary" disabled={running} onClick={() => run()} title="Run the statement under the cursor (or the selection) — Ctrl+Enter">
          <i className={`codicon codicon-${running ? 'loading codicon-modifier-spin' : 'play'}`} /> Run
        </button>
        <button className="btn small" disabled={running} onClick={() => run(ed.current?.getValue())} title="Run everything in the editor (F5)">Run all</button>
        <div className="sql-ask">
          <i className="codicon codicon-sparkle" />
          <input value={ask} placeholder="Describe the data you want — the AI writes the SQL" onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void aiWrite() }} />
          {aiBusy && <i className="codicon codicon-loading codicon-modifier-spin" />}
        </div>
      </div>
      <div className="sql-editor" ref={host} style={{ height: edH }} />
      <Splitter dir="h" onDrag={(d, s) => { if (s) startH.current = edH; setEdH(Math.max(80, Math.min(window.innerHeight - 260, startH.current + d))) }} />
      <ResultGrid result={result} error={error} running={running} sql={ran} connName={conn.name} />
    </div>
  )
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function ResultGrid({ result, error, running, sql, connName }: { result: DbResult | null; error: string; running: boolean; sql: string; connName: string }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [sel, setSel] = useState<[number, number] | null>(null)
  useEffect(() => { setSort(null); setSel(null) }, [result])
  const rows = useMemo(() => {
    if (!result) return []
    const r = result.rows.map((row, i) => ({ row, i }))
    if (sort) r.sort((a, b) => {
      const x = a.row[sort.col], y = b.row[sort.col]
      if (x === y) return 0
      if (x === null) return 1
      if (y === null) return -1
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir
    })
    return r
  }, [result, sort])

  const exportAs = (kind: 'csv' | 'json') => {
    if (!result) return
    const text = kind === 'csv'
      ? [result.columns.map(csvCell).join(','), ...result.rows.map((r) => r.map(csvCell).join(','))].join('\n')
      : JSON.stringify(result.rows.map((r) => Object.fromEntries(result.columns.map((c, i) => [c, r[i]]))), null, 2)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: kind === 'csv' ? 'text/csv' : 'application/json' }))
    a.download = `query-result.${kind}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const askAi = () => {
    if (!result) return
    const sample = [result.columns.join(' | '), ...result.rows.slice(0, 50).map((r) => r.map((v) => (v === null ? 'NULL' : String(v).slice(0, 80))).join(' | '))].join('\n')
    addContext({ kind: 'text', label: `query result (${result.rowCount} rows)`, text: `Query on ${connName}:\n${sql}\n\nResult (first ${Math.min(50, result.rowCount)} of ${result.rowCount} rows):\n${sample}` })
    draft('Look at this query result and tell me what stands out. ')
    setState({ showChat: true })
  }

  if (running) return <div className="sql-results"><div className="empty-hint"><i className="codicon codicon-loading codicon-modifier-spin" /> Running…</div></div>
  if (error) return (
    <div className="sql-results">
      <div className="sql-error"><i className="codicon codicon-error" /> {error}</div>
      <div className="sql-error-actions"><button className="btn small ai" onClick={() => { addContext({ kind: 'text', label: 'SQL error', text: `Query on ${connName}:\n${sql}\n\nError: ${error}` }); draft('This SQL query fails with the attached error. Fix the query (check db_schema for the real table and column names).') }}><i className="codicon codicon-sparkle" /> Fix with AI</button></div>
    </div>
  )
  if (!result) return <div className="sql-results"><div className="empty-hint">Write a query and press <kbd>Ctrl+Enter</kbd> — or describe what you need in the ✨ box above.</div></div>
  if (!result.columns.length) return <div className="sql-results"><div className="sql-ok"><i className="codicon codicon-pass" /> Done{result.affected != null ? ` — ${result.affected} row${result.affected === 1 ? '' : 's'} affected` : ''} · {result.ms} ms</div></div>

  return (
    <div className="sql-results">
      <div className="sql-result-bar">
        <span>{result.rowCount.toLocaleString()} row{result.rowCount === 1 ? '' : 's'}{result.truncated ? ` (showing first ${result.rows.length})` : ''} · {result.ms} ms</span>
        <span className="spacer" />
        <button className="btn small ai" onClick={askAi}><i className="codicon codicon-sparkle" /> Ask AI about this</button>
        <button className="btn small" onClick={() => exportAs('csv')}><i className="codicon codicon-export" /> CSV</button>
        <button className="btn small" onClick={() => exportAs('json')}>JSON</button>
      </div>
      <div className="grid-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th className="rownum">#</th>
              {result.columns.map((c, i) => (
                <th key={i} onClick={() => setSort(sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 })} title="Click to sort">
                  {c}{sort?.col === i && <i className={`codicon codicon-arrow-${sort.dir === 1 ? 'up' : 'down'}`} />}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, i }) => (
              <tr key={i}>
                <td className="rownum">{i + 1}</td>
                {row.map((v, j) => (
                  <td key={j} className={`${v === null ? 'null' : typeof v === 'number' ? 'num' : ''}${sel && sel[0] === i && sel[1] === j ? ' sel' : ''}`}
                    onClick={() => setSel([i, j])} onDoubleClick={() => { void navigator.clipboard.writeText(v === null ? '' : String(v)); toast('Copied') }}
                    onContextMenu={(e) => showMenu(e, [
                      { label: 'Copy value', icon: 'copy', action: () => navigator.clipboard.writeText(v === null ? '' : String(v)) },
                      { label: 'Copy row (JSON)', icon: 'json', action: () => navigator.clipboard.writeText(JSON.stringify(Object.fromEntries(result.columns.map((c, k) => [c, row[k]])), null, 2)) },
                      { label: 'Copy all (CSV)', icon: 'copy', action: () => navigator.clipboard.writeText([result.columns.map(csvCell).join(','), ...result.rows.map((r) => r.map(csvCell).join(','))].join('\n')) }
                    ])}
                    title={v === null ? 'NULL' : String(v).length > 60 ? String(v) : undefined}>
                    {v === null ? 'NULL' : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
