import { describe, expect, it } from 'vitest'
import { PROJECT_VERSION, createEmptyProject, migrate, projectStats } from '../../src/l0-model/schema.js'
import { insertPointCommand, deleteNodeCommand } from '../../src/l5-commands/road-nodes.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyRoadCommand, splitRoadCommand } from '../../src/l5-commands/road.js'
import { pinsForRoad } from '../../src/l5-commands/pins.js'

/**
 * E-4.1 · P5 `Project.pins`（存档 v6 / D22）+ 下标同步
 *
 * pin = `{road, node, t}`：`X` 插出来的单点 provenance。它不渲染、不命中，
 * 但**必须像 junction 一样跟着结构编辑搬 `node` 下标**（插点 / 删点 / 拆分 / 合并 / 反转）。
 */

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

function project(roads, pins = []) {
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
    junctions: [],
    pins,
    meta: { name: 'e4-1-pins', created: 0, modified: 0 },
  }
}

const apply = (command, p) => command.apply(p)

describe('P5 存档 v7：pins 迁移', () => {
  it('空工程是当前版本（v9）且 pins = []', () => {
    const empty = createEmptyProject({ name: 'x' })
    expect(PROJECT_VERSION).toBe(9)
    expect(empty.version).toBe(PROJECT_VERSION)
    expect(empty.pins).toEqual([])
    expect(projectStats(empty).pins).toBe(0)
  })

  it('缺 pins 的存档 migrate → 补 pins []、junctions 原样保留', () => {
    const raw = {
      version: 7,
      crs: { type: 'local', scale: 1 },
      extent: { width: 10, height: 10 },
      roads: [road('road_1', [n(0, 0), n(2, 0)])],
      regions: [],
      rails: [],
      pois: [],
      texts: [],
      styles: [],
      basemaps: [],
      junctions: [{ id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_1', node: 1 }], inserted: [] }],
      meta: { name: 'v7', created: 0, modified: 0 },
    }
    const out = migrate(raw)
    expect(out.version).toBe(PROJECT_VERSION)
    expect(out.pins).toEqual([])
    expect(out.junctions).toHaveLength(1)
  })

  it('坏 pin / 悬空 pin 在迁移时剔除并计数', () => {
    const raw = {
      ...project([road('road_1', [n(0, 0), n(2, 0)])]),
      version: 7,
      pins: [{ road: 'road_1', node: 1, t: 0.5 }, { road: 'road_9', node: 0, t: 0.5 }, { nope: true }],
    }
    const out = migrate(raw)
    expect(out.pins).toEqual([{ road: 'road_1', node: 1, t: 0.5 }])
  })
})

describe('P5 下标同步：插点 / 删点 / 反转 / 拆分 / 合并', () => {
  it('插点在 pin 之前 → node +1；t 不变', () => {
    const p = project([road('road_1', [n(0, 0), n(2, 0)])], [{ road: 'road_1', node: 1, t: 0.5 }])
    const out = apply(insertPointCommand('road_1', 0, 0.25), p)
    expect(pinsForRoad(out, 'road_1')).toEqual([{ road: 'road_1', node: 2, t: 0.5 }])
  })

  it('删点：指向它 → 删 pin；在它之后 → -1', () => {
    const base = [road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])]
    const dropped = apply(deleteNodeCommand('road_1', 1), project(base, [{ road: 'road_1', node: 1, t: 0.5 }]))
    expect(dropped.pins).toEqual([])

    const shifted = apply(deleteNodeCommand('road_1', 1), project(base, [{ road: 'road_1', node: 3, t: 0.5 }]))
    expect(shifted.pins).toEqual([{ road: 'road_1', node: 2, t: 0.5 }])
  })

  it('反转：node → n-1-node、t → 1-t', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])], [{ road: 'road_1', node: 1, t: 0.25 }])
    const out = apply(reverseRoadCommand('road_1'), p)
    expect(out.pins).toEqual([{ road: 'road_1', node: 1, t: 0.75 }])
  })

  it('拆分：右半的 pin 换新 id、下标 -(at+1)', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])], [{ road: 'road_1', node: 3, t: 0.5 }])
    const out = apply(splitRoadCommand('road_1', 1), p)
    const right = out.roads.find((item) => item.id !== 'road_1')
    expect(out.roads).toHaveLength(2)
    expect(out.pins).toEqual([{ road: right.id, node: 1, t: 0.5 }])
  })

  it('合并：被并入那条的 pin 改成小 id、下标 +(nA-1)', () => {
    const p = project(
      [road('road_1', [n(0, 0), n(1, 0), n(2, 0)]), road('road_2', [n(2, 0), n(3, 0), n(4, 0)])],
      [{ road: 'road_2', node: 2, t: 0.5 }],
    )
    const out = apply(mergeRoadsCommand('road_1', 'road_2'), p)
    expect(out.roads).toHaveLength(1)
    expect(out.roads[0].id).toBe('road_1')
    expect(out.pins).toEqual([{ road: 'road_1', node: 4, t: 0.5 }])
  })

  it('简化删点：pin 下标重映射；指向被删点的 pin 丢弃（D27）', () => {
    const p = project([road('road_1', [n(0, 0), n(1, 0), n(2, 0), n(3, 0)])], [{ road: 'road_1', node: 2, t: 0.5 }])
    const out = apply(simplifyRoadCommand('road_1', 1), p) // 删 #1
    expect(out.roads[0].points.length / 7).toBe(3)
    expect(out.pins).toEqual([{ road: 'road_1', node: 1, t: 0.5 }])

    const out2 = apply(simplifyRoadCommand('road_1', 2), p) // 删 pin 所在的那个点
    expect(out2.pins).toEqual([])
  })
})
