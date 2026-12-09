/**
 * l6-ui · 右栏上组「属性」POI 与纯净文字检查器（D56，仿 PS 方案 A，颜色统一走右上角色板）
 */

import { POI_COLOR_GROUPS, POI_ICONS, derivePoiAreaFill, extractSvgPaths, getPoiIconColor } from '../l0-model/poi-catalog.js'
import { icon } from './icons.js'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function section(title) {
  const wrap = el('div', 'neo-prop-sec')
  wrap.appendChild(el('div', 'neo-prop-sec__title', title))
  return wrap
}

function row(label, control) {
  const r = el('div', 'neo-prop-row')
  r.append(el('span', 'neo-prop-row__k', label), control)
  return r
}

function numBox(value, { min, max, step = 1, unit = '' }, onChange) {
  const box = el('span', 'neo-prop-num')
  const inp = document.createElement('input')
  inp.type = 'number'
  inp.className = 'neo-num-input'
  inp.min = String(min)
  inp.max = String(max)
  inp.step = String(step)
  inp.value = String(value)
  inp.addEventListener('change', () => {
    const v = Number(inp.value)
    if (Number.isFinite(v)) onChange(v)
    inp.blur()
  })
  box.appendChild(inp)
  if (unit) box.appendChild(el('span', 'neo-options__unit', unit))
  return box
}

function paletteChip(hex, label, onFocus) {
  const btn = el('button', 'neo-swatch-btn')
  btn.type = 'button'
  btn.title = label
  const dot = el('span', 'neo-swatch-btn__dot')
  dot.style.background = hex && hex !== 'none' ? hex : 'transparent'
  const txt = el('span', 'neo-swatch-btn__hex', hex === 'none' ? '无' : String(hex || '#2EC4D5').toUpperCase())
  btn.append(dot, txt)
  btn.addEventListener('click', () => {
    onFocus()
    btn.blur()
  })
  return btn
}

