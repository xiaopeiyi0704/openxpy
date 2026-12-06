// Packaged-app plumbing: window icon, auto-update from GitHub Releases, single instance, opening folders from the command line.
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { existsSync, statSync } from 'node:fs'

type Broadcast = (channel: string, payload: unknown) => void

export function iconPath(): string | undefined {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '../../build/icon.png')
  return existsSync(p) ? p : undefined
}

// ---------------- auto-update ----------------
let updateReady: string | null = null
export async function initUpdates(broadcast: Broadcast): Promise<void> {
  if (!app.isPackaged || process.env.OPENXPY_NO_UPDATE) return
  try {
    const { autoUpdater } = await import('electron-updater')
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.on('update-downloaded', (info) => { updateReady = info.version; broadcast('app:update', { version: info.version }) })
    autoUpdater.on('error', () => { /* offline, no releases yet, unsigned mac build … — never bother the user */ })
    await autoUpdater.checkForUpdates().catch(() => {})
    setInterval(() => void autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000)
  } catch { /* updater unavailable */ }
}
export async function checkForUpdates(): Promise<{ status: 'dev' | 'ready' | 'checking' | 'latest' | 'error'; version?: string; message?: string }> {
  if (!app.isPackaged) return { status: 'dev', message: 'Updates are only checked in the installed app.' }
  if (updateReady) return { status: 'ready', version: updateReady }
  try {
    const { autoUpdater } = await import('electron-updater')
    const r = await autoUpdater.checkForUpdates()
    const latest = r?.updateInfo?.version
    return latest && latest !== app.getVersion() ? { status: 'checking', version: latest, message: `Downloading ${latest}…` } : { status: 'latest', version: app.getVersion() }
  } catch (e) { return { status: 'error', message: (e as Error).message.split('\n')[0] } }
}
export async function installUpdate(): Promise<void> {
  const { autoUpdater } = await import('electron-updater')
  autoUpdater.quitAndInstall(false, true)
}

// ---------------- single instance + "openxpy <folder>" ----------------
/** Folders passed on the command line (`openxpy .`, "Open with openxpy"). */
export function foldersFromArgv(argv: string[], cwd = process.cwd()): string[] {
  return argv.slice(app.isPackaged ? 1 : 2)
    .filter((a) => !a.startsWith('-'))
    .map((a) => path.resolve(cwd, a))
    .filter((p) => { try { return statSync(p).isDirectory() } catch { return false } })
}

/** Returns false when another openxpy is already running with the same profile (it gets our folders instead). */
export function claimSingleInstance(onSecond: (folders: string[]) => void): boolean {
  if (!app.requestSingleInstanceLock()) return false
  app.on('second-instance', (_e, argv, cwd) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w) { if (w.isMinimized()) w.restore(); w.focus() }
    onSecond(foldersFromArgv(argv, cwd))
  })
  return true
}
