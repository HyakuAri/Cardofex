/**
 * l6-ui 工具列（仿 PS 单列 / 双列切换）
 *
 * 从命令表渲染图标按钮，组间一条分隔线；顶部提供 PS 风格的单列/双列切换按钮。
 * 保持 `.neo-toolbar__btn` 仅用于命令表里的 9 个核心按钮，保证端到端选择器一致。
 */

import { RAIL, commandById } from './commands.js'
import { icon } from './icons.js'

/**
 * @param {{mount: HTMLElement, bus: {emit:(type:string, payload:object)=>number}}} options
 */
export function createRail({ mount, bus }) {
  if (!mount) throw new Error('[rail] 需要 mount')
  if (!bus) throw new Error('[rail] 需要 bus')

  const head = document.createElement('div')
  head.className = 'neo-rail__head'
  const foldBtn = document.createElement('button')
  foldBtn.type = 'button'
  foldBtn.className = 'neo-rail__fold'
  foldBtn.title = '切换单双列工具栏'
  foldBtn.setAttribute('aria-label', '切换单双列工具栏')

  let wide = false
  function renderFoldIcon() {
    foldBtn.textContent = ''
    const glyph = icon(wide ? 'double-left' : 'double-right')
    if (glyph) foldBtn.appendChild(glyph)
  }
  renderFoldIcon()
  foldBtn.addEventListener('click', () => {
    wide = !wide
    renderFoldIcon()
    bus.emit('action', { action: 'rail-wide', value: wide })
    foldBtn.blur()
  })
  head.appendChild(foldBtn)
  mount.appendChild(head)

  const body = document.createElement('div')
  body.className = 'neo-rail__body'
  mount.appendChild(body)

  /** @type {Map<string, HTMLButtonElement>} */
  const buttons = new Map()

  RAIL.forEach((group, index) => {
    if (index > 0) {
      const separator = document.createElement('div')
      separator.className = 'neo-rail__sep'
      body.appendChild(separator)
    }
    for (const id of group) {
      const command = commandById(id)
      if (!command) continue
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'neo-toolbar__btn'
      button.dataset.action = command.action
      button.title = command.title
      button.setAttribute('aria-label', command.label)
      const glyph = icon(command.icon)
      if (glyph) button.appendChild(glyph)
      else button.textContent = command.label
      button.addEventListener('click', () => {
        bus.emit('action', { action: command.action })
        button.blur()
      })
      body.appendChild(button)
      buttons.set(command.action, button)
    }
  })

  const TOOL_ACTIONS = new Set(['select', 'pen', 'region', 'station', 'rail', 'passage', 'poi', 'text', 'measure', 'basemap'])

  /**
   * @param {object} state store.getState()
   * @param {{toolId?:string, debug?:boolean}} [toolStatus]
   */
  function update(state, toolStatus = {}) {
    const undo = buttons.get('undo')
    const redo = buttons.get('redo')
    if (undo) undo.disabled = !state?.canUndo
    if (redo) redo.disabled = !state?.canRedo
    for (const action of TOOL_ACTIONS) {
      const button = buttons.get(action)
      if (button) button.classList.toggle('is-active', toolStatus.toolId === action)
    }
    const debug = buttons.get('debug')
    if (debug) {
      const on = toolStatus.debug === true || state?.debug === true
      debug.classList.toggle('is-active', on)
      debug.setAttribute('aria-pressed', on ? 'true' : 'false')
    }
  }

  return {
    el: mount,
    buttons,
    update,
    destroy() {
      mount.textContent = ''
    },
  }
}
