import { createRoot } from 'react-dom/client'
import '@vscode/codicons/dist/codicon.css'
import './styles.css'
import { setModelHook } from './monaco'
import { installLsp, lspTrack } from './lsp'
import { installDebugHover } from './debugEditor'
import { App } from './App'
import { boot } from './store'

setModelHook(lspTrack)
installLsp()
installDebugHover()
void boot()
createRoot(document.getElementById('root')!).render(<App />)

// Automation / debugging handle (used by scripts/cdp.mjs UI tests).
import * as storeApi from './store'
;(window as unknown as { openxpy: unknown }).openxpy = storeApi
