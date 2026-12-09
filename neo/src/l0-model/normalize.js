/**
 * l0-model · 归一化原语（schema.js 的内部依赖，同模块拆分文件）
 *
 * 这里只放"与具体要素类型无关"的归一化零件：
 *   小工具（数值/字符串/颜色）、节点数组 stride 迁移、区间样式合并、id 续号、顶层字段缺省。
 *
 * 为什么不并回 schema.js：schema.js 已经 700+ 行，而第 1.3 节禁止 5 要求单文件 ≤600 行
 * （旧工程 `SelectTool.js` 3,070 行导致 3 个 bug 无法定位）。拆分口径按"是否依赖要素类型"，
 * 不按行数硬切。
 */

import { roundCoord } from '../l0-geom/vector.js'

/** 节点 stride（第 4.6 节） */
export const STRIDE = 7

/** 各类要素的 id 前缀（续号用） */
export const ID_PREFIX = {
  roads: 'road',
  regions: 'region',
  transitLines: 'line',
  rails: 'rail',
  stations: 'station',
  pois: 'poi',
  texts: 'text',
  styles: 'style',
  basemaps: 'bm',
  poiIcons: 'picon',
  junctions: 'junction',
  pins: 'pin',
}

/** 必须存在的顶层数组（`pins` 没有 id，但仍要保证是对象数组） */
export const STRIDE_KEYS = ['roads', 'regions', 'transitLines', 'rails', 'stations', 'pois', 'texts', 'styles', 'basemaps', 'poiIcons', 'junctions', 'pins']

/** 区域描边缺省 = 填充压暗 15%（第 2.4 节；常态不描边，仅选中时用这个色加强调边框） */
export const REGION_STROKE_RATIO = 0.15

/* ── 小工具（本地放，不提前抽象；第二个使用点出现时再提到公共模块）── */

export function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function num(v, fallback) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function str(v, fallback = '') {
  return typeof v === 'string' ? v : fallback
}

export function nameOf(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : ''
}

export function bool(v, fallback = false) {
  return typeof v === 'boolean' ? v : fallback
}

export function isHexColor(v) {
  return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v)
}

/** 十六进制色压暗（与旧 regionPresets.darken 同口径，输出大写 #RRGGBB） */
export function darken(hex, ratio = REGION_STROKE_RATIO) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!m) return '#000000'
  const n = parseInt(m[1], 16)
  const rgb = [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff].map((c) => Math.max(0, Math.round(c * (1 - ratio))))
  return '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()
}

export function nodeCount(points) {
  return Array.isArray(points) ? Math.floor(points.length / STRIDE) : 0
}

/* ── 节点数组迁移（第 4.6 节 / 旧 normalizePoints 口径）────────── */

/**
 * 把 stride 3 / 5 / 7 的节点数组统一成 stride 7（就地量化到 1 mm）。
 * - stride 7：逐值量化；非有限坐标的节点整颗丢弃（防御历史脏数据）
 * - stride 5（旧：单出向手柄 x,y,z,hx,hy）→ 入向 = 自身，出向 = 旧手柄
 * - stride 3（更旧：只有 x,y,z）→ 两侧手柄 = 自身（全直线）
 * @param {unknown} points
 * @param {{count:(k:string, n?:number)=>unknown}} [stats]
 * @returns {number[]}
 */
export function migratePoints(points, stats) {
  if (!Array.isArray(points)) return []
  const out = []
  if (points.length % STRIDE === 0) {
    for (let i = 0; i < points.length; i += STRIDE) {
      if (!Number.isFinite(points[i]) || !Number.isFinite(points[i + 1])) {
        stats?.count('badNodes')
        continue
      }
      const x = points[i]
      const y = points[i + 1]
      out.push(
        roundCoord(x),
        roundCoord(y),
        roundCoord(points[i + 2] ?? 0),
        roundCoord(points[i + 3] ?? x),
        roundCoord(points[i + 4] ?? y),
        roundCoord(points[i + 5] ?? x),
        roundCoord(points[i + 6] ?? y),
      )
    }
  } else if (points.length % 5 === 0) {
    for (let i = 0; i < points.length; i += 5) {
      const x = points[i]
      const y = points[i + 1]
      out.push(
        roundCoord(x),
        roundCoord(y),
        roundCoord(points[i + 2] ?? 0),
        roundCoord(x),
        roundCoord(y),
        roundCoord(points[i + 3] ?? x),
        roundCoord(points[i + 4] ?? y),
      )
    }
    stats?.count('stride5Points')
  } else if (points.length % 3 === 0) {
    for (let i = 0; i < points.length; i += 3) {
      const x = points[i]
      const y = points[i + 1]
      out.push(
        roundCoord(x),
        roundCoord(y),
        roundCoord(points[i + 2] ?? 0),
        roundCoord(x),
        roundCoord(y),
        roundCoord(x),
        roundCoord(y),
      )
    }
    stats?.count('stride3Points')
  } else {
    stats?.count('badPointArrays')
  }
  return out
}

