// Dev tool: drive a running openxpy window over the Chrome DevTools Protocol.
// Start the app with:  npx electron . --remote-debugging-port=9333
// Usage: node --experimental-websocket scripts/cdp.mjs eval "<js>" | shot <file.png> | wait <ms>  (steps can be chained)
const port = process.env.CDP_PORT || 9333
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
if (!page) { console.error('no page target'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
const call = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
// the window is usually not the OS foreground window during tests; pretend it is so editors accept typing
await call('Emulation.setFocusEmulationEnabled', { enabled: true })
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i += 2) {
  const [cmd, arg] = [args[i], args[i + 1]]
  if (cmd === 'eval') {
    const r = await call('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
    console.log(JSON.stringify(r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description ?? r.result, null, 1))
  } else if (cmd === 'shot') {
    const r = await call('Page.captureScreenshot', { format: 'png' })
    const fs = await import('node:fs')
    fs.writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
    console.log('saved', arg)
  } else if (cmd === 'wait') await new Promise((r) => setTimeout(r, Number(arg)))
  else if (cmd === 'type') await call('Input.insertText', { text: arg })
  else if (cmd === 'selectall') {
    // Ctrl+A in the focused element (arg is ignored)
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
  }
}
ws.close()
