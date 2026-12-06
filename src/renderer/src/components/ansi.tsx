// ANSI color → styled spans, plus clickable file locations (stack traces, compiler errors, file:line).
import type { ReactNode } from 'react'

const COLORS = ['#3b3f45', '#f14c4c', '#23d18b', '#e5c07b', '#3b8eea', '#d670d6', '#29b8db', '#d4d4d4']
const BRIGHT = ['#666a72', '#ff6b6b', '#3fe0a0', '#f5e08a', '#5aa8ff', '#e590e5', '#5fd7ef', '#ffffff']

interface Seg { text: string; style: React.CSSProperties }

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[([0-9;]*)m/g
// eslint-disable-next-line no-control-regex
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')

export function ansiSegments(line: string): Seg[] {
  const out: Seg[] = []
  let style: React.CSSProperties = {}
  let last = 0
  let m: RegExpExecArray | null
  ANSI_RE.lastIndex = 0
  while ((m = ANSI_RE.exec(line))) {
    if (m.index > last) out.push({ text: line.slice(last, m.index), style })
    last = m.index + m[0].length
    const codes = (m[1] || '0').split(';').map(Number)
    style = { ...style }
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) style = {}
      else if (c === 1) style.fontWeight = 600
      else if (c === 2) style.opacity = 0.6
      else if (c === 3) style.fontStyle = 'italic'
      else if (c === 4) style.textDecoration = 'underline'
      else if (c === 22) { delete style.fontWeight; delete style.opacity }
      else if (c >= 30 && c <= 37) style.color = COLORS[c - 30]
      else if (c >= 90 && c <= 97) style.color = BRIGHT[c - 90]
      else if (c === 39) delete style.color
      else if (c >= 40 && c <= 47) style.background = COLORS[c - 40]
      else if (c === 49) delete style.background
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) { const n = codes[i + 2]; const col = n < 8 ? COLORS[n] : n < 16 ? BRIGHT[n - 8] : undefined; if (col) style[c === 38 ? 'color' : 'background'] = col; i += 2 }
      else if ((c === 38 || c === 48) && codes[i + 1] === 2) { style[c === 38 ? 'color' : 'background'] = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`; i += 4 }
    }
  }
  if (last < line.length) out.push({ text: line.slice(last), style })
  // eslint-disable-next-line no-control-regex
  return out.map((s) => ({ ...s, text: s.text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '') }))
}

export type Level = 'error' | 'warn' | 'info' | 'debug'
const ERR = /\b(ERROR|FATAL|SEVERE|CRITICAL|Traceback|FAILED|FAILURE|BUILD FAILURE|panic)\b|\b\w*(Exception|Error)\b(?=[:\s]|$)|^npm ERR!|✖|✗/
const WARN = /\b(WARN|WARNING|DEPRECATED|Deprecation\w*)\b|⚠/i
const DEBUG = /\b(DEBUG|TRACE|FINE|FINER|FINEST|VERBOSE)\b/
const CONTINUATION = /^\s+(at |\.\.\. \d+ more|File "|Caused by|\^)|^Caused by:|^\s{4,}\S/

/** Levels for a list of lines; stack-trace continuation lines inherit the level of the line they belong to. */
export function levels(lines: string[]): Level[] {
  const out: Level[] = []
  let prev: Level = 'info'
  for (const raw of lines) {
    const l = stripAnsi(raw)
    let lv: Level
    if (CONTINUATION.test(l) && prev === 'error') lv = 'error'
    else if (/\bINFO\b/.test(l) && !/Exception|Error:/.test(l)) lv = 'info'
    else if (ERR.test(l)) lv = 'error'
    else if (WARN.test(l)) lv = 'warn'
    else if (DEBUG.test(l)) lv = 'debug'
    else lv = 'info'
    out.push(lv)
    prev = lv
  }
  return out
}

export interface FileRef { file: string; line: number; javaClass?: string }

// File "x.py", line 12 | at com.foo.Bar.baz(Bar.java:42) | (src/app.ts:10:5) | src/app.ts:10 | C:\x\y.ts(10,5)
const LINK_RE = /File "([^"]+)", line (\d+)|at ((?:[\w$]+\.)+)[\w$<>]+\(([\w$]+\.(?:java|kt|scala|groovy)):(\d+)\)|((?:[A-Za-z]:[\\/]|\.{0,2}\/)?(?:[\w@.\-]+[\\/])*[\w@.\-]+\.[A-Za-z]{1,6})(?::(\d+)(?::\d+)?|\((\d+),\d+\))/g

export function linkify(segs: Seg[], onOpen: (ref: FileRef) => void): ReactNode[] {
  const nodes: ReactNode[] = []
  segs.forEach((s, si) => {
    let last = 0
    let m: RegExpExecArray | null
    LINK_RE.lastIndex = 0
    const parts: ReactNode[] = []
    while ((m = LINK_RE.exec(s.text))) {
      let ref: FileRef | null = null
      if (m[1]) ref = { file: m[1], line: Number(m[2]) }
      else if (m[4]) ref = { file: m[4], line: Number(m[5]), javaClass: m[3].replace(/\.$/, '') }
      else if (m[6] && !/^\d+(\.\d+)+$/.test(m[6]) && !/^https?:/.test(s.text.slice(Math.max(0, m.index - 7), m.index + 1))) ref = { file: m[6], line: Number(m[7] || m[8]) }
      if (!ref) continue
      parts.push(s.text.slice(last, m.index))
      const r = ref
      parts.push(<a key={`${si}-${m.index}`} className="log-link" onClick={(e) => { e.stopPropagation(); onOpen(r) }}>{m[0]}</a>)
      last = m.index + m[0].length
    }
    parts.push(s.text.slice(last))
    nodes.push(<span key={si} style={s.style}>{parts}</span>)
  })
  return nodes
}
