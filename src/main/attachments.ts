// Chat attachments: pasted / dropped / picked files are copied into the app's uploads folder, then turned into
// what the model can actually read — image blocks, PDF document blocks, inline text, or Office/Keynote converted to PDF.
import { app, nativeImage } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import type { Attachment, AttachmentKind } from '@shared/types'

const uploadsDir = () => path.join(app.getPath('userData'), 'data', 'uploads')
const IS_WIN = process.platform === 'win32'

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i
const TEXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|log|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|java|kt|kts|go|rs|rb|php|cs|c|h|cpp|hpp|swift|sql|sh|bash|ps1|bat|env|gradle|properties|vue|svelte|graphql|proto|tf|dockerfile|rst|tex)$/i
const OFFICE = /\.(pptx?|docx?|xlsx?|odp|odt|ods|key|pages|numbers|rtf)$/i
const MAX_FILE = 50 * 1024 * 1024

function kindOf(name: string): AttachmentKind {
  if (IMAGE.test(name)) return 'image'
  if (/\.pdf$/i.test(name)) return 'pdf'
  if (TEXT.test(name) || /^(dockerfile|makefile|readme|license)$/i.test(name)) return 'text'
  if (OFFICE.test(name)) return 'office'
  return 'other'
}
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', pdf: 'application/pdf' }
const mimeOf = (name: string) => MIME[name.split('.').pop()!.toLowerCase()] || 'application/octet-stream'
const safe = (name: string) => name.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(-120) || 'file'

async function store(name: string, data: Buffer): Promise<Attachment> {
  if (data.length > MAX_FILE) throw new Error(`${name} is larger than 50 MB`)
  await fs.mkdir(uploadsDir(), { recursive: true })
  const id = crypto.randomUUID()
  const file = path.join(uploadsDir(), `${id.slice(0, 8)}-${safe(name)}`)
  await fs.writeFile(file, data)
  return { id, name, kind: kindOf(name), mediaType: mimeOf(name), size: data.length, path: file }
}

/** Files the user picked or dropped (they have a path on disk). */
export async function fromPaths(paths: string[]): Promise<Attachment[]> {
  const out: Attachment[] = []
  for (const p of paths) {
    const st = await fs.stat(p)
    if (st.isDirectory()) throw new Error(`${path.basename(p)} is a folder — attach files, or add the folder as a project`)
    out.push(await store(path.basename(p), await fs.readFile(p)))
  }
  return out
}
/** Pasted data without a file behind it (screenshots, copied images). */
export async function fromData(name: string, base64: string): Promise<Attachment> {
  return store(name, Buffer.from(base64, 'base64'))
}

/** Small preview for images (data URL), for chips and chat history. */
export function thumbnail(file: string, size = 160): string | null {
  try {
    const img = nativeImage.createFromPath(file)
    if (img.isEmpty()) return null
    const { width, height } = img.getSize()
    const scale = Math.min(1, size / Math.max(width, height))
    return img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }).toDataURL()
  } catch { return null }
}

// ---------------- turning attachments into model input ----------------
export type Block =
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string }; title?: string }

export interface Prepared { blocks: Block[]; text: string }

/** Images must be ≤ 5 MB and a format the API accepts: re-encode big/odd ones as JPEG, max 2000 px. */
function imageBlock(file: string, mediaType: string, data: Buffer): Block | null {
  const ok = /^image\/(png|jpeg|gif|webp)$/.test(mediaType)
  if (ok && data.length <= 4.5 * 1024 * 1024) return { type: 'image', source: { type: 'base64', media_type: mediaType, data: data.toString('base64') } }
  const img = nativeImage.createFromPath(file)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  const scale = Math.min(1, 2000 / Math.max(width, height))
  const jpg = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale) }).toJPEG(85)
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpg.toString('base64') } }
}

let sofficeCache: string | null | undefined
function soffice(): Promise<string | null> {
  if (sofficeCache !== undefined) return Promise.resolve(sofficeCache)
  const known = IS_WIN
    ? ['C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe']
    : ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/homebrew/bin/soffice', '/snap/bin/libreoffice']
  const hit = known.find((p) => existsSync(p))
  if (hit) return Promise.resolve((sofficeCache = hit))
  return new Promise((resolve) => execFile(IS_WIN ? 'where' : 'which', ['soffice'], { windowsHide: true }, (err, out) => resolve((sofficeCache = err ? null : String(out).split(/\r?\n/)[0].trim() || null))))
}

