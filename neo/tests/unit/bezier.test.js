import { describe, expect, it } from 'vitest'
import {
  angleAt,
  arcLength,
  arcLengthTo,
  boundsOfPath,
  closestPoint,
  closestPointOnSegment,
  flatten,
  isStraight,
  nodeCount,
  pointAt,
  pointAtDistance,
  pointAtLength,
  pointsLength,
  segmentAt,
  segmentCount,
  splitAt,
  tangentAt,
} from '../../src/l0-geom/bezier.js'

/* ── 测试自己的参考实现（不复用被测实现，避免"用一个实现验证另一个实现"）── */

/** 测试局部的三次贝塞尔求值（显式公式） */
function cubic(p0, p1, p2, p3, t) {
  const mt = 1 - t
  const a = mt * mt * mt
  const b = 3 * mt * mt * t
  const c = 3 * mt * t * t
  const d = t * t * t
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  }
}

/** 测试局部的弧长参考值：N 段弦长求和 */
function chordLength(p0, p1, p2, p3, n = 200000) {
  let sum = 0
  let prev = cubic(p0, p1, p2, p3, 0)
  for (let i = 1; i <= n; i++) {
    const p = cubic(p0, p1, p2, p3, i / n)
    sum += Math.hypot(p.x - prev.x, p.y - prev.y)
    prev = p
  }
  return sum
}

/** 测试局部的点到折线距离（用于验证展平偏差） */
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

/** [x,y,z,ix,iy,ox,oy] 列表 → stride 7 扁平数组 */
function nodes(list) {
  return list.flat()
}

/** 一条 3 节点直线路（手柄全等于自身）：(0,0) → (1,0) → (2,0) */
const STRAIGHT3 = nodes([
  [0, 0, 0, 0, 0, 0, 0],
  [1, 0, 0, 1, 0, 1, 0],
  [2, 0, 0, 2, 0, 2, 0],
])

/** 一条 2 节点曲线：p0(0,0) p1(0,1) p2(1,1) p3(1,0) */
const CURVE2 = nodes([
  [0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 1, 1, 1, 0],
])

/** 半径 r 的 1/4 圆弧（4 段拟合圆中的一段），k = 4/3·(√2−1) */
const KAPPA = 0.5522847498307936
function quarterCircle(r) {
  return nodes([
    [r, 0, 0, r, KAPPA * r, r, KAPPA * r],
    [0, r, 0, KAPPA * r, r, -KAPPA * r, r],
  ])
}

describe('段取用（stride 7）', () => {
  it('nodeCount / segmentCount：开口 = n-1，闭合 = n', () => {
    expect(nodeCount(STRAIGHT3)).toBe(3)
    expect(segmentCount(STRAIGHT3)).toBe(2)
    expect(segmentCount(STRAIGHT3, true)).toBe(3)
    expect(nodeCount([1, 2, 3, 4, 5])).toBe(0) // 不足一组，丢掉
    expect(segmentCount([0, 0, 0, 0, 0, 0, 0])).toBe(0)
  })

  it('segmentAt：起点出向手柄 = p1，终点入向手柄 = p2', () => {
    const seg = segmentAt(CURVE2, 0)
    expect(seg.p0).toEqual({ x: 0, y: 0 })
    expect(seg.p1).toEqual({ x: 0, y: 1 }) // 起点节点的 (ox,oy)
    expect(seg.p2).toEqual({ x: 1, y: 1 }) // 终点节点的 (ix,iy)
    expect(seg.p3).toEqual({ x: 1, y: 0 })
    expect(seg.from).toBe(0)
    expect(seg.to).toBe(1)
    expect(seg.straight).toBe(false)
  })

  it('segmentAt：闭合路最后一段回绕到节点 0', () => {
    const seg = segmentAt(STRAIGHT3, 2, true)
    expect(seg.from).toBe(2)
    expect(seg.to).toBe(0)
    expect(seg.p3).toEqual({ x: 0, y: 0 })
  })

  it('segmentAt：越界返回 null（不抛错）', () => {
    expect(segmentAt(STRAIGHT3, -1)).toBeNull()
    expect(segmentAt(STRAIGHT3, 2)).toBeNull() // 开口路只有 2 段：0、1
    expect(segmentAt(STRAIGHT3, 2, true)).not.toBeNull()
  })

  it('isStraight：两侧手柄都等于自身才是直线', () => {
    expect(isStraight(segmentAt(STRAIGHT3, 0))).toBe(true)
    expect(isStraight(segmentAt(CURVE2, 0))).toBe(false)
    expect(isStraight(null)).toBe(false)
  })
})

