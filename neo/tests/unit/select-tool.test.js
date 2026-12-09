import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { deleteFeaturesCommand, moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand } from '../../src/l5-commands/common.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyRoadCommand, splitAtSegmentsCommand } from '../../src/l5-commands/road.js'
import { deleteNodeCommand, insertPointCommand, setNodeHandlesCommand, setNodeTypeCommand } from '../../src/l5-commands/road-nodes.js'
import { dropJunctionMemberCommand } from '../../src/l5-commands/junction.js'
import { dematerializeCommand, materializeCommand } from '../../src/l5-commands/virtual.js'
import { featureEntry, nodeEntry, segmentEntry } from '../../src/l4-hit/selection.js'
import { closestPoint } from '../../src/l0-geom/bezier.js'

/**
 * E-3 选择工具测试（规范 §0.1 / §0.2 / §3 / §5 / §6 / §7 / §8）
 *
 * 工具是纯状态机：直接喂 `{x, y, modifiers}`（屏幕 CSS px），不碰 DOM。
 * view.scale = 200 px/km（1 px = 0.005 km），路面宽 20 → 线命中半径 12 px。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 900, height: 600 })

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

function makeRoad(id, list, over = {}) {
  return {
    id,
    points: list.flat(),
    closed: false,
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
    locked: over.locked === true,
    name: '',
    nameCustom: false,
  }
}

/** road_1 横在 y=0；road_2 横在 y=1（屏幕 200）；road_3 与 road_1 共享 (0,0) 且画在最上层 */
function makeProject(over = {}) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: over.roads ?? [
      makeRoad('road_1', [n(0, 0), n(2, 0)]),
      makeRoad('road_2', [n(0, 1), n(2, 1)], { locked: over.lockRoad2 === true }),
      makeRoad('road_3', [n(0, 0), n(0, -1)]),
    ],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    meta: { name: 'e3-select', created: 0, modified: 0 },
  }
}

function setup(over = {}) {
  const project = makeProject(over)
  const store = createStore({ project, storage: null })
  const view = { ...VIEW }
  const scene = {
    items: project.roads.map((r) => ({ key: `surface:${r.id}:0` })),
  }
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
      splitSegments: splitAtSegmentsCommand,
      simplifyRoad: simplifyRoadCommand,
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
    getScene: () => scene,
  })
  tool.activate()
  return { project, store, view, scene, tool }
}

function click(tool, x, y, modifiers = {}) {
  tool.pointerDown({ x, y, modifiers })
  tool.pointerUp({ x, y, modifiers })
}

function roadOf(store, id) {
  return store.getState().project.roads.find((road) => road.id === id)
}

function ids(store) {
  return store.getState().selection.entries.map((entry) => entry.id)
}

/* ============================================================
 * 单击 / 两级阶梯
 * ============================================================ */

describe('单击（§3 三个出口 / §7 框选复位）', () => {
  it('点要素 → 选中；再点同一个点 → 深一级；第 3 次不变', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    expect(store.getState().selection).toMatchObject({ level: 'feature', entries: [featureEntry('road', 'road_1')] })

    click(tool, 100, 0)
    expect(store.getState().selection.level).toBe('sub')
    expect(store.getState().selection.entries).toEqual([segmentEntry('road', 'road_1', 0)])

    const once = store.getState().selection
    click(tool, 100, 0)
    expect(store.getState().selection).toEqual(once)
  })

  it('Shift 加选 / Alt 减选 / 空地清空', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    click(tool, 100, 200, { shift: true })
    expect(ids(store)).toEqual(['road_1', 'road_2'])

    click(tool, 100, 200, { alt: true })
    expect(ids(store)).toEqual(['road_1'])

    click(tool, 100, 0, { alt: true })
    expect(store.getState().selection.entries).toEqual([])
  })

  it('空地：无修饰键清空、带修饰键不变（§3）', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    click(tool, 300, 300)
    expect(store.getState().selection.entries).toEqual([])

    click(tool, 100, 0)
    click(tool, 300, 300, { shift: true })
    expect(ids(store)).toEqual(['road_1'])
  })

  it('Ctrl + 单击 = 普通单击（不让 Ctrl 变死键）', () => {
    const { store, tool } = setup()
    click(tool, 100, 0, { ctrl: true })
    expect(ids(store)).toEqual(['road_1'])
  })

  it('Esc 从子级升回要素级；再 Esc 清空', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    click(tool, 100, 0)
    expect(store.getState().selection.level).toBe('sub')

    tool.keyDown({ key: 'Escape', modifiers: {} })
    expect(store.getState().selection.level).toBe('feature')
    expect(ids(store)).toEqual(['road_1'])

    tool.keyDown({ key: 'Escape', modifiers: {} })
    expect(store.getState().selection.entries).toEqual([])
  })

  it('Ctrl+A 一次升到要素级', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    click(tool, 100, 0)
    tool.keyDown({ key: 'a', modifiers: { ctrl: true } })
    expect(store.getState().selection.level).toBe('feature')
    expect(ids(store)).toEqual(['road_1'])
  })
})

