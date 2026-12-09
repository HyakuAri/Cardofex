/**
 * l5-commands · 一笔画自交道路自动拆分与挂载层（D52，与地块麻花 D48 同口径）
 *
 * ── 行为口径 ──────────────────────────────────────────────────────
 * 1. 只处理**同 level**自交（`spans` 指定了不同 level 的螺旋立交绝不拆）；
 * 2. 在所有同层自交点用 de Casteljau 精确插点（保贝塞尔手柄），拆成互不自交的独立道路
 *    （首段保留原 `road.id`，其余段分配新 id），保留 `category / style / lanes / spans / styleRanges`，
 *    并在每处自交点写入共享节点 `junction`；
 * 3. 两步历史（与地块 D48 一致）：用户原操作先落 1 步 → 拆分再落 1 步；
 *    按一次 `Ctrl+Z` 回到一笔画自交原状，再按一次撤销原操作；
 * 4. 事务中（拖动过程中）不拆，只在 `dispatch` / `commitTransaction` 后执行；
 *    落库走闭包内原始 store，零递归。
 */

import { segmentAt, segmentCount } from '../l0-geom/bezier.js'
import { boxesOverlap, intersectSegments, segmentBounds, selfIntersectSegment } from '../l0-geom/intersect.js'
import { roundCoord } from '../l0-geom/vector.js'
import { idPrefix, scanProject } from '../l0-model/ids.js'
import { insertNodeAtT, nodeCount } from '../l0-model/nodes.js'
import { addJunction, mapJunctions, shiftJunctionNodes } from './junction.js'
import { remapRanges } from './ranges.js'

const STRIDE = 7
const END_TOL = 1e-4

function levelAtSegment(road, segIndex) {
  const base = Number.isFinite(road?.level) ? Math.trunc(road.level) : 0
  const spans = Array.isArray(road?.spans) ? road.spans : null
  if (!spans || !spans.length) return base
  let lv = base
  for (const sp of spans) {
    if (!sp) continue
    if (segIndex >= Number(sp.from) && segIndex <= Number(sp.to) && Number.isFinite(sp.level)) {
      lv = Math.trunc(sp.level)
    }
  }
  return lv
}

/**
 * 检测单条道路的同 level 自交点。
 * - 跳过相邻段（共享端点）；
 * - 跳过开口环的首尾重合点（`(seg=0, ta≈0)` 与 `(seg=last, tb≈1)`）；
 * - 跳过跨 level 段对（如螺旋立交桥）。
 *
 * @param {object} road
 * @returns {Array<{x:number, y:number, level:number, segA:number, ta:number, segB:number, tb:number}>}
 */
export function findRoadSelfIntersections(road) {
  if (!road || !Array.isArray(road.points)) return []
  const n = nodeCount(road.points)
  if (n < 2) return []
  const closed = !!road.closed
  const count = segmentCount(road.points, closed)
  if (count < 1) return []

  const segs = []
  for (let s = 0; s < count; s++) {
    const seg = segmentAt(road.points, s, closed)
    if (!seg) continue
    segs.push({ index: s, seg, bounds: segmentBounds(seg), level: levelAtSegment(road, s) })
  }

  const hits = []
  // ① 单段三次贝塞尔自身打结
  for (const sa of segs) {
    if (sa.seg.straight) continue
    for (const h of selfIntersectSegment(sa.seg)) {
      hits.push({ x: h.x, y: h.y, level: sa.level, segA: sa.index, ta: h.ta, segB: sa.index, tb: h.tb })
    }
  }

  // ② 非相邻段对同 level 相交
  for (let i = 0; i < segs.length; i++) {
    const sa = segs[i]
    for (let j = i + 2; j < segs.length; j++) {
      if (closed && i === 0 && j === segs.length - 1) continue
      const sb = segs[j]
      if (sa.level !== sb.level) continue
      if (!boxesOverlap(sa.bounds, sb.bounds, 1e-5)) continue
      for (const h of intersectSegments(sa.seg, sb.seg)) {
        // 忽略开口水滴环的首尾相接（起点 = 终点不是自交穿越）
        if (!closed && i === 0 && j === segs.length - 1 && h.ta <= END_TOL && h.tb >= 1 - END_TOL) continue
        // 忽略退化为同一节点的假交
        const nodeA = h.ta <= END_TOL ? i : h.ta >= 1 - END_TOL ? (i + 1) % n : -1
        const nodeB = h.tb <= END_TOL ? j : h.tb >= 1 - END_TOL ? (j + 1) % n : -1
        if (nodeA >= 0 && nodeA === nodeB) continue
        hits.push({ x: h.x, y: h.y, level: sa.level, segA: i, ta: h.ta, segB: j, tb: h.tb })
      }
    }
  }

  // 去重（防止极近多采样命中同一点）
  const out = []
  for (const h of hits) {
    const dup = out.some(
      (p) =>
        p.level === h.level &&
        Math.hypot(p.x - h.x, p.y - h.y) <= 1e-4 &&
        ((p.segA === h.segA && p.segB === h.segB) || (p.segA === h.segB && p.segB === h.segA)),
    )
    if (!dup) out.push(h)
  }
  return out
}

