/**
 * l4-hit · 选择 = 地址 + 集合运算 + 规范化（规范 §1 / §3 / §4 / §11，决策 D18）
 *
 * 纯函数、零 DOM、零副作用：**任何手势结束都走这里**（不变量 8），工具层不许就地改选区。
 * 本文件不碰几何、不碰 `Project` 以外的状态；几何命中在 `./index.js`。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 候选库 `immutable` / `immer` 解决的是"不可变容器"，但这里的集合元素是
 * **字符串地址**（`road:road_5@s2`），运算规则是 §4 的四条带业务语义的公式
 * （替换不收缩 / Shift 不 toggle / 差 / 交），没有现成实现可抄；数据量是几十条，
 * 用容器库反而要额外定义 `equals`。所以只写这一份、"四种运算"共用。
 *
 * ── 地址语法（规范 §1）──────────────────────────────────────────
 * | 条目 | 地址 | 例 |
 * |---|---|---|
 * | 要素 | `kind:id` | `road:road_5` |
 * | 段 | `kind:id@s{n}` | `road:road_5@s2` |
 * | 点 | `kind:id#n{n}` | `road:road_5#n3` |
 * | 环 | `kind:id@k{ring}` / 环上的洞 `kind:id@k{ring}h{hole}` | `region:rg_2@k0` / `region:rg_2@k0h1` |
 * | 环上的点 | 环地址 + `#n{n}` | `region:rg_2@k0h1#n4` |
 *
 * **两处下标口径（落码时统一，别在调用方各写一套）**：
 * - `ring` 是**块下标**：`0` = 主块（`points`），`n ≥ 1` = `pieces[n-1]`（规范里"k1 = 第 1 个副块"）；
 * - `hole` 是 `region.holes[ring]` 的 **0 基下标**（规范举例的 `k0h1` 是口语里的"第 1 个洞"，
 *   落码写成 `k0h0`；两种读法只差一个偏移，这里选能直接当数组下标用的一种）。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `normalizeSelection()` 返回 `stats`：`{kept, duplicate, missing, locked, hidden, stale}`。
 * 不变量 5/6（锁定、地址失效"下次结算剔除并计数"）的证据就是这几个数。
 *
 * 地址编解码与条目构造在私有 `./address.js`，这里**转出**同名 API（对外仍是这一份）。
 */

import { pathFeatures } from './path-selection.js'
import {
  entriesEqual,
  featureEntry,
  formatAddress,
  nodeEntry,
  parseAddress,
  ringEntry,
  ringNodeEntry,
  ringSegmentEntry,
  segmentEntry,
  virtualEntry,
} from './address.js'

export {
  entriesEqual,
  featureEntry,
  formatAddress,
  nodeEntry,
  parseAddress,
  ringEntry,
  ringNodeEntry,
  ringSegmentEntry,
  segmentEntry,
  virtualEntry,
}

/** 两级粒度（规范 §1） */
export const LEVELS = ['feature', 'sub']

/** 子级条目的形态（同一层，按距离分开；虚拟节点与点同层，§6.8） */
export const SUB_TYPES = ['segment', 'node', 'virtual', 'ring']

// 框选**没有上限**（E-5 定稿 / D24.2）：删掉 `BOX_SELECT_LIMIT` 与整批拒绝分支。
// 配套：`normalizeSelection` 用 Map 索引（2 万 × 2 万要素不卡）、高亮按计数全画、状态栏常显条数。

/* ============================================================
 * 要素级条目是否更深 / 选区 ID
 * ============================================================ */

/**
 * 要素级条目是否还有更细一级（§1 / §3 的"再点深一级"）。
 * 只有道路 / 铁路 / 区域有子级；POI / 文字 / 底图停在要素级。
 * @param {object} entry
 * @returns {boolean}
 */
export function hasDeeperLevel(entry) {
  if (!entry || entry.type !== 'feature') return false
  return entry.kind === 'road' || entry.kind === 'rail' || entry.kind === 'region' || entry.kind === 'poi'
}

/**
 * 任意条目 → 它所属的要素条目。
 * @param {object} entry
 */
export function featureEntryOf(entry) {
  return entry ? featureEntry(entry.kind, entry.id) : null
}

/**
 * 选区里被引用的要素 id（去重，按出现顺序）。
 * @param {{entries:object[]}} selection
 * @returns {string[]}
 */
