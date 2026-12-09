/**
 * l0-geom · 地块的**曲线口径**（E-5 组 1；B1 / B3 / B4 / B5 / B10 的根）
 *
 * ── 为什么需要这个文件（根因）─────────────────────────────────
 * 地块的环带手柄，**画面**由 `l3-backend/canvas.js` 按三次贝塞尔描、`fake-build.js` 用
 * `geometry:{type:'bezier'}`；而**布尔**与**命中**（`l4-hit · regionFillBlock`、
 * `featureHitsRect`）曾经只取节点弦（`[x,y]` 连直线）。
 * 于是手柄把曲线鼓到弦外的地方：画得出来、点不中（B3 / B4 / B5），布尔还会把鼓包**切掉**（B10）。
 * 本文件把"面"统一成**展平后的曲线**，并负责布尔之后把曲线**还原**回手柄。
 *
 * ── 三件事（本文件只做这三件，算法都复用 `bezier.js`）────────────
 * 1. **展平**：`flattenCurvedRing` 逐段细分（偏差 ≤ tolerance），同时记下每个采样点的
 *    `{seg, t}` 溯源；直线段只落一个端点（不无谓加点）。
 * 2. **曲线源**：`curveRegionSource` / `curveRingSource` / `mergeCurveSources` 把若干环
 *    （块 + 洞）展平成一个 `MultiPolygon`（喂 `polygon-clipping`）+ 一份溯源索引。
 * 3. **回写**：`restoreCurveHandles` 把布尔输出的每个顶点对回**原曲线**，按 de Casteljau
 *    在 `[t0,t1]` 上切出子曲线 → 新节点的 in/out 手柄、原节点的原手柄全部**保形**回来。
 *
 * ── 为什么是"逐边溯源"而不是"逐点找回手柄"──────────────────────
 * 布尔输出只有顶点，没有"这条边属于哪条曲线"。只看顶点会把**两条曲线在交点处
 * 各取一半**（交点同时属于两条曲线），切出来的手柄就指向错误的一侧、甚至打结。
 * 所以判据挂在**边**上：两端点都在同一条源曲线上、且这条边**顺着**该曲线的弧长走
 * （弦长 ≈ 弧长，防止"跨过鼓包的一条直边"被误认成曲线）→ 这一条边才算"曲线边"。
 * 相邻的连续曲线边再合并成一段（`run`），一个 run 输出**一个**节点对 + 一条三次曲线 ——
 * 所以展平产生的一串采样点不会留在数据里（4 个角的曲线环转一圈还是 4 个节点）。
 *
 * ── 与 `polygon.js` 的分工 ──────────────────────────────────────
 * `polygon.js` 仍是"节点弦"的底座（`ringFromNodes` / `ringToNodes` / 块洞对齐 / 布尔库封装）；
 * **地块的布尔与命中不要再走弦版**，一律走本文件（`PROGRESS.md` 组 1 的验收口径）。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数，无状态。可观测数据：
 * - `flattenCurvedRing(...).ring.length`：展平后的采样点数（容差越细越多）；
 * - `restoreCurveHandles(...).stats = {rings, nodes, curves, corners}`：
 *   多少节点拿回了曲线手柄、多少是真空出来的角点 —— 这就是 B10"鼓包没丢"的量化证据；
 * - 单测 `region-geometry.test.js` 直接断言"转一圈节点数不变 / 手柄逐点相等 / 面积误差"。
 *
 * ── 坑 ────────────────────────────────────────────────────────
 * - **直线段必须保持"角点"**：`subCurve` 对 `straight` 段返回手柄自指，否则一条直线会被写成
 *   两个共线手柄（数据上不再是角点，编辑器会画出多余的手柄）。
 * - **展平容差是绝对长度（km）**：布尔口径用 `CURVE_TOLERANCE`（10 cm，坐标精度 1 mm 的 100 倍）；
 *   命中在**屏幕空间**展平（`0.25 px`），因为"看不出来"才是命中的标准。
 * - **`t` 的两种参数化**：直线段在 `bezier.js` 里是"弦长线性"，三次式是缓动的。本文件对直线
 *   段只用 `t=0/1`（不细分），所以两种参数化在端点重合，不会互相污染。
 */

import { closestPointOnSegment, segmentAt } from './bezier.js'
import { STRIDE } from './polygon.js'

