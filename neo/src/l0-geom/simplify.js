/**
 * l0-geom · 折线简化（**包一层 `simplify-js`**，不手写 DP）
 *
 * ── 与库的边界（规则 2）────────────────────────────────────────
 * 算法本身用 `simplify-js`（BSD-2-Clause，1.2.4，纯函数、无运行时依赖、约 4 KB 源码）：
 * 它先做径向距离预筛，再跑 Ramer–Douglas–Peucker，是社区打磨过的实现。
 * 本文件只做四件库不做的事：
 * 1. **stride 7 节点数组的保留语义**：简化保留的节点要连同 `z / ix,iy / ox,oy` 一起搬，
 *    而不是只搬坐标（库只认 `{x,y}`，不认节点记录）；
 * 2. **闭合环**：库把首尾当锚点、只简化开口折线，闭合环需要补尾点后再去重；
 * 3. **分块保护**：库的 DP 是递归实现，锯齿状长折线的递归深度是 O(n)，整条丢进去会
 *    `RangeError: Maximum call stack size exceeded`（实测 20 万点锯齿必炸，见报告）。
 *    超过 `MAX_CHUNK_POINTS` 就分块、块间重叠 1 点；每块结果仍在容差内，代价是块边界多留锚点。
 * 4. **兜底**：容差非法、坐标非法、简化后点数过少时原样返回副本（绝不让脏数据把路压成点）。
 *
 * ── 用它的前提（**很重要**）────────────────────────────────────
 * `simplifyNodes()` 只适合**全角点**的节点数组（直线路、已展平的几何、铁路）：
 * 贝塞尔路的曲线形状由手柄决定，删掉中间节点会连带丢掉它的手柄，几何会变。
 * 曲线路要简化，先用 `bezier.flatten()` 展平，再 `simplifyPolyline()`（LOD 的正确顺序）。
 *
 * ── 容差语义 ──────────────────────────────────────────────────
 * `tolerance` 与世界坐标同单位（km），表示**简化后折线到原折线的最大偏差**上限。
 * 库内部用的是「点到线段的平方距离」，所以传的是距离不是面积；`tolerance = 0` 时
 * 只会删掉重合点与完全共线的点（合法的"只去冗余"）。负数 / NaN 按 0 处理。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数；可观测数据 = 输入点数与输出点数（保留率）、以及测试里独立量出的最大偏差。
 * 实测保留率与耗时见 `docs/changes/2026-12-01-波次1-A线.md`。
 */

import simplify from 'simplify-js'

/** 节点数组步长（与 `l2-scene/types.js` 第 4.6 节一致） */
export const STRIDE = 7

/**
 * 单块最大点数（分块保护的阈值）。
 * 2048 点的最坏递归深度 2048 层，实测安全（Node 默认栈约 1 万帧）。
 */
export const MAX_CHUNK_POINTS = 2048

/**
 * 容差归一：非有限值 / 负数 → 0。
 * @param {number} tolerance
 * @returns {number}
 */
function normalizeTolerance(tolerance) {
  return Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 0
}

/**
 * 调库（带分块保护）。块与块之间重叠一个点，拼接时去掉重复的首点。
 * @template {{x:number, y:number}} T
 * @param {T[]} points
 * @param {number} tolerance
 * @param {boolean} highQuality
 * @returns {T[]}
 */
function simplifyWrappers(points, tolerance, highQuality) {
  if (points.length <= MAX_CHUNK_POINTS) return simplify(points, tolerance, highQuality)
  const keptAll = []
  for (let start = 0; start < points.length - 1; start += MAX_CHUNK_POINTS - 1) {
    const chunk = points.slice(start, Math.min(start + MAX_CHUNK_POINTS, points.length))
    const kept = simplify(chunk, tolerance, highQuality)
    for (let i = keptAll.length ? 1 : 0; i < kept.length; i++) keptAll.push(kept[i])
  }
  return keptAll
}

/**
 * 点是否可参与简化（坐标都是有限数）。
 * @param {{x:number, y:number}} p
 * @returns {boolean}
 */
function finitePoint(p) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
}

/**
 * 复制点数组（返回新对象，杜绝调用方改返回值影响原数据）。
 * @param {Array<{x:number, y:number}>} points
 * @returns {Array<{x:number, y:number}>}
 */
function copyPoints(points) {
  return points.map((p) => ({ x: p.x, y: p.y }))
}

