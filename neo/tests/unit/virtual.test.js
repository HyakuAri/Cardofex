import { describe, expect, it, vi } from 'vitest'
import { pointAt, segmentAt } from '../../src/l0-geom/bezier.js'
import { migrate } from '../../src/l0-model/schema.js'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { hitTest } from '../../src/l4-hit/index.js'
import { virtualEntry, featureEntry, nodeEntry } from '../../src/l4-hit/selection.js'
import { clusterOfEntry, virtualEntriesOf, virtualNodes } from '../../src/l4-hit/virtual.js'
import { dematerializeAllOnRoad, dematerializeNode, materializeCluster } from '../../src/l5-commands/virtual.js'
import { materializeAllCommand, materializeCommand, dematerializeAllCommand, dematerializeCommand } from '../../src/l5-commands/virtual.js'
import { deleteFeaturesCommand, moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand } from '../../src/l5-commands/common.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyRoadCommand } from '../../src/l5-commands/road.js'
import { deleteNodeCommand, insertPointCommand, insertPointOnRoad, setNodeHandlesCommand, setNodeTypeCommand } from '../../src/l5-commands/road-nodes.js'
import { dropJunctionMemberCommand } from '../../src/l5-commands/junction.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { sampleRoad } from './helpers/sample.js'

/**
 * E-4.1 · 虚拟节点（D1–D5 / §6.8）与实体化（P1–P4 / D22）
 *
 * 虚拟节点 = 同 level 道路几何的交点，**派生、不落盘**；`X` 才物化成真实节点 + provenance。
 * scale = 200 px/km。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 700 })

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

function road(id, list, over = {}) {
  return {
    id,
    points: list.flat(),
    closed: over.closed === true,
    z: 0,
    category: 'primary',
    style: { width: 20, step: 3, fill: '#F2F2F2', stroke: '#000000' },
    lanes: { count: 1, divided: false, separator: 0 },
    attach: { start: null, end: null },
    styleRanges: [],
    spans: [],
    level: over.level ?? 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: '',
    nameCustom: false,
  }
}

function makeProject(roads, junctions = [], pins = []) {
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
    pins,
    meta: { name: 'e4-1-virtual', created: 0, modified: 0 },
  }
}

function crossRoads() {
  return [
    road('road_1', [n(-2, 0), n(2, 0)]),
    road('road_2', [n(0, -2), n(0, 2)]),
    road('road_3', [n(-2, -2), n(2, 2)]),
    road('road_4', [n(-2, 2), n(2, -2)]),
  ]
}

function setup(roads, selection = null, over = {}) {
  const store = createStore({ project: makeProject(roads, over.junctions, over.pins), storage: null })
  const view = { ...VIEW }
  const tool = createSelectTool({
    ctx: store,
    commands: {
      moveFeatures: moveFeaturesCommand,
      moveNodes: moveNodesCommand,
      moveSegments: moveSegmentsCommand,
      deleteFeatures: deleteFeaturesCommand,
      deleteEntries: deleteEntriesCommand,
      mergeRoads: mergeRoadsCommand,
      reverseRoad: reverseRoadCommand,
      simplifyRoad: simplifyRoadCommand,
      insertPoint: insertPointCommand,
      deleteNode: deleteNodeCommand,
      setHandles: setNodeHandlesCommand,
      setNodeType: setNodeTypeCommand,
      detachJunction: dropJunctionMemberCommand,
      materialize: materializeCommand,
      materializeAll: materializeAllCommand,
      dematerialize: dematerializeCommand,
      dematerializeAll: dematerializeAllCommand,
    },
    getView: () => view,
    getScene: () => ({ items: store.getState().project.roads.map((r) => ({ key: `surface:${r.id}:0` })) }),
  })
  tool.activate()
  if (selection) store.setSelection(selection)
  return { store, view, tool }
}

const roadOf = (store, id) => store.getState().project.roads.find((item) => item.id === id)
const virtualSel = (id, t = 0.5) => ({ level: 'sub', entries: [virtualEntry('road', id, t)], active: virtualEntry('road', id, t) })

/* ============================================================
 * D1 / D5：派生规则
 * ============================================================ */

