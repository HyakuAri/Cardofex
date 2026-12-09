/**
 * l4-tools · 测量工具（快捷键 D：单模式折线测距，闭合首点即出面积与周长）
 *
 * - 零数据修改：全部图形作为纯装饰覆盖层绘制，不进撤销栈；
 * - 统一画法：单击连续打点测距；≥ 3 点时点回起点自动闭合并显示面积与周长；
 * - 交互：拖动任意已有端点微调，右键开环或退一步，Enter/双击定格，Esc 清空；
 * - 吸附：默认跟随全局吸附（吸附道路节点 / 车站 / POI），按住 `Tab` 临时关闭，按住 `Ctrl` 15° 角度约束。
 */

import {
  formatAreaImperial,
  formatAreaMetric,
  formatLengthImperial,
  formatLengthMetric,
  measurePolygonPoints,
  measurePolylinePoints,
} from '../l0-geom/measure.js'
import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { circles, deco, rayFanDecorations, snapDecoration, WHITE } from '../l2-scene/decorate-guides.js'
import { findSnapTarget } from './snap.js'

const MEASURE_COLOR = '#0EA5E9'
const MEASURE_FILL = 'rgba(14,165,233,0.14)'
const CLOSE_RING_COLOR = '#38BDF8'
const LABEL_STROKE = '#111827'
const HANDLE_HIT_PX = 9
const CLOSE_HIT_PX = 12
const POINT_SNAP_PX = 12
const DBLCLICK_MS = 320

function stride7Of(pts) {
  const out = []
  for (const p of pts) out.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  return out
}

function snapAngle15(anchor, target) {
  if (!anchor) return target
  const dx = target.x - anchor.x
  const dy = target.y - anchor.y
  const dist = Math.hypot(dx, dy)
  if (dist < 1e-9) return target
  const step = Math.PI / 12
  const a = Math.round(Math.atan2(dy, dx) / step) * step
  return { x: anchor.x + Math.cos(a) * dist, y: anchor.y + Math.sin(a) * dist }
}

function findExtraPointSnap(project, view, screen) {
  let best = null
  let bestDist = POINT_SNAP_PX
  const testPt = (x, y, label) => {
    const s = worldToScreen(view, x, y)
    const d = Math.hypot(s.x - screen.x, s.y - screen.y)
    if (d <= bestDist) {
      bestDist = d
      best = { type: 'node', x, y, dist: d, label }
    }
  }
  for (const poi of project?.pois ?? []) {
    if (!poi || poi.visible === false) continue
    testPt(poi.x, poi.y, poi.label || poi.id)
  }
  for (const st of project?.stations ?? []) {
    if (!st || st.visible === false) continue
    for (const u of st.units ?? []) {
      if (Number.isFinite(u?.x) && Number.isFinite(u?.y)) testPt(u.x, u.y, st.name || st.id)
    }
  }
  return best
}

function textDeco(key, x, y, text, fontSize = 12, fill = '#F8FAFC') {
  return {
    ...deco(key, 'text', { type: 'point', points: [x, y], closed: false }, {
      fill,
      stroke: LABEL_STROKE,
      width: 3,
      fontSize,
      fontFamily: 'system-ui, sans-serif',
      opacity: 1,
    }),
    text,
    align: 'center',
  }
}

