/**
 * l0-geom · 折线（长度 / 采样 / 包围盒 / 最近点 / Liang-Barsky 裁剪）
 *
 * 本模块只吃 `{x, y}` 点数组（世界坐标 km），**不碰 stride 7**：
 * 贝塞尔的段取用与展平在 `bezier.js`（`flatten()` 的产物直接喂这里），
 * 节点数组的读写与 spans 映射在 `l0-model/nodes.js`。这样分工的理由是
 * 「折线是纯几何」/「节点数组是业务数据」，混在一起会让两边都改不动。
 *
 * ── 为什么手写而不是引库（规则 2 的判定）────────────────────────
 * - **裁剪**：候选库 `lineclip`（MIT，约 100 行）只把折线裁到一个 bbox，输出是坐标；
 *   而视口裁剪的调用方（`l2-scene/cull`）还需要知道「这一截来自哪一段、从哪里进、从哪里出」，
 *   才能把结果映射回 stride 7 的 z 与 spans。为了 40 行可测代码引一个依赖、再加一层适配，
 *   不划算 —— 本项目裁剪只有「矩形」这一种情形，不是通用多边形裁剪。
 * - **最近点 / 采样 / 长度 / 包围盒**：每个都在 20 行内，`l0-geom/vector.js` 已有
 *   `dist` / `clamp` / `mergeBounds` 这一级别的原语可用；引库（例如 `point-to-polyline`）
 *   反而会引入另一套点格式。
 * - 规则 2 的「必须用现成库」清单是布尔 / 空间索引 / 简化 / 偏移 / 文字排版，折线不在此列。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数、无全局状态；可观测数据 = 返回值：`length()`、`bounds()`、`sample()` 的点数、
 * `nearestPoint()` 的 dist、`clipPolyline()` 的 run 数与保留节点数。
 *
 * ── 约定 ──────────────────────────────────────────────────────
 * - 矩形一律 `{minX, minY, maxX, maxY}`（与 `vector.boundsOfPoints` 同形）。
 * - 闭合折线请由调用方在末尾补上首点（`[...pts, pts[0]]`）；本模块不做闭合特判，
 *   否则「闭合」会有两种含义（补点 / 不补点），裁剪结果就对不上。
 * - 所有函数不修改入参，返回新对象。
 */

const EPS = 1e-12

export { offsetPolylineClean } from './polyline-offset.js'

/**
 * @param {{x:number, y:number}} p
 * @returns {{x:number, y:number}}
 */
function copyPoint(p) {
  return { x: p.x, y: p.y }
}

/**
 * 点数组是否可用（至少两个点）。
 * @param {Array<{x:number, y:number}>} points
 * @returns {boolean}
 */
function isPolyline(points) {
  return Array.isArray(points) && points.length >= 2
}

/**
 * 折线长度（跳过零长段）。
 * @param {Array<{x:number, y:number}>} points
 * @returns {number}
 */
export function length(points) {
  if (!isPolyline(points)) return 0
  let sum = 0
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y) || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue
    sum += Math.hypot(b.x - a.x, b.y - a.y)
  }
  return sum
}

/**
 * 折线包围盒；空数组或全是非法坐标返回 null。
 * @param {Array<{x:number, y:number}>} points
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function bounds(points) {
  if (!Array.isArray(points) || points.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY }
}

/**
 * 沿折线走 `distance` 处的点（开口折线，越界钳制到两端）。
 * @param {Array<{x:number, y:number}>} points
 * @param {number} distance
 * @returns {{x:number, y:number, index:number, t:number, distance:number, length:number}}
 */
