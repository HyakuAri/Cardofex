import { describe, expect, it, vi } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { deleteFeaturesCommand, moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand } from '../../src/l5-commands/common.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyBlockedReason, simplifyRoadCommand } from '../../src/l5-commands/road.js'
import { deleteNodeCommand, insertPointCommand, setNodeHandlesCommand, setNodeTypeCommand } from '../../src/l5-commands/road-nodes.js'
import { dropJunctionMemberCommand } from '../../src/l5-commands/junction.js'
import { dematerializeCommand, materializeCommand } from '../../src/l5-commands/virtual.js'
import { featureEntry, nodeEntry, segmentEntry } from '../../src/l4-hit/selection.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { virtualNodes } from '../../src/l4-hit/virtual.js'

/**
 * E-4.1 · **选择工具内置的节点编辑**（A1 / A2 / A3 / A4 / A5 / A7 / B2 / B3 / D6）
 *
 * E-4 时这些行为挂在一支独立「节点」工具上；A1 之后全部并入选择工具，
 * 所以这里直接驱动 `createSelectTool`（与真实装配一致），不再存在 node-edit 工具。
 *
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
    level: 0,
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
    meta: { name: 'e4-1-node', created: 0, modified: 0 },
  }
}

function setup(roads, selection = null, over = {}) {
  const store = createStore({ project: makeProject(roads, over.junctions, over.pins), storage: null })
  const view = { ...VIEW }
  const onRequestMenu = vi.fn()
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
      simplifyBlockedReason,
      insertPoint: insertPointCommand,
      deleteNode: deleteNodeCommand,
      setHandles: setNodeHandlesCommand,
      setNodeType: setNodeTypeCommand,
      detachJunction: dropJunctionMemberCommand,
      materialize: materializeCommand,
      materializeAll: () => ({ id: 'noop', apply: (project) => project }),
      dematerialize: dematerializeCommand,
      dematerializeAll: () => ({ id: 'noop', apply: (project) => project }),
    },
    getView: () => view,
    getScene: () => ({ items: store.getState().project.roads.map((r) => ({ key: `surface:${r.id}:0` })) }),
    onRequestMenu,
  })
  tool.activate()
  if (selection) store.setSelection(selection)
  return { store, view, tool, onRequestMenu }
}

const subSel = (...entries) => ({ level: 'sub', entries, active: entries[entries.length - 1] ?? null })
const roadOf = (store, id) => store.getState().project.roads.find((item) => item.id === id)

/* ============================================================
 * A2：右键按住 + 左键切点型
 * ============================================================ */

describe('A2 右键按住 + 左键 = 切点型（这次右键不弹菜单）', () => {
  const line = [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])]

  it('角点 → 平滑点；右键松开不弹菜单', () => {
    const { store, tool, onRequestMenu } = setup(line, subSel(nodeEntry('road', 'road_1', 1)))
    tool.pointerDown({ x: 200, y: 0, button: 2, modifiers: {} })
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(Math.abs(pts[7 + 3] - 1)).toBeGreaterThan(1e-6) // 入向不再是自身
    tool.pointerUp({ x: 200, y: 0, modifiers: {} })
    tool.pointerUp({ x: 200, y: 0, button: 2, modifiers: {} })
    expect(onRequestMenu).not.toHaveBeenCalled()
  })

  it('平滑 → 角点：再切一次两侧归零', () => {
    const { store, tool } = setup(line, subSel(nodeEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 's', modifiers: {} })
    tool.pointerDown({ x: 200, y: 0, button: 2, modifiers: {} })
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect([pts[7 + 3], pts[7 + 5]]).toEqual([1, 1])
  })
})

/* ============================================================
 * A4：右键无修饰 → 小菜单
 * ============================================================ */

