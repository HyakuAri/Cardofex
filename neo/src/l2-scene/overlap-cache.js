/**
 * l2-scene · 跨层重叠区按需缓存（波次 2 · W2-4a）
 *
 * ── 为什么要单独做动态缓存（而非在 build.js 静态 import）─────────
 * `l1-derive/overlap.js` 静态依赖 `l0-geom/offset.js → clipper-lib`（~100 kB chunk）。
 * 如果 `build.js` 静态 import 它，clipper 会立刻被打进主包，并且单层地图与 E-5 合法编辑路径
 * 都会被迫加载 clipper（违反 D35 / PROGRESS「主包 0 clipper」）。
 *
 * 本模块：
 * 1. **同步快判**：检查可见道路（含 `spans` 段级 level）是否存在 ≥2 个不同 `level`；
 *    单层地图当场返回空结果，**绝不触发 `import()`、绝不加载 clipper**。
 * 2. **按需异步加载**：仅在出现跨层道路且 `(project, scaleBucket)` 未命中缓存时，
 *    通过 `await import('../l1-derive/overlap.js')` 动态载入并计算，算完回调 `onReady()` 触发重绘。
 * 3. **D5 段级 spans 支持**：把带多级 `spans` 的道路按段级 `level` 拆成切片再喂给 `collectOverlaps`，
 *    补上 PROGRESS 里记的「overlap 原来只按整条路 level」的缺口。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `stats()` 暴露 `{loaded, computing, multiLevel, regions, area, ms, hits, misses}`，
 * 供 `__neo.debug().overlaps` 与测试直接断言。
 *
 * ── 依赖方向 ──────────────────────────────────────────────────
 * l2-scene → l0-model（纯函数、零 DOM）；`l1-derive/overlap.js` 仅经动态 `import()`。
 */

import { nodeCount } from '../l0-model/nodes.js'

const STRIDE = 7

function now() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
}

/** 缩放分桶：每约 9% 缩放步进一档，平移不失效、连续缩放不每帧抖动 */
function scaleBucketOf(view) {
  const s = Number(view?.scale)
  if (!Number.isFinite(s) || !(s > 0)) return 0
  return Math.round(Math.log2(s) * 8)
}

function levelOfSegment(road, segIndex) {
  const base = Number.isFinite(road?.level) ? road.level : 0
  const spans = Array.isArray(road?.spans) ? road.spans : null
  if (!spans || !spans.length) return base
  for (const sp of spans) {
    if (!sp) continue
    const from = Number(sp.from)
    const to = Number(sp.to)
    if (segIndex >= from && segIndex <= to && Number.isFinite(sp.level)) return sp.level
  }
  return base
}

/**
 * 快速判定一组道路（含 `spans` 段级 level）是否出现 ≥2 个不同 `level`。
 * 单层地图 O(N) 扫完直接返回 false，绝不触发 clipper 加载。
 * @param {Array<object>} roads
 * @returns {boolean}
 */
export function hasMultiLevelRoads(roads) {
  if (!Array.isArray(roads) || roads.length < 2) return false
  let first = null
  for (const road of roads) {
    if (!road || road.visible === false || !Array.isArray(road.points)) continue
    const base = Number.isFinite(road.level) ? road.level : 0
    if (first === null) first = base
    else if (base !== first) return true
    if (Array.isArray(road.spans)) {
      for (const sp of road.spans) {
        if (sp && Number.isFinite(sp.level) && sp.level !== first) return true
      }
    }
  }
  return false
}

/** 按段区间 [fromSeg..toSeg] 切出 stride-7 连续点列 */
function slicePoints(points, fromSeg, toSeg, closed) {
  const n = nodeCount(points)
  if (n < 2) return []
  const out = []
  const pushNode = (idx) => {
    const b = (((idx % n) + n) % n) * STRIDE
    for (let k = 0; k < STRIDE; k++) out.push(points[b + k])
  }
  pushNode(fromSeg)
  for (let s = fromSeg; s <= toSeg; s++) {
    const next = s + 1
    if (next < n) pushNode(next)
    else if (closed) pushNode(0)
  }
  return out
}

/**
 * 将带多级 `spans` 的道路拆成同 level 的切片（供 `collectOverlaps` 精确按段级 level 求交）。
 * 无 `spans` 的道路原样透传（零拷贝）。
 * @param {Array<object>} roads
 * @returns {Array<object>}
 */
