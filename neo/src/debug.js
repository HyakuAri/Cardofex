/**
 * neo · 调试开关（规则 4：一切数据都是不确定的，调试信息必须存在）
 *
 * 统一开关（任选其一）：
 *   - URL：`?debug=1`
 *   - localStorage：`localStorage.neoDebug = '1'`
 *
 * 本模块是**叶子模块**：不 import 任何东西，可被任意层使用（浏览器 / node / worker 均可）。
 * 浏览器下额外把快照挂到 `window.__neoStats`，便于在 DevTools 里直接看。
 *
 * 约定：统计不是"看起来对"的替代品。模块必须产出可观测数字（draw call、耗时、计数），
 * 报告里贴的是这些数字，不是"应该没问题"。
 */

export const DEBUG_QUERY_KEY = 'debug'
export const DEBUG_STORAGE_KEY = 'neoDebug'

/** 缓存：null = 还没算过 */
let cachedDebug = null

function readDebugFlag() {
  let on = false
  try {
    if (typeof location !== 'undefined' && typeof location.search === 'string') {
      const q = new URLSearchParams(location.search)
      on = q.get(DEBUG_QUERY_KEY) === '1' || q.has(DEBUG_QUERY_KEY)
    }
  } catch {
    /* location 不可用（node / worker）时忽略 */
  }
  if (!on) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem(DEBUG_STORAGE_KEY) === '1') on = true
    } catch {
      /* 隐私模式下 localStorage 抛错时忽略 */
    }
  }
  return on
}

/** 调试是否开启。同一进程内只读一次环境，之后走缓存（setDebug / resetDebug 可改） */
export function isDebug() {
  if (cachedDebug === null) cachedDebug = readDebugFlag()
  return cachedDebug
}

/** 显式开关（测试与 UI 用）；会同时写 localStorage，便于刷新后保持 */
export function setDebug(on) {
  cachedDebug = !!on
  try {
    if (typeof localStorage !== 'undefined') {
      if (on) localStorage.setItem(DEBUG_STORAGE_KEY, '1')
      else localStorage.removeItem(DEBUG_STORAGE_KEY)
    }
  } catch {
    /* 忽略 */
  }
}

/** 清缓存，让下次 isDebug() 重新读环境（测试隔离用） */
export function resetDebug() {
  cachedDebug = null
}

/** 高精度时间（ms）。node / 浏览器都有 performance，兜底 Date.now */
export function now() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now()
  return Date.now()
}

/** 仅调试开启时打印（第一个参数是标签，便于控制台过滤） */
export function log(tag, ...args) {
  if (!isDebug()) return
  console.log(`[neo:${tag}]`, ...args)
}

/** 警告：无论调试与否都打印（这类信息是 bug 线索，不该被开关吞掉） */
export function warn(tag, ...args) {
  console.warn(`[neo:${tag}]`, ...args)
}

/** 数字保留 3 位小数（统计快照里用，避免长浮点噪音） */
function round3(v) {
  return Math.round(v * 1000) / 1000
}

/**
 * 创建一个统计器：计数 + 分段计时 + 快照。
 *
 * ```js
 * const st = createStats('canvas')
 * st.count('drawCalls')
 * const t = st.mark()
 * ... st.elapsed('build', t)
 * st.snapshot() // { name, counters, marks, elapsedMs }
 * st.publish()  // 调试开启时打印并挂到 window.__neoStats[name]
 * ```
 */
export function createStats(name = 'stats') {
  const startedAt = now()
  const counters = Object.create(null)
  const marks = Object.create(null)

  const api = {
    name,

    /** 计数 +n（默认 1） */
    count(key, n = 1) {
      counters[key] = (counters[key] ?? 0) + n
      return counters[key]
    },

    /** 读计数 */
    get(key) {
      return counters[key] ?? 0
    },

    /** 打一个时间点（不传则取当前时刻） */
    mark(at = now()) {
      return at
    },

    /** 记一段耗时（ms） */
    elapsed(key, sinceMs) {
      const ms = round3(now() - sinceMs)
      marks[key] = round3((marks[key] ?? 0) + ms)
      return ms
    },

    /** 直接写一段已知耗时 */
    addMs(key, ms) {
      marks[key] = round3((marks[key] ?? 0) + ms)
    },

    /** 从创建到现在的总耗时（ms） */
    totalMs() {
      return round3(now() - startedAt)
    },

    /** 快照（含计数器、分段耗时、总耗时）；可安全 JSON 序列化 */
    snapshot() {
      return {
        name,
        counters: { ...counters },
        marks: { ...marks },
        elapsedMs: api.totalMs(),
      }
    },

    /** 调试开启时打印 + 挂到 window.__neoStats[name]；返回快照（不受开关影响） */
    publish() {
      const snap = api.snapshot()
      if (isDebug()) {
        console.log(`[neo:${name}]`, snap)
        try {
          if (typeof window !== 'undefined') {
            window.__neoStats = window.__neoStats || {}
            window.__neoStats[name] = snap
          }
        } catch {
          /* 忽略 */
        }
      }
      return snap
    },
  }

  return api
}
