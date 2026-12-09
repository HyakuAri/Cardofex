/**
 * l1-derive · 道路方向箭头（决策 D12.4 + 2026-12-08 用户拍板）
 *
 * ── 性能硬门槛 ────────────────────────────────────────────────────
 * 仅在缩放 ≥ 75%（`view.scale >= 750 px/km`，即 `zoomOf(view) >= 0.75`）时绘制，
 * 低于 75% 或高 LOD 级别直接短路返回空数组，零计算、零 DrawItem；
 * 同时先按视口裁剪可见折线再按屏幕间距放箭，并设单帧数量上限保护 60fps。
 *
 * ── 样式与方向口径 ────────────────────────────────────────────────
 * - 外观：带把小箭头（`→`：直杆 + 尖端线描小 V，非实心三角），按路面底色明度自动选深/浅半透明色；
 * - 未分离双向路（`divided=false && oneway='no'`）：不画箭头；
 * - 未分离单行道（`oneway='yes' | '-1'`）：沿路面中心画正向或反向箭头；
 * - 分离双向路（`divided=true`）：左/右两幅按 `drivingSide` 画相反方向箭头
 *   （右行默认：`R` 正向 `+T`、`L` 反向 `-T`；左行相反）。
 */

import { flatten } from '../l0-geom/bezier.js'
import { clipPolyline } from '../l0-geom/polyline.js'
import { BASE_SCALE, viewportWorldBounds } from '../l0-geom/view.js'

/** 触发显示方向箭头的最低缩放比例（75% = 750 px/km） */
export const ARROW_MIN_ZOOM = 0.75
export const ARROW_MIN_SCALE = BASE_SCALE * ARROW_MIN_ZOOM

const SPACING_PX = 108
const END_MARGIN_PX = 24
const MIN_RUN_PX = 28
const MAX_ARROWS = 600

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/** 根据路面填充色明度挑高对比度半透明箭头色 */
function arrowColorForFill(fill) {
  const m = typeof fill === 'string' && /^#([0-9a-fA-F]{6})$/.exec(fill.trim())
  if (!m) return 'rgba(36, 48, 60, 0.44)'
  const hex = m[1]
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum < 0.45 ? 'rgba(255, 255, 255, 0.62)' : 'rgba(36, 48, 60, 0.44)'
}

/** 判定当前车行道的行驶方向：+1 沿路径正向，-1 反向，0 表示未分离双向（需双排错位相反箭头） */
export function carriagewayDirection(divided, side, oneway, drivingSide = 'right') {
  if (!divided) {
    if (oneway === 'yes') return 1
    if (oneway === '-1') return -1
    return 0
  }
  if (oneway === 'yes') return 1
  if (oneway === '-1') return -1
  const rightHand = drivingSide !== 'left'
  if (side === 'R') return rightHand ? 1 : -1
  if (side === 'L') return rightHand ? -1 : 1
  return 0
}

/**
 * 为任意车行道返回要绘制的箭头轨道（支持所有道路：单行单排、分离双向各幅单排、未分离双向双排错位）。
 * @returns {Array<{dir: 1|-1, offsetFrac: number, phase: number, tag: string}>}
 */
export function arrowTracksForCarriageway(divided, side, oneway, drivingSide = 'right') {
  const dir = carriagewayDirection(divided, side, oneway, drivingSide)
  if (dir !== 0) return [{ dir, offsetFrac: 0, phase: 0, tag: '' }]
  // 未分离双向路：沿中心线左右两侧半幅各放一排反方向错位小 V 箭头
  const rDir = drivingSide === 'left' ? -1 : 1
  return [
    { dir: rDir, offsetFrac: 0.24, phase: 0, tag: ':r' },
    { dir: -rDir, offsetFrac: -0.24, phase: 0.5, tag: ':l' },
  ]
}

function samplePolylineAt(pts, cum, dist) {
  const n = pts.length
  if (n < 2) return null
  let lo = 0
  let hi = n - 2
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cum[mid + 1] < dist) lo = mid + 1
    else hi = mid
  }
  const a = pts[lo]
  const b = pts[lo + 1]
  const segLen = cum[lo + 1] - cum[lo]
  if (!(segLen > 1e-9)) return null
  const t = clamp((dist - cum[lo]) / segLen, 0, 1)
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    tx: (b.x - a.x) / segLen,
    ty: (b.y - a.y) / segLen,
  }
}

function makeLinePoints(coords, z) {
  const out = []
  for (const p of coords) out.push(p.x, p.y, z, p.x, p.y, p.x, p.y)
  return out
}

