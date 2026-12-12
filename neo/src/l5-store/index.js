/**
 * l5-store · 状态中心（决策 D6 / D10·B6；规范 §6.1 事务、§2.4 过滤器、§11.7 选区）
 *
 * **唯一持有 `Project` 的地方**（B6）：工具只能 `dispatch(纯函数命令)`，不许直接改数据。
 * 一次状态变化 = 换一份 `Project` 对象（结构共享，`l0-history/snapshot`）；
 * 撤销只在**事务边界**落一次（D6：一次拖动 = 一个事务）。
 *
 * ── 事务（规范 §6.1）──────────────────────────────────────────
 * ```
 * beginTransaction('drag')   拖动开始：草稿 = 当前 project
 * dispatch(...) × N          拖动中：只改草稿，不进历史；state.project 实时可见
 * commitTransaction()        pointerup：整段只落 1 步；无变化则 0 步
 * rollbackTransaction()      Esc：草稿丢弃，回到 begin 时那份
 * ```
 * 同一时刻只允许一个事务（再 begin 直接抛错 —— 嵌套事务没有语义）。
 *
 * ── 选区（规范 §11.7）────────────────────────────────────────────
 * **选区不进撤销、不落盘**：历史里只有 `Project`。每次数据变化（dispatch / undo / redo）
 * 之后都用 E-1 的 `normalizeSelection` 清理一次（锁定的、地址失效的剔除并计数）。
 *
 * ── 过滤器（D18.5 / §2.4）────────────────────────────────────────
 * 二级（类 + 道路等级子项）、**粘住**：写 `options.storage`（浏览器里就是 `localStorage`），
 * **不进存档**。存储不可用（隐私模式 / 配额满 / Node 环境）时静默降级，不抛错。
 *
 * ── 事件（规范 §0.6：事件契约为 ❌）─────────────────────────────
 * 这里只保证"任何状态变化都通知一次"，事件名（`dispatch` / `undo` / `redo` / `selection` /
 * `filters` / `snap` / `transaction` / `load`）是**临时名**，真正的契约留给 E-3 接线时定。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 候选：`redux` / `zustand` / `immer`。
 * 1. 命令本身已是纯函数换新对象（第 4.4 节），结构共享由 `l0-history/snapshot` 完成 ——
 *    `immer` 的草稿代理只会多一层开销；
 * 2. `redux` 的 action/reducer 模型与"命令 = 纯函数"重复，且要引一整套 store；
 * 3. **"一次拖动 = 一个事务"不是标准状态机**（begin/commit/rollback），现成库没有，
 *    自己写 20 行比包一层适配器更短、更好测。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `storeStats()`：`dispatches / pushed / skipped / undone / redone / txns / listenerErrors`
 * + `history` 的步数与字节 + 上一次选区清理的计数。调试 HUD 与测试都引用它。
 */

import {
  canRedo as historyCanRedo,
  canUndo as historyCanUndo,
  createHistory,
  historyEntries as listHistoryEntries,
  historyStats,
  jumpTo as historyJumpTo,
  push,
  redo as historyRedo,
  undo as historyUndo,
} from '../l0-history/snapshot.js'
import { createFilters, HIT_KINDS } from '../l4-hit/index.js'
import { asSelection, emptySelection, formatAddress, normalizeSelection } from '../l4-hit/selection.js'

/** 过滤器在存储里的键（带版本；以后形状变了换 v2，旧值读不出来就回默认） */
export const FILTER_STORAGE_KEY = 'neo.filters.v1'

/** 默认 session 状态（D19：吸附默认开） */
export const DEFAULT_SNAP = true

function resolveStorage(storage) {
  if (storage !== undefined) return storage
  return typeof localStorage !== 'undefined' ? localStorage : null
}

/**
 * 读回粘住的过滤器；读不到 / 坏数据 → `null`（调用方回默认全开）。
 * @param {{getItem?:(key:string)=>string|null}} [storage]
 * @returns {object|null} `createFilters()` 形状
 */
