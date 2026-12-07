import { useEffect, useMemo, useRef, useState } from 'react'
import type { AccountStatus, HostKind, ProviderConfig, ProviderKind, RoleId, Settings } from '@shared/types'
import { useStore, setState, saveSettings, addProjectFromFolder, activeProject, openFile, toast, selectProject, getState, newChat, removeProject, openArchitecture, openFlow, activePlugins, runPluginCommand, refreshPlugins, askWhereToOpen, openProjects } from '../store'
import { Modal } from './Overlays'
import { roleUi, allRoleIds } from './roles'
import { fileIcon } from './icons'
import { OpenWhereDialog } from './ProjectSwitcher'
import { KEY_COMMANDS, keyFromEvent, keyLabel, hintFor, type KeyCommand } from '../keys'

export function Dialogs() {
  const modal = useStore((s) => s.modal)
  const close = () => setState({ modal: null })
  if (modal === 'settings') return <SettingsDialog onClose={close} />
  if (modal === 'addProject') return <AddProjectDialog onClose={close} />
  if (modal === 'quickOpen' || modal === 'commands') return <Palette mode={modal} onClose={close} />
  if (modal === 'openWhere') return <OpenWhereDialog />
  return null
}

// ---------------- settings ----------------
const KIND_INFO: Record<ProviderKind, { label: string; hint: string }> = {
  'claude-cli': { label: 'Claude Code CLI', hint: 'Uses your installed `claude` CLI and its login. Full agent: reads, edits, runs commands, drives the IDE.' },
  anthropic: { label: 'Anthropic API', hint: 'Your Anthropic API key. Chat + code help (no file tools yet).' },
  openai: { label: 'OpenAI-compatible API', hint: 'OpenAI, OpenRouter, DeepSeek, Ollama (http://localhost:11434/v1), LM Studio, vLLM … Chat + code help.' },
  'custom-cli': { label: 'Any CLI', hint: 'Any command-line model, e.g. `codex exec {prompt}`, `gemini -p {prompt}`, `ollama run llama3`. Prompt goes to stdin unless an arg contains {prompt}.' }
}

