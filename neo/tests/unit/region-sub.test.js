/**
 * E-5.3（后半）· 地块的**子级**：地址、命中、框选、删点 / 删边、拖角
 *
 * 覆盖定稿 §4 的表格：
 * - 地址新增"环上的边"`region:region_1@k0h1s3`；
 * - 子级命中地块的边 → **边条目**（不再是整条环）；单选一个角时开放手柄；
 * - 框选对地块**落子级**（角 + 边，永不返回 `region:xxx` 整块）；
 * - `Del` 删点 / 删边（= 合并两端点）/ `Alt+Del` 全删；删完**清空选区**（验收 H）。
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import {
  addressIsValid,
  featureEntry,
  formatAddress,
  parseAddress,
  ringEntry,
  ringNodeEntry,
  ringSegmentEntry,
} from '../../src/l4-hit/selection.js'
import { boxTest, hitTest } from '../../src/l4-hit/index.js'
import { moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand, deleteFeaturesCommand } from '../../src/l5-commands/common.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { deleteRegionRingCommand, removeRegionPointsCommand } from '../../src/l5-commands/region.js'
import { splitRegionBySegmentsCommand, splitRegionRingCommand } from '../../src/l5-commands/region-split.js'
import { nodeCount } from '../../src/l0-model/nodes.js'

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 800, height: 600 })

function n(x, y) {
  return [x, y, 0, x, y, x, y]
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
    meta: { name: 'e5-sub', created: 0, modified: 0 },
  }
}

/** 2×2 方块（(0,0)-(2,2)），带一个 0.5..1.5 的洞 */
function squareWithHole() {
  return region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
    holes: [[[n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)].flat()]],
  })
}

function setup(project) {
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
      removeRegionPoints: removeRegionPointsCommand,
      deleteRegionRing: deleteRegionRingCommand,
      splitRegionSegments: splitRegionBySegmentsCommand,
      splitRegionRing: splitRegionRingCommand,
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
  })
  tool.activate()
  return { store, view, tool }
}

const regionOf = (store) => store.getState().project.regions[0]

/* ============================================================
 * 地址：环上的边
 * ============================================================ */

describe('地址 · 环上的边（E-5）', () => {
  it('块上的边 / 洞上的边都能编解码（往返一致）', () => {
    const blockEdge = ringSegmentEntry('region', 'region_1', 0, 3)
    expect(formatAddress(blockEdge)).toBe('region:region_1@k0s3')
    expect(parseAddress('region:region_1@k0s3')).toEqual(blockEdge)

    const holeEdge = ringSegmentEntry('region', 'region_1', 0, 3, 1)
    expect(formatAddress(holeEdge)).toBe('region:region_1@k0h1s3')
    expect(parseAddress('region:region_1@k0h1s3')).toEqual(holeEdge)
  })

  it('副块上的边（`@k2s0`）与道路的段（`@s2`）不打架', () => {
    expect(parseAddress('region:region_1@k2s0')).toMatchObject({ kind: 'region', type: 'segment', ring: 2, seg: 0 })
    expect(parseAddress('road:road_1@s2')).toMatchObject({ kind: 'road', type: 'segment', seg: 2 })
    expect(formatAddress(parseAddress('road:road_1@s2'))).toBe('road:road_1@s2')
  })

  it('addressIsValid：段下标 < 节点数（环恒闭合，段数 = 节点数）', () => {
    const feature = squareWithHole()
    expect(addressIsValid(feature, 'region', ringSegmentEntry('region', 'region_1', 0, 3))).toBe(true)
    expect(addressIsValid(feature, 'region', ringSegmentEntry('region', 'region_1', 0, 4))).toBe(false)
    expect(addressIsValid(feature, 'region', ringSegmentEntry('region', 'region_1', 0, 3, 0))).toBe(true)
    expect(addressIsValid(feature, 'region', ringSegmentEntry('region', 'region_1', 1, 0))).toBe(false) // 只有主块
  })
})

