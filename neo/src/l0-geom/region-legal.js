/**
 * l0-geom · 地块的**非法形状**：检测（同步、零依赖）与合法化（异步、按需 clipper）
 *
 * ── 为什么需要这个文件（根因）────────────────────────────────────
 * 组 1 把"画面 / 命中 / 布尔"统一到展平曲线之后，非法形状**仍然能落库**：
 * 环自交（拖角、拖手柄、删点）、洞探出主环（拖洞）、副块互叠。这些形状在 evenodd 下
 * "画得出来"，但没有"合法块"的语义 —— 命中的归属要靠 `regionFillBlock` 兜底（B12），
 * 数据本身还是脏的（B10 的第二半）。本文件做两件事：
 * 1. **检测**：便宜、同步、零依赖 —— 只有真非法才值得去加载 clipper（D45 的体积口径）；
 * 2. **合法化**：把非法形状拆成若干合法块 / 洞（`SimplifyPolygons(pftEvenOdd)`，
 *    与画面 `ctx.fill('evenodd')` 同一口径），再按组 1 的 `restoreCurveHandles` **保形**回写。
 *
 * ── 三条口径（D48 / D49）─────────────────────────────────────────
 * 1. **检测在展平曲线上做**（`flattenCurvedRing`，容差 `CURVE_TOLERANCE` = 10 cm）：
 *    与画面/命中/布尔同一份几何。用节点弦检不出"手柄把环拖成自交"这一类。
 * 2. **面积的真值是"扫描线 evenodd 面积"**（{@link parityAreaOfRings}），不是鞋带公式：
 *    自交环的鞋带面积没有意义（蝴蝶结 `(0,0)(2,2)(2,0)(0,2)` 是 **0**，evenodd 是 2 km²）。
 *    合法化结果与它差 >2% → 整块不动（宁可留着麻花，也不许把用户的形状弄丢）。
 * 3. **不拆块也能是对的**：检测为合法 → 直接返回 `changed:false`，一个字节都不改。
 *
 * ── 与库的边界 ──────────────────────────────────────────────────
 * 用 `clipper-lib` 的 `Clipper.SimplifyPolygons`（白名单内、`offset.js` 已用）做"自交解缠"，
 * 本文件只做库不做的事：展平与回写、**扁平 Paths → MultiPolygon 的嵌套重建**
 * （Clipper 的输出没有"谁是谁的洞"）、面积接受判据、碎屑剔除。
 * ⚠ **必须动态 import**（`loadClipper`）：clipper 源码 260 KB，静态引会把主包撑大（D45）；
 * 合法路径上不该发出任何 clipper chunk 请求。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * - `detectRegionIllegal(...).stats = {rings, points, pairs, tests}`：判"花费多少"
 *   （`points` = 展平后的采样点数，`pairs` / `tests` = 自交判定的候选对数与实测对数）；
 * - `legalizeRegion(...).stats = {blocksBefore, blocksAfter, holesBefore, holesAfter,
 *   areaBefore, areaAfter, nodes, curves}`：拆了几块、面积变没变、多少手柄保形还原了。
 *
 * ── 坑 ─────────────────────────────────────────────────────────
 * - Clipper 输出是**扁平 Paths**（外环/洞只有绕向差别，没有嵌套信息）→ 这里按
 *   "**被多少个更大的环包含**"的奇偶层数重建嵌套（与 evenodd 一致），不能按绕向硬判。
 * - 1 mm 整数换算（`CLIPPER_SCALE = 1e6`）与 `offset.js` 同一口径：输出坐标正好落在 1 mm 网格上，
 *   于是 `region-curve.js` 的 1 mm 索引（`microKey`）还能命中，曲线手柄才回得去。
 * - 展平后采样点可能上千：检测是 O(n²) 线段两两求交（带 bbox 早退）。典型地块几十~几百点，
 *   实测见 `docs/changes/2026-12-05-E线-E5-组2-合法化.md`；合法形状要跑满（早退不成立），
 *   所以只在**提交**时跑，不进每帧路径。
 *
 * ── 为什么单文件 600+ 行（规则 5 的例外，D49）──────────────────────
 * 「什么算非法」和「怎么修」必须共用同一份**展平环 + 内点 / evenodd 层数**判据：
 * 检测说合法的形状，合法化必须也认为合法（否则每次提交都来回拆）；拆成两个文件极容易
 * 让两边各写一份判据而分叉 —— 那正是 B1 / B10 的病根（画面 / 命中 / 布尔三处口径不一致）。
 * 几何原语（展平、块洞转换、保形还原）都已经在 `region-curve.js` / `polygon.js` 里，本文件不再下沉。
 */