/** 布尔口径的展平偏差上限（km）：10 cm = 坐标精度 1 mm 的 100 倍 */
export const CURVE_TOLERANCE = 1e-4

/** 单条环的采样点上限（病态手柄的兜底；超了就停止细分） */
const MAX_POINTS = 4096

/** 展平递归深度上限 */
const MAX_DEPTH = 14

/** 连续曲线边的 `t` 允许误差（兼容交点处的几何精化误差） */
const T_EPS = 1e-6
const T_CONT_EPS = 1e-4

/** 视为同一点的阈值（km） */
const SAME_POINT_EPS = 1e-9

/** 1 mm 整数键（与 `polygon.js` 的量化口径一致） */
function microKey(x, y) {
  return `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`
}

/* ============================================================
 * 段与控制点
 * ============================================================ */

/**
 * 环的全部段（闭合：n 个节点 = n 段，末段 `n-1 → 0`）。
 * @param {number[]} points stride 7 节点数组
 * @param {number} [stride]
 * @returns {Array<{seg:number, p0:object, p1:object, p2:object, p3:object, straight:boolean}>}
 */
function ringCurves(points, stride = STRIDE) {
  const n = Array.isArray(points) ? Math.floor(points.length / stride) : 0
  const out = []
  if (n < 2) return out
  for (let i = 0; i < n; i++) {
    const seg = segmentAt(points, i, true)
    if (!seg) continue
    const curve = { seg: i, p0: seg.p0, p1: seg.p1, p2: seg.p2, p3: seg.p3, straight: !!seg.straight }
    out.push(curve)
  }
  return out
}

/** 三次式求值（**不用** `bezier.js · pointAt` 的直线线性化：这里必须是真的三次参数化） */
function cubicPoint(curve, t) {
  const mt = 1 - t
  const a = mt * mt * mt
  const b = 3 * mt * mt * t
  const c = 3 * mt * t * t
  const d = t * t * t
  return {
    x: a * curve.p0.x + b * curve.p1.x + c * curve.p2.x + d * curve.p3.x,
    y: a * curve.p0.y + b * curve.p1.y + c * curve.p2.y + d * curve.p3.y,
  }
}

/** 三次式一阶导（未归一化） */
function cubicTangent(curve, t) {
  const mt = 1 - t
  const ax = curve.p1.x - curve.p0.x
  const ay = curve.p1.y - curve.p0.y
  const bx = curve.p2.x - curve.p1.x
  const by = curve.p2.y - curve.p1.y
  const cx = curve.p3.x - curve.p2.x
  const cy = curve.p3.y - curve.p2.y
  return {
    x: 3 * (mt * mt * ax + 2 * mt * t * bx + t * t * cx),
    y: 3 * (mt * mt * ay + 2 * mt * t * by + t * t * cy),
  }
}

function clamp01(t) {
  return t <= 0 ? 0 : t >= 1 ? 1 : t
}

function lerpPoint(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

/**
 * `[t0,t1]` 上的**子三次曲线**（de Casteljau 的等价写法：端点 + 切线 /3）。
 * `t1 < t0` 自动反向（控制点倒序、手柄互换）；直线段退化成"手柄自指"的直线。
 * @param {object} curve `ringCurves` 的一项
 * @param {number} t0 @param {number} t1
 * @returns {{p0:object, p1:object, p2:object, p3:object}}
 */
function subCurve(curve, t0, t1) {
  const a = clamp01(t0)
  const b = clamp01(t1)
  if (curve.straight) {
    const q0 = lerpPoint(curve.p0, curve.p3, a)
    const q3 = lerpPoint(curve.p0, curve.p3, b)
    return { p0: q0, p1: { x: q0.x, y: q0.y }, p2: { x: q3.x, y: q3.y }, p3: q3 }
  }
  if (b < a) {
    const forward = subCurve(curve, b, a)
    return { p0: forward.p3, p1: forward.p2, p2: forward.p1, p3: forward.p0 }
  }
  const q0 = cubicPoint(curve, a)
  const q3 = cubicPoint(curve, b)
  const da = cubicTangent(curve, a)
  const db = cubicTangent(curve, b)
  const d = (b - a) / 3
  return {
    p0: q0,
    p1: { x: q0.x + da.x * d, y: q0.y + da.y * d },
    p2: { x: q3.x - db.x * d, y: q3.y - db.y * d },
    p3: q3,
  }
}

/* ============================================================
 * 展平（带 {seg, t} 溯源）
 * ============================================================ */

/** 点到线段的距离平方 */
function sqDistToSegment(px, py, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  let t = lenSq === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / lenSq
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return (px - (a.x + t * dx)) ** 2 + (py - (a.y + t * dy)) ** 2
}

/** 段平到可以不再细分：两个控制点到弦的距离都 ≤ tolerance（与 `bezier.js · flatEnough` 同判据） */
function flatEnough(curve, tolerance) {
  const tol2 = tolerance * tolerance
  return (
    sqDistToSegment(curve.p1.x, curve.p1.y, curve.p0, curve.p3) <= tol2 &&
    sqDistToSegment(curve.p2.x, curve.p2.y, curve.p0, curve.p3) <= tol2
  )
}

function pushPoint(ring, track, x, y, seg, t) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  const last = ring[ring.length - 1]
  if (last && Math.abs(last.x - x) <= SAME_POINT_EPS && Math.abs(last.y - y) <= SAME_POINT_EPS) return
  ring.push({ x, y })
  track.push({ seg, t })
}

