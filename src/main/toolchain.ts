// On-demand toolchains for language support: Eclipse JDT LS (Java), JetBrains kotlin-lsp (Kotlin) and,
// when the machine has no Java 21+, a private Temurin JRE. Everything lives under userData/tools — nothing global is touched.
import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { createWriteStream, existsSync, readdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const IS_WIN = process.platform === 'win32'
export const toolsDir = () => path.join(app.getPath('userData'), 'tools')

type Progress = (pct: number, message: string) => void

async function download(url: string, dest: string, label: string, onProgress: Progress): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${label}`)
  const total = Number(res.headers.get('content-length')) || 0
  let got = 0
  let lastPct = -1
  await fs.mkdir(path.dirname(dest), { recursive: true })
  // Count bytes inside the pipeline (a separate 'data' listener would start the flow early and drop chunks).
  async function* counted(source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      got += chunk.length
      const pct = total ? Math.floor((got / total) * 100) : 0
      if (pct !== lastPct) { lastPct = pct; onProgress(pct, `Downloading ${label}… ${total ? `${pct}%` : `${(got / 1e6).toFixed(0)} MB`}`) }
      yield chunk
    }
  }
  await pipeline(Readable.fromWeb(res.body as never), counted, createWriteStream(dest))
  if (total && got !== total) throw new Error(`Download of ${label} was incomplete (${got} of ${total} bytes)`)
}

/** Extract .zip/.tar.gz with the OS tar (bsdtar on Windows 10+ and macOS handles zip too). */
function extract(archive: string, dest: string): Promise<void> {
  const tar = IS_WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  return new Promise((resolve, reject) => {
    const p = spawn(tar, ['-xf', archive, '-C', dest], { windowsHide: true })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Extract failed: ${err.slice(0, 500)}`))))
    p.on('error', reject)
  })
}

async function installArchive(url: string, name: string, label: string, onProgress: Progress): Promise<string> {
  const dir = path.join(toolsDir(), name)
  const tmp = path.join(toolsDir(), `${name}.download${url.endsWith('.zip') || url.includes('.zip') ? '.zip' : url.includes('.sit') ? '.zip' : '.tar.gz'}`)
  await fs.rm(dir, { recursive: true, force: true })
  await fs.mkdir(dir, { recursive: true })
  await download(url, tmp, label, onProgress)
  onProgress(100, `Unpacking ${label}…`)
  await extract(tmp, dir)
  await fs.rm(tmp, { force: true })
  await fs.writeFile(path.join(dir, '.installed'), url)
  return dir
}