import {
  CURVE_TOLERANCE,
  curveRegionSource,
  flattenCurvedRing,
  restoreCurveHandles,
} from './region-curve.js'
import { geometryArea, geometryToParts, pointInRing, ringArea, ringRepresentative } from './polygon.js'

/** 节点数组步长 */
const STRIDE = 7

/** 叉积的零判据（km²）：只认"精确共线 / 端点落在线段上"，避免把擦边当自交 */
const EPS = 1e-12

/** 视为同一点的阈值（km）：1 µm */
const ON_EPS = 1e-9

/** Clipper 整数坐标倍率：1 km = 1e6（1 单位 = 1 mm；与 `offset.js` 同一口径） */
export const CLIPPER_SCALE = 1e6

/** 合法化结果与"扫描线 evenodd 面积"允许的相对误差（超过就整块不动） */
export const AREA_ACCEPT_RATIO = 0.02

/** 碎屑阈值：小于 `max(LEGAL_MIN_AREA, DEBRIS_RATIO × 最大块面积)` 的块直接丢掉 */
export const LEGAL_MIN_AREA = 1e-9
export const DEBRIS_RATIO = 1e-6

/** 扫描线采样行数（evenodd 面积的真值；成本 O(行 × 段)） */
export const PARITY_ROWS = 256

/** 检测的采样点上限：超过就把展平容差放大一档（只影响"检不检得出"，不影响合法化的精度） */
export const DETECT_MAX_POINTS = 1200

/* ============================================================
 * 环：展平 + 身份（块 / 洞）
 * ============================================================ */

/**
 * 地块的全部环（展平后）。`ring` = 块下标，`hole` = 洞下标（`null` = 外环）。
 * @param {object} region @param {number} tolerance
 * @returns {Array<{ring:number, hole:number|null, flat:Array<{x:number,y:number}>, closed:number[][]}>}
 */
function curvedRings(region, tolerance) {
  const out = []
  const push = (ring, hole, points) => {
    const flat = flattenCurvedRing(points, { tolerance })
    if (flat.ring.length < 3) return
    const closed = flat.ring.map((p) => [p.x, p.y])
    closed.push([closed[0][0], closed[0][1]])
    out.push({ ring, hole, flat: flat.ring, closed })
  }
  const blocks = [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
  blocks.forEach((points, ring) => {
    if (!Array.isArray(points) || points.length < 3 * STRIDE) return
    push(ring, null, points)
    const holes = Array.isArray(region?.holes) ? region.holes[ring] : null
    if (!Array.isArray(holes)) return
    holes.forEach((holePoints, hole) => {
      if (Array.isArray(holePoints) && holePoints.length >= 3 * STRIDE) push(ring, hole, holePoints)
    })
  })
  return out
}

/* ============================================================
 * 线段求交（检测的底座）
 * ============================================================ */

function crossOf(a, b, p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
}

function samePoint(a, b) {
  return Math.abs(a.x - b.x) <= ON_EPS && Math.abs(a.y - b.y) <= ON_EPS
}

/** `p` 是否落在（共线的）线段 ab 上 */
function onSegment(a, b, p) {
  if (Math.abs(crossOf(a, b, p)) > EPS) return false
  return (
    p.x >= Math.min(a.x, b.x) - ON_EPS &&
    p.x <= Math.max(a.x, b.x) + ON_EPS &&
    p.y >= Math.min(a.y, b.y) - ON_EPS &&
    p.y <= Math.max(a.y, b.y) + ON_EPS
  )
}

/**
 * 两条线段是否相交。
 * - `strict = false`（环**自交**判定）：端点落在另一条边上也算；
 * - `strict = true`（**环与环**之间）：只认真正的"穿过"。理由：合法化的输出会把
 *   "洞贴着块的边界"写成**共边**（缺口就是这么表达的，画面 evenodd 完全正确），
 *   把共边/擦边当越界会让合法化结果永远"还是非法"、来回拆。
 */
function segmentsCross(a, b, c, d, strict = false) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) - ON_EPS) return false
  if (Math.max(c.x, d.x) < Math.min(a.x, b.x) - ON_EPS) return false
  if (Math.max(a.y, b.y) < Math.min(c.y, d.y) - ON_EPS) return false
  if (Math.max(c.y, d.y) < Math.min(a.y, b.y) - ON_EPS) return false
  const d1 = crossOf(c, d, a)
  const d2 = crossOf(c, d, b)
  const d3 = crossOf(a, b, c)
  const d4 = crossOf(a, b, d)
  const straddle1 = (d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)
  const straddle2 = (d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS)
  if (straddle1 && straddle2) return true
  if (strict) return false
  if (Math.abs(d1) <= EPS && onSegment(c, d, a)) return true
  if (Math.abs(d2) <= EPS && onSegment(c, d, b)) return true
  if (Math.abs(d3) <= EPS && onSegment(a, b, c)) return true
  if (Math.abs(d4) <= EPS && onSegment(a, b, d)) return true
  return false
}

