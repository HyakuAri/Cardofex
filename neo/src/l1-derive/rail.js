/**
 * l1-derive · 多尺度轨道交通与航线派生（D53–D55）
 *
 * ── 核心能力（纯函数、零 DOM）────────────────────────────────────
 * 1. 150% ±10% 滞回宏/微观自动切换 + 显式 `macro / micro / auto` 覆盖；
 * 2. 逻辑线路表 `transitLines[]` 联动配色；
 * 3. **站端 Smoothstep 平滑展宽（D55.1）**：接入积木站体 `portAttach` 时，双线按弧长平滑对准站内左/右轨槽位（叠岛则平滑合拢）；
 * 4. **道岔双态规则（D55.5）**：
 *    - 微观 `trackAttach`（复用 D12.6 `L/R` 单轨吸附）：微观直贴目标股道，宏观自动收束回主线中线；
 *    - 未展开接双线中线（无 `trackAttach`）：微观自动双股分岔（单线接双线中线时双股平滑引出，不悬空断头）；
 * 5. **同层国铁三阶段融合**：`casing (2)` → `railCore (2.5)` → `surface (3)`，道岔外框无缝融合。
 */

import { flatten } from '../l0-geom/bezier.js'
import { BASE_SCALE } from '../l0-geom/view.js'
import { DEFAULT_RAIL_SPACING_M, railPreset } from '../l0-model/catalog.js'
import { nodeCount } from '../l0-model/nodes.js'
import { shiftPath } from '../l1-profile/section.js'
import { scaledWidth } from '../l1-style/width.js'
import { resolveLineMeta } from './station-unit.js'

const STRIDE = 7

/** 宏/微观切换绝对缩放阈值：150%（1500 px/km，D54.2） */
export const RAIL_MICRO_ZOOM = 1.5
/** 滞回比例（±10%：放大过 165% 进微观，缩小过 135% 回宏观） */
export const RAIL_HYSTERESIS = 0.1
/** 站端与道岔平滑展宽过渡距离（km，48 m） */
const PORT_TAPER_KM = 0.048

export function isRailMicro(view, options = {}) {
  const mode = options?.railMode
  if (mode === 'micro') return true
  if (mode === 'macro') return false
  const scale = Number(view?.scale)
  if (!(scale > 0)) return false
  const zoom = scale / BASE_SCALE
  const prev = options?.prevMicro
  if (prev === true) return zoom >= RAIL_MICRO_ZOOM * (1 - RAIL_HYSTERESIS)
  if (prev === false) return zoom >= RAIL_MICRO_ZOOM * (1 + RAIL_HYSTERESIS)
  return zoom >= RAIL_MICRO_ZOOM
}

export function createRailModePicker() {
  let prevMicro = null
  return {
    pick(view, railMode = 'auto') {
      if (railMode === 'micro') {
        prevMicro = true
        return true
      }
      if (railMode === 'macro') {
        prevMicro = false
        return false
      }
      const next = isRailMicro(view, { railMode: 'auto', prevMicro })
      prevMicro = next
      return next
    },
    reset() {
      prevMicro = null
    },
  }
}

export function levelAtRailSegment(rail, segIndex) {
  const base = Number.isFinite(Number(rail?.level)) ? Math.trunc(Number(rail.level)) : 0
  const spans = Array.isArray(rail?.spans) ? rail.spans : null
  if (!spans || !spans.length) return base
  let lv = base
  for (const sp of spans) {
    if (!sp || !Number.isFinite(sp.from) || !Number.isFinite(sp.to)) continue
    if (segIndex >= Math.trunc(sp.from) && segIndex <= Math.trunc(sp.to) && Number.isFinite(Number(sp.level))) {
      lv = Math.trunc(Number(sp.level))
    }
  }
  return lv
}

export function levelAtRailNode(rail, nodeIndex) {
  const n = nodeCount(rail?.points)
  if (n < 2) return Number.isFinite(Number(rail?.level)) ? Math.trunc(Number(rail.level)) : 0
  const segCount = rail.closed ? n : n - 1
  const seg = Math.max(0, Math.min(segCount - 1, Math.trunc(Number(nodeIndex) || 0)))
  return levelAtRailSegment(rail, seg)
}

