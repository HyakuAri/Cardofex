/**
 * l4-hit · 命中（规范 §2 + §7 的几何判定，决策 D18）
 *
 * 纯函数、零 DOM：输入 `Project` + `View` + **屏幕 CSS px 坐标**，输出候选条目与统计。
 * 所有半径定死于此；纯几何底座在 `./geometry.js`，宽度复用 `l1-style/width` + `l1-profile/section`。
 * 顺序不另写比较器，严格按绘制逆序取最后命中的（铁律 1）；无 Scene 时用 `defaultDrawOrder()` 兜底。
 */

import { closestPoint, flatten, pointAt, segmentAt } from '../l0-geom/bezier.js'
import { pointInRing } from '../l0-geom/polygon.js'
import { clipPolyline } from '../l0-geom/polyline.js'
import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { parseId } from '../l0-model/ids.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { buildUnitOutlinePolygon, pointInStationUnit } from '../l1-derive/station-unit.js'
import { sectionOf } from '../l1-profile/section.js'
import { scaledSectionWidths, scaledWidth } from '../l1-style/width.js'
import {
  HIT_KINDS,
  createFilters,
  defaultDrawOrder,
  drawOrderFromScene,
  indexProject,
  kindOfId,
  narrowOrderBySpatial,
  passesFilters,
  resolveOrder,
} from './features.js'

export { HIT_KINDS, createFilters, defaultDrawOrder, drawOrderFromScene, indexProject, kindOfId, passesFilters }
import {
  POI_BOX,
  TEXT_BOX_PAD,
  basemapCornersWorld,
  boxOverlapsBox,
  convexOverlap,
  normalizeRect,
  num,
  pointInBox,
  pointInConvex,
  poiCornersWorld,
  poiLabelCornersWorld,
  quant,
  rectCorners,
  regionFillBlock,
  regionFlatRings,
  regionRings,
  screenBBoxOf,
  textCornersWorld,
  toScreenPoints,
  worldBBoxOf,
} from './geometry.js'
import { featureEntry, formatAddress, nodeEntry, ringEntry, ringNodeEntry, ringSegmentEntry, segmentEntry, virtualEntry } from './selection.js'
import { pathEntries, pathSelection } from './path-selection.js'
import { virtualNodes } from './virtual.js'

/** 命中半径（§2.2，一律 CSS px） */
export const HIT_RADIUS = Object.freeze({
  handle: 5,
  node: 6,
  /** 加在"半宽"上：细路也点得中 */
  line: 2,
  ringEdge: 6,
})

/** 子级命中类别 → 优先级（§2.1：手柄 → 节点 → 虚拟节点 → 段 → 环边 → 面） */
const SUB_RANK = Object.freeze({ handle: 0, node: 1, virtual: 1.5, segment: 2, ring: 3, area: 4 })

/** 框选时每段贝塞尔取样数（够判"和矩形有没有交集"，不是命中精度） */
const RECT_SAMPLES = 8

/** 稳定 id 比较（共享节点组代表：数字小的胜，不按字符串比） */
function stableIdLess(a, b) {
  const pa = parseId(a)
  const pb = parseId(b)
  if (pa && pb && pa.prefix === pb.prefix && pa.n !== pb.n) return pa.n - pb.n
  const sa = String(a)
  const sb = String(b)
  return sa < sb ? -1 : sa > sb ? 1 : 0
}

/* ============================================================
 * 宽度与最近点（D4 / D12：不在这里重算公式）
 * ============================================================ */

/** 线命中半径 = 半宽 + 2 px；宽度走 `l1-style/width` */
function lineRadiusOf(rec, view) {
  const feature = rec.feature
  let half = 0
  if (rec.kind === 'road') {
    const { section } = sectionOf(feature)
    half = scaledSectionWidths(section, view).total / 2
  } else if (rec.kind === 'rail') {
    half = scaledWidth(feature?.style?.width, view) / 2
  }
  return half + HIT_RADIUS.line
}

function nearestOnPath(points, closed, view, pt) {
  if (!Array.isArray(points) || points.length < 14) return null
  return closestPoint(toScreenPoints(points, view), pt.x, pt.y, { closed: !!closed })
}

