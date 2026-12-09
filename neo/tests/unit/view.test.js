import { describe, expect, it } from 'vitest'
import {
  BASE_SCALE,
  DEFAULT_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  centerOn,
  clampScale,
  createView,
  focusBounds,
  kmPerPx,
  panBy,
  rebaseTo,
  resize,
  screenToWorld,
  setScale,
  viewportWorldBounds,
  worldToScreen,
  zoomBy,
  zoomOf,
} from '../../src/l0-geom/view.js'

/** 一个"热闹"的视图：非零 base/offset、20% 缩放、1000×700 视口 */
function view(init = {}) {
  return createView({ width: 1000, height: 700, scale: 200, baseX: 5, baseY: 3, offsetX: 480, offsetY: 350, ...init })
}

describe('创建与钳制', () => {
  it('默认值 = 20% 缩放（200 px/km）、dpr 1', () => {
    const v = createView()
    expect(v.scale).toBe(DEFAULT_SCALE)
    expect(v.scale).toBe(200)
    expect(v.dpr).toBe(1)
    expect([v.baseX, v.baseY, v.offsetX, v.offsetY, v.width, v.height]).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('clampScale：非法值回默认，越界钳制', () => {
    expect(clampScale(NaN)).toBe(DEFAULT_SCALE)
    expect(clampScale(0)).toBe(DEFAULT_SCALE)
    expect(clampScale(-10)).toBe(DEFAULT_SCALE)
    expect(clampScale(1)).toBe(MIN_SCALE)
    expect(clampScale(1e9)).toBe(MAX_SCALE)
    expect(clampScale(250)).toBe(250)
  })

  it('createView 也走钳制，并忽略非法输入', () => {
    expect(createView({ scale: 1e6 }).scale).toBe(MAX_SCALE)
    const v = createView({ width: -5, dpr: 0, baseX: NaN })
    expect(v.width).toBe(0)
    expect(v.dpr).toBe(1)
    expect(v.baseX).toBe(0)
  })
})

describe('世界 ↔ 屏幕', () => {
  it('正反变换互逆（含非零 base 与 offset）', () => {
    const v = view()
    const screen = worldToScreen(v, 7.25, 4.5)
    const back = screenToWorld(v, screen.x, screen.y)
    expect(back.x).toBeCloseTo(7.25, 12)
    expect(back.y).toBeCloseTo(4.5, 12)
  })

  it('base 的屏幕位置 = offset', () => {
    const v = view()
    expect(worldToScreen(v, v.baseX, v.baseY)).toEqual({ x: v.offsetX, y: v.offsetY })
  })

  it('zoomOf / kmPerPx', () => {
    const v = view({ scale: 1000 })
    expect(zoomOf(v)).toBe(1)
    expect(kmPerPx(v)).toBeCloseTo(0.001, 12)
    expect(zoomOf(view({ scale: BASE_SCALE * 0.05 }))).toBeCloseTo(0.05, 12)
  })
})

describe('平移 / 缩放 / rebase', () => {
  it('panBy：屏幕整体平移，缩放与 base 不变', () => {
    const v = view()
    const before = worldToScreen(v, 7.25, 4.5)
    const panned = panBy(v, -30, 12)
    expect(panned.scale).toBe(v.scale)
    expect(panned.baseX).toBe(v.baseX)
    const after = worldToScreen(panned, 7.25, 4.5)
    expect(after.x).toBeCloseTo(before.x - 30, 12)
    expect(after.y).toBeCloseTo(before.y + 12, 12)
  })

  it('以光标缩放：锚点下的世界点不动（多组锚点与倍数）', () => {
    const anchors = [{ x: 0, y: 0 }, { x: 480, y: 350 }, { x: 1000, y: 700 }]
    for (const factor of [1.2, 0.5, 3, 0.1]) {
      for (const anchor of anchors) {
        const v = view()
        const w = screenToWorld(v, anchor.x, anchor.y)
        const zoomed = zoomBy(v, factor, anchor)
        const w2 = screenToWorld(zoomed, anchor.x, anchor.y)
        expect(w2.x).toBeCloseTo(w.x, 10)
        expect(w2.y).toBeCloseTo(w.y, 10)
        expect(zoomed.scale).toBe(clampScale(v.scale * factor))
      }
    }
  })

  it('缩放触顶 / 触底后锚点仍然不动', () => {
    const anchor = { x: 700, y: 200 }
    const v = view({ scale: MAX_SCALE })
    const w = screenToWorld(v, anchor.x, anchor.y)
    const zoomed = setScale(v, MAX_SCALE * 5, anchor)
    expect(zoomed.scale).toBe(MAX_SCALE)
    expect(zoomed).toBe(v) // 已经在上限 → 原对象返回
    const w2 = screenToWorld(view({ scale: MIN_SCALE }), anchor.x, anchor.y)
    const out = setScale(view({ scale: MIN_SCALE }), 1, anchor)
    expect(out.scale).toBe(MIN_SCALE)
    expect(screenToWorld(out, anchor.x, anchor.y)).toEqual(w2)
    expect(Number.isFinite(w.x)).toBe(true)
  })

  it('setScale 不传锚点：base 的屏幕位置不动', () => {
    const v = view()
    const out = setScale(v, 500)
    expect(worldToScreen(out, v.baseX, v.baseY)).toEqual({ x: v.offsetX, y: v.offsetY })
  })

  it('rebaseTo：屏幕映射不变，只换基准点', () => {
    const v = view()
    const before = worldToScreen(v, 8.5, 4.25)
    const out = rebaseTo(v, 8.5, 4.25)
    expect(out.baseX).toBe(8.5)
    expect(out.baseY).toBe(4.25)
    expect(out.offsetX).not.toBe(v.offsetX)
    const after = worldToScreen(out, 8.5, 4.25)
    expect(after.x).toBeCloseTo(before.x, 12)
    expect(after.y).toBeCloseTo(before.y, 12)
  })

  it('rebaseTo 把大坐标的中间值拉回小量级（精度目的）', () => {
    const v = view({ baseX: 0, baseY: 0, scale: 1000 })
    const far = rebaseTo(v, 120, 80)
    // 中间值 (world - base) 从 120 降到 0 量级
    expect(Math.abs(far.baseX - 120)).toBe(0)
    expect(Math.abs(v.baseX - 120)).toBe(120)
    // 映射本身不变
    const before = worldToScreen(v, 120, 80)
    const after = worldToScreen(far, 120, 80)
    expect(after.x).toBeCloseTo(before.x, 9)
  })

  it('非法参数不改变 View（返回同一对象）', () => {
    const v = view()
    expect(panBy(v, NaN, 0)).toBe(v)
    expect(zoomBy(v, 0)).toBe(v)
    expect(zoomBy(v, NaN)).toBe(v)
    expect(rebaseTo(v, NaN, 1)).toBe(v)
    expect(panBy(v, 0, 0)).toBe(v)
    expect(rebaseTo(v, v.baseX, v.baseY)).toBe(v)
  })
})

describe('视野与适配', () => {
  it('viewportWorldBounds = 四角反算', () => {
    const v = view()
    const b = viewportWorldBounds(v)
    const tl = screenToWorld(v, 0, 0)
    const br = screenToWorld(v, v.width, v.height)
    expect(b).toEqual({ minX: Math.min(tl.x, br.x), minY: Math.min(tl.y, br.y), maxX: Math.max(tl.x, br.x), maxY: Math.max(tl.y, br.y) })
  })

  it('focusBounds：包围盒装进视口（含边距）、中心对中心、base 跟到中心', () => {
    const v = view()
    const bounds = { minX: 10, minY: 20, maxX: 14, maxY: 22 }
    const out = focusBounds(v, bounds, { paddingPx: 50 })
    expect(out.baseX).toBeCloseTo(12, 12)
    expect(out.baseY).toBeCloseTo(21, 12)
    expect(out.offsetX).toBeCloseTo(v.width / 2, 12)
    expect(out.offsetY).toBeCloseTo(v.height / 2, 12)
    // 四角都在视口内，且至少一边贴到边距
    const corners = [
      worldToScreen(out, bounds.minX, bounds.minY),
      worldToScreen(out, bounds.maxX, bounds.minY),
      worldToScreen(out, bounds.minX, bounds.maxY),
      worldToScreen(out, bounds.maxX, bounds.maxY),
    ]
    for (const c of corners) {
      expect(c.x).toBeGreaterThanOrEqual(50 - 1e-6)
      expect(c.x).toBeLessThanOrEqual(v.width - 50 + 1e-6)
      expect(c.y).toBeGreaterThanOrEqual(50 - 1e-6)
      expect(c.y).toBeLessThanOrEqual(v.height - 50 + 1e-6)
    }
  })

  it('focusBounds：极小包围盒被钳到 MAX_SCALE，空视口不改变 View', () => {
    const v = view()
    const tiny = focusBounds(v, { minX: 1, minY: 1, maxX: 1, maxY: 1 })
    expect(tiny.scale).toBe(MAX_SCALE)
    expect(tiny.baseX).toBeCloseTo(1, 12)

    const empty = createView({ width: 0, height: 0 })
    expect(focusBounds(empty, { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toBe(empty)
    expect(focusBounds(v, null)).toBe(v)
  })

  it('resize：保留缩放与中心世界点', () => {
    const v = view()
    const center = screenToWorld(v, v.width / 2, v.height / 2)
    const out = resize(v, 1600, 900)
    expect(out.scale).toBe(v.scale)
    expect(out.width).toBe(1600)
    expect(out.height).toBe(900)
    const newCenter = screenToWorld(out, 800, 450)
    expect(newCenter.x).toBeCloseTo(center.x, 10)
    expect(newCenter.y).toBeCloseTo(center.y, 10)
  })

  it('resize：非法尺寸不改变 View', () => {
    const v = view()
    expect(resize(v, 0, 700)).toBe(v)
    expect(resize(v, NaN, -1)).toBe(v)
  })

  it('centerOn：世界点落到视口中心', () => {
    const v = view()
    const out = centerOn(v, 9, 9)
    const s = worldToScreen(out, 9, 9)
    expect(s.x).toBeCloseTo(v.width / 2, 12)
    expect(s.y).toBeCloseTo(v.height / 2, 12)
    expect(centerOn(v, NaN, 0)).toBe(v)
  })

  it('纯函数：所有操作都不修改入参', () => {
    const v = view()
    const snapshot = JSON.stringify(v)
    panBy(v, 10, 10)
    zoomBy(v, 2, { x: 100, y: 100 })
    rebaseTo(v, 1, 1)
    focusBounds(v, { minX: 0, minY: 0, maxX: 1, maxY: 1 })
    resize(v, 2000, 2000)
    centerOn(v, 5, 5)
    expect(JSON.stringify(v)).toBe(snapshot)
  })
})
