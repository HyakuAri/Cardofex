/**
 * l0-geom · 视图变换（世界 ↔ 屏幕、以光标缩放、rebase、视野包围盒、适配包围盒）
 *
 * 数学**照旧** `_已废弃/src/core/Camera.js`（第 4.2 节：接口不变，别重写）：
 * ```
 *   screen = (world - base) * scale + offset      // 世界 y 向下，与屏幕同向，不翻 y
 *   world  = (screen - offset) / scale + base
 * ```
 * 与旧实现的差别只有一处：`Camera` 是可变的类，这里改成**纯函数 + 不可变 View 对象**
 * （`l2-scene/types.js` 的 `View` 是数据；`Scene` 要求"同输入必得同输出，可哈希"）。
 * 每次操作返回新的 View，旧对象不修改 —— 订阅/重绘由 `l5-store` 负责。
 *
 * ── 为什么手写而不是引库（规则 2 的判定）────────────────────────
 * 平移/缩放/适配包围盒全是 4 行算式（本文件 70% 是注释与测试）。任何相机库
 * （`d3-zoom`、`pixi-viewport` 等）都会带来自己的状态机、DOM 事件与动画循环，
 * 与本项目的「View 是纯数据、由 store 统一 dispatch」直接冲突；而且 `d3-zoom`
 * 会接管事件系统，第 1.3 节禁止引 d3。
 *
 * ── 单位 ──────────────────────────────────────────────────────
 * 世界坐标 km；屏幕坐标 **CSS px**；`View.dpr` 只由后端乘到 canvas 上，本模块不用它。
 *
 * ── 基准点（base）与 rebase ────────────────────────────────────
 * `base` 存在的唯一理由是**精度**：渲染中间值 `(world - base) * scale` 要保持小量级。
 * 200 万节点的地图可能有 200 km 跨度，`scale` 最大 1000 px/km，
 * 用 world 直接乘会得到 2e5 px 量级、有效位数被吃掉；`base` 跟着视口中心走，
 * 中间值就永远在屏幕尺寸附近。`rebaseTo()` 保持屏幕映射不变，只换 base。
 * 时机由 `l2-scene/build` 决定（初定：视口中心离 base 超过 10 km 时 rebase）。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数；可观测数据 = 返回的 View（scale / 基准点 / offset）与 `viewportWorldBounds()`
 * 的世界包围盒。本模块没有全局状态，测试之间互不影响。
 */

/** 100% 缩放 = 1000 px/km（第 4 章 / 附录 B） */
export const BASE_SCALE = 1000

/** 默认缩放 20%，即 200 px/km（与旧工程默认视图一致，用户确认过观感） */
export const DEFAULT_ZOOM = 0.2

/** 默认 scale = 200 px/km */
export const DEFAULT_SCALE = BASE_SCALE * DEFAULT_ZOOM

/** 最小缩放 5 px/km = 0.5% */
export const MIN_SCALE = 5

/** 最大缩放 8000 px/km = 800%（D54.2 轨交微观双线与真实米站台需要 ≥150% 缩放；1 mm 精度下 800% 仍为 0.008 px） */
export const MAX_SCALE = BASE_SCALE * 8

/** 适配包围盒时的默认边距（CSS px） */
export const FIT_PADDING_PX = 80

/**
 * @typedef {Object} View
 * @property {number} scale      px per km（100% = 1000）
 * @property {number} baseX      渲染基准点（世界坐标）
 * @property {number} baseY
 * @property {number} offsetX    base 在屏幕上的位置（CSS px）
 * @property {number} offsetY
 * @property {number} width      视口宽（CSS px）
 * @property {number} height
 * @property {number} dpr        设备像素比（后端用，本模块只透传）
 */

/**
 * 缩放钳制到 [MIN_SCALE, MAX_SCALE]；非法值回落到默认。
 * @param {number} scale
 * @returns {number}
 */
export function clampScale(scale) {
  const s = Number(scale)
  if (!Number.isFinite(s) || s <= 0) return DEFAULT_SCALE
  return s < MIN_SCALE ? MIN_SCALE : s > MAX_SCALE ? MAX_SCALE : s
}

/**
 * 创建 View（缺省 = 默认 20% 缩放、世界原点在屏幕左上）。
 * @param {Partial<View>} [init]
 * @returns {View}
 */
export function createView(init = {}) {
  const width = Number.isFinite(init.width) && init.width >= 0 ? init.width : 0
  const height = Number.isFinite(init.height) && init.height >= 0 ? init.height : 0
  return {
    scale: clampScale(init.scale ?? DEFAULT_SCALE),
    baseX: Number.isFinite(init.baseX) ? init.baseX : 0,
    baseY: Number.isFinite(init.baseY) ? init.baseY : 0,
    offsetX: Number.isFinite(init.offsetX) ? init.offsetX : 0,
    offsetY: Number.isFinite(init.offsetY) ? init.offsetY : 0,
    width,
    height,
    dpr: Number.isFinite(init.dpr) && init.dpr > 0 ? init.dpr : 1,
  }
}

/**
 * 世界坐标 → 屏幕坐标（CSS px）。
 * @param {View} view
 * @param {number} x @param {number} y
 * @returns {{x:number, y:number}}
 */
export function worldToScreen(view, x, y) {
  return {
    x: (x - view.baseX) * view.scale + view.offsetX,
    y: (y - view.baseY) * view.scale + view.offsetY,
  }
}

/**
 * 屏幕坐标（CSS px）→ 世界坐标。
 * @param {View} view
 * @param {number} sx @param {number} sy
 * @returns {{x:number, y:number}}
 */
export function screenToWorld(view, sx, sy) {
  return {
    x: (sx - view.offsetX) / view.scale + view.baseX,
    y: (sy - view.offsetY) / view.scale + view.baseY,
  }
}