export function createMeasureTool({ ctx, getView, onOverlayChange } = {}) {
  const notify = typeof onOverlayChange === 'function' ? onOverlayChange : () => {}

  let unit = 'metric' // 'metric' | 'imperial'
  let points = [] // [{ x, y }]
  let closed = false
  let cursorWorld = null
  let snapTarget = null
  let hoverClose = false
  let locked = false
  let dragIndex = -1
  let ctrlHeld = false
  let tabHeld = false
  let snapBeforeTab = true
  let lastClickAt = 0
  let lastClickScreen = null

  function crsScale() {
    const s = ctx?.getState?.()?.project?.crs?.scale
    return Number.isFinite(s) && s > 0 ? s : 1
  }

  function nearStart(screen) {
    if (locked || closed || points.length < 3) return false
    const s0 = worldToScreen(getView(), points[0].x, points[0].y)
    return Math.hypot(s0.x - screen.x, s0.y - screen.y) <= CLOSE_HIT_PX
  }

  function resolvePoint(screen, modifiers = {}, anchor = null) {
    const view = getView()
    const state = ctx?.getState?.()
    const snapOn = state?.snap !== false && !tabHeld && !modifiers.ctrl
    let world = screenToWorld(view, screen.x, screen.y)
    let snap = null
    if (snapOn && state?.project) {
      const roadSnap = findSnapTarget(state.project, view, screen)
      const ptSnap = findExtraPointSnap(state.project, view, screen)
      if (ptSnap && (!roadSnap || ptSnap.dist < (roadSnap.dist ?? Infinity))) {
        snap = ptSnap
      } else if (roadSnap) {
        snap = roadSnap
      }
      if (snap) world = { x: snap.x, y: snap.y }
    }
    if (modifiers.ctrl && anchor) {
      world = snapAngle15(anchor, world)
    }
    return { world, snap }
  }

  function hitVertex(screen) {
    const view = getView()
    let best = -1
    let bestD = HANDLE_HIT_PX
    for (let i = 0; i < points.length; i++) {
      const s = worldToScreen(view, points[i].x, points[i].y)
      const d = Math.hypot(s.x - screen.x, s.y - screen.y)
      if (d <= bestD) {
        bestD = d
        best = i
      }
    }
    return best
  }

  function clear() {
    points = []
    closed = false
    locked = false
    hoverClose = false
    dragIndex = -1
    snapTarget = null
    notify()
  }

  function setUnit(next) {
    if (next !== 'metric' && next !== 'imperial') return
    if (unit === next) return
    unit = next
    notify()
  }

  function getResult() {
    const crs = crsScale()
    const isClosed = closed && points.length >= 3
    if (isClosed) {
      const m = measurePolygonPoints(points, crs)
      return {
        closed: true,
        unit,
        locked,
        pointCount: points.length,
        totalKm: m.perimeterKm,
        areaSqKm: m.areaSqKm,
        perimeterKm: m.perimeterKm,
        segments: m.segments,
      }
    }
    // 悬停在起点准备闭合时，提前预览闭合面积与周长
    if (hoverClose && points.length >= 3 && !locked) {
      const m = measurePolygonPoints(points, crs)
      return {
        closed: true,
        unit,
        locked: false,
        pointCount: points.length,
        totalKm: m.perimeterKm,
        areaSqKm: m.areaSqKm,
        perimeterKm: m.perimeterKm,
        segments: m.segments,
      }
    }
    const livePts = !locked && cursorWorld && points.length > 0 && dragIndex < 0 ? [...points, cursorWorld] : points
    const m = measurePolylinePoints(livePts, crs)
    return {
      closed: false,
      unit,
      locked,
      pointCount: points.length,
      totalKm: m.totalKm,
      areaSqKm: 0,
      perimeterKm: m.totalKm,
      segments: m.segments,
    }
  }

  function fmtLen(km) {
    return unit === 'imperial' ? formatLengthImperial(km) : formatLengthMetric(km)
  }

  function fmtArea(sqKm) {
    return unit === 'imperial' ? formatAreaImperial(sqKm) : formatAreaMetric(sqKm)
  }

  function activate() {
    tabHeld = false
    dragIndex = -1
    notify()
  }

  function deactivate() {
    if (tabHeld) {
      tabHeld = false
      ctx?.setSnap?.(snapBeforeTab)
    }
    ctrlHeld = false
    dragIndex = -1
    cursorWorld = null
    snapTarget = null
    hoverClose = false
    notify()
  }

  function pointerDown(input) {
    const button = input?.button ?? 0
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = input?.modifiers ?? {}

    if (button === 2) {
      if (closed) {
        closed = false
        locked = false
        notify()
        return true
      }
      if (points.length > 0) {
        points = points.slice(0, -1)
        locked = false
        hoverClose = false
        notify()
        return true
      }
      return false
    }
    if (button !== 0) return false

    // ≥ 3 点时点回起点 → 闭合为区域并定格
    if (nearStart(screen)) {
      closed = true
      locked = true
      hoverClose = false
      lastClickAt = 0
      notify()
      return true
    }

    const now = Date.now()
    const isDbl =
      !locked &&
      points.length >= 2 &&
      now - lastClickAt <= DBLCLICK_MS &&
      lastClickScreen &&
      Math.hypot(screen.x - lastClickScreen.x, screen.y - lastClickScreen.y) <= 8
    if (isDbl) {
      locked = true
      lastClickAt = 0
      notify()
      return true
    }

    // 拖动已有顶点微调（开环与闭环均可）
    const hitIdx = hitVertex(screen)
    if (hitIdx >= 0) {
      dragIndex = hitIdx
      notify()
      return true
    }

    // 已定格时再点空白 → 开启新一轮测量
    if (locked) {
      points = []
      closed = false
      locked = false
      hoverClose = false
    }

    const anchor = points.length > 0 ? points[points.length - 1] : null
    const { world, snap } = resolvePoint(screen, modifiers, anchor)
    snapTarget = snap
    cursorWorld = world
    points = [...points, world]
    lastClickAt = now
    lastClickScreen = screen
    notify()
    return true
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = input?.modifiers ?? {}
    ctrlHeld = !!modifiers.ctrl
    if (dragIndex >= 0 && dragIndex < points.length) {
      const anchor = dragIndex > 0 ? points[dragIndex - 1] : null
      const { world, snap } = resolvePoint(screen, modifiers, anchor)
      snapTarget = snap
      cursorWorld = world
      points = points.map((p, i) => (i === dragIndex ? world : p))
      notify()
      return true
    }
    hoverClose = nearStart(screen)
    if (hoverClose) {
      snapTarget = null
      cursorWorld = { ...points[0] }
      return true
    }
    const anchor = !locked && points.length > 0 ? points[points.length - 1] : null
    const { world, snap } = resolvePoint(screen, modifiers, anchor)
    snapTarget = snap
    cursorWorld = world
    return true
  }

  function pointerUp() {
    if (dragIndex >= 0) {
      dragIndex = -1
      notify()
      return true
    }
    return false
  }

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      ctrlHeld = true
      notify()
      return false
    }
    if (key === 'Tab') {
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = ctx?.getState?.()?.snap !== false
        ctx?.setSnap?.(false)
      }
      notify()
      return true
    }
    if (key === 'Enter') {
      if (points.length >= 2) {
        locked = true
        hoverClose = false
        notify()
        return true
      }
      return false
    }
    if (key === 'Escape') {
      if (points.length > 0) {
        clear()
        return true
      }
      return false
    }
    if (key === 'Backspace' || key === 'Delete') {
      if (closed) {
        closed = false
        locked = false
        notify()
        return true
      }
      if (points.length > 0) {
        points = points.slice(0, -1)
        locked = false
        hoverClose = false
        notify()
        return true
      }
      return false
    }
    return false
  }

  function keyUp(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      ctrlHeld = false
      notify()
      return false
    }
    if (key === 'Tab') {
      if (tabHeld) {
        tabHeld = false
        ctx?.setSnap?.(snapBeforeTab)
      }
      notify()
      return true
    }
    return false
  }

  function cancel() {
    dragIndex = -1
    ctrlHeld = false
    if (tabHeld) {
      tabHeld = false
      ctx?.setSnap?.(snapBeforeTab)
    }
  }

  function overlay() {
    const view = getView()
    if (!view || !(view.scale > 0)) return []
    const out = []
    const crs = crsScale()
    const isClosed = (closed || hoverClose) && points.length >= 3
    const livePts = isClosed
      ? points
      : !locked && cursorWorld && points.length > 0 && dragIndex < 0
        ? [...points, cursorWorld]
        : points

    if (snapTarget && !hoverClose) {
      out.push(...snapDecoration(snapTarget, view))
    }

    // 按住 Ctrl 显示 24 条 15° 射线（原点 = 锚点）
    if (ctrlHeld && cursorWorld && points.length > 0 && (!locked || dragIndex >= 0)) {
      const anchor = dragIndex >= 0 ? (dragIndex > 0 ? points[dragIndex - 1] : points[1] ?? null) : points[points.length - 1]
      if (anchor) {
        out.push(
          ...rayFanDecorations(
            {
              origin: anchor,
              length: (Math.hypot(view.width || 1000, view.height || 700) / view.scale) * 1.1,
              highlightAngle: Math.atan2(cursorWorld.y - anchor.y, cursorWorld.x - anchor.x),
            },
            view,
          ),
        )
      }
    }

    if (livePts.length >= 2) {
      if (isClosed) {
        out.push(
          deco('measure:fill', 'area', { type: 'polygon', points: stride7Of(livePts), closed: true }, {
            fill: MEASURE_FILL,
            stroke: MEASURE_COLOR,
            width: 2,
            dash: closed ? null : [6, 4],
            opacity: 1,
          }),
        )
      } else {
        out.push(
          deco('measure:line', 'casing', { type: 'bezier', points: stride7Of(livePts), closed: false }, {
            stroke: MEASURE_COLOR,
            width: 2.2,
            dash: locked ? null : [6, 4],
            opacity: 1,
          }),
        )
      }

      // 每段中点标注段长
      const edgeCount = isClosed ? livePts.length : livePts.length - 1
      for (let i = 0; i < edgeCount; i++) {
        const a = livePts[i]
        const b = livePts[(i + 1) % livePts.length]
        const segPx = Math.hypot(b.x - a.x, b.y - a.y) * view.scale
        if (segPx < 36) continue
        const lenKm = Math.hypot(b.x - a.x, b.y - a.y) * crs
        const mx = (a.x + b.x) / 2
        const my = (a.y + b.y) / 2 - 10 / view.scale
        out.push(textDeco(`measure:seg:${i}`, mx, my, fmtLen(lenKm), 11, '#E0F2FE'))
      }

      // 总读数标签（闭合在重心标面积+周长，开环在末点标总长）
      if (isClosed) {
        const m = measurePolygonPoints(livePts, crs)
        let cx = 0
        let cy = 0
        for (const p of livePts) {
          cx += p.x
          cy += p.y
        }
        cx /= livePts.length
        cy /= livePts.length
        out.push(textDeco('measure:total:area', cx, cy, `${fmtArea(m.areaSqKm)}  周长 ${fmtLen(m.perimeterKm)}`, 13, '#FFFFFF'))
      } else {
        const m = measurePolylinePoints(livePts, crs)
        const last = livePts[livePts.length - 1]
        out.push(textDeco('measure:total:len', last.x, last.y - 16 / view.scale, fmtLen(m.totalKm), 13, '#FFFFFF'))
      }
    }

    // 悬停起点可闭合提示光圈
    if (hoverClose && points.length >= 3) {
      out.push(
        deco('measure:close-ring', 'area', { type: 'polygon', points: circles(points[0].x, points[0].y, 9 / view.scale, 18), closed: true }, {
          fill: 'rgba(56,189,248,0.22)',
          stroke: CLOSE_RING_COLOR,
          width: 2,
          opacity: 1,
        }),
      )
    }

    // 顶点圆点
    const r = 4.5 / view.scale
    for (let i = 0; i < points.length; i++) {
      const p = points[i]
      out.push(
        deco(`measure:pt:${i}`, 'area', { type: 'polygon', points: circles(p.x, p.y, r, 14), closed: true }, {
          fill: i === 0 ? MEASURE_COLOR : WHITE,
          stroke: MEASURE_COLOR,
          width: 2,
          opacity: 1,
        }),
      )
    }

    return out
  }

  function status() {
    const res = getResult()
    let hint = '测量'
    if (res.closed && res.areaSqKm > 0) {
      hint = `面积 ${fmtArea(res.areaSqKm)}  周长 ${fmtLen(res.perimeterKm)}`
    } else if (res.totalKm > 0) {
      hint = `距离 ${fmtLen(res.totalKm)}`
    }
    return {
      hint,
      cursorCss: dragIndex >= 0 ? 'grabbing' : 'crosshair',
      gesture: dragIndex >= 0 ? 'move' : null,
      measure: { closed: res.closed, unit, locked, pointCount: points.length },
    }
  }

  return {
    id: 'measure',
    activate,
    deactivate,
    pointerDown,
    pointerMove,
    pointerUp,
    keyDown,
    keyUp,
    cancel,
    overlay,
    status,
    clear,
    setUnit,
    getUnit: () => unit,
    getResult,
  }
}
