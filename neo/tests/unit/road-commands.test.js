import { describe, expect, it } from 'vitest'
import {
  deriveNextId,
  mergeRoads,
  reverseRoad,
  simplifyBlockedReason,
  simplifyRoad,
  splitAtSegments,
  splitRoad,
} from '../../src/l5-commands/road.js'
import { commitDraft } from '../../src/l5-commands/road-draft.js'
import { deleteNodeAt, insertPointOnRoad, setNodeHandles, setNodeType } from '../../src/l5-commands/road-nodes.js'
import { remapRanges } from '../../src/l5-commands/ranges.js'
import { addJunction } from '../../src/l5-commands/junction.js'
import { splitAt } from '../../src/l0-geom/bezier.js'

/**
 * E-4 道路命令（规范 §10 / §13-27；D14 / D20）
 *
 * §13-27：`remapRanges` 一个纯函数覆盖 5 种编辑、每个 op 至少 2 条用例。
 * 其余按 §10.0–§10.9 的行为逐条测数据结果（不测 UI）。
 */

function n(x, y, z = 0) {
  return [x, y, z, x, y, x, y]
}

function road(id, list, over = {}) {
  return {
    id,
    points: list.flat(),
    closed: over.closed === true,
    z: 0,
    category: over.category ?? 'primary',
    style: { width: 20, step: 3, fill: '#F2F2F2', stroke: '#000000' },
    lanes: { count: 1, divided: false, separator: 0 },
    attach: over.attach ?? { start: null, end: null },
    styleRanges: over.styleRanges ?? [],
    spans: over.spans ?? [],
    level: 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: over.name ?? '',
    nameCustom: over.nameCustom === true,
  }
}

function project(roads, junctions = []) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads,
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions,
    meta: { name: 'e4-road', created: 0, modified: 0 },
  }
}

function pointsOf(p, id) {
  const r = p.roads.find((road) => road.id === id)
  return r ? r.points : null
}

/* ============================================================
 * §13-27 remapRanges：5 个 op 各 2 条
 * ============================================================ */

describe('§13-27 remapRanges（5 种编辑 × 2 条）', () => {
  it('insert：在区间之前的节点插 → 整体 +1；区间内插 → 只延长 to', () => {
    expect(remapRanges([{ from: 2, to: 3 }], 'insert', { index: 2 })).toEqual([{ from: 3, to: 4 }])
    expect(remapRanges([{ from: 0, to: 1 }], 'insert', { index: 2 })).toEqual([{ from: 0, to: 2 }])
  })

  it('remove：区间在删除点之后 → 整体 -1；跨删除点 → to-1；空区间丢弃', () => {
    expect(remapRanges([{ from: 3, to: 4 }], 'remove', { index: 1 })).toEqual([{ from: 2, to: 3 }])
    expect(remapRanges([{ from: 0, to: 3 }], 'remove', { index: 2 })).toEqual([{ from: 0, to: 2 }])
    expect(remapRanges([{ from: 2, to: 2 }], 'remove', { index: 2 })).toEqual([])
  })

  it('split：左留 to ≤ at-1；右留 from ≥ at+1 并整体 -(at+1)', () => {
    const ranges = [
      { from: 0, to: 1 },
      { from: 2, to: 3 },
      { from: 4, to: 5 },
    ]
    const result = remapRanges(ranges, 'split', { at: 2 })
    expect(result.left).toEqual([{ from: 0, to: 1 }])
    expect(result.right).toEqual([{ from: 1, to: 2 }])
  })

  it('merge：B 接到 A 后，B 的区间整体 +(A 节点数-1)', () => {
    expect(remapRanges([{ from: 0, to: 1 }], 'merge', { offset: 3 })).toEqual([{ from: 3, to: 4 }])
  })

  it('reverse：按段数镜像（节点数-1），排序并丢非法', () => {
    expect(remapRanges([{ from: 0, to: 1 }], 'reverse', { nodeCount: 5 })).toEqual([{ from: 2, to: 3 }])
    expect(remapRanges([{ from: 2, to: 3 }], 'reverse', { nodeCount: 5 })).toEqual([{ from: 0, to: 1 }])
  })
})

