/**
 * l0-geom · 三次贝塞尔（段取用 / 求值 / 分割 / 弧长 / 最近点 / 展平）
 *
 * 数据形状按第 4.6 节的 stride 7：`[x,y,z,ix,iy,ox,oy]`。
 * 段 `i → i+1` 的四个控制点是：
 * ```
 *   p0 = 节点 i 的 (x,y)                 p1 = 节点 i 的出向手柄 (ox,oy)
 *   p3 = 节点 i+1 的 (x,y)               p2 = 节点 i+1 的入向手柄 (ix,iy)
 * ```
 * **手柄 == 自身坐标表示该侧为直线**（两侧都等于自身 → 整段是直线）。
 * 这与 `l3-backend/canvas.js` 的 `traceSegment()` 是同一条约定；改任一处都必须同步改另一处。
 *
 * ── 为什么手写而不是引库（规则 2 的判定）────────────────────────
 * - HANDOFF 给 A 线的依赖白名单只有 `simplify-js`，bezier 不在其中；
 * - 现成的库（`bezier-js` 等）入口都是「四个点对象 / Bezier 实例」，而本项目的数据是
 *   stride 7 数组 + closed + 手柄退化语义，每次调用都要来回转换，适配层才是主要工作量；
 * - 「段索引参与命中/spans 映射」「闭合段回绕」「手柄退化 = 直线」是**本项目独有语义**，
 *   按规则手写，底层用 de Casteljau / Gauss-Legendre 积分 / 黄金分割这些教科书算法。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * 本模块是纯函数、**没有全局状态**，可观测数据就是返回值的数字：
 * `segmentCount()` 段数、`pointsLength()` 弧长、`flatten()` 采样点数、测试里的偏差最大值。
 * 实测精度与耗时见 `docs/changes/2026-12-01-波次1-A线.md`。
 *
 * ── 单位与容差 ────────────────────────────────────────────────
 * 世界坐标单位 km（1 世界单位 = 1 km），精度 1mm。容差参数同样是 km：
 * - `flatten(..., {tolerance})`：采样折线与真实曲线的**最大偏差**上限。
 *   按屏幕预算换算：`tolerance ≈ 0.3 px / view.scale`（100% 缩放时 3e-4 km）。
 * - `arcLength(seg, tolerance)`：弧长积分的绝对误差上限
 *   （默认 1e-6 km = 1 mm，已是坐标精度；实测相对误差 1e-12 – 1e-8，见报告）。
 * 求值结果**不量化**：量化只在写回数据时做（`vector.roundCoord`），否则命中测试会累积 1mm 误差。
 *
 * ── 直线段的参数 t 是**弦上的比例**，不是三次式里的 t ─────────────
 * 手柄退化时 `B(t) = p0 + (3t²−2t³)(p3−p0)`：形状是直线，但三次式的参数化是**缓动**的
 * （t=0.3 只走到 21.6% 的位置）。渲染走 `lineTo` 时是按弦长线性的，所以本模块对
 * `straight` 段统一定义为「线性参数化」：`pointAt/tangentAt/splitAt/弧长` 全部按弦的比例算。
 * 不统一的话，"沿弧长取点"在直线上会偏（`canvas.js` 画的位置和 `pointAtDistance` 算的位置对不上）。
 */

/** 节点数组步长（与 `l2-scene/types.js` 第 4.6 节一致；本文件不 import 上层，故本地再声明一次） */
export const STRIDE = 7

/** 弧长积分默认绝对误差（km）：1e-6 km = 1 mm，正好是坐标精度（再细没有意义） */
export const LENGTH_TOLERANCE = 1e-6

/** 展平默认偏差上限（km）：1e-4 km = 10 cm，100% 缩放下 0.1 px */
export const FLATTEN_TOLERANCE = 1e-4

/** 展平与弧长积分的递归深度上限（防止病态手柄把递归吃穿） */
const MAX_FLATTEN_DEPTH = 16
const MAX_INTEGRATION_DEPTH = 18

/* ============================================================
 * 段：从 stride 7 数组取一段
 * ============================================================ */

/**
 * 节点数（不足一组的尾巴丢弃）。
 * @param {number[]} points
 * @param {number} [stride]
 * @returns {number}
 */
export function nodeCount(points, stride = STRIDE) {
  return Array.isArray(points) ? Math.floor(points.length / stride) : 0
}