describe('A4 右键小菜单（添加节点 / 简化 / 反转）', () => {
  it('选中一条路后右键抬起 → 菜单 3 项；"添加节点"真的插点', () => {
    const { store, tool, onRequestMenu } = setup([road('road_1', [n(0, 0), n(2, 0)])], subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 100, y: 0, button: 2, modifiers: {} })
    tool.pointerUp({ x: 100, y: 0, button: 2, modifiers: {} })
    expect(onRequestMenu).toHaveBeenCalledTimes(1)
    const { items } = onRequestMenu.mock.calls[0][0]
    expect(items.map((item) => item.id)).toEqual(['add-node', 'simplify', 'reverse'])
    items[0].run()
    expect(nodeCount(roadOf(store, 'road_1').points)).toBe(3)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('"反转"改变方向；没选中路时右键不弹菜单（只提示）', () => {
    const { store, tool, onRequestMenu } = setup([road('road_1', [n(0, 0), n(2, 0)])], subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 100, y: 0, button: 2, modifiers: {} })
    tool.pointerUp({ x: 100, y: 0, button: 2, modifiers: {} })
    onRequestMenu.mock.calls[0][0].items[2].run()
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(2, 9)

    const fresh = setup([road('road_1', [n(0, 0), n(2, 0)])])
    fresh.tool.pointerDown({ x: 100, y: 0, button: 2, modifiers: {} })
    fresh.tool.pointerUp({ x: 100, y: 0, button: 2, modifiers: {} })
    expect(fresh.onRequestMenu).not.toHaveBeenCalled()
    expect(fresh.tool.status().hint).toContain('先选中一条路')
  })

  it('"简化"删的是光标指着那个点（不是整条路批删）：4 点 → 3 点，其余点不动', () => {
    const { store, tool, onRequestMenu } = setup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])],
      subSel(featureEntry('road', 'road_1')),
    )
    tool.pointerDown({ x: 400, y: 0, button: 2, modifiers: {} }) // 节点 #2 = (2,0) → 屏幕 (400,0)
    tool.pointerUp({ x: 400, y: 0, button: 2, modifiers: {} })
    const { items } = onRequestMenu.mock.calls[0][0]
    const simplify = items.find((item) => item.id === 'simplify')
    expect(simplify.label).toContain('第 2 点')
    simplify.run()
    const pts = roadOf(store, 'road_1').points
    expect(pts.length / 7).toBe(3)
    expect(Array.from({ length: 3 }, (_, k) => pts[k * 7])).toEqual([0, 1, 3])
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('光标不在点上时"简化"不动数据（只提示，不落历史步）', () => {
    const { store, tool, onRequestMenu } = setup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])],
      subSel(featureEntry('road', 'road_1')),
    )
    const before = store.getState().project
    tool.pointerDown({ x: 300, y: 0, button: 2, modifiers: {} }) // (1.5,0)：离两端节点各 100 px
    tool.pointerUp({ x: 300, y: 0, button: 2, modifiers: {} })
    const { items } = onRequestMenu.mock.calls[0][0]
    const simplify = items.find((item) => item.id === 'simplify')
    expect(simplify.label).toContain('光标放在')
    simplify.run()
    expect(store.getState().project).toBe(before)
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('结构编辑后悬停/吸附缓存失效（不再显示已删掉的 #n2）', () => {
    const { store, tool, onRequestMenu } = setup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])],
      subSel(featureEntry('road', 'road_1')),
    )
    tool.pointerMove({ x: 400, y: 0, modifiers: {} }) // 悬停 #n2 = (2,0)
    expect(tool.status().snap?.node).toBe(2)
    tool.pointerDown({ x: 400, y: 0, button: 2, modifiers: {} })
    tool.pointerUp({ x: 400, y: 0, button: 2, modifiers: {} })
    onRequestMenu.mock.calls[0][0].items.find((item) => item.id === 'simplify').run()
    expect(store.getState().project.roads[0].points.length / 7).toBe(3)
    expect(tool.status().snap).toBe(null)
    expect(tool.status().hit).toBe(null)
  })
})

/* ============================================================
 * A5：C 对角点幂等
 * ============================================================ */

describe('A5 `C` 对角点幂等', () => {
  it('平滑 → C（1 步）→ C（0 步、project 不变）', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])], subSel(nodeEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 's', modifiers: {} })
    expect(store.storeStats().history.steps).toBe(1)

    tool.keyDown({ key: 'c', modifiers: {} })
    expect(store.storeStats().history.steps).toBe(2)
    const afterFirst = store.getState().project
    tool.keyDown({ key: 'c', modifiers: {} })
    expect(store.storeStats().history.steps).toBe(2)
    expect(store.getState().project).toBe(afterFirst)
  })
})

/* ============================================================
 * A3：子级 Delete 直接生效（§10.0 连通分量）
 * ============================================================ */

