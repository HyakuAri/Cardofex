/**
 * E-4.1 · CDP 真浏览器端到端验证（临时件，手动跑）
 *
 * 跑法（**先起 dev server**）：
 * ```
 * cd neo
 * npm run dev -- --port 5273 --strictPort      # 另开一个终端
 * node tools/e2e-e4-1.mjs
 * ```
 * 截图默认输出到 `docs/changes/images`，可设置 `NEO_E2E_OUT`。控制台逐条输出 PASS/FAIL。
 *
 * 覆盖（对应 Bug 清单）：
 * - A1：工具栏只有 select / pen（`__neo.tools.list()` + 按钮文案）；
 * - A3：子级 `Del` 真的删（不再是"先回要素级"）；
 * - A4：右键抬起弹小菜单，点"添加节点"插点；
 * - A6/B1：拖动节点 → 1 步历史、Ctrl+Z 回滚；
 * - C1：钢笔点击拖动出曲线把手（渲染层不报错）；
 * - 页面无 JS 异常（Runtime.exceptionThrown）。
 *
 * 为什么手写：只需要 `Runtime.evaluate` + `Input.dispatch*` + 截图三件事，
 * 引 puppeteer 会多一层版本耦合；Node 24 自带 `WebSocket`，80 行够用。
 */