/**
 * 段的条数：开口路 = 节点数 - 1；闭合路 = 节点数（最后一段 n-1 → 0）。
 * 闭合路的末节点**不应**与首节点重复，否则会多出一条零长段（长度 0，不影响结果但会多一次求值）。
 * @param {number[]} points
 * @param {boolean} [closed]
 * @returns {number}
 */
export function segmentCount(points, closed = false) {
  const n = nodeCount(points)
  if (n < 2) return 0
  return closed ? n : n - 1
}

/**
 * 取第 `from` 段（`from → from+1`；闭合路 `from = n-1` 时是 `n-1 → 0`）。
 * 越界返回 null，不抛错（调用方在裁剪/命中里大量按索引取段）。
 * @param {number[]} points
 * @param {number} from
 * @param {boolean} [closed]
 * @returns {BezierSegment|null}
 */
export function segmentAt(points, from, closed = false) {
  const n = nodeCount(points)
  if (!Number.isInteger(from) || from < 0 || from >= segmentCount(points, closed)) return null
  return segmentByIndex(points, from, n, closed)
}

/**
 * @typedef {Object} BezierSegment
 * @property {{x:number, y:number}} p0  起点（节点 from）
 * @property {{x:number, y:number}} p1  起点出向手柄
 * @property {{x:number, y:number}} p2  终点入向手柄
 * @property {{x:number, y:number}} p3  终点（节点 to）
 * @property {number} from              起点节点下标
 * @property {number} to                终点节点下标
 * @property {boolean} straight         两侧手柄都退化 → 该段是直线
 */

/**
 * 段工厂（内部用；语义与 `segmentAt` 一致）。
 * @returns {BezierSegment}
 */
function segmentByIndex(points, from, n, closed) {
  const to = from + 1 === n ? 0 : from + 1
  const k0 = from * STRIDE
  const k1 = to * STRIDE
  const p0 = { x: points[k0], y: points[k0 + 1] }
  const p1 = { x: points[k0 + 5], y: points[k0 + 6] }
  const p2 = { x: points[k1 + 3], y: points[k1 + 4] }
  const p3 = { x: points[k1], y: points[k1 + 1] }
  const straight = p1.x === p0.x && p1.y === p0.y && p2.x === p3.x && p2.y === p3.y
  return { p0, p1, p2, p3, from, to, straight }
}

/**
 * 段是否是直线（两侧手柄都等于自身）。
 * @param {BezierSegment} seg
 * @returns {boolean}
 */
export function isStraight(seg) {
  return !!(seg && seg.straight)
}

/* ============================================================
 * 求值
 * ============================================================ */

/** @param {number} t @returns {number} */
function clamp01(t) {
  return t <= 0 ? 0 : t >= 1 ? 1 : t
}

/**
 * 段上 t 处（t 越界自动钳制到 [0,1]）的点。
 * 直线段按弦长线性取点（见文件头「直线段的参数 t」）。
 * @param {BezierSegment} seg
 * @param {number} t
 * @returns {{x:number, y:number}}
 */
export function pointAt(seg, t) {
  const u = clamp01(t)
  if (seg.straight) {
    return { x: seg.p0.x + (seg.p3.x - seg.p0.x) * u, y: seg.p0.y + (seg.p3.y - seg.p0.y) * u }
  }
  const mt = 1 - u
  const a = mt * mt * mt
  const b = 3 * mt * mt * u
  const c = 3 * mt * u * u
  const d = u * u * u
  return {
    x: a * seg.p0.x + b * seg.p1.x + c * seg.p2.x + d * seg.p3.x,
    y: a * seg.p0.y + b * seg.p1.y + c * seg.p2.y + d * seg.p3.y,
  }
}

/**
 * 段上 t 处的切向量（一阶导数，未归一化；长度即速度，单位 km / t）。
 * 退化段（控制点全重合）返回 {x:0,y:0}，调用方需自己决定方向。
 * @param {BezierSegment} seg
 * @param {number} t
 * @returns {{x:number, y:number}}
 */
export function tangentAt(seg, t) {
  const u = clamp01(t)
  if (seg.straight) return { x: seg.p3.x - seg.p0.x, y: seg.p3.y - seg.p0.y }
  const mt = 1 - u
  const ax = seg.p1.x - seg.p0.x
  const ay = seg.p1.y - seg.p0.y
  const bx = seg.p2.x - seg.p1.x
  const by = seg.p2.y - seg.p1.y
  const cx = seg.p3.x - seg.p2.x
  const cy = seg.p3.y - seg.p2.y
  return {
    x: 3 * (mt * mt * ax + 2 * mt * u * bx + u * u * cx),
    y: 3 * (mt * mt * ay + 2 * mt * u * by + u * u * cy),
  }
}

