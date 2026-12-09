import { describe, expect, it, vi } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { createPenTool } from '../../src/l4-tools/pen.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { commitDraftCommand } from '../../src/l5-commands/road-draft.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyRoadCommand } from '../../src/l5-commands/road.js'
import {
  deleteNodeCommand,
  insertPointCommand,
  setNodeHandlesCommand,
  setNodeTypeCommand,
} from '../../src/l5-commands/road-nodes.js'
import { dropJunctionMemberCommand } from '../../src/l5-commands/junction.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { deleteFeaturesCommand, moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand } from '../../src/l5-commands/common.js'
import { dematerializeCommand, materializeCommand } from '../../src/l5-commands/virtual.js'
import { featureEntry, nodeEntry } from '../../src/l4-hit/selection.js'
import { findSnapTarget } from '../../src/l4-tools/snap.js'
import { virtualNodes } from '../../src/l4-hit/virtual.js'

/**
 * 2026-12-04 人工验收后的 5 条修复（E-4.1 收尾批次）：
 *
 * 1. A2：组合键的**左键按到空处**也要吞掉右键手势（否则反向松键弹 A4 菜单）；
 * 2. A5：已经是平滑点时再按 `S` 是**幂等**的（不再把手柄方向和长度重造）；
 * 3. 吸附目标必须在**视口可见**范围内（密图不乱吸）；
 * 4. 移动拼接：整条路拖动时端点吸附，**端点↔端点合并**（环线禁止），其余落成虚拟节点；
 * 5. 钢笔：闭合锁定后**不再画橡皮筋**；`Backspace` 退点撤掉（右键退一步已够）。
 *
 * 屏幕口径与其它工具测试一致：scale = 200 px/km，1 px = 0.005 km。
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
    locked: over.locked === true,
    name: '',
    nameCustom: false,
  }
}

function makeProject(roads, extra = {}) {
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
    pins: [],
    junctions: [],
    meta: { name: 'e4-2', created: 0, modified: 0 },
    ...extra,
  }
}

const subSel = (...entries) => ({ level: 'sub', entries, active: entries[entries.length - 1] ?? null })

function selectSetup(roads, extra = {}, selection = { level: 'feature', entries: [], active: null }) {
  const store = createStore({ project: makeProject(roads, extra), storage: null })
  const view = { ...VIEW }
  const onRequestMenu = vi.fn()
  const scene = { items: roads.map((item) => ({ key: `surface:${item.id}:0` })) }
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
      materializeAll: () => ({ id: 'noop', apply: (project) => project }),
      dematerialize: dematerializeCommand,
      dematerializeAll: () => ({ id: 'noop', apply: (project) => project }),
    },
    getView: () => view,
    getScene: () => scene,
    onRequestMenu,
  })
  store.setSelection(selection)
  tool.activate()
  return { store, view, tool, onRequestMenu }
}

const roadOf = (store, id) => store.getState().project.roads.find((item) => item.id === id)

function click(tool, x, y, modifiers = {}) {
  tool.pointerDown({ x, y, modifiers })
  tool.pointerUp({ x, y, modifiers })
}

function penSetup(roads = []) {
  const store = createStore({ project: makeProject(roads), storage: null })
  const view = { ...VIEW }
  const tool = createPenTool({
    ctx: store,
    commands: { commitDraft: commitDraftCommand },
    getView: () => view,
    getScene: () => ({ items: [] }),
  })
  tool.activate()
  return { store, tool }
}

function put(tool, x, y, modifiers = {}) {
  tool.pointerDown({ x, y, modifiers })
  tool.pointerUp({ x, y, modifiers })
}

/* ============================================================
 * 1. A2：组合键左键落空 → 不弹菜单
 * ============================================================ */

const chordRoads = [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])]