/** 按局部段序列 `segIndices` 重映 `spans` 或 `styleRanges` */
function remapRangesToPiece(ranges, segIndexToLocal) {
  if (!Array.isArray(ranges) || !ranges.length) return []
  const out = []
  for (const r of ranges) {
    if (!r || !Number.isFinite(r.from) || !Number.isFinite(r.to)) continue
    const locals = []
    for (let s = Math.trunc(r.from); s <= Math.trunc(r.to); s++) {
      const local = segIndexToLocal.get(s)
      if (local !== undefined) locals.push(local)
    }
    if (!locals.length) continue
    locals.sort((a, b) => a - b)
    let start = locals[0]
    let prev = locals[0]
    for (let k = 1; k <= locals.length; k++) {
      if (k < locals.length && locals[k] === prev + 1) {
        prev = locals[k]
        continue
      }
      out.push({ ...r, from: start, to: prev })
      if (k < locals.length) {
        start = locals[k]
        prev = locals[k]
      }
    }
  }
  return out
}

/** 从展开后的道路按节点下标序列切出一段开放子路 */
function slicePiece(road, pieceId, nodeIndices, segIndices) {
  const pts = road.points
  const count = nodeIndices.length
  const out = new Array(count * STRIDE)
  for (let i = 0; i < count; i++) {
    const src = nodeIndices[i] * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = pts[src + s]
  }
  // 开放子路首点 in、尾点 out 归零
  out[3] = out[0]
  out[4] = out[1]
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]

  const segMap = new Map()
  for (let i = 0; i < segIndices.length; i++) segMap.set(segIndices[i], i)

  const next = {
    ...road,
    id: pieceId,
    closed: false,
    points: out,
    spans: remapRangesToPiece(road.spans, segMap),
    styleRanges: remapRangesToPiece(road.styleRanges, segMap),
  }
  return next
}

/**
 * 将一条同 level 自交的道路在全部自交点处拆分，并写入共享节点 `junction`。
 * 无自交时原样返回 `{ project, changed: false, crossings: 0, pieces: 1 }`。
 *
 * @param {object} project
 * @param {string} roadId
 * @returns {{project:object, changed:boolean, crossings:number, pieces:number, newIds:string[]}}
 */