/* ============================================================
 * 闸门（锁定 / 隐藏 / 过滤器）
 * ============================================================ */

function emptyStats() {
  return { considered: 0, skippedLocked: 0, skippedHidden: 0, skippedFiltered: 0, usedSpatial: false, spatialCandidates: 0 }
}

function gate(rec, ctx) {
  const feature = rec.feature
  if (!passesFilters(ctx.filters, rec.kind, feature)) {
    ctx.stats.skippedFiltered += 1
    return false
  }
  if (feature.visible === false) {
    ctx.stats.skippedHidden += 1
    return false
  }
  if (feature.locked === true) {
    ctx.stats.skippedLocked += 1
    return false
  }
  return true
}

/* ============================================================
 * 要素级命中（§2.1 上排）
 * ============================================================ */

function featureHitGeometry(rec, view, pt, radius) {
  const feature = rec.feature
  if (rec.kind === 'road' || rec.kind === 'rail') {
    const near = nearestOnPath(feature.points, feature.closed, view, pt)
    if (!near) return null
    return near.dist <= radius ? { type: 'line', dist: near.dist } : null
  }
  if (rec.kind === 'region') {
    // 与选道路同口径（D46 / B1）：**填充分区内**，或**贴住轮廓 6px** 都算命中。
    // 道路是"中心线半宽 + 2px"，地块没有半宽，所以用"环边 6px"——
    // 效果一致：靠近轮廓就能选中（子级仍是 手柄 → 节点 → 边 → 面）。
    if (regionFillBlock(feature, view, pt) >= 0) return { type: 'area', dist: 0 }
    let best = null
    for (const ring of regionRings(feature)) {
      const near = nearestOnPath(ring.points, true, view, pt)
      if (near && near.dist <= HIT_RADIUS.ringEdge && (!best || near.dist < best)) best = near.dist
    }
    return best === null ? null : { type: 'area', dist: best }
  }
  if (rec.kind === 'station') {
    const worldPt = view?.scale > 0 ? screenToWorld(view, pt.x, pt.y) : { x: 0, y: 0 }
    const padKm = view?.scale > 0 ? 8 / view.scale : 0.01
    for (const u of feature.units ?? []) {
      const dScreen = Math.hypot(worldToScreen(view, num(u.x), num(u.y)).x - pt.x, worldToScreen(view, num(u.x), num(u.y)).y - pt.y)
      if (dScreen <= 9 || pointInStationUnit(u, null, worldPt, padKm)) {
        return { type: 'area', dist: dScreen }
      }
    }
    for (const psg of feature.passages ?? []) {
      const near = nearestOnPath(psg.points, false, view, pt)
      const psgHalfPx = Math.max(4, ((Number(psg.widthM) || 6) / 2) * 0.001 * (view?.scale || 0))
      if (near && near.dist <= psgHalfPx + 2) return { type: 'area', dist: near.dist }
    }
    return null
  }
  if (rec.kind === 'poi') {
    const anchor = worldToScreen(view, num(feature.x), num(feature.y))
    const dAnchor = Math.hypot(anchor.x - pt.x, anchor.y - pt.y)
    if (feature.showIcon !== false) {
      const corners = poiCornersWorld(feature, view).map((p) => worldToScreen(view, p.x, p.y))
      if (pointInConvex(corners, pt)) return { type: 'icon', dist: dAnchor }
    }
    const lbl = poiLabelCornersWorld(feature, view)
    if (lbl && pointInConvex(lbl.map((p) => worldToScreen(view, p.x, p.y)), pt)) {
      return { type: 'icon', dist: dAnchor }
    }
    if (feature.area?.points && feature.area.points.length >= 21) {
      if (regionFillBlock(feature.area, view, pt) >= 0) return { type: 'area', dist: 0 }
    }
    return null
  }
  if (rec.kind === 'text') {
    const corners = textCornersWorld(feature, view).map((p) => worldToScreen(view, p.x, p.y))
    if (!pointInConvex(corners, pt)) return null
    const anchor = worldToScreen(view, num(feature.x), num(feature.y))
    return { type: 'text', dist: Math.hypot(anchor.x - pt.x, anchor.y - pt.y) }
  }
  if (rec.kind === 'basemap') {
    const corners = basemapCornersWorld(feature).map((p) => worldToScreen(view, p.x, p.y))
    return pointInConvex(corners, pt) ? { type: 'area', dist: 0 } : null
  }
  return null
}

