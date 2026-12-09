/**
 * l1-layout · 路名（C 线 · 标注的第 2 段；决策 D13 / 审计 C4 结案）
 *
 * 一句话：**沿可见段按屏幕间距重采样，重复放；中点只作兜底。**
 *
 * ── 为什么不是"整条路中点"，也不是"可见段中点" ─────────────────
 * - 整条中点：长路在总览里中点可能在屏幕外，名字永远看不见；
 * - 可见段中点：标签位置变成视口的函数，平移时沿路爬行，旧工程为此堆了 12 个阈值；
 * - 工业实现（MapLibre / Mapnik / OSM Carto / TomTom）的主路径都是
 *   "裁成可见 run → 按 spacing 重采样 → 能放就放、放不下就丢"，
 *   "一条线一个标签"只是 `line-center` 样式或一个候选都没通过时的 fallback。
 *
 * ── 与库/后端的边界 ─────────────────────────────────────────
 * - 几何：`flatten`（贝塞尔→折线）+ `clipPolyline`（多 run 裁剪），都是 l0-geom 的现成件；
 * - 测量：`./text.js` 的可注入测器（浏览器 `measureText` / 测试假测器）；
 * - 落位：本模块自己排序 + 碰撞（`text.js` 的 `createCollider`）；
 * - 绘制：只产出 `DrawItem`（text + polyline，D13），后端 `canvas.js` 逐字画。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `collectRoadLabels()` 返回 `stats`：考虑了几条路 / 几个 run / 多少候选，
 * 以及 **droppedFit / droppedAngle / droppedRepeat / droppedCollision / droppedShort**
 * 五个丢弃原因各自的计数 —— 标签少了，能立刻知道是"放不下"还是"被挤掉"。
 *
 * @see docs/决策记录.md · D13
 */

import { boundsOfPath, flatten } from '../l0-geom/bezier.js'
import { clipPolyline } from '../l0-geom/polyline.js'
import { viewportWorldBounds } from '../l0-geom/view.js'
import { ROAD_CATEGORIES } from '../l0-model/catalog.js'
import {
  DEFAULT_FONT_FAMILY,
  createCollider,
  createMeasurer,
  glyphAdvances,
  pathFootprint,
  textHeight,
} from './text.js'

/** 决策 D13 · 13.4 的参数初值（全部屏幕 px；road-lab 实测后可调） */
export const LABEL_DEFAULTS = Object.freeze({
  fontSize: 17,
  fontFamily: DEFAULT_FONT_FAMILY,
  spacingPx: 360,
  maxAngleDeg: 22.5,
  angleWindowEm: 0.6,
  edgePaddingPx: 8,
  paddingPx: 4,
  repeatPx: 180,
  minZoom: 0.05,
  marginPx: 0,
  fill: '#24303C',
  halo: '#FFFFFF',
  haloWidth: 3,
})

/** 类别等级：`ROAD_CATEGORIES` 的次序就是等级（0 = 快速路） */
const CATEGORY_RANK = new Map(ROAD_CATEGORIES.map((c, i) => [c.id, i]))
const CATEGORY_BY_ID = new Map(ROAD_CATEGORIES.map((c) => [c.id, c]))

/** 标签在绘制顺序里的层：最上层（与 `l2-scene/sort.js` 的 LAYER.top = 100000 一致，高于任意立交层） */
/** 道路路名物理层（位于全部高架道路之上，严格低于地铁/国铁/航线及其站体通道，D55） */
const LABEL_LAYER = 10000
const LABEL_GROUP = 6

const STRIDE = 7
const EPS = 1e-12

function rankOf(category) {
  return CATEGORY_RANK.get(category) ?? ROAD_CATEGORIES.length
}

function minZoomOf(category) {
  const spec = CATEGORY_BY_ID.get(category)
  return spec ? spec.minZoom : 0
}

/**
 * 从标签 key 还原道路 id（审计 C4："去重只要保证能找到 id"）。
 * key 形如 `label:road_12:0:3`；id 本身允许含冒号，所以从右边剥两段。
 * @param {string} key
 * @returns {string|null}
 */
