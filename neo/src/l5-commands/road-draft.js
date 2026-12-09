/**
 * l5-commands · 钢笔草稿落库（从 `road.js` 拆出，守住单文件 ≤600 行）
 *
 * 一条命令干完全部：建路 / 续绘覆盖 / 吸附插点（de Casteljau 保形）/ 记 junction / 合并到目标路。
 * 之所以和"结构命令"（拆分/合并/反转/简化）分开：它只被钢笔调用，参数形状是**草稿载荷**，
 * 而结构命令的参数是"路 + 下标"。分开后 `road.js` 仍只讲结构编辑。
 *
 * 纯函数：失败（点不足 / 目标路不存在）返回**入参本身**。
 */

import { nodeCount } from '../l0-model/nodes.js'
import { addJunction, reverseJunctionNodes } from './junction.js'
import { reversePinNodes } from './pins.js'
import { deriveNextId, mergeRoads } from './road.js'
import { remapRanges } from './ranges.js'
import { insertPointOnRoad } from './road-nodes.js'

function replaceRoad(project, road) {
  return { ...project, roads: (project.roads ?? []).map((item) => (item.id === road.id ? road : item)) }
}

/** 在草稿自己的后续吸附地址中同步一次目标路分割。 */
function rebaseSnap(snap, split, index) {
  if (!snap || snap.road !== split.road) return snap
  if (snap.type === 'node') return snap.node >= index ? { ...snap, node: snap.node + 1 } : snap
  if (snap.type !== 'segment' || snap.segment < split.segment) return snap
  if (snap.segment > split.segment) return { ...snap, segment: snap.segment + 1 }
  if (Math.abs(snap.t - split.t) <= 1e-9) return { type: 'node', road: snap.road, node: index }
  if (snap.t < split.t) return { ...snap, t: snap.t / split.t }
  return { ...snap, segment: snap.segment + 1, t: (snap.t - split.t) / (1 - split.t) }
}

/**
 * 把钢笔草稿落库（一个事务、一个命令）。
 *
 * `payload`：
 * ```
 * { points, closed, roadId?, targetRoad?,
 *   style, category, lanes, level, structure, oneway, drivingSide,
 *   snaps: Array<null | {type:'node', road, node} | {type:'segment', road, segment, t}> }
 * ```
 * - `roadId` 存在 = 续绘（覆盖那条路）；`targetRoad` 存在 = 合并到它；
 * - 每个 `snaps[i]` 对应该点：`segment` 先在目标路上插点（de Casteljau 保形），再记 junction。
 *
 * @param {object} project @param {object} payload
 * @returns {object} 新 project（失败时返回原 project）
 */
