/**
 * neo · 调试面板（`?debug=1`）
 *
 * 画布上给"编号"（`debug-decorate.js`），这里给**可复制的数字**：选中地址、悬停命中、
 * 吸附目标与距离、拖动计划、草稿状态、每条路的节点/段/level、事件流。
 *
 * 面板是临时壳（与右键菜单同级）：布局、字体都不是最终界面，只求"看得清、抄得走"。
 * 取数全部由 `main.js` 每帧传入，本文件不 import 业务模块。
 */

import { formatEvent } from '../debug-log.js'
import { isDebug } from '../debug.js'

const SECTIONS = [
  ['head', '#1F2937'],
  ['selection', '#0B7A44'],
  ['hover', '#D35400'],
  ['snap', '#FF8A00'],
  ['drag', '#1D4ED8'],
  ['draft', '#7B3FA0'],
  ['roads', '#374151'],
  ['regions', '#00695C'],
  ['refs', '#C2185B'],
  ['events', '#6B7280'],
]

const SECTION_LABEL = {
  head: '视图',
  selection: '选择',
  hover: '悬停',
  snap: '吸附',
  drag: '拖动',
  draft: '草稿',
  roads: '道路',
  regions: '地块',
  refs: '引用',
  events: '事件',
}

export function createDebugPanel(options = {}) {
  // 没有 `?debug=1` 就彻底不建：面板是一个 DOM 层，会吞掉画布点击。
  if (!isDebug()) return null
  const mount = options.mount ?? (typeof document !== 'undefined' ? document.body : null)
  if (!mount) return null
  const inline = options.inline === true
  const el = document.createElement('div')
  el.id = 'neo-debug-panel'
  if (inline) {
    el.className = 'neo-debug'
  } else {
    el.style.cssText = [
      'position:fixed',
      'right:8px',
      'top:56px',
      'z-index:10',
      'width:380px',
      'max-height:calc(100vh - 80px)',
      'overflow:auto',
      'font:11px/1.45 ui-monospace,Consolas,monospace',
      'color:#111827',
      'background:rgba(255,255,255,.94)',
      'border:1px solid #d1d5db',
      'border-radius:6px',
      'box-shadow:0 6px 24px rgba(0,0,0,.12)',
      'padding:8px 10px',
      'user-select:text',
    ].join(';')
  }
  mount.appendChild(el)

  let frozen = false
  let lastText = ''

  el.addEventListener('dblclick', () => {
    frozen = !frozen
    el.style.outline = frozen ? '2px solid #F59E0B' : 'none'
  })

  function section(title, lines, color) {
    if (!lines.length) return ''
    const head = inline
      ? `<div class="neo-debug__title">${title}</div>`
      : `<div style="color:${color};font-weight:700;margin-top:6px">${title}</div>`
    return head + lines.map((line) => `<div>${escapeHtml(line)}</div>`).join('')
  }

  /**
   * @param {{head:string[], selection:string[], hover:string[], snap:string[], drag:string[],
   *          draft:string[], roads:string[], refs:string[], events:string[]}} data
   */
  function update(data) {
    if (frozen) return
    const html = SECTIONS.map(([key, color]) => section(SECTION_LABEL[key] ?? key, data[key] ?? [], color)).join('')
    if (html === lastText) return
    lastText = html
    el.innerHTML = html
  }

  return { element: el, update, isFrozen: () => frozen }
}

function escapeHtml(text) {
  return String(text).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch])
}

/** 把事件列表变成面板里的几行（最近的在下） */
export function eventLines(events, limit = 14) {
  return events.slice(-limit).map((event) => formatEvent(event))
}