function buildMiniIconSvg(pathD, bgColor) {
  const tpl = document.createElement('template')
  tpl.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="${pathD}" fill="${bgColor}"/></svg>`
  return tpl.content.firstElementChild
}

function renderPoiProps(container, { poi, draftParams, poiIcons, emit }) {
  const isEditing = Boolean(poi)
  const curIcon = isEditing ? (poi.icon || 'default') : (draftParams?.icon || 'default')
  const curColor = isEditing ? (poi.color || getPoiIconColor(curIcon)) : (draftParams?.color || getPoiIconColor(curIcon))
  const curShowIcon = isEditing ? poi.showIcon !== false : draftParams?.showIcon !== false
  const curShowLabel = isEditing ? poi.showLabel !== false : draftParams?.showLabel !== false
  const curFixed = isEditing ? poi.fixed === true : draftParams?.fixed === true

  const head = el('div', 'neo-prop-head')
  const g = icon('poi')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', isEditing ? (poi.label || 'POI') : 'POI'))
  container.appendChild(head)

  const sec = section('基本')

  if (isEditing) {
    const nameIn = document.createElement('input')
    nameIn.type = 'text'
    nameIn.className = 'neo-text-input'
    nameIn.placeholder = '名称'
    nameIn.value = poi.label ?? ''
    nameIn.addEventListener('change', () => {
      emit({ action: 'poi-update', id: poi.id, patch: { label: nameIn.value } })
      nameIn.blur()
    })
    sec.appendChild(row('名称', nameIn))
  }

  // 图标 / 文字 两个独立开关
  const toggleWrap = el('span', 'neo-prop-inline')
  const iconBtn = el('button', `neo-btn${curShowIcon ? ' is-on' : ''}`, '图标')
  iconBtn.type = 'button'
  iconBtn.addEventListener('click', () => {
    if (isEditing) emit({ action: 'poi-update', id: poi.id, patch: { showIcon: !curShowIcon } })
    else emit({ action: 'poi-param', field: 'showIcon', value: !curShowIcon })
    iconBtn.blur()
  })
  const labelBtn = el('button', `neo-btn${curShowLabel ? ' is-on' : ''}`, '文字')
  labelBtn.type = 'button'
  labelBtn.addEventListener('click', () => {
    if (isEditing) emit({ action: 'poi-update', id: poi.id, patch: { showLabel: !curShowLabel } })
    else emit({ action: 'poi-param', field: 'showLabel', value: !curShowLabel })
    labelBtn.blur()
  })
  toggleWrap.append(iconBtn, labelBtn)
  sec.appendChild(row('显示', toggleWrap))

  sec.appendChild(row('颜色', paletteChip(curColor, 'POI 主色', () => emit({ action: 'palette-focus', channel: 'fill' }))))

  const fixedBtn = el('button', `neo-btn${curFixed ? ' is-on' : ''}`, curFixed ? '固定大小 开' : '固定大小 关')
  fixedBtn.type = 'button'
  fixedBtn.addEventListener('click', () => {
    if (isEditing) emit({ action: 'poi-update', id: poi.id, patch: { fixed: !curFixed } })
    else emit({ action: 'poi-param', field: 'fixed', value: !curFixed })
    fixedBtn.blur()
  })
  sec.appendChild(row('缩放', fixedBtn))
  container.appendChild(sec)

  // 范围块管理（仅选中已有 POI 时显示）
  if (isEditing) {
    const aSec = section('范围块')
    if (poi.area?.points) {
      const areaFill = poi.area.fill || derivePoiAreaFill(curColor)
      aSec.appendChild(row('填充', paletteChip(areaFill, '范围填充色', () => emit({ action: 'palette-focus', channel: 'stroke' }))))
      aSec.appendChild(
        row(
          '透明',
          numBox(Math.round((poi.area.opacity ?? 0.82) * 100), { min: 10, max: 100, step: 5, unit: '%' }, (v) =>
            emit({ action: 'poi-update', id: poi.id, patch: { area: { opacity: Math.max(0.1, Math.min(1, v / 100)) } } }),
          ),
        ),
      )
      const actGrid = el('div', 'neo-quick-grid')
      const centerBtn = el('button', 'neo-btn', '居中标注')
      centerBtn.type = 'button'
      centerBtn.addEventListener('click', () => emit({ action: 'poi-center-anchor', id: poi.id }))
      const clearBtn = el('button', 'neo-btn', '清除范围')
      clearBtn.type = 'button'
      clearBtn.addEventListener('click', () => emit({ action: 'poi-update', id: poi.id, patch: { area: null } }))
      actGrid.append(centerBtn, clearBtn)
      aSec.appendChild(actGrid)
    } else {
      const addGrid = el('div', 'neo-quick-grid')
      const blkBtn = el('button', 'neo-btn', '街区填充')
      blkBtn.type = 'button'
      blkBtn.addEventListener('click', () => emit({ action: 'poi-bind-area', id: poi.id, mode: 'block' }))
      const drawBtn = el('button', 'neo-btn', '手绘范围')
      drawBtn.type = 'button'
      drawBtn.addEventListener('click', () => emit({ action: 'poi-bind-area', id: poi.id, mode: 'draw' }))
      addGrid.append(blkBtn, drawBtn)
      aSec.appendChild(addGrid)
    }
    container.appendChild(aSec)
  }

  // 26 内置图标网格 + 自定义 SVG 图标
  const iSec = section('图标库')
  const grid = el('div', 'neo-poi-icon-grid')
  for (const grp of POI_COLOR_GROUPS) {
    for (const id of grp.icons) {
      const spec = POI_ICONS[id]
      if (!spec) continue
      const btn = el('button', `neo-poi-icon-btn${curIcon === id ? ' is-selected' : ''}`)
      btn.type = 'button'
      btn.title = `${spec.name} ${grp.label}`
      btn.setAttribute('aria-label', spec.name)
      const svg = buildMiniIconSvg(spec.path, grp.color)
      if (svg) btn.appendChild(svg)
      btn.addEventListener('click', () => {
        if (isEditing) emit({ action: 'poi-update', id: poi.id, patch: { icon: id } })
        else emit({ action: 'poi-param', field: 'icon', value: id })
        btn.blur()
      })
      grid.appendChild(btn)
    }
  }
  for (const custom of poiIcons ?? []) {
    const cid = `custom:${custom.id}`
    const paths = extractSvgPaths(custom.svg)
    const btn = el('button', `neo-poi-icon-btn${curIcon === cid ? ' is-selected' : ''}`)
    btn.type = 'button'
    btn.title = custom.name || '自定义图标'
    if (paths[0]?.d) {
      const svg = buildMiniIconSvg(paths[0].d, curColor)
      if (svg) btn.appendChild(svg)
    } else {
      btn.textContent = '+'
    }
    btn.addEventListener('click', () => {
      if (isEditing) emit({ action: 'poi-update', id: poi.id, patch: { icon: cid } })
      else emit({ action: 'poi-param', field: 'icon', value: cid })
      btn.blur()
    })
    grid.appendChild(btn)
  }
  iSec.appendChild(grid)

  const importBtn = el('button', 'neo-btn neo-btn--wide', '导入 SVG 图标')
  importBtn.type = 'button'
  const fileIn = document.createElement('input')
  fileIn.type = 'file'
  fileIn.accept = '.svg,image/svg+xml'
  fileIn.hidden = true
  fileIn.addEventListener('change', () => {
    const file = fileIn.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      const svg = typeof reader.result === 'string' ? reader.result : ''
      if (extractSvgPaths(svg).length) {
        emit({ action: 'poi-import-svg', name: file.name.replace(/\.svg$/i, ''), svg, targetPoiId: isEditing ? poi.id : null })
      }
    }
    reader.readAsText(file)
    fileIn.value = ''
  })
  importBtn.addEventListener('click', () => {
    fileIn.click()
    importBtn.blur()
  })
  iSec.append(importBtn, fileIn)
  container.appendChild(iSec)
}

function renderTextProps(container, { note, draftParams, emit }) {
  const isEditing = Boolean(note)
  const curSize = isEditing ? (note.size ?? 28) : (draftParams?.size ?? 28)
  const curSpacing = isEditing ? (note.letterSpacing ?? 0) : (draftParams?.letterSpacing ?? 0)
  const curStrokeW = isEditing ? (note.strokeWidth ?? 3) : (draftParams?.strokeWidth ?? 3)
  const curColor = isEditing ? (note.color ?? '#3C4658') : (draftParams?.color ?? '#3C4658')
  const curStroke = isEditing ? (note.stroke ?? '#FFFFFF') : (draftParams?.stroke ?? '#FFFFFF')
  const curRot = isEditing ? (note.rotation ?? 0) : (draftParams?.rotation ?? 0)
  const curAlign = isEditing ? (note.align ?? 'center') : (draftParams?.align ?? 'center')

  const head = el('div', 'neo-prop-head')
  const g = icon('text')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', '文字'))
  container.appendChild(head)

  const sec = section('排版')

  if (isEditing) {
    const txtIn = document.createElement('input')
    txtIn.type = 'text'
    txtIn.className = 'neo-text-input'
    txtIn.value = note.text ?? ''
    txtIn.placeholder = '文字'
    txtIn.addEventListener('change', () => {
      emit({ action: 'text-update', id: note.id, patch: { text: txtIn.value } })
      txtIn.blur()
    })
    sec.appendChild(row('内容', txtIn))
  }

  sec.appendChild(
    row(
      '字号',
      numBox(curSize, { min: 8, max: 200, step: 2, unit: 'px' }, (v) => {
        if (isEditing) emit({ action: 'text-update', id: note.id, patch: { size: v } })
        else emit({ action: 'text-param', field: 'size', value: v })
      }),
    ),
  )

  sec.appendChild(
    row(
      '字间距',
      numBox(curSpacing, { min: 0, max: 200, step: 2, unit: 'px' }, (v) => {
        if (isEditing) emit({ action: 'text-update', id: note.id, patch: { letterSpacing: v } })
        else emit({ action: 'text-param', field: 'letterSpacing', value: v })
      }),
    ),
  )

  const alignWrap = el('span', 'neo-prop-inline')
  for (const [id, label] of [
    ['left', '左'],
    ['center', '中'],
    ['right', '右'],
  ]) {
    const btn = el('button', `neo-btn${curAlign === id ? ' is-on' : ''}`, label)
    btn.type = 'button'
    btn.addEventListener('click', () => {
      if (isEditing) emit({ action: 'text-update', id: note.id, patch: { align: id } })
      else emit({ action: 'text-param', field: 'align', value: id })
      btn.blur()
    })
    alignWrap.appendChild(btn)
  }
  sec.appendChild(row('对齐', alignWrap))

  sec.appendChild(
    row(
      '旋转',
      numBox(curRot, { min: -180, max: 180, step: 5, unit: '°' }, (v) => {
        if (isEditing) emit({ action: 'text-update', id: note.id, patch: { rotation: v } })
        else emit({ action: 'text-param', field: 'rotation', value: v })
      }),
    ),
  )

  sec.appendChild(row('字色', paletteChip(curColor, '文字颜色', () => emit({ action: 'palette-focus', channel: 'fill' }))))
  sec.appendChild(row('描边', paletteChip(curStroke, '文字描边色', () => emit({ action: 'palette-focus', channel: 'stroke' }))))
  sec.appendChild(
    row(
      '描边宽',
      numBox(curStrokeW, { min: 0, max: 24, step: 0.5, unit: 'px' }, (v) => {
        if (isEditing) emit({ action: 'text-update', id: note.id, patch: { strokeWidth: v } })
        else emit({ action: 'text-param', field: 'strokeWidth', value: v })
      }),
    ),
  )

  container.appendChild(sec)
}

/** 渲染 POI / 纯净文字属性面板（返回 true 表示已接管） */
export function renderAnnotPropsPane(container, data, emit) {
  const { project, selection, toolId, annotInfo } = data
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  const first = entries[0]

  if (entries.length === 1 && first?.kind === 'poi') {
    const poi = (project?.pois ?? []).find((p) => p?.id === first.id)
    if (poi) {
      renderPoiProps(container, { poi, draftParams: annotInfo?.poi, poiIcons: project?.poiIcons, emit })
      return true
    }
  }
  if (entries.length === 1 && first?.kind === 'text') {
    const note = (project?.texts ?? []).find((t) => t?.id === first.id)
    if (note) {
      renderTextProps(container, { note, draftParams: annotInfo?.text, emit })
      return true
    }
  }
  if (toolId === 'poi') {
    renderPoiProps(container, { poi: null, draftParams: annotInfo?.poi, poiIcons: project?.poiIcons, emit })
    return true
  }
  if (toolId === 'text') {
    renderTextProps(container, { note: null, draftParams: annotInfo?.text, emit })
    return true
  }
  return false
}
