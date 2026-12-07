import { useEffect, useRef, useState, useMemo } from 'react'
import type { GitInfo } from '@shared/types'
import { type BottomTab, useStore, setState, getState, activeProject, selectProject, showMenu, saveFile, addProjectFromFolder, activeSession, debugControl, startDebug, openArchitecture, activePlugins, showProjectMenu, toggleTheme, askWhereToOpen, newChat } from './store'
import { ChatPanel } from './components/ChatPanel'
import { EditorArea, saveActive, runEditorAction } from './components/EditorArea'
import { RightPanel } from './components/FileTree'
import { BottomPanel, PANEL_TOOLS } from './components/BottomPanel'
import { Splitter } from './components/Splitter'
import { ContextMenu, Toast } from './components/Overlays'
import { ProjectSwitcher } from './components/ProjectSwitcher'
import { keyFromEvent, commandsForKey, hintFor } from './keys'
import { Dialogs } from './components/Dialogs'
import { RunWidget, LspStatusItem } from './components/RunWidget'
import { RunDialog } from './components/RunPanel'

export function App() {
  const ready = useStore((s) => s.ready)
  const projectId = useStore((s) => s.projectId)
  const { showChat, showChatList, showFiles, showBottom, sizes } = useStore()
  const theme = useStore((s) => s.settings.theme)
  const start = useRef({ chat: 0, files: 0, bottom: 0 })

  const pluginsAll = useStore((s) => s.plugins)
  const pluginsProject = useStore((s) => s.projectId)
  const pluginThemes = useMemo(() => activePlugins({ ...getState(), plugins: pluginsAll, projectId: pluginsProject }).flatMap((p) => p.manifest.contributes?.themes || []), [pluginsAll, pluginsProject])
  useEffect(() => {
    const el = document.documentElement
    const custom = pluginThemes.find((t) => t.id === theme)
    el.dataset.theme = custom ? custom.base : theme === 'light' ? 'light' : 'dark'
    el.removeAttribute('style')
    if (custom) for (const [k, v] of Object.entries(custom.colors)) el.style.setProperty(k.startsWith('--') ? k : `--${k}`, v)
  }, [theme, pluginThemes.map((t) => t.id).join()])
  useGlobalKeys()

  if (!ready) return <div className="boot">openxpy</div>
  if (!projectId) return <><FirstRun /><Dialogs /><ContextMenu /><ProjectSwitcher /><Toast /></>

  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  return (
    <div className="app">
      <TopBar />
      <div className="workbench">
        {showChat && <>
          <div className="pane chat-pane" style={{ width: sizes.chat + (showChatList ? sizes.chatList : 0) }}>
            <ChatPanel />
            <button className="chat-collapse" title={`Hide chat (${hintFor('app.toggleChat')})`} onClick={() => setState({ showChat: false })}><i className="codicon codicon-chevron-left" /></button>
          </div>
          <Splitter dir="v" onDrag={(d, s) => {
            if (s) start.current.chat = getState().sizes.chat
            setState({ sizes: { ...getState().sizes, chat: clamp(start.current.chat + d, 300, window.innerWidth * 0.6) } })
          }} />
        </>}
        {!showChat && (
          <button className="chat-rail" title={`Show chat (${hintFor('app.toggleChat')})`} onClick={() => setState({ showChat: true })}>
            <i className="codicon codicon-chevron-right" /><i className="codicon codicon-comment-discussion" /><span>Chat</span>
          </button>
        )}
        <div className="pane center-pane">
          <div className="editor-wrap"><EditorArea /></div>
          {showBottom && <>
            <Splitter dir="h" onDrag={(d, s) => {
              if (s) start.current.bottom = getState().sizes.bottom
              setState({ sizes: { ...getState().sizes, bottom: clamp(start.current.bottom - d, 100, window.innerHeight * 0.75) } })
            }} />
            <div className="bottom-wrap" style={{ height: sizes.bottom }}><BottomPanel /></div>
          </>}
          {!showBottom && <CollapsedPanelBar />}
        </div>
        {showFiles && <>
          <Splitter dir="v" onDrag={(d, s) => {
            if (s) start.current.files = getState().sizes.files
            setState({ sizes: { ...getState().sizes, files: clamp(start.current.files - d, 200, window.innerWidth * 0.4) } })
          }} />
          <div className="pane files-pane" style={{ width: sizes.files }}><RightPanel /></div>
        </>}
      </div>
      <StatusBar />
      <Dialogs />
      <RunDialogHost />
      <ContextMenu />
      <ProjectSwitcher />
      <Toast />
    </div>
  )
}