export function railRuns(rail) {
  const n = nodeCount(rail?.points)
  if (n < 2) return []
  const segCount = rail.closed ? n : n - 1
  const defaultLevel = Number.isFinite(Number(rail.level)) ? Math.trunc(Number(rail.level)) : 0
  const spans = Array.isArray(rail.spans) ? rail.spans : []
  if (!spans.length) return [{ from: 0, to: segCount - 1, level: defaultLevel, full: true }]

  const segLevels = new Array(segCount).fill(defaultLevel)
  for (const sp of spans) {
    if (!sp || !Number.isFinite(sp.from) || !Number.isFinite(sp.to)) continue
    const from = Math.max(0, Math.trunc(sp.from))
    const to = Math.min(segCount - 1, Math.trunc(sp.to))
    const lv = Number.isFinite(Number(sp.level)) ? Math.trunc(Number(sp.level)) : defaultLevel
    for (let s = from; s <= to; s++) segLevels[s] = lv
  }

  const out = []
  let start = 0
  let cur = segLevels[0]
  for (let s = 1; s < segCount; s++) {
    if (segLevels[s] !== cur) {
      out.push({ from: start, to: s - 1, level: cur, full: false })
      start = s
      cur = segLevels[s]
    }
  }
  out.push({ from: start, to: segCount - 1, level: cur, full: false })
  if (out.length === 1 && out[0].from === 0 && out[0].to === segCount - 1) out[0].full = true
  return out
}

function sliceRailSubPath(points, closed, from, to) {
  const n = nodeCount(points)
  const segCount = closed ? n : n - 1
  if (from === 0 && to === segCount - 1) return { points, closed: !!closed }
  const count = to - from + 2
  const out = new Array(count * STRIDE)
  for (let i = 0; i < count; i++) {
    const src = ((from + i) % n) * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = points[src + s]
  }
  out[3] = out[0]
  out[4] = out[1]
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]
  return { points: out, closed: false }
}

/** 收集同 preset 同 level 的共享轨交节点（供道岔端帽压平与未展开双股分岔识别） */
export function buildRailSharedEndpoints(rails) {
  const counts = new Map()
  const doubleHosts = new Map()
  const keyOf = (preset, level, x, y) => `${preset}:${level}:${Math.round(x * 1e4)},${Math.round(y * 1e4)}`
  for (const r of rails ?? []) {
    if (!r || r.visible === false || !Array.isArray(r.points)) continue
    const n = nodeCount(r.points)
    if (n < 2) continue
    const preset = r.preset || 'rail'
    for (let i = 0; i < n; i++) {
      const lv = levelAtRailNode(r, i)
      const k = keyOf(preset, lv, r.points[i * STRIDE], r.points[i * STRIDE + 1])
      counts.set(k, (counts.get(k) ?? 0) + 1)
      if (r.tracks === 2 && !doubleHosts.has(k)) {
        doubleHosts.set(k, { rail: r, nodeIndex: i })
      }
    }
  }
  return {
    isShared(preset, level, x, y) {
      return (counts.get(keyOf(preset, level, x, y)) ?? 0) > 1
    },
    doubleHostAt(preset, level, x, y, excludeId) {
      const hit = doubleHosts.get(keyOf(preset, level, x, y))
      return hit && hit.rail.id !== excludeId ? hit : null
    },
  }
}

function smoothstep(u) {
  const t = Math.max(0, Math.min(1, u))
  return t * t * (3 - 2 * t)
}

function flatToStride7(flat) {
  const out = new Array(flat.length * STRIDE)
  for (let i = 0; i < flat.length; i++) {
    const b = i * STRIDE
    const p = flat[i]
    out[b] = p.x
    out[b + 1] = p.y
    out[b + 2] = 0
    out[b + 3] = p.x
    out[b + 4] = p.y
    out[b + 5] = p.x
    out[b + 6] = p.y
  }
  return out
}

