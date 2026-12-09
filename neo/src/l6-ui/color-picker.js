/**
 * l6-ui · 完整 PS 风格 HSV 调色板 + 双行 16 预设色卡（零外部依赖）
 *
 * - 上栏：经典前景色（填充）/ 背景色（描边）双叠色块（点选激活编辑通道）+ 互换按钮 + HEX 输入；
 * - 中区：2D 饱和度×明度画布 + 右侧竖向色相彩虹条，支持指针拖动连续取色；
 * - 下区：2×8 = 16 个制图预设色卡同步可见；**左键设填充色，右键设描边色**（不再兼容 Alt+左键）。
 */

import { PALETTE_SWATCHES } from './commands.js'
import { icon } from './icons.js'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

export function hexToHsv(hex) {
  const m = typeof hex === 'string' && /^#([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return { h: 0, s: 0, v: 1 }
  const r = parseInt(m[1].slice(0, 2), 16) / 255
  const g = parseInt(m[1].slice(2, 4), 16) / 255
  const b = parseInt(m[1].slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 1e-9) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
    else if (max === g) h = ((b - r) / d + 2) * 60
    else h = ((r - g) / d + 4) * 60
  }
  const s = max > 1e-9 ? d / max : 0
  return { h, s, v: max }
}

export function hsvToHex(h, s, v) {
  const hh = ((h % 360) + 360) % 360
  const c = clamp(v, 0, 1) * clamp(s, 0, 1)
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = clamp(v, 0, 1) - c
  let r = 0
  let g = 0
  let b = 0
  if (hh < 60) [r, g, b] = [c, x, 0]
  else if (hh < 120) [r, g, b] = [x, c, 0]
  else if (hh < 180) [r, g, b] = [0, c, x]
  else if (hh < 240) [r, g, b] = [0, x, c]
  else if (hh < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const toHex = (n) => Math.round((n + m) * 255).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase()
}

/**
 * 创建完整 PS 调色板组件。
 * @param {(payload:object)=>void} emit
 */
export function createColorPalette(emit) {
  const sec = el('section', 'neo-palette')
  const head = el('div', 'neo-tabs')
  head.appendChild(el('span', 'neo-tab is-active', '颜色色板'))
  const body = el('div', 'neo-palette__body neo-palette__body--full')

  let channel = 'fill'
  let fillColor = '#FFFFFF'
  let strokeColor = '#BBC3BF'
  let hsv = hexToHsv(fillColor)

  // ① 顶部栏：前/背景双叠色块 + 互换 + HEX 文本输入
  const topRow = el('div', 'neo-palette__top')
  const fgBgBox = el('div', 'neo-fgbg')

  const bgBtn = el('button', 'neo-fgbg__bg')
  bgBtn.type = 'button'
  bgBtn.title = '描边色'
  bgBtn.setAttribute('aria-label', '描边色')

  const fgBtn = el('button', 'neo-fgbg__fg is-selected')
  fgBtn.type = 'button'
  fgBtn.title = '填充色'
  fgBtn.setAttribute('aria-label', '填充色')

  const swapBtn = el('button', 'neo-fgbg__swap')
  swapBtn.type = 'button'
  swapBtn.title = '互换填充与描边'
  const sg = icon('swap')
  if (sg) swapBtn.appendChild(sg)
  swapBtn.addEventListener('click', () => {
    emit({ action: 'palette-swap' })
    swapBtn.blur()
  })
  fgBgBox.append(bgBtn, fgBtn, swapBtn)

  const eyeBtn = el('button', 'neo-icon-toggle neo-palette__eye')
  eyeBtn.type = 'button'
  eyeBtn.title = '吸管（I）'
  eyeBtn.setAttribute('aria-label', '吸管')
  const eyg = icon('eyedropper')
  if (eyg) eyeBtn.appendChild(eyg)
  eyeBtn.addEventListener('click', () => {
    emit({ action: 'toggle-eyedropper' })
    eyeBtn.blur()
  })

  const hexWrap = el('div', 'neo-palette__hexwrap')
  const channelLabel = el('span', 'neo-palette__channel', '填充')
  const hexInput = document.createElement('input')
  hexInput.type = 'text'
  hexInput.className = 'neo-hex-input'
  hexInput.maxLength = 7
  hexInput.value = fillColor
  hexInput.setAttribute('aria-label', '十六进制色值')
  hexWrap.append(channelLabel, hexInput)
  topRow.append(fgBgBox, eyeBtn, hexWrap)

  // ② 完整 HSV 拾色器：左 SV 2D 色域 + 右 H 色相条
  const pickerRow = el('div', 'neo-hsv')
  const svWrap = el('div', 'neo-hsv__sv-wrap')
  const svCanvas = document.createElement('canvas')
  svCanvas.className = 'neo-hsv__sv'
  svCanvas.width = 200
  svCanvas.height = 92
  const svDot = el('span', 'neo-hsv__dot')
  svWrap.append(svCanvas, svDot)

  const hueWrap = el('div', 'neo-hsv__hue-wrap')
  const hueCanvas = document.createElement('canvas')
  hueCanvas.className = 'neo-hsv__hue'
  hueCanvas.width = 16
  hueCanvas.height = 92
  const hueBar = el('span', 'neo-hsv__bar')
  hueWrap.append(hueCanvas, hueBar)
  pickerRow.append(svWrap, hueWrap)

  // ③ 2 行 16 预设色卡（左键填充 / 右键描边）
  const swatchGrid = el('div', 'neo-palette__grid')
  for (const hex of PALETTE_SWATCHES) {
    const sw = el('button', 'neo-pal-chip')
    sw.type = 'button'
    sw.style.background = hex
    sw.title = hex
    sw.setAttribute('aria-label', hex)
    sw.addEventListener('click', () => {
      emit({ action: 'palette-fill', value: hex })
      sw.blur()
    })
    sw.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      e.stopPropagation()
      emit({ action: 'palette-stroke', value: hex })
      sw.blur()
    })
    swatchGrid.appendChild(sw)
  }

  body.append(topRow, pickerRow, swatchGrid)
  sec.append(head, body)

  function drawHueStrip() {
    const ctx = hueCanvas.getContext('2d')
    if (!ctx) return
    const grad = ctx.createLinearGradient(0, 0, 0, hueCanvas.height)
    const stops = ['#FF0000', '#FFFF00', '#00FF00', '#00FFFF', '#0000FF', '#FF00FF', '#FF0000']
    stops.forEach((c, i) => grad.addColorStop(i / (stops.length - 1), c))
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, hueCanvas.width, hueCanvas.height)
  }

  function drawSvBox() {
    const ctx = svCanvas.getContext('2d')
    if (!ctx) return
    const w = svCanvas.width
    const h = svCanvas.height
    ctx.fillStyle = hsvToHex(hsv.h, 1, 1)
    ctx.fillRect(0, 0, w, h)
    const whiteGrad = ctx.createLinearGradient(0, 0, w, 0)
    whiteGrad.addColorStop(0, 'rgba(255,255,255,1)')
    whiteGrad.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = whiteGrad
    ctx.fillRect(0, 0, w, h)
    const blackGrad = ctx.createLinearGradient(0, 0, 0, h)
    blackGrad.addColorStop(0, 'rgba(0,0,0,0)')
    blackGrad.addColorStop(1, 'rgba(0,0,0,1)')
    ctx.fillStyle = blackGrad
    ctx.fillRect(0, 0, w, h)
  }

  function syncVisuals() {
    fgBtn.style.background = fillColor
    bgBtn.style.background = strokeColor
    fgBtn.classList.toggle('is-selected', channel === 'fill')
    bgBtn.classList.toggle('is-selected', channel === 'stroke')
    channelLabel.textContent = channel === 'fill' ? '填充' : '描边'
    const activeHex = channel === 'fill' ? fillColor : strokeColor
    if (document.activeElement !== hexInput) hexInput.value = activeHex.toUpperCase()
    drawSvBox()
    svDot.style.left = `${clamp(hsv.s, 0, 1) * 100}%`
    svDot.style.top = `${(1 - clamp(hsv.v, 0, 1)) * 100}%`
    hueBar.style.top = `${(clamp(hsv.h, 0, 360) / 360) * 100}%`
  }

  function emitCurrentColor() {
    const hex = hsvToHex(hsv.h, hsv.s, hsv.v)
    if (channel === 'fill') fillColor = hex
    else strokeColor = hex
    syncVisuals()
    emit({ action: channel === 'fill' ? 'palette-fill' : 'palette-stroke', value: hex })
  }

  function selectChannel(next) {
    channel = next === 'stroke' ? 'stroke' : 'fill'
    hsv = hexToHsv(channel === 'fill' ? fillColor : strokeColor)
    syncVisuals()
  }

  fgBtn.addEventListener('click', () => {
    selectChannel('fill')
    fgBtn.blur()
  })
  bgBtn.addEventListener('click', () => {
    selectChannel('stroke')
    bgBtn.blur()
  })

  hexInput.addEventListener('change', () => {
    let v = hexInput.value.trim()
    if (!v.startsWith('#')) v = `#${v}`
    if (/^#[0-9a-fA-F]{6}$/.test(v)) {
      hsv = hexToHsv(v)
      emitCurrentColor()
    } else {
      syncVisuals()
    }
    hexInput.blur()
  })

  // SV 拖动取色
  let dragSv = false
  const applySvEvent = (e) => {
    const rect = svWrap.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return
    hsv.s = clamp((e.clientX - rect.left) / rect.width, 0, 1)
    hsv.v = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1)
    emitCurrentColor()
  }
  svWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    dragSv = true
    svWrap.setPointerCapture?.(e.pointerId)
    applySvEvent(e)
  })
  svWrap.addEventListener('pointermove', (e) => {
    if (dragSv) applySvEvent(e)
  })
  svWrap.addEventListener('pointerup', () => {
    dragSv = false
  })

  // Hue 拖动取色相
  let dragHue = false
  const applyHueEvent = (e) => {
    const rect = hueWrap.getBoundingClientRect()
    if (!(rect.height > 0)) return
    hsv.h = clamp(((e.clientY - rect.top) / rect.height) * 360, 0, 359.9)
    emitCurrentColor()
  }
  hueWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    dragHue = true
    hueWrap.setPointerCapture?.(e.pointerId)
    applyHueEvent(e)
  })
  hueWrap.addEventListener('pointermove', (e) => {
    if (dragHue) applyHueEvent(e)
  })
  hueWrap.addEventListener('pointerup', () => {
    dragHue = false
  })

  drawHueStrip()
  syncVisuals()

  function update(colors) {
    if (!colors || dragSv || dragHue) return
    let changed = false
    if (/^#[0-9a-fA-F]{6}$/.test(colors.fill) && colors.fill.toUpperCase() !== fillColor) {
      fillColor = colors.fill.toUpperCase()
      if (channel === 'fill') hsv = hexToHsv(fillColor)
      changed = true
    }
    if (/^#[0-9a-fA-F]{6}$/.test(colors.stroke) && colors.stroke.toUpperCase() !== strokeColor) {
      strokeColor = colors.stroke.toUpperCase()
      if (channel === 'stroke') hsv = hexToHsv(strokeColor)
      changed = true
    }
    if (changed) syncVisuals()
  }

  function setEyedropperActive(on) {
    eyeBtn.classList.toggle('is-on', Boolean(on))
    eyeBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
  }

  return { el: sec, update, selectChannel, getChannel: () => channel, setEyedropperActive }
}
