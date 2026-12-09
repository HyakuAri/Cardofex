/**
 * l3-backend · 沿路径逐字（决策 D13 的 textPath 分支）
 *
 * `DrawItem.kind='text'` + `geometry.type='polyline'` 的绘制：
 * **从路径起点逐字排**，每个字绕自己的位置转到局部切线角；整段居中于路径。
 *
 * 为什么单独一个文件：`canvas.js` 已经接近 600 行上限（HANDOFF 的硬约束），
 * 而这一段自洽（输入 ctx / item / view / stats，不需要 canvas 的其它内部状态），
 * 抽出来既守了行数，也让 textPath 可以单独读。
 *
 * 与文字测量模块（`l1-layout/text.js`）的关系：标签模块用它算"放不放得下"，
 * 这里用它算"每个字画在哪"。两边都走 `measureText`（浏览器）/ 字符宽估计（假 ctx），
 * 所以长度一致；即使差一点，这里仍以路径为准居中，不会跑出路径。
 */

import { estimateCharWidth } from '../l1-layout/text.js'

const STRIDE = 7

/** 与 `canvas.js` 的 DEFAULT_FONT 一致（同一字体栈，测量才对得上） */
export const TEXT_PATH_FONT =
  'system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", "Noto Sans SC", sans-serif'

function clamp01(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return n < 0 ? 0 : n > 1 ? 1 : n
}

function isNone(color) {
  return !color || color === 'none' || color === 'transparent'
}

/** 屏幕折线上按弧长取点 + 切线角（超出末端钳到端点） */
function pointAtScreenDistance(points, cum, distance) {
  const n = points.length
  if (n === 0) return null
  if (n === 1 || distance <= 0) return { x: points[0].x, y: points[0].y, angle: 0 }
  let i = 1
  while (i < n - 1 && cum[i] < distance) i++
  const a = points[i - 1]
  const b = points[i]
  const segLen = cum[i] - cum[i - 1]
  const t = segLen > 0 ? (distance - cum[i - 1]) / segLen : 0
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    angle: segLen > 0 ? Math.atan2(b.y - a.y, b.x - a.x) : 0,
  }
}

/** 单个字的像素宽：优先问 ctx.measureText，拿不到就用保守估计（不静默画 0 宽） */
function charPixelWidth(ctx, ch, fontSize) {
  if (typeof ctx.measureText === 'function') {
    const m = ctx.measureText(ch)
    if (m && Number.isFinite(m.width) && m.width > 0) return m.width
  }
  return estimateCharWidth(ch, fontSize)
}

/**
 * 画一个沿路径排字的 text item。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} item `kind='text'`、`geometry.type='polyline'`（`points` 为 stride 7 世界坐标）
 * @param {{scale:number, baseX:number, baseY:number, offsetX:number, offsetY:number}} view
 * @param {{count:(name:string, n?:number)=>unknown}} st 统计器
 * @param {{pixelRatio?:number, font?:string}} [options]
 */
export function drawTextAlongPath(ctx, item, view, st, options = {}) {
  const style = item.style || {}
  const raw = item.geometry.points
  const ratio = options.pixelRatio > 0 ? options.pixelRatio : 1
  const toX = (x) => (x - view.baseX) * view.scale + view.offsetX
  const toY = (y) => (y - view.baseY) * view.scale + view.offsetY

  const screen = []
  for (let k = 0; k + 1 < raw.length; k += STRIDE) {
    const p = { x: toX(raw[k]), y: toY(raw[k + 1]) }
    const last = screen[screen.length - 1]
    if (!last || Math.abs(last.x - p.x) > 1e-6 || Math.abs(last.y - p.y) > 1e-6) screen.push(p)
  }
  if (screen.length < 2) {
    st.count('emptyGeometry')
    return
  }
  const cum = [0]
  for (let i = 1; i < screen.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(screen[i].x - screen[i - 1].x, screen[i].y - screen[i - 1].y))
  }
  const pathLen = cum[cum.length - 1]
  if (!(pathLen > 0)) {
    st.count('emptyGeometry')
    return
  }

  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  const fontSize = style.fontSize > 0 ? style.fontSize : 17
  ctx.font = `${fontSize}px ${style.fontFamily || options.font || TEXT_PATH_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.globalAlpha = clamp01(style.opacity)

  const chars = Array.from(item.text)
  const widths = chars.map((ch) => charPixelWidth(ctx, ch, fontSize))
  const total = widths.reduce((a, b) => a + b, 0)
  if (!(total > 0)) {
    st.count('emptyText')
    return
  }
  // 标签模块保证 total ≈ pathLen；仍以路径为准居中，测量差不会让字跑出路径
  const start = Math.max(0, (pathLen - total) / 2)

  const hasStroke = !isNone(style.stroke) && style.width > 0
  const hasFill = !isNone(style.fill)
  let drawn = 0
  // 两遍：先描边，再填充（paint-order；避免后一个字的描边吃掉前一个字的填充）
  for (let pass = 0; pass < 2; pass++) {
    if (pass === 0 ? !hasStroke : !hasFill) continue
    if (pass === 0) {
      ctx.lineWidth = style.width
      ctx.lineJoin = 'round'
      ctx.strokeStyle = style.stroke
    } else {
      ctx.fillStyle = style.fill
    }
    let cursor = start
    for (let i = 0; i < chars.length; i++) {
      const w = widths[i]
      const at = pointAtScreenDistance(screen, cum, cursor + w / 2)
      cursor += w
      if (!at || cursor - w / 2 > pathLen) {
        st.count('textOverflow')
        continue
      }
      ctx.save()
      ctx.translate(at.x, at.y)
      ctx.rotate(at.angle)
      if (pass === 0) ctx.strokeText(chars[i], 0, 0)
      else ctx.fillText(chars[i], 0, 0)
      ctx.restore()
      st.count('drawCalls')
      if (pass === 1) drawn += 1
    }
  }
  if (drawn > 0) {
    st.count('texts')
    st.count('glyphs', drawn)
  }
}
