/**
 * l0-geom · 道路网闭合街区最小面追踪（D56：POI 街区自动填充，纯函数、零 DOM）
 *
 * 算法：
 * 1. 收集点击点邻域内的可见道路，展平为折线段；
 * 2. 求全部线段两两交点并按端点容差（1e-4 km = 10 cm）焊合，切分为无向平面图边；
 * 3. 迭代剪除度 = 1 的悬空断头支路，避免街区内部尽端路撕裂外环；
 * 4. 构建按极角排序的有向半边表，追踪全部最小有界面；
 * 5. 选出严格包含点击点的最小正面积面，并计算保证落在多边形内部的视觉中心点（支持凹多边形/L 形街区）。
 */

import { flatten } from './bezier.js'
import { pointInRing, ringArea } from './polygon.js'
import { roundCoord } from './vector.js'

const SNAP_GRID = 1e4 // 0.1 m 焊合精度（1e-4 km）
const EPS = 1e-9

function vKey(x, y) {
  return `${Math.round(x * SNAP_GRID)},${Math.round(y * SNAP_GRID)}`
}

function segIntersect(a, b, c, d) {
  const rX = b.x - a.x
  const rY = b.y - a.y
  const sX = d.x - c.x
  const sY = d.y - c.y
  const denom = rX * sY - rY * sX
  if (Math.abs(denom) < EPS) return null
  const qpX = c.x - a.x
  const qpY = c.y - a.y
  const t = (qpX * sY - qpY * sX) / denom
  const u = (qpX * rY - qpY * rX) / denom
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null
  const tc = Math.max(0, Math.min(1, t))
  const uc = Math.max(0, Math.min(1, u))
  return { t: tc, u: uc, x: a.x + rX * tc, y: a.y + rY * tc }
}

/** 计算保证落在简单多边形内部的视觉中心点（先试面积质心，若落在凹部外部则取最长内部水平扫描弦中点） */
export function visualCenterOfRing(pairs) {
  if (!Array.isArray(pairs) || pairs.length < 3) return { x: 0, y: 0 }
  let signed2 = 0
  let cx = 0
  let cy = 0
  let minY = Infinity
  let maxY = -Infinity
  const n = pairs.length
  for (let i = 0; i < n; i++) {
    const [x0, y0] = pairs[i]
    const [x1, y1] = pairs[(i + 1) % n]
    const cross = x0 * y1 - x1 * y0
    signed2 += cross
    cx += (x0 + x1) * cross
    cy += (y0 + y1) * cross
    if (y0 < minY) minY = y0
    if (y0 > maxY) maxY = y0
  }
  if (Math.abs(signed2) > EPS) {
    const gx = cx / (3 * signed2)
    const gy = cy / (3 * signed2)
    if (pointInRing(pairs, gx, gy)) return { x: roundCoord(gx), y: roundCoord(gy) }
  }
  // 凹多边形回退：多条水平扫描线求最长内部弦中点
  let best = { x: pairs[0][0], y: pairs[0][1], span: -1 }
  const rows = 15
  for (let r = 1; r <= rows; r++) {
    const y = minY + ((maxY - minY) * r) / (rows + 1)
    const xs = []
    for (let i = 0; i < n; i++) {
      const [x0, y0] = pairs[i]
      const [x1, y1] = pairs[(i + 1) % n]
      if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
        xs.push(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0))
      }
    }
    xs.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const span = xs[k + 1] - xs[k]
      if (span > best.span) best = { x: (xs[k] + xs[k + 1]) / 2, y, span }
    }
  }
  return { x: roundCoord(best.x), y: roundCoord(best.y) }
}

/**
 * 追踪包含 `worldPt` 的最小闭合道路街区多边形。
 * @param {object[]} roads `project.roads`
 * @param {{x:number, y:number}} worldPt 世界坐标（km）
 * @param {{radiusKm?:number, flattenTol?:number}} [options]
 * @returns {{points:number[], pairs:number[][], area:number, center:{x:number,y:number}}|null}
 */
