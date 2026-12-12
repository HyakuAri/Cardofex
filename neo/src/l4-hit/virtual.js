/**
 * l4-hit · 虚拟节点（规范 §6.8，决策 D21 / D22）
 *
 * **定义**：两条或更多**同 level**的道路几何在坐标上相交，交点处派生一个虚拟节点。
 * 它**不在 `Project` 里**、不改 `points`、不写 junction —— 只是"可交互的派生点"：
 * 可以命中、可以单独选中（每条路各一个 `virtual` 条目，绑定自己的 `t`）、
 * 默认拖动会物化全部成员（`l5-commands/virtual.js`）。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 候选 `bezier-js` 的 `intersects`：它按"两条贝塞尔求交"给参数对，但本项目要的是
 * **N 条路在同一坐标聚类成一个节点** + 每条路的 `t` + "该点已有真实节点"的合并判定；
 * 这些是领域语义。曲线求交本质是数值问题，这里用**定步长采样 + 折线求交 + 曲线参数校正**
 * （直线段只需一次解析求交），曲线求值与切线复用 `bezier.js`。
 *
 * ── 精度 ────────────────────────────────────────────────────────
 * 折线求交给出初值，再用两条曲线的切向量迭代到共同交点。
 * 直线互交直接返回解析结果；曲线不能收敛时须确认两条实际曲线仍在聚类容差内。
 *
 * ── 规模（规范 §15）──────────────────────────────────────────────
 * E-4.1 **逐对全量算**，但入口都带预筛：命中只扫光标附近包围盒内的路、
 * `Shift+X` 只扫一条路 × 其余路；大图接 `l0-spatial` 预筛留波次 2。
 */

import { pointAt, segmentAt, segmentCount, tangentAt } from '../l0-geom/bezier.js'
import { nodeCount } from '../l0-model/nodes.js'
import { virtualEntry } from './address.js'

/** 坐标量化口径（与 `roundCoord` 一致：1e-6 km = 1 mm） */
const QUANT = 1e6
/** 聚类容差：不同道路对算出的同一交点，直线精确、曲线有采样误差 */
const CLUSTER_TOL = 1e-5
/** 一条曲线的采样段数（直线段直接跳过采样） */
const CURVE_SAMPLES = 48

function quant(v) {
  return Math.round(v * QUANT) / QUANT
}

function nodeKey(points, index) {
  const k = index * 7
  return `${quant(points[k])}|${quant(points[k + 1])}|${quant(points[k + 2] ?? 0)}`
}

export function levelOfRoad(road) {
  const n = Number(road?.level)
  return Number.isFinite(n) ? n : 0
}

function roadBounds(road) {
  const points = road?.points
  const n = nodeCount(points)
  if (!n) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const k = i * 7
    const x = points[k]
    const y = points[k + 1]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    const ox = points[k + 5]
    const oy = points[k + 6]
    if (ox < minX) minX = ox
    if (oy < minY) minY = oy
    if (ox > maxX) maxX = ox
    if (oy > maxY) maxY = oy
    const ix = points[k + 3]
    const iy = points[k + 4]
    if (ix < minX) minX = ix
    if (iy < minY) minY = iy
    if (ix > maxX) maxX = ix
    if (iy > maxY) maxY = iy
  }
  return { minX, minY, maxX, maxY }
}

function boxesOverlap(a, b, pad = 0) {
  if (!a || !b) return false
  return a.minX - pad <= b.maxX && b.minX - pad <= a.maxX && a.minY - pad <= b.maxY && b.minY - pad <= a.maxY
}

/** 段的折线采样（每条边带 `u` 区间端点；直线段只有一条边） */
function polylineOfSegment(seg) {
  if (seg.straight) {
    return [
      { x: seg.p0.x, y: seg.p0.y, u: 0 },
      { x: seg.p3.x, y: seg.p3.y, u: 1 },
    ]
  }
  const out = []
  for (let i = 0; i <= CURVE_SAMPLES; i++) {
    const u = i / CURVE_SAMPLES
    const p = pointAt(seg, u)
    out.push({ x: p.x, y: p.y, u })
  }
  return out
}

/** 两条线段的交点（参数 u/v ∈ [0,1]）；平行/退化返回 null */
function segmentIntersection(p1, p2, p3, p4) {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x)
  if (!(Math.abs(d) > 1e-14)) return null
  const u = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d
  const v = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d
  // 端点相交是常态（路端落在另一条路上）：留 1e-9 的浮点容差
  if (!(u >= -1e-9 && u <= 1 + 1e-9 && v >= -1e-9 && v <= 1 + 1e-9)) return null
  return { x: p1.x + u * (p2.x - p1.x), y: p1.y + u * (p2.y - p1.y), u, v }
}

