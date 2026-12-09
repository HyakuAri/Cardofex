/**
 * l5-commands · 轨交逻辑线路、积木站体、伪道路通道与轨道命令（D55）
 *
 * 全部纯函数不可变命令（不改入参 `project`，直接兼容 `createStore` 事务与撤销栈）：
 * - `ensureTransitLine`：metro 颜色+名字唯一，rail/air 名字唯一；
 * - `addStationUnit` / `updateStationUnit`（移动/旋转/改长/改曲率自动同步已接轨道端点）；
 * - `addPassage` / `movePassageNode` / `updatePassage`（独立中线节点编辑，不销毁线条）；
 * - `commitRail` / `updateRail` / `deleteRailEntity`。
 */

import { roundCoord } from '../l0-geom/vector.js'
import { DEFAULT_RAIL_SPACING_M, derivePlatformColor, inspectStationSlots, railPreset, stationConsist } from '../l0-model/catalog.js'
import { nodeCount } from '../l0-model/nodes.js'
import { computeUnitPorts, unitPointAt } from '../l1-derive/station-unit.js'
import { healRailsAfterDeletingUnits, insertStationIntoRail } from './rail-insert.js'

const STRIDE = 7

function nextId(list, prefix) {
  let max = 0
  const re = new RegExp(`^${prefix}_(\\d+)$`)
  for (const item of list ?? []) {
    const m = re.exec(String(item?.id ?? ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}_${max + 1}`
}

function normHex(c) {
  return typeof c === 'string' ? c.trim().toUpperCase() : ''
}

/**
 * 逻辑线路增改（D55.2 唯一性：metro 颜色与名字唯一；rail / air 仅名字唯一）。
 */
export function upsertTransitLine(project, spec) {
  const lines = Array.isArray(project?.transitLines) ? project.transitLines : []
  const preset = ['metro', 'rail', 'air'].includes(spec?.preset) ? spec.preset : 'metro'
  const base = railPreset(preset)
  const color = spec?.color || (preset === 'rail' ? base.stroke : base.fill)
  const name = (spec?.name || '').trim() || `${base.name} ${lines.length + 1} 号线`

  // 若指定了 id → 原位更新（校验不撞名 / metro 不撞色；切类别同步联动已绘轨道）
  if (spec?.id && lines.some((l) => l.id === spec.id)) {
    const prevLine = lines.find((l) => l.id === spec.id)
    const clash = lines.find(
      (l) =>
        l.id !== spec.id &&
        l.preset === preset &&
        (l.name === name || (preset === 'metro' && normHex(l.color) === normHex(color))),
    )
    if (clash) return project
    const nextLines = lines.map((l) => {
      if (l.id !== spec.id) return l
      const updated = {
        ...l,
        preset,
        name,
        color,
        platformColor: spec.platformColor || derivePlatformColor(color),
        width: Number.isFinite(Number(spec.width)) ? Number(spec.width) : l.width,
      }
      if (preset === 'air') updated.dash = Array.isArray(spec.dash) ? spec.dash : l.dash ?? [12, 8]
      else delete updated.dash
      return updated
    })
    let nextRails = project.rails
    if (prevLine && prevLine.preset !== preset && Array.isArray(project.rails)) {
      nextRails = project.rails.map((r) => {
        if (!r || r.lineId !== spec.id) return r
        const copy = { ...r, preset }
        if (preset === 'air') {
          copy.tracks = 1
          copy.spacing = 0
          delete copy.portAttach
          delete copy.trackAttach
        } else if (prevLine.preset === 'air') {
          copy.spacing = copy.spacing > 0 ? copy.spacing : DEFAULT_RAIL_SPACING_M
        }
        return copy
      })
    }
    return { ...project, transitLines: nextLines, ...(nextRails !== project.rails ? { rails: nextRails } : {}) }
  }

  // 新增：metro 按颜色或名字复用既有线；rail / air 按名字复用
  const existing = lines.find(
    (l) => l.preset === preset && (l.name === name || (preset === 'metro' && normHex(l.color) === normHex(color))),
  )
  if (existing) return project

  const line = {
    id: nextId(lines, 'line'),
    preset,
    name,
    color,
    platformColor: spec?.platformColor || derivePlatformColor(color),
    width: Number.isFinite(Number(spec?.width)) ? Number(spec.width) : base.width,
    ...(preset === 'air' ? { dash: Array.isArray(spec?.dash) ? spec.dash : [...(base.dash ?? [12, 8])] } : {}),
  }
  return { ...project, transitLines: [...lines, line] }
}

export function upsertTransitLineCommand(spec) {
  return { id: 'rail.upsert-line', label: '更新逻辑线路', apply: (p) => upsertTransitLine(p, spec) }
}

/** 删除一条逻辑线路（至少保留 1 条时使用，或空表后重新添加） */
export function deleteTransitLine(project, lineId) {
  const lines = Array.isArray(project?.transitLines) ? project.transitLines : []
  if (!lineId || !lines.some((l) => l.id === lineId)) return project
  return { ...project, transitLines: lines.filter((l) => l.id !== lineId) }
}

export function deleteTransitLineCommand(lineId) {
  return { id: 'rail.delete-line', label: '删除逻辑线路', apply: (p) => deleteTransitLine(p, lineId) }
}

/** 同步所有接入指定 `unit` 的轨道端点坐标（移动/旋转/改站长/改曲率时不断开） */
function syncConnectedRailPorts(project, stationId, unit) {
  const rails = project?.rails ?? []
  if (!rails.length) return project
  const lineById = new Map((project.transitLines ?? []).map((l) => [l.id, l]))
  const { linePorts, slotPorts } = computeUnitPorts(unit, lineById, stationId)
  const findPort = (ref) => {
    if (!ref || ref.unitId !== unit.id) return null
    if (Number.isInteger(ref.slotIndex)) {
      return slotPorts.find((p) => p.slotIndex === ref.slotIndex && p.end === ref.end) ?? null
    }
    return linePorts.find((p) => p.lineId === ref.lineId && p.end === ref.end) ?? null
  }

  let changed = false
  const nextRails = rails.map((r) => {
    const ps = findPort(r.portAttach?.start)
    const pe = findPort(r.portAttach?.end)
    if (!ps && !pe) return r
    const pts = r.points.slice()
    const n = nodeCount(pts)
    if (n < 2) return r
    const moveEnd = (idx, target) => {
      const k = idx * STRIDE
      const dx = roundCoord(target.x) - pts[k]
      const dy = roundCoord(target.y) - pts[k + 1]
      pts[k] = roundCoord(target.x)
      pts[k + 1] = roundCoord(target.y)
      pts[k + 3] = roundCoord(pts[k + 3] + dx)
      pts[k + 4] = roundCoord(pts[k + 4] + dy)
      pts[k + 5] = roundCoord(pts[k + 5] + dx)
      pts[k + 6] = roundCoord(pts[k + 6] + dy)
    }
    if (ps) moveEnd(0, ps)
    if (pe) moveEnd(n - 1, pe)
    changed = true
    return { ...r, points: pts }
  })
  return changed ? { ...project, rails: nextRails } : project
}

/**
 * 放置一座积木站体（`stationId` 指定时并入既有换乘站，否则新建车站；支持 `attachRail` 轨道末端头接自动绑 `portAttach`）。
 */
export function addStationUnit(project, { stationId = null, name = '', unit, attachRail = null, splitRail = null } = {}) {
  const checked = inspectStationSlots(unit?.slots)
  if (!checked.slots.length) return project
  const stations = Array.isArray(project?.stations) ? project.stations : []
  const allUnits = stations.flatMap((s) => s.units ?? [])
  const consist = unit.consist || '6B'
  const cSpec = stationConsist(consist)
  const isDepot = unit?.kind === 'depot'
  const built = {
    id: unit.id || nextId(allUnits, 'unit'),
    ...(isDepot ? { kind: 'depot' } : {}),
    x: roundCoord(Number(unit.x) || 0),
    y: roundCoord(Number(unit.y) || 0),
    angle: Number.isFinite(Number(unit.angle)) ? Number(unit.angle) : 0,
    consist,
    lengthM: Math.max(20, Math.min(1200, Number(unit.lengthM) || cSpec.lengthM)),
    curveRadiusM: Math.abs(Number(unit.curveRadiusM) || 0) >= 50 ? Number(unit.curveRadiusM) : 0,
    slots: checked.slots,
  }

  let targetStId
  let nextProject
  if (stationId && stations.some((s) => s.id === stationId)) {
    targetStId = stationId
    nextProject = {
      ...project,
      stations: stations.map((s) => (s.id === stationId ? { ...s, units: [...(s.units ?? []), built] } : s)),
    }
  } else {
    targetStId = nextId(stations, 'station')
    const stName = name.trim() || `${isDepot ? '停车场' : '新站'} ${stations.length + 1}`
    nextProject = {
      ...project,
      stations: [...stations, { id: targetStId, name: stName, units: [built], passages: [], visible: true, locked: false }],
    }
  }

  if (attachRail?.railId && (attachRail.railEnd === 'start' || attachRail.railEnd === 'end')) {
    const portRef = {
      stationId: targetStId,
      unitId: built.id,
      lineId: attachRail.lineId || 'line_1',
      end: 'start',
      ...(Number.isInteger(attachRail.slotIndex) ? { slotIndex: attachRail.slotIndex } : {}),
    }
    const nextRails = (nextProject.rails ?? []).map((r) => {
      if (r.id !== attachRail.railId) return r
      const prevAttach = { start: r.portAttach?.start ?? null, end: r.portAttach?.end ?? null }
      prevAttach[attachRail.railEnd] = portRef
      return { ...r, portAttach: prevAttach }
    })
    nextProject = syncConnectedRailPorts({ ...nextProject, rails: nextRails }, targetStId, built)
  } else if (splitRail?.railId) {
    nextProject = insertStationIntoRail(nextProject, {
      stationId: targetStId,
      unit: built,
      railId: splitRail.railId,
      segment: splitRail.segment,
      t: splitRail.t,
      nextIdFn: nextId,
    })
  }
  return nextProject
}

export function addStationUnitCommand(payload) {
  return { id: 'rail.add-station-unit', label: '放置积木站体', apply: (p) => addStationUnit(p, payload) }
}

/** 移动/旋转站体时同步关联的出入口通道（整条随行）与换乘通道（绑定端点随行） */
function syncConnectedPassages(project, prevUnit, nextUnit) {
  if (!prevUnit || !nextUnit) return project
  const dx = nextUnit.x - prevUnit.x
  const dy = nextUnit.y - prevUnit.y
  const dAng = (Number(nextUnit.angle) || 0) - (Number(prevUnit.angle) || 0)
  const cos = Math.cos(dAng)
  const sin = Math.sin(dAng)
  const transformPt = (x, y) => {
    const rx = x - prevUnit.x
    const ry = y - prevUnit.y
    return {
      x: roundCoord(nextUnit.x + rx * cos - ry * sin),
      y: roundCoord(nextUnit.y + rx * sin + ry * cos),
    }
  }

  let changed = false
  const nextStations = (project.stations ?? []).map((st) => {
    const passages = st.passages ?? []
    if (!passages.length) return st
    let stChanged = false
    const nextPassages = passages.map((psg) => {
      const aStart = psg.attach?.start?.unitId === nextUnit.id ? psg.attach.start : null
      const aEnd = psg.attach?.end?.unitId === nextUnit.id ? psg.attach.end : null
      if (!aStart && !aEnd) return psg

      const pts = psg.points.slice()
      const n = nodeCount(pts)
      if (n < 2) return psg

      const rigidFollow = (aStart && !psg.attach?.end) || (aEnd && !psg.attach?.start)
      if (rigidFollow) {
        // 出入口通道：整条通道随站体刚体平移/旋转，且起点精确贴合新边框
        for (let i = 0; i < n; i++) {
          const k = i * STRIDE
          const p = transformPt(pts[k], pts[k + 1])
          const pi = transformPt(pts[k + 3], pts[k + 4])
          const po = transformPt(pts[k + 5], pts[k + 6])
          pts[k] = p.x
          pts[k + 1] = p.y
          pts[k + 3] = pi.x
          pts[k + 4] = pi.y
          pts[k + 5] = po.x
          pts[k + 6] = po.y
        }
      }
      const snapEnd = (att, idx) => {
        const target = unitPointAt(nextUnit, att.sM, att.dM)
        const k = idx * STRIDE
        const sx = roundCoord(target.x) - pts[k]
        const sy = roundCoord(target.y) - pts[k + 1]
        pts[k] = roundCoord(target.x)
        pts[k + 1] = roundCoord(target.y)
        pts[k + 3] = roundCoord(pts[k + 3] + sx)
        pts[k + 4] = roundCoord(pts[k + 4] + sy)
        pts[k + 5] = roundCoord(pts[k + 5] + sx)
        pts[k + 6] = roundCoord(pts[k + 6] + sy)
      }
      if (aStart) snapEnd(aStart, 0)
      if (aEnd) snapEnd(aEnd, n - 1)
      stChanged = true
      changed = true
      return { ...psg, points: pts }
    })
    return stChanged ? { ...st, passages: nextPassages } : st
  })
  return changed ? { ...project, stations: nextStations } : project
}

/** 更新站体参数（位置/角度/站长/曲率/槽位/站名），并同步已接入轨道端点与关联通道 */
export function updateStationUnit(project, stationId, unitId, patch = {}) {
  const stations = Array.isArray(project?.stations) ? project.stations : []
  let prevUnit = null
  let updatedUnit = null
  const nextStations = stations.map((st) => {
    if (st.id !== stationId) return st
    const nextUnits = (st.units ?? []).map((u) => {
      if (u.id !== unitId) return u
      prevUnit = u
      const next = { ...u }
      if (Number.isFinite(Number(patch.x))) next.x = roundCoord(Number(patch.x))
      if (Number.isFinite(Number(patch.y))) next.y = roundCoord(Number(patch.y))
      if (Number.isFinite(Number(patch.angle))) next.angle = Number(patch.angle)
      if (typeof patch.consist === 'string') next.consist = patch.consist
      if (Number.isFinite(Number(patch.lengthM))) next.lengthM = Math.max(20, Math.min(1200, Number(patch.lengthM)))
      if (patch.kind === 'depot') next.kind = 'depot'
      else if (patch.kind === 'station') delete next.kind
      if (patch.curveRadiusM !== undefined) {
        const r = Number(patch.curveRadiusM) || 0
        next.curveRadiusM = Math.abs(r) >= 50 ? Math.max(-50000, Math.min(50000, r)) : 0
      }
      if (Array.isArray(patch.slots)) {
        const checked = inspectStationSlots(patch.slots)
        if (checked.slots.length) next.slots = checked.slots
      }
      updatedUnit = next
      return next
    })
    return {
      ...st,
      ...(typeof patch.stationName === 'string' ? { name: patch.stationName.trim() } : {}),
      units: nextUnits,
    }
  })
  if (!updatedUnit) return project
  let working = syncConnectedRailPorts({ ...project, stations: nextStations }, stationId, updatedUnit)
  working = syncConnectedPassages(working, prevUnit, updatedUnit)
  return working
}

export function updateStationUnitCommand(stationId, unitId, patch) {
  return { id: 'rail.update-station-unit', label: '编辑站体', apply: (p) => updateStationUnit(p, stationId, unitId, patch) }
}

/** 添加伪道路通道（出入口通道 / 换乘通道） */
export function addPassage(project, { stationId = null, passage } = {}) {
  if (!passage || nodeCount(passage.points) < 2) return project
  const stations = Array.isArray(project?.stations) ? project.stations : []
  const allPsg = stations.flatMap((s) => s.passages ?? [])
  const kind = passage.kind === 'transfer' ? 'transfer' : 'exit'
  const built = {
    id: passage.id || nextId(allPsg, 'psg'),
    name: typeof passage.name === 'string' ? passage.name.trim() : '',
    kind,
    lineId: passage.lineId || 'line_1',
    toLineId: kind === 'transfer' ? (passage.toLineId || null) : null,
    splitRatio: Math.max(0.05, Math.min(0.95, Number(passage.splitRatio ?? 0.5))),
    widthM: Math.max(2, Math.min(40, Number(passage.widthM) || (kind === 'transfer' ? 8 : 5))),
    points: passage.points.slice(),
    ...(passage.attach && (passage.attach.start || passage.attach.end) ? { attach: passage.attach } : {}),
  }

  let targetId = stationId && stations.some((s) => s.id === stationId) ? stationId : null
  if (!targetId && stations.length) {
    // 找距离通道起点最近的车站归属
    const sx = built.points[0]
    const sy = built.points[1]
    let bestD = Infinity
    for (const s of stations) {
      for (const u of s.units ?? []) {
        const d = Math.hypot(u.x - sx, u.y - sy)
        if (d < bestD) {
          bestD = d
          targetId = s.id
        }
      }
    }
  }
  if (!targetId) {
    const stId = nextId(stations, 'station')
    return {
      ...project,
      stations: [...stations, { id: stId, name: '', units: [], passages: [built], visible: true, locked: false }],
    }
  }
  return {
    ...project,
    stations: stations.map((s) => (s.id === targetId ? { ...s, passages: [...(s.passages ?? []), built] } : s)),
  }
}

export function addPassageCommand(payload) {
  return { id: 'rail.add-passage', label: '添加站内通道', apply: (p) => addPassage(p, payload) }
}

/** 拖动伪道路通道的单个中线节点（保留独立可编辑线条，并支持端点重吸/脱附更新 `attach`） */
export function movePassageNode(project, stationId, passageId, nodeIndex, worldPt, attachPatch = null) {
  const stations = Array.isArray(project?.stations) ? project.stations : []
  let changed = false
  const nextStations = stations.map((st) => {
    if (st.id !== stationId) return st
    const nextPassages = (st.passages ?? []).map((psg) => {
      if (psg.id !== passageId) return psg
      const n = nodeCount(psg.points)
      if (nodeIndex < 0 || nodeIndex >= n) return psg
      const pts = psg.points.slice()
      const k = nodeIndex * STRIDE
      const nx = roundCoord(Number(worldPt.x))
      const ny = roundCoord(Number(worldPt.y))
      const dx = nx - pts[k]
      const dy = ny - pts[k + 1]
      pts[k] = nx
      pts[k + 1] = ny
      pts[k + 3] = roundCoord(pts[k + 3] + dx)
      pts[k + 4] = roundCoord(pts[k + 4] + dy)
      pts[k + 5] = roundCoord(pts[k + 5] + dx)
      pts[k + 6] = roundCoord(pts[k + 6] + dy)
      changed = true

      const next = { ...psg, points: pts }
      if (attachPatch && (attachPatch.end === 'start' || attachPatch.end === 'end')) {
        const curAttach = { start: psg.attach?.start ?? null, end: psg.attach?.end ?? null }
        curAttach[attachPatch.end] = attachPatch.attach ?? null
        if (curAttach.start || curAttach.end) next.attach = curAttach
        else delete next.attach

        let lineA = next.lineId || 'line_1'
        let lineB = next.toLineId || null
        if (attachPatch.end === 'start' && attachPatch.lineId) lineA = attachPatch.lineId
        if (attachPatch.end === 'end') lineB = attachPatch.lineId ?? null
        if (curAttach.start && curAttach.end) {
          const otherLine = lineB || lineA
          const isTransfer = curAttach.start.unitId !== curAttach.end.unitId || otherLine !== lineA
          next.kind = isTransfer ? 'transfer' : 'exit'
          next.lineId = lineA
          next.toLineId = isTransfer ? otherLine : null
        } else {
          next.kind = 'exit'
          next.lineId = !curAttach.start && curAttach.end && lineB ? lineB : lineA
          next.toLineId = null
        }
      }
      return next
    })
    return { ...st, passages: nextPassages }
  })
  return changed ? { ...project, stations: nextStations } : project
}

export function movePassageNodeCommand(stationId, passageId, nodeIndex, worldPt, attachPatch = null) {
  return {
    id: 'rail.move-passage-node',
    label: '调整通道中线',
    apply: (p) => movePassageNode(p, stationId, passageId, nodeIndex, worldPt, attachPatch),
  }
}

/** 修改通道名 / 宽 / 硬切比例 / 所属线路 */
export function updatePassage(project, stationId, passageId, patch = {}) {
  const stations = Array.isArray(project?.stations) ? project.stations : []
  return {
    ...project,
    stations: stations.map((st) => {
      if (st.id !== stationId) return st
      return {
        ...st,
        passages: (st.passages ?? []).map((psg) => {
          if (psg.id !== passageId) return psg
          return {
            ...psg,
            ...(typeof patch.name === 'string' ? { name: patch.name.trim() } : {}),
            ...(patch.kind === 'exit' || patch.kind === 'transfer' ? { kind: patch.kind } : {}),
            ...(typeof patch.lineId === 'string' ? { lineId: patch.lineId } : {}),
            ...(patch.toLineId !== undefined ? { toLineId: patch.toLineId || null } : {}),
            ...(Number.isFinite(Number(patch.widthM)) ? { widthM: Math.max(2, Math.min(40, Number(patch.widthM))) } : {}),
            ...(Number.isFinite(Number(patch.splitRatio))
              ? { splitRatio: Math.max(0.05, Math.min(0.95, Number(patch.splitRatio))) }
              : {}),
          }
        }),
      }
    }),
  }
}

export function updatePassageCommand(stationId, passageId, patch) {
  return { id: 'rail.update-passage', label: '编辑通道参数', apply: (p) => updatePassage(p, stationId, passageId, patch) }
}

/** 提交一条新轨道路段 */
export function commitRail(project, payload) {
  if (!payload || nodeCount(payload.points) < 2) return project
  const rails = Array.isArray(project?.rails) ? project.rails : []
  const line = payload.lineId ? (project?.transitLines ?? []).find((l) => l.id === payload.lineId) : null
  const preset = line?.preset ?? (['metro', 'rail', 'air'].includes(payload.preset) ? payload.preset : 'metro')
  const spec = railPreset(preset)
  const id = nextId(rails, 'rail')
  const built = {
    id,
    lineId: line?.id ?? payload.lineId ?? null,
    preset,
    points: payload.points.slice(),
    closed: payload.closed === true,
    z: Number(payload.z) || 0,
    level: Number.isFinite(Number(payload.level)) ? Math.trunc(Number(payload.level)) : preset === 'metro' ? -1 : 0,
    spans: Array.isArray(payload.spans) ? payload.spans : [],
    tracks: preset === 'air' ? 1 : payload.tracks === 1 ? 1 : 2,
    spacing: preset === 'air' ? 0 : Math.max(1, Math.min(40, Number(payload.spacing) || spec.spacing || DEFAULT_RAIL_SPACING_M)),
    ...(payload.portAttach && (payload.portAttach.start || payload.portAttach.end) ? { portAttach: payload.portAttach } : {}),
    ...(payload.trackAttach && (payload.trackAttach.start || payload.trackAttach.end) ? { trackAttach: payload.trackAttach } : {}),
    style: {
      width: line?.width ?? spec.width,
      fill: preset === 'rail' ? '#FFFFFF' : (line?.color ?? spec.fill),
      stroke: preset === 'rail' ? (line?.color ?? spec.stroke) : spec.stroke,
      dash: preset === 'air' ? (line?.dash ?? spec.dash ?? [12, 8]) : null,
      ...(payload.style || {}),
    },
    visible: true,
    locked: false,
    name: payload.name || '',
  }
  return { ...project, rails: [...rails, built] }
}

export function commitRailCommand(payload) {
  return { id: 'rail.commit', label: '绘制轨道', apply: (p) => commitRail(p, payload) }
}

/** 更新轨道层级 / 线路归属 / 名称 / 间距（禁止已落盘非航线轨道互切单/双线，防止端口与道岔拓扑错乱） */
export function updateRail(project, railId, patch = {}) {
  const rails = Array.isArray(project?.rails) ? project.rails : []
  return {
    ...project,
    rails: rails.map((r) => {
      if (r.id !== railId) return r
      const next = { ...r }
      if (typeof patch.lineId === 'string') {
        const line = (project?.transitLines ?? []).find((l) => l.id === patch.lineId)
        next.lineId = patch.lineId
        if (line) {
          next.preset = line.preset
          if (line.preset === 'air') {
            next.tracks = 1
            next.spacing = 0
            delete next.portAttach
            delete next.trackAttach
          } else if (!(next.spacing > 0)) {
            next.spacing = DEFAULT_RAIL_SPACING_M
          }
        }
      }
      if (typeof patch.name === 'string') next.name = patch.name.trim()
      if (Number.isFinite(Number(patch.level))) next.level = Math.trunc(Number(patch.level))
      if (Number.isFinite(Number(patch.spacing)) && next.preset !== 'air') {
        next.spacing = Math.max(1, Math.min(40, Number(patch.spacing)))
      }
      return next
    }),
  }
}

export function updateRailCommand(railId, patch) {
  return { id: 'rail.update', label: '编辑轨道', apply: (p) => updateRail(p, railId, patch) }
}

/** 删除轨道 / 站体 / 车站 / 通道（删站自动对双线贯通轨执行逆向首尾重连；单线绝不合并） */
export function deleteRailEntity(project, target) {
  if (!target?.kind || !target?.id) return project
  if (target.kind === 'rail') {
    return { ...project, rails: (project.rails ?? []).filter((r) => r.id !== target.id) }
  }
  if (target.kind === 'station') {
    const victim = (project.stations ?? []).find((s) => s.id === target.id)
    if (!victim) return project
    const stations = (project.stations ?? []).filter((s) => s.id !== target.id)
    return healRailsAfterDeletingUnits({ ...project, stations }, victim.units ?? [])
  }
  if (target.kind === 'unit') {
    const deletedUnits = []
    const stations = (project.stations ?? [])
      .map((s) => {
        if (s.id !== target.stationId) return s
        const victim = (s.units ?? []).find((u) => u.id === target.id)
        if (victim) deletedUnits.push(victim)
        const nextUnits = (s.units ?? []).filter((u) => u.id !== target.id)
        const nextPassages = (s.passages ?? []).filter((p) => {
          const sHit = p.attach?.start?.unitId === target.id
          const eHit = p.attach?.end?.unitId === target.id
          if (!sHit && !eHit) return true
          // 若通道只挂在被删站体上则随站一并清理
          const hasOther = (p.attach?.start && !sHit) || (p.attach?.end && !eHit)
          return hasOther
        })
        return { ...s, units: nextUnits, passages: nextPassages }
      })
      .filter((s) => (s.units?.length ?? 0) > 0 || (s.passages?.length ?? 0) > 0)
    return healRailsAfterDeletingUnits({ ...project, stations }, deletedUnits)
  }
  if (target.kind === 'passage') {
    const stations = (project.stations ?? [])
      .map((s) => (s.id === target.stationId ? { ...s, passages: (s.passages ?? []).filter((p) => p.id !== target.id) } : s))
      .filter((s) => (s.units?.length ?? 0) > 0 || (s.passages?.length ?? 0) > 0)
    return { ...project, stations }
  }
  return project
}

export function deleteRailEntityCommand(target) {
  return { id: 'rail.delete', label: '删除轨交要素', apply: (p) => deleteRailEntity(p, target) }
}

/** 供装配层一键注入 `createRailTool({ commands })` 的命令表 */
export const RAIL_COMMANDS = Object.freeze({
  upsertTransitLine: upsertTransitLineCommand,
  addStationUnit: addStationUnitCommand,
  updateStationUnit: updateStationUnitCommand,
  addPassage: addPassageCommand,
  movePassageNode: movePassageNodeCommand,
  updatePassage: updatePassageCommand,
  commitRail: commitRailCommand,
  updateRail: updateRailCommand,
  deleteRailEntity: deleteRailEntityCommand,
})
