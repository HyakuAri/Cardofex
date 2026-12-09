/**
 * l5-commands · 剪贴板粘贴落盘纯函数与命令（从 `clipboard.js` 拆出，守住单文件行数）
 *
 * 负责：2D 变换应用、全新 ID 分配与拓扑重映射（junction / pin / unitId / portAttach / trackAttach）、
 * 道路头碰头直接合并（`mergeRoads`）、轨道接站端挂接、通道贴边并入、以及 block 街区 POI 围合重测。
 */

import { createIds, nextId } from '../l0-model/ids.js'
import { nodeCount } from '../l0-model/nodes.js'
import { transformBundle } from './clipboard-slice.js'
import { settleBlockPois } from './poi-block-settle.js'
import { mergeRoads } from './road.js'

const STRIDE = 7

function cloneObj(v) {
  return v ? JSON.parse(JSON.stringify(v)) : v
}

/** 将新路指定端点精确对齐到目标端点（避免浮点舍入导致 mergeRoads 判定未重合） */
function snapRoadEndpointExact(road, endKey, targetPt) {
  const n = nodeCount(road.points)
  if (n < 2) return road
  const idx = endKey === 'start' ? 0 : n - 1
  const b = idx * STRIDE
  const dx = targetPt.x - road.points[b]
  const dy = targetPt.y - road.points[b + 1]
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return road
  const pts = road.points.slice()
  pts[b] = targetPt.x
  pts[b + 1] = targetPt.y
  pts[b + 3] += dx
  pts[b + 4] += dy
  pts[b + 5] += dx
  pts[b + 6] += dy
  return { ...road, points: pts }
}

/**
 * 将剪贴板包经变换后落盘到项目中（纯函数、1 步原子写入）。
 * @param {object} project
 * @param {object} bundle
 * @param {{ dx?:number, dy?:number, angleRad?:number }} [transform]
 * @param {{ snapDock?: object|null }} [options]
 */
