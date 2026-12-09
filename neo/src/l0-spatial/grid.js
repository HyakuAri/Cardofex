/**
 * l0-spatial · 均匀网格（**局部查询 + 增量维护**；与 `index.js` 的 rbush 分工）
 *
 * ── 为什么两个索引都要（规则 2：先找轮子，但轮子各有所长）────────
 * | | rbush（`index.js`） | 均匀网格（本文件） |
 * |---|---|---|
 * | 适用 | 全量查询：视口裁剪、按范围取候选 | 局部查询 + **频繁增删**：命中/吸附、拖节点时逐帧更新 |
 * | 建索引 | 批量 `load` 快（190 µs / 201 条） | 一条一条 insert 也快，O(1) 落格 |
 * | 更新 | 改一条要 remove+insert（树会变） | 改一格只动那一格 |
 * | 弱点 | 每次改要素都要维护树 | 稀疏地图浪费格子；大要素跨很多格 |
 *
 * 所以**不是重复造轮子**：rbush 管"整张图怎么裁"，网格管"手边这一小块、而且一直在变"。
 * 网格对"一条路横跨几千格"这种大要素退化为一个 oversized 列表（见 `MAX_CELLS_PER_ITEM`），
 * 查询时一起过滤，保证不丢。
 *
 * ── 数据结构 ──────────────────────────────────────────────────
 * ```js
 * grid = {
 *   cellKm,                        // 格子边长（世界 km）
 *   cells: Map<'cx,cy', Item[]>,   // 每个格子里的要素
 *   byId: Map<id, Item>,           // 反向索引（删除/更新用）
 *   oversized: Item[],             // 跨格太多的要素（不进 cells）
 * }
 * Item = { minX, minY, maxX, maxY, id, kind }
 * ```
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `gridStats()` 返回格子数、要素数、最大单格负载、oversized 数（可直接进调试 HUD）。
 */

import { bboxOfElement } from './index.js'

/** 默认格子边长（km）：100 m —— 100% 缩放下 100 px，命中半径 6 px 时一格里候选很少 */
export const DEFAULT_CELL_KM = 0.1

/** 单要素跨格上限：超过就不进 cells，改放 oversized（避免一条 200 km 的路铺满几万格） */
export const MAX_CELLS_PER_ITEM = 4096

/**
 * 建一个空网格。
 * @param {number|{cellKm?:number}} [options]
 * @returns {{cellKm:number, cells:Map<string, Array<Object>>, byId:Map<string, Object>, oversized:Array<Object>}}
 */
export function createGrid(options = {}) {
  const cellKm = Number(options) > 0 ? Number(options) : Number.isFinite(options.cellKm) && options.cellKm > 0 ? options.cellKm : DEFAULT_CELL_KM
  return { cellKm, cells: new Map(), byId: new Map(), oversized: [] }
}

/**
 * 网格坐标 → 键。
 * @param {number} cx @param {number} cy
 * @returns {string}
 */
function cellKey(cx, cy) {
  return `${cx},${cy}`
}

/**
 * 包围盒覆盖的格子范围（闭区间）。
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} b
 * @param {number} cellKm
 * @returns {{x0:number, x1:number, y0:number, y1:number, count:number}}
 */
function cellRange(b, cellKm) {
  const x0 = Math.floor(b.minX / cellKm)
  const x1 = Math.floor(b.maxX / cellKm)
  const y0 = Math.floor(b.minY / cellKm)
  const y1 = Math.floor(b.maxY / cellKm)
  return { x0, x1, y0, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) }
}

/**
 * 要素 → 索引项（与 `index.js` 的 `itemOf` 同形，但这里算不出包围盒就不入网格）。
 * @param {string} kind
 * @param {Object} element
 * @returns {{minX:number, minY:number, maxX:number, maxY:number, id:string, kind:string}|null}
 */
function itemOf(kind, element) {
  const box = bboxOfElement(kind, element)
  if (!box) return null
  return { ...box, id: element.id, kind }
}

/**
 * 把一个索引项放进网格（跨格太多则进 oversized）。
 * @param {ReturnType<typeof createGrid>} grid
 * @param {Object} item
 * @param {{cells:number, oversized:boolean}} [stats] 可选计数
 */
function insertItem(grid, item, stats) {
  const range = cellRange(item, grid.cellKm)
  if (range.count > MAX_CELLS_PER_ITEM) {
    grid.oversized.push(item)
    if (stats) stats.oversized = true
  } else {
    for (let cy = range.y0; cy <= range.y1; cy++) {
      for (let cx = range.x0; cx <= range.x1; cx++) {
        const key = cellKey(cx, cy)
        let list = grid.cells.get(key)
        if (!list) {
          list = []
          grid.cells.set(key, list)
        }
        list.push(item)
      }
    }
    if (stats) stats.cells = range.count
  }
  if (item.id != null) grid.byId.set(item.id, item)
}

