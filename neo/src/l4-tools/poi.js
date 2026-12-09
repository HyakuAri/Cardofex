/**
 * l4-tools · POI 标注工具（D56：独立点 / 街区自动填充 / 手绘范围，零 DOM、纯状态机）
 *
 * 三种构形模式：
 * - `point`（独立点）：单击直接落纯点 POI（不画范围块）；
 * - `block`（街区填充）：悬停实时高亮道路围合的最小街区，单击一步生成贴合街区的 `poi.area` + 质心落标；
 * - `draw`（手绘范围）：复用 `draft-kernel` + `pen-arc`（贝塞尔拖动拉手柄 + `R` 圆弧 + `Ctrl` 15° 射线），闭合后落盘 `poi.area`。
 */

import { flatten } from '../l0-geom/bezier.js'
import { traceRoadBlockAt, visualCenterOfRing } from '../l0-geom/block-trace.js'
import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { makeNode, nodeCount } from '../l0-model/nodes.js'
import { derivePoiAreaFill, getPoiIconColor } from '../l0-model/poi-catalog.js'
import { draftDecorations } from '../l2-scene/decorate.js'
import { DRAG_THRESHOLD, appendArcToDraft, handlesFromDrag, lastNodeOf, modifiersOf, previewNode, projectOnRays, rayFanInfo } from './draft-kernel.js'
import { computeCircle, updateLockedSweep } from './pen-arc.js'
import { SNAP_RADIUS, findSnapTarget } from './snap.js'

const CLOSE_PX = SNAP_RADIUS
const STRIDE = 7

/**
 * @param {{
 *   ctx: { getState:Function, dispatch:Function, undo?:Function, redo?:Function },
 *   commands: { addPoi:Function, updatePoi:Function },
 *   getView: () => object,
 *   onOverlayChange?: () => void,
 *   onRequestInlineEdit?: (req:object) => void,
 * }} options
 */
