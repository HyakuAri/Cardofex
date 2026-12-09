/**
 * l3-backend · 总览位图金字塔管理器（波次 2 · W2-4b）
 *
 * 把 `l3-backend/bitmap.js` 接到实时渲染循环：
 * - **小图零开销**：道路数 < `minRoads`（默认 500）且总节点数 < `minNodes`（默认 10000）的工程
 *   不建金字塔，始终走实时矢量直绘；
 * - **大图防抖重建**：数据变更后防抖 `debounceMs`（默认 500 ms）再重建金字塔，避免拖动节点时每帧卡顿；
 * - **绝不放大发糊**：只有当 `view.scale × dpr ≤ finestLevel.scale × tolerance` 时才走金字塔贴图，
 *   放大进入编辑细节时自动回落到矢量直绘；
 * - **HiDPI 对齐**：自动按 `view.dpr` 折算设备像素矩阵，保证与 `canvas.js` 的 `applyWorldTransform` 逐像素重合。
 *
 * ── 依赖方向 ──────────────────────────────────────────────────
 * l3-backend → l0-geom / l0-model + 同层 `./bitmap.js`；
 * `buildScene` / `projectBounds` 由装配层（`main.js`）注入，绝不反向 import `l2-scene`。
 */

import { createView, focusBounds } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { DEFAULT_LEVEL_COUNT, DEFAULT_MAX_SIZE, createBitmapPyramid, drawPyramid } from './bitmap.js'

/** 数据变化后的重建防抖（ms） */
export const DEFAULT_DEBOUNCE_MS = 500
/** 启动总览金字塔的默认门槛 */
export const DEFAULT_MIN_ROADS = 500
export const DEFAULT_MIN_NODES = 10000
/** 同步全图金字塔的安全上限（超出则直接依赖视口空间索引裁剪，避免主线程卡死） */
export const DEFAULT_MAX_ROADS = 12000
export const DEFAULT_MAX_NODES = 250000

/**
 * 判断工程规模是否需要启用总览金字塔。
 * @param {object|null} project
 * @param {{minRoads?:number, minNodes?:number, maxRoads?:number, maxNodes?:number}} [options]
 * @returns {boolean}
 */
export function isLargeProject(project, options = {}) {
  if (!project || typeof project !== 'object') return false
  const minRoads = Number.isFinite(options.minRoads) ? options.minRoads : DEFAULT_MIN_ROADS
  const minNodes = Number.isFinite(options.minNodes) ? options.minNodes : DEFAULT_MIN_NODES
  const maxRoads = Number.isFinite(options.maxRoads) ? options.maxRoads : DEFAULT_MAX_ROADS
  const maxNodes = Number.isFinite(options.maxNodes) ? options.maxNodes : DEFAULT_MAX_NODES
  const roads = Array.isArray(project.roads) ? project.roads : []
  if (roads.length > maxRoads) return false
  let nodes = 0
  for (const r of roads) {
    nodes += nodeCount(r?.points)
    if (nodes > maxNodes) return false
  }
  for (const reg of Array.isArray(project.regions) ? project.regions : []) {
    nodes += nodeCount(reg?.points)
    if (nodes > maxNodes) return false
  }
  return roads.length >= minRoads || nodes >= minNodes
}

/**
 * 创建总览位图金字塔管理器。
 *
 * @param {{
 *   buildScene: (project:object, view:object) => object,
 *   projectBounds: (project:object) => {minX:number,minY:number,maxX:number,maxY:number}|null,
 *   background?: string|null,
 *   maxSize?: number,
 *   levelCount?: number,
 *   debounceMs?: number,
 *   minRoads?: number,
 *   minNodes?: number,
 *   tolerance?: number,
 *   createCanvas?: (w:number, h:number) => object,
 *   renderScene?: (canvas:object, scene:object, background:string|null) => object,
 *   onReady?: () => void,
 * }} options
 */
