/**
 * l5-commands · 地块合法化的**挂载层**（E-5 组 2；D48 拍板 1 = "挂到所有结构编辑提交"）
 *
 * ── 为什么挂在装配层，而不是在 7 个工具里各调一次 ───────────────────
 * 会改环几何的提交有：草稿收尾、拖角、拖边、拖手柄、删点（含删边与"简化"）、插点、切点型、
 * 多选布尔、以及**将来所有新加的编辑**。它们散布在 `l4-tools/region` / `node-edit` /
 * `select-move` / `select-actions` / `node-edit-region` 里，逐个挂必然漏；
 * 而它们最终**都要经过 store 的 `dispatch` 或 `commitTransaction`**。
 * 所以这里只做一件事：包一层 store，拦住这两个入口，按"`region` 对象身份"找出**被改过的块**，
 * 只对它们跑检测 → 合法化 → 用**原始 store** 落一步 {@link replaceRegionPartsCommand}。
 *
 * ── 历史口径（D48）────────────────────────────────────────────────
 * 原命令先落 1 步（非法形状短暂可见）→ 合法化再落 1 步。
 * `Ctrl+Z` 一次回到"麻花"、再按一次回到操作前；被撤销回麻花时**不做**任何补偿
 * （D48 拍板 2：那块 evenodd 填充必须仍然点得中，见 `l4-hit/geometry.js · regionFillBlock`）。
 *
 * ── 不阻塞、不打架 ───────────────────────────────────────────────
 * - **事务中不拆块**（拖动过程里每帧都 dispatch，拆块会把形状拆成碎渣）：只在 commit 之后；
 * - 合法化是异步的（clipper 按需加载），完成时如果项目已经又变了（用户手快），
 *   就把这个 id 放回队列**重来一次**（最多 `MAX_ATTEMPTS` 次）；
 * - 落库用的是闭包里的**原始 store**，不会再次触发自己（没有递归）。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * `settle.stats()` = `{running, pending, attempts, last[]}`：最后几次合法化的
 * `{id, blocksBefore→blocksAfter, holesBefore→holesAfter, areaBefore→areaAfter, curves}`。
 *
 * ── 与工具层的分工 ───────────────────────────────────────────────
 * 工具层只需要"布尔前先修一次目标"（`region.js · commitBoolean`）：`ctx.settle.settleNow([id])`。
 * 其余一律不用管。
 */

import { detectRegionIllegal, legalizeRegion } from '../l0-geom/region-legal.js'
import { replaceRegionPartsCommand } from './region.js'

/** 同一个 id 最多重来几次（用户连续编辑 / 落库失败时才用得上） */
export const MAX_ATTEMPTS = 3

/** 队列重试的间隔（ms） */
const RETRY_MS = 60

/** 提示：一次一句话，不弹模态（D48） */
function noticeOf(stats) {
  if (!stats) return ''
  const bits = []
  if (stats.blocksAfter > 1) {
    bits.push(`已自动拆成 ${stats.blocksAfter} 块（主块 + ${stats.blocksAfter - 1} 个副块）`)
  } else if (stats.holesAfter < stats.holesBefore) {
    bits.push('洞改成了缺口')
  } else if (stats.holesAfter > stats.holesBefore) {
    bits.push(`已补成 ${stats.holesAfter} 个洞`)
  } else {
    bits.push('形状已修正')
  }
  bits.push('Ctrl+Z 可回退')
  return bits.join('，')
}

/** 项目里的 `region` 按 id 建索引（**保留对象身份**：结构共享下"没改过"是同一个引用） */
function regionMapOf(project) {
  const map = new Map()
  for (const region of project?.regions ?? []) if (region?.id) map.set(region.id, region)
  return map
}

/** 与上一份快照相比，**被改过 / 新加**的地块 id */
function changedRegionIds(beforeMap, project) {
  const out = []
  for (const region of project?.regions ?? []) {
    if (!region?.id) continue
    if (beforeMap.get(region.id) !== region) out.push(region.id)
  }
  return out
}

/**
 * 合法化调度器（自己持队列；不碰 UI）。
 *
 * @param {object} store 原始 store（**不是** `withRegionSettle` 返回的门面）
 * @param {{detect?:Function, legalize?:Function, onNotice?:(text:string)=>void}} [options]
 *   两个函数可注入（单测用假实现，跳过 clipper）
 * @returns {{afterChange:Function, settleNow:Function, flush:Function, stats:Function}}
 */
