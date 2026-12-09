/**
 * l4-tools · **绘制内核**（钢笔与地块共用；E-5 定稿 §3「与道路共用内核，只有收尾不同」）
 *
 * 一支绘制内核、两个 profile（道路 / 地块）。内核只做**与要素类型无关**的事：
 * - 单击 = 角点、按下拖动 ≥4px = 拉出**对称手柄**（`Shift` 0.2× 精细、`Ctrl` 15° 固定）；
 * - `Ctrl` 时落点与预览都**投影到「上一个点」的 15° 射线**上（D32，B-4 的判据）；
 * - 落一个点（手柄 / 角点）、接一段弧（含 360° 立即闭合）、Ctrl 射线的可视化数据。
 *
 * **不做**（两个 profile 各自不同，留在 `pen.js` / `region.js`）：
 * - 草稿从哪里开始（道路能续绘 / 端点合并；地块没有端点）；
 * - `Enter` 之后干什么（道路提交一条路 + junction；地块恒闭合 + 布尔）；
 * - 吸附目标的范围（道路吸所有要素；地块只吸**本块自己的环边**）。
 *
 * 纯函数、零 DOM、零 store：草稿对象是工具自己的局部状态，这里只按"就地改"的约定操作它
 * （`pushPoint` / `appendArcToDraft` 会改传入的草稿，与 `pen-draft.js` 同一条约定）。
 */

import { screenToWorld } from '../l0-geom/view.js'
import { makeNode, nodeCount } from '../l0-model/nodes.js'
import { arcToBezier } from '../l0-geom/arc.js'
import { ANGLE_STEP, TAU } from './pen-arc.js'

/** 4 px 分界（与选择工具同一口径，§0.2）：没拖过它就是"点击 = 角点" */
export const DRAG_THRESHOLD = 4

/** 输入归一化：`{shift, alt, ctrl}` */
export function modifiersOf(input) {
  const m = input?.modifiers ?? {}
  return { shift: !!m.shift, alt: !!m.alt, ctrl: !!m.ctrl }
}

/** 把一个向量锁到最近的 15°（`Ctrl` 固定方向） */
export function lockAngle(v) {
  const len = Math.hypot(v.x, v.y)
  if (!(len > 1e-9)) return { x: 0, y: 0 }
  const angle = Math.round(Math.atan2(v.y, v.x) / ANGLE_STEP) * ANGLE_STEP
  return { x: Math.cos(angle) * len, y: Math.sin(angle) * len }
}

/**
 * 把世界点**投影到「上一个点」发出、离它最近的 15° 射线**上（D29 / D32 同一套）。
 * @param {{x:number,y:number}|null} origin
 * @param {{x:number,y:number}} world
 * @returns {{x:number,y:number}}
 */
export function projectOnRays(origin, world) {
  if (!origin || !world) return world
  const dx = world.x - origin.x
  const dy = world.y - origin.y
  if (!(Math.hypot(dx, dy) > 1e-9)) return world
  const angle = Math.round(Math.atan2(dy, dx) / ANGLE_STEP) * ANGLE_STEP
  const dir = { x: Math.cos(angle), y: Math.sin(angle) }
  const along = dx * dir.x + dy * dir.y
  return { x: origin.x + dir.x * along, y: origin.y + dir.y * along }
}

/**
 * 由"按下点 → 当前点"的拖动向量算这个点的两侧手柄（C1）。
 * @param {{x:number,y:number}} downScreen 屏幕 px
 * @param {{x:number,y:number}} screen 屏幕 px
 * @param {{x:number,y:number}} world 这个点的世界坐标
 * @param {{shift?:boolean, ctrl?:boolean}} modifiers
 * @param {object} view
 * @returns {{in:{x:number,y:number}, out:{x:number,y:number}}|null} 没拖够 4px → null（角点）
 */
export function handlesFromDrag(downScreen, screen, world, modifiers, view) {
  if (!world || !(view?.scale > 0)) return null
  let vec = {
    x: (screen.x - downScreen.x) / view.scale,
    y: (screen.y - downScreen.y) / view.scale,
  }
  if (modifiers?.ctrl) vec = lockAngle(vec)
  if (Math.hypot(vec.x, vec.y) * view.scale < DRAG_THRESHOLD) return null
  return { in: { x: world.x - vec.x, y: world.y - vec.y }, out: { x: world.x + vec.x, y: world.y + vec.y } }
}

/**
 * 正在拉的点 → stride-7 节点（预览用；`pending.handles` 为空就是角点）。
 * @param {{world:{x:number,y:number}, handles?:{in:{x:number,y:number},out:{x:number,y:number}}|null}|null} pending
 * @param {number} [z]
 * @returns {number[]|null}
 */
export function previewNode(pending, z = 0) {
  if (!pending?.world) return null
  const node = makeNode(pending.world.x, pending.world.y, z)
  if (pending.handles) {
    node[3] = pending.handles.in.x
    node[4] = pending.handles.in.y
    node[5] = pending.handles.out.x
    node[6] = pending.handles.out.y
  }
  return node
}