/** 节点 z 是否全为 0（v1 的"道路级 Z"同步判定用） */
export function allNodeZZero(points) {
  if (!points.length) return false
  for (let k = 2; k < points.length; k += STRIDE) if (points[k] !== 0) return false
  return true
}

/** 把全部节点 z 写成同一值（区域类型级 Z / 铁路逐条 Z 用） */
export function syncNodeZ(points, z) {
  for (let k = 2; k < points.length; k += STRIDE) points[k] = roundCoord(z)
}

/* ── 车道（决策 D12）────────────────────────────────────────── */

/** 单车道参考宽度的钳制区间（参考 px @20% 缩放；渲染时还要走 D4 曲线再钳一次） */
export const LANE_MIN_REF_PX = 0.6
export const LANE_MAX_REF_PX = 64

/** 缺省车道：一条车道、不分离、无隔离带（= 旧工程的一条带子，像素级一致） */
export const DEFAULT_LANES = Object.freeze({ count: 1, divided: false, separator: 0 })

/**
 * 车道数与隔离带的归一化 + **逐分量钳制**（D12 · 12.5）。
 *
 * 为什么必须逐分量钳、不能只钳总宽：`width=3.5, count=2, separator=1e6` 时，
 * 只钳总宽会让隔离带比整条路还宽，两条车行道被背景色整个盖掉——画面就是"路断开了"。
 *
 * **全部是告警，不拒绝建数据**：用户明确要保留"现实里不可能但你可以画"的能力。
 * 告警码写进 `warnings`（纯函数可测）并计入 `stats`（规则 4 的可观测数据）。
 *
 * @param {unknown} raw 存档里的 `road.lanes`（可以是 undefined / 脏数据）
 * @param {{width?:number, stats?:{count:(k:string,n?:number)=>unknown}}} [options]
 *        `width` = 道路的单车道参考宽（缺省按 1 算，只影响 `separator` 的上限）
 * @returns {{count:number, divided:boolean, separator:number, warnings:string[]}}
 */
export function normalizeLanes(raw, options = {}) {
  const stats = options.stats
  const warnings = []
  const warn = (code) => {
    warnings.push(code)
    stats?.count(code)
  }

  // 完全没有 lanes = 旧数据/普通路，静默给缺省值（不告警，否则每辆旧车都会叫）
  if (!isObj(raw)) return { ...DEFAULT_LANES, warnings }

  let count = Math.trunc(num(raw.count, 1))
  if (!Number.isFinite(count) || count < 1) {
    count = 1
    warn('lanesCountClamped')
  }

  const divided = raw.divided === true
  const rawLeft = Math.trunc(num(raw.left, NaN))
  const rawRight = Math.trunc(num(raw.right, NaN))
  const hasExplicitSide = (Number.isFinite(rawLeft) && rawLeft >= 1) || (Number.isFinite(rawRight) && rawRight >= 1)

  // divided 但车道数不足 2：lanesR = floor(count/2) 会变成 0 → 右车行道宽 0 → 渲出一条零宽描线
  if (divided && !hasExplicitSide && count < 2) {
    count = 2
    warn('lanesCountForcedTwo')
  }

  let separator = num(raw.separator, 0)
  if (!Number.isFinite(separator) || separator < 0) {
    separator = 0
    warn('lanesSeparatorClamped')
  }

  if (!divided) {
    // 没有两条车行道，隔离带没有东西可隔
    if (separator > 0) {
      warn('lanesSeparatorIgnored')
      separator = 0
    }
    if (hasExplicitSide) {
      const lanesL = Number.isFinite(rawLeft) && rawLeft >= 1 ? Math.min(16, rawLeft) : Math.max(1, Math.ceil(count / 2))
      const lanesR = Number.isFinite(rawRight) && rawRight >= 1 ? Math.min(16, rawRight) : Math.max(1, Math.floor(count / 2))
      return { count: lanesL + lanesR, divided, separator, left: lanesL, right: lanesR, warnings }
    }
    return { count, divided, separator, warnings }
  }

  const lanesL = Number.isFinite(rawLeft) && rawLeft >= 1 ? Math.min(16, rawLeft) : Math.max(1, Math.ceil(count / 2))
  const lanesR = Number.isFinite(rawRight) && rawRight >= 1 ? Math.min(16, rawRight) : Math.max(1, Math.floor(count / 2))
  if (hasExplicitSide) count = lanesL + lanesR

  // 上限 = 两条车行道宽度之和：超过这个数，画面读起来就是"两条独立的路"
  const laneWidth = Math.min(LANE_MAX_REF_PX, Math.max(LANE_MIN_REF_PX, num(options.width, 1)))
  const cwL = lanesL * laneWidth
  const cwR = lanesR * laneWidth
  const cap = cwL + cwR
  if (separator > cap) {
    separator = cap
    warn('lanesSeparatorCapped')
  }
  if (separator > Math.max(cwL, cwR)) warn('lanesSeparatorWiderThanLane')

  return hasExplicitSide ? { count, divided, separator, left: lanesL, right: lanesR, warnings } : { count, divided, separator, warnings }
}

