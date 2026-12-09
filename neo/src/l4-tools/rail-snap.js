/**
 * l4-tools · 轨交吸附、命中与预览装饰纯函数（从 `rail.js` 拆出，守住单文件 ≤600 行）
 */

import { pointAt, segmentAt, tangentAt } from '../l0-geom/bezier.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { buildUnitMicroPrimitives, computeUnitPorts, depotMetrics, layoutUnitSlots, pointInStationUnit, projectPointToUnitBorder } from '../l1-derive/station-unit.js'
import { draftDecorations } from '../l2-scene/decorate.js'
import { lastNodeOf, previewNode, projectOnRays, rayFanInfo } from './draft-kernel.js'

const SNAP_PX = 14

export function lineMapOf(project) {
  return new Map((project?.transitLines ?? []).map((l) => [l.id, l]))
}

export function nearestOnPath(points, closed, worldPt) {
  const n = nodeCount(points)
  if (n < 2) return null
  const segCount = closed ? n : n - 1
  let best = null
  for (let s = 0; s < segCount; s++) {
    const seg = segmentAt(points, s, closed)
    if (!seg) continue
    const steps = seg.straight ? 1 : 16
    let prev = pointAt(seg, 0)
    for (let k = 1; k <= steps; k++) {
      const t1 = k / steps
      const cur = pointAt(seg, t1)
      const dx = cur.x - prev.x
      const dy = cur.y - prev.y
      const l2 = dx * dx + dy * dy
      const u = l2 > 1e-12 ? Math.max(0, Math.min(1, ((worldPt.x - prev.x) * dx + (worldPt.y - prev.y) * dy) / l2)) : 0
      const qx = prev.x + dx * u
      const qy = prev.y + dy * u
      const d = Math.hypot(worldPt.x - qx, worldPt.y - qy)
      if (!best || d < best.dist) {
        const t = ((k - 1) + u) / steps
        const tg = tangentAt(seg, t)
        const tl = Math.hypot(tg.x, tg.y) || 1
        best = { dist: d, x: qx, y: qy, tx: tg.x / tl, ty: tg.y / tl, segment: s, t }
      }
      prev = cur
    }
  }
  return best
}

/** 计算轨道起/终点指向轨道外部的单位切线向量 */
function railOutwardTangent(points, endName) {
  const n = nodeCount(points)
  if (n < 2) return { x: 1, y: 0 }
  if (endName === 'end') {
    const seg = segmentAt(points, n - 2, false)
    const tg = seg ? tangentAt(seg, 1) : { x: 1, y: 0 }
    const len = Math.hypot(tg.x, tg.y) || 1
    return { x: tg.x / len, y: tg.y / len }
  }
  const seg = segmentAt(points, 0, false)
  const tg = seg ? tangentAt(seg, 0) : { x: 1, y: 0 }
  const len = Math.hypot(tg.x, tg.y) || 1
  return { x: -tg.x / len, y: -tg.y / len }
}