/* ============================================================
 * 4 px 分界 / 拖动
 * ============================================================ */

describe('拖动（§0.2 4px / §6.1 事务 / §6.3 精细 / §5 Ctrl 15°）', () => {
  it('<4 px 仍是点击：选中、不动、不落历史', () => {
    const { store, tool } = setup()
    const before = store.getState().project
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 103, y: 0, modifiers: {} })
    tool.pointerUp({ x: 103, y: 0, modifiers: {} })
    expect(ids(store)).toEqual(['road_1'])
    expect(store.getState().project).toBe(before)
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('空选直接拖要素 = 先选中它再移动；整段只落 1 步', () => {
    const { store, tool } = setup()
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 140, y: 0, modifiers: {} })
    tool.pointerUp({ x: 140, y: 0, modifiers: {} })

    expect(ids(store)).toEqual(['road_1'])
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.2, 9) // 40 px / 200
    expect(store.storeStats().history.steps).toBe(1)
    expect(store.getState().selection.level).toBe('feature')
  })

  it('已退役 Shift 0.2× 微调：拖动中按 Shift 保持 1× 正常位移不跳变', () => {
    const { store, tool } = setup()
    click(tool, 100, 0) // 先选中 road_1

    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 140, y: 0, modifiers: {} })
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.2, 9)

    tool.keyDown({ key: 'Shift', modifiers: { shift: true } })
    tool.pointerMove({ x: 180, y: 0, modifiers: { shift: true } })
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.4, 9)

    tool.keyUp({ key: 'Shift', modifiers: {} })
    tool.pointerUp({ x: 180, y: 0, modifiers: {} })
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('Ctrl 拖动 = 方向固定 15°（45° 保持 45°）', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)

    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 110, y: 10, modifiers: { ctrl: true } })
    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.05, 9)
    expect(roadOf(store, 'road_1').points[1]).toBeCloseTo(0.05, 9)
    tool.pointerUp({ x: 110, y: 10, modifiers: { ctrl: true } })
  })

  it('Alt 拖动 / 空地拖动 = 无效（不画框、不动、不开事务）', () => {
    const { store, tool } = setup()
    const before = store.getState().project

    tool.pointerDown({ x: 100, y: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: 140, y: 0, modifiers: { alt: true } })
    expect(tool.status().gesture).toBe('invalid')
    tool.pointerUp({ x: 140, y: 0, modifiers: { alt: true } })

    tool.pointerDown({ x: 300, y: 300, modifiers: {} })
    tool.pointerMove({ x: 340, y: 340, modifiers: {} })
    expect(tool.status().gesture).toBe('invalid')
    tool.pointerUp({ x: 340, y: 340, modifiers: {} })

    expect(store.getState().project).toBe(before)
    expect(store.getState().selection.entries).toEqual([])
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('Esc 拖动中回滚：对象回到拖动前、不落历史', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    const before = store.getState().project

    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 140, y: 0, modifiers: {} })
    expect(store.getState().project).not.toBe(before)

    tool.keyDown({ key: 'Escape', modifiers: {} })
    expect(store.getState().project).toBe(before)
    expect(store.storeStats().history.steps).toBe(0)

    tool.pointerUp({ x: 140, y: 0, modifiers: {} }) // 手势已取消，安全
  })

  it('Esc 在"按下但还没拖"时取消手势：随后的 pointerup 不再当点击', () => {
    const { store, tool } = setup()
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.keyDown({ key: 'Escape', modifiers: {} })
    tool.pointerUp({ x: 100, y: 0, modifiers: {} })
    expect(store.getState().selection.entries).toEqual([])
    expect(store.getState().project.roads).toHaveLength(3)
  })

  it('节点拖动：共享节点组一起走（默认 §6.6 ①）；只落 1 步', () => {
    const { store, tool } = setup()
    click(tool, 0, 0) // road_3（最上层）
    click(tool, 0, 0) // 深一级 → 共享节点代表 road_1#n0
    expect(store.getState().selection.entries).toEqual([{ kind: 'road', id: 'road_1', type: 'node', node: 0 }])

    tool.pointerDown({ x: 0, y: 0, modifiers: {} })
    tool.pointerMove({ x: 20, y: 0, modifiers: {} })
    tool.pointerUp({ x: 20, y: 0, modifiers: {} })

    expect(roadOf(store, 'road_1').points[0]).toBeCloseTo(0.1, 9)
    expect(roadOf(store, 'road_3').points[0]).toBeCloseTo(0.1, 9) // 共享 → 一起动
    expect(store.storeStats().history.steps).toBe(1)
  })
})

