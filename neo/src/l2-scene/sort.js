/**
 * l2-scene · 排序与分组（波次 2 · W2-1；决策 D4 / D5 / D12 / D16）
 *
 * ── 排序层级（唯一权威，取代 `fake-build.js` 的临时 LAYER/GROUP）────────
 * `DrawItem.z` 是 5 元字典序数组（升序绘制：小在下、大在上）：
 * ```
 *   z = [layer, group, elevationZ, grade, seq]
 * ```
 * 1. `layer`（最外层）：`basemap (-20) < area (-10) < tunnel (-1) < ground (0) < bridge (1) < top (9)`。
 *    **最外层必须是物理层**，桥的整条（casing + surface）才能完整盖住地面路；
 * 2. `group`（层内阶段）：`basemap/area (0) < casing (1) < surface (2) < rail (3) < label (4) < icon (5)`。
 *    同层内所有 casing 先于所有 surface，保证同层路口自然融合、无描边双重线；
 * 3. `elevationZ`（段级 Z，量化到 1e-6 km = 1 mm，D5）：同层内高架/爬坡段按实际高度盖住低段；
 * 4. `grade`（道路等级，升序 → **高等级后画、压在低等级之上**）：与 `road-label.js` 及地图惯例一致
 *    （快速路 > 主干道 > 次干道 > 支路）；
 * 5. `seq`（稳定序号）：保证同输入必得同输出。
 *
 * ── SVG 分组（`item.group`，供 `l3-backend/svg.js` 落 `<g>`）──────────
 * `svg.js` 优先读取 `item.group`（不存在才回退 `z[0]+kind`）。这里统一产出稳定组名：
 * `basemap` / `area-land` / `area-green` / `area-water` /
 * `tunnel-casing` / `tunnel-surface` / `ground-casing` / `ground-surface` /
 * `bridge-casing` / `bridge-surface` / `rail` / `road-labels` / `texts` / `pois`。
 */

import { ROAD_CATEGORIES } from '../l0-model/catalog.js'

/**
 * 物理层（最外层排序键）：
 * - 底图 (-200000) < 地块 (-100000) < 全部道路（任意整数 level，围绕 0）< 道路名称 (10000)
 * - D53.2 / D55 轨交大层序：`air (60000+level) > rail (40000+level) > metro (20000+level) > 道路名称 > 全部道路`
 * - 顶层标注 (`top = 100000`)：站名、航线名、纯净文字、POI。
 */
export const LAYER = Object.freeze({
  basemap: -200000,
  area: -100000,
  poiArea: -50000,
  tunnel: -1,
  ground: 0,
  bridge: 1,
  roadLabel: 10000,
  metroBase: 20000,
  railBase: 40000,
  airBase: 60000,
  top: 100000,
  basemapTop: 150000,
})

/**
 * 层内绘制阶段：
 * - 道路（D15.2 / D52 四段式）：junctionCasing → casing → surface → junctionSurface → arrow
 * - 轨交（D54）：stationArea（无描边色块/换乘通道）→ casing（高架/地面描边、rail外框）→ surface（轨面/黑白交替）→ stationMarker（宏观圆点/换乘环）
 */
export const GROUP = Object.freeze({
  basemap: 0,
  area: 0,
  stationArea: 1,
  junctionCasing: 1,
  casing: 2,
  railCore: 2.5,
  surface: 3,
  junctionSurface: 4,
  arrow: 4.5,
  rail: 5,
  stationMarker: 5.5,
  label: 6,
  icon: 7,
})

const TRANSIT_BASE = Object.freeze({
  metro: LAYER.metroBase,
  rail: LAYER.railBase,
  air: LAYER.airBase,
})

/**
 * 轨交与航线的大层序物理层值（D53.2：`air > rail > metro > 全部道路`，类内各自支持独立整数 `level`）。
 * @param {'metro'|'rail'|'air'} preset
 * @param {number} [level]
 * @returns {number}
 */