/**
 * 把源曲线的一段 `[ta,tb]`（**源曲线的绝对参数**）细分后追加进 out。
 * 每级都用 `subCurve(源曲线, ta, tb)` 取真实子曲线判"够平了吗"，所以递归不改参数化。
 */
function flattenRange(curve, ta, tb, tolerance, ring, track, depth) {
  const sub = subCurve(curve, ta, tb)
  if (curve.straight || depth <= 0 || flatEnough(sub, tolerance) || ring.length >= MAX_POINTS) {
    pushPoint(ring, track, sub.p3.x, sub.p3.y, curve.seg, tb)
    return
  }
  const mid = (ta + tb) / 2
  flattenRange(curve, ta, mid, tolerance, ring, track, depth - 1)
  flattenRange(curve, mid, tb, tolerance, ring, track, depth - 1)
}

/**
 * 把一条环展平成折线（**开环**：不重复首点，n 个采样点 = n 条边）。
 * 每个采样点带 `{seg, t}`：`seg` 是源段下标，`t` 是该段上的参数（0…1）。
 * @param {number[]} points stride 7 节点数组（闭合环）
 * @param {{stride?:number, tolerance?:number}} [options]
 * @returns {{ring:Array<{x:number,y:number}>, track:Array<{seg:number,t:number}>}}
 */
export function flattenCurvedRing(points, options = {}) {
  const stride = Number.isInteger(options.stride) && options.stride > 0 ? options.stride : STRIDE
  const tolerance = options.tolerance > 0 ? options.tolerance : CURVE_TOLERANCE
  const n = Array.isArray(points) ? Math.floor(points.length / stride) : 0
  const ring = []
  const track = []
  if (n < 3) return { ring, track }
  pushPoint(ring, track, points[0], points[1], 0, 0)
  for (const curve of ringCurves(points, stride)) {
    if (curve.straight) pushPoint(ring, track, curve.p3.x, curve.p3.y, curve.seg, 1)
    else flattenRange(curve, 0, 1, tolerance, ring, track, MAX_DEPTH)
  }
  // 末点回到首点（环的闭合采样点）→ 去掉，保持开环
  while (ring.length > 1) {
    const first = ring[0]
    const last = ring[ring.length - 1]
    if (Math.abs(first.x - last.x) <= SAME_POINT_EPS && Math.abs(first.y - last.y) <= SAME_POINT_EPS) {
      ring.pop()
      track.pop()
    } else break
  }
  return { ring, track }
}

/* ============================================================
 * 曲线源（MultiPolygon + 溯源索引）
 * ============================================================ */

function emptySource() {
  return { geometry: [], curves: [], flatIndex: new Map(), tolerance: CURVE_TOLERANCE }
}

/** 控制点包围盒（搜索剪枝用；贝塞尔落在控制点凸包内，是保守上界） */
function boundsOfCurve(curve) {
  const minX = Math.min(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x)
  const maxX = Math.max(curve.p0.x, curve.p1.x, curve.p2.x, curve.p3.x)
  const minY = Math.min(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y)
  const maxY = Math.max(curve.p0.y, curve.p1.y, curve.p2.y, curve.p3.y)
  return { minX, minY, maxX, maxY }
}