function RunDialogHost() {
  const dlg = useStore((s) => s.runDialog)
  // remount per open so the form starts from the chosen config
  return dlg ? <RunDialog key={JSON.stringify(dlg.config?.id || 'new') + (dlg.config?.name || '')} /> : null
}

/** When the bottom panel is closed, keep a slim bar so it's obvious how to bring it back. */
function CollapsedPanelBar() {
  const runs = useStore((s) => s.runs)
  const nRunning = Object.values(runs).filter((r) => r.status === 'running' && r.kind !== 'log').length
  return (
    <div className="panel-collapsed">
      <button className="icon-btn" title="Show panel (Ctrl+J)" onClick={() => setState({ showBottom: true })}><i className="codicon codicon-chevron-up" /></button>
      {PANEL_TOOLS.map((t) => (
        <button key={t.id} className="collapsed-tab" title={t.tip} onClick={() => setState({ showBottom: true, bottomTab: t.id })}>
          <i className={`codicon codicon-${t.icon}`} /> {t.label}{t.id === 'run' && nRunning > 0 && <span className="badge run">{nRunning}</span>}
        </button>
      ))}
    </div>
  )
}

function TopBar() {
  const project = useStore(activeProject)
  const projects = useStore((s) => s.projects)
  const { showChat, showFiles, showBottom } = useStore()
  const theme = useStore((s) => s.settings.theme)
  const mac = useStore((s) => s.platform === 'darwin')
  return (
    <div className={`topbar${mac ? ' mac' : ''}`}>
      <div className="brand">open<span>xpy</span></div>
      <button className="project-switch" title="Switch, open or close projects" onClick={(e) => showProjectMenu(e.currentTarget)}>
        <i className="codicon codicon-repo" /> <b>{project?.name || 'Select project'}</b> <i className="codicon codicon-chevron-down" />
      </button>
      <button className="settings-btn" title={`Settings — models, editor, keyboard shortcuts, theme … (${hintFor('app.settings')})`} onClick={() => setState({ modal: 'settings' })}><i className="codicon codicon-settings-gear" /> Settings</button>
      <span className="spacer drag" />
      <button className="search-trigger" onClick={() => setState({ modal: 'quickOpen' })}>
        <i className="codicon codicon-search" /> Search files and commands <kbd>{mac ? '⌘P' : 'Ctrl+P'}</kbd>
      </button>
      <span className="spacer drag" />
      <RunWidget />
      <button className="icon-btn arch-btn" title="Architecture graph — how the project fits together" onClick={() => openArchitecture()}><i className="codicon codicon-type-hierarchy" /></button>
      <div className="layout-toggles">
        <button className={`icon-btn${showChat ? ' on' : ''}`} title="Toggle chat" onClick={() => setState({ showChat: !showChat })}><i className="codicon codicon-layout-sidebar-left" /></button>
        <button className={`icon-btn${showBottom ? ' on' : ''}`} title="Toggle panel" onClick={() => setState({ showBottom: !showBottom })}><i className="codicon codicon-layout-panel" /></button>
        <button className={`icon-btn${showFiles ? ' on' : ''}`} title="Toggle project files" onClick={() => setState({ showFiles: !showFiles })}><i className="codicon codicon-layout-sidebar-right" /></button>
        <button className="icon-btn" title={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'} onClick={toggleTheme}><i className={`codicon codicon-${theme === 'light' ? 'color-mode' : 'lightbulb'}`} /></button>
      </div>
    </div>
  )
}

function StatusBar() {
  const project = useStore(activeProject)
  const active = useStore((s) => s.activeTab)
  const settings = useStore((s) => s.settings)
  const anyRunning = useStore((s) => Object.values(s.running).some(Boolean))
  const reviewing = useStore((s) => s.reviews.some((r) => r.status === 'running'))
  const [git, setGit] = useState<GitInfo | null>(null)
  const updateReady = useStore((s) => s.update)

  useEffect(() => {
    if (!project) return
    let alive = true
    const load = () => window.api.gitInfo(project.path).then((g) => alive && setGit(g))
    void load()
    const t = setInterval(load, 8000)
    window.addEventListener('focus', load)
    return () => { alive = false; clearInterval(t); window.removeEventListener('focus', load) }
  }, [project?.path])

  const model = settings.providers?.find((p) => p.id === settings.defaultProvider)
  return (
    <div className="statusbar">
      {git?.isRepo && <span className="sb-item" title={git.remote}><i className="codicon codicon-git-branch" /> {git.branch}{git.changed ? ` · ${git.changed} changed` : ''}</span>}
      {anyRunning && <span className="sb-item accent"><i className="codicon codicon-loading codicon-modifier-spin" /> AI working</span>}
      {reviewing && <span className="sb-item clickable" onClick={() => setState({ showBottom: true, bottomTab: 'reviews' })}><i className="codicon codicon-checklist" /> Reviewing…</span>}
      <span className="spacer" />
      <LspStatusItem />
      {active && !/^(sql|api|diff|arch|flow):/.test(active) && <span className="sb-item">{active.split('.').pop()?.toUpperCase()}</span>}
      {updateReady && <span className="sb-item clickable accent" onClick={() => window.api.installUpdate()} title="A new version is downloaded — restart to use it"><i className="codicon codicon-debug-restart" /> Update {updateReady.version} ready — restart</span>}
      <span className="sb-item clickable" onClick={() => setState({ modal: 'settings' })} title="Agent permission mode">
        <i className={`codicon codicon-${settings.agentMode === 'full' ? 'unlock' : 'shield'}`} /> {settings.agentMode === 'full' ? 'Full access' : 'Sandboxed'}
      </span>
      <span className="sb-item clickable" onClick={() => setState({ modal: 'settings' })}><i className="codicon codicon-hubot" /> {model?.name}</span>
    </div>
  )
}

function FirstRun() {
  const recent = useStore((s) => s.projects)
  return (
    <div className="first-run">
      {recent.length > 0 && (
        <div className="recent-projects">
          <div className="recent-head">Recent projects</div>
          {[...recent].sort((a, b) => b.addedAt - a.addedAt).slice(0, 8).map((p) => (
            <button key={p.id} className="recent-row" title={p.path} onClick={() => askWhereToOpen(p.id)}>
              <i className="codicon codicon-repo" /><b>{p.name}</b><span>{p.path}</span>
            </button>
          ))}
        </div>
      )}
      <div className="welcome-logo big">open<span>xpy</span></div>
      <p className="welcome-sub">The AI-first IDE. Chat with your codebase on the left, a real IDE on the right — and they work together.</p>
      <div className="first-actions">
        <button className="big-choice" onClick={() => addProjectFromFolder()}>
          <i className="codicon codicon-folder-opened" />
          <div><b>Open a project folder</b><small>Python, Java, Kotlin, Node … detected automatically</small></div>
        </button>
        <button className="big-choice" onClick={() => setState({ modal: 'addProject' })}>
          <i className="codicon codicon-repo-clone" />
          <div><b>Clone from GitHub / Bitbucket</b><small>Paste a repository URL</small></div>
        </button>
        <button className="big-choice" onClick={() => setState({ modal: 'settings' })}>
          <i className="codicon codicon-hubot" />
          <div><b>Connect your model</b><small>Claude Code CLI by default · any API or CLI</small></div>
        </button>
      </div>
    </div>
  )
}

/** App-wide shortcuts. Keys come from keys.ts (user-configurable); inside the code editor, editor shortcuts win. */
function useGlobalKeys(): void {
  useEffect(() => {
    const focusChat = () => { setState({ showChat: true }); setTimeout(() => (document.querySelector('.composer textarea') as HTMLTextAreaElement | null)?.focus(), 0) }
    const debugLive = () => { const ses = activeSession(); return !!ses && ses.status !== 'ended' }
    const actions: Record<string, () => boolean | void> = {
      'app.quickOpen': () => setState({ modal: 'quickOpen' }),
      'app.commandPalette': () => setState({ modal: 'commands' }),
      'app.searchInFiles': () => setState({ showFiles: true, rightTab: 'search' }),
      'app.settings': () => setState({ modal: 'settings' }),
      'app.toggleTheme': () => toggleTheme(),
      'app.save': () => { if (!getState().activeTab) return false; void saveActive() },
      'app.toggleChat': () => setState({ showChat: !getState().showChat }),
      'app.toggleFiles': () => setState({ showFiles: !getState().showFiles }),
      'app.togglePanel': () => setState({ showBottom: !getState().showBottom }),
      'app.terminal': () => setState({ showBottom: true, bottomTab: 'terminal' }),
      'app.focusChat': focusChat,
      'app.newChat': () => { void newChat(); focusChat() },
      'debug.start': () => {
        const ses = activeSession()
        if (debugLive()) { if (ses!.status === 'stopped') debugControl('continue'); return }
        const st = getState()
        const cfg = st.runConfigs.find((c) => c.id === st.activeRun && c.debug) || st.runConfigs.find((c) => c.primary && c.debug) || st.runConfigs.find((c) => c.debug)
        if (!cfg) return false
        void startDebug(cfg)
      },
      'debug.stop': () => { if (!debugLive()) return false; debugControl('stop') },
      'debug.restart': () => { if (!debugLive()) return false; debugControl('restart') },
      'debug.pause': () => { if (!debugLive()) return false; debugControl('pause') },
      'debug.stepOver': () => { if (!debugLive()) return false; debugControl('next') },
      'debug.stepInto': () => { if (!debugLive()) return false; debugControl('stepIn') },
      'debug.stepOut': () => { if (!debugLive()) return false; debugControl('stepOut') }
    }
    const onKey = (e: KeyboardEvent) => {
      if (getState().capturingKey) return // Settings → Keyboard shortcuts is recording a key
      const key = keyFromEvent(e)
      if (!key) return
      const inEditor = !!(e.target as HTMLElement).closest?.('.monaco-editor')
      // the code editor handles its own shortcuts (and plain typing)
      if (inEditor) {
        const ec = commandsForKey(key, 'editor')
        // our own editor commands run here; Monaco's built-in ones are bound inside Monaco (keys.ts applyKeybindings)
        const ours = ec.find((c) => c.id.startsWith('openxpy.'))
        if (ours) { e.preventDefault(); e.stopPropagation(); runEditorAction(ours.id); return }
        if (ec.length) return
      }
      const cmd = commandsForKey(key, 'app')[0]
      if (!cmd) return
      // plain typing keys in text fields are never shortcuts
      if (!/^(Mod|Ctrl|Alt)\+|^F\d|^Shift\+F\d/.test(key) && (e.target as HTMLElement).closest?.('input, textarea, [contenteditable]')) return
      const handled = actions[cmd.id]?.()
      if (handled === false) return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}
