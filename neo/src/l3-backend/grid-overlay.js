/**
 * l3-backend · 4 级自适应制图参考网格（零 DOM，纯 Canvas 2D 绘制）
 *
 * ── 4 级尺度与自适应步进 ─────────────────────────────────────
 * - 按当前 `view.scale`（px/km）自动在 1-2-5 序列中挑选主步长 `majorKm`（使屏距落在 80–200 px），
 *   并同步派生次步长 `minorKm`（4 或 5 等分）与更粗一级的分块线 `superKm`（5× 主步长）以及坐标轴（x=0 / y=0）；
 * - `minor` 在屏距接近 12–32 px 时平滑淡入淡出，避免低缩放下糊成一片；
 * - 颜色自动识别浅色纸底与深色画布亮度，保持低对比度不抢道路视觉。
 *
 * `gridStepForScale` 与 `formatScaleTick` 同供 `l6-ui/rulers.js` 复用，
 * 保证标尺主刻度与画布网格主线逐像素对齐。
 */

const STEPS_KM = [
  0.001, 0.002, 0.005,
  0.01, 0.02, 0.05,
  0.1, 0.2, 0.5,
  1, 2, 5,
  10, 20, 50,
  100, 200, 500,
]

/**
 * 依据当前缩放（px/km）计算主/次/大区三层网格步长（单位 km）。
 * @param {number} scale px/km
 * @returns {{majorKm:number, minorKm:number, superKm:number, subdivisions:number, majorPx:number, minorPx:number}}
 */
export function gridStepForScale(scale) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 200
  const targetPx = 110
  let majorKm = STEPS_KM[STEPS_KM.length - 1]
  for (const step of STEPS_KM) {
    if (step * s >= targetPx * 0.72) {
      majorKm = step
      break
    }
  }
  const mantissa = Number(majorKm.toExponential(0).split('e')[0])
  const subdivisions = mantissa === 2 ? 4 : 5
  const minorKm = majorKm / subdivisions
  const superKm = majorKm * 5
  return {
    majorKm,
    minorKm,
    superKm,
    subdivisions,
    majorPx: majorKm * s,
    minorPx: minorKm * s,
  }
}

/**
 * 格式化标尺/网格刻度文本（<1 km 用 m，≥1 km 用 km，无多余尾零）。
 * @param {number} km
 * @param {number} [stepKm]
 * @returns {string}
 */
export function formatScaleTick(km, stepKm = 1) {
  const v = Math.abs(km) < 1e-9 ? 0 : km
  if (Math.abs(stepKm) < 1) {
    const meters = Math.round(v * 1000)
    if (meters === 0) return '0'
    return `${meters}m`
  }
  const fixed = Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1)
  return fixed === '0' ? '0' : `${fixed}km`
}

/**
 * 判断纸底 CSS 十六进制色是否偏深（用于自适应网格线色）。
 * @param {string|null} color
 * @returns {boolean}
 */
export function isDarkBackground(color) {
  if (typeof color !== 'string') return true
  const hex = color.trim()
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex)
  if (!m) return true
  const raw = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1]
  const r = parseInt(raw.slice(0, 2), 16)
  const g = parseInt(raw.slice(2, 4), 16)
  const b = parseInt(raw.slice(4, 6), 16)
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luma < 128
}

function drawLines(ctx, view, dpr, stepKm, color, lineWidthPx) {
  const scale = view.scale
  const w = view.width
  const h = view.height
  const minX = (0 - view.offsetX) / scale + view.baseX
  const maxX = (w - view.offsetX) / scale + view.baseX
  const minY = (0 - view.offsetY) / scale + view.baseY
  const maxY = (h - view.offsetY) / scale + view.baseY

  const startX = Math.floor(minX / stepKm) * stepKm
  const startY = Math.floor(minY / stepKm) * stepKm
  const countX = Math.ceil((maxX - startX) / stepKm)
  const countY = Math.ceil((maxY - startY) / stepKm)
  if (countX > 400 || countY > 400) return 0

  ctx.strokeStyle = color
  ctx.lineWidth = lineWidthPx * dpr
  ctx.beginPath()
  for (let i = 0; i <= countX; i++) {
    const wx = startX + i * stepKm
    const sx = Math.round(((wx - view.baseX) * scale + view.offsetX) * dpr) + 0.5
    ctx.moveTo(sx, 0)
    ctx.lineTo(sx, h * dpr)
  }
  for (let j = 0; j <= countY; j++) {
    const wy = startY + j * stepKm
    const sy = Math.round(((wy - view.baseY) * scale + view.offsetY) * dpr) + 0.5
    ctx.moveTo(0, sy)
    ctx.lineTo(w * dpr, sy)
  }
  ctx.stroke()
  return 1
}

/**
 * 在地图画布上绘制 4 级自适应参考网格（次线 / 主线 / 大区线 / 坐标轴）。
 * @param {CanvasRenderingContext2D} ctx
 * @param {{scale:number, baseX:number, baseY:number, offsetX:number, offsetY:number, width:number, height:number, dpr?:number}} view
 * @param {{background?:string|null, dpr?:number}} [options]
 * @returns {{majorKm:number, minorKm:number, draws:number}}
 */
export function drawGridOverlay(ctx, view, options = {}) {
  if (!ctx || !view || !(view.scale > 0) || !(view.width > 0) || !(view.height > 0)) {
    return { majorKm: 0, minorKm: 0, draws: 0 }
  }
  const dpr = options.dpr > 0 ? options.dpr : view.dpr > 0 ? view.dpr : 1
  const dark = isDarkBackground(options.background)
  const rgb = dark ? '255,255,255' : '24,28,36'
  const spec = gridStepForScale(view.scale)

  let draws = 0
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)

  // 1 级：次网格（随像素间距 12..32 px 平滑淡入）
  if (spec.minorPx >= 12) {
    const t = Math.min(1, (spec.minorPx - 12) / 20)
    const alpha = (dark ? 0.042 : 0.045) * t
    draws += drawLines(ctx, view, dpr, spec.minorKm, `rgba(${rgb},${alpha.toFixed(4)})`, 1)
  }

  // 2 级：主网格（与标尺主刻度对齐）
  draws += drawLines(ctx, view, dpr, spec.majorKm, `rgba(${rgb},${dark ? '0.095' : '0.105'})`, 1)

  // 3 级：大区网格（5× 主步长）
  draws += drawLines(ctx, view, dpr, spec.superKm, `rgba(${rgb},${dark ? '0.145' : '0.165'})`, 1)

  // 4 级：世界原点轴线（x=0 / y=0）
  const ox = Math.round(((0 - view.baseX) * view.scale + view.offsetX) * dpr) + 0.5
  const oy = Math.round(((0 - view.baseY) * view.scale + view.offsetY) * dpr) + 0.5
  const wPx = view.width * dpr
  const hPx = view.height * dpr
  if ((ox >= 0 && ox <= wPx) || (oy >= 0 && oy <= hPx)) {
    ctx.strokeStyle = dark ? 'rgba(66,149,245,0.28)' : 'rgba(47,127,224,0.32)'
    ctx.lineWidth = 1 * dpr
    ctx.beginPath()
    if (ox >= 0 && ox <= wPx) {
      ctx.moveTo(ox, 0)
      ctx.lineTo(ox, hPx)
    }
    if (oy >= 0 && oy <= hPx) {
      ctx.moveTo(0, oy)
      ctx.lineTo(wPx, oy)
    }
    ctx.stroke()
    draws += 1
  }

  ctx.restore()
  return { majorKm: spec.majorKm, minorKm: spec.minorKm, draws }
}
