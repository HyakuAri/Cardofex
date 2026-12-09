/**
 * l5-commands · POI（点 + 可选街区/手绘范围块）与纯净文字注记命令（D56，纯函数不可变）
 */

import { roundCoord } from '../l0-geom/vector.js'
import { derivePoiAreaFill, getPoiIconColor } from '../l0-model/poi-catalog.js'

function nextId(list, prefix) {
  let max = 0
  const re = new RegExp(`^${prefix}_(\\d+)$`)
  for (const item of list ?? []) {
    const m = re.exec(String(item?.id ?? ''))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix}_${max + 1}`
}

function isHex(v) {
  return typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v.trim())
}

/** 新增一个 POI（支持独立点、街区自动填充块或手绘自定义范围块） */
export function addPoi(project, spec = {}) {
  const pois = Array.isArray(project?.pois) ? project.pois : []
  const icon = typeof spec.icon === 'string' && spec.icon.trim() ? spec.icon.trim() : 'default'
  const color = isHex(spec.color) ? spec.color.trim() : getPoiIconColor(icon)
  const label = typeof spec.label === 'string' ? spec.label.trim() : ''
  const id = typeof spec.id === 'string' && spec.id ? spec.id : nextId(pois, 'poi')

  let area = null
  if (spec.area && typeof spec.area === 'object') {
    const areaMode = spec.area.mode === 'block' ? 'block' : 'draw'
    if (Array.isArray(spec.area.points) && spec.area.points.length >= 21) {
      area = {
        mode: areaMode,
        points: spec.area.points.slice(),
        ...(Array.isArray(spec.area.pieces) && spec.area.pieces.length ? { pieces: spec.area.pieces.map((p) => p.slice()) } : {}),
        ...(Array.isArray(spec.area.holes) && spec.area.holes.length ? { holes: spec.area.holes.map((list) => list.map((h) => h.slice())) } : {}),
        fill: isHex(spec.area.fill) ? spec.area.fill.trim() : derivePoiAreaFill(color),
        opacity: Number.isFinite(Number(spec.area.opacity)) ? Math.max(0.05, Math.min(1, Number(spec.area.opacity))) : 0.82,
      }
    } else if (areaMode === 'block') {
      area = {
        mode: 'block',
        points: null,
        fill: isHex(spec.area.fill) ? spec.area.fill.trim() : derivePoiAreaFill(color),
        opacity: Number.isFinite(Number(spec.area.opacity)) ? Math.max(0.05, Math.min(1, Number(spec.area.opacity))) : 0.82,
      }
    }
  }

  const built = {
    id,
    x: roundCoord(Number(spec.x) || 0),
    y: roundCoord(Number(spec.y) || 0),
    icon,
    label,
    labelCustom: label.length > 0,
    color,
    showIcon: spec.showIcon !== false,
    showLabel: spec.showLabel !== false,
    fixed: spec.fixed === true,
    ...(area ? { area } : {}),
    visible: true,
    locked: false,
  }
  return { ...project, pois: [...pois, built] }
}

export function addPoiCommand(spec) {
  return { id: 'poi.add', label: '添加 POI', apply: (p) => addPoi(p, spec) }
}

/** 更新 POI 属性（名称、图标、颜色、showIcon/showLabel 双开关、固定大小、范围块） */
export function updatePoi(project, id, patch = {}) {
  const pois = Array.isArray(project?.pois) ? project.pois : []
  let changed = false
  const nextPois = pois.map((poi) => {
    if (!poi || poi.id !== id) return poi
    const next = { ...poi }
    if (Number.isFinite(Number(patch.x))) next.x = roundCoord(Number(patch.x))
    if (Number.isFinite(Number(patch.y))) next.y = roundCoord(Number(patch.y))
    if (typeof patch.icon === 'string' && patch.icon.trim()) {
      const prevIcon = poi.icon
      next.icon = patch.icon.trim()
      // 切图标时若未显式改色且原色等于旧图标默认色，则自动联动新图标组色
      if (!patch.color && String(poi.color || '').toUpperCase() === getPoiIconColor(prevIcon).toUpperCase()) {
        next.color = getPoiIconColor(next.icon)
        if (next.area && String(next.area.fill || '').toUpperCase() === derivePoiAreaFill(poi.color).toUpperCase()) {
          next.area = { ...next.area, fill: derivePoiAreaFill(next.color) }
        }
      }
    }
    if (isHex(patch.color)) {
      const prevAutoFill = derivePoiAreaFill(poi.color).toUpperCase()
      next.color = patch.color.trim()
      if (next.area && (!next.area.fill || String(next.area.fill).toUpperCase() === prevAutoFill)) {
        next.area = { ...next.area, fill: derivePoiAreaFill(next.color) }
      }
    }
    if (typeof patch.label === 'string') {
      next.label = patch.label.trim()
      next.labelCustom = next.label.length > 0
    }
    if (typeof patch.showIcon === 'boolean') next.showIcon = patch.showIcon
    if (typeof patch.showLabel === 'boolean') next.showLabel = patch.showLabel
    if (typeof patch.fixed === 'boolean') next.fixed = patch.fixed
    if (patch.area === null) {
      delete next.area
    } else if (patch.area && typeof patch.area === 'object') {
      const baseArea = next.area ? { ...next.area } : { mode: 'draw', fill: derivePoiAreaFill(next.color), opacity: 0.82 }
      if (patch.area.mode === 'block' || patch.area.mode === 'draw') baseArea.mode = patch.area.mode
      if (patch.area.points === null) baseArea.points = null
      else if (Array.isArray(patch.area.points) && patch.area.points.length >= 21) baseArea.points = patch.area.points.slice()
      if (Array.isArray(patch.area.pieces)) {
        const cleanPieces = patch.area.pieces.filter((p) => Array.isArray(p) && p.length >= 21).map((p) => p.slice())
        if (cleanPieces.length) baseArea.pieces = cleanPieces
        else delete baseArea.pieces
      }
      if (Array.isArray(patch.area.holes)) {
        const cleanHoles = patch.area.holes.map((list) =>
          Array.isArray(list) ? list.filter((h) => Array.isArray(h) && h.length >= 21).map((h) => h.slice()) : [],
        )
        if (cleanHoles.some((h) => h.length)) baseArea.holes = cleanHoles
        else delete baseArea.holes
      }
      if (isHex(patch.area.fill)) baseArea.fill = patch.area.fill.trim()
      if (Number.isFinite(Number(patch.area.opacity))) baseArea.opacity = Math.max(0.05, Math.min(1, Number(patch.area.opacity)))
      if ((baseArea.points && baseArea.points.length >= 21) || baseArea.mode === 'block') next.area = baseArea
      else delete next.area
    }
    changed = true
    return next
  })
  return changed ? { ...project, pois: nextPois } : project
}

export function updatePoiCommand(id, patch) {
  return { id: 'poi.update', label: '编辑 POI', apply: (p) => updatePoi(p, id, patch) }
}

/** 导入一个自定义 POI SVG 图标到 project.poiIcons[] */
export function addPoiIcon(project, { name = '自定义图标', svg = '' } = {}) {
  if (typeof svg !== 'string' || !svg.trim()) return project
  const icons = Array.isArray(project?.poiIcons) ? project.poiIcons : []
  const id = nextId(icons, 'picon')
  return { ...project, poiIcons: [...icons, { id, name: String(name || '图标').trim() || '图标', svg: svg.trim() }] }
}

export function addPoiIconCommand(spec) {
  return { id: 'poi.add-icon', label: '导入 POI 图标', apply: (p) => addPoiIcon(p, spec) }
}

/** 新增一条纯净文字注记（支持字号与字间距 letterSpacing） */
export function addTextNote(project, spec = {}) {
  const texts = Array.isArray(project?.texts) ? project.texts : []
  const text = typeof spec.text === 'string' ? spec.text.trim() : ''
  if (!text) return project
  const id = typeof spec.id === 'string' && spec.id ? spec.id : nextId(texts, 'text')
  const built = {
    id,
    x: roundCoord(Number(spec.x) || 0),
    y: roundCoord(Number(spec.y) || 0),
    text,
    size: Math.max(8, Math.min(200, Number(spec.size) || 28)),
    letterSpacing: Math.max(0, Math.min(200, Number(spec.letterSpacing) || 0)),
    strokeWidth: Math.max(0, Math.min(24, Number.isFinite(Number(spec.strokeWidth)) ? Number(spec.strokeWidth) : 3)),
    color: isHex(spec.color) ? spec.color.trim() : '#3C4658',
    stroke: spec.stroke === 'none' ? 'none' : isHex(spec.stroke) ? spec.stroke.trim() : '#FFFFFF',
    rotation: Number.isFinite(Number(spec.rotation)) ? Number(spec.rotation) : 0,
    align: ['left', 'center', 'right'].includes(spec.align) ? spec.align : 'center',
    visible: true,
    locked: false,
  }
  return { ...project, texts: [...texts, built] }
}

export function addTextNoteCommand(spec) {
  return { id: 'text.add', label: '添加文字', apply: (p) => addTextNote(p, spec) }
}

/** 更新纯净文字注记（文本为空则删除该空注记） */
export function updateTextNote(project, id, patch = {}) {
  const texts = Array.isArray(project?.texts) ? project.texts : []
  if (typeof patch.text === 'string' && !patch.text.trim()) {
    const next = texts.filter((t) => t?.id !== id)
    return next.length === texts.length ? project : { ...project, texts: next }
  }
  let changed = false
  const nextTexts = texts.map((t) => {
    if (!t || t.id !== id) return t
    const next = { ...t }
    if (Number.isFinite(Number(patch.x))) next.x = roundCoord(Number(patch.x))
    if (Number.isFinite(Number(patch.y))) next.y = roundCoord(Number(patch.y))
    if (typeof patch.text === 'string') next.text = patch.text.trim()
    if (Number.isFinite(Number(patch.size))) next.size = Math.max(8, Math.min(200, Number(patch.size)))
    if (Number.isFinite(Number(patch.letterSpacing))) next.letterSpacing = Math.max(0, Math.min(200, Number(patch.letterSpacing)))
    if (Number.isFinite(Number(patch.strokeWidth))) next.strokeWidth = Math.max(0, Math.min(24, Number(patch.strokeWidth)))
    if (isHex(patch.color)) next.color = patch.color.trim()
    if (patch.stroke === 'none' || isHex(patch.stroke)) next.stroke = patch.stroke === 'none' ? 'none' : patch.stroke.trim()
    if (Number.isFinite(Number(patch.rotation))) next.rotation = Number(patch.rotation)
    if (['left', 'center', 'right'].includes(patch.align)) next.align = patch.align
    changed = true
    return next
  })
  return changed ? { ...project, texts: nextTexts } : project
}

export function updateTextNoteCommand(id, patch) {
  return { id: 'text.update', label: '编辑文字', apply: (p) => updateTextNote(p, id, patch) }
}

export const ANNOT_COMMANDS = Object.freeze({
  addPoi: addPoiCommand,
  updatePoi: updatePoiCommand,
  addPoiIcon: addPoiIconCommand,
  addTextNote: addTextNoteCommand,
  updateTextNote: updateTextNoteCommand,
})