/**
 * 区间覆盖里的 `lanes` 只保留**用户实际写了的**字段（部分覆盖，未写的继承道路级）。
 * 全空返回 null。
 * @param {unknown} raw
 * @returns {Partial<import('../l2-scene/types.js').Lanes>|null}
 */
export function cleanLanesOverride(raw) {
  if (!isObj(raw)) return null
  const out = {}
  const count = Math.trunc(num(raw.count, NaN))
  if (Number.isFinite(count) && count >= 1) out.count = count
  if (typeof raw.divided === 'boolean') out.divided = raw.divided
  const sep = num(raw.separator, NaN)
  if (Number.isFinite(sep) && sep >= 0) out.separator = sep
  const left = Math.trunc(num(raw.left, NaN))
  if (Number.isFinite(left) && left >= 1) out.left = Math.min(16, left)
  const right = Math.trunc(num(raw.right, NaN))
  if (Number.isFinite(right) && right >= 1) out.right = Math.min(16, right)
  return Object.keys(out).length ? out : null
}

/** 车道覆盖是否相同（区间样式合并用） */
function sameLanes(a, b) {
  if (!isObj(a) || !isObj(b)) return a === b
  return (
    (a.count ?? null) === (b.count ?? null) &&
    (a.divided ?? null) === (b.divided ?? null) &&
    (a.separator ?? null) === (b.separator ?? null) &&
    (a.left ?? null) === (b.left ?? null) &&
    (a.right ?? null) === (b.right ?? null)
  )
}

/**
 * 接头归一（D12 · 12.6）。两端缺省 null；缺 `road` 或缺 `side` 的一端直接丢弃。
 * **不校验 `road` 是否存在**：悬空引用不算错，渲染时按"无 attach"（不偏移）处理。
 * @param {unknown} raw
 * @returns {{start:{road:string,side:'L'|'R'}|null, end:{road:string,side:'L'|'R'}|null}}
 */
export function normalizeAttach(raw) {
  const one = (end) => {
    if (!isObj(end)) return null
    const road = str(end.road)
    const side = end.side === 'L' || end.side === 'R' ? end.side : null
    return road && side ? { road, side } : null
  }
  const a = isObj(raw) ? raw : {}
  return { start: one(a.start), end: one(a.end) }
}

/* ── 区间样式 ───────────────────────────────────────────────── */

function sameStyle(a, b) {
  if (!isObj(a) || !isObj(b)) return a === b
  return (
    (a.category ?? null) === (b.category ?? null) &&
    (a.fill ?? null) === (b.fill ?? null) &&
    (a.stroke ?? null) === (b.stroke ?? null) &&
    (a.width ?? null) === (b.width ?? null) &&
    (a.step ?? null) === (b.step ?? null) &&
    (a.oneway ?? null) === (b.oneway ?? null) &&
    sameLanes(a.lanes, b.lanes)
  )
}

/** 只保留已知的覆盖字段；全空返回 null */
export function cleanStyleOverride(s) {
  if (!isObj(s)) return null
  const out = {}
  if (typeof s.category === 'string' && s.category.trim()) out.category = s.category.trim()
  if (typeof s.fill === 'string') out.fill = s.fill
  if (typeof s.stroke === 'string') out.stroke = s.stroke
  const w = num(s.width, NaN)
  if (Number.isFinite(w) && w > 0) out.width = w
  const step = num(s.step, NaN)
  if (Number.isFinite(step) && step > 0) out.step = step
  if (s.oneway === 'no' || s.oneway === 'yes' || s.oneway === '-1') out.oneway = s.oneway
  const lanes = cleanLanesOverride(s.lanes)
  if (lanes) out.lanes = lanes
  return Object.keys(out).length ? out : null
}

