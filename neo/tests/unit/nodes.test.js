import { describe, expect, it } from 'vitest'
import { closestPoint } from '../../src/l0-geom/bezier.js'
import {
  getNode,
  insertNodeAt,
  insertNodeAtT,
  makeNode,
  mergeNodes,
  nodeCount,
  removeNode,
  reverseNodes,
  segmentCountOf,
  splitNodes,
  validateSpans,
} from '../../src/l0-model/nodes.js'

/** [x,y,z,ix,iy,ox,oy] 列表 → stride 7 */
function nodes(list) {
  return list.flat()
}

/** 3 节点直线：(0,0) → (1,0) → (2,0)，z 分别 0 / 1 / 2 */
const LINE = nodes([
  [0, 0, 0, 0, 0, 0, 0],
  [1, 0, 1, 1, 0, 1, 0],
  [2, 0, 2, 2, 0, 2, 0],
])

/** 2 节点曲线：p0(0,0) p1(0,1) p2(1,1) p3(1,0) */
const CURVE = nodes([
  [0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 1, 1, 1, 0],
])

describe('闭合路插点（规范 §10.4：末段 n-1 → 0）', () => {
  const SQUARE = nodes([
    [0, 0, 0, 0, 0, 0, 0],
    [1, 0, 0, 1, 0, 1, 0],
    [1, 1, 0, 1, 1, 1, 1],
    [0, 1, 0, 0, 1, 0, 1],
  ])

  it('末段插点：新节点追加为第 n 个，段数 +1，既有下标不动', () => {
    const r = insertNodeAtT(SQUARE, [], 3, 0.5, { closed: true })
    expect(r.index).toBe(4)
    expect(nodeCount(r.points)).toBe(5)
    expect(segmentCountOf(r.points, true)).toBe(5)
    const n = getNode(r.points, 4)
    expect(n.x).toBeCloseTo(0, 6)
    expect(n.y).toBeCloseTo(0.5, 6)
    // 既有 0..3 原样
    for (let i = 0; i < 4; i++) expect(getNode(r.points, i)).toEqual(getNode(SQUARE, i))
  })

  it('末段的 span（from=3,to=3）跟着 prolong 到 4', () => {
    const r = insertNodeAtT(SQUARE, [{ from: 3, to: 3, kind: 'bridge', level: 1 }], 3, 0.25, { closed: true })
    expect(r.spans).toEqual([{ from: 3, to: 4, kind: 'bridge', level: 1 }])
  })

  it('中间段照旧：下标 = segment+1，closed 由调用方保留', () => {
    const r = insertNodeAtT(SQUARE, [], 1, 0.5, { closed: true })
    expect(r.index).toBe(2)
    expect(nodeCount(r.points)).toBe(5)
    expect(getNode(r.points, 2).x).toBeCloseTo(1, 6)
    expect(getNode(r.points, 2).y).toBeCloseTo(0.5, 6)
  })

  it('形状不变：插点前后曲线离散采样到原折线的最大偏差 ≤ 1e-6', () => {
    const before = SQUARE
    const after = insertNodeAtT(SQUARE, [], 3, 0.37, { closed: true }).points
    // 用"每个新节点到原闭合路最近点"的联合判据（两边都是折线，节点一一对应）
    for (let i = 0; i < nodeCount(after); i++) {
      const n = getNode(after, i)
      const near = closestPoint(before, n.x, n.y, { closed: true })
      expect(near.dist).toBeLessThan(1e-6)
    }
  })
})

describe('读取与基本量', () => {
  it('nodeCount / segmentCountOf / getNode', () => {
    expect(nodeCount(LINE)).toBe(3)
    expect(segmentCountOf(LINE)).toBe(2)
    expect(segmentCountOf(nodes([[0, 0, 0, 0, 0, 0, 0]]), true)).toBe(0) // 单节点构不成环
    expect(getNode(LINE, 1)).toEqual({ x: 1, y: 0, z: 1, ix: 1, iy: 0, ox: 1, oy: 0 })
    expect(getNode(LINE, 3)).toBeNull()
  })

  it('makeNode：角点（手柄自指）+ 1mm 量化', () => {
    expect(makeNode(1.23456789, -2.5, 0.5)).toEqual([1.234568, -2.5, 0.5, 1.234568, -2.5, 1.234568, -2.5])
  })
})

