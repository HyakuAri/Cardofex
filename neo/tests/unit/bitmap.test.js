import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_LEVEL_COUNT,
  DEFAULT_MAX_SIZE,
  MIN_LEVEL_SIZE,
  blitLevel,
  createBitmapPyramid,
  defaultCreateCanvas,
  drawPyramid,
  pickLevel,
  pyramidViews,
  viewWorldRect,
} from '../../src/l3-backend/bitmap.js'

/* ── 假画布（node 里没有 DOM；canvas.js 只用这些调用） ───────────────── */

function makeFakeCtx(calls) {
  const ctx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    setTransform: (...a) => calls.push(['setTransform', ...a]),
    clearRect: (...a) => calls.push(['clearRect', ...a]),
    fillRect: (...a) => calls.push(['fillRect', ...a]),
    beginPath: () => calls.push(['beginPath']),
    moveTo: (...a) => calls.push(['moveTo', ...a]),
    lineTo: (...a) => calls.push(['lineTo', ...a]),
    bezierCurveTo: (...a) => calls.push(['bezierCurveTo', ...a]),
    closePath: () => calls.push(['closePath']),
    arc: () => calls.push(['arc']),
    stroke: () => calls.push(['stroke']),
    fill: () => calls.push(['fill']),
    setLineDash: () => calls.push(['setLineDash']),
    translate: () => calls.push(['translate']),
    rotate: () => calls.push(['rotate']),
    fillText: () => calls.push(['fillText']),
    strokeText: () => calls.push(['strokeText']),
    measureText: (s) => ({ width: Array.from(String(s)).length * 8 }),
    drawImage: (img, x, y) => calls.push(['drawImage', img, x, y]),
  }
  return ctx
}

function createFakeCanvasFactory(log = []) {
  return (w, h) => {
    const calls = []
    const ctx = makeFakeCtx(calls)
    const canvas = { width: w, height: h, style: {}, calls, getContext: (t) => (t === '2d' ? ctx : null) }
    log.push({ w, h, canvas })
    return canvas
  }
}

function makeView(over = {}) {
  return { scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 2048, height: 1024, dpr: 1, ...over }
}

/** 极简 Scene：一条线，够 canvas 后端画一笔 */
function makeScene(view) {
  const points = [0, 0, 0, 0, 0, 0, 0, view.width / view.scale, 0, 0, view.width / view.scale, 0, view.width / view.scale, 0]
  return {
    view,
    zoom: view.scale / 1000,
    lodLevel: 2,
    key: `fake:${view.width}x${view.height}`,
    items: [
      {
        key: 'surface:road_1:0',
        kind: 'surface',
        z: [0, 2, 0, 0, 0],
        geometry: { type: 'polyline', points, closed: false },
        style: { fill: '#FFFFFF', stroke: 'none', width: 4, dash: null, opacity: 1, lineCap: 'round', lineJoin: 'round' },
      },
    ],
    decorations: [],
    images: [],
  }
}

const rectClose = (a, b, tol = 1e-9) => {
  expect(Math.abs(a.minX - b.minX)).toBeLessThan(tol)
  expect(Math.abs(a.minY - b.minY)).toBeLessThan(tol)
  expect(Math.abs(a.maxX - b.maxX)).toBeLessThan(tol)
  expect(Math.abs(a.maxY - b.maxY)).toBeLessThan(tol)
}

/* ── 档位 View ─────────────────────────────────────────────── */