describe('求值', () => {
  it('pointAt：直线段中点；越界 t 被钳制', () => {
    const seg = segmentAt(STRAIGHT3, 0)
    expect(pointAt(seg, 0.5)).toEqual({ x: 0.5, y: 0 })
    expect(pointAt(seg, -1)).toEqual({ x: 0, y: 0 })
    expect(pointAt(seg, 2)).toEqual({ x: 1, y: 0 })
  })

  it('pointAt：曲线公式与手算一致', () => {
    // (0,0)(0,1)(1,1)(1,0) 在 t=0.5：(0.5, 0.75)
    const p = pointAt(segmentAt(CURVE2, 0), 0.5)
    expect(p.x).toBeCloseTo(0.5, 12)
    expect(p.y).toBeCloseTo(0.75, 12)
  })

  it('tangentAt / angleAt：直线水平 0，直线上→下为 π/2', () => {
    expect(angleAt(segmentAt(STRAIGHT3, 0), 0.5)).toBeCloseTo(0, 12)
    const vertical = nodes([
      [0, 0, 0, 0, 0, 0, 0],
      [0, 1, 0, 0, 1, 0, 1],
    ])
    expect(angleAt(segmentAt(vertical, 0), 0.5)).toBeCloseTo(Math.PI / 2, 12)
  })

  it('tangentAt：对称曲线顶点切线水平（length > 0）', () => {
    const d = tangentAt(segmentAt(CURVE2, 0), 0.5)
    expect(d.x).toBeGreaterThan(0)
    expect(d.y).toBeCloseTo(0, 12)
  })
})

describe('分割（de Casteljau）', () => {
  const seg = segmentAt(CURVE2, 0)

  it('分点同时是左右子段的端点', () => {
    const { left, right, point } = splitAt(seg, 0.37)
    expect(left.p3).toEqual(point)
    expect(right.p0).toEqual(point)
    expect(point.x).toBeCloseTo(cubic(seg.p0, seg.p1, seg.p2, seg.p3, 0.37).x, 10)
  })

  it('左段 = 原段在 [0,t] 的部分；右段 = 原段在 [t,1] 的部分', () => {
    const t = 0.37
    const { left, right } = splitAt(seg, t)
    for (const u of [0.25, 0.5, 0.75]) {
      const a = cubic(left.p0, left.p1, left.p2, left.p3, u)
      const refA = cubic(seg.p0, seg.p1, seg.p2, seg.p3, u * t)
      expect(Math.hypot(a.x - refA.x, a.y - refA.y)).toBeLessThan(1e-12)

      const b = cubic(right.p0, right.p1, right.p2, right.p3, u)
      const refB = cubic(seg.p0, seg.p1, seg.p2, seg.p3, t + u * (1 - t))
      expect(Math.hypot(b.x - refB.x, b.y - refB.y)).toBeLessThan(1e-12)
    }
  })

  it('左右子段弧长之和 = 原段弧长（误差 < 1e-9）', () => {
    const { left, right } = splitAt(seg, 0.37)
    const total = arcLength(seg, 1e-10)
    expect(arcLength(left, 1e-10) + arcLength(right, 1e-10)).toBeCloseTo(total, 9)
  })

  it('t=0 / t=1 边界不产生 NaN', () => {
    for (const t of [0, 1]) {
      const { left, right } = splitAt(seg, t)
      expect(Number.isFinite(left.p3.x) && Number.isFinite(right.p1.y)).toBe(true)
    }
  })
})

