import { describe, expect, it } from 'vitest'
import {
  simplifyNodes,
  simplifyPolyline,
  simplifyRing,
} from '../../src/l0-geom/simplify.js'

/* ── 测试自己的参考实现（量偏差 / 造数据，不复用被测实现）── */

/** 点到折线的距离（测试局部） */
function distToPolyline(px, py, pts) {
  let min = Infinity
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lenSq = dx * dx + dy * dy
    let t = lenSq === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / lenSq
    t = Math.max(0, Math.min(1, t))
    min = Math.min(min, Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy)))
  }
  return min
}

/** 一条 200 点的折线：沿 x 前进，y 有 0.02 振幅的锯齿（容差 0.05 应当把它压平） */
function jaggedLine(n = 200) {
  const pts = []
  for (let i = 0; i < n; i++) {
    pts.push({ x: i * 0.1, y: i % 2 === 0 ? 0 : 0.02 })
  }
  return pts
}

/** [x,y,z,ix,iy,ox,oy] → stride 7 */
function nodes(list) {
  return list.flat()
}

const SQUARE_NODES = nodes([
  [0, 0, 0.1, 0, 0, 0, 0],
  [1, 0, 0.1, 1, 0, 1, 0],
  [1, 1, 0.1, 1, 1, 1, 1],
  [0, 1, 0.1, 0, 1, 0, 1],
])

describe('simplifyPolyline（开口折线）', () => {
  it('首尾恒保留', () => {
    const pts = jaggedLine(50)
    const out = simplifyPolyline(pts, 0.05)
    expect(out[0]).toEqual(pts[0])
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1])
  })

  it('容差 0.05 把锯齿压到少数点，且原每个点到简化折线的距离 ≤ 容差', () => {
    const pts = jaggedLine(200)
    const tol = 0.05
    const out = simplifyPolyline(pts, tol)
    expect(out.length).toBeLessThan(20)
    expect(out.length).toBeGreaterThanOrEqual(2)
    let worst = 0
    for (const p of pts) worst = Math.max(worst, distToPolyline(p.x, p.y, out))
    expect(worst).toBeLessThanOrEqual(tol)
  })

  it('容差越大保留点越少（单调性）', () => {
    const pts = jaggedLine(200)
    const tight = simplifyPolyline(pts, 0.005).length
    const loose = simplifyPolyline(pts, 0.5).length
    expect(loose).toBeLessThan(tight)
  })

  it('容差 0：只删共线 / 重合点', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
    ]
    const out = simplifyPolyline(pts, 0)
    expect(out).toEqual([
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
    ])
    const dup = simplifyPolyline([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }], 0)
    expect(dup).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ])
  })

  it('返回新数组与新对象（不改入参、不共享引用）', () => {
    const pts = jaggedLine(10)
    const snapshot = JSON.parse(JSON.stringify(pts))
    const out = simplifyPolyline(pts, 0.05)
    expect(pts).toEqual(snapshot)
    expect(out).not.toBe(pts)
    expect(out[0]).not.toBe(pts[0])
  })

  it('不合法输入：≤2 点 / 非法坐标 / 负容差 都原样返回副本', () => {
    const two = [{ x: 0, y: 0 }, { x: 1, y: 1 }]
    expect(simplifyPolyline(two, 10)).toEqual(two)
    expect(simplifyPolyline(two, 10)).not.toBe(two)

    const bad = [{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 2, y: 2 }]
    expect(simplifyPolyline(bad, 1)).toEqual(bad)
    expect(simplifyPolyline(jaggedLine(20), -1)).toEqual(jaggedLine(20))
    expect(simplifyPolyline([], 1)).toEqual([])
  })

  it('highQuality 只跑 RDP：结果仍满足容差', () => {
    const pts = jaggedLine(200)
    const out = simplifyPolyline(pts, 0.05, { highQuality: true })
    let worst = 0
    for (const p of pts) worst = Math.max(worst, distToPolyline(p.x, p.y, out))
    expect(worst).toBeLessThanOrEqual(0.05)
  })

  it('长折线分块：2 万点锯齿不炸栈（simplify-js 的递归深度是 O(n)）', () => {
    const pts = jaggedLine(20000)
    // 容差小于锯齿振幅 → 每个点都得留；整条丢给库会 RangeError（见 simplify.js 文件头）
    const kept = simplifyPolyline(pts, 0.001)
    expect(kept).toHaveLength(pts.length)
    expect(kept[0]).toEqual(pts[0])
    expect(kept[kept.length - 1]).toEqual(pts[pts.length - 1])

    // 容差大于振幅 → 大幅压缩，且每块只多留块边界锚点
    const loose = simplifyPolyline(pts, 0.5)
    expect(loose.length).toBeLessThan(30)
    expect(loose[0]).toEqual(pts[0])
    expect(loose[loose.length - 1]).toEqual(pts[pts.length - 1])
    let worst = 0
    for (let i = 0; i < pts.length; i += 13) worst = Math.max(worst, distToPolyline(pts[i].x, pts[i].y, loose))
    expect(worst).toBeLessThanOrEqual(0.5)
  })
})