/** 两条环是否**互相穿过**（返回第一对相交的边，没有就 null） */
function ringsCross(A, B, stats) {
  const a = A.flat
  const b = B.flat
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i]
    const a1 = a[(i + 1) % a.length]
    if (samePoint(a0, a1)) continue
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j]
      const b1 = b[(j + 1) % b.length]
      if (samePoint(b0, b1)) continue
      stats.tests += 1
      if (segmentsCross(a0, a1, b0, b1, true)) return { segA: i, segB: j }
    }
  }
  return null
}

/** 一条环自己是否自交（跳过相邻段；返回第一对自交的边） */
function ringSelfCross(ring, stats) {
  const pts = ring.flat
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    if (samePoint(a, b)) continue
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue // 相邻段共享端点
      stats.pairs += 1
      const c = pts[j]
      const d = pts[(j + 1) % n]
      if (samePoint(c, d)) continue
      stats.tests += 1
      if (segmentsCross(a, b, c, d)) return { segA: i, segB: j }
    }
  }
  return null
}

/* ============================================================
 * 检测（同步、零依赖）
 * ============================================================ */

function verdict(reason, at, stats) {
  return { illegal: true, reason, at: at ?? null, stats }
}

/**
 * 环的**内部点**（严格在环里，不在边上）：按行的奇偶配对取"最宽的那一段"的中点。
 *
 * 为什么不用"最长边的中点"：那个点在**边界**上，`pointInRing` 把边界算"在内"，
 * 于是"两块共点/共边"（合法化之后的蝴蝶结、相邻块）会被误判成重叠。
 * 一份 7 行的扫描就够：取宽度最大的那个区间中点，一定在内部。
 * @param {{closed:number[][]}} ring
 * @returns {{x:number, y:number}}
 */
function interiorPointOf(ring) {
  const closed = ring?.closed ?? []
  let minY = Infinity
  let maxY = -Infinity
  for (const p of closed) {
    if (!Number.isFinite(p?.[1])) continue
    if (p[1] < minY) minY = p[1]
    if (p[1] > maxY) maxY = p[1]
  }
  if (!(maxY > minY)) return { x: closed?.[0]?.[0] ?? 0, y: closed?.[0]?.[1] ?? 0 }
  const rows = 7
  let best = null
  for (let r = 1; r < rows; r++) {
    const y = minY + ((maxY - minY) * r) / rows
    const xs = []
    for (let i = 1; i < closed.length; i++) {
      const a = closed[i - 1]
      const b = closed[i]
      if (a[1] > y === b[1] > y) continue
      xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
    }
    xs.sort((p, q) => p - q)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const width = xs[i + 1] - xs[i]
      if (!(width > 0)) continue
      if (!best || width > best.width) best = { x: (xs[i] + xs[i + 1]) / 2, y, width }
    }
  }
  return best ? { x: best.x, y: best.y } : { x: closed[0][0], y: closed[0][1] }
}