describe('A2 组合键（右键按住 + 左键）', () => {
  it('左键压在节点上 → 切一次；两种松键顺序都不弹菜单', () => {
    for (const releaseRightFirst of [false, true]) {
      const { store, tool, onRequestMenu } = selectSetup(
        chordRoads,
        {},
        subSel(nodeEntry('road', 'road_1', 1)),
      )
      tool.pointerDown({ x: 200, y: 0, button: 2, modifiers: {} })
      tool.pointerDown({ x: 200, y: 0, modifiers: {} })
      const pts = roadOf(store, 'road_1').points
      expect(Math.abs(pts[7 + 3] - 1)).toBeGreaterThan(1e-6) // 入向已不再是自身
      if (releaseRightFirst) {
        tool.pointerUp({ x: 200, y: 0, button: 2, modifiers: {} })
        tool.pointerUp({ x: 200, y: 0, modifiers: {} })
      } else {
        tool.pointerUp({ x: 200, y: 0, modifiers: {} })
        tool.pointerUp({ x: 200, y: 0, button: 2, modifiers: {} })
      }
      expect(onRequestMenu).not.toHaveBeenCalled()
    }
  })

  it('左键点在空处（没落在节点上）→ 右键手势作废，照样不弹菜单', () => {
    const { store, tool, onRequestMenu } = selectSetup(
      chordRoads,
      {},
      subSel(nodeEntry('road', 'road_1', 1)),
    )
    const before = JSON.stringify(roadOf(store, 'road_1').points)
    tool.pointerDown({ x: 200, y: 0, button: 2, modifiers: {} })
    tool.pointerDown({ x: 800, y: 600, modifiers: {} }) // 视口内的空处
    tool.pointerUp({ x: 800, y: 600, button: 2, modifiers: {} })
    tool.pointerUp({ x: 800, y: 600, modifiers: {} })
    expect(JSON.stringify(roadOf(store, 'road_1').points)).toBe(before)
    expect(onRequestMenu).not.toHaveBeenCalled()
    expect(tool.status().hint).toContain('没落在节点上')
  })

  it('单独右击仍然弹 A4 菜单（组合键的作废不外溢）', () => {
    const { tool, onRequestMenu } = selectSetup(chordRoads, {}, subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 100, y: 0, button: 2, modifiers: {} })
    tool.pointerUp({ x: 100, y: 0, button: 2, modifiers: {} })
    expect(onRequestMenu).toHaveBeenCalledTimes(1)
  })
})

/* ============================================================
 * 2. A5：平滑点再按 S 幂等
 * ============================================================ */

describe('A5 `S` 的幂等（误触不重造把手）', () => {
  it('平滑点连按两次 S：第二次零改动、无历史步', () => {
    const { store, tool } = selectSetup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])],
      {},
      subSel(nodeEntry('road', 'road_1', 1)),
    )
    tool.keyDown({ key: 's', modifiers: {} })
    const once = JSON.stringify(roadOf(store, 'road_1').points)
    const steps = store.storeStats().history.steps
    tool.keyDown({ key: 's', modifiers: {} })
    expect(JSON.stringify(roadOf(store, 'road_1').points)).toBe(once)
    expect(store.storeStats().history.steps).toBe(steps)
  })

  it('调过手柄方向的平滑点再按 S：方向不被冲回默认', () => {
    const { store, tool } = selectSetup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])],
      {},
      subSel(nodeEntry('road', 'road_1', 1)),
    )
    tool.keyDown({ key: 's', modifiers: {} })
    // 把两侧手柄转个角度（保持共线反向，模拟用户拖过手柄的平滑点）
    store.dispatch(setNodeHandlesCommand('road_1', 1, { ix: 1 - 0.2, iy: -0.2, ox: 1 + 0.2, oy: 0.2 }))
    const custom = JSON.stringify(roadOf(store, 'road_1').points)
    tool.keyDown({ key: 's', modifiers: {} })
    expect(JSON.stringify(roadOf(store, 'road_1').points)).toBe(custom)
  })

  it('角点按 S 仍然生成默认平滑手柄（幂等不外溢）', () => {
    const { store, tool } = selectSetup(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)])],
      {},
      subSel(nodeEntry('road', 'road_1', 1)),
    )
    tool.keyDown({ key: 's', modifiers: {} })
    const pts = roadOf(store, 'road_1').points
    expect(Math.abs(pts[7 + 5] - 1)).toBeGreaterThan(1e-6)
  })
})

/* ============================================================
 * 3. 吸附只认视口内可见的点
 * ============================================================ */

describe('吸附可见性（2026-12-04 硬约束）', () => {
  const roads = [road('road_1', [n(0, 0), n(4, 3)])]

  it('视口内的节点能吸到', () => {
    const target = findSnapTarget(makeProject(roads), VIEW, { x: 800, y: 600 }, {})
    expect(target?.type).toBe('node')
    expect(target?.node).toBe(1)
  })

  it('视口外的节点不吸（即使距离 0 px）', () => {
    const small = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 400, height: 300 })
    // (4,3) 的屏幕坐标是 (800,600)，落在 400×300 之外
    const target = findSnapTarget(makeProject(roads), small, { x: 800, y: 600 }, {})
    expect(target).toBeNull()
  })

  it('线段投影点也要在视口内才算', () => {
    const small = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 400, height: 300 })
    const target = findSnapTarget(makeProject(roads), small, { x: 800, y: 600 }, {})
    expect(target).toBeNull()
  })
})

/* ============================================================
 * 4. 移动拼接：端点 ↔ 端点合并；其余落虚拟节点
 * ============================================================ */