export function traceRoadBlockAt(roads, worldPt, options = {}) {
  if (!Array.isArray(roads) || !roads.length || !worldPt) return null
  const radiusKm = Number.isFinite(options.radiusKm) ? options.radiusKm : 3.5
  const flattenTol = Number.isFinite(options.flattenTol) ? options.flattenTol : 0.0006
  const minX = worldPt.x - radiusKm
  const maxX = worldPt.x + radiusKm
  const minY = worldPt.y - radiusKm
  const maxY = worldPt.y + radiusKm

  // ① 展平邻域内可见道路为线段
  const rawSegs = []
  for (const r of roads) {
    if (!r || r.visible === false || !Array.isArray(r.points) || r.points.length < 14) continue
    const flat = flatten(r.points, { closed: !!r.closed, tolerance: flattenTol })
    const count = r.closed ? flat.length : flat.length - 1
    for (let i = 0; i < count; i++) {
      const a = flat[i]
      const b = flat[(i + 1) % flat.length]
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-5) continue
      const sMinX = Math.min(a.x, b.x)
      const sMaxX = Math.max(a.x, b.x)
      const sMinY = Math.min(a.y, b.y)
      const sMaxY = Math.max(a.y, b.y)
      if (sMaxX < minX || sMinX > maxX || sMaxY < minY || sMinY > maxY) continue
      rawSegs.push({ a, b, minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY, splits: [0, 1] })
    }
  }
  if (rawSegs.length < 3) return null

  // ② 求线段两两交点并记录切分参数
  for (let i = 0; i < rawSegs.length; i++) {
    const s1 = rawSegs[i]
    for (let j = i + 1; j < rawSegs.length; j++) {
      const s2 = rawSegs[j]
      if (s1.maxX + 1e-4 < s2.minX || s2.maxX + 1e-4 < s1.minX || s1.maxY + 1e-4 < s2.minY || s2.maxY + 1e-4 < s1.minY) continue
      const hit = segIntersect(s1.a, s1.b, s2.a, s2.b)
      if (!hit) continue
      if (hit.t > 1e-5 && hit.t < 1 - 1e-5) s1.splits.push(hit.t)
      if (hit.u > 1e-5 && hit.u < 1 - 1e-5) s2.splits.push(hit.u)
    }
  }

  // ③ 构建焊合顶点表与去重无向边表
  const verts = [] // { id, x, y }
  const vertByKey = new Map()
  const getVert = (x, y) => {
    const k = vKey(x, y)
    let id = vertByKey.get(k)
    if (id === undefined) {
      id = verts.length
      verts.push({ id, x, y })
      vertByKey.set(k, id)
    }
    return id
  }

  const edgeSet = new Set()
  const adj = new Map() // vId -> Set<vId>
  const addEdge = (u, v) => {
    if (u === v) return
    const ek = u < v ? `${u}:${v}` : `${v}:${u}`
    if (edgeSet.has(ek)) return
    edgeSet.add(ek)
    if (!adj.has(u)) adj.set(u, new Set())
    if (!adj.has(v)) adj.set(v, new Set())
    adj.get(u).add(v)
    adj.get(v).add(u)
  }

  for (const s of rawSegs) {
    s.splits.sort((p, q) => p - q)
    let prevV = getVert(s.a.x, s.a.y)
    for (let k = 1; k < s.splits.length; k++) {
      if (s.splits[k] - s.splits[k - 1] < 1e-5) continue
      const t = s.splits[k]
      const curV = getVert(s.a.x + (s.b.x - s.a.x) * t, s.a.y + (s.b.y - s.a.y) * t)
      addEdge(prevV, curV)
      prevV = curV
    }
  }

  // ④ 迭代剪枝度 = 1 的尽端支路
  const queue = []
  for (const [v, nbrs] of adj.entries()) {
    if (nbrs.size <= 1) queue.push(v)
  }
  while (queue.length) {
    const v = queue.pop()
    const nbrs = adj.get(v)
    if (!nbrs || nbrs.size > 1) continue
    for (const u of nbrs) {
      const un = adj.get(u)
      if (un) {
        un.delete(v)
        if (un.size === 1) queue.push(u)
      }
    }
    adj.delete(v)
  }

  // ⑤ 构造按出角排序的半边表并追踪全部最小面
  const halfEdges = [] // { id, u, v, angle, twin }
  const outByVert = new Map()
  const dirKey = (u, v) => `${u}>${v}`
  const heIndex = new Map()

  for (const [u, nbrs] of adj.entries()) {
    if (nbrs.size < 2) continue
    const list = []
    for (const v of nbrs) {
      const ang = Math.atan2(verts[v].y - verts[u].y, verts[v].x - verts[u].x)
      const id = halfEdges.length
      halfEdges.push({ id, u, v, angle: ang, twin: -1 })
      heIndex.set(dirKey(u, v), id)
      list.push(id)
    }
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle)
    outByVert.set(u, list)
  }
  for (const he of halfEdges) {
    he.twin = heIndex.get(dirKey(he.v, he.u)) ?? -1
  }

  const visited = new Uint8Array(halfEdges.length)
  let bestFace = null

  for (let i = 0; i < halfEdges.length; i++) {
    if (visited[i] || halfEdges[i].twin < 0) continue
    const ringVerts = []
    let cur = i
    let guard = 0
    while (!visited[cur] && guard++ < halfEdges.length + 2) {
      visited[cur] = 1
      const he = halfEdges[cur]
      ringVerts.push(verts[he.u])
      const list = outByVert.get(he.v)
      if (!list || list.length < 2) {
        ringVerts.length = 0
        break
      }
      const twinPos = list.indexOf(he.twin)
      if (twinPos < 0) {
        ringVerts.length = 0
        break
      }
      // 顺时针取下一条最小右转半边（构成最小内部面）
      const nextIdx = (twinPos - 1 + list.length) % list.length
      cur = list[nextIdx]
      if (cur === i) break
    }
    if (cur !== i || ringVerts.length < 3) continue
    const pairs = ringVerts.map((p) => [p.x, p.y])
    const area = ringArea(pairs)
    // 排除退化极小面与反向无限外环（面积符号固定为正才为有界面；若坐标系翻转则取绝对值并靠最小面积过滤）
    const absArea = Math.abs(area)
    if (absArea < 1e-7) continue
    if (!pointInRing(pairs, worldPt.x, worldPt.y)) continue
    if (!bestFace || absArea < bestFace.area) {
      bestFace = { pairs, area: absArea }
    }
  }

  if (!bestFace) return null
  const points = []
  for (const [x, y] of bestFace.pairs) {
    const rx = roundCoord(x)
    const ry = roundCoord(y)
    points.push(rx, ry, 0, rx, ry, rx, ry)
  }
  const center = visualCenterOfRing(bestFace.pairs)
  return { points, pairs: bestFace.pairs, area: bestFace.area, center }
}
