/**
 * l1-derive · 积木式站体几何、叠岛紧贴平行双轨、边框吸附与精确端口派生（D55）
 *
 * 纯函数、零 DOM：
 * - 解析 `StationUnit.slots[]` 一维断面偏移（支持直线与同心圆弧 `curveRadiusM`）；
 * - `stacked: true` 叠岛槽位保留**两条紧贴平行的独立轨线**（约 2.0 m 中心距，绝不交汇合并成一根，对齐图 3）；
 * - 生成 100% 实色无描边站台多边形（两侧异色自动中轴硬切）；
 * - 暴露精确 2D 轨道端口 `computeUnitPorts()` 与站体外边框投影 `projectPointToUnitBorder()`。
 */

import { DEFAULT_RAIL_SPACING_M, derivePlatformColor, inspectStationSlots, railPreset, stationConsist } from '../l0-model/catalog.js'

/** 叠岛槽位内两条紧贴平行股道的中心距（真实世界米，与常规轨宽 1.4 m 保持约 1.0 m 清晰细缝，绝不重叠交汇） */
export const STACKED_PAIR_GAP_M = 2.4

/** 站台与通道群组半透明固定不透明度（不可用户更改；同层先实色并集再统一半透明合成，透出下方道路且零叠暗接缝） */
export const STATION_AREA_ALPHA = 0.45

export function resolveLineMeta(lineId, lineById) {
  const line = lineById?.get(lineId)
  const preset = line?.preset === 'rail' || line?.preset === 'air' ? line.preset : 'metro'
  const spec = railPreset(preset)
  const color = line?.color || (preset === 'rail' ? spec.stroke : spec.fill)
  const platformColor = line?.platformColor || derivePlatformColor(color, 0.54)
  const width = Number.isFinite(line?.width) ? line.width : spec.width
  return {
    id: lineId,
    preset,
    name: line?.name || lineId,
    color,
    platformColor,
    width,
    trackWidthM: spec.trackWidthM || (preset === 'rail' ? 1.8 : 1.4),
  }
}

/** 停车场梯形尺寸（长度取全部车型编组中的最长者，窄口引出 2 点、尾端展开） */
export function depotMetrics(unit) {
  const baseLenM = Math.max(20, Number(unit?.lengthM) || 120)
  const trackLens = []
  for (const s of unit?.slots ?? []) {
    if (s?.type !== 'track') continue
    const len =
      Number.isFinite(Number(s.lengthM)) && Number(s.lengthM) > 0
        ? Math.max(20, Math.min(1200, Number(s.lengthM)))
        : typeof s.consist === 'string' && s.consist !== 'custom'
          ? stationConsist(s.consist).lengthM
          : baseLenM
    trackLens.push(len)
  }
  const maxLenM = trackLens.length ? Math.max(...trackLens) : baseLenM
  const narrowHalfW = Math.max(7, DEFAULT_RAIL_SPACING_M * 1.6)
  const wideHalfW = Math.max(24, Math.min(55, maxLenM * 0.24))
  return { lengthM: maxLenM, halfL: maxLenM / 2, narrowHalfW, wideHalfW }
}

/** 构造停车场等腰梯形多边形（窄端在 `-halfL` 接轨引出，宽端在 `+halfL`） */
export function buildDepotPolygon(unit) {
  const { lengthM, halfL, narrowHalfW, wideHalfW } = depotMetrics(unit)
  const steps = sampleStepsOfUnit(unit, lengthM)
  const pts = []
  for (let i = 0; i <= steps; i++) {
    const u = i / steps
    const s = -halfL + 2 * halfL * u
    const hw = narrowHalfW + (wideHalfW - narrowHalfW) * u
    const p = unitPointAt(unit, s, -hw)
    pts.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  }
  for (let i = steps; i >= 0; i--) {
    const u = i / steps
    const s = -halfL + 2 * halfL * u
    const hw = narrowHalfW + (wideHalfW - narrowHalfW) * u
    const p = unitPointAt(unit, s, +hw)
    pts.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  }
  return pts
}

