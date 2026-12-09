/**
 * l6-ui 右栏上组「属性」轨交检查器（仿 PS Master-Detail：零密集挤行、颜色统一走右上角色板）
 *
 * 呈现规则：
 * - 选中逻辑线路（在下组「线路」标签点选）：编辑线名、类别、颜色（联动色板）、线宽/航线虚线；
 * - 车站工具或选择工具选中车站：
 *   - 固定显示：模板 / 站名 / 默认编组 / 半径（+ 拉直）；
 *   - 随下组「车站」图层列表选中行展开：
 *     - 轨道行：线路名 / 编组预设 / 长度 m / 层高 z / 越行线；
 *     - 站台行：宽度 m；
 * - 选中通道：口名 / 宽度 / 切分；
 * - 选中轨道：归属线路 / 只读股道 / 层高 z。
 */

import { STATION_PRESETS, buildSlotsFromPreset, inspectStationSlots, stationConsist } from '../l0-model/catalog.js'
import { icon } from './icons.js'

const CONSIST_CHOICES = [
  { id: '4B', label: '4B' },
  { id: '6B', label: '6B' },
  { id: '8B', label: '8B' },
  { id: '6A', label: '6A' },
  { id: '8A', label: '8A' },
  { id: 'cr8', label: '国铁8编' },
  { id: 'cr16', label: '国铁16编' },
]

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

/** 统一走右上角 PS 调色板的只读联动色块按钮（零系统 color 弹窗） */
function paletteChip(hex, label, onFocus) {
  const btn = el('button', 'neo-swatch-btn')
  btn.type = 'button'
  btn.title = label
  const dot = el('span', 'neo-swatch-btn__dot')
  dot.style.background = hex || '#5B8DEF'
  const txt = el('span', 'neo-swatch-btn__hex', String(hex || '#5B8DEF').toUpperCase())
  btn.append(dot, txt)
  btn.addEventListener('click', () => {
    onFocus()
    btn.blur()
  })
  return btn
}

function renderTransitLineProps(container, line, linesCount, emit) {
  const head = el('div', 'neo-prop-head')
  const g = icon('rail')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', line.name || '线路'))
  container.appendChild(head)

  const sec = section('线路')

  const nameIn = document.createElement('input')
  nameIn.type = 'text'
  nameIn.className = 'neo-text-input'
  nameIn.value = line.name ?? ''
  nameIn.placeholder = '线路名称'
  nameIn.addEventListener('change', () => {
    const next = nameIn.value.trim()
    if (next) emit({ action: 'rail-update-line', spec: { ...line, name: next } })
    nameIn.blur()
  })
  sec.appendChild(row('名称', nameIn))

  const presetSel = el('select', 'neo-select neo-select--full')
  for (const [id, label] of [
    ['metro', '地铁'],
    ['rail', '国铁'],
    ['air', '航线'],
  ]) {
    const opt = document.createElement('option')
    opt.value = id
    opt.textContent = label
    if (line.preset === id) opt.selected = true
    presetSel.appendChild(opt)
  }
  presetSel.addEventListener('change', () => {
    const nextPreset = presetSel.value
    const nextSpec = { ...line, preset: nextPreset }
    if (nextPreset === 'rail') {
      if (!line.width || line.width < 5) nextSpec.width = 6
      if (line.preset === 'metro' && String(line.color || '').toUpperCase() === '#E53935') nextSpec.color = '#111111'
    } else if (nextPreset === 'air') {
      nextSpec.dash = Array.isArray(line.dash) && line.dash.length ? line.dash : [12, 8]
      if (!line.width || line.width === 6) nextSpec.width = 4
    } else if (nextPreset === 'metro') {
      if (line.width === 6) nextSpec.width = 4
    }
    emit({ action: 'rail-update-line', spec: nextSpec })
    presetSel.blur()
  })
  sec.appendChild(row('类别', presetSel))

  sec.appendChild(row('颜色', paletteChip(line.color, '线路颜色', () => emit({ action: 'palette-focus', channel: 'fill' }))))
  sec.appendChild(
    row(
      '线宽',
      numBox(line.width ?? 4, { min: 1, max: 24, step: 0.5, unit: 'px' }, (v) =>
        emit({ action: 'rail-update-line', spec: { ...line, width: v } }),
      ),
    ),
  )

  if (line.preset === 'air') {
    const dLen = Math.max(1, Math.round(Number(line.dash?.[0]) || 12))
    const dGap = Math.max(1, Math.round(Number(line.dash?.[1] ?? dLen) || 8))
    const dWrap = el('span', 'neo-prop-inline')
    dWrap.append(
      el('span', 'neo-options__label', '长'),
      numBox(dLen, { min: 1, max: 64, step: 1 }, (v) => emit({ action: 'rail-update-line', spec: { ...line, dash: [Math.max(1, Math.round(v)), dGap] } })),
      el('span', 'neo-options__label', '距'),
      numBox(dGap, { min: 1, max: 64, step: 1 }, (v) => emit({ action: 'rail-update-line', spec: { ...line, dash: [dLen, Math.max(1, Math.round(v))] } })),
    )
    sec.appendChild(row('虚线', dWrap))
  }

  if (linesCount > 1) {
    const delBtn = el('button', 'neo-btn neo-btn--wide', '删除线路')
    delBtn.type = 'button'
    delBtn.addEventListener('click', () => emit({ action: 'rail-delete-line', lineId: line.id }))
    sec.appendChild(delBtn)
  }
  container.appendChild(sec)
}