export function pointAtDistance(points, distance) {
  const total = length(points)
  const empty = { x: 0, y: 0, index: -1, t: 0, distance: 0, length: 0 }
  if (!isPolyline(points)) return empty
  const target = !Number.isFinite(distance) ? 0 : distance <= 0 ? 0 : distance >= total ? total : distance
  let acc = 0
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const segLen = Math.hypot(b.x - a.x, b.y - a.y)
    const isLast = i === points.length - 2
    if (target <= acc + segLen || isLast) {
      const t = segLen > 0 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        index: i,
        t,
        distance: target,
        length: total,
      }
    }
    acc += segLen
  }
  const first = points[0]
  return { ...empty, x: first.x, y: first.y, index: 0, length: total, distance: target }
}

/**
 * 等距采样。
 * - `{count}`：输出**恰好 count 个点**（含首尾，count ≥ 2）；
 * - `{step}`：从首点起每 step 取一点，最后补上末点（末段可能不足 step）。
 * 零长折线返回单点（复制）。
 * @param {Array<{x:number, y:number}>} points
 * @param {{count?:number, step?:number}} options
 * @returns {Array<{x:number, y:number}>}
 */
export function sample(points, options = {}) {
  if (!Array.isArray(points) || points.length === 0) return []
  if (points.length === 1) return [copyPoint(points[0])]
  const total = length(points)
  if (!(total > 0)) return [copyPoint(points[0])]

  /** 采样点的弧长位置 */
  const targets = []
  if (Number.isFinite(options.count) && options.count >= 2) {
    const count = Math.floor(options.count)
    for (let k = 0; k < count; k++) targets.push((total * k) / (count - 1))
  } else {
    const step = options.step > 0 ? options.step : total
    for (let d = 0; d < total - EPS; d += step) targets.push(d)
    targets.push(total) // 末点恒补上（末段可能不足一个 step）
  }

  const out = []
  let cursor = 0 // 当前所在段
  let acc = 0 // 当前段起点的累计弧长
  for (const target of targets) {
    while (cursor < points.length - 2) {
      const a = points[cursor]
      const b = points[cursor + 1]
      const segLen = Math.hypot(b.x - a.x, b.y - a.y)
      if (acc + segLen >= target - EPS) break
      acc += segLen
      cursor++
    }
    const a = points[cursor]
    const b = points[cursor + 1]
    const segLen = Math.hypot(b.x - a.x, b.y - a.y)
    const t = segLen > 0 ? Math.max(0, Math.min(1, (target - acc) / segLen)) : 0
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
  }
  return out
}

/**
 * 折线上离点 (x,y) 最近的位置。
 * @param {Array<{x:number, y:number}>} points
 * @param {number} x
 * @param {number} y
 * @returns {{index:number, t:number, x:number, y:number, dist:number}|null} 少于两点返回 null
 */
export function nearestPoint(points, x, y) {
  if (!isPolyline(points)) return null
  let best = null
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const lenSq = dx * dx + dy * dy
    let t = lenSq === 0 ? 0 : ((x - a.x) * dx + (y - a.y) * dy) / lenSq
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const px = a.x + t * dx
    const py = a.y + t * dy
    const dist = Math.hypot(x - px, y - py)
    if (!best || dist < best.dist) best = { index: i, t, x: px, y: py, dist }
  }
  return best
}

/* ============================================================
 * 法线偏移（决策 D12 用）
 * ============================================================ */

/**
 * 走向的**右手侧**单位法线。
 * 世界 y 轴向下（与屏幕同向），所以 `(dx,dy)` 的右手侧 = `(-dy, dx)`：
 * 朝 +x 走时右手侧指向 +y（屏幕上就是"下方"）。
 * @param {number} dx @param {number} dy
 * @returns {{x:number, y:number}}
 */
function rightNormal(dx, dy) {
  const len = Math.hypot(dx, dy)
  if (!(len > EPS)) return { x: 0, y: 0 }
  return { x: -dy / len, y: dx / len }
}

