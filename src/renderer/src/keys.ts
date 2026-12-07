// Keyboard shortcuts: one list of commands with default keys; users override any of them in Settings → Keyboard shortcuts
// (stored as settings.keybindings { commandId: 'Mod+Shift+K' | '' }). "Mod" is Ctrl on Windows/Linux and ⌘ on macOS.
import { monaco } from './monaco'

export type KeyScope = 'app' | 'editor'
export interface KeyCommand {
  id: string
  label: string
  group: string
  key: string
  scope: KeyScope
}

export const KEY_COMMANDS: KeyCommand[] = [
  // general
  { id: 'app.quickOpen', label: 'Go to file', group: 'General', key: 'Mod+P', scope: 'app' },
  { id: 'app.commandPalette', label: 'Command palette', group: 'General', key: 'Mod+Shift+P', scope: 'app' },
  { id: 'app.searchInFiles', label: 'Search in all files', group: 'General', key: 'Mod+Shift+F', scope: 'app' },
  { id: 'app.settings', label: 'Settings', group: 'General', key: 'Mod+,', scope: 'app' },
  { id: 'app.toggleTheme', label: 'Switch light / dark theme', group: 'General', key: '', scope: 'app' },
  { id: 'app.save', label: 'Save file', group: 'General', key: 'Mod+S', scope: 'app' },
  // layout
  { id: 'app.toggleChat', label: 'Show / hide chat', group: 'Layout', key: 'Mod+Alt+B', scope: 'app' },
  { id: 'app.toggleFiles', label: 'Show / hide right sidebar', group: 'Layout', key: 'Mod+B', scope: 'app' },
  { id: 'app.togglePanel', label: 'Show / hide bottom panel', group: 'Layout', key: 'Mod+J', scope: 'app' },
  { id: 'app.terminal', label: 'Open terminal', group: 'Layout', key: 'Mod+`', scope: 'app' },
  // chat
  { id: 'app.focusChat', label: 'Focus the chat box', group: 'Chat', key: 'Mod+L', scope: 'app' },
  { id: 'app.newChat', label: 'New chat', group: 'Chat', key: 'Mod+Alt+N', scope: 'app' },
  { id: 'openxpy.ask', label: 'Ask AI about the selection', group: 'Chat', key: 'Mod+L', scope: 'editor' },
  // code navigation
  { id: 'editor.action.revealDefinition', label: 'Go to definition', group: 'Code', key: 'F12', scope: 'editor' },
  { id: 'editor.action.peekDefinition', label: 'Peek definition', group: 'Code', key: 'Alt+F12', scope: 'editor' },
  { id: 'editor.action.goToReferences', label: 'Go to references', group: 'Code', key: 'Shift+F12', scope: 'editor' },
  { id: 'editor.action.goToImplementation', label: 'Go to implementations', group: 'Code', key: 'Mod+F12', scope: 'editor' },
  { id: 'editor.action.quickOutline', label: 'Go to symbol in file', group: 'Code', key: 'Mod+Shift+O', scope: 'editor' },
  { id: 'openxpy.callHierarchy', label: 'Who calls this', group: 'Code', key: 'Mod+Alt+H', scope: 'editor' },
  // editing
  { id: 'editor.action.rename', label: 'Rename symbol', group: 'Editing', key: 'F2', scope: 'editor' },
  { id: 'editor.action.changeAll', label: 'Change all occurrences', group: 'Editing', key: 'Mod+F2', scope: 'editor' },
  { id: 'editor.action.quickFix', label: 'Quick fix', group: 'Editing', key: 'Mod+.', scope: 'editor' },
  { id: 'editor.action.formatDocument', label: 'Format document', group: 'Editing', key: 'Shift+Alt+F', scope: 'editor' },
  { id: 'editor.action.commentLine', label: 'Comment / uncomment line', group: 'Editing', key: 'Mod+/', scope: 'editor' },
  { id: 'editor.action.copyLinesDownAction', label: 'Duplicate line', group: 'Editing', key: 'Shift+Alt+Down', scope: 'editor' },
  { id: 'editor.action.deleteLines', label: 'Delete line', group: 'Editing', key: 'Mod+Shift+K', scope: 'editor' },
  // run & debug
  { id: 'debug.start', label: 'Start debugging / continue', group: 'Run & debug', key: 'F5', scope: 'app' },
  { id: 'debug.stop', label: 'Stop debugging', group: 'Run & debug', key: 'Shift+F5', scope: 'app' },
  { id: 'debug.restart', label: 'Restart debugging', group: 'Run & debug', key: 'Mod+Shift+F5', scope: 'app' },
  { id: 'debug.pause', label: 'Pause', group: 'Run & debug', key: 'F6', scope: 'app' },
  { id: 'debug.stepOver', label: 'Step over', group: 'Run & debug', key: 'F10', scope: 'app' },
  { id: 'debug.stepInto', label: 'Step into', group: 'Run & debug', key: 'F11', scope: 'app' },
  { id: 'debug.stepOut', label: 'Step out', group: 'Run & debug', key: 'Shift+F11', scope: 'app' }
]