function renderStationProps(container, { station, unit, draftParams, lines, selectedSlotIndex, emit }) {
  const isEditing = !!(station && unit)
  const slots = (isEditing ? unit.slots : draftParams?.slots ?? []).map((s) => ({ ...s }))
  const curKind = isEditing ? (unit.kind === 'depot' ? 'depot' : 'station') : (draftParams?.stationKind === 'depot' ? 'depot' : 'station')
  const inspected = inspectStationSlots(slots)

  const head = el('div', 'neo-prop-head')
  const g = icon('station')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', isEditing ? (station.name || station.id) : (curKind === 'depot' ? '停车场' : '车站')))
  container.appendChild(head)

  const warnEl = el('div', 'neo-slot-warn')
  if (!inspected.valid && inspected.errors.length) {
    warnEl.textContent = inspected.errors[0]
    warnEl.hidden = false
  } else {
    warnEl.hidden = true
  }

  function commitSlots(nextSlots, extraKind) {
    const checked = inspectStationSlots(nextSlots)
    if (!checked.slots.length) {
      warnEl.textContent = '至少保留 1 个轨道或站台图层'
      warnEl.hidden = false
      return
    }
    if (isEditing) {
      const patch = { slots: checked.slots, ...(extraKind ? { kind: extraKind } : {}) }
      emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch })
    } else {
      if (extraKind) emit({ action: 'rail-param', field: 'stationKind', value: extraKind })
      emit({ action: 'rail-param', field: 'customSlots', value: checked.slots })
    }
  }

  // ① 固定显示区：类型 / 模板 / 站名 / 默认编组 / 半径
  const fixedSec = section(curKind === 'depot' ? '停车场' : '车站')

  const kindWrap = el('span', 'neo-prop-inline')
  for (const [kid, klabel] of [
    ['station', '车站'],
    ['depot', '停车场'],
  ]) {
    const kBtn = el('button', `neo-btn${curKind === kid ? ' is-on' : ''}`, klabel)
    kBtn.type = 'button'
    kBtn.addEventListener('click', () => {
      if (curKind === kid) return
      if (isEditing) emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { kind: kid } })
      else emit({ action: 'rail-param', field: 'stationKind', value: kid })
      kBtn.blur()
    })
    kindWrap.appendChild(kBtn)
  }
  fixedSec.appendChild(row('类型', kindWrap))

  const presetSel = el('select', 'neo-select neo-select--full')
  presetSel.setAttribute('aria-label', '站体模板')
  const blankOpt = document.createElement('option')
  blankOpt.value = ''
  blankOpt.textContent = '套用模板'
  presetSel.appendChild(blankOpt)
  for (const p of STATION_PRESETS) {
    const opt = document.createElement('option')
    opt.value = p.id
    opt.textContent = p.name
    presetSel.appendChild(opt)
  }
  presetSel.addEventListener('change', () => {
    const pid = presetSel.value
    if (!pid) return
    const lid = draftParams?.lineId || lines.find((l) => l.preset !== 'air')?.id || 'line_1'
    const curLine = lines.find((l) => l.id === lid)
    const other =
      lines.find((l) => l.preset === curLine?.preset && l.id !== lid)?.id ??
      lines.find((l) => l.preset !== 'air' && l.id !== lid)?.id ??
      lid
    const nextKind = pid === 'depot' ? 'depot' : 'station'
    const lv = pid === 'cr-2p4t' || curLine?.preset === 'rail' ? 0 : (draftParams?.level ?? -1)
    commitSlots(buildSlotsFromPreset(pid, { lineId: lid, line2Id: other, level: lv }), nextKind)
    presetSel.value = ''
    presetSel.blur()
  })
  fixedSec.appendChild(row('模板', presetSel))

  const nameIn = document.createElement('input')
  nameIn.type = 'text'
  nameIn.className = 'neo-text-input'
  nameIn.placeholder = '站名'
  nameIn.value = isEditing ? (station.name ?? '') : (draftParams?.stationName ?? '')
  nameIn.addEventListener('change', () => {
    if (isEditing) emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { stationName: nameIn.value } })
    else emit({ action: 'rail-param', field: 'stationName', value: nameIn.value })
    nameIn.blur()
  })
  fixedSec.appendChild(row('站名', nameIn))

  const lenWrap = el('span', 'neo-prop-inline')
  const consistSel = el('select', 'neo-select')
  const curConsist = isEditing ? (unit.consist || '6B') : (draftParams?.consist || '6B')
  for (const c of CONSIST_CHOICES) {
    const opt = document.createElement('option')
    opt.value = c.id
    opt.textContent = c.label
    if (c.id === curConsist) opt.selected = true
    consistSel.appendChild(opt)
  }
  consistSel.addEventListener('change', () => {
    if (isEditing) emit({ action: 'rail-update-unit-consist', stationId: station.id, unitId: unit.id, consist: consistSel.value })
    else emit({ action: 'rail-param', field: 'consist', value: consistSel.value })
    consistSel.blur()
  })
  const curLen = isEditing ? unit.lengthM : (draftParams?.lengthM ?? 120)
  lenWrap.append(
    consistSel,
    numBox(curLen, { min: 20, max: 1200, step: 10, unit: 'm' }, (v) => {
      if (isEditing) emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { lengthM: v } })
      else emit({ action: 'rail-param', field: 'lengthM', value: v })
    }),
  )
  fixedSec.appendChild(row('默认编组', lenWrap))

  const rWrap = el('span', 'neo-prop-inline')
  const curR = isEditing ? (unit.curveRadiusM || 0) : (draftParams?.curveRadiusM || 0)
  const straightBtn = el('button', 'neo-btn', '拉直')
  straightBtn.type = 'button'
  straightBtn.addEventListener('click', () => {
    if (isEditing) emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { curveRadiusM: 0 } })
    else emit({ action: 'rail-param', field: 'curveRadiusM', value: 0 })
    straightBtn.blur()
  })
  rWrap.append(
    numBox(curR, { min: -50000, max: 50000, step: 50, unit: 'm' }, (v) => {
      if (isEditing) emit({ action: 'rail-update-unit', stationId: station.id, unitId: unit.id, patch: { curveRadiusM: v } })
      else emit({ action: 'rail-param', field: 'curveRadiusM', value: v })
    }),
    straightBtn,
  )
  fixedSec.appendChild(row('半径', rWrap))
  if (isEditing) {
    const delBtn = el('button', 'neo-btn neo-btn--wide', curKind === 'depot' ? '删除停车场' : '删除车站')
    delBtn.type = 'button'
    delBtn.addEventListener('click', () =>
      emit({ action: 'rail-delete-entity', target: { kind: 'unit', stationId: station.id, id: unit.id } }),
    )
    fixedSec.appendChild(delBtn)
  }
  container.appendChild(fixedSec)

  // ② 当前选中槽位详情（由下组「车站」列表点击驱动）
  const idx = Number.isInteger(selectedSlotIndex) && selectedSlotIndex >= 0 && selectedSlotIndex < slots.length ? selectedSlotIndex : -1
  if (idx >= 0) {
    const s = slots[idx]
    if (s.type === 'platform') {
      const pSec = section('选中站台')
      pSec.appendChild(
        row(
          '宽度',
          numBox(s.widthM, { min: 1, max: 60, step: 1, unit: 'm' }, (v) => {
            const next = slots.map((x) => ({ ...x }))
            next[idx] = { type: 'platform', widthM: Math.max(1, v) }
            commitSlots(next)
          }),
        ),
      )
      pSec.appendChild(warnEl)
      container.appendChild(pSec)
    } else {
      const tSec = section('选中轨道')
      const lnSel = el('select', 'neo-select neo-select--full')
      for (const l of lines.filter((x) => x.preset !== 'air')) {
        const opt = document.createElement('option')
        opt.value = l.id
        opt.textContent = l.name
        if (l.id === s.lineId) opt.selected = true
        lnSel.appendChild(opt)
      }
      lnSel.addEventListener('change', () => {
        const newLid = lnSel.value
        const next = slots.map((x) => ({ ...x }))
        const copy = { ...next[idx], lineId: newLid }
        if (copy.passing) {
          const otherNonPass = next.reduce((n, x, j) => {
            if (j === idx || x.type !== 'track' || x.lineId !== newLid || x.passing) return n
            return n + (x.stacked ? 2 : 1)
          }, 0)
          if (otherNonPass < 2) delete copy.passing
        }
        next[idx] = copy
        commitSlots(next)
      })
      tSec.appendChild(row('线路', lnSel))

      const csSel = el('select', 'neo-select neo-select--full')
      const defOpt = document.createElement('option')
      defOpt.value = ''
      defOpt.textContent = '跟随默认编组'
      csSel.appendChild(defOpt)
      for (const c of CONSIST_CHOICES) {
        const opt = document.createElement('option')
        opt.value = c.id
        opt.textContent = c.label
        if (s.consist === c.id) opt.selected = true
        csSel.appendChild(opt)
      }
      csSel.addEventListener('change', () => {
        const next = slots.map((x) => ({ ...x }))
        const copy = { ...next[idx] }
        if (csSel.value) {
          copy.consist = csSel.value
          copy.lengthM = stationConsist(csSel.value).lengthM
        } else {
          delete copy.consist
          delete copy.lengthM
        }
        next[idx] = copy
        commitSlots(next)
      })
      tSec.appendChild(row('编组预设', csSel))

      const slotLen = Number.isFinite(Number(s.lengthM)) ? Number(s.lengthM) : curLen
      tSec.appendChild(
        row(
          '长度',
          numBox(slotLen, { min: 20, max: 1200, step: 10, unit: 'm' }, (v) => {
            const next = slots.map((x) => ({ ...x }))
            next[idx] = { ...next[idx], consist: 'custom', lengthM: Math.max(20, Math.min(1200, v)) }
            commitSlots(next)
          }),
        ),
      )

      const lv = s.stacked ? (s.levels?.[0] ?? -1) : (s.level ?? -1)
      tSec.appendChild(
        row(
          '层高',
          numBox(lv, { min: -99, max: 99, step: 1, unit: 'z' }, (v) => {
            const next = slots.map((x) => ({ ...x }))
            const iv = Math.trunc(v)
            next[idx] = next[idx].stacked ? { ...next[idx], levels: [iv, iv - 1] } : { ...next[idx], level: iv }
            commitSlots(next)
          }),
        ),
      )

      if (!s.stacked) {
        const passBtn = el('button', `neo-btn${s.passing ? ' is-on' : ''}`, s.passing ? '越行线' : '停站正线')
        passBtn.type = 'button'
        passBtn.addEventListener('click', () => {
          const next = slots.map((x) => ({ ...x }))
          const copy = { ...next[idx] }
          if (copy.passing) delete copy.passing
          else copy.passing = true
          next[idx] = copy
          commitSlots(next)
        })
        tSec.appendChild(row('性质', passBtn))
      }
      tSec.appendChild(warnEl)
      container.appendChild(tSec)
    }
  }
}

