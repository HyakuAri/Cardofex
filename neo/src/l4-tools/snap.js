/**
 * l4-tools · 吸附求值（规范 §6.2 / §10.8 / §10.9；E-4.1 把钢笔的私有实现提出来共用）
 *
 * 一支吸附求值器，三个调用方：
 * - 钢笔放点（B 段：节点 / 端点 / 线段 / 草稿起点）；
 * - 选择工具**悬停**（B4：不按键也画标记）；
 * - 选择工具**拖节点**（B3：端点/端点 → 合并，其余 → 让落点落在对方几何上 → 虚拟节点）。
 *
 * 输出统一成"屏幕 + 世界"两套坐标：命中半径是 CSS px（§2.2），落库是世界 km。
 * 优先级：草稿起点（可闭合）> 节点/端点 > 线段 —— 与 E-4 的钢笔一致，拖动复用同一口径。
 */

import { closestPoint } from '../l0-geom/bezier.js'
import { screenToWorld } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { targetCarriagewaysAtNode, targetCarriagewaysAtSegment } from '../l1-profile/attach.js'
import { virtualNodes } from '../l4-hit/virtual.js'

/** 吸附半径（§6.2 / 附录 B，CSS px） */
export const SNAP_RADIUS = 12

/** 节点优先半径：与 l4-hit 的节点命中半径同一口径（6px） */
export const NODE_SNAP_PRIORITY = 6

/** 虚拟交点优先半径：比普通线段优先，低于 6px 真实节点 */
export const VIRTUAL_SNAP_PRIORITY = 8

export function worldOfScreen(view, screen) {
  return screenToWorld(view, screen?.x ?? 0, screen?.y ?? 0)
}

export function screenOfWorld(view, p) {
  return { x: (p.x - view.baseX) * view.scale + view.offsetX, y: (p.y - view.baseY) * view.scale + view.offsetY }
}

/** stride-7 节点数组 → 屏幕坐标数组（保持 stride） */
export function toScreenPoints(points, view) {
  const n = nodeCount(points)
  const out = new Array(n * 7)
  for (let i = 0; i < n; i++) {
    const b = i * 7
    for (let k = 0; k < 7; k++) {
      if (k === 2) {
        out[b + 2] = points[b + 2]
        continue
      }
      const isX = k === 0 || k === 3 || k === 5
      out[b + k] = (points[b + k] - (isX ? view.baseX : view.baseY)) * view.scale + (isX ? view.offsetX : view.offsetY)
    }
  }
  return out
}

/** 这条路的节点是不是**端点**（闭合路没有端点） */
export function isEndpoint(road, node) {
  if (!road || road.closed) return false
  const n = nodeCount(road.points)
  return node === 0 || node === n - 1
}

/**
 * 屏幕点是否落在画布可见矩形内（2026-12-04 验收的硬约束）。
 *
 * 为什么：图一密，光标附近 12 px 里可能压着一堆视口外的候选（平移后仍在内存里），
 * 吸到看不见的东西 = 用户根本没法预判。规则：**只吸看得见的点**。
 * `view` 没有 `width/height`（老单测手搓的 view）时不过滤，保持向后兼容。
 */
export function isScreenVisible(view, p) {
  const w = Number(view?.width)
  const h = Number(view?.height)
  if (!(w > 0) || !(h > 0)) return true
  return p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h
}

/**
 * 求吸附目标。
 *
 * @param {object} project
 * @param {object} view
 * @param {{x:number, y:number}} screen CSS px
 * @param {{
 *   radius?: number,
 *   snap?: boolean,
 *   excludeRoads?: Set<string>|string[]|string|null,  // 拖动时排除被拖的路（不吸自己）
 *   draftStart?: {x:number, y:number}|null,           // 钢笔草稿起点（可闭合）
 *   allowRoad?: (road:object) => boolean,             // 过滤器 / 可见性
 *   nodesOnly?: boolean,                              // 只找节点/端点（拖动环线/内部点时用）
 * }} [options]
 * @returns {null|{type:'start'|'node'|'segment', road?:string, node?:number, segment?:number,
 *   t?:number, x:number, y:number, screen:{x:number,y:number}, dist:number, endpoint?:boolean}}
 */
