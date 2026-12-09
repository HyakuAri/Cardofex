/**
 * l1-style · 宽度与描边（决策 D4 / 第 5.4 节）
 *
 * 这是**整条渲染管线上唯一把"参考 px"换成"屏幕 px"的地方**。
 * 下游（`l1-profile/section`、`l2-scene/build`、`l3-backend/canvas`）拿到的都是屏幕 CSS px，
 * 不许再自己乘一遍缩放。
 *
 * ── D4 的公式（照抄决策记录，不改口径）──────────────────────────
 * ```
 * 宽度(屏幕 px) = clamp(参考宽度 × (缩放 / 0.2)^0.5, 0.6, 64)
 * ```
 * - `参考宽度` = `style.width`（道路）/ `band.separator`，语义是 **20% 缩放下的 CSS px**
 *   （= 旧工程默认视图的观感）。所以 20% 缩放下 `factor == 1`，画面与旧版一致。
 * - 指数 `0.5` 的来源与实测表见 `docs/决策记录.md` D4（Mapbox Outdoors 的 0.40–0.60 区间）。
 * - 钳制 `[0.6, 64]`：低于 0.6 px 不可见还白耗绘制；高于 64 px 无意义。
 *
 * ── 为什么要单独一个模块（而不是塞进 catalog）────────────────────
 * catalog 是**数据**（某个类别长什么样），本模块是**规则**（同样的数据在不同缩放/导出倍率下画多宽）。
 * 混在一起的话，导出（`pixelFactor ≠ 1`）会去改数据，违反"存档是唯一真值"。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * `widthStats()` 返回当前缩放下的关键换算值，调试 HUD 与测试都引用它。
 *
 * @see docs/决策记录.md · D4（宽度曲线）、D10 · B3（pixelFactor，尚未落地）
 */

import { BASE_SCALE } from '../l0-geom/view.js'

/** 参考缩放 = 20%（`BASE_SCALE × 0.2 = 200 px/km`），即 D4 里"参考宽度"的定义点 */
export const REF_SCALE = BASE_SCALE * 0.2

/** D4 的钳制区间（屏幕 CSS px） */
export const MIN_WIDTH_PX = 0.6
export const MAX_WIDTH_PX = 64

/** 第 5.4 节的 edge 钳制：`min(4px, max(0.25, 屏宽 × 0.18))`
 *  ⚠ 这里的 `屏宽 × 0.18` 是**上限**（防止细路的描边比路还宽），不是"按比例取"，
 *  真正的公式见 `edgeWidth()`。 */
export const EDGE_MAX_PX = 4
export const EDGE_MIN_PX = 0.25
export const EDGE_RATIO = 0.18

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * D4 的缩放因子：`(缩放 / 0.2)^0.5`。20% 缩放时为 1。
 * @param {{scale:number}} view
 * @returns {number}
 */
export function widthFactor(view) {
  const scale = Number(view?.scale)
  if (!Number.isFinite(scale) || scale <= 0) return 0
  return Math.sqrt(scale / REF_SCALE)
}

/**
 * 参考 px → 屏幕 px（D4）。
 *
 * `pixelFactor` 对应决策 D10 · B3（编辑态恒 1、导出 = 倍率）。**B3 尚未落地**，
 * 所以调用方不传就是 1；这里先把口子留好，落地时不用改下游签名。
 * @param {number} refPx 参考宽度（20% 缩放下的 CSS px）
 * @param {{scale:number}} view
 * @param {number} [pixelFactor]
 * @returns {number} 屏幕 CSS px
 */
export function scaledWidth(refPx, view, pixelFactor = 1) {
  const ref = Number(refPx)
  if (!Number.isFinite(ref) || ref <= 0) return 0
  const f = widthFactor(view)
  // 视图非法（scale 缺失/<=0）时返回 0，而不是被钳到下限——
  // 钳制只负责"画出来太细/太粗"，不负责"视图都没算出来"
  if (!(f > 0)) return 0
  const pf = Number.isFinite(pixelFactor) && pixelFactor > 0 ? pixelFactor : 1
  return clamp(ref * f * pf, MIN_WIDTH_PX, MAX_WIDTH_PX)
}

/**
 * 描边外扩宽度的**参考值**（20% 缩放下的 CSS px）。
 *
 * 这是"一圈线"的线宽，**与道路多宽无关**：一条 4px 的服务路和一条 30px 的主干路，
 * 描边都是同样粗细的一圈。只有缩放会改变它。
 *
 * **2 的来源**：旧工程 `_已废弃/src/core/RoadRenderer.js:30` 的 `OUTLINE_WIDTH = 4`，
 * 它是"加在路面宽度上"的总量（描线宽 `w + 4`），所以**每边外露 2 px**。
 * 本工程的 `edge` 是"每边"，所以取 2（等价于旧版观感）。
 */
export const EDGE_REF_PX = 2