describe('D1 / D5 虚拟节点派生（同 level 交点聚类，不落盘）', () => {
  it('十字 2 条路 → 1 个虚拟节点、2 个成员；不写 junction / pins', () => {
    const project = makeProject([road('road_1', [n(-2, 0), n(2, 0)]), road('road_2', [n(0, -2), n(0, 2)])])
    const clusters = virtualNodes(project, {})
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members.map((m) => m.road).sort()).toEqual(['road_1', 'road_2'])
    expect(clusters[0].x).toBeCloseTo(0, 9)
    expect(project.junctions).toEqual([])
    expect(project.pins).toEqual([])
    expect(nodeCount(project.roads[0].points)).toBe(2)
  })

  it('五向 5 条路 → 1 个聚类、5 个成员', () => {
    const roads = [
      road('road_1', [n(-2, 0), n(2, 0)]),
      road('road_2', [n(0, -2), n(0, 2)]),
      road('road_3', [n(-2, -2), n(2, 2)]),
      road('road_4', [n(-2, 2), n(2, -2)]),
      road('road_5', [n(-2, -1), n(2, 1)]),
    ]
    const clusters = virtualNodes(makeProject(roads), {})
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members).toHaveLength(5)
  })

  it('跨层不生成；同层任意 level 都生成（-1 / 0 / 1）', () => {
    const bridge = [road('road_1', [n(-2, 0), n(2, 0)], { level: 1 }), road('road_2', [n(0, -2), n(0, 2)], { level: 0 })]
    expect(virtualNodes(makeProject(bridge), {})).toEqual([])

    for (const level of [-1, 0, 1]) {
      const same = [road('road_1', [n(-2, 0), n(2, 0)], { level }), road('road_2', [n(0, -2), n(0, 2)], { level })]
      const clusters = virtualNodes(makeProject(same), {})
      expect(clusters).toHaveLength(1)
      expect(clusters[0].level).toBe(level)
    }
  })

  it('不同层的两组十字在同一坐标，仍各自派生交点', () => {
    const [a, b, c, d] = crossRoads()
    const clusters = virtualNodes(makeProject([a, b, { ...c, level: 1 }, { ...d, level: 1 }]))
    expect(clusters.map(({ level, members }) => [level, members.map(m => m.road)])).toEqual([
      [0, [a.id, b.id]], [1, [c.id, d.id]],
    ])
  })

  it('1e-6 内的交点聚成一个虚拟节点', () => {
    const roads = [
      road('road_1', [n(-2, 0), n(2, 0)]),
      road('road_2', [n(0, -2), n(0, 2)]),
      road('road_3', [n(1e-7, -2), n(1e-7, 2)]),
    ]
    const clusters = virtualNodes(makeProject(roads), {})
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members).toHaveLength(3)
  })

  it('同点已有真实节点 → 那条路进 existing，不重复派生（D1 边界）', () => {
    const roads = [road('road_1', [n(-2, 0), n(2, 0)]), road('road_2', [n(0, -2), n(0, 0), n(0, 2)])]
    const clusters = virtualNodes(makeProject(roads), {})
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members.map((m) => m.road)).toEqual(['road_1'])
    expect(clusters[0].existing).toEqual([{ road: 'road_2', node: 1 }])
  })
})

/* ============================================================
 * D2：命中与条目
 * ============================================================ */