export function selectedIds(selection) {
  const out = []
  const seen = new Set()
  for (const entry of selection?.entries ?? []) {
    if (!entry || !entry.id || seen.has(entry.id)) continue
    seen.add(entry.id)
    out.push(entry.id)
  }
  return out
}

/**
 * 选区的地址数组（测试与调试用）。
 * @param {{entries:object[]}} selection
 * @returns {string[]}
 */
export function selectionAddresses(selection) {
  return (selection?.entries ?? []).map(formatAddress)
}

/* ============================================================
 * 空选区 / 形状
 * ============================================================ */

/**
 * 空集合法（不变量 1）。
 * @returns {{level:'feature', entries:[], active:null}}
 */
export function emptySelection() {
  return { level: 'feature', entries: [], active: null }
}

/**
 * 形状守卫：不是选区对象时按空选处理，**不抛错**。
 * @param {object|null|undefined} value
 */
export function asSelection(value) {
  if (value?.paths?.groups || value?.wholePaths?.groups) return value
  if (!value || typeof value !== 'object') return emptySelection()
  const entries = Array.isArray(value.entries) ? value.entries.filter((e) => e && e.kind && e.id) : []
  if (!entries.length) return emptySelection()
  // 不变量 2：粒度由条目自己决定，`level` 字段不能和条目矛盾
  const level = levelOfEntries(entries)
  const active = entries.find((e) => entriesEqual(e, value.active)) ?? entries[entries.length - 1]
  return { level, entries, active }
}

/**
 * 由条目推粒度：有子级条目就是 `sub`。
 * @param {object[]} entries
 * @returns {'feature'|'sub'}
 */
export function levelOfEntries(entries) {
  for (const entry of entries ?? []) if (entry && entry.type !== 'feature') return 'sub'
  return 'feature'
}

/* ============================================================
 * 修饰键 → 运算（规范 §0.4 / §4 / §5）
 * ============================================================ */

/**
 * 点选三档（无 / Shift / Alt）。`Shift+Alt` **不存在**：按普通点击处理；
 * `Ctrl` + 单击也按普通点击（不让 Ctrl 变死键，规范 §4）。
 * @param {{shift?:boolean, alt?:boolean, ctrl?:boolean}} [modifiers]
 * @returns {'replace'|'add'|'subtract'}
 */
export function resolveClickOperation(modifiers) {
  const shift = !!modifiers?.shift
  const alt = !!modifiers?.alt
  if (shift && !alt) return 'add'
  if (alt && !shift) return 'subtract'
  return 'replace'
}

/**
 * 框选四档，**全部带 `Ctrl`**（它本来就是框选入口）。
 * @param {{shift?:boolean, alt?:boolean, ctrl?:boolean}} [modifiers]
 * @returns {'replace'|'add'|'subtract'|'intersect'}
 */
export function resolveBoxOperation(modifiers) {
  const shift = !!modifiers?.shift
  const alt = !!modifiers?.alt
  if (!modifiers?.ctrl) return 'replace'
  if (shift && alt) return 'intersect'
  if (shift) return 'add'
  if (alt) return 'subtract'
  return 'replace'
}

/**
 * 框选入口判定：只有 `Ctrl` 按下才可能是一次框选（§7）。
 * @param {{ctrl?:boolean}} [modifiers]
 */
export function isBoxGesture(modifiers) {
  return !!modifiers?.ctrl
}

/**
 * 拖动意图（§0.1 手势矩阵 / §13-8 空白拖动 = 无效）。
 *
 * 纯判定，不改任何状态：返回 `invalid` 时工具层**不画框、不动东西、不开事务**。
 * @param {{hit?:object|null, modifiers?:{shift?:boolean, alt?:boolean, ctrl?:boolean}}} input
 * @returns {'box'|'move'|'invalid'}
 */
export function resolveDragIntent(input = {}) {
  const m = input.modifiers ?? {}
  if (m.ctrl) return 'box'
  if (m.alt) return 'invalid'
  return input.hit ? 'move' : 'invalid'
}

/* ============================================================
 * 集合运算（规范 §4）
 * ============================================================ */

function isSubset(candidates, entries) {
  for (const cand of candidates) {
    if (!entries.some((e) => entriesEqual(e, cand))) return false
  }
  return true
}

function activeAfter(entries, prefer) {
  const wanted = prefer ?? null
  const hit = entries.find((e) => entriesEqual(e, wanted))
  if (hit) return hit
  return entries.length ? entries[entries.length - 1] : null
}

