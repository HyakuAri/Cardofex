/**
 * l1-lod · LOD 分级（C 线 · 坑 1）
 *
 * 判据是**屏幕密度**，不是缩放比：`pxPerNode = 路长 / 节点数 × scale`。
 * 用缩放比会在"地图本身比 96 km 窄"时永远不简化（坑 1）——因为缩放比不知道数据有多密。
 *
 * 阈值（第 7.3 / 7.4 节）：
 * ```
 * pxPerNode > 6   → L0（原始）
 *           > 2   → L1（DP ≈0.5px）
 *           > 0.8 → L2（DP ≈2px + 短边合并）
 *           > 0.3 → L3（DP ≈8px + 同向合并）
 *           其余  → L4（聚簇代表线 / 总览贴图）
 * ```
 *
 * ── 滞回（±20%）─────────────────────────────────────────────
 * 阈值上加 0.2 的滞回：**变细**（level 减小）要超出 `t × 1.2`，**变粗**（level 增大）
 * 要低于 `t × 0.8`。没有它，缩放停在阈值附近时每帧都在两级之间跳，画面会闪。
 * `current = null` 时退回纯阈值（第一次选级没有历史）。
 *
 * ── 为什么单独一个文件 ───────────────────────────────────────
 * 这是纯数学（没有状态），状态在 `pick.js`。分开之后：
 * 阈值可以单独测（边界值 6 / 2 / 0.8 / 0.3 各测一次），选级器只测"滞回有没有保持"。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * 返回值就是数：`pxPerNode()` 一个数、`levelFor()` 一个 0–4 的整数；
 * 测试逐边界断言，出问题能直接看出是"密度算错"还是"阈值比错"。
 */

import { pointsLength } from '../l0-geom/bezier.js'

/** 第 7.4 节的阈值：`p > T[i]` → level i（T[3] 之后是 L4） */
export const LEVEL_THRESHOLDS = Object.freeze([6, 2, 0.8, 0.3])

/** 滞回比例（±20%） */
export const HYSTERESIS_RATIO = 0.2

/** LOD 级别数（L0–L4） */
export const LEVEL_COUNT = LEVEL_THRESHOLDS.length + 1

/** 弧长积分的容差（km）：LOD 只要数量级，1 m 足够，比 1 mm 快得多 */
const LENGTH_TOLERANCE = 1e-3

function clampLevel(v) {
  return Number.isInteger(v) && v >= 0 && v < LEVEL_COUNT ? v : null
}

/**
 * 屏幕密度：平均每个节点占多少 CSS px。
 *
 * `scale` 是 px/km（`View.scale`）；路长用 `pointsLength`（贝塞尔弧长），
 * 容差 1 m —— LOD 判据不需要毫米级，1 m 能把积分深度压到最低。
 *
 * @param {number[]} points stride 7 节点数组
 * @param {{scale:number}|number} view `View` 或直接给 scale
 * @param {{closed?:boolean, tolerance?:number}} [options]
 * @returns {number} 0 表示退化（节点数 < 2 / 非法 scale）
 */
export function pxPerNode(points, view, options = {}) {
  const scale = typeof view === 'number' ? view : view && view.scale
  if (!(scale > 0) || !Array.isArray(points)) return 0
  const n = Math.floor(points.length / 7)
  if (n < 2) return 0
  const tolerance = options.tolerance > 0 ? options.tolerance : LENGTH_TOLERANCE
  const km = pointsLength(points, !!options.closed, tolerance)
  if (!(km > 0)) return 0
  return (km / n) * scale
}

/**
 * 由屏幕密度选级（带滞回）。
 *
 * @param {number} density `pxPerNode()`
 * @param {number|null} [current] 上一次的级别；null = 首次（用纯阈值）
 * @param {number} [hysteresis] 0–1，默认 0.2
 * @returns {number} 0–4
 */
export function levelFor(density, current = null, hysteresis = HYSTERESIS_RATIO) {
  const h = Number.isFinite(hysteresis) ? Math.max(0, Math.min(1, hysteresis)) : HYSTERESIS_RATIO
  if (!(density > 0)) return LEVEL_COUNT - 1
  const cur = clampLevel(current)
  for (let i = 0; i < LEVEL_THRESHOLDS.length; i++) {
    const t = LEVEL_THRESHOLDS[i]
    let edge
    if (cur === null) edge = t
    // 当前已经在更细的一侧（cur ≤ i）：要变粗，得跌破 t × (1−h)
    else if (cur <= i) edge = t * (1 - h)
    // 当前在更粗的一侧（cur > i）：要变细，得超过 t × (1+h)
    else edge = t * (1 + h)
    if (density > edge) return i
  }
  return LEVEL_COUNT - 1
}

/**
 * 某一级的密度区间（给调试面板 / 测试看边界）。
 * @param {number} level 0–4
 * @returns {{min:number, max:number}} 密度在半开区间 `(min, max]` 内；L0 的 max 是 Infinity
 */
export function levelBand(level) {
  const l = clampLevel(level) ?? 4
  const min = l === LEVEL_COUNT - 1 ? 0 : LEVEL_THRESHOLDS[l]
  const max = l === 0 ? Infinity : LEVEL_THRESHOLDS[l - 1]
  return { min, max }
}