describe('移动拼接（整条路拖动 + 端点吸附）', () => {
  const twoRoads = () => [
    road('road_1', [n(0, 0), n(1, 0)]),
    road('road_2', [n(2, 0), n(3, 0)]),
  ]

  it('端点吸到另一个端点 → 合并成一条（3 个节点）', () => {
    const { store, tool } = selectSetup(twoRoads(), {}, subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 0, modifiers: {} }) // road_1 的末端 (1,0) → (2,0)
    tool.pointerUp({ x: 400, y: 0, modifiers: {} })
    const roads = store.getState().project.roads
    expect(roads).toHaveLength(1)
    expect(nodeCount(roads[0].points)).toBe(3)
  })

  it('端点吸到线段中间 → 不合并，落成虚拟节点', () => {
    const roads = [
      road('road_1', [n(0, 0), n(1, 0)]),
      road('road_2', [n(2, -1), n(2, 1)]), // 垂直于 road_1，端点落进去就是"段中落点"
    ]
    const { store, tool } = selectSetup(roads, {}, subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 0, modifiers: {} }) // 末端 (1,0) → (2,0)：road_2 的段中
    tool.pointerUp({ x: 400, y: 0, modifiers: {} })
    const project = store.getState().project
    expect(project.roads).toHaveLength(2)
    const moved = project.roads.find((item) => item.id === 'road_1')
    expect(moved.points[7]).toBeCloseTo(2, 6)
    expect(moved.points[8]).toBeCloseTo(0, 6)
    // 落点成为 road_2 的虚拟节点（road_1 这侧是已有真实节点 → existing）
    const clusters = virtualNodes(project)
    expect(clusters.length).toBe(1)
    expect(clusters[0].x).toBeCloseTo(2, 6)
    expect(clusters[0].y).toBeCloseTo(0, 6)
    expect(clusters[0].members.map((member) => member.road)).toContain('road_2')
  })

  it('环线不参与点对点合并（拖到端点也只落成虚拟节点）', () => {
    const roads = [
      road('road_ring', [n(0, 0), n(1, 1), n(2, 0)], { closed: true }),
      road('road_2', [n(1, 2), n(1, 3)]),
    ]
    const { store, tool } = selectSetup(roads, {}, subSel(featureEntry('road', 'road_ring')))
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    tool.pointerMove({ x: 200, y: 400, modifiers: {} })
    tool.pointerUp({ x: 200, y: 400, modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(2)
  })

  it('合并两条 lanes 不同的路：采用数字小的那条，并在状态栏说明', () => {
    const b = road('road_2', [n(2, 0), n(3, 0)])
    b.lanes = { count: 4, divided: true, separator: 2 }
    b.style = { width: 3.25, step: 2.75, fill: '#F2F2F2', stroke: '#000000' }
    const roads = [road('road_1', [n(0, 0), n(1, 0)]), b]
    const { store, tool } = selectSetup(roads, {}, subSel(featureEntry('road', 'road_1')))
    tool.pointerDown({ x: 200, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 0, modifiers: {} })
    tool.pointerUp({ x: 400, y: 0, modifiers: {} })
    const merged = store.getState().project.roads[0]
    expect(merged.lanes.count).toBe(1) // 数字小的那条（road_1）胜
    expect(tool.status().hint).toContain('车道')
  })
})

/* ============================================================
 * 5. 钢笔：闭合后无橡皮筋；Backspace 撤掉
 * ============================================================ */

describe('钢笔收尾（闭合后无橡皮筋 / 撤掉 Backspace）', () => {
  const draftPathNodes = (tool) => {
    const item = tool.overlay().find((entry) => entry.key === 'deco:draft')
    return item ? item.geometry.points.length / 7 : 0
  }

  it('闭合锁定后移动鼠标：预览路径不再增加一个点', () => {
    const { tool } = penSetup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 200, 200)
    put(tool, 100, 100) // 吸回起点 → 锁定
    const locked = draftPathNodes(tool)
    tool.pointerMove({ x: 700, y: 600, modifiers: {} })
    expect(draftPathNodes(tool)).toBe(locked)
  })

  it('未闭合时仍然有橡皮筋（只在闭合后禁止）', () => {
    const { tool } = penSetup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    tool.pointerMove({ x: 400, y: 300, modifiers: {} })
    expect(draftPathNodes(tool)).toBe(3)
  })

  it('Backspace 不再退点；右键仍退一步', () => {
    const { tool } = penSetup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    const before = draftPathNodes(tool)
    tool.keyDown({ key: 'Backspace', modifiers: {} })
    expect(draftPathNodes(tool)).toBe(before)
    tool.pointerDown({ x: 900, y: 650, button: 2, modifiers: {} })
    expect(draftPathNodes(tool)).toBe(before - 1)
  })
})