/* ============================================================
 * 命中：边 → 段条目；手柄只在单角选中时出现
 * ============================================================ */

describe('命中 · 地块子级', () => {
  it('点在边上 → 环上的边（带 ring / seg），不是整条环', () => {
    const project = makeProject([squareWithHole()])
    // 顶边 y=0：屏幕 y=0，x=1.0 → 屏幕 200
    const hit = hitTest(project, VIEW, { x: 200, y: -2 }, { level: 'sub' }).hit
    expect(hit.type).toBe('segment')
    expect(hit.entry).toMatchObject({ kind: 'region', id: 'region_1', type: 'segment', ring: 0, seg: 0 })
    expect(formatAddress(hit.entry)).toBe('region:region_1@k0s0')
  })

  it('洞的边 → 带 h 的段条目', () => {
    const project = makeProject([squareWithHole()])
    const hit = hitTest(project, VIEW, { x: 200, y: 100 - 2 }, { level: 'sub' }).hit
    expect(hit.entry).toMatchObject({ type: 'segment', ring: 0, hole: 0, seg: 0 })
    expect(formatAddress(hit.entry)).toBe('region:region_1@k0h0s0')
  })

  it('单选一个角（有手柄）→ 手柄可命中；角点没有手柄就不出 handle', () => {
    const project = makeProject([squareWithHole()])
    // (0,0) 是角点（手柄自指）→ 不该有 handle
    const selection = { level: 'sub', entries: [ringNodeEntry('region', 'region_1', 0, 0)], active: ringNodeEntry('region', 'region_1', 0, 0) }
    const hit = hitTest(project, VIEW, { x: 0, y: 0 }, { level: 'sub', selection }).hit
    expect(hit.type).toBe('node')
  })
})

/* ============================================================
 * 框选：地块落子级（角 + 边）
 * ============================================================ */