/**
 * **开放 / 闭合折线的法线偏移**（决策 D12 的"平行线"求法）。
 *
 * `distance > 0` 偏移到走向的**右手侧**，`< 0` 到左手侧。这是纯几何，不带任何道路语义。
 *
 * ── 为什么手写而不是用 `offset.js`（规则 2 的判定）────────────────
 * `offset.js` 包的是 Clipper：它的 `offsetRings` / `strokePath` 只吃**闭合多边形**、
 * 输出是"外扩后的多边形环"，用于区域描边和 casing 求交；本函数要的是**开放折线逐顶点平移**
 * （输入 n 个点、输出 n 个点，保持点序与点数，便于回填 stride 7 的手柄与 z）。
 * 为了这个引 129 kB 的 Clipper 是反向优化。规则 2 的"必须用库"清单是布尔/索引/简化/偏移——
 * 其中"偏移"指**多边形外扩**，那是 `offset.js` 的职责，不是这里的。
 *
 * ── 尖角怎么处理（miter）──────────────────────────────────────
 * 逐顶点沿「前后两段法线的角平分线」平移，长度 `d / cos(φ/2)`（φ = 转角），
 * 这样两条边到原折线的距离都恰好是 `|d|`。转角越尖 `1/cos` 越大，超过 `miterLimit` 时
 * **夹到 miterLimit**（等价于 bevel 的兜底），避免尖角甩出一根长刺。
 * 完全折返（180°）时角平分线长度发散，退回用后一段的法线。
 *
 * @param {Array<{x:number, y:number}>} points
 * @param {number} distance 有符号偏移量（与坐标同单位）
 * @param {{closed?:boolean, miterLimit?:number}} [options]
 *        `closed=true` 时数组是**不含重复首点**的环（n 个顶点 / n 条边）
 * @returns {Array<{x:number, y:number}>} 与输入等长的新数组
 */
export function offsetPolyline(points, distance, options = {}) {
  if (!Array.isArray(points) || points.length < 2) return []
  const d = Number(distance)
  if (!Number.isFinite(d)) return points.map(copyPoint)
  if (d === 0) return points.map(copyPoint)

  const n = points.length
  const closed = options.closed === true
  const miterLimit = options.miterLimit > 0 ? options.miterLimit : 2

  // 每段的单位方向（零长段记 null，取邻段时跳过）
  const segDir = []
  const segCount = closed ? n : n - 1
  for (let i = 0; i < segCount; i++) {
    const a = points[i]
    const b = points[(i + 1) % n]
    const dx = b.x - a.x
    const dy = b.y - a.y
    segDir.push(Math.hypot(dx, dy) > EPS ? { x: dx, y: dy } : null)
  }

  /** 从 segIndex 起按 step 找最近的非退化段 */
  const findDir = (segIndex, step) => {
    let k = segIndex
    for (let guard = 0; guard < segCount; guard++) {
      if (k < 0 || k >= segCount) {
        if (!closed) return null
        k = (k + segCount) % segCount
      }
      if (segDir[k]) return segDir[k]
      k += step
    }
    return null
  }

  const out = []
  for (let i = 0; i < n; i++) {
    // 顶点 i 的入边 = 段 i-1，出边 = 段 i
    const inSeg = closed ? (i - 1 + segCount) % segCount : i - 1
    const outSeg = i
    const dIn = inSeg >= 0 ? findDir(inSeg, -1) : null
    const dOut = outSeg < segCount ? findDir(outSeg, 1) : null

    const nIn = dIn ? rightNormal(dIn.x, dIn.y) : null
    const nOut = dOut ? rightNormal(dOut.x, dOut.y) : null

    let mx
    let my
    if (nIn && nOut) {
      const sx = nIn.x + nOut.x
      const sy = nIn.y + nOut.y
      const sl = Math.hypot(sx, sy)
      if (sl > EPS) {
        mx = sx / sl
        my = sy / sl
        const cos = mx * nIn.x + my * nIn.y // = cos(φ/2)
        const scale = cos > EPS ? Math.min(1 / cos, miterLimit) : miterLimit
        mx *= scale
        my *= scale
      } else {
        // 180° 折返：角平分线退化，用后一段的法线（不做尖刺）
        mx = nOut.x
        my = nOut.y
      }
    } else if (nIn || nOut) {
      const nn = nIn || nOut
      mx = nn.x
      my = nn.y
    } else {
      mx = 0
      my = 0
    }

    out.push({ x: points[i].x + mx * d, y: points[i].y + my * d })
  }
  return out
}

