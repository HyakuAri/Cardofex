/**
 * l4-tools · 纯净文字注记工具（D56：字号、字间距横向拉宽、颜色、描边、对齐与旋转，零 DOM）
 */

import { screenToWorld } from '../l0-geom/view.js'

/**
 * @param {{
 *   ctx: { getState:Function, dispatch:Function },
 *   commands: { addTextNote:Function },
 *   getView: () => object,
 *   onOverlayChange?: () => void,
 *   onRequestInlineEdit?: (req:object) => void,
 * }} options
 */
export function createTextTool(options) {
  const { getView } = options
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const onRequestInlineEdit = typeof options.onRequestInlineEdit === 'function' ? options.onRequestInlineEdit : () => {}

  let size = 28
  let letterSpacing = 0
  let strokeWidth = 3
  let color = '#3C4658'
  let stroke = '#FFFFFF'
  let align = 'center'
  let rotation = 0
  let hint = '文字'

  function pointerDown(input) {
    if (input?.button !== undefined && input.button !== 0) return false
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const world = screenToWorld(getView(), screen.x, screen.y)
    onRequestInlineEdit({
      kind: 'text-new',
      x: world.x,
      y: world.y,
      style: { size, letterSpacing, strokeWidth, color, stroke, align, rotation },
    })
    hint = ''
    onOverlayChange()
    return true
  }

  return {
    id: 'text',
    pointerDown,
    pointerMove: () => false,
    pointerUp: () => false,
    keyDown: () => false,
    keyUp: () => false,
    overlay: () => [],
    setParams(patch = {}) {
      if (Number.isFinite(Number(patch.size))) size = Math.max(8, Math.min(200, Number(patch.size)))
      if (Number.isFinite(Number(patch.letterSpacing))) letterSpacing = Math.max(0, Math.min(200, Number(patch.letterSpacing)))
      if (Number.isFinite(Number(patch.strokeWidth))) strokeWidth = Math.max(0, Math.min(24, Number(patch.strokeWidth)))
      if (typeof patch.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(patch.color)) color = patch.color
      if (patch.stroke === 'none' || (typeof patch.stroke === 'string' && /^#[0-9a-f]{3,8}$/i.test(patch.stroke))) stroke = patch.stroke
      if (['left', 'center', 'right'].includes(patch.align)) align = patch.align
      if (Number.isFinite(Number(patch.rotation))) rotation = Number(patch.rotation)
      onOverlayChange()
    },
    getParams() {
      return { size, letterSpacing, strokeWidth, color, stroke, align, rotation }
    },
    status() {
      return { hint }
    },
    deactivate() {},
  }
}