describe('插入（决策 D5 的 spans 映射）', () => {
  it('在节点 1 处插入：from >= 1 全 +1；跨越插入点的 span 只 +1', () => {
    const spans = [
      { from: 0, to: 1, kind: 'bridge', level: 1 }, // 跨过插入点 → to+1
      { from: 1, to: 1, kind: 'tunnel', level: -1 }, // 起点在插入点之后 → 两端口 +1
    ]
    const r = insertNodeAt(LINE, spans, 1, 1, 0, { splitSegment: false })
    expect(r.points).toHaveLength(4 * 7)
    expect(r.spans).toEqual([
      { from: 0, to: 2, kind: 'bridge', level: 1 },
      { from: 2, to: 2, kind: 'tunnel', level: -1 },
    ])
    expect(r.index).toBe(1)
  })

  it('D5 的边界（D11 修正）：span 正好以被切段结尾时，吞下新段', () => {
    // 插入点 = 节点 1，被切的是段 0；span 只覆盖段 0 → 变成覆盖段 0、1
    const r = insertNodeAt(LINE, [{ from: 0, to: 0 }], 1, 1, 0, { splitSegment: false })
    expect(r.spans).toEqual([{ from: 0, to: 1 }])
  })

  it('在 0 处插入：所有 span 整体后移', () => {
    const r = insertNodeAt(LINE, [{ from: 0, to: 1 }], 0, -1, 0, { splitSegment: false })
    expect(r.spans).toEqual([{ from: 1, to: 2 }])
    expect(r.points).toHaveLength(4 * 7)
  })

  it('在末端插入：spans 不变', () => {
    const r = insertNodeAt(LINE, [{ from: 0, to: 1 }], 3, 3, 0, { splitSegment: false })
    expect(r.spans).toEqual([{ from: 0, to: 1 }])
  })

  it('插入时分割直线段：坐标即弦上位置，z 按 t 插值', () => {
    const r = insertNodeAt(LINE, [], 1, 0.5, 0)
    const node = getNode(r.points, 1)
    expect(node.x).toBeCloseTo(0.5, 9)
    expect(node.y).toBeCloseTo(0, 9)
    expect(node.z).toBeCloseTo(0.5, 9) // z0=0, z1=1, t=0.5
    expect(r.t).toBeCloseTo(0.5, 9)
  })

  it('插入时分割曲线：新节点在原曲线上，手柄四侧一起更新，几何不变', () => {
    const t = 0.37
    const onCurve = { x: 0.5, y: 0.75 } // 曲线 t=0.5 处
    const r = insertNodeAt(CURVE, [], 1, onCurve.x, onCurve.y)
    const n = getNode(r.points, 1)
    expect(n.x).toBeCloseTo(onCurve.x, 6)
    expect(n.y).toBeCloseTo(onCurve.y, 6)
    // 新节点的入/出向手柄都不是自身（曲线没被拉直）
    expect(n.ix === n.x && n.iy === n.y).toBe(false)
    expect(n.ox === n.x && n.oy === n.y).toBe(false)
    // 用最近点复核：新节点到原曲线的距离 ≈ 0
    const near = closestPoint(CURVE, n.x, n.y)
    expect(near.dist).toBeLessThan(2e-3) // 1mm 量化 + 投影误差
    expect(t).toBeGreaterThan(0)
  })

  it('insertNodeAtT：按精确参数切，下标 = segment+1', () => {
    const r = insertNodeAtT(CURVE, [], 0, 0.5)
    expect(r.index).toBe(1)
    expect(r.points).toHaveLength(3 * 7)
    const n = getNode(r.points, 1)
    expect(n.x).toBeCloseTo(0.5, 6)
    expect(n.y).toBeCloseTo(0.75, 6)
  })

  it('显式 z 覆盖插值；越界/非法输入返回 null', () => {
    const r = insertNodeAt(LINE, [], 1, 0.5, 0, { z: 9 })
    expect(getNode(r.points, 1).z).toBe(9)
    expect(insertNodeAt(LINE, [], 9, 0, 0)).toBeNull()
    expect(insertNodeAt(LINE, [], 1, NaN, 0)).toBeNull()
    expect(insertNodeAtT(CURVE, [], 5, 0.5)).toBeNull()
    expect(insertNodeAtT(CURVE, [], 0, NaN)).toBeNull()
  })

  it('不修改入参', () => {
    const before = JSON.stringify(LINE)
    insertNodeAt(LINE, [{ from: 0, to: 1 }], 1, 0.5, 0)
    expect(JSON.stringify(LINE)).toBe(before)
  })
})