function hitPadOf(rec, view, radius) {
  if (rec.kind === 'road' || rec.kind === 'rail') return radius
  // 地块的要素级命中含"环边 6px"（D46），粗筛盒子也要外扩同样的量
  if (rec.kind === 'region') return HIT_RADIUS.ringEdge
  if (rec.kind === 'station') return 10
  if (rec.kind === 'poi') return Math.max(POI_BOX.width, POI_BOX.height)
  if (rec.kind === 'text') return TEXT_BOX_PAD + (Number(rec.feature?.size) > 0 ? Number(rec.feature.size) : 17)
  return 0
}

function hitFeatures(ctx) {
  const { index, order, view, pt, stats } = ctx
  let best = null
  for (let i = 0; i < order.length; i++) {
    const rec = index.get(order[i])
    if (!rec) continue
    // 线宽只算一次（D4 的换算带 alloc，别在 pad 与判据里各算一遍）
    const radius = lineRadiusOf(rec, view)
    if (!pointInBox(pt, screenBBoxOf(rec, view), hitPadOf(rec, view, radius))) continue
    stats.considered += 1
    if (!gate(rec, ctx)) continue
    const geometry = featureHitGeometry(rec, view, pt, radius)
    if (!geometry) continue
    // 铁律 1：后画的先中 —— 直接覆盖（顺序已由调用方给）
    best = {
      type: geometry.type,
      kind: rec.kind,
      feature: rec.feature,
      dist: geometry.dist,
      entry: featureEntry(rec.kind, rec.feature.id),
    }
  }
  return best ? publicHit(best) : null
}

/* ============================================================
 * 子级命中（§2.1 下排）
 * ============================================================ */

function handleNodeOf(selection, kind, id) {
  if (selection?.paths) return -1
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  if (entries.length !== 1) return -1
  const entry = entries[0]
  if (!entry || entry.type !== 'node' || entry.kind !== kind || entry.id !== id) return -1
  return Number.isInteger(entry.node) ? entry.node : -1
}

/**
 * 环上的手柄（E-5）：只在该环上的**一个角**被单选时开放。
 * @returns {{node:number, ring:number, hole:number|null}|null}
 */
function handleRingNodeOf(selection, kind, id) {
  if (selection?.paths) return null
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  if (entries.length !== 1) return null
  const entry = entries[0]
  if (!entry || entry.type !== 'node' || entry.kind !== kind || entry.id !== id) return null
  if (!Number.isInteger(entry.node) || !Number.isInteger(entry.ring)) return null
  return { node: entry.node, ring: entry.ring, hole: entry.hole === undefined ? null : entry.hole }
}

function cachedOrder(project, options, cache) {
  if (options.order?.length) return resolveOrder(project, options)
  if (options.scene?.order) return options.scene.order
  const items = options.scene?.items
  if (!items?.length) return cache.order ??= defaultDrawOrder(project)
  if (cache.items !== items) {
    cache.items = items
    cache.sceneOrder = drawOrderFromScene(options.scene)
  }
  return cache.sceneOrder
}

function nodeKeyOf(points, index) {
  const b = index * 7
  return `${quant(points[b])}|${quant(points[b + 1])}|${quant(points[b + 2])}`
}

function buildRoadNodeIndex(project) {
  const map = new Map()
  for (const road of Array.isArray(project?.roads) ? project.roads : []) {
    if (!road?.id || !Array.isArray(road.points)) continue
    const n = nodeCount(road.points)
    for (let i = 0; i < n; i++) {
      const key = nodeKeyOf(road.points, i)
      let list = map.get(key)
      if (!list) map.set(key, (list = []))
      list.push(nodeEntry('road', road.id, i))
    }
  }
  for (const list of map.values()) list.sort((a, b) => stableIdLess(a.id, b.id) || a.node - b.node)
  return map
}

/**
 * 共享节点组（§1）：同坐标同高度的全部 `road#n`，按稳定 id 升序。
 * 选区只存**最小的那个**做代表，组在命令层派生。
 * @param {object} project @param {string} roadId @param {number} nodeIndex
 * @returns {object[]}
 */