export function commitDraft(project, payload) {
  const points = payload?.points
  const n = nodeCount(points)
  if (n < 2) return project
  let working = project
  const isNew = !payload.roadId
  const id = payload.roadId ?? deriveNextId(working, 'road')
  const refs = new Array(n).fill(null)
  const snaps = (payload.snaps ?? []).slice()

  const applySegSnap = (roadId, segment, t, curIndex) => {
    const inserted = insertPointOnRoad(working, roadId, segment, t, { preciseHandles: true })
    if (!inserted || inserted.index < 0) return null
    working = inserted.project
    const split = { road: roadId, segment, t }
    for (let j = 0; j < curIndex; j++) {
      const list = Array.isArray(refs[j]) ? refs[j] : refs[j] ? [refs[j]] : []
      for (const item of list) {
        if (item.road === roadId && item.node >= inserted.index) item.node += 1
      }
    }
    for (let j = curIndex + 1; j < snaps.length; j++) {
      if (snaps[j]?.type === 'virtual' && Array.isArray(snaps[j].members)) {
        snaps[j] = {
          ...snaps[j],
          members: snaps[j].members.map((m) => {
            const re = rebaseSnap({ type: 'segment', road: m.road, segment: m.seg, t: m.t }, split, inserted.index)
            return re?.type === 'segment' ? { road: re.road, seg: re.segment, t: re.t } : { road: m.road, node: re?.node }
          }),
        }
      } else {
        snaps[j] = rebaseSnap(snaps[j], split, inserted.index)
      }
    }
    return { road: roadId, node: inserted.index, t }
  }

  for (let i = 0; i < n; i++) {
    const snap = snaps[i]
    if (!snap) continue
    if (snap.type === 'virtual' && Array.isArray(snap.members) && snap.members.length) {
      const list = []
      for (const m of snap.members) {
        if (!m || typeof m.road !== 'string' || m.road === id) continue
        if (Number.isInteger(m.node)) {
          list.push({ road: m.road, node: m.node })
        } else {
          const r = applySegSnap(m.road, m.seg, m.t, i)
          if (r) list.push(r)
        }
      }
      if (list.length) refs[i] = list
      continue
    }
    if (typeof snap.road !== 'string' || snap.road === id) continue
    // 单行侧边车行道吸附：端点已直接落在车行道真实坐标上，只记 attach 元数据，不在主路中线插点/写异位 junction
    if (snap.side === 'L' || snap.side === 'R') continue
    if (snap.type === 'segment') {
      const r = applySegSnap(snap.road, snap.segment, snap.t, i)
      if (r) refs[i] = r
    } else if (snap.type === 'node') {
      refs[i] = { road: snap.road, node: snap.node }
    }
  }

  const sourceNodes = Number.isFinite(payload.sourceNodeCount) ? payload.sourceNodeCount : n
  const mirror = (ranges) =>
    payload.reversed ? remapRanges(ranges, 'reverse', { nodeCount: sourceNodes }) : Array.isArray(ranges) ? ranges : []

  const prevRoad = isNew ? null : (working.roads ?? []).find((r) => r?.id === id)
  const attachEndOf = (snap) =>
    snap && typeof snap.road === 'string' && snap.road && snap.road !== id && (snap.side === 'L' || snap.side === 'R')
      ? { road: snap.road, side: snap.side }
      : null
  const keptStartAttach = prevRoad ? (payload.reversed ? prevRoad.attach?.end ?? null : prevRoad.attach?.start ?? null) : null
  const startAttach = payload.closed === true ? null : (attachEndOf(snaps[0]) ?? keptStartAttach)
  const endAttach = payload.closed === true ? null : attachEndOf(snaps[n - 1])
  const extraStyleRanges = Array.isArray(payload.extraStyleRanges) ? payload.extraStyleRanges : []
  const extraSpans = Array.isArray(payload.extraSpans) ? payload.extraSpans : []

  const road = {
    id,
    points: points.slice(),
    closed: payload.closed === true,
    z: 0,
    category: payload.category ?? 'secondary',
    style: payload.style ?? { width: 20, step: 3, fill: '#F2F2F2', stroke: '#000000' },
    lanes: payload.lanes ?? { count: 1, divided: false, separator: 0 },
    attach: { start: startAttach, end: endAttach },
    styleRanges: [...mirror(payload.styleRanges), ...extraStyleRanges],
    spans: [...mirror(payload.spans), ...extraSpans],
    level: payload.level ?? 0,
    structure: payload.structure ?? 'ground',
    oneway: payload.oneway ?? 'no',
    drivingSide: payload.drivingSide ?? 'right',
    properties: payload.properties ?? {},
    visible: true,
    locked: false,
    name: payload.name ?? '',
    nameCustom: payload.nameCustom === true,
  }

  working = isNew ? { ...working, roads: [...(working.roads ?? []), road] } : replaceRoad(working, road)
  if (!isNew && payload.reversed) {
    working = reverseJunctionNodes(working, id, sourceNodes)
    working = reversePinNodes(working, id, sourceNodes)
  }

  for (let i = 0; i < n; i++) {
    const raw = refs[i]
    if (!raw) continue
    const list = (Array.isArray(raw) ? raw : [raw]).filter((r) => r && r.road !== id)
    if (!list.length) continue
    const inserted = list.filter((r) => Number.isFinite(r.t))
    working = addJunction(working, { level: road.level, members: [...list, { road: id, node: i }], inserted })
  }

  if (payload.targetRoad && payload.targetRoad !== id) {
    working = mergeRoads(working, id, payload.targetRoad)
  }

  // D53.1（方案 A）：直线/折线末点扫满 360° 闭合圆 → 同 1 步事务内追加独立闭合圆环 + 共享 junction
  if (payload.attachedRing && nodeCount(payload.attachedRing.points) >= 3) {
    const ringCount = nodeCount(payload.attachedRing.points)
    const ringSnaps = new Array(ringCount).fill(null)
    ringSnaps[0] = { type: 'node', road: id, node: n - 1 }
    working = commitDraft(working, {
      ...payload.attachedRing,
      closed: true,
      roadId: null,
      targetRoad: null,
      snaps: ringSnaps,
    })
  }
  return working
}

export function commitDraftCommand(payload) {
  return { id: 'road.commit-draft', label: '提交草稿', apply: (project) => commitDraft(project, payload) }
}
