/**
 * l5-commands · 自定义手绘 POI 范围（`poi.area.mode === 'draw'`）子级编辑命令
 *
 * 通过轻量适配器直接复用 `region.js` 与 `region-split.js` 的全部纯函数几何逻辑，
 * 保证自定义 POI 范围拥有与地块 100% 一致的节点拖动、贝塞尔手柄、C/S 切换、插点/删点、删环与 Ctrl+Alt 拆分能力。
 */

import { flatten } from '../l0-geom/bezier.js'
import { visualCenterOfRing } from '../l0-geom/block-trace.js'
import { roundCoord } from '../l0-geom/vector.js'
import { createIds, nextId } from '../l0-model/ids.js'
import { nodeCount } from '../l0-model/nodes.js'
import {
  deleteRegionRing,
  insertRegionPoint,
  removeRegionPoints,
  setRegionNodeHandles,
  setRegionNodeType,
} from './region.js'
import { splitRegionBySegments, splitRegionRing } from './region-split.js'

const STRIDE = 7

/** 判断 POI 是否拥有可编辑的手绘自定义范围（block 动态街区填充不开放子级手改） */
export function isEditablePoiArea(poi) {
  return !!(poi && poi.area && poi.area.mode !== 'block' && Array.isArray(poi.area.points) && poi.area.points.length >= 21)
}

function toSyntheticRegion(poi) {
  return {
    id: poi.id,
    type: 'custom',
    z: 0,
    points: poi.area.points.slice(),
    ...(Array.isArray(poi.area.pieces) && poi.area.pieces.length ? { pieces: poi.area.pieces.map((p) => p.slice()) } : {}),
    ...(Array.isArray(poi.area.holes) && poi.area.holes.length
      ? { holes: poi.area.holes.map((list) => (Array.isArray(list) ? list.map((h) => h.slice()) : [])) }
      : {}),
    fill: poi.area.fill || '#FFFFFF',
    opacity: poi.area.opacity ?? 0.82,
    visible: poi.visible !== false,
    locked: poi.locked === true,
    name: poi.label || '',
  }
}

function areaFromRegion(reg, baseArea) {
  if (!reg || !Array.isArray(reg.points) || reg.points.length < 21) return null
  const next = {
    mode: 'draw',
    points: reg.points.slice(),
    ...(Array.isArray(reg.pieces) && reg.pieces.length ? { pieces: reg.pieces.map((p) => p.slice()) } : {}),
    ...(Array.isArray(reg.holes) && reg.holes.some((l) => Array.isArray(l) && l.length)
      ? { holes: reg.holes.map((l) => (Array.isArray(l) ? l.map((h) => h.slice()) : [])) }
      : {}),
    ...(baseArea?.fill ? { fill: baseArea.fill } : {}),
    ...(Number.isFinite(Number(baseArea?.opacity)) ? { opacity: Number(baseArea.opacity) } : {}),
  }
  return next
}

function applySingleViaRegion(project, poiId, fn) {
  const pois = Array.isArray(project?.pois) ? project.pois : []
  const idx = pois.findIndex((p) => p?.id === poiId)
  if (idx < 0) return project
  const poi = pois[idx]
  if (!isEditablePoiArea(poi) || poi.locked === true) return project
  const syn = toSyntheticRegion(poi)
  const synProject = { regions: [syn] }
  const nextSynProject = fn(synProject, poiId)
  if (!nextSynProject || nextSynProject === synProject) return project
  const kept = (nextSynProject.regions ?? []).find((r) => r?.id === poiId) ?? null
  const nextArea = areaFromRegion(kept, poi.area)
  const nextPoi = { ...poi }
  if (nextArea) nextPoi.area = nextArea
  else delete nextPoi.area
  const nextPois = pois.slice()
  nextPois[idx] = nextPoi
  return { ...project, pois: nextPois }
}

function centerOfRingPoints(points) {
  const flat = flatten(points, { closed: true, tolerance: 0.001 })
  if (flat.length < 3) return { x: roundCoord(points[0] || 0), y: roundCoord(points[1] || 0) }
  return visualCenterOfRing(flat.map((p) => [p.x, p.y]))
}

function applySplitViaRegion(project, poiId, fn) {
  const pois = Array.isArray(project?.pois) ? project.pois : []
  const idx = pois.findIndex((p) => p?.id === poiId)
  if (idx < 0) return { project, ok: false, reason: 'missing' }
  const poi = pois[idx]
  if (!isEditablePoiArea(poi) || poi.locked === true) return { project, ok: false, reason: 'locked' }
  const syn = toSyntheticRegion(poi)
  const outcome = fn({ regions: [syn] }, poiId)
  if (!outcome?.ok) return { project, ok: false, reason: outcome?.reason ?? 'invalid' }

  const outRegions = outcome.project?.regions ?? []
  const keepReg = outRegions.find((r) => r?.id === outcome.keepId) ?? outRegions[0] ?? null
  const newReg = outRegions.find((r) => r?.id === outcome.newId) ?? null
  if (!keepReg || !newReg) return { project, ok: false, reason: 'invalid' }

  const keepArea = areaFromRegion(keepReg, poi.area)
  const newArea = areaFromRegion(newReg, poi.area)
  if (!keepArea || !newArea) return { project, ok: false, reason: 'invalid' }

  const newId = nextId(createIds(project), 'poi').id
  const newCenter = centerOfRingPoints(newArea.points)
  const newPoi = {
    ...poi,
    id: newId,
    x: roundCoord(newCenter.x),
    y: roundCoord(newCenter.y),
    area: newArea,
    locked: false,
  }
  const keepPoi = { ...poi, area: keepArea }
  const nextPois = pois.slice()
  nextPois[idx] = keepPoi
  nextPois.splice(idx + 1, 0, newPoi)
  return {
    project: { ...project, pois: nextPois },
    ok: true,
    mode: outcome.mode,
    keepId: keepPoi.id,
    newId,
    droppedHoles: outcome.droppedHoles ?? 0,
  }
}