export function labelRoadId(key) {
  const s = String(key ?? '')
  if (!s.startsWith('label:')) return null
  const parts = s.slice(6).split(':')
  if (parts.length < 3) return null
  return parts.slice(0, -2).join(':') || null
}

/* ============================================================
 * 填充色 / 描边色（白描边 = 先 stroke 后 fill，第 6.12 节）
 * ============================================================ */

function baseLabelStyle(o) {
  return {
    fill: o.fill,
    stroke: o.halo,
    width: o.haloWidth,
    dash: null,
    opacity: 1,
    lineCap: 'round',
    lineJoin: 'round',
    fontSize: o.fontSize,
    fontFamily: o.fontFamily,
    textAlign: 'center',
  }
}

/* ============================================================
 * 路径小工具
 * ============================================================ */

function cumLengths(points) {
  const cum = new Array(points.length)
  if (!points.length) return cum
  cum[0] = 0
  for (let i = 1; i < points.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return cum
}

/** 折线上取 [a, b] 这一段（两端插值；a<b） */
function slicePath(points, cum, a, b) {
  const n = points.length
  const total = cum[n - 1] || 0
  const lo = Math.max(0, Math.min(total, a))
  const hi = Math.max(lo, Math.min(total, b))
  const at = (d) => {
    let i = 1
    while (i < n - 1 && cum[i] < d) i++
    const p0 = points[i - 1]
    const p1 = points[i]
    const seg = cum[i] - cum[i - 1]
    const t = seg > 0 ? (d - cum[i - 1]) / seg : 0
    return { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t }
  }
  const out = [at(lo)]
  for (let i = 1; i < n - 1; i++) {
    if (cum[i] > lo && cum[i] < hi) out.push({ x: points[i].x, y: points[i].y })
  }
  out.push(at(hi))
  return out
}

/** 归一化到 (-π, π] */
function normAngle(a) {
  const twoPi = Math.PI * 2
  let x = a % twoPi
  if (x > Math.PI) x -= twoPi
  if (x <= -Math.PI) x += twoPi
  return x
}

/**
 * 角度关：0.6 em 滑动窗口内累计 |转角| ≤ maxAngle（MapLibre `checkMaxAngle` 的同一判据）。
 * 不是"单字转角"——单字转角在平滑弯上几乎恒为 0，拦不住"一个标签跨过一个急弯"。
 * @param {Array<{x:number,y:number}>} points
 * @param {number} maxAngle 弧度
 * @param {number} window 窗口长度（世界单位）
 * @returns {boolean}
 */
export function angleWindowOk(points, maxAngle, window) {
  const pts = points
  if (pts.length < 3) return true
  const cum = cumLengths(pts)
  const angles = []
  for (let i = 1; i < pts.length; i++) {
    angles.push(Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x))
  }
  const win = window > 0 ? window : 0
  let sum = 0
  const recent = []
  for (let i = 1; i < angles.length; i++) {
    const delta = Math.abs(normAngle(angles[i] - angles[i - 1]))
    const d = cum[i]
    recent.push({ d, delta })
    sum += delta
    while (recent.length && d - recent[0].d > win) {
      sum -= recent.shift().delta
    }
    if (sum > maxAngle + 1e-9) return false
  }
  return true
}

/**
 * 让路径方向"可正读"：整体朝左、或竖直向下时反向。
 * 只反几何，**不反 `item.text`** —— 后端始终按字符串顺序排字。
 * @param {Array<{x:number,y:number}>} points
 * @returns {Array<{x:number,y:number}>}
 */
export function uprightPath(points) {
  if (points.length < 2) return points
  const dx = points[points.length - 1].x - points[0].x
  const dy = points[points.length - 1].y - points[0].y
  const cos = dx
  // 以"屏幕右 / 屏幕上"为正：cos < 0 一定倒；竖直时 dy > 0 是向下（也倒）
  const reverse = cos < -EPS || (Math.abs(cos) <= EPS && dy > EPS)
  return reverse ? points.slice().reverse() : points
}