/** 放站积木 / 拖动站体吸附：新建放站优先轨道自由末端头端锚定，其次道路中线切线（零 junction），再次非本站在接轨道中线 */
export function snapForStation(project, view, world, opts = {}) {
  const tolKm = SNAP_PX / view.scale
  const excludeUnitId = opts.excludeUnitId || null
  const unitSpec = opts.unitSpec || null

  // ① 新建放站靠近轨道自由末端 → 锚点落到站体头部（start 端口精准对齐轨端，沿轨端外切线向前延展，落站自动绑 portAttach）
  if (!excludeUnitId && unitSpec && Array.isArray(unitSpec.slots) && unitSpec.slots.length) {
    const lMap = lineMapOf(project)
    const { items } = layoutUnitSlots({ lengthM: unitSpec.lengthM || 120, slots: unitSpec.slots }, lMap)
    let bestEnd = null
    for (const r of project.rails ?? []) {
      if (r.visible === false || r.preset === 'air' || r.closed) continue
      const n = nodeCount(r.points)
      if (n < 2) continue
      for (const [endName, idx] of [
        ['start', 0],
        ['end', n - 1],
      ]) {
        if (r.portAttach?.[endName]) continue
        const nd = getNode(r.points, idx)
        if (!nd) continue
        const d = Math.hypot(nd.x - world.x, nd.y - world.y)
        if (d <= tolKm * 1.6 && (!bestEnd || d < bestEnd.dist)) {
          bestEnd = { rail: r, endName, x: nd.x, y: nd.y, dist: d }
        }
      }
    }
    if (bestEnd) {
      const tg = railOutwardTangent(bestEnd.rail.points, bestEnd.endName)
      const angle = Math.atan2(tg.y, tg.x)
      const nx = -tg.y
      const ny = tg.x
      const isSingle = bestEnd.rail.tracks === 1
      let matchedLineId = bestEnd.rail.lineId ?? unitSpec.lineId ?? 'line_1'
      let avgDM = 0
      let halfL = (unitSpec.lengthM || 120) / 2
      let singleSlotIdx = null
      if (unitSpec.kind === 'depot') {
        halfL = depotMetrics(unitSpec).halfL
        if (isSingle) singleSlotIdx = 0
      } else {
        const tracks = items.filter((it) => it.slot.type === 'track')
        const nonPassing = tracks.filter((it) => !it.slot.passing)
        const matchLine = nonPassing.filter((it) => it.slot.lineId === bestEnd.rail.lineId)
        const pool = matchLine.length ? matchLine : nonPassing.length ? nonPassing : tracks
        matchedLineId = pool[0]?.slot.lineId ?? unitSpec.lineId ?? bestEnd.rail.lineId ?? 'line_1'
        const linePool = pool.filter((it) => it.slot.lineId === matchedLineId)
        const targetTracks = isSingle && linePool.length ? [linePool[0]] : linePool
        avgDM = targetTracks.length ? targetTracks.reduce((s, t) => s + t.centerM, 0) / targetTracks.length : 0
        halfL = targetTracks.length ? Math.max(...targetTracks.map((t) => t.lengthM)) / 2 : (unitSpec.lengthM || 120) / 2
        if (isSingle && targetTracks[0]) singleSlotIdx = targetTracks[0].index
      }
      const cx = bestEnd.x + tg.x * (halfL * 0.001) - nx * (avgDM * 0.001)
      const cy = bestEnd.y + tg.y * (halfL * 0.001) - ny * (avgDM * 0.001)
      return {
        type: 'rail-end',
        x: cx,
        y: cy,
        snapX: bestEnd.x,
        snapY: bestEnd.y,
        angle,
        dist: bestEnd.dist,
        railId: bestEnd.rail.id,
        railEnd: bestEnd.endName,
        lineId: matchedLineId,
        ...(Number.isInteger(singleSlotIdx) ? { slotIndex: singleSlotIdx } : {}),
      }
    }
  }

  let best = null
  const lMapForRail = !excludeUnitId && unitSpec && unitSpec.kind !== 'depot' ? lineMapOf(project) : null
  const unitLayout = lMapForRail && Array.isArray(unitSpec?.slots) ? layoutUnitSlots({ lengthM: unitSpec.lengthM || 120, slots: unitSpec.slots }, lMapForRail) : null

  for (const r of project.rails ?? []) {
    if (r.visible === false || r.preset === 'air') continue
    if (excludeUnitId && (r.portAttach?.start?.unitId === excludeUnitId || r.portAttach?.end?.unitId === excludeUnitId)) continue
    const hit = nearestOnPath(r.points, !!r.closed, world)
    if (!hit || hit.dist > tolKm * 1.3) continue
    let canInsert = false
    let cx = hit.x
    let cy = hit.y
    if (unitLayout && r.tracks === 2 && !r.closed) {
      const matchTracks = unitLayout.items.filter((it) => it.slot.type === 'track' && it.slot.lineId === r.lineId && !it.slot.passing)
      if (matchTracks.length) {
        canInsert = true
        const avgDM = matchTracks.reduce((s, t) => s + t.centerM, 0) / matchTracks.length
        const nx = -hit.ty
        const ny = hit.tx
        cx = hit.x - nx * (avgDM * 0.001)
        cy = hit.y - ny * (avgDM * 0.001)
      }
    }
    if (!best || (canInsert && !best.canInsert) || (canInsert === !!best.canInsert && hit.dist < best.dist)) {
      best = {
        type: 'rail',
        x: cx,
        y: cy,
        snapX: hit.x,
        snapY: hit.y,
        angle: Math.atan2(hit.ty, hit.tx),
        dist: hit.dist,
        railId: r.id,
        segment: hit.segment,
        t: hit.t,
        tracks: r.tracks,
        railLineId: r.lineId,
        canInsert,
      }
    }
  }
  if (best?.canInsert) return best

  for (const r of project.roads ?? []) {
    if (r.visible === false) continue
    const hit = nearestOnPath(r.points, !!r.closed, world)
    if (hit && hit.dist <= tolKm * 1.4 && (!best || hit.dist < best.dist)) {
      best = { type: 'road', x: hit.x, y: hit.y, angle: Math.atan2(hit.ty, hit.tx), dist: hit.dist }
    }
  }
  return best
}

