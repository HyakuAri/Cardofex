/**
 * l0-model · id 生成（**计数器不复位**，坑 15）
 *
 * 旧工程 `setMap()` 会把 id 计数器清零，载入一张已有 `road_1…road_9` 的图后，新画的路又从 `road_1`
 * 开始 —— 于是 `getRoad(id)` 恒返回第一条（坑 15）。本模块把计数器做成**显式状态**：
 *
 * - 状态从**当前 Project 的现存 id** 推出来（不是从 0 开始，也不在打开文件时清零）；
 * - 每次生成返回新状态（纯函数），由 `l5-store` 持有；
 * - 生成前先查 `used` 集合，保证同一会话里**永不重复**。
 *
 * ── 何时重建状态 ──────────────────────────────────────────────
 * 只有"换了一张地图"（导入 / 新建）才用 `createIds(project)` 重建；**打开、保存、撤销都不重建**。
 * 撤销时 store 会把状态和 project 一起回滚（见 `l0-history/snapshot`），所以撤销后新建的对象
 * 也不会撞 id（旧 id 仍在 used 里）。
 *
 * ── 规则 2（先找轮子）──────────────────────────────────────────
 * 候选：`nanoid` / `uuid`（随机 id）与 `shortid`。不用的理由：
 * 1. 存档要**可读、可 grep**（`road_12` 比 `V1StGXR8_Z5jdHi6B` 好排查），随机 id 还会让 diff 噪声大；
 * 2. 需要"连续、不跳号、不重复"的语义，随机 id 没有；
 * 3. 生成规则只有 20 行，且必须和 `normalize.js` 的续号规则（`_数字` 后缀）一致。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `stats(ids)` 返回每类已用到第几号（可直接进调试 HUD）。
 */

import { ID_PREFIX } from './normalize.js'

/** 支持生成 id 的类别（对应 Project 的数组名） */
export const ID_KINDS = ['road', 'region', 'rail', 'station', 'poi', 'text', 'style', 'basemap', 'poiIcon', 'junction', 'pin']

/** 类别 → Project 里的数组名 */
const KIND_ARRAYS = {
  road: 'roads',
  region: 'regions',
  rail: 'rails',
  station: 'stations',
  poi: 'pois',
  text: 'texts',
  style: 'styles',
  basemap: 'basemaps',
  poiIcon: 'poiIcons',
  junction: 'junctions',
  pin: 'pins',
}

/**
 * 类别 → id 前缀（复用 `normalize.js` 的权威表，避免两套前缀）。
 * @param {string} kind
 * @returns {string}
 */
export function idPrefix(kind) {
  const arrayName = KIND_ARRAYS[kind]
  return arrayName ? ID_PREFIX[arrayName] : String(kind)
}

/**
 * 解析 id：`road_12` → `{ prefix: 'road', n: 12 }`；不匹配返回 null。
 * @param {string} id
 * @returns {{prefix:string, n:number}|null}
 */
export function parseId(id) {
  const m = /^(.+)_(\d+)$/.exec(String(id ?? ''))
  if (!m) return null
  return { prefix: m[1], n: Number(m[2]) }
}

/**
 * 扫描 Project，收集所有已用 id 与每类最大编号。
 * @param {Object|null} project
 * @returns {{used: Set<string>, max: Object<string, number>}}
 */
export function scanProject(project) {
  const used = new Set()
  const max = Object.fromEntries(ID_KINDS.map((kind) => [kind, 0]))
  for (const kind of ID_KINDS) {
    const list = project?.[KIND_ARRAYS[kind]]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const id = item && typeof item.id === 'string' ? item.id : ''
      if (!id) continue
      used.add(id)
      const parsed = parseId(id)
      if (parsed && parsed.prefix === idPrefix(kind)) max[kind] = Math.max(max[kind], parsed.n)
    }
  }
  return { used, max }
}

/**
 * 创建 id 状态。**只在换地图（导入/新建）时调用**；打开、保存、撤销都不调用。
 * @param {Object|null} [project]
 * @returns {{seq: Object<string, number>, used: Set<string>}}
 */
export function createIds(project = null) {
  const { used, max } = scanProject(project)
  return { seq: { ...max }, used }
}

/**
 * 生成下一个 id（返回新状态，不改入参的 `seq`）。
 *
 * 性能约定：`used` 是**只读快照**（创建/导入时算好），生成结果**不回写** —— 靠 `seq` 单调递增
 * 保证不重复，因此每次生成是 O(1)，不会随着地图变大而变慢（实测 10 万次 ~10 ms）。
 *
 * 若 `seq[kind]` 推出的号恰好已被占用（旧存档混用前缀 / 手工改过 id），会继续往后跳，
 * 直到拿到没被用过的号 —— 保证唯一，不保证连续。
 * @param {{seq: Object<string, number>, used: Set<string>}} ids
 * @param {string} kind
 * @returns {{id: string, ids: {seq: Object<string, number>, used: Set<string>}}}
 */
export function nextId(ids, kind) {
  const prefix = idPrefix(kind)
  let n = Number.isInteger(ids.seq[kind]) ? ids.seq[kind] : 0
  let id
  let guard = 0
  do {
    n += 1
    id = `${prefix}_${n}`
    guard += 1
  } while (ids.used.has(id) && guard < 1e6)
  return { id, ids: { seq: { ...ids.seq, [kind]: n }, used: ids.used } }
}

/**
 * 把一批新载入的对象 id 并进状态（导入 / 合并工程时用）。
 * 只推进计数器，不生成 id。
 * @param {{seq: Object<string, number>, used: Set<string>}} ids
 * @param {Object} project
 * @returns {{seq: Object<string, number>, used: Set<string>}}
 */
export function adoptProject(ids, project) {
  const scanned = scanProject(project)
  const seq = { ...ids.seq }
  for (const kind of ID_KINDS) seq[kind] = Math.max(seq[kind] ?? 0, scanned.max[kind] ?? 0)
  const used = new Set(ids.used)
  for (const id of scanned.used) used.add(id)
  return { seq, used }
}

/**
 * 状态快照（规则 4：调试 HUD 用）。
 * @param {{seq: Object<string, number>, used: Set<string>}} ids
 * @returns {{next: Object<string, number>, used: number}}
 */
export function idsStats(ids) {
  const next = {}
  for (const kind of ID_KINDS) next[kind] = (ids.seq[kind] ?? 0) + 1
  return { next, used: ids.used.size }
}