/**
 * 段在 t 处的切线角（弧度，`atan2`，世界 y 向下）；零切向量返回 0。
 * @param {BezierSegment} seg
 * @param {number} t
 * @returns {number}
 */
export function angleAt(seg, t) {
  const d = tangentAt(seg, t)
  return d.x === 0 && d.y === 0 ? 0 : Math.atan2(d.y, d.x)
}

/* ============================================================
 * 分割（de Casteljau）
 * ============================================================ */

/**
 * 在 t 处分割（de Casteljau），返回左右两个子段与分点。
 *
 * 写回 stride 7 时的对应关系（决策 D5「插入节点」用）：
 * - 左段 p1 → 原节点 from 的新出向手柄
 * - 分点   → 新节点的坐标
 * - 左段 p2 → **新节点的入向手柄**（= 右段 p0 处的 de Casteljau 中间点）
 * - 右段 p1 → **新节点的出向手柄**
 * - 右段 p2 → 原节点 to 的新入向手柄
 * @param {BezierSegment} seg
 * @param {number} t
 * @returns {{left:BezierSegment, right:BezierSegment, point:{x:number, y:number}}}
 */
export function splitAt(seg, t) {
  const u = clamp01(t)
  const straightPoint = {
    x: seg.p0.x + (seg.p3.x - seg.p0.x) * u,
    y: seg.p0.y + (seg.p3.y - seg.p0.y) * u,
  }
  if (seg.straight) {
    return {
      left: { p0: seg.p0, p1: seg.p0, p2: straightPoint, p3: straightPoint, from: seg.from, to: seg.from, straight: true },
      right: { p0: straightPoint, p1: straightPoint, p2: seg.p3, p3: seg.p3, from: seg.from, to: seg.to, straight: true },
      point: straightPoint,
    }
  }
  const l = (a, b) => a + (b - a) * u
  const l0 = { x: l(seg.p0.x, seg.p1.x), y: l(seg.p0.y, seg.p1.y) }
  const l1 = { x: l(seg.p1.x, seg.p2.x), y: l(seg.p1.y, seg.p2.y) }
  const l2 = { x: l(seg.p2.x, seg.p3.x), y: l(seg.p2.y, seg.p3.y) }
  const m0 = { x: l(l0.x, l1.x), y: l(l0.y, l1.y) }
  const m1 = { x: l(l1.x, l2.x), y: l(l1.y, l2.y) }
  const point = { x: l(m0.x, m1.x), y: l(m0.y, m1.y) }
  return {
    left: { p0: seg.p0, p1: l0, p2: m0, p3: point, from: seg.from, to: seg.from, straight: false },
    right: { p0: point, p1: m1, p2: l2, p3: seg.p3, from: seg.from, to: seg.to, straight: false },
    point,
  }
}

/* ============================================================
 * 弧长（3 点 Gauss-Legendre 自适应积分）
 * ============================================================ */

/** 3 点 Gauss-Legendre 的节点与权重（[0,1] 区间） */
const GL3 = [
  [0.1127016653792583, 0.2777777777777778],
  [0.5, 0.4444444444444444],
  [0.8872983346207417, 0.2777777777777778],
]

/** 段在 t 处的速度 |B'(t)| */
function speedAt(seg, t) {
  const mt = 1 - t
  const ax = seg.p1.x - seg.p0.x
  const ay = seg.p1.y - seg.p0.y
  const bx = seg.p2.x - seg.p1.x
  const by = seg.p2.y - seg.p1.y
  const cx = seg.p3.x - seg.p2.x
  const cy = seg.p3.y - seg.p2.y
  const dx = 3 * (mt * mt * ax + 2 * mt * t * bx + t * t * cx)
  const dy = 3 * (mt * mt * ay + 2 * mt * t * by + t * t * cy)
  return Math.hypot(dx, dy)
}

/** ∫[a,b] |B'(t)| dt 的 3 点 Gauss-Legendre 近似 */
function integrateGauss(seg, a, b) {
  const h = b - a
  let sum = 0
  for (let i = 0; i < GL3.length; i++) sum += GL3[i][1] * speedAt(seg, a + GL3[i][0] * h)
  return sum * h
}

