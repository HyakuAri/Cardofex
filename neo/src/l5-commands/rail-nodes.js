/**
 * l5-commands · 轨道子级节点与段编辑命令（插点 / 手柄 / 点型 / 简化 / 反转 / 连续段拆分）
 *
 * 与 `road-nodes.js` / `road.js` 同口径，补齐轨道在唯一选择工具下的完整子级编辑平权。
 */

import { getNode, insertNodeAtT, nodeCount, removeNode } from '../l0-model/nodes.js'
import { createIds, nextId } from '../l0-model/ids.js'
import { remapRanges } from './ranges.js'

const STRIDE = 7

function findRail(project, railId) {
  return (project?.rails ?? []).find((r) => r && r.id === railId) ?? null
}

function replaceRail(project, rail) {
  return { ...project, rails: (project.rails ?? []).map((r) => (r && r.id === rail.id ? rail : r)) }
}

/** 在轨道第 `segment` 段的 `t` 处保形插点（同步 `spans`） */
export function insertRailPoint(project, railId, segment, t) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true) return { project, index: -1 }
  const ins = insertNodeAtT(rail.points, rail.spans, segment, t, { closed: !!rail.closed })
  if (!ins) return { project, index: -1 }
  const next = { ...rail, points: ins.points, spans: ins.spans }
  return { project: replaceRail(project, next), index: ins.index }
}

/** 设置轨道节点贝塞尔手柄（写回 stride 7） */
export function setRailNodeHandles(project, railId, index, handles) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true || !Number.isInteger(index) || index < 0 || index >= nodeCount(rail.points)) {
    return project
  }
  const points = rail.points.slice()
  const k = index * STRIDE
  let changed = false
  const set = (offset, value) => {
    if (!Number.isFinite(value) || points[k + offset] === value) return
    points[k + offset] = value
    changed = true
  }
  set(3, handles?.ix)
  set(4, handles?.iy)
  set(5, handles?.ox)
  set(6, handles?.oy)
  return changed ? replaceRail(project, { ...rail, points }) : project
}

/** 切换轨道节点角点 / 平滑点（与道路 `setNodeType` 严格同口径且幂等） */
export function setRailNodeType(project, railId, index, type) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true) return project
  const n = nodeCount(rail.points)
  const node = getNode(rail.points, index)
  if (!node) return project
  const closed = !!rail.closed
  const prevIndex = index > 0 ? index - 1 : closed ? n - 1 : -1
  const nextIndex = index < n - 1 ? index + 1 : closed ? 0 : -1

  if (type !== 'smooth') {
    const alreadyCorner =
      Math.abs(node.ix - node.x) < 1e-9 &&
      Math.abs(node.iy - node.y) < 1e-9 &&
      Math.abs(node.ox - node.x) < 1e-9 &&
      Math.abs(node.oy - node.y) < 1e-9
    if (alreadyCorner) return project
    return setRailNodeHandles(project, railId, index, { ix: node.x, iy: node.y, ox: node.x, oy: node.y })
  }

  const vin = { x: node.ix - node.x, y: node.iy - node.y }
  const vout = { x: node.ox - node.x, y: node.oy - node.y }
  const lin = Math.hypot(vin.x, vin.y)
  const lout = Math.hypot(vout.x, vout.y)
  if (lin > 1e-9 && lout > 1e-9) {
    const cross = (vin.x * vout.y - vin.y * vout.x) / (lin * lout)
    const dot = (vin.x * vout.x + vin.y * vout.y) / (lin * lout)
    if (Math.abs(cross) < 1e-6 && dot < -1e-6) return project
  }

  const prev = prevIndex >= 0 ? getNode(rail.points, prevIndex) : null
  const next = nextIndex >= 0 ? getNode(rail.points, nextIndex) : null
  if (!prev || !next) {
    return setRailNodeHandles(project, railId, index, {
      ix: prev ? node.ix : node.x,
      iy: prev ? node.iy : node.y,
      ox: next ? node.ox : node.x,
      oy: next ? node.oy : node.y,
    })
  }

  const dx = next.x - prev.x
  const dy = next.y - prev.y
  const len = Math.hypot(dx, dy)
  if (!(len > 0)) return project
  const ux = dx / len
  const uy = dy / len
  const pa = Math.hypot(node.x - prev.x, node.y - prev.y) / 3
  const pb = Math.hypot(next.x - node.x, next.y - node.y) / 3
  return setRailNodeHandles(project, railId, index, {
    ix: node.x - ux * pa,
    iy: node.y - uy * pa,
    ox: node.x + ux * pb,
    oy: node.y + uy * pb,
  })
}