/**
 * 当前缩放比（1 = 100%）。等于 `Scene.zoom = view.scale / 1000`。
 * @param {View} view
 * @returns {number}
 */
export function zoomOf(view) {
  return view.scale / BASE_SCALE
}

/**
 * 当前比例：1 CSS px 对应多少 km（比例尺与 LOD 判据用）。
 * @param {View} view
 * @returns {number}
 */
export function kmPerPx(view) {
  return 1 / view.scale
}

/**
 * 按屏幕像素平移（内容随手指/鼠标走）。
 * @param {View} view
 * @param {number} dx @param {number} dy
 * @returns {View}
 */
export function panBy(view, dx, dy) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return view
  if (dx === 0 && dy === 0) return view
  return { ...view, offsetX: view.offsetX + dx, offsetY: view.offsetY + dy }
}

/**
 * 设置缩放（锚点 = 屏幕坐标，锚点下的世界点保持不动；不传锚点则 base 的屏幕位置不动）。
 * 缩放比被钳制到 [MIN_SCALE, MAX_SCALE]。
 * @param {View} view
 * @param {number} scale
 * @param {{x:number, y:number}} [anchor] 屏幕坐标（CSS px）
 * @returns {View}
 */
export function setScale(view, scale, anchor) {
  const next = clampScale(scale)
  if (next === view.scale) return view
  if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) {
    return { ...view, scale: next }
  }
  // 锚点下的世界点：缩放前后屏幕位置不变
  const w = screenToWorld(view, anchor.x, anchor.y)
  return {
    ...view,
    scale: next,
    offsetX: anchor.x - (w.x - view.baseX) * next,
    offsetY: anchor.y - (w.y - view.baseY) * next,
  }
}

/**
 * 按倍数缩放（factor > 1 = 放大），锚点语义同 `setScale`。
 * @param {View} view
 * @param {number} factor
 * @param {{x:number, y:number}} [anchor]
 * @returns {View}
 */
export function zoomBy(view, factor, anchor) {
  if (!Number.isFinite(factor) || factor === 0) return view
  return setScale(view, view.scale * factor, anchor)
}

/**
 * 平移渲染基准点（屏幕内容不动，只把中间值拉回小量级）。
 * @param {View} view
 * @param {number} baseX @param {number} baseY 新的世界基准点
 * @returns {View}
 */
export function rebaseTo(view, baseX, baseY) {
  if (!Number.isFinite(baseX) || !Number.isFinite(baseY)) return view
  const dx = baseX - view.baseX
  const dy = baseY - view.baseY
  if (dx === 0 && dy === 0) return view
  return {
    ...view,
    baseX,
    baseY,
    offsetX: view.offsetX + dx * view.scale,
    offsetY: view.offsetY + dy * view.scale,
  }
}

/**
 * 当前视口的世界包围盒（视口裁剪与网格绘制用）。
 * @param {View} view
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}}
 */
export function viewportWorldBounds(view) {
  const tl = screenToWorld(view, 0, 0)
  const br = screenToWorld(view, view.width, view.height)
  return {
    minX: Math.min(tl.x, br.x),
    minY: Math.min(tl.y, br.y),
    maxX: Math.max(tl.x, br.x),
    maxY: Math.max(tl.y, br.y),
  }
}

/**
 * 适配到世界包围盒（"适合画布" / 图层面板飞入）：
 * 包围盒中心放到视口中心，缩放到刚好容纳（含边距），并遵守缩放上下限。
 * 同时把 base 移到目标中心（避免大坐标下的精度损失）。
 * @param {View} view
 * @param {{minX:number, minY:number, maxX:number, maxY:number}} bounds
 * @param {{paddingPx?:number}} [options]
 * @returns {View}
 */
export function focusBounds(view, bounds, options = {}) {
  if (!bounds || !(view.width > 0) || !(view.height > 0)) return view
  const padding = Number.isFinite(options.paddingPx) ? options.paddingPx : FIT_PADDING_PX
  // 退化包围盒（单点 / 一条线）用极小值兜底，避免除零后得到 Infinity
  const w = Math.max(1e-9, bounds.maxX - bounds.minX)
  const h = Math.max(1e-9, bounds.maxY - bounds.minY)
  const availW = Math.max(40, view.width - padding * 2)
  const availH = Math.max(40, view.height - padding * 2)
  const scale = clampScale(Math.min(availW / w, availH / h))
  return {
    ...view,
    baseX: (bounds.minX + bounds.maxX) / 2,
    baseY: (bounds.minY + bounds.maxY) / 2,
    scale,
    offsetX: view.width / 2,
    offsetY: view.height / 2,
  }
}

/**
 * 视口尺寸变化：**保持当前缩放与中心世界点**（README 的行为约定）。
 * dpr 变化不影响 CSS px 坐标，`View.dpr` 由后端乘。
 * @param {View} view
 * @param {number} width @param {number} height
 * @returns {View}
 */
export function resize(view, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return view
  const center = screenToWorld(view, view.width / 2, view.height / 2)
  const next = { ...view, width, height }
  // 让 center 落在新视口中心：offset = 新中心 - (center - base) * scale
  next.offsetX = width / 2 - (center.x - view.baseX) * view.scale
  next.offsetY = height / 2 - (center.y - view.baseY) * view.scale
  return next
}

/**
 * 把世界点放到视口中心（"定位到"）。
 * @param {View} view
 * @param {number} x @param {number} y
 * @returns {View}
 */
export function centerOn(view, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return view
  return { ...view, offsetX: view.width / 2 - (x - view.baseX) * view.scale, offsetY: view.height / 2 - (y - view.baseY) * view.scale }
}
