/**
 * l2-scene · 正式 Scene 构建器（纯函数、零 DOM，遵守六层 DAG）
 *
 * 管线：cullProject (1.7× 视口裁剪) → createLodPicker (LOD+滞回)
 * → 派生发射 (basemaps / regions / roads / rails / stations / texts / pois / road-labels)
 * → sortItems (物理层 > 阶段 > 段级 Z > 道路等级 > 序号)。
 * 不静态引入 clipper-lib，守住主包 0 clipper 铁律。
 */

import { flatten, pointAt, segmentAt, splitAt } from '../l0-geom/bezier.js'
import { MAX_CHUNK_POINTS, simplifyPolyline } from '../l0-geom/simplify.js'
import { BASE_SCALE, zoomOf } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { createLodPicker } from '../l1-lod/pick.js'
import { expandSection, shiftPath } from '../l1-profile/section.js'
import { buildRoadTapers } from '../l1-profile/taper.js'
import { CAP_BUTT, CAP_NONE, CAP_ROUND, collectCaps } from '../l1-derive/caps.js'
import { collectJunctionFills } from '../l1-derive/junction-fill.js'
import { buildRailPrimitives, buildRailSharedEndpoints, isRailMicro } from '../l1-derive/rail.js'
import { buildPoiPrimitives } from '../l1-derive/poi.js'
import { computeUnitPorts } from '../l1-derive/station-unit.js'
import { STATION_LABEL_MIN_ZOOM, buildStationPrimitives } from '../l1-derive/station.js'
import { ARROW_MIN_SCALE, arrowTracksForCarriageway, collectCarriagewayArrows, createArrowBudget } from '../l1-derive/road-arrows.js'
import { resolveSegments } from '../l1-style/resolve.js'
import { edgeWidth, scaledSectionWidths, scaledWidth } from '../l1-style/width.js'
import { collectRoadLabels } from '../l1-layout/road-label.js'
import { now } from '../debug.js'
import { cullProject } from './cull.js'
import { GROUP, LAYER, gradeOfCategory, groupNameOf, normalizeLayer, sortItems, transitLayer, zKey } from './sort.js'

const STRIDE = 7

/** LOD 级别 → DP 简化屏幕容差（CSS px；L0 不简化） */
const LOD_TOLERANCE_PX = Object.freeze([0, 0.5, 2, 8, 8])

function baseStyle(over) {
  return {
    fill: 'none',
    stroke: 'none',
    width: 0,
    dash: null,
    opacity: 1,
    lineCap: 'round',
    lineJoin: 'round',
    fontSize: 17,
    fontFamily: 'system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif',
    ...over,
  }
}

function averageZ(points) {
  let sum = 0
  let count = 0
  for (let k = 2; k < points.length; k += STRIDE) {
    if (Number.isFinite(points[k])) {
      sum += points[k]
      count += 1
    }
  }
  return count ? sum / count : 0
}

/** 构造一条道路的段级 (level, style) 连续区间（合并 spans × styleRanges） */
function roadRuns(road) {
  const n = nodeCount(road?.points)
  if (n < 2) return []
  const segCount = road.closed ? n : n - 1
  const styleRuns = resolveSegments(road)
  if (!styleRuns.length) return []

  const spans = Array.isArray(road.spans) ? road.spans : []
  const defaultLevel = normalizeLayer(road.level)
  if (!spans.length && styleRuns.length === 1) {
    return [{ from: 0, to: segCount - 1, level: defaultLevel, style: styleRuns[0].style, full: true }]
  }

  // 每段确定自己的 level（后者优先，口径与 l5-commands/ranges.rangesPerSegment 一致）
  const segLevels = new Array(segCount).fill(defaultLevel)
  for (const span of spans) {
    if (!span || !Number.isFinite(span.from) || !Number.isFinite(span.to)) continue
    const from = Math.max(0, Math.trunc(span.from))
    const to = Math.min(segCount - 1, Math.trunc(span.to))
    const lv = normalizeLayer(span.level ?? defaultLevel)
    for (let s = from; s <= to; s++) segLevels[s] = lv
  }

  const out = []
  for (const sr of styleRuns) {
    let runStart = sr.from
    let runLevel = segLevels[sr.from]
    for (let s = sr.from + 1; s <= sr.to; s++) {
      if (segLevels[s] !== runLevel) {
        out.push({ from: runStart, to: s - 1, level: runLevel, style: sr.style, full: false })
        runStart = s
        runLevel = segLevels[s]
      }
    }
    out.push({ from: runStart, to: sr.to, level: runLevel, style: sr.style, full: false })
  }
  if (out.length === 1 && out[0].from === 0 && out[0].to === segCount - 1) out[0].full = true
  return out
}

