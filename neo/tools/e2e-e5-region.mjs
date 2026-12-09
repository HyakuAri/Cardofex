/**
 * E-5 · 地块工具与节点编辑的地块分支 · CDP 真浏览器端到端验证（手动跑）
 *
 * 跑法（**先起 dev server**）：
 * ```
 * cd neo
 * npm run dev -- --port 5273 --strictPort      # 另开一个终端
 * node tools/e2e-e5-region.mjs
 * ```
 * 截图默认输出到 `docs/changes/images`，可用 `NEO_E2E_OUT` 覆盖；`NEO_BASE` 覆盖地址。
 *
 * 覆盖（E-5 定稿 §3 / §8 的 M 条）：
 * - 工具栏第三个工具 = 地块；选项栏出现三个色块（陆地 / 绿地 / 水域）；
 * - 画 4 点 → `Enter` → 新地块（land，z=-3），一步历史；
 * - 选中已有地块后画重叠块 → **并入**（区域数不变、面积变大）；
 * - `Alt` + 画内部块 → **挖洞**（`holes` 出现）；
 * - 2 点 `Enter` → 拒绝（区域数不变）；
 * - 右键退一步 / `Esc` 全丢（草稿状态归零）；
 * - 换画笔（水域）→ 新地块 type=water、z=-1；
 * - 画完后 `Ctrl+Z` 撤销 → 区域数回到起点；
 * - **node-edit 的地块分支（E-5 收尾）**：点两下进子级 → `S` 出把手 → 拖把手 → 右键菜单
 *   （添加节点 / 简化，**没有反转**）→ 简化删一个角 → 右键+`Alt` 删角 → `Ctrl+Z` 还原；
 * - 页面无 JS 异常。
 *
 * 为什么手写：同 `e2e-e4-1.mjs` —— 只要 `Runtime.evaluate` + `Input.dispatch*` + 截图三件事。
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
  const profile = mkdtempSync(join(tmpdir(), 'neo-cdp-e5-region-'))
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
    const targets = await waitJson(`http://127.0.0.1:${PORT}/json/list`)
    const page = targets.find((item) => item.type === 'page')
    if (!page) throw new Error('没有 page target')
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true })
      ws.addEventListener('error', rej, { once: true })
    })

    let seq = 0
    const pending = new Map()
    const pageErrors = []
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
        if (!/^chrome-extension:/.test(details?.url ?? '')) pageErrors.push(error)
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

    async function goto(url) {
      await cdp('Page.navigate', { url })
      for (let i = 0; i < 200; i++) {
        try {
          const ready = await evalJs(
            `location.href === ${JSON.stringify(url)} && window.__neo && document.querySelector('#app')?.dataset.ready === '1'`,
          )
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

    /** 世界坐标 + **屏幕像素**偏移 → 客户端坐标（"离边 4.5px"这类断言必须按 px 算，不能按 km） */
    async function clientOfWorldPx(x, y, dx = 0, dy = 0) {
      return evalJs(`(() => {
        const v = window.__neo.getView()
        const c = document.querySelector('#app canvas')
        const r = c.getBoundingClientRect()
        return { x: (${x} - v.baseX) * v.scale + v.offsetX + r.left + (${dx}), y: (${y} - v.baseY) * v.scale + v.offsetY + r.top + (${dy}) }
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

    const ALT = 1
    const CTRL = 2

    const regions = () =>
      evalJs(`window.__neo.project.regions.map(r => ({
        id: r.id, type: r.type, z: r.z, n: r.points.length / 7,
        holes: (r.holes ?? []).reduce((s, l) => s + l.length, 0),
        pieces: (r.pieces ?? []).length,
      }))`)
    const regionById = async (id) => (await regions()).find((r) => r.id === id) ?? null
    /** 某条环的节点（`ring` 块下标，`hole` 为 holes[ring] 的 0 基下标） */
    const regionRing = (id, ring = 0, hole = null) =>
      evalJs(`(() => {
        const r = window.__neo.project.regions.find(x => x.id === ${JSON.stringify(id)})
        if (!r) return null
        const blocks = [r.points, ...(r.pieces ?? [])]
        const pts = ${hole === null ? `blocks[${ring}]` : `(r.holes ?? [])[${ring}]?.[${hole}]`}
        return pts ? { n: pts.length / 7, points: pts } : null
      })()`)
    const areaOf = (id) =>
      evalJs(`(() => {
        const r = window.__neo.project.regions.find(x => x.id === ${JSON.stringify(id)})
        const n = r.points.length / 7
        let sum = 0
        for (let i = 0; i < n; i++) {
          const a = i * 7, b = ((i + 1) % n) * 7
          sum += r.points[a] * r.points[b + 1] - r.points[b] * r.points[a + 1]
        }
        return Math.abs(sum / 2)
      })()`)

    /** 点一个工具按钮（左工具列） */
    async function toolbarClick(action) {
      const box = await evalJs(`(() => {
        const b = [...document.querySelectorAll('.neo-toolbar__btn')].find(x => x.dataset.action === ${JSON.stringify(action)})
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`)
      if (!box) throw new Error(`找不到工具按钮 ${action}`)
      await click(box.x, box.y)
    }

    /** 按世界坐标依次点几下（每下 = 一个角点） */
    async function clickWorld(points, extra = {}) {
      for (const [x, y] of points) {
        const s = await clientOfWorld(x, y)
        await click(s.x, s.y, extra)
      }
    }

    const draftNodes = () => evalJs('window.__neo.tools.status().draft?.nodes ?? 0')

    /* ── ① 工具栏 / 选项栏 ───────────────────────────────── */
    await goto(`${BASE}?fixture=r7-region`)

    const toolList = await evalJs('window.__neo.tools.list()')
    check(
      '工具表 = select / pen / region',
      JSON.stringify(toolList) === JSON.stringify(['select', 'pen', 'region']),
      JSON.stringify(toolList),
    )

    await toolbarClick('region')
    const active = await evalJs('window.__neo.tools.activeId')
    check('点工具栏第三格 → 地块工具激活', active === 'region', String(active))

    const swatches = await evalJs(`[...document.querySelectorAll('.neo-swatch')].map(b => b.dataset.value)`)
    check(
      '选项栏出现三个色块（陆地 / 绿地 / 水域）',
      JSON.stringify(swatches) === JSON.stringify(['land', 'green', 'water']),
      JSON.stringify(swatches),
    )

    /* ── ② 画一块 + Enter ────────────────────────────────── */
    const before = await regions()
    await clickWorld([
      [3.2, 6.6],
      [6.4, 6.6],
      [6.4, 7.8],
      [3.2, 7.8],
    ])
    check('四次单击 → 草稿 4 个点', (await draftNodes()) === 4, String(await draftNodes()))
    await key('Enter', 'Enter', 13)
    const afterDraw = await regions()
    check('4 点 + Enter → 新建一块地', afterDraw.length === before.length + 1, `${before.length} → ${afterDraw.length}`)
    const created = afterDraw[afterDraw.length - 1]
    check(
      '新建地块 = land / z=-3 / 4 节点',
      created.type === 'land' && created.z === -3 && created.n === 4,
      JSON.stringify(created),
    )
    const stepsAfterDraw = await evalJs('window.__neo.store.storeStats().history.steps')
    check('新建只落 1 步历史', stepsAfterDraw === 1, `steps=${stepsAfterDraw}`)
    const selAfterDraw = await evalJs('window.__neo.store.getState().selection.entries.map(e => e.id)')
    check('提交后选中结果（A3）', selAfterDraw.includes(created.id), JSON.stringify(selAfterDraw))
    await shot('e5-region-draw.png')

    /* ── ③ 选中已有地块 + 重叠 → 并入 ────────────────────── */
    await toolbarClick('select')
    const centerAt = await clientOfWorld(5.0, 3.0)
    await click(centerAt.x, centerAt.y)
    const picked = await evalJs('window.__neo.store.getState().selection.entries.map(e => e.kind + ":" + e.id)')
    check('单击选中已有地块 region_1', picked.length === 1 && picked[0] === 'region:region_1', JSON.stringify(picked))

    await toolbarClick('region')
    const areaBefore = await areaOf('region_1')
    await clickWorld([
      [3.0, 2.2],
      [4.0, 2.2],
      [4.0, 3.0],
      [3.0, 3.0],
    ])
    await key('Enter', 'Enter', 13)
    const afterUnion = await regions()
    const areaAfter = await areaOf('region_1')
    check(
      '重叠 → 并入 region_1（区域数不变、面积变大）',
      afterUnion.length === afterDraw.length && areaAfter > areaBefore,
      `${areaBefore.toFixed(3)} → ${areaAfter.toFixed(3)}`,
    )

    /* ── ④ Alt + 内部块 → 挖洞 ───────────────────────────── */
    const holesBefore = (await regionById('region_1'))?.holes ?? 0
    // 注意：布尔按**节点弦**算（E-5 定稿 §10 已知项），所以挖洞点要离曲线边界够远，
    // 否则咬到弦外的边界会变成"缺口"而不是洞。这里选全 4 角都在弦内的一块。
    await clickWorld(
      [
        [2.6, 3.6],
        [3.0, 3.6],
        [3.0, 3.95],
        [2.6, 3.95],
      ],
      { modifiers: ALT },
    )
    const altDraft = await draftNodes()
    check('Alt 画内部小块的草稿有 4 点', altDraft === 4, String(altDraft))
    await key('Enter', 'Enter', 13, ALT)
    await sleep(120)
    const afterCut = await regionById('region_1')
    const holesAfter = afterCut?.holes ?? 0
    const cutArea = await areaOf('region_1')
    const altHint = await evalJs('window.__neo.tools.status().hint')
    check(
      'Alt + 内部块 → 挖出洞',
      holesAfter === holesBefore + 1,
      `${holesBefore} → ${holesAfter} area=${cutArea.toFixed(3)} region=${JSON.stringify(afterCut)} (${altHint})`,
    )
    await shot('e5-region-alt-cut.png')

    /* ── ⑤ 2 点 Enter → 拒绝 ─────────────────────────────── */
    const countBeforeReject = (await regions()).length
    await clickWorld([
      [8.0, 12.0],
      [9.0, 12.0],
    ])
    await key('Enter', 'Enter', 13)
    const countAfterReject = (await regions()).length
    const hint = await evalJs('window.__neo.tools.status().hint')
    check('2 点 Enter → 拒绝（区域数不变 + 有提示）', countAfterReject === countBeforeReject && /3 个点/.test(hint), hint)

    /* ── ⑥ 右键退一步 / Esc 全丢 ─────────────────────────── */
    const nodesWithDraft = await draftNodes()
    await click(600, 400, { button: 'right' })
    const nodesAfterPop = await draftNodes()
    await key('Escape', 'Escape', 27)
    const draftAfterEsc = await evalJs('window.__neo.tools.status().draft')
    check(
      '右键退一步 → 少一个点；Esc → 草稿清空',
      nodesAfterPop === nodesWithDraft - 1 && draftAfterEsc === null,
      `${nodesWithDraft} → ${nodesAfterPop} → ${JSON.stringify(draftAfterEsc)}`,
    )

    /* ── ⑦ 换画笔（水域）→ 新建 type=water / z=-1 ────────── */
    await evalJs(`(() => {
      const b = [...document.querySelectorAll('.neo-swatch')].find(x => x.dataset.value === 'water')
      b?.click()
    })()`)
    await sleep(80)
    const paint = await evalJs('window.__neo.tools.status().region.type')
    check('点水域色块 → 画笔类型变 water', paint === 'water', String(paint))

    await clickWorld([
      [1.0, 12.6],
      [2.4, 12.6],
      [2.4, 13.6],
      [1.0, 13.6],
    ])
    await key('Enter', 'Enter', 13)
    const afterWater = await regions()
    const lastRegion = afterWater[afterWater.length - 1]
    check(
      '水域画笔 → 新地块 type=water / z=-1',
      lastRegion.type === 'water' && lastRegion.z === -1,
      JSON.stringify(lastRegion),
    )
    await shot('e5-region-water.png')

    /* ── ⑧ Ctrl+Z 撤销 ───────────────────────────────────── */
    const countBeforeUndo = (await regions()).length
    await key('z', 'KeyZ', 90, CTRL)
    const countAfterUndo = (await regions()).length
    check('Ctrl+Z 撤销新建 → 区域数 -1', countAfterUndo === countBeforeUndo - 1, `${countBeforeUndo} → ${countAfterUndo}`)

    /* ── ⑨ node-edit 的地块分支（E-5 收尾）───────────────── */
    // 用 ② 画的那个 4 点方块（(3.2,6.6)-(6.4,7.8)）当靶子：它在 ⑧ 之后仍在。
    await toolbarClick('select')
    const squareId = created.id
    const cornerClient = await clientOfWorld(3.2, 6.6) // 角本身（右键菜单用它：t≈0 → 不提供"添加节点"）
    // 角正好落在 evenodd 边界上，要素级命中会判空；所以先点面内、再点"离角 4px 的面内点"进子级
    const innerClient = await clientOfWorld(4.8, 7.2)
    const nearCornerClient = await clientOfWorld(3.22, 6.62)
    await click(innerClient.x, innerClient.y) // ① 要素级
    await click(nearCornerClient.x, nearCornerClient.y) // ② 再点进子级（角 #0）
    const subEntry = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    check(
      '地块子级：先选面、再点角 → 环上的点（@k0#n0）',
      subEntry?.kind === 'region' && subEntry?.type === 'node' && subEntry?.ring === 0 && subEntry?.node === 0,
      JSON.stringify(subEntry),
    )

    // 右键菜单（地块）：边上 → 添加节点 + 简化；**没有反转方向**（此时环还是直的，t=0.50 精确）
    const edgeClient = await clientOfWorld(4.8, 6.6)
    await click(edgeClient.x, edgeClient.y, { button: 'right' })
    const menuItems = await evalJs(`[...document.querySelectorAll('.neo-menu__item')].map(b => ({
      id: b.dataset.menuId, label: b.textContent,
    }))`)
    check(
      '地块右键菜单 = 添加节点 / 简化（没有反转方向）',
      menuItems.length === 2 && menuItems[0].id === 'add-node' && menuItems[1].id === 'simplify' &&
        /t=0\.50/.test(menuItems[0].label) && /@k0/.test(menuItems[0].label),
      JSON.stringify(menuItems),
    )
    const beforeInsert = await regionRing(squareId)
    await evalJs(`document.querySelector('.neo-menu__item[data-menu-id="add-node"]')?.click()`)
    await sleep(80)
    const afterInsert = await regionRing(squareId)
    check(
      '右键「添加节点」→ 环上多一个点',
      afterInsert.n === beforeInsert.n + 1,
      `${beforeInsert.n} → ${afterInsert.n}`,
    )

    // 右键在角上 → 只剩「简化」；点它 = 删光标那一个点（D36）
    const beforeSimplify = await regionRing(squareId)
    await click(cornerClient.x, cornerClient.y, { button: 'right' })
    const cornerMenu = await evalJs(`[...document.querySelectorAll('.neo-menu__item')].map(b => b.dataset.menuId)`)
    await evalJs(`document.querySelector('.neo-menu__item[data-menu-id="simplify"]')?.click()`)
    await sleep(80)
    const afterSimplify = await regionRing(squareId)
    check(
      '角上右键只有「简化」；执行后只少一个点（D36）',
      JSON.stringify(cornerMenu) === JSON.stringify(['simplify']) &&
        afterSimplify !== null && afterSimplify.n === beforeSimplify.n - 1,
      `${JSON.stringify(cornerMenu)} ${beforeSimplify.n} → ${afterSimplify?.n}`,
    )

    // 右键 + Alt：删 6px 内最近的角（与道路共用一个半径口径）；(3.2,7.8) 这个角还在
    const beforeAltDel = await regionRing(squareId)
    const altCornerClient = await clientOfWorld(3.2, 7.8)
    await click(altCornerClient.x, altCornerClient.y, { button: 'right', modifiers: ALT })
    const afterAltDel = await regionRing(squareId)
    const altDelHint = await evalJs('window.__neo.tools.status().hint')
    check(
      '右键+Alt → 删掉最近的地块角（1 步历史）',
      afterAltDel !== null && afterAltDel.n === beforeAltDel.n - 1 && /已简化/.test(altDelHint),
      `${beforeAltDel.n} → ${afterAltDel?.n} (${altDelHint})`,
    )
    await key('z', 'KeyZ', 90, CTRL)
    check('Ctrl+Z 还原右键+Alt 删掉的角', (await regionRing(squareId)).n === beforeAltDel.n)

    // 换一个还活着的角（(6.4,6.6)）：照同样的两步进子级 → `S` 出把手 → 拖把手 → `Ctrl+Z` 还原
    const emptyClient = await clientOfWorld(8.5, 1.5) // 空地：先把选区清空，下面两步才是"要素级 → 子级"
    await click(emptyClient.x, emptyClient.y)
    const liveInside = await clientOfWorld(4.8, 7.2)
    const liveCorner = await clientOfWorld(6.38, 6.62) // 离角 (6.4,6.6) 4px、仍在面内
    await click(liveInside.x, liveInside.y)
    await click(liveCorner.x, liveCorner.y)
    const liveEntry = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    const stepsBeforeS = await evalJs('window.__neo.store.storeStats().history.steps')
    await key('s', 'KeyS', 83)
    const smooth = await regionRing(squareId)
    const nodeIndex = Number.isInteger(liveEntry?.node) ? liveEntry.node : -1
    const k = nodeIndex * 7
    const handleOut = { x: smooth.points[k + 5], y: smooth.points[k + 6] }
    check(
      '地块角上按 S → 出入把手不再是自身（1 步历史）',
      nodeIndex >= 0 &&
        Math.abs(smooth.points[k + 3] - smooth.points[k]) + Math.abs(smooth.points[k + 4] - smooth.points[k + 1]) > 1e-9 &&
        (await evalJs('window.__neo.store.storeStats().history.steps')) === stepsBeforeS + 1,
      JSON.stringify({ nodeIndex, n: smooth.n, handleOut }),
    )

    // 拖出向把手 24 px → 坐标变化；松开 = 1 步事务
    const handleClient = await clientOfWorld(handleOut.x, handleOut.y)
    await mouse('mousePressed', handleClient.x, handleClient.y, { button: 'left', buttons: 1 })
    await mouse('mouseMoved', handleClient.x + 24, handleClient.y, { button: 'none', buttons: 1 })
    await mouse('mouseReleased', handleClient.x + 24, handleClient.y, { button: 'left', buttons: 0 })
    await sleep(60)
    const dragged = await regionRing(squareId)
    check(
      '拖地块角的手柄 → 出向坐标变化（1 步事务）',
      Math.abs(dragged.points[k + 5] - smooth.points[k + 5]) > 1e-6,
      `${smooth.points[k + 5].toFixed(4)} → ${dragged.points[k + 5].toFixed(4)}`,
    )
    await key('z', 'KeyZ', 90, CTRL)
    const afterUndoHandle = await regionRing(squareId)
    check(
      'Ctrl+Z 撤销手柄拖动 → 回到 S 之后的位置',
      Math.abs(afterUndoHandle.points[k + 5] - smooth.points[k + 5]) < 1e-9,
      `${afterUndoHandle.points[k + 5]}`,
    )
    await shot('e5-region-node-edit.png')

    /* ── ⑩ 组 0 修复回归：B2 光标/平移 · B9 草稿闭合 · B8 颜色=操作 ── */
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    // B2：悬停时光标必须是合法 CSS 值；中键在画布外松开也要结束平移，之后左键还能选
    const roadPt = await evalJs('(() => { const r = window.__neo.project.roads[0]; return { x: r.points[0], y: r.points[1] } })()')
    const hoverPt = await clientOfWorld(roadPt.x, roadPt.y)
    await mouse('mouseMoved', hoverPt.x, hoverPt.y)
    await sleep(120)
    const hoverCursor = await evalJs("document.querySelector('#app canvas').style.cursor")
    const c0 = await clientOfWorld(5, 4)
    await mouse('mousePressed', c0.x, c0.y, { button: 'middle', buttons: 4 })
    await mouse('mouseMoved', c0.x + 40, c0.y + 20, { button: 'none', buttons: 4 })
    await mouse('mouseReleased', 4, 4, { button: 'middle', buttons: 0 }) // 画布外松开
    await sleep(150)
    const panning = await evalJs('window.__neo.inputs.isPanning()')
    const roadPt2 = await evalJs('(() => { const r = window.__neo.project.roads[0]; return { x: r.points[0], y: r.points[1] } })()')
    const clickPt = await clientOfWorld(roadPt2.x, roadPt2.y)
    await click(clickPt.x, clickPt.y)
    const selAfterPan = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.kind + ":" + e.id)')
    check(
      'B2 悬停光标是合法 CSS 值（不再卡在 grab/grabbing）',
      /^(default|pointer|crosshair|grab|grabbing)$/.test(hoverCursor ?? ''),
      JSON.stringify(hoverCursor),
    )
    check(
      'B2 中键在画布外松开 → 平移结束，随后左键仍能选中',
      panning === false && selAfterPan.length === 1,
      `panning=${panning} sel=${JSON.stringify(selAfterPan)}`,
    )

    // B9：3 点 + 点回起点 → 锁住（点数不变、无橡皮筋、再点不加）
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    await toolbarClick('region')
    for (const [x, y] of [[8.5, 3], [10.5, 3], [10.5, 5]]) {
      const c = await clientOfWorld(x, y)
      await click(c.x, c.y)
    }
    const startPt = await clientOfWorld(8.5, 3)
    await click(startPt.x, startPt.y)
    const draftAfterClose = await evalJs('window.__neo.tools.status().draft')
    const awayPt = await clientOfWorld(12.5, 6.5)
    await mouse('mouseMoved', awayPt.x, awayPt.y)
    await sleep(150)
    const draftPathNodes = await evalJs("(window.__neo.getScene().decorations.find((d) => d.key === 'deco:draft')?.geometry.points.length ?? 0) / 7")
    await click(awayPt.x, awayPt.y) // 闭合后再点 → 不应加点
    const draftAfterExtra = await evalJs('window.__neo.tools.status().draft')
    check(
      'B9 点回起点 → 锁住：点数不变、无橡皮筋、再点不加点',
      draftAfterClose?.locked === true && draftAfterClose?.nodes === 3 && draftAfterExtra?.nodes === 3 && draftPathNodes === 3,
      JSON.stringify({ draftAfterClose, draftAfterExtra, draftPathNodes }),
    )
    await key('Enter', 'Enter', 13)
    const createdAfterClose = await evalJs('window.__neo.project.regions.length')
    check('B9 闭合后 Enter 正常收尾（新建 3 点地块）', createdAfterClose === 4, `regions=${createdAfterClose}`)

    // B8：红=减、绿=加；松/按 Alt 的那一刻预览就跟着变，提交与预览同源
    // 面积要算**含洞 / 副块**的总面积（`areaOf` 只看外环，挖洞时外环不变 → 会假阳性）
    const areaTotalOf = (id) =>
      evalJs(`(() => {
        const r = window.__neo.project.regions.find((x) => x.id === ${JSON.stringify(id)})
        const area = (pts) => { const n = pts.length / 7; let s = 0; for (let i = 0; i < n; i++) { const a = i * 7, b = ((i + 1) % n) * 7; s += pts[a] * pts[b + 1] - pts[b] * pts[a + 1] } return Math.abs(s / 2) }
        let total = area(r.points) + (r.pieces ?? []).reduce((t, p) => t + area(p), 0)
        total -= (r.holes ?? []).reduce((t, list) => t + (list ?? []).reduce((u, h) => u + area(h), 0), 0)
        return total
      })()`)
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const selectPt = await clientOfWorld(3.0, 4.2)
    await click(selectPt.x, selectPt.y) // 选中 region_1
    await toolbarClick('region')
    const areaBeforeUnion = await areaTotalOf('region_1')
    for (const [x, y] of [[4.6, 3.2], [6.6, 3.2], [6.6, 5.2], [4.6, 5.2]]) {
      const c = await clientOfWorld(x, y)
      await click(c.x, c.y, { modifiers: ALT })
    }
    const toneRed = await evalJs("window.__neo.getScene().decorations.find((d) => d.key === 'deco:draft')?.style?.stroke ?? null")
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 })
    await sleep(120)
    const toneGreen = await evalJs("window.__neo.getScene().decorations.find((d) => d.key === 'deco:draft')?.style?.stroke ?? null")
    await key('Enter', 'Enter', 13) // 不带 Alt
    const unionHint = await evalJs('window.__neo.tools.status().hint')
    const areaAfterUnion = await areaTotalOf('region_1')
    check(
      'B8 按住 Alt 画 → 红；松开 Alt 预览立刻变绿；Enter 按"并"执行（不再红着却并）',
      toneRed === '#E5484D' && toneGreen === '#2E7D32' && /并入/.test(unionHint) && areaAfterUnion > areaBeforeUnion,
      JSON.stringify({ toneRed, toneGreen, unionHint, areaBeforeUnion, areaAfterUnion }),
    )

    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const selectPt2 = await clientOfWorld(3.0, 4.2)
    await click(selectPt2.x, selectPt2.y)
    await toolbarClick('region')
    const areaBeforeCut = await areaTotalOf('region_1')
    for (const [x, y] of [[3.6, 3.0], [5.0, 3.0], [5.0, 4.0], [3.6, 4.0]]) {
      const c = await clientOfWorld(x, y)
      await click(c.x, c.y) // 不按 Alt → 绿
    }
    const toneAdd = await evalJs("window.__neo.getScene().decorations.find((d) => d.key === 'deco:draft')?.style?.stroke ?? null")
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: ALT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: ALT })
    await sleep(140)
    const toneCut = await evalJs("window.__neo.getScene().decorations.find((d) => d.key === 'deco:draft')?.style?.stroke ?? null")
    await key('Enter', 'Enter', 13, ALT)
    const cutHint = await evalJs('window.__neo.tools.status().hint')
    const areaAfterCut = await areaTotalOf('region_1')
    check(
      'B8 不按 Alt 画 → 绿；按下 Alt 预览立刻变红；Enter 按"减"执行',
      toneAdd === '#2E7D32' && toneCut === '#E5484D' && /挖掉/.test(cutHint) && areaAfterCut < areaBeforeCut,
      JSON.stringify({ toneAdd, toneCut, cutHint, areaBeforeCut, areaAfterCut }),
    )

    /* ── 组 1 · 曲线口径（B1 / B4 / B5 / B10）───────────────
     * 一条判据贯穿：命中必须跟着**画面**（贝塞尔）走，不是节点弦。
     * 探针点在页面里算：曲线点与弦中点的中点 → 一定"曲线内、弦外"，
     * 且离曲线 ≥ 12px（否则 6px 环边带会把结论搅浑）。
     */
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const emptyAway = await clientOfWorld(8.5, 1.5) // 空地：清选区用（也在画布内）
    await toolbarClick('region')
    for (const [x, y] of [[11.8, 2.0], [14.4, 2.0], [14.4, 4.2], [11.8, 4.2]]) {
      const c = await clientOfWorld(x, y)
      await click(c.x, c.y)
    }
    await key('Enter', 'Enter', 13)
    const rectA = await evalJs(`(() => {
      const rs = window.__neo.project.regions
      const r = rs[rs.length - 1]
      return { id: r.id, n: r.points.length / 7, regions: rs.length }
    })()`)
    check('组 1：空地上单击画一块矩形（4 角、无手柄）', rectA.n === 4 && rectA.id === 'region_4', JSON.stringify(rectA))
    // 命中 / 子级 / S / Del 都是**选择工具**的行为，所以先切回去（地块工具会把这些点击当画点）
    await toolbarClick('select')
    await key('Escape', 'Escape', 27)

    // B1：贴住环边 4.5px 也算命中；8px 外是空地（与选道路同口径）。此时 4 条边都还是直线。
    const edgeOut4 = await clientOfWorldPx(13.1, 4.2, 0, 4.5) // 下边界 (y=4.2) 外 4.5 px
    const edgeOut8 = await clientOfWorldPx(13.1, 4.2, 0, 8) // 外 8 px
    await click(emptyAway.x, emptyAway.y)
    await click(edgeOut4.x, edgeOut4.y)
    const hitEdgeIn = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    await click(emptyAway.x, emptyAway.y)
    await click(edgeOut8.x, edgeOut8.y)
    const selEdgeOut = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.id)')
    check(
      'B1 环边 4.5px 内 → 要素级命中（不用先点面内）；8px 外 → 空地',
      hitEdgeIn?.id === rectA.id && hitEdgeIn?.type === 'feature' && selEdgeOut.length === 0,
      JSON.stringify({ in: hitEdgeIn, out: selEdgeOut }),
    )

    // B4 / B5 的靶子就用这块：选中角 #2 → `S` 出对称手柄 → **把出手柄拖出去 120px**（曲面向外鼓）
    // 注：拖动必须停在画布内 —— 松手落在画布外时 pointerup 不发给画布（真机也一样）。
    const insideProbe = await clientOfWorld(13.1, 3.1)
    await toolbarClick('select')
    await click(insideProbe.x, insideProbe.y)
    const cornerB4 = await clientOfWorldPx(14.4, 4.2, -4, -4)
    await click(cornerB4.x, cornerB4.y)
    const subB4 = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    await key('s', 'KeyS', 83)
    const afterS = await regionRing(rectA.id)
    const handleB4 = await clientOfWorldPx(afterS.points[2 * 7 + 5], afterS.points[2 * 7 + 6])
    await mouse('mousePressed', handleB4.x, handleB4.y, { button: 'left', buttons: 1 })
    await mouse('mouseMoved', handleB4.x - 120, handleB4.y + 120, { button: 'none', buttons: 1 })
    await sleep(20)
    await mouse('mouseReleased', handleB4.x - 120, handleB4.y + 120, { button: 'left', buttons: 0 })
    await sleep(120)

    /** 找"曲线内 / 弦外 / 离曲线 ≥ 12px"的探针点（扫全部段，取鼓得最狠的那个） */
    const probeOf = (id) =>
      evalJs(`(() => {
        const r = window.__neo.project.regions.find((x) => x.id === ${JSON.stringify(id)})
        const pts = r.points
        const n = pts.length / 7
        const view = window.__neo.getView()
        const at = (i) => { const k = (((i % n) + n) % n) * 7; return { x: pts[k], y: pts[k+1], ix: pts[k+3], iy: pts[k+4], ox: pts[k+5], oy: pts[k+6] } }
        const cp = (a, b, t) => { const mt = 1 - t; return {
          x: mt*mt*mt*a.x + 3*mt*mt*t*a.ox + 3*mt*t*t*b.ix + t*t*t*b.x,
          y: mt*mt*mt*a.y + 3*mt*mt*t*a.oy + 3*mt*t*t*b.iy + t*t*t*b.y } }
        const insideChord = (x, y) => { let inside = false
          for (let i = 0, j = n - 1; i < n; j = i++) {
            const a = at(j), b = at(i)
            if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside
          }
          return inside }
        const distPx = (a, b, x, y) => { let best = Infinity
          for (let k = 0; k <= 96; k++) { const p = cp(a, b, k / 96); best = Math.min(best, Math.hypot((p.x - x) * view.scale, (p.y - y) * view.scale)) }
          return best }
        let out = null
        for (let seg = 0; seg < n; seg++) {
          const a = at(seg), b = at(seg + 1)
          for (const t of [0.3, 0.4, 0.5, 0.6, 0.7]) {
            const c = cp(a, b, t)
            const m = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
            const sagPx = Math.hypot((c.x - m.x) * view.scale, (c.y - m.y) * view.scale)
            if (sagPx < 24) continue
            const p = { x: (c.x + m.x) / 2, y: (c.y + m.y) / 2 }
            if (insideChord(p.x, p.y)) continue
            const d = distPx(a, b, p.x, p.y)
            if (d < 12) continue
            if (!out || sagPx > out.sagPx) out = { seg, t, sagPx, probe: p, distToCurvePx: d }
          }
        }
        return out
      })()`)

    // B4：直接点"曲线内、弦外、离边 > 12px"的鼓包（弦口径下这里是空地）
    const probeB4 = await probeOf(rectA.id)
    if (probeB4) {
      await click(emptyAway.x, emptyAway.y) // 清选区 → 这一下必须是**要素级**命中
      const c = await clientOfWorld(probeB4.probe.x, probeB4.probe.y)
      await click(c.x, c.y)
    }
    const selB4 = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.id)')
    check(
      'B4 点"曲线内、弦外、离边 > 12px"的鼓包 → 选中这块地（弦口径下这里是空地）',
      subB4?.type === 'node' && !!probeB4 && probeB4.distToCurvePx >= 12 && selB4.includes(rectA.id),
      JSON.stringify({ sub: subB4, probe: probeB4, after: selB4 }),
    )
    await shot('e5-region-b4-curve-hit.png')

    // B5：删掉鼓包旁边的那个角（新段沿用幸存手柄 → 鼓得更远），鼓包同样点得中
    const delClient = await clientOfWorldPx(11.8, 4.2, 4, 4)
    await click(emptyAway.x, emptyAway.y)
    await click(insideProbe.x, insideProbe.y)
    await click(delClient.x, delClient.y)
    const subBeforeDel = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    await key('Delete', 'Delete', 46)
    const afterDel = await regionRing(rectA.id)
    const probeB5 = await probeOf(rectA.id)
    if (probeB5) {
      await click(emptyAway.x, emptyAway.y) // 清选区：下面这一下必须是"要素级命中"
      const c = await clientOfWorld(probeB5.probe.x, probeB5.probe.y)
      await click(c.x, c.y)
    }
    const selB5 = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.id)')
    check(
      'B5 简化删角后新段鼓出去 → 鼓包点得中（删后 3 点，探针 12px 外）',
      subBeforeDel?.type === 'node' && afterDel?.n === 3 && !!probeB5 && probeB5.distToCurvePx >= 12 && selB5.includes(rectA.id),
      JSON.stringify({ subBeforeDel, n0: 4, n1: afterDel?.n, probe: probeB5, after: selB5 }),
    )

    // B10：用真 bundle 的布尔路径做"框包住整块 → 交集 = 原块"，面积与点数都不许变
    const b10 = await evalJs(`(async () => {
      const mod = await import('/src/l5-commands/region.js')
      const rc = await import('/src/l0-geom/region-curve.js')
      const poly = await import('/src/l0-geom/polygon.js')
      const p = window.__neo.project
      const r = p.regions.find((x) => x.id === 'region_1')
      const before = poly.geometryArea(rc.curveRegionSource(r).geometry)
      const rings = [r.points, ...(r.pieces ?? [])]
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const ring of rings) for (let i = 0; i < ring.length / 7; i++) {
        const x = ring[i * 7], y = ring[i * 7 + 1]
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      }
      const pad = 1
      const box = [[minX - pad, minY - pad], [maxX + pad, minY - pad], [maxX + pad, maxY + pad], [minX - pad, maxY + pad]]
        .flatMap(([x, y]) => [x, y, -3, x, y, x, y])
      const res = mod.booleanRegion(p, 'region_1', box, 'intersect')
      const next = res.project.regions.find((x) => x.id === 'region_1')
      const after = poly.geometryArea(rc.curveRegionSource(next).geometry)
      const handles = (pts) => { let curved = 0
        for (let i = 0; i < pts.length / 7; i++) { const k = i * 7
          if (Math.abs(pts[k + 3] - pts[k]) + Math.abs(pts[k + 5] - pts[k]) > 1e-9) curved += 1 }
        return curved }
      return { ok: res.ok, before, after, nodes0: r.points.length / 7, nodes1: next.points.length / 7,
        curved0: handles(r.points), curved1: handles(next.points), stats: res.stats }
    })()`)
    check(
      'B10 交集（框包住整块）= 原块：面积误差 ≤0.5%、点数不变、曲线手柄还在（鼓包没被弦切掉）',
      b10?.ok === true &&
        Math.abs(b10.after - b10.before) <= b10.before * 0.005 &&
        b10.nodes1 === b10.nodes0 &&
        b10.curved1 >= b10.curved0 &&
        b10.stats?.curves > 0,
      JSON.stringify(b10),
    )

    /* ── ⑫ 组 2 · 合法化（B12 / B10 第二半；D48 / D49）──────────────
     * 一条判据贯穿：**非法形状在提交那一下被拆成合法块**（数据 / 画面 / 命中三处都不许丢形状），
     * 拆的结果是 **2 步历史**（原命令 + 修形状）—— `Ctrl+Z` 先回麻花、再回操作前；
     * 而"退回麻花"的状态里，那块 evenodd 填起来的面积必须**点得中**（B12 / D48 拍板 2）。
     */
    const clipperResources = () =>
      evalJs(`performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.includes('clipper'))`)
    const illegalOf = (id) =>
      evalJs(`(() => {
        const r = window.__neo.debug().regions.find((x) => x.id === ${JSON.stringify(id)})
        if (!r) return null
        return { illegal: r.illegal, reason: r.illegalReason, blocks: 1 + (r.pieces ?? []).length,
          holes: (r.holes ?? []).reduce((n, l) => n + (l ?? []).length, 0), nodes: r.nodes }
      })()`)
    const waitFor = async (fn, ms = 5000) => {
      const t0 = Date.now()
      for (;;) {
        const value = await fn()
        if (value) return value
        if (Date.now() - t0 > ms) return null
        await sleep(120)
      }
    }
    const statusText = () => evalJs("document.querySelector('.neo-status__main')?.textContent ?? ''")
    /** 主块 + 副块 − 洞（鞋带公式；合法化后都是直线段，够用） */
    const totalAreaOf = (id) =>
      evalJs(`(() => {
        const r = window.__neo.project.regions.find((x) => x.id === ${JSON.stringify(id)})
        const area = (pts) => { const n = pts.length / 7; let s = 0
          for (let i = 0; i < n; i++) { const a = i * 7, b = ((i + 1) % n) * 7; s += pts[a] * pts[b + 1] - pts[b] * pts[a + 1] } return Math.abs(s / 2) }
        let total = area(r.points) + (r.pieces ?? []).reduce((t, p) => t + area(p), 0)
        total -= (r.holes ?? []).reduce((t, l) => t + (l ?? []).reduce((u, h) => u + area(h), 0), 0)
        return total
      })()`)

    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const clipperBefore = await clipperResources('clipper')
    check(
      '组 2：合法编辑路径**不加载 clipper**（它只在真非法时才按需取，不进主包）',
      clipperBefore.length === 0,
      JSON.stringify(clipperBefore.slice(0, 3)),
    )

    // ① 草稿收尾画一个蝴蝶结（4 个点交叉）→ Enter → 自动拆成 2 块
    await toolbarClick('region')
    const countBeforeBow = (await regions()).length
    const stepsBeforeBow = await evalJs('window.__neo.store.storeStats().history.steps')
    await clickWorld([
      [10.2, 4.6],
      [13.2, 7.2],
      [13.2, 4.6],
      [10.2, 7.2],
    ])
    await key('Enter', 'Enter', 13)
    const bow = await waitFor(async () => {
      const list = await regions()
      const last = list[list.length - 1]
      return last && last.pieces >= 1 ? last : null
    })
    const bowState = bow ? await illegalOf(bow.id) : null
    const bowArea = bow ? await totalAreaOf(bow.id) : 0
    const bowSteps = await evalJs('window.__neo.store.storeStats().history.steps')
    const bowText = await statusText()
    const clipperAfter = await clipperResources()
    check(
      '组 2：蝴蝶结收尾 → 自动拆成 2 块（3+3 节点、面积 3.9 守恒、不再非法、提示一句、2 步历史）',
      !!bow &&
        (await regions()).length === countBeforeBow + 1 &&
        bow.pieces === 1 &&
        bow.n === 3 &&
        Math.abs(bowArea - 3.9) < 0.1 &&
        bowState?.illegal === false &&
        bowSteps === stepsBeforeBow + 2 &&
        /拆成 2 块/.test(bowText),
      JSON.stringify({ bow: bowState, area: bowArea, steps: bowSteps, text: bowText.slice(0, 90) }),
    )
    check(
      '组 2：真非法时才把 clipper 按需拉进来（chunk 请求出现）',
      clipperAfter.length >= 1,
      JSON.stringify(clipperAfter.slice(0, 2).map((n) => n.split('/').pop())),
    )

    // ② Ctrl+Z：一次回麻花、两次回操作前（历史 = 原命令 + 修形状）
    await key('z', 'KeyZ', 90, CTRL)
    const undo1 = await illegalOf(bow.id)
    await key('z', 'KeyZ', 90, CTRL)
    const undo2 = await regions()
    check(
      '组 2：Ctrl+Z 一次回到麻花（自交、没有副块）、两次回到操作前（这块地没了）',
      undo1?.illegal === true && undo1?.blocks === 1 && undo2.length === countBeforeBow,
      JSON.stringify({ undo1, regions: undo2.length }),
    )

    // ③ 真拖角：把一个**主环**的角拖进块内 → 原有的洞被挤到外面 → 提交后自动合法化；
    //    Ctrl+Z 回麻花后，洞那块 evenodd 填充必须点得中（B12 / D48 拍板 2）
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const selPt = await clientOfWorld(3.0, 4.2) // 主块内、洞外、离 road_1 > 1 km（B8 用过的同一个点）
    await click(selPt.x, selPt.y) // 选中 region_1
    const selAfterSelect = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.kind + ":" + e.id)')
    const structBefore = await illegalOf('region_1')
    const mainCorner = await clientOfWorld(7.1, 4) // 主环右顶点 = k0#n1
    await click(mainCorner.x, mainCorner.y) // 再点一下进子级、选中这个角
    const subMain = await evalJs('window.__neo.store.getState().selection.entries[0] ?? null')
    const dragTo = await clientOfWorld(4.2, 4.2) // 拖进块中心 → 主环被挤成窄条，洞就露到外面
    await mouse('mousePressed', mainCorner.x, mainCorner.y, { button: 'left', buttons: 1 })
    await mouse('mouseMoved', dragTo.x, dragTo.y, { button: 'none', buttons: 1 })
    await sleep(40)
    await mouse('mouseReleased', dragTo.x, dragTo.y, { button: 'left', buttons: 0 })
    const changed = (state) =>
      !!state && (state.blocks !== structBefore.blocks || state.holes !== structBefore.holes || state.nodes !== structBefore.nodes)
    const fixedByDrag = await waitFor(async () => {
      const state = await illegalOf('region_1')
      return state && state.illegal === false && changed(state) ? state : null
    })
    check(
      '组 2：拖角把主环挤成窄条（洞被挤到外面）→ 提交后自动拆块（结构变了、不再非法）',
      selAfterSelect.length === 1 &&
        selAfterSelect[0] === 'region:region_1' &&
        subMain?.type === 'node' &&
        subMain?.kind === 'region' &&
        !!fixedByDrag,
      JSON.stringify({ selAfterSelect, sub: subMain, before: structBefore, after: fixedByDrag }),
    )

    await key('z', 'KeyZ', 90, CTRL) // 回麻花
    const twisted = await illegalOf('region_1')
    /** 探针：在洞里、但不在任何外环里（> 12 px）→ 那里的填充**只可能**由洞的反转形成（B12） */
    const fillProbe = await evalJs(`(() => {
      const r = window.__neo.project.regions.find((x) => x.id === 'region_1')
      const pairsOf = (pts) => { const n = pts.length / 7; const out = []; for (let i = 0; i < n; i++) out.push([pts[i * 7], pts[i * 7 + 1]]); return out }
      const inRing = (poly, x, y) => { let inside = false
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const a = poly[j], b = poly[i]
          if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside }
        return inside }
      const distPx = (poly, x, y) => { let best = Infinity
        for (let i = 0; i < poly.length; i++) { const a = poly[i], b = poly[(i + 1) % poly.length]
          const dx = b[0] - a[0], dy = b[1] - a[1]
          const len = dx * dx + dy * dy
          const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len))
          best = Math.min(best, Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy))) }
        return best }
      const blocks = [r.points, ...(r.pieces ?? [])].map(pairsOf)
      const holes = (r.holes ?? []).flat().map(pairsOf)
      if (!holes.length) return null
      const view = window.__neo.getView()
      for (const hole of holes) {
        const xs = hole.map((p) => p[0]), ys = hole.map((p) => p[1])
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
        for (let i = 1; i < 16; i++) for (let j = 1; j < 16; j++) {
          const x = minX + ((maxX - minX) * i) / 16, y = minY + ((maxY - minY) * j) / 16
          if (!inRing(hole, x, y)) continue
          if (blocks.some((block) => inRing(block, x, y))) continue
          const d = Math.min(...[...blocks, ...holes].map((poly) => distPx(poly, x, y))) * view.scale
          if (d >= 12) return { x, y, distPx: d }
        }
      }
      return null
    })()`)
    await key('Escape', 'Escape', 27)
    let selB12 = []
    if (fillProbe) {
      const p = await clientOfWorld(fillProbe.x, fillProbe.y)
      await click(p.x, p.y)
      selB12 = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.id)')
    }
    check(
      'B12：Ctrl+Z 退回麻花后，"洞的反转"填起来的那块（离任何环边 ≥12px）点得中 → 选中 region_1',
      twisted?.illegal === true && !!fillProbe && selB12.includes('region_1'),
      JSON.stringify({ twisted, probe: fillProbe, selection: selB12 }),
    )
    // ④ 布尔前的闸门：目标地块非法 → 先拆块、这次不提交；拆完再按一次 Enter 才并入
    await toolbarClick('region')
    const stepsBeforeGate = await evalJs('window.__neo.store.storeStats().history.steps')
    const regionsBeforeGate = (await regions()).length
    await clickWorld([
      [2.6, 4.6],
      [4.6, 4.6],
      [4.6, 6.2],
      [2.6, 6.2],
    ])
    await key('Enter', 'Enter', 13) // 第一次：被闸门拦下
    const gateHint = await evalJs('window.__neo.tools.status().hint')
    const gateState = {
      steps: await evalJs('window.__neo.store.storeStats().history.steps'),
      regions: (await regions()).length,
      stepsBefore: stepsBeforeGate,
      regionsBefore: regionsBeforeGate,
    }
    const gateFixed = await waitFor(async () => {
      const state = await illegalOf('region_1')
      return state && state.illegal === false ? state : null
    })
    const areaBeforeGateUnion = await totalAreaOf('region_1')
    await key('Enter', 'Enter', 13) // 第二次：目标已经合法，正常并入
    const gateUnionHint = await evalJs('window.__neo.tools.status().hint')
    const areaAfterGateUnion = await totalAreaOf('region_1')
    check(
      '组 2：布尔前闸门（D45）——目标非法时拦下并先拆块，拆完再按 Enter 才并入',
      /再按一次/.test(gateHint ?? '') &&
        gateState.steps <= gateState.stepsBefore + 1 && // 最多只是"拆块"那一步，没有布尔
        gateState.regions === gateState.regionsBefore &&
        !!gateFixed &&
        /并入/.test(gateUnionHint ?? '') &&
        areaAfterGateUnion > areaBeforeGateUnion,
      JSON.stringify({ gateHint, gateState, gateFixed, gateUnionHint, areaBeforeGateUnion, areaAfterGateUnion }),
    )
    await shot('e5-region-legalize.png')

    /* ── ⑪ 地块的调试信息（D26 增补：每个角 / 每条边 / 每条环）── */
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    const expected = await evalJs(`(() => {
      const ringsOf = (r) => {
        const out = [{ points: r.points }]
        for (const piece of r.pieces ?? []) out.push({ points: piece })
        for (const list of r.holes ?? []) for (const hole of list ?? []) out.push({ points: hole })
        return out
      }
      let nodes = 0
      for (const region of window.__neo.project.regions) for (const ring of ringsOf(region)) nodes += ring.points.length / 7
      return { nodes, regions: window.__neo.project.regions.length, rings: window.__neo.project.regions.reduce((n, r) => n + ringsOf(r).length, 0) }
    })()`)
    const dbg = await evalJs(`(() => {
      const d = window.__neo.getScene().decorations
      return {
        heads: d.filter((x) => x.key.startsWith('dbg:region:')).length,
        dots: d.filter((x) => x.key.startsWith('dbg:region-dot:')).length,
        nodes: d.filter((x) => x.key.startsWith('dbg:region-node:')).length,
        segs: d.filter((x) => x.key.startsWith('dbg:region-seg:')).length,
        texts: d.filter((x) => x.kind === 'text').map((x) => x.text),
      }
    })()`)
    check(
      '画布上每个地块角 / 每条边都有编号（数量 = 各环节点数之和）',
      dbg.nodes === expected.nodes && dbg.segs === expected.nodes && dbg.dots === expected.nodes && dbg.heads === expected.regions,
      JSON.stringify({ expected, got: { dots: dbg.dots, nodes: dbg.nodes, segs: dbg.segs, heads: dbg.heads } }),
    )
    check(
      '主环裸 #i / 洞 h0#i / 副块 k1#i（同一套写法，不会互相冒充）',
      dbg.texts.includes('#0') && dbg.texts.includes('h0#0') && dbg.texts.includes('k1#0') && dbg.texts.includes('h0s0') && dbg.texts.includes('k1s0'),
      JSON.stringify(dbg.texts.filter((t) => /^(k\d+|h\d+)?#\d+$/.test(t) || /^(k\d+|h\d+)?s\d+$/.test(t)).slice(0, 14)),
    )

    const panelText = await evalJs("document.querySelector('#neo-debug-panel')?.textContent ?? ''")
    check(
      '面板「地块」段列出每块 + 每条环的节点数（k0 / h0 / k1）',
      /地块/.test(panelText) && /region_1 land/.test(panelText) && /k0 \d+n/.test(panelText) && /h0 \d+n/.test(panelText) && /k1 \d+n/.test(panelText),
      String(panelText.length),
    )

    const node0 = await evalJs('(() => { const r = window.__neo.project.regions.find((x) => x.id === "region_1"); return { x: r.points[0], y: r.points[1] } })()')
    const hoverClient = await clientOfWorld(node0.x, node0.y)
    await mouse('mouseMoved', hoverClient.x, hoverClient.y)
    await sleep(150)
    const hoverLabel = await evalJs("window.__neo.getScene().decorations.find((x) => x.key === 'dbg:hover')?.text ?? null")
    check('悬停地块角 → 画布写完整地址（region:region_1@k0#n0）', /region:region_1@k0#n0/.test(hoverLabel ?? ''), String(hoverLabel))

    const geo = await evalJs(`(() => {
      const r = window.__neo.debug().regions.find((x) => x.id === 'region_1')
      return { rings: r.rings.map((x) => ({ ring: x.ring, hole: x.hole, address: x.address, nodes: x.nodes, seg0: (x.segments ?? [])[0] }) ), points0: r.rings[0].points[0] }
    })()`)
    check(
      '__neo.debug() 的地块 = 每条环一条记录（环地址 / 点数 / 边地址 / 逐点坐标）',
      geo.rings.length === 3 &&
        geo.rings[0].address === 'region:region_1@k0' &&
        geo.rings[1].address === 'region:region_1@k0h0' &&
        geo.rings[1].seg0 === 'region:region_1@k0h0s0' &&
        geo.rings[2].address === 'region:region_1@k1' &&
        typeof geo.points0?.[0] === 'number',
      JSON.stringify(geo),
    )
    await shot('e5-region-debug.png')

    /* ── ⑬ 组 3 · 独立副块删除 + B7 地块拆分 + B11 删点钳制 ─────────── */
    await goto(`${BASE}?fixture=r7-region&debug=1`)
    // ① 独立副块 Del：点击 region_1 → 进子级点击副块 k1 内部 → Del 只删副块、主块与洞保留
    const k1Pt = await clientOfWorld(8.9, 2.7)
    await click(k1Pt.x, k1Pt.y) // 选中 region_1（要素级）
    await click(k1Pt.x, k1Pt.y) // 再点进子级 → 命中 @k1
    const selK1 = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.type + ":" + e.id + "@k" + e.ring)')
    const stepsBeforeDelK1 = await evalJs('window.__neo.store.storeStats().history.steps')
    await key('Delete', 'Delete', 46)
    const afterDelK1 = await evalJs(`(() => {
      const r = window.__neo.project.regions.find((x) => x.id === 'region_1')
      return {
        exists: !!r,
        pieces: (r?.pieces ?? []).length,
        holes: (r?.holes?.[0] ?? []).length,
        sel: window.__neo.store.getState().selection.entries.length,
        steps: window.__neo.store.storeStats().history.steps,
      }
    })()`)
    await key('z', 'KeyZ', 90, CTRL)
    const piecesRestored = await evalJs('window.__neo.project.regions.find((x) => x.id === "region_1")?.pieces?.length ?? 0')
    check(
      '组 3：独立副块（@k1）单选按 Del → 只删该副块（主块与洞完好、选区清空、Ctrl+Z 一步恢复）',
      selK1.length === 1 &&
        selK1[0] === 'ring:region_1@k1' &&
        afterDelK1.exists &&
        afterDelK1.pieces === 0 &&
        afterDelK1.holes === 1 &&
        afterDelK1.sel === 0 &&
        afterDelK1.steps === stepsBeforeDelK1 + 1 &&
        piecesRestored === 1,
      JSON.stringify({ selK1, afterDelK1, piecesRestored }),
    )

    // ② E5-B7 地块拆分：在 region_2（4 点绿地 (0.6,8.4)-(5,12.8)）上选两条连续边 s0, s1 → Ctrl+Alt → 拆成 2 个独立 Region
    const SHIFT = 8
    await key('Escape', 'Escape', 27)
    const r2Center = await clientOfWorld(2.8, 10.6)
    await click(r2Center.x, r2Center.y) // 选中 region_2（要素级）
    const r2Top = await clientOfWorld(2.8, 8.4) // 顶边 s0
    const r2Right = await clientOfWorld(5.0, 10.6) // 右边 s1
    await click(r2Top.x, r2Top.y) // 进子级选中 s0
    await click(r2Right.x, r2Right.y, { modifiers: SHIFT }) // Shift 加选 s1
    const selSegs = await evalJs('window.__neo.store.getState().selection.entries.map((e) => e.kind + ":" + e.id + "@k" + e.ring + "s" + e.seg)')
    const countBeforeSplit = (await regions()).length
    const stepsBeforeSplit = await evalJs('window.__neo.store.storeStats().history.steps')
    // 触发 Ctrl+Alt 拆分
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: CTRL | ALT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 })
    await sleep(120)
    const afterSplit = await evalJs(`(() => {
      const s = window.__neo.store.getState()
      return {
        regions: s.project.regions.length,
        selLevel: s.selection.level,
        selIds: s.selection.entries.map((e) => e.id),
        steps: window.__neo.store.storeStats().history.steps,
        hint: window.__neo.tools.status().hint,
      }
    })()`)
    await key('z', 'KeyZ', 90, CTRL)
    const countAfterSplitUndo = (await regions()).length
    check(
      'E5-B7：选中连续环边（s0+s1）按 Ctrl+Alt → 拆成 2 个独立 Region、选区=两块、Ctrl+Z 一步还原',
      selSegs.includes('region:region_2@k0s0') &&
        selSegs.includes('region:region_2@k0s1') &&
        afterSplit.regions === countBeforeSplit + 1 &&
        afterSplit.selLevel === 'feature' &&
        afterSplit.selIds.length === 2 &&
        afterSplit.selIds.includes('region_2') &&
        afterSplit.steps === stepsBeforeSplit + 1 &&
        /拆成 2 个独立地块/.test(afterSplit.hint ?? '') &&
        countAfterSplitUndo === countBeforeSplit,
      JSON.stringify({ selSegs, afterSplit, countAfterSplitUndo }),
    )

    // ③ E5-B7 不连续边拒绝
    await key('Escape', 'Escape', 27)
    await click(r2Center.x, r2Center.y)
    const r2Bottom = await clientOfWorld(2.8, 12.8) // 底边 s2（与 s0 不连续）
    await click(r2Top.x, r2Top.y)
    await click(r2Bottom.x, r2Bottom.y, { modifiers: SHIFT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: CTRL | ALT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 })
    await sleep(100)
    const badSplitHint = await evalJs('window.__neo.tools.status().hint')
    check(
      'E5-B7：不连续环边（s0+s2）按 Ctrl+Alt → 拒绝并提示不连续（地块数不变）',
      (await regions()).length === countBeforeSplit && /不连续/.test(badSplitHint ?? ''),
      JSON.stringify({ regions: (await regions()).length, hint: badSplitHint }),
    )

    // ③b 环形拆分（独立副块 @k1 + 洞环全选边）
    await key('Escape', 'Escape', 27)
    await click(k1Pt.x, k1Pt.y) // 选中 region_1
    await click(k1Pt.x, k1Pt.y) // 进子级选中 @k1
    const countBeforeRingSplit = (await regions()).length
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: CTRL | ALT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 })
    await sleep(100)
    const pieceDetached = await evalJs(`(() => {
      const r1 = window.__neo.project.regions.find((x) => x.id === 'region_1')
      return {
        regions: window.__neo.project.regions.length,
        pieces: (r1?.pieces ?? []).length,
        selIds: window.__neo.store.getState().selection.entries.map((e) => e.id),
        hint: window.__neo.tools.status().hint,
      }
    })()`)
    await key('z', 'KeyZ', 90, CTRL)
    const countAfterPieceUndo = (await regions()).length
    check(
      'E5-B7 环形拆分：子级选中副块（@k1）按 Ctrl+Alt → 分离为独立 Region，Ctrl+Z 一步还原',
      pieceDetached.regions === countBeforeRingSplit + 1 &&
        pieceDetached.pieces === 0 &&
        pieceDetached.selIds.length === 2 &&
        /分离为 2 个独立地块/.test(pieceDetached.hint ?? '') &&
        countAfterPieceUndo === countBeforeRingSplit,
      JSON.stringify({ pieceDetached, countAfterPieceUndo }),
    )

    // ③c 环形拆分（全选洞环 4 条边 → 拆成独立 Region 且原洞保留）
    await key('Escape', 'Escape', 27)
    await click(k1Pt.x, k1Pt.y) // 选中 region_1
    // region_1 的洞是 (3.8,3.4)-(5.2,4.6)：点选洞的四条边中点
    const hTop = await clientOfWorld(4.5, 3.4)
    const hRight = await clientOfWorld(5.2, 4.0)
    const hBottom = await clientOfWorld(4.5, 4.6)
    const hLeft = await clientOfWorld(3.8, 4.0)
    await click(hTop.x, hTop.y) // 进子级选中 h0s0
    await click(hRight.x, hRight.y, { modifiers: SHIFT })
    await click(hBottom.x, hBottom.y, { modifiers: SHIFT })
    await click(hLeft.x, hLeft.y, { modifiers: SHIFT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: CTRL | ALT })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 0 })
    await sleep(100)
    const holeDetached = await evalJs(`(() => {
      const r1 = window.__neo.project.regions.find((x) => x.id === 'region_1')
      return {
        regions: window.__neo.project.regions.length,
        holesKept: (r1?.holes?.[0] ?? []).length,
        selIds: window.__neo.store.getState().selection.entries.map((e) => e.id),
        hint: window.__neo.tools.status().hint,
      }
    })()`)
    await key('z', 'KeyZ', 90, CTRL)
    const countAfterHoleUndo = (await regions()).length
    check(
      'E5-B7 环形拆分：全选洞环所有边按 Ctrl+Alt → 洞变独立 Region 且原洞保留，Ctrl+Z 一步还原',
      holeDetached.regions === countBeforeRingSplit + 1 &&
        holeDetached.holesKept === 1 &&
        holeDetached.selIds.length === 1 &&
        holeDetached.selIds[0] !== 'region_1' &&
        /洞环拆为独立地块/.test(holeDetached.hint ?? '') &&
        countAfterHoleUndo === countBeforeRingSplit,
      JSON.stringify({ holeDetached, countAfterHoleUndo }),
    )

    // ④ E5-B11：删点防反转 —— 给 region_2 的 #0.out 与 #2.in 设反向手柄后删 #1，验证触发钳制与提示
    const b11 = await evalJs(`(async () => {
      const mod = await import('/src/l5-commands/region.js')
      const store = window.__neo.store
      // 给 region_2 的 #0=(0.6,8.4) 设向西反转的 out=(-1.4, 8.4)，删掉 #1=(5,8.4)
      store.dispatch(mod.setRegionNodeHandlesCommand('region_2', { ring: 0 }, 0, { ox: -1.4, oy: 8.4 }))
      store.setSelection({ level: 'sub', entries: [{ kind: 'region', id: 'region_2', type: 'node', ring: 0, node: 1 }], active: { kind: 'region', id: 'region_2', type: 'node', ring: 0, node: 1 } })
      return { ok: true }
    })()`)
    await key('Delete', 'Delete', 46)
    await sleep(100)
    const b11After = await evalJs(`(() => {
      const r = window.__neo.project.regions.find((x) => x.id === 'region_2')
      return {
        nodes: r.points.length / 7,
        x0: r.points[0],
        ox0: r.points[5],
        hint: window.__neo.tools.status().hint,
      }
    })()`)
    check(
      'E5-B11：删点会引发反向手柄时自动钳制并在状态栏提示',
      b11?.ok &&
        b11After.nodes === 3 &&
        Math.abs(b11After.ox0 - b11After.x0) < 1e-6 &&
        /钳制手柄/.test(b11After.hint ?? ''),
      JSON.stringify(b11After),
    )

    /* ── ⑪ 无 JS 异常 ────────────────────────────────────── */
    check('页面无 JS 异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))

    const failed = results.filter((r) => !r.ok).length
    console.log(`\n${results.length - failed} PASS / ${failed} FAIL`)
    if (failed) process.exitCode = 1
  } finally {
    try {
      ws?.close()
    } catch {
      /* ignore */
    }
    chrome.kill()
  }
}

main().catch((err) => {
  console.error('[e2e-e5-region] 失败', err)
  process.exitCode = 1
})
