/**
 * l0-geom · 二维向量与单位换算（叶子模块：零 import，可被任何 l0 子域依赖）
 *
 * 这里只放**无争议的标量/向量原语**，不放任何业务语义：
 *   - 坐标量化（1mm 精度，见第 4.6 节）
 *   - 标量/向量运算、角度、包围盒
 *   - 单位换算（世界单位 ↔ km ↔ px），比例尺刻度选取
 *
 * 为什么手写而不是引库（规则 2 的判定）：
 *   - 布尔（polygon-clipping）、空间索引（rbush）、折线简化（simplify-js）这些**算法**必须用库；
 *   - 但本文件是"加减乘除 + Math.hypot"级别的原语，任何库（gl-matrix 等）都会引入
 *     二维/三维混合 API、矩阵分配开销和额外体积，反而更重且更难测；
 *   - 它们是纯函数、100% 可测，测试成本几乎为零。
 *   后续 bezier / polyline / polygon / simplify 一律走库，不在这里重造。
 *
 * 坐标系（与 types.js 一致）：世界 y 轴向下；1 世界单位 = 1 km。
 */

/** 坐标精度：1e-6 km = 1 mm */
export const COORD_PRECISION = 6

/** 坐标量化倍率 */
export const COORD_SCALE = 1e6

/** 几何比较用的极小量（少于 1mm 的差异视为 0） */
export const EPS = 1e-9

/**
 * 坐标量化到 1 mm 并消除 `-0`；非有限数（NaN/Infinity）归零（防御脏数据）。
 * @param {number} v
 * @returns {number}
 */
export function roundCoord(v) {
  if (!Number.isFinite(v)) return 0
  const r = Math.round((v + Number.EPSILON) * COORD_SCALE) / COORD_SCALE
  return r === 0 ? 0 : r
}

/**
 * 点量化。
 * @param {{x:number, y:number}} p
 * @returns {{x:number, y:number}}
 */
export function roundPoint(p) {
  return { x: roundCoord(p.x), y: roundCoord(p.y) }
}

/**
 * 钳制到 [min, max]。
 * @param {number} v @param {number} min @param {number} max
 * @returns {number}
 */
export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v
}

/**
 * 线性插值；t 不钳制（需要钳制请自己 clamp）。
 * @param {number} a @param {number} b @param {number} t
 * @returns {number}
 */
export function lerp(a, b, t) {
  return a + (b - a) * t
}

/**
 * 两数在 eps 容差内相等。
 * @param {number} a @param {number} b @param {number} [eps]
 * @returns {boolean}
 */
export function near(a, b, eps = EPS) {
  return Math.abs(a - b) <= eps
}

/**
 * 两点距离。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {number}
 */
export function dist(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay)
}

/**
 * 两点距离的平方（只比大小、不开方时用）。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {number}
 */
export function dist2(ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  return dx * dx + dy * dy
}

/**
 * 向量长度。
 * @param {number} x @param {number} y
 * @returns {number}
 */
export function len(x, y) {
  return Math.hypot(x, y)
}

/**
 * 向量归一化；零向量返回 {x:0, y:0}（不返回 NaN）。
 * @param {number} x @param {number} y
 * @returns {{x:number, y:number}}
 */
export function normalize(x, y) {
  const l = Math.hypot(x, y)
  return l > 0 ? { x: x / l, y: y / l } : { x: 0, y: 0 }
}

/**
 * 点积。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {number}
 */
export function dot(ax, ay, bx, by) {
  return ax * bx + ay * by
}

/**
 * 二维叉积（z 分量）：>0 = b 在 a 的顺时针侧（y 向下坐标系）。
 * 绕向比较（第 10 章坑 10：合并后手柄 in/out 交换）就靠它的符号。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {number}
 */
export function cross(ax, ay, bx, by) {
  return ax * by - ay * bx
}

/**
 * 向量方向角（弧度，atan2(y, x)，y 向下）。
 * @param {number} x @param {number} y
 * @returns {number}
 */
export function angle(x, y) {
  return Math.atan2(y, x)
}

/**
 * 两向量夹角（弧度，0..π）。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {number}
 */
export function angleBetween(ax, ay, bx, by) {
  const denom = Math.hypot(ax, ay) * Math.hypot(bx, by)
  if (denom === 0) return 0
  return Math.acos(clamp(dot(ax, ay, bx, by) / denom, -1, 1))
}

/**
 * 绕点旋转（弧度，y 向下）。
 * @param {number} x @param {number} y @param {number} rad @param {number} cx @param {number} cy
 * @returns {{x:number, y:number}}
 */