import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = process.env.NEO_E2E_OUT ? resolve(process.env.NEO_E2E_OUT) : resolve(HERE, '../docs/changes/images')
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const BASE = process.env.NEO_BASE || 'http://localhost:5273/'
const PORT = Number(process.env.CDP_PORT || 9333)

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
  // 独立系统临时目录：Vite 不会监视浏览器锁定的文件，并行运行也不会共用 profile。
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-e4-1-'))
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
    /** @type {string[]} */
    const pageErrors = []
    const extensionErrors = new Set()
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
        const details = msg.params?.exceptionDetails
        const error = details?.exception?.description || details?.text || 'exception'
        const origin = details?.url || details?.stackTrace?.callFrames?.[0]?.url
        if (origin?.startsWith('chrome-extension://')) extensionErrors.add(error)
        else pageErrors.push(error)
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

    await cdp('Runtime.enable')
    await cdp('Page.enable')
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false })

    /* ── 工具 ─────────────────────────────────────────────── */

    async function goto(url) {
      await cdp('Page.navigate', { url })
      for (let i = 0; i < 200; i++) {
        try {
          const ready = await evalJs(`location.href === ${JSON.stringify(url)} && window.__neo && document.querySelector('#app')?.dataset.ready === '1'`)
          if (ready) return
        } catch {
          /* 导航中 */
        }
        await sleep(100)
      }
      throw new Error(`页面没就绪：${url}`)
    }

    async function clientOfWorld(x, y) {
      return evalJs(`(() => {
        const v = window.__neo.getView()
        const c = document.querySelector('#app canvas')
        const r = c.getBoundingClientRect()
        return { x: (${x} - v.baseX) * v.scale + v.offsetX + r.left, y: (${y} - v.baseY) * v.scale + v.offsetY + r.top }
      })()`)
    }

    async function mouse(type, x, y, extra = {}) {
      await cdp('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: extra.button ?? (type === 'mouseMoved' ? 'none' : 'left'),
        buttons: extra.buttons || 0,
        modifiers: extra.modifiers || 0,
        clickCount: extra.clickCount ?? (type === 'mouseMoved' ? 0 : 1),
      })
    }

    async function click(x, y, extra = {}) {
      await mouse('mousePressed', x, y, { ...extra, buttons: extra.button === 'right' ? 2 : 1 })
      await mouse('mouseReleased', x, y, { ...extra, buttons: 0 })
      await sleep(60)
    }

    async function drag(x1, y1, x2, y2, extra = {}) {
      await mouse('mousePressed', x1, y1, { buttons: 1, ...extra })
      const steps = 6
      for (let i = 1; i <= steps; i++) {
        await mouse('mouseMoved', x1 + ((x2 - x1) * i) / steps, y1 + ((y2 - y1) * i) / steps, { buttons: 1, ...extra })
        await sleep(15)
      }
      await mouse('mouseReleased', x2, y2, { buttons: 0, ...extra })
      await sleep(80)
    }

    async function key(keyName, code, vk, modifiers = 0) {
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk, modifiers })
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, modifiers })
      await sleep(80)
    }

    async function shot(name) {
      const png = await cdp('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(OUT, name), Buffer.from(png.data, 'base64'))
      return name
    }

    /* ── A 段：选择 / 子级 / 拖动 / 撤销 / 右键菜单 ───────── */

    await goto(`${BASE}?fixture=004-roundabout`)
    const tools = await evalJs('window.__neo.tools.list()')
    // E-5.3：加了地块工具（第三个），断言跟着改 —— 不多不少
    check('A1 tools.list() 是 select / pen / region', JSON.stringify(tools) === JSON.stringify(['select', 'pen', 'region']), JSON.stringify(tools))

    const buttons = await evalJs('[...document.querySelectorAll(".neo-toolbar__btn")].map(b => b.dataset.action)')
    check('A1 工具栏没有「节点」按钮', !buttons.includes('node-edit'), buttons.join(','))

    const ctxMenu = await evalJs(`(() => {
      const probe = (el) => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        el.dispatchEvent(event)
        return event.defaultPrevented
      }
      return { dock: probe(document.querySelector('.neo-dock')), canvas: probe(document.querySelector('#map')) }
    })()`)
    check('右键浏览器菜单已屏蔽（外壳与画布）', ctxMenu.dock === true && ctxMenu.canvas === true, JSON.stringify(ctxMenu))

    const info = await evalJs(`(() => {
      const project = window.__neo.project
      const road = project.roads.find(r => r.points.length >= 21) || project.roads[0]
      const n = road.points.length / 7
      const i = Math.floor(n / 2)
      return { id: road.id, index: i, x: road.points[i*7], y: road.points[i*7+1], nodes: n }
    })()`)
    const at = await clientOfWorld(info.x, info.y)

    await click(at.x, at.y)
    let sel = await evalJs('({ level: window.__neo.store.getState().selection.level, ids: window.__neo.store.getState().selection.entries.map(e => e.id) })')
    // 环岛的中心节点被多条路共享，命中谁取决于绘制顺序（铁律 1），这里只要求"选中了一个要素"
    check('单击选中要素', sel.level === 'feature' && sel.ids.length === 1, JSON.stringify(sel))

    await click(at.x, at.y)
    sel = await evalJs('({ level: window.__neo.store.getState().selection.level, types: window.__neo.store.getState().selection.entries.map(e => e.type) })')
    check('再点进子级', sel.level === 'sub', JSON.stringify(sel))

    const beforeY = await evalJs(`window.__neo.project.roads.find(r => r.id === '${info.id}').points[${info.index}*7+1]`)
    await drag(at.x, at.y, at.x, at.y + 30)
    const afterY = await evalJs(`window.__neo.project.roads.find(r => r.id === '${info.id}').points[${info.index}*7+1]`)
    const steps = await evalJs('window.__neo.store.storeStats().history.steps')
    check('拖动节点 → 位置变化 + 1 步历史', Math.abs(afterY - beforeY) > 1e-6 && steps === 1, `Δy=${(afterY - beforeY).toFixed(4)} steps=${steps}`)

    await key('z', 'KeyZ', 90, 2) // Ctrl+Z
    const undoneY = await evalJs(`window.__neo.project.roads.find(r => r.id === '${info.id}').points[${info.index}*7+1]`)
    check('Ctrl+Z 回滚', Math.abs(undoneY - beforeY) < 1e-9, `y=${undoneY}`)

    // 右键（无修饰）→ 小菜单；点「添加节点」（落点取一段的弦中点，避开端点）
    const nodesBefore = await evalJs(`window.__neo.project.roads.find(r => r.id === '${info.id}').points.length / 7`)
    const mid = await evalJs(`(() => {
      const road = window.__neo.project.roads.find(r => r.id === '${info.id}')
      const b0 = ${info.index} * 7
      const b1 = (${info.index} + 1) * 7
      return { x: (road.points[b0] + road.points[b1]) / 2, y: (road.points[b0 + 1] + road.points[b1 + 1]) / 2 }
    })()`)
    const midAt = await clientOfWorld(mid.x, mid.y)
    await click(midAt.x, midAt.y, { button: 'right' })
    const menu = await evalJs(`(() => { const el = document.querySelector('.neo-menu'); return el ? [...el.querySelectorAll('button')].map(b => b.textContent) : null })()`)
    check('A4 右键抬起弹小菜单（3 项）', Array.isArray(menu) && menu.length === 3, JSON.stringify(menu))
    const menuRect = await evalJs(`(() => { const b = document.querySelector('.neo-menu button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (menuRect) await click(menuRect.x, menuRect.y)
    const after = await evalJs(`(() => {
      const road = window.__neo.project.roads.find(r => r.id === '${info.id}')
      const n = road.points.length / 7
      let minLen = Infinity
      for (let i = 0; i + 1 < n; i++) {
        minLen = Math.min(minLen, Math.hypot(road.points[(i+1)*7] - road.points[i*7], road.points[(i+1)*7+1] - road.points[i*7+1]))
      }
      return { nodes: n, minLen }
    })()`)
    check('A4 菜单「添加节点」真的插点（且没有零长段）', after.nodes === nodesBefore + 1 && after.minLen > 1e-6, `${nodesBefore} → ${after.nodes}, minLen=${after.minLen.toFixed(4)}`)

    // B4：悬停即显示吸附标记（不按键）—— 悬停在**节点坐标**上（12px 内）
    await mouse('mouseMoved', at.x + 2, at.y + 2, {})
    const hoverKeys = await evalJs('window.__neo.tools.overlay().map((item) => item.key)')
    check('B4 悬停显示标记（有 key、不是嵌套数组）', hoverKeys.some((key) => key === 'deco:snap' || key === 'deco:virtual'), JSON.stringify(hoverKeys))

    await shot('e4-1-select.png')

    /* ── B 段：钢笔（空地图）──────────────────────────────── */

    await goto(`${BASE}?fixture=001-empty`)
    const penButton = await evalJs(`(() => { const b = document.querySelector('.neo-toolbar__btn[data-action="pen"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
    await click(penButton.x, penButton.y)
    check('切到钢笔工具', (await evalJs('window.__neo.tools.activeId')) === 'pen')

    await click(300, 300)
    await click(500, 320)
    // 第三个点：按下拖动 → 曲线点（C1）
    await mouse('mousePressed', 600, 420, { buttons: 1 })
    await mouse('mouseMoved', 640, 400, { buttons: 1 })
    await sleep(80)
    const dragging = await evalJs(`(() => {
      const decorations = window.__neo.getScene().decorations
      const canvas = document.querySelector('#app canvas')
      const rect = canvas.getBoundingClientRect()
      const ctx = canvas.getContext('2d')
      const colored = (x, y) => {
        const px = Math.round((x - rect.left) * canvas.width / rect.width)
        const py = Math.round((y - rect.top) * canvas.height / rect.height)
        const data = ctx.getImageData(px - 5, py - 5, 11, 11).data
        return data.some((r, i) => i % 4 === 0 && r < 100 && data[i+1] > 105 &&
          data[i+1] < 155 && data[i+2] > 200)
      }
      return { lines: decorations.filter(item => item.key.startsWith('deco:handle:draft:')).length,
        dots: decorations.filter(item => item.key.startsWith('deco:handle-dot:draft:')).length,
        pixels: colored(560, 440) && colored(640, 400) }
    })()`)
    check('C1 松手前画布两侧都有把手和端点', dragging.lines === 2 && dragging.dots === 2 && dragging.pixels, JSON.stringify(dragging))
    await shot('e4-1-pen-drag.png')
    await mouse('mouseReleased', 640, 400)
    await key('Enter', 'Enter', 13)
    const roads = await evalJs(`window.__neo.project.roads.map(r => {
      const n = r.points.length / 7
      const b = (n - 1) * 7
      const node = { x: r.points[b], y: r.points[b + 1] }
      return {
        id: r.id,
        nodes: n,
        inLen: Math.hypot(r.points[b + 3] - node.x, r.points[b + 4] - node.y),
        outLen: Math.hypot(r.points[b + 5] - node.x, r.points[b + 6] - node.y),
        symmetry: Math.hypot((r.points[b + 3] - node.x) + (r.points[b + 5] - node.x), (r.points[b + 4] - node.y) + (r.points[b + 6] - node.y)),
      }
    })`)
    const created = roads[0]
    check('B 段钢笔提交一条路', roads.length === 1 && created.nodes === 3, JSON.stringify(roads))
    check(
      'C1 点击拖动出曲线（末点 in/out 非自身且等长反向）',
      !!created && created.inLen > 0.01 && Math.abs(created.inLen - created.outLen) < 1e-6 && created.symmetry < 1e-6,
      JSON.stringify(created),
    )

    await shot('e4-1-pen.png')

    /* ── C 段：画两条交叉路 → 虚拟节点命中 → X 实体化 → Z 还原 ── */

    await goto(`${BASE}?fixture=001-empty`)

    async function toolbarClick(action) {
      const rect = await evalJs(`(() => { const b = document.querySelector('.neo-toolbar__btn[data-action="${action}"]'); const r = b.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 } })()`)
      await click(rect.x, rect.y)
    }

    await toolbarClick('pen')
    await click(250, 400)
    await click(750, 400)
    await key('Enter', 'Enter', 13)
    await click(500, 250)
    await click(500, 550)
    await key('Enter', 'Enter', 13)
    const drawn = await evalJs('window.__neo.project.roads.length')
    check('C 段画了两条交叉路', drawn === 2, `roads=${drawn}`)

    await toolbarClick('select')
    await click(500, 400)
    await click(500, 400)
    const virtualSel = await evalJs(`(() => { const s = window.__neo.store.getState().selection; return { level: s.level, types: s.entries.map(e => e.type), road: s.entries[0]?.id } })()`)
    check('D2 交点处再点进子级 = virtual 条目', virtualSel.level === 'sub' && virtualSel.types.includes('virtual'), JSON.stringify(virtualSel))

    await key('x', 'KeyX', 88)
    const afterX = await evalJs(`(() => { const p = window.__neo.project; return { pins: p.pins.length, junctions: p.junctions.length, nodes: p.roads.map(r => r.points.length / 7) } })()`)
    check('P1 单条 X → 插点 + pin（不建 junction）', afterX.pins === 1 && afterX.junctions === 0 && afterX.nodes.includes(3), JSON.stringify(afterX))

    await key('z', 'KeyZ', 90)
    const afterZ = await evalJs(`(() => { const p = window.__neo.project; return { pins: p.pins.length, nodes: p.roads.map(r => r.points.length / 7) } })()`)
    check('P3 Z 还原 → pin 移除、节点数回去', afterZ.pins === 0 && afterZ.nodes.every((n) => n === 2), JSON.stringify(afterZ))

    await shot('e4-1-virtual.png')

    /* ── A2、A5：真实鼠标组合和键盘 ───────────────────────── */
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    for (const [x, y] of [[280, 330], [500, 390], [690, 330]]) await click(x, y)
    await key('Enter', 'Enter', 13)
    await toolbarClick('select')
    await click(500, 390)
    await click(500, 390)
    const nodeState = () => evalJs(`(() => {
      const p = window.__neo.project.roads[0].points
      return { smooth: p[7] !== p[10] || p[8] !== p[11] || p[7] !== p[12] || p[8] !== p[13],
        steps: window.__neo.store.storeStats().history.steps,
        menu: !!document.querySelector('.neo-menu'),
        end: window.__neo.store.getState().selection.entries[0]?.type }
    })()`)
    await evalJs(`window.chordEvents = [];
      for (const type of ['pointerdown','pointerup','mousedown','mouseup'])
        document.querySelector('#app canvas').addEventListener(type, e => chordEvents.push([type,e.button,e.buttons]))`)
    for (const rightFirst of [false, true]) {
      const initial = await nodeState()
      await mouse('mousePressed', 500, 390, { button: 'right', buttons: 2 })
      await mouse('mousePressed', 500, 390, { buttons: 3 })
      if (rightFirst) {
        await mouse('mouseReleased', 500, 390, { button: 'right', buttons: 1 })
        await mouse('mouseReleased', 500, 390)
      } else {
        await mouse('mouseReleased', 500, 390, { buttons: 2 })
        await mouse('mouseReleased', 500, 390, { button: 'right' })
      }
      const result = await nodeState()
      check(`A2 组合切点型、不弹菜单（${rightFirst ? '先松右' : '先松左'}）`,
        result.smooth === !initial.smooth && result.steps === initial.steps + 1 && !result.menu, JSON.stringify(result))
      if (!rightFirst) {
        await key('s', 'KeyS', 83)
        const smooth = await nodeState()
        await key('c', 'KeyC', 67)
        const first = await nodeState()
        await key('c', 'KeyC', 67)
        const second = await nodeState()
        check('A5 子级单选平滑点：C 清把手，第二次无历史步',
          smooth.smooth && first.end === 'node' && !first.smooth && !second.smooth &&
          first.steps === smooth.steps + 1 && second.steps === first.steps, JSON.stringify({ first, second }))
      }
    }
    const events = await evalJs('window.chordEvents')
    check('A2 浏览器收到第二键 mousedown，未收到第二键 pointerdown',
      events.some(([type, button, buttons]) => type === 'mousedown' && button === 0 && buttons === 3) &&
      !events.some(([type, button]) => type === 'pointerdown' && button === 0), JSON.stringify(events))

    /* ── 闭合路续绘与开放路续绘 ───────────────────────────── */
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    for (const [x, y] of [[300, 300], [600, 300], [600, 540], [304, 304]]) await click(x, y)
    const draftDots = () => evalJs("window.__neo.getScene().decorations.filter(item => item.key.startsWith('deco:draft-point:')).length")
    const locked = await draftDots()
    await click(730, 480)
    check('C6 吸回起点后锁定草稿', locked === 4 && await draftDots() === locked)
    // 2026-12-04：闭合之后禁止橡皮筋 —— 移鼠标不应给草稿路径多加一个预览点
    const draftPathNodes = () => evalJs(`(() => {
      const item = window.__neo.getScene().decorations.find((entry) => entry.key === 'deco:draft')
      return item ? item.geometry.points.length / 7 : 0
    })()`)
    const lockedPath = await draftPathNodes()
    await mouse('mouseMoved', 950, 720, {})
    await sleep(60)
    check('闭合后没有橡皮筋（移鼠标不增加预览段）', lockedPath === locked && await draftPathNodes() === locked,
      `${lockedPath} → ${await draftPathNodes()}`)
    await key('Backspace', 'Backspace', 8)
    check('Backspace 已撤掉（不再退点）', await draftDots() === locked)
    await click(730, 480, { button: 'right' })
    const unlocked = await draftDots()
    await click(300, 540)
    check('C6 右键退一步解锁后可以放点', unlocked === locked - 1 && await draftDots() === locked)
    await click(300, 300)
    await key('Enter', 'Enter', 13)
    const geometry = () => evalJs('window.__neo.project.roads.map(r => ({ id: r.id, points: r.points, closed: !!r.closed }))')
    const ring = (await geometry())[0]
    await click(300, 300)
    check('闭合路节点开始新草稿，不复制整条环路', await draftDots() === 1)
    await click(165, 245)
    await key('Enter', 'Enter', 13)
    const withBranch = await geometry()
    check('吸附新路保留原闭合路', withBranch.length === 2 && JSON.stringify(withBranch[0]) === JSON.stringify(ring) &&
      withBranch[1].points.length === 14 && !withBranch[1].closed, JSON.stringify(withBranch))
    await click(165, 245)
    await click(125, 340)
    await key('Enter', 'Enter', 13)
    const extended = await geometry()
    check('开放路端点仍续绘（保留原 ID）', extended.length === 2 && extended[1].id === withBranch[1]?.id &&
      extended[1].points.length === 21 && !extended[1].closed, JSON.stringify(extended))

    /* ── P2–P5：真键盘批量 X/Z、撤销重做、闭合段和路口 ─────────── */
    async function drawRoad(points) {
      for (const [x, y] of points) await click(x, y)
      await key('Enter', 'Enter', 13)
    }
    const roadState = () => evalJs(`(() => {
      const { roads, junctions, pins, version } = window.__neo.project
      const node = ({road, node}) => roads.find(r => r.id === road)?.points.slice(node*7, node*7+2) ?? []
      return { version, pins, junctions, roads: roads.map(({ id, closed, points }) => ({ id, closed, points })),
        referenceOK: pins.every(p => node(p).length === 2) &&
          junctions.every(j => j.members.every(m => JSON.stringify(node(m)) === JSON.stringify(node(j.members[0]))) &&
            j.inserted.every(i => j.members.some(m => m.road === i.road && m.node === i.node))) }
    })()`)
    const shiftX = () => key('X', 'KeyX', 88, 8)
    const shiftZ = () => key('Z', 'KeyZ', 90, 8)
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[280, 260], [700, 260], [700, 570], [280, 570], [280, 260]])
    await drawRoad([[400, 190], [400, 660]])
    await drawRoad([[540, 190], [540, 660]])
    await drawRoad([[150, 380], [360, 380]])
    await drawRoad([[150, 480], [360, 480]])
    await toolbarClick('select')
    await click(700, 440)
    const beforeBatch = await roadState()
    await shiftX()
    const afterBatchX = await roadState()
    const pinNodes = afterBatchX.pins.map(p => p.node)
    check('P2/P5 闭合路批量 X 分割六处（含闭合段两个交点）',
      beforeBatch.roads[0]?.closed && afterBatchX.version === 8 && afterBatchX.referenceOK &&
      JSON.stringify(pinNodes) === '[1,2,5,6,8,9]' && afterBatchX.roads[0]?.points.length === 70, JSON.stringify(pinNodes))
    await shiftZ()
    const afterBatchZ = await roadState()
    check('P2/P3 批量 Z 恢复闭合道路几何、pins 和 junctions',
      JSON.stringify(afterBatchZ) === JSON.stringify(beforeBatch))
    await key('z', 'KeyZ', 90, 2)
    check('P5 Ctrl+Z 还原插入后的节点和 pins', JSON.stringify(await roadState()) === JSON.stringify(afterBatchX))
    await key('y', 'KeyY', 89, 2)
    check('P5 Ctrl+Y 重做解除', JSON.stringify(await roadState()) === JSON.stringify(beforeBatch))

    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[240, 380], [790, 380]])
    await drawRoad([[500, 200], [500, 560]])
    await drawRoad([[350, 230], [650, 530]])
    await drawRoad([[660, 290], [660, 560]])
    await toolbarClick('select')
    // B4：在同一个已知坐标系测圆环和菱形的中心，而非只检查装饰 key。
    for (const [name, key, x, y, dx, dy] of [
      ['真实端点', 'deco:snap', 240, 380, 3, 3],
      ['直线投影', 'deco:snap', 310, 380, 0, 8],
      ['虚拟交点', 'deco:virtual', 500, 380, 1, 1],
    ]) {
      await mouse('mouseMoved', x + dx, y + dy)
      await sleep(70)
      const error = await evalJs(`(() => {
        const marker = window.__neo.getScene().decorations.find(item => item.key === '${key}')
        if (!marker) return null
        const p = marker.geometry.points
        let cx = 0, cy = 0
        for (let i = 0; i < p.length; i += 7) { cx += p[i]; cy += p[i+1] }
        const view = window.__neo.getView()
        const rect = document.querySelector('#app canvas').getBoundingClientRect()
        return Math.hypot((cx * 7 / p.length - view.baseX) * view.scale + view.offsetX + rect.left - ${x},
          (cy * 7 / p.length - view.baseY) * view.scale + view.offsetY + rect.top - ${y})
      })()`)
      check(`B4 ${name}标记中心与目标一致（≤1 px）`, error !== null && error <= 1, String(error))
    }
    await click(310, 380)
    const openBefore = await roadState()
    await shiftX()
    const openX = await roadState()
    await shiftZ()
    check('P2/P3 开放道路同段两个交点，批量 X 后立即 Z 恢复',
      openX.pins.length === 2 && JSON.stringify(await roadState()) === JSON.stringify(openBefore))
    await shiftX()
    await click(500, 280)
    await shiftX()
    const two = await roadState()
    check('P4 开放路批量 X 把同点 pin 升为 2 路 junction',
      two.junctions[0]?.members.length === 2 && two.referenceOK)
    await shiftZ()
    const downgraded = await roadState()
    check('P4 2 路 junction 解散，另一侧降级为 pin',
      downgraded.junctions.length === 0 && downgraded.pins.length === 2 && downgraded.referenceOK)
    await shiftX()
    await click(390, 270)
    await shiftX()
    const triple = await roadState()
    await shiftZ()
    const rejection = await evalJs('window.__neo.tools.status().hint')
    check('P4 3 路 junction 拒绝解除，数据与引用保持一致',
      triple.junctions[0]?.members.length === 3 && triple.referenceOK &&
      JSON.stringify(await roadState()) === JSON.stringify(triple) && rejection.includes('>2'), rejection)

    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drag(200, 420, 330, 260)
    await drag(620, 420, 750, 560)
    await key('Enter', 'Enter', 13)
    await drawRoad([[515, 120], [515, 590]])
    await toolbarClick('select')
    const exactCrossing = await evalJs(`(async () => {
      const { pointAt, segmentAt } = await import('/src/l0-geom/bezier.js')
      const [curve, line] = window.__neo.project.roads
      const seg = segmentAt(curve.points, 0)
      const x = line.points[0]
      let lo = 0, hi = 1
      for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2
        if (pointAt(seg, mid).x < x) lo = mid
        else hi = mid
      }
      return pointAt(seg, (lo + hi) / 2)
    })()`)
    const zoomAt = await clientOfWorld(exactCrossing.x, exactCrossing.y)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: zoomAt.x, y: zoomAt.y, deltaX: 0, deltaY: -1500 })
    await sleep(120)
    const zoomed = await clientOfWorld(exactCrossing.x, exactCrossing.y)
    await mouse('mouseMoved', zoomed.x + 1, zoomed.y + 1)
    await sleep(80)
    const curveMarker = await evalJs(`(() => {
      const item = window.__neo.getScene().decorations.find(d => d.key === 'deco:virtual')
      if (!item) return null
      const p = item.geometry.points
      const scale = window.__neo.getView().scale
      return { scale, pixels: Math.hypot((p[0] + p[14]) / 2 - ${exactCrossing.x},
        (p[1] + p[15]) / 2 - ${exactCrossing.y}) * scale }
    })()`)
    check('B4 高倍缩放时曲线交点标记居中', curveMarker !== null && curveMarker.scale > 400 &&
      curveMarker.pixels <= 0.05, JSON.stringify(curveMarker))

    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[220, 380], [800, 380]])
    await drawRoad([[670, 380], [520, 240], [350, 380]])
    const doubleSnap = await roadState()
    check('钢笔两次吸附同段时生成两个正确路口',
      doubleSnap.referenceOK && doubleSnap.junctions.length === 2 &&
      doubleSnap.roads[0].points.length === 28, JSON.stringify(doubleSnap.junctions))

    /* ── 移动拼接（2026-12-04 新增需求）────────────────────── */
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[300, 300], [500, 300]])
    await drawRoad([[700, 300], [850, 300]])
    await toolbarClick('select')
    await click(400, 300) // 选中第一条路（要素级）
    await drag(400, 300, 600, 300) // 整条右移 200px：末端落到第二条路的起点
    const merged = await evalJs('window.__neo.project.roads.map((r) => ({ id: r.id, n: r.points.length / 7 }))')
    check('移动拼接：端点吸到端点 → 合并成一条 3 点路',
      merged.length === 1 && merged[0].n === 3, JSON.stringify(merged))

    /* ── 2026-12-04 第二轮：B1 段拖动 / C7 圆模式 / C8 强制简化 / 框选 ── */
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[300, 300], [500, 300], [700, 400]])
    await toolbarClick('select')
    await click(400, 300)
    await click(400, 300)
    const segSel = await evalJs('JSON.stringify(window.__neo.store.getState().selection.entries)')
    const beforeSeg = await evalJs('JSON.stringify(window.__neo.project.roads[0].points)')
    await drag(400, 300, 400, 340)
    const afterSeg = await evalJs('JSON.stringify(window.__neo.project.roads[0].points)')
    {
      const a = JSON.parse(beforeSeg)
      const b = JSON.parse(afterSeg)
      const moved = Math.abs(b[1] - a[1]) > 1e-6 && Math.abs(b[8] - a[8]) > 1e-6
      const tailKept = Math.abs(b[14] - a[14]) < 1e-9 && Math.abs(b[15] - a[15]) < 1e-9
      check('B1 段拖动只搬这一段和它两端的点（尾点不动）',
        segSel.includes('"type":"segment"') && moved && tailKept,
        `sel=${segSel} Δy0=${(b[1] - a[1]).toFixed(3)} Δy2=${(b[15] - a[15]).toFixed(3)}`)
    }

    // C7：圆模式只藏"还没落库的那一段"，已画的草稿照旧
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await click(250, 300)
    await click(450, 300)
    const draftNodes = () => evalJs(`(() => {
      const d = window.__neo.getScene().decorations.find((i) => i.key === 'deco:draft')
      return d ? d.geometry.points.length / 7 : 0
    })()`)
    const draftBefore = await draftNodes()
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
    await mouse('mouseMoved', 700, 500, {})
    const draftDuring = await draftNodes()
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 })
    await mouse('mouseMoved', 700, 500, {})
    const draftAfter = await draftNodes()
    check('C7 圆模式只藏下一段预览，已画的草稿还在',
      draftBefore === 3 && draftDuring === 2 && draftAfter === 3,
      `${draftBefore} → ${draftDuring} → ${draftAfter}`)

    // C8：右键菜单「简化」删掉光标指着的那个点（D27：3 点直线 → 2 点）
    await goto(`${BASE}?fixture=003-crossroad`)
    const simplifyTarget = await evalJs(`(() => {
      const road = window.__neo.project.roads.find((r) => r.points.length === 21)
      if (!road) return null
      const v = window.__neo.getView()
      const rect = document.querySelector('#app canvas').getBoundingClientRect()
      return {
        id: road.id,
        x: (road.points[7] - v.baseX) * v.scale + v.offsetX + rect.left,
        y: (road.points[8] - v.baseY) * v.scale + v.offsetY + rect.top,
      }
    })()`)
    if (!simplifyTarget) {
      check('C8 简化删掉光标指着的点（3 点 → 2 点）', false, '没有 3 点直路')
    } else {
      await click(simplifyTarget.x, simplifyTarget.y)
      await click(simplifyTarget.x, simplifyTarget.y)
      await click(simplifyTarget.x, simplifyTarget.y, { button: 'right' })
      await sleep(120)
      const simplifyRect = await evalJs(`(() => {
        const b = [...document.querySelectorAll('.neo-menu button')].find((el) => el.textContent.includes('简化'))
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      if (simplifyRect) await click(simplifyRect.x, simplifyRect.y)
      const simplified = await evalJs(`window.__neo.project.roads.find((r) => r.id === ${JSON.stringify(simplifyTarget.id)}).points.length / 7`)
      check('C8 简化删掉光标指着的点（3 点 → 2 点）', simplified === 2, `nodes=${simplified}`)
    }

    // 框选：待选橙色、确认蓝色、结果落在 sub（点 / 段独立）
    await goto(`${BASE}?fixture=001-empty`)
    await toolbarClick('pen')
    await drawRoad([[250, 300], [700, 300]])
    await drawRoad([[250, 450], [700, 450]])
    await toolbarClick('select')
    await mouse('mousePressed', 200, 250, { modifiers: 2, buttons: 1 })
    await mouse('mouseMoved', 500, 350, { modifiers: 2, buttons: 1 })
    await sleep(60)
    await mouse('mouseMoved', 750, 500, { modifiers: 2, buttons: 1 })
    await sleep(100)
    const pendingCount = await evalJs("window.__neo.getScene().decorations.filter((i) => i.key.startsWith('deco:pending:')).length")
    await mouse('mouseReleased', 750, 500, { modifiers: 2, buttons: 0 })
    await sleep(120)
    const boxSel = await evalJs(`(() => {
      const s = window.__neo.store.getState().selection
      return { level: s.level, types: s.entries.map((e) => e.type), ids: [...new Set(s.entries.map((e) => e.id))] }
    })()`)
    check('框选产出点/段（待选橙色 · 确认蓝色 · 不按两级）',
      pendingCount >= 4 && boxSel.level === 'sub' && boxSel.types.includes('segment') && boxSel.types.includes('node'),
      `pending=${pendingCount} ${JSON.stringify(boxSel)}`)

    /* ── 调试可见性（D26：编号必须在画布上、面板里、JSON 里）──────── */
    await goto(`${BASE}?fixture=004-roundabout&debug=1`)
    const dbg = await evalJs(`JSON.stringify({
      panel: !!document.querySelector('#neo-debug-panel'),
      panelText: (document.querySelector('#neo-debug-panel')?.textContent ?? '').slice(0, 200),
      keys: (window.__neo.getScene()?.decorations ?? []).map((i) => i.key).filter((k) => k.startsWith('dbg:')),
      labels: (window.__neo.getScene()?.decorations ?? []).filter((i) => i.kind === 'text').map((i) => i.text),
      api: typeof window.__neo.debug
    })`)
    {
      const info = JSON.parse(dbg)
      check('D26 画布上有路名 / 节点号 / 段号',
        info.labels.includes('road_ring L0 4n 环') && info.labels.includes('#0') && info.labels.includes('s0'),
        JSON.stringify(info.labels.slice(0, 8)))
      check('D26 面板与 __neo.debug() 都在',
        info.panel && info.panelText.includes('道路') && info.api === 'function' &&
        info.keys.some((key) => key.startsWith('dbg:dot:')),
        `panel=${info.panel} api=${info.api}`)
      const snapshotted = await evalJs('JSON.stringify({roads: window.__neo.debug().roads.map((r) => r.segmentLevels), events: window.__neo.debug().events.length})')
      const parsed = JSON.parse(snapshotted)
      check('D26 __neo.debug() 能一次导出（含段 level 与事件流）',
        parsed.roads.every((levels) => Array.isArray(levels)) && parsed.events >= 0, snapshotted.slice(0, 120))
    }

    /* ── 调试开关必须"点得到"（不能只靠记 URL 参数）──────────── */
    await goto(`${BASE}?fixture=004-roundabout`)
    const debugBefore = await evalJs(`JSON.stringify({ panel: !!document.querySelector('#neo-debug-panel'), labels: (window.__neo.getScene()?.decorations ?? []).filter((i) => i.kind === 'text').length })`)
    const debugButton = await evalJs(`(() => { const b = document.querySelector('.neo-toolbar__btn[data-action="debug"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    if (debugButton) await click(debugButton.x, debugButton.y)
    await sleep(200)
    const debugOn = await evalJs(`JSON.stringify({
      panel: !!document.querySelector('#neo-debug-panel'),
      labels: (window.__neo.getScene()?.decorations ?? []).filter((i) => i.kind === 'text').map((i) => i.text),
      active: document.querySelector('.neo-toolbar__btn[data-action="debug"]')?.classList.contains('is-active')
    })`)
    {
      const off = JSON.parse(debugBefore)
      const on = JSON.parse(debugOn)
      check('调试开关在工具栏上（点一下就有编号与面板，状态高亮）',
        debugButton !== null && off.panel === false && on.panel === true && on.active === true &&
        on.labels.includes('road_ring L0 4n 环'),
        `button=${!!debugButton} before=${off.panel} after=${on.panel} labels=${on.labels.slice(0, 3)}`)
    }
    if (debugButton) await click(debugButton.x, debugButton.y) // 关掉，避免影响后续断言

    /* ── 页面异常 ─────────────────────────────────────────── */
    for (const error of extensionErrors) console.log('INFO  浏览器扩展异常  ' + error.split('\n')[0])
    check('应用无未捕获 JS 异常', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300))
  } finally {
    try {
      ws?.close()
    } catch {
      /* 忽略 */
    }
    chrome.kill()
    await sleep(300)
    try {
      rmSync(profile, { recursive: true, force: true })
    } catch {
      /* 忽略 */
    }
  }

  const failed = results.filter((item) => !item.ok)
  console.log(`\n${results.length - failed.length} PASS / ${failed.length} FAIL`)
  if (failed.length) process.exitCode = 1
}

main().catch((err) => {
  console.error('[e2e] 失败：', err)
  process.exitCode = 1
})