/* ============================================================
 * 拆分 / 删点 / 插点
 * ============================================================ */

describe('§10.0/§10.1 拆分（段级 Del）', () => {
  const A = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)], {
    styleRanges: [{ from: 0, to: 1, style: { fill: '#f00' } }],
    spans: [{ from: 2, to: 2, kind: 'bridge', level: 1 }],
  })

  it('开口路删中间段 → 两条：起点侧保留原 id、终点侧新 id', () => {
    const p = project([A])
    const out = splitRoad(p, 'road_1', 1) // 删 1→2 这段
    expect(out.roads.map((r) => r.id)).toEqual(['road_1', 'road_2'])
    expect(pointsOf(out, 'road_1')).toHaveLength(2 * 7)
    expect(pointsOf(out, 'road_2')).toHaveLength(2 * 7)
    // 跨切点的区间被丢弃（§10.6 公式）；右半的 span 偏移到 0
    expect(out.roads[0].styleRanges).toEqual([])
    expect(out.roads[1].styleRanges).toEqual([])
    expect(out.roads[1].spans).toEqual([{ from: 0, to: 0, kind: 'bridge', level: 1 }])
  })

  it('删首/末段 → 只剩一段（退化侧丢弃），id 保留在存活侧', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])])
    const out = splitRoad(p, 'road_1', 0) // 删首段 → 剩 2 个节点
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].id).toBe('road_1')
    expect(pointsOf(out, 'road_1')).toHaveLength(2 * 7)
  })

  it('闭环删一段 → 一条开口路，节点全部保留、顺序从缺口后开始', () => {
    const square = road('road_1', [n(0, 0), n(1, 0), n(1, 1), n(0, 1)], { closed: true })
    const out = splitRoad(project([square]), 'road_1', 2) // 删 2→3
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].closed).toBe(false)
    expect(out.roads[0].points).toHaveLength(4 * 7)
    expect(pointsOf(out, 'road_1').slice(0, 2)).toEqual([0, 1]) // 从原 node3 开始
  })

  it('闭环 <4 节点拒绝拆（删完不成路）', () => {
    const tri = road('road_1', [n(0, 0), n(1, 0), n(1, 1)], { closed: true })
    const p = project([tri])
    expect(splitRoad(p, 'road_1', 1)).toBe(p)
  })
})

describe('§6.7 删点（退化规则）', () => {
  it('删中间点：点 + 两侧段消失，spans 跟随；剩 2 点以下删整条', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0)], { spans: [{ from: 1, to: 1, kind: 'bridge', level: 1 }] })])
    const out = deleteNodeAt(p, 'road_1', 1)
    expect(out.roads[0].points).toHaveLength(2 * 7)
    expect(out.roads[0].spans).toEqual([])

    const gone = deleteNodeAt(out, 'road_1', 0)
    expect(gone.roads).toEqual([])
  })

  it('闭环删到 2 点 → closed = false（开口直线）', () => {
    const tri = road('road_1', [n(0, 0), n(1, 0), n(1, 1)], { closed: true })
    const out = deleteNodeAt(project([tri]), 'road_1', 1)
    expect(out.roads[0].closed).toBe(false)
    expect(out.roads[0].points).toHaveLength(2 * 7)
  })
})

