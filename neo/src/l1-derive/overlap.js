/**
 * l1-derive · 跨层重叠区求交（C 线 · 坑 9）
 *
 * 问题：桥/隧道与地面路交叉时，**上层的 casing 比自己的路面宽**，会压到下层路面上，
 * 在交叉处留下一道"描边色"的边（坑 9「桥下露边」）。旧工程的做法是把高段端点向外延伸去盖住它 ——
 * 那是补偿式设计（坑 16）；正确做法是**求出重叠区，把它挖掉**。
 *
 * 本模块只算几何：对每一对 `level` 不同的路，
 * ```
 * 重叠区 = 上层路的 casing 带（路面 + 2×edge） ∩ 下层路的路面带
 * ```
 * 输出多边形（stride 7 环，可直接进 `Scene` / 做 `destination-out` 遮罩）。
 * 同层路口不在这里处理 —— 那是共享节点 + 端帽压制（`caps.js`）的活。
 *
 * ── 为什么用 clipper + polygon-clipping ─────────────────────
 * - 中心线 → 带面：`l0-geom/offset.strokePath`（clipper，miter/圆角都处理好了）；
 * - 带面求交：`l0-geom/polygon.intersection`（polygon-clipping，D9 的块/洞已就绪）。
 * 两者都是 A 线已有的件，本模块不重复实现几何。
 *
 * ── 体积 ─────────────────────────────────────────────────────
 * `offset.js` 带 clipper-lib（约 130 kB / gzip 36 kB）。波次 2 接线时按需 `import()`
 * （见 PROGRESS「已知缺口」）；本模块自身不 import 上层，只在被调用时付这份体积。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `stats`：`pairs`（粗筛后的对数）/ `levelPairs`（level 不同的对数）/
 * `regions`（求出的块数）/ `area`（总面积 km²）/ `skipped`（退化输入）。
 *
 * @see docs/决策记录.md · D12 · 12.3（两段独立道路，跨层不靠排序压盖）
 */

import { boundsOfPath } from '../l0-geom/bezier.js'
import { strokePath } from '../l0-geom/offset.js'
import { geometryArea, intersection, ringFromNodes, ringToNodes } from '../l0-geom/polygon.js'
import { sectionOf, shiftPath } from '../l1-profile/section.js'
import { edgeWidth, scaledSectionWidths } from '../l1-style/width.js'

/**
 * @typedef {Object} OverlapRegion
 * @property {string} upperId            上层道路 id
 * @property {string} lowerId            下层道路 id
 * @property {number} upperLevel
 * @property {number} lowerLevel
 * @property {number[][][]} geometry     MultiPolygon（与 l0-geom/polygon 一致）
 * @property {number[][]} rings          所有环（stride 7，含洞；evenodd 填充即可）
 * @property {number} area               km²
 */

/**
 * 粗筛余量：**必须按路自己的半宽算**，不能用固定值。
 * 反例（2026-12-02 复查发现）：5% 缩放（5 px/km）下一条 16 px 的快速路在世界里宽 0.5 km，
 * 两条平行路的带子已经叠上了，中心线包围盒却还差 0.3 km —— 固定 0.05 km 会漏判。
 * @param {object} road
 * @param {{scale:number}} view
 * @param {number} edgePx
 * @returns {number} casing 外沿到中线的最远距离（km）
 */
function maxHalfWorld(road, view, edgePx) {
  if (!road || !view || !(view.scale > 0)) return 0
  const { section } = sectionOf(road)
  const px = scaledSectionWidths(section, view)
  let max = 0
  for (const cw of px.carriageways) max = Math.max(max, (cw.width + 2 * edgePx) / 2 / view.scale)
  return max
}

function compareBounds(a, b, pad) {
  return !(a.maxX + pad < b.minX || a.minX - pad > b.maxX || a.maxY + pad < b.minY || a.minY - pad > b.maxY)
}

/** 闭合路补上首点，让 strokePath 能描出完整一圈 */
function closedPath(points, closed) {
  if (!closed || points.length < 2 * 7) return points
  const n = Math.floor(points.length / 7)
  const out = points.slice()
  out.push(points[0], points[1], points[2], points[0], points[1], points[0], points[1])
  void n
  return out
}

/** stride 7 环数组 → MultiPolygon（每个环当独立多边形；描边结果不带洞） */
function ringsToGeometry(rings) {
  const polygons = []
  for (const ring of rings) {
    const r = ringFromNodes(ring)
    if (r.length >= 4) polygons.push([r])
  }
  return polygons
}