/** 简化轨道（删除指定节点，不切断整条轨道） */
export function simplifyRailNode(project, railId, index) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true) return project
  const n = nodeCount(rail.points)
  const minNodes = rail.closed ? 4 : 3
  if (n < minNodes || !Number.isInteger(index) || index < 0 || index >= n) return project
  if (!rail.closed && (index === 0 || index === n - 1)) return project
  const res = removeNode(rail.points, rail.spans, index)
  if (!res.removed) return project
  return replaceRail(project, { ...rail, points: res.points, spans: res.spans })
}

/** 反转轨道方向（节点倒序、交换入/出手柄、反转 spans 与端头附着） */
export function reverseRail(project, railId) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true) return project
  const n = nodeCount(rail.points)
  if (n < 2) return project
  const points = []
  for (let i = n - 1; i >= 0; i--) {
    const k = i * STRIDE
    points.push(
      rail.points[k],
      rail.points[k + 1],
      rail.points[k + 2],
      rail.points[k + 5],
      rail.points[k + 6],
      rail.points[k + 3],
      rail.points[k + 4],
    )
  }
  const edgeCount = rail.closed ? n : n - 1
  const spans = remapRanges(rail.spans, 'reverse', { count: edgeCount })
  const swapEnds = (obj) => (obj ? { ...(obj.end ? { start: obj.end } : {}), ...(obj.start ? { end: obj.start } : {}) } : obj)
  return replaceRail(project, {
    ...rail,
    points,
    spans,
    ...(rail.portAttach ? { portAttach: swapEnds(rail.portAttach) } : {}),
    ...(rail.trackAttach ? { trackAttach: swapEnds(rail.trackAttach) } : {}),
  })
}

function sliceOpenPoints(points, fromNode, toNode) {
  return points.slice(fromNode * STRIDE, (toNode + 1) * STRIDE)
}

function sliceSpans(spans, fromSeg, toSeg) {
  if (!Array.isArray(spans) || !spans.length) return []
  const out = []
  for (const sp of spans) {
    const a = Math.max(fromSeg, sp.from)
    const b = Math.min(toSeg, sp.to)
    if (a <= b) out.push({ ...sp, from: a - fromSeg, to: b - fromSeg })
  }
  return out
}

/**
 * 拆分选中的连续轨道段（`Ctrl+Alt`）：将连续选中段切为独立轨道，首尾保留各自 `portAttach / trackAttach`。
 */