/* ============================================================
 * 框选
 * ============================================================ */

describe('框选（§7：Ctrl 入口 / 4 档 / 上限；2026-12-04 起产出点 / 段）', () => {
  it('Ctrl 拖动 → 框住 road_1 的那一段（粒度留在 sub）', () => {
    const { store, tool } = setup()
    tool.pointerDown({ x: 50, y: -20, modifiers: { ctrl: true } })
    tool.pointerMove({ x: 250, y: 20, modifiers: { ctrl: true } })
    expect(tool.status().gesture).toBe('box')
    tool.pointerUp({ x: 250, y: 20, modifiers: { ctrl: true } })

    expect(store.getState().selection.level).toBe('sub')
    expect(store.getState().selection.entries).toEqual([segmentEntry('road', 'road_1', 0)])
  })

  it('Ctrl+Shift 框选 = 并（原有整条路会被展开成它的点 / 段）', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)

    tool.pointerDown({ x: 50, y: 180, modifiers: { ctrl: true, shift: true } })
    tool.pointerMove({ x: 250, y: 220, modifiers: { ctrl: true, shift: true } })
    tool.pointerUp({ x: 250, y: 220, modifiers: { ctrl: true, shift: true } })

    const idsSet = [...new Set(ids(store))].sort()
    expect(idsSet).toEqual(['road_1', 'road_2'])
    expect(store.getState().selection.level).toBe('sub')
    expect(store.getState().selection.entries.some((entry) => entry.id === 'road_2' && entry.type === 'segment')).toBe(true)
  })

  it('没有上限：框住多少收多少（不再有拒绝分支）', () => {
    const { store, tool } = setup()
    tool.pointerDown({ x: 50, y: -20, modifiers: { ctrl: true } })
    tool.pointerMove({ x: 250, y: 220, modifiers: { ctrl: true } }) // 框住 road_1 + road_2
    tool.pointerUp({ x: 250, y: 220, modifiers: { ctrl: true } })

    expect(store.getState().selection.entries.length).toBeGreaterThan(1)
    expect(tool.status().hint).not.toContain('已拒绝')
  })
})

/* ============================================================
 * 删除 / Tab
 * ============================================================ */

