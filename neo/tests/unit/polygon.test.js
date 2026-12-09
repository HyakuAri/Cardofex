import { describe, expect, it } from 'vitest'
import polygonClipping from 'polygon-clipping'
import {
  difference,
  geometryArea,
  geometryInfo,
  geometryToParts,
  intersection,
  normalizeGeometry,
  normalizeRing,
  pointInRing,
  ringArea,
  ringFromNodes,
  ringIsClockwise,
  ringToNodes,
  union,
  xor,
} from '../../src/l0-geom/polygon.js'

/* ── 造数据 ─────────────────────────────────────────────────── */

/** 轴对齐方块 → 环（[[x,y],…] 未闭合，转换时补） */
function square(x0, y0, x1, y1) {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ]
}

const SQ = (x0, y0, x1, y1) => [[square(x0, y0, x1, y1)]]

/** [x,y,z,0,0,x,y] 节点（角点） */
function ringNodes(list) {
  return list.flatMap(([x, y]) => [x, y, 0, x, y, x, y])
}

/** 用面积核对 parts 的块/洞 */
function nodesArea(nodes) {
  return Math.abs(ringArea(ringFromNodes(nodes)))
}

describe('坑 13：polygon-clipping 必须默认导入', () => {
  it('默认导入拿到的是有 union 的对象（具名导入会是 undefined）', () => {
    expect(polygonClipping).toBeTruthy()
    expect(typeof polygonClipping.union).toBe('function')
  })
})

describe('环的度量', () => {
  it('ringArea：单位方块 ±1，三角形 0.5', () => {
    // y 向下坐标系里这个顺序在屏幕上是顺时针 → 正值
    expect(ringArea(square(0, 0, 1, 1))).toBeCloseTo(1, 12)
    expect(ringArea(square(0, 0, 1, 1).reverse())).toBeCloseTo(-1, 12)
    expect(ringArea([[0, 0], [2, 0], [0, 2]])).toBeCloseTo(2, 12)
    expect(ringArea([[0, 0], [1, 1]])).toBe(0)
    expect(ringArea([])).toBe(0)
  })

  it('ringIsClockwise：正面积 = 屏幕顺时针', () => {
    expect(ringIsClockwise(square(0, 0, 1, 1))).toBe(true)
    expect(ringIsClockwise(square(0, 0, 1, 1).reverse())).toBe(false)
  })

  it('ringArea 对已闭合环不重复计边', () => {
    const open = square(0, 0, 3, 2)
    const closed = [...open, open[0]]
    expect(ringArea(closed)).toBeCloseTo(ringArea(open), 12)
  })

  it('pointInRing：内 / 外 / 顶点 / 边中点 / 凹口', () => {
    const r = [[0, 0], [2, 0], [2, 2], [1, 1], [0, 2]]
    expect(pointInRing(r, 0.5, 0.5)).toBe(true)
    expect(pointInRing(r, 1.5, 0.5)).toBe(true) // 凹形内部的实心部分
    expect(pointInRing(r, 1, 1.5)).toBe(false) // 凹口（已被切掉）
    expect(pointInRing(r, 5, 5)).toBe(false)
    expect(pointInRing(r, 0, 0)).toBe(true) // 顶点算在内
    expect(pointInRing(r, 1, 0)).toBe(true) // 边中点算在内
    expect(pointInRing([[0, 0], [1, 0]], 0.5, 0)).toBe(false) // 不是环
  })
})

describe('stride 7 ↔ 环', () => {
  it('ringFromNodes：补闭合点、去连续重复、少于 3 点返回空', () => {
    const ring = ringFromNodes(ringNodes([[0, 0], [1, 0], [1, 1], [1, 1]]))
    expect(ring).toEqual([[0, 0], [1, 0], [1, 1], [0, 0]])
    expect(ringFromNodes(ringNodes([[0, 0], [1, 1]]))).toEqual([])
    expect(ringFromNodes([])).toEqual([])
  })

  it('ringToNodes：不含闭合重复点、z 写入、手柄自指、量化到 1mm', () => {
    const ring = [[0, 0], [1.1234567, 0], [1, 1], [0, 0]]
    const nodes = ringToNodes(ring, 0.5)
    expect(nodes.length / 7).toBe(3) // 不含第 4 个闭合点
    expect(nodes[0]).toBe(0)
    expect(nodes[2]).toBe(0.5) // z
    expect(nodes[3]).toBe(0) // ix = x
    expect(nodes[5]).toBe(0) // ox = x
    expect(nodes[7]).toBe(1.123457) // 量化
    expect(nodes[9]).toBe(0.5) // 第二节点 z
  })

  it('stride 5 也能转（只写 x,y,z,ix,iy）', () => {
    const nodes = ringToNodes(square(0, 0, 1, 1), 0.25, 5)
    expect(nodes.length).toBe(20)
    expect(nodes[2]).toBe(0.25)
    expect(nodes[3]).toBe(0)
    expect(nodes[4]).toBe(0)
  })

  it('节点 → 环 → 节点 往返保持顶点（1mm 内）与面积', () => {
    const original = ringNodes([[0, 0], [3, 0], [3, 2], [0, 2]])
    const back = ringToNodes(ringFromNodes(original))
    expect(back.length).toBe(original.length)
    expect(Math.abs(ringArea(ringFromNodes(back)))).toBeCloseTo(6, 6)
  })

  it('normalizeRing / normalizeGeometry：丢无效环、外环无效丢整块', () => {
    expect(normalizeRing([[0, 0], [1, 1], [2, 2]])).toEqual([[0, 0], [1, 1], [2, 2], [0, 0]])
    expect(normalizeRing([[0, 0], [1, 1]])).toBeNull()
    // MultiPolygon：每项是 [外环, ...洞]
    const geom = normalizeGeometry([
      [[[0, 0], [1, 0], [1, 1], [0, 0]]],
      [[[0, 0], [0, 0], [0, 0]]], // 外环退化成一点 → 整块丢弃
      [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0], 0]], // 环里混了脏元素 → 只跳过脏元素
    ])
    expect(geom).toHaveLength(2)
  })
})