export function expandRoadsBySpanLevel(roads) {
  if (!Array.isArray(roads) || !roads.length) return []
  const out = []
  for (const road of roads) {
    if (!road || road.visible === false || !Array.isArray(road.points)) continue
    const spans = Array.isArray(road.spans) ? road.spans : null
    if (!spans || !spans.length) {
      out.push(road)
      continue
    }
    const n = nodeCount(road.points)
    const segCount = road.closed ? n : n - 1
    if (segCount <= 0) continue

    let runStart = 0
    let runLevel = levelOfSegment(road, 0)
    const runs = []
    for (let s = 1; s < segCount; s++) {
      const lv = levelOfSegment(road, s)
      if (lv !== runLevel) {
        runs.push({ from: runStart, to: s - 1, level: runLevel })
        runStart = s
        runLevel = lv
      }
    }
    runs.push({ from: runStart, to: segCount - 1, level: runLevel })

    if (runs.length === 1) {
      out.push(runLevel === (road.level ?? 0) ? road : { ...road, level: runLevel })
      continue
    }
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      const pts = slicePoints(road.points, r.from, r.to, !!road.closed)
      if (pts.length >= 2 * STRIDE) {
        out.push({
          ...road,
          id: `${road.id}#s${r.from}`,
          points: pts,
          closed: false,
          level: r.level,
          spans: [],
        })
      }
    }
  }
  return out
}

/**
 * 创建跨层重叠区动态缓存。
 *
 * @param {{
 *   loader?: () => Promise<{collectOverlaps: Function}>,
 *   onReady?: () => void,
 * }} [options]
 */
export function createOverlapCache(options = {}) {
  const loader =
    typeof options.loader === 'function'
      ? options.loader
      : () => import('../l1-derive/overlap.js')
  const onReady = typeof options.onReady === 'function' ? options.onReady : () => {}

  let modPromise = null
  let loaded = false
  let computing = false
  let generation = 0

  let cachedProject = null
  let cachedBucket = 0
  let cachedRegions = []
  let lastStats = {
    loaded: false,
    computing: false,
    multiLevel: false,
    regions: 0,
    area: 0,
    ms: 0,
    hits: 0,
    misses: 0,
  }

  function computeAsync(project, view, bucket, roads, gen) {
    computing = true
    lastStats = { ...lastStats, computing: true, multiLevel: true }
    if (!modPromise) {
      modPromise = Promise.resolve().then(() => loader())
    }
    return modPromise
      .then((mod) => {
        loaded = true
        if (gen !== generation) return null
        const t0 = now()
        const expanded = expandRoadsBySpanLevel(roads)
        const result = mod.collectOverlaps({ roads: expanded }, view)
        const ms = Math.round((now() - t0) * 100) / 100
        cachedProject = project
        cachedBucket = bucket
        cachedRegions = Array.isArray(result?.regions) ? result.regions : []
        computing = false
        lastStats = {
          ...lastStats,
          loaded: true,
          computing: false,
          multiLevel: true,
          regions: cachedRegions.length,
          area: result?.stats?.area ?? 0,
          ms,
        }
        onReady()
        return cachedRegions
      })
      .catch(() => {
        if (gen === generation) {
          computing = false
          lastStats = { ...lastStats, computing: false }
        }
        return null
      })
  }

  /**
   * 同步获取当前工程/视图的跨层重叠区；未命中时异步触发计算并在就绪后回调 `onReady`。
   * @param {object} project
   * @param {{scale:number}} view
   * @param {Array<object>} [roads] 缺省取 `project.roads`
   * @returns {{regions:Array<object>, ready:boolean, promise:Promise|null, stats:object}}
   */
  function get(project, view, roads) {
    const list = Array.isArray(roads) ? roads : Array.isArray(project?.roads) ? project.roads : []
    const bucket = scaleBucketOf(view)
    if (!project || !bucket || !hasMultiLevelRoads(list)) {
      lastStats = {
        ...lastStats,
        loaded,
        computing: false,
        multiLevel: false,
        regions: 0,
        area: 0,
      }
      return { regions: [], ready: true, promise: null, stats: { ...lastStats } }
    }

    if (cachedProject === project && cachedBucket === bucket) {
      lastStats = { ...lastStats, loaded, computing: false, multiLevel: true, hits: lastStats.hits + 1 }
      return { regions: cachedRegions, ready: true, promise: null, stats: { ...lastStats } }
    }

    // 未命中：记录旧结果避免画面闪烁，异步触发一次计算
    generation += 1
    const gen = generation
    lastStats = { ...lastStats, misses: lastStats.misses + 1 }
    const promise = computeAsync(project, view, bucket, list, gen)
    const fallback = cachedProject === project ? cachedRegions : []
    return { regions: fallback, ready: false, promise, stats: { ...lastStats } }
  }

  function clear() {
    generation += 1
    computing = false
    cachedProject = null
    cachedBucket = 0
    cachedRegions = []
    lastStats = { ...lastStats, computing: false, regions: 0, area: 0 }
  }

  return {
    get,
    clear,
    stats: () => ({ ...lastStats }),
  }
}
