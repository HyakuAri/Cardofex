/**
 * l3-backend · 位图金字塔（D 线 · 后端第 2 个文件）
 *
 * 一句话：**把一张"整图 Scene"按几档分辨率各渲一遍，存成一组位图；总览时贴最近的一档。**
 *
 * ── 它解决的唯一问题（第 7 章 / 波次 4 的 L4 验收）────────────────
 * 200 万节点的总览要 ≥60 fps。总览时**每帧重画 4 万个要素**是不可能的，
 * 而总览画面本身几乎不变（只是平移、缩放差几倍）。所以：
 * ```
 * 数据变（防抖）→ 按整图 Scene 渲 N 档位图  →  每帧只 blit 一张
 * ```
 * 这就是"位图金字塔"，和 mipmap 是同一个思路：**屏幕需要多少密度，就取刚好够的那一档**。
 *
 * ── 为什么每档各自 build + 渲染，而不是把上一档缩小一半 ──────────
 * 缩小上一档是"mip 链"，便宜但错：L4 的**简化 / 聚簇 / 标签门槛**是 `buildScene` 依据
 * `view.scale` 算出来的，缩小位图不会补上这些东西，只会把细线糊成一团灰。
 * 所以每一档都拿到**它自己的 View**，重新走一遍 `buildScene` —— 这才是真 LOD。
 * 代价是 N 次 build；分摊在"数据变化时"（波次 4 的 500 ms 防抖），不在每帧。
 *
 * ── 为什么必须注入 `createCanvas` / `renderScene`（规则 6）────────
 * 本模块要能在 node 里单测（没有 DOM），又要能在浏览器里用 `OffscreenCanvas` 或
 * `document.createElement('canvas')`。默认实现按后者顺序探测；探测不到就**明确报错**，
 * 不返回一个假的空金字塔（规则 4：不静默）。
 *
 * ── 世界矩形不变量（本模块的验收口径）────────────────────────
 * 每一档的 `view` 覆盖**和输入 view 完全相同的世界矩形**：
 * 缩放比与画布尺寸同乘 `k`，`offset` 也同乘 `k`，于是
 * `world(screen) = (screen − offset·k)/(scale·k) + base` 与原来逐点相同。
 * `width/height` 保持**浮点**（只在小数位上取整），画布像素是整数 —— 两者最多差半像素。
 * 切档时画面不会跳。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `stats` 给出：每档的 `width×height`、`buildMs`、`renderMs`、`items`，总像素数与总耗时，
 * 以及**建模顺序**（`order`，从粗到细，便于判断"第一帧什么时候能看"）。
 *
 * @see docs/决策记录.md · D17（开工时定的两条口径：SVG 导出范围 / 金字塔选级）
 */

import { createStats, isDebug, log, now, warn } from '../debug.js'
import { createCanvasBackend } from './canvas.js'

/** 最大一档的最长边（第 4 章 / 波次 4：`L4 预渲染 2048²`） */
export const DEFAULT_MAX_SIZE = 2048

/** 缺省档数（2048 → 1024 → 512 → 256 → 128，够覆盖 5–200 px/km 的总览区间） */
export const DEFAULT_LEVEL_COUNT = 5

/** 比这更小的一档没有意义（贴到屏幕上就是一块马赛克） */
export const MIN_LEVEL_SIZE = 64

/**
 * 默认画布工厂：`OffscreenCanvas` 优先（不碰 DOM），再退 `document.createElement`。
 * 都没有就抛错 —— node 里必须显式注入 `createCanvas`。
 * @param {number} width 设备像素
 * @param {number} height 设备像素
 * @returns {{getContext:Function, width:number, height:number}}
 */
export function defaultCreateCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height)
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    return c
  }
  throw new Error('[bitmap] 当前环境没有 canvas（node 里请注入 createCanvas）')
}

/** 默认渲染器：就是 Canvas 2D 后端（同一档 Scene 画进那一档的画布） */
function defaultRenderScene(canvas, scene, background) {
  return createCanvasBackend({ canvas, background }).render(scene)
}

/**
 * 一个 View 覆盖的世界矩形（km）。金字塔的"同一块地"用它断言。
 * @param {{scale:number, baseX:number, baseY:number, offsetX:number, offsetY:number, width:number, height:number}} view
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}}
 */
export function viewWorldRect(view) {
  const s = view.scale
  const minX = (0 - view.offsetX) / s + view.baseX
  const minY = (0 - view.offsetY) / s + view.baseY
  return { minX, minY, maxX: minX + view.width / s, maxY: minY + view.height / s }
}

/**
 * 按档数算出每一档的 View（纯函数，不建画布；测试可以只测它）。
 *
 * @param {object} view 基准视口：覆盖整张图（CSS px）
 * @param {{maxSize?:number, levelCount?:number, minSize?:number}} [options]
 * @returns {Array<object>} 从小到大 5 档 View，`[0]` 永远是最细的一档
 */
