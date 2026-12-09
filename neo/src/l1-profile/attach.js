/**
 * l1-profile · 单行道接头偏移与车行道侧边锚点（决策 D12.6：`Road.attach`）
 *
 * ── 为什么放 l1-profile（六层 DAG）───────────────────────────────
 * `l1-derive/junction-fill`、`l2-scene/build`、`l4-tools/snap`、`l4-tools/pen`、
 * `l4-tools/select-move` 全部需要同一套"单行道判定 + 分离路 L/R 车行道世界坐标"口径；
 * 放 `l1-profile` 让所有上层共享唯一真相，零重复算术、偏移量绝不存盘（D12.12 #6）。
 */

import { closestPoint, pointAt, segmentAt, segmentCount, tangentAt } from '../l0-geom/bezier.js'
import { nodeCount } from '../l0-model/nodes.js'
import { resolveStyleAt } from '../l1-style/resolve.js'
import { scaledSectionWidths } from '../l1-style/width.js'
import { expandSection } from './section.js'

const STRIDE = 7

/**
 * 判定一组道路规格是否属于「单行道」（可触发分离路 L/R 车行道侧边吸附）。
 * 口径（D12.1 + 用户 2026-12-07 拍板）：
 * - 分离双向路（`divided=true`）绝不是单行 → 走中线吸附；
 * - 未分离且 `oneway === 'yes' || oneway === '-1'`，或单车道 `count === 1` → 单行，允许侧边吸附（并保留中点吸附）。
 *
 * @param {{lanes?:{count?:number, divided?:boolean}, oneway?:string}|null} spec
 * @returns {boolean}
 */
export function isOnewaySpec(spec) {
  if (!spec || typeof spec !== 'object') return false
  if (spec.lanes?.divided === true) return false
  if (spec.oneway === 'yes' || spec.oneway === '-1') return true
  return Number(spec.lanes?.count) === 1
}

/**
 * 判定某条路在指定端点（`'start'` 或 `'end'`）所在段是否为单行（兼容一条路多样式）。
 * @param {object} road
 * @param {'start'|'end'} [endName='start']
 * @returns {boolean}
 */
export function isOnewayRoadEnd(road, endName = 'start') {
  if (!road || !Array.isArray(road.points)) return false
  const count = segmentCount(road.points, !!road.closed)
  if (!count) return isOnewaySpec(road)
  const segIdx = endName === 'end' ? count - 1 : 0
  const resolved = resolveStyleAt(road, segIdx)
  return resolved ? isOnewaySpec(resolved) : isOnewaySpec(road)
}

/** 取段在参数 t 处的单位切向量（退化回落弦向量） */
export function unitSegmentTangent(seg, t) {
  if (!seg) return null
  const tan = tangentAt(seg, t)
  let tx = tan.x
  let ty = tan.y
  let len = Math.hypot(tx, ty)
  if (!(len > 1e-9)) {
    tx = seg.p3.x - seg.p0.x
    ty = seg.p3.y - seg.p0.y
    len = Math.hypot(tx, ty)
  }
  if (!(len > 1e-9)) return null
  return { x: tx / len, y: ty / len }
}

/** 节点处的道路走向单位切向量（内部点取前后两段平均切向） */
export function unitTangentAtNode(road, nodeIdx) {
  const n = nodeCount(road?.points)
  if (n < 2 || !Number.isInteger(nodeIdx) || nodeIdx < 0 || nodeIdx >= n) return null
  const closed = !!road.closed
  const prevSeg = nodeIdx > 0 || closed ? segmentAt(road.points, (nodeIdx - 1 + n) % n, closed) : null
  const nextSeg = nodeIdx < n - 1 || closed ? segmentAt(road.points, nodeIdx, closed) : null
  const tPrev = prevSeg ? unitSegmentTangent(prevSeg, 1) : null
  const tNext = nextSeg ? unitSegmentTangent(nextSeg, 0) : null
  if (tPrev && tNext) {
    const sx = tPrev.x + tNext.x
    const sy = tPrev.y + tNext.y
    const sl = Math.hypot(sx, sy)
    if (sl > 1e-6) return { x: sx / sl, y: sy / sl }
    return tNext
  }
  return tNext ?? tPrev
}

/**
 * 计算分离路在 `(x, y)` 处、切向 `(tx, ty)` 下的左/右车行道中心世界坐标与宽度。
 * 若该段不是分离路（`divided === false`）则返回 `null`。
 */
export function dividedCarriagewaysAt(road, segIndex, x, y, tx, ty, view) {
  if (!road || !view || !(view.scale > 0)) return null
  const style = resolveStyleAt(road, segIndex)
  if (!style || !style.lanes?.divided) return null
  const section = expandSection({
    width: style.width,
    step: style.step,
    count: style.lanes.count,
    divided: true,
    separator: style.lanes.separator,
    left: style.lanes.left,
    right: style.lanes.right,
  })
  if (!section.divided) return null
  const px = scaledSectionWidths(section, view)
  const scale = view.scale
  // 与 section.js shiftPath 同口径：y 向下坐标系中，右手侧法向量为 (-ty, tx)
  const nx = -ty
  const ny = tx
  const offsetL = -(px.sep / 2 + px.cwL / 2) / scale
  const offsetR = +(px.sep / 2 + px.cwR / 2) / scale
  return {
    divided: true,
    tx,
    ty,
    nx,
    ny,
    sepWorld: px.sep / scale,
    L: {
      side: 'L',
      x: x + nx * offsetL,
      y: y + ny * offsetL,
      dx: nx * offsetL,
      dy: ny * offsetL,
      offsetWorld: offsetL,
      cwWorld: px.cwL / scale,
    },
    R: {
      side: 'R',
      x: x + nx * offsetR,
      y: y + ny * offsetR,
      dx: nx * offsetR,
      dy: ny * offsetR,
      offsetWorld: offsetR,
      cwWorld: px.cwR / scale,
    },
  }
}

