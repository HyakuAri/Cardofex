/**
 * l6-ui · 右栏「图层」面板（可展开树 + 严格分离显隐 `visible` 与锁定 `locked`）
 *
 * - 眼睛图标 = 真显隐（修改 `feature.visible`，隐藏后画布不绘制也不可命中）
 * - 锁头图标 = 锁定状态（修改 `feature.locked`，可见但不可选中与修改）
 * - 点击类别前三角可展开查看每条道路 / 地块，单行可单独开关显隐与锁定，点行名即选中该要素。
 * - 大图截断上限 80 条/类，保持交互零卡顿。
 */

import { REGION_BASE_TYPES, ROAD_CATEGORIES } from '../l0-model/catalog.js'
import { icon } from './icons.js'

const ROAD_BY_ID = new Map(ROAD_CATEGORIES.map((c) => [c.id, c]))
const MAX_VISIBLE_ROWS = 80

const LAYER_GROUPS = [
  { kind: 'basemap', label: '底图', array: 'basemaps' },
  { kind: 'road', label: '道路', array: 'roads' },
  { kind: 'region', label: '地块', array: 'regions' },
  { kind: 'station', label: '车站', array: 'stations' },
  { kind: 'rail', label: '轨道', array: 'rails' },
  { kind: 'poi', label: 'POI', array: 'pois' },
  { kind: 'text', label: '文字', array: 'texts' },
]

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function itemSwatchColor(kind, item, lineById) {
  if (kind === 'road') return item?.style?.fill ?? '#FFFFFF'
  if (kind === 'region') return item?.fill ?? REGION_BASE_TYPES[item?.type]?.fill ?? '#F1F3F9'
  if (kind === 'rail') {
    const line = item?.lineId ? lineById?.get(item.lineId) : null
    return line?.color ?? item?.style?.fill ?? '#4A5F70'
  }
  if (kind === 'station') {
    const firstTrack = item?.units?.[0]?.slots?.find((s) => s.type === 'track')
    const line = firstTrack?.lineId ? lineById?.get(firstTrack.lineId) : null
    return line?.color ?? '#64748B'
  }
  if (kind === 'basemap') return item?.placement === 'top' ? '#F59E0B' : '#64748B'
  if (kind === 'poi') return item?.color ?? '#8A94A6'
  return item?.color ?? '#CCCCCC'
}

function itemSubLabel(kind, item, lineById) {
  if (kind === 'road') {
    const cat = ROAD_BY_ID.get(item?.category)?.name ?? ''
    return cat || item.id
  }
  if (kind === 'region') {
    return REGION_BASE_TYPES[item?.type]?.name ?? '地块'
  }
  if (kind === 'rail') {
    const line = item?.lineId ? lineById?.get(item.lineId) : null
    if (line?.name) return line.name
    return item?.preset === 'metro' ? '地铁' : item?.preset === 'air' ? '航线' : '国铁'
  }
  if (kind === 'station') {
    const units = item?.units ?? []
    if (units.length && units.every((u) => u.kind === 'depot')) return '停车场'
    return units.length > 1 ? `${units.length} 站体` : '车站'
  }
  if (kind === 'basemap') return item?.placement === 'top' ? '置顶' : '置底'
  if (kind === 'text') return item?.text?.slice(0, 12) || item.id
  return item?.label || item?.name || item.id
}

/**
 * 创建有状态的图层树渲染器（保持用户展开/折叠状态）。
 * @param {HTMLElement} container
 * @param {(payload:object)=>void} emit
 */
