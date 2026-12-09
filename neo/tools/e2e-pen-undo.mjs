/**
 * 绘制中的 Ctrl+Z / Ctrl+Y + Ctrl 射线 —— CDP 真浏览器验证（手动跑）
 *
 * 跑法（**先起 dev server**）：
 *   npm run dev -- --port 5273 --strictPort
 *   node tools/e2e-pen-undo.mjs
 *
 * 覆盖（2026-12-04 用户定的两条）：
 * 1. 草稿里 `Ctrl+Z` = 退一步（与右键同一动作），**不动**全局历史；
 * 2. 没有草稿时 `Ctrl+Z` / `Ctrl+Y` = 全局撤销 / 重做；草稿里 `Ctrl+Y` 不复活旧路；
 * 3. 按住 `Ctrl` 时草稿层出现 24 条 15° 射线（B-4 诊断）。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = process.env.NEO_E2E_OUT ? resolve(process.env.NEO_E2E_OUT) : resolve(HERE, '../docs/changes/images')
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = process.env.NEO_BASE || 'http://localhost:5273/'
const PORT = Number(process.env.CDP_PORT || 9336)

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitJson(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url)
      if (res.ok) return await res.json()
    } catch {
      /* 等 */
    }
    await sleep(150)
  }
  throw new Error(`等不到 ${url}`)
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-pen-'))
  const chrome = spawn(
    CHROME,
    ['--headless=new', '--disable-gpu', '--disable-extensions', '--hide-scrollbars', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1200,800', 'about:blank'],
    { stdio: 'ignore' },
  )
  let ws = null
  const pageErrors = []
  try {
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`)
    const page = list.find((item) => item.type === 'page')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })
    let seq = 0
    const pending = new Map()
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve: res, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) reject(new Error(msg.error.message))
        else res(msg.result)
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params?.exceptionDetails?.exception?.description ?? 'exception')
    })
    const cdp = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { resolve: res, reject: rej }); ws.send(JSON.stringify({ id, method, params })) })
    const evalJs = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result?.value
    }
    const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    const key = async (k, code, vk, mod = 0, keepDown = false) => {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod })
      if (!keepDown) await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod })
      await sleep(160)
    }
    const click = async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await sleep(90) }
    const status = () => evalJs(`(() => { const s = window.__neo.store.getState(); const st = window.__neo.tools.status(); return { roads: s.project.roads.length, canUndo: s.canUndo, canRedo: s.canRedo, draft: st.draft, hint: st.hint } })()`)
    const projectRef = () => evalJs(`JSON.stringify(window.__neo.store.getState().project)`)

    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    await cdp('Page.navigate', { url: `${BASE}?fixture=004-roundabout&debug=1` })
    for (let i = 0; i < 100; i++) {
      if (await evalJs('!!(window.__neo && window.__neo.project)')) break
      await sleep(100)
    }
    await evalJs(`window.__neo.tools.activate('pen'); true`)
    await sleep(120)

    // ① 提交一条路 → 新草稿 3 点 → Ctrl+Z 三次
    await click(400, 300); await click(500, 300); await click(600, 300)
    await key('Enter', 'Enter', 13)
    let s = await status()
    check('① 提交后 roads +1', s.roads === 6, `roads=${s.roads}`)
    const committed = await projectRef()

    await click(400, 400); await click(500, 400); await click(600, 400)
    s = await status()
    check('① 新草稿 3 点', s.draft?.nodes === 3, JSON.stringify(s.draft))

    await key('z', 'KeyZ', 90, 2)
    s = await status()
    check('① Ctrl+Z 退一步：3 → 2 点', s.draft?.nodes === 2, `nodes=${s.draft?.nodes}`)
    check('① 全局历史没动（已提交那条还在、project 内容不变）', s.roads === 6 && (await projectRef()) === committed, `roads=${s.roads}`)

    await key('z', 'KeyZ', 90, 2)
    await key('z', 'KeyZ', 90, 2)
    s = await status()
    check('① 退到空 → 草稿退出（draft = null）', s.draft === null, JSON.stringify(s.draft))

    // ② 草稿里 Ctrl+Y 不复活旧路
    await evalJs(`window.__neo.store.undo()`)
    await sleep(120)
    s = await status()
    check('② 无草稿时全局撤销：roads 6 → 5', s.roads === 5 && s.canRedo === true, `roads=${s.roads}`)
    await click(400, 450); await click(500, 450)
    const beforeY = await projectRef()
    await key('y', 'KeyY', 89, 2)
    check('② 草稿里 Ctrl+Y 不做全局重做', (await projectRef()) === beforeY && (await status()).draft?.nodes === 2, (await status()).hint)
    await key('Escape', 'Escape', 27)
    await key('y', 'KeyY', 89, 2)
    s = await status()
    check('② 退出草稿后 Ctrl+Y 全局重做：roads 5 → 6', s.roads === 6, `roads=${s.roads}`)

    // ③ 按住 Ctrl → 24 条射线
    await click(400, 550); await click(500, 550)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 620, y: 480, button: 'none', buttons: 0 })
    await sleep(80)
    await key('Control', 'ControlLeft', 17, 2, true)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 640, y: 470, button: 'none', buttons: 0 })
    await sleep(200)
    const rayCount = await evalJs(`(window.__neo.getScene()?.decorations ?? []).filter((i) => String(i.key).startsWith('deco:ray:')).length`)
    check('③ Ctrl 按住 + 有草稿 → 24 条 15° 射线', rayCount === 24, `rays=${rayCount}`)
    const shot = await cdp('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, 'pen-ctrl-rays.png'), Buffer.from(shot.data, 'base64'))
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 })
    await sleep(150)
    const after = await evalJs(`(window.__neo.getScene()?.decorations ?? []).filter((i) => String(i.key).startsWith('deco:ray:')).length`)
    check('③ 松开 Ctrl → 射线消失', after === 0, `rays=${after}`)

    check('④ 页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))

    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`)
    if (failed.length) process.exitCode = 1
  } finally {
    try { ws?.close() } catch { /* 忽略 */ }
    chrome.kill()
  }
}

main().catch((err) => { console.error(err); process.exit(1) })
