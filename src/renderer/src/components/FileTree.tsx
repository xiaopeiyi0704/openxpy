import { useCallback, useEffect, useRef, useState, Fragment } from 'react'
import type { TreeEntry } from '@shared/types'
import { useStore, activeProject, openFile, showMenu, addContext, draft, toast, relPath, setState, closeTab, getState, activePlugins, runPluginCommand, type MenuItem, togglePanel, showProjectMenu, gitMenuItems, openArchitecture } from '../store'
import { PANEL_TOOLS, PanelBadge } from './BottomPanel'
import { fileIcon } from './icons'
import { GitPanel } from './GitPanel'
import { DbPanel } from './DbPanel'
import { ApiPanel } from './ApiPanel'

type Edit = { kind: 'new-file' | 'new-folder' | 'rename'; dir: string; target?: TreeEntry } | null
const sep = (p: string) => (p.includes('\\') ? '\\' : '/')
const join = (dir: string, name: string) => dir.replace(/[\\/]+$/, '') + sep(dir) + name
const parentOf = (p: string) => p.replace(/[\\/][^\\/]+$/, '')

export function RightPanel() {
  const tab = useStore((s) => s.rightTab)
  const git = useStore((s) => s.gitStatus)
  const changes = git?.isRepo ? git.staged.length + git.unstaged.length + git.conflicts.length : 0
  const showBottom = useStore((s) => s.showBottom)
  const archOpen = useStore((s) => s.tabs.some((t) => t.kind === 'arch' && t.path === s.activeTab))
  const bottomTab = useStore((s) => s.bottomTab)
  const views: { id: typeof tab; icon: string; label: string; tip: string; badge?: React.ReactNode }[] = [
    { id: 'files', icon: 'files', label: 'Project', tip: 'Project files' },
    { id: 'search', icon: 'search', label: 'Search', tip: 'Search in all files (Ctrl+Shift+F)' },
    { id: 'git', icon: 'source-control', label: 'Git', tip: 'Changes, commits, branches', badge: changes > 0 && <span className="badge run">{changes}</span> },
    { id: 'db', icon: 'database', label: 'Database', tip: 'Connect to and query databases' },
    { id: 'api', icon: 'plug', label: 'API', tip: 'Test your API endpoints (like Postman)' }
  ]
  return (
    <div className="right-panel">
      <div className="tool-hub">
        {views.map((v) => (<Fragment key={v.id}>
          {v.id === 'git' && (
            <button className={`hub-btn${archOpen ? ' active-doc' : ''}`} title="Architecture graph — how the project fits together (opens in the editor area)" onClick={() => openArchitecture()}>
              <i className="codicon codicon-circuit-board" /> Graph
            </button>
          )}
          <button className={`hub-btn${tab === v.id ? ' active' : ''}`} title={v.id === 'files' && tab === 'files' ? 'Switch, open or close projects' : v.tip}
            onClick={(e) => { if (v.id === 'files' && tab === 'files') showProjectMenu(e.currentTarget); else setState({ rightTab: v.id }) }}>
            <i className={`codicon codicon-${v.icon}`} /> {v.label}{v.badge}
          </button>
        </Fragment>
        ))}
        <span className="hub-sep" />
        {PANEL_TOOLS.map((t) => (
          <button key={t.id} className={`hub-btn panel${showBottom && bottomTab === t.id ? ' active' : ''}`} title={`${t.tip} — opens below`} onClick={() => togglePanel(t.id)}>
            <i className={`codicon codicon-${t.icon}`} /> {t.label}<PanelBadge id={t.id} />
          </button>
        ))}
      </div>
      {tab === 'files' ? <FileTree /> : tab === 'search' ? <SearchPanel /> : tab === 'git' ? <GitPanel /> : tab === 'db' ? <DbPanel /> : <ApiPanel />}
    </div>
  )
}

