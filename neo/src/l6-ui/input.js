/**
 * l6-ui · 输入接线（Pointer / 键盘 → 工具）
 *
 * 只做归一化与转发，不改数据、不算选择：
 * - 左键 → 当前工具；中键 / 空格 + 左键 → 平移（§0.1、§0.5）；
 * - 键盘：`Space` 平移、`Alt` 拦菜单、`Tab` 拦焦点（Ctrl/Alt 按住时**不拦**，§6.2 坑②），
 *   其余转发给工具（Esc / Ctrl+A / Delete / Ctrl+Z/Y / Shift 边沿）。
 *
 * 滚轮缩放在 `main.js` 里（原有装配），这里不重复接。
 */

import { isDebug } from '../debug.js'
import { record } from '../debug-log.js'

function screensOf(canvas, event) {
  const rect = canvas.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function modifiersOf(event) {
  return { shift: !!event.shiftKey, alt: !!event.altKey, ctrl: !!event.ctrlKey }
}

/** 需要拦掉默认行为的组合（其余交给浏览器） */
function shouldPreventKey(event) {
  const key = event.key
  if (key === ' ' || event.code === 'Space') return true
  if (key === 'Alt') return true
  if (key === 'Tab') return !(event.ctrlKey || event.altKey)
  if (key === 'Backspace') return true
  const low = typeof key === 'string' ? key.toLowerCase() : ''
  if (event.ctrlKey && !event.altKey && !event.metaKey && ['a', 'z', 'y', 'c', 'x', 'v', 's', 'o'].includes(low)) return true
  return false
}

/**
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   getView: () => object,
 *   setView: (view: object) => void,
 *   tools: {pointerDown:Function, pointerMove:Function, pointerUp:Function,
 *           keyDown:Function, keyUp:Function, cancel:Function, status:Function},
 *   requestRedraw: () => void,
 *   override?: {
 *     isActive: () => boolean,
 *     cursor?: () => string,
 *     pointerDown?: (event: object) => boolean | void,
 *     pointerMove?: (event: object) => boolean | void,
 *     pointerUp?: (event: object) => boolean | void,
 *     keyDown?: (event: object) => boolean | void,
 *     keyUp?: (event: object) => boolean | void,
 *     cancel?: () => void,
 *   },
 * }} options
 */
export function attachInputs({
  canvas,
  getView,
  setView,
  tools,
  requestRedraw,
  override,
  onUndo,
  onRedo,
  onCopy,
  onCut,
  onPaste,
  onSave,
  onOpen,
  onEscapeTask,
}) {
  if (!canvas) throw new Error('[input] 需要 canvas')

  let spaceHeld = false
  let pan = null
  let activePointer = null
  /** 高优先级覆盖态（如吸管取色）正在持有的指针 id：整次按下→抬起都不透传给底层工具 */
  let overridePointer = null
  /** 右键按住（A2：右键按住 + 左键 = 切点型；右键抬起才决定弹不弹菜单） */
  let rightHeld = false

  function isOverrideActive() {
    return Boolean(override?.isActive?.())
  }

  function setCursor(value) {
    canvas.style.cursor = value
  }

  function idleCursor() {
    if (pan) return 'grabbing'
    if (spaceHeld) return 'grab'
    if (isOverrideActive()) {
      const ovCss = override.cursor?.()
      return typeof ovCss === 'string' && ovCss ? ovCss : 'crosshair'
    }
    // B2：CSS 光标只认 `cursorCss`（字符串）；拿不到就回 default。
    // 以前这里读 `status().cursor`，而它被同名键覆盖成了 `{x,y}` → `style.cursor` 赋值非法 → 光标卡死。
    const css = tools.status()?.cursorCss
    return typeof css === 'string' && css ? css : 'default'
  }

  function onPointerDown(event) {
    if (event.button === 1 || (event.button === 0 && spaceHeld)) {
      event.preventDefault()
      pan = { pointerId: event.pointerId, last: screensOf(canvas, event) }
      activePointer = event.pointerId
      canvas.setPointerCapture?.(event.pointerId)
      setCursor('grabbing')
      return
    }
    if (isOverrideActive()) {
      if (event.button !== 0 && event.button !== 2) return
      event.preventDefault()
      overridePointer = event.pointerId
      canvas.setPointerCapture?.(event.pointerId)
      const screen = screensOf(canvas, event)
      override.pointerDown?.({ ...screen, modifiers: modifiersOf(event), button: event.button })
      setCursor(idleCursor())
      requestRedraw()
      return
    }
    if (event.button !== 0 && event.button !== 2) return
    record('pointerdown', {
      button: event.button,
      x: Math.round(event.offsetX),
      y: Math.round(event.offsetY),
      ctrl: event.ctrlKey,
      shift: event.shiftKey,
      alt: event.altKey,
      buttons: event.buttons,
    })
    if (event.button === 2) {
      // 右键 = 编辑面（钢笔退一步 / 节点插删点 / A2 的切点型 / A4 小菜单）
      const screen = screensOf(canvas, event)
      rightHeld = true
      canvas.setPointerCapture?.(event.pointerId)
      tools.pointerDown({ ...screen, modifiers: modifiersOf(event), button: 2 })
      setCursor(idleCursor())
      requestRedraw()
      return
    }
    activePointer = event.pointerId
    canvas.setPointerCapture?.(event.pointerId)
    const screen = screensOf(canvas, event)
    tools.pointerDown({ ...screen, modifiers: modifiersOf(event) })
    setCursor(idleCursor())
    requestRedraw()
  }

  // Pointer Events 不会为已按住右键时的第二个按键再发 pointerdown。
  function onMouseDown(event) {
    if (pan || spaceHeld || isOverrideActive() || overridePointer !== null || !rightHeld || event.button !== 0 || (event.buttons & 3) !== 3) return
    tools.pointerDown({ ...screensOf(canvas, event), modifiers: modifiersOf(event), rightChord: true })
    setCursor(idleCursor())
    requestRedraw()
  }

  function onPointerMove(event) {
    const screen = screensOf(canvas, event)
    if (pan) {
      // B2：手指/按键已经松开却还在 pan（pointerup 丢了）→ 当场自愈，否则后续左键全部被当平移
      if (event.buttons === 0) {
        endPan()
        setCursor(idleCursor())
        return
      }
      const dx = screen.x - pan.last.x
      const dy = screen.y - pan.last.y
      pan.last = screen
      if (dx || dy) {
        const view = getView()
        setView({ ...view, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy })
        requestRedraw()
      }
      return
    }
    if (isOverrideActive() || overridePointer !== null) {
      const consumed = override?.pointerMove?.({ ...screen, modifiers: modifiersOf(event) }) === true
      setCursor(idleCursor())
      if (consumed) requestRedraw()
      return
    }
    if (activePointer !== null && event.pointerId !== activePointer) return
    const consumed = tools.pointerMove({ ...screen, modifiers: modifiersOf(event) })
    setCursor(idleCursor())
    // 悬停也要重画（B4：吸附标记 / 虚拟节点标记）；工具返回 true = 画面变了。
    // `?debug=1` 时**每次移动都重画**：画布上的悬停地址（`dbg:hover`）要跟着光标走 ——
    // 否则只有"吸附目标变化"那一刻才重画，悬停命中看起来像没生效（2026-12-05 补地块调试时抓到）。
    if (consumed || tools.status()?.gesture || isDebug()) requestRedraw()
  }

  function endPan() {
    if (!pan) return false
    pan = null
    if (activePointer !== null) canvas.releasePointerCapture?.(activePointer)
    activePointer = null
    setCursor(idleCursor())
    return true
  }

  function finishRight(event) {
    rightHeld = false
    tools.pointerUp({ ...screensOf(canvas, event), modifiers: modifiersOf(event), button: 2 })
    setCursor(idleCursor())
    requestRedraw()
  }

  function finishLeft(event) {
    activePointer = null
    tools.pointerUp({ ...screensOf(canvas, event), modifiers: modifiersOf(event) })
    setCursor(idleCursor())
    requestRedraw()
  }

  function onMouseUp(event) {
    if (pan || isOverrideActive() || overridePointer !== null || event.buttons === 0) return
    // 组合键先松其中一键时只有 mouseup；保留指针捕获到最后一键松开。
    if (event.button === 2 && rightHeld) finishRight(event)
    if (event.button === 0 && activePointer !== null) finishLeft(event)
  }

  function onPointerUp(event) {
    if (pan) {
      // B2：只有"平移那个键"抬起来才结束平移。以前任何键的 pointerup 都被这里吃掉，
      // 一旦中键的 up 丢了，后面所有左键点击的 up 都会变成 endPan（选不中，也没有提示）。
      if (event.button === 1 || event.button === 0) {
        endPan()
        return
      }
      return
    }
    if (overridePointer !== null) {
      if (event.pointerId === undefined || event.pointerId === overridePointer) {
        canvas.releasePointerCapture?.(overridePointer)
        overridePointer = null
        override?.pointerUp?.({ ...screensOf(canvas, event), modifiers: modifiersOf(event), button: event.button })
        setCursor(idleCursor())
      }
      return
    }
    if (isOverrideActive()) return
    if (event.button === 2 && rightHeld) finishRight(event)
    if (event.button === 0 && event.pointerId === activePointer) finishLeft(event)
  }

  /** B2 兜底：中键在画布/窗口外松开时，canvas 上可能收不到 pointerup —— 在 window 上再收一次 */
  function onWindowPointerUp(event) {
    if (overridePointer !== null && (event.pointerId === undefined || event.pointerId === overridePointer)) {
      overridePointer = null
      setCursor(idleCursor())
    }
    if (!pan) return
    if (pan.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== pan.pointerId) return
    endPan()
    setCursor(idleCursor())
    requestRedraw()
  }

  function onPointerCancel() {
    rightHeld = false
    if (pan) {
      endPan()
      return
    }
    if (overridePointer !== null || isOverrideActive()) {
      overridePointer = null
      override?.cancel?.()
      setCursor(idleCursor())
      requestRedraw()
      return
    }
    tools.cancel()
    activePointer = null
    setCursor(idleCursor())
    requestRedraw()
  }

  function onKeyDown(event) {
    if (event.key === ' ' || event.code === 'Space') {
      spaceHeld = true
      event.preventDefault()
      setCursor(idleCursor())
      return
    }
    if (isOverrideActive()) {
      if (event.key === 'Escape') {
        event.preventDefault()
        override.cancel?.()
        setCursor(idleCursor())
        requestRedraw()
        return
      }
      if (event.key === 'Tab' && !(event.ctrlKey || event.altKey)) event.preventDefault()
      if (override.keyDown?.({ key: event.key, modifiers: modifiersOf(event), repeat: event.repeat }) === true) {
        event.preventDefault()
        setCursor(idleCursor())
        requestRedraw()
      }
      return
    }
    const activeTag = typeof document !== 'undefined' ? document.activeElement?.tagName : ''
    const editingInput =
      activeTag === 'INPUT' ||
      activeTag === 'TEXTAREA' ||
      activeTag === 'SELECT' ||
      (typeof document !== 'undefined' && document.activeElement?.isContentEditable)
    if (editingInput) return
    if (event.key === 'Escape' && typeof onEscapeTask === 'function' && onEscapeTask()) {
      event.preventDefault()
      requestRedraw()
      return
    }
    if (event.key === 'Alt') event.preventDefault()
    // Ctrl/Alt + Tab 留给浏览器切标签页（§6.2 坑②），不转发
    if (event.key === 'Tab' && (event.ctrlKey || event.altKey)) return
    if (shouldPreventKey(event)) event.preventDefault()
    record('keydown', { key: event.key, ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, repeat: event.repeat })
    let handled = tools.keyDown({ key: event.key, modifiers: modifiersOf(event), repeat: event.repeat })
    // 全局快捷兜底（撤销/重做/复制/剪切/粘贴/保存/打开）：工具未消费时生效
    if (!handled && event.ctrlKey && !event.altKey && !event.metaKey) {
      const low = String(event.key ?? '').toLowerCase()
      if (low === 'z' && !event.shiftKey && typeof onUndo === 'function') {
        onUndo()
        handled = true
      } else if ((low === 'y' || (low === 'z' && event.shiftKey)) && typeof onRedo === 'function') {
        onRedo()
        handled = true
      } else if (low === 'c' && !event.shiftKey && typeof onCopy === 'function') {
        onCopy()
        handled = true
      } else if (low === 'x' && !event.shiftKey && typeof onCut === 'function') {
        onCut()
        handled = true
      } else if (low === 'v' && !event.shiftKey && typeof onPaste === 'function') {
        onPaste()
        handled = true
      } else if (low === 's' && !event.shiftKey && typeof onSave === 'function') {
        onSave()
        handled = true
      } else if (low === 'o' && !event.shiftKey && typeof onOpen === 'function') {
        onOpen()
        handled = true
      }
    }
    if (handled) {
      setCursor(idleCursor())
      requestRedraw()
    }
  }

  function onKeyUp(event) {
    if (event.key === ' ' || event.code === 'Space') {
      spaceHeld = false
      setCursor(idleCursor())
      return
    }
    if (isOverrideActive()) {
      const handled = override.keyUp?.({ key: event.key, modifiers: modifiersOf(event) }) === true
      if (handled) {
        setCursor(idleCursor())
        requestRedraw()
      }
      return
    }
    const handled = tools.keyUp({ key: event.key, modifiers: modifiersOf(event) })
    if (handled) {
      setCursor(idleCursor())
      requestRedraw()
    }
  }

  function onBlur() {
    if (isOverrideActive()) {
      override?.keyUp?.({ key: 'Tab', modifiers: {} })
    } else {
      if (rightHeld || (activePointer !== null && !pan)) tools.cancel()
      // B-2：按住 Tab 期间切走窗口 → 没有 keyup，这里补一次恢复（否则吸附会一直关着）
      tools.keyUp?.({ key: 'Tab', modifiers: {} })
    }
    spaceHeld = false
    pan = null
    activePointer = null
    overridePointer = null
    rightHeld = false
    setCursor(idleCursor())
  }

  function onContextMenu(event) {
    event.preventDefault()
  }

  canvas.addEventListener('mousedown', onMouseDown)
  canvas.addEventListener('mouseup', onMouseUp)
  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('contextmenu', onContextMenu)
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
  // B2：捕获阶段兜底（画布外/窗口边松开中键）
  window.addEventListener('pointerup', onWindowPointerUp, true)

  function destroy() {
    canvas.removeEventListener('mousedown', onMouseDown)
    canvas.removeEventListener('mouseup', onMouseUp)
    canvas.removeEventListener('pointerdown', onPointerDown)
    canvas.removeEventListener('pointermove', onPointerMove)
    canvas.removeEventListener('pointerup', onPointerUp)
    canvas.removeEventListener('pointercancel', onPointerCancel)
    canvas.removeEventListener('contextmenu', onContextMenu)
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('pointerup', onWindowPointerUp, true)
  }

  return {
    destroy,
    syncCursor: () => setCursor(idleCursor()),
    isSpaceHeld: () => spaceHeld,
    isPanning: () => pan !== null,
    isRightHeld: () => rightHeld,
  }
}
