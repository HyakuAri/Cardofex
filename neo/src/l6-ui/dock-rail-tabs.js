/**
 * l6-ui 右栏下组同级纯列表标签：「线路」与「车站」（仿 PS 方案 A，零行内密集输入框）
 *
 * - 「线路」：全图逻辑线路列表（色条 + 名称 + 类别）与底部「新建线路」，点击某行即在上方「属性」编辑；
 * - 「车站」：当前待放或选中站体的一维可拖拽积木图层列表，点击某行即在上方「属性」展开该轨道或站台详情。
 */

import { derivePlatformColor, inspectStationSlots } from '../l0-model/catalog.js'
import { icon } from './icons.js'

const PRESET_LABEL = { metro: '地铁', rail: '国铁', air: '航线' }

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * 渲染下组「线路」纯列表面板。
 */
export function renderLinesTab(container, { project, activeLineId, inspectingLineId, emit }) {
  container.textContent = ''
  const lines = Array.isArray(project?.transitLines) ? project.transitLines : []
  const list = el('div', 'neo-slot-list')

  for (const line of lines) {
    const isSel = line.id === inspectingLineId || (!inspectingLineId && line.id === activeLineId)
    const row = el('div', `neo-list-row${isSel ? ' is-selected' : ''}`)

    const bar = el('span', `neo-slot-bar${line.preset === 'rail' ? ' neo-slot-bar--rail' : line.preset === 'air' ? ' neo-slot-bar--air' : ''}`)
    const sw = document.createElement('span')
    const col = line.color || (line.preset === 'rail' ? '#111111' : '#5B8DEF')
    if (line.preset === 'rail') {
      sw.style.background = `repeating-linear-gradient(180deg, ${col} 0 4px, #FFFFFF 4px 8px)`
      bar.style.boxShadow = `inset 0 0 0 1px ${col}`
    } else if (line.preset === 'air') {
      sw.style.background = `repeating-linear-gradient(180deg, ${col} 0 4px, transparent 4px 7px)`
    } else {
      sw.style.background = col
    }
    bar.appendChild(sw)

    const name = el('span', 'neo-list-row__name', line.name || line.id)
    const badge = el('span', 'neo-slot-pill', PRESET_LABEL[line.preset] ?? '地铁')

    const selBtn = el('button', 'neo-icon-btn')
    selBtn.type = 'button'
    selBtn.title = '选中整条线路'
    selBtn.setAttribute('aria-label', '选中整条线路')
    const selG = icon('select')
    if (selG) selBtn.appendChild(selG)
    selBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      emit({ action: 'rail-select-line', lineId: line.id })
      selBtn.blur()
    })

    row.addEventListener('click', () => {
      emit({ action: 'rail-inspect-line', lineId: line.id })
    })
    row.append(bar, name, badge, selBtn)
    list.appendChild(row)
  }

  if (!lines.length) {
    list.appendChild(el('div', 'neo-empty-note', '暂无线路'))
  }

  const addGrid = el('div', 'neo-quick-grid neo-quick-grid--3')
  for (const [preset, label] of [
    ['metro', '新建地铁'],
    ['rail', '新建国铁'],
    ['air', '新建航线'],
  ]) {
    const addBtn = el('button', 'neo-btn', label)
    addBtn.type = 'button'
    addBtn.addEventListener('click', () => {
      emit({ action: 'rail-create-line', preset })
      addBtn.blur()
    })
    addGrid.appendChild(addBtn)
  }

  container.append(list, addGrid)
}

/**
 * 渲染下组「车站」可拖拽积木图层纯列表（零行内输入框，点击行在上方属性区编辑）。
 */