/** 自适应细分：比较整段与两半的估计，足够接近就接受 */
function integrateAdaptive(seg, a, b, tolerance, depth) {
  const whole = integrateGauss(seg, a, b)
  const mid = (a + b) / 2
  const left = integrateGauss(seg, a, mid)
  const right = integrateGauss(seg, mid, b)
  if (depth <= 0 || Math.abs(left + right - whole) <= tolerance) return left + right
  return (
    integrateAdaptive(seg, a, mid, tolerance / 2, depth - 1) +
    integrateAdaptive(seg, mid, b, tolerance / 2, depth - 1)
  )
}

/**
 * 一段的弧长（km）。直线段直接返回弦长（精确）。
 * @param {BezierSegment} seg
 * @param {number} [tolerance] 绝对误差上限（km）
 * @returns {number}
 */
export function arcLength(seg, tolerance = LENGTH_TOLERANCE) {
  if (!seg) return 0
  if (seg.straight) return Math.hypot(seg.p3.x - seg.p0.x, seg.p3.y - seg.p0.y)
  return integrateAdaptive(seg, 0, 1, tolerance > 0 ? tolerance : LENGTH_TOLERANCE, MAX_INTEGRATION_DEPTH)
}

/**
 * 从 t=0 到 t 的部分弧长（km）。
 * @param {BezierSegment} seg
 * @param {number} t
 * @param {number} [tolerance]
 * @returns {number}
 */
export function arcLengthTo(seg, t, tolerance = LENGTH_TOLERANCE) {
  const u = clamp01(t)
  if (!seg || u <= 0) return 0
  if (u >= 1) return arcLength(seg, tolerance)
  if (seg.straight) return Math.hypot(seg.p3.x - seg.p0.x, seg.p3.y - seg.p0.y) * u
  return integrateAdaptive(seg, 0, u, tolerance > 0 ? tolerance : LENGTH_TOLERANCE, MAX_INTEGRATION_DEPTH)
}

/**
 * 解 `arcLengthTo(seg, t) = target`（牛顿迭代 + 二分兜底；速度就是导数，通常 2–4 步收敛）。
 * @returns {number} t ∈ [0,1]
 */
function solveT(seg, target, total, tolerance) {
  if (!(total > 0) || !(target > 0)) return 0
  if (target >= total) return 1
  if (seg.straight) return target / total // 直线段：弧长与 t 成正比
  let lo = 0
  let hi = 1
  let t = target / total // 初始猜测：按长度比例
  for (let i = 0; i < 40; i++) {
    const len = arcLengthTo(seg, t, tolerance)
    if (Math.abs(len - target) <= tolerance) return t
    if (len < target) lo = t
    else hi = t
    const speed = speedAt(seg, t)
    let next = speed > 1e-12 ? t + (target - len) / speed : (lo + hi) / 2
    if (!(next > lo && next < hi)) next = (lo + hi) / 2
    if (Math.abs(next - t) < 1e-12) return next
    t = next
  }
  return t
}

/**
 * 段上距起点 `distance` 弧长处的点。
 * @param {BezierSegment} seg
 * @param {number} distance 弧长（km），越界钳制到段两端
 * @param {number} [tolerance]
 * @returns {{t:number, x:number, y:number, length:number, distance:number}}
 */
export function pointAtLength(seg, distance, tolerance = LENGTH_TOLERANCE) {
  const total = arcLength(seg, tolerance)
  const target = distance <= 0 ? 0 : distance >= total ? total : distance
  const t = solveT(seg, target, total, tolerance)
  const p = pointAt(seg, t)
  return { t, x: p.x, y: p.y, length: total, distance: target }
}

/**
 * 整条路径（节点数组）的弧长（km）。闭合路含最后一段 n-1 → 0。
 * @param {number[]} points
 * @param {boolean} [closed]
 * @param {number} [tolerance]
 * @returns {number}
 */
export function pointsLength(points, closed = false, tolerance = LENGTH_TOLERANCE) {
  const n = nodeCount(points)
  const count = segmentCount(points, closed)
  let sum = 0
  for (let i = 0; i < count; i++) sum += arcLength(segmentByIndex(points, i, n, closed), tolerance)
  return sum
}

/**
 * 沿整条路径走 `distance` 弧长处的点（**路名 textPath 用这个**：整条弧长中点 + 切线角）。
 * 闭合路自动取模（可以传超过周长的距离），开口路钳制到两端。
 * @param {number[]} points
 * @param {number} distance 弧长（km）
 * @param {{closed?:boolean, tolerance?:number}} [options]
 * @returns {{x:number, y:number, from:number, t:number, angle:number, length:number, distance:number}}
 */