describe('§6.7 插点（保形 + 下标跟随）', () => {
  it('插点后 junction 里的节点下标 ≥ 插入点的整体 +1', () => {
    const A = road('road_1', [n(0, 0), n(1, 0), n(2, 0)])
    const B = road('road_2', [n(2, 0), n(3, 0)])
    const junction = { id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 2 }, { road: 'road_2', node: 0 }], inserted: [] }
    const out = insertPointOnRoad(project([A, B], [junction]), 'road_1', 1, 0.5)
    expect(out.index).toBe(2)
    expect(out.project.junctions[0].members).toEqual([
      { road: 'road_1', node: 3 },
      { road: 'road_2', node: 0 },
    ])
  })

  it('闭环末段插点：追加为第 n 个，junction 的闭合段引用不动', () => {
    const square = road('road_1', [n(0, 0), n(1, 0), n(1, 1), n(0, 1)], { closed: true })
    const junction = { id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_2', node: 0 }], inserted: [] }
    const out = insertPointOnRoad(project([square, road('road_2', [n(0, 0), n(-1, 0)])], [junction]), 'road_1', 3, 0.5)
    expect(out.index).toBe(4)
    expect(out.project.junctions[0].members[0]).toEqual({ road: 'road_1', node: 0 })
  })
})

/* ============================================================
 * 点型 / 手柄
 * ============================================================ */

describe('§6.5 点型与手柄', () => {
  const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])])

  it('平滑点：切线 d=normalize(B-A)，入 = P-d·|PA|/3、出 = P+d·|PB|/3', () => {
    const out = setNodeType(p, 'road_1', 1, 'smooth')
    const pts = out.roads[0].points
    expect(pts[7 + 3]).toBeCloseTo(1 - 1 / 3, 9)
    expect(pts[7 + 5]).toBeCloseTo(1 + 1 / 3, 9)
    expect(pts[7 + 4]).toBe(0)
    expect(pts[7 + 6]).toBe(0)
  })

  it('角点：两侧手柄归零（= 点自身）', () => {
    const smooth = setNodeType(p, 'road_1', 1, 'smooth')
    const corner = setNodeType(smooth, 'road_1', 1, 'corner')
    const pts = corner.roads[0].points
    expect([pts[10], pts[11], pts[12], pts[13]]).toEqual([1, 0, 1, 0])
  })

  it('setNodeHandles 只写指定侧', () => {
    const out = setNodeHandles(p, 'road_1', 1, { ox: 1.5, oy: 0.25 })
    const pts = out.roads[0].points
    expect(pts[12]).toBe(1.5)
    expect(pts[13]).toBe(0.25)
    expect(pts[10]).toBe(1) // 入向不变
  })
})

/* ============================================================
 * 合并 / 反转 / 简化
 * ============================================================ */

describe('§10.2 合并（数字小的 id 胜；接点去重）', () => {
  function pair(overA = {}, overB = {}) {
    return project([
      road('road_2', [n(0, 0), n(1, 0), n(2, 0)], { name: '大 id', ...overA }),
      road('road_1', [n(2, 0), n(3, 0)], { name: '小 id', ...overB }),
    ])
  }

  it('A.end 接 B.start：合并成一条，id 取小、接点只留一个节点', () => {
    const out = mergeRoads(pair(), 'road_2', 'road_1')
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].id).toBe('road_1')
    expect(out.roads[0].name).toBe('小 id')
    expect(out.roads[0].points).toHaveLength(4 * 7) // 3 + 2 - 1
  })

  it('B 画反了（end 接 end）→ 自动反转后拼接', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0)]), road('road_2', [n(2, 0), n(1, 0)])])
    const out = mergeRoads(p, 'road_1', 'road_2')
    expect(out.roads[0].points.slice(0, 2)).toEqual([0, 0])
    expect(out.roads[0].points.slice(2 * 7, 2 * 7 + 2)).toEqual([2, 0])
  })

  it('接点不重合 → 拒绝（返回原对象）', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0)]), road('road_2', [n(5, 0), n(6, 0)])])
    expect(mergeRoads(p, 'road_1', 'road_2')).toBe(p)
  })

  it('合并后 spans 按 B 节点数偏移，且不重叠', () => {
    const p = project([
      road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)], { spans: [{ from: 2, to: 2, kind: 'bridge', level: 1 }] }),
      road('road_2', [n(3, 0), n(4, 0)], { spans: [{ from: 0, to: 0, kind: 'tunnel', level: -1 }] }),
    ])
    const out = mergeRoads(p, 'road_1', 'road_2')
    expect(out.roads[0].spans).toEqual([
      { from: 2, to: 2, kind: 'bridge', level: 1 },
      { from: 3, to: 3, kind: 'tunnel', level: -1 },
    ])
  })

  it('合并时 junction 的接点成员去重；只剩一个成员的记录解散', () => {
    const p = project(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)]), road('road_2', [n(2, 0), n(3, 0)])],
      [{ id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 2 }, { road: 'road_2', node: 0 }], inserted: [] }],
    )
    const out = mergeRoads(p, 'road_1', 'road_2')
    expect(out.junctions).toEqual([])
  })

  it('合并两条样式不同的路：B 的基础样式写成它那段的 styleRange（外观保留）', () => {
    const a = road('road_1', [n(0, 0), n(1, 0)])
    const b = road('road_2', [n(1, 0), n(2, 0)])
    b.style = { width: 3.25, step: 2.75, fill: '#F00', stroke: '#0F0' }
    const out = mergeRoads(project([a, b]), 'road_1', 'road_2')
    const merged = out.roads[0]
    expect(merged.style).toEqual(a.style)
    expect(merged.styleRanges).toEqual([{ from: 1, to: 1, style: b.style }])
  })
})

