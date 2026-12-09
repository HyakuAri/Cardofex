/**
 * l0-spatial · 空间索引（**rbush 包装**：批量载入 / 矩形与点查询 / 增删）
 *
 * 用途：视口裁剪（`l2-scene/cull`）与命中测试（`l4-hit`）都要"快速拿到候选要素"。
 * 审计 C5 已经把口径定死：**命中永远用原始几何 + 空间索引**，LOD 只影响绘制。
 *
 * ── 为什么用库（规则 2）────────────────────────────────────────
 * 规则 2 点名"空间索引 → `rbush`"。本模块只做三件库不做的事：
 * 1. **各类要素的包围盒**：道路/铁路用手柄参与的凸包（`bezier.boundsOfPath`，曲线不会漏），
 *    区域取主块+副块，POI/文字取点；统一成 `{minX,minY,maxX,maxY,id,kind}`；
 * 2. **统一 `kind`**：查询结果带 `kind`（`roads` / `regions` / …），调用方不用猜；
 * 3. **重建语义**：索引是**可丢弃的缓存**，真值永远在 `Project`；数据一变就整体重建
 *    （一次 `load()` 比分批增删快得多，见实测）。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `indexStats()` 返回总条数与各类条数；`buildIndex()` 返回的索引可直接 `all()` 检查。
 *
 * ── 注意 ──────────────────────────────────────────────────────
 * rbush 的坐标是世界 km，`minX ≤ maxX`、`minY ≤ maxY` 必须成立 —— 退化的点要素用
 * `expandBounds(b, 0)` 也能搜到（rbush 支持零面积盒子）。
 */

import RBush from 'rbush'
import { boundsOfPath } from '../l0-geom/bezier.js'
import { boundsOfPoints } from '../l0-geom/vector.js'

/** 参与索引的要素类别（= Project 的数组名） */
export const SPATIAL_KINDS = ['roads', 'regions', 'rails', 'pois', 'texts']

/**
 * 一个要素的包围盒（世界 km）。算不出来（空要素 / 脏坐标）返回 null。
 * @param {string} kind
 * @param {Object} element
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function bboxOfElement(kind, element) {
  if (!element) return null
  if (kind === 'roads' || kind === 'rails') {
    // 含手柄的凸包：曲线一定落在里面（保守但不会漏）
    return boundsOfPath(element.points, !!element.closed)
  }
  if (kind === 'regions') {
    let box = boundsOfPoints(element.points)
    for (const piece of element.pieces ?? []) box = unionBox(box, boundsOfPoints(piece))
    // 洞不会超出外环，忽略
    return box
  }
  if (kind === 'pois' || kind === 'texts') {
    const x = Number(element.x)
    const y = Number(element.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    return { minX: x, minY: y, maxX: x, maxY: y }
  }
  return null
}

/** 合并两个包围盒（null 视为空） */
function unionBox(a, b) {
  if (!a) return b
  if (!b) return a
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }
}

/**
 * 要素 → 索引项（rbush 的 `{minX,minY,maxX,maxY}` + 身份字段）。
 * @param {string} kind
 * @param {Object} element
 * @returns {{minX:number, minY:number, maxX:number, maxY:number, id:string, kind:string}|null}
 */
export function itemOf(kind, element) {
  const box = bboxOfElement(kind, element)
  if (!box) return null
  return { ...box, id: element.id, kind }
}

/**
 * 建索引（一次 `load`，比逐条 `insert` 快；实测见报告）。
 * @param {Object|null} project
 * @param {{kinds?:string[]}} [options] 只索引指定类别（缺省全部）
 * @returns {import('rbush').default<{minX:number,minY:number,maxX:number,maxY:number,id:string,kind:string}>}
 */
export function buildIndex(project, options = {}) {
  const kinds = Array.isArray(options.kinds) && options.kinds.length ? options.kinds : SPATIAL_KINDS
  const items = []
  for (const kind of kinds) {
    const list = project?.[kind]
    if (!Array.isArray(list)) continue
    for (const element of list) {
      const item = itemOf(kind, element)
      if (item) items.push(item)
    }
  }
  const index = new RBush()
  index.load(items)
  return index
}

/**
 * 矩形查询。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} bounds
 * @param {{pad?:number}} [options] 外扩（km；命中半径 / 预渲染边距）
 * @returns {Array<{minX:number, minY:number, maxX:number, maxY:number, id:string, kind:string}>}
 */
export function searchBounds(index, bounds, options = {}) {
  if (!index || !bounds) return []
  const pad = Number.isFinite(options.pad) && options.pad > 0 ? options.pad : 0
  return index.search({
    minX: bounds.minX - pad,
    minY: bounds.minY - pad,
    maxX: bounds.maxX + pad,
    maxY: bounds.maxY + pad,
  })
}

/**
 * 点查询（命中候选）：把点扩成边长 `2×padKm` 的盒子。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {number} x @param {number} y
 * @param {number} [padKm] 命中半径（屏幕 6px 按当前 scale 折算）
 * @returns {Array<Object>}
 */
export function searchPoint(index, x, y, padKm = 0) {
  const pad = Number.isFinite(padKm) && padKm > 0 ? padKm : 0
  return searchBounds(index, { minX: x, minY: y, maxX: x, maxY: y }, { pad })
}

/**
 * 增加一个要素（增量维护时用；批量请优先重建）。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} kind
 * @param {Object} element
 * @returns {boolean} 是否加入
 */
export function addElement(index, kind, element) {
  const item = itemOf(kind, element)
  if (!index || !item) return false
  index.insert(item)
  return true
}

/**
 * 按 id 删除（rbush 的 `remove` 要求传入**同一个对象**，这里先查再删）。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {string} id
 * @returns {number} 删掉的条数
 */
export function removeById(index, id) {
  if (!index || id == null) return 0
  const hits = index.all().filter((item) => item.id === id)
  for (const item of hits) index.remove(item)
  return hits.length
}

/**
 * 命中测试的**候选**要素 id（按"要素身份"去重，保持索引返回顺序）。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {number} x @param {number} y
 * @param {number} padKm
 * @returns {Array<{id:string, kind:string}>}
 */
export function candidatesAt(index, x, y, padKm = 0) {
  const hits = searchPoint(index, x, y, padKm)
  const seen = new Set()
  const out = []
  for (const item of hits) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push({ id: item.id, kind: item.kind })
  }
  return out
}

/**
 * 索引自述（规则 4）。
 * @param {ReturnType<typeof buildIndex>} index
 * @param {{kinds?:string[]}} [options]
 * @returns {{size:number, byKind:Object<string, number>}}
 */
export function indexStats(index, options = {}) {
  const kinds = Array.isArray(options.kinds) && options.kinds.length ? options.kinds : SPATIAL_KINDS
  const byKind = Object.fromEntries(kinds.map((k) => [k, 0]))
  const all = index ? index.all() : []
  for (const item of all) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1
  return { size: all.length, byKind }
}
