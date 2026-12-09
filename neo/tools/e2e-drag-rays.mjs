/**
 * 拖节点 + `Ctrl` = 从"上一个点"放射的 15° 直线 —— CDP 真浏览器验证（手动跑）
 *
 * 跑法（**先起 dev server**）：
 *   npm run dev -- --port 5273 --strictPort
 *   node tools/e2e-drag-rays.mjs
 *
 * 断言：
 * 1. 拖端点 + Ctrl → 落点**落在**"上一个点"发出的 15° 射线上（角度 mod 15° ≈ 0）；
 * 2. 不按 Ctrl 时不受约束；
 * 3. 按住 Ctrl 的拖动过程中，overlay 有 24 条射线，原点 = 上一个点；
 * 4. 截图 `docs/changes/images/drag-ctrl-rays.png`。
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
const PORT = Number(process.env.CDP_PORT || 9337)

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
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-drag-'))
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
    const mouse = (type, x, y, mod = 0) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, modifiers: mod })
    const key = async (k, code, vk, mod = 0, keepDown = false) => {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod })
      if (!keepDown) await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mod })
      await sleep(120)
    }

    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    await cdp('Page.navigate', { url: `${BASE}?fixture=004-roundabout&debug=1` })
    for (let i = 0; i < 100; i++) {
      if (await evalJs('!!(window.__neo && window.__neo.project)')) break
      await sleep(100)
    }

    // 造一条 3 点路：(2,3) (5,3) (7,4)；选中端点 #2
    await evalJs(`(() => {
      const base = window.__neo.project.roads[0]
      const nodes = [[2,3],[5,3],[7,4]].map(([x,y]) => [x,y,0,x,y,x,y]).flat()
      window.__neo.store.dispatch({ id:'e2e-setup', label:'e2e-setup', apply: (p) => ({ ...p, roads: [{ ...base, id: 'road_test', points: nodes, closed: false, spans: [], styleRanges: [] }], junctions: [], pins: [] }) })
      const entry = { kind: 'road', id: 'road_test', type: 'node', node: 2 }
      window.__neo.store.setSelection({ level: 'sub', entries: [entry], active: entry })
      return true
    })()`)
    await sleep(150)

    const screenOf = (x, y) => evalJs(`(() => {
      const v = window.__neo.getView(); const rect = document.getElementById('map').getBoundingClientRect()
      return { x: rect.left + (${x} - v.baseX) * v.scale + v.offsetX, y: rect.top + (${y} - v.baseY) * v.scale + v.offsetY }
    })()`)

    const p0 = await screenOf(7, 4)
    const p1 = await screenOf(7.5, 5)
    // 规范 §0.1：Ctrl **按下时**是框选入口 → 先按下左键开始拖节点，再按住 Ctrl（拖动中 = 15° 固定）
    await mouse('mouseMoved', p0.x, p0.y)
    await mouse('mousePressed', p0.x, p0.y)
    await mouse('mouseMoved', p0.x + 6, p0.y + 2, 0) // 先过 4px 死区，确定这是拖动
    await key('Control', 'ControlLeft', 17, 2, true)
    for (let i = 1; i <= 6; i++) {
      await mouse('mouseMoved', p0.x + ((p1.x - p0.x) * i) / 6, p0.y + ((p1.y - p0.y) * i) / 6, 2)
      await sleep(30)
    }
    await sleep(200)

    const during = await evalJs(`(() => {
      const rays = (window.__neo.getScene()?.decorations ?? []).filter((i) => String(i.key).startsWith('deco:ray:'))
      const road = window.__neo.project.roads.find((r) => r.id === 'road_test')
      const prev = { x: road.points[7], y: road.points[8] }
      const p = { x: road.points[14], y: road.points[15] }
      const angle = Math.atan2(p.y - prev.y, p.x - prev.x) * 180 / Math.PI
      return { rays: rays.length, origin: { x: rays[0]?.geometry.points[0], y: rays[0]?.geometry.points[1] }, prev, p, angle }
    })()`)
    check('① 拖动中按住 Ctrl → 24 条射线', during.rays === 24, `rays=${during.rays}`)
    check('① 射线原点 = 上一个点 (5,3)', Math.abs(during.origin.x - 5) < 1e-6 && Math.abs(during.origin.y - 3) < 1e-6, JSON.stringify(during.origin))
    const mod = ((during.angle % 15) + 15) % 15
    check('① 落点落在 15° 射线上（角度 mod 15 ≈ 0）', Math.min(mod, 15 - mod) < 0.05, `angle=${during.angle.toFixed(3)}°`)

    const shot = await cdp('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, 'drag-ctrl-rays.png'), Buffer.from(shot.data, 'base64'))

    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', code: 'ControlLeft', windowsVirtualKeyCode: 17, modifiers: 0 })
    await mouse('mouseReleased', p1.x, p1.y)
    await sleep(150)

    // ② 不按 Ctrl 的同一手势不受约束（先重造一条同样的路，节点回到 (7,4)）
    await evalJs(`(() => {
      const base = window.__neo.project.roads[0]
      const nodes = [[2,3],[5,3],[7,4]].map(([x,y]) => [x,y,0,x,y,x,y]).flat()
      window.__neo.store.dispatch({ id:'e2e-reset', label:'e2e-reset', apply: (p) => ({ ...p, roads: [{ ...base, id: 'road_test', points: nodes, closed: false, spans: [], styleRanges: [] }], junctions: [], pins: [] }) })
      const entry = { kind: 'road', id: 'road_test', type: 'node', node: 2 }
      window.__neo.store.setSelection({ level: 'sub', entries: [entry], active: entry })
      return true
    })()`)
    await sleep(120)
    const p2 = await screenOf(7, 4)
    const p3 = await screenOf(7.5, 5)
    await mouse('mouseMoved', p2.x, p2.y)
    await mouse('mousePressed', p2.x, p2.y)
    for (let i = 1; i <= 4; i++) {
      await mouse('mouseMoved', p2.x + ((p3.x - p2.x) * i) / 4, p2.y + ((p3.y - p2.y) * i) / 4)
      await sleep(25)
    }
    await mouse('mouseReleased', p3.x, p3.y)
    const free = await evalJs(`(() => { const r = window.__neo.project.roads.find((x) => x.id === 'road_test'); return { x: r.points[14], y: r.points[15] } })()`)
    check('② 不按 Ctrl：落点不受 15° 约束', Math.abs(free.x - 7.5) < 0.08 && Math.abs(free.y - 5) < 0.08, JSON.stringify(free))

    check('③ 页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))

    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`)
    if (failed.length) process.exitCode = 1
  } finally {
    try { ws?.close() } catch { /* 忽略 */ }
    chrome.kill()
  }
}

main().catch((err) => { console.error(err); process.exit(1) })