describe('§10.5 反转', () => {
  it('节点倒序 + 手柄互换 + spans/styleRanges 镜像', () => {
    const p = project([
      road('road_1', [n(0, 0), n(1, 0), n(2, 0)], {
        styleRanges: [{ from: 0, to: 0, style: { fill: '#f00' } }],
        spans: [{ from: 1, to: 1, kind: 'bridge', level: 1 }],
      }),
    ])
    const out = reverseRoad(p, 'road_1')
    const r = out.roads[0]
    expect(r.points.slice(0, 2)).toEqual([2, 0])
    expect(r.styleRanges).toEqual([{ from: 1, to: 1, style: { fill: '#f00' } }])
    expect(r.spans).toEqual([{ from: 0, to: 0, kind: 'bridge', level: 1 }])
  })

  it('别人指向它的 attach.side 翻转（支路落点不动）', () => {
    const p = project(
      [road('road_1', [n(0, 0), n(1, 0)]), road('road_2', [n(0, 0), n(0, -1)], { attach: { start: null, end: { road: 'road_1', side: 'L' } } })],
      [{ id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_2', node: 0 }], inserted: [] }],
    )
    const out = reverseRoad(p, 'road_1')
    expect(out.roads[1].attach.end).toEqual({ road: 'road_1', side: 'R' })
    expect(out.junctions[0].members).toEqual([
      { road: 'road_1', node: 1 },
      { road: 'road_2', node: 0 },
    ])
  })
})

describe('§10.0 拆分（Ctrl+Alt：选中的连续线段切成独立的路）', () => {
  it('直线 4 点（3 段）选 1 段 → 三段，起点侧保留原 id', () => {
    const line = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])
    const out = splitAtSegments(project([line]), 'road_1', [1])
    expect(out.roads).toHaveLength(3)
    expect(out.roads.map((item) => item.id)).toEqual(['road_1', 'road_2', 'road_3'])
    const xs = out.roads.map((item) => Array.from({ length: item.points.length / 7 }, (_, k) => item.points[k * 7]))
    expect(xs).toEqual([[0, 1], [1, 2], [2, 3]])
  })

  it('环线选 1 段 → 剩下的开环 + 那一段独立', () => {
    const ring = road('road_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], { closed: true })
    const out = splitAtSegments(project([ring]), 'road_1', [1])
    expect(out.roads).toHaveLength(2)
    const rest = out.roads.find((item) => item.id === 'road_1')
    expect(rest.closed).toBe(false)
    expect(rest.points.length / 7).toBe(4) // 剩下 3 段 = 4 个点（开口）
    const cut = out.roads.find((item) => item.id !== 'road_1')
    expect(cut.closed).toBe(false)
    expect(cut.points.length / 7).toBe(2)
  })

  it('环线选**回绕**的两段（[0,3]）也算连续', () => {
    const ring = road('road_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], { closed: true })
    const out = splitAtSegments(project([ring]), 'road_1', [0, 3])
    expect(out.roads).toHaveLength(2)
    const nodes = out.roads.map((item) => item.points.length / 7).sort()
    expect(nodes).toEqual([3, 3])
    expect(out.roads.every((item) => item.closed === false)).toBe(true)
  })

  it('不连续（[0,2]）→ 原 project（不落历史步）', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])])
    expect(splitAtSegments(p, 'road_1', [0, 2])).toBe(p)
  })

  it('styleRanges 跟着片段走', () => {
    const line = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)], {
      styleRanges: [{ from: 2, to: 2, style: { fill: '#f00' } }],
    })
    const out = splitAtSegments(project([line]), 'road_1', [1])
    const right = out.roads.find((item) => item.points[0] === 2)
    expect(right.styleRanges).toEqual([{ from: 0, to: 0, style: { fill: '#f00' } }])
  })
})

