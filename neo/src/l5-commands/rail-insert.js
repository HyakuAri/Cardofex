/**
 * l5-commands · 双线轨道插入站点（断轨接首尾）与删站逆向复原（首尾重连）纯几何命令辅助
 *
 * 规则：
 * - 仅对**开口双线**轨道（`tracks === 2 && !closed && preset !== 'air'`）与**非停车场**站体生效；
 * - 单行/单线轨道（`tracks === 1`）绝不执行插入断轨或删站合并。
 */

import { arcLength, arcLengthTo, pointAtLength, segmentAt, segmentCount, splitAt, tangentAt } from '../l0-geom/bezier.js'
import { roundCoord } from '../l0-geom/vector.js'
import { nodeCount } from '../l0-model/nodes.js'
import { computeUnitPorts, layoutUnitSlots } from '../l1-derive/station-unit.js'

const STRIDE = 7

function reverseStride7(points) {
  const n = nodeCount(points)
  const out = new Array(n * STRIDE)
  for (let i = 0; i < n; i++) {
    const src = (n - 1 - i) * STRIDE
    const dst = i * STRIDE
    out[dst] = points[src]
    out[dst + 1] = points[src + 1]
    out[dst + 2] = points[src + 2]
    // 反转方向时入/出手柄互换
    out[dst + 3] = points[src + 5]
    out[dst + 4] = points[src + 6]
    out[dst + 5] = points[src + 3]
    out[dst + 6] = points[src + 4]
  }
  return out
}

function walkAlongPoints(points, segIdx, t, deltaKm) {
  const sc = segmentCount(points, false)
  if (sc <= 0) return { clamped: 'both', segIdx: 0, t: 0 }
  let s0 = 0
  let total = 0
  const lens = new Array(sc)
  for (let i = 0; i < sc; i++) {
    const seg = segmentAt(points, i, false)
    const l = arcLength(seg)
    lens[i] = l
    if (i < segIdx) s0 += l
    else if (i === segIdx) s0 += arcLengthTo(seg, t)
    total += l
  }
  const target = s0 + deltaKm
  if (target <= 1e-4) return { clamped: 'start', segIdx: 0, t: 0 }
  if (target >= total - 1e-4) return { clamped: 'end', segIdx: sc - 1, t: 1 }
  let acc = 0
  for (let i = 0; i < sc; i++) {
    if (acc + lens[i] >= target || i === sc - 1) {
      const seg = segmentAt(points, i, false)
      const hit = pointAtLength(seg, Math.max(0, target - acc))
      return { clamped: null, segIdx: i, t: hit.t }
    }
    acc += lens[i]
  }
  return { clamped: 'end', segIdx: sc - 1, t: 1 }
}

function slicePointsBefore(points, segIdx, t) {
  if (t <= 1e-4) {
    if (segIdx <= 0) return null
    const out = points.slice(0, (segIdx + 1) * STRIDE)
    const k = segIdx * STRIDE
    out[k + 5] = out[k]
    out[k + 6] = out[k + 1]
    return out
  }
  const seg = segmentAt(points, segIdx, false)
  if (!seg) return null
  const { left, point } = splitAt(seg, t)
  const out = points.slice(0, (segIdx + 1) * STRIDE)
  const prevK = segIdx * STRIDE
  const z = points[prevK + 2] || 0
  out[prevK + 5] = roundCoord(left.p1.x)
  out[prevK + 6] = roundCoord(left.p1.y)
  const px = roundCoord(point.x)
  const py = roundCoord(point.y)
  out.push(px, py, z, roundCoord(left.p2.x), roundCoord(left.p2.y), px, py)
  return out
}

function slicePointsAfter(points, segIdx, t) {
  const n = nodeCount(points)
  if (t >= 1 - 1e-4) {
    if (segIdx + 1 >= n - 1) return null
    const out = points.slice((segIdx + 1) * STRIDE)
    out[3] = out[0]
    out[4] = out[1]
    return out
  }
  const seg = segmentAt(points, segIdx, false)
  if (!seg) return null
  const { right, point } = splitAt(seg, t)
  const rest = points.slice((segIdx + 1) * STRIDE)
  const z = rest[2] || 0
  rest[3] = roundCoord(right.p2.x)
  rest[4] = roundCoord(right.p2.y)
  const px = roundCoord(point.x)
  const py = roundCoord(point.y)
  return [px, py, z, px, py, roundCoord(right.p1.x), roundCoord(right.p1.y), ...rest]
}

