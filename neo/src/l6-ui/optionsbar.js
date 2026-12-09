/**
 * l6-ui 选项栏（仿 PS 顶部工具参数条）
 *
 * 按当前激活工具装载参数控件：
 * - 选择工具：4 布尔选区模式图标 + 可选过滤快捷开关
 * - 钢笔工具：道路等级 + 路面填充色块 + 描边色块 + 车道数 + 隔离带开关/px + 单行开关 + 层级
 * - 地块工具：4 布尔模式图标 + 3 基础地形色块（严格保持 `.neo-swatch` = land/green/water）
 *   + 自定义区划按钮与行内描边/虚线/填充透明度控件
 */

import { TOOL_LABEL, toolOptions } from './commands.js'
import { icon } from './icons.js'

const ZOOM_PRESETS = [10, 20, 50, 100, 200, 400]

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * @param {{mount: HTMLElement, bus: {emit:(type:string, payload:object)=>number}}} options
 */
export function createOptionsbar({ mount, bus }) {
  if (!mount) throw new Error('[optionsbar] 需要 mount')
  if (!bus) throw new Error('[optionsbar] 需要 bus')

  const toolBox = element('span', 'neo-options__tool')
  const toolIconSlot = element('span', '')
  const title = element('span', 'neo-options__title', '')
  toolBox.append(toolIconSlot, title)

  const sep0 = element('span', 'neo-options__sep')

  const snapButton = element('button', 'neo-btn', '吸附 开')
  snapButton.type = 'button'
  snapButton.dataset.action = 'toggle-snap'
  snapButton.title = '切换吸附'
  snapButton.addEventListener('click', () => {
    bus.emit('action', { action: 'toggle-snap' })
    snapButton.blur()
  })

  const spacer = element('span', 'neo-options__spacer')

  const gridButton = element('button', 'neo-btn')
  gridButton.type = 'button'
  gridButton.dataset.action = 'toggle-grid'
  gridButton.title = '切换参考网格'
  const gridGlyph = icon('grid')
  if (gridGlyph) gridButton.appendChild(gridGlyph)
  gridButton.appendChild(element('span', '', '网格'))
  gridButton.addEventListener('click', () => {
    bus.emit('action', { action: 'toggle-grid' })
    gridButton.blur()
  })

  const rulerButton = element('button', 'neo-btn')
  rulerButton.type = 'button'
  rulerButton.dataset.action = 'toggle-rulers'
  rulerButton.title = '切换标尺'
  const rulerGlyph = icon('ruler')
  if (rulerGlyph) rulerButton.appendChild(rulerGlyph)
  rulerButton.appendChild(element('span', '', '标尺'))
  rulerButton.addEventListener('click', () => {
    bus.emit('action', { action: 'toggle-rulers' })
    rulerButton.blur()
  })

  const sepZoom = element('span', 'neo-options__sep')
  const zoomLabel = element('span', 'neo-options__label', '缩放')
  const zoomSelect = element('select', 'neo-select')
  zoomSelect.setAttribute('aria-label', '缩放预设')
  const customOpt = document.createElement('option')
  customOpt.value = ''
  customOpt.textContent = '100%'
  zoomSelect.appendChild(customOpt)
  for (const pct of ZOOM_PRESETS) {
    const opt = document.createElement('option')
    opt.value = String(pct)
    opt.textContent = `${pct}%`
    zoomSelect.appendChild(opt)
  }
  zoomSelect.addEventListener('change', () => {
    const v = Number(zoomSelect.value)
    if (v > 0) bus.emit('action', { action: 'zoom-set', value: v })
    zoomSelect.blur()
  })

  const fitButton = element('button', 'neo-btn', '适合画面')
  fitButton.type = 'button'
  fitButton.dataset.action = 'fit'
  fitButton.addEventListener('click', () => {
    bus.emit('action', { action: 'fit' })
    fitButton.blur()
  })

  mount.append(toolBox, sep0, snapButton, spacer, gridButton, rulerButton, sepZoom, zoomLabel, zoomSelect, fitButton)

  let currentTool = ''
  /** @type {Map<string, {spec:object, nodes:HTMLElement[], refs?:object}>} */
  const controls = new Map()

  function clearToolOptions() {
    for (const node of mount.querySelectorAll('[data-param]')) node.remove()
    for (const node of mount.querySelectorAll('[data-param-sep]')) node.remove()
    controls.clear()
  }

  function renderModeGroup(spec, anchor) {
    const group = element('div', 'neo-mode-group')
    group.dataset.param = spec.id
    const buttons = []
    for (const choice of spec.choices ?? []) {
      const btn = element('button', 'neo-mode-btn')
      btn.type = 'button'
      btn.dataset.value = choice.id
      btn.title = choice.label
      btn.setAttribute('aria-label', choice.label)
      const g = icon(choice.icon)
      if (g) btn.appendChild(g)
      btn.addEventListener('click', () => {
        bus.emit('action', { action: spec.action, value: choice.id })
        btn.blur()
      })
      group.appendChild(btn)
      buttons.push(btn)
    }
    anchor.after(group)
    return { nodes: [group], refs: { buttons } }
  }

  function renderIconToggle(spec, anchor) {
    const button = element('button', 'neo-icon-toggle')
    button.type = 'button'
    button.dataset.param = spec.id
    button.title = spec.label
    button.setAttribute('aria-label', spec.label)
    const g = icon(spec.icon)
    if (g) button.appendChild(g)
    button.addEventListener('click', () => {
      if (spec.action) bus.emit('action', { action: spec.action, value: spec.value })
      button.blur()
    })
    anchor.after(button)
    return { nodes: [button] }
  }

  function renderEnum(spec, anchor) {
    const label = element('span', 'neo-options__label', spec.label)
    label.dataset.param = spec.id
    anchor.after(label)
    let cursor = label
    const nodes = [label]
    for (const choice of spec.choices ?? []) {
      const button = choice.swatch ? element('button', 'neo-swatch') : element('button', 'neo-btn', choice.label)
      button.type = 'button'
      button.dataset.param = spec.id
      button.dataset.value = choice.id
      button.title = choice.title ?? choice.label
      button.setAttribute('aria-label', choice.label)
      if (choice.swatch) button.style.background = choice.swatch
      button.addEventListener('click', () => {
        if (spec.action) bus.emit('action', { action: spec.action, ...(spec.field ? { field: spec.field } : {}), value: choice.id })
        button.blur()
      })
      cursor.after(button)
      cursor = button
      nodes.push(button)
    }
    return { nodes }
  }

  function renderToggle(spec, anchor) {
    const button = element('button', 'neo-btn', spec.label)
    button.type = 'button'
    button.dataset.param = spec.id
    button.addEventListener('click', () => {
      if (spec.action) bus.emit('action', { action: spec.action, value: spec.value })
      button.blur()
    })
    anchor.after(button)
    return { nodes: [button] }
  }

  function renderBool(spec, anchor) {
    const button = element('button', 'neo-btn', spec.label)
    button.type = 'button'
    button.dataset.param = spec.id
    button.addEventListener('click', () => {
      const cur = button.getAttribute('aria-pressed') === 'true'
      bus.emit('action', { action: spec.action, field: spec.field, value: !cur })
      button.blur()
    })
    anchor.after(button)
    return { nodes: [button] }
  }

  function renderIconBool(spec, anchor) {
    const button = element('button', 'neo-link-btn')
    button.type = 'button'
    button.dataset.param = spec.id
    button.title = spec.label
    button.setAttribute('aria-label', spec.label)
    button.addEventListener('click', () => {
      const cur = button.getAttribute('aria-pressed') === 'true'
      bus.emit('action', { action: spec.action, field: spec.field, value: !cur })
      button.blur()
    })
    anchor.after(button)
    return { nodes: [button], refs: { button } }
  }

  function renderSelect(spec, anchor) {
    const label = element('span', 'neo-options__label', spec.label)
    label.dataset.param = spec.id
    const select = element('select', 'neo-select')
    select.dataset.param = spec.id
    select.setAttribute('aria-label', spec.label)
    for (const choice of spec.choices ?? []) {
      const opt = document.createElement('option')
      opt.value = choice.id
      opt.textContent = choice.label
      select.appendChild(opt)
    }
    select.addEventListener('change', () => {
      if (spec.field) bus.emit('action', { action: spec.action, field: spec.field, value: select.value })
      else if (spec.action) bus.emit('action', { action: spec.action, value: select.value })
      select.blur()
    })
    anchor.after(label)
    label.after(select)
    return { nodes: [label, select], refs: { select } }
  }

  function renderColor(spec, anchor) {
    const wrap = element('label', 'neo-color-chip')
    wrap.dataset.param = spec.id
    wrap.title = spec.label
    const txt = element('span', 'neo-options__label', spec.label)
    const input = document.createElement('input')
    input.type = 'color'
    input.className = 'neo-color-input'
    input.setAttribute('aria-label', spec.label)
    input.addEventListener('input', () => {
      bus.emit('action', { action: spec.action, field: spec.field, value: input.value })
    })
    wrap.append(txt, input)
    anchor.after(wrap)
    return { nodes: [wrap], refs: { input } }
  }

  function renderNumber(spec, anchor) {
    const wrap = element('label', 'neo-num-field')
    wrap.dataset.param = spec.id
    const txt = element('span', 'neo-options__label', spec.label)
    const input = document.createElement('input')
    input.type = 'number'
    input.className = 'neo-num-input'
    input.min = String(spec.min ?? 0)
    input.max = String(spec.max ?? 100)
    input.step = String(spec.step ?? 1)
    input.setAttribute('aria-label', spec.label)
    input.addEventListener('change', () => {
      const v = Number(input.value)
      if (Number.isFinite(v)) bus.emit('action', { action: spec.action, field: spec.field, value: v })
      input.blur()
    })
    wrap.append(txt, input)
    if (spec.unit) wrap.appendChild(element('span', 'neo-options__unit', spec.unit))
    anchor.after(wrap)
    return { nodes: [wrap], refs: { input } }
  }

  function renderCustomRegion(spec, anchor) {
    const btn = element('button', 'neo-btn neo-custom-region-btn', spec.label)
    btn.type = 'button'
    btn.dataset.param = spec.id
    btn.title = '绘制自定义区划地块'
    btn.addEventListener('click', () => {
      bus.emit('action', { action: 'region-type', value: 'custom' })
      btn.blur()
    })

    const box = element('span', 'neo-custom-inline')
    box.dataset.param = `${spec.id}-inline`
    box.hidden = true

    const fillIn = document.createElement('input')
    fillIn.type = 'color'
    fillIn.className = 'neo-color-input'
    fillIn.title = '区划填充色'
    fillIn.addEventListener('input', () => bus.emit('action', { action: 'region-custom-style', patch: { fill: fillIn.value } }))

    const alphaIn = document.createElement('input')
    alphaIn.type = 'number'
    alphaIn.className = 'neo-num-input'
    alphaIn.min = '0'
    alphaIn.max = '100'
    alphaIn.step = '5'
    alphaIn.title = '填充不透明度'
    alphaIn.addEventListener('change', () => {
      const pct = Number(alphaIn.value)
      if (Number.isFinite(pct)) bus.emit('action', { action: 'region-custom-style', patch: { fillOpacity: Math.min(1, Math.max(0, pct / 100)) } })
      alphaIn.blur()
    })

    const strokeIn = document.createElement('input')
    strokeIn.type = 'color'
    strokeIn.className = 'neo-color-input'
    strokeIn.title = '区划描边色'
    strokeIn.addEventListener('input', () => bus.emit('action', { action: 'region-custom-style', patch: { stroke: strokeIn.value } }))

    const swIn = document.createElement('input')
    swIn.type = 'number'
    swIn.className = 'neo-num-input'
    swIn.min = '0'
    swIn.max = '12'
    swIn.step = '0.5'
    swIn.title = '描边粗细'
    swIn.addEventListener('change', () => {
      const v = Number(swIn.value)
      if (Number.isFinite(v)) bus.emit('action', { action: 'region-custom-style', patch: { strokeWidth: v } })
      swIn.blur()
    })

    const dashBtn = element('button', 'neo-btn', '虚线')
    dashBtn.type = 'button'
    dashBtn.title = '切换实线或虚线'

    const dashWrap = element('span', 'neo-custom-inline')
    dashWrap.hidden = true
    const dashLenIn = document.createElement('input')
    dashLenIn.type = 'number'
    dashLenIn.className = 'neo-num-input'
    dashLenIn.min = '1'
    dashLenIn.max = '64'
    dashLenIn.step = '1'
    dashLenIn.value = '8'
    dashLenIn.title = '虚线实段长度'
    const dashGapIn = document.createElement('input')
    dashGapIn.type = 'number'
    dashGapIn.className = 'neo-num-input'
    dashGapIn.min = '1'
    dashGapIn.max = '64'
    dashGapIn.step = '1'
    dashGapIn.value = '4'
    dashGapIn.title = '虚线间隔长度'

    const emitDash = () => {
      const a = Math.max(1, Math.min(64, Math.round(Number(dashLenIn.value) || 8)))
      const b = Math.max(1, Math.min(64, Math.round(Number(dashGapIn.value) || 4)))
      bus.emit('action', { action: 'region-custom-style', patch: { dash: [a, b] } })
    }
    dashLenIn.addEventListener('change', () => { emitDash(); dashLenIn.blur() })
    dashGapIn.addEventListener('change', () => { emitDash(); dashGapIn.blur() })
    dashBtn.addEventListener('click', () => {
      const isDash = dashBtn.getAttribute('aria-pressed') === 'true'
      if (isDash) bus.emit('action', { action: 'region-custom-style', patch: { dash: null } })
      else emitDash()
      dashBtn.blur()
    })
    dashWrap.append(
      element('span', 'neo-options__label', '长'),
      dashLenIn,
      element('span', 'neo-options__label', '距'),
      dashGapIn,
    )

    box.append(
      element('span', 'neo-options__label', '填'),
      fillIn,
      alphaIn,
      element('span', 'neo-options__unit', '%'),
      element('span', 'neo-options__label', '边'),
      strokeIn,
      swIn,
      element('span', 'neo-options__unit', 'px'),
      dashBtn,
      dashWrap,
    )
    anchor.after(btn)
    btn.after(box)
    return { nodes: [btn, box], refs: { btn, box, fillIn, alphaIn, strokeIn, swIn, dashBtn, dashWrap, dashLenIn, dashGapIn } }
  }

  function renderActionBtn(spec, anchor) {
    const btn = element('button', 'neo-btn', spec.label)
    btn.type = 'button'
    btn.dataset.param = spec.id
    btn.addEventListener('click', () => {
      bus.emit('action', { action: spec.action, value: spec.value })
      btn.blur()
    })
    anchor.after(btn)
    return { nodes: [btn], refs: { btn } }
  }

  function renderBasemapCalib(spec, anchor) {
    const toggleBtn = element('button', 'neo-btn', spec.label)
    toggleBtn.type = 'button'
    toggleBtn.dataset.param = spec.id

    const box = element('div', 'neo-custom-region')
    box.dataset.param = spec.id
    box.hidden = true

    const pxInfo = element('span', 'neo-options__label', '0 / 2')
    const distIn = document.createElement('input')
    distIn.type = 'number'
    distIn.className = 'neo-num-input'
    distIn.min = '0'
    distIn.step = 'any'
    distIn.placeholder = '实际距离'
    distIn.setAttribute('aria-label', '校准实际距离')

    const unitSel = document.createElement('select')
    unitSel.className = 'neo-select'
    unitSel.setAttribute('aria-label', '校准距离单位')
    for (const [id, lbl] of [
      ['m', 'm'],
      ['km', 'km'],
      ['ft', 'ft'],
      ['mi', 'mi'],
    ]) {
      const opt = document.createElement('option')
      opt.value = id
      opt.textContent = lbl
      unitSel.appendChild(opt)
    }

    const applyBtn = element('button', 'neo-btn is-on', '应用')
    applyBtn.type = 'button'
    const cancelBtn = element('button', 'neo-btn', '取消')
    cancelBtn.type = 'button'

    const submit = () => {
      const val = Number(distIn.value)
      if (val > 0) {
        bus.emit('action', { action: 'basemap-calib-apply', value: val, unit: unitSel.value })
        distIn.value = ''
      }
      distIn.blur()
    }

    toggleBtn.addEventListener('click', () => {
      const isOn = toggleBtn.getAttribute('aria-pressed') === 'true'
      bus.emit('action', { action: isOn ? 'basemap-calib-cancel' : 'basemap-calib-start' })
      toggleBtn.blur()
    })
    distIn.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        bus.emit('action', { action: 'basemap-calib-cancel' })
        distIn.blur()
      }
    })
    applyBtn.addEventListener('click', () => {
      submit()
      applyBtn.blur()
    })
    cancelBtn.addEventListener('click', () => {
      bus.emit('action', { action: 'basemap-calib-cancel' })
      cancelBtn.blur()
    })

    box.append(pxInfo, distIn, unitSel, applyBtn, cancelBtn)
    anchor.after(toggleBtn)
    toggleBtn.after(box)
    return { nodes: [toggleBtn, box], refs: { toggleBtn, box, pxInfo, distIn, unitSel, applyBtn } }
  }

  function renderToolOptions(toolId) {
    if (toolId === currentTool) return
    currentTool = toolId
    toolIconSlot.textContent = ''
    const glyph = icon(toolId)
    if (glyph) toolIconSlot.appendChild(glyph)
    clearToolOptions()
    const specs = toolOptions(toolId)
    if (!specs.length) return
    const separator = element('span', 'neo-options__sep')
    separator.dataset.paramSep = '1'
    snapButton.after(separator)
    let anchor = separator
    for (const spec of specs) {
      let built = null
      if (spec.kind === 'mode-group') built = renderModeGroup(spec, anchor)
      else if (spec.kind === 'icon-toggle') built = renderIconToggle(spec, anchor)
      else if (spec.kind === 'enum') built = renderEnum(spec, anchor)
      else if (spec.kind === 'toggle') built = renderToggle(spec, anchor)
      else if (spec.kind === 'bool') built = renderBool(spec, anchor)
      else if (spec.kind === 'icon-bool') built = renderIconBool(spec, anchor)
      else if (spec.kind === 'select' || spec.kind === 'select-dynamic') built = renderSelect(spec, anchor)
      else if (spec.kind === 'color') built = renderColor(spec, anchor)
      else if (spec.kind === 'number') built = renderNumber(spec, anchor)
      else if (spec.kind === 'custom-region') built = renderCustomRegion(spec, anchor)
      else if (spec.kind === 'action-btn') built = renderActionBtn(spec, anchor)
      else if (spec.kind === 'basemap-calib') built = renderBasemapCalib(spec, anchor)
      if (built?.nodes?.length) {
        anchor = built.nodes[built.nodes.length - 1]
        controls.set(spec.id, { spec, nodes: built.nodes, refs: built.refs })
      }
    }
  }

  function refreshToolOptionValues(values) {
    for (const [id, entry] of controls) {
      const val = values?.[id]
      const { spec, nodes, refs } = entry
      if (spec.kind === 'mode-group') {
        for (const btn of refs.buttons) {
          const on = btn.dataset.value === val
          btn.classList.toggle('is-active', on)
          btn.setAttribute('aria-pressed', on ? 'true' : 'false')
        }
      } else if (spec.kind === 'enum') {
        for (const node of nodes) {
          if (!node.dataset.value) continue
          const on = node.dataset.value === val
          node.classList.toggle('is-active', on)
          node.classList.toggle('is-on', on)
          node.setAttribute('aria-pressed', on ? 'true' : 'false')
        }
      } else if (spec.kind === 'toggle' || spec.kind === 'icon-toggle') {
        const btn = nodes[0]
        const on = val !== false
        btn.classList.toggle('is-on', on)
        btn.setAttribute('aria-pressed', on ? 'true' : 'false')
      } else if (spec.kind === 'bool') {
        const btn = nodes[0]
        const on = Boolean(val)
        if (spec.labelOn) btn.textContent = on ? spec.labelOn : spec.label
        btn.classList.toggle('is-on', on)
        btn.setAttribute('aria-pressed', on ? 'true' : 'false')
        if (id === 'pen-divided') btn.hidden = values?.['pen-oneway'] === true
        if (id === 'rail-tracks') btn.hidden = values?.['rail-is-air'] === true
      } else if (spec.kind === 'icon-bool') {
        const btn = nodes[0]
        const on = val !== false
        btn.classList.toggle('is-on', on)
        btn.setAttribute('aria-pressed', on ? 'true' : 'false')
        btn.title = spec.label
        btn.textContent = ''
        const g = icon(on ? spec.icon : (spec.iconOff ?? spec.icon))
        if (g) btn.appendChild(g)
        if (id === 'pen-lanes-link') btn.hidden = values?.['pen-oneway'] === true
      } else if (spec.kind === 'select' || spec.kind === 'select-dynamic') {
        const select = refs.select
        if (spec.kind === 'select-dynamic') {
          const opts = Array.isArray(values?.[`${id}-options`]) ? values[`${id}-options`] : []
          const sig = opts.map((o) => `${o.id}:${o.label}`).join('|')
          if (select.dataset.sig !== sig) {
            select.dataset.sig = sig
            select.textContent = ''
            for (const o of opts) {
              const opt = document.createElement('option')
              opt.value = o.id
              opt.textContent = o.label
              select.appendChild(opt)
            }
          }
        }
        const s = val !== undefined ? String(val) : ''
        if (s && select.value !== s) select.value = s
      } else if (spec.kind === 'color') {
        if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val) && document.activeElement !== refs.input) {
          refs.input.value = val
        }
      } else if (spec.kind === 'number') {
        if (Number.isFinite(Number(val)) && document.activeElement !== refs.input) {
          refs.input.value = String(val)
        }
        const isOneway = values?.['pen-oneway'] === true
        const divOn = values?.['pen-divided'] === true
        if (id === 'pen-lanes') nodes[0].hidden = !isOneway
        if (id === 'pen-lanes-left' || id === 'pen-lanes-right') nodes[0].hidden = isOneway
        if (id === 'pen-separator') nodes[0].hidden = isOneway || !divOn
      } else if (spec.kind === 'custom-region') {
        const isCustom = values?.['region-type'] === 'custom'
        refs.btn.classList.toggle('is-on', isCustom)
        refs.btn.setAttribute('aria-pressed', isCustom ? 'true' : 'false')
        refs.box.hidden = !isCustom
        const cs = values?.['region-custom-style']
        if (cs && isCustom) {
          if (/^#[0-9a-fA-F]{6}$/.test(cs.fill) && document.activeElement !== refs.fillIn) refs.fillIn.value = cs.fill
          if (document.activeElement !== refs.alphaIn) refs.alphaIn.value = String(Math.round((cs.fillOpacity ?? 0.22) * 100))
          if (/^#[0-9a-fA-F]{6}$/.test(cs.stroke) && document.activeElement !== refs.strokeIn) refs.strokeIn.value = cs.stroke
          if (document.activeElement !== refs.swIn) refs.swIn.value = String(cs.strokeWidth ?? 2)
          const dashed = Array.isArray(cs.dash) && cs.dash.length > 0
          refs.dashBtn.textContent = dashed ? '虚线' : '实线'
          refs.dashBtn.classList.toggle('is-on', dashed)
          refs.dashBtn.setAttribute('aria-pressed', dashed ? 'true' : 'false')
          refs.dashWrap.hidden = !dashed
          if (dashed) {
            if (document.activeElement !== refs.dashLenIn) refs.dashLenIn.value = String(cs.dash[0] ?? 8)
            if (document.activeElement !== refs.dashGapIn) refs.dashGapIn.value = String(cs.dash[1] ?? cs.dash[0] ?? 4)
          }
        }
      } else if (spec.kind === 'basemap-calib') {
        const bmInfo = values?.['basemap-calib'] ?? {}
        const hasSel = Boolean(bmInfo.selectedId)
        const cal = bmInfo.calibration ?? { active: false, points: 0, pixelDist: 0 }
        refs.toggleBtn.disabled = !hasSel
        refs.toggleBtn.classList.toggle('is-on', Boolean(cal.active))
        refs.toggleBtn.setAttribute('aria-pressed', cal.active ? 'true' : 'false')
        refs.box.hidden = !cal.active
        if (cal.active) {
          const ready = cal.points === 2 && cal.pixelDist > 0
          refs.pxInfo.textContent = ready ? `${cal.pixelDist.toFixed(1)} px` : `选点 ${cal.points} / 2`
          refs.distIn.disabled = !ready
          refs.unitSel.disabled = !ready
          refs.applyBtn.disabled = !ready
        }
      }
    }
  }

  /**
   * @param {{toolId?:string, state?:object, scale?:number, params?:object, grid?:boolean, rulers?:boolean}} view
   */
  function update(view = {}) {
    const toolId = view.toolId ?? ''
    title.textContent = TOOL_LABEL[toolId] ?? ''
    renderToolOptions(toolId)
    refreshToolOptionValues(view.params ?? {})

    const snapOn = view.state?.snap !== false
    snapButton.textContent = snapOn ? '吸附 开' : '吸附 关'
    snapButton.classList.toggle('is-on', snapOn)
    snapButton.setAttribute('aria-pressed', snapOn ? 'true' : 'false')

    const gridOn = view.grid !== false
    gridButton.classList.toggle('is-on', gridOn)
    gridButton.setAttribute('aria-pressed', gridOn ? 'true' : 'false')

    const rulersOn = view.rulers !== false
    rulerButton.classList.toggle('is-on', rulersOn)
    rulerButton.setAttribute('aria-pressed', rulersOn ? 'true' : 'false')

    if (typeof view.scale === 'number') {
      const pct = Math.round(view.scale)
      customOpt.textContent = `${pct}%`
      zoomSelect.value = ''
    }
  }

  return {
    el: mount,
    update,
    destroy() {
      mount.textContent = ''
    },
  }
}
