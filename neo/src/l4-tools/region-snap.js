/**
 * l4-tools · 地块的**吸附求值**（E-5 定稿 §3；从 `region.js` 拆出，守住单文件 ≤600 行）
 *
 * 与道路的吸附（`snap.js`）是两套目标集合，但**优先级完全同一套**（D30）：
 * 草稿起点（可闭合）> 6px 内的节点 > 节点 / 边按屏幕距离取近的。
 *
 * 地块的特殊规则（2026-12-05 用户确认）：
 * - **不吸道路、不吸别的地块**：目标只有"选中地块自己的环边"（含洞边）；
 * - 自身起点仍按 12px 判闭合（草稿第 3 点之后才提供）。
 *
 * 纯函数：`(view, targets, screen, options) → 落点 | null`。
 */

import { closestPoint } from '../l0-geom/bezier.js'
import { screenToWorld } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { isScreenVisible, screenOfWorld, toScreenPoints } from './snap.js'

/** 吸附半径（§6.2，CSS px）——地块与道路同一口径 */
export const SNAP_RADIUS = 12
/** 节点优先半径（与 l4-hit 的节点命中半径同一口径） */
const NODE_PRIORITY = 6

/**
 * 地块的全部环（带 `ring` / `hole` 元数据）。
 * `ring` 是块下标（0 = 主块，n ≥ 1 = `pieces[n-1]`）；`hole` 是 `holes[ring]` 的 0 基下标。
 * @param {object|null} region
 * @returns {Array<{points:number[], ring:number, hole:number|null}>}
 */
export function snapTargetsOf(region) {
  const out = []
  if (!region) return out
  if (Array.isArray(region.points)) out.push({ points: region.points, ring: 0, hole: null })
  for (const [i, piece] of (Array.isArray(region.pieces) ? region.pieces : []).entries()) {
    if (Array.isArray(piece)) out.push({ points: piece, ring: i + 1, hole: null })
  }
  for (const [r, list] of (Array.isArray(region.holes) ? region.holes : []).entries()) {
    for (const [h, hole] of (Array.isArray(list) ? list : []).entries()) {
      if (Array.isArray(hole)) out.push({ points: hole, ring: r, hole: h })
    }
  }
  return out
}

/**
 * 求吸附目标。
 *
 * @param {object} view
 * @param {Array<{points:number[], ring:number, hole:number|null}>} targets
 * @param {{x:number,y:number}} screen CSS px
 * @param {{radius?:number, snap?:boolean, draftStart?:{x:number,y:number}|null}} [options]
 * @returns {null|{type:'start'|'node'|'edge', x:number, y:number, screen:{x:number,y:number},
 *   dist:number, ring?:number, hole?:number|null, node?:number, seg?:number, t?:number}}
 */
export function findRegionSnap(view, targets, screen, options = {}) {
  if (options.snap === false || !screen) return null
  const radius = Number.isFinite(options.radius) ? options.radius : SNAP_RADIUS

  // ① 草稿自己的起点 → 可闭合
  if (options.draftStart) {
    const s = screenOfWorld(view, options.draftStart)
    const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
    if (dist <= radius && isScreenVisible(view, s)) {
      return { type: 'start', x: options.draftStart.x, y: options.draftStart.y, screen: s, dist }
    }
  }

  let bestNode = null
  let bestEdge = null
  for (const ring of targets ?? []) {
    if (!Array.isArray(ring.points) || nodeCount(ring.points) < 3) continue
    const n = nodeCount(ring.points)
    // ② 角（12 px 内取最近）
    for (let i = 0; i < n; i++) {
      const world = { x: ring.points[i * 7], y: ring.points[i * 7 + 1] }
      const s = screenOfWorld(view, world)
      if (!isScreenVisible(view, s)) continue
      const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
      if (dist <= radius && (!bestNode || dist < bestNode.dist)) {
        bestNode = { type: 'node', ring: ring.ring, hole: ring.hole, node: i, x: world.x, y: world.y, screen: s, dist }
      }
    }
    // ③ 边（屏幕投影，再换回世界）
    const near = closestPoint(toScreenPoints(ring.points, view), screen.x, screen.y, { closed: true })
    if (near && near.dist <= radius && isScreenVisible(view, near)) {
      const world = screenToWorld(view, near.x, near.y)
      const cand = {
        type: 'edge',
        ring: ring.ring,
        hole: ring.hole,
        seg: near.from,
        t: near.t,
        x: world.x,
        y: world.y,
        screen: { x: near.x, y: near.y },
        dist: near.dist,
      }
      if (!bestEdge || cand.dist < bestEdge.dist) bestEdge = cand
    }
  }

  // ④ 节点 6px 优先，其余按屏幕距离（与 B-1 同一口径）
  if (bestNode && (bestNode.dist <= NODE_PRIORITY || !bestEdge || bestNode.dist <= bestEdge.dist)) return bestNode
  return bestEdge
}