export function findNearbyStationId(project, world, maxKm = 0.22) {
  let bestId = null
  let bestD = maxKm
  for (const st of project.stations ?? []) {
    for (const u of st.units ?? []) {
      const d = Math.hypot(u.x - world.x, u.y - world.y)
      if (d < bestD) {
        bestD = d
        bestId = st.id
      }
    }
  }
  return bestId
}

/** 画轨吸附：航线仅吸航线节点/段；地铁与国铁按活动线路严格隔离站体端口，并按同 preset 开放单线 L/R 道岔 */
export function snapForRail(project, view, world, { railTracks, micro, singleSlot = false, activeLineId = null, activePreset = null }) {
  const lMap = lineMapOf(project)
  const tolKm = SNAP_PX / view.scale
  const preset = activePreset || (activeLineId ? lMap.get(activeLineId)?.preset : null) || 'metro'
  const wantSingle = preset === 'air' || singleSlot || railTracks === 1

  if (preset === 'air') {
    let bestAir = null
    for (const r of project.rails ?? []) {
      if (r.visible === false || r.preset !== 'air') continue
      const n = nodeCount(r.points)
      for (let i = 0; i < n; i++) {
        const nd = getNode(r.points, i)
        const d = Math.hypot(nd.x - world.x, nd.y - world.y)
        if (d <= tolKm && (!bestAir || d < bestAir.dist)) bestAir = { type: 'rail-node', dist: d, x: nd.x, y: nd.y, railId: r.id, node: i }
      }
      const hit = nearestOnPath(r.points, !!r.closed, world)
      if (hit && hit.dist <= tolKm * 0.9 && (!bestAir || hit.dist < bestAir.dist)) {
        bestAir = { type: 'rail-seg', dist: hit.dist, x: hit.x, y: hit.y, railId: r.id, segment: hit.segment, t: hit.t }
      }
    }
    return bestAir
  }

  let bestPort = null
  for (const st of project.stations ?? []) {
    if (st.visible === false) continue
    for (const u of st.units ?? []) {
      const { linePorts, slotPorts } = computeUnitPorts(u, lMap, st.id)
      const rawPool = wantSingle ? slotPorts : linePorts
      const pool = activeLineId ? rawPool.filter((p) => p.lineId === activeLineId || p.lineIds?.includes(activeLineId)) : rawPool
      for (const port of pool) {
        const d = Math.hypot(port.x - world.x, port.y - world.y)
        if (d <= tolKm * 1.2 && (!bestPort || d < bestPort.dist)) {
          bestPort = { type: 'port', dist: d, x: port.x, y: port.y, port, single: wantSingle }
        }
      }
    }
  }
  if (bestPort) return bestPort

  if (micro && wantSingle) {
    let bestSide = null
    for (const r of project.rails ?? []) {
      if (r.visible === false || r.tracks !== 2 || r.preset === 'air' || r.preset !== preset) continue
      const hit = nearestOnPath(r.points, !!r.closed, world)
      if (!hit || hit.dist > tolKm * 1.6) continue
      const halfKm = ((r.spacing || 4.5) / 2) * 0.001
      const nx = -hit.ty
      const ny = hit.tx
      for (const [side, sgn] of [
        ['L', -1],
        ['R', 1],
      ]) {
        const sx = hit.x + nx * halfKm * sgn
        const sy = hit.y + ny * halfKm * sgn
        const d = Math.hypot(world.x - sx, world.y - sy)
        if (d <= tolKm && (!bestSide || d < bestSide.dist)) {
          bestSide = { type: 'track-side', dist: d, x: sx, y: sy, railId: r.id, side }
        }
      }
    }
    if (bestSide) return bestSide
  }

  let best = null
  for (const r of project.rails ?? []) {
    if (r.visible === false) continue
    const n = nodeCount(r.points)
    for (let i = 0; i < n; i++) {
      const nd = getNode(r.points, i)
      const d = Math.hypot(nd.x - world.x, nd.y - world.y)
      if (d <= tolKm && (!best || d < best.dist)) best = { type: 'rail-node', dist: d, x: nd.x, y: nd.y, railId: r.id, node: i }
    }
    const hit = nearestOnPath(r.points, !!r.closed, world)
    if (hit && hit.dist <= tolKm * 0.9 && (!best || hit.dist < best.dist)) {
      best = { type: 'rail-seg', dist: hit.dist, x: hit.x, y: hit.y, railId: r.id, segment: hit.segment, t: hit.t }
    }
  }
  if (best) return best

  for (const r of project.roads ?? []) {
    if (r.visible === false) continue
    const hit = nearestOnPath(r.points, !!r.closed, world)
    if (hit && hit.dist <= tolKm && (!best || hit.dist < best.dist)) {
      best = { type: 'road', dist: hit.dist, x: hit.x, y: hit.y, roadId: r.id, segment: hit.segment, t: hit.t }
    }
  }
  return best
}

