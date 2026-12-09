/**
 * l6-ui · 极简事件总线（UI 内部用；**不是**规范里的"事件契约"）
 *
 * 规范 §0.6 把 `l6-ui/*` 排除在"操作层"之外，且 store 的事件名还是临时名。
 * 所以这里只有一个字符串频道 + 监听器数组：
 * - `state`   store 状态变化（main → toolbar / statusbar）
 * - `action`  UI 发起的动作（toolbar → main：undo / redo / zoom-in / zoom-out / fit / select）
 *
 * 监听器抛错不影响其它监听器（计入 `listenerErrors`）；`emit` 永远同步。
 */

export function createBus() {
  /** @type {Map<string, Set<Function>>} */
  const channels = new Map()
  let listenerErrors = 0

  function on(type, listener) {
    if (typeof listener !== 'function') throw new TypeError('bus.on 需要函数')
    let set = channels.get(type)
    if (!set) channels.set(type, (set = new Set()))
    set.add(listener)
    return () => off(type, listener)
  }

  function off(type, listener) {
    const set = channels.get(type)
    if (!set) return false
    const removed = set.delete(listener)
    if (!set.size) channels.delete(type)
    return removed
  }

  function emit(type, payload) {
    const set = channels.get(type)
    if (!set) return 0
    let count = 0
    for (const listener of [...set]) {
      try {
        listener(payload)
        count += 1
      } catch {
        listenerErrors += 1
      }
    }
    return count
  }

  function listeners(type) {
    return channels.get(type)?.size ?? 0
  }

  function stats() {
    return { channels: channels.size, listenerErrors }
  }

  function clear() {
    channels.clear()
  }

  return { on, off, emit, listeners, stats, clear }
}