/** 从道路节点数组中切出连续段 `[from, to]` 成开放路径（首尾不用的那侧手柄归零） */
function sliceSubPath(points, closed, from, to) {
  const n = nodeCount(points)
  const segCount = closed ? n : n - 1
  if (from === 0 && to === segCount - 1) return { points, closed: !!closed }
  const count = to - from + 2
  const out = new Array(count * STRIDE)
  for (let i = 0; i < count; i++) {
    const src = ((from + i) % n) * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = points[src + s]
  }
  // 开放段起点 in 与终点 out 归零
  out[3] = out[0]
  out[4] = out[1]
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]
  return { points: out, closed: false }
}

// 手柄到所属节点不超过半个容差时，flatten 不会细分任何段。
// 如果所有节点又都在首点的容差圆内，径向简化只会保留首尾。
// 超长路径必须保留 simplifyPolyline 的分块边界。
function collapsesToEndpoints(points, tolerance) {
  if (points.length > MAX_CHUNK_POINTS * STRIDE) return false
  const limit = tolerance * tolerance
  for (let i = 0; i < points.length; i += STRIDE) {
    const x = points[i], y = points[i + 1]
    const dx = x - points[0], dy = y - points[1]
    if (!(dx * dx + dy * dy <= limit)) return false
    for (let j = i + 3; j <= i + 5; j += 2) {
      const hx = points[j] - x, hy = points[j + 1] - y
      if (!(hx * hx + hy * hy <= limit / 4)) return false
    }
  }
  return true
}

/** LOD 简化：L0 保留原 bezier；L1–L4 对 >4 节点的路径按屏幕容差展平 + DP 成 polyline */
function applyLodGeometry(points, closed, lod, view) {
  const tolPx = LOD_TOLERANCE_PX[lod] ?? 0
  if (!(tolPx > 0) || !(view.scale > 0) || nodeCount(points) <= 4) {
    return { type: 'bezier', points, closed }
  }
  const tolWorld = tolPx / view.scale
  if (!closed && collapsesToEndpoints(points, tolWorld)) {
    const x = points[0], y = points[1]
    const end = points.length - STRIDE
    const u = points[end], v = points[end + 1]
    return { type: 'polyline', points: [x, y, 0, x, y, x, y, u, v, 0, u, v, u, v], closed }
  }
  const flat = flatten(points, { closed, tolerance: Math.max(tolWorld * 0.5, 1e-6) })
  if (flat.length < 2) return { type: 'bezier', points, closed }
  const simplified = simplifyPolyline(closed ? [...flat, flat[0]] : flat, tolWorld)
  if (closed && simplified.length > 3) simplified.pop()
  if (simplified.length < 2) return { type: 'bezier', points, closed }
  const stride7 = new Array(simplified.length * STRIDE)
  for (let i = 0; i < simplified.length; i++) {
    const b = i * STRIDE
    const p = simplified[i]
    stride7[b] = p.x
    stride7[b + 1] = p.y
    stride7[b + 2] = 0
    stride7[b + 3] = p.x
    stride7[b + 4] = p.y
    stride7[b + 5] = p.x
    stride7[b + 6] = p.y
  }
  return { type: 'polyline', points: stride7, closed }
}

/**
 * 端帽不同（一端 `butt`、一端 `round`）时把路径按端拆成两段（D15 / 坑 7）：
 * - 节点数 ≥ 3：在中间节点处切开，内接点用 round 覆盖（与 lineJoin:round 视觉无缝）；
 * - 节点数 = 2（单段）：用 de Casteljau 在 t=0.5 劈成两半，同样无缝。
 * 返回 1 或 2 条 `{points, closed, lineCap, suffix}`。
 */