/** 折线上的交点可能偏离真实曲线，需同时校正两条路的参数与交点坐标。 */
function refineIntersection(a, b, ta, tb) {
  let nearest = null
  for (let i = 0; i < 10; i++) {
    const pa = pointAt(a, ta)
    const pb = pointAt(b, tb)
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const distance = Math.hypot(dx, dy)
    const point = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2, ta, tb }
    if (distance <= 1e-9) return point
    if (distance <= CLUSTER_TOL) nearest = point
    const va = tangentAt(a, ta)
    const vb = tangentAt(b, tb)
    const det = va.x * vb.y - va.y * vb.x
    if (Math.abs(det) <= 1e-12 * Math.hypot(va.x, va.y) * Math.hypot(vb.x, vb.y)) break
    const nextA = ta + (dx * vb.y - dy * vb.x) / det
    const nextB = tb + (dx * va.y - dy * va.x) / det
    if (nextA < -1e-9 || nextA > 1 + 1e-9 || nextB < -1e-9 || nextB > 1 + 1e-9) break
    ta = clamp01(nextA)
    tb = clamp01(nextB)
  }
  return nearest
}

/**
 * 一对道路的交叉点（同 level 才返回；各自带回段下标与精确 `t`）。
 * @param {object} a @param {object} b
 * @returns {Array<{x:number, y:number, level:number, members:Array<{road:string, seg:number, t:number}>}>}
 */
export function roadIntersections(a, b) {
  if (!a || !b || !a.id || !b.id || a.id === b.id) return []
  if (levelOfRoad(a) !== levelOfRoad(b)) return []
  const boundsA = roadBounds(a)
  const boundsB = roadBounds(b)
  if (!boxesOverlap(boundsA, boundsB)) return []
  const countA = segmentCount(a.points, !!a.closed)
  const countB = segmentCount(b.points, !!b.closed)
  const out = []
  for (let i = 0; i < countA; i++) {
    const segA = segmentAt(a.points, i, !!a.closed)
    if (!segA) continue
    const pa = polylineOfSegment(segA)
    for (let j = 0; j < countB; j++) {
      const segB = segmentAt(b.points, j, !!b.closed)
      if (!segB) continue
      const pb = polylineOfSegment(segB)
      for (let m = 0; m + 1 < pa.length; m++) {
        for (let n = 0; n + 1 < pb.length; n++) {
          const hit = segmentIntersection(pa[m], pa[m + 1], pb[n], pb[n + 1])
          if (!hit) continue
          const ta = clamp01(pa[m].u + (pa[m + 1].u - pa[m].u) * hit.u)
          const tb = clamp01(pb[n].u + (pb[n + 1].u - pb[n].u) * hit.v)
          const point = segA.straight && segB.straight
            ? { ...hit, ta, tb }
            : refineIntersection(segA, segB, ta, tb)
          if (!point) continue
          out.push({
            x: point.x,
            y: point.y,
            level: levelOfRoad(a),
            members: [
              { road: a.id, seg: i, t: point.ta },
              { road: b.id, seg: j, t: point.tb },
            ],
          })
        }
      }
    }
  }
  return out
}

/** 参与派生的道路：可见、未锁定、有至少 2 个节点 */
function candidateRoads(project, options = {}) {
  const list = []
  for (const road of Array.isArray(project?.roads) ? project.roads : []) {
    if (!road || !road.id || !Array.isArray(road.points)) continue
    if (nodeCount(road.points) < 2) continue
    if (road.visible === false) continue
    if (options.includeLocked !== true && road.locked === true) continue
    const bounds = roadBounds(road)
    if (!bounds) continue
    list.push({ road, bounds })
  }
  return list
}

/**
 * 派生虚拟节点。
 *
 * @param {object} project
 * @param {{
 *   near?: {x:number, y:number}, radius?: number,   // 只看光标附近（世界 km）
 *   roadId?: string,                                // 只看与这条相关的
 *   includeLocked?: boolean,
 * }} [options] 都不给 = 全量逐对（测试 / 小图）
 * @returns {Array<{x:number, y:number, level:number,
 *   members:Array<{road:string, seg:number, t:number}>,
 *   existing:Array<{road:string, node:number}>}>}
 */
export function virtualNodes(project, options = {}) {
  const roads = candidateRoads(project, options)
  /** @type {Array<{road:object, bounds:object}>} */
  let pool = roads
  if (options.roadId) {
    const anchor = roads.find((item) => item.road.id === options.roadId)
    if (!anchor) return []
    pool = roads.filter((item) => item.road.id === options.roadId || boxesOverlap(anchor.bounds, item.bounds))
  } else if (options.near) {
    const r = Number(options.radius) > 0 ? Number(options.radius) : 0
    const x = Number(options.near.x)
    const y = Number(options.near.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return []
    const pointBox = { minX: x, minY: y, maxX: x, maxY: y }
    pool = roads.filter((item) => boxesOverlap(item.bounds, pointBox, r))
  }
  if (pool.length < 2) return []

  /** @type {Array<{x:number,y:number,level:number,members:Array}>} */
  const raw = []
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      const a = pool[i].road
      const b = pool[j].road
      if (options.roadId && a.id !== options.roadId && b.id !== options.roadId) continue
      const hits = roadIntersections(a, b)
      for (const hit of hits) raw.push(hit)
    }
  }
  return raw.length ? clusterIntersections(project, raw) : []
}