export function rotate(x, y, rad, cx = 0, cy = 0) {
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  const dx = x - cx
  const dy = y - cy
  return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c }
}

/**
 * 中点。
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {{x:number, y:number}}
 */
export function midpoint(ax, ay, bx, by) {
  return { x: (ax + bx) / 2, y: (ay + by) / 2 }
}

/**
 * 点是否在包围盒内（含边界）。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} b
 * @param {number} x @param {number} y
 * @returns {boolean}
 */
export function boundsContainsPoint(b, x, y) {
  return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY
}

/**
 * 两包围盒是否相交（含边界）。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} a
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} b
 * @returns {boolean}
 */
export function boundsIntersect(a, b) {
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

/**
 * 合并包围盒（null 视为空）。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}|null} a
 * @param {{minX:number, minY:number, maxX:number, maxY:number}|null} b
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function mergeBounds(a, b) {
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
 * 外扩包围盒（km）。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} b
 * @param {number} pad
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}}
 */
export function expandBounds(b, pad) {
  return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad }
}

/**
 * 扁平节点数组的包围盒；空数组返回 null。
 * @param {number[]} points      stride 7（只取每节点前两个数）
 * @param {number} [stride]
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function boundsOfPoints(points, stride = 7) {
  if (!Array.isArray(points) || points.length < 2) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let k = 0; k + 1 < points.length; k += stride) {
    const x = points[k]
    const y = points[k + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  if (minX === Infinity) return null
  return { minX, minY, maxX, maxY }
}

/**
 * 包围盒中心与尺寸（空盒返回 0）。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} b
 * @returns {{cx:number, cy:number, width:number, height:number}}
 */
export function boundsInfo(b) {
  return {
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    width: b.maxX - b.minX,
    height: b.maxY - b.minY,
  }
}

/* ============================================================
 * 单位换算（第 4.2 节 + 旧 scaleUtils 的可测部分）
 * ============================================================ */

/** 常用单位 -> 千米 */
export const UNIT_TO_KM = {
  m: 0.001,
  km: 1,
  li: 0.5, // 市里
  mile: 1.609344,
}

/**
 * 数值 + 单位换算为千米；未知单位按 km。非法值返回 0。
 * @param {number} value
 * @param {string} unitId
 * @returns {number}
 */
export function toKm(value, unitId = 'km') {
  const v = Number(value)
  if (!Number.isFinite(v) || v <= 0) return 0
  return v * (UNIT_TO_KM[unitId] ?? 1)
}

/**
 * 世界单位 -> km（crs.scale = 每世界单位多少 km）。
 * @param {number} wu @param {number} crsScale
 * @returns {number}
 */
export function worldToKm(wu, crsScale = 1) {
  return wu * (crsScale > 0 ? crsScale : 1)
}

/**
 * km -> 世界单位。
 * @param {number} km @param {number} crsScale
 * @returns {number}
 */
export function kmToWorld(km, crsScale = 1) {
  return km / (crsScale > 0 ? crsScale : 1)
}

/**
 * 比例尺刻度：在 [minPx, maxPx] 内选 1/2/5×10^n 阶梯（返回 km 与对应 px）。
 * @param {number} kmPerPx
 * @param {number} [minPx]
 * @param {number} [maxPx]
 * @returns {{km:number, px:number}}
 */
export function niceDistance(kmPerPx, minPx = 60, maxPx = 120) {
  if (!(kmPerPx > 0)) return { km: 0, px: 0 }
  const candidates = []
  for (let e = -2; e <= 5; e++) {
    const base = 10 ** e
    for (const m of [1, 2, 5]) candidates.push(m * base)
  }
  candidates.sort((a, b) => a - b)
  for (const km of candidates) {
    const px = km / kmPerPx
    if (px >= minPx && px <= maxPx) return { km, px }
  }
  let best = candidates[0]
  let bestScore = Infinity
  for (const km of candidates) {
    const score = Math.abs(km / kmPerPx - maxPx)
    if (score < bestScore) {
      bestScore = score
      best = km
    }
  }
  return { km: best, px: best / kmPerPx }
}

/**
 * 比例尺文字（<1km 用 m；≥100km 取整）。
 * @param {number} km
 * @returns {string}
 */
export function formatKm(km) {
  if (!(km > 0)) return '0 m'
  if (km < 1) return `${Math.round(km * 1000)} m`
  if (km >= 100) return `${Math.round(km)} km`
  return `${Math.round(km * 100) / 100} km`
}