export function createPoiTool(options) {
  const { ctx, commands, getView } = options
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const onRequestInlineEdit = typeof options.onRequestInlineEdit === 'function' ? options.onRequestInlineEdit : () => {}

  let mode = 'point' // 'point' | 'block' | 'draw'
  let icon = 'default'
  let color = getPoiIconColor('default')
  let showIcon = true
  let showLabel = true
  let fixed = false
  let attachPoiId = null

  let cursor = null
  let hoverBlock = null
  let draft = null
  let pending = null
  let arc = null
  let snap = null
  let ctrlHeld = false
  let tabHeld = false
  let snapBeforeTab = true
  let rHeld = false
  let hint = 'POI 独立点'

  const state = () => ctx.getState()
  const project = () => state().project
  const view = () => getView()
  const worldOf = (screen) => screenToWorld(view(), screen.x, screen.y)

  function cancelDraft() {
    draft = null
    pending = null
    arc = null
    snap = null
  }

  function findDrawSnap(screen) {
    const startPt = draft && nodeCount(draft.points) >= 3 ? { x: draft.points[0], y: draft.points[1] } : null
    const snapOn = state().snap !== false && !tabHeld && !ctrlHeld
    if (!snapOn) {
      // 即使关闭吸附，只要靠近起点依然允许吸附闭合（或按住 Tab 彻底不吸）
      if (startPt && !tabHeld) {
        const sp = worldToScreen(view(), startPt.x, startPt.y)
        const d = Math.hypot(sp.x - screen.x, sp.y - screen.y)
        if (d <= CLOSE_PX) return { type: 'start', x: startPt.x, y: startPt.y, screen: sp, dist: d }
      }
      return null
    }
    return findSnapTarget(project(), view(), screen, {
      radius: CLOSE_PX,
      snap: true,
      draftStart: startPt,
    })
  }

  function updateIdleHint() {
    if (attachPoiId) {
      hint = mode === 'block' ? '点击街区绑定范围' : '手绘轮廓绑定范围'
      return
    }
    hint = mode === 'block' ? 'POI 街区填充' : mode === 'draw' ? 'POI 手绘范围' : 'POI 独立点'
  }

  function commitPoiWithArea(x, y, areaPoints, areaMode = 'draw') {
    const beforeIds = new Set((project().pois ?? []).map((p) => p.id))
    const builtArea = areaPoints
      ? { mode: areaMode === 'block' ? 'block' : 'draw', points: areaPoints, fill: derivePoiAreaFill(color) }
      : areaMode === 'block'
        ? { mode: 'block', points: null, fill: derivePoiAreaFill(color) }
        : null
    if (attachPoiId) {
      const targetId = attachPoiId
      attachPoiId = null
      ctx.dispatch(commands.updatePoi(targetId, { x, y, area: builtArea }))
      hint = '已绑定范围'
      updateIdleHint()
      onOverlayChange()
      return
    }
    ctx.dispatch(
      commands.addPoi({
        x,
        y,
        icon,
        color,
        label: '',
        showIcon,
        showLabel,
        fixed,
        area: builtArea,
      }),
    )
    const created = (project().pois ?? []).find((p) => !beforeIds.has(p.id))
    if (created && showLabel) {
      onRequestInlineEdit({ kind: 'poi', id: created.id, x: created.x, y: created.y, initialText: '' })
    }
    hint = '已添加 POI'
    onOverlayChange()
  }

  function closeDrawDraft() {
    if (!draft || nodeCount(draft.points) < 3) {
      cancelDraft()
      hint = '至少需要 3 个点'
      onOverlayChange()
      return false
    }
    const pts = draft.points.slice()
    const flat = flatten(pts, { closed: true, tolerance: 0.001 })
    const pairs = flat.map((p) => [p.x, p.y])
    const center = visualCenterOfRing(pairs)
    cancelDraft()
    commitPoiWithArea(center.x, center.y, pts)
    return true
  }

  function nearStart(screen) {
    if (!draft || nodeCount(draft.points) < 3) return false
    const sp = worldToScreen(view(), draft.points[0], draft.points[1])
    return Math.hypot(sp.x - screen.x, sp.y - screen.y) <= CLOSE_PX
  }

  function pointerDown(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const m = modifiersOf(input)
    ctrlHeld = m.ctrl
    cursor = screen
    const world = worldOf(screen)

    if (input?.button === 2) {
      if (mode === 'draw' && draft && nodeCount(draft.points) > 1) {
        draft.points.splice((nodeCount(draft.points) - 1) * STRIDE, STRIDE)
        onOverlayChange()
      } else if (draft) {
        cancelDraft()
        onOverlayChange()
      }
      return true
    }
    if (input?.button !== undefined && input.button !== 0) return false

    if (mode === 'point') {
      commitPoiWithArea(world.x, world.y, null)
      return true
    }

    if (mode === 'block') {
      const hit = hoverBlock || traceRoadBlockAt(project().roads, world)
      if (!hit) {
        hint = '未形成闭合街区'
        onOverlayChange()
        return true
      }
      hoverBlock = null
      commitPoiWithArea(hit.center.x, hit.center.y, hit.points, 'block')
      return true
    }

    // draw 模式：支持 R 圆弧、吸附闭合与贝塞尔闭合范围
    if (rHeld && draft && nodeCount(draft.points) >= 1) {
      if (!arc?.valid) arc = computeCircle(draft.points, world, 0.002, { alt: !!m.alt, reverse: !!m.shift })
      if (arc?.valid) {
        arc = { ...arc, locked: true }
        hint = '圆弧已锁定'
        onOverlayChange()
      }
      return true
    }

    snap = findDrawSnap(screen)
    if (snap?.type === 'start' || nearStart(screen)) return closeDrawDraft()

    let pt = snap ? { x: snap.x, y: snap.y } : world
    if (ctrlHeld && draft && nodeCount(draft.points) >= 1) pt = projectOnRays(lastNodeOf(draft), pt)
    if (!draft) draft = { points: [] }
    pending = { screen, world: pt, handles: null }
    onOverlayChange()
    return true
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const m = modifiersOf(input)
    ctrlHeld = m.ctrl
    cursor = screen
    const world = worldOf(screen)

    if (mode === 'block') {
      hoverBlock = traceRoadBlockAt(project().roads, world)
      hint = hoverBlock ? '可填充街区' : 'POI 街区填充'
      onOverlayChange()
      return false
    }

    if (mode !== 'draw') return false

    if (pending) {
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      pending.handles = dist >= DRAG_THRESHOLD ? handlesFromDrag(pending.screen, screen, pending.world, m, view()) : null
      onOverlayChange()
      return true
    }
    if (arc?.locked) {
      arc = updateLockedSweep(arc, world, m, 0.002, { clampClose: true })
      onOverlayChange()
      return true
    }
    if (rHeld && draft && nodeCount(draft.points) >= 1) {
      arc = computeCircle(draft.points, world, 0.002, { alt: !!m.alt, reverse: !!m.shift })
      onOverlayChange()
      return false
    }
    arc = null
    snap = findDrawSnap(screen)
    if (snap?.type === 'start') hint = '吸附起点闭合'
    else if (snap) hint = snap.type === 'node' ? '吸附节点' : '吸附道路'
    else if (draft) hint = `已放 ${nodeCount(draft.points)} 点`
    onOverlayChange()
    return false
  }

  function pointerUp() {
    if (mode !== 'draw') return false
    if (arc?.locked && draft) {
      appendArcToDraft(draft, arc)
      arc = null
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
      pending = null
      hint = `已放 ${nodeCount(draft.points)} 点`
      onOverlayChange()
      return true
    }
    return false
  }

  function keyDown(input) {
    const key = String(input?.key ?? '')
    const m = modifiersOf(input)
    if (!m.ctrl && !m.alt && !m.shift && !input?.repeat) {
      const modeByKey = { 1: 'point', 2: 'block', 3: 'draw' }
      if (modeByKey[key]) {
        mode = modeByKey[key]
        cancelDraft()
        hoverBlock = null
        updateIdleHint()
        onOverlayChange()
        return true
      }
    }
    if (key === 'Tab') {
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = state().snap !== false
        ctx.setSnap?.(false)
      }
      if (cursor && mode === 'draw') snap = findDrawSnap(cursor)
      onOverlayChange()
      return true
    }
    if (key === 'Control') {
      ctrlHeld = true
      if (draft) onOverlayChange()
      return false
    }
    if (m.ctrl && key.toLowerCase() === 'z' && mode === 'draw' && draft) {
      if (nodeCount(draft.points) > 1) draft.points.splice((nodeCount(draft.points) - 1) * STRIDE, STRIDE)
      else cancelDraft()
      onOverlayChange()
      return true
    }
    if ((key === 'r' || key === 'R') && !input?.repeat && mode === 'draw') {
      rHeld = true
      if (draft && nodeCount(draft.points) >= 1 && cursor) {
        arc = computeCircle(draft.points, worldOf(cursor), 0.002, { alt: !!m.alt, reverse: !!m.shift })
      }
      onOverlayChange()
      return false
    }
    if (key === 'Enter' && mode === 'draw' && draft) return closeDrawDraft()
    if (key === 'Escape') {
      attachPoiId = null
      cancelDraft()
      hoverBlock = null
      updateIdleHint()
      onOverlayChange()
      return true
    }
    return false
  }

  function keyUp(input) {
    const key = String(input?.key ?? '')
    if (key === 'Tab') {
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap?.(snapBeforeTab)
      }
      if (cursor && mode === 'draw') snap = findDrawSnap(cursor)
      onOverlayChange()
      return true
    }
    if (key === 'Control') ctrlHeld = false
    if (key === 'r' || key === 'R') {
      rHeld = false
      if (!arc?.locked) arc = null
    }
    if (draft || snap) onOverlayChange()
    return false
  }

  function overlay() {
    const items = []
    if (mode === 'block' && hoverBlock?.points) {
      items.push({
        key: 'deco:poi-block-preview',
        kind: 'area',
        z: [999999, 1, 0, 0, 0],
        geometry: { type: 'polygon', points: hoverBlock.points, closed: true },
        style: { fill: derivePoiAreaFill(color), stroke: color, width: 2, dash: [6, 4], opacity: 0.65 },
      })
    }
    if (mode === 'draw') {
      if (!draft) {
        if (snap) items.push(...draftDecorations({ points: [], snap: { x: snap.x, y: snap.y, kind: snap.type } }, view()))
        return items
      }
      const pNode = previewNode(pending)
      const pts = pNode ? [...draft.points, ...pNode] : draft.points
      const curWorld = cursor ? worldOf(cursor) : null
      const target = snap ? { x: snap.x, y: snap.y } : curWorld
      const shown = target && ctrlHeld && nodeCount(pts) >= 1 ? projectOnRays(lastNodeOf({ points: pts }), target) : target
      const inArc = Boolean(arc?.valid || (rHeld && nodeCount(pts) >= 1))
      const rays = ctrlHeld && !inArc && nodeCount(pts) >= 1 ? rayFanInfo({ origin: lastNodeOf({ points: pts }), view: view(), cursor }) : null
      items.push(
        ...draftDecorations(
          {
            points: pts,
            activeHandleIndex: pending?.handles ? nodeCount(pts) - 1 : null,
            cursor: pNode || inArc ? null : shown,
            snap: snap ? { x: snap.x, y: snap.y, kind: snap.type } : null,
            circle: arc,
            hideDraftPath: inArc,
            rays,
            closeRing: true,
            fill: { color: derivePoiAreaFill(color), opacity: 0.4 },
            tone: 'add',
          },
          view(),
        ),
      )
    }
    return items
  }

  return {
    id: 'poi',
    pointerDown,
    pointerMove,
    pointerUp,
    keyDown,
    keyUp,
    overlay,
    setParams(patch = {}) {
      if (['point', 'block', 'draw'].includes(patch.mode)) {
        mode = patch.mode
        cancelDraft()
        hoverBlock = null
      }
      if (typeof patch.icon === 'string' && patch.icon) {
        const prevDefault = getPoiIconColor(icon).toUpperCase()
        icon = patch.icon
        if (!patch.color && String(color || '').toUpperCase() === prevDefault) color = getPoiIconColor(icon)
      }
      if (typeof patch.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(patch.color)) color = patch.color
      if (typeof patch.showIcon === 'boolean') showIcon = patch.showIcon
      if (typeof patch.showLabel === 'boolean') showLabel = patch.showLabel
      if (typeof patch.fixed === 'boolean') fixed = patch.fixed
      if (patch.attachPoiId !== undefined) attachPoiId = patch.attachPoiId || null
      updateIdleHint()
      onOverlayChange()
    },
    getParams() {
      return { mode, icon, color, showIcon, showLabel, fixed, attachPoiId }
    },
    status() {
      return { hint, mode, drafting: !!draft }
    },
    deactivate() {
      cancelDraft()
      hoverBlock = null
      attachPoiId = null
      ctrlHeld = false
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap?.(snapBeforeTab)
      }
      rHeld = false
    },
  }
}