/** 一条环 → 曲线源（`blocks[0]` 是外环，其余是它的洞） */
function addBlock(source, points, holes, tolerance) {
  const rings = [points, ...(Array.isArray(holes) ? holes : [])]
  const polygon = []
  rings.forEach((ringPoints, ringIndex) => {
    const flat = flattenCurvedRing(ringPoints, { tolerance })
    if (flat.ring.length < 3) return
    const closed = flat.ring.map((p) => [p.x, p.y])
    closed.push([flat.ring[0].x, flat.ring[0].y])
    polygon.push(closed)
    const curvesOfRing = []
    for (const curve of ringCurves(ringPoints)) {
      const item = { ...curve, ring: ringIndex, bounds: boundsOfCurve(curve) }
      curvesOfRing.push(item)
      source.curves.push(item)
    }
    const bySeg = new Map(curvesOfRing.map((curve) => [curve.seg, curve]))
    flat.track.forEach((tr, i) => {
      const curve = bySeg.get(tr.seg)
      if (!curve) return
      const key = microKey(flat.ring[i].x, flat.ring[i].y)
      const list = source.flatIndex.get(key)
      if (list) list.push({ curve, t: tr.t })
      else source.flatIndex.set(key, [{ curve, t: tr.t }])
    })
  })
  if (polygon.length) source.geometry.push(polygon)
}

/**
 * 一个地块（主块 + 副块 + 各自的洞）→ 曲线源。
 * @param {{points?:number[], pieces?:number[][], holes?:number[][][]}} region
 * @param {{tolerance?:number}} [options]
 */