/**
 * 描边外扩宽度（第 5.4 节 / 坑 8）。
 *
 * 描边层画法是**两条同心描线**（外层宽 = 路面宽 + 2×edge，内层 = 路面宽），
 * **不做外扩延伸**（第 2.4.2 节判定：宽度差补偿是"引桥延伸"的根因）。
 *
 * ⚠ 2026-12-02 修 bug：原实现是 `clamp(屏宽 × 0.18, 0.25, 4)` —— **描边随路宽变粗**。
 * 那是把 5.4 节的 `min(edgePx, max(0.25, 屏宽×0.18))` 读错了：
 * 原文的 `屏宽×0.18` 是**上限**（防止细路的描边比路还宽），不是"按比例取"。
 * 现在：**只随缩放变，不随路宽变**（用户 2026-12-02 明确："描边的宽度不应该随着道路变宽而增加"）。
 *
 * 为什么仍然随缩放变：缩到最小（scale 5）时路面被钳到 0.6 px，
 * 若描边还是 1.4 px，整条路就变成一圈粗边糊；按 D4 的同一条曲线缩下去才不会。
 *
 * @param {{scale:number}} view
 * @param {number} [pixelFactor] D10 · B3 的导出倍率（未落地，默认 1）
 * @returns {number} 描边的屏幕宽度（CSS px），与道路宽度无关
 */
export function edgeWidth(view, pixelFactor = 1) {
  const f = widthFactor(view)
  if (!(f > 0)) return EDGE_MIN_PX
  const pf = Number.isFinite(pixelFactor) && pixelFactor > 0 ? pixelFactor : 1
  return clamp(EDGE_REF_PX * f * pf, EDGE_MIN_PX, EDGE_MAX_PX)
}

/**
 * 该类别的**最小显示缩放**判定（`catalog.js` 的 `minZoom`）。
 * 与 LOD 一起解决性能：总览时不画小路。
 * @param {{minZoom:number}} spec catalog 条目
 * @param {number} zoom `view.scale / 1000`
 * @returns {boolean}
 */
export function visibleAtZoom(spec, zoom) {
  const z = Number(zoom)
  if (!Number.isFinite(z)) return true
  return z >= (Number(spec?.minZoom) || 0)
}

/**
 * **一条路的所有宽度一次性折算成屏幕 px**（D12 · 12.3 的正确画法）。
 *
 * 画法是「**两段独立道路**」（用户 2026-12-02 确认）：每条车行道各自 casing + surface，
 * 中间的隔离带**不画任何东西**，就是一条透明的缝，透出底下的地图。
 * 所以这里返回的是**每条车行道自己的中心偏移与宽度**，渲染层照着画两遍就完事。
 *
 * 关键点：**钳制必须逐分量做，不能钳总宽**。
 * 反例（D12 · 12.12 第 5 条）：若只钳总宽，`sep` 一大会把车行道挤成负宽；
 * 逐分量钳之后，每条车行道恒 ≥ 0.6 px。
 *
 * 分两种情况（"分量"= 实际要画的那条描线）：
 * - `divided=false`：只有**一条**描线 → 钳总宽；
 * - `divided=true`  ：**两条**描线（左 / 右车行道）→ 两条各自钳；`sep` 只决定它们的间距。
 *
 * 返回的 `total` 恒等于 `cwL + cwR + sep`（像素空间里也成立），
 * `delta` 也跟着在像素空间重算 —— 不要拿参考空间的 `delta` 直接用。
 *
 * @param {{divided:boolean, cwL:number, cwR:number, sep:number, total:number,
 *          carriageways?:Array<{side:string, offset:number, width:number}>}} section 绘制规格（参考 px）
 * @param {{scale:number}} view
 * @param {number} [pixelFactor]
 * @returns {{cwL:number, cwR:number, sep:number, total:number, delta:number,
 *            carriageways:Array<{side:'L'|'R'|'C', offset:number, width:number}>}} 屏幕 CSS px
 */
export function scaledSectionWidths(section, view, pixelFactor = 1) {
  if (!section) return { cwL: 0, cwR: 0, sep: 0, total: 0, delta: 0, carriageways: [] }

  if (section.divided !== true) {
    const total = scaledWidth(section.total, view, pixelFactor)
    return {
      cwL: total / 2,
      cwR: total / 2,
      sep: 0,
      total,
      delta: 0,
      carriageways: total > 0 ? [{ side: 'C', offset: 0, width: total }] : [],
    }
  }

  const cwL = scaledWidth(section.cwL, view, pixelFactor)
  const cwR = scaledWidth(section.cwR, view, pixelFactor)
  const sep = scaledWidth(section.sep, view, pixelFactor)
  const total = cwL + cwR + sep
  const delta = (cwR - cwL) / 2
  // 偏移用**像素空间**的宽度重算：缝在屏幕上就是 sep px，不随参考/屏幕换算漂移
  const carriageways = [
    { side: 'L', offset: -(sep / 2 + cwL / 2), width: cwL },
    { side: 'R', offset: +(sep / 2 + cwR / 2), width: cwR },
  ].filter((c) => c.width > 0)
  return { cwL, cwR, sep, total, delta, carriageways }
}

/**
 * 当前换算的可观测快照（规则 4：调试 HUD / 测试引用它，而不是各自重算）。
 * @param {{scale:number}} view
 * @param {number} [pixelFactor]
 * @returns {{scale:number, zoom:number, factor:number, refScale:number, minPx:number, maxPx:number}}
 */
export function widthStats(view, pixelFactor = 1) {
  const scale = Number(view?.scale) || 0
  return {
    scale,
    zoom: scale / BASE_SCALE,
    factor: widthFactor(view) * (Number.isFinite(pixelFactor) && pixelFactor > 0 ? pixelFactor : 1),
    refScale: REF_SCALE,
    minPx: MIN_WIDTH_PX,
    maxPx: MAX_WIDTH_PX,
  }
}