describe('删除与吸附开关（§8 / §10.0）', () => {
  it('Delete 删要素（可撤销）；子级 Delete 直接生效（A3）', () => {
    const { store, tool } = setup()
    click(tool, 100, 0)
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(store.getState().project.roads.map((road) => road.id)).toEqual(['road_2', 'road_3'])
    expect(store.getState().selection.entries).toEqual([])
    expect(store.storeStats().history.steps).toBe(1)

    store.undo()
    expect(store.getState().project.roads.map((road) => road.id)).toEqual(['road_1', 'road_2', 'road_3'])

    // 子级选中 road_1 的段 → Del 直接拆分（不再提示"回要素级"）
    store.setSelection({ level: 'sub', entries: [segmentEntry('road', 'road_1', 0)], active: segmentEntry('road', 'road_1', 0) })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(tool.status().hint).not.toContain('E-4')
  })

  it('Tab 是**按住**关吸附、松开恢复（B-2）', () => {
    const { store, tool } = setup()
    expect(store.getState().snap).toBe(true)
    tool.keyDown({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(false)
    tool.keyDown({ key: 'Tab', modifiers: {}, repeat: true })
    expect(store.getState().snap).toBe(false)
    tool.keyUp({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(true)
  })
})

/* ============================================================
 * 拖节点 + Ctrl：从"上一个点"放射的 15° 直线（2026-12-04 用户口径）
 * ============================================================ */

describe('拖节点 + Ctrl：落点投影到"上一个点"的 15° 射线', () => {
  const selectNode = (store, id, node) => {
    const entry = nodeEntry('road', id, node)
    store.setSelection({ level: 'sub', entries: [entry], active: entry })
    return entry
  }

  it('斜着拖 → 点落在水平射线上（不是只锁位移方向）', () => {
    const { store, tool } = setup()
    selectNode(store, 'road_1', 1) // (2,0)，上一个点 = (0,0)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 500, y: 60, modifiers: { ctrl: true } }) // 目标 (2.5, 0.3)
    const pts = roadOf(store, 'road_1').points
    expect(pts[7]).toBeCloseTo(2.5, 9)
    expect(pts[8]).toBeCloseTo(0, 9) // 投到 y = 0 的射线上
    tool.pointerUp({ x: 500, y: 60, modifiers: { ctrl: true } })
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('不按 Ctrl 时不受约束（同一手势落 0.3）', () => {
    const { store, tool } = setup()
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 500, y: 60, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(pts[7]).toBeCloseTo(2.5, 9)
    expect(pts[8]).toBeCloseTo(0.3, 9)
  })

  it('按住 Ctrl：overlay 出现 24 条射线，原点 = 上一个点（0,0）', () => {
    const { store, tool } = setup()
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 500, y: 60, modifiers: { ctrl: true } })
    tool.keyDown({ key: 'Control', modifiers: { ctrl: true } })
    const rays = tool.overlay().filter((item) => String(item.key).startsWith('deco:ray:'))
    expect(rays).toHaveLength(24)
    expect(rays[0].geometry.points[0]).toBeCloseTo(0, 9)
    expect(rays[0].geometry.points[1]).toBeCloseTo(0, 9)
    tool.keyUp({ key: 'Control', modifiers: {} })
    expect(tool.overlay().filter((item) => String(item.key).startsWith('deco:ray:'))).toHaveLength(0)
  })

  it('松手前先松开 Ctrl：落点不跳回未约束位置', () => {
    const { store, tool } = setup()
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 500, y: 60, modifiers: { ctrl: true } })
    expect(roadOf(store, 'road_1').points[8]).toBeCloseTo(0, 9)
    tool.keyUp({ key: 'Control', modifiers: {} })
    tool.pointerUp({ x: 500, y: 60, modifiers: {} }) // 先松 Ctrl 再松鼠标
    const pts = roadOf(store, 'road_1').points
    expect(pts[7]).toBeCloseTo(2.5, 9)
    expect(pts[8]).toBeCloseTo(0, 9)
  })

  it('吸附标记跟着光标走（沿同一条线段移动 → 坐标刷新，不停在第一次命中点）', () => {
    const { tool } = setup()
    tool.pointerMove({ x: 100, y: 3, modifiers: {} })
    const a = tool.status().snap
    expect(a?.type).toBe('segment')
    tool.pointerMove({ x: 140, y: 3, modifiers: {} })
    const b = tool.status().snap
    expect(b?.type).toBe('segment')
    expect(Math.abs((b?.x ?? 0) - (a?.x ?? 0))).toBeGreaterThan(0.05)
    expect(Number(b?.dist)).toBeCloseTo(Number(a?.dist), 6)
  })

  it('垂直离开线段：投影点不动，但 d 要跟着刷新（不停在第一次的距离）', () => {
    const { tool } = setup()
    tool.pointerMove({ x: 100, y: 3, modifiers: {} })
    expect(Number(tool.status().snap?.dist)).toBeCloseTo(3, 6)
    tool.pointerMove({ x: 100, y: 9, modifiers: {} })
    expect(Number(tool.status().snap?.dist)).toBeCloseTo(9, 6)
  })

  it('整条路平移（要素级）+ Ctrl 仍按位移方向固定（不变）', () => {
    const { store, tool } = setup()
    store.setSelection({ level: 'feature', entries: [featureEntry('road', 'road_1')], active: featureEntry('road', 'road_1') })
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 110, y: 10, modifiers: { ctrl: true } })
    const pts = roadOf(store, 'road_1').points
    expect(pts[0]).toBeCloseTo(0.05, 9)
    expect(pts[1]).toBeCloseTo(0.05, 9)
  })
})