describe('弧长', () => {
  it('直线段 = 弦长（精确）', () => {
    expect(arcLength(segmentAt(STRAIGHT3, 0))).toBe(1)
  })

  it('曲线段与 20 万段弦长参考值一致（差 < 1e-6 km）', () => {
    const seg = segmentAt(CURVE2, 0)
    const ref = chordLength(seg.p0, seg.p1, seg.p2, seg.p3)
    // 用 1e-9 的容差量积分本身的精度（默认 1e-6 km 是坐标精度，不必更细）
    expect(Math.abs(arcLength(seg, 1e-9) - ref)).toBeLessThan(1e-6)
    expect(arcLength(seg)).toBeGreaterThan(Math.hypot(1, 0)) // 曲线长于弦
  })

  it('1/4 圆弧拟合段：弧长 ≈ πr/2（拟合误差量级 1e-4）', () => {
    const r = 0.4
    const seg = segmentAt(quarterCircle(r), 0)
    expect(Math.abs(arcLength(seg) - (Math.PI * r) / 2)).toBeLessThan(1e-3)
  })

  it('arcLengthTo：与参考积分一致，边界安全', () => {
    const seg = segmentAt(CURVE2, 0)
    let ref = 0
    const n = 20000
    let prev = cubic(seg.p0, seg.p1, seg.p2, seg.p3, 0)
    for (let i = 1; i <= n; i++) {
      const t = (0.6 * i) / n
      const p = cubic(seg.p0, seg.p1, seg.p2, seg.p3, t)
      ref += Math.hypot(p.x - prev.x, p.y - prev.y)
      prev = p
    }
    expect(arcLengthTo(seg, 0.6)).toBeCloseTo(ref, 5)
    expect(arcLengthTo(seg, 0)).toBe(0)
    expect(arcLengthTo(seg, 1)).toBeCloseTo(arcLength(seg), 9)
  })

  it('pointAtLength：直线上按弧长取点 = 按比例取点', () => {
    const p = pointAtLength(segmentAt(STRAIGHT3, 0), 0.3)
    expect(p.t).toBeCloseTo(0.3, 10)
    expect(p.x).toBeCloseTo(0.3, 10)
    expect(p.length).toBe(1)
  })

  it('pointAtLength：对称曲线上弧长中点 ≈ t=0.5', () => {
    const seg = segmentAt(CURVE2, 0)
    const half = arcLength(seg) / 2
    const p = pointAtLength(seg, half)
    expect(p.t).toBeCloseTo(0.5, 4)
    expect(p.x).toBeCloseTo(0.5, 4)
  })

  it('pointsLength / pointAtDistance：多段与闭合回绕', () => {
    expect(pointsLength(STRAIGHT3)).toBeCloseTo(2, 12)
    // 闭合：0→1→2→0，总长 1 + 1 + 2 = 4
    expect(pointsLength(STRAIGHT3, true)).toBeCloseTo(4, 12)

    const open = pointAtDistance(STRAIGHT3, 1.5)
    expect(open.x).toBeCloseTo(1.5, 10)
    expect(open.from).toBe(1)
    expect(open.length).toBeCloseTo(2, 12)

    // 闭合回绕：周长 4，走 4.5 = 走 0.5
    const wrapped = pointAtDistance(STRAIGHT3, 4.5, { closed: true })
    expect(wrapped.x).toBeCloseTo(0.5, 10)
    expect(wrapped.distance).toBeCloseTo(0.5, 10)
  })

  it('pointAtDistance：中点方向角沿路切线', () => {
    const mid = pointAtDistance(CURVE2, arcLength(segmentAt(CURVE2, 0)) / 2)
    expect(Math.abs(mid.angle)).toBeLessThan(0.2) // 顶点切线接近水平
  })
})