/** 加密折线（仅在起止过渡区补采样点），然后按弧长函数 `offsetFn(s, total)` 法向偏移（用于站端平滑展宽与道岔双股分岔） */
function shiftPathSmooth(points, closed, offsetFn, tolWorld) {
  const raw = flatten(points, { closed, tolerance: tolWorld })
  if (raw.length < 2) return points
  // 在短直线段上补点，保证 Smoothstep S 曲线顺滑
  const dense = [raw[0]]
  const stepMax = 0.004 // 4 m
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1]
    const b = raw[i]
    const d = Math.hypot(b.x - a.x, b.y - a.y)
    const nSub = Math.min(24, Math.max(1, Math.ceil(d / stepMax)))
    for (let k = 1; k <= nSub; k++) {
      const t = k / nSub
      dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    }
  }
  const cum = [0]
  for (let i = 1; i < dense.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y))
  }
  const total = cum[cum.length - 1]
  if (!(total > 1e-9)) return points

  const shifted = dense.map((p, i) => {
    const prev = dense[Math.max(0, i - 1)]
    const next = dense[Math.min(dense.length - 1, i + 1)]
    const dx = next.x - prev.x
    const dy = next.y - prev.y
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    const off = offsetFn(cum[i], total)
    return { x: p.x + nx * off, y: p.y + ny * off }
  })
  return flatToStride7(shifted)
}

/** 加密折线并按弧长生成偏移轨道，同时把起止端 2D 精确 Smoothstep 贴合到站体真实股道端点（0 mm 误差，兼容任意非对称/叠岛/弯道站） */
function shiftTrackWithPortTargets(points, closed, stdOffKm, startTarget, endTarget, tolWorld) {
  const raw = flatten(points, { closed, tolerance: tolWorld })
  if (raw.length < 2) return points
  const dense = [raw[0]]
  const stepMax = 0.004
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1]
    const b = raw[i]
    const d = Math.hypot(b.x - a.x, b.y - a.y)
    const nSub = Math.min(28, Math.max(1, Math.ceil(d / stepMax)))
    for (let k = 1; k <= nSub; k++) {
      const t = k / nSub
      dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    }
  }
  const cum = [0]
  for (let i = 1; i < dense.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y))
  }
  const total = cum[cum.length - 1]
  if (!(total > 1e-9)) return points

  const base = dense.map((p, i) => {
    const prev = dense[Math.max(0, i - 1)]
    const next = dense[Math.min(dense.length - 1, i + 1)]
    const dx = next.x - prev.x
    const dy = next.y - prev.y
    const len = Math.hypot(dx, dy) || 1
    const nx = -dy / len
    const ny = dx / len
    return { x: p.x + nx * stdOffKm, y: p.y + ny * stdOffKm }
  })

  const sErrX = startTarget ? startTarget.x - base[0].x : 0
  const sErrY = startTarget ? startTarget.y - base[0].y : 0
  const lastIdx = base.length - 1
  const eErrX = endTarget ? endTarget.x - base[lastIdx].x : 0
  const eErrY = endTarget ? endTarget.y - base[lastIdx].y : 0
  const taper = Math.min(PORT_TAPER_KM, total * 0.48)

  const out = base.map((p, i) => {
    let x = p.x
    let y = p.y
    if (startTarget && cum[i] < taper) {
      const w = 1 - smoothstep(cum[i] / taper)
      x += sErrX * w
      y += sErrY * w
    }
    if (endTarget && total - cum[i] < taper) {
      const w = 1 - smoothstep((total - cum[i]) / taper)
      x += eErrX * w
      y += eErrY * w
    }
    return { x, y }
  })
  return flatToStride7(out)
}