export function transitLayer(preset, level = 0) {
  const base = TRANSIT_BASE[preset] ?? LAYER.railBase
  const lv = Number.isFinite(Number(level)) ? Math.max(-9000, Math.min(9000, Math.trunc(Number(level)))) : 0
  return base + lv
}

const LAYER_NAME = Object.freeze({
  [-200000]: 'basemap',
  [-100000]: 'area',
  [-1]: 'tunnel',
  [0]: 'ground',
  [1]: 'bridge',
  [100000]: 'top',
})

/** 从目录派生道路等级分：目录越靠前等级越高 → 分值越大 → 同层同高度时压在低等级之上 */
const GRADE_MAP = (() => {
  const map = new Map()
  const total = ROAD_CATEGORIES.length
  for (let i = 0; i < total; i++) {
    map.set(ROAD_CATEGORIES[i].id, total - i)
  }
  // 兼容别名
  if (!map.has('motorway')) map.set('motorway', total)
  return map
})()

/**
 * 道路类别的绘制等级（数值越大越后画 / 越靠上）。
 * @param {string} category
 * @returns {number}
 */
export function gradeOfCategory(category) {
  return GRADE_MAP.get(category) ?? 0
}

/**
 * 归一化物理层（支持 -1 / 0 / 1 以外的整层值，非法回落 0）。
 * @param {number} level
 * @returns {number}
 */
export function normalizeLayer(level) {
  const n = Number(level)
  return Number.isFinite(n) ? Math.trunc(n) : LAYER.ground
}

/**
 * 构造 5 元排序键 `[layer, group, elevationZ, grade, seq]`。
 * @param {number} layer
 * @param {number} group
 * @param {number} elevationZ
 * @param {number} grade
 * @param {number} seq
 * @returns {number[]}
 */
export function zKey(layer, group, elevationZ = 0, grade = 0, seq = 0) {
  const z = Number.isFinite(elevationZ) ? Math.round(elevationZ * 1e6) / 1e6 : 0
  return [layer, group, z, Number.isFinite(grade) ? grade : 0, seq]
}

/**
 * 两个排序键的字典序比较。
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}
 */
export function compareZ(a, b) {
  const la = Array.isArray(a) ? a : []
  const lb = Array.isArray(b) ? b : []
  const n = Math.min(la.length, lb.length)
  for (let i = 0; i < n; i++) {
    if (la[i] !== lb[i]) return la[i] - lb[i]
  }
  return la.length - lb.length
}

/**
 * 推导 SVG 分组名（供 `l3-backend/svg.js` 消费）。
 * @param {'basemap'|'area'|'casing'|'surface'|'rail'|'road-label'|'text'|'poi'} role
 * @param {{layer?:number, regionType?:string}} [meta]
 * @returns {string}
 */
export function groupNameOf(role, meta = {}) {
  if (role === 'basemap') return 'basemap'
  if (role === 'area') return meta.regionType ? `area-${meta.regionType}` : 'area'
  if (role === 'casing' || role === 'surface' || role === 'junction-casing' || role === 'junction-surface') {
    const layer = normalizeLayer(meta.layer ?? LAYER.ground)
    const prefix = LAYER_NAME[layer] ?? `layer-${layer}`
    return `${prefix}-${role}`
  }
  if (role === 'rail') return meta.preset ? `rail-${meta.preset}` : 'rail'
  if (role === 'station') return 'stations'
  if (role === 'station-label') return 'station-labels'
  if (role === 'road-label') return 'road-labels'
  if (role === 'text') return 'texts'
  if (role === 'poi-area') return 'poi-areas'
  if (role === 'poi') return 'pois'
  return String(role || 'other')
}

/**
 * 按 `item.z` 稳定排序（返回原数组引用，同时带出统计）。
 * @param {import('./types.js').DrawItem[]} items
 * @returns {import('./types.js').DrawItem[]}
 */
export function sortItems(items) {
  if (!Array.isArray(items) || items.length <= 1) return items
  items.sort((a, b) => compareZ(a.z, b.z))
  return items
}