describe('最近点', () => {
  it('closestPointOnSegment：直线用投影（精确）', () => {
    const r = closestPointOnSegment(segmentAt(STRAIGHT3, 0), 0.5, 0.3)
    expect(r.t).toBeCloseTo(0.5, 12)
    expect(r.dist).toBeCloseTo(0.3, 12)
  })

  it('closestPointOnSegment：曲线上的点距离 ≈ 0', () => {
    const seg = segmentAt(CURVE2, 0)
    const on = pointAt(seg, 0.42)
    const r = closestPointOnSegment(seg, on.x, on.y)
    expect(r.dist).toBeLessThan(1e-6)
    expect(r.t).toBeCloseTo(0.42, 3)
  })

  it('closestPoint：多段路选对段并给出段索引', () => {
    const r = closestPoint(STRAIGHT3, 1.5, 0.2)
    expect(r.from).toBe(1)
    expect(r.dist).toBeCloseTo(0.2, 9)
  })

  it('closestPoint：空路返回 null', () => {
    expect(closestPoint([], 0, 0)).toBeNull()
    expect(closestPoint([0, 0, 0, 0, 0, 0, 0], 0, 0)).toBeNull()
  })
})

describe('展平与包围盒', () => {
  it('直线段展平 = 两个端点', () => {
    const pts = flatten(STRAIGHT3)
    expect(pts).toEqual([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ])
  })

  it('展平偏差 ≤ tolerance（用 500 个独立采样点量）', () => {
    const seg = segmentAt(CURVE2, 0)
    const tol = 1e-3
    const pts = flatten(CURVE2, { tolerance: tol })
    let worst = 0
    for (let i = 0; i <= 500; i++) {
      const p = cubic(seg.p0, seg.p1, seg.p2, seg.p3, i / 500)
      worst = Math.max(worst, distToPolyline(p.x, p.y, pts))
    }
    expect(pts.length).toBeGreaterThan(2)
    expect(worst).toBeLessThanOrEqual(tol)
  })

  it('容差越小采样越密（可观测的单调性）', () => {
    const coarse = flatten(CURVE2, { tolerance: 1e-1 }).length
    const fine = flatten(CURVE2, { tolerance: 1e-5 }).length
    expect(fine).toBeGreaterThan(coarse)
  })

  it('共线手柄（几何仍是直线）展平只有端点', () => {
    // 手柄在弦上：p1=(0.25,0)、p2=(0.75,0) 相对节点
    const collinear = nodes([
      [0, 0, 0, 0, 0, 0.25, 0],
      [1, 0, 0, 0.75, 0, 1, 0],
    ])
    expect(isStraight(segmentAt(collinear, 0))).toBe(false) // 手柄没退化
    expect(flatten(collinear, { tolerance: 1e-6 })).toHaveLength(2)
  })

  it('闭合路展平首尾不重复', () => {
    const square = nodes([
      [0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0, 1, 0],
      [1, 1, 0, 1, 1, 1, 1],
      [0, 1, 0, 0, 1, 0, 1],
    ])
    const pts = flatten(square, { closed: true })
    expect(pts).toHaveLength(4)
    expect(pts[0]).not.toEqual(pts[pts.length - 1])
  })

  it('boundsOfPath 含手柄外沿（控制点凸包，保守上界）', () => {
    const b = boundsOfPath(CURVE2)
    expect(b.minX).toBe(0)
    expect(b.maxX).toBe(1)
    expect(b.minY).toBe(0)
    expect(b.maxY).toBe(1)
    expect(boundsOfPath([])).toBeNull()
  })

  it('空数组 / 单节点：展平与弧长不抛错', () => {
    expect(flatten([])).toEqual([])
    expect(flatten([0, 0, 0, 0, 0, 0, 0])).toEqual([{ x: 0, y: 0 }])
    expect(pointsLength([])).toBe(0)
  })
})
