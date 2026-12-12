/**
 * l1-derive · 端帽压制（C 线 · 坑 7）
 *
 * 问题：`ctx.lineCap = 'round'` 是**整条路径两端**共用的。路口里的断头如果也画圆头，
 * 就多出一个半径 = 半个路宽的半圆，凸到路口里 —— 视觉上像"路穿过了路口"（坑 7）。
 *
 * 规则只有一条：**端点与别的道路的真共享节点重合 → butt（压掉）；否则 round（断头要有圆头）**。
 * - "真共享节点"= 坐标（含 z）完全相同。这是 D12 · 12.6 的定义，不是"看起来接上了"；
 * - 同一坐标但 z 不同（桥端跨在地面路上方）**不算连接**，照常 round；
 * - 闭合路没有端点（`closePath` 本来就不产生端帽），返回 `none`；
 * - 只管端帽，不管接头偏移（`attach` 是 D12 的绘制偏移，见 `l1-profile/section`）。
 *
 * ── 为什么只做判定、不直接改绘制 ─────────────────────────────
 * `DrawItem` 的 `lineCap` 是整条项的一个值（`types.js`），一条路两端要求不同时，
 * 只能由**建场景**把它拆成两段（或把圆头补成一个圆）。那是波次 2 `l2-scene/build` 的活；
 * 本模块输出"每条路两端各是什么帽"，建场景按它拆/补即可。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `collectCaps()` 返回 `{byRoad, stats}`：`stats` 里 butt / round / none 各多少个端点，
 * 以及索引里有多少个共享节点 —— 端帽数量对不上时，先看这三个数。
 */

import RBush from 'rbush'
import { STRIDE, pointAt, segmentAt } from '../l0-geom/bezier.js'

/** 端帽取值（与 Canvas `lineCap` 同名，另外多一个 `none` 表示闭合路无端点） */
export const CAP_ROUND = 'round'
export const CAP_BUTT = 'butt'
export const CAP_NONE = 'none'

/** 坐标量化精度：1e-6 km = 1 mm，与 `vector.roundCoord` 一致 */
const QUANT = 1e6

function q(v) {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n * QUANT) / QUANT : 0
}

/**
 * 节点身份的键（坐标 + z）。
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {string}
 */
export function nodeKey(x, y, z) {
  return `${q(x)},${q(y)},${q(z)}`
}

/**
 * 建"节点 → 有哪些路的节点在这"的索引（只收端点与所有节点，不做空间索引）。
 * 端帽只关心**端点**，但共享判定要拿端点去比**对方的所有节点**（T 型路口是对方中点）。
 * @param {{roads:Array}} project
 * @returns {Map<string, {x:number, y:number, z:number, roads:Set<string>}>}
 */
export function buildNodeIndex(project) {
  const index = new Map()
  const roads = Array.isArray(project?.roads) ? project.roads : []
  for (const road of roads) {
    if (!road || !Array.isArray(road.points)) continue
    const id = String(road.id ?? '')
    const n = Math.floor(road.points.length / 7)
    for (let i = 0; i < n; i++) {
      const k = i * 7
      const key = nodeKey(road.points[k], road.points[k + 1], road.points[k + 2])
      let rec = index.get(key)
      if (!rec) {
        rec = { x: road.points[k], y: road.points[k + 1], z: road.points[k + 2], roads: new Set() }
        index.set(key, rec)
      }
      rec.roads.add(id)
    }
  }
  return index
}

/**
 * 一条路的两个端点（闭合路 / 少于两个节点 → null）。
 * @param {object} road
 * @returns {{start:{x:number,y:number,z:number}, end:{x:number,y:number,z:number}}|null}
 */
export function roadEndpoints(road) {
  if (!road || road.closed || !Array.isArray(road.points)) return null
  const n = Math.floor(road.points.length / 7)
  if (n < 2) return null
  const k0 = 0
  const k1 = (n - 1) * 7
  return {
    start: { x: road.points[k0], y: road.points[k0 + 1], z: road.points[k0 + 2] },
    end: { x: road.points[k1], y: road.points[k1 + 1], z: road.points[k1 + 2] },
  }
}

