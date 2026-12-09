/**
 * l0-geom · 贝塞尔/直线段纯几何求交（零外部依赖，供 l1-derive / l4-hit / l5-commands 复用）
 *
 * ── 设计 ────────────────────────────────────────────────────────
 * - 直线 × 直线：解析求交，O(1)；
 * - 曲线参与：按固定步长采样折线 → 折线求交得初值 → 切向量牛顿迭代精化到 1e-9 km；
 * - 单段自交：检测单条三次贝塞尔的非相邻采样折线段，精化并过滤 `|ta - tb| < 1e-3`。
 */

import { pointAt, tangentAt } from './bezier.js'

const CURVE_SAMPLES = 24
const CLUSTER_TOL = 1e-5
const STRIDE = 7

function clamp01(t) {
  const n = Number(t)
  if (!Number.isFinite(n)) return 0
  return n < 0 ? 0 : n > 1 ? 1 : n
}

/** 单段控制多边形包围盒（严格包住整条三次贝塞尔曲线） */
export function segmentBounds(seg) {
  if (!seg) return null
  const xs = [seg.p0.x, seg.p1.x, seg.p2.x, seg.p3.x]
  const ys = [seg.p0.y, seg.p1.y, seg.p2.y, seg.p3.y]
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}

/** 整条 stride-7 路径（含手柄）的包围盒 */
export function pathBounds(points) {
  if (!Array.isArray(points) || points.length < STRIDE) return null
  const n = Math.floor(points.length / STRIDE)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE
    const x = points[k]
    const y = points[k + 1]
    const ix = points[k + 3]
    const iy = points[k + 4]
    const ox = points[k + 5]
    const oy = points[k + 6]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (ix < minX) minX = ix
    if (iy < minY) minY = iy
    if (ix > maxX) maxX = ix
    if (iy > maxY) maxY = iy
    if (ox < minX) minX = ox
    if (oy < minY) minY = oy
    if (ox > maxX) maxX = ox
    if (oy > maxY) maxY = oy
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}

/** 两个 AABB 是否相交 */
export function boxesOverlap(a, b, pad = 0) {
  if (!a || !b) return false
  return a.minX - pad <= b.maxX && b.minX - pad <= a.maxX && a.minY - pad <= b.maxY && b.minY - pad <= a.maxY
}

function polylineOfSegment(seg, samples = CURVE_SAMPLES) {
  if (seg.straight) {
    return [
      { x: seg.p0.x, y: seg.p0.y, u: 0 },
      { x: seg.p3.x, y: seg.p3.y, u: 1 },
    ]
  }
  const out = new Array(samples + 1)
  for (let i = 0; i <= samples; i++) {
    const u = i / samples
    const p = pointAt(seg, u)
    out[i] = { x: p.x, y: p.y, u }
  }
  return out
}

/** 两条线段的交点（参数 u/v ∈ [0,1]）；平行/退化返回 null */
export function intersectLineSegments(p1, p2, p3, p4) {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x)
  if (!(Math.abs(d) > 1e-14)) return null
  const u = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d
  const v = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d
  if (!(u >= -1e-9 && u <= 1 + 1e-9 && v >= -1e-9 && v <= 1 + 1e-9)) return null
  return { x: p1.x + u * (p2.x - p1.x), y: p1.y + u * (p2.y - p1.y), u: clamp01(u), v: clamp01(v) }
}

/** 用两条曲线的切向量做牛顿迭代，精化交点参数 (ta, tb) */
function refineIntersection(a, b, ta, tb, tol = CLUSTER_TOL) {
  let nearest = null
  for (let i = 0; i < 10; i++) {
    const pa = pointAt(a, ta)
    const pb = pointAt(b, tb)
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const dist = Math.hypot(dx, dy)
    const pt = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2, ta, tb }
    if (dist <= 1e-9) return pt
    if (dist <= tol) nearest = pt
    const va = tangentAt(a, ta)
    const vb = tangentAt(b, tb)
    const det = va.x * vb.y - va.y * vb.x
    if (Math.abs(det) <= 1e-12 * Math.hypot(va.x, va.y) * Math.hypot(vb.x, vb.y)) break
    const nextA = ta + (dx * vb.y - dy * vb.x) / det
    const nextB = tb + (dx * va.y - dy * va.x) / det
    if (nextA < -1e-9 || nextA > 1 + 1e-9 || nextB < -1e-9 || nextB > 1 + 1e-9) break
    ta = clamp01(nextA)
    tb = clamp01(nextB)
  }
  return nearest
}