/** 平移手绘 POI 范围的若干指定节点（保持手柄相对位置不变） */
export function movePoiAreaNodes(project, entries, dx, dy) {
  if (!Array.isArray(entries) || !entries.length) return project
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return project
  const byPoi = new Map()
  for (const e of entries) {
    if (!e || e.kind !== 'poi' || !e.id) continue
    const list = byPoi.get(e.id) ?? []
    list.push(e)
    byPoi.set(e.id, list)
  }
  if (!byPoi.size) return project

  let changed = false
  const nextPois = (project?.pois ?? []).map((poi) => {
    if (!poi || !byPoi.has(poi.id) || !isEditablePoiArea(poi) || poi.locked === true) return poi
    const list = byPoi.get(poi.id)
    const area = {
      ...poi.area,
      points: poi.area.points.slice(),
      ...(Array.isArray(poi.area.pieces) ? { pieces: poi.area.pieces.map((p) => p.slice()) } : {}),
      ...(Array.isArray(poi.area.holes)
        ? { holes: poi.area.holes.map((hl) => (Array.isArray(hl) ? hl.map((h) => h.slice()) : [])) }
        : {}),
    }
    const movedKeys = new Set()
    for (const e of list) {
      const ring = Number.isInteger(e.ring) ? e.ring : 0
      const hole = e.hole !== undefined && e.hole !== null ? e.hole : null
      const pts =
        hole !== null ? area.holes?.[ring]?.[hole] : ring === 0 ? area.points : area.pieces?.[ring - 1]
      if (!Array.isArray(pts)) continue
      const n = nodeCount(pts)
      if (!Number.isInteger(e.node) || e.node < 0 || e.node >= n) continue
      const k = `${ring}|${hole ?? ''}|${e.node}`
      if (movedKeys.has(k)) continue
      movedKeys.add(k)
      const b = e.node * STRIDE
      pts[b] += dx
      pts[b + 1] += dy
      pts[b + 3] += dx
      pts[b + 4] += dy
      pts[b + 5] += dx
      pts[b + 6] += dy
      changed = true
    }
    return { ...poi, area }
  })
  return changed ? { ...project, pois: nextPois } : project
}

export function movePoiAreaNodesCommand(entries, dx, dy) {
  return { id: 'poi.area.move-nodes', label: '移动 POI 范围节点', apply: (p) => movePoiAreaNodes(p, entries, dx, dy) }
}

export function insertPoiAreaPointCommand(poiId, target, segment, t) {
  return {
    id: 'poi.area.insert',
    label: 'POI 范围插点',
    apply: (p) => applySingleViaRegion(p, poiId, (sp, id) => insertRegionPoint(sp, id, target, segment, t)),
  }
}

export function removePoiAreaPointsCommand(poiId, target, indices) {
  return {
    id: 'poi.area.remove-points',
    label: '删 POI 范围节点',
    apply: (p) => applySingleViaRegion(p, poiId, (sp, id) => removeRegionPoints(sp, id, target, indices)),
  }
}

export function setPoiAreaNodeHandlesCommand(poiId, target, index, handles) {
  return {
    id: 'poi.area.handles',
    label: '调 POI 范围手柄',
    apply: (p) => applySingleViaRegion(p, poiId, (sp, id) => setRegionNodeHandles(sp, id, target, index, handles)),
  }
}

export function setPoiAreaNodeTypeCommand(poiId, target, index, type) {
  return {
    id: 'poi.area.node-type',
    label: type === 'corner' ? 'POI 范围节点转角点' : 'POI 范围节点转平滑',
    apply: (p) => applySingleViaRegion(p, poiId, (sp, id) => setRegionNodeType(sp, id, target, index, type)),
  }
}

export function deletePoiAreaRingCommand(poiId, target) {
  return {
    id: 'poi.area.delete-ring',
    label: '删 POI 范围环',
    apply: (p) => applySingleViaRegion(p, poiId, (sp, id) => deleteRegionRing(sp, id, target)),
  }
}

export function splitPoiAreaRingCommand(poiId, target) {
  let meta = null
  return {
    id: 'poi.area.split-ring',
    label: '拆分 POI 范围环',
    apply(p) {
      meta = applySplitViaRegion(p, poiId, (sp, id) => splitRegionRing(sp, id, target))
      return meta.project
    },
    result: () => meta,
  }
}

export function splitPoiAreaSegmentsCommand(poiId, target, segments) {
  let meta = null
  return {
    id: 'poi.area.split-segments',
    label: '拆分 POI 范围',
    apply(p) {
      meta = applySplitViaRegion(p, poiId, (sp, id) => splitRegionBySegments(sp, id, target, segments))
      return meta.project
    },
    result: () => meta,
  }
}

export const POI_AREA_COMMANDS = Object.freeze({
  movePoiAreaNodes: movePoiAreaNodesCommand,
  insertPoiAreaPoint: insertPoiAreaPointCommand,
  removePoiAreaPoints: removePoiAreaPointsCommand,
  setPoiAreaNodeHandles: setPoiAreaNodeHandlesCommand,
  setPoiAreaNodeType: setPoiAreaNodeTypeCommand,
  deletePoiAreaRing: deletePoiAreaRingCommand,
  splitPoiAreaRing: splitPoiAreaRingCommand,
  splitPoiAreaSegments: splitPoiAreaSegmentsCommand,
})