/**
 * 为单个车行道几何生成带把小 V 箭头（`→`）条目。
 *
 * @param {{
 *   roadId: string,
 *   keyPrefix: string,
 *   points: number[],
 *   closed: boolean,
 *   cwWidthPx: number,
 *   fill: string,
 *   dir: 1|-1,
 *   level: number,
 *   z: number,
 *   grade: number,
 * }} spec
 * @param {{scale:number, width:number, height:number}} view
 * @param {{remaining:number}} budget
 * @returns {Array<{key:string, level:number, z:number, grade:number, color:string, strokeWidth:number, shaft:number[], head:number[]}>}
 */
export function collectCarriagewayArrows(spec, view, budget) {
  if (!spec || !spec.dir || !view || !(view.scale >= ARROW_MIN_SCALE)) return []
  if (budget && budget.remaining <= 0) return []
  if (!(spec.cwWidthPx >= 2.6)) return []

  const scale = view.scale
  const tol = Math.max(1e-5, 0.8 / scale)
  const flat = flatten(spec.points, { closed: !!spec.closed, tolerance: tol })
  if (flat.length < 2) return []

  const bounds = viewportWorldBounds(view, 24)
  const clippedRuns = clipPolyline(flat, bounds)
  if (!clippedRuns.length) return []

  const spacingWorld = SPACING_PX / scale
  const marginWorld = END_MARGIN_PX / scale
  const minRunWorld = MIN_RUN_PX / scale
  const offsetFrac = Number(spec.offsetFrac) || 0
  const phase = Number(spec.phase) || 0
  const effWidthPx = offsetFrac !== 0 ? Math.max(3.6, spec.cwWidthPx * 0.52) : spec.cwWidthPx
  const lateralWorld = (spec.cwWidthPx * offsetFrac) / scale
  const shaftLen = clamp(effWidthPx * 0.95, 6.2, 13) / scale
  const wingBack = shaftLen * 0.42
  const wingSpread = shaftLen * 0.34
  const strokeWidth = clamp(effWidthPx * 0.15, 1.05, 1.85)
  const color = arrowColorForFill(spec.fill)

  const out = []
  let idx = 0

  for (const clipped of clippedRuns) {
    if (budget && budget.remaining <= 0) break
    const run = Array.isArray(clipped) ? clipped : clipped?.points
    if (!run || run.length < 2) continue
    const cum = new Array(run.length)
    cum[0] = 0
    for (let i = 1; i < run.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y)
    }
    const total = cum[run.length - 1]
    if (total < minRunWorld) continue

    const usable = total - 2 * marginWorld
    const distances = []
    if (usable <= 0) {
      distances.push(total * 0.5)
    } else {
      const count = Math.max(1, Math.floor(usable / spacingWorld) + 1)
      const step = count === 1 ? 0 : usable / (count - 1)
      const shift = count > 1 && phase > 0 ? step * phase * 0.5 : 0
      const start = count === 1 ? total * 0.5 : marginWorld + shift
      for (let k = 0; k < count; k++) {
        const d = start + k * step
        if (d <= total - marginWorld * 0.5) distances.push(d)
      }
      if (!distances.length) distances.push(total * 0.5)
    }

    for (const d of distances) {
      if (budget && budget.remaining <= 0) break
      const sample = samplePolylineAt(run, cum, d)
      if (!sample) continue
      // 右手法线（屏幕 Y 向下，(+tx,+ty) 的右侧 = (-ty, +tx)）
      const rnx = -sample.ty
      const rny = sample.tx
      const cx = sample.x + rnx * lateralWorld
      const cy = sample.y + rny * lateralWorld
      const tx = sample.tx * spec.dir
      const ty = sample.ty * spec.dir
      const nx = -ty
      const ny = tx
      const halfL = shaftLen * 0.5
      const tail = { x: cx - tx * halfL, y: cy - ty * halfL }
      const tip = { x: cx + tx * halfL, y: cy + ty * halfL }
      const wingL = { x: tip.x - tx * wingBack + nx * wingSpread, y: tip.y - ty * wingBack + ny * wingSpread }
      const wingR = { x: tip.x - tx * wingBack - nx * wingSpread, y: tip.y - ty * wingBack - ny * wingSpread }

      out.push({
        key: `${spec.keyPrefix}:${idx++}`,
        level: spec.level,
        z: spec.z,
        grade: spec.grade,
        color,
        strokeWidth,
        shaft: makeLinePoints([tail, tip], spec.z),
        head: makeLinePoints([wingL, tip, wingR], spec.z),
      })
      if (budget) budget.remaining -= 1
    }
  }

  return out
}

export function createArrowBudget(max = MAX_ARROWS) {
  return { remaining: max }
}
