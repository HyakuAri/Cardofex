/**
 * l6-ui · 画布原位内联输入框（供 POI 命名与纯净文字输入共用，零错位）
 */

import { worldToScreen } from '../l0-geom/view.js'

/**
 * @param {{ mount: HTMLElement, getView: () => object, onCommit: (res:object) => void, onCancel?: () => void }} options
 */
export function createInlineEditor({ mount, getView, onCommit, onCancel }) {
  let active = null // { el, req }

  function close() {
    if (!active) return
    const prev = active
    active = null
    prev.el.remove()
  }

  function commit() {
    if (!active) return
    const { el, req } = active
    const value = el.value.trim()
    close()
    onCommit({ ...req, value })
  }

  function cancel() {
    if (!active) return
    close()
    onCancel?.()
  }

  function open(req) {
    commit()
    if (!req) return
    const view = getView()
    const sp = worldToScreen(view, Number(req.x) || 0, Number(req.y) || 0)
    const input = document.createElement('input')
    input.type = 'text'
    input.className = 'neo-inline-edit'
    input.value = String(req.initialText ?? '')
    input.placeholder = req.kind === 'poi' ? '名称' : '文字'
    input.maxLength = 60
    input.spellcheck = false

    const w = 180
    const left = Math.max(8, Math.min((view.width || 800) - w - 8, Math.round(sp.x - w / 2)))
    const top = Math.max(8, Math.min((view.height || 600) - 36, Math.round(sp.y - 16)))
    input.style.left = `${left}px`
    input.style.top = `${top}px`
    input.style.width = `${w}px`

    input.addEventListener('pointerdown', (e) => e.stopPropagation())
    input.addEventListener('pointermove', (e) => e.stopPropagation())
    input.addEventListener('keydown', (e) => {
      e.stopPropagation()
      if (e.key === 'Enter') {
        e.preventDefault()
        commit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        cancel()
      }
    })
    input.addEventListener('blur', () => commit())

    active = { el: input, req }
    mount.appendChild(input)
    requestAnimationFrame(() => {
      if (active?.el === input) {
        input.focus({ preventScroll: true })
        input.select()
      }
    })
  }

  return {
    open,
    commit,
    cancel,
    isOpen: () => Boolean(active),
  }
}