export function createRegionSettle(store, options = {}) {
  const detect = typeof options.detect === 'function' ? options.detect : (region) => detectRegionIllegal(region)
  const legalize =
    typeof options.legalize === 'function' ? options.legalize : (region, ctx) => legalizeRegion(region, ctx)
  const onNotice = typeof options.onNotice === 'function' ? options.onNotice : () => {}

  const queued = new Set()
  /** 连续"没落库"的次数（成功即清零；超过 `MAX_ATTEMPTS` 就不再重排） */
  const attempts = new Map()
  /** 只给 `stats()` 看的累计次数（不清零） */
  const seen = new Map()
  const last = []
  let timer = null
  let running = false

  function schedule(delay = 0) {
    if (running || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void run()
    }, delay)
  }

  function enqueue(ids) {
    let added = 0
    for (const id of ids ?? []) {
      if (!id || attempts.get(id) >= MAX_ATTEMPTS) continue
      queued.add(id)
      added += 1
    }
    if (added) schedule(0)
    return added
  }

  /**
   * 队列里的一块：检测 → 合法化 → 落库。
   * @returns {Promise<'applied'|'legal'|'rejected'|'moved'|'missing'>}
   *   `moved` = 期间项目又变了 / 正在拖动 → 调用方重排；`rejected` = 拆不动（不再重试）
   */
  async function settleOne(id) {
    const project = store.getState().project
    const region = (project.regions ?? []).find((item) => item?.id === id)
    if (!region) return 'missing'
    const check = detect(region)
    if (!check?.illegal) return 'legal'
    attempts.set(id, (attempts.get(id) ?? 0) + 1)
    seen.set(id, (seen.get(id) ?? 0) + 1)
    let result = null
    try {
      result = await legalize(region, { detect: check })
    } catch {
      result = null
    }
    if (!result || !result.changed) {
      last.push({ id, reason: check.reason, changed: false, why: result?.reason ?? 'error' })
      return 'rejected'
    }
    if (store.getState().transaction) return 'moved' // 拖动中：等提交之后再拆
    if (store.getState().project !== project) return 'moved' // 期间又改了：重排
    const applied = store.dispatch(replaceRegionPartsCommand(id, result.parts))
    last.push({ id, reason: check.reason, changed: !!applied, ...result.stats })
    while (last.length > 12) last.shift()
    if (applied) {
      // 成功一次就把"连续失败"计数清零：否则同一块地修过 3 次之后，以后再也不自动修了
      attempts.delete(id)
      onNotice(noticeOf(result.stats))
    }
    return applied ? 'applied' : 'moved'
  }

  async function run() {
    if (running) return
    running = true
    try {
      while (queued.size) {
        if (store.getState().transaction) {
          schedule(RETRY_MS) // 拖动中：等提交（不在这里空转）
          return
        }
        const ids = [...queued]
        queued.clear()
        for (const id of ids) {
          const code = await settleOne(id)
          // 只有"期间又改了 / 正在拖动"才重排；拆不动的、已经合法的、找不到的都不再试
          if (code === 'moved' && (attempts.get(id) ?? 0) < MAX_ATTEMPTS) queued.add(id)
        }
      }
    } finally {
      running = false
      if (queued.size && timer === null) schedule(RETRY_MS)
    }
  }

  return {
    /** 一次 dispatch / commit 之后调用（`beforeMap` 是改动前的 id → region 快照） */
    afterChange(beforeMap, project) {
      return enqueue(changedRegionIds(beforeMap, project))
    },
    /** 立即处理指定地块（布尔前"先修目标"用）；返回 Promise<落库次数> */
    async settleNow(ids) {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      const before = last.length
      for (const id of ids ?? []) if (id) queued.add(id)
      await run()
      return last.slice(before).filter((entry) => entry.changed).length
    },
    /** 把队列跑干净（单测用） */
    async flush() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      await run()
    },
    stats() {
      return {
        running,
        pending: [...queued],
        attempts: Object.fromEntries(seen),
        last: last.slice(-6),
      }
    },
  }
}

/**
 * 包一层 store：拦截 `dispatch` 与 `commitTransaction`，其余方法原样转发。
 * 返回的门面直接当 `ctx` 交给工具（与 `createStore()` 的返回**结构等价**，另加一个 `settle`）。
 *
 * @param {object} store `createStore()` 的返回
 * @param {{onNotice?:Function, detect?:Function, legalize?:Function}} [options]
 * @returns {object} `{ ...store, dispatch, beginTransaction, commitTransaction, settle }`
 */
export function withRegionSettle(store, options = {}) {
  if (!store || typeof store.getState !== 'function' || typeof store.dispatch !== 'function') {
    throw new TypeError('withRegionSettle 需要一个 store')
  }
  const settle = createRegionSettle(store, options)
  /** 事务开始时的快照（事务里的 dispatch 只改 draft，看不了 base，只能自己记） */
  let baseRegions = regionMapOf(store.getState().project)

  const facade = {
    ...store,
    dispatch(command) {
      const before = store.getState().project
      const next = store.dispatch(command)
      if (next && next !== before) settle.afterChange(regionMapOf(before), next)
      return next
    },
    beginTransaction(label) {
      baseRegions = regionMapOf(store.getState().project)
      return store.beginTransaction(label)
    },
    commitTransaction() {
      const result = store.commitTransaction()
      if (result?.committed) settle.afterChange(baseRegions, store.getState().project)
      baseRegions = regionMapOf(store.getState().project)
      return result
    },
    settle,
  }
  return facade
}