export function createOverviewManager(options = {}) {
  const { buildScene, projectBounds } = options
  if (typeof buildScene !== 'function') throw new Error('[overview] 需要 buildScene(project, view)')
  if (typeof projectBounds !== 'function') throw new Error('[overview] 需要 projectBounds(project)')

  let background = options.background ?? null
  const maxSize = options.maxSize > 0 ? options.maxSize : DEFAULT_MAX_SIZE
  const levelCount = options.levelCount > 0 ? options.levelCount : DEFAULT_LEVEL_COUNT
  const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs >= 0 ? options.debounceMs : DEFAULT_DEBOUNCE_MS
  const minRoads = Number.isFinite(options.minRoads) ? options.minRoads : DEFAULT_MIN_ROADS
  const minNodes = Number.isFinite(options.minNodes) ? options.minNodes : DEFAULT_MIN_NODES
  const tolerance = Number.isFinite(options.tolerance) && options.tolerance >= 1 ? options.tolerance : 1.05
  const onReady = typeof options.onReady === 'function' ? options.onReady : () => {}

  let timer = null
  let pendingProject = null
  let builtProject = null
  let pyramid = null
  let blits = 0
  let rebuilds = 0
  let lastLevel = -1
  let lastRatio = 0
  let lastLarge = false

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingProject = null
  }

  function destroyPyramid() {
    if (pyramid) {
      pyramid.destroy()
      pyramid = null
    }
    builtProject = null
  }

  function buildNow(project) {
    const bounds = projectBounds(project)
    if (!bounds) {
      destroyPyramid()
      return false
    }
    const baseView = focusBounds(createView({ width: maxSize, height: maxSize, dpr: 1 }), bounds, 0.05)
    const next = createBitmapPyramid({
      view: baseView,
      buildScene: (v) => buildScene(project, v),
      createCanvas: options.createCanvas,
      renderScene: options.renderScene,
      maxSize,
      levelCount,
      background,
      name: 'overview',
    })
    destroyPyramid()
    pyramid = next
    builtProject = project
    rebuilds += 1
    onReady()
    return true
  }

  /**
   * 工程变更或首次加载时调用：低于规模门槛直接跳过；达标则防抖重建。
   * @param {object} project
   * @returns {{scheduled:boolean, reason:string}}
   */
  function schedule(project) {
    lastLarge = isLargeProject(project, { minRoads, minNodes })
    if (!lastLarge) {
      clearTimer()
      destroyPyramid()
      return { scheduled: false, reason: 'below-threshold' }
    }
    if (builtProject === project && pyramid) {
      clearTimer()
      return { scheduled: false, reason: 'up-to-date' }
    }
    if (pendingProject === project && timer !== null) {
      return { scheduled: true, reason: 'pending' }
    }
    clearTimer()
    pendingProject = project
    if (debounceMs === 0) {
      pendingProject = null
      buildNow(project)
      return { scheduled: true, reason: 'immediate' }
    }
    timer = setTimeout(() => {
      const target = pendingProject
      timer = null
      pendingProject = null
      if (target) buildNow(target)
    }, debounceMs)
    return { scheduled: true, reason: 'debounced' }
  }

  /**
   * 当前视角是否满足「金字塔已就绪且无需放大」条件。
   * @param {object} project
   * @param {{scale:number, dpr?:number}} view
   * @returns {boolean}
   */
  function canUse(project, view) {
    if (!pyramid || builtProject !== project || !pyramid.levels.length) return false
    if (!view || !(view.scale > 0)) return false
    const dpr = view.dpr > 0 ? view.dpr : 1
    const needScale = view.scale * dpr
    const finest = pyramid.levels[0].scale
    return needScale <= finest * tolerance
  }

  /**
   * 将合适档位贴到目标 2D ctx；不满足条件返回 null（由调用方回落矢量直绘）。
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} project
   * @param {object} view
   * @param {{width?:number, height?:number}} [drawOptions]
   */
  function draw(ctx, project, view, drawOptions = {}) {
    if (!canUse(project, view)) return null
    const dpr = view.dpr > 0 ? view.dpr : 1
    const dprView =
      dpr === 1
        ? view
        : {
            ...view,
            scale: view.scale * dpr,
            offsetX: view.offsetX * dpr,
            offsetY: view.offsetY * dpr,
            width: view.width * dpr,
            height: view.height * dpr,
            dpr: 1,
          }
    const res = drawPyramid(ctx, pyramid, dprView, {
      clear: drawOptions.clear !== false,
      width: drawOptions.width ?? Math.round(view.width * dpr),
      height: drawOptions.height ?? Math.round(view.height * dpr),
      background: drawOptions.clear === false ? null : background,
      tolerance,
    })
    if (res) {
      blits += 1
      lastLevel = res.level
      lastRatio = Math.round(res.ratio * 1000) / 1000
    }
    return res
  }

  function invalidate() {
    clearTimer()
    destroyPyramid()
  }

  function stats() {
    return {
      ready: !!pyramid,
      pending: timer !== null,
      large: lastLarge,
      blits,
      rebuilds,
      lastLevel,
      lastRatio,
      pyramid: pyramid ? pyramid.stats : null,
    }
  }

  function setBackground(next) {
    const val = next ?? null
    if (val === background) return
    background = val
    invalidate()
  }

  return {
    schedule,
    canUse,
    draw,
    setBackground,
    invalidate,
    stats,
    destroy: invalidate,
  }
}
