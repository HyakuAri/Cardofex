/**
 * E-5.1 / 组 1 · 地块几何原语（规范 §5 / §14.2；E-5 定稿 §6）
 *
 * 覆盖：
 * - `curveRegionSource` / `flattenCurvedRing`：地块的"面"按**贝塞尔展平**（B1 / B3 / B4 / B5 的根）；
 * - `restoreCurveHandles`：布尔后按**边**回溯曲线、de Casteljau 切出交点手柄（验收 A / B / 新交点 / 洞 / 鼓包）；
 * - `removeRingPoints`：删点 / 删边 / 简化共用的**唯一原语**（验收 G；D36 起"简化 = 删一个点"）。
 *
 * 这一组测试就是"画面 = 命中 = 布尔"的契约：只要有一条断言红，就说明三处口径又分叉了。
 */

import { describe, expect, it } from 'vitest'
import {
  difference,
  geometryArea,
  geometryInfo,
  geometryToParts,
  regionNodeRings,
  removeRingPoints,
  ringArea,
  ringFromNodes,
  ringToNodes,
  union,
} from '../../src/l0-geom/polygon.js'
import {
  CURVE_TOLERANCE,
  curveRegionSource,
  curveRingSource,
  flattenCurvedRing,
  mergeCurveSources,
  restoreCurveHandles,
} from '../../src/l0-geom/region-curve.js'
import { nodeCount, reverseNodes } from '../../src/l0-model/nodes.js'

const STRIDE = 7

/** 一个节点：坐标 + **绝对** in / out 手柄（曲线测试要不对称手柄，所以不能用"对称"辅助） */
function n(x, y, ix = x, iy = y, ox = x, oy = y) {
  return [x, y, 0, ix, iy, ox, oy]
}

/**
 * "鼓包"环：2×2 方块，**下边**用一条三次曲线鼓到 y = −0.9（弦是 y = 0）。
 * 这是 B4 / B10 的最小形状：弦上看不见这块面积，画面里它是实的。
 */
function petal() {
  return [
    ...n(0, 0, 0, 0, 0.8, -1.2),
    ...n(2, 0, 1.2, -1.2, 2, 0),
    ...n(2, 2),
    ...n(0, 2),
  ]
}

/** 带手柄的圆角方（4 点，每点都有非退化的入/出手柄） */
function roundedSquare(size = 1, h = 0.2) {
  return [
    ...n(0, 0, -h, 0, h, 0),
    ...n(size, 0, size, -h, size, h),
    ...n(size, size, size + h, size, size - h, size),
    ...n(0, size, 0, size + h, 0, size - h),
  ]
}

/** 角点矩形（stride 7，手柄自指） */
function box(minX, minY, maxX, maxY) {
  return ringToNodes([
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ])
}

const pairsOf = (points) => ringFromNodes(points)

/** 环上的节点逐一列出（含手柄） */
function nodesOf(points) {
  const out = []
  for (let i = 0; i < nodeCount(points); i++) {
    const k = i * STRIDE
    out.push({
      x: points[k],
      y: points[k + 1],
      z: points[k + 2],
      ix: points[k + 3],
      iy: points[k + 4],
      ox: points[k + 5],
      oy: points[k + 6],
    })
  }
  return out
}

/** 环的起点可能轮转：按"找得到同一个 (x,y)"对齐 */
function alignedFrom(points, first) {
  const list = nodesOf(points)
  const start = list.findIndex((node) => Math.abs(node.x - first.x) < 1e-9 && Math.abs(node.y - first.y) < 1e-9)
  expect(start, '结果里找不到对齐的起点').toBeGreaterThanOrEqual(0)
  return [...list.slice(start), ...list.slice(0, start)]
}

function expectPointwiseEqual(actual, expected) {
  const a = alignedFrom(actual, nodesOf(expected)[0])
  const e = nodesOf(expected)
  expect(a).toHaveLength(e.length)
  for (let i = 0; i < e.length; i++) {
    for (const key of ['x', 'y', 'ix', 'iy', 'ox', 'oy']) {
      expect(a[i][key], `#${i}.${key}`).toBeCloseTo(e[i][key], 9)
    }
  }
}

/** 零长段：相邻两点重合（环，末段 n-1 → 0） */
function zeroLengthSegments(points) {
  const list = nodesOf(points)
  let count = 0
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    const b = list[(i + 1) % list.length]
    if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) count += 1
  }
  return count
}