export function pyramidViews(view, options = {}) {
  if (!view || !(view.scale > 0) || !(view.width > 0) || !(view.height > 0)) {
    throw new Error('[bitmap] pyramidViews(view) 需要 scale/width/height 都 > 0')
  }
  const maxSize = options.maxSize > 0 ? options.maxSize : DEFAULT_MAX_SIZE
  const levelCount = Math.max(1, Math.floor(options.levelCount > 0 ? options.levelCount : DEFAULT_LEVEL_COUNT))
  const minSize = options.minSize > 0 ? options.minSize : MIN_LEVEL_SIZE
  const baseK = maxSize / Math.max(view.width, view.height)
  const views = []
  for (let i = 0; i < levelCount; i++) {
    const k = baseK / 2 ** i
    const width = view.width * k
    const height = view.height * k
    if (Math.round(Math.max(width, height)) < minSize) break
    views.push({
      ...view,
      scale: view.scale * k,
      offsetX: view.offsetX * k,
      offsetY: view.offsetY * k,
      width,
      height,
      dpr: 1,
    })
  }
  return views
}

/**
 * 建金字塔。
 *
 * **渲染顺序是从粗到细**（`order` 里有记录）：总览只需要最粗那一档，
 * 先把它渲出来，界面就能立刻显示"整张图"，细档在后面补。
 *
 * @param {Object} options
 * @param {object} options.view               基准视口（覆盖整张图）
 * @param {(view:object)=>object} options.buildScene   `view → Scene`（同步；波次 2 的 build）
 * @param {(canvas:object, scene:object, background:string|null)=>object} [options.renderScene]
 * @param {(w:number, h:number)=>object} [options.createCanvas]
 * @param {number} [options.maxSize]
 * @param {number} [options.levelCount]
 * @param {number} [options.minSize]
 * @param {string|null} [options.background]
 * @param {string} [options.name]
 * @returns {{name:string, levels:Array<object>, stats:object, maxSize:number, destroy:()=>void}}
 */
export function createBitmapPyramid(options = {}) {
  const { view, buildScene } = options
  if (!view || !(view.scale > 0) || !(view.width > 0) || !(view.height > 0)) {
    throw new Error('[bitmap] createBitmapPyramid 需要 { view: { scale, width, height, … } }')
  }
  if (typeof buildScene !== 'function') {
    throw new Error('[bitmap] createBitmapPyramid 需要 { buildScene: (view) => Scene }')
  }
  const maxSize = options.maxSize > 0 ? options.maxSize : DEFAULT_MAX_SIZE
  const createCanvas = options.createCanvas ?? defaultCreateCanvas
  const renderScene = options.renderScene ?? defaultRenderScene
  const background = options.background ?? null
  const name = typeof options.name === 'string' ? options.name : 'pyramid'

  const views = pyramidViews(view, { ...options, maxSize })
  if (!views.length) throw new Error('[bitmap] 一档都建不出来（maxSize 比 minSize 还小？）')

  const st = createStats('bitmap.pyramid')
  const levels = views.map((v, index) => ({ index, view: v, width: 0, height: 0, scale: v.scale, canvas: null, stats: null }))
  const order = []

  // 粗 → 细：总览先能用
  for (let i = levels.length - 1; i >= 0; i--) {
    const level = levels[i]
    const w = Math.max(1, Math.round(level.view.width))
    const h = Math.max(1, Math.round(level.view.height))
    const canvas = createCanvas(w, h)
    const t0 = now()
    const scene = buildScene(level.view)
    const buildMs = now() - t0
    const t1 = now()
    const frame = renderScene(canvas, scene, background)
    const renderMs = now() - t1
    st.addMs('buildMs', buildMs)
    st.addMs('renderMs', renderMs)
    level.canvas = canvas
    level.width = canvas.width || w
    level.height = canvas.height || h
    level.items = frame?.items ?? (Array.isArray(scene.items) ? scene.items.length : 0)
    level.drawCalls = frame?.drawCalls ?? 0
    level.buildMs = Math.round(buildMs * 100) / 100
    level.renderMs = Math.round(renderMs * 100) / 100
    level.stats = frame
    order.push(i)
  }

  const snap = st.snapshot()
  const totalPixels = levels.reduce((a, l) => a + l.width * l.height, 0)
  const stats = {
    name,
    levels: levels.length,
    order,
    sizes: levels.map((l) => `${l.width}×${l.height}`),
    totalPixels,
    buildMs: snap.marks.buildMs ?? 0,
    renderMs: snap.marks.renderMs ?? 0,
    totalMs: snap.elapsedMs,
    maxSize,
  }
  if (isDebug()) log('bitmap', stats)

  return {
    name,
    maxSize,
    levels,
    stats,
    /** 释放引用（画布由 GC 回收；这里只是让"已销毁"可观测） */
    destroy() {
      for (const l of levels) {
        l.canvas = null
        l.stats = null
      }
      levels.length = 0
    },
  }
}