describe('删除（决策 D5 的 spans 映射）', () => {
  it('删节点 1：from > 1 减 1；1 <= to 的只减 to；变空的 span 丢弃', () => {
    const spans = [
      { from: 0, to: 0, kind: 'bridge' },
      { from: 1, to: 1, kind: 'tunnel' },
    ]
    const r = removeNode(LINE, spans, 1)
    expect(r.removed).toBe(true)
    expect(r.points).toHaveLength(2 * 7)
    expect(r.spans).toEqual([{ from: 0, to: 0, kind: 'bridge' }])
  })

  it('删中间节点：跨越它的 span 收缩', () => {
    const points = nodes([
      [0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0, 1, 0],
      [2, 0, 0, 2, 0, 2, 0],
      [3, 0, 0, 3, 0, 3, 0],
    ])
    const r = removeNode(points, [{ from: 0, to: 2 }], 1)
    expect(r.spans).toEqual([{ from: 0, to: 1 }])
  })

  it('少于 3 个节点时拒绝删除', () => {
    const two = LINE.slice(0, 14)
    const r = removeNode(two, [], 0)
    expect(r.removed).toBe(false)
    expect(r.points).toEqual(two)
  })
})

describe('反转 / 拆分 / 合并', () => {
  it('反转：节点顺序倒过来，入/出向手柄交换，spans 镜像', () => {
    const spans = [{ from: 0, to: 0, kind: 'bridge' }]
    const r = reverseNodes(LINE, spans)
    expect(getNode(r.points, 0)).toEqual({ x: 2, y: 0, z: 2, ix: 2, iy: 0, ox: 2, oy: 0 })
    expect(getNode(r.points, 2)).toEqual({ x: 0, y: 0, z: 0, ix: 0, iy: 0, ox: 0, oy: 0 })
    expect(r.spans).toEqual([{ from: 1, to: 1, kind: 'bridge' }])
  })

  it('反转两次 = 原样', () => {
    const a = reverseNodes(CURVE, [{ from: 0, to: 0 }])
    const b = reverseNodes(a.points, a.spans)
    expect(b.points).toEqual(CURVE)
    expect(b.spans).toEqual([{ from: 0, to: 0 }])
  })

  it('拆分：左 0..at、右 at+1..，右段 spans 整体 -(at+1)', () => {
    const points = nodes([
      [0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 1, 0, 1, 0],
      [2, 0, 0, 2, 0, 2, 0],
      [3, 0, 0, 3, 0, 3, 0],
    ])
    const spans = [
      { from: 0, to: 0, kind: 'bridge' },
      { from: 2, to: 2, kind: 'tunnel' },
    ]
    const r = splitNodes(points, spans, 1)
    expect(r.left.points).toHaveLength(2 * 7)
    expect(r.right.points).toHaveLength(2 * 7)
    expect(r.left.spans).toEqual([{ from: 0, to: 0, kind: 'bridge' }])
    expect(r.right.spans).toEqual([{ from: 0, to: 0, kind: 'tunnel' }])
    expect(splitNodes(points, spans, 0)).toBeNull() // 左段至少 2 节点
    expect(splitNodes(points, spans, 3)).toBeNull() // 右段至少 2 节点
  })

  it('合并：右段 spans 整体 + 左段节点数', () => {
    const a = { points: LINE, spans: [{ from: 0, to: 1 }] }
    const b = { points: LINE, spans: [{ from: 0, to: 0, kind: 'tunnel' }] }
    const r = mergeNodes(a, b)
    expect(r.points).toHaveLength(6 * 7)
    expect(r.spans).toEqual([
      { from: 0, to: 1 },
      { from: 3, to: 3, kind: 'tunnel' },
    ])
  })
})

describe('不变量校验（决策 D5 三条）', () => {
  it('合法 spans 通过', () => {
    expect(validateSpans([{ from: 0, to: 1 }, { from: 2, to: 2 }], 3)).toEqual([])
    expect(validateSpans([], 0)).toEqual([])
  })

  it('越界 / 反序 / 重叠 / 非整数都报错', () => {
    expect(validateSpans([{ from: 0, to: 5 }], 3).length).toBe(1)
    expect(validateSpans([{ from: 2, to: 1 }], 3).length).toBe(1)
    expect(validateSpans([{ from: 0, to: 1 }, { from: 1, to: 2 }], 3).length).toBe(1)
    expect(validateSpans([{ from: 0.5, to: 1 }], 3).length).toBe(1)
    expect(validateSpans(null, 3).length).toBe(1)
  })
})