/** 阶段 B 锁圆扫角时，把附近的站体端口 / 轨道段 / 道路段精确求交到圆周上（复刻道路立交圆弧吸附） */
export function snapRailOnCircle(arc, project, view, snap) {
  if (!arc?.locked || !snap || !view || !(view.scale > 0)) return null
  const scale = view.scale
  const distErrPx = Math.abs(Math.hypot(snap.x - arc.center.x, snap.y - arc.center.y) - arc.radius) * scale
  if (distErrPx <= 14) return snap

  let feat = null
  if (snap.type === 'rail-seg' && snap.railId) feat = (project?.rails ?? []).find((r) => r?.id === snap.railId)
  else if (snap.type === 'road' && snap.roadId) feat = (project?.roads ?? []).find((r) => r?.id === snap.roadId)
  if (!feat || !Number.isInteger(snap.segment)) return null

  const seg = segmentAt(feat.points, snap.segment, !!feat.closed)
  if (!seg) return null
  const f = (t) => {
    const p = pointAt(seg, t)
    return Math.hypot(p.x - arc.center.x, p.y - arc.center.y) - arc.radius
  }
  const t0 = Math.max(0, Math.min(1, Number(snap.t) || 0.5))
  const aMin = Math.max(0, t0 - 0.25)
  const aMax = Math.min(1, t0 + 0.25)
  let bestT = null
  let bestDiff = Infinity
  let prevT = aMin
  let prevF = f(prevT)
  for (let i = 1; i <= 16; i++) {
    const curT = aMin + ((aMax - aMin) * i) / 16
    const curF = f(curT)
    if (prevF === 0 || curF === 0 || (prevF < 0) !== (curF < 0)) {
      let lo = prevT
      let hi = curT
      let flo = prevF
      for (let k = 0; k < 14; k++) {
        const mid = (lo + hi) / 2
        const fm = f(mid)
        if (Math.abs(fm) < 1e-7) { lo = hi = mid; break }
        if ((flo < 0) === (fm < 0)) { lo = mid; flo = fm }
        else hi = mid
      }
      const hitT = (lo + hi) / 2
      if (Math.abs(hitT - t0) < bestDiff) {
        bestDiff = Math.abs(hitT - t0)
        bestT = hitT
      }
    }
    prevT = curT
    prevF = curF
  }
  if (bestT === null) return null
  const hitPt = pointAt(seg, bestT)
  if (Math.hypot(hitPt.x - snap.x, hitPt.y - snap.y) * scale > 32) return null
  return { ...snap, t: bestT, x: hitPt.x, y: hitPt.y }
}