/** 交点聚类 → 虚拟节点（每条路一个成员；同点已有真实节点的路进 `existing`） */
function clusterIntersections(project, raw) {
  const clusters = []
  for (const hit of raw) {
    let target = null
    for (const cluster of clusters) {
      if (cluster.level === hit.level && Math.abs(cluster.x - hit.x) <= CLUSTER_TOL && Math.abs(cluster.y - hit.y) <= CLUSTER_TOL) {
        target = cluster
        break
      }
    }
    if (!target) {
      target = { x: hit.x, y: hit.y, level: hit.level, xs: [], ys: [], members: new Map() }
      clusters.push(target)
    }
    target.xs.push(hit.x)
    target.ys.push(hit.y)
    for (const member of hit.members) {
      const prev = target.members.get(member.road)
      if (!prev) target.members.set(member.road, { ...member })
    }
  }

  const nodeIndex = buildNodeIndex(project)
  const out = []
  for (const cluster of clusters) {
    const x = average(cluster.xs)
    const y = average(cluster.ys)
    const members = []
    const existing = []
    for (const item of cluster.members.values()) {
      const node = nodeAtPoint(nodeIndex, item.road, x, y)
      if (node !== null) existing.push({ road: item.road, node })
      else members.push(item)
    }
    const roadsAtPoint = members.length + existing.length
    if (roadsAtPoint < 2) continue
    // 每条路都没有"未物化的交点"时，这里已经是真实节点/路口，不派生虚拟节点
    if (!members.length) continue
    out.push({ x, y, level: cluster.level, members, existing })
  }
  return out
}

function average(list) {
  if (!list.length) return 0
  let sum = 0
  for (const v of list) sum += v
  return sum / list.length
}

/** `road → Map(节点坐标key → 下标)`：判"这个交点在这条路上已有真实节点" */
function buildNodeIndex(project) {
  const map = new Map()
  for (const road of Array.isArray(project?.roads) ? project.roads : []) {
    if (!road?.id || !Array.isArray(road.points)) continue
    const n = nodeCount(road.points)
    const keys = new Map()
    for (let i = 0; i < n; i++) {
      const key = `${quant(road.points[i * 7])}|${quant(road.points[i * 7 + 1])}`
      if (!keys.has(key)) keys.set(key, i)
    }
    map.set(road.id, keys)
  }
  return map
}

function nodeAtPoint(index, roadId, x, y) {
  const keys = index.get(roadId)
  if (!keys) return null
  const node = keys.get(`${quant(x)}|${quant(y)}`)
  return node === undefined ? null : node
}

/**
 * 由段号与 t 找虚拟节点。多选 X 已修改过道路时，用原始交点位置重新查找。
 * @param {object} project @param {{kind:string, id:string, seg?:number, t:number}} entry
 * @param {{x:number,y:number}} [point]
 * @returns {object|null} 虚拟节点（含 `members` / `existing`）
 */
export function clusterOfEntry(project, entry, point) {
  if (!entry?.id || !Number.isFinite(entry.t)) return null
  let best = null
  for (const cluster of virtualNodes(project, { roadId: entry.id })) {
    const mine = cluster.members.find((member) => member.road === entry.id)
    if (!mine) continue
    if (!point && Number.isInteger(entry.seg) && mine.seg !== entry.seg) continue
    const dist = point ? Math.hypot(cluster.x - point.x, cluster.y - point.y) : Math.abs(mine.t - entry.t)
    if (!best || dist < best.dist) best = { cluster, dist }
  }
  if (!best || best.dist > (point ? CLUSTER_TOL : 1e-6)) return null
  return best.cluster
}

/** 路上 `t` 的世界点（`t` 是段内参数） */
export function pointAtT(road, t, seg) {
  const closed = !!road?.closed
  const count = segmentCount(road.points, closed)
  if (!count) return null
  if (Number.isInteger(seg) && seg >= 0 && seg < count) {
    const s = segmentAt(road.points, seg, closed)
    return s ? pointAt(s, clamp01(t)) : null
  }
  // 没给段号：`t` 视为整条路径的归一化位置（虚拟条目一定带 seg，这里只是兜底）
  const s = segmentAt(road.points, Math.min(count - 1, Math.max(0, Math.floor(t * count))), closed)
  return s ? pointAt(s, clamp01(t)) : null
}

function clamp01(t) {
  const n = Number(t)
  if (!Number.isFinite(n)) return 0
  return n < 0 ? 0 : n > 1 ? 1 : n
}

/**
 * 虚拟节点的**每条路一个**选区条目。
 * @param {object} cluster
 * @returns {Array<{kind:'road', id:string, type:'virtual', t:number, seg:number}>}
 */
export function virtualEntriesOf(cluster) {
  return (cluster?.members ?? []).map((member) => virtualEntry('road', member.road, member.t, member.seg))
}
