/**
 * B-1 · 吸附优先级与"预览=落点" —— CDP 真浏览器验证（手动跑）
 *
 * 跑法（先起 dev server）：
 *   node tools/e2e-snap-priority.mjs
 *
 * 三个现场（用户要求"先攒 3 个带编号的现场"）：
 * 1. 光标离**线段** 2px、离**节点** 9px → 应吸线段（旧实现节点无条件赢）；
 * 2. 光标离线 1px、节点 11px → 应吸线段；
 * 3. 光标离节点 4px → 吸节点；且**预览端点 = 落点坐标**（不是原始光标）。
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
const PORT = Number(process.env.CDP_PORT || 9338)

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
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-snap-'))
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
    const click = async (p) => { await mouse('mouseMoved', p.x, p.y); await mouse('mousePressed', p.x, p.y); await mouse('mouseReleased', p.x, p.y); await sleep(90) }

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

    // 一条水平路 (2,3) → (5,3)，节点在 (5,3)；视口 88 px/km → 1 px = 1/88 km
    await evalJs(`(() => {
      const base = window.__neo.project.roads[0]
      const nodes = [[2,3],[5,3]].map(([x,y]) => [x,y,0,x,y,x,y]).flat()
      window.__neo.store.dispatch({ id:'snap-setup', label:'snap-setup', apply: (p) => ({ ...p, roads: [{ ...base, id: 'road_test', points: nodes, closed: false, spans: [], styleRanges: [] }], junctions: [], pins: [] }) })
      return true
    })()`)
    await sleep(120)

    const worldToScreen = (x, y) => evalJs(`(() => {
      const v = window.__neo.getView(); const rect = document.getElementById('map').getBoundingClientRect()
      return { x: rect.left + (${x} - v.baseX) * v.scale + v.offsetX, y: rect.top + (${y} - v.baseY) * v.scale + v.offsetY }
    })()`)
    const status = () => evalJs(`(() => { const st = window.__neo.tools.status(); return st.snap ? { type: st.snap.type, road: st.snap.road, node: st.snap.node, segment: st.snap.segment, dist: st.snap.dist } : null })()`)
    const draftLast = () => evalJs(`(() => {
      const path = (window.__neo.getScene()?.decorations ?? []).find((i) => i.key === 'deco:draft')
      if (!path) return null
      const p = path.geometry.points
      return { x: p[p.length - 7], y: p[p.length - 6] }
    })()`)

    // 现场 1：离线 2px、离节点 9px
    let p = await worldToScreen(5 - 9 / 88, 3 + 2 / 88)
    await mouse('mouseMoved', p.x, p.y)
    await sleep(120)
    let s = await status()
    check('① 光标离线段 2px / 离节点 9px → 吸线段', s?.type === 'segment', JSON.stringify(s))

    // 现场 2：离线 1px、离节点 11px
    p = await worldToScreen(5 - 11 / 88, 3 + 1 / 88)
    await mouse('mouseMoved', p.x, p.y)
    await sleep(120)
    s = await status()
    check('② 光标离线 1px / 离节点 11px → 吸线段', s?.type === 'segment', JSON.stringify(s))

    // 现场 3：先放一个空地上的点，再悬停到节点 4px 内 → 吸节点；预览端点 = 吸附点
    const empty = await worldToScreen(2.5, 4.5)
    await click(empty)
    p = await worldToScreen(5 - 4 / 88, 3)
    await mouse('mouseMoved', p.x, p.y)
    await sleep(120)
    s = await status()
    check('③ 光标离节点 4px → 吸节点', s?.type === 'node', JSON.stringify(s))
    const preview = await draftLast()
    check('③ 预览端点 = 吸附点（不是原始光标）', preview && Math.abs(preview.x - 5) < 1e-6 && Math.abs(preview.y - 3) < 1e-6, JSON.stringify(preview))

    // 落点：点一下 → 草稿第 2 个点就是落点（提交路径另有单测）
    await click(p)
    await sleep(120)
    const landed = await evalJs(`(() => {
      const st = window.__neo.tools.status()
      const path = (window.__neo.getScene()?.decorations ?? []).find((i) => i.key === 'deco:draft')
      const pts = path.geometry.points
      return { nodes: st.draft?.nodes, x: pts[7], y: pts[8] }
    })()`)
    check('③ 落点 = 吸附点 (5,3)', landed.nodes === 2 && Math.abs(landed.x - 5) < 1e-6 && Math.abs(landed.y - 3) < 1e-6, JSON.stringify(landed))

    const shot = await cdp('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, 'snap-priority.png'), Buffer.from(shot.data, 'base64'))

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