export function hitStationUnitAt(project, view, world, fallbackLineId) {
  const lMap = lineMapOf(project)
  const padKm = 6 / view.scale
  for (const st of project.stations ?? []) {
    if (st.visible === false) continue
    for (const u of st.units ?? []) {
      if (pointInStationUnit(u, lMap, world, padKm)) {
        const firstTrack = (u.slots ?? []).find((s) => s.type === 'track')
        return { stationId: st.id, unit: u, lineId: firstTrack?.lineId ?? fallbackLineId }
      }
    }
  }
  return null
}

export function hitPassageAt(project, view, world) {
  const tolKm = Math.max(8 / view.scale, 0.004)
  let bestNode = null
  let bestBody = null
  for (const st of project.stations ?? []) {
    if (st.visible === false) continue
    for (const psg of st.passages ?? []) {
      const n = nodeCount(psg.points)
      for (let i = 0; i < n; i++) {
        const nd = getNode(psg.points, i)
        const d = Math.hypot(nd.x - world.x, nd.y - world.y)
        if (d <= tolKm && (!bestNode || d < bestNode.dist)) {
          bestNode = { stationId: st.id, passage: psg, nodeIndex: i, dist: d }
        }
      }
      const hit = nearestOnPath(psg.points, false, world)
      const bodyTol = Math.max(tolKm, ((psg.widthM || 6) / 2) * 0.001)
      if (hit && hit.dist <= bodyTol && (!bestBody || hit.dist < bestBody.dist)) {
        bestBody = { stationId: st.id, passage: psg, nodeIndex: -1, dist: hit.dist }
      }
    }
  }
  return bestNode || bestBody
}

/**
 * 伪道路通道边框吸附（衍生通道必须从填色站台矩形边框或已有通道吸附出发，不得在站内随意起笔）。
 */
export function snapForPassageBorder(project, view, world, opts = {}) {
  const lMap = lineMapOf(project)
  const tolKm = (SNAP_PX * 1.6) / view.scale
  const excludePassageId = opts.excludePassageId || null
  let best = null
  for (const st of project.stations ?? []) {
    if (st.visible === false) continue
    for (const u of st.units ?? []) {
      const proj = projectPointToUnitBorder(u, lMap, world)
      if (!proj) continue
      const inside = pointInStationUnit(u, lMap, world, 0)
      if ((inside || proj.dist <= tolKm) && (!best || proj.dist < best.dist)) {
        best = {
          type: 'unit-border',
          dist: proj.dist,
          x: proj.x,
          y: proj.y,
          stationId: st.id,
          unitId: u.id,
          edge: proj.edge,
          sM: proj.sM,
          dM: proj.dM,
          lineId: proj.lineId,
        }
      }
    }
    for (const psg of st.passages ?? []) {
      if (excludePassageId && psg.id === excludePassageId) continue
      const hit = nearestOnPath(psg.points, false, world)
      if (hit && hit.dist <= tolKm * 0.9 && (!best || hit.dist < best.dist)) {
        best = {
          type: 'passage-line',
          dist: hit.dist,
          x: hit.x,
          y: hit.y,
          stationId: st.id,
          passageId: psg.id,
          lineId: psg.lineId,
        }
      }
    }
  }
  return best
}

/** 接入站体端口时自动补 G1 切线手柄（若用户未手动拉手柄），防止站端硬拐横穿站台 */
export function applyPortTangentHandles(points, startPort, endPort) {
  const STRIDE = 7
  const pts = points.slice()
  const n = nodeCount(pts)
  if (n < 2) return pts
  if (startPort) {
    const noOut = Math.hypot(pts[5] - pts[0], pts[6] - pts[1]) < 1e-7
    if (noOut) {
      const segLen = Math.hypot(pts[STRIDE] - pts[0], pts[STRIDE + 1] - pts[1])
      const h = Math.min(segLen * 0.38, 0.065)
      if (h > 1e-5) {
        pts[5] = pts[0] + startPort.tx * h
        pts[6] = pts[1] + startPort.ty * h
      }
    }
  }
  if (endPort) {
    const last = (n - 1) * STRIDE
    const prev = (n - 2) * STRIDE
    const noIn = Math.hypot(pts[last + 3] - pts[last], pts[last + 4] - pts[last + 1]) < 1e-7
    if (noIn) {
      const segLen = Math.hypot(pts[last] - pts[prev], pts[last + 1] - pts[prev + 1])
      const h = Math.min(segLen * 0.38, 0.065)
      if (h > 1e-5) {
        pts[last + 3] = pts[last] + endPort.tx * h
        pts[last + 4] = pts[last + 1] + endPort.ty * h
      }
    }
  }
  return pts
}