function dedupeHits(hits, tol = CLUSTER_TOL) {
  const out = []
  for (const h of hits) {
    const dup = out.some(
      (prev) =>
        Math.hypot(prev.x - h.x, prev.y - h.y) <= tol &&
        Math.abs(prev.ta - h.ta) <= 1e-3 &&
        Math.abs(prev.tb - h.tb) <= 1e-3,
    )
    if (!dup) out.push(h)
  }
  return out
}

/**
 * 两条贝塞尔/直线段求交（含 AABB 预筛与重复去重）。
 * @param {object} segA @param {object} segB
 * @param {{samples?:number, tol?:number}} [options]
 * @returns {Array<{x:number, y:number, ta:number, tb:number}>}
 */
export function intersectSegments(segA, segB, options = {}) {
  if (!segA || !segB) return []
  const bA = options.boundsA ?? segmentBounds(segA)
  const bB = options.boundsB ?? segmentBounds(segB)
  const tol = options.tol ?? CLUSTER_TOL
  if (!boxesOverlap(bA, bB, tol)) return []

  if (segA.straight && segB.straight) {
    const hit = intersectLineSegments(segA.p0, segA.p3, segB.p0, segB.p3)
    return hit ? [{ x: hit.x, y: hit.y, ta: hit.u, tb: hit.v }] : []
  }

  const samples = options.samples ?? CURVE_SAMPLES
  const pa = options.polyA ?? polylineOfSegment(segA, samples)
  const pb = options.polyB ?? polylineOfSegment(segB, samples)
  const raw = []
  for (let m = 0; m + 1 < pa.length; m++) {
    const a1 = pa[m]
    const a2 = pa[m + 1]
    const ax0 = a1.x < a2.x ? a1.x : a2.x
    const ax1 = a1.x > a2.x ? a1.x : a2.x
    const ay0 = a1.y < a2.y ? a1.y : a2.y
    const ay1 = a1.y > a2.y ? a1.y : a2.y
    for (let n = 0; n + 1 < pb.length; n++) {
      const b1 = pb[n]
      const b2 = pb[n + 1]
      if ((b1.x < ax0 && b2.x < ax0) || (b1.x > ax1 && b2.x > ax1)) continue
      if ((b1.y < ay0 && b2.y < ay0) || (b1.y > ay1 && b2.y > ay1)) continue
      const hit = intersectLineSegments(a1, a2, b1, b2)
      if (!hit) continue
      const ta = clamp01(a1.u + (a2.u - a1.u) * hit.u)
      const tb = clamp01(b1.u + (b2.u - b1.u) * hit.v)
      const pt = refineIntersection(segA, segB, ta, tb, tol)
      if (pt) raw.push(pt)
    }
  }
  return dedupeHits(raw, tol)
}

/**
 * 单条三次贝塞尔曲线自交检测（直线段恒返回空）。
 * @param {object} seg
 * @param {{samples?:number, tol?:number}} [options]
 * @returns {Array<{x:number, y:number, ta:number, tb:number}>} 满足 `ta < tb`
 */
export function selfIntersectSegment(seg, options = {}) {
  if (!seg || seg.straight) return []
  const samples = options.samples ?? CURVE_SAMPLES
  const tol = options.tol ?? CLUSTER_TOL
  const poly = polylineOfSegment(seg, samples)
  const raw = []
  for (let m = 0; m + 1 < poly.length; m++) {
    for (let n = m + 2; n + 1 < poly.length; n++) {
      const hit = intersectLineSegments(poly[m], poly[m + 1], poly[n], poly[n + 1])
      if (!hit) continue
      const ta = clamp01(poly[m].u + (poly[m + 1].u - poly[m].u) * hit.u)
      const tb = clamp01(poly[n].u + (poly[n + 1].u - poly[n].u) * hit.v)
      if (Math.abs(tb - ta) < 1e-3) continue
      const pt = refineIntersection(seg, seg, ta, tb, tol)
      if (pt && Math.abs(pt.tb - pt.ta) >= 1e-3) {
        const lo = Math.min(pt.ta, pt.tb)
        const hi = Math.max(pt.ta, pt.tb)
        raw.push({ x: pt.x, y: pt.y, ta: lo, tb: hi })
      }
    }
  }
  return dedupeHits(raw, tol)
}
