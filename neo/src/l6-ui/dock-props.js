/**
 * l6-ui · 右栏「属性」面板内容渲染器
 *
 * 1. 空选区（PS 文档属性）：
 *    - 画布：已画最远地图范围 W / H (km)、画布底色选择（深色 / 浅米 / 纯白 + 色块预览）；
 *    - 标尺和网格：标尺图标开关、参考网格图标开关、当前比例尺读数；
 *    - 参考与吸附：吸附总开关；
 *    - 快速操作：适合画面、实际比例 100% 按钮网格。
 * 2. 选中道路 / 路段（@s{i}）：可编辑等级、路面填充色、描边色、车道数、隔离带开关与宽、单行、层级（支持段级覆盖与清除）。
 * 3. 选中地块：可切换用地类型（陆地 / 绿地 / 水域 / 自定义区划）与填充色；自定义区划开放填充透明度、描边色、描边粗细、实线/虚线。
 */

import { pathEntries } from '../l4-hit/path-selection.js'
import { ALL_REGION_TYPES, REGION_BASE_TYPES } from '../l0-model/catalog.js'
import { resolveStyleAt } from '../l1-style/resolve.js'
import { PAPER_PRESETS, PEN_CATEGORIES, SELECT_FILTER_ITEMS } from './commands.js'
import { renderRailPropsPane } from './dock-rail.js'
import { renderAnnotPropsPane } from './dock-poi.js'
import { renderBasemapPropsPane } from './dock-basemap.js'
import { icon } from './icons.js'

/** 记录每条道路/路段的双行左右车道锁链状态（默认开启，若原道路左右不等则默认解锁） */
const propsLanesLink = new Map()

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