export function curveRegionSource(region, options = {}) {
  const tolerance = options.tolerance > 0 ? options.tolerance : CURVE_TOLERANCE
  const source = emptySource()
  source.tolerance = tolerance
  const blocks = [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
  blocks.forEach((points, blockIndex) => {
    if (!Array.isArray(points)) return
    const holes = Array.isArray(region?.holes) ? region.holes[blockIndex] : null
    addBlock(source, points, holes, tolerance)
  })
  return source
}

/** 一条环（草稿）→ 曲线源 */
export function curveRingSource(points, options = {}) {
  const tolerance = options.tolerance > 0 ? options.tolerance : CURVE_TOLERANCE
  const source = emptySource()
  source.tolerance = tolerance
  if (Array.isArray(points)) addBlock(source, points, null, tolerance)
  return source
}

/**
 * 合并若干曲线源（多选布尔 / "目标 + 草稿"）。
 * 曲线对象保持**引用相等**，跨源合并后同一 curve 的身份仍然可用（靠 `===` 判 run）。
 */
export function mergeCurveSources(list) {
  const out = emptySource()
  out.tolerance = 0
  for (const source of Array.isArray(list) ? list : []) {
    if (!source) continue
    out.geometry.push(...source.geometry)
    out.curves.push(...source.curves)
    // 合并后的判据容差取**最松**的那份：宁愿多认一条曲线边，也不要因容差太小漏掉（漏了就是角点）
    out.tolerance = Math.max(out.tolerance, source.tolerance > 0 ? source.tolerance : CURVE_TOLERANCE)
    for (const [key, items] of source.flatIndex) {
      const own = out.flatIndex.get(key)
      if (own) own.push(...items)
      else out.flatIndex.set(key, items.slice())
    }
  }
  if (!(out.tolerance > 0)) out.tolerance = CURVE_TOLERANCE
  return out
}

/* ============================================================
 * 回写：布尔输出 → 带曲线手柄的节点环
 * ============================================================ */

/** 曲线在 `[t0,t1]` 上的**采样弧长**（16 段折线；够用来判"这条边是不是顺着曲线走的"） */
function arcLengthOf(curve, t0, t1) {
  const sub = subCurve(curve, t0, t1)
  let len = 0
  let prev = sub.p0
  for (let k = 1; k <= 16; k++) {
    const p = curve.straight ? lerpPoint(sub.p0, sub.p3, k / 16) : cubicPoint(sub, k / 16)
    len += Math.hypot(p.x - prev.x, p.y - prev.y)
    prev = p
  }
  return len
}

/**
 * "这条边确实顺着这条曲线走吗"：弦长 ≈ 弧长（差 ≤ 8×容差）。
 * 反例（必须拒绝）：一条**跨过鼓包**的直边 —— 两端点都在曲线上，但弧长比弦长大得多。
 */
function runsAlongCurve(curve, t0, t1, tolerance) {
  const sub = subCurve(curve, t0, t1)
  const chord = Math.hypot(sub.p3.x - sub.p0.x, sub.p3.y - sub.p0.y)
  return arcLengthOf(curve, t0, t1) <= chord + 8 * tolerance
}

/** 沿指定曲线在 `refT` 附近（或整段）找离目标点 `pt` 最近的合法参数 t（支持自交单段曲线按局部最近匹配） */
function findMatchingTOnCurve(curve, pt, refT, eps, tolerance) {
  if (curve.straight) {
    const dx = curve.p3.x - curve.p0.x
    const dy = curve.p3.y - curve.p0.y
    const len2 = dx * dx + dy * dy
    if (!(len2 > 1e-18)) return null
    const t = clamp01(((pt[0] - curve.p0.x) * dx + (pt[1] - curve.p0.y) * dy) / len2)
    const q = lerpPoint(curve.p0, curve.p3, t)
    if (Math.hypot(q.x - pt[0], q.y - pt[1]) > eps) return null
    return Math.abs(t - refT) > T_EPS ? t : null
  }
  // ① 先试整段最近点
  const near = closestPointOnSegment(curve, pt[0], pt[1])
  if (near && near.dist <= eps && Math.abs(near.t - refT) > T_EPS && runsAlongCurve(curve, refT, near.t, tolerance)) {
    return near.t
  }
  // ② 若单段自交导致整段最近点落到另一支上：在 refT 邻域做细采样 + 牛顿精化
  const chord = Math.hypot(
    cubicPoint(curve, refT).x - pt[0],
    cubicPoint(curve, refT).y - pt[1],
  )
  const samples = 48
  let bestT = null
  let bestDist = eps
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    if (Math.abs(t - refT) <= T_EPS) continue
    const q = cubicPoint(curve, t)
    if (Math.hypot(q.x - pt[0], q.y - pt[1]) > Math.max(eps * 20, chord * 0.6)) continue
    // 局部牛顿精化到曲线上最近点
    let u = t
    for (let it = 0; it < 6; it++) {
      const p = cubicPoint(curve, u)
      const d1 = cubicTangent(curve, u)
      const denom = d1.x * d1.x + d1.y * d1.y
      if (!(denom > 1e-18)) break
      const step = ((p.x - pt[0]) * d1.x + (p.y - pt[1]) * d1.y) / denom
      u = clamp01(u - step)
      if (Math.abs(step) < 1e-9) break
    }
    if (Math.abs(u - refT) <= T_EPS) continue
    const pu = cubicPoint(curve, u)
    const dist = Math.hypot(pu.x - pt[0], pu.y - pt[1])
    if (dist <= bestDist && runsAlongCurve(curve, refT, u, tolerance)) {
      bestDist = dist
      bestT = u
    }
  }
  return bestT
}

/**
 * 一条输出边的溯源：`{curve, ta, tb}` 或 null。
 * 先查 1 mm 精确索引（绝大多数顶点都是原采样点）；一端为交点时复用另一端的精确 t 做局部匹配；
 * 两端都不在索引时再做全曲线几何搜索。
 */
function edgeProvenance(source, a, b, tolerance) {
  const la = source.flatIndex.get(microKey(a[0], a[1]))
  const lb = source.flatIndex.get(microKey(b[0], b[1]))
  if (la && lb) {
    let best = null
    for (const ca of la) {
      for (const cb of lb) {
        if (ca.curve !== cb.curve || Math.abs(ca.t - cb.t) <= T_EPS) continue
        if (!runsAlongCurve(ca.curve, ca.t, cb.t, tolerance)) continue
        const scale = ca.curve.straight ? 0 : Math.abs(ca.t - cb.t)
        if (!best || scale < best.scale) best = { curve: ca.curve, ta: ca.t, tb: cb.t, scale }
      }
    }
    if (best) return best
  }
  const eps = Math.max(tolerance * 3, 1e-5)
  if (la && !lb) {
    let best = null
    for (const ca of la) {
      const tb = findMatchingTOnCurve(ca.curve, b, ca.t, eps, tolerance)
      if (tb === null) continue
      const scale = ca.curve.straight ? 0 : Math.abs(tb - ca.t)
      if (!best || scale < best.scale) best = { curve: ca.curve, ta: ca.t, tb, scale }
    }
    if (best) return best
  }
  if (lb && !la) {
    let best = null
    for (const cb of lb) {
      const ta = findMatchingTOnCurve(cb.curve, a, cb.t, eps, tolerance)
      if (ta === null) continue
      const scale = cb.curve.straight ? 0 : Math.abs(cb.t - ta)
      if (!best || scale < best.scale) best = { curve: cb.curve, ta, tb: cb.t, scale }
    }
    if (best) return best
  }
  return searchEdgeCurve(source, a, b, tolerance)
}

