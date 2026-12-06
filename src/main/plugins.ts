// Plugins: declarative plugin.json manifests — no plugin code runs inside openxpy, so installing one is safe.
// Where they come from:
//   • <userData>/plugins/<name>/plugin.json      — installed for every project
//   • <project>/.openxpy/plugin.json             — checked into a repo, shared with the whole team
// What they can add: reviewer roles, commands (palette + right-click), run configurations, MCP servers for the AI,
// quick prompts, and color themes.
import { app } from 'electron'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { PluginInfo, PluginManifest, Project, RunConfig } from '@shared/types'
import { getSettings, getProjects } from './store'
import { git } from './git'

export const pluginsDir = () => path.join(app.getPath('userData'), 'plugins')

function readManifest(file: string, scope: PluginInfo['scope'], projectId?: string): PluginInfo | null {
  if (!existsSync(file)) return null
  const dir = path.dirname(file)
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as PluginManifest
    const errors: string[] = []
    if (!m.name || !/^[a-z0-9][a-z0-9-]*$/.test(m.name)) errors.push('"name" must be lower-case letters, digits and dashes')
    for (const r of m.contributes?.roles || []) {
      if (!/^[a-z][a-z0-9-]*$/.test(r.id || '')) errors.push(`role "${r.id}": id must be lower-case letters/digits`)
      if (['dev', 'product', 'qa', 'release', 'boss'].includes(r.id)) errors.push(`role "${r.id}" is built in`)
      if (!r.prompt) errors.push(`role "${r.id}": "prompt" is required`)
    }
    for (const c of m.contributes?.commands || []) if (!c.id || !c.title || !c.command) errors.push(`command "${c.id || c.title}": id, title and command are required`)
    const id = scope === 'project' ? `project:${projectId}:${m.name}` : m.name
    return { id, scope, projectId, dir, manifest: m, enabled: !(getSettings().disabledPlugins || []).includes(id), errors }
  } catch (e) {
    return { id: `${scope}:${dir}`, scope, projectId, dir, manifest: { name: path.basename(dir), version: '0.0.0', contributes: {} }, enabled: false, errors: [`plugin.json is not valid JSON: ${(e as Error).message}`] }
  }
}

/** All plugins (global + every registered project's .openxpy/plugin.json). */
export function listPlugins(): PluginInfo[] {
  const out: PluginInfo[] = []
  if (existsSync(pluginsDir())) {
    for (const d of readdirSync(pluginsDir(), { withFileTypes: true })) {
      if (!d.isDirectory()) continue
      const p = readManifest(path.join(pluginsDir(), d.name, 'plugin.json'), 'global')
      if (p) out.push(p)
    }
  }
  for (const proj of getProjects()) {
    const p = readManifest(path.join(proj.path, '.openxpy', 'plugin.json'), 'project', proj.id)
    if (p) out.push(p)
  }
  return out
}

/** Plugins that apply to a project: enabled, valid, and either global or belonging to that project. */
export function activePlugins(projectId?: string): PluginInfo[] {
  return listPlugins().filter((p) => p.enabled && !p.errors.length && (p.scope === 'global' || p.projectId === projectId))
}

// ---------------- contributions ----------------
export function pluginRoles(projectId?: string) {
  return activePlugins(projectId).flatMap((p) => (p.manifest.contributes?.roles || []).map((r) => ({ ...r, plugin: p.manifest.name })))
}

export function pluginRunConfigs(project: Project): RunConfig[] {
  const has = (rel: string) => existsSync(path.join(project.path, rel))
  const out: RunConfig[] = []
  for (const p of activePlugins(project.id)) {
    for (const [i, c] of (p.manifest.contributes?.runConfigs || []).entries()) {
      const when = c.when || ''
      if (when.startsWith('exists:') && !has(when.slice(7))) continue
      if (when.startsWith('language:') && !project.languages.includes(when.slice(9))) continue
      out.push({ id: `plugin-${p.manifest.name}-${i}`, name: c.name, command: c.command, cwd: c.cwd || '', kind: c.kind || 'task', group: c.group || 'Custom', detected: true, hint: c.hint || `from plugin ${p.manifest.name}` })
    }
  }
  return out
}

/** MCP servers contributed by plugins, merged into the AI's --mcp-config. */
export function pluginMcpServers(projectId?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const p of activePlugins(projectId)) for (const [k, v] of Object.entries(p.manifest.contributes?.mcpServers || {})) out[k] = v
  return out
}

/** ${file} ${fileDir} ${fileName} ${project} ${line} ${selection} → values (quoted when they contain spaces). */
export function expandCommand(cmd: string, vars: Record<string, string | undefined>): string {
  const q = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v)
  return cmd.replace(/\$\{(\w+)\}/g, (_m, k: string) => (vars[k] != null ? q(String(vars[k])) : ''))
}

// ---------------- install / scaffold ----------------
export async function installFromGit(url: string): Promise<PluginInfo> {
  await fs.mkdir(pluginsDir(), { recursive: true })
  const name = url.replace(/\/+$/, '').split(/[/:]/).pop()!.replace(/\.git$/, '')
  const dest = path.join(pluginsDir(), name)
  if (existsSync(dest)) throw new Error(`A plugin folder named "${name}" already exists`)
  const r = await git(pluginsDir(), ['clone', '--depth', '1', url, name], 120_000)
  if (r.code !== 0) throw new Error(r.err.trim() || 'git clone failed')
  const p = readManifest(path.join(dest, 'plugin.json'), 'global')
  if (!p) { await fs.rm(dest, { recursive: true, force: true }); throw new Error('That repository has no plugin.json at its root') }
  return p
}

export async function removePlugin(dir: string): Promise<void> {
  if (!path.resolve(dir).startsWith(path.resolve(pluginsDir()))) throw new Error('Only plugins installed in the plugins folder can be removed here')
  await fs.rm(dir, { recursive: true, force: true })
}

const EXAMPLE: PluginManifest = {
  name: 'my-plugin',
  version: '0.1.0',
  description: 'My first openxpy plugin — edit me!',
  contributes: {
    roles: [{ id: 'security', name: 'Security', tagline: 'Finds security holes', reviewer: true, color: '#f85149',
      prompt: 'You are @security: an independent application-security reviewer. Look for injection, broken auth, secrets in code, unsafe deserialization, SSRF and missing input validation in the change. Cite file:line for every finding. End with VERDICT: PASS, VERDICT: CONCERNS or VERDICT: BLOCK.' }],
    commands: [{ id: 'word-count', title: 'Count lines in this file', command: 'git diff --stat', context: ['palette', 'editor'] }],
    prompts: [{ title: 'Explain like I am new here', text: 'Explain this project to a new teammate in 10 bullet points.' }]
  }
}
export async function scaffold(): Promise<string> {
  await fs.mkdir(pluginsDir(), { recursive: true })
  let name = 'my-plugin'
  for (let i = 2; existsSync(path.join(pluginsDir(), name)); i++) name = `my-plugin-${i}`
  const dir = path.join(pluginsDir(), name)
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'plugin.json')
  await fs.writeFile(file, JSON.stringify({ ...EXAMPLE, name }, null, 2) + '\n')
  return file
}