export function splitSelfIntersectingRoad(project, roadId) {
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const roadIdx = roads.findIndex((r) => r?.id === roadId)
  if (roadIdx < 0) return { project, changed: false, crossings: 0, pieces: 0, newIds: [] }
  const road = roads[roadIdx]
  const hits = findRoadSelfIntersections(road)
  if (!hits.length) return { project, changed: false, crossings: 0, pieces: 1, newIds: [] }

  const origN = nodeCount(road.points)
  const closed = !!road.closed

  // ① 收集每段需要插入的内部参数 t，以及已经落在现存节点上的切点
  /** @type {Map<number, number[]>} seg -> sorted unique ts in (END_TOL, 1-END_TOL) */
  const splitsBySeg = new Map()
  /** 已存在的节点下标切点（随后随插点同步平移） */
  const cutNodes = new Set()

  const addCut = (seg, t) => {
    if (t <= END_TOL) {
      cutNodes.add(seg)
    } else if (t >= 1 - END_TOL) {
      cutNodes.add((seg + 1) % origN)
    } else {
      let arr = splitsBySeg.get(seg)
      if (!arr) {
        arr = []
        splitsBySeg.set(seg, arr)
      }
      if (!arr.some((v) => Math.abs(v - t) < 1e-4)) arr.push(t)
    }
  }
  for (const h of hits) {
    addCut(h.segA, h.ta)
    addCut(h.segB, h.tb)
  }

  // ② 按段号从大到小、同段 t 从大到小精确插点（同段多个 t 用 t / prevT 重缩放）
  let workRoad = {
    ...road,
    points: road.points.slice(),
    spans: Array.isArray(road.spans) ? road.spans.map((s) => ({ ...s })) : [],
    styleRanges: Array.isArray(road.styleRanges) ? road.styleRanges.map((s) => ({ ...s })) : [],
  }
  let workProject = project

  const segList = [...splitsBySeg.keys()].sort((a, b) => b - a)
  const shiftCutSet = (insertedIdx) => {
    const nextSet = new Set()
    for (const idx of cutNodes) nextSet.add(idx >= insertedIdx ? idx + 1 : idx)
    cutNodes.clear()
    for (const idx of nextSet) cutNodes.add(idx)
  }

  for (const seg of segList) {
    const ts = splitsBySeg.get(seg).sort((a, b) => b - a) // 降序：先拆大的 t
    let upper = 1
    for (const t of ts) {
      const localT = upper > 1e-9 ? t / upper : t
      const ins = insertNodeAtT(workRoad.points, workRoad.spans, seg, localT, {
        closed,
        preciseHandles: true,
      })
      if (!ins) continue
      workRoad.points = ins.points
      workRoad.spans = ins.spans
      workRoad.styleRanges = remapRanges(workRoad.styleRanges, 'insert', { index: ins.index })
      workProject = shiftJunctionNodes(workProject, road.id, ins.index)
      shiftCutSet(ins.index)
      cutNodes.add(ins.index)
      upper = t
    }
  }

  const totalN = nodeCount(workRoad.points)
  const cuts = [...cutNodes].filter((i) => i >= 0 && i < totalN).sort((a, b) => a - b)
  if (!cuts.length) return { project, changed: false, crossings: 0, pieces: 1, newIds: [] }

  // ③ 按切点切出全部开放子路
  const pieceSpecs = []
  if (closed) {
    for (let k = 0; k < cuts.length; k++) {
      const start = cuts[k]
      const end = cuts[(k + 1) % cuts.length]
      const nodeIndices = []
      const segIndices = []
      let cur = start
      let guard = 0
      while (guard <= totalN) {
        nodeIndices.push(cur)
        if (cur === end && guard > 0) break
        segIndices.push(cur)
        cur = (cur + 1) % totalN
        guard += 1
      }
      if (nodeIndices.length >= 2) pieceSpecs.push({ nodeIndices, segIndices })
    }
  } else {
    const bounds = [0, ...cuts, totalN - 1]
    const uniq = []
    for (const b of bounds) {
      if (!uniq.length || uniq[uniq.length - 1] !== b) uniq.push(b)
    }
    for (let k = 0; k + 1 < uniq.length; k++) {
      const a = uniq[k]
      const b = uniq[k + 1]
      if (b <= a) continue
      const nodeIndices = []
      const segIndices = []
      for (let i = a; i <= b; i++) nodeIndices.push(i)
      for (let i = a; i < b; i++) segIndices.push(i)
      pieceSpecs.push({ nodeIndices, segIndices })
    }
  }
  if (pieceSpecs.length <= 1) return { project, changed: false, crossings: 0, pieces: 1, newIds: [] }

  // ④ 分配 ID（首段保留原 id，其余依次递增）
  const { max } = scanProject(workProject)
  let nextNum = (max.road ?? 0) + 1
  const prefix = idPrefix('road')
  const pieceRoads = []
  const newIds = []
  /** oldNodeIndex -> Array<{road:string, node:number}> */
  const nodeBackMap = new Map()

  for (let p = 0; p < pieceSpecs.length; p++) {
    const id = p === 0 ? road.id : `${prefix}_${nextNum++}`
    if (p > 0) newIds.push(id)
    const spec = pieceSpecs[p]
    const pieceRoad = slicePiece(workRoad, id, spec.nodeIndices, spec.segIndices)
    pieceRoads.push(pieceRoad)
    for (let localIdx = 0; localIdx < spec.nodeIndices.length; localIdx++) {
      const oldIdx = spec.nodeIndices[localIdx]
      let arr = nodeBackMap.get(oldIdx)
      if (!arr) {
        arr = []
        nodeBackMap.set(oldIdx, arr)
      }
      arr.push({ road: id, node: localIdx })
    }
  }

  // 替换原道路并重映已有 junction
  const nextRoads = roads.slice()
  nextRoads.splice(roadIdx, 1, ...pieceRoads)
  let outProject = { ...workProject, roads: nextRoads }

  outProject = mapJunctions(outProject, (junction) => {
    const remapList = (list) => {
      const res = []
      for (const m of list ?? []) {
        if (m.road !== road.id) {
          res.push(m)
          continue
        }
        const targets = nodeBackMap.get(m.node)
        if (targets?.length) {
          for (const t of targets) res.push({ ...m, road: t.road, node: t.node })
        }
      }
      return res
    }
    return { ...junction, members: remapList(junction.members), inserted: remapList(junction.inserted) }
  })

  // ⑤ 在每处自交点写入多路共享 junction（按量化坐标 + level 聚合全部相交子路端点）
  const crossingBuckets = new Map()
  for (const h of hits) {
    const qx = roundCoord(h.x)
    const qy = roundCoord(h.y)
    const key = `${qx}|${qy}|${h.level}`
    if (!crossingBuckets.has(key)) crossingBuckets.set(key, { x: h.x, y: h.y, level: h.level })
  }

  for (const cross of crossingBuckets.values()) {
    const members = []
    for (const pr of pieceRoads) {
      const pn = nodeCount(pr.points)
      for (const endIdx of [0, pn - 1]) {
        const px = pr.points[endIdx * STRIDE]
        const py = pr.points[endIdx * STRIDE + 1]
        if (Math.hypot(px - cross.x, py - cross.y) <= 2e-4) {
          members.push({ road: pr.id, node: endIdx })
        }
      }
    }
    if (members.length >= 2) {
      outProject = addJunction(outProject, { level: cross.level, members })
    }
  }

  return {
    project: outProject,
    changed: true,
    crossings: crossingBuckets.size,
    pieces: pieceRoads.length,
    newIds,
  }
}

