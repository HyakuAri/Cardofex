/**
 * l6-ui · 右栏上组「测量」标签页
 *
 * 汇总展示：
 * 1. 选择要素自动测算（连续无分叉道路 / 轨道 / 逻辑线路 / 地块净面积与周长 / POI 范围面积与周长）；
 * 2. 测量工具（D）手绘折线测距 / 面积测量的实时与定格读数（公制 + 英制同步）。
 */

import {
  formatAreaImperial,
  formatAreaMetric,
  formatLengthImperial,
  formatLengthMetric,
  measureSelection,
} from '../l0-geom/measure.js'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function kvRow(k, v) {
  const row = el('div', 'neo-prop-row')
  row.append(el('span', 'neo-prop-row__k', k), el('span', 'neo-kv__v', v))
  return row
}

function section(title) {
  const sec = el('div', 'neo-prop-sec')
  sec.appendChild(el('div', 'neo-prop-sec__title', title))
  return sec
}

/**
 * 渲染右侧「测量」标签页。
 * @param {HTMLElement} container
 * @param {object} data
 * @param {(payload:object)=>void} emit
 */
export function renderMeasurePane(container, data, emit, manual = false) {
  container.textContent = ''

  const { project, selection, railInfo, measureResult, toolId } = data

  // ① 选中要素 / 线路自动测算
  const large = !manual && (selection?.paths?.count ?? selection?.entries?.length ?? 0) > 20000
  const selRes = large
    ? { valid: false, message: '大选区测算可能耗时较长' }
    : measureSelection(project, selection, railInfo?.inspectedLine ?? null)
  const sSel = section('选区测算')

  if (large) {
    const calculate = el('button', 'neo-btn', '测算当前选区')
    calculate.addEventListener('click', () => renderMeasurePane(container, data, emit, true))
    sSel.appendChild(calculate)
  }
  if (selRes.valid) {
    if (selRes.kind === 'road' || selRes.kind === 'rail') {
      sSel.appendChild(kvRow('对象', `${selRes.label} ${selRes.closed ? '闭环' : '连续'}`))
      sSel.appendChild(kvRow('公制长度', formatLengthMetric(selRes.lengthKm)))
      sSel.appendChild(kvRow('英制长度', formatLengthImperial(selRes.lengthKm)))
      sSel.appendChild(kvRow('构成', `${selRes.featureCount} 条 ${selRes.segmentCount} 段`))
    } else if (selRes.kind === 'line') {
      sSel.appendChild(kvRow('线路', selRes.title))
      sSel.appendChild(kvRow('形态', selRes.branchNote))
      sSel.appendChild(kvRow('公制里程', formatLengthMetric(selRes.lengthKm)))
      sSel.appendChild(kvRow('英制里程', formatLengthImperial(selRes.lengthKm)))
      sSel.appendChild(kvRow('构成', `${selRes.featureCount} 条 ${selRes.segmentCount} 段`))
    } else if (selRes.kind === 'region') {
      sSel.appendChild(kvRow('对象', selRes.count > 1 ? `${selRes.count} 个地块` : '地块'))
      sSel.appendChild(kvRow('净面积', formatAreaMetric(selRes.areaSqKm)))
      sSel.appendChild(kvRow('英制面积', formatAreaImperial(selRes.areaSqKm)))
      sSel.appendChild(kvRow('总周长', `${formatLengthMetric(selRes.perimeterKm)} / ${formatLengthImperial(selRes.perimeterKm)}`))
      if (selRes.holeCount > 0) {
        sSel.appendChild(kvRow('外环周长', formatLengthMetric(selRes.outerPerimeterKm)))
        sSel.appendChild(kvRow('镂空周长', `${formatLengthMetric(selRes.holePerimeterKm)}（${selRes.holeCount} 洞）`))
      }
    } else if (selRes.kind === 'poi') {
      sSel.appendChild(kvRow('对象', selRes.count > 1 ? `${selRes.count} 个 POI 范围` : 'POI 范围'))
      sSel.appendChild(kvRow('面积', formatAreaMetric(selRes.areaSqKm)))
      sSel.appendChild(kvRow('英制面积', formatAreaImperial(selRes.areaSqKm)))
      sSel.appendChild(kvRow('周长', `${formatLengthMetric(selRes.perimeterKm)} / ${formatLengthImperial(selRes.perimeterKm)}`))
    }
  } else {
    const empty = el('div', 'neo-measure-note', selRes.message || '未选中要素')
    sSel.appendChild(empty)
  }
  container.appendChild(sSel)

  // ② 测量工具（D）手绘测算（开环测距，闭合测面积与周长）
  const sDraw = section('测量工具')
  const hasDraw = measureResult && measureResult.pointCount > 0
  if (hasDraw) {
    if (measureResult.closed) {
      sDraw.appendChild(kvRow('形态', measureResult.locked ? '闭合 已定格' : '闭合预览'))
      sDraw.appendChild(kvRow('公制面积', formatAreaMetric(measureResult.areaSqKm)))
      sDraw.appendChild(kvRow('英制面积', formatAreaImperial(measureResult.areaSqKm)))
      sDraw.appendChild(kvRow('公制周长', formatLengthMetric(measureResult.perimeterKm)))
      sDraw.appendChild(kvRow('英制周长', formatLengthImperial(measureResult.perimeterKm)))
    } else {
      sDraw.appendChild(kvRow('形态', measureResult.locked ? '折线 已定格' : '折线'))
      sDraw.appendChild(kvRow('公制总长', formatLengthMetric(measureResult.totalKm)))
      sDraw.appendChild(kvRow('英制总长', formatLengthImperial(measureResult.totalKm)))
      sDraw.appendChild(kvRow('点数', `${measureResult.pointCount} 点`))
    }

    if (Array.isArray(measureResult.segments) && measureResult.segments.length > 0) {
      const list = el('div', 'neo-measure-segs')
      const cap = Math.min(measureResult.segments.length, 24)
      for (let i = 0; i < cap; i++) {
        const seg = measureResult.segments[i]
        const item = el('div', 'neo-measure-seg')
        item.append(
          el('span', 'neo-measure-seg__idx', `段 ${i + 1}`),
          el('span', 'neo-measure-seg__val', `${formatLengthMetric(seg.lengthKm)}  ${Math.round(seg.bearing)}°`),
        )
        list.appendChild(item)
      }
      sDraw.appendChild(list)
    }

    const actions = el('div', 'neo-btn-grid')
    if (toolId !== 'measure') {
      const goBtn = el('button', 'neo-btn', '进入测量')
      goBtn.type = 'button'
      goBtn.addEventListener('click', () => {
        emit({ action: 'measure' })
        goBtn.blur()
      })
      actions.appendChild(goBtn)
    }
    const clrBtn = el('button', 'neo-btn', '清空测量')
    clrBtn.type = 'button'
    clrBtn.addEventListener('click', () => {
      emit({ action: 'measure-clear' })
      clrBtn.blur()
    })
    actions.appendChild(clrBtn)
    sDraw.appendChild(actions)
  } else {
    sDraw.appendChild(el('div', 'neo-measure-note', '暂无手绘测量记录'))
    if (toolId !== 'measure') {
      const goBtn = el('button', 'neo-btn neo-btn--wide', '使用测量工具（D）')
      goBtn.type = 'button'
      goBtn.addEventListener('click', () => {
        emit({ action: 'measure' })
        goBtn.blur()
      })
      sDraw.appendChild(goBtn)
    }
  }
  container.appendChild(sDraw)
}