/**
 * 简化一条 `{x,y}` 折线（开口）。首尾恒保留。
 * @param {Array<{x:number, y:number}>} points
 * @param {number} tolerance 最大偏差（km）
 * @param {{highQuality?:boolean}} [options] `highQuality` = 跳过径向预筛，只跑纯 RDP（更慢更准）
 * @returns {Array<{x:number, y:number}>} 新数组（≥2 点；不合法输入原样复制返回）
 */
export function simplifyPolyline(points, tolerance, options = {}) {
  if (!Array.isArray(points) || points.length === 0) return []
  if (points.length <= 2 || !points.every(finitePoint)) return copyPoints(points)
  const tol = normalizeTolerance(tolerance)
  // 库保留下标顺序，额外字段（这里是 i）会被原样带出
  const wrappers = points.map((p, i) => ({ x: p.x, y: p.y, i }))
  const kept = simplifyWrappers(wrappers, tol, !!options.highQuality)
  if (kept.length < 2) return copyPoints(points)
  return kept.map((p) => ({ x: p.x, y: p.y }))
}

/**
 * 简化一个**闭合环**（`{x,y}` 数组，首尾不重复）。
 * 做法：补一个尾点（= 首点）让库把环当开口折线简化，再去掉尾点。
 * 节点 0 是锚点（库的首尾保留语义），所以**节点 0 一定会留下**；
 * 若容差大到把环保成不足 3 点，则原样返回（不制造退化环）。
 * @param {Array<{x:number, y:number}>} points
 * @param {number} tolerance
 * @param {{highQuality?:boolean}} [options]
 * @returns {Array<{x:number, y:number}>}
 */
export function simplifyRing(points, tolerance, options = {}) {
  if (!Array.isArray(points) || points.length === 0) return []
  if (points.length <= 3 || !points.every(finitePoint)) return copyPoints(points)
  const tol = normalizeTolerance(tolerance)
  const wrappers = points.map((p, i) => ({ x: p.x, y: p.y, i }))
  wrappers.push({ x: points[0].x, y: points[0].y, i: 0 })
  const kept = simplifyWrappers(wrappers, tol, !!options.highQuality)
  // 去掉补上的尾点（它一定是最后一项，且 i = 0）
  if (kept.length > 1 && kept[kept.length - 1].i === 0) kept.pop()
  if (kept.length < 3) return copyPoints(points)
  return kept.map((p) => ({ x: p.x, y: p.y }))
}

/**
 * 简化 **stride 7 节点数组**，保留下来的节点连同 `z / 手柄` 整条记录一起搬。
 * 只用于全角点路（见文件头「用它的前提」）；曲线路请先 `bezier.flatten()`。
 *
 * 闭合路：节点 0 是锚点，补一个尾点再简化，最后去掉重复项；不足 3 节点则原样返回。
 * @param {number[]} points stride 7 节点数组
 * @param {number} tolerance 最大偏差（km）
 * @param {{closed?:boolean, stride?:number, highQuality?:boolean}} [options]
 * @returns {number[]} 新的 stride 7 节点数组（新数组、新数字，不共享入参）
 */
export function simplifyNodes(points, tolerance, options = {}) {
  const stride = Number.isInteger(options.stride) && options.stride > 0 ? options.stride : STRIDE
  const closed = !!options.closed
  const n = Array.isArray(points) ? Math.floor(points.length / stride) : 0
  const copy = () => (Array.isArray(points) ? points.slice(0, n * stride) : [])
  if (n <= (closed ? 3 : 2)) return copy()

  const wrappers = []
  for (let i = 0; i < n; i++) {
    const k = i * stride
    const x = points[k]
    const y = points[k + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return copy()
    wrappers.push({ x, y, i })
  }
  if (closed) wrappers.push({ x: points[0], y: points[1], i: 0 })

  const tol = normalizeTolerance(tolerance)
  const kept = simplifyWrappers(wrappers, tol, !!options.highQuality)
  if (closed && kept.length > 1 && kept[kept.length - 1].i === 0) kept.pop()
  if (kept.length < (closed ? 3 : 2)) return copy()

  const out = new Array(kept.length * stride)
  for (let j = 0; j < kept.length; j++) {
    const src = kept[j].i * stride
    const dst = j * stride
    for (let s = 0; s < stride; s++) out[dst + s] = points[src + s]
  }
  return out
}
