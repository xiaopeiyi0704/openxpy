import { memo, useEffect, useMemo, useRef } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { activeProject, openFile, toast } from '../store'

marked.setOptions({ gfm: true, breaks: false })

// path/to/file.ext:12  or  path/to/file.ext:12-20  or  C:\x\y.ts:3  or  path/with/slash.ext
const FILE_RE = /((?:[A-Za-z]:[\\/])?(?:[\w@.\-]+[\\/])*[\w@.\-]+\.[A-Za-z0-9]{1,10})(?::(\d+)(?:[-–](\d+))?)?/g

function resolve(p: string): string {
  const proj = activeProject()
  if (/^([A-Za-z]:[\\/]|\/)/.test(p) || !proj) return p
  const sep = proj.path.includes('\\') ? '\\' : '/'
  return proj.path.replace(/[\\/]+$/, '') + sep + p.replace(/^\.\//, '').replace(/[\\/]/g, sep)
}

function linkify(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = (n as Text).parentElement
    if (!el || el.closest('a, pre')) continue
    nodes.push(n as Text)
  }
  for (const node of nodes) {
    const text = node.data
    FILE_RE.lastIndex = 0
    let m: RegExpExecArray | null
    let last = 0
    const frag = document.createDocumentFragment()
    let changed = false
    while ((m = FILE_RE.exec(text))) {
      const [full, file, line, end] = m
      // only link things that look like real paths: has a line number, or a directory part
      if (!line && !/[\\/]/.test(file)) continue
      if (/^https?:/i.test(text.slice(Math.max(0, m.index - 8), m.index + 8))) continue
      if (/^\d+(\.\d+)+$/.test(file)) continue // version numbers
      frag.append(text.slice(last, m.index))
      const a = document.createElement('a')
      a.className = 'file-link'
      a.textContent = full
      a.dataset.file = file
      if (line) a.dataset.line = line
      if (end) a.dataset.end = end
      a.title = 'Open in editor'
      frag.append(a)
      last = m.index + full.length
      changed = true
    }
    if (!changed) continue
    frag.append(text.slice(last))
    node.replaceWith(frag)
  }
  // copy buttons on code blocks
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.querySelector('.code-copy')) return
    const b = document.createElement('button')
    b.className = 'code-copy'
    b.innerHTML = '<i class="codicon codicon-copy"></i>'
    b.title = 'Copy'
    pre.append(b)
  })
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text || '', { async: false }) as string), [text])
  useEffect(() => { if (ref.current) linkify(ref.current) }, [html])
  return (
    <div
      ref={ref}
      className="md"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const t = e.target as HTMLElement
        const link = t.closest('a.file-link') as HTMLAnchorElement | null
        if (link) {
          e.preventDefault()
          const line = link.dataset.line ? Number(link.dataset.line) : undefined
          const end = link.dataset.end ? Number(link.dataset.end) : undefined
          void openFile(resolve(link.dataset.file!), line, end).catch(() => toast('File not found', 'error'))
          return
        }
        const copy = t.closest('.code-copy')
        if (copy) {
          const code = copy.parentElement?.querySelector('code')?.textContent || ''
          void navigator.clipboard.writeText(code)
          toast('Copied')
        }
      }}
    />
  )
})