export function pointAtDistance(points, distance, options = {}) {
  const closed = !!options.closed
  const tolerance = options.tolerance > 0 ? options.tolerance : LENGTH_TOLERANCE
  const n = nodeCount(points)
  const empty = { x: 0, y: 0, from: -1, t: 0, angle: 0, length: 0, distance: 0 }
  if (n === 0) return empty
  const total = pointsLength(points, closed, tolerance)
  const start = { x: points[0], y: points[1] }
  if (!(total > 0)) return { ...empty, x: start.x, y: start.y, from: 0, length: 0 }

  let target = Number.isFinite(distance) ? distance : 0
  if (closed) target = ((target % total) + total) % total
  else target = target <= 0 ? 0 : target >= total ? total : target

  const count = segmentCount(points, closed)
  let acc = 0
  for (let i = 0; i < count; i++) {
    const seg = segmentByIndex(points, i, n, closed)
    const len = arcLength(seg, tolerance)
    const isLast = i === count - 1
    if (target <= acc + len || isLast) {
      const local = Math.max(0, Math.min(len, target - acc))
      const t = solveT(seg, local, len, tolerance)
      const p = pointAt(seg, t)
      return { x: p.x, y: p.y, from: i, t, angle: angleAt(seg, t), length: total, distance: target }
    }
    acc += len
  }
  // 理论上走不到这里（isLast 分支一定返回）
  return { ...empty, x: start.x, y: start.y, from: 0, length: total, distance: target }
}

/* ============================================================
 * 最近点
 * ============================================================ */

/** 点到线段的距离平方（测试与展平判据用） */
function sqDistToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2
}

/**
 * 段上离点 (x,y) 最近的位置。
 * 直线段用投影（精确）；曲线段先等距粗采样定位，再在相邻区间做黄金分割细化
 * （不用牛顿法：反手手柄会产生尖点，二阶导在尖点附近不可靠）。
 * @param {BezierSegment} seg
 * @param {number} x
 * @param {number} y
 * @param {{samples?:number}} [options] 粗采样段数（默认 16）
 * @returns {{t:number, x:number, y:number, dist:number}}
 */
export function closestPointOnSegment(seg, x, y, options = {}) {
  if (seg.straight) {
    const p = projectOntoSegment(seg, x, y)
    return { t: p.t, x: p.x, y: p.y, dist: p.dist }
  }
  const samples = Math.max(4, Math.floor(options.samples) || 16)
  let bestT = 0
  let bestSq = Infinity
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    const p = pointAt(seg, t)
    const sq = (p.x - x) ** 2 + (p.y - y) ** 2
    if (sq < bestSq) {
      bestSq = sq
      bestT = t
    }
  }
  // 黄金分割：在 bestT 左右各一格内找极小
  const step = 1 / samples
  let lo = Math.max(0, bestT - step)
  let hi = Math.min(1, bestT + step)
  const phi = (Math.sqrt(5) - 1) / 2
  for (let i = 0; i < 40; i++) {
    const a = hi - phi * (hi - lo)
    const b = lo + phi * (hi - lo)
    const pa = pointAt(seg, a)
    const pb = pointAt(seg, b)
    const da = (pa.x - x) ** 2 + (pa.y - y) ** 2
    const db = (pb.x - x) ** 2 + (pb.y - y) ** 2
    if (da < db) hi = b
    else lo = a
  }
  bestT = (lo + hi) / 2
  const p = pointAt(seg, bestT)
  return { t: bestT, x: p.x, y: p.y, dist: Math.hypot(p.x - x, p.y - y) }
}

/**
 * 直线段的投影（t 钳制到 [0,1]）。
 * @returns {{t:number, x:number, y:number, dist:number}}
 */
function projectOntoSegment(seg, x, y) {
  const dx = seg.p3.x - seg.p0.x
  const dy = seg.p3.y - seg.p0.y
  const lenSq = dx * dx + dy * dy
  let t = lenSq === 0 ? 0 : ((x - seg.p0.x) * dx + (y - seg.p0.y) * dy) / lenSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const px = seg.p0.x + t * dx
  const py = seg.p0.y + t * dy
  return { t, x: px, y: py, dist: Math.hypot(x - px, y - py) }
}

