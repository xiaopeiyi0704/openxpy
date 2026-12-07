// File-type icons from codicons, tinted by language.
const MAP: Record<string, [string, string]> = {
  py: ['symbol-method', '#4b8bbe'], java: ['coffee', '#e76f00'], kt: ['symbol-class', '#a97bff'], kts: ['symbol-class', '#a97bff'],
  js: ['symbol-variable', '#e8d44d'], mjs: ['symbol-variable', '#e8d44d'], cjs: ['symbol-variable', '#e8d44d'], jsx: ['symbol-variable', '#61dafb'],
  ts: ['symbol-variable', '#3178c6'], tsx: ['symbol-variable', '#61dafb'], json: ['json', '#cbcb41'], md: ['markdown', '#519aba'],
  html: ['code', '#e44d26'], css: ['symbol-color', '#42a5f5'], scss: ['symbol-color', '#f06292'], xml: ['code', '#e37933'],
  yml: ['settings', '#a074c4'], yaml: ['settings', '#a074c4'], toml: ['settings', '#a074c4'], sql: ['database', '#dad8d8'],
  sh: ['terminal', '#89e051'], ps1: ['terminal', '#5391fe'], go: ['symbol-structure', '#00add8'], rs: ['symbol-structure', '#dea584'],
  gradle: ['tools', '#02303a'], png: ['file-media', '#a074c4'], jpg: ['file-media', '#a074c4'], svg: ['file-media', '#ffb13b'],
  lock: ['lock', '#8a8a8a'], env: ['key', '#e5c07b'], txt: ['file', '#9da5b4'], log: ['output', '#9da5b4']
}

export function fileIcon(name: string) {
  const base = name.split(/[\\/]/).pop()!.toLowerCase()
  let key = base.includes('.') ? base.split('.').pop()! : ''
  if (base === 'pom.xml') return <i className="codicon codicon-package tree-icon" style={{ color: '#c2185b' }} />
  if (base === 'dockerfile') return <i className="codicon codicon-vm tree-icon" style={{ color: '#2496ed' }} />
  if (base.startsWith('.env')) key = 'env'
  const [icon, color] = MAP[key] || ['file', '#9da5b4']
  return <i className={`codicon codicon-${icon} tree-icon`} style={{ color }} />
}

/** Theme toggle icons: the sun shows in dark mode (click → light), the moon in light mode (click → dark). */
export function SunIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
    </svg>
  )
}
export function MoonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z" />
    </svg>
  )
}