/** 构造站体或停车场外轮廓多边形（供选择工具高亮描边复用） */
export function buildUnitOutlinePolygon(unit, lineById) {
  if (unit?.kind === 'depot') return buildDepotPolygon(unit)
  const { totalM, maxLengthM } = layoutUnitSlots(unit, lineById)
  const halfW = Math.max(4, totalM / 2)
  return buildUnitStripPolygon(unit, -halfW, halfW, maxLengthM)
}

/**
 * 计算积木站体一维断面的每个**合法**槽位横向偏移（米，居中于 0）。
 * 非法叠块（如相邻站台、超 2 条同色非越行线）自动过滤不渲染，直到用户拖拽摆合法。
 */
export function layoutUnitSlots(unit, lineById) {
  const checked = inspectStationSlots(unit?.slots)
  const slots = checked.validSlots
  const baseLenM = Math.max(20, Number(unit?.lengthM) || 120)
  const items = []
  let totalM = 0
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]
    if (s.type === 'platform') {
      const spanM = Math.max(1, Number(s.widthM) || 6)
      items.push({ index: i, slot: s, spanM, lengthM: baseLenM, startM: totalM, endM: totalM + spanM, centerM: totalM + spanM / 2 })
      totalM += spanM
    } else {
      const meta = resolveLineMeta(s.lineId, lineById)
      const spanM = s.stacked ? Math.max(5.0, STACKED_PAIR_GAP_M + meta.trackWidthM + 1.8) : meta.preset === 'rail' ? 4.8 : DEFAULT_RAIL_SPACING_M
      const trackLenM =
        Number.isFinite(Number(s.lengthM)) && Number(s.lengthM) > 0
          ? Math.max(20, Math.min(1200, Number(s.lengthM)))
          : typeof s.consist === 'string' && s.consist !== 'custom'
            ? stationConsist(s.consist).lengthM
            : baseLenM
      items.push({ index: i, slot: s, meta, spanM, lengthM: trackLenM, startM: totalM, endM: totalM + spanM, centerM: totalM + spanM / 2 })
      totalM += spanM
    }
  }
  const half = totalM / 2
  let maxLengthM = baseLenM
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    it.startM -= half
    it.endM -= half
    it.centerM -= half
    if (it.slot.type === 'platform') {
      // 多编组同台规则：相交共享站台取两侧轨最大编组长，非共享外侧站台仅取相邻本线轨长
      const leftT = i > 0 && items[i - 1].slot.type === 'track' ? items[i - 1] : null
      const rightT = i + 1 < items.length && items[i + 1].slot.type === 'track' ? items[i + 1] : null
      if (leftT && rightT) it.lengthM = Math.max(leftT.lengthM, rightT.lengthM)
      else if (leftT) it.lengthM = leftT.lengthM
      else if (rightT) it.lengthM = rightT.lengthM
      else it.lengthM = baseLenM
    } else if (it.slot.type === 'track') {
      if (it.slot.stacked) {
        // 判断站台在左还是在右，确保内股紧贴站台边缘、外股紧贴其外侧（复刻图 3）
        const platOnRight = i + 1 < items.length && items[i + 1].slot.type === 'platform'
        const platOnLeft = i > 0 && items[i - 1].slot.type === 'platform'
        const halfGap = STACKED_PAIR_GAP_M / 2
        if (platOnRight && !platOnLeft) {
          // 站台在 +d 侧：内股在 centerM + halfGap，外股在 centerM - halfGap
          it.trackDMs = [it.centerM - halfGap, it.centerM + halfGap]
          it.innerIndex = 1
        } else {
          // 站台在 -d 侧（或默认）：内股在 centerM - halfGap，外股在 centerM + halfGap
          it.trackDMs = [it.centerM - halfGap, it.centerM + halfGap]
          it.innerIndex = 0
        }
      } else {
        it.trackDMs = [it.centerM]
        it.innerIndex = 0
      }
    }
    if (it.lengthM > maxLengthM) maxLengthM = it.lengthM
  }
  return { items, totalM, maxLengthM }
}

