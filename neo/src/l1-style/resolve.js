/**
 * l1-style · 样式解析（C 线 · 区间样式 / 选中态）
 *
 * 一条路的最终样式 = **道路级 `style` + `styleRanges` 的区间覆盖**。
 * `nodeStyles` 已在 D12 前作废（第 2.4.5 节：区间样式表达力等价、渲染时按段切分即可）。
 *
 * 区间语义（与 `types.js` 一致）：
 * - `from` / `to` 是**段起点节点下标**，闭区间；闭合路的最后一段是 `n-1 → 0`；
 * - 同一个段被多个区间覆盖时，**数组里靠后的赢**（"后者优先"，与 6.9 的 zoom 规则同口径）；
 * - `style.lanes` 是**部分覆盖**（只写要改的字段，其余继承道路级，D12 · 12.10）。
 *
 * 输出是**按段切好的连续段**：`[{from,to,style}]`，相邻且样式相同会合并。
 * 为什么要切：`ctx.stroke()` 一条路径只有一个 `lineWidth` / `fillStyle`，宽度或颜色变就必须切段；
 * 这一段逻辑属于派生层，不该让渲染后端每帧去扫 `styleRanges`（第 7.6 节铁律 2）。
 *
 * ── 选中态 ───────────────────────────────────────────────────
 * 本模块**不发明选中样式**（那是 6.9 的样式库 + 装饰层的事），只把 `selected` 布尔透传，
 * 让建场景决定"强调框怎么画"。这样选中态不会悄悄改掉用户数据里的 fill / width。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `resolveProjectStyles()` 的 `stats`：路数 / 有效区间数 / 切出的段数。
 */

import { cleanStyleRanges } from '../l0-model/normalize.js'

/** 道路级样式的兜底值（缺字段时不产生 NaN / 负宽） */
const FALLBACK = Object.freeze({ fill: '#FFFFFF', stroke: '#BBC3BF', width: 3, step: 2.6 })

function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function nodeCount(points) {
  return Array.isArray(points) ? Math.floor(points.length / 7) : 0
}

/** 段数：开口 n−1、闭合 n */
export function segmentCount(road) {
  const n = nodeCount(road?.points)
  if (n < 2) return 0
  return road.closed ? n : n - 1
}

/**
 * 道路级样式（区间覆盖的基底）。
 * @param {object} road
 * @returns {{fill:string, stroke:string, width:number, step:number, lanes:{count:number, divided:boolean, separator:number}}}
 */
export function baseStyle(road) {
  const s = road?.style || {}
  const lanes = road?.lanes || {}
  return {
    category: typeof road?.category === 'string' && road.category ? road.category : 'secondary',
    fill: typeof s.fill === 'string' ? s.fill : FALLBACK.fill,
    stroke: typeof s.stroke === 'string' ? s.stroke : FALLBACK.stroke,
    width: num(s.width, FALLBACK.width),
    step: num(s.step, FALLBACK.step),
    oneway: road?.oneway === 'yes' || road?.oneway === '-1' ? road.oneway : 'no',
    lanes: {
      count: num(lanes.count, 2),
      divided: lanes.divided === true,
      separator: num(lanes.separator, 0),
      ...(Number.isFinite(Number(lanes.left)) && Number(lanes.left) >= 1 ? { left: Math.trunc(Number(lanes.left)) } : {}),
      ...(Number.isFinite(Number(lanes.right)) && Number(lanes.right) >= 1 ? { right: Math.trunc(Number(lanes.right)) } : {}),
    },
  }
}

/** 应用一个已清洗的覆盖（不修改入参） */
function applyOverride(style, over) {
  const out = {
    category: over.category ?? style.category,
    fill: over.fill ?? style.fill,
    stroke: over.stroke ?? style.stroke,
    width: over.width ?? style.width,
    step: over.step ?? style.step,
    oneway: over.oneway ?? style.oneway,
    lanes: style.lanes,
  }
  if (over.lanes) {
    const nextLanes = {
      count: over.lanes.count ?? style.lanes.count,
      divided: over.lanes.divided ?? style.lanes.divided,
      separator: over.lanes.separator ?? style.lanes.separator,
    }
    const left = over.lanes.left ?? style.lanes.left
    const right = over.lanes.right ?? style.lanes.right
    if (nextLanes.divided && (left || right)) {
      nextLanes.left = left ?? Math.max(1, Math.ceil((nextLanes.count || 2) / 2))
      nextLanes.right = right ?? Math.max(1, Math.floor((nextLanes.count || 2) / 2))
      nextLanes.count = nextLanes.left + nextLanes.right
    }
    out.lanes = nextLanes
  } else {
    out.lanes = { ...style.lanes }
  }
  return out
}

