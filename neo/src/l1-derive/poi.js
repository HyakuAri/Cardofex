/**
 * l1-derive · POI 多层原语派生（D56，纯函数、零 DOM）
 *
 * 严格分离两个物理层级（绝不与普通地块混淆）：
 * 1. **底部范围块（`poi.area`）**：落在 `LAYER.poiArea (-50000)`，位于全部普通地块之上、全部道路之下；
 * 2. **顶层大头针与文字**：落在 `LAYER.top (100000)`，受 `showIcon` / `showLabel` 两个独立开关控制；
 *    - `label` 为空串时永不输出文字（哪怕 `showLabel === true`）；
 *    - `showIcon === false` 时文字以 `(poi.x, poi.y)` 居中；`showIcon === true` 时文字紧贴水滴头部右侧居中对齐。
 */

import { BASE_SCALE } from '../l0-geom/view.js'
import {
  POI_HIDE_ZOOM,
  POI_PIN_DESIGN,
  derivePoiAreaFill,
  extractSvgPaths,
  getPoiIcon,
  getPoiIconColor,
  poiSizeFactor,
} from '../l0-model/poi-catalog.js'

function resolveCustomPaths(iconId, poiIconsById) {
  if (typeof iconId !== 'string' || !iconId.startsWith('custom:')) return null
  const rec = poiIconsById?.get(iconId.slice(7))
  if (!rec?.svg) return null
  const parsed = extractSvgPaths(rec.svg)
  return parsed.length ? parsed : null
}

/**
 * 为单个 POI 产出待排绘制原语数组（`area` 归 `poiArea` 层，`icon` 与 `text` 归 `top` 层）。
 * @param {object} poi
 * @param {{scale:number}} view
 * @param {Map<string, object>} [poiIconsById]
 * @returns {object[]}
 */
export function buildPoiPrimitives(poi, view, poiIconsById = null) {
  if (!poi || poi.visible === false || !(view?.scale > 0)) return []
  const out = []
  const color = poi.color && /^#[0-9a-f]{3,8}$/i.test(poi.color) ? poi.color : getPoiIconColor(poi.icon)

  // ① 底部 POI 范围块（地块之上、道路之下；全缩放持续可见）
  if (poi.area && Array.isArray(poi.area.points) && poi.area.points.length >= 21) {
    const subpaths = []
    for (const piece of poi.area.pieces ?? []) {
      if (Array.isArray(piece) && piece.length >= 21) subpaths.push(piece)
    }
    for (const list of poi.area.holes ?? []) {
      for (const hole of list ?? []) {
        if (Array.isArray(hole) && hole.length >= 21) subpaths.push(hole)
      }
    }
    out.push({
      suffix: 'area',
      kind: 'area',
      layerRole: 'poiArea',
      groupRole: 'poi-area',
      geometry: { type: 'bezier', points: poi.area.points, closed: true, ...(subpaths.length ? { subpaths } : {}) },
      style: {
        fill: poi.area.fill || derivePoiAreaFill(color),
        stroke: 'none',
        width: 0,
        dash: null,
        opacity: Number.isFinite(Number(poi.area.opacity)) ? Number(poi.area.opacity) : 0.82,
      },
    })
  }

  // ② 顶层大头针与文字（<2% 缩放隐藏，fixed 固定大小除外）
  const zoom = view.scale / BASE_SCALE
  if (zoom < POI_HIDE_ZOOM && poi.fixed !== true) return out

  const s = poiSizeFactor(zoom, poi.fixed === true)
  const kPx = (POI_PIN_DESIGN.heightPx / POI_PIN_DESIGN.totalH) * s // 设计单位 -> 屏幕 CSS px
  const showIcon = poi.showIcon !== false
  const label = typeof poi.label === 'string' ? poi.label.trim() : ''
  const showLabel = poi.showLabel !== false && label.length > 0

  if (showIcon) {
    const customPaths = resolveCustomPaths(poi.icon, poiIconsById)
    const builtin = getPoiIcon(poi.icon)
    out.push({
      suffix: 'icon',
      kind: 'icon',
      layerRole: 'top',
      groupRole: 'poi',
      geometry: { type: 'point', points: [poi.x, poi.y], closed: false },
      style: { fill: color, stroke: 'none', width: 0, dash: null, opacity: 1 },
      poiPin: {
        color,
        scalePx: kPx,
        paths: customPaths || [{ d: builtin.path, fill: null, stroke: null }],
      },
    })
  }

  if (showLabel) {
    const fontSize = Math.max(9, POI_PIN_DESIGN.labelSizePx * s)
    const offsetXKm = showIcon ? ((POI_PIN_DESIGN.headR * kPx + POI_PIN_DESIGN.labelGapPx * s) / view.scale) : 0
    const offsetYKm = showIcon ? ((POI_PIN_DESIGN.headCy * kPx) / view.scale) : 0
    out.push({
      suffix: 'label',
      kind: 'text',
      layerRole: 'top',
      groupRole: 'poi',
      geometry: { type: 'point', points: [poi.x + offsetXKm, poi.y + offsetYKm], closed: false },
      style: {
        fill: color,
        stroke: '#FFFFFF',
        width: Math.max(1.8, 3 * s),
        fontSize,
        textAlign: showIcon ? 'left' : 'center',
        opacity: 1,
      },
      text: label,
    })
  }

  return out
}