describe('A3 子级 Del = 删点 / 拆段', () => {
  it('4 点路删中间点 → 只剩右分量一条路（左片 1 点丢弃）', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])], subSel(nodeEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 'Delete', modifiers: {} })
    const roads = store.getState().project.roads
    expect(roads).toHaveLength(1)
    expect(roads[0].id).toBe('road_1')
    expect(roads[0].points.length / 7).toBe(2)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('删段 → 拆分成两条，原 id 留在起点侧', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])], subSel(segmentEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 'Delete', modifiers: {} })
    const roads = store.getState().project.roads
    expect(roads).toHaveLength(2)
    expect(roads[0].id).toBe('road_1')
    expect(roads[0].points.length / 7).toBe(2)
    expect(roads[1].points.length / 7).toBe(2)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('闭环删一个点 → 一条开口路（不是两条）', () => {
    const square = [n(0, 0), n(1, 0), n(1, 1), n(0, 1)]
    const { store, tool } = setup([road('road_1', square, { closed: true })], subSel(nodeEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 'Delete', modifiers: {} })
    const roads = store.getState().project.roads
    expect(roads).toHaveLength(1)
    expect(roads[0].closed).toBe(false)
    expect(roads[0].points.length / 7).toBe(3)
  })

  it('虚拟节点 Del 无动作（D7）', () => {
    const { store, tool } = setup(
      [road('road_1', [n(-1, 0), n(1, 0)]), road('road_2', [n(0, -1), n(0, 1)])],
      subSel({ kind: 'road', id: 'road_1', type: 'virtual', t: 0.5 }),
    )
    const before = store.getState().project
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(store.getState().project).toBe(before)
    expect(tool.status().hint).toContain('虚拟节点不可删')
  })

  it('§10.0 路口点：`Del` 波及全部成员路；`Alt+Del` 只删当前这条路', () => {
    const shared = [road('road_1', [n(0, 0), n(1, 0), n(2, 0)]), road('road_2', [n(1, 0), n(1, 1), n(1, 2)])]
    const all = setup(shared, subSel(nodeEntry('road', 'road_1', 1)))
    all.tool.keyDown({ key: 'Delete', modifiers: {} })
    // road_1 删中间点 → 两片各 1 点 → 丢弃整条；road_2 从路口脱落 → 剩 2 点
    expect(all.store.getState().project.roads.map((item) => item.id)).toEqual(['road_2'])
    expect(nodeCount(roadOf(all.store, 'road_2').points)).toBe(2)

    const only = setup(shared, subSel(nodeEntry('road', 'road_1', 1)))
    only.tool.keyDown({ key: 'Delete', modifiers: { alt: true } })
    // 只动 road_1；road_2 一个字节不改
    expect(only.store.getState().project.roads.map((item) => item.id)).toEqual(['road_2'])
    expect(nodeCount(roadOf(only.store, 'road_2').points)).toBe(3)
    expect(roadOf(only.store, 'road_2').points[0]).toBeCloseTo(1, 9)
  })

  it('`Shift+Del` 删整条要素（无视粒度）', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])], subSel(nodeEntry('road', 'road_1', 1)))
    tool.keyDown({ key: 'Delete', modifiers: { shift: true } })
    expect(store.getState().project.roads).toEqual([])
  })

  it('`Shift+Del` 删成员路 → junction / pin 引用一并清理（§10.0）', () => {
    const roads = [road('road_1', [n(0, 0), n(2, 0)]), road('road_2', [n(0, 0), n(0, 2)])]
    const junctions = [
      {
        id: 'junction_1',
        level: 0,
        members: [
          { road: 'road_1', node: 0 },
          { road: 'road_2', node: 0 },
        ],
        inserted: [],
      },
    ]
    const { store, tool } = setup(roads, subSel(featureEntry('road', 'road_1')), {
      junctions,
      pins: [{ road: 'road_1', node: 1, t: 0.5 }],
    })
    tool.keyDown({ key: 'Delete', modifiers: { shift: true } })
    const project = store.getState().project
    expect(project.roads.map((item) => item.id)).toEqual(['road_2'])
    expect(project.junctions).toEqual([]) // 成员只剩 1 → 解散
    expect(project.pins).toEqual([])
  })
})

/* ============================================================
 * A7：多选显示把手、单选才可编辑
 * ============================================================ */

