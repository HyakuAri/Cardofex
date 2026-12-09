/**
 * E-5 收尾 · **node-edit 的地块分支**（D35.7 + D36）
 *
 * 覆盖（地块与道路按 `entry.kind` 分流后的四条行为）：
 * - 右键菜单：地块只有 **添加节点 / 简化** 两项（没有「反转方向」），文案带 `@k0` / `t`；
 * - **简化 = 删光标那一个点**（D36）：一次一个、不看误差；3 点环再删 → 整块删除；
 * - `S` / `C` 切点型（走 `setRegionNodeType`；`C` 幂等）；
 * - 拖手柄（走 `setRegionNodeHandles`，B2 两侧等长反向）；
 * - 右键 + `Alt` 删 6px 内最近的角（全工程取近的，道路与地块共用一套半径）。
 *
 * 与 `region-sub.test.js` 的分工：那份测**子级选择 / 命中 / 框选 / Del**，
 * 这份测**节点编辑控制器**（右键面 + 键盘 + 手柄拖动）。
 *
 * scale = 200 px/km。
 */

import { describe, expect, it, vi } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { featureEntry, ringNodeEntry } from '../../src/l4-hit/selection.js'
import { moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand, deleteFeaturesCommand } from '../../src/l5-commands/common.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import {
  insertRegionPointCommand,
  removeRegionPointsCommand,
  setRegionNodeHandlesCommand,
  setRegionNodeTypeCommand,
} from '../../src/l5-commands/region.js'
import { nodeCount } from '../../src/l0-model/nodes.js'

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 800, height: 600 })

function n(x, y, hx = 0, hy = 0) {
  return [x, y, 0, x - hx, y - hy, x + hx, y + hy]
}

function region(id, points, over = {}) {
  return { id, type: 'land', points: points.flat(), fill: '#F1F3F9', opacity: 1, visible: true, locked: false, name: '', ...over }
}

function makeProject(regions) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: [],
    regions,
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'e5-node-edit', created: 0, modified: 0 },
  }
}

/** 2×2 方块：(0,0) (2,0) (2,2) (0,2) → 屏幕 (0,0) (400,0) (400,400) (0,400) */
function square() {
  return region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)])
}

/** 方块 + 一个 0.5..1.5 的洞（洞的第 0 角在屏幕 (100,100)） */
function squareWithHole() {
  return region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
    holes: [[[n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)].flat()]],
  })
}

function setup(project, selection = null) {
  const store = createStore({ project, storage: null })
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
      removeRegionPoints: removeRegionPointsCommand,
      insertRegionPoint: insertRegionPointCommand,
      setRegionHandles: setRegionNodeHandlesCommand,
      setRegionNodeType: setRegionNodeTypeCommand,
      mergeRoads: () => ({ id: 'noop', apply: (p) => p }),
      reverseRoad: () => ({ id: 'noop', apply: (p) => p }),
      simplifyRoad: () => ({ id: 'noop', apply: (p) => p }),
      simplifyBlockedReason: () => null,
      splitSegments: () => ({ id: 'noop', apply: (p) => p }),
      insertPoint: () => ({ id: 'noop', apply: (p) => p }),
      deleteNode: () => ({ id: 'noop', apply: (p) => p }),
      setHandles: () => ({ id: 'noop', apply: (p) => p }),
      setNodeType: () => ({ id: 'noop', apply: (p) => p }),
      detachJunction: () => ({ id: 'noop', apply: (p) => p }),
      materialize: () => ({ id: 'noop', apply: (p) => p }),
      materializeAll: () => ({ id: 'noop', apply: (p) => p }),
      dematerialize: () => ({ id: 'noop', apply: (p) => p }),
      dematerializeAll: () => ({ id: 'noop', apply: (p) => p }),
    },
    getView: () => view,
    getScene: () => null,
    onRequestMenu,
  })
  tool.activate()
  if (selection) store.setSelection(selection)
  return { store, view, tool, onRequestMenu }
}

const regionOf = (store) => store.getState().project.regions[0]
const ringNode = (index, ring = 0, hole = null) => ringNodeEntry('region', 'region_1', ring, index, hole)
const subSel = (...entries) => ({ level: 'sub', entries, active: entries[entries.length - 1] ?? null })

function openMenu(tool, x, y, extra = {}) {
  tool.pointerDown({ x, y, button: 2, modifiers: extra.modifiers ?? {} })
  tool.pointerUp({ x, y, button: 2, modifiers: extra.modifiers ?? {} })
}

/* ============================================================
 * 右键菜单：地块两项
 * ============================================================ */

