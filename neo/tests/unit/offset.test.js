import { describe, expect, it } from 'vitest'
import { ringArea, ringFromNodes } from '../../src/l0-geom/polygon.js'
import { OFFSET_SCALE, offsetRing, offsetRings, strokePath } from '../../src/l0-geom/offset.js'

/* ── 造数据 ─────────────────────────────────────────────────── */

/** [x,y,z,0,0,x,y] 角点节点 */
function ringNodes(list, z = 0) {
  return list.flatMap(([x, y]) => [x, y, z, x, y, x, y])
}

/** 面积（kv²）：把节点数组转环再算 */
function areaOf(nodes) {
  return Math.abs(ringArea(ringFromNodes(nodes)))
}

const SQUARE = ringNodes([
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
])

describe('常量与缩放', () => {
  it('OFFSET_SCALE = 1e6（1 km = 1e6 单位 = 1 mm）', () => {
    expect(OFFSET_SCALE).toBe(1e6)
  })
})

describe('闭合环偏移（offsetRings）', () => {
  it('外扩 0.1 km（miter）：面积 1.44，仍是 4 个角点', () => {
    const out = offsetRing(SQUARE, 0.1)
    expect(out).toHaveLength(1)
    expect(areaOf(out[0])).toBeCloseTo(1.44, 6)
    expect(out[0].length / 7).toBe(4)
  })

  it('内缩 0.1 km：面积 0.64', () => {
    const out = offsetRing(SQUARE, -0.1)
    expect(out).toHaveLength(1)
    expect(areaOf(out[0])).toBeCloseTo(0.64, 6)
  })

  it('内缩到消失：返回空数组（合法结果，不是错误）', () => {
    expect(offsetRing(SQUARE, -0.6)).toEqual([])
  })

  it('round 接头：面积略小于 miter（1.4314），点数明显增加', () => {
    const miter = offsetRing(SQUARE, 0.1)
    const round = offsetRing(SQUARE, 0.1, { join: 'round' })
    expect(areaOf(round[0])).toBeCloseTo(1.4314, 3)
    expect(areaOf(round[0])).toBeLessThan(areaOf(miter[0]))
    expect(round[0].length).toBeGreaterThan(miter[0].length)
  })

  it('外环 + 洞一起偏移（even-odd）：0.5 时外环 25、洞缩到 1', () => {
    const outer = ringNodes([
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ])
    const hole = ringNodes([
      [1, 1],
      [1, 3],
      [3, 3],
      [3, 1],
    ])
    const out = offsetRings([outer, hole], 0.5)
    expect(out).toHaveLength(2)
    const areas = out.map(areaOf)
    expect(areas[0]).toBeCloseTo(25, 4) // 外环 5×5
    expect(areas[1]).toBeCloseTo(1, 4) // 洞 2×2 缩到 1×1
    expect(areas[0]).toBeGreaterThan(areas[1]) // 输出按面积降序
  })

  it('z 透传：选项 z 优先，缺省取第一个节点的 z', () => {
    const fromOption = offsetRing(SQUARE, 0.1, { z: 0.25 })
    expect(fromOption[0][2]).toBe(0.25)
    const withZ = ringNodes([[0, 0], [1, 0], [1, 1], [0, 1]], -0.05)
    const fromInput = offsetRing(withZ, 0.1)
    expect(fromInput[0][2]).toBe(-0.05)
  })

  it('stride 5 输出', () => {
    // 输入也必须是 stride 5（选项同时决定读与写的步长）
    const square5 = [
      [0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0],
      [1, 1, 0, 1, 1],
      [0, 1, 0, 0, 1],
    ].flat()
    const out = offsetRing(square5, 0.1, { stride: 5 })
    expect(out).toHaveLength(1)
    expect(out[0].length / 5).toBe(4)
    expect(out[0][2]).toBe(0)
  })

  it('偏移 = 0 时原样返回（量化副本）', () => {
    const out = offsetRing(SQUARE, 0)
    expect(out).toHaveLength(1)
    expect(areaOf(out[0])).toBeCloseTo(1, 6)
  })

  it('空 / 退化 / 非法输入都返回 []', () => {
    expect(offsetRings([], 0.1)).toEqual([])
    expect(offsetRing([], 0.1)).toEqual([])
    expect(offsetRing([0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1], 0.1)).toEqual([]) // 2 个点不成环
    expect(offsetRing(SQUARE, NaN)).toEqual([])
  })

  it('不修改入参', () => {
    const snapshot = JSON.stringify(SQUARE)
    offsetRing(SQUARE, 0.1)
    expect(JSON.stringify(SQUARE)).toBe(snapshot)
  })
})

describe('开放路径描边（strokePath）', () => {
  /** (0,0) → (2,0) 的直路 */
  const STRAIGHT = ringNodes([
    [0, 0],
    [2, 0],
  ])

  it('butt 端帽：0.2 宽的直路面积 0.4、bbox 精确', () => {
    const out = strokePath(STRAIGHT, 0.1)
    expect(out).toHaveLength(1)
    expect(areaOf(out[0])).toBeCloseTo(0.4, 6)
    expect(out[0].length / 7).toBe(4)
    const ring = ringFromNodes(out[0])
    const xs = ring.map((p) => p[0])
    const ys = ring.map((p) => p[1])
    expect(Math.min(...xs)).toBeCloseTo(0, 6)
    expect(Math.max(...xs)).toBeCloseTo(2, 6)
    expect(Math.min(...ys)).toBeCloseTo(-0.1, 6)
    expect(Math.max(...ys)).toBeCloseTo(0.1, 6)
  })

  it('square 端帽：两端各多半个宽度 → 面积 0.44', () => {
    const out = strokePath(STRAIGHT, 0.1, { end: 'square' })
    expect(areaOf(out[0])).toBeCloseTo(0.44, 6)
  })

  it('round 端帽：两个半圆 → 面积 0.4 + πr² = 0.4314', () => {
    const out = strokePath(STRAIGHT, 0.1, { end: 'round' })
    expect(areaOf(out[0])).toBeCloseTo(Math.PI * 0.1 * 0.1 + 0.4, 3)
  })

  it('L 形中心线（miter 接头）：面积 0.4、拐角外沿到 1.1', () => {
    const L = ringNodes([
      [0, 0],
      [1, 0],
      [1, 1],
    ])
    const out = strokePath(L, 0.1)
    expect(out).toHaveLength(1)
    expect(areaOf(out[0])).toBeCloseTo(0.4, 6)
    const ring = ringFromNodes(out[0])
    expect(Math.max(...ring.map((p) => p[0]))).toBeCloseTo(1.1, 6)
    expect(Math.min(...ring.map((p) => p[1]))).toBeCloseTo(-0.1, 6)
  })

  it('半宽 ≤ 0 / 非有限 / 单点：返回 []', () => {
    expect(strokePath(STRAIGHT, 0)).toEqual([])
    expect(strokePath(STRAIGHT, -0.1)).toEqual([])
    expect(strokePath(STRAIGHT, NaN)).toEqual([])
    expect(strokePath(ringNodes([[1, 1]]), 0.1)).toEqual([])
    expect(strokePath([], 0.1)).toEqual([])
  })

  it('结果量化到 1mm', () => {
    const out = strokePath(STRAIGHT, 0.1)
    for (let i = 0; i < out[0].length; i += 7) {
      expect(out[0][i]).toBe(Math.round(out[0][i] * 1e6) / 1e6)
    }
  })
})