/** 点落在多少个环里（`skip` 排除自己；evenodd 的层数） */
function ringDepthAt(rings, p, skip) {
  let n = 0
  for (const ring of rings) {
    if (ring === skip) continue
    if (pointInRing(ring.closed, p.x, p.y)) n += 1
  }
  return n
}

/**
 * 地块是不是**非法形状**（自交 / 洞越出 / 副块重叠）？
 *
 * 判据（D48 的三条）：
 * 1. 每条环**自交**（在展平曲线上、线段两两求交，跳过相邻段）；
 * 2. 洞越出所属块（穿过边界 / 内部点在块外 / 洞比块大）+ 洞与洞相交或互相包含；
 * 3. 副块互相重叠（穿过边界，或"内部点的 evenodd 层数"是奇数 —— 那说明这块被别的环
 *    盖住了、在 evenodd 下**根本看不见**，也就是 B8 的伴随项"洞静默变缺口"），
 *    以及副块把洞圈进去。
 *
 * 为什么"块是否被盖住"要看 evenodd 层数、而不是"点在不在另一块里"：
 * 合法化会把**岛**写成"主块 + 洞 + 副块"三层（层数 3 = 奇 = 正常填充），
 * 单看"在不在主块里"会把这种合法结果判成重叠，于是合法化永远收不住（实测抓到）。
 *
 * @param {object} region
 * @param {{tolerance?:number}} [options]
 * @returns {{illegal:boolean, reason:string|null, at:object|null,
 *            stats:{rings:number, points:number, pairs:number, tests:number}}}
 */
export function detectRegionIllegal(region, options = {}) {
  const base = options.tolerance > 0 ? options.tolerance : CURVE_TOLERANCE
  const stats = { rings: 0, points: 0, pairs: 0, tests: 0, tolerance: base }
  // 采样点太多（病态手柄 / 上千个节点）→ 把容差放大一档再检（4 倍档：10 cm → 40 cm → 1.6 m）。
  // 这只影响"检不检得出细到厘米的自交"，不影响合法化本身用的精度。
  let rings = []
  let tolerance = base
  for (let attempt = 0; attempt < 4; attempt++) {
    rings = curvedRings(region, tolerance)
    let points = 0
    for (const ring of rings) points += ring.flat.length
    stats.rings = rings.length
    stats.points = points
    stats.tolerance = tolerance
    if (points <= DETECT_MAX_POINTS) break
    tolerance *= 4
  }
  if (rings.length === 0) return { illegal: false, reason: null, at: null, stats }

  // ① 每条环自交
  for (const ring of rings) {
    const hit = ringSelfCross(ring, stats)
    if (hit) return verdict('self-intersect', { kind: 'ring', ring: ring.ring, hole: ring.hole, ...hit }, stats)
  }

  const blocks = rings.filter((ring) => ring.hole === null)
  const holes = rings.filter((ring) => ring.hole !== null)

  // ② 洞：必须在所属块里（穿过边界 / 内部点在外 / 比块大），且洞与洞不许相交或互相包含
  for (const hole of holes) {
    const owner = blocks.find((ring) => ring.ring === hole.ring)
    if (!owner) return verdict('orphan-hole', { kind: 'hole', ring: hole.ring, hole: hole.hole }, stats)
    const inner = interiorPointOf(hole)
    if (!pointInRing(owner.closed, inner.x, inner.y)) {
      return verdict('hole-outside', { kind: 'hole', ring: hole.ring, hole: hole.hole }, stats)
    }
    if (Math.abs(ringArea(hole.closed)) >= Math.abs(ringArea(owner.closed))) {
      return verdict('hole-bigger', { kind: 'hole', ring: hole.ring, hole: hole.hole }, stats)
    }
    const cross = ringsCross(hole, owner, stats)
    if (cross) {
      return verdict('hole-crosses-block', { kind: 'hole', ring: hole.ring, hole: hole.hole, ...cross }, stats)
    }
  }
  for (let i = 0; i < holes.length; i++) {
    for (let j = i + 1; j < holes.length; j++) {
      const cross = ringsCross(holes[i], holes[j], stats)
      if (cross) return verdict('holes-cross', { kind: 'holes', ...cross }, stats)
      const a = interiorPointOf(holes[i])
      const b = interiorPointOf(holes[j])
      if (pointInRing(holes[j].closed, a.x, a.y) || pointInRing(holes[i].closed, b.x, b.y)) {
        return verdict('holes-overlap', { kind: 'holes' }, stats)
      }
    }
  }

  // ③ 副块：穿过别的块 → 非法；把洞圈进去 → 非法；内部点在 evenodd 下被盖住 → 非法
  for (let i = 1; i < blocks.length; i++) {
    const piece = blocks[i]
    for (let k = 0; k < blocks.length; k++) {
      if (k === i) continue
      const cross = ringsCross(piece, blocks[k], stats)
      if (cross) {
        return verdict('blocks-cross', { kind: 'block', ring: piece.ring, other: blocks[k].ring, ...cross }, stats)
      }
    }
    // 先报"圈洞"（更具体），再报"被盖住"：两者常常同时成立，先说清是哪一种坏事
    for (const hole of holes) {
      if (hole.ring === piece.ring) continue
      const p = interiorPointOf(hole)
      if (pointInRing(piece.closed, p.x, p.y)) {
        return verdict('block-swallows-hole', { kind: 'block', ring: piece.ring, hole: hole.hole }, stats)
      }
    }
    const rep = interiorPointOf(piece)
    if (ringDepthAt(rings, rep, piece) % 2 === 1) {
      return verdict('blocks-overlap', { kind: 'block', ring: piece.ring }, stats)
    }
  }

  return { illegal: false, reason: null, at: null, stats }
}

