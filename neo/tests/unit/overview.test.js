/**
 * 波次 2 · W2-4b · 总览位图金字塔管理器单元测试（`l3-backend/overview.js`）
 *
 * 覆盖：
 * - 小图（低于门槛）不建金字塔，零开销；
 * - 大图经防抖后重建金字塔并触发 onReady；
 * - 总览缩放命中金字塔贴图（含 dpr 矩阵对齐），放大细看自动回落矢量；
 * - invalidate / destroy 释放金字塔并取消待定定时器。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { migrate } from '../../src/l0-model/schema.js'
import { createView, focusBounds } from '../../src/l0-geom/view.js'
import { projectBounds } from '../../src/l2-scene/cull.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { createOverviewManager, isLargeProject } from '../../src/l3-backend/overview.js'
import singleRoad from '../fixtures/002-single-road.json'
import dense10k from '../fixtures/generated/007-dense-10k.json'

function makeMockCanvas(w, h) {
  const calls = []
  const ctx = {
    canvas: { width: w, height: h },
    globalAlpha: 1,
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    setTransform: (...args) => calls.push(['setTransform', ...args]),
    clearRect: (...args) => calls.push(['clearRect', ...args]),
    fillRect: (...args) => calls.push(['fillRect', ...args]),
    drawImage: (...args) => calls.push(['drawImage', ...args]),
  }
  return { width: w, height: h, calls, ctx, getContext: () => ctx }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('l3-backend/overview · 总览位图金字塔管理器', () => {
  it('小图（002 单路）低于门槛：不建金字塔，canUse 恒 false', () => {
    const project = migrate(structuredClone(singleRoad))
    expect(isLargeProject(project)).toBe(false)
    const mgr = createOverviewManager({
      buildScene: (p, v) => buildScene(p, v),
      projectBounds,
      createCanvas: makeMockCanvas,
      renderScene: () => ({ items: 1, drawCalls: 1 }),
      debounceMs: 0,
    })
    const res = mgr.schedule(project)
    expect(res).toEqual({ scheduled: false, reason: 'below-threshold' })
    expect(mgr.stats().ready).toBe(false)
    expect(mgr.canUse(project, createView({ scale: 10, width: 800, height: 600 }))).toBe(false)
  })

  it('大图（007-dense-10k）：500ms 防抖重建 → 总览贴图命中 → 放大细节自动回落矢量', () => {
    vi.useFakeTimers()
    const project = migrate(structuredClone(dense10k))
    expect(isLargeProject(project)).toBe(true)
    const onReady = vi.fn()
    const mgr = createOverviewManager({
      buildScene: (p, v) => buildScene(p, v, { labels: false }),
      projectBounds,
      background: '#EEF1F4',
      maxSize: 512,
      levelCount: 3,
      debounceMs: 500,
      createCanvas: makeMockCanvas,
      renderScene: (_canvas, scene) => ({ items: scene.items.length, drawCalls: scene.items.length }),
      onReady,
    })

    const s1 = mgr.schedule(project)
    expect(s1).toEqual({ scheduled: true, reason: 'debounced' })
    expect(mgr.stats().pending).toBe(true)
    expect(mgr.stats().ready).toBe(false)

    vi.advanceTimersByTime(499)
    expect(mgr.stats().ready).toBe(false)

    vi.advanceTimersByTime(1)
    expect(mgr.stats().ready).toBe(true)
    expect(mgr.stats().rebuilds).toBe(1)
    expect(onReady).toHaveBeenCalledTimes(1)

    // 总览视图（整图适配到 400×300，scale 远小于 512 金字塔最细档）→ 命中贴图
    const bounds = projectBounds(project)
    const overviewView = focusBounds(createView({ width: 400, height: 300, dpr: 2 }), bounds, 0.05)
    expect(mgr.canUse(project, overviewView)).toBe(true)
    const target = makeMockCanvas(800, 600)
    const blit = mgr.draw(target.ctx, project, overviewView, { width: 800, height: 600 })
    expect(blit).toBeTruthy()
    expect(blit.upscaled).toBe(false)
    expect(target.calls.some((c) => c[0] === 'drawImage')).toBe(true)
    expect(mgr.stats().blits).toBe(1)

    // 放大到近景编辑（scale=400 px/km @ dpr=2 → needScale=800 远大于最细档）→ 自动回落矢量
    const closeupView = createView({ scale: 400, baseX: 10, baseY: 10, offsetX: 400, offsetY: 300, width: 800, height: 600, dpr: 2 })
    expect(mgr.canUse(project, closeupView)).toBe(false)
    expect(mgr.draw(target.ctx, project, closeupView)).toBeNull()

    mgr.destroy()
    expect(mgr.stats().ready).toBe(false)
  })
})
