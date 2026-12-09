/**
 * l4-tools · 底图工具（快捷键 B）
 *
 * - 唯一允许命中与编辑底图的工具，彻底防止普通绘图/选择时误拖底图；
 * - 支持：选中/拖动移动、按住 R 或拖旋转柄旋转（Ctrl 15° 吸附）、解锁后四角等比缩放、
 *   以及**主画布两点定距校准（1px → m 映射，只改底图尺寸，绝不动地图节点）**。
 */

import { toMeters, worldToBasemapPixel } from '../l0-geom/measure.js'
import { roundCoord } from '../l0-geom/vector.js'
import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { basemapCornersWorld } from '../l4-hit/geometry.js'
import { circles, deco, SELECT_COLOR, WHITE } from '../l2-scene/decorate-guides.js'
import { lockAngle } from './draft-kernel.js'

const HANDLE_HIT_PX = 10
const ROT_HANDLE_OFFSET_PX = 26
const CALIB_COLOR = '#F59E0B'

function pointInConvexQuad(px, py, corners) {
  if (!Array.isArray(corners) || corners.length !== 4) return false
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = corners[i]
    const b = corners[(i + 1) % 4]
    const cross = (b.x - a.x) * (py - a.y) - (b.y - a.y) * (px - a.x)
    if (Math.abs(cross) < 1e-9) continue
    const s = cross > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (sign !== s) return false
  }
  return true
}

function basemapCenter(bm) {
  return {
    x: (Number(bm.x) || 0) + (Number(bm.worldWidth) || 0) / 2,
    y: (Number(bm.y) || 0) + (Number(bm.worldHeight) || 0) / 2,
  }
}

function rotationHandleWorld(bm, view) {
  const c = basemapCenter(bm)
  const rad = ((Number(bm.rotation) || 0) * Math.PI) / 180
  const halfH = (Number(bm.worldHeight) || 0) / 2
  const dist = halfH + ROT_HANDLE_OFFSET_PX / Math.max(1e-6, view.scale)
  // 上方外法线：(sin(rad), -cos(rad))
  return {
    x: c.x + Math.sin(rad) * dist,
    y: c.y - Math.cos(rad) * dist,
  }
}

function stride7Of(pts) {
  const out = []
  for (const p of pts) out.push(p.x, p.y, 0, p.x, p.y, p.x, p.y)
  return out
}

function textDeco(key, x, y, text, fontSize = 12, fill = '#FEF3C7') {
  return {
    ...deco(key, 'text', { type: 'point', points: [x, y], closed: false }, {
      fill,
      stroke: '#111827',
      width: 3,
      fontSize,
      fontFamily: 'system-ui, sans-serif',
      opacity: 1,
    }),
    text,
    align: 'center',
  }
}