describe('右键菜单 · 地块只有 添加节点 / 简化', () => {
  it('选中地块后在边上右键 → 两项（没有反转方向）；"添加节点"真的插点', () => {
    const { store, tool, onRequestMenu } = setup(makeProject([square()]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 200, 3) // 顶边 y=0 附近（x=1.0），离四角都远
    expect(onRequestMenu).toHaveBeenCalledTimes(1)
    const { items } = onRequestMenu.mock.calls[0][0]
    expect(items.map((item) => item.id)).toEqual(['add-node', 'simplify'])
    expect(items[0].label).toContain('@k0')
    expect(items[0].label).toContain('t=0.50')

    items[0].run()
    const points = regionOf(store).points
    expect(nodeCount(points)).toBe(5)
    expect(points[1 * 7]).toBeCloseTo(1, 9) // 新点 = (1,0)
    expect(store.storeStats().history.steps).toBe(1)
    expect(tool.status().hint).toContain('已插点')
  })

  it('光标压在角上 → 不提供"添加节点"，"简化"指向第 1 点并只删这一个', () => {
    const { store, tool, onRequestMenu } = setup(makeProject([square()]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 400, 0) // 第 1 个角 (2,0)
    const { items } = onRequestMenu.mock.calls[0][0]
    expect(items.map((item) => item.id)).toEqual(['simplify'])
    expect(items[0].label).toContain('第 1 点')

    items[0].run()
    const points = regionOf(store).points
    expect(nodeCount(points)).toBe(3)
    expect(points[0]).toBeCloseTo(0, 9) // 第 0 角不动
    expect(store.storeStats().history.steps).toBe(1)
    expect(tool.status().hint).toContain('已简化')
  })

  it('光标不在角上（6px 外）→ 简化只提示，不动数据、不落历史步', () => {
    const { store, tool, onRequestMenu } = setup(makeProject([square()]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 200, 0) // 顶边中点：离 0 / 400 两个角各 200px
    const before = store.getState().project
    const { items } = onRequestMenu.mock.calls[0][0]
    expect(items.find((item) => item.id === 'simplify').label).toContain('光标放在')
    items.find((item) => item.id === 'simplify').run()
    expect(store.getState().project).toBe(before)
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('洞上的边也能插点（菜单文案带 h0）', () => {
    const { store, tool, onRequestMenu } = setup(makeProject([squareWithHole()]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 200, 100) // 洞的顶边 y=0.5 → 屏幕 100，x=1.0
    const { items } = onRequestMenu.mock.calls[0][0]
    const add = items.find((item) => item.id === 'add-node')
    expect(add.label).toContain('@k0h0')
    add.run()
    expect(nodeCount(regionOf(store).holes[0][0])).toBe(5)
    expect(nodeCount(regionOf(store).points)).toBe(4) // 主块不动
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('没有选中任何东西 → 不弹菜单，提示"先选中一条路或一块地"', () => {
    const { tool, onRequestMenu } = setup(makeProject([square()]))
    openMenu(tool, 200, 3)
    expect(onRequestMenu).not.toHaveBeenCalled()
    expect(tool.status().hint).toContain('先选中一条路或一块地')
  })
})

/* ============================================================
 * 简化 = 删一个点（D36）
 * ============================================================ */

describe('简化 · D36「删光标那一个点」', () => {
  it('6 点环删第 2 点 → 5 点（共线冗余点不被一起清掉）', () => {
    const noisy = region('region_1', [
      n(0, 0),
      n(1, 0),
      n(2, 0),
      n(2, 1),
      n(2, 2),
      n(0, 2),
    ])
    const { store, tool, onRequestMenu } = setup(makeProject([noisy]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 400, 0) // 第 2 点 = (2,0) → 屏幕 (400,0)
    const simplify = onRequestMenu.mock.calls[0][0].items.find((item) => item.id === 'simplify')
    expect(simplify.label).toContain('第 2 点')
    simplify.run()
    const points = regionOf(store).points
    expect(nodeCount(points)).toBe(5)
    const xs = Array.from({ length: 5 }, (_, k) => points[k * 7])
    expect(xs).toEqual([0, 1, 2, 2, 0])
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('3 点环再简化一次 → 整块删除（提示写明）；可撤销', () => {
    const tri = region('region_1', [n(0, 0), n(2, 0), n(0, 2)])
    const { store, tool, onRequestMenu } = setup(makeProject([tri]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 400, 0)
    onRequestMenu.mock.calls[0][0].items.find((item) => item.id === 'simplify').run()
    expect(store.getState().project.regions).toHaveLength(0)
    expect(tool.status().hint).toContain('整块已删除')
    expect(store.undo().ok).toBe(true)
    expect(store.getState().project.regions).toHaveLength(1)
  })

  it('洞只有 3 点 → 删一个角 → 洞消失、块还在（提示"已填回"）', () => {
    const project = region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
      holes: [[[n(0.5, 0.5), n(1.5, 0.5), n(1, 1)].flat()]],
    })
    const { store, tool, onRequestMenu } = setup(makeProject([project]), subSel(featureEntry('region', 'region_1')))
    openMenu(tool, 100, 100) // 洞的第 0 角 (0.5,0.5)
    onRequestMenu.mock.calls[0][0].items.find((item) => item.id === 'simplify').run()
    const after = regionOf(store)
    expect(after.holes).toBeUndefined()
    expect(nodeCount(after.points)).toBe(4)
    expect(tool.status().hint).toContain('已填回')
  })
})

/* ============================================================
 * S / C 切点型
 * ============================================================ */

describe('`S` / `C` · 地块上的点型', () => {
  it('S → 平滑（造出把手）；C → 角点；再 C 幂等（0 步）', () => {
    const { store, tool } = setup(makeProject([square()]), subSel(ringNode(1)))
    tool.keyDown({ key: 's', modifiers: {} })
    let points = regionOf(store).points
    expect(Math.abs(points[7 + 3] - points[7])).toBeGreaterThan(1e-6) // 入向把手不再是自身
    expect(store.storeStats().history.steps).toBe(1)

    tool.keyDown({ key: 'c', modifiers: {} })
    points = regionOf(store).points
    expect([points[7 + 3], points[7 + 5]]).toEqual([points[7], points[7]])
    expect(store.storeStats().history.steps).toBe(2)

    const after = store.getState().project
    tool.keyDown({ key: 'c', modifiers: {} })
    expect(store.getState().project).toBe(after)
    expect(store.storeStats().history.steps).toBe(2)
  })

  it('洞上的点也按自己的环取邻居（`holes[0][0]` 的手柄跟着变）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]), subSel(ringNode(0, 0, 0)))
    tool.keyDown({ key: 's', modifiers: {} })
    const hole = regionOf(store).holes[0][0]
    expect(Math.abs(hole[3] - hole[0]) + Math.abs(hole[4] - hole[1])).toBeGreaterThan(1e-6)
    expect(nodeCount(regionOf(store).points)).toBe(4) // 主块不动
  })
})

/* ============================================================
 * 拖手柄
 * ============================================================ */

describe('拖手柄 · 地块（B2 两侧等长反向）', () => {
  it('单选一个角 → 拖出手柄；对称写入同一条环', () => {
    const curved = region('region_1', [
      n(0, 0),
      n(1, 0, 0.4, 0.2), // 出向 (1.4,0.2) → 屏幕 (280,40)
      n(2, 0),
      n(2, 2),
      n(0, 2),
    ])
    const { store, tool } = setup(makeProject([curved]), subSel(ringNode(1)))
    tool.pointerDown({ x: 280, y: 40, modifiers: {} })
    tool.pointerMove({ x: 300, y: 40, modifiers: {} })
    tool.pointerUp({ x: 300, y: 40, modifiers: {} })
    const points = regionOf(store).points
    expect(points[7 + 5]).toBeCloseTo(1.5, 6) // 出向 x：1.4 + 20px/200
    expect(points[7 + 6]).toBeCloseTo(0.2, 6)
    expect(points[7 + 3]).toBeCloseTo(0.5, 6) // 入向 = 点 − 出向偏移
    expect(points[7 + 4]).toBeCloseTo(-0.2, 6)
    expect(store.storeStats().history.steps).toBe(1)
  })
})

/* ============================================================
 * 右键 + Alt 删点
 * ============================================================ */

describe('右键 + Alt · 删 6px 内最近的地块角', () => {
  it('删方块的一个角 → 4 → 3 点；落 1 步历史', () => {
    const { store, tool } = setup(makeProject([square()]))
    tool.pointerDown({ x: 400, y: 0, button: 2, modifiers: { alt: true } })
    tool.pointerUp({ x: 400, y: 0, button: 2, modifiers: { alt: true } })
    expect(nodeCount(regionOf(store).points)).toBe(3)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('距离超过 6px → 什么都不删，只给提示', () => {
    const { store, tool } = setup(makeProject([square()]))
    const before = store.getState().project
    tool.pointerDown({ x: 200, y: 0, button: 2, modifiers: { alt: true } })
    tool.pointerUp({ x: 200, y: 0, button: 2, modifiers: { alt: true } })
    expect(store.getState().project).toBe(before)
    expect(tool.status().hint).toContain('6px 内没有节点')
  })
})