/** 为双股道 L / R 分别匹配站体端口的两条真实股道坐标（取无交叉最短配对，绝不拧麻花） */
function pairPortTrackTargets(port, railPts, atStart, baseHalfKm) {
  const tracks = port?.tracks
  if (!Array.isArray(tracks) || tracks.length < 2) return null
  const n = nodeCount(railPts)
  if (n < 2) return null
  const p0 = atStart ? { x: railPts[0], y: railPts[1] } : { x: railPts[(n - 2) * STRIDE], y: railPts[(n - 2) * STRIDE + 1] }
  const p1 = atStart ? { x: railPts[STRIDE], y: railPts[STRIDE + 1] } : { x: railPts[(n - 1) * STRIDE], y: railPts[(n - 1) * STRIDE + 1] }
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  const anchor = atStart ? p0 : p1
  const estL = { x: anchor.x - nx * baseHalfKm, y: anchor.y - ny * baseHalfKm }
  const estR = { x: anchor.x + nx * baseHalfKm, y: anchor.y + ny * baseHalfKm }
  const t0 = tracks[0]
  const t1 = tracks[tracks.length - 1]
  const costKeep = Math.hypot(estL.x - t0.x, estL.y - t0.y) + Math.hypot(estR.x - t1.x, estR.y - t1.y)
  const costSwap = Math.hypot(estL.x - t1.x, estL.y - t1.y) + Math.hypot(estR.x - t0.x, estR.y - t0.y)
  return costKeep <= costSwap ? [t0, t1] : [t1, t0]
}

/** 宏观模式把微服务侧边吸附端点（`trackAttach`）收束回目标主线中线，避免视觉错位 */
function collapseTrackAttachForMacro(points, rail, railById) {
  const ta = rail?.trackAttach
  if (!ta || (!ta.start && !ta.end) || !railById) return points
  const n = nodeCount(points)
  if (n < 2) return points
  const out = points.slice()
  const pullEnd = (endSpec, idx) => {
    if (!endSpec) return
    const host = railById.get(endSpec.railId)
    if (!host || host.tracks !== 2) return
    const px = out[idx * STRIDE]
    const py = out[idx * STRIDE + 1]
    // 找目标轨中线上最近点
    const flat = flatten(host.points, { closed: !!host.closed, tolerance: 1e-4 })
    let best = null
    let bestD = Infinity
    for (let i = 0; i < flat.length - 1; i++) {
      const a = flat[i]
      const b = flat[i + 1]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const l2 = dx * dx + dy * dy
      const t = l2 > 1e-12 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l2)) : 0
      const qx = a.x + dx * t
      const qy = a.y + dy * t
      const d = Math.hypot(px - qx, py - qy)
      if (d < bestD) {
        bestD = d
        best = { x: qx, y: qy }
      }
    }
    if (best && bestD <= 0.025) {
      const shiftX = best.x - px
      const shiftY = best.y - py
      out[idx * STRIDE] = best.x
      out[idx * STRIDE + 1] = best.y
      out[idx * STRIDE + 3] += shiftX
      out[idx * STRIDE + 4] += shiftY
      out[idx * STRIDE + 5] += shiftX
      out[idx * STRIDE + 6] += shiftY
    }
  }
  pullEnd(ta.start, 0)
  pullEnd(ta.end, n - 1)
  return out
}

/**
 * 为单条轨道产出待排绘制原语（纯函数，由 `l2-scene/build.js` 落 `DrawItem`）。
 */
