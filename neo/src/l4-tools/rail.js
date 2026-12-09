/**
 * l4-tools · 轨交与积木车站综合交互工具（D55，零 DOM、纯状态机）
 * 涵盖 `station`（放站/停车场）、`rail`（画轨接线 + R 切圆弧）、`passage`（伪道路通道）与 `edit`。
 */

import { screenToWorld } from '../l0-geom/view.js'
import { buildSlotsFromPreset, stationConsist } from '../l0-model/catalog.js'
import { makeNode, nodeCount } from '../l0-model/nodes.js'
import { isRailMicro } from '../l1-derive/rail.js'
import { DRAG_THRESHOLD, appendArcToDraft, handlesFromDrag, lastNodeOf, modifiersOf, projectOnRays } from './draft-kernel.js'
import { ANGLE_STEP, updateLockedSweep } from './pen-arc.js'
import { applyRailEditDrag, computeRailCirclePreview } from './rail-circle.js'
import {
  buildRailCommitPayload,
  buildRailToolOverlay,
  hitPassageAt,
  hitRailAt,
  hitStationUnitAt,
  snapForPassageBorder,
  snapForRail,
  snapForStation,
  snapRailOnCircle,
} from './rail-snap.js'

const STRIDE = 7

/**
 * 创建轨交与积木车站交互工具。
 * @param {{
 *   ctx: { getState:Function, dispatch:Function, undo?:Function, redo?:Function },
 *   commands: object,
 *   getView: () => object,
 *   getRailMode?: () => 'auto'|'macro'|'micro',
 *   onOverlayChange?: () => void,
 *   onSelectionChange?: (sel:object|null) => void,
 * }} options
 */
