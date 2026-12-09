/**
 * l5-commands · 道路样式与「一条路多样式 / 分段结构」命令（D12 / D52）
 *
 * ── 支持能力 ──────────────────────────────────────────────────────
 * 1. `setSegmentStyle` / `setSegmentStyleCommand`：对指定段下标写入 `road.styleRanges`
 *    （支持 `category` 快捷展开 + `fill / stroke / width / step / lanes{count,divided,separator}`），
 *    自动与既有区间合并、剥离与基底样式一致的冗余字段，并把相邻同值段归并成最简区间；
 * 2. `clearSegmentStyle` / `clearSegmentStyleCommand`：清除指定段（或整条路）的样式覆盖；
 * 3. `setSegmentSpan` / `setSegmentSpanCommand`：对指定段写入 `road.spans`（桥/隧/地面 + level）；
 * 4. `updateRoadStyle` / `updateRoadStyleCommand`：修改整条路的类别、基底样式、车道数/隔离带或层。
 *
 * 纯函数：无变更时返回原 `project` 引用，不落空历史步。
 */

import { defaultLanes, defaultStyle, roadCategory } from '../l0-model/catalog.js'
import { cleanStyleRanges } from '../l0-model/normalize.js'
import { nodeCount } from '../l0-model/nodes.js'
import { baseStyle } from '../l1-style/resolve.js'
import { coalesceSegments, remapRanges } from './ranges.js'

function segmentTotal(road) {
  const n = nodeCount(road?.points)
  if (n < 2) return 0
  return road.closed ? n : n - 1
}

function normalizeSegments(segments, segCount) {
  const set = new Set()
  if (Array.isArray(segments)) {
    for (const s of segments) {
      const idx = Math.trunc(Number(s))
      if (Number.isInteger(idx) && idx >= 0 && idx < segCount) set.add(idx)
    }
  } else if (segments && typeof segments === 'object' && Number.isFinite(segments.from)) {
    const a = Math.max(0, Math.trunc(Number(segments.from)))
    const b = Math.min(segCount - 1, Math.trunc(Number(segments.to ?? segments.from)))
    for (let s = a; s <= b; s++) set.add(s)
  }
  return [...set].sort((a, b) => a - b)
}

function mergeStyleObj(prev, patch) {
  const out = prev ? { ...prev, ...(prev.lanes ? { lanes: { ...prev.lanes } } : {}) } : {}
  if (typeof patch.category === 'string' && patch.category.trim()) out.category = patch.category.trim()
  if (typeof patch.fill === 'string' && patch.fill.trim()) out.fill = patch.fill.trim()
  if (typeof patch.stroke === 'string' && patch.stroke.trim()) out.stroke = patch.stroke.trim()
  if (patch.width !== undefined && Number.isFinite(Number(patch.width)) && Number(patch.width) > 0) {
    out.width = Number(patch.width)
  }
  if (patch.step !== undefined && Number.isFinite(Number(patch.step)) && Number(patch.step) > 0) {
    out.step = Number(patch.step)
  }
  if (patch.oneway === 'no' || patch.oneway === 'yes' || patch.oneway === '-1') out.oneway = patch.oneway
  if (patch.lanes && typeof patch.lanes === 'object') {
    const lanes = { ...(out.lanes ?? {}) }
    if (patch.lanes.count !== undefined && Number.isFinite(Number(patch.lanes.count))) {
      lanes.count = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.count))))
    }
    if (typeof patch.lanes.divided === 'boolean') lanes.divided = patch.lanes.divided
    if (patch.lanes.separator !== undefined && Number.isFinite(Number(patch.lanes.separator))) {
      lanes.separator = Math.max(0, Number(patch.lanes.separator))
    }
    if (patch.lanes.left !== undefined && Number.isFinite(Number(patch.lanes.left))) {
      lanes.left = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.left))))
    }
    if (patch.lanes.right !== undefined && Number.isFinite(Number(patch.lanes.right))) {
      lanes.right = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.right))))
    }
    if (lanes.left && lanes.right) lanes.count = lanes.left + lanes.right
    if (Object.keys(lanes).length) out.lanes = lanes
  }
  return out
}

