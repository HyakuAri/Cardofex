/**
 * l4-tools · 工具注册与切换（**最小生命周期**）
 *
 * 规范 §0.6 把 `l4-tools/index.js` 标为 ❌（"工具切换 / 各工具自清"留给 E-2/E-3 时定），
 * 所以这里只定两件事，不加任何交互语义：
 * 1. 一个 `Tool` = `{id, activate?, deactivate?, pointerDown?, pointerMove?, pointerUp?, keyDown?, keyUp?, overlay?, status?}`；
 * 2. **切换时先让旧工具 `deactivate()` 自清**，再把事件只转发给当前工具 ——
 *    任何工具都不可能在非激活状态下改选区 / 改数据。
 *
 * 为什么手写（规则 2）：候选只是"一个字符串 + 一张表"，引状态机库会把生命周期
 * 藏进库里，反而更难回答"切走时谁清的草稿"。
 */

export function createToolManager() {
  const tools = new Map()
  let activeId = null

  function get(id) {
    return tools.get(id) ?? null
  }

  function register(tool) {
    if (!tool || typeof tool.id !== 'string' || !tool.id) throw new Error('[tools] register 需要 {id}')
    tools.set(tool.id, tool)
    return tool
  }

  /**
   * 激活工具；切换时旧工具先 `deactivate()`。
   * @param {string} id
   * @param {object} [context] 传给 `activate(context)`
   */
  function activate(id, context) {
    const next = get(id)
    if (!next) throw new Error(`[tools] 没有工具：${id}`)
    const current = get(activeId)
    if (current && current !== next && typeof current.deactivate === 'function') current.deactivate()
    activeId = id
    if (typeof next.activate === 'function') next.activate(context)
    return next
  }

  function deactivate() {
    const current = get(activeId)
    if (current && typeof current.deactivate === 'function') current.deactivate()
    activeId = null
  }

  function forward(method, event) {
    const current = get(activeId)
    if (!current || typeof current[method] !== 'function') return false
    return current[method](event) === true
  }

  return {
    register,
    activate,
    deactivate,
    get activeId() {
      return activeId
    },
    active() {
      return get(activeId)
    },
    /** 已注册的工具 id（A1 验收：只有 select / pen） */
    list() {
      return [...tools.keys()]
    },
    pointerDown: (event) => forward('pointerDown', event),
    pointerMove: (event) => forward('pointerMove', event),
    pointerUp: (event) => forward('pointerUp', event),
    keyDown: (event) => forward('keyDown', event),
    keyUp: (event) => forward('keyUp', event),
    cancel() {
      const current = get(activeId)
      if (current && typeof current.cancel === 'function') current.cancel()
    },
    overlay() {
      const current = get(activeId)
      return current && typeof current.overlay === 'function' ? current.overlay() : []
    },
    status() {
      const current = get(activeId)
      return current && typeof current.status === 'function' ? current.status() : { hint: '', cursor: 'default', gesture: null }
    },
  }
}