/**
 * 去重（按地址；O(n)，框选 2000 条也不卡）。
 * @param {object[]} entries
 * @returns {object[]}
 */
export function dedupeEntries(entries) {
  const seen = new Set()
  const out = []
  for (const entry of entries ?? []) {
    if (!entry || !entry.kind || !entry.id) continue
    const address = formatAddress(entry)
    if (!address || seen.has(address)) continue
    seen.add(address)
    out.push(entry)
  }
  return out
}

/**
 * 四种集合运算（纯函数：返回新选区，不改入参）。
 *
 * ```
 * 替换（不收缩） C ⊄ S ? C : S
 * 并             S ∪ C
 * 差             S ∖ C
 * 交             S ∩ C
 * ```
 *
 * `options.shrink = true` 只给**框选**用：框是一次"范围动作"，
 * 框住一个子集就该收缩（点选才是 PS 的"不收缩"语义）。
 *
 * @param {'replace'|'add'|'subtract'|'intersect'} op
 * @param {object} selection
 * @param {object[]} candidates 与选区**同级**的候选条目（调用方负责）
 * @param {{shrink?:boolean}} [options]
 * @returns {{level:string, entries:object[], active:object|null}}
 */
export function applyOperation(op, selection, candidates, options = {}) {
  const base = asSelection(selection)
  const cands = dedupeEntries(candidates)
  const current = base.entries

  if (op === 'add') {
    const known = new Set(current.map(formatAddress))
    const entries = [...current]
    let last = base.active
    for (const cand of cands) {
      const address = formatAddress(cand)
      if (known.has(address)) continue
      known.add(address)
      entries.push(cand)
      last = cand
    }
    return { level: levelOfEntries(entries), entries, active: activeAfter(entries, last) }
  }

  if (op === 'subtract') {
    const drop = new Set(cands.map(formatAddress))
    const entries = current.filter((entry) => !drop.has(formatAddress(entry)))
    return { level: entries.length ? levelOfEntries(entries) : 'feature', entries, active: activeAfter(entries, base.active) }
  }

  if (op === 'intersect') {
    const keep = new Set(current.map(formatAddress))
    const entries = cands.filter((cand) => keep.has(formatAddress(cand)))
    return { level: entries.length ? levelOfEntries(entries) : 'feature', entries, active: activeAfter(entries, base.active) }
  }

  // replace：点选"不收缩"，框选按范围替换（options.shrink）
  if (!options.shrink && isSubset(cands, current)) return base
  return { level: cands.length ? levelOfEntries(cands) : 'feature', entries: cands, active: activeAfter(cands, cands[cands.length - 1]) }
}

/* ============================================================
 * 单击结算（规范 §3：只有三个出口）
 * ============================================================ */

/**
 * 单击结算。
 *
 * ```
 * cand 为空:      修饰键任一 → 不变；否则清空且粒度回 feature
 * 无修饰键 and S.entries = [cand] and 有更深一级:  level := sub，选中该级光标下的目标
 * else:            S := 运算(修饰键, S, {cand})
 * ```
 *
 * `context.subHit` = 光标处的**子级**命中（由 `l4-hit/index.js` 用 `level:'sub'` 算）。
 * 缺省时"深一级"不生效（选区保持）—— 命中层与选择层因此可以各自单测。
 *
 * @param {object} selection
 * @param {object|null} hit `hitTest()` 返回的 `hit`
 * @param {{shift?:boolean, alt?:boolean, ctrl?:boolean}} [modifiers]
 * @param {{subHit?:object|null}} [context]
 */
export function settleClick(selection, hit, modifiers, context = {}) {
  const base = asSelection(selection)
  const cand = hit?.entry ?? null
  const anyModifier = !!modifiers?.shift || !!modifiers?.alt || !!modifiers?.ctrl

  if (!cand) {
    if (anyModifier) return base
    return emptySelection()
  }

  if (base.paths && !anyModifier) {
    if ((cand.type === 'segment' || cand.type === 'node') && base.paths.groups.some(g =>
      g.id === cand.id && g.kind === cand.kind && (!g.hits || g.hits.some(e => entriesEqual(e, cand))))) return base
    return { level: levelOfEntries([cand]), entries: [cand], active: cand }
  }
  const single = base.entries.length === 1 && entriesEqual(base.entries[0], cand)
  if (!anyModifier && single && hasDeeperLevel(cand)) {
    const subEntry = context.subHit?.entry ?? null
    if (subEntry) return { level: 'sub', entries: [subEntry], active: subEntry }
    return base
  }

  return applyOperation(resolveClickOperation(modifiers), base, [cand])
}