describe('D2 虚拟节点可命中 / 每条路一个 virtual 条目', () => {
  it('子级命中在交点返回 virtual，要素级不返回', () => {
    const project = makeProject(crossRoads())
    const sub = hitTest(project, VIEW, { x: 0, y: 0 }, { level: 'sub' })
    expect(sub.hit.type).toBe('virtual')
    expect(sub.hit.entry.type).toBe('virtual')
    expect(sub.hit.entry.kind).toBe('road')
    expect(sub.hit.entry.t).toBeCloseTo(0.5, 6)

    const feature = hitTest(project, VIEW, { x: 0, y: 0 }, { level: 'feature' })
    expect(feature.hit.type).not.toBe('virtual')
  })

  it('virtualEntriesOf → 每条路一个条目；clusterOfEntry 能反查', () => {
    const project = makeProject(crossRoads())
    const [cluster] = virtualNodes(project, {})
    const entries = virtualEntriesOf(cluster)
    expect(entries).toHaveLength(4)
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(4)

    const back = clusterOfEntry(project, virtualEntry('road', 'road_1', entries.find((e) => e.id === 'road_1').t))
    expect(back.members).toHaveLength(4)
  })

  it('同一路的不同段有相同局部 t，X 查找按段号区分', () => {
    const main = road('road_1', [n(0, 0), n(4, 0), n(8, 0)])
    const roads = [main, road('road_2', [n(2, -1), n(2, 1)]), road('road_3', [n(6, -1), n(6, 1)])]
    const project = makeProject(roads)
    const cluster = virtualNodes(project).find(item => item.x === 6)
    const entry = virtualEntriesOf(cluster).find(item => item.id === main.id)
    expect(clusterOfEntry(project, entry).x).toBe(6)
  })

  it('悬停交点 → 显示菱形标记（优先于吸附标记）', () => {
    const { store, tool } = setup(crossRoads())
    tool.pointerMove({ x: 0, y: 0, modifiers: {} })
    const keys = tool.overlay().map((item) => item.key)
    expect(keys).toContain('deco:virtual')
    expect(keys).not.toContain('deco:snap')
    // 关掉吸附不影响虚拟节点标记
    store.setSnap(false)
    tool.pointerMove({ x: 0, y: 0, modifiers: {} })
    expect(tool.overlay().some((item) => item.key === 'deco:virtual')).toBe(true)
  })
})

/* ============================================================
 * D3 / D4：拖动虚拟节点
 * ============================================================ */