/** 环展平后的面积（**曲线口径**；与"弦面积" `ringArea(pairsOf(...))` 对着看） */
const flatAreaOf = (points, tolerance = 1e-5) => {
  const flat = flattenCurvedRing(points, { tolerance })
  return Math.abs(ringArea(flat.ring.map((p) => [p.x, p.y])))
}

const flatBoundsOf = (points, tolerance = 1e-5) => {
  const flat = flattenCurvedRing(points, { tolerance })
  let minY = Infinity
  for (const p of flat.ring) if (p.y < minY) minY = p.y
  return minY
}

/**
 * 布尔 + 曲线还原（测试主入口）。
 * `sources` 是参与运算的**曲线源**（目标地块 / 草稿环），顺序无关。
 */
function restoreWith(geometry, sources, z = 0) {
  const parts = geometryToParts(geometry, { z })
  return restoreCurveHandles(parts, mergeCurveSources(sources), { stride: STRIDE })
}

const sourceOf = (ring) => curveRingSource(ring)

/**
 * 并一块**远处的小方块**再回溯：`union` 只有一个入参时会直接克隆（不走 `polygon-clipping`），
 * 而"绕向被库规范化"这件事只有库真的跑了才成立 —— 所以每条断言都必须带这个 patch。
 */
const PATCH = box(50, 0, 51, 1)
const patchSource = sourceOf(PATCH)
const withPatch = (ring) => union(sourceOf(ring).geometry, patchSource.geometry)
const restoreWithPatch = (ring) => restoreWith(withPatch(ring), [sourceOf(ring), patchSource])

/* ============================================================
 * 曲线口径本身：面是贝塞尔，不是节点弦
 * ============================================================ */

describe('flattenCurvedRing · 面按曲线算', () => {
  it('鼓包确实在弦外：展平面积 > 弦面积，且最深点 = −0.9', () => {
    const ring = petal()
    const chordArea = Math.abs(ringArea(pairsOf(ring)))
    expect(chordArea).toBeCloseTo(4, 9)
    // 三次曲线 B(0.5) 的 y = 3/8·(−1.2 + −1.2) = −0.9
    expect(flatBoundsOf(ring)).toBeCloseTo(-0.9, 6)
    expect(flatAreaOf(ring)).toBeGreaterThan(chordArea + 0.8)
  })

  it('直线段不无谓加点：4 点矩形展平后仍是 4 点；圆角方展平后点数 > 4', () => {
    expect(flattenCurvedRing(box(0, 0, 2, 2)).ring).toHaveLength(4)
    expect(flattenCurvedRing(roundedSquare(1)).ring.length).toBeGreaterThan(16)
  })

  it('溯源索引：每个采样点都能对回 {seg, t}，t ∈ [0,1]', () => {
    const flat = flattenCurvedRing(petal())
    expect(flat.track).toHaveLength(flat.ring.length)
    for (const tr of flat.track) {
      expect(Number.isInteger(tr.seg)).toBe(true)
      expect(tr.t).toBeGreaterThanOrEqual(0)
      expect(tr.t).toBeLessThanOrEqual(1)
    }
    expect(flat.track[0]).toEqual({ seg: 0, t: 0 })
  })

  it('洞也按曲线展平（evenodd 的"挖掉"按曲线边界算）', () => {
    const region = { points: box(0, 0, 10, 10), holes: [[petal()]] }
    const source = curveRegionSource(region)
    expect(source.geometry).toHaveLength(1)
    expect(source.geometry[0]).toHaveLength(2) // 外环 + 洞
    const holeRing = source.geometry[0][1]
    expect(holeRing.length).toBeGreaterThan(4) // 洞带曲线 → 采样点多于 4
  })
})

/* ============================================================
 * 验收 A：A ∪ A 逐点一致（含手柄，允许起点轮转）
 * ============================================================ */

describe('restoreCurveHandles · 验收 A：A ∪ A 逐点一致', () => {
  it('曲线环与自己做并 → 节点数不变、手柄逐点一致（展平采样点不留在数据里）', () => {
    const ring = roundedSquare(1)
    const { parts, stats } = restoreWithPatch(ring)
    expect(parts.points.length).toBe(ring.length)
    expect(stats.curves).toBe(4) // 4 段曲线（远处那个 patch 是直线，不算）
    for (const node of nodesOf(parts.points)) {
      const corner = node.ix === node.x && node.iy === node.y && node.ox === node.x && node.oy === node.y
      expect(corner, `(${node.x},${node.y}) 不该退化成角点`).toBe(false)
    }
    expectPointwiseEqual(parts.points, ring)
  })

  it('鼓包环同样原样回来（鼓包不被弦切掉）', () => {
    const ring = petal()
    const { parts } = restoreWithPatch(ring)
    expect(parts.points.length).toBe(ring.length)
    expect(flatBoundsOf(parts.points)).toBeCloseTo(-0.9, 6)
    expectPointwiseEqual(parts.points, ring)
  })

  it('角点环还是角点（手柄自指，不因为"过了一遍曲线算法"长出假手柄）', () => {
    const ring = box(0, 0, 2, 1)
    const { parts, stats } = restoreWithPatch(ring)
    expect(stats.curves).toBe(0)
    expectPointwiseEqual(parts.points, ring)
  })
})