/**
 * 选档：**屏幕上需要多少密度，就取刚好够的那一档**（mipmap 的判据）。
 *
 * 从最粗一档往回找，第一个 `level.scale ≥ view.scale / tolerance` 的档胜出 ——
 * 默认 `tolerance = 1` 就是"只缩小、不放大"：贴图时 `ratio = view.scale / level.scale ≤ 1`，
 * 一档位图最多被缩小 2 倍（相邻档正好差 2 倍），不会出现马赛克。
 * `tolerance > 1`（如 1.05）允许把位图放大几个百分点，用来少占一档内存。
 *
 * @param {{levels:Array<{scale:number}>}} pyramid
 * @param {{scale:number}} view
 * @param {{tolerance?:number}} [options] 可接受的放大倍数（≥1，默认 1 = 不放大）
 * @returns {number} 档号；空金字塔返回 -1
 */
export function pickLevel(pyramid, view, options = {}) {
  const levels = pyramid?.levels
  if (!Array.isArray(levels) || levels.length === 0) return -1
  const scale = view && view.scale
  if (!(scale > 0)) return levels.length - 1
  const tol = Number.isFinite(options.tolerance) && options.tolerance >= 1 ? options.tolerance : 1
  const need = scale / tol
  for (let i = levels.length - 1; i >= 0; i--) {
    if (levels[i].scale >= need) return i
  }
  // 比最细一级还放大：只能用最细一级（会糊，但没有更好的来源；调用方该重画矢量）
  return 0
}

/**
 * 把一档位图贴到目标 ctx 上（世界坐标对齐，不是按屏幕矩形硬贴）。
 *
 * 推导：目标像素 ← 世界 ← 档位位图像素
 * ```
 * x = (world − view.base) · view.scale + view.offset
 * world = (px − lv.offset) / lv.scale + lv.base
 * ⇒ x = px · (view.scale/lv.scale) + view.offset − lv.offset·(view.scale/lv.scale)
 *        + (lv.base − view.base) · view.scale
 * ```
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} level 金字塔的一档（`{canvas, view, scale}`）
 * @param {object} view  目标视口
 * @param {{alpha?:number, clear?:boolean, width?:number, height?:number, background?:string|null}} [options]
 * @returns {{level:number, ratio:number, upscaled:boolean}}
 */
export function blitLevel(ctx, level, view, options = {}) {
  if (!ctx || typeof ctx.drawImage !== 'function') throw new Error('[bitmap] blitLevel 需要一个 2D ctx')
  if (!level || !level.canvas) throw new Error('[bitmap] blitLevel 的档位没有 canvas')
  if (!view || !(view.scale > 0)) throw new Error('[bitmap] blitLevel 的 view 非法（需要 scale > 0）')

  const lv = level.view
  const ratio = view.scale / lv.scale
  const alpha = Number.isFinite(options.alpha) ? Math.max(0, Math.min(1, options.alpha)) : 1

  ctx.save()
  if (options.clear) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, options.width ?? ctx.canvas?.width ?? 0, options.height ?? ctx.canvas?.height ?? 0)
    if (options.background && typeof ctx.fillRect === 'function') {
      ctx.fillStyle = options.background
      ctx.fillRect(0, 0, options.width ?? ctx.canvas?.width ?? 0, options.height ?? ctx.canvas?.height ?? 0)
    }
  }
  const a = ratio
  const e = view.offsetX - lv.offsetX * ratio + (lv.baseX - view.baseX) * view.scale
  const f = view.offsetY - lv.offsetY * ratio + (lv.baseY - view.baseY) * view.scale
  ctx.setTransform(a, 0, 0, a, e, f)
  if (typeof ctx.globalAlpha === 'number') ctx.globalAlpha = alpha
  ctx.drawImage(level.canvas, 0, 0)
  ctx.restore()
  return { level: level.index ?? -1, ratio, upscaled: ratio > 1 }
}

/**
 * 顺手一步：选档 + 贴图（总览那一帧就这一下）。
 * 找不到合适档（金字塔为空）时**明确返回 null**，让调用方回落到矢量直绘 —— 不假装画过。
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{levels:Array}} pyramid
 * @param {object} view
 * @param {object} [options] 透传 `blitLevel` 的 alpha/clear/width/height/background
 * @returns {{level:number, ratio:number, upscaled:boolean}|null}
 */
export function drawPyramid(ctx, pyramid, view, options = {}) {
  const idx = pickLevel(pyramid, view, options)
  if (idx < 0) {
    warn('bitmap', 'drawPyramid：金字塔为空，调用方应回落到矢量直绘')
    return null
  }
  return blitLevel(ctx, pyramid.levels[idx], view, options)
}