/* ============================================================
 * 面积：扫描线 evenodd（真值）
 * ============================================================ */

/**
 * 一组闭合环（`[[x,y],…]`，首尾相等）的 **evenodd 面积**（km²）。
 *
 * 为什么不用鞋带公式：自交环的鞋带面积可正可负可 0（蝴蝶结 = 0），而 evenodd 填充是 2 km²。
 * 扫描线（每行取中点、按交点数奇偶配对）与 `ctx.fill('evenodd')` 同口径，256 行的误差 <0.1%。
 * @param {number[][][]} rings
 * @param {{rows?:number}} [options]
 * @returns {number} km²
 */
export function parityAreaOfRings(rings, options = {}) {
  const rows = Number.isInteger(options.rows) && options.rows >= 8 ? options.rows : PARITY_ROWS
  const list = Array.isArray(rings) ? rings : []
  let minY = Infinity
  let maxY = -Infinity
  for (const ring of list) {
    for (const p of Array.isArray(ring) ? ring : []) {
      if (!Number.isFinite(p?.[1])) continue
      if (p[1] < minY) minY = p[1]
      if (p[1] > maxY) maxY = p[1]
    }
  }
  if (!(maxY > minY)) return 0
  const stepY = (maxY - minY) / rows
  const xs = []
  let area = 0
  for (let r = 0; r < rows; r++) {
    const y = minY + (r + 0.5) * stepY
    xs.length = 0
    for (const ring of list) {
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1]
        const b = ring[i]
        if (!a || !b) continue
        if (a[1] > y === b[1] > y) continue
        xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
      }
    }
    xs.sort((p, q) => p - q)
    for (let i = 0; i + 1 < xs.length; i += 2) area += (xs[i + 1] - xs[i]) * stepY
  }
  return area
}

/* ============================================================
 * 合法化（异步、按需 clipper）
 * ============================================================ */

let clipperPromise = null

/** 按需加载 clipper（模块级缓存；失败时清掉缓存，下次还能重试） */
export function loadClipper() {
  if (!clipperPromise) {
    clipperPromise = import('clipper-lib').then(
      (mod) => mod?.default ?? mod,
      (err) => {
        clipperPromise = null
        throw err
      },
    )
  }
  return clipperPromise
}

/** 闭合环（km）→ Clipper 整数路径（1 mm；去重、去首尾重复） */
function toClipperPath(ring) {
  const path = []
  for (const p of ring ?? []) {
    const x = Math.round(p[0] * CLIPPER_SCALE)
    const y = Math.round(p[1] * CLIPPER_SCALE)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const last = path[path.length - 1]
    if (last && last.X === x && last.Y === y) continue
    path.push({ X: x, Y: y })
  }
  while (path.length > 1 && path[0].X === path[path.length - 1].X && path[0].Y === path[path.length - 1].Y) path.pop()
  return path.length >= 3 ? path : []
}