export function createLayersPanel(container, emit) {
  const expanded = new Set(['road', 'region'])

  function render(project, selection) {
    container.textContent = ''
    const selectedIds = new Set((selection?.paths?.groups ?? selection?.entries ?? []).map((e) => `${e.kind}:${e.id}`))
    const lineById = new Map((project?.transitLines ?? []).map((l) => [l.id, l]))

    for (const group of LAYER_GROUPS) {
      const items = Array.isArray(project?.[group.array]) ? project[group.array] : []
      const allHidden = items.length > 0 && items.every((it) => it?.visible === false)
      const allLocked = items.length > 0 && items.every((it) => it?.locked === true)
      const isOpen = expanded.has(group.kind)

      const head = el('div', `neo-layer-row neo-layer-row--group${allHidden ? ' is-hidden' : ''}`)

      const chev = el('button', 'neo-layer-chev')
      chev.type = 'button'
      chev.title = isOpen ? '收起' : '展开'
      chev.disabled = items.length === 0
      const cg = icon(isOpen && items.length ? 'chevron-down' : 'chevron-right')
      if (cg) chev.appendChild(cg)
      chev.addEventListener('click', () => {
        if (expanded.has(group.kind)) expanded.delete(group.kind)
        else expanded.add(group.kind)
        render(project, selection)
        chev.blur()
      })

      const eye = el('button', `neo-layer-icon${allHidden ? ' is-off' : ''}`)
      eye.type = 'button'
      eye.title = allHidden ? `显示全部${group.label}` : `隐藏全部${group.label}`
      eye.setAttribute('aria-label', eye.title)
      const eg = icon(allHidden ? 'eye-off' : 'eye')
      if (eg) eye.appendChild(eg)
      eye.addEventListener('click', () => {
        emit({ action: 'toggle-category-visible', kind: group.kind, visible: allHidden })
        eye.blur()
      })

      const lock = el('button', `neo-layer-icon${allLocked ? ' is-locked' : ''}`)
      lock.type = 'button'
      lock.title = allLocked ? `解锁全部${group.label}` : `锁定全部${group.label}`
      lock.setAttribute('aria-label', lock.title)
      const lg = icon(allLocked ? 'lock' : 'unlock')
      if (lg) lock.appendChild(lg)
      lock.addEventListener('click', () => {
        emit({ action: 'toggle-category-locked', kind: group.kind, locked: !allLocked })
        lock.blur()
      })

      head.append(
        chev,
        eye,
        lock,
        el('span', 'neo-layer-name', group.label),
        el('span', 'neo-layer-count', String(items.length)),
      )
      container.appendChild(head)

      if (!isOpen || !items.length) continue

      const list = el('div', 'neo-layer-children')
      const limit = Math.min(items.length, MAX_VISIBLE_ROWS)
      for (let i = 0; i < limit; i++) {
        const item = items[i]
        if (!item?.id) continue
        const hidden = item.visible === false
        const locked = item.locked === true
        const isSel = selectedIds.has(`${group.kind}:${item.id}`)
        const row = el(
          'div',
          `neo-layer-item${hidden ? ' is-hidden' : ''}${locked ? ' is-locked' : ''}${isSel ? ' is-selected' : ''}`,
        )

        const iEye = el('button', `neo-layer-icon${hidden ? ' is-off' : ''}`)
        iEye.type = 'button'
        iEye.title = hidden ? '显示' : '隐藏'
        const ieg = icon(hidden ? 'eye-off' : 'eye')
        if (ieg) iEye.appendChild(ieg)
        iEye.addEventListener('click', (e) => {
          e.stopPropagation()
          emit({ action: 'toggle-feature-visible', kind: group.kind, id: item.id, visible: hidden })
          iEye.blur()
        })

        const iLock = el('button', `neo-layer-icon${locked ? ' is-locked' : ''}`)
        iLock.type = 'button'
        iLock.title = locked ? '解锁' : '锁定'
        const ilg = icon(locked ? 'lock' : 'unlock')
        if (ilg) iLock.appendChild(ilg)
        iLock.addEventListener('click', (e) => {
          e.stopPropagation()
          emit({ action: 'toggle-feature-locked', kind: group.kind, id: item.id, locked: !locked })
          iLock.blur()
        })

        const dot = el('span', 'neo-layer-dot')
        dot.style.background = itemSwatchColor(group.kind, item, lineById)

        const primaryText =
          group.kind === 'basemap'
            ? item.originalName || item.id
            : (group.kind === 'road' || group.kind === 'region' || group.kind === 'station' || group.kind === 'rail') && item.name
              ? item.name
              : item.id
        const label = el('span', 'neo-layer-item__label', primaryText)
        const meta = el('span', 'neo-layer-item__meta', itemSubLabel(group.kind, item, lineById))

        row.addEventListener('click', () => {
          if (group.kind === 'basemap') {
            emit({ action: 'basemap-select', id: item.id })
          } else if (!hidden && !locked) {
            emit({ action: 'select-feature', kind: group.kind, id: item.id })
          }
        })

        row.append(iEye, iLock, dot, label, meta)
        list.appendChild(row)
      }
      if (items.length > MAX_VISIBLE_ROWS) {
        list.appendChild(el('div', 'neo-layer-more', `仅展示前 ${MAX_VISIBLE_ROWS} 项，共 ${items.length} 项`))
      }
      container.appendChild(list)
    }
  }

  return { render }
}