function splitForCaps(geometry, startCap, endCap) {
  if (geometry.closed || startCap === endCap) {
    const cap = startCap === CAP_NONE ? CAP_ROUND : startCap
    return [{ geometry, lineCap: cap, suffix: '' }]
  }
  const pts = geometry.points
  const n = nodeCount(pts)
  if (n < 2) return [{ geometry, lineCap: CAP_BUTT, suffix: '' }]

  if (n === 2) {
    const seg = segmentAt(pts, 0, false)
    if (!seg) return [{ geometry, lineCap: startCap, suffix: '' }]
    const { left, right } = splitAt(seg, 0.5)
    const z0 = pts[2]
    const z1 = pts[STRIDE + 2]
    const zm = (z0 + z1) / 2
    const pA = [
      left.p0.x, left.p0.y, z0, left.p0.x, left.p0.y, left.p1.x, left.p1.y,
      left.p3.x, left.p3.y, zm, left.p2.x, left.p2.y, left.p3.x, left.p3.y,
    ]
    const pB = [
      right.p0.x, right.p0.y, zm, right.p0.x, right.p0.y, right.p1.x, right.p1.y,
      right.p3.x, right.p3.y, z1, right.p2.x, right.p2.y, right.p3.x, right.p3.y,
    ]
    return [
      { geometry: { type: geometry.type, points: pA, closed: false }, lineCap: startCap, suffix: ':a' },
      { geometry: { type: geometry.type, points: pB, closed: false }, lineCap: endCap, suffix: ':b' },
    ]
  }

  // ≥3 节点：把含 round 的那一段拆出来单独画，其余段用 butt（避免中间多切）
  const cut = startCap === CAP_ROUND ? 1 : n - 2
  const first = sliceSubPath(pts, false, 0, cut - 1)
  const second = sliceSubPath(pts, false, cut, n - 2)
  return [
    { geometry: { type: geometry.type, points: first.points, closed: false }, lineCap: startCap, suffix: ':a' },
    { geometry: { type: geometry.type, points: second.points, closed: false }, lineCap: endCap, suffix: ':b' },
  ]
}

/** 简单快速的内容哈希（确定性缓存键） */
function makeSceneKey(project, view, lodLevel, itemCount) {
  const s = Math.round(view.scale * 100)
  const bx = Math.round(view.baseX * 1e4)
  const by = Math.round(view.baseY * 1e4)
  const ox = Math.round(view.offsetX)
  const oy = Math.round(view.offsetY)
  const w = Math.round(view.width)
  const h = Math.round(view.height)
  const name = project?.meta?.name ?? ''
  return `s:${name}:${w}x${h}:${s}:${bx},${by}:${ox},${oy}:L${lodLevel}:${itemCount}`
}

/**
 * 正式建场景（含阶段耗时与计数统计，规则 4）。
 *
 * @param {import('./types.js').Project} project
 * @param {import('./types.js').View} view
 * @param {{
 *   spatialCache?: object,
 *   index?: object,
 *   lodPicker?: ReturnType<typeof createLodPicker>,
 *   lod?: boolean,
 *   labels?: boolean,
 *   selectedIds?: Set<string>|string[],
 *   measureText?: Function,
 *   cullExpand?: number,
 *   cullPadPx?: number,
 * }} [options]
 * @returns {{scene: import('./types.js').Scene, stats: object}}
 */
