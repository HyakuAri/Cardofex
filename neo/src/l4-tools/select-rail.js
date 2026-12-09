/**
 * l4-tools 选择工具内的站体与通道原生编辑控制器（取消轨交独立编辑模式，统一收归唯一选择工具）
 *
 * 职责：
 * - 遵守「选轨道」过滤开关、可见性与锁定状态（关闭选轨道时对指针 100% 透明）；
 * - 点选站体：选中所属车站并记录当前站体，拖动保持道路/轨道切线吸附（Tab 暂关吸附，按住 R 拖动旋转，Ctrl 15°）；
 * - 点选通道：高亮独立中线与节点，拖动节点保持填色站台边框吸附与 Ctrl 15°（Tab 暂关），两端脱附松手自动删除；
 * - 事务原子化：一次拖动仅落 1 条历史记录，Esc 拖动中即时回滚。
 */

import { screenToWorld } from '../l0-geom/view.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { draftDecorations, rayFanDecorations } from '../l2-scene/decorate.js'
import { featureEntry } from '../l4-hit/selection.js'
import { lockAngle, projectOnRays } from './draft-kernel.js'
import { ANGLE_STEP } from './pen-arc.js'
import { hitPassageAt, hitStationUnitAt, snapForPassageBorder, snapForStation } from './rail-snap.js'

const DRAG_MIN_PX = 4

