/**
 * neo · 调试事件日志（规则 4 的落地件）
 *
 * 只有 `?debug=1`（或 localStorage.neoDebug=1）时才记录；固定环形缓冲，永不无限增长。
 * 用途：让人能回答"刚才那一下到底吸到了谁、算出来多少 px、为什么是这个点"。
 *
 * 叶子模块：不 import 任何业务模块，浏览器 / node 都能用。
 */

import { isDebug } from './debug.js'

export const LOG_LIMIT = 400

/** @type {Array<{t:number, kind:string}>} */
const entries = []

function now() {
  try {
    return typeof performance !== 'undefined' ? performance.now() : Date.now()
  } catch {
    return Date.now()
  }
}

/**
 * 记一条（调试关闭时直接返回，零开销）。
 * @param {string} kind @param {object} [data]
 */
export function record(kind, data = {}) {
  if (!isDebug()) return
  entries.push({ t: Math.round(now()), kind, ...data })
  if (entries.length > LOG_LIMIT) entries.splice(0, entries.length - LOG_LIMIT)
}

/** 最近的日志（复制用） */
export function logSnapshot() {
  return entries.slice()
}

export function clearLog() {
  entries.length = 0
}

/**
 * 条目地址：`road:road_1#n3` / `road:road_1@s2` / `region:region_1@k0h1s3` /
 * `region:region_1@k0#n2` / `road:road_1(feature)`
 * 面板、画布标签、事件日志共用这一套写法。
 *
 * **与 `l4-hit/address.formatAddress` 必须逐字一致**（一份是"选区的身份串"，一份是调试写法）：
 * 本文件是零依赖叶子（浏览器 / node 都能用），所以没有 import 业务模块，环 / 洞那两段在这里镜像；
 * `tests/unit/debug-view.test.js` 用同一批条目对比两个函数，钉住一致性。
 */
export function addressOf(entry) {
  if (!entry) return '?'
  const head = `${entry.kind}:${entry.id}`
  const hasRing = entry.ring !== undefined && entry.ring !== null
  const hasHole = entry.hole !== undefined && entry.hole !== null
  // 环 / 洞只在地块上有：`@k{ring}` + 可选的 `h{hole}`（与 formatAddress 同一顺序）
  const ringTag = hasRing ? `@k${entry.ring}${hasHole ? `h${entry.hole}` : ''}` : ''
  if (entry.type === 'node') return `${head}${ringTag}#n${entry.node}`
  if (entry.type === 'segment') return hasRing ? `${head}${ringTag}s${entry.seg}` : `${head}@s${entry.seg}`
  if (entry.type === 'ring') return `${head}${ringTag}`
  if (entry.type === 'virtual') return `${head}~s${entry.seg}t${Number(entry.t ?? 0).toFixed(3)}`
  return `${head}(${entry.type})`
}

/** 人类可读的一行（面板里显示） */
export function formatEvent(event) {
  const parts = []
  for (const [key, value] of Object.entries(event)) {
    if (key === 't' || key === 'kind') continue
    if (value === undefined || value === null) continue
    if (typeof value === 'number') parts.push(`${key}=${Number.isInteger(value) ? value : value.toFixed(2)}`)
    else if (typeof value === 'object') parts.push(`${key}=${JSON.stringify(value)}`)
    else parts.push(`${key}=${value}`)
  }
  return `${String(event.t).padStart(8)} ${event.kind.padEnd(10)} ${parts.join(' ')}`
}