/** 局部坐标 `(sM, dM)` → 世界坐标 `(x, y)` 与切线 `(tx, ty)`、法线 `(nx, ny)`（同时支持直线与同心圆弧） */
export function unitPointAt(unit, sM, dM) {
  const a = Number(unit.angle) || 0
  const R = Number(unit.curveRadiusM) || 0
  if (Math.abs(R) < 50) {
    const tx = Math.cos(a)
    const ty = Math.sin(a)
    const nx = -ty
    const ny = tx
    return {
      x: unit.x + (tx * sM + nx * dM) * 0.001,
      y: unit.y + (ty * sM + ny * dM) * 0.001,
      tx,
      ty,
      nx,
      ny,
    }
  }
  const nx0 = -Math.sin(a)
  const ny0 = Math.cos(a)
  const cx = unit.x + nx0 * R * 0.001
  const cy = unit.y + ny0 * R * 0.001
  const phi = a + sM / R
  const tx = Math.cos(phi)
  const ty = Math.sin(phi)
  const nx = -ty
  const ny = tx
  const radialKm = (R - dM) * 0.001
  return {
    x: cx - nx * radialKm,
    y: cy - ny * radialKm,
    tx,
    ty,
    nx,
    ny,
  }
}

function sampleStepsOfUnit(unit, lengthM) {
  const lenM = Math.max(20, Number(lengthM) || Number(unit.lengthM) || 120)
  const R = Math.abs(Number(unit.curveRadiusM) || 0)
  if (R < 50) return 1
  const angle = lenM / R
  return Math.max(8, Math.min(48, Math.ceil((angle * 180) / Math.PI / 3)))
}

export function buildUnitStripPolygon(unit, d0M, d1M, lengthM) {
  const lenM = Math.max(20, Number(lengthM) || Number(unit.lengthM) || 120)
  const halfL = lenM / 2
  const steps = sampleStepsOfUnit(unit, lenM)
  const pts = []
  for (let i = 0; i <= steps; i++) {
    const s = -halfL + (2 * halfL * i) / steps
    const p = unitPointAt(unit, s, d0M)
    pts.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  }
  for (let i = steps; i >= 0; i--) {
    const s = -halfL + (2 * halfL * i) / steps
    const p = unitPointAt(unit, s, d1M)
    pts.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  }
  return pts
}

export function buildUnitTrackPath(unit, dM, endPadM = 0.35, lengthM) {
  const lenM = Math.max(20, Number(lengthM) || Number(unit.lengthM) || 120)
  const halfL = lenM / 2 + endPadM
  const steps = sampleStepsOfUnit(unit, lenM)
  const pts = []
  for (let i = 0; i <= steps; i++) {
    const s = -halfL + (2 * halfL * i) / steps
    const p = unitPointAt(unit, s, dM)
    pts.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  }
  return pts
}

/**
 * 推导积木站体两端全部接线接口（线级端口自带每根轨道的精确 2D 世界端点 `tracks[]`，供 0 mm 精准对齐！）。
 */
