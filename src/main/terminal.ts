// Integrated terminals (real PTYs) for the bottom panel.
import os from 'node:os'
import { existsSync } from 'node:fs'
import type { WebContents } from 'electron'
import * as pty from '@lydell/node-pty'

const terms = new Map<number, pty.IPty>()
let nextId = 1

function defaultShell(): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    // Prefer PowerShell 7, then Windows PowerShell.
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    return { file: existsSync(pwsh) ? pwsh : 'powershell.exe', args: ['-NoLogo'] }
  }
  return { file: process.env.SHELL || '/bin/zsh', args: ['-l'] }
}

export function createTerminal(wc: WebContents, cwd: string, cols: number, rows: number): number {
  const id = nextId++
  const sh = defaultShell()
  const term = pty.spawn(sh.file, sh.args, {
    name: 'xterm-256color',
    cols: Math.max(cols, 10),
    rows: Math.max(rows, 4),
    cwd: existsSync(cwd) ? cwd : os.homedir(),
    env: { ...process.env, TERM_PROGRAM: 'openxpy' } as Record<string, string>
  })
  terms.set(id, term)
  term.onData((data) => { if (!wc.isDestroyed()) wc.send('term:data', id, data) })
  term.onExit(({ exitCode }) => {
    terms.delete(id)
    if (!wc.isDestroyed()) wc.send('term:exit', id, exitCode)
  })
  return id
}

export const writeTerminal = (id: number, data: string) => terms.get(id)?.write(data)
export const resizeTerminal = (id: number, cols: number, rows: number) => {
  try { terms.get(id)?.resize(Math.max(cols, 10), Math.max(rows, 4)) } catch { /* exited */ }
}
export function killTerminal(id: number): void {
  try { terms.get(id)?.kill() } catch { /* already gone */ }
  terms.delete(id)
}
export function killAllTerminals(): void { for (const id of [...terms.keys()]) killTerminal(id) }
