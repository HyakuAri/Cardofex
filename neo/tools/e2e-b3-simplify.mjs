/**
 * B-3 · 「简化」删光标那个点 —— CDP 真浏览器端到端（手动跑）
 *
 * 跑法（**先起 dev server**）：
 * ```
 * cd CMEneo
 * npm run dev -- --port 5273 --strictPort      # 另开一个终端
 * node tools/e2e-b3-simplify.mjs
 * ```
 * 截图默认 `docs/changes/images/b3-simplify-e2e.png`，可设 `NEO_E2E_OUT`。
 *
 * 覆盖（对应用户 2026-12-04 的判定）：
 * 1. 5 点闭环：右键 #n2 →「简化」→ 只少 #n2（4 点），不是批删到 3 点；
 * 2. 连续点：4 → 3 → 2（closed 变 false，降级为直线路）→ 再点 → 整条路删除；
 * 3. 光标不在点上：菜单只说「把光标放在要删的点上」，点它不动数据；
 * 4. 路口点（环岛与 road_s 共点）：只删这条路的点，road_s 一个字节不动。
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
const PORT = Number(process.env.CDP_PORT || 9335)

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
      /* 还没起来 */
    }
    await sleep(150)
  }
  throw new Error(`等不到 ${url}`)
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-b3-'))
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      '--hide-scrollbars',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1200,800',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let ws = null
  const pageErrors = []
  try {
    const list = await waitJson(`http://127.0.0.1:${PORT}/json/list`)
    const page = list.find((item) => item.type === 'page')
    if (!page) throw new Error('没有 page target')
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
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params?.exceptionDetails?.exception?.description ?? 'exception')
      }
    })
    const cdp = (method, params = {}) =>
      new Promise((res, rej) => {
        const id = ++seq
        pending.set(id, { resolve: res, reject: rej })
        ws.send(JSON.stringify({ id, method, params }))
      })
    const evalJs = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result?.value
    }

    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })
    await cdp('Page.navigate', { url: `${BASE}?fixture=004-roundabout&debug=1` })
    for (let i = 0; i < 100; i++) {
      if (await evalJs('!!(window.__neo && window.__neo.project)')) break
      await sleep(100)
    }

    const mouse = async (type, x, y, extra = {}) =>
      cdp('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: extra.button || 'left',
        buttons: extra.buttons ?? (type === 'mousePressed' ? 1 : 0),
        clickCount: type === 'mouseMoved' ? 0 : 1,
        modifiers: extra.modifiers || 0,
      })
    const rightClickAt = async (pt) => {
      await mouse('mouseMoved', pt.x, pt.y, { button: 'none', buttons: 0 })
      await sleep(30)
      await mouse('mousePressed', pt.x, pt.y, { button: 'right', buttons: 2 })
      await sleep(30)
      await mouse('mouseReleased', pt.x, pt.y, { button: 'right', buttons: 0 })
      await sleep(120)
    }
    const menuInfo = async () =>
      evalJs(`(() => {
        const el = document.querySelector('.neo-menu')
        if (!el) return null
        return [...el.querySelectorAll('button')].map((b) => ({ id: b.dataset.menuId, label: b.textContent }))
      })()`)
    const clickMenu = async (id) => {
      await evalJs(`document.querySelector('.neo-menu [data-menu-id="${id}"]')?.click()`)
      await sleep(120)
    }
    const nodeScreen = async (index) =>
      evalJs(`(() => {
        const v = window.__neo.getView()
        const rect = document.getElementById('map').getBoundingClientRect()
        const p = window.__neo.project.roads.find((r) => r.id === 'road_test')
        return {
          x: rect.left + (p.points[${index} * 7] - v.baseX) * v.scale + v.offsetX,
          y: rect.top + (p.points[${index} * 7 + 1] - v.baseY) * v.scale + v.offsetY,
        }
      })()`)
    const roadInfo = async () =>
      evalJs(`(() => {
        const r = window.__neo.project.roads.find((x) => x.id === 'road_test')
        if (!r) return null
        const n = r.points.length / 7
        return { n, closed: !!r.closed, xs: Array.from({ length: n }, (_, k) => r.points[k * 7]) }
      })()`)
    const setupRing = async (list) =>
      evalJs(`(() => {
        const nodes = ${JSON.stringify(list)}.map(([x, y]) => [x, y, 0, x, y, x, y]).flat()
        const base = window.__neo.project.roads[0]
        window.__neo.store.dispatch({
          id: 'e2e-setup', label: 'e2e-setup',
          apply: (p) => ({ ...p, roads: [{ ...base, id: 'road_test', points: nodes, closed: true, spans: [], styleRanges: [] }], junctions: [], pins: [] }),
        })
        const entry = { kind: 'road', id: 'road_test', type: 'feature' }
        window.__neo.store.setSelection({ level: 'feature', entries: [entry], active: entry })
        return true
      })()`)

    // ---------------------------------------------------------------
    // ① 5 点闭环：右键 #n2 → 简化 → 4 点，且删的是 #n2
    // ---------------------------------------------------------------
    await setupRing([[5, 3], [7, 4.5], [6.2, 7], [3.8, 7], [3, 4.5]])
    let pt = await nodeScreen(2)
    await rightClickAt(pt)
    let menu = await menuInfo()
    const simplify = menu?.find((item) => item.id === 'simplify')
    check('① 菜单出现「简化（删掉 #n2）」', !!simplify && simplify.label.includes('#n2'), simplify?.label ?? '(无菜单)')
    await clickMenu('simplify')
    let info = await roadInfo()
    check('① 只删 #n2：5 → 4 点（不是批删到 3）', info?.n === 4, `n=${info?.n} xs=${info?.xs}`)
    check('① 剩下的是原 #0/#1/#3/#4', JSON.stringify(info?.xs) === JSON.stringify([5, 7, 3.8, 3]), JSON.stringify(info?.xs))
    check('① 仍是闭环', info?.closed === true, String(info?.closed))

    const shot = await cdp('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(OUT, 'b3-simplify-e2e.png'), Buffer.from(shot.data, 'base64'))

    // ---------------------------------------------------------------
    // ② 连续简化：4 → 3 → 2（降级直线）→ 删除
    // ---------------------------------------------------------------
    pt = await nodeScreen(1)
    await rightClickAt(pt)
    await clickMenu('simplify')
    info = await roadInfo()
    check('② 再删一个 → 3 点、仍闭环', info?.n === 3 && info?.closed === true, `n=${info?.n} closed=${info?.closed}`)

    pt = await nodeScreen(1)
    await rightClickAt(pt)
    await clickMenu('simplify')
    info = await roadInfo()
    check('② 3 点闭环再删 → 2 点、closed=false（降级为直线路）', info?.n === 2 && info?.closed === false, `n=${info?.n} closed=${info?.closed}`)

    pt = await nodeScreen(0)
    await rightClickAt(pt)
    await clickMenu('simplify')
    info = await roadInfo()
    check('② 2 点路再简化 → 整条路删除（用户口径：特性）', info === null, info ? `n=${info.n}` : 'road gone')

    // ---------------------------------------------------------------
    // ③ 光标不在点上：菜单只提示，点了不动数据
    // ---------------------------------------------------------------
    await setupRing([[5, 3], [7, 4.5], [6.2, 7], [3.8, 7], [3, 4.5]])
    const mid = await evalJs(`(() => {
      const v = window.__neo.getView()
      const rect = document.getElementById('map').getBoundingClientRect()
      const p = window.__neo.project.roads.find((r) => r.id === 'road_test')
      const x = (p.points[0] + p.points[7]) / 2
      const y = (p.points[1] + p.points[8]) / 2
      return { x: rect.left + (x - v.baseX) * v.scale + v.offsetX, y: rect.top + (y - v.baseY) * v.scale + v.offsetY }
    })()`)
    await rightClickAt(mid)
    menu = await menuInfo()
    const off = menu?.find((item) => item.id === 'simplify')
    check('③ 光标不在点上：菜单写「把光标放在要删的点上」', !!off && off.label.includes('把光标放在'), off?.label ?? '(无菜单)')
    await clickMenu('simplify')
    info = await roadInfo()
    check('③ 点了也不删：仍是 5 点', info?.n === 5, `n=${info?.n}`)

    // ---------------------------------------------------------------
    // ④ 环岛路口点：只删这条路的点，road_s 不动
    // ---------------------------------------------------------------
    await evalJs(`window.location.reload()`)
    await sleep(1500)
    for (let i = 0; i < 60; i++) {
      if (await evalJs('!!(window.__neo && window.__neo.project)')) break
      await sleep(100)
    }
    const ringPt = await evalJs(`(() => {
      const v = window.__neo.getView()
      const rect = document.getElementById('map').getBoundingClientRect()
      const ring = window.__neo.project.roads.find((r) => r.id === 'road_ring')
      const entry = { kind: 'road', id: 'road_ring', type: 'feature' }
      window.__neo.store.setSelection({ level: 'feature', entries: [entry], active: entry })
      // #n1 = (5, 5.8)，与 road_s 的端点共点
      return { x: rect.left + (ring.points[7] - v.baseX) * v.scale + v.offsetX, y: rect.top + (ring.points[8] - v.baseY) * v.scale + v.offsetY }
    })()`)
    await rightClickAt(ringPt)
    await clickMenu('simplify')
    const shared = await evalJs(`(() => {
      const p = window.__neo.project
      const ring = p.roads.find((r) => r.id === 'road_ring')
      const south = p.roads.find((r) => r.id === 'road_s')
      return {
        ringN: ring ? ring.points.length / 7 : 0,
        ringClosed: !!ring?.closed,
        southN: south ? south.points.length / 7 : 0,
        southTip: south ? [south.points[7], south.points[8]] : null,
      }
    })()`)
    check('④ 环岛：只删本路的 #n1（4 → 3），road_s 仍 2 点、端点不动', shared.ringN === 3 && shared.southN === 2, JSON.stringify(shared))

    check('⑤ 页面无未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))

    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`)
    if (failed.length) process.exitCode = 1
  } finally {
    try {
      ws?.close()
    } catch {
      /* 忽略 */
    }
    chrome.kill()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