function sameStyle(a, b) {
  return (
    a.category === b.category &&
    a.fill === b.fill &&
    a.stroke === b.stroke &&
    Math.abs(a.width - b.width) < 1e-9 &&
    Math.abs(a.step - b.step) < 1e-9 &&
    a.oneway === b.oneway &&
    a.lanes.count === b.lanes.count &&
    a.lanes.divided === b.lanes.divided &&
    Math.abs(a.lanes.separator - b.lanes.separator) < 1e-9 &&
    (a.lanes.left ?? null) === (b.lanes.left ?? null) &&
    (a.lanes.right ?? null) === (b.lanes.right ?? null)
  )
}

/**
 * 解析一条路：按段切成连续样式段。
 *
 * @param {object} road
 * @param {{selected?:boolean}} [options]
 * @returns {Array<{from:number, to:number, style:object, selected:boolean}>}
 */
export function resolveSegments(road, options = {}) {
  const segCount = segmentCount(road)
  if (!segCount) return []
  const selected = options.selected === true
  const base = baseStyle(road)

  const ranges = []
  for (const r of cleanStyleRanges(road.styleRanges)) {
    if (r.from >= segCount || r.to < 0) continue
    const from = Math.max(0, Math.min(segCount - 1, r.from))
    const to = Math.max(from, Math.min(segCount - 1, r.to))
    ranges.push({ from, to, style: r.style })
  }

  const cuts = new Set([0, segCount])
  for (const r of ranges) {
    cuts.add(r.from)
    cuts.add(r.to + 1)
  }
  const bounds = [...cuts].sort((a, b) => a - b)

  const out = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i]
    const to = bounds[i + 1] - 1
    if (to < from) continue
    let style = { ...base, lanes: { ...base.lanes } }
    for (const r of ranges) {
      // 区间在边界处已切开，这里只需判断"是否完整覆盖这一段"
      if (r.from <= from && r.to >= to) style = applyOverride(style, r.style)
    }
    const last = out[out.length - 1]
    if (last && last.to + 1 === from && sameStyle(last.style, style)) last.to = to
    else out.push({ from, to, style, selected })
  }
  return out
}

/**
 * 某一段的解析样式（不做切段；命中/属性面板用）。
 * @param {object} road
 * @param {number} segment 段下标（0 … segmentCount−1）
 * @param {{selected?:boolean}} [options]
 * @returns {object|null}
 */
export function resolveStyleAt(road, segment, options = {}) {
  const segCount = segmentCount(road)
  if (!segCount) return null
  const seg = Math.max(0, Math.min(segCount - 1, Math.trunc(num(segment, 0))))
  const base = baseStyle(road)
  let style = { ...base, lanes: { ...base.lanes } }
  for (const r of cleanStyleRanges(road.styleRanges)) {
    if (r.from <= seg && r.to >= seg) style = applyOverride(style, r.style)
  }
  return { ...style, selected: options.selected === true }
}

/**
 * 全工程解析（建场景入口）。
 * @param {{roads:Array}} project
 * @param {{selectedIds?:Set<string>|string[]}} [options]
 * @returns {{byRoad:Map<string, Array>, stats:object}}
 */
export function resolveProjectStyles(project, options = {}) {
  const selected = options.selectedIds instanceof Set ? options.selectedIds : new Set(options.selectedIds || [])
  const byRoad = new Map()
  const stats = { roads: 0, ranges: 0, segments: 0 }
  const roads = Array.isArray(project?.roads) ? project.roads : []
  for (const road of roads) {
    if (!road || !road.id) continue
    const segs = resolveSegments(road, { selected: selected.has(road.id) })
    if (!segs.length) continue
    byRoad.set(String(road.id), segs)
    stats.roads += 1
    stats.segments += segs.length
    stats.ranges += cleanStyleRanges(road.styleRanges).length
  }
  return { byRoad, stats }
}