describe('pyramidViews（每一档覆盖同一块地）', () => {
  it('5 档、最长边从 2048 逐档减半', () => {
    const views = pyramidViews(makeView())
    expect(views).toHaveLength(DEFAULT_LEVEL_COUNT)
    expect(views.map((v) => Math.round(v.width))).toEqual([2048, 1024, 512, 256, 128])
    expect(views.map((v) => Math.round(v.height))).toEqual([1024, 512, 256, 128, 64])
  })

  it('每档的世界矩形与基准 view 完全相同（切档不跳）', () => {
    const view = makeView({ scale: 37.5, baseX: 12.25, baseY: -3.5, offsetX: 40, offsetY: 90, width: 1000, height: 700 })
    const want = viewWorldRect(view)
    for (const v of pyramidViews(view)) rectClose(viewWorldRect(v), want)
  })

  it('scale 与画布尺寸同乘 k，offset 也同乘 k（公式一致才不跳）', () => {
    const view = makeView({ scale: 200, offsetX: 30, offsetY: 10 })
    const [l0, l1] = pyramidViews(view)
    expect(l0.scale).toBe(200)
    expect(l1.scale).toBe(100)
    expect(l1.offsetX).toBe(15)
    expect(l1.offsetY).toBe(5)
  })

  it('levelCount / minSize 能截断（小到没意义的档不建）', () => {
    expect(pyramidViews(makeView(), { levelCount: 3 })).toHaveLength(3)
    const tiny = pyramidViews(makeView(), { maxSize: 256, minSize: 100 })
    expect(tiny.length).toBe(2) // 256 → 128
    expect(Math.round(tiny[1].width)).toBe(128)
    expect(Math.round(tiny[0].width)).toBe(256)
    expect(MIN_LEVEL_SIZE).toBe(64)
  })

  it('参数非法时明确报错', () => {
    expect(() => pyramidViews(null)).toThrow(/scale\/width\/height/)
    expect(() => pyramidViews({ scale: 0, width: 10, height: 10 })).toThrow(/scale\/width\/height/)
  })
})

/* ── 建金字塔 ──────────────────────────────────────────────── */