/** 剥离与道路基底完全一致的字段；若无任何差异返回 null */
function pruneAgainstBase(over, base) {
  if (!over || typeof over !== 'object') return null
  const out = {}
  if (over.category !== undefined && over.category !== base.category) out.category = over.category
  if (over.fill !== undefined && over.fill !== base.fill) out.fill = over.fill
  if (over.stroke !== undefined && over.stroke !== base.stroke) out.stroke = over.stroke
  if (over.width !== undefined && Math.abs(over.width - base.width) > 1e-9) out.width = over.width
  if (over.step !== undefined && Math.abs(over.step - base.step) > 1e-9) out.step = over.step
  if (over.oneway !== undefined && over.oneway !== base.oneway) out.oneway = over.oneway
  if (over.lanes && typeof over.lanes === 'object') {
    const lanes = {}
    if (over.lanes.count !== undefined && over.lanes.count !== base.lanes.count) lanes.count = over.lanes.count
    if (over.lanes.divided !== undefined && over.lanes.divided !== base.lanes.divided) lanes.divided = over.lanes.divided
    if (over.lanes.separator !== undefined && Math.abs(over.lanes.separator - base.lanes.separator) > 1e-9) {
      lanes.separator = over.lanes.separator
    }
    if (over.lanes.left !== undefined && over.lanes.left !== (base.lanes.left ?? Math.ceil(base.lanes.count / 2))) {
      lanes.left = over.lanes.left
    }
    if (over.lanes.right !== undefined && over.lanes.right !== (base.lanes.right ?? Math.floor(base.lanes.count / 2))) {
      lanes.right = over.lanes.right
    }
    if (Object.keys(lanes).length) out.lanes = lanes
  }
  return Object.keys(out).length ? out : null
}

/** 将 patch 中的 category 展开为基底 style + lanes（显式字段优先生效） */
function expandPatch(patch) {
  if (!patch || typeof patch !== 'object') return null
  if (typeof patch.category === 'string' && patch.category.trim()) {
    const cat = roadCategory(patch.category.trim())
    const baseFromCat = {
      category: cat.id,
      ...defaultStyle(cat.id),
      lanes: defaultLanes(cat.id),
    }
    return mergeStyleObj(baseFromCat, patch)
  }
  return patch
}

function expandRangesPerSegment(road, segCount) {
  const perSeg = new Array(segCount).fill(null)
  for (const r of cleanStyleRanges(road.styleRanges)) {
    const from = Math.max(0, Math.min(segCount - 1, r.from))
    const to = Math.max(from, Math.min(segCount - 1, r.to))
    for (let s = from; s <= to; s++) {
      perSeg[s] = mergeStyleObj(perSeg[s], r.style)
    }
  }
  return perSeg
}

function replaceRoad(project, idx, nextRoad) {
  const roads = project.roads.slice()
  roads[idx] = nextRoad
  return { ...project, roads }
}

/**
 * 给指定段设置样式覆盖（一条路多样式）。
 * @param {object} project
 * @param {string} roadId
 * @param {number[]|{from:number, to:number}} segments
 * @param {{category?:string, fill?:string, stroke?:string, width?:number, step?:number, lanes?:object}} stylePatch
 */
export function setSegmentStyle(project, roadId, segments, stylePatch) {
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const idx = roads.findIndex((r) => r?.id === roadId)
  if (idx < 0) return project
  const road = roads[idx]
  const segCount = segmentTotal(road)
  if (!segCount) return project
  const targets = normalizeSegments(segments, segCount)
  if (!targets.length) return project
  const expanded = expandPatch(stylePatch)
  if (!expanded) return project

  const base = baseStyle(road)
  const perSeg = expandRangesPerSegment(road, segCount)
  for (const s of targets) {
    perSeg[s] = pruneAgainstBase(mergeStyleObj(perSeg[s], expanded), base)
  }

  const nextRanges = coalesceSegments(perSeg.map((style) => (style ? { style } : null)))
  const prevRanges = cleanStyleRanges(road.styleRanges)
  if (JSON.stringify(nextRanges) === JSON.stringify(prevRanges)) return project
  return replaceRoad(project, idx, { ...road, styleRanges: nextRanges })
}

