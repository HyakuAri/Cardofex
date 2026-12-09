/**
 * l6-ui · 顶 / 左 PS 标尺（独立高分屏 Canvas 2D）
 *
 * 与 `l3-backend/grid-overlay.js` 共用 `gridStepForScale` / `formatScaleTick`，
 * 主刻度与画布参考网格逐像素对齐；鼠标移动时实时绘制蓝色游标指示线。
 */

import { formatScaleTick, gridStepForScale } from '../l3-backend/grid-overlay.js'

function cssVar(name, fallback) {
  if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return fallback
  const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return val || fallback
}

function makeCanvas(mount) {
  const c = document.createElement('canvas')
  c.className = 'neo-ruler-canvas'
  mount.appendChild(c)
  return c
}

/**
 * @param {{mountX: HTMLElement, mountY: HTMLElement, corner?: HTMLElement}} options
 */
export function createRulers({ mountX, mountY, corner }) {
  if (!mountX || !mountY) throw new Error('[rulers] 需要 mountX 与 mountY')

  const canvasX = makeCanvas(mountX)
  const canvasY = makeCanvas(mountY)
  const ctxX = canvasX.getContext('2d')
  const ctxY = canvasY.getContext('2d')

  let lastView = null
  let cursorScreen = null
  let visible = true

  function palette() {
    return {
      bg: cssVar('--c-ruler-bg', '#222222'),
      tick: cssVar('--c-ruler-tick', '#6e6e6e'),
      major: cssVar('--c-ruler-major', '#9c9c9c'),
      text: cssVar('--c-ruler-text', '#9a9a9a'),
      cursor: cssVar('--c-ruler-cursor', '#3b93ff'),
    }
  }

  function syncSize(canvas, mount, dpr) {
    const w = Math.max(1, Math.round(mount.clientWidth))
    const h = Math.max(1, Math.round(mount.clientHeight))
    const pw = Math.round(w * dpr)
    const ph = Math.round(h * dpr)
    if (canvas.width !== pw) canvas.width = pw
    if (canvas.height !== ph) canvas.height = ph
    return { w, h }
  }

  function drawTop(view, colors, dpr) {
    if (!ctxX) return
    const { w, h } = syncSize(canvasX, mountX, dpr)
    ctxX.save()
    ctxX.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctxX.fillStyle = colors.bg
    ctxX.fillRect(0, 0, w, h)

    const spec = gridStepForScale(view.scale)
    if (corner) corner.textContent = spec.majorKm < 1 ? 'm' : 'km'

    const minX = (0 - view.offsetX) / view.scale + view.baseX
    const maxX = (w - view.offsetX) / view.scale + view.baseX

    // 次刻度
    if (spec.minorPx >= 8) {
      const start = Math.floor(minX / spec.minorKm) * spec.minorKm
      const count = Math.min(600, Math.ceil((maxX - start) / spec.minorKm))
      ctxX.strokeStyle = colors.tick
      ctxX.lineWidth = 1
      ctxX.beginPath()
      for (let i = 0; i <= count; i++) {
        const sx = Math.round((start + i * spec.minorKm - view.baseX) * view.scale + view.offsetX) + 0.5
        if (sx < 0 || sx > w) continue
        ctxX.moveTo(sx, h - 5)
        ctxX.lineTo(sx, h)
      }
      ctxX.stroke()
    }

    // 主刻度与文字
    const startM = Math.floor(minX / spec.majorKm) * spec.majorKm
    const countM = Math.min(200, Math.ceil((maxX - startM) / spec.majorKm))
    ctxX.strokeStyle = colors.major
    ctxX.fillStyle = colors.text
    ctxX.font = '10px ui-monospace, Consolas, monospace'
    ctxX.textBaseline = 'top'
    ctxX.textAlign = 'left'
    ctxX.beginPath()
    for (let i = 0; i <= countM; i++) {
      const wx = startM + i * spec.majorKm
      const sx = Math.round((wx - view.baseX) * view.scale + view.offsetX) + 0.5
      if (sx < -20 || sx > w + 20) continue
      ctxX.moveTo(sx, 2)
      ctxX.lineTo(sx, h)
      ctxX.fillText(formatScaleTick(wx, spec.majorKm), sx + 3, 2)
    }
    ctxX.stroke()

    // 鼠标蓝色游标指示线
    if (cursorScreen && cursorScreen.x >= 0 && cursorScreen.x <= w) {
      const cx = Math.round(cursorScreen.x) + 0.5
      ctxX.strokeStyle = colors.cursor
      ctxX.lineWidth = 1
      ctxX.beginPath()
      ctxX.moveTo(cx, 0)
      ctxX.lineTo(cx, h)
      ctxX.stroke()
    }
    ctxX.restore()
  }

  function drawLeft(view, colors, dpr) {
    if (!ctxY) return
    const { w, h } = syncSize(canvasY, mountY, dpr)
    ctxY.save()
    ctxY.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctxY.fillStyle = colors.bg
    ctxY.fillRect(0, 0, w, h)

    const spec = gridStepForScale(view.scale)
    const minY = (0 - view.offsetY) / view.scale + view.baseY
    const maxY = (h - view.offsetY) / view.scale + view.baseY

    if (spec.minorPx >= 8) {
      const start = Math.floor(minY / spec.minorKm) * spec.minorKm
      const count = Math.min(600, Math.ceil((maxY - start) / spec.minorKm))
      ctxY.strokeStyle = colors.tick
      ctxY.lineWidth = 1
      ctxY.beginPath()
      for (let i = 0; i <= count; i++) {
        const sy = Math.round((start + i * spec.minorKm - view.baseY) * view.scale + view.offsetY) + 0.5
        if (sy < 0 || sy > h) continue
        ctxY.moveTo(w - 5, sy)
        ctxY.lineTo(w, sy)
      }
      ctxY.stroke()
    }

    const startM = Math.floor(minY / spec.majorKm) * spec.majorKm
    const countM = Math.min(200, Math.ceil((maxY - startM) / spec.majorKm))
    ctxY.strokeStyle = colors.major
    ctxY.fillStyle = colors.text
    ctxY.font = '10px ui-monospace, Consolas, monospace'
    ctxY.textBaseline = 'top'
    ctxY.textAlign = 'left'
    ctxY.beginPath()
    for (let i = 0; i <= countM; i++) {
      const wy = startM + i * spec.majorKm
      const sy = Math.round((wy - view.baseY) * view.scale + view.offsetY) + 0.5
      if (sy < -20 || sy > h + 20) continue
      ctxY.moveTo(2, sy)
      ctxY.lineTo(w, sy)
    }
    ctxY.stroke()

    for (let i = 0; i <= countM; i++) {
      const wy = startM + i * spec.majorKm
      const sy = Math.round((wy - view.baseY) * view.scale + view.offsetY) + 0.5
      if (sy < -20 || sy > h + 20) continue
      ctxY.save()
      ctxY.translate(2, sy + 3)
      ctxY.rotate(Math.PI / 2)
      ctxY.fillText(formatScaleTick(wy, spec.majorKm), 0, -10)
      ctxY.restore()
    }

    if (cursorScreen && cursorScreen.y >= 0 && cursorScreen.y <= h) {
      const cy = Math.round(cursorScreen.y) + 0.5
      ctxY.strokeStyle = colors.cursor
      ctxY.lineWidth = 1
      ctxY.beginPath()
      ctxY.moveTo(0, cy)
      ctxY.lineTo(w, cy)
      ctxY.stroke()
    }
    ctxY.restore()
  }

  function render(view) {
    if (view) lastView = view
    if (!visible || !lastView || !(lastView.scale > 0)) return
    const dpr = lastView.dpr > 0 ? lastView.dpr : typeof devicePixelRatio === 'number' ? devicePixelRatio : 1
    const colors = palette()
    drawTop(lastView, colors, dpr)
    drawLeft(lastView, colors, dpr)
  }

  function setCursor(pt) {
    cursorScreen = pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) ? { x: pt.x, y: pt.y } : null
    render()
  }

  function setVisible(on) {
    visible = Boolean(on)
    if (visible) render()
  }

  return {
    render,
    setCursor,
    setVisible,
    destroy() {
      canvasX.remove()
      canvasY.remove()
    },
  }
}
