import { describe, expect, it } from 'vitest'
import {
  addElement,
  bboxOfElement,
  buildIndex,
  candidatesAt,
  indexStats,
  itemOf,
  removeById,
  searchBounds,
  searchPoint,
} from '../../src/l0-spatial/index.js'

/** [x,y,z,ix,iy,ox,oy] → stride 7 */
function nodes(list) {
  return list.flat()
}

/** 一条直线路：(0,0)→(1,0) */
const LINE = nodes([
  [0, 0, 0, 0, 0, 0, 0],
  [1, 0, 0, 1, 0, 1, 0],
])

/** 一条曲线路：手柄把包围盒撑到 y=1（凸包，曲线不会漏） */
const CURVE = nodes([
  [0, 0, 0, 0, 0, 0, 1],
  [1, 0, 0, 1, 1, 1, 0],
])

const PROJECT = {
  roads: [
    { id: 'road_1', points: LINE },
    { id: 'road_2', points: CURVE },
  ],
  regions: [
    {
      id: 'region_1',
      points: nodes([[10, 10, 0, 0, 0, 0, 0], [12, 10, 0, 0, 0, 0, 0], [12, 12, 0, 0, 0, 0, 0]]),
      pieces: [nodes([[20, 20, 0, 0, 0, 0, 0], [21, 20, 0, 0, 0, 0, 0], [21, 21, 0, 0, 0, 0, 0]])],
    },
  ],
  rails: [{ id: 'rail_1', points: LINE }],
  pois: [{ id: 'poi_1', x: 5, y: 5 }, { id: 'poi_bad', x: NaN, y: 0 }],
  texts: [{ id: 'text_1', x: -3, y: 4 }],
}

describe('包围盒（各类要素）', () => {
  it('道路用控制点凸包（曲线不会漏）', () => {
    const box = bboxOfElement('roads', { points: CURVE })
    expect(box).toEqual({ minX: 0, minY: 0, maxX: 1, maxY: 1 })
  })

  it('区域含副块；POI/文字是点盒', () => {
    expect(bboxOfElement('regions', PROJECT.regions[0])).toEqual({ minX: 10, minY: 10, maxX: 21, maxY: 21 })
    expect(bboxOfElement('pois', { x: 3, y: 4 })).toEqual({ minX: 3, minY: 4, maxX: 3, maxY: 4 })
    expect(bboxOfElement('pois', { x: NaN, y: 4 })).toBeNull()
    expect(bboxOfElement('unknown', {})).toBeNull()
  })

  it('itemOf 带 id/kind；算不出盒子返回 null', () => {
    expect(itemOf('roads', { id: 'road_9', points: LINE })).toMatchObject({ id: 'road_9', kind: 'roads' })
    expect(itemOf('roads', { id: 'road_9', points: [] })).toBeNull()
  })
})

describe('建索引与查询', () => {
  it('buildIndex 全量：6 条（坏 POI 被跳过），按类计数正确', () => {
    const index = buildIndex(PROJECT)
    const stats = indexStats(index)
    expect(stats.size).toBe(6)
    expect(stats.byKind).toEqual({ roads: 2, regions: 1, rails: 1, pois: 1, texts: 1 })
  })

  it('只索引指定类别', () => {
    const index = buildIndex(PROJECT, { kinds: ['roads'] })
    expect(indexStats(index).size).toBe(2)
    expect(indexStats(index).byKind.regions).toBe(0)
  })

  it('矩形查询：命中的是相交的要素（铁路与道路共用同一条几何，所以都在）', () => {
    const index = buildIndex(PROJECT)
    const hits = searchBounds(index, { minX: 0.2, minY: -0.1, maxX: 0.4, maxY: 0.2 })
    expect(hits.map((h) => h.id).sort()).toEqual(['rail_1', 'road_1', 'road_2'])
    expect(searchBounds(index, { minX: 5, minY: 5, maxX: 5, maxY: 5 }).map((h) => h.id)).toEqual(['poi_1'])
  })

  it('pad 生效（预渲染边距 / 命中半径）', () => {
    const index = buildIndex(PROJECT)
    const withoutPad = searchBounds(index, { minX: 2, minY: 2, maxX: 2, maxY: 2 })
    const withPad = searchBounds(index, { minX: 2, minY: 2, maxX: 2, maxY: 2 }, { pad: 4 })
    expect(withoutPad).toHaveLength(0)
    // 半径 4：命中 (5,5) 的 POI、以及 (0..1, 0..1) 的两条路 + 铁路
    expect(withPad.map((h) => h.id).sort()).toEqual(['poi_1', 'rail_1', 'road_1', 'road_2'])
  })

  it('点查询 / candidatesAt：按要素去重且带 kind', () => {
    const index = buildIndex(PROJECT)
    expect(searchPoint(index, 5, 5).map((h) => h.id)).toEqual(['poi_1'])
    const cands = candidatesAt(index, 0.5, 0, 0.1)
    expect(cands).toContainEqual({ id: 'road_1', kind: 'roads' })
    expect(cands).toContainEqual({ id: 'road_2', kind: 'roads' })
    expect(cands).toContainEqual({ id: 'rail_1', kind: 'rails' })
    expect(cands).toHaveLength(3)
  })

  it('空的 / 缺字段的工程不炸', () => {
    expect(indexStats(buildIndex(null)).size).toBe(0)
    expect(indexStats(buildIndex({})).size).toBe(0)
    expect(searchBounds(buildIndex(null), { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toEqual([])
    expect(searchBounds(null, { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toEqual([])
  })
})

describe('增量维护', () => {
  it('addElement / removeById', () => {
    const index = buildIndex(PROJECT, { kinds: ['pois'] })
    expect(indexStats(index).size).toBe(1)
    expect(addElement(index, 'pois', { id: 'poi_2', x: 1, y: 1 })).toBe(true)
    expect(indexStats(index).size).toBe(2)
    expect(removeById(index, 'poi_2')).toBe(1)
    expect(indexStats(index).size).toBe(1)
    expect(removeById(index, 'nope')).toBe(0)
    expect(addElement(index, 'pois', { id: 'poi_x', x: NaN, y: 0 })).toBe(false)
  })
})