/**
 * Clipper 的**扁平 Paths** → `MultiPolygon`（嵌套靠"被多少个更大的环包含"的奇偶层数重建）。
 * @param {Array<Array<{X:number,Y:number}>>} paths
 * @returns {number[][][][]} MultiPolygon
 */
function pathsToMultiPolygon(paths) {
  const rings = []
  for (const path of paths ?? []) {
    const points = []
    for (const p of path ?? []) {
      if (!p || !Number.isFinite(p.X) || !Number.isFinite(p.Y)) continue
      points.push([p.X / CLIPPER_SCALE, p.Y / CLIPPER_SCALE])
    }
    // 去首尾重复（Clipper 的路径不闭合）
    while (points.length > 1) {
      const first = points[0]
      const last = points[points.length - 1]
      if (Math.abs(first[0] - last[0]) <= ON_EPS && Math.abs(first[1] - last[1]) <= ON_EPS) points.pop()
      else break
    }
    if (points.length < 3) continue
    const closed = [...points, [points[0][0], points[0][1]]]
    const area = Math.abs(ringArea(closed))
    if (!(area > 1e-12)) continue
    rings.push({ closed, area })
  }
  if (!rings.length) return []
  // 大的在前：只要看"更早（更大）的环有没有包含我"，就能数出嵌套层数（evenodd）
  rings.sort((a, b) => b.area - a.area)
  const depth = new Array(rings.length).fill(0)
  for (let i = 0; i < rings.length; i++) {
    const rep = ringRepresentative(rings[i].closed)
    for (let j = 0; j < i; j++) {
      if (rings[j].area <= rings[i].area) continue
      if (pointInRing(rings[j].closed, rep.x, rep.y)) depth[i] += 1
    }
  }
  const outers = []
  rings.forEach((ring, i) => {
    if (depth[i] % 2 === 0) outers.push({ ring, holes: [] })
  })
  rings.forEach((ring, i) => {
    if (depth[i] % 2 === 0) return
    const rep = ringRepresentative(ring.closed)
    let owner = null
    for (const outer of outers) {
      if (outer.ring.area <= ring.area) continue
      if (!pointInRing(outer.ring.closed, rep.x, rep.y)) continue
      if (!owner || outer.ring.area < owner.ring.area) owner = outer
    }
    if (owner) owner.holes.push(ring)
  })
  return outers.map((outer) => [outer.ring.closed, ...outer.holes.map((hole) => hole.closed)])
}

/** 丢掉碎屑（面积相对最大块太小） */
function dropDebris(geometry) {
  if (!Array.isArray(geometry) || geometry.length <= 1) return geometry
  const areas = geometry.map((polygon) => Math.abs(ringArea(polygon[0])))
  const maxArea = Math.max(...areas)
  const limit = Math.max(LEGAL_MIN_AREA, maxArea * DEBRIS_RATIO)
  const kept = geometry.filter((polygon, i) => areas[i] >= limit)
  return kept.length ? kept : geometry.slice(0, 1)
}

/** 两个节点环是不是同一份数据（1 mm 量化容差；用来判"改了没有"） */
function sameNodes(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 5e-7) return false
  return true
}

/** 合法化结果与原地块是不是同一份数据（同 = 不落第二步历史） */
function sameParts(region, parts) {
  const blocksOf = (value) => [value?.points, ...(Array.isArray(value?.pieces) ? value.pieces : [])]
  const holesOf = (value) => (Array.isArray(value?.holes) ? value.holes : [])
  const a = blocksOf(region)
  const b = blocksOf(parts)
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (!sameNodes(a[i], b[i])) return false
  const ha = holesOf(region)
  const hb = holesOf(parts)
  if (ha.length !== hb.length) return false
  for (let i = 0; i < ha.length; i++) {
    const la = Array.isArray(ha[i]) ? ha[i] : []
    const lb = Array.isArray(hb[i]) ? hb[i] : []
    if (la.length !== lb.length) return false
    for (let k = 0; k < la.length; k++) if (!sameNodes(la[k], lb[k])) return false
  }
  return true
}