export function pasteBundle(project, bundle, transform = {}, options = {}) {
  if (!project || !bundle) return { project, pastedEntries: [], count: 0, mergedRoads: 0 }
  const moved = transformBundle(bundle, transform)
  let ids = createIds(project)
  const allocId = (kind) => {
    const res = nextId(ids, kind)
    ids = res.ids
    return res.id
  }
  const pastedEntries = []

  // 1. 分配新道路
  const newRoadIds = []
  const newRoads = (moved.roads ?? []).map((r) => {
    const id = allocId('road')
    newRoadIds.push(id)
    pastedEntries.push({ type: 'feature', kind: 'road', id })
    return { ...cloneObj(r), id, locked: false }
  })

  // 2. 分配新车站（同时重分配 unitId 与 passageId 并重映射内部通道 attach.unitId）
  const newStationMeta = []
  let unitSeq = 1
  let psgSeq = 1
  for (const st of project.stations ?? []) {
    for (const u of st?.units ?? []) {
      const m = /_(\d+)$/.exec(String(u?.id ?? ''))
      if (m) unitSeq = Math.max(unitSeq, Number(m[1]) + 1)
    }
    for (const p of st?.passages ?? []) {
      const m = /_(\d+)$/.exec(String(p?.id ?? ''))
      if (m) psgSeq = Math.max(psgSeq, Number(m[1]) + 1)
    }
  }
  const newStations = (moved.stations ?? []).map((st) => {
    const id = allocId('station')
    const unitIdMap = new Map()
    const unitIds = []
    const units = (st.units ?? []).map((u) => {
      const newUid = `unit_${unitSeq++}`
      if (u.id) unitIdMap.set(u.id, newUid)
      unitIds.push(newUid)
      return { ...cloneObj(u), id: newUid }
    })
    const passages = (st.passages ?? []).map((p) => {
      const newPid = `psg_${psgSeq++}`
      const copy = { ...cloneObj(p), id: newPid }
      if (copy.attach) {
        const mapSide = (side) => {
          if (!side) return null
          const mapped = unitIdMap.get(side.unitId)
          return mapped ? { ...side, unitId: mapped } : null
        }
        const s = mapSide(copy.attach.start)
        const e = mapSide(copy.attach.end)
        if (s || e) copy.attach = { start: s, end: e }
        else delete copy.attach
      }
      return copy
    })
    newStationMeta.push({ stationId: id, unitIds })
    pastedEntries.push({ type: 'feature', kind: 'station', id })
    return { ...cloneObj(st), id, units, passages, locked: false }
  })

  // 3. 分配新轨道（重映射内部 portAttach / trackAttach）
  const newRailIds = (moved.rails ?? []).map(() => allocId('rail'))
  const newRails = (moved.rails ?? []).map((r, idx) => {
    const id = newRailIds[idx]
    const copy = { ...cloneObj(r), id, locked: false }
    if (copy.portAttach) {
      const remapPA = (pa) => {
        if (!pa || pa._bundleStationIdx === undefined) return null
        const stInfo = newStationMeta[pa._bundleStationIdx]
        const uid = stInfo?.unitIds[pa._bundleUnitIdx]
        if (!stInfo || !uid) return null
        const out = { ...pa, stationId: stInfo.stationId, unitId: uid }
        delete out._bundleStationIdx
        delete out._bundleUnitIdx
        return out
      }
      const s = remapPA(copy.portAttach.start)
      const e = remapPA(copy.portAttach.end)
      if (s || e) copy.portAttach = { start: s, end: e }
      else delete copy.portAttach
    }
    if (copy.trackAttach) {
      const remapTA = (ta) => {
        if (!ta || ta._bundleRailIdx === undefined) return null
        const targetId = newRailIds[ta._bundleRailIdx]
        if (!targetId) return null
        return { railId: targetId, side: ta.side }
      }
      const s = remapTA(copy.trackAttach.start)
      const e = remapTA(copy.trackAttach.end)
      if (s || e) copy.trackAttach = { start: s, end: e }
      else delete copy.trackAttach
    }
    pastedEntries.push({ type: 'feature', kind: 'rail', id })
    return copy
  })

  // 4. 分配新地块
  const newRegions = (moved.regions ?? []).map((reg) => {
    const id = allocId('region')
    pastedEntries.push({ type: 'feature', kind: 'region', id })
    return { ...cloneObj(reg), id, locked: false }
  })

  // 5. 分配新 POI
  const pastedBlockPoiIds = new Set()
  const newPois = (moved.pois ?? []).map((poi) => {
    const id = allocId('poi')
    if (poi.area?.mode === 'block') pastedBlockPoiIds.add(id)
    pastedEntries.push({ type: 'feature', kind: 'poi', id })
    return { ...cloneObj(poi), id, locked: false }
  })

  // 6. 分配新文字
  const newTexts = (moved.texts ?? []).map((t) => {
    const id = allocId('text')
    pastedEntries.push({ type: 'feature', kind: 'text', id })
    return { ...cloneObj(t), id, locked: false }
  })

  // 7. 内部路口 junctions 与图钉 pins
  const newJunctions = (bundle.junctions ?? [])
    .map((j) => {
      const members = (j.members ?? [])
        .map((m) => (newRoadIds[m.bundleRoadIdx] ? { road: newRoadIds[m.bundleRoadIdx], node: m.node } : null))
        .filter(Boolean)
      return members.length >= 2 ? { id: allocId('junction'), members } : null
    })
    .filter(Boolean)

  const newPins = (bundle.pins ?? [])
    .map((p) => {
      const members = (p.members ?? [])
        .map((m) => (newRoadIds[m.bundleRoadIdx] ? { road: newRoadIds[m.bundleRoadIdx], node: m.node } : null))
        .filter(Boolean)
      return members.length >= 2 ? { id: allocId('pin'), members } : null
    })
    .filter(Boolean)

  // 8. 独立通道落盘
  let stationsAfterStandalone = [...(project.stations ?? []), ...newStations]
  const dock = options.snapDock ?? null
  if (moved.standalonePassages?.length) {
    const targetStationId =
      dock?.type === 'passage-border' && dock.stationId
        ? dock.stationId
        : stationsAfterStandalone[0]?.id ?? null
    if (targetStationId) {
      const added = moved.standalonePassages.map((psg, i) => {
        const copy = { ...cloneObj(psg), id: `psg_${psgSeq++}` }
        if (i === 0 && dock?.type === 'passage-border' && dock.attach) {
          copy.attach = {
            start: dock.pastedEnd === 'start' ? dock.attach : null,
            end: dock.pastedEnd === 'end' ? dock.attach : null,
          }
        }
        return copy
      })
      stationsAfterStandalone = stationsAfterStandalone.map((st) =>
        st && st.id === targetStationId ? { ...st, passages: [...(st.passages ?? []), ...added] } : st,
      )
      pastedEntries.push({ type: 'feature', kind: 'station', id: targetStationId })
    }
  }

  // 9. 轨道吸附站端挂接
  if (dock?.type === 'station-port' && Number.isInteger(dock.pastedIndex) && newRails[dock.pastedIndex]) {
    const rail = newRails[dock.pastedIndex]
    const side = dock.pastedEnd === 'start' ? 'start' : 'end'
    const existingPA = rail.portAttach ? { ...rail.portAttach } : { start: null, end: null }
    existingPA[side] = {
      stationId: dock.stationId,
      unitId: dock.unitId,
      lineId: dock.lineId || rail.lineId || '',
      end: dock.portEnd === 'start' ? 'start' : 'end',
      ...(Number.isInteger(dock.slotIndex) ? { slotIndex: dock.slotIndex } : {}),
    }
    rail.portAttach = existingPA
  }

  // 10. 道路头碰头精确贴齐准备
  let mergePair = null
  if (dock?.type === 'road-endpoint' && Number.isInteger(dock.pastedIndex) && newRoads[dock.pastedIndex]) {
    const targetRoad = (project.roads ?? []).find((r) => r?.id === dock.targetRoadId)
    if (targetRoad && !targetRoad.closed && !newRoads[dock.pastedIndex].closed && dock.targetPoint) {
      newRoads[dock.pastedIndex] = snapRoadEndpointExact(newRoads[dock.pastedIndex], dock.pastedEnd, dock.targetPoint)
      mergePair = { targetRoadId: targetRoad.id, pastedRoadId: newRoads[dock.pastedIndex].id }
    }
  }

  let nextProject = {
    ...project,
    roads: [...(project.roads ?? []), ...newRoads],
    rails: [...(project.rails ?? []), ...newRails],
    regions: [...(project.regions ?? []), ...newRegions],
    stations: stationsAfterStandalone,
    pois: [...(project.pois ?? []), ...newPois],
    texts: [...(project.texts ?? []), ...newTexts],
    junctions: [...(project.junctions ?? []), ...newJunctions],
    pins: [...(project.pins ?? []), ...newPins],
  }

  // 11. 道路头碰头直接合并
  let mergedRoads = 0
  if (mergePair) {
    const merged = mergeRoads(nextProject, mergePair.targetRoadId, mergePair.pastedRoadId)
    if (merged !== nextProject) {
      nextProject = merged
      mergedRoads = 1
      const aliveIds = new Set((nextProject.roads ?? []).map((r) => r?.id))
      const survivor = aliveIds.has(mergePair.targetRoadId) ? mergePair.targetRoadId : mergePair.pastedRoadId
      for (let i = 0; i < pastedEntries.length; i++) {
        if (pastedEntries[i].kind === 'road' && pastedEntries[i].id === mergePair.pastedRoadId) {
          pastedEntries[i] = { type: 'feature', kind: 'road', id: survivor }
        }
      }
    }
  }

  // 12. 对刚落盘的 block 街区 POI 立即重测围合
  if (pastedBlockPoiIds.size) {
    nextProject = settleBlockPois(nextProject, { poiIds: pastedBlockPoiIds }).project
  }

  return { project: nextProject, pastedEntries, count: pastedEntries.length, mergedRoads }
}

export function pasteBundleCommand(bundle, transform = {}, options = {}) {
  let meta = null
  const total =
    (bundle?.roads?.length ?? 0) +
    (bundle?.rails?.length ?? 0) +
    (bundle?.regions?.length ?? 0) +
    (bundle?.stations?.length ?? 0) +
    (bundle?.standalonePassages?.length ?? 0) +
    (bundle?.pois?.length ?? 0) +
    (bundle?.texts?.length ?? 0)
  return {
    id: 'clipboard.paste',
    label: total > 1 ? `粘贴 ${total} 个要素` : '粘贴',
    apply(project) {
      meta = pasteBundle(project, bundle, transform, options)
      return meta.project
    },
    result: () => meta,
  }
}