/** 右侧属性统一走上方颜色色板（零系统颜色弹窗） */
function paletteSwatchBtn(value, channel, title, emit) {
  const btn = el('button', 'neo-swatch-btn')
  btn.type = 'button'
  btn.title = title
  const dot = el('span', 'neo-swatch-btn__dot')
  dot.style.background = /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff'
  const hex = el('span', 'neo-swatch-btn__hex', (/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#ffffff').toUpperCase())
  btn.append(dot, hex)
  btn.addEventListener('click', () => {
    emit({ action: 'palette-focus', channel })
    btn.blur()
  })
  return btn
}

function numInput(value, { min, max, step = 1, unit = '' }, onChange) {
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

function levelAtSegment(road, seg) {
  const base = Number.isFinite(road?.level) ? Math.trunc(road.level) : 0
  let lv = base
  for (const sp of road?.spans ?? []) {
    if (seg >= Number(sp.from) && seg <= Number(sp.to) && Number.isFinite(sp.level)) lv = Math.trunc(sp.level)
  }
  return lv
}

/**
 * 渲染属性面板（仅在选区或文档摘要变化时重建，避免打断正在输入的控件）。
 * @param {HTMLElement} container
 * @param {object} data
 * @param {(payload:object)=>void} emit
 */
export function renderPropsPane(container, data, emit) {
  const { project, selection, docInfo } = data
  // 只展示首条道路的选中段，避免展开其余道路。
  const groups = selection?.paths?.groups
  const entries = groups ? groups.filter(g => g.id === groups[0].id).flatMap(pathEntries) : (selection?.entries ?? [])

  // 若焦点正停留在属性面板的输入控件内，跳过重建防止输入失焦
  if (container.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT') return

  container.textContent = ''

  // 〇 底图 / 轨道 / POI / 文字 → 各自原生属性检查器接管
  if (renderBasemapPropsPane(container, data, emit)) return
  const inspectorData = selection?.paths ? { ...data, selection: { level: 'sub', entries } } : data
  if (renderRailPropsPane(container, inspectorData, emit)) return
  if (renderAnnotPropsPane(container, inspectorData, emit)) return

  // ① 空选区 → PS 风格文档属性
  if (!entries.length) {
    const head = el('div', 'neo-prop-head')
    const g = icon('doc')
    if (g) head.appendChild(g)
    head.appendChild(el('span', '', '文档'))
    container.appendChild(head)

    // 画布
    const sCanvas = section('画布')
    const wKm = docInfo?.bounds ? (docInfo.bounds.maxX - docInfo.bounds.minX).toFixed(2) : '0.00'
    const hKm = docInfo?.bounds ? (docInfo.bounds.maxY - docInfo.bounds.minY).toFixed(2) : '0.00'
    const dimGrid = el('div', 'neo-dim-grid')
    dimGrid.append(
      el('div', 'neo-dim-cell', `W ${wKm} km`),
      el('div', 'neo-dim-cell', `H ${hKm} km`),
    )
    sCanvas.appendChild(dimGrid)

    const paperWrap = el('div', 'neo-paper-row')
    const paperPreview = el('span', 'neo-paper-dot')
    const curPaper = PAPER_PRESETS.find((p) => p.id === docInfo?.paper) ?? PAPER_PRESETS[0]
    paperPreview.style.background = curPaper.fallback
    const paperSel = el('select', 'neo-select neo-select--full')
    paperSel.setAttribute('aria-label', '画布底色')
    for (const preset of PAPER_PRESETS) {
      const opt = document.createElement('option')
      opt.value = preset.id
      opt.textContent = preset.label
      if (preset.id === curPaper.id) opt.selected = true
      paperSel.appendChild(opt)
    }
    paperSel.addEventListener('change', () => {
      emit({ action: 'paper-set', value: paperSel.value })
      paperSel.blur()
    })
    paperWrap.append(paperPreview, paperSel)
    sCanvas.appendChild(row('底色', paperWrap))
    container.appendChild(sCanvas)

    // 标尺和网格
    const sGuides = section('标尺和网格')
    const guideBar = el('div', 'neo-icon-bar')
    const rBtn = el('button', `neo-icon-toggle${docInfo?.rulers !== false ? ' is-on' : ''}`)
    rBtn.type = 'button'
    rBtn.title = '切换标尺'
    const rg = icon('ruler')
    if (rg) rBtn.appendChild(rg)
    rBtn.addEventListener('click', () => emit({ action: 'toggle-rulers' }))

    const gBtn = el('button', `neo-icon-toggle${docInfo?.grid !== false ? ' is-on' : ''}`)
    gBtn.type = 'button'
    gBtn.title = '切换参考网格'
    const gg = icon('grid')
    if (gg) gBtn.appendChild(gg)
    gBtn.addEventListener('click', () => emit({ action: 'toggle-grid' }))

    const aBtn = el('button', `neo-icon-toggle${docInfo?.arrows !== false ? ' is-on' : ''}`)
    aBtn.type = 'button'
    aBtn.title = '方向箭头（A）'
    const ag = icon('arrow')
    if (ag) aBtn.appendChild(ag)
    aBtn.addEventListener('click', () => emit({ action: 'toggle-arrows' }))

    const scaleText = el('span', 'neo-prop-scale', `${Math.round(docInfo?.zoomPct ?? 100)}%`)
    guideBar.append(rBtn, gBtn, aBtn, scaleText)
    sGuides.appendChild(guideBar)
    container.appendChild(sGuides)

    // 选择过滤（三纯图标开关，与顶部选择选项栏实时同步）
    const sFilter = section('选择过滤')
    const filterBar = el('div', 'neo-icon-bar')
    for (const f of SELECT_FILTER_ITEMS) {
      const on = docInfo?.filters?.[f.kind] !== false
      const fBtn = el('button', `neo-icon-toggle${on ? ' is-on' : ''}`)
      fBtn.type = 'button'
      fBtn.title = f.label
      fBtn.setAttribute('aria-label', f.label)
      fBtn.setAttribute('aria-pressed', on ? 'true' : 'false')
      const fg = icon(f.icon)
      if (fg) fBtn.appendChild(fg)
      fBtn.addEventListener('click', () => {
        emit({ action: 'toggle-filter', value: f.kind })
        fBtn.blur()
      })
      filterBar.appendChild(fBtn)
    }
    sFilter.appendChild(filterBar)
    container.appendChild(sFilter)

    // 参考与吸附
    const sSnap = section('参考与吸附')
    const snapBtn = el('button', `neo-btn neo-btn--wide${docInfo?.snap !== false ? ' is-on' : ''}`)
    snapBtn.type = 'button'
    const sg = icon('snap')
    if (sg) snapBtn.appendChild(sg)
    snapBtn.appendChild(el('span', '', docInfo?.snap !== false ? '吸附已开启' : '吸附已关闭'))
    snapBtn.addEventListener('click', () => emit({ action: 'toggle-snap' }))
    sSnap.appendChild(snapBtn)
    container.appendChild(sSnap)

    // 快速操作
    const sQuick = section('快速操作')
    const qGrid = el('div', 'neo-quick-grid')
    const fitBtn = el('button', 'neo-btn', '适合画面')
    fitBtn.type = 'button'
    fitBtn.addEventListener('click', () => emit({ action: 'fit' }))
    const actualBtn = el('button', 'neo-btn', '实际比例')
    actualBtn.type = 'button'
    actualBtn.addEventListener('click', () => emit({ action: 'zoom-set', value: 100 }))
    qGrid.append(fitBtn, actualBtn)
    sQuick.appendChild(qGrid)
    container.appendChild(sQuick)
    return
  }

  // ② 单选道路或单选路段（支持一条路多样式实时编辑）
  const first = entries[0]
  if (first.kind === 'road') {
    const road = (project?.roads ?? []).find((r) => r.id === first.id)
    if (road) {
      const segEntries = selection.level === 'sub'
        ? entries.filter((e) => e.kind === 'road' && e.id === road.id && e.type === 'segment' && Number.isInteger(e.seg))
        : []
      const isSegMode = segEntries.length > 0
      const segIndices = segEntries.map((e) => e.seg)
      const activeSeg = isSegMode ? segIndices[0] : 0
      const resolved = isSegMode ? resolveStyleAt(road, activeSeg) : null
      const curCat = resolved?.category ?? road.category
      const curFill = resolved?.fill ?? road.style?.fill ?? '#FFFFFF'
      const curStroke = resolved?.stroke ?? road.style?.stroke ?? '#BBC3BF'
      const curLanes = resolved?.lanes ?? road.lanes ?? { count: 2, divided: false, separator: 0 }
      const curOneway = resolved?.oneway ?? road.oneway ?? 'no'
      const curLevel = isSegMode ? levelAtSegment(road, activeSeg) : (road.level ?? 0)

      const head = el('div', 'neo-prop-head')
      const rg = icon('road')
      if (rg) head.appendChild(rg)
      head.appendChild(el('span', '', isSegMode ? `${road.id} 段 ${segIndices.join(',')}` : road.id))
      container.appendChild(head)

      const emitStyle = (patch) => {
        if (isSegMode) emit({ action: 'edit-segment-style', roadId: road.id, segments: segIndices, patch })
        else emit({ action: 'edit-road-style', roadId: road.id, patch })
      }

      const sec = section(isSegMode ? '路段样式覆盖' : '道路样式')

      // 道路名称编辑（始终作用于整条道路；留空自动隐藏路名标注）
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.className = 'neo-text-input'
      nameInput.placeholder = '输入路名'
      nameInput.value = road.name ?? ''
      nameInput.setAttribute('aria-label', '道路名称')
      const commitName = () => {
        const nextName = nameInput.value.trim()
        if (nextName !== (road.name ?? '')) {
          emit({ action: 'edit-road-style', roadId: road.id, patch: { name: nextName } })
        }
      }
      nameInput.addEventListener('change', () => {
        commitName()
        nameInput.blur()
      })
      nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commitName()
          nameInput.blur()
        }
      })
      sec.appendChild(row('名称', nameInput))

      const catSel = el('select', 'neo-select neo-select--full')
      for (const c of PEN_CATEGORIES) {
        const opt = document.createElement('option')
        opt.value = c.id
        opt.textContent = c.label
        if (c.id === curCat) opt.selected = true
        catSel.appendChild(opt)
      }
      catSel.addEventListener('change', () => {
        emitStyle({ category: catSel.value })
        catSel.blur()
      })
      sec.appendChild(row('等级', catSel))

      const colors = el('span', 'neo-prop-inline')
      colors.append(
        paletteSwatchBtn(curFill, 'fill', '路面填充色', emit),
        el('span', 'neo-options__label', '边'),
        paletteSwatchBtn(curStroke, 'stroke', '路面描边色', emit),
      )
      sec.appendChild(row('颜色', colors))

      const owBtn = el('button', `neo-btn${curOneway !== 'no' ? ' is-on' : ''}`, curOneway === 'no' ? '双向' : '单行')
      owBtn.type = 'button'
      owBtn.addEventListener('click', () => {
        const toOneway = curOneway === 'no'
        if (toOneway) {
          emitStyle({ oneway: 'yes', lanes: { count: Math.max(1, curLanes.count ?? 2), divided: false, separator: 0 } })
        } else {
          const half = Math.max(1, Math.ceil((curLanes.count ?? 2) / 2))
          emitStyle({ oneway: 'no', lanes: { count: half * 2, left: half, right: half, divided: false, separator: 0 } })
        }
      })
      sec.appendChild(row('行向', owBtn))

      if (curOneway !== 'no') {
        // 单行模式：无隔离带、单车道数控制
        sec.appendChild(
          row(
            '车道数',
            numInput(curLanes.count ?? 1, { min: 1, max: 16, step: 1 }, (val) =>
              emitStyle({ lanes: { count: val, divided: false, separator: 0 } }),
            ),
          ),
        )
      } else {
        // 双行模式：左 / 锁链 / 右 + 隔离带开关与宽度
        const curL = curLanes.left ?? Math.max(1, Math.ceil((curLanes.count ?? 2) / 2))
        const curR = curLanes.right ?? Math.max(1, Math.floor((curLanes.count ?? 2) / 2))
        const linkKey = isSegMode ? `${road.id}:${segIndices.join(',')}` : road.id
        if (!propsLanesLink.has(linkKey)) propsLanesLink.set(linkKey, curL === curR)
        const linked = propsLanesLink.get(linkKey) !== false

        const linkBtn = el('button', `neo-link-btn${linked ? ' is-on' : ''}`)
        linkBtn.type = 'button'
        linkBtn.title = '同步车道'
        linkBtn.setAttribute('aria-pressed', linked ? 'true' : 'false')
        const lg = icon(linked ? 'link' : 'unlink')
        if (lg) linkBtn.appendChild(lg)
        linkBtn.addEventListener('click', () => {
          const next = !linked
          propsLanesLink.set(linkKey, next)
          if (next && curL !== curR) {
            emitStyle({ lanes: { divided: !!curLanes.divided, left: curL, right: curL, count: curL * 2 } })
          } else {
            renderPropsPane(container, data, emit)
          }
          linkBtn.blur()
        })

        const lrWrap = el('span', 'neo-prop-inline')
        lrWrap.append(
          el('span', 'neo-options__label', '左'),
          numInput(curL, { min: 1, max: 8, step: 1 }, (val) => {
            const r = linked ? val : curR
            emitStyle({ lanes: { divided: !!curLanes.divided, left: val, right: r, count: val + r } })
          }),
          linkBtn,
          el('span', 'neo-options__label', '右'),
          numInput(curR, { min: 1, max: 8, step: 1 }, (val) => {
            const l = linked ? val : curL
            emitStyle({ lanes: { divided: !!curLanes.divided, left: l, right: val, count: l + val } })
          }),
        )
        sec.appendChild(row('车道', lrWrap))

        const divWrap = el('span', 'neo-prop-inline')
        const divBtn = el('button', `neo-btn${curLanes.divided ? ' is-on' : ''}`, curLanes.divided ? '开' : '关')
        divBtn.type = 'button'
        divBtn.addEventListener('click', () => {
          const nextDiv = !curLanes.divided
          emitStyle({
            lanes: nextDiv
              ? { divided: true, left: curL, right: curR, count: curL + curR, separator: Math.max(2, curLanes.separator || 3) }
              : { divided: false, left: curL, right: curR, count: curL + curR, separator: 0 },
          })
        })
        divWrap.appendChild(divBtn)
        if (curLanes.divided) {
          divWrap.appendChild(
            numInput(curLanes.separator ?? 3, { min: 0, max: 20, step: 0.5, unit: 'px' }, (val) =>
              emitStyle({ lanes: { separator: val } }),
            ),
          )
        }
        sec.appendChild(row('隔离带', divWrap))
      }

      sec.appendChild(
        row(
          '层级',
          numInput(curLevel, { min: -99, max: 99, step: 1 }, (val) => {
            const lv = Math.trunc(val)
            const kind = lv > 0 ? 'bridge' : lv < 0 ? 'tunnel' : 'ground'
            if (isSegMode) emit({ action: 'edit-segment-span', roadId: road.id, segments: segIndices, spec: { kind, level: lv } })
            else emit({ action: 'edit-road-style', roadId: road.id, patch: { level: lv } })
          }),
        ),
      )

      if (isSegMode && Array.isArray(road.styleRanges) && road.styleRanges.length) {
        const clearBtn = el('button', 'neo-btn neo-btn--wide', '清除所选段样式覆盖')
        clearBtn.type = 'button'
        clearBtn.addEventListener('click', () => emit({ action: 'clear-segment-style', roadId: road.id, segments: segIndices }))
        sec.appendChild(clearBtn)
      }
      container.appendChild(sec)
      return
    }
  }

  // ③ 单选地块（支持基础地形与 custom 区划描边 / 虚线 / 透明度）
  if (entries.length === 1 && first.kind === 'region') {
    const reg = (project?.regions ?? []).find((r) => r.id === first.id)
    if (reg) {
      const head = el('div', 'neo-prop-head')
      const rg = icon('region')
      if (rg) head.appendChild(rg)
      head.appendChild(el('span', '', reg.id))
      container.appendChild(head)

      const sec = section('地块样式')
      const emitReg = (patch) => emit({ action: 'edit-region-style', regionId: reg.id, patch })

      const typeSel = el('select', 'neo-select neo-select--full')
      for (const tid of ALL_REGION_TYPES) {
        const spec = REGION_BASE_TYPES[tid]
        const opt = document.createElement('option')
        opt.value = tid
        opt.textContent = spec.name
        if (tid === reg.type) opt.selected = true
        typeSel.appendChild(opt)
      }
      typeSel.addEventListener('change', () => {
        emitReg({ type: typeSel.value })
        typeSel.blur()
      })
      sec.appendChild(row('类型', typeSel))
      sec.appendChild(row('填充', paletteSwatchBtn(reg.fill, 'fill', '填充颜色', emit)))

      if (reg.type === 'custom') {
        sec.appendChild(
          row(
            '透明',
            numInput(Math.round((reg.fillOpacity ?? 0.22) * 100), { min: 0, max: 100, step: 5, unit: '%' }, (val) =>
              emitReg({ fillOpacity: Math.min(1, Math.max(0, val / 100)) }),
            ),
          ),
        )
        const sWrap = el('span', 'neo-prop-inline')
        sWrap.append(
          paletteSwatchBtn(reg.stroke === 'none' ? '#5B8DEF' : reg.stroke, 'stroke', '描边颜色', emit),
          numInput(reg.strokeWidth ?? 2, { min: 0, max: 12, step: 0.5, unit: 'px' }, (val) => emitReg({ strokeWidth: val })),
        )
        sec.appendChild(row('描边', sWrap))

        const dashed = Array.isArray(reg.dash) && reg.dash.length > 0
        const dLen = dashed ? Math.max(1, Math.round(Number(reg.dash[0]) || 8)) : 8
        const dGap = dashed ? Math.max(1, Math.round(Number(reg.dash[1] ?? reg.dash[0]) || 4)) : 4
        const dBtn = el('button', `neo-btn${dashed ? ' is-on' : ''}`, dashed ? '虚线' : '实线')
        dBtn.type = 'button'
        dBtn.addEventListener('click', () => emitReg({ dash: dashed ? null : [dLen, dGap] }))
        sec.appendChild(row('线型', dBtn))
        if (dashed) {
          const dashInputs = el('span', 'neo-prop-inline')
          dashInputs.append(
            el('span', 'neo-options__label', '长'),
            numInput(dLen, { min: 1, max: 64, step: 1 }, (val) => emitReg({ dash: [Math.max(1, Math.round(val)), dGap] })),
            el('span', 'neo-options__label', '距'),
            numInput(dGap, { min: 1, max: 64, step: 1 }, (val) => emitReg({ dash: [dLen, Math.max(1, Math.round(val))] })),
          )
          sec.appendChild(row('虚线', dashInputs))
        }
      }
      container.appendChild(sec)
      return
    }
  }

  // ④ 多选摘要
  const sec = section('多选摘要')
  sec.appendChild(row('数量', el('span', 'neo-kv__v', `${selection?.paths?.count ?? entries.length} 项`)))
  const clr = el('button', 'neo-btn neo-btn--wide', '清除选区')
  clr.type = 'button'
  clr.addEventListener('click', () => emit({ action: 'clear-selection' }))
  sec.appendChild(clr)
  container.appendChild(sec)
}