describe('D3/D4 拖虚拟节点：默认物化全组；Alt 只物化选中路', () => {
  it('十字默认拖动 → 4 条路各 +1 节点、junction 1 条 4 成员、1 步历史', () => {
    const { store, tool } = setup(crossRoads(), virtualSel('road_1'))
    tool.pointerDown({ x: 0, y: 0, modifiers: {} })
    tool.pointerMove({ x: 20, y: 0, modifiers: {} })
    tool.pointerUp({ x: 20, y: 0, modifiers: {} })

    const project = store.getState().project
    for (const id of ['road_1', 'road_2', 'road_3', 'road_4']) expect(nodeCount(roadOf(store, id).points)).toBe(3)
    expect(project.junctions).toHaveLength(1)
    expect(project.junctions[0].members).toHaveLength(4)
    expect(project.junctions[0].inserted).toHaveLength(4)
    // 四个共享节点同坐标（物化后仍是一个路口）
    const xs = project.junctions[0].members.map((member) => roadOf(store, member.road).points[member.node * 7])
    expect(new Set(xs.map((x) => x.toFixed(6))).size).toBe(1)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('Alt 拖动 → 只物化/移动这条路，不写 junction（其它路一个字节不动）', () => {
    const before = crossRoads()
    const { store, tool } = setup(before, virtualSel('road_1'))
    tool.pointerDown({ x: 0, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: 20, y: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: 20, y: 0, modifiers: { alt: true } })

    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(3)
    expect(nodeCount(roadOf(store, 'road_2').points)).toBe(2)
    expect(store.getState().project.junctions).toEqual([])
    expect(store.getState().project.pins).toHaveLength(1)
    // 竖路仍是虚拟节点；横路离开原交点后，原位置按剩余路重新派生（"离开就消失 / 还在就派生"）
    expect(virtualNodes(store.getState().project, { roadId: 'road_2' }).length).toBeGreaterThan(0)
    const again = virtualNodes(store.getState().project, { roadId: 'road_1' })
    expect(again).toHaveLength(1)
    expect(again[0].x).toBeCloseTo(0, 6)
  })
})

/* ============================================================
 * P1 / P2：X 实体化
 * ============================================================ */

describe('P1/P2 `X` 实体化（单条 / Shift 整条路）', () => {
  it('十字只 X 一条路 → 该路 +1 节点、其它路不变、pins 1 条、junctions 空', () => {
    const { store, tool } = setup(crossRoads(), virtualSel('road_1'))
    tool.keyDown({ key: 'x', modifiers: {} })
    const project = store.getState().project
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(3)
    expect(nodeCount(roadOf(store, 'road_2').points)).toBe(2)
    expect(project.pins).toEqual([{ road: 'road_1', node: 1, t: 0.5 }])
    expect(project.junctions).toEqual([])
    expect(store.storeStats().history.steps).toBe(1)
    expect(store.getState().selection.entries[0].type).toBe('node')
  })

  it('同点第二条路 X → 两条真实节点合并成 junction，pin 升级（移除）', () => {
    const { store, tool } = setup(crossRoads(), virtualSel('road_1'))
    tool.keyDown({ key: 'x', modifiers: {} })
    store.setSelection(virtualSel('road_2'))
    tool.keyDown({ key: 'x', modifiers: {} })
    const project = store.getState().project
    expect(project.junctions).toHaveLength(1)
    expect(project.junctions[0].members).toHaveLength(2)
    expect(project.pins).toEqual([])
  })

  it('Shift+X（恰好一条路）→ 这条路上所有虚拟节点都实体化', () => {
    const roads = [
      road('road_1', [n(-2, 0), n(2, 0)]),
      road('road_2', [n(0, -1), n(0, 1)]),
      road('road_3', [n(1, -1), n(1, 1)]),
    ]
    const { store, tool } = setup(roads, { level: 'feature', entries: [featureEntry('road', 'road_1')], active: featureEntry('road', 'road_1') })
    tool.keyDown({ key: 'x', modifiers: { shift: true } })
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(4)
    expect(store.getState().project.pins).toHaveLength(2)
    expect(store.getState().project.junctions).toEqual([])
  })

  it('同一条路多选两个虚拟点，X 不因先插入的节点改变后一个的地址而漏点', () => {
    const main = road('road_1', [n(0, 0), n(10, 0)])
    const roads = [main, road('road_2', [n(2, -2), n(2, 2)]), road('road_3', [n(7, -2), n(7, 2)])]
    const entries = virtualNodes(makeProject(roads)).map(cluster => virtualEntriesOf(cluster).find(e => e.id === main.id))
    const { store, tool } = setup(roads, { level: 'sub', entries, active: entries[0] })
    tool.keyDown({ key: 'X', modifiers: { shift: true } })
    const project = store.getState().project
    expect(project.pins.map(pin => project.roads[0].points[pin.node * 7])).toEqual([2, 7])
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('多选两条路的 virtual + Shift+X → 选多少做多少（不扩到整条路）', () => {
    const { store, tool } = setup(crossRoads(), {
      level: 'sub',
      entries: [virtualEntry('road', 'road_1', 0.5), virtualEntry('road', 'road_2', 0.5)],
      active: virtualEntry('road', 'road_1', 0.5),
    })
    tool.keyDown({ key: 'x', modifiers: { shift: true } })
    const project = store.getState().project
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(3)
    expect(nodeCount(roadOf(store, 'road_2').points)).toBe(3)
    expect(nodeCount(roadOf(store, 'road_3').points)).toBe(2)
    expect(project.junctions).toHaveLength(1)
    expect(project.junctions[0].members).toHaveLength(2)
  })
})

/* ============================================================
 * P3 / P4：Z 解除
 * ============================================================ */

describe('P3 `Z` 精确还原 / 拒绝已编辑', () => {
  const curved = () => [
    road('road_1', [
      n(-2, 0),
      [-1, 0.6, 0, -1.4, 0.9, -0.6, 0.3],
      n(2, 0),
    ]),
    road('road_2', [n(0, -2), n(2, 2)]),
  ]

  it('X 后立即 Z → 删节点、还原原段（采样差 ≤1e-6）、pin 移除', () => {
    const source = curved()
    const { store, tool } = setup(source, null)
    const original = roadOf(store, 'road_1')
    const before = sampleRoad(original.points, 64)
    const clusters = virtualNodes(store.getState().project, { roadId: 'road_1' })
    expect(clusters.length).toBeGreaterThan(0)
    const entry = virtualEntriesOf(clusters[0]).find((item) => item.id === 'road_1')
    store.setSelection({ level: 'sub', entries: [entry], active: entry })
    tool.keyDown({ key: 'x', modifiers: {} })
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(4)

    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', clusters[0].members.find((m) => m.road === 'road_1').seg + 1)], active: null })
    // 节点下标 = 段 + 1；用 pin 的 node 更稳
    const pin = store.getState().project.pins[0]
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', pin.node)], active: null })
    tool.keyDown({ key: 'z', modifiers: {} })

    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(3)
    expect(store.getState().project.pins).toEqual([])
    const after = sampleRoad(roadOf(store, 'road_1').points, 64)
    let worst = 0
    for (let i = 0; i < before.length; i++) {
      worst = Math.max(worst, Math.hypot(after[i].x - before[i].x, after[i].y - before[i].y))
    }
    expect(worst).toBeLessThanOrEqual(1e-6)
  })

  it('X 后拖过节点再 Z → 拒绝（project 不变、无历史步）', () => {
    const { store, tool } = setup(crossRoads(), virtualSel('road_1'))
    tool.keyDown({ key: 'x', modifiers: {} })
    const pin = store.getState().project.pins[0]
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', pin.node)], active: null })
    // 拖节点
    tool.pointerDown({ x: 0, y: 0, modifiers: {} })
    tool.pointerMove({ x: 20, y: 10, modifiers: {} })
    tool.pointerUp({ x: 20, y: 10, modifiers: {} })
    const beforeZ = store.getState().project
    const steps = store.storeStats().history.steps
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', pin.node)], active: null })
    tool.keyDown({ key: 'z', modifiers: {} })
    expect(store.getState().project).toBe(beforeZ)
    expect(store.storeStats().history.steps).toBe(steps)
    expect(tool.status().hint).toContain('已编辑')
  })

  it('P4：>2 路 junction 直接拒绝；2 路 junction 允许解除并降级为 pin', () => {
    // 3 路共享节点 + 3 成员 junction（拒绝发生在几何校验之前）
    const members = [
      { road: 'road_1', node: 0 },
      { road: 'road_2', node: 0 },
      { road: 'road_3', node: 0 },
    ]
    const roads = [road('road_1', [n(0, 0), n(2, 0)]), road('road_2', [n(0, 0), n(0, 2)]), road('road_3', [n(0, 0), n(-2, 0)])]
    const project = makeProject(roads, [{ id: 'junction_1', level: 0, members, inserted: [{ road: 'road_1', node: 0, t: 0.5 }] }])
    const rejected = dematerializeNode(project, 'road_1', 0)
    expect(rejected.ok).toBe(false)
    expect(rejected.reason).toBe('junction-too-big')
    expect(rejected.project).toBe(project)

    // 2 路 junction：先 X 一条、再 X 另一条 → junction 2 成员（第二条 X 把第一条的 pin 升级并入）
    const { store, tool } = setup(crossRoads(), virtualSel('road_1'))
    tool.keyDown({ key: 'x', modifiers: {} })
    store.setSelection(virtualSel('road_2'))
    tool.keyDown({ key: 'x', modifiers: {} })
    expect(store.getState().project.junctions).toHaveLength(1)
    const junction = store.getState().project.junctions[0]
    expect(junction.members).toHaveLength(2)
    expect(junction.inserted).toHaveLength(2)

    const roadOneMember = junction.members.find((member) => member.road === 'road_1')
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', roadOneMember.node)], active: null })
    tool.keyDown({ key: 'z', modifiers: {} })

    const after = store.getState().project
    expect(after.junctions).toEqual([])
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(2)
    expect(nodeCount(roadOf(store, 'road_2').points)).toBe(3) // 另一条保留真实节点
    expect(after.pins).toEqual([{ road: 'road_2', node: 1, t: 0.5 }]) // 降级为 pin
  })
})

describe('P2–P5 批量交点回归', () => {
  it('闭合路按原段与参数插入，含两个闭合段交点；Z、撤销、重做同步 pin 与区间', () => {
    const ring = {
      ...road('road_1', [n(0, 0), n(8, 0), n(8, 8), n(0, 8)], { closed: true }),
      styleRanges: [{ from: 3, to: 3, style: { width: 4 } }],
    }
    const roads = [
      ring,
      road('road_2', [n(2, -1), n(2, 9)]),
      road('road_3', [n(5, -1), n(5, 9)]),
      road('road_4', [n(-2, 3), n(2, 3)]),
      road('road_5', [n(-2, 6), n(2, 6)]),
    ]
    const feature = featureEntry('road', ring.id)
    const { store, tool } = setup(roads, { level: 'feature', entries: [feature], active: feature })
    tool.keyDown({ key: 'X', modifiers: { shift: true } })
    const inserted = store.getState().project
    expect(inserted.roads[0].points.filter((_, i) => i % 7 < 2)).toEqual([
      0, 0, 2, 0, 5, 0, 8, 0, 8, 8, 5, 8, 2, 8, 0, 8, 0, 6, 0, 3,
    ])
    expect(inserted.pins.map((pin) => pin.node)).toEqual([1, 2, 5, 6, 8, 9])
    expect(inserted.roads[0].styleRanges[0]).toMatchObject({ from: 7, to: 9 })
    expect(inserted.junctions).toEqual([])
    tool.keyDown({ key: 'Z', modifiers: { shift: true } })
    expect(store.getState().project.roads[0]).toEqual(ring)
    expect(store.getState().project.pins).toEqual([])
    expect(store.storeStats().history.steps).toBe(2)
    expect(store.undo()).toBeTruthy()
    expect(store.getState().project).toEqual(inserted)
    expect(store.redo()).toBeTruthy()
    expect(store.getState().project.roads[0]).toEqual(ring)
  })

  it('移除低下标插入点后，尚存 pin 和 junction 的节点下标一起前移', () => {
    const main = road('road_1', [n(0, 0), n(2, 0), n(4, 0), n(6, 0), n(8, 0), n(10, 0), n(12, 0)])
    const spur = road('road_2', [n(10, 0), n(10, 1)])
    const junction = { id: 'junction_1', level: 0,
      members: [{ road: main.id, node: 5 }, { road: spur.id, node: 0 }],
      inserted: [{ road: main.id, node: 5, t: 0.5 }] }
    const pins = [{ road: main.id, node: 1, t: 0.5 }, { road: main.id, node: 3, t: 0.5 }]
    const first = dematerializeNode(makeProject([main, spur], [junction], pins), main.id, 1)
    expect(first.ok).toBe(true)
    expect(first.project.pins).toEqual([{ ...pins[1], node: 2 }])
    expect(first.project.junctions[0].members[0].node).toBe(4)
    expect(first.project.junctions[0].inserted[0].node).toBe(4)
    const finish = dematerializeAllOnRoad(first.project, main.id)
    expect(finish.count).toBe(2)
    expect(finish.project.roads[0].points).toEqual([n(0, 0), n(4, 0), n(8, 0), n(12, 0)].flat())
    expect(finish.project.pins).toEqual([])
    expect(finish.project.junctions).toEqual([])
  })

  it('逐个 X 从右向左创建相邻点，Shift+Z 可按可还原顺序解除', () => {
    const main = road('road_1', [n(0, 0), n(10, 0)])
    let project = makeProject([main])
    for (const [x, t] of [[7, 0.7], [2, 2 / 7]]) {
      project = materializeCluster(project, {
        x, y: 0, level: 0, members: [{ road: main.id, seg: 0, t }],
      })
    }
    const result = dematerializeAllOnRoad(project, main.id)
    expect(result.count).toBe(2)
    expect(result.project.roads[0]).toEqual(main)
    expect(result.project.pins).toEqual([])
  })

  it('曲线与直线在折线采样点之间相交，标记在原曲线上且 X 后能 Z', () => {
    const main = road('road_1', [[0, 0, 0, 0, 0, 3, 6], [8, 0, 0, 5, 6, 8, 0]])
    const crossing = road('road_2', [n(4.2, -5), n(4.2, 7)])
    const project = makeProject([main, crossing])
    const [hit] = virtualNodes(project)
    for (const member of hit.members) {
      const r = project.roads.find(item => item.id === member.road)
      const exact = pointAt(segmentAt(r.points, member.seg), member.t)
      expect(Math.hypot(hit.x - exact.x, hit.y - exact.y)).toBeLessThanOrEqual(1e-8)
    }
    const afterX = materializeCluster(project, hit, { roads: [main.id] })
    const restored = dematerializeNode(afterX, main.id, 1)
    expect(restored.ok).toBe(true)
    expect(restored.project.roads[0].points[5]).toBeCloseTo(3, 12)
    expect(restored.project.roads[0].points[6]).toBeCloseTo(6, 12)
  })

  it.each([0.01, 0.96])('近端曲线 t=%s：还原新插点和旧量化存档，拒绝已改把手', (t) => {
    const main = road('road_1', [[0, 0, 0, 0, 0, 1.234567, 1.456789], [4, 0.3, 0, 2.456789, 1.123456, 4, 0.3]])
    const segment = segmentAt(main.points, 0)
    const point = pointAt(segment, t)
    const project = makeProject([main])
    const current = materializeCluster(project, { ...point, level: 0, members: [{ road: main.id, seg: 0, t }] })
    const legacy = insertPointOnRoad(project, main.id, 0, t).project
    legacy.pins = [{ road: main.id, node: 1, t }]
    for (const stored of [current, migrate(JSON.parse(JSON.stringify(current))), legacy]) {
      const result = dematerializeNode(stored, main.id, 1)
      expect(result.ok).toBe(true)
      const restored = segmentAt(result.project.roads[0].points, 0)
      for (let i = 0; i <= 32; i++) {
        const a = pointAt(segment, i / 32)
        const b = pointAt(restored, i / 32)
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThanOrEqual(1e-6)
      }
      const changed = { ...stored, roads: [{ ...stored.roads[0], points: stored.roads[0].points.slice() }] }
      changed.roads[0].points[10] += 0.00002
      expect(dematerializeNode(changed, main.id, 1)).toMatchObject({ ok: false, reason: 'edited' })
    }
  })

  it('2 路 junction 只还原未修改的一侧，保留已改一侧的 pin', () => {
    const a = road('road_1', [n(0, 0), n(4, 0)])
    const b = road('road_2', [n(2, -2), n(2, 2)])
    const [cluster] = virtualNodes(makeProject([a, b]))
    const joined = materializeCluster(makeProject([a, b]), cluster)
    const edited = setNodeHandlesCommand(b.id, 1, { ox: 2.5 }).apply(joined)
    expect(dematerializeNode(edited, b.id, 1)).toMatchObject({ ok: false, reason: 'edited' })
    const good = dematerializeNode(edited, a.id, 1)
    expect(good.ok).toBe(true)
    expect(good.project.roads).toEqual([a, edited.roads[1]])
    expect(good.project.junctions).toEqual([])
    expect(good.project.pins).toEqual([{ road: b.id, node: 1, t: 0.5 }])
  })
})
