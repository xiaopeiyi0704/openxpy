import { useStore, startRun, stopRun, showMenu, setState, activeProject, startDebug, type MenuItem } from '../store'
import type { LspStatus, RunConfig } from '@shared/types'
import { lspLangOf } from '../lsp'

/** IntelliJ-style run control in the top bar: one obvious ▶ for the project's main thing. */
export function RunWidget() {
  const configs = useStore((s) => s.runConfigs)
  const runs = useStore((s) => s.runs)
  const active = useStore((s) => s.activeRun)
  const chosen = configs.find((c) => c.id === active && c.group !== 'Setup') || configs.find((c) => c.primary) || configs.find((c) => c.group !== 'Setup') || configs[0]
  const setup = configs.filter((c) => c.group === 'Setup' && runs[c.id]?.status !== 'exited')
  const running = chosen ? runs[chosen.id]?.status === 'running' : false
  const anyRunning = Object.values(runs).filter((r) => r.status === 'running' && r.kind !== 'log')

  const menu = (e: React.MouseEvent) => {
    const items: MenuItem[] = []
    const add = (c: RunConfig) => items.push({
      label: c.name, hint: runs[c.id]?.status === 'running' ? '● running' : c.group, icon: c.group === 'Setup' ? 'cloud-download' : c.kind === 'service' ? 'play-circle' : 'run',
      action: () => { setState({ activeRun: c.id }); void startRun(c) }
    })
    setup.forEach(add)
    if (setup.length) items.push({ separator: true, label: '' })
    configs.filter((c) => c.group !== 'Setup' && ['Run', 'Custom', 'Build', 'Test'].includes(c.group)).slice(0, 14).forEach(add)
    items.push({ separator: true, label: '' })
    if (anyRunning.length) items.push({ label: `Stop all (${anyRunning.length})`, icon: 'debug-stop', danger: true, action: () => anyRunning.forEach((r) => stopRun(r.id)) })
    items.push({ label: 'Add command…', icon: 'add', action: () => setState({ runDialog: {} }) })
    items.push({ label: 'Show Run panel', icon: 'layout-panel', action: () => setState({ showBottom: true, bottomTab: 'run' }) })
    showMenu(e, items)
  }

  if (!configs.length) {
    return <button className="run-widget empty" onClick={() => setState({ runDialog: {} })} title="Tell openxpy how to run this project"><i className="codicon codicon-play" /> Add run command</button>
  }
  return (
    <div className="run-widget">
      {setup.length > 0 && (
        <button className="run-setup" title={`Setup needed: ${setup.map((c) => c.name).join(', ')}`} onClick={() => { setState({ activeRun: setup[0].id }); void startRun(setup[0]) }}>
          <i className="codicon codicon-cloud-download" /> Setup
        </button>
      )}
      <button className="run-pick" onClick={menu} title="Choose what to run">
        {running && <span className="run-dot running" />}
        <span>{chosen?.name}</span>
        <i className="codicon codicon-chevron-down" />
      </button>
      {running ? (
        <>
          <button className="icon-btn" title="Restart" onClick={() => chosen && startRun(chosen)}><i className="codicon codicon-debug-restart" /></button>
          <button className="icon-btn stop" title="Stop" onClick={() => chosen && stopRun(chosen.id)}><i className="codicon codicon-debug-stop" /></button>
        </>
      ) : (
        <>
          <button className="icon-btn play" title={`Run ${chosen?.name}`} onClick={() => chosen && startRun(chosen)}><i className="codicon codicon-play" /></button>
          {chosen?.debug && <button className="icon-btn bug" title={`Debug ${chosen.name} (F5)`} onClick={() => startDebug(chosen)}><i className="codicon codicon-debug-alt" /></button>}
        </>
      )}
    </div>
  )
}

const LANG_NAME = { python: 'Python', typescript: 'TypeScript/JS', java: 'Java', kotlin: 'Kotlin' }

export function useLspStatusFor(file: string | null): LspStatus | null {
  const project = useStore(activeProject)
  const map = useStore((s) => s.lspStatus)
  if (!file || !project) return null
  const lang = lspLangOf(file)
  if (!lang) return null
  return map[`${project.path}|${lang}`] || { root: project.path, lang, state: 'starting' }
}

/** Status-bar item for the active file's language server. */
export function LspStatusItem() {
  const active = useStore((s) => s.activeTab)
  const st = useLspStatusFor(active)
  if (!st) return null
  const name = LANG_NAME[st.lang]
  const icon = st.state === 'ready' ? 'pass' : st.state === 'error' || st.state === 'needs-setup' ? 'warning' : 'loading codicon-modifier-spin'
  const label = st.state === 'ready' ? name : st.state === 'indexing' ? `${name}: indexing${st.progress != null ? ` ${st.progress}%` : ''}` : st.state === 'installing' ? `${name}: setting up${st.progress != null ? ` ${st.progress}%` : ''}` : st.state === 'needs-setup' ? `${name}: set up` : st.state === 'error' ? `${name}: stopped` : `${name}: starting`
  return (
    <span className={`sb-item clickable lsp ${st.state}`} title={st.message || `${name} language support: ${st.state}. Click for options.`}
      onClick={(e) => showMenu(e, [
        ...(st.state === 'needs-setup' ? [{ label: `Set up ${name} support`, icon: 'cloud-download', action: () => window.api.lspSetup(st.root, st.lang) }] : []),
        { label: `Restart ${name} language server`, icon: 'debug-restart', action: () => window.api.lspRestart(st.root, st.lang) }
      ])}>
      <i className={`codicon codicon-${icon}`} /> {label}
    </span>
  )
}

/** Banner on top of the editor when the language of the open file needs a one-click setup. */
export function LspBanner() {
  const active = useStore((s) => s.activeTab)
  const st = useLspStatusFor(active)
  if (!st || !['needs-setup', 'installing', 'error'].includes(st.state)) return null
  const name = LANG_NAME[st.lang]
  return (
    <div className={`lsp-banner ${st.state}`}>
      <i className={`codicon codicon-${st.state === 'installing' ? 'loading codicon-modifier-spin' : 'info'}`} />
      <span>
        {st.state === 'needs-setup' && <><b>Turn on smart {name} features</b> — autocomplete, go to definition, find usages, call hierarchy, errors as you type. {st.message}</>}
        {st.state === 'installing' && <>{st.message || `Setting up ${name}…`}</>}
        {st.state === 'error' && <>{name} language server stopped. {st.message}</>}
      </span>
      {st.state === 'installing' && st.progress != null && <span className="progress"><span style={{ width: `${st.progress}%` }} /></span>}
      <span className="spacer" />
      {st.state === 'needs-setup' && <button className="btn small primary" onClick={() => window.api.lspSetup(st.root, st.lang)}><i className="codicon codicon-cloud-download" /> Set up {name}</button>}
      {st.state === 'error' && <button className="btn small" onClick={() => window.api.lspRestart(st.root, st.lang)}><i className="codicon codicon-debug-restart" /> Restart</button>}
    </div>
  )
}
