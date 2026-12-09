/**
 * l4-tools · 交互式粘贴预览控制器（图章模式，零 DOM、纯状态机）
 *
 * ── 交互口径 ──────────────────────────────────────────────────────
 * 1. `Ctrl+V` 进入预览态（不写库、不落历史），剪贴板整组要素以半透明虚影跟随光标；
 * 2. 按住 `R` 移动鼠标：锁住当前中心原地旋转整组（节点、贝塞尔手柄、车站/文字角度同步精确旋转），叠加 `Ctrl` 按 15° 对齐；
 * 3. 非旋转时按住 `Ctrl`：相对原复制中心按 15° 射线约束平移；
 * 4. 默认开启智能对接吸附（按住 `Tab` 临时关吸附）：
 *    - 道路开口端点优先吸附已有道路开口端点（头碰头，落盘直接合并），其次吸附已有道路节点/中段（头碰线）；
 *    - 轨道开口端点优先吸附车站端面 `port`（落盘写入 `portAttach`），其次吸附已有轨道端点/中段；
 *    - 独立通道端点优先贴合已有站台外框边；
 * 5. 左键单击 1 步事务落盘并选中新要素；`Shift+左键` 连续盖章；右键或 `Esc` 取消预览。
 */

import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { buildUnitOutlinePolygon } from '../l1-derive/station-unit.js'
import { rayFanDecorations } from '../l2-scene/decorate.js'
import { deco } from '../l2-scene/decorate-guides.js'
import { transformBundle } from '../l5-commands/clipboard-slice.js'
import { pasteBundleCommand } from '../l5-commands/clipboard.js'
import { projectOnRays } from './draft-kernel.js'
import { ANGLE_STEP } from './pen-arc.js'
import { lineMapOf, snapForPassageBorder, snapForRail } from './rail-snap.js'
import { findSnapTarget } from './snap.js'

const STRIDE = 7
const SNAP_PX = 14
const PREVIEW_COLOR = '#1B8DFF'
const PREVIEW_FILL = 'rgba(27,141,255,0.16)'
const SNAP_COLOR = '#22C55E'

function circlePoly(cx, cy, r, steps = 20) {
  const pts = []
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2
    const x = cx + Math.cos(a) * r
    const y = cy + Math.sin(a) * r
    pts.push(x, y, 0, x, y, x, y)
  }
  return pts
}

function linePoly(a, b) {
  return [a.x, a.y, 0, a.x, a.y, a.x, a.y, b.x, b.y, 0, b.x, b.y, b.x, b.y]
}

function modifiersOf(input) {
  const m = input?.modifiers ?? {}
  return { ctrl: !!m.ctrl, shift: !!m.shift, alt: !!m.alt }
}

function snapAngle15(rad) {
  return Math.round(rad / ANGLE_STEP) * ANGLE_STEP
}

/**
 * 在当前预览变换下探测最佳对接吸附（道路头碰头/头碰线、轨道接站端/接轨、独立通道贴边）。
 * @returns {{ dx:number, dy:number, dock:object, label:string }|null}
 */