export function findSnapTarget(project, view, screen, options = {}) {
  if (options.snap === false || !screen) return null
  const radius = Number.isFinite(options.radius) ? options.radius : SNAP_RADIUS
  const exclude = options.excludeRoads instanceof Set
    ? options.excludeRoads
    : new Set(options.excludeRoads ? [].concat(options.excludeRoads) : [])
  const allow = typeof options.allowRoad === 'function' ? options.allowRoad : () => true
  const roads = Array.isArray(project?.roads) ? project.roads : []

  // ① 草稿自己的起点 → 可闭合
  if (options.draftStart) {
    const s = screenOfWorld(view, options.draftStart)
    const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
    if (dist <= radius && isScreenVisible(view, s)) {
      return { type: 'start', x: options.draftStart.x, y: options.draftStart.y, screen: s, dist }
    }
  }

  // ② 节点 / 端点（12 px 内取最近；单行道模式下分离路同时提供 L / R 侧边与中点三个候选，中点代表穿过路口）
  const allowSideSnap = options.allowSideSnap === true
  let bestNode = null
  for (const road of roads) {
    if (!road || !road.id || !Array.isArray(road.points)) continue
    if (exclude.has(road.id)) continue
    if (road.visible === false || road.locked === true) continue
    if (!allow(road)) continue
    const n = nodeCount(road.points)
    const mayBeDivided =
      allowSideSnap &&
      (road.lanes?.divided === true ||
        (Array.isArray(road.styleRanges) && road.styleRanges.some((r) => r?.style?.lanes?.divided === true)))
    for (let i = 0; i < n; i++) {
      const world = { x: road.points[i * 7], y: road.points[i * 7 + 1] }
      const s = screenOfWorld(view, world)
      if (isScreenVisible(view, s)) {
        const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
        if (dist <= radius && (!bestNode || dist < bestNode.dist)) {
          bestNode = {
            type: 'node',
            road: road.id,
            node: i,
            side: null,
            x: world.x,
            y: world.y,
            screen: s,
            dist,
            endpoint: isEndpoint(road, i),
          }
        }
      }
      if (mayBeDivided) {
        const cwInfo = targetCarriagewaysAtNode(road, i, view)
        if (cwInfo) {
          for (const side of ['L', 'R']) {
            const cw = cwInfo[side]
            const cs = screenOfWorld(view, cw)
            if (!isScreenVisible(view, cs)) continue
            const dist = Math.hypot(cs.x - screen.x, cs.y - screen.y)
            if (dist <= radius && (!bestNode || dist < bestNode.dist)) {
              bestNode = {
                type: 'node',
                road: road.id,
                node: i,
                side,
                x: cw.x,
                y: cw.y,
                centerX: world.x,
                centerY: world.y,
                visualX: cw.x,
                visualY: cw.y,
                screen: cs,
                dist,
                endpoint: isEndpoint(road, i),
              }
            }
          }
        }
      }
    }
  }
  // ③ 线段（屏幕坐标投影，再换回世界；单行道模式下分离路同步评估 L/R 车行道侧边与中线）
  let bestSegment = null
  for (const road of roads) {
    if (!road || !road.id || !Array.isArray(road.points)) continue
    if (exclude.has(road.id)) continue
    if (road.visible === false || road.locked === true) continue
    if (!allow(road)) continue
    if (nodeCount(road.points) < 2) continue
    const near = closestPoint(toScreenPoints(road.points, view), screen.x, screen.y, { closed: !!road.closed })
    if (!near) continue
    const mayBeDivided =
      allowSideSnap &&
      (road.lanes?.divided === true ||
        (Array.isArray(road.styleRanges) && road.styleRanges.some((r) => r?.style?.lanes?.divided === true)))
    // 中线候选（始终保留：代表穿过去的路口）
    if (near.dist <= radius && isScreenVisible(view, near) && (!bestSegment || near.dist < bestSegment.dist)) {
      const world = worldOfScreen(view, near)
      bestSegment = {
        type: 'segment',
        road: road.id,
        segment: near.from,
        t: near.t,
        side: null,
        x: world.x,
        y: world.y,
        screen: screenOfWorld(view, world),
        dist: near.dist,
      }
    }
    // 侧边车行道候选（仅单行道靠近分离路时触发；同法线 t 精确对应偏移曲线最近点）
    if (mayBeDivided) {
      const cwInfo = targetCarriagewaysAtSegment(road, near.from, near.t, view)
      if (cwInfo) {
        const centerWorld = worldOfScreen(view, near)
        for (const side of ['L', 'R']) {
          const cw = cwInfo[side]
          const cs = screenOfWorld(view, cw)
          if (!isScreenVisible(view, cs)) continue
          const dist = Math.hypot(cs.x - screen.x, cs.y - screen.y)
          if (dist <= radius && (!bestSegment || dist < bestSegment.dist)) {
            bestSegment = {
              type: 'segment',
              road: road.id,
              segment: near.from,
              t: near.t,
              side,
              x: cw.x,
              y: cw.y,
              centerX: centerWorld.x,
              centerY: centerWorld.y,
              visualX: cw.x,
              visualY: cw.y,
              screen: cs,
              dist,
            }
          }
        }
      }
    }
  }

  // ④ 虚拟节点（同 level 未连接交点，§6.8）：让钢笔 / 拖节点也能精准吸附交点并出菱形标记
  let bestVirtual = null
  if (options.nodesOnly !== true) {
    const scale = view?.scale > 0 ? view.scale : 1
    const worldCursor = worldOfScreen(view, screen)
    const radiusWorld = (radius + 4) / scale
    const roadById = new Map(roads.map((r) => [r?.id, r]))
    for (const cluster of virtualNodes(project, { near: worldCursor, radius: radiusWorld })) {
      const validMembers = (cluster.members ?? []).filter((m) => {
        if (!m || exclude.has(m.road)) return false
        const r = roadById.get(m.road)
        return r && r.visible !== false && r.locked !== true && allow(r)
      })
      if (validMembers.length < 2) continue
      const s = screenOfWorld(view, cluster)
      if (!isScreenVisible(view, s)) continue
      const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
      if (dist <= radius && (!bestVirtual || dist < bestVirtual.dist)) {
        const primary = validMembers[0]
        bestVirtual = {
          type: 'virtual',
          road: primary.road,
          segment: primary.seg,
          t: primary.t,
          x: cluster.x,
          y: cluster.y,
          screen: s,
          dist,
          cluster,
          members: validMembers,
        }
      }
    }
  }

  // ⑤ 优先级：6px 内真实节点 > 8px 内虚拟交点 > 其余按屏幕距离取最近
  if (options.nodesOnly === true) return bestNode
  if (bestNode && bestNode.dist <= NODE_SNAP_PRIORITY) return bestNode
  if (bestVirtual && bestVirtual.dist <= VIRTUAL_SNAP_PRIORITY) return bestVirtual
  let best = bestNode
  if (bestVirtual && (!best || bestVirtual.dist < best.dist)) best = bestVirtual
  if (bestSegment && (!best || bestSegment.dist < best.dist)) best = bestSegment
  return best
}