function FileTree() {
  const project = useStore(activeProject)
  const nonce = useStore((s) => s.treeNonce)
  const activeTab = useStore((s) => s.activeTab)
  const [children, setChildren] = useState<Record<string, TreeEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [edit, setEdit] = useState<Edit>(null)

  const load = useCallback(async (dir: string) => {
    try {
      const list = await window.api.listDir(dir)
      setChildren((c) => ({ ...c, [dir]: list }))
    } catch { setChildren((c) => ({ ...c, [dir]: [] })) }
  }, [])

  useEffect(() => {
    if (!project) return
    setChildren({})
    setExpanded(new Set([project.path]))
    void load(project.path)
  }, [project?.path, nonce, load])

  // reload every expanded dir when the window regains focus (files changed by AI / git / other tools)
  useEffect(() => {
    const f = () => { for (const d of expanded) void load(d) }
    window.addEventListener('focus', f)
    return () => window.removeEventListener('focus', f)
  }, [expanded, load])

  const toggle = (dir: string) => {
    setExpanded((s) => {
      const n = new Set(s)
      if (n.has(dir)) n.delete(dir)
      else { n.add(dir); if (!children[dir]) void load(dir) }
      return n
    })
  }

  const locate = async () => {
    if (!project || !activeTab || !activeTab.startsWith(project.path)) return
    const parts: string[] = []
    let d = parentOf(activeTab)
    while (d.length >= project.path.length) { parts.unshift(d); if (d === project.path) break; d = parentOf(d) }
    for (const p of parts) if (!children[p]) await load(p)
    setExpanded((s) => new Set([...s, ...parts]))
    setSelected(activeTab)
    setTimeout(() => document.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'center' }), 50)
  }

  const commitEdit = async (name: string) => {
    const e = edit
    setEdit(null)
    if (!e || !name.trim()) return
    try {
      if (e.kind === 'rename' && e.target) {
        const to = join(parentOf(e.target.path), name.trim())
        if (to !== e.target.path) {
          await window.api.renameEntry(e.target.path, to)
          if (getState().tabs.some((t) => t.path === e.target!.path)) closeTab(e.target.path)
        }
        await load(parentOf(e.target.path))
      } else {
        const p = join(e.dir, name.trim())
        await window.api.createEntry(p, e.kind === 'new-folder')
        await load(e.dir)
        setExpanded((s) => new Set([...s, e.dir]))
        if (e.kind === 'new-file') void openFile(p)
      }
    } catch (err) { toast((err as Error).message, 'error') }
  }

  const entryMenu = (ev: React.MouseEvent, entry: TreeEntry) => {
    setSelected(entry.path)
    const dir = entry.dir ? entry.path : parentOf(entry.path)
    const rel = relPath(entry.path)
    const items: MenuItem[] = [
      ...(!entry.dir ? [{ label: 'Open', icon: 'go-to-file', action: () => openFile(entry.path) }] : []),
      { label: 'AI', icon: 'sparkle', children: [
        { label: 'Explain this', icon: 'book', action: () => { addContext({ kind: 'file', label: rel, path: entry.path }); draft(`Explain what \`${rel}\` does and how it fits into the project.`) } },
        ...(!entry.dir ? [
          { label: 'Find callers & usages', icon: 'references', action: () => draft(`Find who calls / uses the code in \`${rel}\`. List each caller as file:line and open the most important one.`) },
          { label: 'Review this file (@qa)', icon: 'beaker', action: () => draft(`@qa review \`${rel}\` for bugs, edge cases and missing tests.`) }
        ] : [])
      ] },
      ...(!entry.dir ? [{ label: 'Git', icon: 'source-control', children: gitMenuItems(entry.path) }] : []),
      ...(() => {
        const cmds = activePlugins().flatMap((p) => (p.manifest.contributes?.commands || []).filter((c) => c.context?.includes('file')).map((c) => ({ label: c.title, icon: 'extensions', hint: p.manifest.name, action: () => void runPluginCommand(p.id, c.id, { file: entry.path, fileDir: dir, fileName: entry.name }) })))
        return cmds.length ? [{ label: 'Plugins', icon: 'extensions', children: cmds }] : []
      })(),
      { label: 'Add to chat', icon: 'add', action: () => addContext({ kind: 'file', label: rel, path: entry.path }) },
      { separator: true, label: '' },
      { label: 'New File…', icon: 'new-file', action: () => { setExpanded((s) => new Set([...s, dir])); setEdit({ kind: 'new-file', dir }) } },
      { label: 'New Folder…', icon: 'new-folder', action: () => { setExpanded((s) => new Set([...s, dir])); setEdit({ kind: 'new-folder', dir }) } },
      { label: 'Rename…', icon: 'edit', hint: 'F2', action: () => setEdit({ kind: 'rename', dir: parentOf(entry.path), target: entry }) },
      { separator: true, label: '' },
      { label: 'Copy Path', icon: 'copy', action: () => navigator.clipboard.writeText(entry.path) },
      { label: 'Copy Relative Path', icon: 'copy', action: () => navigator.clipboard.writeText(rel) },
      { label: getState().platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in Explorer', icon: 'folder-opened', action: () => window.api.reveal(entry.path) },
      { label: 'Open in Terminal', icon: 'terminal', action: () => window.dispatchEvent(new CustomEvent('openxpy:terminal', { detail: dir })) },
      { separator: true, label: '' },
      {
        label: 'Delete (to Trash)', icon: 'trash', danger: true, action: async () => {
          if (!confirm(`Move "${entry.name}" to the trash?`)) return
          try {
            if (getState().tabs.some((t) => t.path === entry.path)) closeTab(entry.path)
            await window.api.trashEntry(entry.path)
            await load(parentOf(entry.path))
          } catch (err) { toast((err as Error).message, 'error') }
        }
      }
    ]
    showMenu(ev, items)
  }

  if (!project) return <div className="empty-hint">No project</div>

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const list = children[dir]
    if (!list) return <div className="tree-loading" style={{ paddingLeft: 12 + depth * 14 }}>…</div>
    return (
      <>
        {edit && edit.kind !== 'rename' && edit.dir === dir && (
          <InlineInput depth={depth} icon={edit.kind === 'new-folder' ? 'folder' : 'file'} initial="" onDone={commitEdit} />
        )}
        {list.map((e) => (
          <div key={e.path}>
            {edit?.kind === 'rename' && edit.target?.path === e.path ? (
              <InlineInput depth={depth} icon={e.dir ? 'folder' : 'file'} initial={e.name} onDone={commitEdit} />
            ) : (
              <div
                className={`tree-row${selected === e.path ? ' selected' : ''}${activeTab === e.path ? ' active' : ''}`}
                style={{ paddingLeft: 6 + depth * 14 }}
                onClick={() => { setSelected(e.path); if (e.dir) toggle(e.path); else void openFile(e.path) }}
                onContextMenu={(ev) => entryMenu(ev, e)}
                onKeyDown={(ev) => { if (ev.key === 'F2') setEdit({ kind: 'rename', dir: parentOf(e.path), target: e }) }}
                tabIndex={0}
                title={relPath(e.path)}
                draggable={!e.dir}
                onDragStart={(ev) => ev.dataTransfer.setData('text/openxpy-path', e.path)}
              >
                <i className={`codicon codicon-${e.dir ? (expanded.has(e.path) ? 'chevron-down' : 'chevron-right') : 'blank'} tree-chevron`} />
                {e.dir ? <i className={`codicon codicon-${expanded.has(e.path) ? 'folder-opened' : 'folder'} tree-icon folder`} /> : fileIcon(e.name)}
                <span className="tree-name">{e.name}</span>
              </div>
            )}
            {e.dir && expanded.has(e.path) && renderDir(e.path, depth + 1)}
          </div>
        ))}
      </>
    )
  }

  return (
    <div className="tree">
      <div className="tree-head">
        <button className="tree-root" title={`${project.path}\nSwitch, open or close projects`} onClick={(e) => showProjectMenu(e.currentTarget)}>{project.name} <i className="codicon codicon-chevron-down" /></button>
        <span className="spacer" />
        <button className="icon-btn" title="New File" onClick={() => setEdit({ kind: 'new-file', dir: project.path })}><i className="codicon codicon-new-file" /></button>
        <button className="icon-btn" title="New Folder" onClick={() => setEdit({ kind: 'new-folder', dir: project.path })}><i className="codicon codicon-new-folder" /></button>
        <button className="icon-btn" title="Locate Active File" onClick={locate}><i className="codicon codicon-target" /></button>
        <button className="icon-btn" title="Refresh" onClick={() => { for (const d of expanded) void load(d) }}><i className="codicon codicon-refresh" /></button>
        <button className="icon-btn" title="Collapse All" onClick={() => setExpanded(new Set([project.path]))}><i className="codicon codicon-collapse-all" /></button>
      </div>
      <div className="tree-body" onContextMenu={(ev) => {
        if (ev.target !== ev.currentTarget) return
        showMenu(ev, [
          { label: 'New File…', icon: 'new-file', action: () => setEdit({ kind: 'new-file', dir: project.path }) },
          { label: 'New Folder…', icon: 'new-folder', action: () => setEdit({ kind: 'new-folder', dir: project.path }) },
          { label: 'Refresh', icon: 'refresh', action: () => { for (const d of expanded) void load(d) } }
        ])
      }}>
        {renderDir(project.path, 0)}
      </div>
    </div>
  )
}