export function evaluatePasteSnap(project, view, bundle, baseTransform) {
  if (!project || !view || !(view.scale > 0) || !bundle) return null
  const preview = transformBundle(bundle, baseTransform)
  if (!preview) return null

  let best = null
  const consider = (score, cand) => {
    if (!best || score < best.score) best = { score, ...cand }
  }

  // 1. 开口道路端点：头碰头优先（-4px 权重），其次头碰线
  for (let ri = 0; ri < (preview.roads?.length ?? 0); ri++) {
    const road = preview.roads[ri]
    if (!road || road.closed) continue
    const n = nodeCount(road.points)
    if (n < 2) continue
    for (const [endKey, idx] of [
      ['start', 0],
      ['end', n - 1],
    ]) {
      const ex = road.points[idx * STRIDE]
      const ey = road.points[idx * STRIDE + 1]
      const scr = worldToScreen(view, ex, ey)
      const hit = findSnapTarget(project, view, scr, { radius: SNAP_PX })
      if (!hit) continue
      const isEndpoint = hit.type === 'node' && hit.endpoint === true
      const bonus = isEndpoint ? -4 : 0
      consider(hit.dist + bonus, {
        dx: hit.x - ex,
        dy: hit.y - ey,
        dock: isEndpoint
          ? {
              type: 'road-endpoint',
              pastedIndex: ri,
              pastedEnd: endKey,
              targetRoadId: hit.road,
              targetNode: hit.node,
              targetPoint: { x: hit.x, y: hit.y },
            }
          : {
              type: 'road-line',
              pastedIndex: ri,
              pastedEnd: endKey,
              targetRoadId: hit.road,
              targetPoint: { x: hit.x, y: hit.y },
            },
        label: isEndpoint ? '道路头碰头对齐（单击合并）' : '道路头碰线对齐',
      })
    }
  }

  // 2. 开口轨道端点：头碰站端优先（-5px 权重），其次头碰轨道端点/线
  for (let ri = 0; ri < (preview.rails?.length ?? 0); ri++) {
    const rail = preview.rails[ri]
    if (!rail || rail.closed) continue
    const n = nodeCount(rail.points)
    if (n < 2) continue
    for (const [endKey, idx] of [
      ['start', 0],
      ['end', n - 1],
    ]) {
      const ex = rail.points[idx * STRIDE]
      const ey = rail.points[idx * STRIDE + 1]
      const hit = snapForRail(project, view, { x: ex, y: ey }, {
        railTracks: rail.tracks === 1 ? 1 : 2,
        micro: view.scale >= 1200,
        activeLineId: rail.lineId,
        activePreset: rail.preset,
      })
      if (!hit) continue
      const distPx = Math.hypot(hit.x - ex, hit.y - ey) * view.scale
      if (distPx > SNAP_PX + 2) continue
      const isPort = hit.type === 'station-port'
      const bonus = isPort ? -5 : hit.type === 'rail-node' ? -3 : 0
      consider(distPx + bonus, {
        dx: hit.x - ex,
        dy: hit.y - ey,
        dock: isPort
          ? {
              type: 'station-port',
              pastedIndex: ri,
              pastedEnd: endKey,
              stationId: hit.stationId,
              unitId: hit.unitId,
              lineId: hit.lineId,
              portEnd: hit.portEnd,
              slotIndex: hit.slotIndex,
              targetPoint: { x: hit.x, y: hit.y },
            }
          : {
              type: 'rail-snap',
              pastedIndex: ri,
              pastedEnd: endKey,
              targetPoint: { x: hit.x, y: hit.y },
            },
        label: isPort ? '轨道接入车站端面' : '轨道端点对齐',
      })
    }
  }

  // 3. 独立通道端点：贴合站台外框边
  for (let pi = 0; pi < (preview.standalonePassages?.length ?? 0); pi++) {
    const psg = preview.standalonePassages[pi]
    const n = nodeCount(psg?.points)
    if (n < 2) continue
    for (const [endKey, idx] of [
      ['start', 0],
      ['end', n - 1],
    ]) {
      const ex = psg.points[idx * STRIDE]
      const ey = psg.points[idx * STRIDE + 1]
      const hit = snapForPassageBorder(project, view, { x: ex, y: ey })
      if (!hit || hit.type !== 'unit-border') continue
      const distPx = Math.hypot(hit.x - ex, hit.y - ey) * view.scale
      if (distPx > SNAP_PX * 1.6) continue
      consider(distPx - 4, {
        dx: hit.x - ex,
        dy: hit.y - ey,
        dock: {
          type: 'passage-border',
          pastedIndex: pi,
          pastedEnd: endKey,
          stationId: hit.stationId,
          attach: { unitId: hit.unitId, edge: hit.edge, sM: hit.sM, dM: hit.dM },
          targetPoint: { x: hit.x, y: hit.y },
        },
        label: '通道贴合站台边框',
      })
    }
  }

  return best ? { dx: best.dx, dy: best.dy, dock: best.dock, label: best.label } : null
}

/**
 * 构建粘贴预览虚影装饰（供渲染管线叠加）。
 */