describe('§10.1 简化（D27：删光标指着的那个点，一次一个）', () => {
  it('开环：只删点名的那一个点，其余点原样（不是"只留首尾"）', () => {
    const line = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0), n(4, 0)])
    const out = simplifyRoad(project([line]), 'road_1', 2)
    const pts = out.roads[0].points
    expect(pts.length / 7).toBe(4)
    expect(Array.from({ length: 4 }, (_, k) => pts[k * 7])).toEqual([0, 1, 3, 4])
  })

  it('闭环：删中间一个点 → 少一个点、仍闭环；不是批删到 3 点', () => {
    const k = 0.552285
    const circle = [
      [1, 0, 0, 1, -k, 1, k],
      [0, 1, 0, -k, 1, k, 1],
      [-1, 0, 0, -1, k, -1, -k],
      [0, -1, 0, k, -1, -k, -1],
    ]
    const out = simplifyRoad(project([road('road_1', circle, { closed: true })]), 'road_1', 1)
    expect(out.roads[0].closed).toBe(true)
    expect(out.roads[0].points.length / 7).toBe(3)
    // 留下原 #0 / #2 / #3（删的是 #1）
    expect(out.roads[0].points.slice(0, 2)).toEqual([1, 0])
    expect(out.roads[0].points.slice(14, 16)).toEqual([0, -1])
  })

  it('3 点闭环删一个 → 2 点、closed = false（降级为直线路；不设点数下限）', () => {
    const tri = [n(0, 0), n(1, 0), n(0, 1)]
    const out = simplifyRoad(project([road('road_1', tri, { closed: true })]), 'road_1', 1)
    expect(out.roads[0].closed).toBe(false)
    expect(out.roads[0].points.length / 7).toBe(2)
    expect(out.roads[0].points.slice(0, 2)).toEqual([0, 0])
    expect(out.roads[0].points.slice(7, 9)).toEqual([0, 1])
  })

  it('2 点路再删 → 不足 2 点，整条路删除（用户口径：特性，不禁止）', () => {
    const out = simplifyRoad(project([road('road_1', [n(0, 0), n(1, 0)])]), 'road_1', 0)
    expect(out.roads).toEqual([])
  })

  it('连续四次：5 点闭环 → 4 → 3 → 2（降级直线）→ 整条删除', () => {
    let p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0), n(4, 0)], { closed: true })])
    p = simplifyRoad(p, 'road_1', 1)
    expect(p.roads[0].points.length / 7).toBe(4)
    p = simplifyRoad(p, 'road_1', 1)
    expect(p.roads[0].points.length / 7).toBe(3)
    p = simplifyRoad(p, 'road_1', 1)
    expect(p.roads[0].points.length / 7).toBe(2)
    expect(p.roads[0].closed).toBe(false)
    p = simplifyRoad(p, 'road_1', 0)
    expect(p.roads).toEqual([])
  })

  it('前后 level 不同 → 拒绝（返回原 project）；同 level 的点照删，spans 跟着重映射', () => {
    const line = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0), n(4, 0)], {
      spans: [
        { from: 0, to: 0, kind: 'ground', level: 0 },
        { from: 1, to: 3, kind: 'bridge', level: 1 },
      ],
    })
    const p0 = project([line])
    expect(simplifyBlockedReason(p0, 'road_1', 1)).toBe('level')
    expect(simplifyRoad(p0, 'road_1', 1)).toBe(p0)

    const out = simplifyRoad(p0, 'road_1', 2) // 左右都是桥段
    expect(out.roads[0].points.length / 7).toBe(4)
    expect(out.roads[0].spans).toEqual([
      { from: 0, to: 0, kind: 'ground', level: 0 },
      { from: 1, to: 2, kind: 'bridge', level: 1 },
    ])
  })

  it('曲线：删中间点后邻居把手仍在（曲线仍是曲线，不是拍平）', () => {
    const seg = { p0: { x: 0, y: 0 }, p1: { x: 0.7, y: 1 }, p2: { x: 1.3, y: 1 }, p3: { x: 2, y: 0 }, from: 0, to: 0, straight: false }
    const split = splitAt(seg, 0.5)
    const shaped = [
      [seg.p0.x, seg.p0.y, 0, seg.p0.x, seg.p0.y, split.left.p1.x, split.left.p1.y],
      [split.point.x, split.point.y, 0, split.left.p2.x, split.left.p2.y, split.right.p1.x, split.right.p1.y],
      [seg.p3.x, seg.p3.y, 0, split.right.p2.x, split.right.p2.y, seg.p3.x, seg.p3.y],
    ]
    const points = simplifyRoad(project([road('road_2', shaped)]), 'road_2', 1).roads[0].points
    expect(points.length / 7).toBe(2)
    expect(Math.abs(points[5] - points[0]) + Math.abs(points[6] - points[1])).toBeGreaterThan(1e-6)
    expect(Math.abs(points[7 + 3] - points[7]) + Math.abs(points[7 + 4] - points[7 + 1])).toBeGreaterThan(1e-6)
  })

  it('junction / pin / styleRanges 下标跟着重映射；指向被删点的引用丢弃', () => {
    const line = road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0), n(4, 0)], {
      styleRanges: [{ from: 3, to: 4, style: { fill: '#f00' } }],
    })
    const spur = road('road_2', [n(0, 1), n(0, 2)])
    const spur2 = road('road_3', [n(4, 1), n(4, 2)])
    const spur3 = road('road_4', [n(2, 1), n(2, 2)])
    const p = {
      ...project([line, spur, spur2, spur3], [
        { id: 'junct_start', level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_2', node: 0 }], inserted: [] },
        { id: 'junct_end', level: 0, members: [{ road: 'road_1', node: 4 }, { road: 'road_3', node: 0 }], inserted: [] },
        { id: 'junct_mid', level: 0, members: [{ road: 'road_1', node: 2 }, { road: 'road_4', node: 0 }], inserted: [] },
      ]),
      pins: [{ road: 'road_1', node: 4, t: 0.5 }],
      version: 7,
    }
    const out = simplifyRoad(p, 'road_1', 2) // 删 #2（junct_mid 指向它）
    expect(out.roads[0].points.length / 7).toBe(4)
    expect(out.junctions.map((j) => j.id)).toEqual(['junct_start', 'junct_end'])
    expect(out.junctions[1].members[0]).toEqual({ road: 'road_1', node: 3 })
    expect(out.pins).toEqual([{ road: 'road_1', node: 3, t: 0.5 }])
    expect(out.roads[0].styleRanges).toEqual([{ from: 2, to: 3, style: { fill: '#f00' } }])
  })

  it('非法下标 / 不存在的路 → 原 project（无历史步）', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])])
    expect(simplifyRoad(p, 'road_1', 3)).toBe(p)
    expect(simplifyRoad(p, 'road_1', -1)).toBe(p)
    expect(simplifyRoad(p, 'road_9', 0)).toBe(p)
  })
})