describe('createBitmapPyramid', () => {
  it('建满 5 档，每档都有 canvas 与统计', () => {
    const log = []
    const pyramid = createBitmapPyramid({
      view: makeView(),
      buildScene: makeScene,
      createCanvas: createFakeCanvasFactory(log),
    })
    expect(pyramid.levels).toHaveLength(5)
    expect(pyramid.maxSize).toBe(DEFAULT_MAX_SIZE)
    // 画布是**粗 → 细**建的（总览先能用），所以日志里的宽是升序
    expect(log.map((c) => c.canvas.width)).toEqual([128, 256, 512, 1024, 2048])
    // 而 levels 的档号 0 永远是最细的一档
    expect(pyramid.levels.map((l) => l.width)).toEqual([2048, 1024, 512, 256, 128])
    for (const lv of pyramid.levels) {
      expect(lv.canvas).toBeTruthy()
      expect(lv.items).toBe(1)
      expect(lv.drawCalls).toBeGreaterThan(0)
      expect(lv.width).toBe(Math.round(lv.view.width))
    }
    expect(pyramid.stats.totalPixels).toBe(2048 * 1024 + 1024 * 512 + 512 * 256 + 256 * 128 + 128 * 64)
  })

  it('渲染顺序从粗到细（总览先能用）：order = [4,3,2,1,0]', () => {
    const pyramid = createBitmapPyramid({
      view: makeView(),
      buildScene: makeScene,
      createCanvas: createFakeCanvasFactory(),
    })
    expect(pyramid.stats.order).toEqual([4, 3, 2, 1, 0])
  })

  it('每档都把**它自己的** view 交给 buildScene（真 LOD，不是缩图）', () => {
    const seen = []
    createBitmapPyramid({
      view: makeView(),
      buildScene: (v) => {
        seen.push({ scale: v.scale, width: Math.round(v.width), height: Math.round(v.height) })
        return makeScene(v)
      },
      createCanvas: createFakeCanvasFactory(),
    })
    // 粗 → 细传进来，所以尺度是升序
    expect(seen.map((s) => s.scale)).toEqual([12.5, 25, 50, 100, 200])
    expect(seen.map((s) => s.width)).toEqual([128, 256, 512, 1024, 2048])
  })

  it('stats 有每档耗时与尺寸（规则 4）', () => {
    const pyramid = createBitmapPyramid({
      view: makeView(),
      buildScene: makeScene,
      createCanvas: createFakeCanvasFactory(),
    })
    expect(pyramid.stats.sizes).toEqual(['2048×1024', '1024×512', '512×256', '256×128', '128×64'])
    for (const lv of pyramid.levels) {
      expect(typeof lv.buildMs).toBe('number')
      expect(typeof lv.renderMs).toBe('number')
      expect(lv.buildMs).toBeGreaterThanOrEqual(0)
    }
    expect(pyramid.stats.totalMs).toBeGreaterThanOrEqual(0)
  })

  it('缺 buildScene / view 非法时明确报错', () => {
    expect(() => createBitmapPyramid({ view: makeView() })).toThrow(/buildScene/)
    expect(() => createBitmapPyramid({ buildScene: makeScene })).toThrow(/需要 \{ view/)
  })

  it('destroy 之后不再持有画布（可观测，不靠"应该回收了"）', () => {
    const pyramid = createBitmapPyramid({
      view: makeView(),
      buildScene: makeScene,
      createCanvas: createFakeCanvasFactory(),
    })
    pyramid.destroy()
    expect(pyramid.levels).toHaveLength(0)
  })

  it('node 里没有 canvas 时 defaultCreateCanvas 明确报错', () => {
    const saved = globalThis.OffscreenCanvas
    const savedDoc = globalThis.document
    try {
      delete globalThis.OffscreenCanvas
      delete globalThis.document
      expect(() => defaultCreateCanvas(4, 4)).toThrow(/注入 createCanvas/)
    } finally {
      if (saved !== undefined) globalThis.OffscreenCanvas = saved
      if (savedDoc !== undefined) globalThis.document = savedDoc
    }
  })
})

/* ── 选档 ──────────────────────────────────────────────────── */

describe('pickLevel（只缩小不放大）', () => {
  const pyramid = createBitmapPyramid({
    view: makeView(),
    buildScene: makeScene,
    createCanvas: createFakeCanvasFactory(),
  })

  it('基准缩放取最细档（ratio 1）', () => {
    expect(pickLevel(pyramid, { scale: 200 })).toBe(0)
  })

  it('缩小到 1/2 取第 1 档，1/4 取第 2 档…最多只缩小 2 倍', () => {
    expect(pickLevel(pyramid, { scale: 100 })).toBe(1)
    expect(pickLevel(pyramid, { scale: 99 })).toBe(1) // 100 ≥ 99
    expect(pickLevel(pyramid, { scale: 50 })).toBe(2)
    expect(pickLevel(pyramid, { scale: 25 })).toBe(3)
    expect(pickLevel(pyramid, { scale: 12.5 })).toBe(4)
    expect(pickLevel(pyramid, { scale: 6 })).toBe(4) // 比最粗档还小 → 贴最粗
  })

  it('放大超过最细档 → 仍旧第 0 档（并标记 upscaled，调用方应改画矢量）', () => {
    expect(pickLevel(pyramid, { scale: 400 })).toBe(0)
  })

  it('tolerance ≥ 1 允许把位图放大一点，从而少占一档内存', () => {
    // 104 px/km：不放大 → 只能用 200 那一档（档 0）；允许 5% 放大 → 100 那一档够用（档 1）
    expect(pickLevel(pyramid, { scale: 104 })).toBe(0)
    expect(pickLevel(pyramid, { scale: 104 }, { tolerance: 1.05 })).toBe(1)
  })

  it('空金字塔返回 -1，非法缩放退回最粗档', () => {
    expect(pickLevel({ levels: [] }, { scale: 200 })).toBe(-1)
    expect(pickLevel(pyramid, null)).toBe(4)
  })
})

/* ── 贴图 ──────────────────────────────────────────────────── */

describe('blitLevel / drawPyramid', () => {
  function fakeTarget() {
    const calls = []
    const ctx = makeFakeCtx(calls)
    ctx.canvas = { width: 400, height: 200 }
    return { ctx, calls }
  }

  const pyramid = createBitmapPyramid({
    view: makeView(),
    buildScene: makeScene,
    createCanvas: createFakeCanvasFactory(),
  })

  it('同档同视口：变换是恒等，drawImage 画在 (0,0)', () => {
    const { ctx, calls } = fakeTarget()
    const lv = pyramid.levels[0]
    const r = blitLevel(ctx, lv, lv.view)
    expect(r).toEqual({ level: 0, ratio: 1, upscaled: false })
    const t = calls.find((c) => c[0] === 'setTransform')
    expect(t.slice(1)).toEqual([1, 0, 0, 1, 0, 0])
    const draw = calls.find((c) => c[0] === 'drawImage')
    expect(draw[1]).toBe(lv.canvas)
    expect(draw.slice(2)).toEqual([0, 0])
  })

  it('缩小 2 倍：a = 2，偏移仍对齐（offset 同步缩放过，所以 e/f = 0）', () => {
    const { ctx, calls } = fakeTarget()
    const r = blitLevel(ctx, pyramid.levels[1], pyramid.levels[0].view)
    expect(r.ratio).toBeCloseTo(2, 12)
    const t = calls.find((c) => c[0] === 'setTransform')
    expect(t[1]).toBeCloseTo(2, 12)
    expect(t[5]).toBeCloseTo(0, 12)
    expect(t[6]).toBeCloseTo(0, 12)
  })

  it('目标 view 的 base 不同 → 按 (lv.base − view.base) × scale 平移', () => {
    const { ctx, calls } = fakeTarget()
    const lv = pyramid.levels[0]
    blitLevel(ctx, lv, { ...lv.view, baseX: 1, baseY: 2 })
    const t = calls.find((c) => c[0] === 'setTransform')
    expect(t[5]).toBeCloseTo((0 - 1) * 200, 9)
    expect(t[6]).toBeCloseTo((0 - 2) * 200, 9)
  })

  it('clear 时先清屏再画（背景色可选）', () => {
    const { ctx, calls } = fakeTarget()
    blitLevel(ctx, pyramid.levels[0], pyramid.levels[0].view, { clear: true, background: '#fff' })
    const clearAt = calls.findIndex((c) => c[0] === 'clearRect')
    const drawAt = calls.findIndex((c) => c[0] === 'drawImage')
    expect(clearAt).toBeGreaterThanOrEqual(0)
    expect(clearAt).toBeLessThan(drawAt)
    expect(calls.some((c) => c[0] === 'fillRect')).toBe(true)
  })

  it('drawPyramid 选档 + 贴图一步到位；空金字塔返回 null 并告警', () => {
    const { ctx } = fakeTarget()
    // 同一个视口缩到 50 px/km：正好用第 2 档，ratio 1（不放大也不缩小）
    const r = drawPyramid(ctx, pyramid, { ...pyramid.levels[0].view, scale: 50 })
    expect(r.level).toBe(2)
    expect(r.ratio).toBeCloseTo(1, 12)
    // 放大到 400 px/km：超出最细档，硬放大 2 倍（upscaled 让调用方知道该改画矢量）
    const up = drawPyramid(ctx, pyramid, { ...pyramid.levels[0].view, scale: 400 })
    expect(up.level).toBe(0)
    expect(up.ratio).toBeCloseTo(2, 12)
    expect(up.upscaled).toBe(true)

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(drawPyramid(ctx, { levels: [] }, pyramid.levels[0].view)).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('参数非法时明确报错', () => {
    const { ctx } = fakeTarget()
    expect(() => blitLevel(null, pyramid.levels[0], pyramid.levels[0].view)).toThrow(/2D ctx/)
    expect(() => blitLevel(ctx, {}, pyramid.levels[0].view)).toThrow(/没有 canvas/)
    expect(() => blitLevel(ctx, pyramid.levels[0], { scale: 0 })).toThrow(/view 非法/)
  })
})
