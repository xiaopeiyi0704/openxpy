// File system operations for the explorer and editor.
import fs from 'node:fs/promises'
import path from 'node:path'
import { shell } from 'electron'
import type { TreeEntry } from '@shared/types'
import { IGNORED_DIRS } from './detect'

const MAX_EDITOR_BYTES = 20 * 1024 * 1024

export async function listDir(dir: string): Promise<TreeEntry[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  return entries
    .filter((e) => e.name !== '.git' && e.name !== '.DS_Store')
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), dir: e.isDirectory() }))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) : a.dir ? -1 : 1))
}

export async function readFile(file: string): Promise<{ text: string; binary: boolean; tooLarge: boolean }> {
  const st = await fs.stat(file)
  if (st.size > MAX_EDITOR_BYTES) return { text: '', binary: false, tooLarge: true }
  const buf = await fs.readFile(file)
  const binary = buf.subarray(0, 8000).includes(0)
  return { text: binary ? '' : buf.toString('utf8'), binary, tooLarge: false }
}

export async function writeFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text, 'utf8')
}

export async function createEntry(file: string, dir: boolean): Promise<void> {
  if (dir) await fs.mkdir(file, { recursive: true })
  else {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, '', { flag: 'wx' })
  }
}

export async function renameEntry(from: string, to: string): Promise<void> {
  await fs.rename(from, to)
}

/** Deletes go to the OS trash/recycle bin, never a hard delete. */
export async function trashEntry(file: string): Promise<void> {
  await shell.trashItem(file)
}

/** Every file in a project (minus build/vendor dirs), relative paths, for quick-open. */
export async function listAllFiles(root: string, limit = 50_000): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    if (out.length >= limit) return
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (out.length >= limit) return
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!IGNORED_DIRS.has(e.name)) await walk(p) }
      else out.push(path.relative(root, p).split(path.sep).join('/'))
    }
  }
  await walk(root)
  return out
}

/** Plain-text search across a project (case-insensitive substring), capped. */
export async function searchText(root: string, query: string, limit = 500): Promise<{ file: string; line: number; text: string }[]> {
  const q = query.toLowerCase()
  if (!q) return []
  const results: { file: string; line: number; text: string }[] = []
  for (const rel of await listAllFiles(root, 20_000)) {
    if (results.length >= limit) break
    const abs = path.join(root, rel)
    let buf: Buffer
    try {
      const st = await fs.stat(abs)
      if (st.size > 2 * 1024 * 1024) continue
      buf = await fs.readFile(abs)
    } catch { continue }
    if (buf.subarray(0, 8000).includes(0)) continue
    const lines = buf.toString('utf8').split('\n')
    for (let i = 0; i < lines.length && results.length < limit; i++) {
      if (lines[i].toLowerCase().includes(q)) results.push({ file: abs, line: i + 1, text: lines[i].trim().slice(0, 300) })
    }
  }
  return results
}