/** Office / Keynote → PDF with LibreOffice (keeps slides, charts and layout). */
async function toPdf(file: string): Promise<Buffer | null> {
  const bin = await soffice()
  if (!bin) return null
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openxpy-pdf-'))
  try {
    await new Promise<void>((resolve, reject) => {
      // a private profile so it works even while the user has LibreOffice open
      const profile = 'file:///' + path.join(outDir, 'profile').replace(/\\/g, '/')
      const p = spawn(bin, [`-env:UserInstallation=${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', outDir, file], { windowsHide: true })
      const t = setTimeout(() => { p.kill(); reject(new Error('timeout')) }, 120_000)
      p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`soffice exited ${code}`)) })
      p.on('error', reject)
    })
    const pdf = readdirSync(outDir).find((f) => f.toLowerCase().endsWith('.pdf'))
    return pdf ? await fs.readFile(path.join(outDir, pdf)) : null
  } catch { return null } finally { await fs.rm(outDir, { recursive: true, force: true }).catch(() => {}) }
}

/** Text from OOXML (pptx/docx/xlsx) without LibreOffice: unzip with the OS tar and read the XML. */
async function ooxmlText(file: string): Promise<string | null> {
  if (!/\.(pptx|docx|xlsx)$/i.test(file)) return null
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openxpy-x-'))
  try {
    const tar = IS_WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    await new Promise<void>((resolve, reject) => { const p = spawn(tar, ['-xf', file, '-C', dir], { windowsHide: true }); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('unzip failed')))); p.on('error', reject) })
    const xmlText = (xml: string, para: RegExp) => xml.replace(para, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\n{3,}/g, '\n\n').trim()
    if (/\.pptx$/i.test(file)) {
      const slidesDir = path.join(dir, 'ppt', 'slides')
      const slides = readdirSync(slidesDir).filter((f) => /^slide\d+\.xml$/.test(f)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
      const parts: string[] = []
      for (const [i, s] of slides.entries()) parts.push(`--- Slide ${i + 1} ---\n` + xmlText(await fs.readFile(path.join(slidesDir, s), 'utf8'), /<\/a:p>/g))
      return parts.join('\n\n')
    }
    if (/\.docx$/i.test(file)) return xmlText(await fs.readFile(path.join(dir, 'word', 'document.xml'), 'utf8'), /<\/w:p>/g)
    const shared = existsSync(path.join(dir, 'xl', 'sharedStrings.xml')) ? await fs.readFile(path.join(dir, 'xl', 'sharedStrings.xml'), 'utf8') : ''
    return 'Cell text (shared strings):\n' + xmlText(shared, /<\/si>/g)
  } catch { return null } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}) }
}

/** Keynote without LibreOffice: a .key is a zip that carries slide preview images. */
async function keynotePreviews(file: string): Promise<Block[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'openxpy-key-'))
  try {
    const tar = IS_WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    await new Promise<void>((resolve, reject) => { const p = spawn(tar, ['-xf', file, '-C', dir], { windowsHide: true }); p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('unzip failed')))); p.on('error', reject) })
    const imgs: string[] = []
    const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/(preview|thumbnail|st-).*\.(jpe?g|png)$/i.test(e.name) || /^Data\/.*\.(jpe?g|png)$/i.test(path.relative(dir, p).replace(/\\/g, '/'))) imgs.push(p) } }
    walk(dir)
    const blocks: Block[] = []
    for (const p of imgs.slice(0, 10)) { const b = imageBlock(p, mimeOf(p), await fs.readFile(p)); if (b) blocks.push(b) }
    return blocks
  } catch { return [] } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}) }
}

/**
 * What to send for these attachments.
 * richModel: the provider accepts image + PDF blocks (Claude CLI, Anthropic API). OpenAI-compatible: images only.
 * agent: the model can read files itself (show it the saved path for anything we can't inline).
 */
export async function prepare(atts: Attachment[], opts: { pdf: boolean; images: boolean; agent: boolean }): Promise<Prepared> {
  const blocks: Block[] = []
  const notes: string[] = []
  for (const a of atts) {
    let data: Buffer
    try { data = await fs.readFile(a.path) } catch { notes.push(`[${a.name}: the file is no longer available]`); continue }
    const where = opts.agent ? ` (saved at ${a.path})` : ''
    if (a.kind === 'image') {
      const b = opts.images ? imageBlock(a.path, a.mediaType, data) : null
      if (b) { blocks.push(b); notes.push(`[Attached image: ${a.name}]`) } else notes.push(`[Attached image ${a.name} — this model can't see images${where}]`)
    } else if (a.kind === 'pdf') {
      if (opts.pdf) { blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data.toString('base64') }, title: a.name }); notes.push(`[Attached PDF: ${a.name}]`) }
      else notes.push(`[Attached PDF ${a.name} — this model can't read PDFs${where}]`)
    } else if (a.kind === 'text') {
      const text = data.toString('utf8')
      notes.push(`<attached_file name="${a.name}">\n${text.length > 200_000 ? text.slice(0, 200_000) + '\n[… truncated]' : text}\n</attached_file>`)
    } else if (a.kind === 'office') {
      const pdf = opts.pdf ? await toPdf(a.path) : null
      if (pdf) { blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') }, title: a.name }); notes.push(`[Attached ${a.name} (converted to PDF so you can see the slides/pages)]`); continue }
      const text = await ooxmlText(a.path)
      if (text) { notes.push(`<attached_file name="${a.name}" note="text only — layout and images not included">\n${text.slice(0, 200_000)}\n</attached_file>`); continue }
      if (/\.key$/i.test(a.name) && opts.images) {
        const previews = await keynotePreviews(a.path)
        if (previews.length) { blocks.push(...previews); notes.push(`[Attached Keynote ${a.name}: ${previews.length} slide preview image(s); install LibreOffice for full slides]`); continue }
      }
      notes.push(`[Attached ${a.name} — couldn't read this format here. Installing LibreOffice lets openxpy convert it${where}]`)
    } else notes.push(`[Attached file ${a.name} (${a.mediaType}, ${Math.round(a.size / 1024)} KB)${where || ' — binary, not shown to the model'}]`)
  }
  return { blocks, text: notes.join('\n\n') }
}