/* ============================================================
 * Liang-Barsky 裁剪
 * ============================================================ */

/**
 * 一条线段对矩形的 Liang-Barsky 参数裁剪。
 * 返回的 t0/t1 是**这条线段自身参数**（不是整条折线）：裁剪后的起止点 = a + t0·(b-a)、a + t1·(b-a)。
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} rect
 * @param {number} ax @param {number} ay @param {number} bx @param {number} by
 * @returns {{t0:number, t1:number, x0:number, y0:number, x1:number, y1:number}|null} 完全在矩形外 → null
 */
export function clipSegment(rect, ax, ay, bx, by) {
  if (!rect) return null
  const dx = bx - ax
  const dy = by - ay
  let t0 = 0
  let t1 = 1
  // 四条边界：(p,q) 依次是 左 / 右 / 上 / 下
  const p = [-dx, dx, -dy, dy]
  const q = [ax - rect.minX, rect.maxX - ax, ay - rect.minY, rect.maxY - ay]
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      // 平行于该边界：在界外则整段不可见
      if (q[i] < 0) return null
      continue
    }
    const r = q[i] / p[i]
    if (p[i] < 0) {
      if (r > t1) return null
      if (r > t0) t0 = r
    } else {
      if (r < t0) return null
      if (r < t1) t1 = r
    }
  }
  return {
    t0,
    t1,
    x0: ax + dx * t0,
    y0: ay + dy * t0,
    x1: ax + dx * t1,
    y1: ay + dy * t1,
  }
}

/**
 * 折线对矩形裁剪，返回若干段**连续 run**（折线可能进出矩形多次）。
 *
 * 每个 run：
 * ```js
 * { points: [{x,y}, ...],   // 裁剪后的折线；含进出点与所有完全在内部的顶点
 *   from: number, to: number,   // 覆盖的原始**段**下标闭区间
 *   t0: number, t1: number }    // 进出点在 from / to 段上的参数（0 / 1 = 正好在原始顶点上）
 * ```
 * `from/to/t0/t1` 是给调用方映射回 stride 7 数据用的（z、spans）；只想要几何可以无视它们。
 * @param {Array<{x:number, y:number}>} points
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} rect
 * @returns {Array<{points:Array<{x:number, y:number}>, from:number, to:number, t0:number, t1:number}>}
 */
export function clipPolyline(points, rect) {
  const runs = []
  if (!isPolyline(points) || !rect) return runs
  let cur = null
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]
    const b = points[i + 1]
    const c = clipSegment(rect, a.x, a.y, b.x, b.y)
    if (!c) {
      cur = null
      continue
    }
    const start = c.t0 > 0 ? { x: c.x0, y: c.y0 } : copyPoint(a)
    const end = c.t1 < 1 ? { x: c.x1, y: c.y1 } : copyPoint(b)
    // t0 > 0 = 在这一段中间进入矩形：必须开新 run（上一段在矩形外）
    if (!cur || c.t0 > 0) {
      cur = { points: [start], from: i, to: i, t0: c.t0, t1: c.t1 }
      runs.push(cur)
    }
    const last = cur.points[cur.points.length - 1]
    if (Math.abs(last.x - end.x) > EPS || Math.abs(last.y - end.y) > EPS) cur.points.push(end)
    cur.to = i
    cur.t1 = c.t1
    if (c.t1 < 1) cur = null // 在这一段中间离开矩形
  }
  return runs
}
