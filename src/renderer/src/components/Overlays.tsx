import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore, setState, type MenuItem } from '../store'

export function ContextMenu() {
  const menu = useStore((s) => s.menu)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 0, y: 0 })

  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 4), y: Math.min(menu.y, window.innerHeight - r.height - 4) })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.type === 'mousedown' && ref.current?.contains(e.target as Node)) return
      setState({ menu: null })
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', close)
    }
  }, [menu])

  if (!menu) return null
  return (
    <div ref={ref} className="ctx-menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      <MenuItems items={menu.items} />
    </div>
  )
}

function MenuItems({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const hover = (i: number | null) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(i), i === null ? 250 : 80) }
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <>
      {items.map((it, i) =>
        it.separator ? <div key={i} className="ctx-sep" /> : it.children ? (
          <div key={i} className="ctx-sub-wrap" onMouseEnter={() => hover(i)} onMouseLeave={() => hover(null)}>
            <button className={`ctx-item${open === i ? ' open' : ''}`} disabled={it.disabled} onClick={() => setOpen(i)}
              onKeyDown={(e) => { if (e.key === 'ArrowRight') setOpen(i) }}>
              <i className={`codicon codicon-${it.icon || 'blank'}`} />
              <span className="ctx-label">{it.label}</span>
              <i className="codicon codicon-chevron-right ctx-arrow" />
            </button>
            {open === i && <SubMenu items={it.children} onClose={() => setOpen(null)} />}
          </div>
        ) : (
          <button
            key={i}
            className={`ctx-item${it.danger ? ' danger' : ''}`}
            disabled={it.disabled}
            onMouseEnter={() => hover(null)}
            onClick={() => { setState({ menu: null }); it.action?.() }}
          >
            <i className={`codicon codicon-${it.icon || 'blank'}`} />
            <span className="ctx-label">{it.label}</span>
            {it.hint && <span className="ctx-hint">{it.hint}</span>}
          </button>
        )
      )}
    </>
  )
}

/** A submenu next to its parent item; flips to the left / up when it would leave the window. */
function SubMenu({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<React.CSSProperties>({ left: '100%', top: -5, visibility: 'hidden' })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const parent = el.parentElement!.getBoundingClientRect()
    const left = parent.right + r.width > window.innerWidth - 4 ? { right: '100%' } : { left: '100%' }
    const overflowY = parent.top - 5 + r.height - (window.innerHeight - 4)
    setStyle({ ...left, top: overflowY > 0 ? -5 - overflowY : -5, visibility: 'visible' })
  }, [items])
  return (
    <div ref={ref} className="ctx-menu ctx-submenu" style={style} onKeyDown={(e) => { if (e.key === 'ArrowLeft') onClose() }}>
      <MenuItems items={items} />
    </div>
  )
}

export function Toast() {
  const toast = useStore((s) => s.toast)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!toast) return
    setVisible(true)
    const t = setTimeout(() => setVisible(false), toast.kind === 'error' ? 6000 : 2500)
    return () => clearTimeout(t)
  }, [toast])
  if (!toast || !visible) return null
  return (
    <div className={`toast toast-${toast.kind}`} onClick={() => setVisible(false)}>
      <i className={`codicon codicon-${toast.kind === 'error' ? 'error' : 'info'}`} /> {toast.text}
    </div>
  )
}

export function Modal({ title, onClose, children, width = 640, footer }: { title: string; onClose: () => void; children: React.ReactNode; width?: number; footer?: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ width }}>
        <div className="modal-head">
          <span>{title}</span>
          <button className="icon-btn" onClick={onClose} title="Close (Esc)"><i className="codicon codicon-close" /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}