/** 分离路在节点 `nodeIdx` 处的 L/R 车行道位置（非分离段返回 null） */
export function targetCarriagewaysAtNode(road, nodeIdx, view) {
  const n = nodeCount(road?.points)
  if (n < 2 || nodeIdx < 0 || nodeIdx >= n) return null
  const t = unitTangentAtNode(road, nodeIdx)
  if (!t) return null
  const count = segmentCount(road.points, !!road.closed)
  const segIdx = Math.min(count - 1, Math.max(0, nodeIdx < count ? nodeIdx : count - 1))
  const b = nodeIdx * STRIDE
  return dividedCarriagewaysAt(road, segIdx, road.points[b], road.points[b + 1], t.x, t.y, view)
}

/** 分离路在段 `segIdx` 参数 `t` 处的 L/R 车行道位置（非分离段返回 null） */
export function targetCarriagewaysAtSegment(road, segIdx, t, view) {
  const seg = segmentAt(road?.points, segIdx, !!road?.closed)
  if (!seg) return null
  const dir = unitSegmentTangent(seg, t)
  if (!dir) return null
  const pt = pointAt(seg, t)
  return dividedCarriagewaysAt(road, segIdx, pt.x, pt.y, dir.x, dir.y, view)
}

/**
 * 解析单行道 `'start'` / `'end'` 侧边接头相对目标分离路车行道的几何信息（供路口盖子与判定用）。
 * 偏移坐标已直接存在 `road.points` 内，因此 `visualX/visualY` 就是端点自身坐标，不再做渲染期二次挪点；
 * 同时精准返回 `atStart / atEnd`（是否落在主路非闭合端点），防止路口盖子在主路尽头凭空多补反向臂。
 *
 * @param {object} road
 * @param {'start'|'end'} endName
 * @param {Map<string, object>} roadById
 * @param {{scale:number}} view
 * @returns {null|{dx:number, dy:number, visualX:number, visualY:number, cwWorld:number, tx:number, ty:number, side:'L'|'R', targetRoad:object, targetSeg:number, atStart:boolean, atEnd:boolean}}
 */
export function resolveAttachOffset(road, endName, roadById, view) {
  const att = road?.attach?.[endName]
  if (!att || !att.road || (att.side !== 'L' && att.side !== 'R')) return null
  if (!roadById || !view || !(view.scale > 0)) return null
  const target = roadById.get(att.road)
  if (!target || target.visible === false || !Array.isArray(target.points)) return null
  const n = nodeCount(road.points)
  if (n < 2) return null
  const endIdx = endName === 'end' ? n - 1 : 0
  const ex = road.points[endIdx * STRIDE]
  const ey = road.points[endIdx * STRIDE + 1]

  const tn = nodeCount(target.points)
  if (tn < 2) return null
  const segCount = segmentCount(target.points, !!target.closed)
  const near = closestPoint(target.points, ex, ey, { closed: !!target.closed })
  if (!near) return null

  const info = targetCarriagewaysAtSegment(target, near.from, near.t, view)
  if (!info) return null
  const cw = info[att.side]
  if (!cw) return null

  // 校验端点确实在目标分离路该侧车行道附近（允许一定缩放偏移容差，防止被拖远后误认仍连接）
  const maxTol = Math.max(Math.abs(cw.offsetWorld) * 2.2 + cw.cwWorld * 1.5, 0.05)
  if (near.dist > maxTol) return null

  const closed = !!target.closed
  const atStart = !closed && near.from === 0 && near.t <= 1e-3
  const atEnd = !closed && near.from === segCount - 1 && near.t >= 1 - 1e-3
  return {
    dx: 0,
    dy: 0,
    visualX: ex,
    visualY: ey,
    cwWorld: cw.cwWorld,
    tx: info.tx,
    ty: info.ty,
    side: att.side,
    targetRoad: target,
    targetSeg: near.from,
    atStart,
    atEnd,
  }
}

/**
 * 渲染期将首/尾接头偏移应用到节点副本上（绝不修改存档里的 `road.points`，D12.6 #6）。
 * @param {number[]} points
 * @param {boolean} closed
 * @param {{dx:number, dy:number}|null} startOff
 * @param {{dx:number, dy:number}|null} endOff
 * @returns {number[]}
 */
export function applyAttachEndpoints(points, closed, startOff, endOff) {
  if (closed || (!startOff && !endOff)) return points
  const n = nodeCount(points)
  if (n < 2) return points
  const out = points.slice()
  const shiftNode = (idx, off) => {
    const k = idx * STRIDE
    out[k] += off.dx
    out[k + 1] += off.dy
    out[k + 3] += off.dx
    out[k + 4] += off.dy
    out[k + 5] += off.dx
    out[k + 6] += off.dy
  }
  if (startOff) shiftNode(0, startOff)
  if (endOff) shiftNode(n - 1, endOff)
  return out
}