/* ============================================================
 * 吸附"侦测头"只有开口路的自由端点（2026-12-04 用户口径）
 * ============================================================ */

describe('吸附侦测头 = 开口路的自由端点', () => {
  const selectNode = (store, id, node) => {
    const entry = nodeEntry('road', id, node)
    store.setSelection({ level: 'sub', entries: [entry], active: entry })
  }

  it('拖**内部节点**：不吸线段（只吸端点）', () => {
    const roads = [
      makeRoad('road_1', [n(0, 0), n(2, 0), n(4, 0)]), // #1 = (2,0) 是内部点
      makeRoad('road_2', [n(0.4, 0.05), n(4, 0.05)]), // 线段在 10px 处，两端点都远
    ]
    const { store, tool } = setup({ roads })
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 6, modifiers: {} }) // 世界 (2,0.03)
    tool.pointerUp({ x: 400, y: 6, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(pts[8]).toBeCloseTo(0.03, 9) // 没被吸到 0.05
    expect(tool.status().lastDrag?.snap ?? null).toBe(null)
  })

  it('拖**内部节点**去找**端点**：允许（逆向连接）', () => {
    const roads = [
      makeRoad('road_1', [n(0, 0), n(2, 0), n(4, 0)]),
      makeRoad('road_2', [n(2, 0.05), n(3, 2)]), // 端点 (2,0.05) 距内部点 10px
    ]
    const { store, tool } = setup({ roads })
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 6, modifiers: {} })
    tool.pointerUp({ x: 400, y: 6, modifiers: {} })
    expect(roadOf(store, 'road_1').points[8]).toBeCloseTo(0.05, 9)
  })

  it('拖**环线节点**：不吸线段（只吸端点）', () => {
    const ring = makeRoad('ring', [n(0, 0), n(1, 0), n(1, 1), n(0, 1)])
    ring.closed = true
    // road_x 的线段在 10px 处，但两个端点都远 → 环线节点不该吸线段
    const roads = [ring, makeRoad('road_x', [n(0.4, 1.05), n(3, 1.05)])]
    const { store, tool } = setup({ roads })
    selectNode(store, 'ring', 2) // (1,1)
    tool.pointerDown({ x: 200, y: 200, modifiers: {} })
    tool.pointerMove({ x: 200, y: 206, modifiers: {} }) // 世界 (1,1.03)
    tool.pointerUp({ x: 200, y: 206, modifiers: {} })
    const pts = roadOf(store, 'ring').points
    expect(pts[2 * 7 + 1]).toBeCloseTo(1.03, 9)
    expect(tool.status().lastDrag?.snap ?? null).toBe(null)
  })

  it('拖**环线节点**去找**端点**：允许（逆向连接）', () => {
    const ring = makeRoad('ring', [n(0, 0), n(1, 0), n(1, 1), n(0, 1)])
    ring.closed = true
    const roads = [ring, makeRoad('road_x', [n(1, 1.05), n(-2, 2)])] // 端点 (1,1.05) 距环线节点 10px
    const { store, tool } = setup({ roads })
    selectNode(store, 'ring', 2)
    tool.pointerDown({ x: 200, y: 200, modifiers: {} })
    tool.pointerMove({ x: 200, y: 206, modifiers: {} })
    tool.pointerUp({ x: 200, y: 206, modifiers: {} })
    const pts = roadOf(store, 'ring').points
    expect(pts[2 * 7 + 1]).toBeCloseTo(1.05, 9) // 吸到 road_x 的端点
    expect(tool.status().lastDrag?.snap?.road).toBe('road_x')
  })

  it('拖**端点**：照常吸附（对照）', () => {
    const roads = [
      makeRoad('road_1', [n(0, 0), n(2, 0)]),
      makeRoad('road_2', [n(2, 0.05), n(2, 2)]), // 端点 (2,0.05)
    ]
    const { store, tool } = setup({ roads })
    selectNode(store, 'road_1', 1)
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 6, modifiers: {} })
    tool.pointerUp({ x: 400, y: 6, modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(pts[8]).toBeCloseTo(0.05, 9) // 吸到 road_2 的端点
  })

  it('拖动中按 Tab：立即关吸附，松开恢复（手势不中断）', () => {
    const { store, tool } = setup()
    store.setSelection({ level: 'feature', entries: [featureEntry('road', 'road_1')], active: featureEntry('road', 'road_1') })
    tool.pointerDown({ x: 100, y: 0, modifiers: {} })
    tool.pointerMove({ x: 140, y: 0, modifiers: {} }) // 拖动已开始
    expect(tool.status().gesture).toBe('move')
    expect(store.getState().snap).toBe(true)
    tool.keyDown({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(false)
    tool.keyUp({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(true)
    tool.pointerUp({ x: 140, y: 0, modifiers: {} })
    expect(tool.status().gesture).toBe(null)
  })

  it('拖动**整条环线**：端点捕获环线**线上任意一点**（逆向）', () => {
    const ring = makeRoad('ring', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)])
    ring.closed = true
    const roads = [ring, makeRoad('stub', [n(2.05, 0.02), n(3, 1)])] // 死路端点 (2.05,0.02)
    const { store, tool } = setup({ roads })
    store.setSelection({ level: 'feature', entries: [featureEntry('road', 'ring')], active: featureEntry('road', 'ring') })
    tool.pointerDown({ x: 100, y: 0, modifiers: {} }) // (0.5,0) 在环线上
    tool.pointerMove({ x: 116, y: 2, modifiers: {} }) // 位移 (0.08,0.01)
    tool.pointerUp({ x: 116, y: 2, modifiers: {} })
    const pts = roadOf(store, 'ring').points
    // 端点被"线上最近点"捕获：stub 端点应落在环线路径上（不要求是环线节点）
    const near = closestPoint(pts, 2.05, 0.02, { closed: true })
    expect(near.dist).toBeLessThan(1e-6)
    expect(roadOf(store, 'ring').closed).toBe(true)
  })
})