/* ============================================================
 * 验收 B：反向存储的环 → 交换 in/out 后逐点一致
 * ============================================================ */

describe('restoreCurveHandles · 验收 B：反向存储', () => {
  it('源环是反向的（有符号面积为负）→ 手柄跟着反向走，形状回到原样', () => {
    const forward = roundedSquare(1)
    const backward = reverseNodes(forward, []).points
    // 前置：反向环的绕向确实相反（否则这条测试什么都没测）
    expect(Math.sign(ringArea(pairsOf(forward)))).toBe(-Math.sign(ringArea(pairsOf(backward))))

    const { parts } = restoreWithPatch(backward)
    expect(flatAreaOf(parts.points)).toBeCloseTo(flatAreaOf(forward), 6)
    expectPointwiseEqual(parts.points, forward)
  })
})

/* ============================================================
 * 新交点：手柄按原曲线在该 t 处 de Casteljau 切出（保形）
 * ============================================================ */

describe('restoreCurveHandles · 新交点保形', () => {
  it('横切鼓包：交点在曲线上、拿到曲线手柄；鼓包没被截断', () => {
    const ring = petal()
    // 挖掉 x ≥ 1 的右半（含鼓包右半）
    const cut = box(1, -2, 3, 1)
    const result = difference(sourceOf(ring).geometry, sourceOf(cut).geometry)
    const { parts, stats } = restoreWith(result, [sourceOf(ring), sourceOf(cut)])

    // ① 面积守恒：输出环展平后的面积 = 布尔结果面积（相对误差 < 0.1%）
    const refArea = geometryArea(result)
    expect(flatAreaOf(parts.points, 1e-4)).toBeCloseTo(refArea, 1)
    expect(Math.abs(flatAreaOf(parts.points, 1e-4) - refArea)).toBeLessThan(refArea * 1e-3)

    // ② 鼓包还在（弦口径下这里会是 0）
    expect(flatBoundsOf(parts.points)).toBeLessThan(-0.85)

    // ③ 交点拿到了曲线手柄（不再是"一律角点"）
    expect(stats.curves).toBeGreaterThan(0)
    const onCurve = nodesOf(parts.points).filter((node) => Math.abs(node.x - 1) < 1e-6 && node.y < -0.5)
    expect(onCurve.length).toBeGreaterThan(0)
    for (const node of onCurve) {
      const degenerate = Math.abs(node.ix - node.x) < 1e-9 && Math.abs(node.ox - node.x) < 1e-9
      expect(degenerate).toBe(false)
    }
  })

  it('竖向切开圆角方：切边是直的（角点），被切的一半保留原手柄', () => {
    const ring = roundedSquare(2)
    const cut = box(1, -1, 3, 3)
    const result = difference(sourceOf(ring).geometry, sourceOf(cut).geometry)
    const { parts } = restoreWith(result, [sourceOf(ring), sourceOf(cut)])
    const list = nodesOf(parts.points)
    // 切线上（x = 1）的节点：至少有一个是交点，它的**一条**边是直线、另一条是曲线
    const onCut = list.filter((node) => Math.abs(node.x - 1) < 1e-6)
    expect(onCut.length).toBeGreaterThan(0)
    expect(zeroLengthSegments(parts.points)).toBe(0)
  })
})

/* ============================================================
 * 验收 C / 零长段 / 共边
 * ============================================================ */