export function createRailTool(options) {
  const { ctx, commands, getView } = options
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const onSelectionChange = typeof options.onSelectionChange === 'function' ? options.onSelectionChange : () => {}
  const getRailMode = typeof options.getRailMode === 'function' ? options.getRailMode : () => 'auto'

  let mode = 'station' // 'station' | 'rail' | 'passage' | 'edit'
  let activeLineId = 'line_1'
  let partnerLineId = 'line_2'
  let railTracks = 2
  let railLevel = -1

  // 积木站体放置参数
  let stationKind = 'station' // 'station' | 'depot'
  let stationPreset = 'island'
  let stationConsistId = '6B'
  let stationLengthM = 120
  let stationCurveRadiusM = 0
  let station3W = { leftWidthM: 0, centerWidthM: 12, rightWidthM: 0 }
  let customSlots = null
  let stationAngle = 0
  let stationName = ''

  // 通道参数
  let passageWidthM = 6
  let passageSplitRatio = 0.5

  // 瞬态交互状态
  let cursor = null
  let rHeld = false
  let ctrlHeld = false
  let altHeld = false
  let shiftHeld = false
  let tabHeld = false
  let snapBeforeTab = true
  let rotateLock = null // 放站按住 R 时的旋转锚点 { x, y }
  let draft = null // 画轨 / 画通道草稿 { kind, points, startPort?, endPort?, startTrack?, endTrack?, startUnit?, endUnit? }
  let pending = null
  let arc = null
  let activeSnap = null
  let selected = null // { kind:'unit'|'passage'|'rail', stationId?, id }
  let dragEdit = null // 拖动站体或通道中线节点
  let hint = '车站'

  const project = () => ctx.getState().project
  const view = () => getView()
  const worldOf = (screen) => screenToWorld(view(), screen.x, screen.y)
  const isMicro = () => isRailMicro(view(), { railMode: getRailMode() })

  function currentSlots() {
    if (Array.isArray(customSlots) && customSlots.length) return customSlots
    return buildSlotsFromPreset(stationPreset, {
      lineId: activeLineId,
      line2Id: partnerLineId,
      level: railLevel,
      ...station3W,
    })
  }

  function setSelection(next) {
    selected = next
    onSelectionChange(selected)
    onOverlayChange()
  }

  function cancelDraft() {
    draft = null
    pending = null
    arc = null
    rotateLock = null
    dragEdit = null
  }

  const activeLinePreset = () => (project()?.transitLines ?? []).find((l) => l.id === activeLineId)?.preset ?? 'metro'
  const snapEnabled = () => !tabHeld && ctx.getState?.().snap !== false
  // 解除 R+Alt 冲突：进入圆弧模式或已起笔双线时，Alt 专用于 R+Alt 前后圆，不再误切单轨识别
  const isSingleRailNow = () => activeLinePreset() === 'air' || railTracks === 1 || draft?.tracks === 1 || (altHeld && !rHeld && !arc && !draft)
  const doSnapStation = (w, opts) => (snapEnabled() ? snapForStation(project(), view(), w, opts) : null)
  const doSnapRail = (w) =>
    snapEnabled()
      ? snapForRail(project(), view(), w, { railTracks, micro: isMicro(), singleSlot: isSingleRailNow(), activeLineId, activePreset: activeLinePreset() })
      : null
  const doSnapBorder = (w, opts) => (snapEnabled() ? snapForPassageBorder(project(), view(), w, opts) : null)

  function refreshRailCirclePreview(screen) {
    if (mode !== 'rail' || !rHeld || !draft || nodeCount(draft.points) < 1 || arc?.locked || !screen) return
    const res = computeRailCirclePreview({
      draftPoints: draft.points,
      screen,
      world: worldOf(screen),
      view: view(),
      snapEnabled: snapEnabled(),
      ctrlHeld,
      altHeld,
      shiftHeld,
      prevArc: arc,
      doSnapRail,
    })
    arc = res.arc
    activeSnap = res.snap
    if (res.hint) hint = res.hint
  }
  const doHitUnit = (w) => hitStationUnitAt(project(), view(), w, activeLineId)
  const doHitPassage = (w) => hitPassageAt(project(), view(), w)
  const doHitRail = (w) => hitRailAt(project(), view(), w)

  function findPassageById(stationId, passageId) {
    const st = (project().stations ?? []).find((s) => s.id === stationId)
    return (st?.passages ?? []).find((p) => p.id === passageId) ?? null
  }

  /* ── 提交逻辑 ───────────────────────────────────────────── */

  function commitActiveDraft() {
    if (!draft || nodeCount(draft.points) < 2) {
      cancelDraft()
      onOverlayChange()
      return false
    }
    const built = buildRailCommitPayload(draft, {
      project: project(),
      activeLineId,
      railLevel,
      railTracks,
      passageWidthM,
      passageSplitRatio,
    })
    if (built.kind === 'rail') {
      ctx.dispatch(commands.commitRail(built.payload))
      hint = '已提交轨道路段'
    } else {
      ctx.dispatch(commands.addPassage(built.payload))
      hint = built.isTransfer ? '已添加换乘通道' : '已添加出入口通道'
    }
    cancelDraft()
    onOverlayChange()
    return true
  }

  /* ── 指针事件 ───────────────────────────────────────────── */

  function pointerDown(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const m = modifiersOf(input)
    ctrlHeld = m.ctrl
    altHeld = m.alt
    shiftHeld = m.shift
    cursor = screen
    const world = worldOf(screen)

    // 右键退一步
    if (input?.button === 2) {
      if (draft && nodeCount(draft.points) > 1) {
        draft.points.splice((nodeCount(draft.points) - 1) * STRIDE, STRIDE)
        if (nodeCount(draft.points) === 0) cancelDraft()
        hint = '退一步'
        onOverlayChange()
      } else if (draft) {
        cancelDraft()
        onOverlayChange()
      }
      return true
    }
    if (input?.button !== undefined && input.button !== 0) return false

    // ① 放站积木模式（靠近轨道自由末端时头端锚定并自动绑 portAttach）
    if (mode === 'station') {
      const pos = rotateLock ? { x: rotateLock.x, y: rotateLock.y } : (activeSnap ? { x: activeSnap.x, y: activeSnap.y } : world)
      const attachRail =
        !rotateLock && activeSnap?.type === 'rail-end'
          ? {
              railId: activeSnap.railId,
              railEnd: activeSnap.railEnd,
              lineId: activeSnap.lineId,
              ...(Number.isInteger(activeSnap.slotIndex) ? { slotIndex: activeSnap.slotIndex } : {}),
            }
          : null
      const splitRail =
        !rotateLock && activeSnap?.type === 'rail' && activeSnap.canInsert
          ? { railId: activeSnap.railId, segment: activeSnap.segment, t: activeSnap.t }
          : null
      ctx.dispatch(
        commands.addStationUnit({
          stationId: null,
          name: stationName,
          unit: {
            ...(stationKind === 'depot' ? { kind: 'depot' } : {}),
            x: pos.x,
            y: pos.y,
            angle: stationAngle,
            consist: stationConsistId,
            lengthM: stationLengthM,
            curveRadiusM: stationCurveRadiusM,
            slots: currentSlots(),
          },
          attachRail,
          splitRail,
        }),
      )
      rotateLock = null
      activeSnap = null
      hint = attachRail ? '衔接轨道末端' : splitRail ? '插入车站' : '已放置车站'
      onOverlayChange()
      return true
    }

    // ② 编辑模式（拖动通道中线节点 / 拖动或旋转站体 / 选中轨道）
    if (mode === 'edit') {
      const psgHit = doHitPassage(world)
      if (psgHit) {
        setSelection({ kind: 'passage', stationId: psgHit.stationId, id: psgHit.passage.id })
        if (psgHit.nodeIndex >= 0) {
          dragEdit = { kind: 'passage-node', stationId: psgHit.stationId, passageId: psgHit.passage.id, nodeIndex: psgHit.nodeIndex }
          hint = '拖动通道节点'
        } else {
          hint = '已选中通道'
        }
        onOverlayChange()
        return true
      }
      const unitHit = doHitUnit(world)
      if (unitHit) {
        setSelection({ kind: 'unit', stationId: unitHit.stationId, id: unitHit.unit.id })
        dragEdit = {
          kind: rHeld ? 'unit-rotate' : 'unit-move',
          stationId: unitHit.stationId,
          unitId: unitHit.unit.id,
          originX: unitHit.unit.x,
          originY: unitHit.unit.y,
          downWorld: world,
        }
        hint = rHeld ? '旋转站体' : '移动站体'
        onOverlayChange()
        return true
      }
      const railHit = doHitRail(world)
      if (railHit) {
        setSelection({ kind: 'rail', id: railHit.id })
        hint = `已选中轨道 ${railHit.id}`
        return true
      }
      setSelection(null)
      hint = '点击站体、通道中线或轨道进行编辑'
      return true
    }

    // ③ 画轨接线 / 伪道路通道模式
    if (mode === 'rail' && rHeld && draft && nodeCount(draft.points) >= 1) {
      if (!arc?.valid) refreshRailCirclePreview(screen)
      if (arc?.valid) {
        arc = { ...arc, locked: true }
        hint = '圆弧已锁定'
        onOverlayChange()
      }
      return true
    }

    let pt = world
    let snap = null
    if (mode === 'rail') {
      snap = doSnapRail(world)
      if (snap) pt = { x: snap.x, y: snap.y }
    } else if (mode === 'passage') {
      snap = doSnapBorder(world)
      if (!draft && !snap) {
        hint = '请从站台或通道起笔'
        onOverlayChange()
        return true
      }
      if (snap) pt = { x: snap.x, y: snap.y }
    }
    if (ctrlHeld && draft && nodeCount(draft.points) >= 1) {
      pt = projectOnRays(lastNodeOf(draft), pt)
    }

    if (!draft) {
      const isAir = mode === 'rail' && activeLinePreset() === 'air'
      draft = {
        kind: mode,
        tracks: mode === 'rail' ? (isAir || altHeld || railTracks === 1 || snap?.single ? 1 : 2) : 1,
        points: [],
        startPort: !isAir && snap?.type === 'port' ? snap.port : null,
        endPort: null,
        startTrack: !isAir && snap?.type === 'track-side' ? { railId: snap.railId, side: snap.side } : null,
        endTrack: null,
        startBorder: snap?.type === 'unit-border' || snap?.type === 'passage-line' ? snap : null,
        endBorder: null,
      }
    }
    pending = { screen, world: pt, snap, handles: null }
    onOverlayChange()
    return true
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const m = modifiersOf(input)
    ctrlHeld = m.ctrl
    altHeld = m.alt
    shiftHeld = m.shift
    cursor = screen
    const world = worldOf(screen)

    if (dragEdit) {
      const res = applyRailEditDrag({
        dragEdit,
        world,
        ctrlHeld,
        snapEnabled: snapEnabled(),
        findPassageById,
        doSnapBorder,
        doSnapStation,
        ctx,
        commands,
      })
      activeSnap = res.activeSnap
      if (res.hint) hint = res.hint
      onOverlayChange()
      return true
    }

    if (mode === 'station') {
      if (rHeld && rotateLock) {
        let ang = Math.atan2(world.y - rotateLock.y, world.x - rotateLock.x)
        if (ctrlHeld) ang = Math.round(ang / ANGLE_STEP) * ANGLE_STEP
        stationAngle = ang
        hint = `旋转 ${Math.round((ang * 180) / Math.PI)}°`
      } else {
        activeSnap = doSnapStation(world, { unitSpec: { kind: stationKind, lengthM: stationLengthM, slots: currentSlots(), lineId: activeLineId } })
        if (activeSnap) {
          stationAngle = activeSnap.angle
          hint =
            activeSnap.type === 'rail-end'
              ? '衔接轨道末端'
              : activeSnap.type === 'rail' && activeSnap.canInsert
                ? '插入车站'
                : activeSnap.type === 'rail' && activeSnap.tracks === 1
                  ? '单线轨道不支持插入'
                  : activeSnap.type === 'road'
                    ? '对齐道路切线'
                    : '对齐轨道切线'
        } else {
          hint = '车站'
        }
      }
      onOverlayChange()
      return true
    }

    if (pending) {
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      pending.handles = dist >= DRAG_THRESHOLD && mode === 'rail' ? handlesFromDrag(pending.screen, screen, pending.world, m, view()) : null
      onOverlayChange()
      return true
    }

    if (arc?.locked) {
      const rawSnap = doSnapRail(world)
      const cSnap = snapRailOnCircle(arc, project(), view(), rawSnap)
      activeSnap = cSnap
      arc = updateLockedSweep(arc, world, m, 0.002, { clampClose: false, snapTarget: cSnap })
      onOverlayChange()
      return true
    }

    if (mode === 'rail') {
      if (rHeld && draft && nodeCount(draft.points) >= 1) {
        refreshRailCirclePreview(screen)
      } else {
        arc = null
        activeSnap = doSnapRail(world)
        if (activeLinePreset() === 'air') hint = '航线'
        else if (activeSnap?.type === 'port') hint = '吸附站体接口'
        else if (activeSnap?.type === 'track-side') hint = `道岔 ${activeSnap.railId} ${activeSnap.side}`
        else if (activeSnap?.type === 'road') hint = '对齐道路中线'
      }
      onOverlayChange()
    } else if (mode === 'passage') {
      activeSnap = doSnapBorder(world)
      if (activeSnap?.type === 'unit-border') hint = draft ? '吸附目标站台' : '吸附站台边框'
      else if (activeSnap?.type === 'passage-line') hint = '吸附已有通道'
      else hint = draft ? `已放 ${nodeCount(draft.points)} 点` : '通道'
      onOverlayChange()
    }
    return false
  }

  function pointerUp(input) {
    if (dragEdit) {
      const done = dragEdit
      dragEdit = null
      activeSnap = null
      if (done.kind === 'passage-node') {
        const psg = findPassageById(done.stationId, done.passageId)
        if (psg && !psg.attach?.start && !psg.attach?.end) {
          ctx.dispatch(commands.deleteRailEntity({ kind: 'passage', stationId: done.stationId, id: done.passageId }))
          setSelection(null)
          hint = '通道未连接，已移除'
          return true
        }
      }
      onOverlayChange()
      return true
    }
    if (arc?.locked && draft) {
      const endSnap = arc.endSnap ?? null
      appendArcToDraft(draft, arc)
      arc = null
      activeSnap = null
      if (endSnap?.type === 'port') {
        draft.endPort = endSnap.port
        commitActiveDraft()
        return true
      }
      if (endSnap?.type === 'track-side') {
        draft.endTrack = { railId: endSnap.railId, side: endSnap.side }
      }
      hint = '已接圆弧'
      onOverlayChange()
      return true
    }
    if (pending && draft) {
      const node = makeNode(pending.world.x, pending.world.y, 0)
      if (pending.handles) {
        node[3] = pending.handles.in.x
        node[4] = pending.handles.in.y
        node[5] = pending.handles.out.x
        node[6] = pending.handles.out.y
      }
      draft.points.push(...node)
      const isSecondOrMore = nodeCount(draft.points) >= 2
      if (isSecondOrMore && pending.snap?.type === 'port') {
        draft.endPort = pending.snap.port
        pending = null
        commitActiveDraft()
        return true
      }
      if (isSecondOrMore && pending.snap?.type === 'track-side') {
        draft.endTrack = { railId: pending.snap.railId, side: pending.snap.side }
      }
      if (isSecondOrMore && pending.snap?.type === 'unit-border' && mode === 'passage') {
        draft.endBorder = pending.snap
        pending = null
        commitActiveDraft()
        return true
      }
      pending = null
      hint = `已放 ${nodeCount(draft.points)} 点`
      onOverlayChange()
      return true
    }
    return false
  }

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      ctrlHeld = true
      onOverlayChange()
      return false
    }
    if (key === 'Tab') {
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = state().snap !== false
        ctx.setSnap?.(false)
      }
      onOverlayChange()
      return true
    }
    if (key === 'Alt') {
      altHeld = true
      if (rHeld && cursor) refreshRailCirclePreview(cursor)
      onOverlayChange()
      return false
    }
    if (key === 'Shift') {
      shiftHeld = true
      if (rHeld && cursor) refreshRailCirclePreview(cursor)
      onOverlayChange()
      return false
    }
    if ((key === 'r' || key === 'R') && !input?.repeat) {
      rHeld = true
      if (mode === 'station' && cursor) {
        const w = activeSnap ? { x: activeSnap.x, y: activeSnap.y } : worldOf(cursor)
        rotateLock = { x: w.x, y: w.y }
        hint = '旋转模式：移动鼠标定角度，Ctrl 15° 吸附，左键落站'
      } else if (mode === 'rail' && draft && nodeCount(draft.points) >= 1 && cursor) {
        refreshRailCirclePreview(cursor)
      }
      onOverlayChange()
      return false
    }
    if (key === 'Enter') return commitActiveDraft()
    if (key === 'Escape') {
      cancelDraft()
      hint = '已取消当前绘制'
      onOverlayChange()
      return true
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (selected && !draft) {
        ctx.dispatch(commands.deleteRailEntity(selected))
        setSelection(null)
        hint = '已删除选中轨交要素'
        return true
      }
    }
    if (input?.modifiers?.ctrl && key.toLowerCase() === 'z') {
      if (draft) {
        if (nodeCount(draft.points) > 1) draft.points.splice((nodeCount(draft.points) - 1) * STRIDE, STRIDE)
        else cancelDraft()
        onOverlayChange()
        return true
      }
      ctx.undo?.()
      onOverlayChange()
      return true
    }
    if (input?.modifiers?.ctrl && key.toLowerCase() === 'y') {
      if (!draft) ctx.redo?.()
      onOverlayChange()
      return true
    }
    return false
  }

  function keyUp(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') ctrlHeld = false
    if (key === 'Tab') {
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap?.(snapBeforeTab)
      }
    }
    if (key === 'Alt') {
      altHeld = false
      if (rHeld && cursor) refreshRailCirclePreview(cursor)
    }
    if (key === 'Shift') {
      shiftHeld = false
      if (rHeld && cursor) refreshRailCirclePreview(cursor)
    }
    if (key === 'r' || key === 'R') {
      rHeld = false
      rotateLock = null
      if (!arc?.locked) arc = null
    }
    onOverlayChange()
    return false
  }

  function overlay() {
    const pos = cursor ? (rotateLock ? rotateLock : activeSnap ? { x: activeSnap.x, y: activeSnap.y } : worldOf(cursor)) : null
    const ghostUnit = pos
      ? {
          id: '__preview__',
          ...(stationKind === 'depot' ? { kind: 'depot' } : {}),
          x: pos.x,
          y: pos.y,
          angle: stationAngle,
          consist: stationConsistId,
          lengthM: stationLengthM,
          curveRadiusM: stationCurveRadiusM,
          slots: currentSlots(),
        }
      : null
    return buildRailToolOverlay({
      project: project(),
      view: view(),
      mode,
      cursor,
      worldOf,
      rotateLock,
      activeSnap,
      ghostUnit,
      draft,
      pending,
      ctrlHeld,
      altHeld,
      rHeld,
      arc,
      selected,
      railTracks,
      activeLineId,
      activePreset: activeLinePreset(),
      micro: isMicro(),
    })
  }

  const api = {
    id: 'rail', pointerDown, pointerMove, pointerUp, keyDown, keyUp, overlay,
    setMode(next) {
      mode = next
      cancelDraft()
      hint = mode === 'station' ? '车站' : mode === 'rail' ? '轨道' : mode === 'passage' ? '通道' : '选择'
      onOverlayChange()
    },
    setParams(patch = {}) {
      const prevLineId = activeLineId
      if (typeof patch.lineId === 'string') activeLineId = patch.lineId
      if (typeof patch.partnerLineId === 'string') partnerLineId = patch.partnerLineId
      if (patch.tracks === 1 || patch.tracks === 2) railTracks = patch.tracks
      if (Number.isFinite(Number(patch.level))) railLevel = Math.trunc(Number(patch.level))
      if (patch.stationKind === 'depot' || patch.stationKind === 'station') stationKind = patch.stationKind
      if (typeof patch.stationPreset === 'string') {
        stationPreset = patch.stationPreset
        stationKind = patch.stationPreset === 'depot' ? 'depot' : 'station'
        customSlots = null
      }
      if (typeof patch.consist === 'string') {
        stationConsistId = patch.consist
        if (patch.consist !== 'custom') stationLengthM = stationConsist(patch.consist).lengthM
      }
      if (Number.isFinite(Number(patch.lengthM))) stationLengthM = Math.max(20, Math.min(1200, Number(patch.lengthM)))
      if (Number.isFinite(Number(patch.curveRadiusM))) stationCurveRadiusM = Number(patch.curveRadiusM)
      if (patch.widths) {
        station3W = { ...station3W, ...patch.widths }
        stationPreset = 'custom-3w'
        customSlots = null
      }
      if (Array.isArray(patch.customSlots)) customSlots = patch.customSlots
      else if (typeof patch.lineId === 'string' && patch.lineId !== prevLineId && Array.isArray(customSlots)) {
        const trackIds = new Set(customSlots.filter((s) => s.type === 'track').map((s) => s.lineId))
        if (trackIds.size === 1 && trackIds.has(prevLineId)) {
          customSlots = customSlots.map((s) => (s.type === 'track' ? { ...s, lineId: activeLineId, ...(s.stacked ? {} : { level: railLevel }) } : s))
        }
      }
      if (typeof patch.stationName === 'string') stationName = patch.stationName
      if (Number.isFinite(Number(patch.passageWidthM))) passageWidthM = Math.max(2, Math.min(40, Number(patch.passageWidthM)))
      if (Number.isFinite(Number(patch.passageSplitRatio))) passageSplitRatio = Math.max(0.05, Math.min(0.95, Number(patch.passageSplitRatio)))
      onOverlayChange()
    },
    getParams() {
      return {
        mode, lineId: activeLineId, partnerLineId, tracks: railTracks, level: railLevel,
        stationKind, stationPreset, consist: stationConsistId, lengthM: stationLengthM,
        curveRadiusM: stationCurveRadiusM, widths: { ...station3W }, slots: currentSlots(),
        passageWidthM, passageSplitRatio, selected,
      }
    },
    status: () => ({ hint, mode, selected, drafting: !!draft }),
    deactivate() {
      cancelDraft()
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap?.(snapBeforeTab)
      }
      rHeld = ctrlHeld = altHeld = shiftHeld = false
    },
    createModeTool(toolId, targetMode) {
      return {
        id: toolId,
        activate: () => api.setMode(targetMode),
        deactivate: () => api.deactivate(),
        pointerDown, pointerMove, pointerUp, keyDown, keyUp, overlay,
        status: () => api.status(),
      }
    },
  }
  return api
}