/** 清除指定段（或全部段）的样式覆盖 */
export function clearSegmentStyle(project, roadId, segments = null) {
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const idx = roads.findIndex((r) => r?.id === roadId)
  if (idx < 0) return project
  const road = roads[idx]
  const prevRanges = cleanStyleRanges(road.styleRanges)
  if (!prevRanges.length) return project

  const segCount = segmentTotal(road)
  if (!segCount) return project
  if (segments === null || segments === undefined) {
    return replaceRoad(project, idx, { ...road, styleRanges: [] })
  }
  const targets = new Set(normalizeSegments(segments, segCount))
  if (!targets.size) return project

  const perSeg = expandRangesPerSegment(road, segCount)
  const base = baseStyle(road)
  for (let s = 0; s < segCount; s++) {
    if (targets.has(s)) perSeg[s] = null
    else perSeg[s] = pruneAgainstBase(perSeg[s], base)
  }
  const nextRanges = coalesceSegments(perSeg.map((style) => (style ? { style } : null)))
  if (JSON.stringify(nextRanges) === JSON.stringify(prevRanges)) return project
  return replaceRoad(project, idx, { ...road, styleRanges: nextRanges })
}

/** 给指定段设置桥 / 隧 / 地面结构与 level（`road.spans`） */
export function setSegmentSpan(project, roadId, segments, spec) {
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const idx = roads.findIndex((r) => r?.id === roadId)
  if (idx < 0) return project
  const road = roads[idx]
  const segCount = segmentTotal(road)
  if (!segCount) return project
  const targets = normalizeSegments(segments, segCount)
  if (!targets.length || !spec || typeof spec !== 'object') return project

  const baseLevel = Number.isFinite(road.level) ? Math.trunc(road.level) : 0
  const baseKind = ['ground', 'bridge', 'tunnel'].includes(road.structure) ? road.structure : 'ground'
  const kind = ['ground', 'bridge', 'tunnel'].includes(spec.kind)
    ? spec.kind
    : spec.level > 0
      ? 'bridge'
      : spec.level < 0
        ? 'tunnel'
        : 'ground'
  const level = Number.isFinite(Number(spec.level))
    ? Math.trunc(Number(spec.level))
    : kind === 'bridge'
      ? 1
      : kind === 'tunnel'
        ? -1
        : 0

  const perSeg = new Array(segCount).fill(null)
  for (const sp of Array.isArray(road.spans) ? road.spans : []) {
    if (!sp || !Number.isFinite(sp.from)) continue
    const from = Math.max(0, Math.trunc(sp.from))
    const to = Math.min(segCount - 1, Math.trunc(sp.to ?? sp.from))
    for (let s = from; s <= to; s++) perSeg[s] = { kind: sp.kind, level: Math.trunc(sp.level) }
  }
  for (const s of targets) {
    perSeg[s] = kind === baseKind && level === baseLevel ? null : { kind, level }
  }
  const nextSpans = coalesceSegments(perSeg)
  const prevSpans = Array.isArray(road.spans) ? road.spans : []
  if (JSON.stringify(nextSpans) === JSON.stringify(prevSpans)) return project
  return replaceRoad(project, idx, { ...road, spans: nextSpans })
}