/**
 * 旧 `nodeStyles[i]`（段起点样式）→ 区间样式 `styleRanges[]`（第 2.4.5 节）。
 * 连续相同项合并；闭合路最后一段（n-1 → 0）也算一段。
 * @returns {import('../l2-scene/types.js').StyleRange[]}
 */
export function styleRangesFromNodeStyles(nodeStyles, n, closed) {
  if (!Array.isArray(nodeStyles) || !(n >= 2)) return []
  const segCount = closed ? n : n - 1
  const ranges = []
  for (let i = 0; i < segCount; i++) {
    const style = cleanStyleOverride(nodeStyles[i])
    if (!style) continue
    const last = ranges[ranges.length - 1]
    if (last && last.to === i - 1 && sameStyle(last.style, style)) last.to = i
    else ranges.push({ from: i, to: i, style })
  }
  return ranges
}

/** 校验并清洗已存在的 styleRanges（v2/v3 数据） */
export function cleanStyleRanges(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const r of raw) {
    if (!isObj(r)) continue
    const from = Math.max(0, Math.trunc(num(r.from, 0)))
    const to = Math.max(from, Math.trunc(num(r.to, from)))
    const style = cleanStyleOverride(r.style)
    if (style) out.push({ from, to, style })
  }
  return out
}

/* ── id 续号 ────────────────────────────────────────────────── */

/**
 * id 归一化：缺 id 或重复 id 时按"现存最大编号 +1"续号（确定性，不复位计数器）。
 * 第 10 章坑 15：旧工程 `setMap` 清零了 id 计数器，导致载入后新对象复用旧 id。
 * @param {any[]} list
 * @param {string} prefix
 * @param {Set<string>} seen  全存档共用的已用 id 集合
 * @param {{count:(k:string, n?:number)=>unknown}} stats
 */
export function ensureIds(list, prefix, seen, stats) {
  let max = 0
  for (const o of list) {
    const m = /_(\d+)$/.exec(isObj(o) ? str(o.id) : '')
    if (m) max = Math.max(max, Number(m[1]))
  }
  for (const o of list) {
    let id = str(o.id)
    if (!id || seen.has(id)) {
      max += 1
      id = `${prefix}_${max}`
      stats.count('idFixed')
    }
    o.id = id
    seen.add(id)
  }
}

/* ── 顶层字段 ───────────────────────────────────────────────── */

/**
 * crs 归一：**`scale` 恒为 1**（决策 D10 · B1）。
 * 1 世界单位 = 1 km 是全局约定，旧存档里的其它值一律归 1；要换比例尺请在**导入时**换算坐标。
 * @param {unknown} _crs 旧值只用于兼容读入，不再保留
 * @returns {{type:'local', scale:1}}
 */
export function normalizeCrs(_crs) {
  return { type: 'local', scale: 1 }
}

export function normalizeMeta(meta) {
  const m = isObj(meta) ? meta : {}
  return {
    name: nameOf(m.name) || '未命名地图',
    created: num(m.created, 0),
    modified: num(m.modified, 0),
  }
}

/**
 * 地图范围：有合法 width/height 就用；否则按内容包围盒推导；空地图给 15×15 km
 * （第 1.1 节最小城市尺度）。
 */
export function normalizeExtent(extent, project, stats) {
  const w = num(isObj(extent) ? extent.width : NaN, NaN)
  const h = num(isObj(extent) ? extent.height : NaN, NaN)
  if (w > 0 && h > 0) return { width: roundCoord(w), height: roundCoord(h) }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const visit = (points) => {
    for (let k = 0; k + 1 < points.length; k += STRIDE) {
      if (points[k] < minX) minX = points[k]
      if (points[k + 1] < minY) minY = points[k + 1]
      if (points[k] > maxX) maxX = points[k]
      if (points[k + 1] > maxY) maxY = points[k + 1]
    }
  }
  for (const r of project.roads) visit(r.points)
  for (const r of project.rails) visit(r.points)
  for (const r of project.regions) {
    visit(r.points)
    for (const p of r.pieces ?? []) visit(p)
    for (const hs of r.holes ?? []) for (const hole of hs) visit(hole)
  }
  for (const p of project.pois) {
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x)
      maxY = Math.max(maxY, p.y)
    }
  }
  if (minX === Infinity) {
    stats.count('extentDefault')
    return { width: 15, height: 15 }
  }
  stats.count('extentDerived')
  return {
    width: roundCoord(Math.max(1e-6, maxX - minX)),
    height: roundCoord(Math.max(1e-6, maxY - minY)),
  }
}