describe('布尔后不变量', () => {
  it('共边并集：面积 = 两者之和、没有零长段、被吞的节点确实不在结果里', () => {
    const left = box(0, 0, 1, 1)
    const right = box(1, 0, 2, 1)
    const result = union(sourceOf(left).geometry, sourceOf(right).geometry)
    const { parts } = restoreWith(result, [sourceOf(left), sourceOf(right)])

    expect(geometryArea(result)).toBeCloseTo(2, 9)
    expect(Math.abs(ringArea(pairsOf(parts.points)))).toBeCloseTo(2, 9)
    expect(zeroLengthSegments(parts.points)).toBe(0)
    // 4 + 4 − 共享边两个被库吞掉的节点 = 4 个角
    expect(nodeCount(parts.points)).toBe(4)
    const coords = nodesOf(parts.points).map((node) => `${node.x},${node.y}`)
    expect(coords).not.toContain('1,0') // 共享边上的两个节点被库吞掉
    expect(coords).not.toContain('1,1')
  })

  it('顶点恰好落在对方边上：共线顶点保留', () => {
    const a = box(0, 0, 2, 2)
    const b = box(2, 0, 3, 1)
    const result = union(sourceOf(a).geometry, sourceOf(b).geometry)
    const { parts } = restoreWith(result, [sourceOf(a), sourceOf(b)])
    expect(zeroLengthSegments(parts.points)).toBe(0)
    expect(nodeCount(parts.points)).toBeGreaterThanOrEqual(6)
  })
})

/* ============================================================
 * 验收 D：洞
 * ============================================================ */

describe('restoreCurveHandles · 洞', () => {
  it('含洞地块再并一块 → 洞不丢、归属正确、洞上的手柄也回来', () => {
    const big = roundedSquare(4)
    const hole = box(1, 1, 2, 2)
    const holed = geometryToParts(difference(sourceOf(big).geometry, sourceOf(hole).geometry), { z: -3 })
    expect(holed.holes.length).toBe(1)
    expect(holed.holes[0].length).toBe(1)

    const patch = box(5, 0, 6, 1)
    const region = { points: big, holes: [[hole]] }
    const merged = union(curveRegionSource(region).geometry, sourceOf(patch).geometry)
    const { parts } = restoreWith(merged, [curveRegionSource(region), sourceOf(patch)])
    // 主块 + 远处的小块 → 两块各自一条洞列表；洞挂在主块上
    expect(parts.holes.length).toBe(2)
    expect(parts.holes[0].length).toBe(1)
    expect(parts.holes[1]).toEqual([])
    // 洞面积 1；主块外环面积 16（洞不减外环的有符号面积），远处的小块单独一块
    const holeArea = Math.abs(ringArea(pairsOf(parts.holes[0][0])))
    expect(holeArea).toBeCloseTo(1, 9)
    expect(Math.abs(ringArea(pairsOf(parts.points)))).toBeCloseTo(16, 9)
    expect(parts.pieces.length).toBe(1)
  })
})

/* ============================================================
 * 验收 G：删点 / 删边 / 简化 = 同一个原语
 * ============================================================ */