/** 世界折线 → stride 7 节点数组（text 的 z / 手柄都填 0，后端不解释） */
function toStride7(points) {
  const out = new Array(points.length * STRIDE)
  for (let i = 0; i < points.length; i++) {
    const k = i * STRIDE
    out[k] = points[i].x
    out[k + 1] = points[i].y
    out[k + 2] = 0
    out[k + 3] = points[i].x
    out[k + 4] = points[i].y
    out[k + 5] = points[i].x
    out[k + 6] = points[i].y
  }
  return out
}

function compareZ(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}

/* ============================================================
 * 主入口
 * ============================================================ */

/**
 * 从 `Project` 派生路名标签。
 *
 * @param {import('../l2-scene/types.js').Project} project
 * @param {import('../l2-scene/types.js').View} view
 * @param {Object} [options]
 * @param {(text:string, style:object) => number|{width:number}} [options.measureText]
 *        文字测量（浏览器传 `ctx.measureText.bind(ctx)`；省略则用字符宽估计）
 * @param {Set<string>|string[]} [options.selectedIds] 选中要素（优先级最高）
 * @returns {{items:Array<import('../l2-scene/types.js').DrawItem>, stats:object}}
 */
export function collectRoadLabels(project, view, options = {}) {
  const o = { ...LABEL_DEFAULTS, ...options }
  const empty = {
    roads: 0,
    runs: 0,
    candidates: 0,
    placed: 0,
    droppedShort: 0,
    droppedAngle: 0,
    droppedRepeat: 0,
    droppedCollision: 0,
    collider: { placed: 0, broadTests: 0, narrowHits: 0 },
  }
  if (!project || !view || !(view.scale > 0) || !Array.isArray(project.roads)) {
    return { items: [], stats: empty }
  }

  const scale = view.scale
  const zoom = scale / 1000
  const measure = createMeasurer(o.measureText)
  const collider = createCollider()
  const selected = options.selectedIds instanceof Set ? options.selectedIds : new Set(options.selectedIds || [])

  const bounds = viewportWorldBounds(view)
  const margin = (o.marginPx || 0) / scale
  const rect = {
    minX: bounds.minX - margin,
    minY: bounds.minY - margin,
    maxX: bounds.maxX + margin,
    maxY: bounds.maxY + margin,
  }

  const heightWorld = textHeight(o.fontSize) / scale
  const paddingWorld = (o.paddingPx || 0) / scale
  const edgePadWorld = (o.edgePaddingPx || 0) / scale
  const repeatWorld = (o.repeatPx || 0) / scale
  const maxAngle = ((o.maxAngleDeg || 0) * Math.PI) / 180
  const angleWindow = ((o.angleWindowEm || 0) * o.fontSize) / scale
  const flattenTolerance = 0.3 / scale

  const stats = { ...empty }
  const candidates = []
  /** 同文本已放置锚点（去重只影响显示，不影响 key 里的 id） */
  const seenText = new Map()

  for (const road of project.roads) {
    if (!road || !road.visible) continue
    if (typeof road.name !== 'string' || road.name.trim() === '') continue
    if (road.nameCustom !== true) continue
    const isSelected = selected.has(road.id)
    if (!isSelected && zoom < (o.minZoom || 0)) continue
    if (!isSelected && zoom < minZoomOf(road.category)) continue
    const hull = boundsOfPath(road.points, road.closed)
    if (!hull) continue
    if (hull.maxX < rect.minX || hull.minX > rect.maxX || hull.maxY < rect.minY || hull.minY > rect.maxY) {
      continue
    }
    stats.roads += 1

    const textPx = glyphAdvances(road.name, { fontSize: o.fontSize, fontFamily: o.fontFamily }, measure).total
    if (!(textPx > 0)) continue
    const textWorld = textPx / scale
    // MapLibre 规则：标签之间至少留 spacing/4 的空隙
    const spacingWorld = Math.max(o.spacingPx, textPx + o.spacingPx / 4) / scale
    const half = textWorld / 2

    let flat = flatten(road.points, { closed: road.closed, tolerance: flattenTolerance })
    if (road.closed && flat.length > 1) flat = [...flat, { ...flat[0] }]
    if (flat.length < 2) continue
    const cum = cumLengths(flat)
    const runs = clipPolyline(flat, rect)
    let runIndex = 0
    for (const run of runs) {
      stats.runs += 1
      const runPoints = run.points
      const runCum = cumLengths(runPoints)
      const runLen = runCum[runCum.length - 1] || 0
      const segLen = cum[run.from + 1] - cum[run.from]
      const runStart = cum[run.from] + (run.t0 || 0) * (segLen || 0)
      if (runLen < textWorld + 2 * edgePadWorld) {
        stats.droppedShort += 1
        runIndex += 1
        continue
      }

      const k0 = Math.ceil((runStart + half + edgePadWorld) / spacingWorld)
      const k1 = Math.floor((runStart + runLen - half - edgePadWorld) / spacingWorld)
      let found = 0
      for (let k = k0; k <= k1; k++) {
        const d = k * spacingWorld
        const localA = d - runStart - half
        const sub = slicePath(runPoints, runCum, localA, localA + textWorld)
        stats.candidates += 1
        if (!angleWindowOk(sub, maxAngle, angleWindow)) {
          stats.droppedAngle += 1
          continue
        }
        const oriented = uprightPath(sub)
        candidates.push({
          road,
          text: road.name,
          sub: oriented,
          priority: isSelected ? 1e9 : 1000 - rankOf(road.category),
          key: `label:${road.id}:${runIndex}:${found}`,
          seq: candidates.length,
        })
        found += 1
      }

      // 兜底：这个 run 一个候选都没有 → 在 run 弧长中点放一个（D13 · 13.2 第 7 条）
      if (found === 0) {
        const mid = runLen / 2
        const sub = slicePath(runPoints, runCum, mid - half, mid + half)
        stats.candidates += 1
        if (!angleWindowOk(sub, maxAngle, angleWindow)) {
          stats.droppedAngle += 1
        } else {
          candidates.push({
            road,
            text: road.name,
            sub: uprightPath(sub),
            priority: isSelected ? 1e9 : 1000 - rankOf(road.category),
            key: `label:${road.id}:${runIndex}:0`,
            seq: candidates.length,
          })
        }
      }
      runIndex += 1
    }
  }

  // 优先级：选中 > 类别等级 > 稳定 id（排序决定谁先占位）
  candidates.sort((a, b) => b.priority - a.priority || (a.road.id < b.road.id ? -1 : a.road.id > b.road.id ? 1 : 0) || a.seq - b.seq)

  const items = []
  for (const c of candidates) {
    const anchorPoint = c.sub[Math.floor(c.sub.length / 2)]
    const previous = seenText.get(c.text)
    if (repeatWorld > 0 && previous) {
      let tooClose = false
      for (const p of previous) {
        if (Math.hypot(p.x - anchorPoint.x, p.y - anchorPoint.y) < repeatWorld) {
          tooClose = true
          break
        }
      }
      if (tooClose) {
        stats.droppedRepeat += 1
        continue
      }
    }
    const fp = pathFootprint(c.sub, heightWorld, { padding: paddingWorld })
    if (!collider.tryAdd(fp)) {
      stats.droppedCollision += 1
      continue
    }
    if (previous) previous.push(anchorPoint)
    else seenText.set(c.text, [anchorPoint])

    const rank = rankOf(c.road.category)
    items.push({
      key: c.key,
      kind: 'text',
      z: [LABEL_LAYER, LABEL_GROUP, 0, -rank, c.seq],
      geometry: { type: 'polyline', points: toStride7(c.sub), closed: false },
      style: baseLabelStyle(o),
      text: c.text,
    })
  }

  items.sort((a, b) => compareZ(a.z, b.z))
  stats.placed = items.length
  stats.collider = collider.stats()
  return { items, stats }
}
