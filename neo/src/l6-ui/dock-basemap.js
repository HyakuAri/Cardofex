/**
 * l6-ui · 右栏「属性」底图检查器（底图工具 B 激活时接管属性面板）
 *
 * 1. 导入底图入口；
 * 2. 选中底图属性：名称、原图分辨率、当前 1px→m 映射、置顶参考/置底切换、透明度、旋转、
 *    主画布两点校准比例、解锁手动缩放（含警示）、定位、导出原图、删除；
 * 3. 常驻已导入底图列表（隐藏后可随时找回）。
 */

import { basemapMetersPerPixel } from '../l0-geom/measure.js'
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

/**
 * 若当前工具为 `basemap`，渲染底图属性检查器并返回 true。
 * @param {HTMLElement} container
 * @param {object} data
 * @param {(payload:object)=>void} emit
 * @returns {boolean}
 */
export function renderBasemapPropsPane(container, data, emit) {
  if (data.toolId !== 'basemap') return false

  const project = data.project
  const list = Array.isArray(project?.basemaps) ? project.basemaps : []
  const crsScale = Number.isFinite(project?.crs?.scale) && project.crs.scale > 0 ? project.crs.scale : 1
  const bmInfo = data.basemapInfo ?? {}
  const selected = list.find((b) => b && b.id === bmInfo.selectedId) ?? null
  const calib = bmInfo.calibration ?? { active: false, points: 0, pixelDist: 0 }

  // 头部
  const head = el('div', 'neo-prop-head')
  const g = icon('basemap')
  if (g) head.appendChild(g)
  head.appendChild(el('span', '', '底图'))
  container.appendChild(head)

  // 导入按钮
  const sImport = section('底图导入')
  const impBtn = el('button', 'neo-btn neo-btn--wide', '导入底图图片')
  impBtn.type = 'button'
  impBtn.addEventListener('click', () => {
    emit({ action: 'basemap-import' })
    impBtn.blur()
  })
  sImport.appendChild(impBtn)
  container.appendChild(sImport)

  // 当前选中底图属性
  if (selected) {
    const sSel = section('当前底图')

    const nameIn = document.createElement('input')
    nameIn.type = 'text'
    nameIn.className = 'neo-text-input'
    nameIn.value = selected.originalName || '底图'
    nameIn.setAttribute('aria-label', '底图名称')
    nameIn.addEventListener('change', () => {
      emit({ action: 'basemap-update', id: selected.id, patch: { originalName: nameIn.value.trim() || '底图' } })
      nameIn.blur()
    })
    sSel.appendChild(row('名称', nameIn))

    if (selected.naturalWidth > 0 && selected.naturalHeight > 0) {
      sSel.appendChild(row('原图', el('span', 'neo-kv__v', `${selected.naturalWidth} × ${selected.naturalHeight} px`)))
      const mpp = basemapMetersPerPixel(selected, crsScale)
      if (mpp > 0) {
        const mppTxt = mpp < 1 ? mpp.toFixed(3) : mpp.toFixed(2)
        sSel.appendChild(row('比例映射', el('span', 'neo-kv__v', `1 px = ${mppTxt} m`)))
      }
    }
    sSel.appendChild(
      row('画布尺寸', el('span', 'neo-kv__v', `${(selected.worldWidth || 0).toFixed(2)} × ${(selected.worldHeight || 0).toFixed(2)} km`)),
    )

    // 置顶参考 / 置底
    const placeWrap = el('span', 'neo-prop-inline')
    const topBtn = el('button', `neo-btn${selected.placement === 'top' ? ' is-on' : ''}`, '置顶参考')
    topBtn.type = 'button'
    topBtn.addEventListener('click', () => {
      emit({ action: 'basemap-update', id: selected.id, patch: { placement: 'top' } })
      topBtn.blur()
    })
    const botBtn = el('button', `neo-btn${selected.placement !== 'top' ? ' is-on' : ''}`, '置底')
    botBtn.type = 'button'
    botBtn.addEventListener('click', () => {
      emit({ action: 'basemap-update', id: selected.id, patch: { placement: 'bottom' } })
      botBtn.blur()
    })
    placeWrap.append(topBtn, botBtn)
    sSel.appendChild(row('叠放', placeWrap))

    // 透明度滑杆
    const opWrap = el('span', 'neo-prop-inline')
    const opSlider = document.createElement('input')
    opSlider.type = 'range'
    opSlider.className = 'neo-range'
    opSlider.min = '5'
    opSlider.max = '100'
    opSlider.step = '1'
    opSlider.value = String(Math.round((selected.opacity ?? 0.5) * 100))
    const opVal = el('span', 'neo-kv__v', `${opSlider.value}%`)
    opSlider.addEventListener('input', () => {
      opVal.textContent = `${opSlider.value}%`
      emit({ action: 'basemap-update', id: selected.id, patch: { opacity: Number(opSlider.value) / 100 } })
    })
    opWrap.append(opSlider, opVal)
    sSel.appendChild(row('透明度', opWrap))

    // 旋转角度
    const rotBox = el('span', 'neo-prop-num')
    const rotIn = document.createElement('input')
    rotIn.type = 'number'
    rotIn.className = 'neo-num-input'
    rotIn.min = '-180'
    rotIn.max = '180'
    rotIn.step = '1'
    rotIn.value = String(selected.rotation ?? 0)
    rotIn.addEventListener('change', () => {
      const v = Number(rotIn.value)
      if (Number.isFinite(v)) emit({ action: 'basemap-update', id: selected.id, patch: { rotation: v } })
      rotIn.blur()
    })
    rotBox.append(rotIn, el('span', 'neo-options__unit', '°'))
    sSel.appendChild(row('旋转', rotBox))

    // 比例校准按钮
    const calBtn = el('button', `neo-btn neo-btn--wide${calib.active ? ' is-on' : ''}`, calib.active ? '退出比例校准' : '主画布校准比例')
    calBtn.type = 'button'
    calBtn.addEventListener('click', () => {
      emit({ action: calib.active ? 'basemap-calib-cancel' : 'basemap-calib-start' })
      calBtn.blur()
    })
    sSel.appendChild(calBtn)

    // 解锁手动缩放
    const unlocked = selected.scaleLocked === false
    const lockBtn = el('button', `neo-btn${unlocked ? ' is-on' : ''}`, unlocked ? '已解锁缩放' : '已锁定比例')
    lockBtn.type = 'button'
    lockBtn.addEventListener('click', () => {
      emit({ action: 'basemap-update', id: selected.id, patch: { scaleLocked: unlocked } })
      lockBtn.blur()
    })
    sSel.appendChild(row('缩放锁', lockBtn))
    if (unlocked) {
      sSel.appendChild(el('div', 'neo-bm-warn', '手动缩放会改变已校准比例'))
    }

    // 操作按钮
    const actGrid = el('div', 'neo-btn-grid')
    const focusBtn = el('button', 'neo-btn', '定位')
    focusBtn.type = 'button'
    focusBtn.addEventListener('click', () => {
      emit({ action: 'basemap-focus', id: selected.id })
      focusBtn.blur()
    })
    const expBtn = el('button', 'neo-btn', '导出原图')
    expBtn.type = 'button'
    expBtn.addEventListener('click', () => {
      emit({ action: 'basemap-export', id: selected.id })
      expBtn.blur()
    })
    const delBtn = el('button', 'neo-btn neo-btn--danger', '删除')
    delBtn.type = 'button'
    delBtn.addEventListener('click', () => {
      emit({ action: 'basemap-delete', id: selected.id })
      delBtn.blur()
    })
    actGrid.append(focusBtn, expBtn, delBtn)
    sSel.appendChild(actGrid)

    container.appendChild(sSel)
  }

  // 常驻底图列表（隐藏后也能找回）
  const sList = section(`已导入底图（${list.length}）`)
  if (!list.length) {
    sList.appendChild(el('div', 'neo-measure-note', '暂无底图'))
  } else {
    const ul = el('div', 'neo-bm-list')
    for (const bm of list) {
      if (!bm?.id) continue
      const hidden = bm.visible === false
      const isSel = bm.id === bmInfo.selectedId
      const item = el('div', `neo-bm-row${isSel ? ' is-selected' : ''}${hidden ? ' is-hidden' : ''}`)

      const eyeBtn = el('button', `neo-layer-icon${hidden ? ' is-off' : ''}`)
      eyeBtn.type = 'button'
      eyeBtn.title = hidden ? '显示' : '隐藏'
      const eg = icon(hidden ? 'eye-off' : 'eye')
      if (eg) eyeBtn.appendChild(eg)
      eyeBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        emit({ action: 'basemap-update', id: bm.id, patch: { visible: hidden } })
        eyeBtn.blur()
      })

      const name = el('span', 'neo-bm-row__name', bm.originalName || bm.id)
      const badge = el('span', 'neo-bm-row__badge', bm.placement === 'top' ? '顶' : '底')

      const rmBtn = el('button', 'neo-layer-icon')
      rmBtn.type = 'button'
      rmBtn.title = '删除'
      const cg = icon('close')
      if (cg) rmBtn.appendChild(cg)
      rmBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        emit({ action: 'basemap-delete', id: bm.id })
        rmBtn.blur()
      })

      item.addEventListener('click', () => {
        emit({ action: 'basemap-select', id: bm.id })
      })
      item.append(eyeBtn, name, badge, rmBtn)
      ul.appendChild(item)
    }
    sList.appendChild(ul)
  }
  container.appendChild(sList)

  return true
}