const PRESETS: { label: string; p: Omit<ProviderConfig, 'id'> }[] = [
  { label: 'Claude Code CLI', p: { name: 'Claude Code', kind: 'claude-cli', command: 'claude' } },
  { label: 'Anthropic API', p: { name: 'Claude (API)', kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: '' } },
  { label: 'OpenAI', p: { name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', apiKey: '' } },
  { label: 'Ollama (local)', p: { name: 'Ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' } },
  { label: 'OpenRouter', p: { name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', apiKey: '' } },
  { label: 'Codex CLI', p: { name: 'Codex CLI', kind: 'custom-cli', command: 'codex', args: 'exec {prompt}' } },
  { label: 'Gemini CLI', p: { name: 'Gemini CLI', kind: 'custom-cli', command: 'gemini', args: '-p {prompt}' } },
  { label: 'Custom CLI', p: { name: 'My CLI', kind: 'custom-cli', command: '', args: '' } }
]

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const initial = useStore((s) => s.settings)
  const [s, setS] = useState<Settings>(structuredClone(initial))
  const [section, setSection] = useState<'models' | 'roles' | 'agent' | 'appearance' | 'editor' | 'keys' | 'chat' | 'projects' | 'accounts' | 'plugins' | 'about'>('models')
  const [selected, setSelected] = useState(s.providers[0]?.id)
  const [checks, setChecks] = useState<Record<string, boolean | undefined>>({})
  const prov = s.providers.find((p) => p.id === selected)
  const projects = useStore((st) => st.projects)

  const update = (patch: Partial<ProviderConfig>) => setS({ ...s, providers: s.providers.map((p) => (p.id === selected ? { ...p, ...patch } : p)) })

  useEffect(() => {
    for (const p of s.providers) {
      if ((p.kind === 'claude-cli' || p.kind === 'custom-cli') && p.command) {
        void window.api.checkCommand(p.command).then((ok) => setChecks((c) => ({ ...c, [p.id]: ok })))
      }
    }
  }, [s.providers.map((p) => p.command).join('|')])

  const save = async () => {
    if (!s.providers.length) return toast('Add at least one model', 'error')
    if (!s.providers.some((p) => p.id === s.defaultProvider)) s.defaultProvider = s.providers[0].id
    await saveSettings(s)
    toast('Settings saved')
    onClose()
  }

  return (
    <Modal title="Settings" onClose={onClose} width={860} footer={<>
      <span className="muted">Saved on this machine only. API keys never leave it except to the provider you chose.</span>
      <span className="spacer" />
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" onClick={save}>Save</button>
    </>}>
      <div className="settings">
        <nav className="settings-nav">
          {([['models', 'hubot', 'Models'], ['roles', 'organization', 'Roles & reviews'], ['agent', 'shield', 'Agent permissions'], ['accounts', 'account', 'Accounts & Git'], ['projects', 'folder-library', 'Projects'], ['plugins', 'extensions', 'Plugins'], ['appearance', 'paintcan', 'Appearance'], ['editor', 'code', 'Editor'], ['keys', 'keyboard', 'Keyboard shortcuts'], ['chat', 'comment-discussion', 'Chat'], ['about', 'info', 'About & updates']] as const).map(([id, icon, label]) => (
            <button key={id} className={section === id ? 'active' : ''} onClick={() => setSection(id)}><i className={`codicon codicon-${icon}`} /> {label}</button>
          ))}
        </nav>
        <div className="settings-main">
          {section === 'models' && (
            <div className="models">
              <div className="model-list">
                {s.providers.map((p) => (
                  <div key={p.id} className={`model-row${p.id === selected ? ' active' : ''}`} onClick={() => setSelected(p.id)}>
                    <div><b>{p.name}</b>{p.id === s.defaultProvider && <span className="tag">default</span>}</div>
                    <small>{KIND_INFO[p.kind].label}{checks[p.id] === false && <span className="bad-text"> · not found</span>}</small>
                  </div>
                ))}
                <button className="btn small" onClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setState({ menu: { x: r.left, y: r.bottom + 4, items: PRESETS.map((pr) => ({ label: pr.label, icon: 'add', action: () => {
                    const np = { ...pr.p, id: crypto.randomUUID() } as ProviderConfig
                    setS((cur) => ({ ...cur, providers: [...cur.providers, np] }))
                    setSelected(np.id)
                  } })) } })
                }}><i className="codicon codicon-add" /> Add model</button>
              </div>
              {prov && (
                <div className="model-form form">
                  <p className="hint">{KIND_INFO[prov.kind].hint}</p>
                  <label>Name<input value={prov.name} onChange={(e) => update({ name: e.target.value })} /></label>
                  {(prov.kind === 'claude-cli' || prov.kind === 'custom-cli') && (
                    <label>Command
                      <div className="row">
                        <input value={prov.command || ''} placeholder={prov.kind === 'claude-cli' ? 'claude' : 'e.g. codex'} onChange={(e) => update({ command: e.target.value })} />
                        {checks[prov.id] === true && <span className="ok-text"><i className="codicon codicon-pass" /> found</span>}
                        {checks[prov.id] === false && <span className="bad-text"><i className="codicon codicon-error" /> not on PATH</span>}
                      </div>
                    </label>
                  )}
                  {prov.kind === 'custom-cli' && <label>Arguments<input value={prov.args || ''} placeholder="exec {prompt}" onChange={(e) => update({ args: e.target.value })} /></label>}
                  {(prov.kind === 'anthropic' || prov.kind === 'openai') && <>
                    <label>Base URL<input value={prov.baseUrl || ''} placeholder={prov.kind === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'} onChange={(e) => update({ baseUrl: e.target.value })} /></label>
                    <label>API key<input type="password" value={prov.apiKey || ''} placeholder="sk-…" onChange={(e) => update({ apiKey: e.target.value })} /></label>
                  </>}
                  {prov.kind !== 'custom-cli' && <label>Model <small>(optional{prov.kind === 'claude-cli' ? ' — e.g. opus, sonnet' : ''})</small><input value={prov.model || ''} onChange={(e) => update({ model: e.target.value })} /></label>}
                  <div className="row">
                    <button className="btn small" disabled={prov.id === s.defaultProvider} onClick={() => setS({ ...s, defaultProvider: prov.id })}>Make default</button>
                    <span className="spacer" />
                    <button className="btn small danger" disabled={s.providers.length < 2} onClick={() => {
                      const rest = s.providers.filter((p) => p.id !== prov.id)
                      setS({ ...s, providers: rest, defaultProvider: s.defaultProvider === prov.id ? rest[0].id : s.defaultProvider })
                      setSelected(rest[0]?.id)
                    }}>Remove</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {section === 'roles' && (
            <div className="form">
              <label className="check"><input type="checkbox" checked={s.autoReview} onChange={(e) => setS({ ...s, autoReview: e.target.checked })} />
                <span><b>Independent review after every change</b><small>When the AI changes files, @product, @qa and @release review the change in the background, then @boss decides.</small></span>
              </label>
              <p className="hint">Each role can run on its own model. A reviewer on a <em>different</em> model than the dev is an even more independent second opinion.</p>
              <div className="role-table">
                {(['dev', ...allRoleIds()] as string[]).map((r) => (
                  <div key={r} className="role-line">
                    <span className="avatar small" style={{ background: roleUi(r).color }}><i className={`codicon codicon-${roleUi(r).icon}`} /></span>
                    <b>{r === 'dev' ? 'xpy' : `@${r}`}</b><small>{roleUi(r).tagline}</small>
                    <span className="spacer" />
                    <select value={s.roleProviders[r] || ''} onChange={(e) => setS({ ...s, roleProviders: { ...s.roleProviders, [r]: e.target.value || undefined } })}>
                      <option value="">Default model</option>
                      {s.providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'agent' && (
            <div className="form">
              <label className="check"><input type="radio" checked={s.agentMode === 'sandboxed'} onChange={() => setS({ ...s, agentMode: 'sandboxed' })} />
                <span><b>Sandboxed (recommended)</b><small>The AI can edit files only inside the open project; shell commands run in an OS sandbox.</small></span></label>
              <label className="check"><input type="radio" checked={s.agentMode === 'full'} onChange={() => setS({ ...s, agentMode: 'full' })} />
                <span><b>Full access</b><small>No permission checks. The AI can change anything on this machine. Use only for projects you trust.</small></span></label>
            </div>
          )}

          {section === 'accounts' && <AccountsSection />}

          {section === 'projects' && (
            <div className="form">
              {projects.map((p) => (
                <div key={p.id} className="project-line">
                  <i className="codicon codicon-folder" />
                  <div className="grow"><b>{p.name}</b><small>{p.path}</small><small>{[...p.languages, ...p.buildTools].join(' · ')}</small></div>
                  <button className="btn small" onClick={async () => { const np = await window.api.refreshProject(p.id); setState({ projects: getState().projects.map((x) => (x.id === np.id ? np : x)) }) }}>Re-detect</button>
                  <button className="btn small danger" onClick={() => { if (confirm(`Remove ${p.name} from openxpy? (Files on disk are not touched.)`)) void removeProject(p.id) }}>Remove</button>
                </div>
              ))}
              <button className="btn small" onClick={() => setState({ modal: 'addProject' })}><i className="codicon codicon-add" /> Add project</button>
            </div>
          )}

          {section === 'plugins' && <PluginsSection />}
          {section === 'about' && <AboutSection />}

          {section === 'appearance' && (
            <div className="form">
              <label>Theme
                <select value={s.theme} onChange={(e) => setS({ ...s, theme: e.target.value as Settings['theme'] })}>
                  <option value="dark">Dark</option><option value="light">Light</option>
                  {activePlugins().flatMap((p) => p.manifest.contributes?.themes || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            </div>
          )}

          {section === 'editor' && (
            <div className="form">
              <div className="row">
                <label className="grow">Font size<input type="number" min={9} max={28} value={s.fontSize} onChange={(e) => setS({ ...s, fontSize: Number(e.target.value) || 13 })} /></label>
                <label className="grow">Tab size<select value={s.editor?.tabSize || 0} onChange={(e) => setS({ ...s, editor: { ...s.editor, tabSize: Number(e.target.value) || undefined } })}>
                  <option value={0}>Auto (from the file)</option><option value={2}>2 spaces</option><option value={4}>4 spaces</option><option value={8}>8 spaces</option>
                </select></label>
              </div>
              <label>Font<input value={s.editor?.fontFamily || ''} placeholder="JetBrains Mono, Cascadia Code, Consolas, Menlo" onChange={(e) => setS({ ...s, editor: { ...s.editor, fontFamily: e.target.value || undefined } })} /></label>
              <label>Auto save<select value={s.editor?.autoSave || 'off'} onChange={(e) => setS({ ...s, editor: { ...s.editor, autoSave: e.target.value as 'off' } })}>
                <option value="off">Off — save with {hintFor('app.save')}</option><option value="afterDelay">After a short pause in typing</option><option value="onFocusChange">When you switch to another app</option>
              </select></label>
              <label className="check"><input type="checkbox" checked={!!s.editor?.formatOnSave} onChange={(e) => setS({ ...s, editor: { ...s.editor, formatOnSave: e.target.checked } })} />
                <span><b>Format on save</b><small>Tidy the file with the language's formatter every time you save.</small></span></label>
              <label className="check"><input type="checkbox" checked={!!s.editor?.wordWrap} onChange={(e) => setS({ ...s, editor: { ...s.editor, wordWrap: e.target.checked } })} />
                <span><b>Wrap long lines</b><small>Instead of scrolling sideways.</small></span></label>
              <label className="check"><input type="checkbox" checked={s.editor?.minimap !== false} onChange={(e) => setS({ ...s, editor: { ...s.editor, minimap: e.target.checked } })} />
                <span><b>Minimap</b><small>The small overview of the file on the right edge of the editor.</small></span></label>
            </div>
          )}

          {section === 'keys' && <KeysSection value={s.keybindings || {}} onChange={(keybindings) => setS({ ...s, keybindings })} />}

          {section === 'chat' && (
            <div className="form">
              <label className="check"><input type="radio" checked={(s.chatSendKey || 'enter') === 'enter'} onChange={() => setS({ ...s, chatSendKey: 'enter' })} />
                <span><b>Enter sends</b><small>Shift+Enter starts a new line.</small></span></label>
              <label className="check"><input type="radio" checked={s.chatSendKey === 'mod-enter'} onChange={() => setS({ ...s, chatSendKey: 'mod-enter' })} />
                <span><b>{getState().platform === 'darwin' ? '⌘' : 'Ctrl'}+Enter sends</b><small>Enter starts a new line — handy for long, multi-line messages.</small></span></label>
              <label className="check"><input type="checkbox" checked={s.followAi} onChange={(e) => setS({ ...s, followAi: e.target.checked })} />
                <span><b>Follow the AI</b><small>Open files and jump to lines when the AI points at code.</small></span></label>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

// ---------------- keyboard shortcuts ----------------
function KeysSection({ value, onChange }: { value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  const [q, setQ] = useState('')
  const [rec, setRec] = useState<string | null>(null)
  const [conflict, setConflict] = useState<{ id: string; key: string; others: KeyCommand[] } | null>(null)
  const eff = (id: string) => (id in value ? value[id] : KEY_COMMANDS.find((c) => c.id === id)!.key)
  const set = (id: string, key: string) => {
    const def = KEY_COMMANDS.find((c) => c.id === id)!.key
    const next = { ...value }
    if (key === def) delete next[id]; else next[id] = key
    onChange(next)
  }
  // record the next key combination
  useEffect(() => {
    if (!rec) return
    setState({ capturingKey: true })
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault(); e.stopPropagation()
      if (e.key === 'Escape') { setRec(null); return }
      const key = keyFromEvent(e)
      if (!key) return // waiting for the real key after the modifiers
      const cmd = KEY_COMMANDS.find((c) => c.id === rec)!
      // same scope, or an app shortcut vs an editor one that would hide it inside the editor
      const others = KEY_COMMANDS.filter((c) => c.id !== rec && eff(c.id) === key && (c.scope === cmd.scope || c.scope === 'app' || cmd.scope === 'app'))
      if (others.length) setConflict({ id: rec, key, others }); else set(rec, key)
      setRec(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('keydown', onKey, true); setState({ capturingKey: false }) }
  }, [rec])
  const groups = [...new Set(KEY_COMMANDS.map((c) => c.group))]
  const match = (c: KeyCommand) => !q || `${c.label} ${c.group} ${keyLabel(eff(c.id))}`.toLowerCase().includes(q.toLowerCase())
  const changed = Object.keys(value).length
  return (
    <div className="form keys-section">
      <div className="row">
        <input className="grow" placeholder="Search commands or keys…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn small" disabled={!changed} onClick={() => onChange({})}><i className="codicon codicon-discard" /> Reset all{changed ? ` (${changed})` : ''}</button>
      </div>
      {conflict && (
        <div className="keys-conflict">
          <i className="codicon codicon-warning" /> <b>{keyLabel(conflict.key)}</b> is already used by {conflict.others.map((o) => o.label).join(', ')}.
          <span className="spacer" />
          <button className="btn small primary" onClick={() => { const next = { ...value }; for (const o of conflict.others) next[o.id] = ''; const def = KEY_COMMANDS.find((c) => c.id === conflict.id)!.key; if (conflict.key === def) delete next[conflict.id]; else next[conflict.id] = conflict.key; onChange(next); setConflict(null) }}>Use it here instead</button>
          <button className="btn small" onClick={() => setConflict(null)}>Cancel</button>
        </div>
      )}
      {groups.map((g) => {
        const list = KEY_COMMANDS.filter((c) => c.group === g && match(c))
        if (!list.length) return null
        return (
          <div key={g} className="keys-group">
            <div className="keys-group-title">{g}</div>
            {list.map((c) => {
              const k = eff(c.id)
              const custom = c.id in value
              return (
                <div key={c.id} className={`keys-row${custom ? ' custom' : ''}`}>
                  <span className="keys-label">{c.label}{c.scope === 'editor' && <small> · in the editor</small>}</span>
                  <button className={`keys-key${rec === c.id ? ' rec' : ''}`} title="Click, then press the new keys (Esc cancels)" onClick={() => setRec(rec === c.id ? null : c.id)}>
                    {rec === c.id ? 'Press keys…' : k ? keyLabel(k) : <span className="muted">None</span>}
                  </button>
                  <span className="keys-acts">
                    {k && <button className="icon-btn" title="Remove shortcut" onClick={() => set(c.id, '')}><i className="codicon codicon-close" /></button>}
                    {custom && <button className="icon-btn" title={`Reset to default (${keyLabel(c.key) || 'none'})`} onClick={() => set(c.id, c.key)}><i className="codicon codicon-discard" /></button>}
                  </span>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

// ---------------- plugins ----------------
function PluginsSection() {
  const plugins = useStore((s) => s.plugins)
  const projects = useStore((s) => s.projects)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void refreshPlugins() }, [])
  const install = async () => {
    if (!url.trim()) return
    setBusy(true)
    try { const p = await window.api.pluginInstall(url.trim()); toast(`Installed ${p.manifest.name}`); setUrl(''); await refreshPlugins() } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(false) }
  }
  const counts = (p: (typeof plugins)[number]) => {
    const c = p.manifest.contributes || {}
    return [c.roles?.length && `${c.roles.length} role${c.roles.length > 1 ? 's' : ''}`, c.commands?.length && `${c.commands.length} command${c.commands.length > 1 ? 's' : ''}`, c.runConfigs?.length && `${c.runConfigs.length} run config${c.runConfigs.length > 1 ? 's' : ''}`, c.mcpServers && Object.keys(c.mcpServers).length && `${Object.keys(c.mcpServers).length} AI tool server${Object.keys(c.mcpServers).length > 1 ? 's' : ''}`, c.prompts?.length && `${c.prompts.length} prompt${c.prompts.length > 1 ? 's' : ''}`, c.themes?.length && `${c.themes.length} theme${c.themes.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ')
  }
  return (
    <div className="form">
      <p className="hint">Plugins add reviewer roles, commands, run configurations, AI tools (MCP servers), prompts and themes. They are plain <code>plugin.json</code> files — no plugin code runs inside openxpy. A project can ship its own in <code>.openxpy/plugin.json</code> so the whole team gets it.</p>
      <div className="row">
        <input placeholder="Install from a Git URL, e.g. https://github.com/someone/openxpy-plugin" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void install() }} />
        <button className="btn small primary" disabled={busy || !url.trim()} onClick={install}>{busy ? 'Installing…' : 'Install'}</button>
      </div>
      <div className="row">
        <button className="btn small" onClick={async () => { const f = await window.api.pluginScaffold(); await refreshPlugins(); setState({ modal: null }); void openFile(f); toast('Created a starter plugin — edit plugin.json, then reload plugins') }}><i className="codicon codicon-new-file" /> Create a plugin</button>
        <button className="btn small" onClick={() => window.api.pluginOpenDir()}><i className="codicon codicon-folder-opened" /> Open plugins folder</button>
        <button className="btn small" onClick={async () => { await refreshPlugins(); toast('Plugins reloaded') }}><i className="codicon codicon-refresh" /> Reload</button>
      </div>
      {!plugins.length && <div className="empty-hint">No plugins yet.</div>}
      {plugins.map((p) => (
        <div key={p.id} className="project-line">
          <i className={`codicon codicon-${p.scope === 'project' ? 'repo' : 'extensions'}`} />
          <div className="grow">
            <b>{p.manifest.name}</b> <span className="muted">v{p.manifest.version}{p.scope === 'project' ? ` · from project ${projects.find((x) => x.id === p.projectId)?.name || ''}` : ''}</span>
            {p.manifest.description && <small>{p.manifest.description}</small>}
            <small>{counts(p)}</small>
            {p.errors.map((er, i) => <small key={i} className="bad-text">⚠ {er}</small>)}
          </div>
          <label className="inline"><input type="checkbox" checked={p.enabled} disabled={p.errors.length > 0} onChange={async (e) => { await window.api.pluginSetEnabled(p.id, e.target.checked); await refreshPlugins(); const st = await window.api.state(); setState({ settings: st.settings }) }} /> on</label>
          <button className="icon-btn" title="Open plugin.json" onClick={() => { setState({ modal: null }); void openFile(p.dir + (p.dir.includes('\\') ? '\\' : '/') + 'plugin.json') }}><i className="codicon codicon-go-to-file" /></button>
          {p.scope === 'global' && <button className="icon-btn" title="Remove" onClick={async () => { if (confirm(`Remove the plugin ${p.manifest.name}?`)) { await window.api.pluginRemove(p.dir); await refreshPlugins() } }}><i className="codicon codicon-trash" /></button>}
        </div>
      ))}
    </div>
  )
}

function AboutSection() {
  const [v, setV] = useState<{ version: string; electron: string; node: string; packaged: boolean; platform: string; arch: string } | null>(null)
  const [upd, setUpd] = useState<string>('')
  const ready = useStore((s) => s.update)
  useEffect(() => { void window.api.version().then(setV) }, [])
  return (
    <div className="form">
      <div className="about">
        <div className="welcome-logo">open<span>xpy</span></div>
        {v && <div className="muted">Version {v.version} · Electron {v.electron} · Node {v.node} · {v.platform}/{v.arch}{v.packaged ? '' : ' · development build'}</div>}
        <div className="muted">Open source under the Apache-2.0 license.</div>
      </div>
      <div className="row">
        {ready ? <button className="btn small primary" onClick={() => window.api.installUpdate()}><i className="codicon codicon-debug-restart" /> Restart to update to {ready.version}</button>
          : <button className="btn small" onClick={async () => { setUpd('Checking…'); const r = await window.api.checkUpdates(); setUpd(r.status === 'latest' ? `You have the latest version (${r.version}).` : r.message || r.status) }}><i className="codicon codicon-cloud-download" /> Check for updates</button>}
        <span className="muted">{upd}</span>
      </div>
      <p className="hint">Updates download in the background and are installed the next time you restart openxpy.</p>
    </div>
  )
}

// ---------------- accounts & git identity ----------------
function AccountsSection() {
  const project = useStore(activeProject)
  const [id, setId] = useState({ name: '', email: '' })
  useEffect(() => { if (project) void window.api.gitIdentity(project.path).then(setId) }, [project?.path])
  return (
    <div className="form">
      <p className="hint">openxpy first reuses what your computer already has (git's saved login, the GitHub CLI). If that isn't enough, paste a token — it's stored encrypted on this machine only.</p>
      <AccountCard host="github" />
      <AccountCard host="bitbucket" />
      <div className="debug-section-title" style={{ marginTop: 6 }}>Your name on commits</div>
      <div className="row">
        <input placeholder="Your name" value={id.name} onChange={(e) => setId({ ...id, name: e.target.value })} />
        <input placeholder="you@example.com" value={id.email} onChange={(e) => setId({ ...id, email: e.target.value })} />
        <button className="btn small" onClick={() => window.api.gitSetIdentity(id.name, id.email).then(() => toast('Saved for all your projects')).catch((e) => toast(e.message, 'error'))}>Save</button>
      </div>
    </div>
  )
}

function AccountCard({ host }: { host: HostKind }) {
  const [st, setSt] = useState<AccountStatus | null>(null)
  const [token, setToken] = useState('')
  const [user, setUser] = useState('')
  const [editing, setEditing] = useState(false)
  useEffect(() => { void window.api.hostAccount(host).then(setSt) }, [])
  const name = host === 'github' ? 'GitHub' : 'Bitbucket'
  const save = async () => { setSt(await window.api.hostSaveAccount(host, token, user)); setEditing(false); setToken('') }
  return (
    <div className="account-card">
      <div className="row">
        <i className={`codicon codicon-${host === 'github' ? 'github' : 'repo'}`} style={{ fontSize: 20 }} />
        <b>{name}</b>
        <span className="spacer" />
        {st === null ? <span className="muted">checking…</span>
          : st.connected ? <span className="ok-text"><i className="codicon codicon-pass" /> {st.user} <small className="muted">({st.source === 'token' ? 'token' : st.source === 'gh-cli' ? 'GitHub CLI' : 'git login'})</small></span>
          : <span className="muted">{st.error ? 'not working' : 'not connected'}</span>}
        <button className="btn small" onClick={() => setEditing(!editing)}>{st?.connected ? 'Change' : 'Connect'}</button>
      </div>
      {st?.error && <div className="bad-text" style={{ fontSize: 12 }}>{st.error}</div>}
      {editing && (
        <div className="form" style={{ marginTop: 8 }}>
          <button className="btn small" onClick={() => window.api.hostTokenHelp(host)}><i className="codicon codicon-link-external" /> 1. Create a token on {name}</button>
          {host === 'bitbucket' && <label>2. Your Atlassian e-mail (or Bitbucket username for app passwords)<input value={user} onChange={(e) => setUser(e.target.value)} /></label>}
          <label>{host === 'bitbucket' ? '3' : '2'}. Paste the token<input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={host === 'github' ? 'ghp_… or github_pat_…' : 'API token / app password'} /></label>
          <div className="row"><span className="spacer" />{st?.source === 'token' && <button className="btn small danger" onClick={() => { setToken(''); void window.api.hostSaveAccount(host, '').then(setSt) }}>Disconnect</button>}<button className="btn small primary" disabled={!token.trim()} onClick={save}>Save & test</button></div>
        </div>
      )}
    </div>
  )
}

// ---------------- add project ----------------
function AddProjectDialog({ onClose }: { onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [parent, setParent] = useState(() => {
    const p = getState().projects[0]?.path
    return p ? p.replace(/[\\/][^\\/]+$/, '') : getState().homeDir
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const clone = async () => {
    if (!url.trim()) return
    setBusy(true); setError('')
    const r = await window.api.cloneProject(url.trim(), parent)
    setBusy(false)
    if (r.error || !r.project) { setError(r.error || 'Clone failed'); return }
    setState((s) => ({ projects: [...s.projects.filter((x) => x.id !== r.project!.id), r.project!], modal: null }))
    askWhereToOpen(r.project.id)
    toast(`Cloned ${r.project.name}`)
  }

  return (
    <Modal title="Add a project" onClose={onClose} width={620}>
      <div className="add-project">
        <button className="big-choice" onClick={() => addProjectFromFolder()}>
          <i className="codicon codicon-folder-opened" />
          <div><b>Open a folder</b><small>Any project on this machine. Languages and build tools are detected automatically.</small></div>
        </button>
        <div className="or">or clone from GitHub / Bitbucket / any git URL</div>
        <div className="form">
          <label>Repository URL<input autoFocus value={url} placeholder="https://github.com/owner/repo.git  or  git@bitbucket.org:team/repo.git" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void clone() }} /></label>
          <label>Clone into
            <div className="row">
              <input value={parent} onChange={(e) => setParent(e.target.value)} />
              <button className="btn small" onClick={async () => { const d = await window.api.pickFolder(); if (d) setParent(d) }}>Browse…</button>
            </div>
          </label>
          {error && <div className="bad-text">{error}</div>}
          <div className="row"><span className="spacer" /><button className="btn primary" disabled={busy || !url.trim()} onClick={clone}>{busy ? 'Cloning…' : 'Clone & open'}</button></div>
          <p className="hint">Uses your own git and its saved credentials (SSH keys / credential manager).</p>
        </div>
      </div>
    </Modal>
  )
}

// ---------------- quick open + command palette ----------------
interface Cmd { label: string; hint?: string; icon?: string; run: () => void }

function useCommands(): Cmd[] {
  const projects = useStore((s) => s.projects)
  const pluginsAll = useStore((s) => s.plugins)
  const pluginsProject = useStore((s) => s.projectId)
  const pluginCmds = useMemo(() => activePlugins({ ...getState(), plugins: pluginsAll, projectId: pluginsProject }).flatMap((p) => (p.manifest.contributes?.commands || []).filter((c) => !c.context || c.context.includes('palette')).map((c) => ({ p, c }))), [pluginsAll, pluginsProject])
  const mod = getState().platform === 'darwin' ? '⌘' : 'Ctrl+'
  return [
    { label: 'New Chat', icon: 'add', run: () => void newChat() },
    ...pluginCmds.map(({ p, c }) => ({ label: `${c.title}`, hint: p.manifest.name, icon: 'extensions', run: () => void runPluginCommand(p.id, c.id, { file: getState().activeTab && !/^(sql|api|diff|arch|flow):/.test(getState().activeTab!) ? getState().activeTab! : undefined }) })),
    { label: 'Check for Updates', icon: 'cloud-download', run: () => void window.api.checkUpdates().then((r) => toast(r.status === 'latest' ? `You have the latest version (${r.version})` : r.message || r.status)) },
    { label: 'Show Architecture Graph', icon: 'type-hierarchy', run: () => openArchitecture() },
    ...getState().endpoints.map((e) => ({ label: `Show Request Flow: ${e.method} ${e.path}`, icon: 'git-merge', run: () => openFlow({ method: e.method, path: e.path }) })),
    { label: 'Add Project…', icon: 'folder-opened', run: () => setState({ modal: 'addProject' }) },
    { label: 'Settings', icon: 'settings-gear', hint: `${mod},`, run: () => setState({ modal: 'settings' }) },
    { label: 'Run Independent Review Now', icon: 'checklist', run: () => { const p = activeProject(); if (p) void window.api.runReview(p.id, getState().chat?.id); setState({ showBottom: true, bottomTab: 'reviews' }) } },
    { label: 'Toggle Chat', icon: 'comment-discussion', run: () => setState((s) => ({ showChat: !s.showChat })) },
    { label: 'Toggle Project Files', icon: 'files', hint: `${mod}B`, run: () => setState((s) => ({ showFiles: !s.showFiles })) },
    { label: 'Toggle Terminal Panel', icon: 'terminal', hint: `${mod}J`, run: () => setState((s) => ({ showBottom: !s.showBottom })) },
    { label: 'Search in Project', icon: 'search', hint: `${mod}Shift+F`, run: () => setState({ showFiles: true, rightTab: 'search' }) },
    { label: 'New Terminal', icon: 'terminal', run: () => window.dispatchEvent(new CustomEvent('openxpy:terminal', { detail: activeProject()?.path })) },
    { label: 'Toggle Light/Dark Theme', icon: 'color-mode', run: () => { const s = getState().settings; void saveSettings({ ...s, theme: s.theme === 'dark' ? 'light' : 'dark' }) } },
    ...projects.filter((p) => !p.closed).map((p) => ({ label: `Switch to Project: ${p.name}`, icon: 'repo', run: () => void selectProject(p.id) }))
  ]
}

function fuzzy(q: string, s: string): number {
  if (!q) return 1
  const ql = q.toLowerCase(); const sl = s.toLowerCase()
  const i = sl.indexOf(ql)
  if (i >= 0) return 1000 - i - (sl.length - ql.length) * 0.1 + (sl.lastIndexOf('/') < i ? 200 : 0)
  let si = 0; let score = 0
  for (const c of ql) { const k = sl.indexOf(c, si); if (k < 0) return 0; score += k === si ? 3 : 1; si = k + 1 }
  return score
}

function Palette({ mode, onClose }: { mode: 'quickOpen' | 'commands'; onClose: () => void }) {
  const project = useStore(activeProject)
  const commands = useCommands()
  const [q, setQ] = useState(mode === 'commands' ? '>' : '')
  const [files, setFiles] = useState<string[]>([])
  const [idx, setIdx] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => { if (project) void window.api.allFiles(project.path).then(setFiles) }, [project?.path])

  const isCmd = q.startsWith('>')
  const goto = !isCmd ? q.match(/^(.*?)(?::(\d+))?$/) : null
  const items = useMemo(() => {
    if (isCmd) {
      const qq = q.slice(1).trim()
      return commands.map((c) => ({ c, s: fuzzy(qq, c.label) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 50).map((x) => ({ kind: 'cmd' as const, ...x.c }))
    }
    const qq = (goto?.[1] || '').trim().replace(/\\/g, '/')
    return files.map((f) => ({ f, s: fuzzy(qq, f) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 80)
      .map((x) => ({ kind: 'file' as const, label: x.f, icon: undefined as string | undefined, hint: undefined as string | undefined, run: () => {
        const sep = project!.path.includes('\\') ? '\\' : '/'
        void openFile(project!.path.replace(/[\\/]+$/, '') + sep + x.f.replace(/\//g, sep), goto?.[2] ? Number(goto[2]) : undefined)
      } }))
  }, [q, files, isCmd])

  useEffect(() => setIdx(0), [q])
  useEffect(() => { listRef.current?.querySelector('.pal-row.active')?.scrollIntoView({ block: 'nearest' }) }, [idx])

  return (
    <div className="modal-backdrop top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="palette">
        <input autoFocus value={q} placeholder={isCmd ? 'Type a command' : 'Go to file (type > for commands, :line to jump)'}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, items.length - 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)) }
            if (e.key === 'Enter' && items[idx]) { onClose(); items[idx].run() }
          }} />
        <div className="pal-list" ref={listRef}>
          {items.map((it, i) => (
            <div key={it.label} className={`pal-row${i === idx ? ' active' : ''}`} onMouseEnter={() => setIdx(i)} onClick={() => { onClose(); it.run() }}>
              {it.kind === 'file' ? fileIcon(it.label) : <i className={`codicon codicon-${it.icon || 'blank'}`} />}
              {it.kind === 'file'
                ? <span><b>{it.label.split('/').pop()}</b> <small>{it.label.split('/').slice(0, -1).join('/')}</small></span>
                : <span>{it.label}</span>}
              {it.hint && <kbd>{it.hint}</kbd>}
            </div>
          ))}
          {!items.length && <div className="empty-hint">{isCmd ? 'No matching command' : files.length ? 'No matching file' : 'Indexing…'}</div>}
        </div>
      </div>
    </div>
  )
}