export function splitRailAtSegments(project, railId, segments) {
  const rail = findRail(project, railId)
  if (!rail || rail.locked === true) return project
  const n = nodeCount(rail.points)
  const edgeCount = rail.closed ? n : n - 1
  if (n < 3) return project
  const sorted = [...new Set((segments ?? []).filter((s) => Number.isInteger(s) && s >= 0 && s < edgeCount))].sort((a, b) => a - b)
  if (!sorted.length || sorted.length >= edgeCount) return project

  // 校验连续性（开环）或环形连续
  let runStart = sorted[0]
  if (rail.closed) {
    const set = new Set(sorted)
    let found = -1
    for (const c of sorted) {
      let ok = true
      for (let k = 0; k < sorted.length; k++) {
        if (!set.has((c + k) % edgeCount)) {
          ok = false
          break
        }
      }
      if (ok) {
        found = c
        break
      }
    }
    if (found < 0) return project
    runStart = found
  } else {
    for (let k = 0; k < sorted.length; k++) {
      if (sorted[k] !== runStart + k) return project
    }
  }

  let ids = createIds(project)
  const allocId = () => {
    const res = nextId(ids, 'rail')
    ids = res.ids
    return res.id
  }

  const baseProps = {
    preset: rail.preset,
    lineId: rail.lineId,
    tracks: rail.tracks,
    spacing: rail.spacing,
    level: rail.level,
    style: rail.style ? { ...rail.style } : undefined,
    visible: rail.visible !== false,
    locked: false,
    closed: false,
  }

  const pieces = []
  if (rail.closed) {
    // 闭环拆成 2 条开环轨道：选中段 + 剩余段
    const buildWrapPoints = (startIdx, segLen) => {
      const pts = []
      for (let k = 0; k <= segLen; k++) {
        const idx = (startIdx + k) % n
        pts.push(...rail.points.slice(idx * STRIDE, idx * STRIDE + STRIDE))
      }
      return pts
    }
    const selLen = sorted.length
    const remStart = (runStart + selLen) % n
    const remLen = edgeCount - selLen
    pieces.push({ ...baseProps, id: rail.id, points: buildWrapPoints(remStart, remLen), spans: [] })
    pieces.push({ ...baseProps, id: allocId(), points: buildWrapPoints(runStart, selLen), spans: [] })
  } else {
    const runEndSeg = runStart + sorted.length - 1
    const runEndNode = runEndSeg + 1
    const hasLeft = runStart > 0
    const hasRight = runEndNode < n - 1
    let usedOriginal = false
    const makeId = () => {
      if (!usedOriginal) {
        usedOriginal = true
        return rail.id
      }
      return allocId()
    }
    if (hasLeft) {
      pieces.push({
        ...baseProps,
        id: makeId(),
        points: sliceOpenPoints(rail.points, 0, runStart),
        spans: sliceSpans(rail.spans, 0, runStart - 1),
        ...(rail.portAttach?.start ? { portAttach: { start: rail.portAttach.start } } : {}),
        ...(rail.trackAttach?.start ? { trackAttach: { start: rail.trackAttach.start } } : {}),
      })
    }
    pieces.push({
      ...baseProps,
      id: makeId(),
      points: sliceOpenPoints(rail.points, runStart, runEndNode),
      spans: sliceSpans(rail.spans, runStart, runEndSeg),
      ...(rail.portAttach && ((!hasLeft && rail.portAttach.start) || (!hasRight && rail.portAttach.end))
        ? {
            portAttach: {
              ...(!hasLeft && rail.portAttach.start ? { start: rail.portAttach.start } : {}),
              ...(!hasRight && rail.portAttach.end ? { end: rail.portAttach.end } : {}),
            },
          }
        : {}),
      ...(rail.trackAttach && ((!hasLeft && rail.trackAttach.start) || (!hasRight && rail.trackAttach.end))
        ? {
            trackAttach: {
              ...(!hasLeft && rail.trackAttach.start ? { start: rail.trackAttach.start } : {}),
              ...(!hasRight && rail.trackAttach.end ? { end: rail.trackAttach.end } : {}),
            },
          }
        : {}),
    })
    if (hasRight) {
      pieces.push({
        ...baseProps,
        id: makeId(),
        points: sliceOpenPoints(rail.points, runEndNode, n - 1),
        spans: sliceSpans(rail.spans, runEndNode, edgeCount - 1),
        ...(rail.portAttach?.end ? { portAttach: { end: rail.portAttach.end } } : {}),
        ...(rail.trackAttach?.end ? { trackAttach: { end: rail.trackAttach.end } } : {}),
      })
    }
  }

  const nextRails = []
  for (const r of project.rails ?? []) {
    if (r && r.id === rail.id) nextRails.push(...pieces)
    else nextRails.push(r)
  }
  return { ...project, rails: nextRails }
}

export function insertRailPointCommand(railId, segment, t) {
  return { id: 'rail.insert-point', label: '轨道插点', apply: (p) => insertRailPoint(p, railId, segment, t).project }
}

export function setRailNodeHandlesCommand(railId, index, handles) {
  return { id: 'rail.set-handles', label: '轨道手柄', apply: (p) => setRailNodeHandles(p, railId, index, handles) }
}

export function setRailNodeTypeCommand(railId, index, type) {
  return { id: 'rail.set-node-type', label: type === 'smooth' ? '轨道平滑' : '轨道角点', apply: (p) => setRailNodeType(p, railId, index, type) }
}

export function simplifyRailCommand(railId, index) {
  return { id: 'rail.simplify', label: '简化轨道节点', apply: (p) => simplifyRailNode(p, railId, index) }
}

export function reverseRailCommand(railId) {
  return { id: 'rail.reverse', label: '反转轨道', apply: (p) => reverseRail(p, railId) }
}

export function splitRailSegmentsCommand(railId, segments) {
  return { id: 'rail.split-segments', label: '拆分轨道', apply: (p) => splitRailAtSegments(p, railId, segments) }
}

export const RAIL_NODE_COMMANDS = {
  insertRailPoint: insertRailPointCommand,
  setRailNodeHandles: setRailNodeHandlesCommand,
  setRailNodeType: setRailNodeTypeCommand,
  simplifyRail: simplifyRailCommand,
  reverseRail: reverseRailCommand,
  splitRailSegments: splitRailSegmentsCommand,
}