describe('simplifyRing（闭合环）', () => {
  /** 半径 1、100 个节点的圆环 */
  function circle(n = 100) {
    const pts = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      pts.push({ x: Math.cos(a), y: Math.sin(a) })
    }
    return pts
  }

  it('节点 0 保留（锚点），点数下降且 ≥3', () => {
    const ring = circle(100)
    const out = simplifyRing(ring, 0.02)
    expect(out[0]).toEqual(ring[0])
    expect(out.length).toBeLessThan(100)
    expect(out.length).toBeGreaterThanOrEqual(3)
    expect(out[out.length - 1]).not.toEqual(out[0]) // 首尾不重复
  })

  it('偏差 ≤ 容差', () => {
    const ring = circle(200)
    const tol = 0.01
    const out = simplifyRing(ring, tol)
    let worst = 0
    for (const p of ring) worst = Math.max(worst, distToPolyline(p.x, p.y, [...out, out[0]]))
    expect(worst).toBeLessThanOrEqual(tol)
  })

  it('容差过大时不把环压成退化线，原样返回', () => {
    const ring = circle(20)
    const out = simplifyRing(ring, 100)
    expect(out).toHaveLength(20)
    expect(out).toEqual(ring)
  })
})

describe('simplifyNodes（stride 7 节点数组）', () => {
  it('直线路大幅简化，保留节点的 z 与手柄整条记录一起搬', () => {
    const straight = nodes([
      [0, 0, 0.0, 0, 0, 0, 0],
      [1, 0, 0.1, 1, 0, 1, 0],
      [2, 0, 0.2, 2, 0, 2, 0],
      [3, 0, 0.3, 3, 0, 3, 0],
      [4, 0, 0.4, 4, 0, 4, 0],
    ])
    const out = simplifyNodes(straight, 1)
    expect(out).toHaveLength(14) // 2 个节点
    expect(out[0]).toBe(0)
    expect(out[2]).toBe(0.0) // 首节点 z
    expect(out[7]).toBe(4) // 末节点 x
    expect(out[9]).toBe(0.4) // 末节点 z
    expect(out).not.toBe(straight)
  })

  it('非共线折线在容差 0 下全部保留（z 不丢）', () => {
    const zig = nodes([
      [0, 0, 0.1, 0, 0, 0, 0],
      [1, 1, 0.2, 1, 1, 1, 1],
      [2, 0, 0.3, 2, 0, 2, 0],
    ])
    const out = simplifyNodes(zig, 0)
    expect(out).toEqual(zig)
    expect(out).not.toBe(zig)
  })

  it('闭合节点数组：节点 0 保留；容差过大时不退化成 1 个点', () => {
    const square = SQUARE_NODES
    const reduced = simplifyNodes(square, 0.2, { closed: true })
    expect(reduced.length).toBeGreaterThanOrEqual(21)
    expect(reduced[0]).toBe(0)

    const tooLoose = simplifyNodes(square, 100, { closed: true })
    expect(tooLoose).toEqual(square)
    expect(tooLoose).not.toBe(square)
  })

  it('≤2 节点 / 非法坐标 / 自定义 stride 的兜底', () => {
    const two = nodes([
      [0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0, 1, 0],
    ])
    expect(simplifyNodes(two, 10)).toEqual(two)

    const bad = [0, 0, 0, 0, 0, 0, 0, NaN, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0]
    expect(simplifyNodes(bad, 1)).toEqual(bad)

    // stride 5：[x,y,z,ix,iy] 顶点 + 手柄
    const stride5 = [0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 2, 0, 0, 2, 0, 3, 0, 0, 3, 0]
    const out = simplifyNodes(stride5, 10, { stride: 5 })
    expect(out).toHaveLength(10)
    expect(out[0]).toBe(0)
    expect(out[5]).toBe(3)
  })
})