const isMac = () => navigator.platform.toLowerCase().includes('mac')
let overrides: Record<string, string> = {}

/** The key currently bound to a command ('' = none). */
export function keyFor(id: string): string {
  if (id in overrides) return overrides[id]
  return KEY_COMMANDS.find((c) => c.id === id)?.key || ''
}
/** "Mod+Shift+P" → "Ctrl+Shift+P" / "⌘⇧P" */
export function keyLabel(key: string): string {
  if (!key) return ''
  if (!isMac()) return key.replace(/\bMod\b/g, 'Ctrl')
  return key.replace(/\bMod\+/g, '⌘').replace(/\bCtrl\+/g, '⌃').replace(/\bAlt\+/g, '⌥').replace(/\bShift\+/g, '⇧')
}
export const hintFor = (id: string) => keyLabel(keyFor(id))

// ---------- keyboard event → key string ----------
const CODE_NAMES: Record<string, string> = {
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert'
}
export function keyFromEvent(e: KeyboardEvent): string | null {
  const c = e.code
  let k: string | undefined
  if (/^Key[A-Z]$/.test(c)) k = c.slice(3)
  else if (/^Digit\d$/.test(c)) k = c.slice(5)
  else if (/^F\d{1,2}$/.test(c)) k = c
  else if (/^Numpad\d$/.test(c)) k = c.slice(6)
  else k = CODE_NAMES[c]
  if (!k) return null // a lone modifier or an unknown key
  const mac = isMac()
  const parts: string[] = []
  if (mac ? e.metaKey : e.ctrlKey) parts.push('Mod')
  if (mac && e.ctrlKey) parts.push('Ctrl')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  parts.push(k)
  return parts.join('+')
}

/** Commands bound to this key (optionally only one scope). */
export function commandsForKey(key: string, scope?: KeyScope): KeyCommand[] {
  return KEY_COMMANDS.filter((c) => (!scope || c.scope === scope) && keyFor(c.id) === key)
}

// ---------- Monaco: editor commands follow the user's bindings ----------
const MONACO_KEYS: Record<string, number> = {
  '`': monaco.KeyCode.Backquote, '-': monaco.KeyCode.Minus, '=': monaco.KeyCode.Equal, '[': monaco.KeyCode.BracketLeft, ']': monaco.KeyCode.BracketRight,
  '\\': monaco.KeyCode.Backslash, ';': monaco.KeyCode.Semicolon, "'": monaco.KeyCode.Quote, ',': monaco.KeyCode.Comma, '.': monaco.KeyCode.Period, '/': monaco.KeyCode.Slash,
  Space: monaco.KeyCode.Space, Enter: monaco.KeyCode.Enter, Tab: monaco.KeyCode.Tab, Escape: monaco.KeyCode.Escape, Backspace: monaco.KeyCode.Backspace, Delete: monaco.KeyCode.Delete,
  Up: monaco.KeyCode.UpArrow, Down: monaco.KeyCode.DownArrow, Left: monaco.KeyCode.LeftArrow, Right: monaco.KeyCode.RightArrow,
  Home: monaco.KeyCode.Home, End: monaco.KeyCode.End, PageUp: monaco.KeyCode.PageUp, PageDown: monaco.KeyCode.PageDown, Insert: monaco.KeyCode.Insert
}
function toMonaco(key: string): number | null {
  if (!key) return null
  const parts = key.split('+')
  const k = parts.pop()!
  let code: number | undefined
  if (/^[A-Z]$/.test(k)) code = (monaco.KeyCode as unknown as Record<string, number>)[`Key${k}`]
  else if (/^\d$/.test(k)) code = (monaco.KeyCode as unknown as Record<string, number>)[`Digit${k}`]
  else if (/^F\d{1,2}$/.test(k)) code = (monaco.KeyCode as unknown as Record<string, number>)[k]
  else code = MONACO_KEYS[k]
  if (code === undefined) return null
  let mods = 0
  for (const p of parts) {
    if (p === 'Mod') mods |= monaco.KeyMod.CtrlCmd
    else if (p === 'Ctrl') mods |= monaco.KeyMod.WinCtrl
    else if (p === 'Alt') mods |= monaco.KeyMod.Alt
    else if (p === 'Shift') mods |= monaco.KeyMod.Shift
  }
  return mods | code
}

let rules: monaco.IDisposable | null = null
/** Apply the user's shortcuts (call on start and whenever settings change). */
export function applyKeybindings(user: Record<string, string> | undefined): void {
  overrides = { ...(user || {}) }
  rules?.dispose()
  const list: monaco.editor.IKeybindingRule[] = []
  // openxpy.* editor commands are dispatched by the app's key handler; only Monaco's built-ins are (re)bound here
  for (const c of KEY_COMMANDS.filter((x) => x.scope === 'editor' && !x.id.startsWith('openxpy.'))) {
    const def = toMonaco(c.key)
    const cur = toMonaco(keyFor(c.id))
    if (def !== null && def !== cur) list.push({ keybinding: def, command: `-${c.id}` })
    if (cur !== null && cur !== def) list.push({ keybinding: cur, command: c.id })
  }
  rules = monaco.editor.addKeybindingRules(list)
}