// ---------------- Java runtime ----------------
/** Java version the current JDT LS needs (it moved from 21 to 25 in late 2026). */
export const JDTLS_JAVA = 25
function javaMajor(javaBin: string): Promise<number> {
  return new Promise((resolve) => {
    execFile(javaBin, ['-version'], { windowsHide: true, timeout: 10000 }, (err, _out, stderr) => {
      if (err) return resolve(0)
      const m = String(stderr).match(/version "(\d+)(?:\.(\d+))?/)
      if (!m) return resolve(0)
      resolve(m[1] === '1' ? Number(m[2]) : Number(m[1]))
    })
  })
}

const javaExe = (home: string) => path.join(home, 'bin', IS_WIN ? 'java.exe' : 'java')

function findBundledJre(): string | null {
  // a full JDK: the debugger (java-debug inside JDT LS) needs the jdk.jdi module, which a JRE doesn't have
  const dir = path.join(toolsDir(), `jdk${JDTLS_JAVA}`)
  if (!existsSync(path.join(dir, '.installed'))) return null
  // archive contains one top-level folder (jdk-25.x); on macOS the home is Contents/Home
  for (const sub of readdirSync(dir)) {
    for (const home of [path.join(dir, sub), path.join(dir, sub, 'Contents', 'Home')]) if (existsSync(javaExe(home))) return javaExe(home)
  }
  return null
}

function hasJdi(javaBin: string): Promise<boolean> {
  return new Promise((resolve) => execFile(javaBin, ['--list-modules'], { windowsHide: true, timeout: 10000 }, (err, out) => resolve(!err && /^jdk.jdi@/m.test(String(out)))))
}

/** A JDK java binary (version >= min, with jdk.jdi for debugging), or null. Checks JAVA_HOME, PATH, then our private JDK. */
export async function findJava(min = JDTLS_JAVA): Promise<string | null> {
  const candidates = [process.env.JAVA_HOME && javaExe(process.env.JAVA_HOME), 'java', findBundledJre()].filter(Boolean) as string[]
  for (const c of candidates) if ((await javaMajor(c)) >= min && (await hasJdi(c))) return c
  return null
}

export async function installJre(onProgress: Progress): Promise<string> {
  const os = IS_WIN ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
  await installArchive(`https://api.adoptium.net/v3/binary/latest/${JDTLS_JAVA}/ga/${os}/${arch}/jdk/hotspot/normal/eclipse`, `jdk${JDTLS_JAVA}`, `Java ${JDTLS_JAVA} (Temurin JDK)`, onProgress)
  await fs.rm(path.join(toolsDir(), `jre${JDTLS_JAVA}`), { recursive: true, force: true }) // older openxpy installed a JRE
  const java = findBundledJre()
  if (!java) throw new Error('Java runtime download did not contain a java binary')
  return java
}

// ---------------- JDT LS (Java) ----------------
export function jdtlsDir(): string | null {
  const dir = path.join(toolsDir(), 'jdtls')
  return existsSync(path.join(dir, '.installed')) ? dir : null
}
export const installJdtls = (onProgress: Progress) =>
  installArchive('https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz', 'jdtls', 'Java language server', onProgress)

export function jdtlsCommand(java: string, dir: string, dataDir: string): { cmd: string; args: string[] } {
  const plugins = path.join(dir, 'plugins')
  const launcher = readdirSync(plugins).find((f) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(f))
  if (!launcher) throw new Error('JDT LS launcher jar not found')
  const cfg = IS_WIN ? 'config_win' : process.platform === 'darwin' ? (process.arch === 'arm64' ? 'config_mac_arm' : 'config_mac') : 'config_linux'
  const config = existsSync(path.join(dir, cfg)) ? cfg : cfg.replace('_arm', '')
  return {
    cmd: java,
    args: [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1', '-Dosgi.bundles.defaultStartLevel=4', '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dlog.level=WARNING', '-Xms256m', '-Xmx2G', '--add-modules=ALL-SYSTEM',
      // keep .project/.classpath/.settings out of the user's repo (the init option alone is not enough)
      '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
      '--add-opens', 'java.base/java.util=ALL-UNNAMED', '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
      '-jar', path.join(plugins, launcher), '-configuration', path.join(dir, config), '-data', dataDir
    ]
  }
}

// ---------------- kotlin-lsp ----------------
export function kotlinDir(): string | null {
  const dir = path.join(toolsDir(), 'kotlin-lsp')
  return existsSync(path.join(dir, '.installed')) ? dir : null
}

export async function installKotlin(onProgress: Progress): Promise<string> {
  onProgress(0, 'Looking up the latest Kotlin language server…')
  const rel = await (await fetch('https://api.github.com/repos/Kotlin/kotlin-lsp/releases/latest', { headers: { 'user-agent': 'openxpy' } })).json() as { body?: string }
  const body = rel.body || ''
  const standalone = body.slice(body.indexOf('Standalone'))
  const want = IS_WIN ? (process.arch === 'arm64' ? /aarch64\.win\.zip/ : /\d\.win\.zip/)
    : process.platform === 'darwin' ? (process.arch === 'arm64' ? /aarch64\.sit/ : /\d\.sit/)
    : process.arch === 'arm64' ? /aarch64\.tar\.gz/ : /\d\.tar\.gz/
  const url = [...standalone.matchAll(/\((https:\/\/download\.jetbrains\.com\/[^)\s]+)\)/g)].map((m) => m[1]).find((u) => want.test(u) && !u.endsWith('.sha256'))
  if (!url) throw new Error('Could not find a Kotlin language server download for this platform')
  return installArchive(url, 'kotlin-lsp', 'Kotlin language server', onProgress)
}

