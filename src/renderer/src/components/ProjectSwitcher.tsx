import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore, setState, getState, openProjects, askWhereToOpen, openProjectHere, openProjectInNewWindow, closeProject, addProjectFromFolder } from '../store'
import { Modal } from './Overlays'

/** Open projects (switch / new window / close) + recently closed ones + open folder / clone. */
export function ProjectSwitcher() {
  const at = useStore((s) => s.projectMenu)
  const projects = useStore((s) => s.projects)
  const current = useStore((s) => s.projectId)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const open = useMemo(() => openProjects({ ...getState(), projects }), [projects])
  const recent = useMemo(() => projects.filter((p) => p.closed).sort((a, b) => b.addedAt - a.addedAt).slice(0, 8), [projects])

  useLayoutEffect(() => {
    if (!at || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPos({ x: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 6)), y: Math.min(at.y, window.innerHeight - r.height - 6) })
  }, [at, projects])

  useEffect(() => {
    if (!at) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return
      setState({ projectMenu: null })
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); window.removeEventListener('blur', close) }
  }, [at])

  if (!at) return null
  return (
    <div ref={ref} className="proj-menu" style={{ left: pos.x, top: pos.y }}>
      <div className="proj-menu-head">Open projects</div>
      {open.map((p) => (
        <div key={p.id} className={`proj-row${p.id === current ? ' current' : ''}`} title={p.path}
          onClick={() => { if (p.id !== current) void openProjectHere(p.id); else setState({ projectMenu: null }) }}>
          <i className={`codicon codicon-${p.id === current ? 'check' : 'repo'}`} />
          <span className="proj-text"><span className="proj-name">{p.name}</span><span className="proj-path">{p.path}</span></span>
          <span className="proj-acts">
            <button title="Open in a new window" onClick={(e) => { e.stopPropagation(); void openProjectInNewWindow(p.id) }}><i className="codicon codicon-empty-window" /></button>
            <button title="Close project (its chats are kept)" onClick={(e) => { e.stopPropagation(); void closeProject(p.id) }}><i className="codicon codicon-close" /></button>
          </span>
        </div>
      ))}
      {open.length === 0 && <div className="proj-empty">No open projects</div>}
      {recent.length > 0 && <>
        <div className="proj-menu-head">Recently closed</div>
        {recent.map((p) => (
          <div key={p.id} className="proj-row closed" title={p.path} onClick={() => askWhereToOpen(p.id)}>
            <i className="codicon codicon-history" />
            <span className="proj-text"><span className="proj-name">{p.name}</span><span className="proj-path">{p.path}</span></span>
          </div>
        ))}
      </>}
      <div className="proj-foot">
        <button className="btn small" onClick={() => { setState({ projectMenu: null }); void addProjectFromFolder() }}><i className="codicon codicon-folder-opened" /> Open folder…</button>
        <button className="btn small" onClick={() => setState({ projectMenu: null, modal: 'addProject' })}><i className="codicon codicon-repo-clone" /> Clone…</button>
      </div>
    </div>
  )
}

/** "Open <project> in this window or a new window?" */
export function OpenWhereDialog() {
  const req = useStore((s) => s.openWhere)
  const currentName = useStore((s) => s.projects.find((p) => p.id === s.projectId)?.name)
  if (!req) return null
  const close = () => setState({ modal: null, openWhere: null })
  return (
    <Modal title={`Open ${req.name}`} onClose={close} width={460}>
      <div className="open-where">
        <button className="big-choice" autoFocus onClick={() => void openProjectHere(req.projectId)}>
          <i className="codicon codicon-window" />
          <div><b>This window</b><small>Replaces {currentName || 'the current project'} here. It stays in the project list — switch back anytime.</small></div>
        </button>
        <button className="big-choice" onClick={() => void openProjectInNewWindow(req.projectId)}>
          <i className="codicon codicon-empty-window" />
          <div><b>New window</b><small>Keep {currentName || 'this project'} open here and work on both side by side.</small></div>
        </button>
      </div>
    </Modal>
  )
}