export function buildRailPrimitives(rail, view, options = {}) {
  if (!rail || rail.visible === false) return []
  const n = nodeCount(rail.points)
  if (n < 2 || !(view?.scale > 0)) return []

  const lineMeta = rail.lineId && options.lineById?.has(rail.lineId) ? resolveLineMeta(rail.lineId, options.lineById) : null
  const preset = lineMeta?.preset ?? (['rail', 'metro', 'air'].includes(rail.preset) ? rail.preset : 'rail')
  const spec = railPreset(preset)
  const micro = options.micro === true
  const z = Number.isFinite(Number(rail.z)) ? Number(rail.z) : 0
  const runs = railRuns(rail)
  const out = []

  // ① 航线 / 轮渡：全缩放统一轻量自定义虚线，无描边、无箭头
  if (preset === 'air') {
    const color = lineMeta?.color ?? (rail.style?.fill && rail.style.fill !== 'none' ? rail.style.fill : spec.fill)
    const refW = lineMeta?.width ?? (Number.isFinite(rail.style?.width) ? rail.style.width : spec.width)
    const width = Math.max(1.2, Math.min(18, scaledWidth(refW, view)))
    const lineObj = rail.lineId ? options.lineById?.get(rail.lineId) : null
    const dash = Array.isArray(lineObj?.dash) && lineObj.dash.length
      ? lineObj.dash
      : Array.isArray(rail.style?.dash) && rail.style.dash.length
        ? rail.style.dash
        : (spec.dash ?? [12, 8])
    out.push({
      suffix: '0',
      kind: 'surface',
      preset: 'air',
      level: Number.isFinite(Number(rail.level)) ? Math.trunc(Number(rail.level)) : 0,
      z,
      groupRole: 'surface',
      geometry: { type: 'bezier', points: rail.points, closed: !!rail.closed },
      style: { fill: color, stroke: 'none', width, dash, lineCap: 'butt', lineJoin: 'round', opacity: 0.92 },
    })
    return out
  }

  const pxPerM = 0.001 * view.scale
  const tracks = rail.tracks === 1 ? 1 : 2
  const spacingM = Number.isFinite(Number(rail.spacing)) && Number(rail.spacing) > 0 ? Number(rail.spacing) : (spec.spacing ?? DEFAULT_RAIL_SPACING_M)
  const baseHalfKm = (spacingM / 2) * 0.001
  const shiftTol = Math.max(1e-5, 0.4 / view.scale)

  // 宏观下：同线越行联络单轨（一端接本站越行槽、另一端并回同线正线）自动收束不露出旁叉；
  // 其余单轨端口在宏观下统一收束回站体宏观中线 `linePort`
  const portLookup = options.portLookup
  if (!micro && tracks === 1 && portLookup) {
    const spSlot = rail.portAttach?.start && Number.isInteger(rail.portAttach.start.slotIndex) ? portLookup(rail.portAttach.start) : null
    const epSlot = rail.portAttach?.end && Number.isInteger(rail.portAttach.end.slotIndex) ? portLookup(rail.portAttach.end) : null
    const startIsPassing = spSlot?.passing === true
    const endIsPassing = epSlot?.passing === true
    const otherEndSameLineTrack = (ta) => {
      if (!ta?.railId || !options.railById) return false
      const target = options.railById.get(ta.railId)
      return !!(target && (!rail.lineId || target.lineId === rail.lineId))
    }
    const otherEndSameLineShared = (isEnd) => {
      if (!options.shared) return false
      const n0 = nodeCount(rail.points)
      const k = isEnd ? (n0 - 1) * STRIDE : 0
      const lv = Number.isFinite(Number(rail.level)) ? Math.trunc(Number(rail.level)) : 0
      return !!options.shared.doubleHostAt(preset, lv, rail.points[k], rail.points[k + 1], rail.id)
    }
    if (
      (startIsPassing && (otherEndSameLineTrack(rail.trackAttach?.end) || otherEndSameLineShared(true))) ||
      (endIsPassing && (otherEndSameLineTrack(rail.trackAttach?.start) || otherEndSameLineShared(false))) ||
      (startIsPassing && endIsPassing)
    ) {
      return out
    }
  }

  // 宏观下把微观侧边附着端点及单股槽位端点统一收束回主线/站体宏观中线
  let basePoints = !micro ? collapseTrackAttachForMacro(rail.points, rail, options.railById) : rail.points
  if (!micro && portLookup && (rail.portAttach?.start || rail.portAttach?.end)) {
    const snapMacroPort = (pts, ref, isStart) => {
      if (!ref || !Number.isInteger(ref.slotIndex)) return pts
      const macroPort = portLookup({ unitId: ref.unitId, lineId: ref.lineId, end: ref.end })
      if (!macroPort) return pts
      const n0 = nodeCount(pts)
      if (n0 < 2) return pts
      const outPts = pts.slice()
      const k = isStart ? 0 : (n0 - 1) * STRIDE
      const dx = macroPort.x - outPts[k]
      const dy = macroPort.y - outPts[k + 1]
      outPts[k] = macroPort.x
      outPts[k + 1] = macroPort.y
      outPts[k + 3] += dx
      outPts[k + 4] += dy
      outPts[k + 5] += dx
      outPts[k + 6] += dy
      return outPts
    }
    basePoints = snapMacroPort(basePoints, rail.portAttach.start, true)
    basePoints = snapMacroPort(basePoints, rail.portAttach.end, false)
  }

  // 查找站端接口（微观双线精确 2D 锚定到站内每根真实股道，兼容任意非对称偏移与叠岛 S 弯）
  const startPort = micro && portLookup && rail.portAttach?.start ? portLookup(rail.portAttach.start) : null
  const endPort = micro && portLookup && rail.portAttach?.end ? portLookup(rail.portAttach.end) : null
  const startTargets = startPort ? pairPortTrackTargets(startPort, basePoints, true, baseHalfKm) : null
  const endTargets = endPort ? pairPortTrackTargets(endPort, basePoints, false, baseHalfKm) : null

  for (let rIdx = 0; rIdx < runs.length; rIdx++) {
    const run = runs[rIdx]
    const sub = sliceRailSubPath(basePoints, !!rail.closed, run.from, run.to)
    const runTag = runs.length > 1 ? `:r${rIdx}` : ''
    const m = nodeCount(sub.points)
    const isFirstRun = rIdx === 0
    const isLastRun = rIdx === runs.length - 1

    const startHost = micro && isFirstRun && !rail.trackAttach?.start && options.shared
      ? options.shared.doubleHostAt(preset, run.level, sub.points[0], sub.points[1], rail.id)
      : null
    const endHost = micro && isLastRun && !rail.trackAttach?.end && options.shared
      ? options.shared.doubleHostAt(preset, run.level, sub.points[(m - 1) * STRIDE], sub.points[(m - 1) * STRIDE + 1], rail.id)
      : null
    const hasSharedEnd = !sub.closed && (!!startHost || !!endHost || (options.shared && (
      options.shared.isShared(preset, run.level, sub.points[0], sub.points[1]) ||
      options.shared.isShared(preset, run.level, sub.points[(m - 1) * STRIDE], sub.points[(m - 1) * STRIDE + 1])
    )))
    const lineCap = sub.closed ? 'round' : (runs.length > 1 || hasSharedEnd || startPort || endPort || rail.trackAttach?.start || rail.trackAttach?.end) ? 'butt' : 'round'

    // 决定本段产出哪几条股道几何
    const trackGeoms = []
    if (micro && tracks === 2) {
      const needsTaper = (isFirstRun && startTargets) || (isLastRun && endTargets)
      for (const [tIdx, tag, stdOff] of [
        [0, 'L', -baseHalfKm],
        [1, 'R', +baseHalfKm],
      ]) {
        if (needsTaper) {
          const sTarget = isFirstRun && startTargets ? startTargets[tIdx] : null
          const eTarget = isLastRun && endTargets ? endTargets[tIdx] : null
          const pts = shiftTrackWithPortTargets(sub.points, sub.closed, stdOff, sTarget, eTarget, shiftTol)
          trackGeoms.push({ tag, geom: { type: 'polyline', points: pts, closed: sub.closed } })
        } else {
          const shifted = shiftPath(sub.points, stdOff, { closed: sub.closed, tolerance: shiftTol })
          trackGeoms.push({ tag, geom: { type: 'bezier', points: shifted, closed: sub.closed } })
        }
      }
    } else if (micro && tracks === 1 && (startHost || endHost)) {
      // D55.5 未展开接双线中线 → 微观默认双股均平滑分岔引出（绝不悬空断头在两轨之间）
      const hostHalfStart = startHost ? ((startHost.rail.spacing || DEFAULT_RAIL_SPACING_M) / 2) * 0.001 : 0
      const hostHalfEnd = endHost ? ((endHost.rail.spacing || DEFAULT_RAIL_SPACING_M) / 2) * 0.001 : 0
      for (const [tag, sgn] of [
        ['FL', -1],
        ['FR', +1],
      ]) {
        const pts = shiftPathSmooth(
          sub.points,
          sub.closed,
          (s, total) => {
            const lead = Math.min(0.025, total * 0.45)
            let off = 0
            if (startHost && s < lead) off += sgn * hostHalfStart * (1 - smoothstep(s / lead))
            if (endHost && total - s < lead) off += sgn * hostHalfEnd * (1 - smoothstep((total - s) / lead))
            return off
          },
          shiftTol,
        )
        trackGeoms.push({ tag, geom: { type: 'polyline', points: pts, closed: sub.closed } })
      }
    } else {
      trackGeoms.push({ tag: '0', geom: { type: 'bezier', points: sub.points, closed: sub.closed } })
    }

    for (const { tag: trackTag, geom } of trackGeoms) {
      if (preset === 'metro') {
        const fill = lineMeta?.color ?? (rail.style?.fill && rail.style.fill !== 'none' ? rail.style.fill : spec.fill)
        const refW = lineMeta?.width ?? (Number.isFinite(rail.style?.width) ? rail.style.width : spec.width)
        const w = micro ? Math.max(1.2, (spec.trackWidthM || 1.4) * pxPerM) : Math.max(1.6, scaledWidth(refW, view))
        if (run.level >= 0) {
          const casingColor = rail.style?.stroke && rail.style.stroke !== 'none' ? rail.style.stroke : '#FFFFFF'
          const border = micro ? Math.max(0.8, Math.min(2.5, w * 0.35)) : Math.max(1.2, Math.min(3.0, w * 0.32))
          out.push({
            suffix: `metro:${trackTag}${runTag}:c`,
            kind: 'casing',
            preset: 'metro',
            level: run.level,
            z,
            groupRole: 'casing',
            geometry: geom,
            style: { stroke: casingColor, fill: 'none', width: w + 2 * border, dash: null, lineCap, lineJoin: 'round', opacity: 1 },
          })
        }
        out.push({
          suffix: `metro:${trackTag}${runTag}:s`,
          kind: 'surface',
          preset: 'metro',
          level: run.level,
          z,
          groupRole: 'surface',
          geometry: geom,
          style: { fill, stroke: 'none', width: w, dash: null, lineCap, lineJoin: 'round', opacity: 1 },
        })
      } else {
        const primary = lineMeta?.color ?? (rail.style?.stroke && rail.style.stroke !== 'none' ? rail.style.stroke : '#111111')
        const light = rail.style?.fill && rail.style.fill !== 'none' ? rail.style.fill : '#FFFFFF'
        const refW = lineMeta?.width ?? (Number.isFinite(rail.style?.width) ? rail.style.width : spec.width)
        const outerW = micro ? Math.max(2.2, (spec.trackWidthM || 1.8) * pxPerM) : Math.max(3.0, scaledWidth(refW, view))
        const border = Math.max(0.55, Math.min(1.6, outerW * 0.22))
        const innerW = Math.max(1.0, outerW - 2 * border)
        const dashLen = micro ? Math.max(6, Math.min(18, outerW * 2.4)) : Math.max(10, Math.min(24, outerW * 2.6))

        // D55.5 同层三阶段：casing (2) → railCore (2.5) → surface (3)，道岔口外框融通无锯齿
        out.push(
          {
            suffix: `rail:${trackTag}${runTag}:c`,
            kind: 'casing',
            preset: 'rail',
            level: run.level,
            z,
            groupRole: 'casing',
            geometry: geom,
            style: { stroke: primary, fill: 'none', width: outerW, dash: null, lineCap, lineJoin: 'round', opacity: 1 },
          },
          {
            suffix: `rail:${trackTag}${runTag}:w`,
            kind: 'surface',
            preset: 'rail',
            level: run.level,
            z,
            groupRole: 'railCore',
            geometry: geom,
            style: { fill: light, stroke: 'none', width: innerW, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          },
          {
            suffix: `rail:${trackTag}${runTag}:d`,
            kind: 'surface',
            preset: 'rail',
            level: run.level,
            z,
            groupRole: 'surface',
            geometry: geom,
            style: { fill: primary, stroke: 'none', width: innerW, dash: [dashLen, dashLen], lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          },
        )
      }
    }
  }
  return out
}
