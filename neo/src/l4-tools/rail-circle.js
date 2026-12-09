/**
 * l4-tools 轨交圆弧切线吸附辅助（从 `rail.js` 拆出，守住单文件 ≤650 行）
 */

import { worldToScreen } from '../l0-geom/view.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { projectOnRays } from './draft-kernel.js'
import { ANGLE_STEP, computeCircle } from './pen-arc.js'

/** 阶段 A 轨道圆弧吸附（含 18 px 防闪烁迟滞，复刻钢笔立交切圆体验） */
export function computeRailCirclePreview({
  draftPoints,
  screen,
  world,
  view,
  snapEnabled,
  ctrlHeld,
  altHeld,
  shiftHeld,
  prevArc,
  doSnapRail,
}) {
  let snap = doSnapRail(world)
  if (!snap && snapEnabled && !ctrlHeld && prevArc?.preset === 'snap' && prevArc.endSnap) {
    const sp = worldToScreen(view, prevArc.endSnap.x, prevArc.endSnap.y)
    if (Math.hypot(screen.x - sp.x, screen.y - sp.y) <= 18) snap = prevArc.endSnap
  }
  const sameSnapped =
    prevArc?.preset === 'snap' &&
    prevArc.endSnap &&
    snap &&
    prevArc.alt === altHeld &&
    prevArc.reverse === shiftHeld &&
    Math.hypot(snap.x - prevArc.endSnap.x, snap.y - prevArc.endSnap.y) < 1e-6
  const arc = sameSnapped ? prevArc : computeCircle(draftPoints, world, 0.002, { alt: altHeld, reverse: shiftHeld, snapTarget: snap })
  let hint = null
  if (arc) {
    const tag =
      arc.preset === 'snap'
        ? '吸附切圆'
        : `${arc.reverse ? '反向' : ''}${arc.alt ? '前后' : ''}${arc.preset === 'half' ? '1/2 半圆' : arc.preset === 'three-quarter' ? '3/4 圆弧' : '1/4 圆弧'}`
    hint = arc.valid ? `${tag} R ${(arc.radius * 1000).toFixed(0)} m，${Math.round((arc.sweep * 180) / Math.PI)}°` : 'R 太小'
  }
  return { arc, snap, hint }
}

/** 处理 `rail.js` 中试验场编辑态的通道节点/站体拖动步进（拆出以守住单文件 ≤650 行） */
export function applyRailEditDrag({
  dragEdit,
  world,
  ctrlHeld,
  snapEnabled,
  findPassageById,
  doSnapBorder,
  doSnapStation,
  ctx,
  commands,
}) {
  if (dragEdit.kind === 'passage-node') {
    const psg = findPassageById(dragEdit.stationId, dragEdit.passageId)
    const n = psg ? nodeCount(psg.points) : 0
    let pt = world
    if (ctrlHeld && n >= 2) {
      const adjIdx = dragEdit.nodeIndex === 0 ? 1 : dragEdit.nodeIndex - 1
      const adj = getNode(psg.points, adjIdx)
      if (adj) pt = projectOnRays(adj, pt)
    }
    const isStart = dragEdit.nodeIndex === 0
    const isEnd = n >= 2 && dragEdit.nodeIndex === n - 1
    let attachPatch = null
    let snap = null
    if ((isStart || isEnd) && snapEnabled) {
      snap = doSnapBorder(pt, { excludePassageId: dragEdit.passageId })
      if (snap) pt = { x: snap.x, y: snap.y }
      attachPatch = {
        end: isStart ? 'start' : 'end',
        attach: snap?.type === 'unit-border' ? { unitId: snap.unitId, edge: snap.edge, sM: snap.sM, dM: snap.dM } : null,
        ...(snap?.type === 'unit-border' && snap.lineId ? { lineId: snap.lineId } : {}),
      }
    } else if (isStart || isEnd) {
      attachPatch = { end: isStart ? 'start' : 'end', attach: null }
    }
    ctx.dispatch(commands.movePassageNode(dragEdit.stationId, dragEdit.passageId, dragEdit.nodeIndex, pt, attachPatch))
    return { activeSnap: snap, hint: snap ? '已吸附站台边框' : '拖动通道节点，Tab 暂关吸附' }
  }
  if (dragEdit.kind === 'unit-move') {
    const rawPt = {
      x: dragEdit.originX + (world.x - dragEdit.downWorld.x),
      y: dragEdit.originY + (world.y - dragEdit.downWorld.y),
    }
    const snap = doSnapStation(rawPt, { excludeUnitId: dragEdit.unitId })
    const patch = snap ? { x: snap.x, y: snap.y, angle: snap.angle } : { x: rawPt.x, y: rawPt.y }
    ctx.dispatch(commands.updateStationUnit(dragEdit.stationId, dragEdit.unitId, patch))
    return { activeSnap: snap, hint: snap ? '已吸附道路/轨道中线并对齐切线，Tab 暂关吸附' : '拖动移动站体' }
  }
  let ang = Math.atan2(world.y - dragEdit.originY, world.x - dragEdit.originX)
  if (ctrlHeld) ang = Math.round(ang / ANGLE_STEP) * ANGLE_STEP
  ctx.dispatch(commands.updateStationUnit(dragEdit.stationId, dragEdit.unitId, { angle: ang }))
  return { activeSnap: null, hint: null }
}