describe('Ctrl+Alt：拆分选中的连续线段', () => {
  it('选中一段 → 拆成三条路（起点侧保留原 id）', () => {
    const roads = [makeRoad('road_1', [n(0, 0), n(2, 0), n(4, 0), n(6, 0)])]
    const { store, tool } = setup({ roads })
    const entry = segmentEntry('road', 'road_1', 1)
    store.setSelection({ level: 'sub', entries: [entry], active: entry })
    tool.keyDown({ key: 'Control', modifiers: { ctrl: true } })
    tool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    const out = store.getState().project.roads
    expect(out).toHaveLength(3)
    expect(out[0].id).toBe('road_1')
    expect(tool.status().hint).toContain('已拆分')
    // 拆完选区**留在被切的那一段**（现在是新的一段路），不飘到别的段
    const sel = store.getState().selection
    expect(sel.entries).toHaveLength(1)
    expect(sel.entries[0].type).toBe('segment')
    expect(sel.entries[0].id).toBe(out[1].id)
    expect(sel.entries[0].seg).toBe(0)
  })
})

/* ============================================================
 * B2：status() 的 CSS 光标必须单独一个键（它是字符串，不是屏幕坐标点）
 * ============================================================ */

describe('B2 status · `cursorCss` 是字符串、`cursor` 是屏幕点', () => {
  it('两者不互相覆盖；default 时也是字符串', () => {
    const { tool } = setup({ roads: [makeRoad('road_1', [n(0, 0), n(2, 0)])] })
    const s0 = tool.status()
    expect(typeof s0.cursorCss).toBe('string')
    expect(s0.cursorCss).toBe('default')
    expect(s0.cursor).toBe(null) // 还没移动过 → 没有屏幕点
    tool.pointerMove({ x: 120, y: 80, modifiers: {} })
    const s1 = tool.status()
    expect(typeof s1.cursorCss).toBe('string')
    expect(s1.cursor).toEqual({ x: 120, y: 80 })
    expect(s1.cursorScreen).toEqual({ x: 120, y: 80 })
  })
})
