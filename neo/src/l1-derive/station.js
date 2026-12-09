/**
 * l1-derive · 轨交车站聚合与硬切伪道路通道派生（D55）
 *
 * ── 口径 ──────────────────────────────────────────────────────
 * - **微观（zoom >= 150%）**：
 *   1. 每个 `StationUnit` 产出 100% 实色无描边站台（异色同台中轴硬切）+ 站内轨道；
 *   2. 每条 `StationPassage`（出入口 / 换乘通道）保留独立 stride-7 中线，展宽为 100% 实色方头矩形带：
 *      - 同线出入口/通道：整条纯实色，与同色站台自然呈视觉布尔并集（零透底、零接缝）；
 *      - 跨线换乘通道（`toLineId !== lineId`）：在 `splitRatio` 弧长处一刀硬切为前后两段实色（复刻图 3 南村万博）。
 * - **宏观（zoom < 150%）**：
 *   - 无论站内积木多复杂，所有站内线路收束为单条清晰线路，整站输出 1 个圆点 / 同点换乘大环 / 通道哑铃胶囊 + 1 个唯一站名。
 */

import { arcToBezier } from '../l0-geom/arc.js'
import { flatten } from '../l0-geom/bezier.js'
import { BASE_SCALE } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { scaledWidth } from '../l1-style/width.js'
import { STATION_AREA_ALPHA, buildUnitMicroPrimitives, buildUnitTrackPath, layoutUnitSlots, resolveLineMeta, unitPointAt } from './station-unit.js'

const STRIDE = 7
const PRESET_ORDER = { metro: 0, rail: 1, air: 2 }

/** 站名最小显示缩放（2%，比道路路名的 5% 更晚消失，极小总览才隐藏） */
export const STATION_LABEL_MIN_ZOOM = 0.02

/** 计算站体在宏观下的视觉中心（单线非对称站/越行站圆点严格居中在非越行正线上，绝不偏离红线） */
function unitMacroAnchor(unit, lineById) {
  const { items } = layoutUnitSlots(unit, lineById)
  const nonPassing = items.filter((it) => it.slot.type === 'track' && !it.slot.passing)
  const pool = nonPassing.length ? nonPassing : items.filter((it) => it.slot.type === 'track')
  if (!pool.length) return { x: unit.x, y: unit.y }
  const avgDM = pool.reduce((s, t) => s + t.centerM, 0) / pool.length
  const pt = unitPointAt(unit, 0, avgDM)
  return { x: pt.x, y: pt.y }
}
/** 多站体同站宏观合并为单换乘环的屏幕间距阈值（CSS px） */
const MACRO_MERGE_PX = 18