function snapNodeToPort(points, idx, port) {
  const k = idx * STRIDE
  const tx = roundCoord(port.x)
  const ty = roundCoord(port.y)
  const dx = tx - points[k]
  const dy = ty - points[k + 1]
  points[k] = tx
  points[k + 1] = ty
  points[k + 3] = roundCoord(points[k + 3] + dx)
  points[k + 4] = roundCoord(points[k + 4] + dy)
  points[k + 5] = roundCoord(points[k + 5] + dx)
  points[k + 6] = roundCoord(points[k + 6] + dy)
}

function normalizeOptionalAttach(att) {
  return att && (att.start || att.end) ? att : undefined
}

/**
 * 在既有**双线**轨道中段插入站体：按站长精确截断原轨道并把前后两段首尾绑定到站体两端口。
 * 单线轨道（`tracks === 1`）、航线、闭合轨、停车场或不匹配线路均原样返回。
 */
export function insertStationIntoRail(project, { stationId, unit, railId, segment, t, nextIdFn }) {
  if (!unit || unit.kind === 'depot' || !railId) return project
  const rails = Array.isArray(project?.rails) ? project.rails : []
  const railIdx = rails.findIndex((r) => r?.id === railId)
  if (railIdx < 0) return project
  const rail = rails[railIdx]
  if (rail.tracks !== 2 || rail.preset === 'air' || rail.closed) return project
  if (nodeCount(rail.points) < 2) return project

  const lineById = new Map((project?.transitLines ?? []).map((l) => [l.id, l]))
  const { linePorts } = computeUnitPorts(unit, lineById, stationId)
  const pStart = linePorts.find((p) => p.lineId === rail.lineId && p.end === 'start')
  const pEnd = linePorts.find((p) => p.lineId === rail.lineId && p.end === 'end')
  if (!pStart || !pEnd) return project

  const segIdx = Math.max(0, Math.min(segmentCount(rail.points, false) - 1, Math.trunc(Number(segment) || 0)))
  const segT = Math.max(0, Math.min(1, Number(t) || 0.5))
  const seg = segmentAt(rail.points, segIdx, false)
  if (!seg) return project
  const rTan = tangentAt(seg, segT)
  const uVecX = pEnd.x - pStart.x
  const uVecY = pEnd.y - pStart.y
  const forward = uVecX * rTan.x + uVecY * rTan.y >= 0
  const inPort = forward ? pStart : pEnd
  const outPort = forward ? pEnd : pStart

  const { items } = layoutUnitSlots(unit, lineById)
  const lineTracks = items.filter((it) => it.slot.type === 'track' && it.slot.lineId === rail.lineId && !it.slot.passing)
  const lineLenM = lineTracks.length ? Math.max(...lineTracks.map((x) => x.lengthM)) : Math.max(20, Number(unit.lengthM) || 120)
  const halfLKm = (lineLenM / 2) * 0.001

  const cutA = walkAlongPoints(rail.points, segIdx, segT, -halfLKm)
  const cutB = walkAlongPoints(rail.points, segIdx, segT, +halfLKm)
  const ptsBefore = cutA.clamped !== 'start' ? slicePointsBefore(rail.points, cutA.segIdx, cutA.t) : null
  const ptsAfter = cutB.clamped !== 'end' ? slicePointsAfter(rail.points, cutB.segIdx, cutB.t) : null
  if (!ptsBefore && !ptsAfter) return project

  const replacement = []
  if (ptsBefore && nodeCount(ptsBefore) >= 2) {
    snapNodeToPort(ptsBefore, nodeCount(ptsBefore) - 1, inPort)
    const pa = {
      start: rail.portAttach?.start ?? null,
      end: { stationId, unitId: unit.id, lineId: rail.lineId, end: inPort.end },
    }
    const ta = normalizeOptionalAttach(rail.trackAttach?.start ? { start: rail.trackAttach.start, end: null } : null)
    const beforeRail = { ...rail, points: ptsBefore, portAttach: pa }
    if (ta) beforeRail.trackAttach = ta
    else delete beforeRail.trackAttach
    replacement.push(beforeRail)
  }

  if (ptsAfter && nodeCount(ptsAfter) >= 2) {
    snapNodeToPort(ptsAfter, 0, outPort)
    const pa = {
      start: { stationId, unitId: unit.id, lineId: rail.lineId, end: outPort.end },
      end: rail.portAttach?.end ?? null,
    }
    const ta = normalizeOptionalAttach(rail.trackAttach?.end ? { start: null, end: rail.trackAttach.end } : null)
    const afterId = replacement.length ? nextIdFn(rails, 'rail') : rail.id
    const afterRail = { ...rail, id: afterId, points: ptsAfter, portAttach: pa }
    if (ta) afterRail.trackAttach = ta
    else delete afterRail.trackAttach
    replacement.push(afterRail)
  }

  if (!replacement.length) return project
  const nextRails = [...rails.slice(0, railIdx), ...replacement, ...rails.slice(railIdx + 1)]
  return { ...project, rails: nextRails }
}

