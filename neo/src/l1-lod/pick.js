/**
 * l1-lod · 选级（C 线 · 带状态的 LOD）
 *
 * `levels.js` 是纯数学；本文件负责**跨帧保持**：
 * - 记住每条路上一次的级别 → 给 `levelFor()` 提供滞回所需的 `current`；
 * - 缓存每条路的"路长 / 节点数"（弧长积分不便宜，缩放变化时不必重算）；
 * - 一次算出整个场景的级（`Scene.lodLevel` 的取值 = 多数路的级别）。
 *
 * ── 为什么会话里要持有它 ─────────────────────────────────────
 * 滞回是"跨帧"的概念：每帧新建一个 picker 等于没有滞回。所以 picker 归 `l5-store`
 * 持有，`buildScene` 每次拿同一个实例；数据改动后调 `forget(id)` 清掉那一条。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `stats()`：`picks`（选了多少次）/ `changes`（级别真的变了多少次）/
 * `cached`（缓存了多少条路长）。changes / picks 就是"画面抖不抖"的量化指标。
 */

import { pointsLength } from '../l0-geom/bezier.js'
import { HYSTERESIS_RATIO, LEVEL_COUNT, levelFor } from './levels.js'

const LENGTH_TOLERANCE = 1e-3

/**
 * 创建选级器。
 * @param {{hysteresis?:number, tolerance?:number}} [options]
 * @returns {{
 *   pick:(road:object, view:{scale:number}) => number,
 *   pickAll:(roads:object[], view:{scale:number}) => {level:number, byRoad:Map<string,number>, stats:object},
 *   forget:(id:string) => void,
 *   clear:() => void,
 *   stats:() => object,
 * }}
 */
export function createLodPicker(options = {}) {
  const hysteresis = Number.isFinite(options.hysteresis) ? options.hysteresis : HYSTERESIS_RATIO
  const tolerance = options.tolerance > 0 ? options.tolerance : LENGTH_TOLERANCE

  /** id -> {km, n}（路长缓存；数据改动时 forget） */
  const meta = new Map()
  /** id -> 上一次级别（滞回状态） */
  const levels = new Map()
  let picks = 0
  let changes = 0

  function metaOf(road) {
    const id = String(road?.id ?? '')
    let m = meta.get(id)
    if (m) return m
    const points = road?.points
    const n = Array.isArray(points) ? Math.floor(points.length / 7) : 0
    const km = n >= 2 && Array.isArray(points) ? pointsLength(points, !!road.closed, tolerance) : 0
    m = { km, n }
    meta.set(id, m)
    return m
  }

  function densityOf(road, view) {
    const scale = view && view.scale
    if (!(scale > 0)) return 0
    const m = metaOf(road)
    if (m.n < 2 || !(m.km > 0)) return 0
    return (m.km / m.n) * scale
  }

  function pick(road, view) {
    if (!road || !road.id) return LEVEL_COUNT - 1
    const id = String(road.id)
    const density = densityOf(road, view)
    const current = levels.has(id) ? levels.get(id) : null
    const level = levelFor(density, current, hysteresis)
    picks += 1
    if (current !== level) changes += 1
    levels.set(id, level)
    return level
  }

  function pickAll(roads, view) {
    const byRoad = new Map()
    const counts = new Array(LEVEL_COUNT).fill(0)
    const list = Array.isArray(roads) ? roads : []
    for (const road of list) {
      if (!road || !road.id) continue
      const level = pick(road, view)
      byRoad.set(String(road.id), level)
      counts[level] += 1
    }
    // 场景级 = 多数路的级别；并列取更细的（画得更多，不会漏）
    let level = LEVEL_COUNT - 1
    let best = -1
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] > best) {
        best = counts[i]
        level = i
      }
    }
    return {
      level: byRoad.size ? level : 0,
      byRoad,
      stats: { roads: byRoad.size, counts, ...stats() },
    }
  }

  function forget(id) {
    meta.delete(String(id))
    levels.delete(String(id))
  }

  function clear() {
    meta.clear()
    levels.clear()
    picks = 0
    changes = 0
  }

  function stats() {
    return { picks, changes, cached: meta.size, tracked: levels.size }
  }

  return { pick, pickAll, forget, clear, stats }
}