export function buildPasteOverlay(project, view, previewBundle, extra = {}) {
  if (!previewBundle || !view || !(view.scale > 0)) return []
  const scale = view.scale
  const out = []
  const lMap = lineMapOf(project)

  // 道路虚影
  for (let i = 0; i < (previewBundle.roads?.length ?? 0); i++) {
    const r = previewBundle.roads[i]
    out.push(
      deco(`paste:road:${i}`, 'casing', { type: 'bezier', points: r.points, closed: !!r.closed }, {
        stroke: PREVIEW_COLOR,
        width: Math.max(3, Number(r.style?.width) || 6),
        opacity: 0.62,
        dash: [8, 4],
      }),
    )
  }

  // 轨道虚影
  for (let i = 0; i < (previewBundle.rails?.length ?? 0); i++) {
    const r = previewBundle.rails[i]
    out.push(
      deco(`paste:rail:${i}`, 'casing', { type: 'bezier', points: r.points, closed: !!r.closed }, {
        stroke: PREVIEW_COLOR,
        width: Math.max(3, Number(r.style?.width) || 5),
        opacity: 0.72,
        dash: [6, 4],
      }),
    )
  }

  // 地块虚影
  for (let i = 0; i < (previewBundle.regions?.length ?? 0); i++) {
    const reg = previewBundle.regions[i]
    const subpaths = []
    for (const p of reg.pieces ?? []) subpaths.push(p)
    for (const list of reg.holes ?? []) for (const h of list ?? []) subpaths.push(h)
    out.push(
      deco(`paste:region:${i}`, 'area', { type: 'bezier', points: reg.points, closed: true, subpaths }, {
        fill: PREVIEW_FILL,
        stroke: PREVIEW_COLOR,
        width: 2,
        dash: [6, 4],
        opacity: 0.9,
      }),
    )
  }

  // 车站与通道虚影
  for (let i = 0; i < (previewBundle.stations?.length ?? 0); i++) {
    const st = previewBundle.stations[i]
    for (let ui = 0; ui < (st.units?.length ?? 0); ui++) {
      const poly = buildUnitOutlinePolygon(st.units[ui], lMap)
      if (Array.isArray(poly) && poly.length >= 21) {
        out.push(
          deco(`paste:st:${i}:u${ui}`, 'area', { type: 'polygon', points: poly, closed: true }, {
            fill: PREVIEW_FILL,
            stroke: PREVIEW_COLOR,
            width: 2,
            dash: [5, 3],
          }),
        )
      }
    }
    for (let pi = 0; pi < (st.passages?.length ?? 0); pi++) {
      out.push(
        deco(`paste:st:${i}:p${pi}`, 'casing', { type: 'bezier', points: st.passages[pi].points, closed: false }, {
          stroke: PREVIEW_COLOR,
          width: 4,
          dash: [5, 3],
          opacity: 0.78,
        }),
      )
    }
  }
  for (let pi = 0; pi < (previewBundle.standalonePassages?.length ?? 0); pi++) {
    out.push(
      deco(`paste:psg:${pi}`, 'casing', { type: 'bezier', points: previewBundle.standalonePassages[pi].points, closed: false }, {
        stroke: PREVIEW_COLOR,
        width: 4,
        dash: [5, 3],
        opacity: 0.85,
      }),
    )
  }

  // POI 虚影
  for (let i = 0; i < (previewBundle.pois?.length ?? 0); i++) {
    const poi = previewBundle.pois[i]
    if (poi.area?.points && poi.area.points.length >= 21) {
      out.push(
        deco(`paste:poi:${i}:area`, 'area', { type: 'bezier', points: poi.area.points, closed: true }, {
          fill: PREVIEW_FILL,
          stroke: PREVIEW_COLOR,
          width: 1.8,
          dash: [5, 3],
        }),
      )
    }
    out.push(
      deco(`paste:poi:${i}:pin`, 'area', { type: 'polygon', points: circlePoly(poi.x, poi.y, 7 / scale, 16), closed: true }, {
        fill: PREVIEW_FILL,
        stroke: PREVIEW_COLOR,
        width: 2,
      }),
    )
  }

  // 文字虚影
  for (let i = 0; i < (previewBundle.texts?.length ?? 0); i++) {
    const t = previewBundle.texts[i]
    out.push(
      deco(`paste:text:${i}`, 'area', { type: 'polygon', points: circlePoly(t.x, t.y, 8 / scale, 16), closed: true }, {
        fill: PREVIEW_FILL,
        stroke: PREVIEW_COLOR,
        width: 1.6,
        dash: [4, 3],
      }),
    )
  }

  // 中心锚点与旋转轴
  const c = previewBundle.origin
  if (c) {
    const arm = 8 / scale
    out.push(
      deco('paste:center:h', 'casing', { type: 'polygon', points: linePoly({ x: c.x - arm, y: c.y }, { x: c.x + arm, y: c.y }), closed: false }, {
        stroke: PREVIEW_COLOR,
        width: 1.4,
      }),
      deco('paste:center:v', 'casing', { type: 'polygon', points: linePoly({ x: c.x, y: c.y - arm }, { x: c.x, y: c.y + arm }), closed: false }, {
        stroke: PREVIEW_COLOR,
        width: 1.4,
      }),
    )
    if (extra.rHeld && extra.cursorWorld) {
      out.push(
        deco('paste:rot:spoke', 'casing', { type: 'polygon', points: linePoly(c, extra.cursorWorld), closed: false }, {
          stroke: PREVIEW_COLOR,
          width: 1.4,
          dash: [4, 4],
        }),
      )
    }
  }

  // Ctrl 15° 射线参考线
  if (extra.lastRay) {
    out.push(...rayFanDecorations(extra.lastRay.origin, extra.lastRay.target, view))
  }

  // 吸附对接靶圈
  if (extra.snapDock?.targetPoint) {
    const tp = extra.snapDock.targetPoint
    out.push(
      deco('paste:snap:ring', 'area', { type: 'polygon', points: circlePoly(tp.x, tp.y, 9 / scale, 20), closed: true }, {
        fill: 'rgba(34,197,94,0.22)',
        stroke: SNAP_COLOR,
        width: 2.2,
      }),
    )
  }

  return out
}