export function hitRailAt(project, view, world) {
  const tolKm = SNAP_PX / view.scale
  let best = null
  for (const r of project.rails ?? []) {
    if (r.visible === false) continue
    const hit = nearestOnPath(r.points, !!r.closed, world)
    if (hit && hit.dist <= tolKm && (!best || hit.dist < best.dist)) best = { rail: r, dist: hit.dist }
  }
  return best?.rail ?? null
}

/** 构造轨交工具的叠加层装饰（站体积木实时预览 / 端口点 / 边框吸附点 / 草稿 / 通道中线节点句柄） */
export function buildRailToolOverlay({ project, view, mode, cursor, worldOf, rotateLock, activeSnap, ghostUnit, draft, pending, ctrlHeld, altHeld, rHeld, arc, selected, railTracks, activeLineId, activePreset, micro }) {
  const items = []
  const lMap = lineMapOf(project)

  if (mode === 'station' && cursor && ghostUnit) {
    const prims = buildUnitMicroPrimitives(ghostUnit, lMap, view)
    for (let i = 0; i < prims.length; i++) {
      items.push({
        key: `deco:rail-ghost:${i}`,
        kind: prims[i].kind,
        z: [999999, 1, 0, 0, i],
        geometry: prims[i].geometry,
        style: { ...prims[i].style, opacity: prims[i].layerAlpha ? prims[i].layerAlpha * 0.9 : 0.72 },
      })
    }
    if (rotateLock) {
      const rays = rayFanInfo({ origin: rotateLock, view, cursor, baseAngle: 0, highlightAngle: ghostUnit.angle })
      if (rays) items.push(...draftDecorations({ points: [], rays }, view))
    }
  }

  if (mode === 'rail' && activePreset !== 'air') {
    let pidx = 0
    const showSingle = Boolean(altHeld && !rHeld && !arc && !draft) || railTracks === 1 || draft?.tracks === 1
    for (const st of project.stations ?? []) {
      if (st.visible === false) continue
      for (const u of st.units ?? []) {
        const { linePorts, slotPorts } = computeUnitPorts(u, lMap, st.id)
        const rawPool = showSingle ? slotPorts : linePorts
        const pool = activeLineId ? rawPool.filter((p) => p.lineId === activeLineId || p.lineIds?.includes(activeLineId)) : rawPool
        for (const port of pool) {
          items.push({
            key: `deco:port:${pidx++}`,
            kind: 'casing',
            z: [999999, 2, 0, 0, pidx],
            geometry: {
              type: 'polyline',
              points: [port.x, port.y, 0, port.x, port.y, port.x, port.y, port.x + 1e-6, port.y, 0, port.x + 1e-6, port.y, port.x + 1e-6, port.y],
              closed: false,
            },
            style: {
              stroke: port.passing ? '#F59E0B' : '#0EA5E9',
              fill: 'none',
              width: showSingle ? 7 : 9,
              dash: null,
              opacity: 0.9,
              lineCap: 'round',
              lineJoin: 'round',
            },
          })
        }
      }
    }
  }

  if ((mode === 'passage' || mode === 'rail' || mode === 'station') && !draft && activeSnap) {
    const sx = activeSnap.snapX ?? activeSnap.x
    const sy = activeSnap.snapY ?? activeSnap.y
    items.push(...draftDecorations({ points: [], snap: { x: sx, y: sy, kind: activeSnap.type } }, view))
  }

  if (draft) {
    const pNode = previewNode(pending)
    const pts = pNode ? [...draft.points, ...pNode] : draft.points
    const curWorld = cursor ? worldOf(cursor) : null
    const target = activeSnap ? { x: activeSnap.x, y: activeSnap.y } : curWorld
    const shown = target && ctrlHeld && nodeCount(pts) >= 1 ? projectOnRays(lastNodeOf({ points: pts }), target) : target
    const inArc = Boolean(arc?.valid || (mode === 'rail' && rHeld && nodeCount(pts) >= 1))
    let rays = null
    if (ctrlHeld) {
      if (inArc) {
        if (arc?.locked && arc.center) {
          rays = rayFanInfo({
            origin: arc.center,
            view,
            cursor,
            baseAngle: arc.startAngle,
            highlightAngle: arc.startAngle + arc.sweep,
          })
        }
      } else if (nodeCount(pts) >= 1) {
        rays = rayFanInfo({ origin: lastNodeOf({ points: pts }), view, cursor })
      }
    }
    const snapShown = activeSnap && !pending ? activeSnap : pending?.snap
    items.push(
      ...draftDecorations(
        {
          points: pts,
          activeHandleIndex: pending?.handles ? nodeCount(pts) - 1 : null,
          cursor: pNode || inArc ? null : shown,
          snap: snapShown ? { x: snapShown.x, y: snapShown.y, kind: snapShown.type } : null,
          circle: arc,
          hideDraftPath: inArc,
          rays,
        },
        view,
      ),
    )
  }

  if (mode === 'edit' && activeSnap) {
    items.push(...draftDecorations({ points: [], snap: { x: activeSnap.x, y: activeSnap.y, kind: activeSnap.type } }, view))
  }

  if (selected?.kind === 'passage') {
    const st = (project.stations ?? []).find((s) => s.id === selected.stationId)
    const psg = (st?.passages ?? []).find((p) => p.id === selected.id)
    if (psg && nodeCount(psg.points) >= 2) {
      items.push(...draftDecorations({ points: psg.points }, view))
    }
  }

  return items
}