/** 几何搜索：两端点都落在同一条源曲线上（布尔切出来的新交点走这里） */
function searchEdgeCurve(source, a, b, tolerance) {
  const eps = Math.max(tolerance * 3, 1e-7)
  let best = null
  for (const curve of source.curves) {
    const box = curve.bounds
    if (!box) continue
    if (
      a[0] < box.minX - eps || a[0] > box.maxX + eps || a[1] < box.minY - eps || a[1] > box.maxY + eps ||
      b[0] < box.minX - eps || b[0] > box.maxX + eps || b[1] < box.minY - eps || b[1] > box.maxY + eps
    ) continue
    const near = closestPointOnSegment(curve, a[0], a[1])
    if (near.dist > eps) continue
    const nearB = closestPointOnSegment(curve, b[0], b[1])
    if (nearB.dist > eps) continue
    if (Math.abs(near.t - nearB.t) <= T_EPS) continue
    if (!runsAlongCurve(curve, near.t, nearB.t, tolerance)) continue
    const score = near.dist + nearB.dist
    if (!best || score < best.score) best = { curve, ta: near.t, tb: nearB.t, score }
  }
  return best
}

/**
 * 一条输出环 → 带手柄的节点环（曲线**合并成段**：展平采样点不会留在数据里）。
 * @returns {{points:number[], nodes:number, curves:number, corners:number}}
 */