function orientRailWithEnd(rail, wantUnitAtTail, unitId) {
  const attachedAtStart = rail.portAttach?.start?.unitId === unitId
  const attachedAtEnd = rail.portAttach?.end?.unitId === unitId
  const needReverse = wantUnitAtTail ? attachedAtStart && !attachedAtEnd : attachedAtEnd && !attachedAtStart
  if (!needReverse) {
    return {
      points: rail.points.slice(),
      portAttach: rail.portAttach ? { start: rail.portAttach.start ?? null, end: rail.portAttach.end ?? null } : { start: null, end: null },
      trackAttach: rail.trackAttach ? { start: rail.trackAttach.start ?? null, end: rail.trackAttach.end ?? null } : { start: null, end: null },
    }
  }
  return {
    points: reverseStride7(rail.points),
    portAttach: rail.portAttach ? { start: rail.portAttach.end ?? null, end: rail.portAttach.start ?? null } : { start: null, end: null },
    trackAttach: rail.trackAttach ? { start: rail.trackAttach.end ?? null, end: rail.trackAttach.start ?? null } : { start: null, end: null },
  }
}

function bridgeMergedPoints(ptsA, ptsB, portA, portB) {
  const nA = nodeCount(ptsA)
  const nB = nodeCount(ptsB)
  const kA = (nA - 1) * STRIDE
  const pax = ptsA[kA]
  const pay = ptsA[kA + 1]
  const pbx = ptsB[0]
  const pby = ptsB[1]
  const dx = pbx - pax
  const dy = pby - pay
  const dist = Math.hypot(dx, dy)

  // 若两段接站口都是直线且与站体共线，直接消去中间两个冗余截断点，完整还原原直线轨
  const segA = segmentAt(ptsA, nA - 2, false)
  const segB = segmentAt(ptsB, 0, false)
  if (segA?.straight && segB?.straight && dist > 1e-6) {
    const ux = dx / dist
    const uy = dy / dist
    const ax = segA.p3.x - segA.p0.x
    const ay = segA.p3.y - segA.p0.y
    const al = Math.hypot(ax, ay)
    const bx = segB.p3.x - segB.p0.x
    const by = segB.p3.y - segB.p0.y
    const bl = Math.hypot(bx, by)
    if (al > 1e-6 && bl > 1e-6) {
      const cosA = (ax * ux + ay * uy) / al
      const cosB = (bx * ux + by * uy) / bl
      if (cosA > 0.9998 && cosB > 0.9998) {
        return [...ptsA.slice(0, kA), ...ptsB.slice(STRIDE)]
      }
    }
  }

  // 曲线或弯站：还原的两个过渡节点均采用严格对称把手（入/出等长且 180° 反向，保证 C1 平滑且手调对称）
  const outA = ptsA.slice()
  const outB = ptsB.slice()
  if (dist > 1e-6) {
    const segALen = segA ? arcLength(segA) : dist
    const segBLen = segB ? arcLength(segB) : dist

    const inAx = outA[kA + 3] - pax
    const inAy = outA[kA + 4] - pay
    const lenInA = Math.hypot(inAx, inAy)
    const fallbackAx = portA ? -portA.tx : dx / dist
    const fallbackAy = portA ? -portA.ty : dy / dist
    const useInA = lenInA > 1e-6 && (-inAx * fallbackAx - inAy * fallbackAy) > 0
    const tAx = useInA ? -inAx / lenInA : fallbackAx
    const tAy = useInA ? -inAy / lenInA : fallbackAy
    const hA = lenInA > 1e-6 ? Math.min(lenInA, dist * 0.45) : Math.min(dist / 3, segALen / 3)
    outA[kA + 3] = roundCoord(pax - tAx * hA)
    outA[kA + 4] = roundCoord(pay - tAy * hA)
    outA[kA + 5] = roundCoord(pax + tAx * hA)
    outA[kA + 6] = roundCoord(pay + tAy * hA)

    const outBx = outB[5] - pbx
    const outBy = outB[6] - pby
    const lenOutB = Math.hypot(outBx, outBy)
    const fallbackBx = portB ? -portB.tx : -dx / dist
    const fallbackBy = portB ? -portB.ty : -dy / dist
    const useOutB = lenOutB > 1e-6 && (-outBx * fallbackBx - outBy * fallbackBy) > 0
    const tBx = useOutB ? -outBx / lenOutB : fallbackBx
    const tBy = useOutB ? -outBy / lenOutB : fallbackBy
    const hB = lenOutB > 1e-6 ? Math.min(lenOutB, dist * 0.45) : Math.min(dist / 3, segBLen / 3)
    outB[3] = roundCoord(pbx + tBx * hB)
    outB[4] = roundCoord(pby + tBy * hB)
    outB[5] = roundCoord(pbx - tBx * hB)
    outB[6] = roundCoord(pby - tBy * hB)
  }
  return [...outA, ...outB]
}