/** 更新整条道路的类别、基底样式、车道参数或层 */
export function updateRoadStyle(project, roadId, patch) {
  if (!patch || typeof patch !== 'object') return project
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const idx = roads.findIndex((r) => r?.id === roadId)
  if (idx < 0) return project
  const prev = roads[idx]
  const next = {
    ...prev,
    style: { ...prev.style },
    lanes: { ...prev.lanes },
  }
  let changed = false

  if (typeof patch.category === 'string' && patch.category.trim()) {
    const cat = roadCategory(patch.category.trim())
    if (cat.id !== prev.category) {
      next.category = cat.id
      if (!patch.style) next.style = defaultStyle(cat.id)
      if (!patch.lanes) next.lanes = defaultLanes(cat.id)
      changed = true
    }
  }
  if (patch.style && typeof patch.style === 'object') {
    for (const key of ['fill', 'stroke']) {
      if (typeof patch.style[key] === 'string' && patch.style[key].trim() && patch.style[key].trim() !== next.style[key]) {
        next.style[key] = patch.style[key].trim()
        changed = true
      }
    }
    for (const key of ['width', 'step']) {
      if (patch.style[key] !== undefined && Number.isFinite(Number(patch.style[key])) && Number(patch.style[key]) > 0) {
        const val = Number(patch.style[key])
        if (Math.abs(val - next.style[key]) > 1e-9) {
          next.style[key] = val
          changed = true
        }
      }
    }
  }
  if (patch.lanes && typeof patch.lanes === 'object') {
    if (patch.lanes.count !== undefined && Number.isFinite(Number(patch.lanes.count))) {
      const val = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.count))))
      if (val !== next.lanes.count) {
        next.lanes.count = val
        changed = true
      }
    }
    if (typeof patch.lanes.divided === 'boolean' && patch.lanes.divided !== next.lanes.divided) {
      next.lanes.divided = patch.lanes.divided
      changed = true
    }
    if (patch.lanes.separator !== undefined && Number.isFinite(Number(patch.lanes.separator))) {
      const val = Math.max(0, Number(patch.lanes.separator))
      if (Math.abs(val - next.lanes.separator) > 1e-9) {
        next.lanes.separator = val
        changed = true
      }
    }
    if (patch.lanes.left !== undefined && Number.isFinite(Number(patch.lanes.left))) {
      const val = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.left))))
      if (val !== next.lanes.left) {
        next.lanes.left = val
        const curR = next.lanes.right ?? Math.max(1, Math.floor((next.lanes.count || 2) / 2))
        next.lanes.right = curR
        next.lanes.count = val + curR
        changed = true
      }
    }
    if (patch.lanes.right !== undefined && Number.isFinite(Number(patch.lanes.right))) {
      const val = Math.max(1, Math.min(16, Math.round(Number(patch.lanes.right))))
      if (val !== next.lanes.right) {
        next.lanes.right = val
        const curL = next.lanes.left ?? Math.max(1, Math.ceil((next.lanes.count || 2) / 2))
        next.lanes.left = curL
        next.lanes.count = curL + val
        changed = true
      }
    }
    if (next.lanes.divided === false) {
      delete next.lanes.left
      delete next.lanes.right
    }
  }
  if (patch.level !== undefined && Number.isFinite(Number(patch.level))) {
    const lv = Math.trunc(Number(patch.level))
    if (lv !== next.level) {
      next.level = lv
      next.structure = lv > 0 ? 'bridge' : lv < 0 ? 'tunnel' : 'ground'
      changed = true
    }
  }
  if (patch.oneway === 'no' || patch.oneway === 'yes' || patch.oneway === '-1') {
    if (patch.oneway !== next.oneway) {
      next.oneway = patch.oneway
      changed = true
    }
  }
  if (typeof patch.name === 'string' && patch.name !== prev.name) {
    next.name = patch.name
    next.nameCustom = !!patch.name.trim()
    changed = true
  }

  return changed ? replaceRoad(project, idx, next) : project
}

/** 更新道路某端点的车行道接头（D12.6 `attach`：`{ road, side: 'L'|'R' } | null`） */
export function setRoadAttach(project, roadId, endName, attachEnd) {
  if (endName !== 'start' && endName !== 'end') return project
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const idx = roads.findIndex((r) => r?.id === roadId)
  if (idx < 0) return project
  const prev = roads[idx]
  const cur = prev.attach ?? { start: null, end: null }
  const clean =
    attachEnd && typeof attachEnd.road === 'string' && attachEnd.road && (attachEnd.side === 'L' || attachEnd.side === 'R')
      ? { road: attachEnd.road, side: attachEnd.side }
      : null
  const old = cur[endName] ?? null
  if ((old?.road ?? null) === (clean?.road ?? null) && (old?.side ?? null) === (clean?.side ?? null)) return project
  return replaceRoad(project, idx, { ...prev, attach: { start: cur.start ?? null, end: cur.end ?? null, [endName]: clean } })
}

/** 反转单行方向（合并/反转时保方向） */
export function flipOneway(ow) {
  if (ow === 'yes') return '-1'
  if (ow === '-1') return 'yes'
  return 'no'
}

/**
 * 合并两条路时对称保留双方的完整样式 / 车道 / 隔离带 / 单双行 / 层级（D52）。
 * `first` 占段 `[0 .. firstN-2]`，`second` 占段 `[firstN-1 .. firstN+secondN-3]`。
 */