/* ============================================================
 * 框选结算（规范 §7：上限 / 粒度复位）
 * ============================================================ */

// 兼容直接调用 settleBox 的调用方。仅在地址严格递增且全部有效时跳过字符串去重。
function orderedPathHits(entries, lookup) {
  const seen = new Set()
  let feature, prev, last
  for (const e of entries) {
    if (!e?.id || (e.kind !== 'road' && e.kind !== 'rail') || e.ring != null) return false
    if (prev?.id !== e.id || prev.kind !== e.kind) {
      if (seen.has(e.id)) return false
      seen.add(e.id)
      feature = lookup(e.kind, e.id)
      if (!feature || feature.locked || feature.visible === false) return false
      last = -1
      prev = e
    }
    const n = nodeCountOf(feature.points)
    const pos = e.type === 'node' ? e.node : e.type === 'segment' ? n + e.seg : -1
    if (pos <= last || !addressIsValid(feature, e.kind, e)) return false
    last = pos
  }
  return true
}

function createFeatureLookup(project) {
  const byKind = {
    road: project?.roads,
    region: project?.regions,
    rail: project?.rails,
    station: project?.stations,
    poi: project?.pois,
    text: project?.texts,
    basemap: project?.basemaps,
  }
  /**
   * `kind:id → 要素` 的懒建索引（E-5 定稿：取消框选上限后必须 O(1)）。
   * 旧实现每次 `find` 一遍列表 → 2 万条目 × 2 万要素 = 4 亿次比较，会把主线程焊死。
   * @type {Map<string, Map<string, object>>}
   */
  const indexes = new Map()
  const indexOf = (kind) => {
    let map = indexes.get(kind)
    if (map) return map
    map = new Map()
    const list = byKind[kind]
    if (Array.isArray(list)) for (const feature of list) if (feature && feature.id) map.set(feature.id, feature)
    indexes.set(kind, map)
    return map
  }
  return (kind, id) => indexOf(kind).get(id) ?? null
}

/**
 * 框选结算。
 *
 * - **没有上限**（E-5 定稿删掉了 `BOX_SELECT_LIMIT` 与"整批拒绝"）：框住多少就选多少；
 * - 结果**落在子级**（点 / 段）：先把旧选区里的要素级条目展开成它自己的点与段，
 *   这样 `+Shift` / `Alt` 的并、差、交才有意义。
 *
 * @param {object} project 仅用于规范化（可为 null）
 * @param {object} selection
 * @param {object[]} candidates 子级候选（`l4-hit/index.js` 的 `boxTest`）
 * @param {{shift?:boolean, alt?:boolean, ctrl?:boolean}} [modifiers]
 * @param {{normalize?:boolean}} [options]
 * @returns {{selection:object, count:number, op:string, stats:object}}
 */
export function settleBox(project, selection, candidates, modifiers, options = {}) {
  const op = resolveBoxOperation(modifiers)
  if (op === 'replace' && project && options.normalize !== false && candidates?.length >= 4096 &&
      orderedPathHits(candidates, createFeatureLookup(project))) {
    const entries = candidates.slice()
    return { selection: { level: 'sub', entries, active: entries.at(-1) },
      count: entries.length, op, stats: { ...badStats(), kept: entries.length } }
  }
  const list = dedupeEntries(candidates)
  const base = op === 'replace' ? emptySelection() : asSelection(selection)

  // 2026-12-04 验收：框选**不按两级** —— 结果就是"线段 + 点"的集合。
  // 已有选区里的要素级条目先展开成它自己的段 / 点，这样 +Shift / Alt 的并、差、交才有意义。
  const lookup = createFeatureLookup(project)
  const expanded = op === 'replace' ? [] : base.entries.flatMap((entry) => expandFeatureEntry(lookup, entry))
  const next = applyOperation(op, { level: 'sub', entries: expanded, active: base.active }, list, { shrink: true })
  // 不变量 1：空集 → 空选区且粒度回 feature
  const fixed = { level: next.entries.length ? 'sub' : 'feature', entries: next.entries, active: next.active }
  if (options.normalize === false || !project) {
    return { selection: fixed, count: list.length, op, stats: { kept: fixed.entries.length } }
  }
  const { selection: clean, stats } = normalizeWithLookup(fixed, lookup)
  return { selection: clean, count: list.length, op, stats }
}