function circleBezierPoints(cx, cy, rKm) {
  const nodes = arcToBezier({ x: cx, y: cy }, rKm, 0, Math.PI * 2)
  const m = nodeCount(nodes)
  if (m < 4) return []
  const ring = nodes.slice(0, (m - 1) * STRIDE)
  ring[3] = nodes[(m - 1) * STRIDE + 3]
  ring[4] = nodes[(m - 1) * STRIDE + 4]
  ring[5] = nodes[5]
  ring[6] = nodes[6]
  return ring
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

/** 按弧长比例 `ratio`（0..1）将折线精确一刀切成前后两段（用于跨线硬切换乘通道） */
export function splitPolylineAtRatio(flat, ratio = 0.5) {
  if (!Array.isArray(flat) || flat.length < 2) return [flat || [], []]
  const segLens = []
  let total = 0
  for (let i = 1; i < flat.length; i++) {
    const len = Math.hypot(flat[i].x - flat[i - 1].x, flat[i].y - flat[i - 1].y)
    segLens.push(len)
    total += len
  }
  if (!(total > 1e-9)) return [flat, []]
  const target = total * Math.max(0.02, Math.min(0.98, ratio))
  let acc = 0
  for (let i = 0; i < segLens.length; i++) {
    const next = acc + segLens[i]
    if (next >= target) {
      const t = segLens[i] > 1e-9 ? (target - acc) / segLens[i] : 0
      const mid = {
        x: flat[i].x + (flat[i + 1].x - flat[i].x) * t,
        y: flat[i].y + (flat[i + 1].y - flat[i].y) * t,
      }
      const first = [...flat.slice(0, i + 1), mid]
      const second = [mid, ...flat.slice(i + 1)]
      return [first, second]
    }
    acc = next
  }
  return [flat, []]
}

/** 若端点吸附在站体边框上，向站体内部微延一段（同色实色封缝，彻底消除斜出/弯道三角缝隙） */
function sealFlatEnds(flat, widthKm, hasStartSeal, hasEndSeal) {
  if (!Array.isArray(flat) || flat.length < 2) return flat
  const out = flat.map((p) => ({ x: p.x, y: p.y }))
  const seal = Math.min(0.005, widthKm * 0.55)
  if (hasStartSeal) {
    const dx = out[1].x - out[0].x
    const dy = out[1].y - out[0].y
    const len = Math.hypot(dx, dy)
    if (len > 1e-9) {
      out[0] = { x: out[0].x - (dx / len) * seal, y: out[0].y - (dy / len) * seal }
    }
  }
  if (hasEndSeal) {
    const m = out.length
    const dx = out[m - 1].x - out[m - 2].x
    const dy = out[m - 1].y - out[m - 2].y
    const len = Math.hypot(dx, dy)
    if (len > 1e-9) {
      out[m - 1] = { x: out[m - 1].x + (dx / len) * seal, y: out[m - 1].y + (dy / len) * seal }
    }
  }
  return out
}

/** 构造一条伪道路通道（出入口 / 硬切换乘）的微观绘制原语（内嵌封缝 + 90° 拐角硬切零缺角 + 仅自由末端口名） */
function buildPassageMicroPrimitives(passage, pIdx, lineById, view, defaultLevel = -1, showLabels = true) {
  if (!passage || nodeCount(passage.points) < 2) return []
  const pxPerM = 0.001 * view.scale
  const widthM = Number(passage.widthM) || 6
  const widthKm = widthM * 0.001
  const widthPx = Math.max(2, widthM * pxPerM)
  const metaA = resolveLineMeta(passage.lineId, lineById)
  const hasStart = !!passage.attach?.start
  const hasEnd = !!passage.attach?.end
  const hasHardSplit = passage.kind === 'transfer' && passage.toLineId && passage.toLineId !== passage.lineId
  const tolWorld = Math.max(1e-5, 0.4 / view.scale)
  const rawFlat = flatten(passage.points, { closed: false, tolerance: tolWorld })
  const flat = sealFlatEnds(rawFlat, widthKm, hasStart, hasEnd)

  const out = []
  if (!hasHardSplit) {
    out.push({
      suffix: `psg:${passage.id || pIdx}`,
      kind: 'surface',
      preset: metaA.preset,
      level: defaultLevel,
      groupRole: 'stationArea',
      layerGroup: 'stationArea',
      layerAlpha: STATION_AREA_ALPHA,
      geometry: { type: 'polyline', points: flatToStride7(flat), closed: false },
      style: {
        fill: metaA.color,
        stroke: 'none',
        width: widthPx,
        dash: null,
        lineCap: 'butt',
        lineJoin: 'miter',
        opacity: 1,
      },
    })
  } else {
    const metaB = resolveLineMeta(passage.toLineId, lineById)
    const [firstRaw, secondRaw] = splitPolylineAtRatio(flat, passage.splitRatio ?? 0.5)
    const first = firstRaw.map((p) => ({ x: p.x, y: p.y }))
    const second = secondRaw.map((p) => ({ x: p.x, y: p.y }))

    // 修复图 4：若硬切点恰好落在折角（夹角 > 5°）上，把前段末端沿切线多推半宽封死 90° 外角，消除缺口！
    if (first.length >= 2 && second.length >= 2) {
      const f0 = first[first.length - 2]
      const f1 = first[first.length - 1]
      const s0 = second[0]
      const s1 = second[1]
      const fdx = f1.x - f0.x
      const fdy = f1.y - f0.y
      const sdx = s1.x - s0.x
      const sdy = s1.y - s0.y
      const fl = Math.hypot(fdx, fdy)
      const sl = Math.hypot(sdx, sdy)
      if (fl > 1e-9 && sl > 1e-9) {
        const cosAng = (fdx * sdx + fdy * sdy) / (fl * sl)
        if (cosAng < 0.996) {
          const halfW = widthKm / 2
          first[first.length - 1] = { x: f1.x + (fdx / fl) * halfW, y: f1.y + (fdy / fl) * halfW }
          second[0] = { x: s0.x - (sdx / sl) * halfW, y: s0.y - (sdy / sl) * halfW }
        }
      }
    }

    if (first.length >= 2) {
      out.push({
        suffix: `psg:${passage.id || pIdx}:a`,
        kind: 'surface',
        preset: metaA.preset,
        level: defaultLevel,
        groupRole: 'stationArea',
        layerGroup: 'stationArea',
        layerAlpha: STATION_AREA_ALPHA,
        geometry: { type: 'polyline', points: flatToStride7(first), closed: false },
        style: {
          fill: metaA.color,
          stroke: 'none',
          width: widthPx,
          dash: null,
          lineCap: 'butt',
          lineJoin: 'miter',
          opacity: 1,
        },
      })
    }
    if (second.length >= 2) {
      out.push({
        suffix: `psg:${passage.id || pIdx}:b`,
        kind: 'surface',
        preset: metaB.preset,
        level: defaultLevel,
        groupRole: 'stationArea',
        layerGroup: 'stationArea',
        layerAlpha: STATION_AREA_ALPHA,
        geometry: { type: 'polyline', points: flatToStride7(second), closed: false },
        style: {
          fill: metaB.color,
          stroke: 'none',
          width: widthPx,
          dash: null,
          lineCap: 'butt',
          lineJoin: 'miter',
          opacity: 1,
        },
      })
    }
  }

  // 出入口命名规则：仅在单端自由末端显示名字（如 A 代表 A 口）；两端均已连接站点时永不显示
  const exitLabel = typeof passage.name === 'string' ? passage.name.trim() : ''
  const bothAttached = hasStart && hasEnd
  const singleAttached = hasStart !== hasEnd
  const allowLegacyExit = !hasStart && !hasEnd && passage.kind === 'exit'
  if (showLabels && exitLabel && !bothAttached && (singleAttached || allowLegacyExit) && rawFlat.length >= 2) {
    const tipAtStart = !hasStart && hasEnd
    const tip = tipAtStart ? rawFlat[0] : rawFlat[rawFlat.length - 1]
    const prev = tipAtStart ? rawFlat[1] : rawFlat[rawFlat.length - 2]
    const dx = tip.x - prev.x
    const dy = tip.y - prev.y
    const len = Math.hypot(dx, dy) || 1
    const pushKm = Math.max(widthKm * 0.45, 9 / view.scale)
    out.push({
      suffix: `psg:${passage.id || pIdx}:label`,
      kind: 'text',
      preset: metaA.preset,
      level: defaultLevel,
      groupRole: 'label',
      geometry: { type: 'point', points: [tip.x + (dx / len) * pushKm, tip.y + (dy / len) * pushKm], closed: false },
      style: {
        fill: '#111827',
        stroke: '#FFFFFF',
        width: 3,
        fontSize: 12,
        textAlign: 'center',
        opacity: 1,
      },
      text: exitLabel,
    })
  }
  return out
}

/** 宏观下把站体积木内的各条逻辑线路收束为单条清晰贯穿线（仅按非越行正线算中轴，确保与双线端口 100% 同轴） */
function buildUnitMacroLines(unit, lineById, view) {
  if (unit?.kind === 'depot') return []
  const { items } = layoutUnitSlots(unit, lineById)
  const byLine = new Map()
  for (const it of items) {
    if (it.slot.type !== 'track') continue
    const lid = it.slot.lineId
    if (!byLine.has(lid)) byLine.set(lid, [])
    byLine.get(lid).push(it)
  }
  const out = []
  for (const [lid, allTracks] of byLine.entries()) {
    const nonPassing = allTracks.filter((t) => !t.slot.passing)
    const tracks = nonPassing.length ? nonPassing : allTracks
    const avgDM = tracks.reduce((s, t) => s + t.centerM, 0) / tracks.length
    const lineLenM = Math.max(...tracks.map((t) => t.lengthM))
    const meta = tracks[0].meta
    const level = Math.max(...tracks.map((t) => (t.slot.stacked ? Math.max(...t.slot.levels) : t.slot.level)))
    const pts = buildUnitTrackPath(unit, avgDM, 0.35, lineLenM)
    const geom = { type: 'polyline', points: pts, closed: false }
    if (meta.preset === 'rail') {
      const outerW = Math.max(3.0, scaledWidth(meta.width, view))
      const border = Math.max(0.55, Math.min(1.6, outerW * 0.22))
      const innerW = Math.max(1.0, outerW - 2 * border)
      const dashLen = Math.max(10, Math.min(24, outerW * 2.6))
      out.push(
        {
          suffix: `u:${unit.id}:ml:${lid}:c`,
          kind: 'casing',
          preset: 'rail',
          lineId: lid,
          level,
          groupRole: 'casing',
          geometry: geom,
          style: { stroke: meta.color, fill: 'none', width: outerW, dash: null, lineCap: 'round', lineJoin: 'round', opacity: 1 },
        },
        {
          suffix: `u:${unit.id}:ml:${lid}:w`,
          kind: 'surface',
          preset: 'rail',
          lineId: lid,
          level,
          groupRole: 'railCore',
          geometry: geom,
          style: { fill: '#FFFFFF', stroke: 'none', width: innerW, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
        },
        {
          suffix: `u:${unit.id}:ml:${lid}:d`,
          kind: 'surface',
          preset: 'rail',
          lineId: lid,
          level,
          groupRole: 'surface',
          geometry: geom,
          style: { fill: meta.color, stroke: 'none', width: innerW, dash: [dashLen, dashLen], lineCap: 'butt', lineJoin: 'round', opacity: 1 },
        },
      )
    } else {
      const w = Math.max(1.6, scaledWidth(meta.width, view))
      if (level >= 0) {
        const border = Math.max(1.2, Math.min(3.0, w * 0.32))
        out.push({
          suffix: `u:${unit.id}:ml:${lid}:c`,
          kind: 'casing',
          preset: 'metro',
          lineId: lid,
          level,
          groupRole: 'casing',
          geometry: geom,
          style: { stroke: '#FFFFFF', fill: 'none', width: w + 2 * border, dash: null, lineCap: 'round', lineJoin: 'round', opacity: 1 },
        })
      }
      out.push({
        suffix: `u:${unit.id}:ml:${lid}:s`,
        kind: 'surface',
        preset: 'metro',
        lineId: lid,
        level,
        groupRole: 'surface',
        geometry: geom,
        style: { fill: meta.color, stroke: 'none', width: w, dash: null, lineCap: 'round', lineJoin: 'round', opacity: 1 },
      })
    }
  }
  return out
}

/**
 * 为单个车站产出多尺度绘制原语（D55：积木站体 + 硬切伪道路通道 + 宏观圆点/换乘环 + 唯一站名）。
 * @param {object} station
 * @param {Map<string, object>} lineById
 * @param {{scale:number}} view
 * @param {{micro?:boolean, labels?:boolean}} [options]
 */
export function buildStationPrimitives(station, lineById, view, options = {}) {
  if (!station || station.visible === false || !(view?.scale > 0)) return []
  const units = Array.isArray(station.units) ? station.units : []
  const passages = Array.isArray(station.passages) ? station.passages : []
  if (!units.length && !passages.length) return []

  const micro = options.micro === true
  const out = []

  // 统计全站归属线路、最高物理层、最低物理层与质心
  const lineIds = new Set()
  let cx = 0
  let cy = 0
  let topPreset = 'metro'
  let topLevel = -999
  let minLevel = 999

  const unitAnchors = units.map((u) => unitMacroAnchor(u, lineById))
  for (let ui = 0; ui < units.length; ui++) {
    const u = units[ui]
    cx += unitAnchors[ui].x
    cy += unitAnchors[ui].y
    for (const s of u.slots ?? []) {
      if (s.type !== 'track') continue
      lineIds.add(s.lineId)
      const meta = resolveLineMeta(s.lineId, lineById)
      const lv = s.stacked ? s.levels[0] : s.level
      if ((PRESET_ORDER[meta.preset] ?? 0) > (PRESET_ORDER[topPreset] ?? 0)) {
        topPreset = meta.preset
        topLevel = lv
      } else if (meta.preset === topPreset && lv > topLevel) {
        topLevel = lv
      }
      if (lv < minLevel) minLevel = lv
    }
  }
  if (units.length) {
    cx /= units.length
    cy /= units.length
  }
  if (topLevel === -999) topLevel = -1
  if (minLevel === 999) minLevel = -1

  const zoom = view.scale / BASE_SCALE
  const showLabel = options.labels !== false && !!station.name && units.length > 0 && zoom >= STATION_LABEL_MIN_ZOOM

  const emitLabel = (suffix, x, y, preset, level) => {
    const offsetKm = (micro ? 16 : 12) / view.scale
    out.push({
      suffix,
      kind: 'text',
      preset,
      level,
      groupRole: 'label',
      geometry: { type: 'point', points: [x + offsetKm, y - offsetKm], closed: false },
      style: {
        fill: '#111827',
        stroke: '#FFFFFF',
        width: 3,
        fontSize: micro ? 13 : 12,
        textAlign: 'left',
        opacity: 1,
      },
      text: station.name,
    })
  }

  if (micro) {
    // 微观：所有伪道路通道 + 积木站体（同层群组半透明合成：零叠暗接缝且清晰透出下方道路）
    const allowLabels = options.labels !== false && zoom >= STATION_LABEL_MIN_ZOOM
    const unitLevelById = new Map()
    for (const u of units) {
      const tr = (u.slots ?? []).find((s) => s.type === 'track')
      unitLevelById.set(u.id, tr ? (tr.stacked ? tr.levels[0] : tr.level) : minLevel)
    }
    for (let i = 0; i < passages.length; i++) {
      const attId = passages[i]?.attach?.start?.unitId ?? passages[i]?.attach?.end?.unitId
      const pLevel = attId && unitLevelById.has(attId) ? unitLevelById.get(attId) : topLevel
      out.push(...buildPassageMicroPrimitives(passages[i], i, lineById, view, pLevel, allowLabels))
    }
    for (const u of units) {
      out.push(...buildUnitMicroPrimitives(u, lineById, view, station.id))
    }
    if (showLabel) {
      for (let i = 0; i < units.length; i++) {
        emitLabel(units.length > 1 ? `label:${i}` : 'label', units[i].x, units[i].y, topPreset, topLevel)
      }
    }
  } else if (units.length > 0 && units.every((u) => u.kind === 'depot')) {
    // 停车场在宏观下仍以梯形场区呈现（不画客运站圆点），保留可选名称
    for (const u of units) {
      out.push(...buildUnitMicroPrimitives(u, lineById, view, station.id))
    }
    if (showLabel) emitLabel('label', cx, cy, topPreset, topLevel)
  } else {
    // 宏观：站内轨收束为中线；取消胶囊，按缩放间距自动呈现「分站独立圆点+重复站名」或「缩小时合并为 1 个换乘大环+1 站名」
    for (const u of units) {
      out.push(...buildUnitMacroLines(u, lineById, view))
    }
    const isTransfer = lineIds.size >= 2 || units.length >= 2
    const rOuterPx = isTransfer ? 7.0 : 5.2
    const rInnerPx = isTransfer ? 4.2 : 2.7
    let maxDistPx = 0
    for (const a of unitAnchors) {
      maxDistPx = Math.max(maxDistPx, Math.hypot(a.x - cx, a.y - cy) * view.scale)
    }

    if (!isTransfer && units.length === 1) {
      const onlyLine = resolveLineMeta([...lineIds][0] ?? 'line_1', lineById)
      out.push(
        {
          suffix: 'dot:out',
          kind: 'area',
          preset: topPreset,
          level: topLevel,
          groupRole: 'stationMarker',
          geometry: { type: 'bezier', points: circleBezierPoints(cx, cy, rOuterPx / view.scale), closed: true },
          style: { fill: onlyLine.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
        {
          suffix: 'dot:in',
          kind: 'area',
          preset: topPreset,
          level: topLevel,
          groupRole: 'stationMarker',
          geometry: { type: 'bezier', points: circleBezierPoints(cx, cy, rInnerPx / view.scale), closed: true },
          style: { fill: '#FFFFFF', stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
      )
      if (showLabel) emitLabel('label', cx, cy, topPreset, topLevel)
    } else if (units.length <= 1 || maxDistPx <= MACRO_MERGE_PX) {
      // 同体多线换乘，或缩到足够小后自动合并为 1 个换乘大环 + 1 个共享站名
      out.push(
        {
          suffix: 'hub:out',
          kind: 'area',
          preset: topPreset,
          level: topLevel,
          groupRole: 'stationMarker',
          geometry: { type: 'bezier', points: circleBezierPoints(cx, cy, rOuterPx / view.scale), closed: true },
          style: { fill: '#1E293B', stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
        {
          suffix: 'hub:in',
          kind: 'area',
          preset: topPreset,
          level: topLevel,
          groupRole: 'stationMarker',
          geometry: { type: 'bezier', points: circleBezierPoints(cx, cy, rInnerPx / view.scale), closed: true },
          style: { fill: '#FFFFFF', stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
      )
      if (showLabel) emitLabel('label', cx, cy, topPreset, topLevel)
    } else {
      // 中缩放多站体换乘：各站体独立换乘圆环 + 各自显示站名（无胶囊）
      for (let i = 0; i < units.length; i++) {
        const u = units[i]
        const ua = unitAnchors[i]
        const firstTrack = (u.slots ?? []).find((s) => s.type === 'track')
        const meta = resolveLineMeta(firstTrack?.lineId ?? 'line_1', lineById)
        out.push(
          {
            suffix: `sub:${i}:out`,
            kind: 'area',
            preset: meta.preset,
            level: topLevel,
            groupRole: 'stationMarker',
            geometry: { type: 'bezier', points: circleBezierPoints(ua.x, ua.y, 6.2 / view.scale), closed: true },
            style: { fill: meta.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
          },
          {
            suffix: `sub:${i}:in`,
            kind: 'area',
            preset: meta.preset,
            level: topLevel,
            groupRole: 'stationMarker',
            geometry: { type: 'bezier', points: circleBezierPoints(ua.x, ua.y, 3.6 / view.scale), closed: true },
            style: { fill: '#FFFFFF', stroke: 'none', width: 0, dash: null, opacity: 1 },
          },
        )
        if (showLabel) emitLabel(`label:${i}`, ua.x, ua.y, meta.preset, topLevel)
      }
    }
  }

  return out
}