export function buildMergedRoadProps(first, second, keep, firstN, secondN, secondReversed) {
  const offset = firstN - 1
  const totalSegs = firstN + secondN - 2
  const keepBase = baseStyle(keep)
  const keepOneway = keep === second && secondReversed ? flipOneway(keepBase.oneway) : keepBase.oneway
  const mergedBase = { ...keepBase, oneway: keepOneway }
  const keepLevel = Number.isFinite(keep.level) ? Math.trunc(keep.level) : 0
  const keepStructure = ['ground', 'bridge', 'tunnel'].includes(keep.structure) ? keep.structure : 'ground'

  const stylePerSeg = new Array(totalSegs).fill(null)
  const spanPerSeg = new Array(totalSegs).fill(null)

  const parts = [
    { road: first, from: 0, to: firstN - 2, reversed: false, n: firstN },
    { road: second, from: offset, to: offset + secondN - 2, reversed: secondReversed, n: secondN },
  ]

  for (const part of parts) {
    if (part.to < part.from) continue
    const pb = baseStyle(part.road)
    const partBase = {
      ...pb,
      oneway: part.reversed ? flipOneway(pb.oneway) : pb.oneway,
    }
    const baseDiff = pruneAgainstBase(partBase, mergedBase)
    for (let s = part.from; s <= part.to; s++) {
      stylePerSeg[s] = baseDiff ? mergeStyleObj(null, baseDiff) : null
    }

    // 迁移该半段原有 styleRanges（后者优先覆盖该半段基底）
    const migratedRanges = part.reversed
      ? remapRanges(part.road.styleRanges, 'reverse', { nodeCount: part.n })
      : (part.road.styleRanges ?? []).map((r) => ({ ...r }))
    const shiftedRanges = part.from > 0 ? remapRanges(migratedRanges, 'merge', { offset: part.from }) : migratedRanges
    for (const r of cleanStyleRanges(shiftedRanges)) {
      const style = part.reversed && r.style.oneway ? { ...r.style, oneway: flipOneway(r.style.oneway) } : r.style
      const a = Math.max(part.from, r.from)
      const b = Math.min(part.to, r.to)
      for (let s = a; s <= b; s++) {
        stylePerSeg[s] = pruneAgainstBase(mergeStyleObj(stylePerSeg[s], style), mergedBase)
      }
    }

    // 层级/结构（spans）：先填该半段基底，再覆盖该半段原有 spans
    const pLevel = Number.isFinite(part.road.level) ? Math.trunc(part.road.level) : 0
    const pKind = ['ground', 'bridge', 'tunnel'].includes(part.road.structure) ? part.road.structure : 'ground'
    if (pLevel !== keepLevel || pKind !== keepStructure) {
      for (let s = part.from; s <= part.to; s++) spanPerSeg[s] = { kind: pKind, level: pLevel }
    }
    const migratedSpans = part.reversed
      ? remapRanges(part.road.spans, 'reverse', { nodeCount: part.n })
      : (part.road.spans ?? []).map((sp) => ({ ...sp }))
    const shiftedSpans = part.from > 0 ? remapRanges(migratedSpans, 'merge', { offset: part.from }) : migratedSpans
    for (const sp of shiftedSpans) {
      if (!sp || !Number.isFinite(sp.from)) continue
      const a = Math.max(part.from, Math.trunc(sp.from))
      const b = Math.min(part.to, Math.trunc(sp.to ?? sp.from))
      const lv = Number.isFinite(sp.level) ? Math.trunc(sp.level) : pLevel
      const kd = ['ground', 'bridge', 'tunnel'].includes(sp.kind) ? sp.kind : pKind
      for (let s = a; s <= b; s++) {
        spanPerSeg[s] = lv === keepLevel && kd === keepStructure ? null : { kind: kd, level: lv }
      }
    }
  }

  return {
    oneway: keepOneway,
    styleRanges: coalesceSegments(stylePerSeg.map((style) => (style ? { style } : null))),
    spans: coalesceSegments(spanPerSeg),
  }
}

/* ============================================================
 * 命令对象
 * ============================================================ */

export function setRoadAttachCommand(roadId, endName, attachEnd) {
  return {
    id: 'road.set-attach',
    label: attachEnd ? '车行道侧边连接' : '解除侧边连接',
    apply: (project) => setRoadAttach(project, roadId, endName, attachEnd),
  }
}

export function setSegmentStyleCommand(roadId, segments, stylePatch) {
  return {
    id: 'road.set-segment-style',
    label: '修改路段样式',
    apply: (project) => setSegmentStyle(project, roadId, segments, stylePatch),
  }
}

export function clearSegmentStyleCommand(roadId, segments = null) {
  return {
    id: 'road.clear-segment-style',
    label: '重置路段样式',
    apply: (project) => clearSegmentStyle(project, roadId, segments),
  }
}

export function setSegmentSpanCommand(roadId, segments, spec) {
  return {
    id: 'road.set-segment-span',
    label: '修改路段结构',
    apply: (project) => setSegmentSpan(project, roadId, segments, spec),
  }
}

export function updateRoadStyleCommand(roadId, patch) {
  return {
    id: 'road.update-style',
    label: '修改道路样式',
    apply: (project) => updateRoadStyle(project, roadId, patch),
  }
}