/** The launcher script inside the kotlin-lsp archive (layout differs per OS/version, so search for it). */
export function kotlinCommand(dir: string): { cmd: string; args: string[]; shell: boolean } {
  const names = IS_WIN ? ['kotlin-lsp.cmd', 'kotlin-lsp.bat', 'intellij-server.cmd'] : ['kotlin-lsp.sh', 'kotlin-lsp', 'intellij-server.sh']
  const stack = [dir]
  for (let i = 0; i < 2000 && stack.length; i++) {
    const d = stack.shift()!
    let entries: import('node:fs').Dirent[] = []
    try { entries = readdirSync(d, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isFile() && names.includes(e.name)) return { cmd: p, args: ['--stdio'], shell: IS_WIN }
      if (e.isDirectory() && !['lib', 'plugins', 'jbr', 'modules'].includes(e.name)) stack.push(p)
    }
  }
  throw new Error('Kotlin language server launcher not found in ' + dir)
}

// ---------------- build tools (Gradle, Maven, JDK) on demand ----------------
export type BuildTool = 'gradle' | 'maven' | 'jdk'
export const TOOL_LABEL: Record<BuildTool, string> = { gradle: 'Gradle', maven: 'Maven', jdk: 'Java JDK 21' }
export const TOOL_SIZE: Record<BuildTool, string> = { gradle: '~140 MB', maven: '~10 MB', jdk: '~190 MB' }

/** Home folder of an installed tool (the single top-level folder of its archive), or null. */
export function toolHome(tool: BuildTool): string | null {
  const dir = path.join(toolsDir(), tool)
  if (!existsSync(path.join(dir, '.installed'))) return null
  for (const sub of readdirSync(dir)) {
    const home = path.join(dir, sub)
    if (tool === 'jdk' && existsSync(path.join(home, 'Contents', 'Home', 'bin'))) return path.join(home, 'Contents', 'Home')
    if (existsSync(path.join(home, 'bin'))) return home
  }
  return null
}