/**
 * 整条路径上离点 (x,y) 最近的位置（命中测试用）。
 * 逐段先比控制点包围盒（安全剪枝：盒子的距离 ≤ 真实距离），再算段内最近点。
 * @param {number[]} points
 * @param {number} x
 * @param {number} y
 * @param {{closed?:boolean, samples?:number}} [options]
 * @returns {{from:number, t:number, x:number, y:number, dist:number}|null} 空路返回 null
 */
export function closestPoint(points, x, y, options = {}) {
  const closed = !!options.closed
  const n = nodeCount(points)
  const count = segmentCount(points, closed)
  if (count === 0) return null
  let best = null
  for (let i = 0; i < count; i++) {
    const seg = segmentByIndex(points, i, n, closed)
    const boxDist = sqDistToBounds(seg, x, y)
    if (best && boxDist > best.dist * best.dist) continue
    const p = closestPointOnSegment(seg, x, y, options)
    if (!best || p.dist < best.dist) best = { from: i, t: p.t, x: p.x, y: p.y, dist: p.dist }
  }
  return best
}

/** 点到段控制点包围盒的距离平方（盒子内为 0） */
function sqDistToBounds(seg, x, y) {
  const minX = Math.min(seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x)
  const maxX = Math.max(seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x)
  const minY = Math.min(seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y)
  const maxY = Math.max(seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y)
  const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0
  const dy = y < minY ? minY - y : y > maxY ? y - maxY : 0
  return dx * dx + dy * dy
}

/* ============================================================
 * 展平（采样成折线；LOD 简化与命中的入口）
 * ============================================================ */

/**
 * 段是否平到可以不再细分。
 * 判据：控制点到**弦段**的距离 ≤ tolerance（保守：实际曲线偏差比它小）。
 * 用「到线段」而不是「到直线」，这样反手手柄沿弦方向伸出（真实几何会超出端点）也能被抓到。
 */
function flatEnough(seg, tolerance) {
  const d1 = sqDistToSegment(seg.p1.x, seg.p1.y, seg.p0.x, seg.p0.y, seg.p3.x, seg.p3.y)
  const d2 = sqDistToSegment(seg.p2.x, seg.p2.y, seg.p0.x, seg.p0.y, seg.p3.x, seg.p3.y)
  return d1 <= tolerance * tolerance && d2 <= tolerance * tolerance
}

/** 把一个段展平后追加进 out（含终点，不含起点） */
function flattenInto(seg, tolerance, depth, out) {
  if (seg.straight || depth <= 0 || flatEnough(seg, tolerance)) {
    out.push({ x: seg.p3.x, y: seg.p3.y })
    return
  }
  const { left, right } = splitAt(seg, 0.5)
  flattenInto(left, tolerance, depth - 1, out)
  flattenInto(right, tolerance, depth - 1, out)
}

/**
 * 把整条路径展平成折线（`{x,y}` 数组）。
 * 闭合路返回**首尾不重复**的环（末点 ≠ 首点），可直接当多边形用。
 * @param {number[]} points
 * @param {{closed?:boolean, tolerance?:number, maxDepth?:number}} [options]
 * @returns {Array<{x:number, y:number}>}
 */
export function flatten(points, options = {}) {
  const n = nodeCount(points)
  if (n === 0) return []
  const closed = !!options.closed
  const tolerance = options.tolerance > 0 ? options.tolerance : FLATTEN_TOLERANCE
  const maxDepth = Number.isInteger(options.maxDepth) ? options.maxDepth : MAX_FLATTEN_DEPTH
  const out = [{ x: points[0], y: points[1] }]
  const count = segmentCount(points, closed)
  for (let i = 0; i < count; i++) {
    flattenInto(segmentByIndex(points, i, n, closed), tolerance, maxDepth, out)
  }
  const last = out[out.length - 1]
  if (closed && out.length > 1 && last.x === out[0].x && last.y === out[0].y) out.pop()
  return out
}

/**
 * 整条路径的控制点包围盒（保守上界：贝塞尔必落在控制点凸包内）。
 * 裁剪与 LOD 用；精确包围盒需要解极值，这里不需要。
 * @param {number[]} points
 * @param {boolean} [closed]
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function boundsOfPath(points, closed = false) {
  const n = nodeCount(points)
  if (n === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const push = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  for (let i = 0; i < n; i++) push(points[i * STRIDE], points[i * STRIDE + 1])
  const count = segmentCount(points, closed)
  for (let i = 0; i < count; i++) {
    const seg = segmentByIndex(points, i, n, closed)
    push(seg.p1.x, seg.p1.y)
    push(seg.p2.x, seg.p2.y)
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY }
}