/**
 * 一条路的每个车行道的两条带子（路面 / casing 外沿）。
 * 宽度全部按**当前 view** 折算成世界 km（屏幕 px / scale）。
 * @param {object} road
 * @param {{scale:number}} view
 * @param {number} edgePx
 * @returns {Array<{surface:number[][], casing:number[][]}>}
 */
export function roadBands(road, view, edgePx) {
  const scale = view && view.scale > 0 ? view.scale : 0
  if (!scale) return []
  const { section } = sectionOf(road)
  const px = scaledSectionWidths(section, view)
  const out = []
  for (const cw of px.carriageways) {
    const worldOffset = cw.offset / scale
    const points = worldOffset !== 0 ? shiftPath(road.points, worldOffset, { closed: road.closed }) : road.points
    const path = closedPath(points, road.closed)
    const surfaceHalf = cw.width / 2 / scale
    const casingHalf = (cw.width + 2 * edgePx) / 2 / scale
    const surface = strokePath(path, surfaceHalf)
    const casing = strokePath(path, casingHalf)
    if (surface.length && casing.length) out.push({ surface, casing })
  }
  return out
}

/**
 * 求全工程的跨层重叠区。
 *
 * @param {{roads:Array}} project
 * @param {{scale:number}} view
 * @param {{edgePx?:number}} [options] `edgePx` 缺省用 `l1-style/width.edgeWidth(view)`
 * @returns {{regions:OverlapRegion[], stats:object}}
 */
export function collectOverlaps(project, view, options = {}) {
  const stats = { pairs: 0, levelPairs: 0, regions: 0, area: 0, skipped: 0 }
  const roads = Array.isArray(project?.roads) ? project.roads : []
  if (!view || !(view.scale > 0) || roads.length < 2) return { regions: [], stats }

  const edgePx = Number.isFinite(options.edgePx) ? options.edgePx : edgeWidth(view)
  const bounds = new Map()
  const bands = new Map()
  const halves = new Map()

  const getBounds = (road) => {
    if (!bounds.has(road.id)) bounds.set(road.id, boundsOfPath(road.points, road.closed))
    return bounds.get(road.id)
  }
  const getHalf = (road) => {
    if (!halves.has(road.id)) halves.set(road.id, maxHalfWorld(road, view, edgePx))
    return halves.get(road.id)
  }
  const getBands = (road) => {
    if (!bands.has(road.id)) bands.set(road.id, roadBands(road, view, edgePx))
    return bands.get(road.id)
  }

  const regions = []
  for (let i = 0; i < roads.length; i++) {
    const a = roads[i]
    if (!a || a.visible === false || !Array.isArray(a.points)) continue
    const ba = getBounds(a)
    if (!ba) continue
    for (let j = i + 1; j < roads.length; j++) {
      const b = roads[j]
      if (!b || b.visible === false || !Array.isArray(b.points)) continue
      const la = a.level ?? 0
      const lb = b.level ?? 0
      const upper = la > lb ? a : b
      const lower = la > lb ? b : a
      const lu = upper.level ?? 0
      const ll = lower.level ?? 0
      if (lu === ll) continue
      stats.levelPairs += 1
      const bu = getBounds(upper)
      const bl = getBounds(lower)
      if (!bu || !bl || !compareBounds(bu, bl, getHalf(upper) + getHalf(lower))) continue
      stats.pairs += 1

      const upperBands = getBands(upper)
      const lowerBands = getBands(lower)
      if (!upperBands.length || !lowerBands.length) {
        stats.skipped += 1
        continue
      }
      for (const ub of upperBands) {
        const upperGeom = ringsToGeometry(ub.casing)
        if (!upperGeom.length) continue
        for (const lb of lowerBands) {
          const lowerGeom = ringsToGeometry(lb.surface)
          if (!lowerGeom.length) continue
          const geom = intersection(upperGeom, lowerGeom)
          if (!geom.length) continue
          const rings = []
          for (const polygon of geom) for (const ring of polygon) rings.push(ringToNodes(ring))
          const area = geometryArea(geom)
          if (!(area > 0)) continue
          regions.push({
            upperId: String(upper.id),
            lowerId: String(lower.id),
            upperLevel: lu,
            lowerLevel: ll,
            geometry: geom,
            rings,
            area,
          })
          stats.regions += 1
          stats.area += area
        }
      }
    }
  }
  return { regions, stats }
}