/**
 * 端点是否被"别的路"占着（同坐标 + 同 z）。
 * 只比同一 id 自己不算 —— 一条 U 形路自己的两个端点重合不是路口。
 * @param {{x:number,y:number,z:number}} pt
 * @param {string} roadId
 * @param {Map} index
 * @returns {boolean}
 */
export function isSharedEndpoint(pt, roadId, index) {
  if (!pt || !index) return false
  const rec = index.get(nodeKey(pt.x, pt.y, pt.z))
  if (!rec) return false
  for (const id of rec.roads) if (id !== String(roadId)) return true
  return false
}

/**
 * 一条路两端的端帽。
 * @param {object} road
 * @param {Map} index `buildNodeIndex(project)`
 * @returns {{start:'round'|'butt'|'none', end:'round'|'butt'|'none', shared:{start:boolean,end:boolean}}}
 */
export function capsForRoad(road, index) {
  const ends = roadEndpoints(road)
  if (!ends) return { start: CAP_NONE, end: CAP_NONE, shared: { start: false, end: false } }
  const sharedStart = isSharedEndpoint(ends.start, road?.id, index)
  const sharedEnd = isSharedEndpoint(ends.end, road?.id, index)
  return {
    start: sharedStart ? CAP_BUTT : CAP_ROUND,
    end: sharedEnd ? CAP_BUTT : CAP_ROUND,
    shared: { start: sharedStart, end: sharedEnd },
  }
}

const VIRTUAL_TOUCH_TOL = 1e-3

function roadLevelAtSeg(road, seg) {
  let lv = Number.isFinite(road?.level) ? Math.trunc(road.level) : 0
  if (Array.isArray(road?.spans)) {
    for (const sp of road.spans) {
      if (sp && seg >= Number(sp.from) && seg <= Number(sp.to) && Number.isFinite(sp.level)) {
        lv = Math.trunc(sp.level)
      }
    }
  }
  return lv
}

function roadBBox(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < points.length; i += STRIDE) {
    for (const off of [0, 3, 5]) {
      const x = points[i + off]
      const y = points[i + off + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  return { minX, minY, maxX, maxY }
}

function distToLineSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-16) return Math.hypot(px - ax, py - ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / len2
  if (t < 0) t = 0
  else if (t > 1) t = 1
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t))
}

function distToBezierSeg(px, py, seg) {
  const straight =
    Math.abs(seg.x0 - seg.cx0) < 1e-9 &&
    Math.abs(seg.y0 - seg.cy0) < 1e-9 &&
    Math.abs(seg.x1 - seg.cx1) < 1e-9 &&
    Math.abs(seg.y1 - seg.cy1) < 1e-9
  if (straight) return distToLineSeg(px, py, seg.x0, seg.y0, seg.x1, seg.y1)
  const N = 16
  let best = Infinity
  let prev = pointAt(seg, 0)
  for (let i = 1; i <= N; i++) {
    const cur = pointAt(seg, i / N)
    const d = distToLineSeg(px, py, prev.x, prev.y, cur.x, cur.y)
    if (d < best) best = d
    prev = cur
  }
  return best
}

function touchesOtherRoadSegment(pt, roadId, level, roadEntries) {
  const nearby = roadEntries.search({
    minX: pt.x - VIRTUAL_TOUCH_TOL, minY: pt.y - VIRTUAL_TOUCH_TOL,
    maxX: pt.x + VIRTUAL_TOUCH_TOL, maxY: pt.y + VIRTUAL_TOUCH_TOL,
  })
  for (const entry of nearby) {
    if (entry.id === roadId) continue
    const b = entry
    if (
      pt.x < b.minX - VIRTUAL_TOUCH_TOL ||
      pt.x > b.maxX + VIRTUAL_TOUCH_TOL ||
      pt.y < b.minY - VIRTUAL_TOUCH_TOL ||
      pt.y > b.maxY + VIRTUAL_TOUCH_TOL
    ) {
      continue
    }
    const other = entry.road
    const n = entry.nodes
    const segCount = other.closed ? n : n - 1
    for (let s = 0; s < segCount; s++) {
      if (roadLevelAtSeg(other, s) !== level) continue
      const z0 = other.points[s * STRIDE + 2] ?? 0
      const z1 = other.points[((s + 1) % n) * STRIDE + 2] ?? 0
      const segZ = (z0 + z1) * 0.5
      if (Math.abs(segZ - (pt.z ?? 0)) > VIRTUAL_TOUCH_TOL) continue
      const seg = segmentAt(other.points, s, !!other.closed)
      if (!seg) continue
      if (distToBezierSeg(pt.x, pt.y, seg) <= VIRTUAL_TOUCH_TOL) return true
    }
  }
  return false
}