/**
 * 落一个点（就地改草稿，C1 的落库一半）。
 * @param {object} draft `{points, snaps}`
 * @param {{x:number,y:number}} world
 * @param {{in:{x:number,y:number}, out:{x:number,y:number}}|null} handles
 * @param {number} [z]
 * @returns {number} 落完之后的节点数
 */
export function pushNodeToDraft(draft, world, handles, z = 0) {
  const node = makeNode(world.x, world.y, z)
  if (handles) {
    node[3] = handles.in.x
    node[4] = handles.in.y
    node[5] = handles.out.x
    node[6] = handles.out.y
  }
  draft.points.push(...node)
  if (Array.isArray(draft.snaps)) draft.snaps.push(null)
  return nodeCount(draft.points)
}

/** 草稿最后一个点（下一段 / 下一个点的出发点） */
export function lastNodeOf(draft) {
  const n = nodeCount(draft?.points)
  if (!draft || n < 1) return null
  const k = (n - 1) * 7
  return { x: draft.points[k], y: draft.points[k + 1] }
}

/**
 * 接一段弧（C3 / C4）：末点接管弧起点的 `out`，追加弧上的中间点；
 * **360° 时丢弃重合的终点**并把草稿标成 `closed + locked`（道路与地块完全一致）。
 *
 * @param {object} draft `{points, snaps, closed, locked}`
 * @param {{center:{x:number,y:number}, radius:number, startAngle:number, sweep:number}} arc
 * @returns {{ok:boolean, full:boolean}}
 */
export function appendArcToDraft(draft, arc) {
  if (!draft || !arc || !Number.isFinite(arc.radius) || !(arc.radius > 0)) return { ok: false, full: false }
  const nodes = arcToBezier(arc.center, arc.radius, arc.startAngle, arc.startAngle + arc.sweep)
  const m = nodeCount(nodes)
  if (m < 2) return { ok: false, full: false }
  const n = nodeCount(draft.points)
  if (n < 1) return { ok: false, full: false }
  const index = n - 1
  const full = Math.abs(arc.sweep) >= TAU - 1e-9

  if (full && n === 1) {
    // 全新草稿画整圆：首点接弧末的 in、弧起的 out
    draft.points[3] = nodes[(m - 1) * 7 + 3]
    draft.points[4] = nodes[(m - 1) * 7 + 4]
    draft.points[5] = nodes[5]
    draft.points[6] = nodes[6]
  }
  // 末点 = 弧起点，接管它的 out
  draft.points[index * 7 + 5] = nodes[5]
  draft.points[index * 7 + 6] = nodes[6]

  const last = full ? m - 2 : m - 1 // 360° 时终点与起点重合，不追加
  for (let i = 1; i <= last; i++) {
    draft.points.push(
      nodes[i * 7],
      nodes[i * 7 + 1],
      nodes[i * 7 + 2],
      nodes[i * 7 + 3],
      nodes[i * 7 + 4],
      nodes[i * 7 + 5],
      nodes[i * 7 + 6],
    )
    if (Array.isArray(draft.snaps)) {
      const isEnd = !full && i === last && arc.endSnap
      draft.snaps.push(
        isEnd
          ? {
              type: arc.endSnap.type,
              road: arc.endSnap.road,
              node: arc.endSnap.node,
              segment: arc.endSnap.segment,
              t: arc.endSnap.t,
              side: arc.endSnap.side === 'L' || arc.endSnap.side === 'R' ? arc.endSnap.side : null,
              members: Array.isArray(arc.endSnap.members) ? arc.endSnap.members.map((item) => ({ ...item })) : undefined,
            }
          : null,
      )
    }
    if (Array.isArray(draft.segSpecs)) draft.segSpecs.push(null)
  }
  if (full) {
    draft.closed = true
    draft.locked = true
  }
  return { ok: true, full }
}

/**
 * 24 条 15° 射线的可视化数据（`Ctrl` 按住时）。
 * @param {{origin:{x:number,y:number}|null, view:object, cursor:{x:number,y:number}|null, baseAngle?:number, highlightAngle?:number|null}} input
 * @returns {{origin:{x:number,y:number}, length:number, baseAngle:number, highlightAngle:number|null}|null}
 */
export function rayFanInfo(input) {
  const origin = input?.origin
  const view = input?.view
  if (!origin || !(view?.scale > 0)) return null
  const length = (Math.hypot(view.width || 1000, view.height || 700) / view.scale) * 1.1
  const baseAngle = Number.isFinite(input?.baseAngle) ? input.baseAngle : 0
  let highlightAngle = Number.isFinite(input?.highlightAngle) ? input.highlightAngle : null
  if (highlightAngle === null) {
    const cursor = input?.cursor ? screenToWorld(view, input.cursor.x, input.cursor.y) : null
    highlightAngle = cursor ? Math.atan2(cursor.y - origin.y, cursor.x - origin.x) : null
  }
  return { origin: { x: origin.x, y: origin.y }, length, baseAngle, highlightAngle }
}