describe('框选 · 地块落子级', () => {
  it('框住整块 → 拿到角 + 边（外环 4+4、洞 4+4），**没有** `region:region_1` 整块', () => {
    const project = makeProject([squareWithHole()])
    const rect = { minX: -20, minY: -20, maxX: 420, maxY: 420 }
    const { candidates } = boxTest(project, VIEW, rect)
    const addresses = candidates.map(formatAddress)
    expect(candidates.some((entry) => entry.type === 'feature')).toBe(false)
    // 外环 4 角 + 4 边；洞也在框内 → 再加 4 角 + 4 边
    expect(addresses.filter((address) => /#n/.test(address) && !/h/.test(address))).toHaveLength(4)
    expect(addresses.filter((address) => /@k0s\d/.test(address))).toHaveLength(4)
    expect(addresses.filter((address) => /h0#n/.test(address))).toHaveLength(4)
    expect(addresses.filter((address) => /@k0h0s\d/.test(address))).toHaveLength(4)
  })

  it('只框住一条边 → 只出这条边（和它的两个端点按框内判定）', () => {
    const project = makeProject([squareWithHole()])
    // 只框住顶边中段（屏幕 y -10..10、x 100..300）
    const rect = { minX: 100, minY: -10, maxX: 300, maxY: 10 }
    const { candidates } = boxTest(project, VIEW, rect)
    const addresses = candidates.map(formatAddress)
    expect(addresses).toContain('region:region_1@k0s0')
    expect(addresses).not.toContain('region:region_1@k0s1')
  })
})

/* ============================================================
 * 子级删除：删点 / 删边 / Alt+Del
 * ============================================================ */

describe('子级 Del · 地块', () => {
  it('删一个角 → 环少一个节点，选区清空（验收 H）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringNodeEntry('region', 'region_1', 0, 1)], active: ringNodeEntry('region', 'region_1', 0, 1) })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(nodeCount(regionOf(store).points)).toBe(3)
    expect(store.getState().selection.entries).toHaveLength(0)
  })

  it('删边 = 合并两端点（删这条边的后一个端点）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringSegmentEntry('region', 'region_1', 0, 0)], active: ringSegmentEntry('region', 'region_1', 0, 0) })
    const before = nodeCount(regionOf(store).points)
    tool.keyDown({ key: 'Delete', modifiers: {} })
    const after = regionOf(store)
    expect(nodeCount(after.points)).toBe(before - 1)
    // 删的是 #1（这条边的后一个端点）：剩下的第一个点仍是 (0,0)
    expect(after.points[0]).toBeCloseTo(0, 9)
    expect(after.points[1]).toBeCloseTo(0, 9)
  })

  it('洞上的点 → 洞变小；洞 <3 点 → 洞消失、块还在', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringNodeEntry('region', 'region_1', 0, 0, 0)], active: ringNodeEntry('region', 'region_1', 0, 0, 0) })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(regionOf(store).holes[0][0]).toHaveLength(3 * 7)
    expect(nodeCount(regionOf(store).points)).toBe(4)
  })

  it('Alt+Del（子级）→ 全删这一块（闭合环没有"切断"）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringNodeEntry('region', 'region_1', 0, 1)], active: ringNodeEntry('region', 'region_1', 0, 1) })
    tool.keyDown({ key: 'Delete', modifiers: { alt: true } })
    expect(store.getState().project.regions).toHaveLength(0)
  })

  it('Shift+Del → 删整块（无视粒度）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringSegmentEntry('region', 'region_1', 0, 2)], active: ringSegmentEntry('region', 'region_1', 0, 2) })
    tool.keyDown({ key: 'Delete', modifiers: { shift: true } })
    expect(store.getState().project.regions).toHaveLength(0)
  })

  it('要素级 Del 也删整块（与 Shift+Del 等价）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'feature', entries: [featureEntry('region', 'region_1')], active: featureEntry('region', 'region_1') })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(0)
  })

  it('独立副块（@k1）单独选中后按 Del → 只删该副块，主块与洞不动；Ctrl+Z 一步恢复', () => {
    const multi = region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
      pieces: [[n(4, 0), n(6, 0), n(6, 2), n(4, 2)].flat()],
      holes: [[[n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)].flat()], []],
    })
    const { store, tool } = setup(makeProject([multi]))
    const piece = ringEntry('region', 'region_1', 1)
    store.setSelection({ level: 'sub', entries: [piece], active: piece })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(1)
    expect(regionOf(store).pieces).toBeUndefined()
    expect(regionOf(store).holes).toHaveLength(1)
    expect(store.getState().selection.entries).toHaveLength(0)
    expect(store.storeStats().history.steps).toBe(1)
    store.undo()
    expect(regionOf(store).pieces).toHaveLength(1)
  })

  it('独立主块（@k0）在仍有副块时按 Del → 只删主块，副块晋升为主块', () => {
    const multi = region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
      pieces: [[n(4, 0), n(6, 0), n(6, 2), n(4, 2)].flat()],
    })
    const { store, tool } = setup(makeProject([multi]))
    const main = ringEntry('region', 'region_1', 0)
    store.setSelection({ level: 'sub', entries: [main], active: main })
    tool.keyDown({ key: 'Delete', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(1)
    expect(regionOf(store).points[0]).toBeCloseTo(4, 9)
    expect(regionOf(store).pieces).toBeUndefined()
  })
})