/**
 * 删除站体后的逆向修复：
 * - 对接在被删站体两端（`start` 与 `end`）的**同线双线**轨道，自动断开绑定并平滑合并回一条连续双线轨；
 * - 单线轨道（`tracks === 1`）或单侧接入轨道绝不合并，仅清除指向已删站体的悬空 `portAttach`。
 */
export function healRailsAfterDeletingUnits(project, deletedUnits) {
  if (!Array.isArray(deletedUnits) || !deletedUnits.length) return project
  const rails = Array.isArray(project?.rails) ? project.rails : []
  if (!rails.length) return project

  const lineById = new Map((project?.transitLines ?? []).map((l) => [l.id, l]))
  let working = rails.slice()

  for (const unit of deletedUnits) {
    if (!unit?.id) continue
    const { linePorts } = computeUnitPorts(unit, lineById, '')
    const portOf = (lineId, end) => linePorts.find((p) => p.lineId === lineId && p.end === end) ?? null

    // 仅统计开口双线、非航线、且挂在本站体两端（start / end）的轨道
    const byLine = new Map()
    for (const r of working) {
      if (!r || r.tracks !== 2 || r.preset === 'air' || r.closed || !r.portAttach) continue
      for (const railEnd of ['start', 'end']) {
        const ref = r.portAttach[railEnd]
        if (!ref || ref.unitId !== unit.id) continue
        if (ref.end !== 'start' && ref.end !== 'end') continue
        const lid = ref.lineId || r.lineId
        if (!byLine.has(lid)) byLine.set(lid, { start: [], end: [] })
        byLine.get(lid)[ref.end].push({ rail: r, railEnd })
      }
    }

    const removedIds = new Set()
    const replacedById = new Map()
    if (unit.kind !== 'depot') {
      for (const [lid, sides] of byLine.entries()) {
        if (sides.start.length !== 1 || sides.end.length !== 1) continue
        const sEntry = sides.start[0]
        const eEntry = sides.end[0]
        if (sEntry.rail.id === eEntry.rail.id) continue
        if (removedIds.has(sEntry.rail.id) || removedIds.has(eEntry.rail.id)) continue
        const a = orientRailWithEnd(sEntry.rail, true, unit.id)
        const b = orientRailWithEnd(eEntry.rail, false, unit.id)
        const mergedPts = bridgeMergedPoints(a.points, b.points, portOf(lid, 'start'), portOf(lid, 'end'))
        const merged = { ...sEntry.rail, points: mergedPts }
        const pa = normalizeOptionalAttach({ start: a.portAttach.start, end: b.portAttach.end })
        const ta = normalizeOptionalAttach({ start: a.trackAttach.start, end: b.trackAttach.end })
        if (pa) merged.portAttach = pa
        else delete merged.portAttach
        if (ta) merged.trackAttach = ta
        else delete merged.trackAttach
        replacedById.set(sEntry.rail.id, merged)
        removedIds.add(eEntry.rail.id)
      }
    }

    // 应用合并并清理剩余轨道（含单线、单端接轨）的悬空 portAttach
    working = working
      .filter((r) => !removedIds.has(r.id))
      .map((r) => {
        const base = replacedById.get(r.id) ?? r
        if (!base.portAttach) return base
        const dropStart = base.portAttach.start?.unitId === unit.id
        const dropEnd = base.portAttach.end?.unitId === unit.id
        if (!dropStart && !dropEnd) return base
        const nextPa = normalizeOptionalAttach({
          start: dropStart ? null : (base.portAttach.start ?? null),
          end: dropEnd ? null : (base.portAttach.end ?? null),
        })
        const copy = { ...base }
        if (nextPa) copy.portAttach = nextPa
        else delete copy.portAttach
        return copy
      })
  }

  return { ...project, rails: working }
}