export function sharedNodeGroup(project, roadId, nodeIndex) {
  const road = (Array.isArray(project?.roads) ? project.roads : []).find((r) => r?.id === roadId)
  if (!road || !Array.isArray(road.points) || nodeIndex < 0 || nodeIndex >= nodeCount(road.points)) return []
  return buildRoadNodeIndex(project).get(nodeKeyOf(road.points, nodeIndex)) ?? []
}

function nodeGroupOf(ctx, roadId, nodeIndex) {
  if (!ctx.nodeIndex) ctx.nodeIndex = buildRoadNodeIndex(ctx.nearby)
  const road = (Array.isArray(ctx.project?.roads) ? ctx.project.roads : []).find((r) => r?.id === roadId)
  if (!road || !Array.isArray(road.points)) return []
  return ctx.nodeIndex.get(nodeKeyOf(road.points, nodeIndex)) ?? []
}

function hitSub(ctx) {
  const { index, order, view, pt, stats, selection } = ctx
  let best = null
  const consider = (cand, orderIndex) => {
    if (!cand) return
    cand.rank = SUB_RANK[cand.type] ?? 9
    cand.order = orderIndex
    if (
      !best ||
      cand.rank < best.rank ||
      (cand.rank === best.rank && (cand.order > best.order || (cand.order === best.order && cand.dist < best.dist)))
    ) {
      best = cand
    }
  }

  for (let oi = 0; oi < order.length; oi++) {
    const rec = index.get(order[oi])
    if (!rec) continue
    const radius = lineRadiusOf(rec, view)
    const pad = Math.max(hitPadOf(rec, view, radius), HIT_RADIUS.node)
    if (!pointInBox(pt, screenBBoxOf(rec, view), pad)) continue
    stats.considered += 1
    if (!gate(rec, ctx)) continue
    const feature = rec.feature

    if (rec.kind === 'road' || rec.kind === 'rail') {
      const points = feature.points
      if (!Array.isArray(points)) continue
      // ① 手柄：**只在该点被选中且只选中它一个时存在**（§6.5 / §13-4b）
      const handleNode = handleNodeOf(selection, rec.kind, feature.id)
      if (handleNode >= 0) {
        const node = getNode(points, handleNode)
        if (node) {
          for (const side of ['in', 'out']) {
            const hx = side === 'in' ? node.ix : node.ox
            const hy = side === 'in' ? node.iy : node.oy
            // 手柄 = 自身坐标 = 角点/直线端：数据上不存在，不参与命中
            if (Math.abs(hx - node.x) < 1e-9 && Math.abs(hy - node.y) < 1e-9) continue
            const h = worldToScreen(view, hx, hy)
            const dist = Math.hypot(h.x - pt.x, h.y - pt.y)
            if (dist <= HIT_RADIUS.handle) {
              consider(
                { type: 'handle', handle: side, dist, entry: nodeEntry(rec.kind, feature.id, handleNode), feature, kind: rec.kind },
                oi,
              )
            }
          }
        }
      }
      // ② 节点（6 px）
      const n = nodeCount(points)
      let nearestNode = null
      for (let i = 0; i < n; i++) {
        const s = worldToScreen(view, num(points[i * 7]), num(points[i * 7 + 1]))
        const dist = Math.hypot(s.x - pt.x, s.y - pt.y)
        if (dist <= HIT_RADIUS.node && (!nearestNode || dist < nearestNode.dist)) nearestNode = { node: i, dist }
      }
      if (nearestNode) {
        let entry = nodeEntry(rec.kind, feature.id, nearestNode.node)
        let group = null
        if (rec.kind === 'road') {
          group = nodeGroupOf(ctx, feature.id, nearestNode.node)
          if (group.length) entry = group[0]
        }
        consider({ type: 'node', dist: nearestNode.dist, entry, feature, kind: rec.kind, group }, oi)
      }
      // ③ 段（半宽 + 2 px）
      const near = nearestOnPath(points, feature.closed, view, pt)
      if (near && near.dist <= radius) {
        consider({ type: 'segment', dist: near.dist, entry: segmentEntry(rec.kind, feature.id, near.from), feature, kind: rec.kind }, oi)
      }
      continue
    }

    if (rec.kind === 'region' || (rec.kind === 'poi' && feature.area?.mode !== 'block' && Array.isArray(feature.area?.points) && feature.area.points.length >= 21)) {
      const polyHost = rec.kind === 'poi' ? feature.area : feature
      const handleNode = handleRingNodeOf(selection, rec.kind, feature.id)
      for (const ring of regionRings(polyHost)) {
        const n = nodeCount(ring.points)
        // ① 手柄（E-5）：只在这个环的这个角被单选时开放
        if (handleNode && handleNode.ring === ring.ring && (handleNode.hole ?? null) === (ring.hole ?? null)) {
          const node = getNode(ring.points, handleNode.node)
          if (node) {
            for (const side of ['in', 'out']) {
              const hx = side === 'in' ? node.ix : node.ox
              const hy = side === 'in' ? node.iy : node.oy
              if (Math.abs(hx - node.x) < 1e-9 && Math.abs(hy - node.y) < 1e-9) continue
              const h = worldToScreen(view, hx, hy)
              const dist = Math.hypot(h.x - pt.x, h.y - pt.y)
              if (dist <= HIT_RADIUS.handle) {
                consider(
                  {
                    type: 'handle',
                    handle: side,
                    dist,
                    entry: ringNodeEntry(rec.kind, feature.id, ring.ring, handleNode.node, ring.hole),
                    feature,
                    kind: rec.kind,
                  },
                  oi,
                )
              }
            }
          }
        }
        // ② 角（6 px）
        for (let i = 0; i < n; i++) {
          const s = worldToScreen(view, num(ring.points[i * 7]), num(ring.points[i * 7 + 1]))
          const dist = Math.hypot(s.x - pt.x, s.y - pt.y)
          if (dist <= HIT_RADIUS.node) {
            consider(
              { type: 'node', dist, entry: ringNodeEntry(rec.kind, feature.id, ring.ring, i, ring.hole), feature, kind: rec.kind },
              oi,
            )
          }
        }
        // ③ 边（6 px）：E-5 起产出的是**环上的边**（`@k{ring}[h]s{seg}`），不再是整条环
        const near = nearestOnPath(ring.points, true, view, pt)
        if (near && near.dist <= HIT_RADIUS.ringEdge) {
          consider(
            {
              type: 'segment',
              dist: near.dist,
              entry: ringSegmentEntry(rec.kind, feature.id, ring.ring, near.from, ring.hole),
              feature,
              kind: rec.kind,
            },
            oi,
          )
        }
      }
      const block = regionFillBlock(polyHost, view, pt)
      if (block >= 0) consider({ type: 'area', dist: 0, entry: ringEntry(rec.kind, feature.id, block, null), feature, kind: rec.kind }, oi)
    }
  }

  // ④ 虚拟节点（同 level 交点，§6.8）：与点同层、优先级低于真实节点
  const scale = view.scale > 0 ? view.scale : 1
  const world = screenToWorld(view, pt.x, pt.y)
  const radiusWorld = (HIT_RADIUS.node + 2) / scale
  const drawIndexOf = (roadId) => order.indexOf(roadId)
  // 已选中的 virtual 条目优先（D2：选中某条路的 virtual 时，点它就该继续是它）
  const selectedVirtuals = ctx.selection?.paths ? [] : (ctx.selection?.entries ?? []).filter((entry) => entry?.type === 'virtual')
  const isSelectedVirtual = (roadId, t) =>
    selectedVirtuals.some((entry) => entry.id === roadId && Math.abs(Number(entry.t) - t) <= 1e-6)
  if (best && best.rank <= SUB_RANK.node) return publicHit(best)
  for (const cluster of virtualNodes(ctx.nearby, { near: world, radius: radiusWorld })) {
    const s = worldToScreen(view, cluster.x, cluster.y)
    const dist = Math.hypot(s.x - pt.x, s.y - pt.y)
    if (dist > HIT_RADIUS.node) continue
    for (const member of cluster.members) {
      const road = (Array.isArray(ctx.project?.roads) ? ctx.project.roads : []).find((item) => item?.id === member.road)
      if (!road || !passesFilters(ctx.filters, 'road', road)) continue
      consider(
        {
          type: 'virtual',
          dist,
          entry: virtualEntry('road', member.road, member.t, member.seg),
          feature: road,
          kind: 'road',
          virtual: cluster,
        },
        isSelectedVirtual(member.road, member.t) ? 1e9 : drawIndexOf(member.road),
      )
    }
  }
  return best ? publicHit(best) : null
}