/** 构造自交拆分命令对象 */
export function splitSelfIntersectingRoadCommand(roadId) {
  return {
    id: 'road.self-split',
    label: '道路自交自动拆分',
    apply: (project) => splitSelfIntersectingRoad(project, roadId).project,
  }
}

/* ============================================================
 * Store 挂载层（与 withRegionSettle 同口径，两步历史 + 状态栏提示）
 * ============================================================ */

function roadMapOf(project) {
  const map = new Map()
  for (const road of project?.roads ?? []) if (road?.id) map.set(road.id, road)
  return map
}

function changedRoadIds(beforeMap, project) {
  const out = []
  for (const road of project?.roads ?? []) {
    if (!road?.id) continue
    if (beforeMap.get(road.id) !== road) out.push(road.id)
  }
  return out
}

/**
 * 包装 store：在 `dispatch` 与 `commitTransaction` 后检测变动的道路，
 * 若出现同 level 自交，额外用原始 store 落一步拆分命令（两步历史，Ctrl+Z 先回自交原状）。
 *
 * @param {object} store
 * @param {{onNotice?:(text:string)=>void}} [options]
 */
export function withRoadSettle(store, options = {}) {
  if (!store || typeof store.getState !== 'function' || typeof store.dispatch !== 'function') {
    throw new TypeError('withRoadSettle 需要一个 store')
  }
  const onNotice = typeof options.onNotice === 'function' ? options.onNotice : () => {}
  let baseRoads = roadMapOf(store.getState().project)
  const last = []

  function settleChanged(beforeMap, project) {
    if (store.getState().transaction) return
    const ids = changedRoadIds(beforeMap, project)
    if (!ids.length) return
    for (const id of ids) {
      const current = store.getState().project
      const road = (current.roads ?? []).find((r) => r?.id === id)
      if (!road) continue
      const hits = findRoadSelfIntersections(road)
      if (!hits.length) continue
      const preview = splitSelfIntersectingRoad(current, id)
      if (!preview.changed) continue
      const applied = store.dispatch(splitSelfIntersectingRoadCommand(id))
      if (applied) {
        last.push({ id, crossings: preview.crossings, pieces: preview.pieces })
        while (last.length > 12) last.shift()
        onNotice(`道路存在自交，已在 ${preview.crossings} 处交点拆成 ${preview.pieces} 段，Ctrl+Z 可回退`)
      }
    }
  }

  return {
    ...store,
    dispatch(command) {
      const before = store.getState().project
      const next = store.dispatch(command)
      if (next && next !== before) settleChanged(roadMapOf(before), next)
      return next
    },
    beginTransaction(label) {
      baseRoads = roadMapOf(store.getState().project)
      return store.beginTransaction(label)
    },
    commitTransaction() {
      const result = store.commitTransaction()
      if (result?.committed) settleChanged(baseRoads, store.getState().project)
      baseRoads = roadMapOf(store.getState().project)
      return result
    },
    roadSettle: {
      stats: () => ({ last: last.slice(-6) }),
    },
  }
}