export async function installBuildTool(tool: BuildTool, onProgress: Progress): Promise<string> {
  let url: string
  if (tool === 'gradle') {
    onProgress(0, 'Looking up the latest Gradle…')
    const cur = await (await fetch('https://services.gradle.org/versions/current')).json() as { downloadUrl: string }
    url = cur.downloadUrl
  } else if (tool === 'maven') {
    onProgress(0, 'Looking up the latest Maven…')
    let version = '3.9.11'
    try {
      const html = await (await fetch('https://dlcdn.apache.org/maven/maven-3/')).text()
      const versions = [...html.matchAll(/href="(3\.\d+\.\d+)\//g)].map((m) => m[1])
      versions.sort((a, b) => a.split('.').map(Number).reduce((r, n, i) => r || n - Number(b.split('.')[i]), 0))
      if (versions.length) version = versions[versions.length - 1]
    } catch { /* fall back to a known version */ }
    url = `https://dlcdn.apache.org/maven/maven-3/${version}/binaries/apache-maven-${version}-bin.zip`
  } else {
    const os = IS_WIN ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
    url = `https://api.adoptium.net/v3/binary/latest/21/ga/${os}/${arch}/jdk/hotspot/normal/eclipse`
  }
  await installArchive(url, tool, TOOL_LABEL[tool], onProgress)
  const home = toolHome(tool)
  if (!home) throw new Error(`${TOOL_LABEL[tool]} download did not contain the expected files`)
  if (!IS_WIN) for (const b of ['gradle', 'mvn', 'java', 'javac']) await fs.chmod(path.join(home, 'bin', b), 0o755).catch(() => {})
  return home
}

/** PATH entries + JAVA_HOME for runs, from tools installed by openxpy. */
export function toolEnv(): { path: string[]; javaHome?: string } {
  const bins: string[] = []
  for (const t of ['gradle', 'maven', 'jdk'] as BuildTool[]) { const h = toolHome(t); if (h) bins.push(path.join(h, 'bin')) }
  const jdk = toolHome('jdk')
  return { path: bins, javaHome: jdk || undefined }
}

// ---------------- debug adapters (on demand) ----------------
export type DebugTool = 'debugpy' | 'js-debug' | 'java-debug'
export const DEBUG_TOOL_LABEL: Record<DebugTool, string> = { debugpy: 'Python debugger', 'js-debug': 'Node.js debugger', 'java-debug': 'Java debugger' }

export function debugToolPath(tool: DebugTool): string | null {
  const dir = path.join(toolsDir(), tool)
  if (!existsSync(path.join(dir, '.installed'))) return null
  if (tool === 'debugpy') return dir // folder to put on PYTHONPATH
  if (tool === 'js-debug') {
    for (const p of [path.join(dir, 'js-debug', 'src', 'dapDebugServer.js'), path.join(dir, 'src', 'dapDebugServer.js')]) if (existsSync(p)) return p
    return null
  }
  const jar = readdirSync(dir).find((f) => f.endsWith('.jar'))
  return jar ? path.join(dir, jar) : null
}

export async function installDebugTool(tool: DebugTool, onProgress: Progress): Promise<string> {
  if (tool === 'debugpy') {
    onProgress(0, 'Looking up the Python debugger…')
    const meta = await (await fetch('https://pypi.org/pypi/debugpy/json')).json() as { urls: { filename: string; url: string }[] }
    const wheel = meta.urls.find((u) => u.filename.endsWith('py2.py3-none-any.whl'))
    if (!wheel) throw new Error('No universal debugpy wheel found on PyPI')
    // a wheel is a zip: extracting it gives an importable "debugpy" package
    const tmpUrl = wheel.url
    const dir = path.join(toolsDir(), 'debugpy')
    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { recursive: true })
    const zip = path.join(toolsDir(), 'debugpy.download.zip')
    await download(tmpUrl, zip, DEBUG_TOOL_LABEL[tool], onProgress)
    await extract(zip, dir)
    await fs.rm(zip, { force: true })
    await fs.writeFile(path.join(dir, '.installed'), tmpUrl)
  } else if (tool === 'js-debug') {
    onProgress(0, 'Looking up the Node.js debugger…')
    const rel = await (await fetch('https://api.github.com/repos/microsoft/vscode-js-debug/releases/latest', { headers: { 'user-agent': 'openxpy' } })).json() as { assets: { name: string; browser_download_url: string }[] }
    const asset = rel.assets?.find((a) => /^js-debug-dap-v.*\.tar\.gz$/.test(a.name))
    if (!asset) throw new Error('Could not find the js-debug DAP server download')
    await installArchive(asset.browser_download_url, 'js-debug', DEBUG_TOOL_LABEL[tool], onProgress)
  } else {
    onProgress(0, 'Looking up the Java debugger…')
    let version = '0.53.1'
    try {
      const meta = await (await fetch('https://repo1.maven.org/maven2/com/microsoft/java/com.microsoft.java.debug.plugin/maven-metadata.xml')).text()
      version = meta.match(/<release>([^<]+)<\/release>/)?.[1] || meta.match(/<latest>([^<]+)<\/latest>/)?.[1] || version
    } catch { /* keep default */ }
    const dir = path.join(toolsDir(), 'java-debug')
    await fs.rm(dir, { recursive: true, force: true })
    const name = `com.microsoft.java.debug.plugin-${version}.jar`
    await download(`https://repo1.maven.org/maven2/com/microsoft/java/com.microsoft.java.debug.plugin/${version}/${name}`, path.join(dir, name), DEBUG_TOOL_LABEL[tool], onProgress)
    await fs.writeFile(path.join(dir, '.installed'), version)
  }
  const p = debugToolPath(tool)
  if (!p) throw new Error(`${DEBUG_TOOL_LABEL[tool]} download did not contain the expected files`)
  return p
}