function rebuildRing(ring, source, stride, tolerance) {
  const n = Math.floor(ring.length / stride)
  const pair = []
  for (let i = 0; i < n; i++) pair.push([ring[i * stride], ring[i * stride + 1]])
  const z = Number.isFinite(ring[2]) ? ring[2] : 0
  const cornerRing = () => {
    const out = []
    for (let i = 0; i < n; i++) {
      const k = i * stride
      out.push(ring[k], ring[k + 1], z, ring[k], ring[k + 1], ring[k], ring[k + 1])
    }
    return { points: out, nodes: n, curves: 0, corners: n }
  }
  if (n < 3) return cornerRing()

  const edges = new Array(n)
  for (let i = 0; i < n; i++) edges[i] = edgeProvenance(source, pair[i], pair[(i + 1) % n], tolerance)

  // run 必须从**断开处**开始：布尔输出的起点是任意的（可能正好落在一条曲线中间），
  // 从那里顺着扫会把同一条曲线劈成首尾两段 → 转角拿到"半截曲线"的手柄（实测手柄被截短 1/4）。
  const continues = (before, after) =>
    !!before &&
    !!after &&
    before.curve === after.curve &&
    Math.abs(after.ta - before.tb) <= T_CONT_EPS &&
    (before.tb - before.ta) * (after.tb - after.ta) > 0
  let start = 0
  for (let k = 0; k < n; k++) {
    if (!continues(edges[(k - 1 + n) % n], edges[k])) {
      start = k
      break
    }
  }

  const runs = []
  let i = 0
  while (i < n) {
    const at = (start + i) % n
    const edge = edges[at]
    if (!edge) {
      runs.push({ startPoint: pair[at], curve: null })
      i += 1
      continue
    }
    let j = i
    let prev = edge
    let t1 = edge.tb
    while (j + 1 - i < n) {
      const next = edges[(start + j + 1) % n]
      if (!continues(prev, next)) break
      j += 1
      prev = next
      t1 = next.tb
    }
    runs.push({ startPoint: pair[at], curve: edge.curve, t0: edge.ta, t1 })
    i = j + 1
  }

  // 蝴蝶结 / 水滴瓣的常见合法形态只有 1 段（单曲线自交闭瓣）或 2 段（1 弧 + 1 弦/弧）；
  // 地块环要求 ≥3 节点：按 de Casteljau 精确平分最长曲线 run 补足到 3 节点，
  // 绝不能退回 cornerRing() 把 200+ 展平采样点倒回数据（防过拟合锯齿点暴增）。
  while (runs.length > 0 && runs.length < 3) {
    let bestIdx = -1
    let bestLen = -1
    for (let k = 0; k < runs.length; k++) {
      const r = runs[k]
      if (!r.curve || Math.abs(r.t1 - r.t0) <= T_EPS) continue
      const len = arcLengthOf(r.curve, r.t0, r.t1)
      const weight = r.curve.straight ? len * 0.5 : len
      if (weight > bestLen) {
        bestLen = weight
        bestIdx = k
      }
    }
    if (bestIdx < 0) return cornerRing()
    const target = runs[bestIdx]
    const tMid = (target.t0 + target.t1) / 2
    const midPt = target.curve.straight ? lerpPoint(target.curve.p0, target.curve.p3, tMid) : cubicPoint(target.curve, tMid)
    runs.splice(
      bestIdx,
      1,
      { startPoint: target.startPoint, curve: target.curve, t0: target.t0, t1: tMid },
      { startPoint: [midPt.x, midPt.y], curve: target.curve, t0: tMid, t1: target.t1 },
    )
  }
  if (runs.length < 3) return cornerRing()

  const nodes = runs.map((run) => {
    const p = run.startPoint
    return { x: p[0], y: p[1], ix: p[0], iy: p[1], ox: p[0], oy: p[1] }
  })
  let curves = 0
  runs.forEach((run, k) => {
    if (!run.curve) return
    const sub = subCurve(run.curve, run.t0, run.t1)
    nodes[k].ox = sub.p1.x
    nodes[k].oy = sub.p1.y
    const endNode = nodes[(k + 1) % runs.length]
    endNode.ix = sub.p2.x
    endNode.iy = sub.p2.y
    // 直线段（手柄自指）不算"曲线"：它只是把两个角连起来
    if (!(sub.p1.x === sub.p0.x && sub.p1.y === sub.p0.y && sub.p2.x === sub.p3.x && sub.p2.y === sub.p3.y)) curves += 1
  })
  let corners = 0
  for (const node of nodes) {
    if (node.ix === node.x && node.iy === node.y && node.ox === node.x && node.oy === node.y) corners += 1
  }

  const out = []
  for (const node of nodes) {
    out.push(node.x, node.y, z, node.ix, node.iy, node.ox, node.oy)
  }
  return { points: out, nodes: nodes.length, curves, corners }
}

const isRing = (ring, stride) => Array.isArray(ring) && ring.length >= 3 * stride

/**
 * 给 `geometryToParts()` 的输出回溯曲线手柄（主块 / 副块 / 洞一视同仁）。
 * @param {{points?:number[], pieces?:number[][], holes?:number[][][]}} parts
 * @param {object} source `curveRegionSource` / `mergeCurveSources` 的结果
 * @param {{stride?:number}} [options]
 * @returns {{parts:object, stats:{rings:number, nodes:number, curves:number, corners:number}}}
 */
export function restoreCurveHandles(parts, source, options = {}) {
  const stride = Number.isInteger(options.stride) && options.stride > 0 ? options.stride : STRIDE
  const tolerance = source?.tolerance > 0 ? source.tolerance : CURVE_TOLERANCE
  const stats = { rings: 0, nodes: 0, curves: 0, corners: 0 }
  const fix = (ring) => {
    if (!isRing(ring, stride)) return ring
    const rebuilt = rebuildRing(ring, source, stride, tolerance)
    stats.rings += 1
    stats.nodes += rebuilt.nodes
    stats.curves += rebuilt.curves
    stats.corners += rebuilt.corners
    return rebuilt.points
  }
  const out = { ...parts }
  if (Array.isArray(parts?.points)) out.points = fix(parts.points)
  if (Array.isArray(parts?.pieces)) out.pieces = parts.pieces.map(fix)
  if (Array.isArray(parts?.holes)) out.holes = parts.holes.map((list) => (Array.isArray(list) ? list.map(fix) : list))
  return { parts: out, stats }
}
