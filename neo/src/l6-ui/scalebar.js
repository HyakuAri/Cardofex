/**
 * l6-ui · 画布右下角双制式比例尺（上公制 m/km，下英制 ft/mi）
 *
 * 一条共用主横线，左端对齐 0：
 * - 向上凸起刻度：公制（m / km）
 * - 向下凸起刻度：英制（ft / mi）
 */

import { computeDualScalebar } from '../l0-geom/measure.js'
import { isDarkBackground } from '../l3-backend/grid-overlay.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * @param {{mount: HTMLElement}} options
 */
export function createScalebar({ mount }) {
  if (!mount) throw new Error('[scalebar] 需要 mount')

  const wrap = document.createElement('div')
  wrap.className = 'neo-scalebar'
  wrap.setAttribute('aria-label', '比例尺')
  mount.appendChild(wrap)

  let visible = true
  let lastSig = ''

  function render(view, crsScale = 1, paperColor = '#1e2126') {
    if (!visible || !view || !(view.scale > 0)) {
      wrap.hidden = true
      return
    }
    wrap.hidden = false
    const dark = isDarkBackground(paperColor)
    const sig = `${Math.round(view.scale * 100)}|${crsScale}|${dark ? 1 : 0}`
    if (sig === lastSig) return
    lastSig = sig

    const data = computeDualScalebar(view.scale, crsScale, 168)
    const padL = 8
    const padR = 46
    const w = Math.ceil(data.totalPx + padL + padR)
    const h = 44
    const yMid = 22
    const tickH = 6

    const stroke = dark ? 'rgba(241, 245, 249, 0.92)' : 'rgba(15, 23, 42, 0.9)'
    const textFill = dark ? '#F1F5F9' : '#0F172A'
    const halo = dark ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.9)'
    wrap.classList.toggle('is-light', !dark)

    const x0 = padL
    const xm = x0 + data.metric.px
    const xmHalf = x0 + data.metric.px / 2
    const xi = x0 + data.imperial.px
    const xiHalf = x0 + data.imperial.px / 2
    const xEnd = x0 + data.totalPx

    const svg = svgEl('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' })

    // 共用水平主轴 + 左侧 0 基准双向凸起
    const lineAttrs = { stroke, 'stroke-width': 1.5, 'stroke-linecap': 'square' }
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: x0, y1: yMid, x2: xEnd, y2: yMid }))
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: x0, y1: yMid - tickH, x2: x0, y2: yMid + tickH }))

    // 上方公制凸起（中点半高 + 终点全高）
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: xmHalf, y1: yMid - tickH * 0.65, x2: xmHalf, y2: yMid }))
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: xm, y1: yMid - tickH, x2: xm, y2: yMid }))

    // 下方英制凸起（中点半高 + 终点全高）
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: xiHalf, y1: yMid, x2: xiHalf, y2: yMid + tickH * 0.65 }))
    svg.appendChild(svgEl('line', { ...lineAttrs, x1: xi, y1: yMid, x2: xi, y2: yMid + tickH }))

    const textBase = {
      fill: textFill,
      stroke: halo,
      'stroke-width': 3,
      'paint-order': 'stroke',
      'font-size': 10.5,
      'font-family': 'system-ui, -apple-system, sans-serif',
      'font-variant-numeric': 'tabular-nums',
    }
    svg.appendChild(svgEl('text', { ...textBase, x: x0, y: yMid - 9, 'text-anchor': 'start' }, '0'))
    svg.appendChild(svgEl('text', { ...textBase, x: xm, y: yMid - 9, 'text-anchor': 'start' }, data.metric.label))
    svg.appendChild(svgEl('text', { ...textBase, x: xi, y: yMid + 17, 'text-anchor': 'start' }, data.imperial.label))

    wrap.textContent = ''
    wrap.appendChild(svg)
  }

  function setVisible(next) {
    visible = Boolean(next)
    wrap.hidden = !visible
    lastSig = ''
  }

  return {
    el: wrap,
    render,
    setVisible,
    isVisible: () => visible,
    destroy() {
      wrap.remove()
    },
  }
}