function publicHit(cand) {
  const hit = {
    type: cand.type,
    kind: cand.kind,
    feature: cand.feature,
    entry: cand.entry,
    dist: cand.dist,
    address: formatAddress(cand.entry),
  }
  if (cand.handle) hit.handle = cand.handle
  if (cand.group && cand.group.length > 1) hit.group = cand.group
  if (cand.virtual) {
    hit.virtual = cand.virtual
    hit.t = cand.entry.t
    hit.seg = cand.entry.seg
  }
  if (cand.entry.type === 'segment') hit.seg = cand.entry.seg
  if (cand.entry.type === 'node') hit.node = cand.entry.node
  if (cand.entry.ring !== undefined) hit.ring = cand.entry.ring
  if (cand.entry.hole !== undefined) hit.hole = cand.entry.hole
  return hit
}

/* ============================================================
 * 对外：点选
 * ============================================================ */

/**
 * 命中测试。
 *
 * @param {object} project
 * @param {object} view
 * @param {{x:number, y:number}} pt **屏幕 CSS px**
 * @param {{level?:'feature'|'sub', filters?:object, selection?:object,
 *          order?:string[], scene?:object, index?:Map}} [options]
 *   - `level`：`feature`（默认）或 `sub`（点/段/环/面）
 *   - `order`：要素 id 的绘制顺序（底 → 顶）；不给就用 `scene` / `defaultDrawOrder`
 *   - `selection`：子级的"手柄"需要知道"当前是否只选中了这一个点"（§13-4b）
 * @returns {{level:string, point:{x:number,y:number}, hit:object|null,
 *            stats:{considered:number, skippedLocked:number, skippedHidden:number, skippedFiltered:number}}}
 */