export function readStoredFilters(storage) {
  try {
    const raw = storage?.getItem?.(FILTER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const filters = createFilters(parsed)
    // 至少有一项被明确关掉才值得恢复；否则等于默认
    const anyOff = HIT_KINDS.some((kind) => filters.kinds[kind] === false)
    return anyOff || filters.roadCategories ? filters : null
  } catch {
    return null
  }
}

/**
 * 写回过滤器（失败静默：隐私模式 / 配额满时只是"不粘"，不是错误）。
 * @param {{setItem?:(key:string,value:string)=>void}} [storage]
 * @param {object} filters
 * @returns {boolean} 是否真的写成功
 */
export function writeStoredFilters(storage, filters) {
  try {
    if (!storage?.setItem) return false
    storage.setItem(
      FILTER_STORAGE_KEY,
      JSON.stringify({
        kinds: filters?.kinds ?? {},
        roadCategories: filters?.roadCategories ? [...filters.roadCategories] : null,
      }),
    )
    return true
  } catch {
    return false
  }
}

function sameSelection(a, b) {
  if (a === b) return true
  if (!a || !b || a.level !== b.level) return false
  if (a.paths || b.paths) return false
  if (a.entries.length !== b.entries.length) return false
  for (let i = 0; i < a.entries.length; i++) {
    if (formatAddress(a.entries[i]) !== formatAddress(b.entries[i])) return false
  }
  return formatAddress(a.active) === formatAddress(b.active)
}

function sameFilters(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  for (const kind of HIT_KINDS) if (a.kinds[kind] !== b.kinds[kind]) return false
  // `null`（不按类别筛）与空集合（一个类别都不放过）是两种状态，不能相等
  const signature = (filters) => (filters.roadCategories ? `S:${[...filters.roadCategories].sort().join('|')}` : 'ALL')
  return signature(a) === signature(b)
}

/**
 * 创建状态中心。
 *
 * @param {{
 *   project: object,
 *   selection?: object,
 *   filters?: object,
 *   snap?: boolean,
 *   storage?: object|null,
 *   limit?: number,
 *   maxBytes?: number,
 *   onError?: (err: Error) => void,
 * }} options `project` 必填（新建/打开时由调用方给）；`storage` 传 `null` 可关掉粘住
 * @returns {object} store
 */
/** 将内部英文事务名规范为简洁中文操作名（不暴露开发词与中点） */
const TX_LABEL_MAP = Object.freeze({
  drag: '移动要素',
  handle: '调整手柄',
  virtual: '拖动交点',
  delete: '删除选区',
  'delete-region-sub': '删除地块子项',
  materialize: '实体化交点',
  dematerialize: '解除实体化',
  gesture: '编辑操作',
})

function humanizeHistoryLabel(raw) {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return '编辑操作'
  if (TX_LABEL_MAP[s]) return TX_LABEL_MAP[s]
  return s.replace(/·/g, ' ')
}

export function createStore(options = {}) {
  let history = createHistory(options.project, { limit: options.limit, maxBytes: options.maxBytes })
  const storage = resolveStorage(options.storage)
  const stored = options.filters ? null : readStoredFilters(storage)

  let selection = asSelection(options.selection ?? emptySelection())
  let filters = createFilters(options.filters ?? stored ?? {})
  let snap = typeof options.snap === 'boolean' ? options.snap : DEFAULT_SNAP
  /** 进行中的事务；`null` = 没有 */
  let transaction = null

  const listeners = new Set()
  const counters = {
    dispatches: 0,
    pushed: 0,
    skipped: 0,
    undone: 0,
    redone: 0,
    txns: 0,
    listenerErrors: 0,
    selectionStats: null,
  }

  function getState() {
    return {
      project: transaction ? transaction.draft : history.present,
      selection,
      filters,
      snap,
      canUndo: historyCanUndo(history),
      canRedo: historyCanRedo(history),
      transaction: transaction ? { active: true, label: transaction.label } : null,
    }
  }

  function notify(type) {
    for (const listener of [...listeners]) {
      try {
        listener(getState(), type)
      } catch (err) {
        counters.listenerErrors += 1
        if (typeof options.onError === 'function') options.onError(err)
      }
    }
  }

  /** 数据变了之后清理选区（不变量 5 / 6 / 7） */
  function settleSelection(project) {
    const result = normalizeSelection(project, selection)
    counters.selectionStats = result.stats
    selection = result.selection
    return result.stats
  }

  /**
   * 派发一条纯函数命令。
   * @param {{id:string, label:string, apply:(project:object)=>object}} command
   * @returns {object|null} 新 `Project`；命令无变化（返回同一对象）时 `null`
   */
  function dispatch(command) {
    if (!command || typeof command.apply !== 'function') {
      throw new TypeError('dispatch 需要 { apply(project) } 形式的纯函数命令')
    }
    counters.dispatches += 1
    const base = transaction ? transaction.draft : history.present
    const next = command.apply(base)
    if (!next || next === base) {
      counters.skipped += 1
      return null
    }

    if (transaction) {
      transaction.draft = next
      if (command.label) transaction.lastCommandLabel = String(command.label)
      settleSelection(next)
      notify('dispatch')
      return next
    }

    history = push(history, next, humanizeHistoryLabel(command.label || command.id))
    counters.pushed += 1
    settleSelection(history.present)
    notify('dispatch')
    return next
  }

  /**
   * 开始一个事务（一次拖动 / 一次复杂手势 = 一个事务，D6）。
   * @param {string} [label]
   */
  function beginTransaction(label = 'gesture') {
    if (transaction) throw new Error('已有事务在跑：一次手势只能有一个事务（D6）')
    transaction = { label: String(label), lastCommandLabel: '', base: history.present, draft: history.present, baseSelection: selection }
    notify('transaction')
  }

  /**
   * 提交事务：整段只落 1 步；草稿没变则 0 步。
   * @returns {{committed:boolean, steps:0|1}}
   */
  function commitTransaction() {
    if (!transaction) return { committed: false, steps: 0 }
    const { base, draft, label, lastCommandLabel } = transaction
    transaction = null
    if (draft === base) {
      notify('transaction')
      return { committed: false, steps: 0 }
    }
    const finalLabel = TX_LABEL_MAP[label] && lastCommandLabel ? lastCommandLabel : label || lastCommandLabel
    history = push(history, draft, humanizeHistoryLabel(finalLabel))
    counters.pushed += 1
    counters.txns += 1
    settleSelection(history.present)
    notify('transaction')
    return { committed: true, steps: 1 }
  }

  /**
   * 回滚事务（Esc）：草稿丢弃，回到 begin 时那份；不留历史。
   * @returns {boolean} 是否真的回滚了
   */
  function rollbackTransaction() {
    if (!transaction) return false
    const baseSelection = transaction.baseSelection
    transaction = null
    // Esc 回滚把"拖动中因数据变化被剔除的选区"也还回去（选区本身仍不进历史）
    const restored = normalizeSelection(history.present, baseSelection)
    counters.selectionStats = restored.stats
    selection = restored.selection
    notify('transaction')
    return true
  }

  /**
   * 撤销一步（事务进行中不允许：先提交或回滚）。
   * @returns {{ok:boolean, reason?:string, project?:object}}
   */
  function undo() {
    if (transaction) return { ok: false, reason: 'transaction' }
    const result = historyUndo(history)
    if (!result) return { ok: false, reason: 'empty' }
    history = result.history
    counters.undone += 1
    settleSelection(history.present)
    notify('undo')
    return { ok: true, project: history.present }
  }

  /**
   * 重做一步。
   * @returns {{ok:boolean, reason?:string, project?:object}}
   */
  function redo() {
    if (transaction) return { ok: false, reason: 'transaction' }
    const result = historyRedo(history)
    if (!result) return { ok: false, reason: 'empty' }
    history = result.history
    counters.redone += 1
    settleSelection(history.present)
    notify('redo')
    return { ok: true, project: history.present }
  }

  /**
   * 直接跳到历史记录时间线的指定步（0 = 初始状态）。
   * @param {number} targetIndex
   * @returns {{ok:boolean, reason?:string, project?:object, delta?:number}}
   */
  function jumpToHistory(targetIndex) {
    if (transaction) return { ok: false, reason: 'transaction' }
    const result = historyJumpTo(history, targetIndex)
    if (!result) return { ok: false, reason: 'invalid' }
    history = result.history
    if (result.delta < 0) counters.undone += Math.abs(result.delta)
    else counters.redone += result.delta
    settleSelection(history.present)
    notify(result.delta < 0 ? 'undo' : 'redo')
    return { ok: true, project: history.present, delta: result.delta }
  }

  /** 返回完整历史条目列表（供 PS 历史记录面板） */
  function historyEntries() {
    return listHistoryEntries(history)
  }

  /**
   * 换一张地图（新建 / 打开）：历史清空、选区清空、事务不允许在跑。
   * @param {object} project
   */
  function loadProject(project) {
    if (!project) throw new TypeError('loadProject 需要一份 Project')
    if (transaction) throw new Error('事务进行中不能换地图')
    history = createHistory(project, { limit: history.limit, maxBytes: history.maxBytes })
    selection = emptySelection()
    counters.selectionStats = null
    notify('load')
    return project
  }

  /**
   * 设置选区（工具层结算完再交进来；这里再规范化一次）。
   * @param {object} next
   * @param {{normalize?:boolean}} [opts]
   * @returns {object} 实际生效的选区
   */
  function setSelection(next, opts = {}) {
    const project = transaction ? transaction.draft : history.present
    const candidate = asSelection(next)
    const settled = opts.normalize === false ? candidate : normalizeSelection(project, candidate)
    if (opts.normalize !== false) counters.selectionStats = settled.stats
    const value = opts.normalize === false ? candidate : settled.selection
    if (sameSelection(selection, value)) return selection
    selection = value
    notify('selection')
    return selection
  }

  /**
   * 设置过滤器（二级、粘住、不进存档）。
   * @param {object} next `createFilters()` 形状或它的部分覆盖
   * @param {{persist?:boolean}} [opts]
   * @returns {object} 实际生效的 filters
   */
  function setFilters(next, opts = {}) {
    const value = createFilters(next ?? {})
    if (sameFilters(filters, value)) return filters
    filters = value
    if (opts.persist !== false) writeStoredFilters(storage, filters)
    notify('filters')
    return filters
  }

  /**
   * 吸附总开关（`Tab`，D19 / §6.2）。
   * @param {boolean} value
   */
  function setSnap(value) {
    const next = value !== false
    if (next === snap) return snap
    snap = next
    notify('snap')
    return snap
  }

  /** 切换吸附（`Tab` 是切换，不是按住） */
  function toggleSnap() {
    return setSnap(!snap)
  }

  /**
   * 订阅状态变化。监听器抛错不影响其它监听器（计入 `listenerErrors`）。
   * @param {(state:object, type:string) => void} listener
   * @returns {() => void} 取消订阅
   */
  function subscribe(listener) {
    if (typeof listener !== 'function') throw new TypeError('subscribe 需要函数')
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** 规则 4：状态中心自述 */
  function storeStats() {
    return {
      dispatches: counters.dispatches,
      pushed: counters.pushed,
      skipped: counters.skipped,
      undone: counters.undone,
      redone: counters.redone,
      txns: counters.txns,
      listenerErrors: counters.listenerErrors,
      listeners: listeners.size,
      selection: counters.selectionStats,
      filters: {
        off: HIT_KINDS.filter((kind) => filters.kinds[kind] === false),
        roadCategories: filters.roadCategories ? filters.roadCategories.size : 0,
      },
      history: historyStats(history),
    }
  }

  /** 清空所有监听器（工具切换 / 卸载时用） */
  function dispose() {
    listeners.clear()
  }

  return {
    getState,
    subscribe,
    dispatch,
    undo,
    redo,
    jumpToHistory,
    historyEntries,
    beginTransaction,
    commitTransaction,
    rollbackTransaction,
    loadProject,
    setSelection,
    setFilters,
    setSnap,
    toggleSnap,
    storeStats,
    dispose,
  }
}