function InlineInput({ depth, icon, initial, onDone }: { depth: number; icon: string; initial: string; onDone: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current!
    el.focus()
    const dot = initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  const finish = (v: string) => { if (!done.current) { done.current = true; onDone(v) } }
  return (
    <div className="tree-row editing" style={{ paddingLeft: 6 + depth * 14 }}>
      <i className="codicon codicon-blank tree-chevron" />
      <i className={`codicon codicon-${icon} tree-icon`} />
      <input
        ref={ref}
        defaultValue={initial}
        onKeyDown={(e) => { if (e.key === 'Enter') finish(e.currentTarget.value); if (e.key === 'Escape') finish('') }}
        onBlur={(e) => finish(e.currentTarget.value === initial ? '' : e.currentTarget.value)}
      />
    </div>
  )
}

function SearchPanel() {
  const project = useStore(activeProject)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<{ file: string; line: number; text: string }[]>([])
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { ref.current?.focus() }, [])

  const run = async () => {
    if (!project || !q.trim()) return
    setBusy(true)
    try { setResults(await window.api.search(project.path, q.trim())) } finally { setBusy(false) }
  }
  const groups = results.reduce<Record<string, typeof results>>((acc, r) => { (acc[r.file] ||= []).push(r); return acc }, {})

  return (
    <div className="search">
      <div className="search-box">
        <input ref={ref} placeholder="Search in project (Enter)" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void run() }} />
        <button className="icon-btn" title="Ask AI to find this" onClick={() => q.trim() && draft(`Find where "${q.trim()}" is implemented or handled in this project. Open the most relevant place.`)}><i className="codicon codicon-sparkle" /></button>
      </div>
      {busy && <div className="empty-hint">Searching…</div>}
      {!busy && q && !results.length && <div className="empty-hint">No results. Try the <i className="codicon codicon-sparkle" /> AI search for concepts.</div>}
      <div className="search-results">
        {Object.entries(groups).map(([file, rs]) => (
          <div key={file} className="search-group">
            <div className="search-file" title={file}>{fileIcon(file)} {relPath(file)} <span className="count">{rs.length}</span></div>
            {rs.map((r) => (
              <div key={r.line} className="search-hit" onClick={() => openFile(r.file, r.line)}>
                <span className="ln">{r.line}</span> <Highlight text={r.text} q={q} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function Highlight({ text, q }: { text: string; q: string }) {
  const i = text.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0 || !q) return <>{text}</>
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>
}