export function hitTest(project, view, pt, options = {}) {
  const level = options.level === 'sub' ? 'sub' : 'feature'
  const point = { x: num(pt?.x), y: num(pt?.y) }
  const stats = emptyStats()
  const cache = options.boxCache ?? {}
  const baseOrder = cachedOrder(project, options, cache)
  const worldPt = view?.scale > 0 ? screenToWorld(view, point.x, point.y) : { x: 0, y: 0 }
  const narrowed = narrowOrderBySpatial(project, view, baseOrder, { type: 'point', x: worldPt.x, y: worldPt.y }, options)
  stats.usedSpatial = narrowed.usedSpatial
  stats.spatialCandidates = narrowed.spatialCandidates
  const ctx = {
    project,
    view,
    pt: point,
    index: options.index || (cache.index ??= indexProject(project)),
    nearby: options.nearby ?? project,
    order: narrowed.order,
    filters: options.filters ?? null,
    selection: options.selection ?? null,
    stats,
    nodeIndex: null,
  }
  const hit = level === 'sub' ? hitSub(ctx) : hitFeatures(ctx)
  return { level, point, hit, stats }
}

/* ============================================================
 * 对外：框选（§7 的几何判定；上限与落库在 selection.js）
 * ============================================================ */

function ringsHitRect(rings, rect) {
  for (const ring of rings) {
    const poly = ring.pairs.map(([x, y]) => ({ x, y }))
    if (poly.length > 1 && clipPolyline(poly, rect).length > 0) return true
  }
  for (const corner of rectCorners(rect)) {
    let inside = false
    for (const ring of rings) if (pointInRing(ring.pairs, corner.x, corner.y)) inside = !inside
    if (inside) return true
  }
  return false
}