/**
 * 要素级条目 → 它的全部子级条目（框选混合叠加时用）。
 * - 道路 / 铁路 → 全部节点 + 全部线段；
 * - 地块 → 每条环的**全部角 + 全部边**（E-5：环恒闭合，段数 = 节点数）；
 * - 其余（POI / 文字 / 底图）没有子级，返回原条目。
 * @param {Function} lookup @param {object} entry
 * @returns {object[]}
 */
function expandFeatureEntry(lookup, entry) {
  if (!entry || entry.type !== 'feature') return [entry]
  if (entry.kind === 'region' || entry.kind === 'poi') {
    const feature = lookup(entry.kind, entry.id)
    const host = entry.kind === 'poi' ? (feature?.area?.mode !== 'block' ? feature?.area : null) : feature
    if (!host) return [entry]
    const rings = []
    if (Array.isArray(host.points)) rings.push({ points: host.points, ring: 0, hole: null })
    for (const [i, piece] of (Array.isArray(host.pieces) ? host.pieces : []).entries()) {
      rings.push({ points: piece, ring: i + 1, hole: null })
    }
    for (const [r, list] of (Array.isArray(host.holes) ? host.holes : []).entries()) {
      for (const [h, hole] of (Array.isArray(list) ? list : []).entries()) rings.push({ points: hole, ring: r, hole: h })
    }
    const out = []
    for (const ring of rings) {
      const n = nodeCountOf(ring.points)
      if (n < 3) continue
      for (let i = 0; i < n; i++) out.push(ringNodeEntry(entry.kind, entry.id, ring.ring, i, ring.hole))
      for (let s = 0; s < n; s++) out.push(ringSegmentEntry(entry.kind, entry.id, ring.ring, s, ring.hole))
    }
    return out.length ? out : [entry]
  }
  if (entry.kind !== 'road' && entry.kind !== 'rail') return [entry]
  const feature = lookup(entry.kind, entry.id)
  if (!feature || !Array.isArray(feature.points)) return [entry]
  const n = Math.floor(feature.points.length / 7)
  if (n < 2) return [entry]
  const out = []
  for (let i = 0; i < n; i++) out.push(nodeEntry(entry.kind, entry.id, i))
  const segCount = feature.closed ? n : n - 1
  for (let s = 0; s < segCount; s++) out.push(segmentEntry(entry.kind, entry.id, s))
  return out
}

/* ============================================================
 * 粒度升降（规范 §8：Esc / Ctrl+A）
 * ============================================================ */

/**
 * 升到要素级（`Ctrl+A`）：每个子级条目换成它的要素，去重；空选**无动作**。
 * @param {object} selection
 */
export function raiseToFeatures(selection) {
  if (selection?.paths) return pathFeatures(selection)
  const entries = []
  const seen = new Set()
  let previous
  let active
  let last
  for (const entry of Array.isArray(selection?.entries) ? selection.entries : []) {
    if (!entry?.kind || !entry.id) continue
    last = entry
    if (entry.kind === previous?.kind && entry.id === previous.id) continue
    previous = entry
    const feature = featureEntryOf(entry)
    const key = formatAddress(feature)
    if (seen.has(key)) continue
    seen.add(key)
    entries.push(feature)
    if (entry.kind === selection.active?.kind && entry.id === selection.active.id) active = feature
  }
  return { level: 'feature', entries, active: active ?? activeAfter(entries, featureEntryOf(last)) }
}

/**
 * 升一级（`Esc` ②；③ 时清空）。
 * 子级 → 要素级**选区不变**（还是那几个要素）；要素级 → 空集。
 * @param {object} selection
 */
export function escapeSelection(selection) {
  const base = asSelection(selection)
  if (base.level === 'sub') return raiseToFeatures(base)
  return emptySelection()
}

/* ============================================================
 * 规范化（不变量 5 / 6 / 9）
 * ============================================================ */

function badStats() {
  return { kept: 0, duplicate: 0, missing: 0, locked: 0, hidden: 0, stale: 0 }
}

function blockCountOf(region) {
  const pieces = Array.isArray(region?.pieces) ? region.pieces.length : 0
  return 1 + pieces
}