export function computeUnitPorts(unit, lineById, stationId = '') {
  // 停车场特例：内部不划线，仅在窄头（start 端）引出 2 个标准双股点（多车型/多线共场共享此 2 点）
  if (unit?.kind === 'depot') {
    const { halfL } = depotMetrics(unit)
    const trackSlots = (unit.slots ?? []).filter((s) => s?.type === 'track')
    const lineIds = [...new Set(trackSlots.map((s) => s.lineId).filter(Boolean))]
    if (!lineIds.length) lineIds.push('line_1')
    const primaryLineId = lineIds[0]
    const firstTrack = trackSlots[0]
    const level = firstTrack ? (firstTrack.stacked ? firstTrack.levels?.[0] ?? -1 : firstTrack.level ?? -1) : -1
    const halfGap = DEFAULT_RAIL_SPACING_M / 2
    const dms = [-halfGap, +halfGap]
    const pCenter = unitPointAt(unit, -halfL, 0)
    const tracks = dms.map((dm, idx) => {
      const tp = unitPointAt(unit, -halfL, dm)
      return { x: tp.x, y: tp.y, tx: -tp.tx, ty: -tp.ty, dm, slotIndex: idx }
    })
    const slotPorts = tracks.map((t, idx) => ({
      stationId,
      unitId: unit.id,
      lineId: primaryLineId,
      lineIds,
      end: 'start',
      slotIndex: idx,
      subTrack: idx,
      passing: false,
      x: t.x,
      y: t.y,
      tx: t.tx,
      ty: t.ty,
      stacked: false,
      level,
    }))
    const linePorts = lineIds.map((lid) => ({
      stationId,
      unitId: unit.id,
      lineId: lid,
      lineIds,
      end: 'start',
      x: pCenter.x,
      y: pCenter.y,
      tx: -pCenter.tx,
      ty: -pCenter.ty,
      centerOffsetM: 0,
      trackRelOffsetsM: dms,
      tracks,
      trackCount: 2,
      stacked: false,
      level,
    }))
    return { linePorts, slotPorts }
  }

  const { items } = layoutUnitSlots(unit, lineById)
  const byLine = new Map()
  const slotPorts = []

  for (const it of items) {
    if (it.slot.type !== 'track') continue
    const lid = it.slot.lineId
    const slotHalfL = Math.max(10, it.lengthM / 2)
    const isPassing = it.slot.passing === true
    if (!isPassing && !byLine.has(lid)) byLine.set(lid, [])
    const dms = it.trackDMs ?? [it.centerM]
    for (let sub = 0; sub < dms.length; sub++) {
      const dm = dms[sub]
      const lv = it.slot.stacked ? (it.slot.levels?.[sub] ?? it.slot.levels?.[0] ?? -1) : it.slot.level
      if (!isPassing) {
        byLine.get(lid).push({ dm, slotIndex: it.index, stacked: !!it.slot.stacked, level: lv, halfL: slotHalfL })
      }
      for (const end of ['start', 'end']) {
        const sM = end === 'start' ? -slotHalfL : slotHalfL
        const p = unitPointAt(unit, sM, dm)
        const dir = end === 'start' ? -1 : 1
        slotPorts.push({
          stationId,
          unitId: unit.id,
          lineId: lid,
          end,
          slotIndex: it.index,
          subTrack: sub,
          passing: isPassing,
          x: p.x,
          y: p.y,
          tx: p.tx * dir,
          ty: p.ty * dir,
          stacked: !!it.slot.stacked,
          level: lv,
        })
      }
    }
  }

  const linePorts = []
  for (const [lineId, entries] of byLine.entries()) {
    const avgDM = entries.reduce((acc, e) => acc + e.dm, 0) / entries.length
    const lineHalfL = Math.max(...entries.map((e) => e.halfL))
    const stacked = entries.some((e) => e.stacked)
    const level = entries[0].level
    for (const end of ['start', 'end']) {
      const sM = end === 'start' ? -lineHalfL : lineHalfL
      const p = unitPointAt(unit, sM, avgDM)
      const dir = end === 'start' ? -1 : 1
      const tracks = entries.map((e) => {
        const tsM = end === 'start' ? -e.halfL : e.halfL
        const tp = unitPointAt(unit, tsM, e.dm)
        return { x: tp.x, y: tp.y, tx: tp.tx * dir, ty: tp.ty * dir, dm: e.dm, slotIndex: e.slotIndex }
      })
      linePorts.push({
        stationId,
        unitId: unit.id,
        lineId,
        end,
        x: p.x,
        y: p.y,
        tx: p.tx * dir,
        ty: p.ty * dir,
        centerOffsetM: avgDM,
        trackRelOffsetsM: entries.map((e) => e.dm - avgDM),
        tracks,
        trackCount: entries.length,
        stacked,
        level,
      })
    }
  }
  return { linePorts, slotPorts }
}