/**
 * 全工程的端帽计划（同时覆盖真共享节点、路口/侧边附着记录、同层虚拟 T 路口贴边）。
 * @param {{roads:Array, junctions?:Array}} project
 * @returns {{byRoad: Map<string, {start:string,end:string,shared:object}>, stats:object}}
 */
export function collectCaps(project) {
  const byRoad = new Map()
  const stats = { roads: 0, butt: 0, round: 0, none: 0, sharedNodes: 0, virtualButt: 0 }
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const junctionNodeKeys = new Set()
  if (Array.isArray(project?.junctions)) {
    for (const j of project.junctions) {
      if (!j || !Array.isArray(j.members) || j.members.length < 2) continue
      for (const m of j.members) {
        if (m?.road && Number.isInteger(m.node)) junctionNodeKeys.add(`${m.road}#${m.node}`)
      }
    }
  }
  const boxes = []
  for (const road of roads) {
    if (!road || !road.id || !Array.isArray(road.points)) continue
    const nodes = Math.floor(road.points.length / STRIDE)
    if (nodes < 2) continue
    boxes.push({ id: String(road.id), road, nodes, ...roadBBox(road.points) })
  }
  const roadEntries = new RBush().load(boxes)
  // 孤立道路不会共享节点。边界外扩一个量化单位，避免漏掉舍入后重合的端点。
  const isolated = new Set()
  const canSkip = boxes.length === roads.length
  const pad = 1 / QUANT
  for (const b of canSkip ? boxes : []) {
    const hits = roadEntries.search({
      minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad,
    })
    if (hits.length === 1) isolated.add(b.road)
  }
  const index = buildNodeIndex({ roads: roads.filter(road => !isolated.has(road)) })
  for (const rec of index.values()) if (rec.roads.size > 1) stats.sharedNodes++


  for (const road of roads) {
    if (!road || !road.id) continue
    const caps = capsForRoad(road, index)
    const ends = roadEndpoints(road)
    if (ends) {
      const id = String(road.id)
      const n = Math.floor(road.points.length / STRIDE)
      if (caps.start === CAP_ROUND) {
        const hit =
          Boolean(road.attach?.start) ||
          junctionNodeKeys.has(`${id}#0`) ||
          touchesOtherRoadSegment(ends.start, id, roadLevelAtSeg(road, 0), roadEntries)
        if (hit) {
          caps.start = CAP_BUTT
          caps.shared.start = true
          stats.virtualButt += 1
        }
      }
      if (caps.end === CAP_ROUND) {
        const hit =
          Boolean(road.attach?.end) ||
          junctionNodeKeys.has(`${id}#${n - 1}`) ||
          touchesOtherRoadSegment(ends.end, id, roadLevelAtSeg(road, Math.max(0, n - 2)), roadEntries)
        if (hit) {
          caps.end = CAP_BUTT
          caps.shared.end = true
          stats.virtualButt += 1
        }
      }
    }
    byRoad.set(String(road.id), caps)
    stats.roads += 1
    for (const end of ['start', 'end']) {
      if (caps[end] === CAP_BUTT) stats.butt += 1
      else if (caps[end] === CAP_ROUND) stats.round += 1
      else stats.none += 1
    }
  }
  return { byRoad, stats }
}
