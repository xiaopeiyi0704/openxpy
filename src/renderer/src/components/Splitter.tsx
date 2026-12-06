import { useRef } from 'react'

/** Drag handle between panes. `onDrag` receives the pointer delta since the drag started. */
export function Splitter({ dir, onDrag, onDone }: { dir: 'v' | 'h'; onDrag: (delta: number, start: boolean) => void; onDone?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      className={`splitter splitter-${dir}`}
      onPointerDown={(e) => {
        e.preventDefault()
        const start = dir === 'v' ? e.clientX : e.clientY
        ref.current?.setPointerCapture(e.pointerId)
        document.body.classList.add(dir === 'v' ? 'resizing-v' : 'resizing-h')
        onDrag(0, true)
        const move = (ev: PointerEvent) => onDrag((dir === 'v' ? ev.clientX : ev.clientY) - start, false)
        const up = () => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          document.body.classList.remove('resizing-v', 'resizing-h')
          onDone?.()
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }}
    />
  )
}
