/**
 * l1-profile · 车道参数解析（决策 D12 的第一段）
 *
 * 把一条路上的两处数据合成**一份可信的车道规格**：
 * - `road.style.width` —— 单车道宽（含呼吸），参考 px @20% 缩放（D4）；
 * - `road.lanes`       —— `{count, divided, separator}`。
 *
 * 本模块**只管"合法性"和"取默认"，不算绘制几何**。绘制规格在 `section.js`。
 * 分开的理由：合法性判定要能在建数据时（编辑器里改一个数）单独跑，
 * 而且它的输出是"告警清单"，与绘制无关。
 *
 * ── 缺省值有**两套**，别混用（这是本文件最容易踩的坑）──────────
 * | 场景 | 缺省 | 理由 |
 * |---|---|---|
 * | **旧存档迁移**（`elements.js` ⑦） | `{count:1, divided:false, separator:0}` | v3 的 `style.width` 是"整条路宽"，当单车道宽用才不会变形（D12 · 12.7） |
 * | **新建道路**（本模块 {@link suggestLanes}） | catalog 里该类别的 `lanes` | 新建主干路就该是 4 车道 |
 * 本模块的 {@link resolveLanes} 用**第一套**（与迁移一致）：一条路没写 `lanes` 时按一条带子画，
 * 绝不因为类别是"主干路"就悄悄乘 4 倍。
 *
 * ── 全部是告警，不拒绝（D12 · 12.5）──────────────────────────────
 * 用户原话："既然是自定义，那允许这个特性，只是现实里也不可能有这个东西。"
 * 所以 `count=1 + 隔离带`、`隔离带比车道宽` 这些都**允许保存**，只记 `warnings` + `stats`。
 * 拦死会让合法但罕见的地图做不出来；警告则留给 UI 去提示。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * 每个函数的返回值都带 `warnings: string[]`（稳定的告警码，测试按码断言），
 * 并且可选地把同一批码计入 `stats`（`debug.js` 的计数器）。
 *
 * @see docs/决策记录.md · D12（模型）、12.5（钳制与校验）
 */

import { LANE_MAX_REF_PX, LANE_MIN_REF_PX, normalizeLanes } from '../l0-model/normalize.js'
import { defaultLanes, defaultStyle, roadCategory } from '../l0-model/catalog.js'

/** 告警码（UI 与测试都按这些字符串匹配，改字面量算破坏性变更） */
export const LANE_WARNINGS = Object.freeze({
  countClamped: 'lanesCountClamped',
  countForcedTwo: 'lanesCountForcedTwo',
  separatorClamped: 'lanesSeparatorClamped',
  separatorIgnored: 'lanesSeparatorIgnored',
  separatorCapped: 'lanesSeparatorCapped',
  separatorWiderThanLane: 'lanesSeparatorWiderThanLane',
  widthClamped: 'lanesWidthClamped',
})

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * 解析一条路的车道规格（**运行时用的那一次**）。
 *
 * @param {import('../l2-scene/types.js').Road} road
 * @param {{stats?:{count:(k:string,n?:number)=>unknown}, lanes?:Partial<object>}} [options]
 *        `lanes` 是区间样式的部分覆盖（`styleRanges[i].style.lanes`）
 * @returns {{width:number, count:number, divided:boolean, separator:number, warnings:string[]}}
 */
export function resolveLanes(road, options = {}) {
  const stats = options.stats

  let width = Number(road?.style?.width)
  let widthWarned = false
  if (!Number.isFinite(width) || width <= 0) {
    // width 非法时退回类别缺省（而不是 0，否则整条路看不见）
    width = Number(roadCategory(road?.category).width) || 1
    widthWarned = true
  }
  const clamped = clamp(width, LANE_MIN_REF_PX, LANE_MAX_REF_PX)
  if (clamped !== width) widthWarned = true
  width = clamped

  // step（每多一条车道增加多少）：缺省与第一条等宽 → 总数 = count × width（兼容旧数据）。
  // 同样要钳到 [0.6, 64]：一条低于 0.6 px 的车道看不见，留个 1e-9 的 step 等于"多一条车道但不加宽"
  let step = Number(road?.style?.step)
  if (!Number.isFinite(step) || step <= 0) step = width
  step = clamp(step, LANE_MIN_REF_PX, LANE_MAX_REF_PX)

  // 道路级 lanes（缺省 = 一条带子，与迁移口径一致）→ 区间覆盖（只写了的字段生效）
  const base = road?.lanes
  const merged = options.lanes ? { ...(base ?? {}), ...options.lanes } : base

  const norm = normalizeLanes(merged, { width, stats })
  const warnings = norm.warnings.slice()
  if (widthWarned) {
    warnings.unshift(LANE_WARNINGS.widthClamped)
    stats?.count(LANE_WARNINGS.widthClamped)
  }
  return {
    width,
    step,
    count: norm.count,
    divided: norm.divided,
    separator: norm.separator,
    ...(norm.left ? { left: norm.left } : {}),
    ...(norm.right ? { right: norm.right } : {}),
    warnings,
  }
}

/**
 * **新建道路**时该用的车道参数 + 样式（来自 catalog，含物理米的换算结果）。
 * 与 {@link resolveLanes} 的缺省不同：这里会给出"主干路 4 车道"这样的完整规格。
 * @param {string} category
 * @returns {{style:{width:number, step:number, fill:string, stroke:string},
 *            lanes:{count:number, divided:boolean, separator:number}}}
 */
export function suggestLanes(category) {
  const spec = roadCategory(category)
  return { style: defaultStyle(spec.id), lanes: defaultLanes(spec.id) }
}

/**
 * 区间样式的 `lanes` 覆盖合并到道路级（纯数据，不校验；校验交给 {@link resolveLanes}）。
 * @param {{count:number, divided:boolean, separator:number}} base
 * @param {Partial<{count:number, divided:boolean, separator:number}>|null|undefined} override
 * @returns {{count:number, divided:boolean, separator:number}}
 */
export function mergeLanes(base, override) {
  if (!override || typeof override !== 'object') return { ...base }
  const out = { ...base }
  if (Number.isFinite(override.count)) out.count = override.count
  if (typeof override.divided === 'boolean') out.divided = override.divided
  if (Number.isFinite(override.separator)) out.separator = override.separator
  if (Number.isFinite(override.left) && override.left >= 1) out.left = Math.trunc(override.left)
  if (Number.isFinite(override.right) && override.right >= 1) out.right = Math.trunc(override.right)
  if (out.divided && (out.left || out.right)) {
    const l = out.left ?? Math.max(1, Math.ceil((out.count || 2) / 2))
    const r = out.right ?? Math.max(1, Math.floor((out.count || 2) / 2))
    out.left = l
    out.right = r
    out.count = l + r
  }
  return out
}

/**
 * 沿路两段规格之间是"变宽"还是"分岔"（D12 · 12.5 的最后一条）。
 *
 * - `separator` 从 `0` 变非 0（或反之）= **分岔**：一条路分成两条，中线两侧被"掰开"，
 *   几何上是断开而不是渐变，应拆成两条路 + 共享节点 + `attach`；
 * - 两侧都非 0 时只是"隔离带变宽"，走凸弧过渡即可。
 * @param {{separator:number}} a
 * @param {{separator:number}} b
 * @returns {'none'|'widen'|'fork'}
 */
export function classifyTransition(a, b) {
  const sa = Number(a?.separator) || 0
  const sb = Number(b?.separator) || 0
  if (sa === sb) return 'none'
  if ((sa === 0) !== (sb === 0)) return 'fork'
  return 'widen'
}