function blockAreas(region) {
  const blocks = [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
  return blocks.filter((points) => Array.isArray(points) && points.length >= 3 * STRIDE).length
}

function holeCount(region) {
  let n = 0
  for (const list of Array.isArray(region?.holes) ? region.holes : []) {
    for (const hole of Array.isArray(list) ? list : []) if (Array.isArray(hole) && hole.length >= 3 * STRIDE) n += 1
  }
  return n
}

/**
 * 把非法地块拆成合法块 / 洞（**异步**：clipper 按需加载）。
 *
 * 流程（D48）：检测 → 按组 1 **展平**（`curveRegionSource`）→ `Clipper.SimplifyPolygons(pftEvenOdd)`
 * → 扁平 Paths 拼回 `MultiPolygon` → `geometryToParts`（主块 = 面积最大）→ `restoreCurveHandles`（保形）
 * → 碎屑剔除 → 面积接受判据（与扫描线 evenodd 面积差 ≤2%）。
 *
 * **保守口径**：任何一步可疑（clipper 抛错 / 结果为空 / 面积差太多）都返回 `changed:false`，
 * 调用方保持原样 —— 合法化永远不许把用户的形状弄丢。
 *
 * @param {object} region
 * @param {{tolerance?:number, detect?:object}} [options] `detect` 可复用已算好的检测结果
 * @returns {Promise<{changed:boolean, reason:string|null, parts:object|null, stats:object|null}>}
 */
export async function legalizeRegion(region, options = {}) {
  const tolerance = options.tolerance > 0 ? options.tolerance : CURVE_TOLERANCE
  const detect = options.detect ?? detectRegionIllegal(region, { tolerance })
  if (!detect.illegal) return { changed: false, reason: 'legal', parts: null, stats: null }

  const source = curveRegionSource(region, { tolerance })
  if (!source.geometry.length) return { changed: false, reason: 'empty-source', parts: null, stats: null }

  let Clipper = null
  try {
    Clipper = await loadClipper()
  } catch {
    return { changed: false, reason: 'clipper-missing', parts: null, stats: null }
  }
  const api = Clipper?.Clipper ?? Clipper
  if (typeof api?.SimplifyPolygons !== 'function') {
    return { changed: false, reason: 'clipper-missing', parts: null, stats: null }
  }

  const paths = []
  for (const polygon of source.geometry) {
    for (const ring of polygon) {
      const path = toClipperPath(ring)
      if (path.length >= 3) paths.push(path)
    }
  }
  const fillType = Clipper?.PolyFillType?.pftEvenOdd ?? 0
  let simplified = null
  try {
    simplified = api.SimplifyPolygons(paths, fillType)
  } catch {
    return { changed: false, reason: 'clipper-error', parts: null, stats: null }
  }
  if (!Array.isArray(simplified) || !simplified.length) {
    return { changed: false, reason: 'empty-result', parts: null, stats: null }
  }

  const geometry = dropDebris(pathsToMultiPolygon(simplified))
  if (!geometry.length) return { changed: false, reason: 'empty-result', parts: null, stats: null }

  const flatRings = source.geometry.flat()
  const areaBefore = parityAreaOfRings(flatRings)
  const areaAfter = geometryArea(geometry)
  if (!(areaAfter > 0)) return { changed: false, reason: 'area', parts: null, stats: null }
  if (areaBefore > 0 && Math.abs(areaAfter - areaBefore) > areaBefore * AREA_ACCEPT_RATIO) {
    return { changed: false, reason: 'area', parts: null, stats: null }
  }

  const z = Number.isFinite(region?.z) ? region.z : 0
  const parts = geometryToParts(geometry, { z })
  if (!parts.points?.length) return { changed: false, reason: 'empty-parts', parts: null, stats: null }
  if (sameParts(region, parts)) return { changed: false, reason: 'same', parts: null, stats: null }

  const restored = restoreCurveHandles(parts, source)
  const stats = {
    reason: detect.reason,
    blocksBefore: blockAreas(region),
    blocksAfter: blockAreas(restored.parts),
    holesBefore: holeCount(region),
    holesAfter: holeCount(restored.parts),
    areaBefore,
    areaAfter,
    nodes: restored.stats.nodes,
    curves: restored.stats.curves,
  }
  return { changed: true, reason: null, parts: restored.parts, stats }
}
