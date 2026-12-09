import { describe, expect, it } from 'vitest'
import {
  HYSTERESIS_RATIO,
  LEVEL_COUNT,
  LEVEL_THRESHOLDS,
  levelBand,
  levelFor,
  pxPerNode,
} from '../../src/l1-lod/levels.js'

function path(...pairs) {
  const out = []
  for (const [x, y] of pairs) out.push(x, y, 0, x, y, x, y)
  return out
}

describe('pxPerNode：屏幕密度（不是缩放比）', () => {
  it('2 km / 3 节点 @200 px/km → 133.3 px/节点', () => {
    const p = pxPerNode(path([0, 0], [1, 0], [2, 0]), { scale: 200 })
    expect(p).toBeCloseTo((2 / 3) * 200, 6)
  })

  it('也可以直接传 scale 数字', () => {
    expect(pxPerNode(path([0, 0], [2, 0]), 100)).toBeCloseTo(100, 6)
  })

  it('闭合环按周长算（1×1 km 方环 @100 → 100 px/节点）', () => {
    const p = pxPerNode(path([0, 0], [1, 0], [1, 1], [0, 1]), { scale: 100 }, { closed: true })
    expect(p).toBeCloseTo(100, 6)
  })

  it('退化输入 → 0（节点不足 / scale 非法 / 零长）', () => {
    expect(pxPerNode(path([0, 0]), { scale: 200 })).toBe(0)
    expect(pxPerNode(path([0, 0], [1, 0]), { scale: 0 })).toBe(0)
    expect(pxPerNode(path([0, 0], [1, 0]), null)).toBe(0)
    expect(pxPerNode(path([0.5, 0.5], [0.5, 0.5]), { scale: 200 })).toBe(0)
  })

  it('曲线用弧长而不是弦长（S 弯的 pxPerNode 比直线大）', () => {
    const straight = path([0, 0], [1, 0])
    const curve = [
      0, 0, 0, 0, 0, 0.5, 1,
      1, 0, 0, 0.5, 1, 1, 0,
    ]
    expect(pxPerNode(curve, { scale: 200 })).toBeGreaterThan(pxPerNode(straight, { scale: 200 }))
  })
})

describe('levelFor：阈值（> 6 / 2 / 0.8 / 0.3）', () => {
  it('阈值表就是第 7.4 节的四个数', () => {
    expect([...LEVEL_THRESHOLDS]).toEqual([6, 2, 0.8, 0.3])
    expect(LEVEL_COUNT).toBe(5)
  })

  it('边界值：恰好等于阈值时落到更粗的一级', () => {
    expect(levelFor(7)).toBe(0)
    expect(levelFor(6)).toBe(1)
    expect(levelFor(2)).toBe(2)
    expect(levelFor(0.8)).toBe(3)
    expect(levelFor(0.3)).toBe(4)
    expect(levelFor(0.1)).toBe(4)
    expect(levelFor(0)).toBe(4)
  })

  it('L0–L4 的代表值', () => {
    expect([7, 3, 1, 0.5, 0.2].map((p) => levelFor(p))).toEqual([0, 1, 2, 3, 4])
  })
})

describe('levelFor：±20% 滞回', () => {
  it('已经在 L0：密度跌到 5.5 还留在 L0（纯阈值会跳到 L1）', () => {
    expect(levelFor(5.5, 0)).toBe(0)
    expect(levelFor(5.5, null)).toBe(1)
    expect(levelFor(4.7, 0)).toBe(1)
  })

  it('已经在 L1：密度升到 6.2 还留在 L1；超过 7.2 才回 L0', () => {
    expect(levelFor(6.2, 1)).toBe(1)
    expect(levelFor(7.3, 1)).toBe(0)
  })

  it('L2 的下边界同样收窄（0.64 而不是 0.8）', () => {
    expect(levelFor(0.7, 2)).toBe(2)
    expect(levelFor(0.6, 2)).toBe(3)
  })

  it('hysteresis=0 时退化成纯阈值', () => {
    expect(HYSTERESIS_RATIO).toBe(0.2)
    expect(levelFor(5.5, 0, 0)).toBe(1)
    expect(levelFor(6.0, 0, 0)).toBe(1)
  })
})

describe('levelBand：区间与 levelFor 一致', () => {
  it('每级的 (min, max] 边界能还原 levelFor', () => {
    for (let l = 0; l < LEVEL_COUNT; l++) {
      const b = levelBand(l)
      const probe = Number.isFinite(b.max) ? (b.min + b.max) / 2 : b.min + 1
      expect(levelFor(probe)).toBe(l)
    }
  })
})
