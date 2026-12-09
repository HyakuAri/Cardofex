/**
 * l5-commands · 道路**点级**编辑（插点 / 删点 / 手柄 / 点型）
 *
 * 从 `road.js` 拆出来的原因：结构命令（拆分/合并/反转/简化）已经足够长，而点级编辑
 * 是 node-edit 工具的高频路径，单独一份更好测、也守住 600 行。
 *
 * 所有操作都同步 `spans` / `styleRanges`（`ranges.js`）与 `Project.junctions` 的节点下标。
 */

import { getNode, insertNodeAtT, nodeCount, removeNode } from '../l0-model/nodes.js'
import { dropRoadFromJunctions, removeJunctionNode, shiftJunctionNodes } from './junction.js'
import { dropRoadFromPins, removePinNode, shiftPinNodes } from './pins.js'
import { remapRanges } from './ranges.js'

function findRoad(project, roadId) {
  return (project?.roads ?? []).find((road) => road?.id === roadId) ?? null
}

function replaceRoad(project, road) {
  return { ...project, roads: (project.roads ?? []).map((item) => (item.id === road.id ? road : item)) }
}

function removeRoad(project, roadId) {
  const roads = (project.roads ?? []).filter((road) => road.id !== roadId)
  if (roads.length === (project.roads?.length ?? 0)) return project
  const out = dropRoadFromJunctions({ ...project, roads }, roadId)
  return dropRoadFromPins(out, roadId)
}

/**
 * 在某条路的第 `segment` 段参数 `t` 处插点（保形；spans / styleRanges / junctions 跟随）。
 * @param {object} project @param {string} roadId @param {number} segment @param {number} t
 * @param {{preciseHandles?:boolean}} [options]
 * @returns {{project:object, index:number}}
 */
export function insertPointOnRoad(project, roadId, segment, t, options = {}) {
  const road = findRoad(project, roadId)
  if (!road) return { project, index: -1 }
  const insert = insertNodeAtT(road.points, road.spans, segment, t, { closed: !!road.closed, preciseHandles: options.preciseHandles })
  if (!insert) return { project, index: -1 }
  const next = {
    ...road,
    points: insert.points,
    spans: insert.spans,
    styleRanges: remapRanges(road.styleRanges, 'insert', { index: insert.index }),
  }
  let out = replaceRoad(project, next)
  out = shiftJunctionNodes(out, road.id, insert.index)
  out = shiftPinNodes(out, road.id, insert.index)
  return { project: out, index: insert.index }
}

/**
 * 删除节点（§6.7）：点 + 两侧段消失；剩 <2 节点（闭环 <3）按退化规则处理。
 * @param {object} project @param {string} roadId @param {number} index
 */
export function deleteNodeAt(project, roadId, index) {
  const road = findRoad(project, roadId)
  if (!road) return project
  if (nodeCount(road.points) <= 2) return removeRoad(project, roadId) // 删完不成路 → 删整条（§6.7）
  const result = removeNode(road.points, road.spans, index)
  if (!result.removed) return project
  const n = nodeCount(result.points)
  if (n < 2) return removeRoad(project, roadId)
  const next = {
    ...road,
    points: result.points,
    spans: result.spans,
    styleRanges: remapRanges(road.styleRanges, 'remove', { index }),
    closed: n >= 3 ? !!road.closed : false,
  }
  let out = replaceRoad(project, next)
  out = removeJunctionNode(out, roadId, index)
  out = removePinNode(out, roadId, index)
  return out
}

/**
 * 设置节点手柄（写回 stride 7）。`handles` 缺哪侧就保留原值。
 * @param {object} project @param {string} roadId @param {number} index
 * @param {{ix?:number, iy?:number, ox?:number, oy?:number}} handles
 */