describe('A7 多选画把手（不可拖）；单选可拖', () => {
  const shaped = [
    road('road_1', [
      [0, 0, 0, 0, 0, 0, 0],
      [1, 0, 0, 0.6, -0.2, 1.4, 0.2],
      [2, 0, 0, 2, 0, 2, 0],
    ]),
  ]

  it('多选 2 个节点 → 画出 4 个把手；拖把手无反应', () => {
    const { store, tool } = setup(shaped, subSel(nodeEntry('road', 'road_1', 0), nodeEntry('road', 'road_1', 1)))
    // node0 是角点（无把手），node1 有一对 → 2 个把手 = 4 个装饰项（线 + 点）
    const handles = tool.overlay()
    expect(handles.length).toBeGreaterThanOrEqual(4)

    const before = store.getState().project
    tool.pointerDown({ x: 280, y: 40, modifiers: {} })
    tool.pointerMove({ x: 300, y: 40, modifiers: {} })
    tool.pointerUp({ x: 300, y: 40, modifiers: {} })
    expect(store.getState().project.roads[0].points[7 + 5]).toBeCloseTo(1.4, 9)
    expect(before).not.toBe(null)
  })

  it('单选同一个点 → 把手可拖（B2：默认两侧等长反向）', () => {
    const { store, tool } = setup(shaped, subSel(nodeEntry('road', 'road_1', 1)))
    tool.pointerDown({ x: 280, y: 40, modifiers: {} })
    tool.pointerMove({ x: 300, y: 40, modifiers: {} })
    tool.pointerUp({ x: 300, y: 40, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(pts[7 + 5]).toBeCloseTo(1.5, 6)
    expect(pts[7 + 6]).toBeCloseTo(0.2, 6)
    // 入向 = 点 − (出向 − 点) → 等长反向
    expect(pts[7 + 3]).toBeCloseTo(0.5, 6)
    expect(pts[7 + 4]).toBeCloseTo(-0.2, 6)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('Alt 拖手柄 → 只动这一侧', () => {
    const { store, tool } = setup(shaped, subSel(nodeEntry('road', 'road_1', 1)))
    tool.pointerDown({ x: 280, y: 40, modifiers: { alt: true } })
    tool.pointerMove({ x: 300, y: 40, modifiers: { alt: true } })
    tool.pointerUp({ x: 300, y: 40, modifiers: { alt: true } })
    const pts = roadOf(store, 'road_1').points
    expect(pts[7 + 5]).toBeCloseTo(1.5, 6)
    expect(pts[7 + 3]).toBeCloseTo(0.6, 6)
  })
})

/* ============================================================
 * D6：Alt 拆解真实共享节点 → junction 移除成员
 * ============================================================ */

describe('D6 Alt 拆解共享节点（junction 同步）', () => {
  const shared = [
    road('road_1', [n(0, 0), n(2, 0)]),
    road('road_2', [n(0, 0), n(0, 2)]),
    road('road_3', [n(0, 0), n(2, 2)]),
  ]
  const junction = {
    id: 'junction_1',
    level: 0,
    members: [
      { road: 'road_1', node: 0 },
      { road: 'road_2', node: 0 },
      { road: 'road_3', node: 0 },
    ],
    inserted: [],
  }

  it('Alt 拖一条路 → 成员 3→2；再拆到 1 → 解散', () => {
    const { store, tool } = setup(shared, subSel(nodeEntry('road', 'road_1', 0)), { junctions: [junction] })
    tool.pointerDown({ x: 0, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: 20, y: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: 20, y: 0, modifiers: { alt: true } })
    expect(store.getState().project.junctions[0].members).toHaveLength(2)
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.1, 6)
    expect(roadOf(store, 'road_2').points[0]).toBe(0)

    store.setSelection(subSel(nodeEntry('road', 'road_2', 0)))
    tool.pointerDown({ x: 0, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: -20, y: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: -20, y: 0, modifiers: { alt: true } })
    expect(store.getState().project.junctions).toEqual([])
  })

  it('默认拖动（无 Alt）不动 junction（§6.6 ①）', () => {
    const { store, tool } = setup(shared, subSel(nodeEntry('road', 'road_1', 0)), { junctions: [junction] })
    tool.pointerDown({ x: 0, y: 0, modifiers: {} })
    tool.pointerMove({ x: 20, y: 0, modifiers: {} })
    tool.pointerUp({ x: 20, y: 0, modifiers: {} })
    expect(store.getState().project.junctions[0].members).toHaveLength(3)
    expect(roadOf(store, 'road_2').points[0]).toBeCloseTo(0.1, 6)
  })
})

/* ============================================================
 * B3：拖动节点吸附
 * ============================================================ */

describe('B3 拖节点吸附：端点/端点合并；端点→线段只生成虚拟节点', () => {
  it('两条路端点相拖 → 合并成一条（id 取数字小）', () => {
    const roads = [road('road_1', [n(0, 0), n(2, 0)]), road('road_2', [n(2.1, 0.1), n(4, 0.1)])]
    const { store, tool } = setup(roads, subSel(nodeEntry('road', 'road_2', 0)))
    tool.pointerDown({ x: 420, y: 20, modifiers: {} })
    tool.pointerMove({ x: 401, y: 1, modifiers: {} })
    tool.pointerUp({ x: 401, y: 1, modifiers: {} })
    const project = store.getState().project
    expect(project.roads).toHaveLength(1)
    expect(project.roads[0].id).toBe('road_1')
    expect(project.roads[0].points.length / 7).toBe(3)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('端点拖到另一条路段中间 → 节点数不变、出现虚拟节点', () => {
    const roads = [road('road_1', [n(-2, 0), n(2, 0)]), road('road_2', [n(0, 1), n(0, 2)])]
    const { store, tool } = setup(roads, subSel(nodeEntry('road', 'road_2', 0)))
    tool.pointerDown({ x: 0, y: 200, modifiers: {} })
    tool.pointerMove({ x: 2, y: 2, modifiers: {} })
    tool.pointerUp({ x: 2, y: 2, modifiers: {} })
    const project = store.getState().project
    expect(project.roads).toHaveLength(2)
    expect(project.roads[1].points.length / 7).toBe(2)
    const clusters = virtualNodes(project, {})
    expect(clusters.length).toBeGreaterThan(0)
  })
})

/* ============================================================
 * B4：悬停显示吸附标记
 * ============================================================ */

describe('B4 悬停吸附标记（不按键也显示；Tab 关后消失）', () => {
  it('鼠标靠近端点 12px 内 → 标记真的画出来（有 key）；关吸附后没有', () => {
    const { tool } = setup([road('road_1', [n(0, 0), n(2, 0)])])
    tool.pointerMove({ x: 401, y: 2, modifiers: {} })
    const keys = tool.overlay().map((item) => item.key)
    expect(keys).toContain('deco:snap')
    expect(tool.overlay().every((item) => typeof item.key === 'string')).toBe(true)

    tool.keyDown({ key: 'Tab', modifiers: {} })
    tool.pointerMove({ x: 401, y: 2, modifiers: {} })
    expect(tool.overlay()).toHaveLength(0)
  })
})

/* ============================================================
 * B1：段 / 环边拖动 = 整要素平移
 * ============================================================ */

describe('B1 段拖动 = 只搬这一段和它两端的点；环边拖动 = 整个区域平移', () => {
  it('拖路中间段 20px → 中间段的两个点跟着走、首尾点不动、相邻段被拉伸', () => {
    const roads = [road('road_1', [n(0, 0), n(2, 0), n(4, 1)])]
    const { store, tool } = setup(roads, subSel(segmentEntry('road', 'road_1', 1)))
    const before = roadOf(store, 'road_1').points.slice()
    tool.pointerDown({ x: 600, y: 100, modifiers: {} })
    tool.pointerMove({ x: 600, y: 120, modifiers: {} })
    tool.pointerUp({ x: 600, y: 120, modifiers: {} })
    const after = roadOf(store, 'road_1').points
    // 首点不动
    expect(after[0]).toBeCloseTo(before[0], 9)
    expect(after[1]).toBeCloseTo(before[1], 9)
    // 段 1 的两个端点（节点 1、2）跟着走
    for (const k of [1, 2]) {
      expect(after[k * 7]).toBeCloseTo(before[k * 7], 9)
      expect(after[k * 7 + 1]).toBeCloseTo(before[k * 7 + 1] + 0.1, 9) // 20px / 200
    }
    // 只有这一段被搬：节点 0 → 节点 1 的相邻段被拉成斜的
    const len0 = Math.hypot(after[0] - after[7], after[1] - after[8])
    const beforeLen0 = Math.hypot(before[0] - before[7], before[1] - before[8])
    expect(len0).toBeGreaterThan(beforeLen0)
    expect(after[8] - after[1]).toBeCloseTo(0.1, 9)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('拖区域环上的边 → 只动这条边的两个端点（E-5：与道路同一条口径）', () => {
    const region = {
      id: 'region_1',
      points: [n(0, 0), n(1, 0), n(1, 1), n(0, 1)].flat(),
      holes: [[[n(0.2, 0.2), n(0.4, 0.2)].flat()]],
      pieces: [],
      closed: true,
      category: 'residential',
      style: { fill: '#DDD', stroke: '#333' },
      visible: true,
      locked: false,
    }
    const project = makeProject([road('road_1', [n(5, 5), n(6, 5)])])
    project.regions = [region]
    const store = createStore({ project, storage: null })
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
      simplifyBlockedReason,
        insertPoint: insertPointCommand,
        deleteNode: deleteNodeCommand,
        setHandles: setNodeHandlesCommand,
        setNodeType: setNodeTypeCommand,
        detachJunction: dropJunctionMemberCommand,
        materialize: materializeCommand,
        materializeAll: () => ({ id: 'noop', apply: (p) => p }),
        dematerialize: dematerializeCommand,
        dematerializeAll: () => ({ id: 'noop', apply: (p) => p }),
      },
      getView: () => view,
      getScene: () => null,
    })
    tool.activate()
    // 子级选中"环上的边"（seg 0 = (0,0) → (1,0)）；E-5 起环边不再是 `type:'ring'`
    store.setSelection(subSel({ kind: 'region', id: 'region_1', type: 'segment', seg: 0, ring: 0 }))
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 100, y: 20, modifiers: {} })
    tool.pointerUp({ x: 100, y: 20, modifiers: {} })
    const next = store.getState().project.regions[0]
    // 这条边的两个端点（#0 / #1）一起下移 0.1；其余点与洞一个字节不动
    expect(next.points[1]).toBeCloseTo(0.1, 9) // #0.y
    expect(next.points[8]).toBeCloseTo(0.1, 9) // #1.y
    expect(next.points[7]).toBeCloseTo(1, 9) // #1.x 不变
    expect(next.points[15]).toBeCloseTo(1, 9) // #2 (1,1) 的 y 不动
    expect(next.holes[0][0][1]).toBeCloseTo(0.2, 9) // 洞不动
    expect(store.storeStats().history.steps).toBe(1)
  })
})

/* ============================================================
 * A6：Alt 的 4px 分流
 * ============================================================ */

describe('A6 Alt 点击减选 / Alt 拖动拆解（4px 分界）', () => {
  it('Alt 点击选中节点 → 减选；Alt 拖共享节点 → 只动这条路、选区不变', () => {
    const roads = [
      road('road_1', [n(0, 0), n(2, 0)]),
      road('road_2', [n(0, 0), n(0, 2)]),
      road('road_3', [n(5, 5), n(6, 5)]),
    ]
    const { store, tool } = setup(roads, subSel(nodeEntry('road', 'road_1', 0), nodeEntry('road', 'road_3', 0)))
    tool.pointerDown({ x: 0, y: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: 0, y: 0, modifiers: { alt: true } })
    expect(store.getState().selection.entries).toHaveLength(1)
    expect(store.getState().selection.entries[0].id).toBe('road_3')

    // 重新选 road_1 的共享节点，Alt 拖动：只动 road_1、选区不变
    store.setSelection(subSel(nodeEntry('road', 'road_1', 0)))
    const selectionBefore = store.getState().selection
    tool.pointerDown({ x: 0, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: 20, y: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: 20, y: 0, modifiers: { alt: true } })
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.1, 6)
    expect(roadOf(store, 'road_2').points[0]).toBe(0)
    expect(store.getState().selection.entries).toEqual(selectionBefore.entries)
  })

  it('要素级 Alt 拖动仍无效', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(2, 0)])], subSel(featureEntry('road', 'road_1')))
    const before = store.getState().project
    tool.pointerDown({ x: 100, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: 140, y: 0, modifiers: { alt: true } })
    expect(tool.status().gesture).toBe('invalid')
    tool.pointerUp({ x: 140, y: 0, modifiers: { alt: true } })
    expect(store.getState().project).toBe(before)
  })
})