export function createBasemapTool({ ctx, commands, getView, onOverlayChange, onNotice } = {}) {
  const notify = typeof onOverlayChange === 'function' ? onOverlayChange : () => {}
  const notice = typeof onNotice === 'function' ? onNotice : () => {}

  let selectedId = null
  let drag = null // { type: 'move'|'rotate'|'scale'|'calib-pt', ... }
  let rHeld = false
  let calib = null // null | { active: true, pts: [{x,y}], cursorWorld: {x,y}|null }

  function basemaps() {
    return ctx?.getState?.()?.project?.basemaps ?? []
  }

  function selectedBasemap() {
    if (!selectedId) return null
    return basemaps().find((b) => b && b.id === selectedId) ?? null
  }

  function ensureSelectionValid() {
    if (selectedId && !basemaps().some((b) => b && b.id === selectedId)) {
      selectedId = null
      calib = null
    }
  }

  function selectBasemap(id) {
    const next = id && basemaps().some((b) => b && b.id === id) ? id : null
    if (selectedId !== next) {
      selectedId = next
      calib = null
      drag = null
      notify()
    }
  }

  function hitBasemapAt(screen) {
    const view = getView()
    const w = screenToWorld(view, screen.x, screen.y)
    // 顶层参考优先于底层参考；同层按后添加优先
    const list = basemaps()
      .map((bm, idx) => ({ bm, idx }))
      .filter(({ bm }) => bm && bm.visible !== false && bm.src && bm.worldWidth > 0 && bm.worldHeight > 0)
      .sort((a, b) => {
        const pa = a.bm.placement === 'top' ? 1 : 0
        const pb = b.bm.placement === 'top' ? 1 : 0
        if (pa !== pb) return pb - pa
        return b.idx - a.idx
      })
    for (const { bm } of list) {
      if (pointInConvexQuad(w.x, w.y, basemapCornersWorld(bm))) return bm
    }
    return null
  }

  function startCalibration() {
    const bm = selectedBasemap()
    if (!bm) {
      notice('请先选中一张底图')
      return false
    }
    calib = { active: true, pts: [], cursorWorld: null }
    drag = null
    notify()
    return true
  }

  function cancelCalibration() {
    if (!calib) return
    calib = null
    drag = null
    notify()
  }

  function getCalibrationState() {
    const bm = selectedBasemap()
    if (!calib || !bm) return { active: false, points: 0, pixelDist: 0 }
    let pixelDist = 0
    if (calib.pts.length === 2) {
      const pA = worldToBasemapPixel(bm, calib.pts[0].x, calib.pts[0].y)
      const pB = worldToBasemapPixel(bm, calib.pts[1].x, calib.pts[1].y)
      if (pA && pB) pixelDist = Math.hypot(pB.x - pA.x, pB.y - pA.y)
    }
    return {
      active: true,
      points: calib.pts.length,
      pixelDist,
    }
  }

  function applyCalibration(value, unit = 'm') {
    const bm = selectedBasemap()
    if (!calib || !bm || calib.pts.length !== 2) {
      notice('请先在底图比例尺两端点选 2 个校准点')
      return false
    }
    const realMeters = toMeters(value, unit)
    if (!(realMeters > 0)) {
      notice('请输入大于 0 的实际距离')
      return false
    }
    const [ptA, ptB] = calib.pts
    const pA = worldToBasemapPixel(bm, ptA.x, ptA.y)
    const pB = worldToBasemapPixel(bm, ptB.x, ptB.y)
    const pixelDist = pA && pB ? Math.hypot(pB.x - pA.x, pB.y - pA.y) : 0
    if (!(pixelDist > 1e-6)) {
      notice('两个校准点不能重合')
      return false
    }
    ctx.dispatch(commands.calibrateBasemap(bm.id, ptA, ptB, realMeters))
    const mpp = realMeters / pixelDist
    calib = null
    drag = null
    notice(`已校准：1 px = ${mpp < 1 ? mpp.toFixed(3) : mpp.toFixed(2)} m`)
    notify()
    return true
  }

  function activate() {
    ensureSelectionValid()
    if (!selectedId) {
      const list = basemaps()
      if (list.length === 1 && list[0]?.visible !== false) selectedId = list[0].id
    }
    rHeld = false
    drag = null
    notify()
  }

  function deactivate() {
    if (drag?.tx) ctx.commitTransaction()
    drag = null
    rHeld = false
    calib = null
    notify()
  }

  function pointerDown(input) {
    ensureSelectionValid()
    const button = input?.button ?? 0
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const view = getView()

    // 校准子模式
    if (calib?.active) {
      if (button === 2) {
        calib.pts = []
        notify()
        return true
      }
      if (button !== 0) return false
      // 命中已有校准点 → 拖动微调
      for (let i = 0; i < calib.pts.length; i++) {
        const s = worldToScreen(view, calib.pts[i].x, calib.pts[i].y)
        if (Math.hypot(s.x - screen.x, s.y - screen.y) <= HANDLE_HIT_PX) {
          drag = { type: 'calib-pt', index: i }
          notify()
          return true
        }
      }
      const w = screenToWorld(view, screen.x, screen.y)
      if (calib.pts.length >= 2) calib.pts = [w]
      else calib.pts = [...calib.pts, w]
      calib.cursorWorld = w
      notify()
      return true
    }

    if (button !== 0) return false

    const sel = selectedBasemap()
    if (sel && sel.visible !== false && sel.locked !== true) {
      // 1. 旋转柄命中或按住 R 旋转
      const rotW = rotationHandleWorld(sel, view)
      const rotS = worldToScreen(view, rotW.x, rotW.y)
      if (rHeld || Math.hypot(rotS.x - screen.x, rotS.y - screen.y) <= HANDLE_HIT_PX) {
        const center = basemapCenter(sel)
        const w = screenToWorld(view, screen.x, screen.y)
        const startAngle = Math.atan2(w.y - center.y, w.x - center.x)
        ctx.beginTransaction('旋转底图')
        drag = {
          type: 'rotate',
          tx: true,
          id: sel.id,
          center,
          startAngle,
          origRotation: Number(sel.rotation) || 0,
        }
        notify()
        return true
      }

      // 2. 解锁缩放时，四角手柄等比缩放（锚定对角）
      if (sel.scaleLocked === false) {
        const corners = basemapCornersWorld(sel)
        for (let i = 0; i < 4; i++) {
          const s = worldToScreen(view, corners[i].x, corners[i].y)
          if (Math.hypot(s.x - screen.x, s.y - screen.y) <= HANDLE_HIT_PX) {
            const opp = corners[(i + 2) % 4]
            const origDiag = Math.hypot(corners[i].x - opp.x, corners[i].y - opp.y)
            if (origDiag > 1e-9) {
              ctx.beginTransaction('缩放底图')
              drag = {
                type: 'scale',
                tx: true,
                id: sel.id,
                anchor: opp,
                cornerIdx: i,
                origDiag,
                origW: sel.worldWidth,
                origH: sel.worldHeight,
                origRot: Number(sel.rotation) || 0,
              }
              notify()
              return true
            }
          }
        }
      }
    }

    // 3. 命中底图主体 → 选中并拖动移动
    const hit = hitBasemapAt(screen)
    if (!hit) {
      selectedId = null
      notify()
      return true
    }
    selectedId = hit.id
    if (hit.locked !== true) {
      const w = screenToWorld(view, screen.x, screen.y)
      ctx.beginTransaction('移动底图')
      drag = {
        type: 'move',
        tx: true,
        id: hit.id,
        origX: hit.x,
        origY: hit.y,
        downWorld: w,
      }
    }
    notify()
    return true
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = input?.modifiers ?? {}
    const view = getView()
    const w = screenToWorld(view, screen.x, screen.y)

    if (calib?.active) {
      calib.cursorWorld = w
      if (drag?.type === 'calib-pt') {
        calib.pts = calib.pts.map((p, i) => (i === drag.index ? w : p))
      }
      return true
    }

    if (!drag) return false

    if (drag.type === 'move') {
      let delta = { x: w.x - drag.downWorld.x, y: w.y - drag.downWorld.y }
      if (modifiers.ctrl) delta = lockAngle(delta)
      ctx.dispatch(
        commands.updateBasemap(drag.id, {
          x: roundCoord(drag.origX + delta.x),
          y: roundCoord(drag.origY + delta.y),
        }),
      )
      return true
    }

    if (drag.type === 'rotate') {
      const a = Math.atan2(w.y - drag.center.y, w.x - drag.center.x)
      let deg = drag.origRotation + ((a - drag.startAngle) * 180) / Math.PI
      if (modifiers.ctrl) deg = Math.round(deg / 15) * 15
      ctx.dispatch(commands.updateBasemap(drag.id, { rotation: deg }))
      return true
    }

    if (drag.type === 'scale') {
      const dist = Math.hypot(w.x - drag.anchor.x, w.y - drag.anchor.y)
      const factor = Math.max(0.02, dist / drag.origDiag)
      const newW = roundCoord(drag.origW * factor)
      const newH = roundCoord(drag.origH * factor)
      // 保持对角锚点不动：求新中心 = 锚点 + 旋转后局部向量
      const signs = [
        [1, 1],
        [-1, 1],
        [-1, -1],
        [1, -1],
      ]
      const [sx, sy] = signs[drag.cornerIdx]
      // 锚点是对角，中心相对锚点局部偏移为 (-sx * newW/2, -sy * newH/2)
      const lx = (-sx * newW) / 2
      const ly = (-sy * newH) / 2
      const rad = (drag.origRot * Math.PI) / 180
      const cos = Math.cos(rad)
      const sin = Math.sin(rad)
      const newCx = drag.anchor.x + (lx * cos - ly * sin)
      const newCy = drag.anchor.y + (lx * sin + ly * cos)
      ctx.dispatch(
        commands.updateBasemap(drag.id, {
          x: roundCoord(newCx - newW / 2),
          y: roundCoord(newCy - newH / 2),
          worldWidth: newW,
          worldHeight: newH,
        }),
      )
      return true
    }

    return false
  }

  function pointerUp() {
    if (!drag) return false
    if (drag.tx) ctx.commitTransaction()
    drag = null
    notify()
    return true
  }

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'r' || key === 'R') {
      rHeld = true
      return true
    }
    if (key === 'Escape') {
      if (drag?.tx) {
        ctx.rollbackTransaction()
        drag = null
        notify()
        return true
      }
      if (calib?.active) {
        cancelCalibration()
        return true
      }
      if (selectedId) {
        selectedId = null
        notify()
        return true
      }
      return false
    }
    if ((key === 'Delete' || key === 'Backspace') && !calib?.active && selectedId) {
      const bm = selectedBasemap()
      if (bm && bm.locked !== true) {
        ctx.dispatch(commands.deleteBasemap(bm.id))
        selectedId = null
        notify()
        return true
      }
    }
    return false
  }

  function keyUp(input) {
    if (input?.key === 'r' || input?.key === 'R') {
      rHeld = false
      return true
    }
    return false
  }

  function cancel() {
    if (drag?.tx) ctx.rollbackTransaction()
    drag = null
    rHeld = false
  }

  function overlay() {
    ensureSelectionValid()
    const view = getView()
    const bm = selectedBasemap()
    if (!bm || bm.visible === false || !view || !(view.scale > 0)) return []
    const out = []
    const corners = basemapCornersWorld(bm)

    // 选中虚线外框
    out.push(
      deco('bm:frame', 'area', { type: 'polygon', points: stride7Of(corners), closed: true }, {
        fill: 'none',
        stroke: calib?.active ? CALIB_COLOR : SELECT_COLOR,
        width: 1.8,
        dash: [6, 4],
        opacity: 1,
      }),
    )

    if (!calib?.active && bm.locked !== true) {
      // 顶部旋转柄连线与圆柄
      const topMid = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 }
      const rotW = rotationHandleWorld(bm, view)
      out.push(
        deco('bm:rot-stem', 'casing', { type: 'bezier', points: stride7Of([topMid, rotW]), closed: false }, {
          stroke: SELECT_COLOR,
          width: 1.5,
          opacity: 0.9,
        }),
        deco('bm:rot-knob', 'area', { type: 'polygon', points: circles(rotW.x, rotW.y, 5 / view.scale, 14), closed: true }, {
          fill: WHITE,
          stroke: SELECT_COLOR,
          width: 2,
          opacity: 1,
        }),
      )

      // 解锁缩放时显示四角缩放柄
      if (bm.scaleLocked === false) {
        const hr = 5 / view.scale
        corners.forEach((c, idx) => {
          out.push(
            deco(`bm:corner:${idx}`, 'area', { type: 'polygon', points: circles(c.x, c.y, hr, 12), closed: true }, {
              fill: WHITE,
              stroke: '#EF4444',
              width: 2,
              opacity: 1,
            }),
          )
        })
      }
    }

    // 校准点 A / B 与连线 + 像素距离读数
    if (calib?.active) {
      const livePts = calib.pts.length === 1 && calib.cursorWorld ? [calib.pts[0], calib.cursorWorld] : calib.pts
      if (livePts.length === 2) {
        const [a, b] = livePts
        out.push(
          deco('bm:calib:line', 'casing', { type: 'bezier', points: stride7Of([a, b]), closed: false }, {
            stroke: CALIB_COLOR,
            width: 2,
            dash: [5, 4],
            opacity: 1,
          }),
        )
        const pA = worldToBasemapPixel(bm, a.x, a.y)
        const pB = worldToBasemapPixel(bm, b.x, b.y)
        if (pA && pB) {
          const pxDist = Math.hypot(pB.x - pA.x, pB.y - pA.y)
          out.push(
            textDeco('bm:calib:px', (a.x + b.x) / 2, (a.y + b.y) / 2 - 14 / view.scale, `${pxDist.toFixed(1)} px`, 12, '#FEF3C7'),
          )
        }
      }
      const r = 5.5 / view.scale
      const arm = 10 / view.scale
      calib.pts.forEach((p, i) => {
        out.push(
          deco(`bm:calib:h:${i}`, 'casing', { type: 'bezier', points: stride7Of([{ x: p.x - arm, y: p.y }, { x: p.x + arm, y: p.y }]), closed: false }, {
            stroke: CALIB_COLOR,
            width: 1.6,
            opacity: 1,
          }),
          deco(`bm:calib:v:${i}`, 'casing', { type: 'bezier', points: stride7Of([{ x: p.x, y: p.y - arm }, { x: p.x, y: p.y + arm }]), closed: false }, {
            stroke: CALIB_COLOR,
            width: 1.6,
            opacity: 1,
          }),
          deco(`bm:calib:pt:${i}`, 'area', { type: 'polygon', points: circles(p.x, p.y, r, 14), closed: true }, {
            fill: CALIB_COLOR,
            stroke: WHITE,
            width: 1.8,
            opacity: 1,
          }),
          textDeco(`bm:calib:tag:${i}`, p.x, p.y - 14 / view.scale, i === 0 ? 'A' : 'B', 11, '#FFFFFF'),
        )
      })
    }

    return out
  }

  function status() {
    ensureSelectionValid()
    const bm = selectedBasemap()
    const cs = getCalibrationState()
    let hint = '底图'
    if (cs.active) {
      hint = cs.points < 2 ? `校准比例 ${cs.points} / 2` : `校准距离 ${cs.pixelDist.toFixed(1)} px`
    } else if (bm) {
      hint = bm.originalName || bm.id
    }
    return {
      hint,
      cursorCss: cs.active ? 'crosshair' : drag ? 'grabbing' : rHeld ? 'alias' : 'default',
      gesture: drag ? drag.type : null,
      basemap: { selectedId, calibrating: cs.active, calibPoints: cs.points, calibPixelDist: cs.pixelDist },
    }
  }

  return {
    id: 'basemap',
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
    getSelectedId: () => selectedId,
    selectBasemap,
    startCalibration,
    cancelCalibration,
    applyCalibration,
    getCalibrationState,
  }
}