function featureHitsRect(rec, view, rect) {
  const feature = rec.feature
  if (rec.kind === 'road' || rec.kind === 'rail') {
    return clipPolyline(flatten(feature.points, { closed: !!feature.closed }), rect).length > 0
  }
  if (rec.kind === 'region') return ringsHitRect(regionFlatRings(feature, view), rect)
  if (rec.kind === 'station') {
    for (const u of feature.units ?? []) {
      const ux = num(u.x)
      const uy = num(u.y)
      if (ux >= rect.minX && ux <= rect.maxX && uy >= rect.minY && uy <= rect.maxY) return true
      const outline = buildUnitOutlinePolygon(u, null)
      const n = nodeCount(outline)
      if (n >= 3) {
        const poly = []
        for (let i = 0; i < n; i++) poly.push({ x: outline[i * 7], y: outline[i * 7 + 1] })
        poly.push(poly[0])
        if (clipPolyline(poly, rect).length > 0) return true
      }
      for (const corner of rectCorners(rect)) {
        if (pointInStationUnit(u, null, corner, 0)) return true
      }
    }
    for (const psg of feature.passages ?? []) {
      const flat = flatten(psg.points, { closed: false })
      if (flat.length > 1 && clipPolyline(flat, rect).length > 0) return true
    }
    return false
  }
  if (rec.kind === 'poi') {
    if (num(feature.x) >= rect.minX && num(feature.x) <= rect.maxX && num(feature.y) >= rect.minY && num(feature.y) <= rect.maxY) return true
    if (feature.area?.points && feature.area.points.length >= 21) return ringsHitRect(regionFlatRings(feature.area, view), rect)
    return false
  }
  if (rec.kind === 'text') return convexOverlap(textCornersWorld(feature, view), rectCorners(rect))
  if (rec.kind === 'basemap') return convexOverlap(basemapCornersWorld(feature), rectCorners(rect))
  return false
}

/**
 * 框选按绘制顺序返回候选。compact 模式下大量道路点段按路径保存，按需展开。
 *
 * @param {object} project @param {object} view
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} rect **屏幕 CSS px**
 * @param {{filters?:object, order?:string[], scene?:object, index?:Map, compact?:boolean, keepSmallGroups?:boolean, boxCache?:object}} [options]
 * @returns {{candidates:object[], stats:object, rect:object|null}}
 */
export function boxTest(project, view, rect, options = {}) {
  const screenRect = normalizeRect(rect)
  const stats = emptyStats()
  const candidates = []
  if (!screenRect) return { candidates, stats, rect: null }
  const a = screenToWorld(view, screenRect.minX, screenRect.minY)
  const b = screenToWorld(view, screenRect.maxX, screenRect.maxY)
  const worldRect = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) }
  const ctx = { filters: options.filters ?? null, stats }
  // 缓存只在同一份不可变工程快照中复用。
  const cache = options.boxCache ?? {}
  const index = options.index || (cache.index ??= indexProject(project))
  const order = cachedOrder(project, options, cache)
  const groups = []
  let nodes = 0
  let segments = 0
  let compact = !!options.compact
  const flush = () => {
    for (const group of groups) for (const e of pathEntries(group)) candidates.push(e)
    groups.length = 0
    compact = false
  }
  const wide = options.boxCache && (screenRect.maxX - screenRect.minX) * (screenRect.maxY - screenRect.minY) >
    view.width * view.height * 0.15
  const narrowed = wide ? { order, usedSpatial: false, spatialCandidates: order.length }
    : narrowOrderBySpatial(project, view, order, { type: 'rect', rect: worldRect }, options)
  stats.usedSpatial = narrowed.usedSpatial
  stats.spatialCandidates = narrowed.spatialCandidates
  for (const id of narrowed.order) {
    const rec = index.get(id)
    if (!rec) continue
    const path = rec.kind === 'road' || rec.kind === 'rail'
    const bounds = path && !options.index ? (rec.bounds ??= worldBBoxOf(rec, view)) : worldBBoxOf(rec, view)
    if (!bounds || !boxOverlapsBox(bounds, worldRect)) continue
    stats.considered += 1
    if (!gate(rec, ctx)) continue
    // 2026-12-04 验收：框选**不按两级** —— 道路产出"节点 + 线段"两类独立条目；
    // E-5：地块产出"角 + 环上的边"（`@k{ring}[h]s{seg}`），也不落要素级。
    if (path) {
      const n = nodeCount(rec.feature.points)
      if (!n) continue
      const enclosed = bounds.minX >= worldRect.minX && bounds.maxX <= worldRect.maxX &&
        bounds.minY >= worldRect.minY && bounds.maxY <= worldRect.maxY
      const group = { kind: rec.kind, id, points: rec.feature.points, nodes: n, segments: n > 1 && rec.feature.closed ? n : n - 1, bounds }
      if (!enclosed) {
        const hits = []
        pushRoadEntriesInRect(rec, worldRect, hits)
        if (!hits.length) continue
        group.hits = hits
        group.nodes = hits.filter(e => e.type === 'node').length
        group.segments = hits.length - group.nodes
      }
      nodes += group.nodes
      segments += group.segments
      if (compact) groups.push(group)
      else for (const entry of pathEntries(group)) candidates.push(entry)
      continue
    }
    if (compact) flush()
    if (rec.kind === 'region') {
      pushRegionEntriesInRect(rec, view, worldRect, candidates)
      continue
    }
    if (rec.kind === 'poi' && rec.feature?.area?.mode !== 'block' && Array.isArray(rec.feature?.area?.points) && rec.feature.area.points.length >= 21) {
      const px = num(rec.feature.x)
      const py = num(rec.feature.y)
      if (px >= worldRect.minX && px <= worldRect.maxX && py >= worldRect.minY && py <= worldRect.maxY) {
        candidates.push(featureEntry('poi', rec.feature.id))
      } else {
        pushRegionEntriesInRect({ kind: 'poi', feature: { ...rec.feature.area, id: rec.feature.id } }, view, worldRect, candidates)
      }
      continue
    }
    if (!featureHitsRect(rec, view, worldRect)) continue
    candidates.push(featureEntry(rec.kind, rec.feature.id))
  }
  if (compact && groups.length && (options.keepSmallGroups || nodes + segments >= 4096) &&
      new Set(groups.map(g => g.id)).size === groups.length) {
    const selection = pathSelection(groups, nodes, segments)
    stats.matched = nodes + segments
    return { selection, get candidates() { return selection.entries }, stats, rect: worldRect }
  }
  if (compact) flush()
  stats.matched = candidates.length
  return { candidates, stats, rect: worldRect }
}