/**
 * 把世界坐标严格投影到积木站体中**填色站台矩形（`platform` 槽位）**的 4 条边上（而非含轨道的最大外包络，修复图 3）。
 * 返回 `{ x, y, sM, dM, edge, inX, inY, dist, lineId }`；若站体无站台槽则回落外包络。
 */
export function projectPointToUnitBorder(unit, lineById, worldPt) {
  const { items, totalM, maxLengthM } = layoutUnitSlots(unit, lineById)
  const a = Number(unit.angle) || 0
  const tx = Math.cos(a)
  const ty = Math.sin(a)
  const nx = -ty
  const ny = tx

  const dxM = (worldPt.x - unit.x) * 1000
  const dyM = (worldPt.y - unit.y) * 1000
  const sRaw = dxM * tx + dyM * ty
  const dRaw = dxM * nx + dyM * ny

  // 收集所有真实填色站台矩形范围（异色硬切岛台按左右两半分别给对应 lineId，各自保留精确站台长）
  const boxes = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.slot.type !== 'platform') continue
    const leftT = i > 0 && items[i - 1].slot.type === 'track' ? items[i - 1] : null
    const rightT = i + 1 < items.length && items[i + 1].slot.type === 'track' ? items[i + 1] : null
    const leftLineId = leftT?.slot.lineId ?? rightT?.slot.lineId ?? 'line_1'
    const rightLineId = rightT?.slot.lineId ?? leftT?.slot.lineId ?? leftLineId
    boxes.push({ d0: it.startM, d1: it.endM, mid: it.centerM, halfL: Math.max(10, it.lengthM / 2), leftLineId, rightLineId })
  }
  if (!boxes.length) {
    const firstTrack = items.find((x) => x.slot.type === 'track')
    const lid = firstTrack?.slot.lineId ?? 'line_1'
    boxes.push({ d0: -totalM / 2, d1: totalM / 2, mid: 0, halfL: Math.max(10, maxLengthM / 2), leftLineId: lid, rightLineId: lid })
  }

  let best = null
  for (const b of boxes) {
    const sClamped = Math.max(-b.halfL, Math.min(b.halfL, sRaw))
    const dClamped = Math.max(b.d0, Math.min(b.d1, dRaw))
    const candidates = [
      { edge: 'left', sM: sClamped, dM: b.d0, inSignD: +1, inSignS: 0, lineId: b.leftLineId },
      { edge: 'right', sM: sClamped, dM: b.d1, inSignD: -1, inSignS: 0, lineId: b.rightLineId },
      { edge: 'start', sM: -b.halfL, dM: dClamped, inSignD: 0, inSignS: +1, lineId: dClamped <= b.mid ? b.leftLineId : b.rightLineId },
      { edge: 'end', sM: +b.halfL, dM: dClamped, inSignD: 0, inSignS: -1, lineId: dClamped <= b.mid ? b.leftLineId : b.rightLineId },
    ]
    for (const c of candidates) {
      const wp = unitPointAt(unit, c.sM, c.dM)
      const dist = Math.hypot(worldPt.x - wp.x, worldPt.y - wp.y)
      if (!best || dist < best.dist) {
        best = {
          x: wp.x,
          y: wp.y,
          sM: c.sM,
          dM: c.dM,
          edge: c.edge,
          inX: wp.nx * c.inSignD + wp.tx * c.inSignS,
          inY: wp.ny * c.inSignD + wp.ty * c.inSignS,
          dist,
          lineId: c.lineId,
        }
      }
    }
  }
  return best
}