/**
 * 加入一个要素（增量维护：拖节点时每条节点改完调一次）。
 * @param {ReturnType<typeof createGrid>} grid
 * @param {string} kind
 * @param {Object} element
 * @returns {boolean} 是否加入
 */
export function addElement(grid, kind, element) {
  if (!grid) return false
  const item = itemOf(kind, element)
  if (!item) return false
  if (item.id != null) removeById(grid, item.id) // 同一 id 覆盖（等于 update）
  insertItem(grid, item)
  return true
}

/**
 * 按 id 移除（不存在的 id 返回 0）。
 * @param {ReturnType<typeof createGrid>} grid
 * @param {string} id
 * @returns {number} 移除的条数
 */
export function removeById(grid, id) {
  const item = grid?.byId.get(id)
  if (!item) return 0
  const range = cellRange(item, grid.cellKm)
  if (range.count > MAX_CELLS_PER_ITEM) {
    const i = grid.oversized.indexOf(item)
    if (i >= 0) grid.oversized.splice(i, 1)
  } else {
    for (let cy = range.y0; cy <= range.y1; cy++) {
      for (let cx = range.x0; cx <= range.x1; cx++) {
        const key = cellKey(cx, cy)
        const list = grid.cells.get(key)
        if (!list) continue
        const i = list.indexOf(item)
        if (i >= 0) list.splice(i, 1)
        if (list.length === 0) grid.cells.delete(key)
      }
    }
  }
  grid.byId.delete(id)
  return 1
}

/**
 * 从 Project 批量建网格。
 * @param {Object|null} project
 * @param {{kinds?:string[], cellKm?:number}} [options]
 * @returns {ReturnType<typeof createGrid>}
 */
export function buildGrid(project, options = {}) {
  const kinds = Array.isArray(options.kinds) && options.kinds.length ? options.kinds : ['roads', 'regions', 'rails', 'pois', 'texts']
  const grid = createGrid(options)
  for (const kind of kinds) {
    const list = project?.[kind]
    if (!Array.isArray(list)) continue
    for (const element of list) {
      const item = itemOf(kind, element)
      if (item) insertItem(grid, item)
    }
  }
  return grid
}

/**
 * 矩形查询（每个要素最多返回一次）。
 * @param {ReturnType<typeof createGrid>} grid
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} bounds
 * @returns {Array<Object>}
 */
export function queryRect(grid, bounds) {
  if (!grid || !bounds) return []
  const range = cellRange(bounds, grid.cellKm)
  const seen = new Set()
  const out = []
  const hit = (item) => {
    if (seen.has(item)) return false
    if (item.maxX < bounds.minX || item.minX > bounds.maxX || item.maxY < bounds.minY || item.minY > bounds.maxY) return false
    seen.add(item)
    out.push(item)
    return true
  }
  for (let cy = range.y0; cy <= range.y1; cy++) {
    for (let cx = range.x0; cx <= range.x1; cx++) {
      const list = grid.cells.get(cellKey(cx, cy))
      if (!list) continue
      for (const item of list) hit(item)
    }
  }
  for (const item of grid.oversized) hit(item)
  return out
}

/**
 * 点查询（命中 / 吸附的候选）：点扩成 `2×padKm` 的盒子。
 * @param {ReturnType<typeof createGrid>} grid
 * @param {number} x @param {number} y
 * @param {number} [padKm]
 * @returns {Array<Object>}
 */
export function queryPoint(grid, x, y, padKm = 0) {
  const pad = Number.isFinite(padKm) && padKm > 0 ? padKm : 0
  return queryRect(grid, { minX: x - pad, minY: y - pad, maxX: x + pad, maxY: y + pad })
}

/**
 * 网格自述（规则 4）：格子数 / 要素数 / 最大单格负载 / oversized 数。
 * @param {ReturnType<typeof createGrid>} grid
 * @returns {{cellKm:number, cells:number, items:number, maxPerCell:number, oversized:number}}
 */
export function gridStats(grid) {
  if (!grid) return { cellKm: 0, cells: 0, items: 0, maxPerCell: 0, oversized: 0 }
  let maxPerCell = 0
  for (const list of grid.cells.values()) maxPerCell = Math.max(maxPerCell, list.length)
  return { cellKm: grid.cellKm, cells: grid.cells.size, items: grid.byId.size, maxPerCell, oversized: grid.oversized.length }
}
