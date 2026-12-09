import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CELL_KM,
  createGrid,
  addElement,
  buildGrid,
  gridStats,
  queryPoint,
  queryRect,
  removeById,
} from '../../src/l0-spatial/grid.js'

/** [x,y,z,ix,iy,ox,oy] → stride 7 */
function nodes(list) {
  return list.flat()
}

/** (0,0) → (1,0)：横跨 10 个格子（默认 cell 0.1） */
const WIDE_LINE = nodes([
  [0, 0, 0, 0, 0, 0, 0],
  [1, 0, 0, 1, 0, 1, 0],
])

/** 一条 200 km 的长路：跨 2000 列 × 1 行 = 2000 格（> 4096? 不是，见下用 500 km 触发 oversized） */
function longRoad(lengthKm) {
  return nodes([
    [0, 0, 0, 0, 0, 0, 0],
    [lengthKm, 0, 0, lengthKm, 0, lengthKm, 0],
  ])
}

const PROJECT = {
  roads: [
    { id: 'road_1', points: nodes([[0.05, 0.05, 0, 0.05, 0.05, 0.05, 0.05], [0.15, 0.05, 0, 0.15, 0.05, 0.15, 0.05]]) },
    { id: 'road_2', points: longRoad(500) }, // 横跨 5000 格 → oversized
  ],
  regions: [],
  rails: [],
  pois: [{ id: 'poi_1', x: 0.3, y: 0.3 }, { id: 'poi_bad', x: NaN, y: 0 }],
  texts: [],
}

describe('创建与基本量', () => {
  it('默认格子 100 m；非法参数回落默认', () => {
    expect(createGrid().cellKm).toBe(DEFAULT_CELL_KM)
    expect(createGrid({ cellKm: 0.5 }).cellKm).toBe(0.5)
    expect(createGrid(0.25).cellKm).toBe(0.25)
    expect(createGrid({ cellKm: 0 }).cellKm).toBe(DEFAULT_CELL_KM)
    expect(createGrid({ cellKm: -1 }).cellKm).toBe(DEFAULT_CELL_KM)
  })

  it('空网格的统计', () => {
    expect(gridStats(createGrid())).toEqual({ cellKm: DEFAULT_CELL_KM, cells: 0, items: 0, maxPerCell: 0, oversized: 0 })
    expect(gridStats(null).items).toBe(0)
  })
})

describe('批量建网格', () => {
  it('坏坐标被跳过；长路进 oversized；网格统计正确', () => {
    const grid = buildGrid(PROJECT)
    const stats = gridStats(grid)
    expect(stats.items).toBe(3) // road_1 + road_2 + poi_1（坏坐标的 poi_bad 被跳过）
    expect(stats.oversized).toBe(1)
    expect(stats.cells).toBeGreaterThan(0)
  })

  it('POI 是点要素，落 1 格', () => {
    const grid = buildGrid({ pois: [{ id: 'poi_1', x: 0.3, y: 0.3 }] })
    expect(gridStats(grid)).toMatchObject({ items: 1, oversized: 0, cells: 1, maxPerCell: 1 })
  })

  it('只索引指定类别', () => {
    const grid = buildGrid(PROJECT, { kinds: ['pois'] })
    expect(gridStats(grid).items).toBe(1) // 坏 POI 被跳过
  })
})

describe('查询', () => {
  it('矩形查询：跨格要素只返回一次', () => {
    const grid = buildGrid({ roads: [{ id: 'road_1', points: WIDE_LINE }] })
    const hits = queryRect(grid, { minX: -0.1, minY: -0.1, maxX: 1.1, maxY: 0.1 })
    expect(hits.map((h) => h.id)).toEqual(['road_1'])
    const partial = queryRect(grid, { minX: 0.45, minY: -0.05, maxX: 0.55, maxY: 0.05 })
    expect(partial.map((h) => h.id)).toEqual(['road_1'])
    expect(queryRect(grid, { minX: 5, minY: 5, maxX: 6, maxY: 6 })).toEqual([])
  })

  it('oversized 要素也能被查到', () => {
    const grid = buildGrid({ roads: [{ id: 'road_long', points: longRoad(500) }] })
    expect(gridStats(grid).oversized).toBe(1)
    expect(queryRect(grid, { minX: 250, minY: -0.1, maxX: 250.1, maxY: 0.1 }).map((h) => h.id)).toEqual(['road_long'])
  })

  it('点查询 + pad（命中/吸附）', () => {
    const grid = buildGrid({ pois: [{ id: 'poi_1', x: 0.3, y: 0.3 }, { id: 'poi_2', x: 0.32, y: 0.3 }] })
    expect(queryPoint(grid, 0.3, 0.3).map((h) => h.id)).toEqual(['poi_1'])
    expect(queryPoint(grid, 0.3, 0.3, 0.03).map((h) => h.id).sort()).toEqual(['poi_1', 'poi_2'])
    expect(queryPoint(grid, 9, 9, 0.01)).toEqual([])
  })

  it('空网格 / 空参数不炸', () => {
    expect(queryRect(createGrid(), { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toEqual([])
    expect(queryRect(null, { minX: 0, minY: 0, maxX: 1, maxY: 1 })).toEqual([])
    expect(queryPoint(createGrid(), 0, 0, 0)).toEqual([])
  })
})

describe('增量维护（拖节点时逐帧用）', () => {
  it('addElement / removeById', () => {
    const grid = createGrid()
    expect(addElement(grid, 'pois', { id: 'poi_1', x: 0.1, y: 0.1 })).toBe(true)
    expect(gridStats(grid).items).toBe(1)
    expect(removeById(grid, 'poi_1')).toBe(1)
    expect(gridStats(grid).items).toBe(0)
    expect(gridStats(grid).cells).toBe(0) // 空格子被清理
    expect(removeById(grid, 'nope')).toBe(0)
    expect(addElement(grid, 'pois', { id: 'bad', x: NaN, y: 0 })).toBe(false)
  })

  it('同一 id 再 add = 更新（不重复计数）', () => {
    const grid = createGrid()
    addElement(grid, 'pois', { id: 'poi_1', x: 0.1, y: 0.1 })
    addElement(grid, 'pois', { id: 'poi_1', x: 0.9, y: 0.9 })
    expect(gridStats(grid).items).toBe(1)
    expect(queryPoint(grid, 0.1, 0.1)).toEqual([])
    expect(queryPoint(grid, 0.9, 0.9).map((h) => h.id)).toEqual(['poi_1'])
  })

  it('oversized 要素更新后能移除', () => {
    const grid = createGrid()
    addElement(grid, 'roads', { id: 'road_long', points: longRoad(500) })
    expect(gridStats(grid).oversized).toBe(1)
    addElement(grid, 'roads', { id: 'road_long', points: longRoad(0.2) })
    expect(gridStats(grid).oversized).toBe(0)
    expect(gridStats(grid).items).toBe(1)
  })
})