function ringOfRegion(region, ring, hole) {
  const blocks = [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
  const points = blocks[ring]
  if (!Array.isArray(points)) return null
  if (hole === undefined || hole === null) return points
  const holes = Array.isArray(region?.holes) ? region.holes[ring] : null
  const ringPoints = Array.isArray(holes) ? holes[hole] : null
  return Array.isArray(ringPoints) ? ringPoints : null
}

function nodeCountOf(points) {
  return Array.isArray(points) ? Math.floor(points.length / 7) : 0
}

/**
 * 地址是否还成立（节点变少 / 洞被删 / 段数变少 → `false`，不抛错，不变量 6）。
 * @param {object} feature
 * @param {string} kind
 * @param {object} entry
 * @returns {boolean}
 */
export function addressIsValid(feature, kind, entry) {
  if (!feature || !entry) return false
  if (entry.type === 'feature') return true
  if (kind === 'region' || (kind === 'poi' && feature.area?.mode !== 'block' && Array.isArray(feature.area?.points))) {
    const host = kind === 'poi' ? feature.area : feature
    const blocks = blockCountOf(host)
    if (!Number.isInteger(entry.ring) || entry.ring < 0 || entry.ring >= blocks) return false
    const ringPoints = ringOfRegion(host, entry.ring, entry.hole)
    if (!ringPoints) return false
    const n = nodeCountOf(ringPoints)
    if (entry.type === 'ring') return true
    // E-5：环上的边（`@k{ring}[h]s{seg}`）—— 环恒闭合，段数 = 节点数
    if (entry.type === 'segment') return Number.isInteger(entry.seg) && entry.seg >= 0 && entry.seg < n
    return Number.isInteger(entry.node) && entry.node >= 0 && entry.node < n
  }
  if (kind === 'road' || kind === 'rail') {
    const points = feature.points
    const n = nodeCountOf(points)
    if (entry.type === 'virtual') return Number.isFinite(entry.t) && entry.t >= 0 && entry.t <= 1
    if (entry.type === 'node') return Number.isInteger(entry.node) && entry.node >= 0 && entry.node < n
    if (entry.type === 'segment') {
      const count = n >= 2 && feature.closed ? n : Math.max(0, n - 1)
      return Number.isInteger(entry.seg) && entry.seg >= 0 && entry.seg < count
    }
  }
  return false
}

/**
 * 选区规范化（**每次结算后调用**）：
 * 1. 去重（不变量 3）；
 * 2. 地址失效剔除 + 计数（不变量 6）；
 * 3. 锁定 / 隐藏剔除 + 计数（不变量 5）；
 * 4. 父子折叠（不变量 4）；
 * 5. `active` 必须 ∈ `entries`（不变量 9）；
 * 6. 空集 → 空选区且粒度回 `feature`（不变量 1）。
 *
 * @param {object} project
 * @param {object} selection
 * @returns {{selection:object, stats:object}}
 */
export function normalizeSelection(project, selection) {
  return normalizeWithLookup(selection, createFeatureLookup(project))
}

function normalizeWithLookup(selection, lookup) {
  const base = asSelection(selection)
  const stats = badStats()

  /** @type {object[]} */
  const kept = []
  const featureIds = new Set()
  const seen = new Set()
  for (const entry of base.entries) {
    const address = formatAddress(entry)
    if (seen.has(address)) {
      stats.duplicate += 1
      continue
    }
    seen.add(address)
    const feature = lookup(entry.kind, entry.id)
    if (!feature) {
      stats.missing += 1
      continue
    }
    if (feature.locked === true) {
      stats.locked += 1
      continue
    }
    if (feature.visible === false) {
      stats.hidden += 1
      continue
    }
    if (!addressIsValid(feature, entry.kind, entry)) {
      stats.stale += 1
      continue
    }
    if (entry.type === 'feature') featureIds.add(entry.id)
    kept.push(entry)
  }

  // 父子折叠：整条被选中时不再记它的段 / 节点
  const folded = kept.filter((entry) => entry.type === 'feature' || !featureIds.has(entry.id))
  stats.kept = folded.length

  if (!folded.length) return { selection: emptySelection(), stats }
  const level = levelOfEntries(folded)
  const active = folded.find((e) => entriesEqual(e, base.active)) ?? folded[folded.length - 1]
  return { selection: { level, entries: folded, active }, stats }
}