export function renderStationSlotsTab(container, { project, station, unit, draftParams, selectedSlotIndex, emit }) {
  container.textContent = ''
  const isEditing = !!(station && unit)
  const slots = (isEditing ? unit.slots : draftParams?.slots ?? []).map((s) => ({ ...s }))
  const lines = Array.isArray(project?.transitLines) ? project.transitLines : []
  const lineById = new Map(lines.map((l) => [l.id, l]))

  const inspected = inspectStationSlots(slots)

  const warnEl = el('div', 'neo-slot-warn')
  if (!inspected.valid && inspected.errors.length) {
    warnEl.textContent = inspected.errors[0]
    warnEl.hidden = false
  } else {
    warnEl.hidden = true
  }

  function commitSlots(nextSlots, nextFocusIdx) {
    const checked = inspectStationSlots(nextSlots)
    if (!checked.slots.length) {
      warnEl.textContent = '至少保留 1 个轨道或站台图层'
      warnEl.hidden = false
      return
    }
    if (isEditing) {
      emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { slots: checked.slots } })
    } else {
      emit({ action: 'rail-param', field: 'customSlots', value: checked.slots })
    }
    if (Number.isInteger(nextFocusIdx)) {
      emit({ action: 'rail-select-slot', index: Math.max(0, Math.min(checked.slots.length - 1, nextFocusIdx)) })
    }
  }

  const listEl = el('div', 'neo-slot-list')
  let dragFrom = -1

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i]
    const isSel = i === selectedSlotIndex
    const isInvalid = inspected.invalidIndices.has(i)
    const row = el('div', `neo-slot-item neo-slot-item--${s.type}${isSel ? ' is-selected' : ''}${isInvalid ? ' is-invalid' : ''}`)
    row.draggable = true

    const grip = el('span', 'neo-slot-grip')
    const gg = icon('grip')
    if (gg) grip.appendChild(gg)

    const bar = el('span', 'neo-slot-bar')
    if (s.type === 'platform') {
      const lT = i > 0 && slots[i - 1].type === 'track' ? slots[i - 1] : null
      const rT = i + 1 < slots.length && slots[i + 1].type === 'track' ? slots[i + 1] : null
      const lA = lineById.get(lT?.lineId ?? rT?.lineId)
      const lB = lineById.get(rT?.lineId ?? lT?.lineId)
      const sA = document.createElement('span')
      const sB = document.createElement('span')
      sA.style.background = lA?.platformColor || derivePlatformColor(lA?.color || '#64748B')
      sB.style.background = lB?.platformColor || derivePlatformColor(lB?.color || '#64748B')
      bar.append(sA, sB)
      row.append(
        grip,
        bar,
        el('span', 'neo-list-row__name', '站台'),
        el('span', 'neo-list-row__meta', `${s.widthM} m`),
      )
    } else {
      const line = lineById.get(s.lineId)
      const sw = document.createElement('span')
      sw.style.background = line?.color || '#5B8DEF'
      bar.appendChild(sw)

      const lv = s.stacked ? (s.levels?.[0] ?? -1) : (s.level ?? -1)
      const consistTxt = s.consist ? `${s.consist} ` : ''
      row.append(
        grip,
        bar,
        el('span', 'neo-list-row__name', line?.name || s.lineId),
        el('span', 'neo-list-row__meta', `${consistTxt}Z${lv}`),
      )
      if (s.stacked) row.appendChild(el('span', 'neo-slot-pill', '叠岛'))
      if (s.passing) row.appendChild(el('span', 'neo-slot-pill', '越行'))
    }
    if (isInvalid) row.appendChild(el('span', 'neo-slot-pill neo-slot-pill--warn', '非法'))

    const delBtn = el('button', 'neo-slot-del', '×')
    delBtn.type = 'button'
    delBtn.title = '删除图层'
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      const next = slots.map((x) => ({ ...x }))
      next.splice(i, 1)
      commitSlots(next, Math.min(i, next.length - 1))
    })
    row.appendChild(delBtn)

    row.addEventListener('click', () => {
      emit({ action: 'rail-select-slot', index: i })
    })

    row.addEventListener('dragstart', (e) => {
      if (e.target && e.target.tagName === 'BUTTON') {
        e.preventDefault()
        return
      }
      dragFrom = i
      row.classList.add('is-dragging')
      e.dataTransfer.effectAllowed = 'move'
    })
    row.addEventListener('dragend', () => {
      dragFrom = -1
      row.classList.remove('is-dragging')
      for (const ch of listEl.children) ch.classList.remove('is-over-top', 'is-over-bottom')
    })
    row.addEventListener('dragover', (e) => {
      if (dragFrom < 0 || dragFrom === i) return
      e.preventDefault()
      const rect = row.getBoundingClientRect()
      const after = e.clientY > rect.top + rect.height / 2
      row.classList.toggle('is-over-top', !after)
      row.classList.toggle('is-over-bottom', after)
    })
    row.addEventListener('dragleave', () => row.classList.remove('is-over-top', 'is-over-bottom'))
    row.addEventListener('drop', (e) => {
      e.preventDefault()
      row.classList.remove('is-over-top', 'is-over-bottom')
      if (dragFrom < 0 || dragFrom === i) return
      const rect = row.getBoundingClientRect()
      const after = e.clientY > rect.top + rect.height / 2
      const next = slots.map((x) => ({ ...x }))
      const [moved] = next.splice(dragFrom, 1)
      let insertAt = i > dragFrom ? i - 1 : i
      if (after) insertAt += 1
      next.splice(insertAt, 0, moved)
      commitSlots(next, insertAt)
    })

    listEl.appendChild(row)
  }

  const addGrid = el('div', 'neo-quick-grid')
  const addTrackBtn = el('button', 'neo-btn', '添加轨道')
  addTrackBtn.type = 'button'
  addTrackBtn.addEventListener('click', () => {
    const lid = draftParams?.lineId || lines[0]?.id || 'line_1'
    const nonPassingCount = slots.reduce((n, x) => {
      if (x.type !== 'track' || x.lineId !== lid || x.passing) return n
      return n + (x.stacked ? 2 : 1)
    }, 0)
    const next = slots.map((x) => ({ ...x }))
    next.push({
      type: 'track',
      lineId: lid,
      level: draftParams?.level ?? -1,
      ...(nonPassingCount >= 2 ? { passing: true } : {}),
    })
    commitSlots(next, next.length - 1)
  })
  const addPlatBtn = el('button', 'neo-btn', '添加站台')
  addPlatBtn.type = 'button'
  addPlatBtn.addEventListener('click', () => {
    const next = slots.map((x) => ({ ...x }))
    next.push({ type: 'platform', widthM: 8 })
    commitSlots(next, next.length - 1)
  })
  addGrid.append(addTrackBtn, addPlatBtn)
  container.append(listEl, addGrid, warnEl)
}