function renderPassageProps(container, station, passage, emit) {
  const head = el('div', 'neo-prop-head')
  const g = icon('passage')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', passage.kind === 'transfer' ? '换乘通道' : '出入口通道'))
  container.appendChild(head)

  const sec = section('通道')
  const bothAttached = !!(passage.attach?.start && passage.attach?.end)
  const nameIn = document.createElement('input')
  nameIn.type = 'text'
  nameIn.className = 'neo-text-input'
  nameIn.placeholder = bothAttached ? '' : '编号'
  nameIn.value = passage.name ?? ''
  nameIn.addEventListener('change', () => {
    emit({ action: 'rail-update-passage', stationId: station.id, passageId: passage.id, patch: { name: nameIn.value } })
    nameIn.blur()
  })
  sec.appendChild(row('口名', nameIn))
  sec.appendChild(
    row(
      '宽度',
      numBox(passage.widthM, { min: 2, max: 40, step: 1, unit: 'm' }, (v) =>
        emit({ action: 'rail-update-passage', stationId: station.id, passageId: passage.id, patch: { widthM: v } }),
      ),
    ),
  )
  if (passage.kind === 'transfer') {
    sec.appendChild(
      row(
        '切分',
        numBox(Math.round((passage.splitRatio ?? 0.5) * 100), { min: 10, max: 90, step: 5, unit: '%' }, (v) =>
          emit({ action: 'rail-update-passage', stationId: station.id, passageId: passage.id, patch: { splitRatio: v / 100 } }),
        ),
      ),
    )
  }
  const delBtn = el('button', 'neo-btn neo-btn--wide', '删除通道')
  delBtn.type = 'button'
  delBtn.addEventListener('click', () => emit({ action: 'rail-delete-entity', target: { kind: 'passage', stationId: station.id, id: passage.id } }))
  sec.appendChild(delBtn)
  container.appendChild(sec)
}