/** 一条路 / 铁路落在矩形内的节点与线段（先点后段，各自一条记录） */
function pushRoadEntriesInRect(rec, rect, out) {
  const feature = rec.feature
  const points = feature.points
  const n = nodeCount(points)
  const closed = !!feature.closed
  const inside = (x, y) => x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY
  for (let i = 0; i < n; i++) {
    const node = getNode(points, i)
    if (node && inside(node.x, node.y)) out.push(nodeEntry(rec.kind, feature.id, i))
  }
  const segCount = Math.max(0, closed ? n : n - 1)
  for (let s = 0; s < segCount; s++) {
    const seg = segmentAt(points, s, closed)
    if (!seg) continue
    const poly = []
    for (let k = 0; k <= RECT_SAMPLES; k++) {
      const p = pointAt(seg, k / RECT_SAMPLES)
      poly.push({ x: p.x, y: p.y })
    }
    if (clipPolyline(poly, rect).length > 0) out.push(segmentEntry(rec.kind, feature.id, s))
  }
}

/** 一个地块或手绘 POI 范围落在矩形内的角与边（E-5；环恒闭合，段数 = 节点数） */
function pushRegionEntriesInRect(rec, view, rect, out) {
  const feature = rec.feature
  const kind = rec.kind === 'poi' ? 'poi' : 'region'
  const inside = (x, y) => x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY
  for (const ring of regionRings(feature)) {
    const points = ring.points
    const n = nodeCount(points)
    if (n < 3) continue
    for (let i = 0; i < n; i++) {
      const node = getNode(points, i)
      if (node && inside(node.x, node.y)) {
        out.push(ringNodeEntry(kind, feature.id, ring.ring, i, ring.hole))
      }
    }
    for (let s = 0; s < n; s++) {
      const seg = segmentAt(points, s, true)
      if (!seg) continue
      const poly = []
      for (let k = 0; k <= RECT_SAMPLES; k++) {
        const p = pointAt(seg, k / RECT_SAMPLES)
        poly.push({ x: p.x, y: p.y })
      }
      if (clipPolyline(poly, rect).length > 0) {
        out.push(ringSegmentEntry(kind, feature.id, ring.ring, s, ring.hole))
      }
    }
  }
}
