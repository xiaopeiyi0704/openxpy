// Process environment fixes so user tools (claude, git, mvn, node via nvm ...) are found
// even when the app is launched from Finder / the Dock, which don't load the login shell's PATH.
import { execFile, execFileSync } from 'node:child_process'
import path from 'node:path'
import { existsSync } from 'node:fs'
import os from 'node:os'

export function loadLoginShellPath(): void {
  if (process.platform === 'win32') return
  try {
    const sh = process.env.SHELL || '/bin/zsh'
    const out = execFileSync(sh, ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], { timeout: 5000, encoding: 'utf8' })
    const m = out.match(/__PATH__(.*)__PATH__/)
    if (m?.[1]) {
      const merged = new Set([...m[1].split(':'), ...(process.env.PATH || '').split(':')].filter(Boolean))
      process.env.PATH = [...merged].join(':')
    }
  } catch { /* keep the inherited PATH */ }
  // common user-level bins
  const extra = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin']
  process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), ...extra.filter(existsSync)])].join(':')
}

const resolved = new Map<string, { file: string; shell: boolean }>()

/**
 * Resolve a command name to something spawn() can run on this OS.
 * On Windows, npm-installed CLIs are `.cmd` shims that need a shell; native ones are `.exe`.
 */
/** Where popular CLIs land when installed by their official installers (the app's PATH may predate the install). */
export function knownLocation(cmd: string): string | null {
  if (cmd !== 'claude') return null
  const home = os.homedir()
  const cands = process.platform === 'win32'
    ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')]
    : [path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
  return cands.find((c) => existsSync(c)) || null
}

export function resolveCommand(cmd: string): Promise<{ file: string; shell: boolean }> {
  const hit = resolved.get(cmd)
  if (hit) return Promise.resolve(hit)
  const known = knownLocation(cmd)
  if (process.platform !== 'win32' || /[\\/]/.test(cmd) || path.extname(cmd)) {
    // macOS/Linux: a CLI installed after the app started isn't on our PATH yet — use its official location
    const file = process.platform !== 'win32' && known && !/[\\/]/.test(cmd) ? known : cmd
    const r = { file, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd) }
    resolved.set(cmd, r)
    return Promise.resolve(r)
  }
  return new Promise((resolve) => {
    execFile('where', [cmd], { windowsHide: true }, (err, stdout) => {
      const lines = err ? [] : String(stdout).split(/\r?\n/).filter(Boolean)
      const exe = lines.find((l) => /\.(exe|com)$/i.test(l))
      const shim = lines.find((l) => /\.(cmd|bat)$/i.test(l))
      const r = exe ? { file: exe, shell: false } : shim ? { file: shim, shell: true } : known ? { file: known, shell: /\.(cmd|bat)$/i.test(known) } : { file: cmd, shell: false }
      resolved.set(cmd, r)
      resolve(r)
    })
  })
}

/** Check that a command exists (for the setup screen). */
export async function commandExists(cmd: string): Promise<boolean> {
  if (/[\\/]/.test(cmd)) return existsSync(cmd)
  return new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true }, (err) => {
      if (!err) return resolve(true)
      const known = knownLocation(cmd)
      if (known) resolved.delete(cmd) // re-resolve to the known location next time
      resolve(!!known)
    })
  })
}