export function createSelectRailController({ ctx, commands, getView, setHint, onOverlayChange }) {
  let railSub = null // { kind: 'unit' | 'passage', stationId, id }
  let drag = null
  let activeSnap = null
  let rHeld = false
  let ctrlHeld = false
  let lastPassageRay = null

  const state = () => ctx.getState()
  const project = () => state().project
  const view = () => getView()
  const worldOf = (s) => screenToWorld(view(), s.x, s.y)
  const snapOn = () => state().snap !== false

  function isRailSelectable() {
    const k = state().filters?.kinds
    return k?.station !== false
  }

  function stationUnlocked(stationId) {
    const st = (project().stations ?? []).find((s) => s.id === stationId)
    return !!(st && st.visible !== false && st.locked !== true)
  }

  function findPassage(stationId, passageId) {
    const st = (project().stations ?? []).find((s) => s.id === stationId)
    return (st?.passages ?? []).find((p) => p.id === passageId) ?? null
  }

  function setStationSelection(stationId) {
    const entry = featureEntry('station', stationId)
    ctx.setSelection({ level: 'feature', entries: [entry], active: entry })
  }

  function pointerDown(input) {
    if (!commands.updateStationUnit || !commands.movePassageNode) return false
    const m = input?.modifiers ?? {}
    if (m.ctrl || m.shift || m.alt) return false
    if (!isRailSelectable()) {
      railSub = null
      return false
    }
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const world = worldOf(screen)

    // 1. 优先命中通道中线或节点
    const psgHit = hitPassageAt(project(), view(), world)
    if (psgHit && stationUnlocked(psgHit.stationId)) {
      railSub = { kind: 'passage', stationId: psgHit.stationId, id: psgHit.passage.id }
      setStationSelection(psgHit.stationId)
      if (psgHit.nodeIndex >= 0) {
        drag = {
          kind: 'passage-node',
          stationId: psgHit.stationId,
          passageId: psgHit.passage.id,
          nodeIndex: psgHit.nodeIndex,
          downScreen: screen,
          txOpen: false,
        }
        setHint('拖动通道节点')
      } else {
        setHint('已选中通道')
      }
      onOverlayChange()
      return true
    }

    // 2. 命中积木站体
    const unitHit = hitStationUnitAt(project(), view(), world, 'line_1')
    if (unitHit && stationUnlocked(unitHit.stationId)) {
      railSub = { kind: 'unit', stationId: unitHit.stationId, id: unitHit.unit.id }
      setStationSelection(unitHit.stationId)
      drag = {
        kind: rHeld ? 'unit-rotate' : 'unit-move',
        stationId: unitHit.stationId,
        unitId: unitHit.unit.id,
        originX: unitHit.unit.x,
        originY: unitHit.unit.y,
        downWorld: world,
        downScreen: screen,
        txOpen: false,
      }
      setHint(rHeld ? '旋转站体' : '已选中车站')
      onOverlayChange()
      return true
    }

    railSub = null
    return false
  }

  function pointerMove(input) {
    if (!drag) return false
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const m = input?.modifiers ?? {}
    if (!drag.txOpen) {
      if (Math.hypot(screen.x - drag.downScreen.x, screen.y - drag.downScreen.y) < DRAG_MIN_PX) return true
      ctx.beginTransaction?.(drag.kind === 'passage-node' ? '调整通道中线' : '移动站体')
      drag.txOpen = true
    }
    const world = worldOf(screen)

    if (drag.kind === 'passage-node') {
      const psg = findPassage(drag.stationId, drag.passageId)
      const n = psg ? nodeCount(psg.points) : 0
      let pt = world
      lastPassageRay = null
      if (m.ctrl && n >= 2) {
        const adjIdx = drag.nodeIndex === 0 ? 1 : drag.nodeIndex - 1
        const adj = getNode(psg.points, adjIdx)
        if (adj) {
          pt = projectOnRays(adj, pt)
          lastPassageRay = { origin: adj, target: pt }
        }
      }
      const isStart = drag.nodeIndex === 0
      const isEnd = n >= 2 && drag.nodeIndex === n - 1
      let attachPatch = null
      let snap = null
      if ((isStart || isEnd) && snapOn() && !m.ctrl) {
        snap = snapForPassageBorder(project(), view(), pt, { excludePassageId: drag.passageId })
        if (snap) pt = { x: snap.x, y: snap.y }
        attachPatch = {
          end: isStart ? 'start' : 'end',
          attach: snap?.type === 'unit-border' ? { unitId: snap.unitId, edge: snap.edge, sM: snap.sM, dM: snap.dM } : null,
          ...(snap?.type === 'unit-border' && snap.lineId ? { lineId: snap.lineId } : {}),
        }
      } else if (isStart || isEnd) {
        attachPatch = { end: isStart ? 'start' : 'end', attach: null }
      }
      activeSnap = snap
      ctx.dispatch(commands.movePassageNode(drag.stationId, drag.passageId, drag.nodeIndex, pt, attachPatch))
      setHint(snap ? '吸附站台边框' : '拖动通道节点')
      onOverlayChange()
      return true
    }

    if (drag.kind === 'unit-move') {
      let delta = { x: world.x - drag.downWorld.x, y: world.y - drag.downWorld.y }
      if (m.ctrl) delta = lockAngle(delta)
      const rawPt = {
        x: drag.originX + delta.x,
        y: drag.originY + delta.y,
      }
      const snap = snapOn() && !m.ctrl ? snapForStation(project(), view(), rawPt, { excludeUnitId: drag.unitId }) : null
      activeSnap = snap
      const patch = snap ? { x: snap.x, y: snap.y, angle: snap.angle } : { x: rawPt.x, y: rawPt.y }
      ctx.dispatch(commands.updateStationUnit(drag.stationId, drag.unitId, patch))
      setHint(snap ? '对齐切线' : '移动站体')
      onOverlayChange()
      return true
    }

    if (drag.kind === 'unit-rotate') {
      let ang = Math.atan2(world.y - drag.originY, world.x - drag.originX)
      if (m.ctrl) ang = Math.round(ang / ANGLE_STEP) * ANGLE_STEP
      activeSnap = null
      ctx.dispatch(commands.updateStationUnit(drag.stationId, drag.unitId, { angle: ang }))
      setHint(`旋转站体 ${Math.round((ang * 180) / Math.PI)}°`)
      onOverlayChange()
      return true
    }
    return false
  }

  function pointerUp() {
    if (!drag) return false
    const done = drag
    drag = null
    activeSnap = null
    lastPassageRay = null
    if (done.txOpen) ctx.commitTransaction?.()

    if (done.kind === 'passage-node' && done.txOpen) {
      const psg = findPassage(done.stationId, done.passageId)
      if (psg && !psg.attach?.start && !psg.attach?.end) {
        ctx.dispatch(commands.deleteRailEntity({ kind: 'passage', stationId: done.stationId, id: done.passageId }))
        railSub = null
        ctx.setSelection({ level: 'feature', entries: [], active: null })
        setHint('通道未连接，已移除')
      }
    }
    onOverlayChange()
    return true
  }

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      ctrlHeld = true
      return false
    }
    if (key === 'r' || key === 'R') {
      rHeld = true
      return false
    }
    if (key === 'Escape' && drag) {
      if (drag.txOpen) ctx.rollbackTransaction?.()
      drag = null
      activeSnap = null
      setHint('已取消拖动')
      onOverlayChange()
      return true
    }
    if ((key === 'Delete' || key === 'Backspace') && !drag && commands.deleteRailEntity) {
      if (railSub) {
        ctx.dispatch(commands.deleteRailEntity(railSub))
        railSub = null
        ctx.setSelection({ level: 'feature', entries: [], active: null })
        setHint('已删除选中轨交要素')
        onOverlayChange()
        return true
      }
      const entries = state().selection?.entries ?? []
      if (entries.length === 1 && entries[0]?.kind === 'station') {
        ctx.dispatch(commands.deleteRailEntity({ kind: 'station', id: entries[0].id }))
        ctx.setSelection({ level: 'feature', entries: [], active: null })
        setHint('已删除车站')
        onOverlayChange()
        return true
      }
    }
    return false
  }

  function keyUp(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      ctrlHeld = false
      lastPassageRay = null
    }
    if (key === 'r' || key === 'R') rHeld = false
    return false
  }

  function overlay() {
    const items = []
    if (ctrlHeld && lastPassageRay && drag?.kind === 'passage-node') {
      const v = view()
      const scale = v.scale > 0 ? v.scale : 1
      items.push(
        ...rayFanDecorations(
          {
            origin: lastPassageRay.origin,
            length: (Math.hypot(v.width || 1000, v.height || 700) / scale) * 1.1,
            highlightAngle: Math.atan2(lastPassageRay.target.y - lastPassageRay.origin.y, lastPassageRay.target.x - lastPassageRay.origin.x),
          },
          v,
        ),
      )
    }
    if (activeSnap) {
      items.push(...draftDecorations({ points: [], snap: { x: activeSnap.x, y: activeSnap.y, kind: activeSnap.type } }, view()))
    }
    if (railSub?.kind === 'passage') {
      const psg = findPassage(railSub.stationId, railSub.id)
      if (psg && nodeCount(psg.points) >= 2) {
        items.push(...draftDecorations({ points: psg.points }, view()))
      }
    }
    return items
  }

  function cancel() {
    if (drag?.txOpen) ctx.rollbackTransaction?.()
    drag = null
    activeSnap = null
    rHeld = false
  }

  return {
    pointerDown,
    pointerMove,
    pointerUp,
    keyDown,
    keyUp,
    overlay,
    cancel,
    busy: () => Boolean(drag),
    getRailSub: () => railSub,
    setRailSub: (next) => {
      railSub = next || null
    },
  }
}