/**
 * 创建交互式粘贴预览控制器。
 * @param {{
 *   ctx: object,
 *   getView: () => object,
 *   onCommit?: (res:object) => void,
 *   onCancel?: () => void,
 *   onOverlayChange?: () => void,
 * }} options
 */
export function createPastePreviewController(options) {
  const { ctx, getView } = options
  const onCommit = typeof options.onCommit === 'function' ? options.onCommit : () => {}
  const onCancel = typeof options.onCancel === 'function' ? options.onCancel : () => {}
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}

  let active = false
  let bundle = null
  let anchor = { x: 0, y: 0 }
  let angleRad = 0
  let rHeld = false
  let rotateStartCursorAngle = 0
  let rotateBaseAngle = 0
  let ctrlHeld = false
  let tabHeld = false
  let snapBeforeTab = true
  let cursorWorld = null
  let snapResult = null
  let lastRay = null
  let hint = ''

  const state = () => ctx.getState()
  const view = () => getView()

  function currentTransform() {
    const baseDx = anchor.x - (bundle?.origin?.x ?? 0)
    const baseDy = anchor.y - (bundle?.origin?.y ?? 0)
    return {
      dx: baseDx + (snapResult?.dx ?? 0),
      dy: baseDy + (snapResult?.dy ?? 0),
      angleRad,
    }
  }

  function updateSnapAndHint() {
    if (!active || !bundle) return
    const snapOn = state().snap !== false && !tabHeld && !rHeld && !ctrlHeld
    if (snapOn) {
      const baseTransform = {
        dx: anchor.x - bundle.origin.x,
        dy: anchor.y - bundle.origin.y,
        angleRad,
      }
      snapResult = evaluatePasteSnap(state().project, view(), bundle, baseTransform)
    } else {
      snapResult = null
    }
    const deg = Math.round((((angleRad * 180) / Math.PI) % 360 + 360) % 360)
    if (rHeld) {
      hint = `旋转粘贴预览 ${deg}°（按住 Ctrl 15° 对齐）`
    } else if (snapResult) {
      hint = `粘贴预览：${snapResult.label}`
    } else {
      hint = `粘贴预览：左键放置，按住 R 旋转${deg ? `（当前 ${deg}°）` : ''}，Shift+左键连贴，Esc 取消`
    }
  }

  function start(nextBundle, initialWorld = null) {
    if (!nextBundle) return false
    bundle = nextBundle
    active = true
    angleRad = 0
    rHeld = false
    ctrlHeld = false
    tabHeld = false
    snapResult = null
    lastRay = null
    const v = view()
    const fallbackWorld = v ? screenToWorld(v, (v.width || 800) / 2, (v.height || 600) / 2) : bundle.origin
    anchor = initialWorld ? { x: initialWorld.x, y: initialWorld.y } : { x: fallbackWorld.x, y: fallbackWorld.y }
    cursorWorld = { ...anchor }
    updateSnapAndHint()
    onOverlayChange()
    return true
  }

  function restoreTabIfHeld() {
    if (tabHeld) {
      tabHeld = false
      ctx.setSnap?.(snapBeforeTab)
    }
  }

  function cancel() {
    if (!active) return
    restoreTabIfHeld()
    active = false
    bundle = null
    rHeld = false
    ctrlHeld = false
    snapResult = null
    lastRay = null
    hint = ''
    onCancel()
    onOverlayChange()
  }

  function pointerMove(input) {
    if (!active || !bundle) return false
    const v = view()
    const world = screenToWorld(v, Number(input?.x) || 0, Number(input?.y) || 0)
    const m = modifiersOf(input)
    ctrlHeld = m.ctrl
    cursorWorld = world

    if (rHeld) {
      const curA = Math.atan2(world.y - anchor.y, world.x - anchor.x)
      let nextA = rotateBaseAngle + (curA - rotateStartCursorAngle)
      if (m.ctrl) nextA = snapAngle15(nextA)
      angleRad = nextA
      lastRay = null
    } else {
      let nextAnchor = world
      if (m.ctrl) {
        nextAnchor = projectOnRays(bundle.origin, world)
        lastRay = { origin: bundle.origin, target: nextAnchor }
      } else {
        lastRay = null
      }
      anchor = nextAnchor
    }
    updateSnapAndHint()
    onOverlayChange()
    return true
  }

  function pointerDown(input) {
    if (!active || !bundle) return false
    const button = input?.button ?? 0
    if (button === 2) {
      cancel()
      return true
    }
    if (button !== 0) return false
    const m = modifiersOf(input)
    // 先按点击位置同步一次位置（防止直接快捷键后原地点击）
    if (!rHeld && Number.isFinite(Number(input?.x)) && Number.isFinite(Number(input?.y))) {
      const w = screenToWorld(view(), Number(input.x), Number(input.y))
      anchor = m.ctrl ? projectOnRays(bundle.origin, w) : w
      cursorWorld = w
      updateSnapAndHint()
    }

    const transform = currentTransform()
    const cmd = pasteBundleCommand(bundle, transform, { snapDock: snapResult?.dock ?? null })
    const next = ctx.dispatch(cmd)
    const res = cmd.result?.() ?? null
    if (!next || !res) return true

    if (m.shift) {
      // Shift+左键：连续盖章不退出预览
      updateSnapAndHint()
      onCommit({ ...res, keepPreview: true })
      onOverlayChange()
      return true
    }

    restoreTabIfHeld()
    active = false
    bundle = null
    rHeld = false
    ctrlHeld = false
    snapResult = null
    lastRay = null
    hint = ''
    onCommit({ ...res, keepPreview: false })
    onOverlayChange()
    return true
  }

  function keyDown(input) {
    if (!active) return false
    const key = String(input?.key ?? '')
    const m = modifiersOf(input)
    if (key === 'Escape') {
      cancel()
      return true
    }
    if (key === 'Tab') {
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = state().snap !== false
        ctx.setSnap?.(false)
      }
      updateSnapAndHint()
      onOverlayChange()
      return true
    }
    if ((key === 'r' || key === 'R') && !input?.repeat) {
      rHeld = true
      rotateBaseAngle = angleRad
      const cw = cursorWorld ?? { x: anchor.x + 1, y: anchor.y }
      rotateStartCursorAngle = Math.atan2(cw.y - anchor.y, cw.x - anchor.x)
      updateSnapAndHint()
      onOverlayChange()
      return true
    }
    if (key === 'Control') {
      ctrlHeld = true
      if (rHeld) angleRad = snapAngle15(angleRad)
      updateSnapAndHint()
      onOverlayChange()
      return false
    }
    if (m.ctrl && key.toLowerCase() === 'v') {
      // 已在预览态再按 Ctrl+V：原地复位旋转角
      angleRad = 0
      updateSnapAndHint()
      onOverlayChange()
      return true
    }
    return false
  }

  function keyUp(input) {
    if (!active) return false
    const key = String(input?.key ?? '')
    if (key === 'Tab') {
      restoreTabIfHeld()
      updateSnapAndHint()
      onOverlayChange()
      return true
    }
    if (key === 'r' || key === 'R') {
      rHeld = false
      updateSnapAndHint()
      onOverlayChange()
      return true
    }
    if (key === 'Control') {
      ctrlHeld = false
      lastRay = null
      updateSnapAndHint()
      onOverlayChange()
      return false
    }
    return false
  }

  function overlay() {
    if (!active || !bundle) return []
    const previewBundle = transformBundle(bundle, currentTransform())
    return buildPasteOverlay(state().project, view(), previewBundle, {
      rHeld,
      cursorWorld,
      lastRay,
      snapDock: snapResult?.dock ?? null,
    })
  }

  return {
    isActive: () => active,
    start,
    cancel,
    pointerDown,
    pointerMove,
    pointerUp: () => active,
    keyDown,
    keyUp,
    overlay,
    status: () => (active ? { hint, cursor: rHeld ? 'grab' : 'crosshair', gesture: 'paste' } : null),
  }
}