describe('子级 Ctrl+Alt 拆分 · 地块（E5-B7）', () => {
  it('选中连续环边按 Ctrl+Alt → 拆成 2 个独立 Region 并选中两块，Ctrl+Z 一步还原', () => {
    const hex = region('region_1', [n(0, 0), n(2, 0), n(4, 0), n(4, 2), n(2, 2), n(0, 2)], { name: '老城区' })
    const { store, tool } = setup(makeProject([hex]))
    const segs = [ringSegmentEntry('region', 'region_1', 0, 1), ringSegmentEntry('region', 'region_1', 0, 2), ringSegmentEntry('region', 'region_1', 0, 3)]
    store.setSelection({ level: 'sub', entries: segs, active: segs[2] })
    tool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    expect(store.getState().project.regions).toHaveLength(2)
    expect(store.getState().selection.level).toBe('feature')
    expect(store.getState().selection.entries.map((e) => e.id)).toEqual(['region_1', 'region_2'])
    expect(tool.status().hint).toMatch(/拆成 2 个独立地块/)
    expect(store.storeStats().history.steps).toBe(1)
    store.undo()
    expect(store.getState().project.regions).toHaveLength(1)
  })

  it('不连续环边按 Ctrl+Alt → 拒绝并给地块专属提示', () => {
    const hex = region('region_1', [n(0, 0), n(2, 0), n(4, 0), n(4, 2), n(2, 2), n(0, 2)])
    const { store, tool } = setup(makeProject([hex]))
    const segs = [ringSegmentEntry('region', 'region_1', 0, 0), ringSegmentEntry('region', 'region_1', 0, 3)]
    store.setSelection({ level: 'sub', entries: segs, active: segs[1] })
    tool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    expect(store.getState().project.regions).toHaveLength(1)
    expect(tool.status().hint).toMatch(/不连续/)
  })

  it('环形拆分 · 选中独立副块（@k1）按 Ctrl+Alt → 分离成 2 个独立 Region，Ctrl+Z 一步还原', () => {
    const multi = region('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], {
      pieces: [[n(4, 0), n(6, 0), n(6, 2), n(4, 2)].flat()],
    })
    const { store, tool } = setup(makeProject([multi]))
    const piece = ringEntry('region', 'region_1', 1)
    store.setSelection({ level: 'sub', entries: [piece], active: piece })
    tool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    expect(store.getState().project.regions).toHaveLength(2)
    expect(regionOf(store).pieces).toBeUndefined()
    expect(store.getState().selection.entries.map((e) => e.id)).toEqual(['region_1', 'region_2'])
    expect(store.storeStats().history.steps).toBe(1)
    store.undo()
    expect(store.getState().project.regions).toHaveLength(1)
    expect(regionOf(store).pieces).toHaveLength(1)
  })

  it('环形拆分 · 全选洞环所有边按 Ctrl+Alt → 洞变独立 Region 且原洞保留，选中新块', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    const holeSegs = [0, 1, 2, 3].map((seg) => ringSegmentEntry('region', 'region_1', 0, seg, 0))
    store.setSelection({ level: 'sub', entries: holeSegs, active: holeSegs[3] })
    tool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    expect(store.getState().project.regions).toHaveLength(2)
    expect(regionOf(store).holes[0]).toHaveLength(1) // 原洞保留
    expect(store.getState().selection.entries.map((e) => e.id)).toEqual(['region_2'])
    expect(tool.status().hint).toMatch(/洞环拆为独立地块/)
    store.undo()
    expect(store.getState().project.regions).toHaveLength(1)
  })
})

/* ============================================================
 * 拖角 / 拖边
 * ============================================================ */

describe('拖动 · 地块子级', () => {
  it('拖一个角 → 只动这个点（洞不动）', () => {
    const { store, tool } = setup(makeProject([squareWithHole()]))
    store.setSelection({ level: 'sub', entries: [ringNodeEntry('region', 'region_1', 0, 1)], active: ringNodeEntry('region', 'region_1', 0, 1) })
    // #1 = (2,0) → 屏幕 (400,0)；往下拖 20px = 0.1km
    tool.pointerDown({ x: 400, y: 0, modifiers: {} })
    tool.pointerMove({ x: 400, y: 20, modifiers: {} })
    tool.pointerUp({ x: 400, y: 20, modifiers: {} })
    const next = regionOf(store)
    expect(next.points[8]).toBeCloseTo(0.1, 9) // #1.y
    expect(next.points[1]).toBeCloseTo(0, 9) // #0 不动
    expect(next.holes[0][0][1]).toBeCloseTo(0.5, 9) // 洞不动
    expect(store.storeStats().history.steps).toBe(1)
  })
})