function renderRailFeatureProps(container, rail, lines, emit) {
  const line = rail.lineId ? lines.find((l) => l.id === rail.lineId) : null
  const isAir = (line?.preset ?? rail.preset) === 'air'
  const head = el('div', 'neo-prop-head')
  const g = icon('rail')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', rail.name || line?.name || rail.id))
  container.appendChild(head)

  const sec = section(isAir ? '航线' : '轨道')

  const nameIn = document.createElement('input')
  nameIn.type = 'text'
  nameIn.className = 'neo-text-input'
  nameIn.placeholder = '名称'
  nameIn.value = rail.name ?? ''
  nameIn.addEventListener('change', () => {
    emit({ action: 'rail-update-rail', railId: rail.id, patch: { name: nameIn.value } })
    nameIn.blur()
  })
  sec.appendChild(row('名称', nameIn))

  if (lines.length) {
    const sel = el('select', 'neo-select neo-select--full')
    for (const l of lines) {
      const opt = document.createElement('option')
      opt.value = l.id
      opt.textContent = l.name
      if (l.id === rail.lineId) opt.selected = true
      sel.appendChild(opt)
    }
    sel.addEventListener('change', () => {
      emit({ action: 'rail-update-rail', railId: rail.id, patch: { lineId: sel.value } })
      sel.blur()
    })
    sec.appendChild(row('线路', sel))
  }
  if (!isAir) {
    sec.appendChild(row('股道', el('span', 'neo-kv__v', rail.tracks === 1 ? '单线' : '双线')))
    if (rail.tracks === 2) {
      sec.appendChild(
        row(
          '间距',
          numBox(rail.spacing || 4.5, { min: 1, max: 40, step: 0.5, unit: 'm' }, (v) =>
            emit({ action: 'rail-update-rail', railId: rail.id, patch: { spacing: v } }),
          ),
        ),
      )
    }
  }
  sec.appendChild(
    row(
      '层高',
      numBox(rail.level ?? 0, { min: -99, max: 99, step: 1, unit: 'z' }, (v) =>
        emit({ action: 'rail-update-rail', railId: rail.id, patch: { level: Math.trunc(v) } }),
      ),
    ),
  )
  if (line) {
    const styleBtn = el('button', 'neo-btn neo-btn--wide', '编辑线路样式')
    styleBtn.type = 'button'
    styleBtn.addEventListener('click', () => emit({ action: 'rail-inspect-line', lineId: line.id }))
    sec.appendChild(styleBtn)
  }
  container.appendChild(sec)
}