/* ============================================================
 * 草稿提交（钢笔）
 * ============================================================ */

describe('§10.3 / §10.8–§10.10 草稿提交', () => {
  const payload = {
    points: [n(0, 0), n(1, 0)].flat(),
    closed: false,
    style: { width: 20, step: 3, fill: '#F2F2F2', stroke: '#000' },
    category: 'secondary',
  }

  it('新建：id = 现有最大编号 +1；junction 为空', () => {
    const p = project([road('road_3', [n(0, 1), n(1, 1)])])
    expect(deriveNextId(p)).toBe('road_4')
    const out = commitDraft(p, payload)
    expect(out.roads).toHaveLength(2)
    expect(out.roads[1].id).toBe('road_4')
    expect(out.junctions).toEqual([])
  })

  it('起点吸附到已有节点 → 建一条 junction（成员 = 目标节点 + 新路端点）', () => {
    const target = road('road_1', [n(0, 0), n(1, 0)])
    const out = commitDraft(project([target]), {
      ...payload,
      points: [n(0, 1), n(0, 0)].flat(), // 终点吸附到 (0,0)
      snaps: [null, { type: 'node', road: 'road_1', node: 0 }],
    })
    expect(out.junctions).toHaveLength(1)
    const junction = out.junctions[0]
    expect(junction.members).toEqual([
      { road: 'road_1', node: 0 },
      { road: out.roads[1].id, node: 1 },
    ])
  })

  it('吸附到线段 → 目标路先插点（保形），junction 指向插入的下标', () => {
    const target = road('road_1', [n(0, 0), n(2, 0)])
    const out = commitDraft(project([target]), {
      ...payload,
      points: [n(1, 1), n(1, 0)].flat(),
      snaps: [null, { type: 'segment', road: 'road_1', segment: 0, t: 0.5 }],
    })
    expect(out.roads[0].points).toHaveLength(3 * 7) // 插了一个点
    expect(out.junctions[0].members[0]).toEqual({ road: 'road_1', node: 1 })
    expect(out.junctions[0].inserted).toEqual([{ road: 'road_1', node: 1, t: 0.5 }])
  })

  it('Enter 合并到目标端点 → 一条路、id 取数字小', () => {
    const target = road('road_1', [n(0, 0), n(1, 0)])
    const out = commitDraft(project([target]), {
      ...payload,
      points: [n(2, 0), n(1, 0)].flat(),
      targetRoad: 'road_1',
      snaps: [null, { type: 'node', road: 'road_1', node: 1 }],
    })
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].id).toBe('road_1')
    expect(out.roads[0].points).toHaveLength(3 * 7)
  })

  it('续绘：roadId 存在 → 覆盖原路（id 不变）', () => {
    const base = road('road_1', [n(0, 0), n(1, 0)], { name: '原名' })
    const out = commitDraft(project([base]), { ...payload, roadId: 'road_1', points: [n(0, 0), n(1, 0), n(2, 0)].flat() })
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].id).toBe('road_1')
    expect(out.roads[0].points).toHaveLength(3 * 7)
  })
})

describe('junction 记录（D14 / D20）', () => {
  it('同一成员再连第三条 → 并入原记录，不新建', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0)]), road('road_2', [n(0, 0), n(0, 1)]), road('road_3', [n(0, 0), n(-1, 0)])])
    let out = addJunction(p, { level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_2', node: 0 }] })
    out = addJunction(out, { level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_3', node: 0 }] })
    expect(out.junctions).toHaveLength(1)
    expect(out.junctions[0].members).toHaveLength(3)
  })
})