/** 为单座 `StationUnit` 生成微观模式下的全部站台块 + 站内轨道原语（停车场只渲染半透明梯形、内部不划线） */
export function buildUnitMicroPrimitives(unit, lineById, view) {
  if (unit?.kind === 'depot') {
    const firstTrack = (unit.slots ?? []).find((s) => s?.type === 'track')
    const lineId = firstTrack?.lineId || 'line_1'
    const meta = resolveLineMeta(lineId, lineById)
    const level = firstTrack ? (firstTrack.stacked ? firstTrack.levels?.[0] ?? -1 : firstTrack.level ?? -1) : -1
    return [
      {
        suffix: `u:${unit.id}:depot`,
        kind: 'area',
        preset: meta.preset,
        lineId,
        level,
        groupRole: 'stationArea',
        layerGroup: 'stationArea',
        layerAlpha: STATION_AREA_ALPHA,
        geometry: { type: 'polygon', points: buildDepotPolygon(unit), closed: true },
        style: { fill: meta.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
      },
    ]
  }
  const { items } = layoutUnitSlots(unit, lineById)
  const pxPerM = 0.001 * view.scale
  const out = []

  // ① 站台色块（100% 不透明纯实色、零描边；两侧异色沿中轴一刀硬切；共享台取两侧最大长）
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.slot.type !== 'platform') continue
    const leftTrack = i > 0 && items[i - 1].slot.type === 'track' ? items[i - 1] : null
    const rightTrack = i + 1 < items.length && items[i + 1].slot.type === 'track' ? items[i + 1] : null
    const primaryTrack = leftTrack || rightTrack
    if (!primaryTrack) continue

    const leftLineId = leftTrack?.slot.lineId ?? rightTrack.slot.lineId
    const rightLineId = rightTrack?.slot.lineId ?? leftTrack.slot.lineId
    const leftMeta = resolveLineMeta(leftLineId, lineById)
    const rightMeta = resolveLineMeta(rightLineId, lineById)
    const platLevel = primaryTrack.slot.stacked ? primaryTrack.slot.levels[0] : primaryTrack.slot.level

    if (leftLineId !== rightLineId) {
      out.push(
        {
          suffix: `u:${unit.id}:p${i}:L`,
          kind: 'area',
          preset: leftMeta.preset,
          level: leftTrack?.slot.stacked ? leftTrack.slot.levels[0] : (leftTrack?.slot.level ?? platLevel),
          groupRole: 'stationArea',
          layerGroup: 'stationArea',
          layerAlpha: STATION_AREA_ALPHA,
          geometry: { type: 'polygon', points: buildUnitStripPolygon(unit, it.startM, it.centerM, it.lengthM), closed: true },
          style: { fill: leftMeta.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
        {
          suffix: `u:${unit.id}:p${i}:R`,
          kind: 'area',
          preset: rightMeta.preset,
          level: rightTrack?.slot.stacked ? rightTrack.slot.levels[0] : (rightTrack?.slot.level ?? platLevel),
          groupRole: 'stationArea',
          layerGroup: 'stationArea',
          layerAlpha: STATION_AREA_ALPHA,
          geometry: { type: 'polygon', points: buildUnitStripPolygon(unit, it.centerM, it.endM, it.lengthM), closed: true },
          style: { fill: rightMeta.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
        },
      )
    } else {
      out.push({
        suffix: `u:${unit.id}:p${i}`,
        kind: 'area',
        preset: leftMeta.preset,
        level: platLevel,
        groupRole: 'stationArea',
        layerGroup: 'stationArea',
        layerAlpha: STATION_AREA_ALPHA,
        geometry: { type: 'polygon', points: buildUnitStripPolygon(unit, it.startM, it.endM, it.lengthM), closed: true },
        style: { fill: leftMeta.color, stroke: 'none', width: 0, dash: null, opacity: 1 },
      })
    }
  }

  // ② 站内轨道（叠岛槽位输出 2 条紧贴平行独立轨，绝不合并交汇；各轨按自身编组长落位）
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    if (it.slot.type !== 'track') continue
    const meta = it.meta
    const dms = it.trackDMs ?? [it.centerM]

    for (let sub = 0; sub < dms.length; sub++) {
      const level = it.slot.stacked ? (it.slot.levels?.[sub] ?? it.slot.levels?.[0] ?? -1) : it.slot.level
      const pts = buildUnitTrackPath(unit, dms[sub], 0.35, it.lengthM)
      const geom = { type: 'polyline', points: pts, closed: false }
      const subTag = dms.length > 1 ? `_${sub}` : ''

      if (meta.preset === 'rail') {
        const outerW = Math.max(2.2, meta.trackWidthM * pxPerM)
        const border = Math.max(0.55, Math.min(1.6, outerW * 0.22))
        const innerW = Math.max(1.0, outerW - 2 * border)
        const dashLen = Math.max(6, Math.min(18, outerW * 2.4))
        out.push(
          {
            suffix: `u:${unit.id}:t${i}${subTag}:c`,
            kind: 'casing',
            preset: 'rail',
            level,
            groupRole: 'casing',
            geometry: geom,
            style: { stroke: meta.color, fill: 'none', width: outerW, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          },
          {
            suffix: `u:${unit.id}:t${i}${subTag}:w`,
            kind: 'surface',
            preset: 'rail',
            level,
            groupRole: 'railCore',
            geometry: geom,
            style: { fill: '#FFFFFF', stroke: 'none', width: innerW, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          },
          {
            suffix: `u:${unit.id}:t${i}${subTag}:d`,
            kind: 'surface',
            preset: 'rail',
            level,
            groupRole: 'surface',
            geometry: geom,
            style: { fill: meta.color, stroke: 'none', width: innerW, dash: [dashLen, dashLen], lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          },
        )
      } else {
        // 站内轨宽与外部轨宽严格保持 100% 一致（修复图 1 站端粗细台阶差）
        const w = Math.max(1.2, meta.trackWidthM * pxPerM)
        if (level >= 0) {
          const border = Math.max(0.8, Math.min(2.5, w * 0.35))
          out.push({
            suffix: `u:${unit.id}:t${i}${subTag}:c`,
            kind: 'casing',
            preset: 'metro',
            level,
            groupRole: 'casing',
            geometry: geom,
            style: { stroke: '#FFFFFF', fill: 'none', width: w + 2 * border, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
          })
        }
        out.push({
          suffix: `u:${unit.id}:t${i}${subTag}:s`,
          kind: 'surface',
          preset: 'metro',
          level,
          groupRole: 'surface',
          geometry: geom,
          style: { fill: meta.color, stroke: 'none', width: w, dash: null, lineCap: 'butt', lineJoin: 'round', opacity: 1 },
        })
      }
    }
  }

  return out
}

export function pointInStationUnit(unit, lineById, worldPt, padKm = 0) {
  const a = Number(unit.angle) || 0
  const tx = Math.cos(a)
  const ty = Math.sin(a)
  const nx = -ty
  const ny = tx
  const dx = worldPt.x - unit.x
  const dy = worldPt.y - unit.y
  const along = dx * tx + dy * ty
  const across = Math.abs(dx * nx + dy * ny)
  if (unit?.kind === 'depot') {
    const { halfL, narrowHalfW, wideHalfW } = depotMetrics(unit)
    const halfLKm = halfL * 0.001 + padKm
    if (Math.abs(along) > halfLKm) return false
    const u = Math.max(0, Math.min(1, (along / (halfL * 0.001) + 1) / 2))
    const hwKm = (narrowHalfW + (wideHalfW - narrowHalfW) * u) * 0.001 + padKm
    return across <= hwKm
  }
  const { totalM, maxLengthM } = layoutUnitSlots(unit, lineById)
  const halfL = (maxLengthM / 2) * 0.001 + padKm
  const halfW = (totalM / 2) * 0.001 + padKm
  return Math.abs(along) <= halfL && across <= halfW
}