/* ============================================================
 * 布尔运算
 * ============================================================ */

describe('布尔运算', () => {
  const a = SQ(0, 0, 1, 1)
  const b = SQ(0.5, 0.5, 1.5, 1.5)

  it('union / intersection / difference / xor 的面积', () => {
    expect(geometryArea(union(a, b))).toBeCloseTo(1.75, 9)
    expect(geometryArea(intersection(a, b))).toBeCloseTo(0.25, 9)
    expect(geometryArea(difference(a, b))).toBeCloseTo(0.75, 9)
    expect(geometryArea(xor(a, b))).toBeCloseTo(1.5, 9)
  })

  it('自减为空图形；并集后是单块无洞', () => {
    expect(difference(a, a)).toEqual([])
    const u = union(a, b)
    expect(u).toHaveLength(1)
    expect(u[0]).toHaveLength(1)
  })

  it('空图形的单位元 / 零元语义', () => {
    expect(geometryArea(union(a, []))).toBeCloseTo(1, 9)
    expect(geometryArea(union([], a))).toBeCloseTo(1, 9)
    expect(union()).toEqual([])
    expect(intersection(a, [])).toEqual([])
    expect(geometryArea(difference(a, []))).toBeCloseTo(1, 9)
    expect(difference([], a)).toEqual([])
    expect(geometryArea(xor(a, []))).toBeCloseTo(1, 9)
    expect(xor()).toEqual([])
  })

  it('不修改入参；返回新对象', () => {
    const snapshot = JSON.stringify(a)
    const u = union(a, b)
    expect(JSON.stringify(a)).toBe(snapshot)
    expect(u).not.toBe(a)
  })

  it('多参数合并（一次并三个）', () => {
    const c = SQ(2, 0, 3, 1)
    expect(geometryArea(union(a, c))).toBeCloseTo(2, 9)
    expect(geometryArea(union(a, b, c))).toBeCloseTo(2.75, 9)
  })
})

describe('块 / 洞对齐（审计 C3）', () => {
  it('主块 = 面积最大块，副块按面积降序', () => {
    const big = SQ(10, 10, 12, 12) // 面积 4
    const small = SQ(0, 0, 1, 1) // 面积 1
    const parts = geometryToParts(union(big, small))
    expect(parts.pieces).toHaveLength(1)
    expect(nodesArea(parts.points)).toBeCloseTo(4, 6)
    expect(nodesArea(parts.pieces[0])).toBeCloseTo(1, 6)
    // 反过来喂，结果一样（不依赖库输出的块顺序）
    const reversed = geometryToParts(union(small, big))
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(parts))
  })

  it('一个块两个洞：挂在 holes[0]，洞按面积降序', () => {
    const outer = SQ(0, 0, 4, 4)
    const holeBig = SQ(1, 1, 2, 2) // 面积 1
    const holeSmall = SQ(3, 3, 3.5, 3.5) // 面积 0.25
    const parts = geometryToParts(difference(outer, holeBig, holeSmall), { z: 0.3 })
    expect(parts.pieces).toBeUndefined()
    expect(parts.holes).toHaveLength(1)
    expect(parts.holes[0]).toHaveLength(2)
    expect(nodesArea(parts.holes[0][0])).toBeCloseTo(1, 6)
    expect(nodesArea(parts.holes[0][1])).toBeCloseTo(0.25, 6)
    expect(parts.points[2]).toBe(0.3) // z 透传
  })

  it('洞挂到包含它的块：主块的洞进 holes[0]，副块的洞进 holes[1]', () => {
    const main = SQ(0, 0, 4, 4) // 16
    const mainHole = SQ(1, 1, 2, 2)
    const piece = SQ(10, 10, 12, 12) // 4
    const pieceHole = SQ(10.5, 10.5, 11, 11)
    const geometry = difference(union(main, piece), mainHole, pieceHole)
    const parts = geometryToParts(geometry)
    expect(parts.pieces).toHaveLength(1)
    expect(parts.holes).toHaveLength(2)
    expect(parts.holes[0]).toHaveLength(1)
    expect(parts.holes[1]).toHaveLength(1)
    // 洞确实在主块里
    expect(pointInRing(ringFromNodes(parts.points), 1.5, 1.5)).toBe(true)
    expect(pointInRing(ringFromNodes(parts.points), 10.75, 10.75)).toBe(false)
    expect(pointInRing(ringFromNodes(parts.pieces[0]), 10.75, 10.75)).toBe(true)
  })

  it('结果可复现（同一输入两次结果逐字节相同）', () => {
    const g = difference(SQ(0, 0, 4, 4), SQ(1, 1, 2, 2), SQ(3, 3, 3.5, 3.5))
    expect(JSON.stringify(geometryToParts(g))).toBe(JSON.stringify(geometryToParts(g)))
  })

  it('空图形 / 无外环 → points 为空', () => {
    expect(geometryToParts([])).toEqual({ points: [] })
    expect(geometryToParts([[[0, 0], [1, 1]]])).toEqual({ points: [] })
  })
})
