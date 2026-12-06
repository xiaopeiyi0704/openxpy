import { useEffect, useMemo, useRef, useState } from 'react'
import type { ApiEndpoint, ApiRequest, ApiResponse, HttpMethod } from '@shared/types'
import { monaco } from '../monaco'
import { openFlow, useStore, getState, setState, activeProject, openFile, openApiRequest, requestFromEndpoint, refreshEndpoints, upsertApiRequest, deleteApiRequest, pushApiHistory, draftRequests, guessBaseUrl, showMenu, toast, draft, addContext, relPath } from '../store'

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
export const MethodBadge = ({ m }: { m: string }) => <span className={`method m-${m.toLowerCase()}`}>{m === 'DELETE' ? 'DEL' : m}</span>

// ---------------- right panel: endpoints / saved / history ----------------
export function ApiPanel() {
  const project = useStore(activeProject)
  const endpoints = useStore((s) => s.endpoints)
  const saved = useStore((s) => s.apiRequests)
  const history = useStore((s) => s.apiHistory)
  const [q, setQ] = useState('')
  const [section, setSection] = useState<'endpoints' | 'saved' | 'history'>('endpoints')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setBusy(true); void refreshEndpoints().finally(() => setBusy(false)) }, [project?.path])
  if (!project) return null
  const f = q.trim().toLowerCase()
  const eps = endpoints.filter((e) => !f || `${e.method} ${e.path} ${e.handler || ''}`.toLowerCase().includes(f))
  const groups = eps.reduce<Record<string, ApiEndpoint[]>>((acc, e) => { const k = '/' + (e.path.split('/').filter(Boolean)[0] || ''); (acc[k] ||= []).push(e); return acc }, {})

  const blank = (): ApiRequest => ({ id: crypto.randomUUID(), name: 'New request', method: 'GET', url: guessBaseUrl() + '/', headers: [], query: [], body: '', bodyKind: 'none', auth: { kind: 'none' } })

  return (
    <div className="api-panel">
      <div className="db-head">
        <button className="btn small primary" onClick={() => openApiRequest(blank())}><i className="codicon codicon-add" /> New request</button>
        <span className="spacer" />
        <button className="icon-btn" title="Re-scan the code for endpoints" onClick={() => { setBusy(true); void refreshEndpoints().finally(() => setBusy(false)) }}><i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'refresh'}`} /></button>
      </div>
      <div className="mini-tabs">
        <button className={section === 'endpoints' ? 'on' : ''} onClick={() => setSection('endpoints')}>From code <span className="n-small">{endpoints.length}</span></button>
        <button className={section === 'saved' ? 'on' : ''} onClick={() => setSection('saved')}>Saved <span className="n-small">{saved.length}</span></button>
        <button className={section === 'history' ? 'on' : ''} onClick={() => setSection('history')}>History</button>
      </div>
      {section === 'endpoints' && (
        <>
          <input className="db-filter" placeholder="Filter endpoints…" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="api-list">
            {!endpoints.length && !busy && <div className="empty-hint">No HTTP endpoints found in the code.<br /><small>Supported: Spring, Ktor, FastAPI, Flask, Express, NestJS. You can still send any request with <b>New request</b>.</small></div>}
            {Object.entries(groups).map(([g, list]) => (
              <div key={g}>
                <div className="git-section-head"><span>{g}</span><span className="count">{list.length}</span></div>
                {list.map((e) => (
                  <div key={e.id} className="api-row" onClick={() => openApiRequest(saved.find((r) => r.endpointId === e.id) || requestFromEndpoint(e))} title={`${relPath(e.file)}:${e.line}${e.handler ? ` · ${e.handler}()` : ''}`}
                    onContextMenu={(ev) => showMenu(ev, [
                      { label: 'Try it', icon: 'play', action: () => openApiRequest(requestFromEndpoint(e)) },
                      { label: 'Go to code', icon: 'go-to-file', action: () => openFile(e.file, e.line) },
                      { label: 'Show request flow (diagram)', icon: 'git-merge', action: () => openFlow({ method: e.method, path: e.path }) },
                      { label: 'Trace request flow (AI)', icon: 'sparkle', action: () => draft(`Trace the full request flow of ${e.method} ${e.path} (handler at ${relPath(e.file)}:${e.line}) from the client through every layer down to the database. Numbered chain with file:line per hop.`) },
                      { label: 'Write tests for this endpoint (AI)', icon: 'beaker', action: () => draft(`Write API tests for ${e.method} ${e.path} (${relPath(e.file)}:${e.line}) using this project's test setup, covering success and error cases. Run them.`) }
                    ])}>
                    <MethodBadge m={e.method} />
                    <span className="api-path">{e.path}</span>
                    <span className="spacer" />
                    <span className="muted api-fw">{e.framework}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
      {section === 'saved' && (
        <div className="api-list">
          {!saved.length && <div className="empty-hint">Press <b>Save</b> in a request tab to keep it here.</div>}
          {saved.map((r) => (
            <div key={r.id} className="api-row" onClick={() => openApiRequest(r)} onContextMenu={(e) => showMenu(e, [{ label: 'Delete', icon: 'trash', danger: true, action: () => deleteApiRequest(r.id) }])}>
              <MethodBadge m={r.method} /><span className="api-path">{r.name}</span>
            </div>
          ))}
        </div>
      )}
      {section === 'history' && (
        <div className="api-list">
          {!history.length && <div className="empty-hint">Requests you send show up here.</div>}
          {history.map((r, i) => (
            <div key={i} className="api-row" onClick={() => openApiRequest({ ...r, id: crypto.randomUUID() })}>
              <MethodBadge m={r.method} /><span className="api-path">{r.url.replace(/^https?:\/\/[^/]+/, '')}</span><span className="spacer" />
              <span className={`status-chip s${String(r.status)[0]}`}>{r.status || 'ERR'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------- editor tab: one request ----------------
function KvTable({ rows, onChange, keyHint }: { rows: { key: string; value: string; on: boolean }[]; onChange: (r: { key: string; value: string; on: boolean }[]) => void; keyHint: string }) {
  const list = [...rows, { key: '', value: '', on: true }]
  return (
    <div className="kv">
      {list.map((r, i) => (
        <div key={i} className="kv-row">
          <input type="checkbox" checked={r.on} disabled={i === rows.length} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />
          <input placeholder={keyHint} value={r.key} onChange={(e) => onChange(i === rows.length ? [...rows, { key: e.target.value, value: '', on: true }] : rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
          <input placeholder="value" value={r.value} onChange={(e) => onChange(i === rows.length ? [...rows, { key: '', value: e.target.value, on: true }] : rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          {i < rows.length ? <button className="icon-btn" onClick={() => onChange(rows.filter((_, j) => j !== i))}><i className="codicon codicon-close" /></button> : <span style={{ width: 26 }} />}
        </div>
      ))}
    </div>
  )
}

function buildUrl(r: ApiRequest): string {
  const on = r.query.filter((q) => q.on && q.key)
  if (!on.length) return r.url
  const [base, existing] = r.url.split('?')
  const params = new URLSearchParams(existing || '')
  for (const q of on) params.set(q.key, q.value)
  return `${base}?${params.toString()}`
}

function MonacoBox({ value, onChange, language, readOnly, height }: { value: string; onChange?: (v: string) => void; language: string; readOnly?: boolean; height?: number | string }) {
  const host = useRef<HTMLDivElement>(null)
  const ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const cb = useRef(onChange)
  cb.current = onChange
  useEffect(() => {
    const e = monaco.editor.create(host.current!, {
      value, language, readOnly, automaticLayout: true, minimap: { enabled: false }, lineNumbers: readOnly ? 'off' : 'on', folding: true,
      theme: getState().settings.theme === 'light' ? 'openxpy-light' : 'openxpy-dark', fontSize: (getState().settings.fontSize || 13) - 1,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, Menlo, monospace", scrollBeyondLastLine: false, wordWrap: 'on', padding: { top: 6 }, lineNumbersMinChars: 3
    })
    ed.current = e
    ;(host.current as unknown as { __editor: unknown }).__editor = e // automation hook (UI tests)
    e.onDidChangeModelContent(() => cb.current?.(e.getValue()))
    return () => { e.getModel()?.dispose(); e.dispose() }
  }, [])
  useEffect(() => { const e = ed.current; if (e && e.getValue() !== value) e.setValue(value) }, [value])
  useEffect(() => { const m = ed.current?.getModel(); if (m) monaco.editor.setModelLanguage(m, language) }, [language])
  return <div ref={host} style={{ height: height ?? '100%', minHeight: 60 }} />
}

function pretty(body: string, ct: string): { text: string; lang: string } {
  if (/json/i.test(ct) || /^\s*[[{]/.test(body)) { try { return { text: JSON.stringify(JSON.parse(body), null, 2), lang: 'json' } } catch { /* not json */ } }
  if (/html/i.test(ct)) return { text: body, lang: 'html' }
  if (/xml/i.test(ct)) return { text: body, lang: 'xml' }
  return { text: body, lang: 'plaintext' }
}

export function ApiRequestView({ tabPath }: { tabPath: string }) {
  const endpoints = useStore((s) => s.endpoints)
  const saved = useStore((s) => s.apiRequests)
  const runs = useStore((s) => s.runs)
  const project = useStore(activeProject)
  const [req, setReq] = useState<ApiRequest>(() => draftRequests.get(tabPath)!)
  const [section, setSection] = useState<'params' | 'headers' | 'body' | 'auth'>(() => (draftRequests.get(tabPath)?.bodyKind !== 'none' ? 'body' : 'params'))
  const [res, setRes] = useState<ApiResponse | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [resTab, setResTab] = useState<'body' | 'headers'>('body')
  const endpoint = endpoints.find((e) => e.id === req.endpointId)
  const isSaved = saved.some((r) => r.id === req.id)

  const update = (p: Partial<ApiRequest>) => setReq((r) => { const n = { ...r, ...p }; draftRequests.set(tabPath, n); return n })
  const servers = useMemo(() => [...new Set(Object.values(runs).filter((r) => r.status === 'running').flatMap((r) => r.urls.map((u) => u.replace(/\/+$/, '').replace(/^(https?:\/\/[^/]+).*$/, '$1'))))], [runs])
  const base = req.url.match(/^https?:\/\/[^/]+/)?.[0] || ''

  const send = async () => {
    const headers: Record<string, string> = {}
    for (const h of req.headers) if (h.on && h.key) headers[h.key] = h.value
    if (req.auth?.kind === 'bearer' && req.auth.token) headers.Authorization = `Bearer ${req.auth.token}`
    if (req.auth?.kind === 'basic') headers.Authorization = `Basic ${btoa(`${req.auth.user || ''}:${req.auth.pass || ''}`)}`
    if (req.bodyKind === 'json' && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
    if (req.bodyKind === 'json' && req.body.trim()) { try { JSON.parse(req.body) } catch (e) { if (!confirm(`The JSON body isn't valid (${(e as Error).message}). Send anyway?`)) return } }
    const unfilled = [...req.url.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
    if (unfilled.length) return toast(`Fill in the path value${unfilled.length > 1 ? 's' : ''} in the URL: ${unfilled.map((u) => `{${u}}`).join(', ')}`, 'error')
    setBusy('send')
    const r = await window.api.apiSend({ method: req.method, url: buildUrl(req), headers, body: req.bodyKind === 'none' ? undefined : req.body })
    setBusy(null)
    setRes(r)
    pushApiHistory(req, r.status)
  }
  const save = () => {
    const name = req.name && req.name !== 'New request' ? req.name : `${req.method} ${req.url.replace(/^https?:\/\/[^/]+/, '')}`
    const r = { ...req, name, id: req.id.startsWith('ep-') ? crypto.randomUUID() : req.id }
    upsertApiRequest(r)
    setReq(r)
    draftRequests.set(tabPath, r)
    toast('Saved')
  }
  const aiFill = async () => {
    if (!project) return
    setBusy('ai')
    try {
      const body = await window.api.apiAiFill(project.path, endpoint ? { method: endpoint.method, path: endpoint.path, file: endpoint.file, line: endpoint.line } : { method: req.method, path: req.url, file: '', line: 0 }, req.body)
      update({ body, bodyKind: 'json' })
      setSection('body')
    } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }
  const curl = () => {
    const parts = [`curl -X ${req.method} '${buildUrl(req)}'`]
    for (const h of req.headers) if (h.on && h.key) parts.push(`-H '${h.key}: ${h.value}'`)
    if (req.auth?.kind === 'bearer' && req.auth.token) parts.push(`-H 'Authorization: Bearer ${req.auth.token}'`)
    if (req.bodyKind === 'json') parts.push(`-H 'Content-Type: application/json'`)
    if (req.bodyKind !== 'none' && req.body) parts.push(`--data '${req.body.replace(/'/g, "'\\''")}'`)
    void navigator.clipboard.writeText(parts.join(' \\\n  '))
    toast('Copied as cURL')
  }
  const askAi = () => {
    if (!res) return
    addContext({ kind: 'text', label: `${req.method} ${req.url} → ${res.status || 'error'}`, text: `Request: ${req.method} ${buildUrl(req)}\n${req.bodyKind !== 'none' ? `Body:\n${req.body}\n` : ''}\nResponse: ${res.error || `${res.status} ${res.statusText}`}\n${res.body.slice(0, 8000)}` })
    draft(res.status >= 400 || res.error
      ? `This API call fails (attached request + response). Find the cause in the code${endpoint ? ` (handler at ${relPath(endpoint.file)}:${endpoint.line})` : ''} and the server log (get_run_output), then fix it.`
      : 'Explain this API response. ')
    setState({ showChat: true })
  }
  const pr = res ? pretty(res.body, res.contentType) : null
  const pathParams = endpoint?.params.filter((p) => p.in === 'path') || []

  return (
    <div className="api-view">
      <div className="api-urlbar">
        <select className={`method-select m-${req.method.toLowerCase()}`} value={req.method} onChange={(e) => update({ method: e.target.value as HttpMethod })}>
          {METHODS.map((m) => <option key={m}>{m}</option>)}
        </select>
        <input className="api-url" value={req.url} onChange={(e) => update({ url: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') void send() }} spellCheck={false} placeholder="http://localhost:8080/api/…" />
        <button className="btn primary" disabled={busy === 'send'} onClick={send}><i className={`codicon codicon-${busy === 'send' ? 'loading codicon-modifier-spin' : 'send'}`} /> Send</button>
        <button className="btn" onClick={save} title="Save this request"><i className="codicon codicon-save" /> {isSaved ? 'Saved' : 'Save'}</button>
        <button className="icon-btn" title="More" onClick={(e) => showMenu(e, [
          { label: 'Copy as cURL', icon: 'copy', action: curl },
          ...(endpoint ? [{ label: 'Go to code', icon: 'go-to-file', action: () => openFile(endpoint.file, endpoint.line) }] : [])
        ])}><i className="codicon codicon-ellipsis" /></button>
      </div>
      <div className="api-meta">
        <input className="api-name" value={req.name} onChange={(e) => update({ name: e.target.value })} title="Request name (used when you save it)" />
        <span className="muted">Server:</span>
        <button className="chip on" onClick={(e) => showMenu(e, [
          ...servers.map((s) => ({ label: s, icon: 'vm-running', hint: 'running', action: () => update({ url: req.url.replace(/^https?:\/\/[^/]+/, s) }) })),
          ...(servers.length ? [{ separator: true, label: '' }] : []),
          ...['http://localhost:8080', 'http://localhost:8000', 'http://localhost:5000', 'http://localhost:3000'].filter((s) => !servers.includes(s)).map((s) => ({ label: s, icon: 'globe', action: () => update({ url: req.url.replace(/^https?:\/\/[^/]+/, s) }) }))
        ])}>{base || 'choose'} <i className="codicon codicon-chevron-down" /></button>
        {servers.length === 0 && <span className="muted">— your app isn't running. Start it from the ▶ Run button first.</span>}
        <span className="spacer" />
        {endpoint && <button className="link-btn" onClick={() => openFile(endpoint.file, endpoint.line)}><i className="codicon codicon-go-to-file" /> {endpoint.handler || 'handler'} · {relPath(endpoint.file)}:{endpoint.line}</button>}
      </div>
      {pathParams.length > 0 && /\{\w+\}/.test(req.url) && (
        <div className="api-pathparams">
          {pathParams.map((p) => (
            <label key={p.name} className="inline">{p.name}
              <input placeholder={`value for {${p.name}}`} onKeyDown={(e) => { if (e.key === 'Enter') { update({ url: req.url.replace(`{${p.name}}`, encodeURIComponent((e.target as HTMLInputElement).value)) }) } }}
                onBlur={(e) => { if (e.target.value) update({ url: req.url.replace(`{${p.name}}`, encodeURIComponent(e.target.value)) }) }} />
            </label>
          ))}
        </div>
      )}
      <div className="api-split">
        <div className="api-req">
          <div className="mini-tabs">
            {(['params', 'headers', 'body', 'auth'] as const).map((s) => (
              <button key={s} className={section === s ? 'on' : ''} onClick={() => setSection(s)}>
                {s[0].toUpperCase() + s.slice(1)}
                {s === 'params' && req.query.filter((q) => q.on && q.key).length > 0 && <span className="n-small">{req.query.filter((q) => q.on && q.key).length}</span>}
                {s === 'headers' && req.headers.filter((q) => q.on && q.key).length > 0 && <span className="n-small">{req.headers.filter((q) => q.on && q.key).length}</span>}
                {s === 'body' && req.bodyKind !== 'none' && <span className="n-small">●</span>}
              </button>
            ))}
            <span className="spacer" />
            {section === 'body' && <button className="btn small ai" disabled={busy === 'ai'} onClick={aiFill} title="Let the AI read the handler and fill realistic values"><i className={`codicon codicon-${busy === 'ai' ? 'loading codicon-modifier-spin' : 'sparkle'}`} /> Fill example values</button>}
          </div>
          {section === 'params' && <KvTable rows={req.query} onChange={(query) => update({ query })} keyHint="query parameter" />}
          {section === 'headers' && <KvTable rows={req.headers} onChange={(headers) => update({ headers })} keyHint="header name" />}
          {section === 'body' && (
            <div className="api-body">
              <div className="row body-kinds">
                {(['none', 'json', 'text', 'form'] as const).map((k) => <label key={k} className="inline"><input type="radio" checked={req.bodyKind === k} onChange={() => update({ bodyKind: k })} /> {k === 'form' ? 'form (x-www-form-urlencoded)' : k}</label>)}
              </div>
              {req.bodyKind !== 'none' && <MonacoBox value={req.body} onChange={(body) => update({ body })} language={req.bodyKind === 'json' ? 'json' : 'plaintext'} />}
              {endpoint?.bodyType && <div className="muted body-hint">Template built from <b>{endpoint.bodyType}</b> — just fill in the values.</div>}
            </div>
          )}
          {section === 'auth' && (
            <div className="form" style={{ padding: 10 }}>
              <div className="row">{(['none', 'bearer', 'basic'] as const).map((k) => <label key={k} className="inline"><input type="radio" checked={(req.auth?.kind || 'none') === k} onChange={() => update({ auth: { ...req.auth, kind: k } })} /> {k === 'bearer' ? 'Bearer token' : k === 'basic' ? 'Username & password' : 'No auth'}</label>)}</div>
              {req.auth?.kind === 'bearer' && <label>Token<input value={req.auth.token || ''} onChange={(e) => update({ auth: { ...req.auth!, token: e.target.value } })} placeholder="eyJhbGciOi…" /></label>}
              {req.auth?.kind === 'basic' && <div className="row"><label className="grow">Username<input value={req.auth.user || ''} onChange={(e) => update({ auth: { ...req.auth!, user: e.target.value } })} /></label><label className="grow">Password<input type="password" value={req.auth.pass || ''} onChange={(e) => update({ auth: { ...req.auth!, pass: e.target.value } })} /></label></div>}
            </div>
          )}
        </div>
        <div className="api-res">
          {!res && <div className="empty-hint">Press <b>Send</b> (or Enter in the URL) to call the API.</div>}
          {res && (
            <>
              <div className="api-res-bar">
                {res.error ? <span className="status-chip s5">Error</span> : <span className={`status-chip s${String(res.status)[0]}`}>{res.status} {res.statusText}</span>}
                <span className="muted">{res.ms} ms · {res.size < 1024 ? `${res.size} B` : `${(res.size / 1024).toFixed(1)} KB`}</span>
                <span className="spacer" />
                <div className="mini-tabs inline"><button className={resTab === 'body' ? 'on' : ''} onClick={() => setResTab('body')}>Body</button><button className={resTab === 'headers' ? 'on' : ''} onClick={() => setResTab('headers')}>Headers <span className="n-small">{res.headers.length}</span></button></div>
                <button className={`btn small ${res.status >= 400 || res.error ? 'ai' : ''}`} onClick={askAi}><i className="codicon codicon-sparkle" /> {res.status >= 400 || res.error ? 'Fix with AI' : 'Ask AI'}</button>
              </div>
              {res.error && <div className="sql-error"><i className="codicon codicon-error" /> {res.error}</div>}
              {!res.error && resTab === 'body' && <MonacoBox value={pr!.text} language={pr!.lang} readOnly />}
              {!res.error && resTab === 'headers' && <div className="res-headers">{res.headers.map(([k, v]) => <div key={k}><b>{k}</b>: {v}</div>)}</div>}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
