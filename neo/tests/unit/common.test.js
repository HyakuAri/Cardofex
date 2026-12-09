import { describe, expect, it } from 'vitest'
import { deleteFeatures, moveFeatures, moveNodes } from '../../src/l5-commands/common.js'

/**
 * E-3 通用命令测试（移动 / 删除；规范 §6.1、§10.0）
 *
 * 只测**纯函数**：对象身份（无变化返回同一对象）、手柄跟着搬、锁定跳过、区域 pieces/holes 一起搬。
 */

function nodes(list) {
  return list.flat()
}

function road(id, list, over = {}) {
  return {
    id,
    points: nodes(list),
    closed: false,
    locked: over.locked === true,
    visible: true,
    spans: [],
    styleRanges: [],
  }
}

function makeProject() {
  return {
    version: 7,
    roads: [road('road_1', [[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 1, 0]]), road('road_2', [[0, 1, 0, 0, 1, 0, 1], [1, 1, 0, 1, 1, 1, 1]], { locked: true })],
    regions: [
      {
        id: 'region_1',
        points: nodes([[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 1, 0], [1, 1, 0, 1, 1, 1, 1]]),
        pieces: [nodes([[2, 0, 0, 2, 0, 2, 0], [3, 0, 0, 3, 0, 3, 0], [3, 1, 0, 3, 1, 3, 1]])],
        holes: [[nodes([[0.2, 0.2, 0, 0.2, 0.2, 0.2, 0.2], [0.4, 0.2, 0, 0.4, 0.2, 0.4, 0.2], [0.4, 0.4, 0, 0.4, 0.4, 0.4, 0.4]])], []],
        locked: false,
        visible: true,
      },
    ],
    rails: [],
    pois: [{ id: 'poi_1', x: 0.5, y: 0.5, visible: true, locked: false }],
    texts: [{ id: 'text_1', x: 0.25, y: 0.25, visible: true, locked: false }],
    basemaps: [{ id: 'bm_1', x: 0, y: 0, worldWidth: 2, worldHeight: 1, visible: true, locked: false }],
    styles: [],
    poiIcons: [],
    meta: { name: 'e3-common', created: 0, modified: 0 },
  }
}

describe('moveFeatures：要素级平移', () => {
  it('道路连手柄一起搬（手柄是绝对坐标）', () => {
    const project = makeProject()
    const next = moveFeatures(project, ['road_1'], 0.5, 0.25)
    const points = next.roads[0].points
    expect(points.slice(0, 7)).toEqual([0.5, 0.25, 0, 0.5, 0.25, 0.5, 0.25])
    expect(next.roads[0].points.slice(7, 14)).toEqual([1.5, 0.25, 0, 1.5, 0.25, 1.5, 0.25])
    expect(next).not.toBe(project)
  })

  it('区域连 pieces 与 holes 一起搬', () => {
    const project = makeProject()
    const next = moveFeatures(project, ['region_1'], 1, 2)
    expect(next.regions[0].points[0]).toBe(1)
    expect(next.regions[0].points[1]).toBe(2)
    expect(next.regions[0].pieces[0][0]).toBe(3)
    expect(next.regions[0].holes[0][0][0]).toBe(1.2)
    expect(next.regions[0].holes[0][0][1]).toBe(2.2)
  })

  it('POI / 文字 / 底图只搬锚点（底图不动 worldWidth）', () => {
    const project = makeProject()
    const next = moveFeatures(project, ['poi_1', 'text_1', 'bm_1'], 1, 1)
    expect(next.pois[0]).toMatchObject({ x: 1.5, y: 1.5 })
    expect(next.texts[0]).toMatchObject({ x: 1.25, y: 1.25 })
    expect(next.basemaps[0]).toMatchObject({ x: 1, y: 1, worldWidth: 2, worldHeight: 1 })
  })

  it('锁定要素跳过；一条都动不了时返回入参本身（不落历史）', () => {
    const project = makeProject()
    expect(moveFeatures(project, ['road_2'], 1, 0)).toBe(project)
    const mixed = moveFeatures(project, ['road_1', 'road_2'], 1, 0)
    expect(mixed.roads[0].points[0]).toBe(1)
    expect(mixed.roads[1]).toBe(project.roads[1]) // 锁定那条共享原对象
  })

  it('零位移 / 空 id 集合 → 原对象', () => {
    const project = makeProject()
    expect(moveFeatures(project, ['road_1'], 0, 0)).toBe(project)
    expect(moveFeatures(project, [], 1, 1)).toBe(project)
    expect(moveFeatures(project, ['不存在'], 1, 1)).toBe(project)
  })
})

describe('moveNodes：子级节点平移', () => {
  it('只动指定节点（连手柄），其它节点不动', () => {
    const project = makeProject()
    const next = moveNodes(project, [{ kind: 'road', id: 'road_1', node: 1 }], 0.5, 0)
    expect(next.roads[0].points.slice(0, 7)).toEqual([0, 0, 0, 0, 0, 0, 0])
    expect(next.roads[0].points.slice(7, 14)).toEqual([1.5, 0, 0, 1.5, 0, 1.5, 0])
  })

  it('区域块上的节点 / 洞上的节点都能动', () => {
    const project = makeProject()
    const block = moveNodes(project, [{ kind: 'region', id: 'region_1', ring: 0, hole: null, node: 1 }], 0, 0.5)
    expect(block.regions[0].points[8]).toBe(0.5) // node 1 的 y

    const hole = moveNodes(project, [{ kind: 'region', id: 'region_1', ring: 0, hole: 0, node: 0 }], 0.1, 0)
    expect(hole.regions[0].holes[0][0][0]).toBeCloseTo(0.3, 12)
  })

  it('共享节点组成员一起传时两条路都动', () => {
    const project = makeProject()
    const next = moveNodes(
      project,
      [
        { kind: 'road', id: 'road_1', node: 0 },
        { kind: 'road', id: 'road_2', node: 0 },
      ],
      0.5,
      0.5,
    )
    expect(next.roads[0].points[0]).toBe(0.5)
    // road_2 是锁定的 → 不动
    expect(next.roads[1].points[0]).toBe(0)
  })

  it('锁定要素跳过；重复条目只搬一次', () => {
    const project = makeProject()
    expect(moveNodes(project, [{ kind: 'road', id: 'road_2', node: 0 }], 1, 1)).toBe(project)
    const once = moveNodes(
      project,
      [
        { kind: 'road', id: 'road_1', node: 0 },
        { kind: 'road', id: 'road_1', node: 0 },
      ],
      0.5,
      0,
    )
    expect(once.roads[0].points[0]).toBe(0.5)
  })
})

describe('deleteFeatures：整条要素删除', () => {
  it('跨数组按 id 删除，其余对象共享', () => {
    const project = makeProject()
    const next = deleteFeatures(project, ['road_1', 'poi_1', 'region_1'])
    expect(next.roads.map((r) => r.id)).toEqual(['road_2'])
    expect(next.pois).toEqual([])
    expect(next.regions).toEqual([])
    expect(next.roads[0]).toBe(project.roads[1])
    expect(next.texts).toBe(project.texts)
  })

  it('没删到东西时返回原对象', () => {
    const project = makeProject()
    expect(deleteFeatures(project, ['不存在'])).toBe(project)
    expect(deleteFeatures(project, [])).toBe(project)
  })
})