export function setNodeHandles(project, roadId, index, handles) {
  const road = findRoad(project, roadId)
  if (!road || !Number.isInteger(index) || index < 0 || index >= nodeCount(road.points)) return project
  const points = road.points.slice()
  const k = index * 7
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
  // 没变就返回原对象（不落历史步；`C` 的幂等与"端点按 S"都靠这条）
  return changed ? replaceRoad(project, { ...road, points }) : project
}

/**
 * 切点型（§6.5）：`smooth` 按前后邻居造初始把手；`corner` 两侧归零（= 点自身）。
 * 端点（只有一侧邻居）：缺的那侧把手 = 点自身。
 * @param {object} project @param {string} roadId @param {number} index
 * @param {'smooth'|'corner'} type
 */
export function setNodeType(project, roadId, index, type) {
  const road = findRoad(project, roadId)
  if (!road) return project
  const n = nodeCount(road.points)
  const node = getNode(road.points, index)
  if (!node) return project
  const closed = !!road.closed
  const prevIndex = index > 0 ? index - 1 : closed ? n - 1 : -1
  const nextIndex = index < n - 1 ? index + 1 : closed ? 0 : -1

  if (type !== 'smooth') {
    // A5：对角点**幂等** —— 两侧把手都已经是自身时返回原 project（无变化、无历史步）
    const alreadyCorner =
      Math.abs(node.ix - node.x) < 1e-9 &&
      Math.abs(node.iy - node.y) < 1e-9 &&
      Math.abs(node.ox - node.x) < 1e-9 &&
      Math.abs(node.oy - node.y) < 1e-9
    if (alreadyCorner) return project
    return setNodeHandles(project, roadId, index, { ix: node.x, iy: node.y, ox: node.x, oy: node.y })
  }

  // A5（2026-12-04 验收）：**已经是平滑点就别重造**。
  // 误触 `S` 不该把用户调过的把手方向/长度冲回"邻居弦向 ÷3"的默认值。
  // 平滑的几何定义就是两侧把手与点共线且反向（cross≈0 且 dot<0）；满足即无操作。
  const vin = { x: node.ix - node.x, y: node.iy - node.y }
  const vout = { x: node.ox - node.x, y: node.oy - node.y }
  const lin = Math.hypot(vin.x, vin.y)
  const lout = Math.hypot(vout.x, vout.y)
  if (lin > 1e-9 && lout > 1e-9) {
    const cross = (vin.x * vout.y - vin.y * vout.x) / (lin * lout)
    const dot = (vin.x * vout.x + vin.y * vout.y) / (lin * lout)
    if (Math.abs(cross) < 1e-6 && dot < -1e-6) return project
  }

  const prev = prevIndex >= 0 ? getNode(road.points, prevIndex) : null
  const next = nextIndex >= 0 ? getNode(road.points, nextIndex) : null
  if (!prev || !next) {
    return setNodeHandles(project, roadId, index, {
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
  return setNodeHandles(project, roadId, index, {
    ix: node.x - ux * pa,
    iy: node.y - uy * pa,
    ox: node.x + ux * pb,
    oy: node.y + uy * pb,
  })
}

/* ============================================================
 * 命令对象（装配层注入给工具）
 * ============================================================ */

export function insertPointCommand(roadId, segment, t) {
  return { id: 'road.insert-point', label: '插点', apply: (project) => insertPointOnRoad(project, roadId, segment, t).project }
}

export function deleteNodeCommand(roadId, index) {
  return { id: 'road.delete-node', label: '删点', apply: (project) => deleteNodeAt(project, roadId, index) }
}

export function setNodeHandlesCommand(roadId, index, handles) {
  return { id: 'road.set-handles', label: '拖手柄', apply: (project) => setNodeHandles(project, roadId, index, handles) }
}

export function setNodeTypeCommand(roadId, index, type) {
  return {
    id: 'road.set-node-type',
    label: type === 'smooth' ? '平滑' : '角点',
    apply: (project) => setNodeType(project, roadId, index, type),
  }
}