export function buildSceneWithStats(project, view, options = {}) {
  const tStart = now()
  const items = []
  const images = []
  let seq = 0

  // ① 先裁后建（1.7× 视口 + rbush 空间索引）
  const culled = cullProject(project, view, {
    expand: options.cullExpand,
    padPx: options.cullPadPx,
    cache: options.spatialCache,
    index: options.index,
  })
  const cullMs = culled.stats.ms

  // ② LOD 选级（仅针对可见道路；会话级 picker 保持 ±20% 滞回）
  const tLod = now()
  const useLod = options.lod !== false
  const picker = options.lodPicker ?? createLodPicker()
  const lodResult = useLod && culled.roads.length ? picker.pickAll(culled.roads, view) : { level: 0, byRoad: new Map(), stats: { picks: 0, changes: 0, cached: 0 } }
  const lodMs = now() - tLod

  // ③ 派生与发射（只触碰裁剪后的可见要素）
  const tEmit = now()

  // 3.1 底图（支持置底 -200000 / 置顶参考 150000；精确传递 worldWidth / worldHeight）
  for (const bm of culled.basemaps) {
    const w = Number(bm.worldWidth) || 0
    const h = Number(bm.worldHeight) || 0
    if (!(w > 0) || !(h > 0) || !bm.src) continue
    const rad = ((Number(bm.rotation) || 0) * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const cx = (Number(bm.x) || 0) + w / 2
    const cy = (Number(bm.y) || 0) + h / 2
    const transform = [cos, sin, -sin, cos, cx, cy]
    images.push({ id: bm.id, src: bm.src, transform })
    items.push({
      key: `image:${bm.id}`,
      kind: 'image',
      group: groupNameOf('basemap'),
      z: zKey(bm.placement === 'top' ? LAYER.basemapTop : LAYER.basemap, GROUP.basemap, 0, 0, seq++),
      geometry: { type: 'point', points: [bm.x, bm.y], closed: false },
      style: baseStyle({ opacity: bm.opacity ?? 1 }),
      imageId: bm.id,
      transform,
      worldWidth: w,
      worldHeight: h,
    })
  }

  // 3.2 地块（区域；v8 custom 区划在 z=-0.5 支持描边 / 虚线 / 填充透明度）
  for (const region of culled.regions) {
    const subpaths = []
    for (const piece of region.pieces ?? []) subpaths.push(piece)
    for (const list of region.holes ?? []) for (const hole of list ?? []) subpaths.push(hole)
    const isCustom = region.type === 'custom'
    items.push({
      key: `area:${region.id}:0`,
      kind: 'area',
      group: groupNameOf('area', { regionType: region.type }),
      z: zKey(LAYER.area, GROUP.area, region.z ?? -3, 0, seq++),
      geometry: { type: 'bezier', points: region.points, closed: true, subpaths },
      style: baseStyle({
        fill: region.fill,
        opacity: region.opacity ?? 1,
        ...(isCustom
          ? {
              fillOpacity: region.fillOpacity ?? 0.22,
              stroke: region.stroke ?? 'none',
              width: region.strokeWidth ?? 0,
              dash: region.dash ?? null,
            }
          : {}),
      }),
    })
  }

  // 3.3 道路（端帽压制 + D12.6 侧边接头偏移 + spans × styleRanges 切段 + 车道展开 + LOD）
  const capsResult = culled.roads.length
    ? collectCaps({ roads: culled.roads, junctions: project?.junctions })
    : { byRoad: new Map(), stats: { roads: 0, butt: 0, round: 0, none: 0, sharedNodes: 0 } }
  const edgePx = edgeWidth(view)
  const roadById = new Map((project?.roads ?? []).map((r) => [r?.id, r]))
  const showArrows = options.arrows !== false && view.scale >= ARROW_MIN_SCALE && lodResult.level === 0
  const arrowBudget = showArrows ? createArrowBudget() : null

  for (const road of culled.roads) {
    const runs = roadRuns(road)
    if (!runs.length) continue
    const roadCaps = capsResult.byRoad.get(String(road.id)) ?? { start: CAP_ROUND, end: CAP_ROUND }
    const roadLod = useLod ? (lodResult.byRoad.get(String(road.id)) ?? 0) : 0
    const grade = gradeOfCategory(road.category)
    const n = nodeCount(road.points)
    const segCount = road.closed ? n : n - 1
    // 侧边车行道偏移已直接存于 road.points，渲染/选区/命中/插点 100% 共享同一套坐标
    const renderPoints = road.points

    // 先汇总本路所有分段，再在同层变宽/分幅交界处生成贝塞尔平滑缓冲带（Taper）
    const preparedRuns = runs.map((run) => {
      const sub = sliceSubPath(renderPoints, road.closed, run.from, run.to)
      const z = averageZ(sub.points)
      const section = expandSection({
        width: run.style.width,
        step: run.style.step,
        count: run.style.lanes.count,
        divided: run.style.lanes.divided,
        separator: run.style.lanes.separator,
        left: run.style.lanes.left,
        right: run.style.lanes.right,
      })
      const px = { ...scaledSectionWidths(section, view), divided: section.divided }
      return {
        run,
        sub,
        z,
        px,
        level: run.level,
        style: run.style,
        grade: gradeOfCategory(run.style.category ?? road.category),
        taperStart: false,
        taperEnd: false,
      }
    })
    const { tapers } = preparedRuns.length >= 2 && roadLod < 2 ? buildRoadTapers(preparedRuns, view, edgePx) : { tapers: [] }

    for (let rIdx = 0; rIdx < preparedRuns.length; rIdx++) {
      const entry = preparedRuns[rIdx]
      const { run, sub, z, px, grade: runGrade } = entry

      // 本段的端帽：首尾真实端点走 caps.js 判定；接过渡带/跨层切点用 butt、同层普通切点用 round
      const atStart = !road.closed && run.from === 0
      const atEnd = !road.closed && run.to === segCount - 1
      const prevRun = rIdx > 0 ? runs[rIdx - 1] : null
      const nextRun = rIdx < runs.length - 1 ? runs[rIdx + 1] : null
      const startCap = sub.closed
        ? CAP_NONE
        : entry.taperStart
          ? CAP_BUTT
          : atStart
            ? roadCaps.start
            : prevRun && prevRun.level === run.level
              ? CAP_ROUND
              : CAP_BUTT
      const endCap = sub.closed
        ? CAP_NONE
        : entry.taperEnd
          ? CAP_BUTT
          : atEnd
            ? roadCaps.end
            : nextRun && nextRun.level === run.level
              ? CAP_ROUND
              : CAP_BUTT

      const runTag = runs.length > 1 ? `:r${rIdx}` : ''
      const casingGroup = groupNameOf('casing', { layer: run.level })
      const surfaceGroup = groupNameOf('surface', { layer: run.level })
      for (const cw of px.carriageways) {
        const part = px.carriageways.length === 1 ? '0' : cw.side
        const worldOffset = view.scale > 0 ? cw.offset / view.scale : 0
        const shiftTol = view.scale > 0 ? Math.max(1e-5, 0.5 / view.scale) : 1e-4
        const shifted =
          worldOffset !== 0 ? shiftPath(sub.points, worldOffset, { closed: sub.closed, tolerance: shiftTol }) : sub.points
        const geom = applyLodGeometry(shifted, sub.closed, roadLod, view)
        const pieces = splitForCaps(geom, startCap, endCap)

        for (const piece of pieces) {
          const suffix = `${part}${runTag}${piece.suffix}`
          items.push({
            key: `casing:${road.id}:${suffix}`,
            kind: 'casing',
            group: casingGroup,
            z: zKey(run.level, GROUP.casing, z, runGrade, seq++),
            geometry: piece.geometry,
            style: baseStyle({ stroke: run.style.stroke, width: cw.width + 2 * edgePx, lineCap: piece.lineCap }),
          })
          items.push({
            key: `surface:${road.id}:${suffix}`,
            kind: 'surface',
            group: surfaceGroup,
            z: zKey(run.level, GROUP.surface, z, runGrade, seq++),
            geometry: piece.geometry,
            style: baseStyle({ fill: run.style.fill, width: cw.width, lineCap: piece.lineCap }),
          })
        }

        // ≥75% 缩放且开启方向箭头时，为所有道路（单行 / 分离双向 / 未分离双向）绘制带把小 V 方向箭头
        if (showArrows && arrowBudget.remaining > 0) {
          const tracks = arrowTracksForCarriageway(px.divided, cw.side, run.style.oneway, road.drivingSide)
          for (const tr of tracks) {
            if (arrowBudget.remaining <= 0) break
            const arrows = collectCarriagewayArrows(
              {
                roadId: road.id,
                keyPrefix: `arrow:${road.id}:${part}${runTag}${tr.tag}`,
                points: shifted,
                closed: sub.closed,
                cwWidthPx: cw.width,
                fill: run.style.fill,
                dir: tr.dir,
                offsetFrac: tr.offsetFrac,
                phase: tr.phase,
                level: run.level,
                z,
                grade: runGrade,
              },
              view,
              arrowBudget,
            )
            for (const arr of arrows) {
              items.push(
                {
                  key: `${arr.key}:s`,
                  kind: 'casing',
                  group: surfaceGroup,
                  z: zKey(arr.level, GROUP.arrow, arr.z, arr.grade, seq++),
                  geometry: { type: 'bezier', points: arr.shaft, closed: false },
                  style: baseStyle({ stroke: arr.color, width: arr.strokeWidth, lineCap: 'round', lineJoin: 'round' }),
                },
                {
                  key: `${arr.key}:h`,
                  kind: 'casing',
                  group: surfaceGroup,
                  z: zKey(arr.level, GROUP.arrow, arr.z, arr.grade, seq++),
                  geometry: { type: 'bezier', points: arr.head, closed: false },
                  style: baseStyle({ stroke: arr.color, width: arr.strokeWidth, lineCap: 'round', lineJoin: 'round' }),
                },
              )
            }
          }
        }
      }
    }

    for (const taper of tapers) {
      items.push({
        key: `taper-casing:${road.id}:${taper.key}`,
        kind: 'area',
        group: groupNameOf('casing', { layer: taper.level }),
        z: zKey(taper.level, GROUP.casing, taper.z, taper.grade, seq++),
        geometry: { type: 'polygon', points: taper.casingRing, closed: true },
        style: baseStyle({ fill: taper.stroke, stroke: 'none' }),
      })
      items.push({
        key: `taper-surface:${road.id}:${taper.key}`,
        kind: 'area',
        group: groupNameOf('surface', { layer: taper.level }),
        z: zKey(taper.level, GROUP.surface, taper.z, taper.grade, seq++),
        geometry: { type: 'polygon', points: taper.surfaceRing, closed: true },
        style: baseStyle({ fill: taper.fill, stroke: 'none' }),
      })
    }
  }

  // 3.3b 同层路口面填充（共享节点 + 侧边车行道接头 + 同层虚拟交叉 + 单路自交；D52：junctionCasing < casing < surface < junctionSurface；L2+ 或超高密总览跳过以守 60fps）
  const junctionResult =
    options.junctions !== false && culled.roads.length >= 1 && culled.roads.length <= 600 && lodResult.level < 2
      ? collectJunctionFills(culled.roads, view, { edgePx, roadById })
      : { junctions: [], stats: { nodes: 0, virtuals: 0, emitted: 0, arms: 0 } }
  for (const junc of junctionResult.junctions) {
    items.push({
      key: `junc-casing:${junc.key}`,
      kind: 'area',
      group: groupNameOf('junction-casing', { layer: junc.level }),
      z: zKey(junc.level, GROUP.junctionCasing, junc.z, junc.tier, seq++),
      geometry: { type: 'polygon', points: junc.casingRing, closed: true },
      style: baseStyle({ fill: junc.stroke, stroke: 'none' }),
    })
    items.push({
      key: `junc-surface:${junc.key}`,
      kind: 'area',
      group: groupNameOf('junction-surface', { layer: junc.level }),
      z: zKey(junc.level, GROUP.junctionSurface, junc.z, junc.tier, seq++),
      geometry: { type: 'polygon', points: junc.surfaceRing, closed: true },
      style: baseStyle({ fill: junc.fill, stroke: 'none' }),
    })
  }

  // 3.4 铁路 / 地铁 / 航线（D53–D55：大层序 air > rail > metro > 道路；逻辑线路表 + 站端平滑展宽 + 道岔双态规则）
  const railMicro = options.railModePicker
    ? options.railModePicker.pick(view, options.railMode ?? 'auto')
    : isRailMicro(view, { railMode: options.railMode ?? 'auto' })
  const lineById = new Map((project?.transitLines ?? []).map((l) => [l?.id, l]))
  const lineOrderById = new Map((project?.transitLines ?? []).map((l, idx) => [l?.id, idx]))
  const stations = Array.isArray(project?.stations) ? project.stations : []
  const portIndex = new Map()
  if (stations.length) {
    for (const st of stations) {
      if (!st || st.visible === false) continue
      for (const u of st.units ?? []) {
        const { linePorts, slotPorts } = computeUnitPorts(u, lineById, st.id)
        for (const p of linePorts) portIndex.set(`${u.id}:${p.lineId}:${p.end}`, p)
        for (const sp of slotPorts) portIndex.set(`${u.id}:slot:${sp.slotIndex}:${sp.end}`, sp)
      }
    }
  }
  const portLookup = (ref) => {
    if (!ref?.unitId) return null
    if (Number.isInteger(ref.slotIndex)) return portIndex.get(`${ref.unitId}:slot:${ref.slotIndex}:${ref.end}`) ?? null
    return portIndex.get(`${ref.unitId}:${ref.lineId}:${ref.end}`) ?? null
  }
  const allRailsById = new Map((project?.rails ?? []).map((r) => [r?.id, r]))
  const railShared = culled.rails.length > 1 ? buildRailSharedEndpoints(culled.rails) : null
  for (const rail of culled.rails) {
    const prims = buildRailPrimitives(rail, view, { micro: railMicro, shared: railShared, lineById, portLookup, railById: allRailsById })
    const rGroup = groupNameOf('rail', { preset: rail.preset })
    const lineSub = rail.lineId && lineOrderById.has(rail.lineId) ? lineOrderById.get(rail.lineId) : 0
    for (const p of prims) {
      items.push({
        key: `${p.kind}:${rail.id}:${p.suffix}`,
        kind: p.kind,
        group: rGroup,
        z: zKey(transitLayer(p.preset, p.level), GROUP[p.groupRole] ?? GROUP.surface, lineSub + p.z, 0, seq++),
        geometry: p.geometry,
        style: baseStyle(p.style),
      })
    }
    const airName = rail.name || (rail.lineId ? lineById.get(rail.lineId)?.name : '')
    const airColor = (rail.lineId ? lineById.get(rail.lineId)?.color : null) ?? rail.style?.fill ?? '#5B8DEF'
    const airPreset = (rail.lineId ? lineById.get(rail.lineId)?.preset : null) ?? rail.preset
    if (options.labels !== false && airPreset === 'air' && airName && nodeCount(rail.points) >= 2 && view.scale / BASE_SCALE >= STATION_LABEL_MIN_ZOOM) {
      const segIdx = Math.max(0, Math.floor((nodeCount(rail.points) - 1) / 2))
      const seg = segmentAt(rail.points, segIdx, !!rail.closed)
      const midPt = seg ? pointAt(seg, 0.5) : { x: rail.points[0], y: rail.points[1] }
      items.push({
        key: `label:${rail.id}:air`,
        kind: 'text',
        group: groupNameOf('station-label'),
        z: zKey(LAYER.top, GROUP.label, 0, 0, seq++),
        geometry: { type: 'point', points: [midPt.x, midPt.y - 10 / view.scale], closed: false },
        style: baseStyle({ fill: airColor, stroke: '#FFFFFF', width: 3, fontSize: 12, textAlign: 'center' }),
        text: airName,
      })
    }
  }

  // 3.4b 轨交车站（D55：积木站体 units + 硬切伪道路通道 passages + 宏观圆点/换乘环 + 唯一站名）
  if (stations.length) {
    for (const station of stations) {
      const prims = buildStationPrimitives(station, lineById, view, { micro: railMicro, labels: options.labels !== false })
      for (const p of prims) {
        const isLabel = p.kind === 'text'
        const stLineSub = p.lineId && lineOrderById.has(p.lineId) ? lineOrderById.get(p.lineId) : 0
        items.push({
          key: `${isLabel ? 'label' : p.kind}:${station.id}:${p.suffix}`,
          kind: p.kind,
          group: groupNameOf(isLabel ? 'station-label' : 'station'),
          z: isLabel
            ? zKey(LAYER.top, GROUP.label, 0, 0, seq++)
            : zKey(transitLayer(p.preset, p.level), GROUP[p.groupRole] ?? GROUP.stationArea, stLineSub, 0, seq++),
          geometry: p.geometry,
          style: baseStyle(p.style),
          ...(p.layerGroup ? { layerGroup: p.layerGroup, layerAlpha: p.layerAlpha } : {}),
          ...(p.text !== undefined ? { text: p.text } : {}),
        })
      }
    }
  }

  // 3.5 纯净文字注记（支持字号、字间距 letterSpacing、描边宽与旋转）
  for (const text of culled.texts) {
    const rad = ((Number(text.rotation) || 0) * Math.PI) / 180
    const transform = rad ? [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0] : undefined
    items.push({
      key: `text:${text.id}`,
      kind: 'text',
      group: groupNameOf('text'),
      z: zKey(LAYER.top, GROUP.label, 0, 0, seq++),
      geometry: { type: 'point', points: [text.x, text.y], closed: false },
      style: baseStyle({
        fill: text.color ?? '#222222',
        stroke: text.stroke ?? '#FFFFFF',
        width: Number.isFinite(Number(text.strokeWidth)) ? Number(text.strokeWidth) : 3,
        fontSize: text.size ?? 17,
        letterSpacing: Number.isFinite(Number(text.letterSpacing)) ? Math.max(0, Number(text.letterSpacing)) : 0,
        textAlign: text.align ?? 'center',
      }),
      text: text.text ?? '',
      ...(transform ? { transform } : {}),
    })
  }

  // 3.6 POI（D56：范围块落 poiArea 地块之上道路之下，大头针图标与文字落 top 最顶层）
  const poiIconsById = project?.poiIcons?.length ? new Map(project.poiIcons.map((c) => [c?.id, c])) : null
  for (const poi of culled.pois) {
    const prims = buildPoiPrimitives(poi, view, poiIconsById)
    for (const p of prims) {
      const layer = p.layerRole === 'poiArea' ? LAYER.poiArea : LAYER.top
      const group = p.kind === 'area' ? GROUP.area : p.kind === 'text' ? GROUP.label : GROUP.icon
      items.push({
        key: `${p.kind}:${poi.id}${p.suffix === 'icon' ? '' : `:${p.suffix}`}`,
        kind: p.kind,
        group: groupNameOf(p.groupRole),
        z: zKey(layer, group, 0, 0, seq++),
        geometry: p.geometry,
        style: baseStyle(p.style),
        ...(p.poiPin ? { poiPin: p.poiPin } : {}),
        ...(p.text !== undefined ? { text: p.text } : {}),
      })
    }
  }
  const emitMs = now() - tEmit

  // 3.7 路名标注（D13：仅对可见且 nameCustom=true 的道路）
  const tLabel = now()
  let labelStats = { roads: 0, placed: 0, candidates: 0 }
  if (options.labels !== false && culled.roads.length) {
    const labeled = collectRoadLabels({ roads: culled.roads }, view, {
      selectedIds: options.selectedIds,
      measureText: options.measureText,
    })
    labelStats = labeled.stats
    const labelGroup = groupNameOf('road-label')
    for (const item of labeled.items) {
      item.group = labelGroup
      items.push(item)
    }
  }
  const labelMs = now() - tLabel

  // ④ 正式排序
  const tSort = now()
  sortItems(items)
  const sortMs = now() - tSort

  const overlaps = Array.isArray(options.overlaps) ? options.overlaps : []
  let overlapArea = 0
  for (const r of overlaps) overlapArea += Number(r?.area) || 0

  const scene = {
    view,
    zoom: zoomOf(view),
    lodLevel: lodResult.level,
    key: makeSceneKey(project, view, lodResult.level, items.length),
    items,
    decorations: [],
    images,
  }
  const stats = {
    totalMs: now() - tStart,
    cullMs,
    lodMs,
    emitMs,
    labelMs,
    sortMs,
    lodLevel: lodResult.level,
    items: items.length,
    cull: culled.stats,
    lod: lodResult.stats,
    caps: capsResult.stats,
    junctions: junctionResult.stats,
    labels: labelStats,
    overlaps: { regions: overlaps.length, area: overlapArea },
  }
  if (options.statsOut && typeof options.statsOut === 'object') Object.assign(options.statsOut, stats)
  return { scene, stats }
}

/**
 * 纯 `Scene` 入口（直接返回符合 `types.js` 契约的 `Scene`）。
 * @param {import('./types.js').Project} project
 * @param {import('./types.js').View} view
 * @param {object} [options]
 * @returns {import('./types.js').Scene}
 */
export function buildScene(project, view, options = {}) {
  return buildSceneWithStats(project, view, options).scene
}