/**
 * 渲染轨交与站体属性（由 `dock-props.js` 调用，返回 `true` 表示接管）。
 */
export function renderRailPropsPane(container, data, emit) {
  const { project, selection, toolId, railInfo } = data
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  const lines = Array.isArray(project?.transitLines) ? project.transitLines : []
  const first = entries[0]

  // ① 下组「线路」标签点中了某条逻辑线路 → 在属性区直接编辑该逻辑线路
  if (railInfo?.inspectingLineId) {
    const line = lines.find((l) => l.id === railInfo.inspectingLineId)
    if (line) {
      renderTransitLineProps(container, line, lines.length, emit)
      return true
    }
  }

  // ② 选择工具选中了通道 / 站体 / 车站 / 轨道
  const railSub = railInfo?.railSub
  if (railSub?.kind === 'passage') {
    const st = (project?.stations ?? []).find((s) => s.id === railSub.stationId)
    const psg = (st?.passages ?? []).find((p) => p.id === railSub.id)
    if (st && psg) {
      renderPassageProps(container, st, psg, emit)
      return true
    }
  }
  if (railSub?.kind === 'unit') {
    const st = (project?.stations ?? []).find((s) => s.id === railSub.stationId)
    const u = (st?.units ?? []).find((x) => x.id === railSub.id)
    if (st && u) {
      renderStationProps(container, {
        station: st,
        unit: u,
        draftParams: railInfo?.params,
        lines,
        selectedSlotIndex: railInfo?.selectedSlotIndex,
        emit,
      })
      return true
    }
  }
  if (entries.length === 1 && first?.kind === 'station') {
    const st = (project?.stations ?? []).find((s) => s.id === first.id)
    if (st?.units?.[0]) {
      renderStationProps(container, {
        station: st,
        unit: st.units[0],
        draftParams: railInfo?.params,
        lines,
        selectedSlotIndex: railInfo?.selectedSlotIndex,
        emit,
      })
      return true
    }
  }
  if (entries.length === 1 && first?.kind === 'rail') {
    const rail = (project?.rails ?? []).find((r) => r.id === first.id)
    if (rail) {
      renderRailFeatureProps(container, rail, lines, emit)
      return true
    }
  }

  // ③ 激活「车站工具」→ 显示待放站体固定区 + 当前选中槽位详情
  if (toolId === 'station') {
    renderStationProps(container, {
      station: null,
      unit: null,
      draftParams: railInfo?.params,
      lines,
      selectedSlotIndex: railInfo?.selectedSlotIndex,
      emit,
    })
    return true
  }
  return false
}