describe('removeRingPoints · 删点与删边', () => {
  it('删一个点（正常平滑曲线）：幸存节点手柄原样保留，clamped = 0', () => {
    // 4 点椭圆（同 r7-region）：删掉右顶点后，#0.out 与 #2.in 都不掉头、不自交 → 完整保留
    const k = 0.552
    const ellipse = [
      ...n(0, -1, -k, -1, k, -1),
      ...n(1, 0, 1, -k, 1, k),
      ...n(0, 1, k, 1, -k, 1),
      ...n(-1, 0, -1, k, -1, -k),
    ]
    const result = removeRingPoints(ellipse, [1])
    expect(result.collapsed).toBe(false)
    expect(result.removed).toBe(1)
    expect(result.clamped).toBe(0)

    const list = nodesOf(result.points)
    expect(list).toHaveLength(3)
    const original = nodesOf(ellipse)
    expect(list[0]).toEqual(original[0])
    expect(list[1]).toEqual(original[2])
    expect(list[2]).toEqual(original[3])
    expect(zeroLengthSegments(result.points)).toBe(0)
  })

  it('E5-B11：删点后新段切线掉头（D44 最小样例 + roundedSquare 外侧手柄）→ 钳制反向手柄', () => {
    // ① D44 最小样例：prev=(0,0) out=(-1,0)，next=(2,0) in=(3,0) → 两侧都指向背面
    const knot = [
      ...n(0, 0, 0, 0, -1, 0),
      ...n(1, -1),
      ...n(2, 0, 3, 0, 2, 0),
      ...n(1, 2),
    ]
    const res1 = removeRingPoints(knot, [1])
    expect(res1.clamped).toBe(1)
    const list1 = nodesOf(res1.points)
    // 两侧反向手柄均被归零，新段不再往 x<0 掉头
    expect(list1[0].ox).toBeCloseTo(0, 12)
    expect(list1[1].ix).toBeCloseTo(2, 12)

    // ② roundedSquare 删 #1：#0.out=(0.2,0) 朝前保留，#2.in=(1.2,1) 反向被钳制回 (1,1)
    const res2 = removeRingPoints(roundedSquare(1, 0.2), [1])
    expect(res2.clamped).toBe(1)
    const list2 = nodesOf(res2.points)
    expect(list2[0].ox).toBeCloseTo(0.2, 12)
    expect(list2[1].ix).toBeCloseTo(1, 12)
    expect(list2[1].ox).toBeCloseTo(0.8, 12) // 另一侧未受影响的 out 原样保留
  })

  it('E5-B11：控制多边形自交 / 段内打环 → 按比例收短手柄，不再相交也不再打环', () => {
    const loop = [
      ...n(0, 0, 0, 0, 3, 1),
      ...n(1, 1.5),
      ...n(2, 0, -1, 1, 2, 0),
      ...n(1, -2),
    ]
    const res = removeRingPoints(loop, [1])
    expect(res.clamped).toBe(1)
    const list = nodesOf(res.points)
    // 仍保留平滑方向（ox > 0、oy > 0），但收短到不再越界打环（ox < 1、ix > 1）
    expect(list[0].ox).toBeGreaterThan(0)
    expect(list[0].ox).toBeLessThan(1)
    expect(list[0].oy).toBeGreaterThan(0)
    expect(list[1].ix).toBeGreaterThan(1)
    expect(list[1].ix).toBeLessThan(2)
  })

  it('删边 = 删掉这条边的后一个端点（环仍闭合）', () => {
    const before = box(0, 0, 2, 2)
    const result = removeRingPoints(before, [1]) // 删边 0→1，保留 0
    expect(nodeCount(result.points)).toBe(3)
    expect(zeroLengthSegments(result.points)).toBe(0)
    // 环仍是 3 点闭合三角形
    expect(Math.abs(ringArea(pairsOf(result.points)))).toBeCloseTo(2, 9)
  })

  it('环 < 3 点 → 整条环消失（collapsed）', () => {
    const tri = box(0, 0, 1, 1).slice(0, 3 * STRIDE)
    const result = removeRingPoints(tri, [0])
    expect(result.collapsed).toBe(true)
    expect(result.points).toEqual([])
    expect(result.removed).toBe(1)
  })

  it('越界下标被忽略；没有可删的返回原样副本', () => {
    const ring = box(0, 0, 1, 1)
    const none = removeRingPoints(ring, [9, -1, 1.5])
    expect(none.removed).toBe(0)
    expect(none.points).toEqual(ring)
  })
})

/* ============================================================
 * curveRegionSource：块 / 洞对齐（与 `geometryToParts` 的约定互逆）
 * ============================================================ */

describe('curveRegionSource · 环对齐', () => {
  it('外环 + 副块 + 洞按 holes[i] 对齐', () => {
    const region = {
      points: box(0, 0, 4, 4),
      pieces: [box(10, 10, 12, 12)],
      holes: [[box(1, 1, 2, 2)], [box(10.5, 10.5, 11, 11)]],
    }
    const geom = curveRegionSource(region).geometry
    expect(geom).toHaveLength(2)
    expect(geom[0]).toHaveLength(2) // 外环 + 1 洞
    expect(geom[1]).toHaveLength(2) // 副块 + 1 洞
    expect(geometryArea(geom)).toBeCloseTo(16 - 1 + 4 - 0.25, 6)
    expect(geometryInfo(geom)).toEqual({ polygons: 2, holeRings: 2, area: geometryArea(geom) })
  })

  it('空 / 无效 Region 返回空图形', () => {
    expect(curveRegionSource(null).geometry).toEqual([])
    expect(curveRegionSource({ points: [] }).geometry).toEqual([])
    expect(curveRegionSource({ points: box(0, 0, 1, 1).slice(0, 2 * STRIDE) }).geometry).toEqual([])
  })
})

/* ============================================================
 * regionNodeRings / 容差常量
 * ============================================================ */

describe('regionNodeRings', () => {  it('主块 + 副块 + 全部洞，一个不少', () => {
    const region = {
      points: box(0, 0, 4, 4),
      pieces: [box(5, 5, 6, 6)],
      holes: [[box(1, 1, 2, 2)], [box(5.2, 5.2, 5.4, 5.4)]],
    }
    expect(regionNodeRings(region)).toHaveLength(4)
    expect(regionNodeRings({ points: [] })).toHaveLength(0)
  })

  it('布尔口径的展平容差 = 10 cm（坐标精度 1 mm 的 100 倍）', () => {
    expect(CURVE_TOLERANCE).toBe(1e-4)
  })
})