/** 构造画轨/画通道提交命令负载（从 `rail.js` 拆出，守住单文件 ≤650 行） */
export function buildRailCommitPayload(draft, { project, activeLineId, railLevel, railTracks, passageWidthM, passageSplitRatio }) {
  if (draft.kind === 'rail') {
    const line = lineMapOf(project).get(activeLineId)
    const smoothPoints = applyPortTangentHandles(draft.points, draft.startPort, draft.endPort)
    const mapPort = (p) =>
      p
        ? {
            stationId: p.stationId,
            unitId: p.unitId,
            lineId: p.lineId,
            end: p.end,
            ...(Number.isInteger(p.slotIndex) ? { slotIndex: p.slotIndex } : {}),
          }
        : null
    return {
      kind: 'rail',
      payload: {
        lineId: activeLineId,
        preset: line?.preset ?? 'metro',
        points: smoothPoints,
        closed: false,
        level: railLevel,
        tracks: draft.tracks === 1 ? 1 : railTracks,
        portAttach: draft.startPort || draft.endPort ? { start: mapPort(draft.startPort), end: mapPort(draft.endPort) } : undefined,
        trackAttach: draft.startTrack || draft.endTrack ? { start: draft.startTrack ?? null, end: draft.endTrack ?? null } : undefined,
      },
    }
  }
  const sb = draft.startBorder
  const eb = draft.endBorder
  const lineA = sb?.lineId ?? activeLineId
  const lineB = eb?.lineId ?? null
  const isTransfer = !!(eb && lineB && (eb.unitId !== sb?.unitId || lineB !== lineA))
  const attach = {
    start: sb?.type === 'unit-border' ? { unitId: sb.unitId, edge: sb.edge, sM: sb.sM, dM: sb.dM } : null,
    end: eb?.type === 'unit-border' ? { unitId: eb.unitId, edge: eb.edge, sM: eb.sM, dM: eb.dM } : null,
  }
  return {
    kind: 'passage',
    isTransfer,
    payload: {
      stationId: sb?.stationId ?? eb?.stationId ?? null,
      passage: {
        kind: isTransfer ? 'transfer' : 'exit',
        lineId: lineA,
        toLineId: isTransfer ? lineB : null,
        splitRatio: passageSplitRatio,
        widthM: passageWidthM,
        points: draft.points,
        attach: attach.start || attach.end ? attach : undefined,
      },
    },
  }
}
