/**
 * l2-scene · 正式装饰层（波次 2 · W2-3；取代临时 `l4-tools/assumed-decorate.js`）
 *
 * 消费 `Project` + `Selection` + `View`，产出叠加在 `Scene.items` 之上的 `DrawItem[]`
 * （要素级高亮、子级点/段/环高亮、框选矩形与待选态、节点编辑手柄）；
 * 瞬时引导（吸附 / 虚拟节点 / 射线 / 草稿 / 圆模式）拆在同目录 `decorate-guides.js` 并在此统一转出，
 * 两个文件都远低于 600 行上限。
 *
 * 纯函数、零 DOM，遵守六层 DAG（仅依赖 `l0-*`）。
 */

import { screenToWorld } from '../l0-geom/view.js'
import { boundsOfPath, pointAt, segmentAt } from '../l0-geom/bezier.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { buildUnitOutlinePolygon } from '../l1-derive/station-unit.js'
import {
  BOX_COLOR,
  BOX_FILL,
  PENDING_COLOR,
  PENDING_SOFT,
  SELECT_COLOR,
  SELECT_SOFT,
  WHITE,
  circles,
  deco,
  draftDecorations,
  drawNodeHandles,
  rayFanDecorations,
  snapDecoration,
  virtualDecoration,
} from './decorate-guides.js'

export { draftDecorations, rayFanDecorations, snapDecoration, virtualDecoration }

const STRIDE = 7

function nodeOf(points, index) {
  const b = index * STRIDE
  if (!Array.isArray(points) || b < 0 || b + STRIDE > points.length) return null
  return { x: points[b], y: points[b + 1] }
}

function segmentPoints(points, seg) {
  const n = Math.floor((points?.length ?? 0) / STRIDE)
  if (n < 2 || !Number.isInteger(seg) || seg < 0 || seg >= n) return null
  const to = (seg + 1) % n
  return [...points.slice(seg * STRIDE, seg * STRIDE + STRIDE), ...points.slice(to * STRIDE, to * STRIDE + STRIDE)]
}

function blocksOf(region) {
  return [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
}

function ringPointsOf(region, ring, hole) {
  const host = region?.area?.points ? region.area : region
  const points = blocksOf(host)[ring ?? 0]
  if (hole === undefined || hole === null) return points
  const holes = Array.isArray(host?.holes) ? host.holes[ring ?? 0] : null
  return Array.isArray(holes) ? holes[hole] : null
}

function basemapQuad(basemap) {
  const w = Number(basemap?.worldWidth) || 0
  const h = Number(basemap?.worldHeight) || 0
  const cx = (Number(basemap?.x) || 0) + w / 2
  const cy = (Number(basemap?.y) || 0) + h / 2
  const rad = ((Number(basemap?.rotation) || 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const corners = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ]
  const points = []
  for (const [lx, ly] of corners) {
    const x = cx + lx * cos - ly * sin
    const y = cy + lx * sin + ly * cos
    points.push(x, y, 0, x, y, x, y)
  }
  return points
}

/* ============================================================
 * 要素级高亮
 * ============================================================ */

function featureDecoration(record) {
  const { kind, feature } = record
  const key = `deco:${kind}:${feature.id}`
  if (kind === 'road' || kind === 'rail') {
    return deco(key, 'casing', { type: 'bezier', points: feature.points, closed: !!feature.closed }, {
      stroke: SELECT_COLOR,
      width: 3.5,
      opacity: 0.9,
    })
  }
  if (kind === 'region') {
    const subpaths = []
    for (const piece of feature.pieces ?? []) subpaths.push(piece)
    for (const list of feature.holes ?? []) for (const hole of list ?? []) subpaths.push(hole)
    return deco(key, 'area', { type: 'bezier', points: feature.points, closed: true, subpaths }, {
      fill: 'none',
      stroke: SELECT_COLOR,
      width: 2.5,
      opacity: 0.95,
    })
  }
  if (kind === 'basemap') {
    return deco(key, 'area', { type: 'polygon', points: basemapQuad(feature), closed: true }, {
      fill: 'none',
      stroke: SELECT_COLOR,
      width: 2,
      dash: [8, 4],
    })
  }
  return null
}

function anchorDecoration(entry, feature, view) {
  const scale = view.scale > 0 ? view.scale : 1
  const out = []
  if (entry.kind === 'poi') {
    if (feature.area?.points && feature.area.points.length >= 21) {
      const subpaths = []
      for (const piece of feature.area.pieces ?? []) subpaths.push(piece)
      for (const list of feature.area.holes ?? []) for (const hole of list ?? []) subpaths.push(hole)
      out.push(
        deco(`deco:poi:${entry.id}:area`, 'area', { type: 'bezier', points: feature.area.points, closed: true, subpaths }, {
          fill: 'none',
          stroke: SELECT_COLOR,
          width: 2.2,
          opacity: 0.95,
        }),
      )
    }
    const radius = 9 / scale
    const x = Number(feature.x) || 0
    const y = Number(feature.y) || 0
    out.push(
      deco(`deco:poi:${entry.id}`, 'area', { type: 'polygon', points: circles(x, y, radius), closed: true }, {
        fill: 'rgba(27,141,255,0.12)',
        stroke: SELECT_COLOR,
        width: 1.6,
      }),
    )
    return out
  }
  if (entry.kind === 'text') {
    const size = Number(feature.size) > 0 ? Number(feature.size) : 17
    const chars = Array.from(String(feature.text ?? ''))
    let w = 0
    for (const ch of chars) w += /[\u2E80-\uFFFF]/.test(ch) ? size : size * 0.55
    const sp = Number.isFinite(Number(feature.letterSpacing)) && Number(feature.letterSpacing) > 0 ? Number(feature.letterSpacing) : 0
    if (chars.length > 1 && sp > 0) w += (chars.length - 1) * sp
    w = Math.max(20, w + 8)
    const h = size * 1.3 + 4
    const align = feature.align === 'left' || feature.align === 'right' ? feature.align : 'center'
    const left = align === 'left' ? -4 : align === 'right' ? -w + 4 : -w / 2
    const rad = ((Number(feature.rotation) || 0) * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const ax = Number(feature.x) || 0
    const ay = Number(feature.y) || 0
    const locals = [
      [left, -h / 2],
      [left + w, -h / 2],
      [left + w, h / 2],
      [left, h / 2],
    ]
    const pts = []
    for (const [lx, ly] of locals) {
      const px = ax + (lx * cos - ly * sin) / scale
      const py = ay + (lx * sin + ly * cos) / scale
      pts.push(px, py, 0, px, py, px, py)
    }
    return [
      deco(`deco:text:${entry.id}`, 'area', { type: 'polygon', points: pts, closed: true }, {
        fill: 'rgba(27,141,255,0.08)',
        stroke: SELECT_COLOR,
        width: 1.4,
        dash: [5, 3],
      }),
    ]
  }
  return []
}

/* ============================================================
 * 子级高亮（点 / 段 / 环）
 * ============================================================ */

function findFeature(project, kind, id) {
  const arrays = {
    road: project?.roads,
    region: project?.regions,
    rail: project?.rails,
    station: project?.stations,
    poi: project?.pois,
    text: project?.texts,
    basemap: project?.basemaps,
  }
  const list = arrays[kind]
  if (!Array.isArray(list)) return null
  return list.find((feature) => feature && feature.id === id) || null
}

function subDecoration(project, entry, view, tone = 'select') {
  const feature = findFeature(project, entry.kind, entry.id)
  if (!feature) return null
  const scale = view.scale > 0 ? view.scale : 1
  const address = `${entry.kind}:${entry.id}`
  const pending = tone === 'pending'
  const prefix = pending ? 'deco:pending:' : 'deco:'
  const strong = pending ? PENDING_COLOR : SELECT_COLOR
  const soft = pending ? PENDING_SOFT : SELECT_SOFT

  if (entry.type === 'node') {
    const points = entry.kind === 'region' || entry.kind === 'poi' ? ringPointsOf(feature, entry.ring, entry.hole) : feature.points
    const node = nodeOf(points, entry.node)
    if (!node) return null
    const radius = (pending ? 4 : 5) / scale
    return deco(`${prefix}${address}@node${entry.node}`, 'area', {
      type: 'polygon',
      points: circles(node.x, node.y, radius, 12),
      closed: true,
    }, { fill: pending ? 'none' : strong, stroke: pending ? strong : WHITE, width: 1.5 })
  }

  if (entry.type === 'virtual') {
    const seg = segmentAt(feature.points, entry.seg ?? 0, !!feature.closed)
    if (!seg) return null
    const pt = pointAt(seg, Number(entry.t) || 0)
    const [item] = virtualDecoration(pt, view, {
      key: `${prefix}${address}@v${entry.seg ?? 0}`,
      fill: pending ? 'rgba(255,138,0,0.28)' : SELECT_COLOR,
      stroke: pending ? PENDING_COLOR : WHITE,
      width: 1.6,
      radius: 6.5,
    })
    return item ?? null
  }

  if (entry.type === 'segment') {
    const isRingHost = entry.kind === 'region' || entry.kind === 'poi'
    const ringPoints = isRingHost ? ringPointsOf(feature, entry.ring, entry.hole) : feature.points
    const points = segmentPoints(ringPoints, entry.seg)
    if (!points) return null
    const ringKey = isRingHost ? `@k${entry.ring}${entry.hole === undefined || entry.hole === null ? '' : `h${entry.hole}`}` : ''
    return deco(`${prefix}${address}${ringKey}@s${entry.seg}`, 'casing', {
      type: 'bezier',
      points,
      closed: false,
    }, { stroke: soft, width: pending ? 5 : 7, opacity: 0.9, dash: pending ? [5, 3] : null })
  }

  if (entry.type === 'ring') {
    const points = ringPointsOf(feature, entry.ring, entry.hole)
    if (!Array.isArray(points)) return null
    return deco(`${prefix}${address}@k${entry.ring}h${entry.hole ?? ''}`, 'area', {
      type: 'bezier',
      points,
      closed: true,
    }, { fill: 'none', stroke: strong, width: 3 })
  }
  return null
}

function batchPaths(groups, pending = false, whole = false) {
  const color = pending ? PENDING_COLOR : SELECT_COLOR
  return [deco(pending ? 'deco:pending:paths' : 'deco:paths', 'path-selection',
    { groups, color, pending, whole }, { stroke: color })]
}

const wholeCache = new WeakMap()
function wholePaths(project, selection) {
  const cached = wholeCache.get(selection)
  if (cached?.project === project) return cached.items
  const index = new Map()
  for (const list of [project.roads, project.rails]) for (const f of list ?? []) index.set(f.id, f)
  const groups = []
  for (const entry of selection.entries) {
    const f = index.get(entry.id)
    if (!f) continue
    const nodes = nodeCount(f.points)
    groups.push({ points: f.points, nodes, segments: f.closed ? nodes : nodes - 1, bounds: boundsOfPath(f.points, f.closed) })
  }
  const items = batchPaths(groups, false, true)
  wholeCache.set(selection, { project, items })
  return items
}

/** 框选拖动中的"待选"高亮 */
export function pendingDecorations(project, entries, view) {
  if (entries?.paths) return batchPaths(entries.paths.groups, true)
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.id) continue
    if (entry.kind === 'station' && entry.type === 'feature') {
      out.push(...stationFeatureDecorations(project, entry, view, 'pending'))
      continue
    }
    const item = subDecoration(project, entry, view, 'pending')
    if (item) out.push(item)
  }
  return out
}

function roadFeatureDecorations(project, entry, view) {
  const feature = findFeature(project, entry.kind, entry.id)
  if (!feature || !Array.isArray(feature.points)) return []
  const scale = view.scale > 0 ? view.scale : 1
  const n = nodeCount(feature.points)
  const out = []
  const segCount = feature.closed ? n : n - 1
  for (let s = 0; s < segCount; s++) {
    const points = segmentPoints(feature.points, s)
    if (!points) continue
    out.push(
      deco(`deco:${entry.kind}:${entry.id}@s${s}`, 'casing', {
        type: 'bezier',
        points,
        closed: false,
      }, { stroke: SELECT_SOFT, width: 6, opacity: 0.9 }),
    )
  }
  for (let i = 0; i < n; i++) {
    const node = getNode(feature.points, i)
    if (!node) continue
    out.push(
      deco(`deco:${entry.kind}:${entry.id}@node${i}`, 'area', {
        type: 'polygon',
        points: circles(node.x, node.y, 3.5 / scale, 10),
        closed: true,
      }, { fill: SELECT_COLOR, stroke: WHITE, width: 1 }),
    )
  }
  return out
}

function stationFeatureDecorations(project, entry, view, tone = 'select') {
  const station = findFeature(project, 'station', entry.id)
  if (!station) return []
  const lineById = new Map((project?.transitLines ?? []).map((l) => [l?.id, l]))
  const scale = view?.scale > 0 ? view.scale : 1
  const pending = tone === 'pending'
  const prefix = pending ? 'deco:pending:station:' : 'deco:station:'
  const strokeColor = pending ? PENDING_COLOR : SELECT_COLOR
  const out = []
  for (const u of station.units ?? []) {
    const poly = buildUnitOutlinePolygon(u, lineById)
    if (Array.isArray(poly) && poly.length >= 21) {
      out.push(
        deco(`${prefix}${station.id}:${u.id}`, 'area', { type: 'polygon', points: poly, closed: true }, {
          fill: 'none',
          stroke: strokeColor,
          width: 2.2,
          dash: pending ? [5, 3] : null,
          opacity: 0.98,
        }),
      )
    }
    if (scale < 1500 && u.kind !== 'depot') {
      out.push(
        deco(`${prefix}${station.id}:${u.id}:ring`, 'area', {
          type: 'polygon',
          points: circles(u.x, u.y, 10 / scale, 20),
          closed: true,
        }, { fill: pending ? 'rgba(255,138,0,0.14)' : 'rgba(26,115,232,0.12)', stroke: strokeColor, width: 2, opacity: 0.98 }),
      )
    }
  }
  return out
}

/**
 * 选区 → 装饰层 DrawItem（要素级高亮 / 子级点段环）。
 * @param {object} project @param {object} selection @param {object} view
 * @returns {object[]}
 */
export function selectionDecorations(project, selection, view) {
  if (selection?.wholePaths) return batchPaths(selection.wholePaths.groups, false, true)
  if (selection?.paths) return batchPaths(selection.paths.groups)
  if (selection?.level === 'feature' && selection.entries.length >= 100 &&
      selection.entries.every(e => e.kind === 'road' || e.kind === 'rail')) return wholePaths(project, selection)
  const out = []
  for (const entry of selection?.entries ?? []) {
    if (!entry || !entry.id) continue
    if (entry.type !== 'feature') {
      const item = subDecoration(project, entry, view)
      if (item) out.push(item)
      continue
    }
    if (entry.kind === 'road' || entry.kind === 'rail') {
      out.push(...roadFeatureDecorations(project || {}, entry, view))
      continue
    }
    if (entry.kind === 'station') {
      out.push(...stationFeatureDecorations(project || {}, entry, view))
      continue
    }
    const feature = findFeature(project || {}, entry.kind, entry.id)
    if (!feature) continue
    if (entry.kind === 'poi' || entry.kind === 'text') {
      out.push(...anchorDecoration(entry, feature, view))
      continue
    }
    const item = featureDecoration({ kind: entry.kind, feature })
    if (item) out.push(item)
  }
  return out
}

/**
 * 框选预览矩形（屏幕 px → 世界多边形）。
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} rect
 * @param {object} view
 * @returns {object}
 */
export function boxDecoration(rect, view) {
  const a = screenToWorld(view, rect.minX, rect.minY)
  const b = screenToWorld(view, rect.maxX, rect.maxY)
  const points = []
  for (const [x, y] of [
    [a.x, a.y],
    [b.x, a.y],
    [b.x, b.y],
    [a.x, b.y],
  ]) {
    points.push(x, y, 0, x, y, x, y)
  }
  return deco('deco:box', 'area', { type: 'polygon', points, closed: true }, {
    fill: BOX_FILL,
    stroke: BOX_COLOR,
    width: 1,
    dash: [6, 4],
    opacity: 1,
  })
}

function featureOf(project, entry) {
  const arrays = { road: project?.roads, region: project?.regions, rail: project?.rails, poi: project?.pois }
  return (arrays[entry.kind] ?? []).find((feature) => feature && feature.id === entry.id) ?? null
}

function pointsOfEntry(feature, entry) {
  if (entry.kind === 'region' || entry.kind === 'poi') {
    const host = entry.kind === 'poi' ? feature.area : feature
    if (!host) return null
    if (entry.hole === undefined || entry.hole === null) {
      return (entry.ring ?? 0) === 0 ? host.points : host.pieces?.[(entry.ring ?? 0) - 1]
    }
    return host.holes?.[entry.ring ?? 0]?.[entry.hole]
  }
  return feature.points
}

/**
 * 选中节点的手柄（5 px 圆 + 连接线）。A7：多选节点全部画出，命中层只在单选时开放拖动。
 * @param {object} project @param {object} selection @param {object} view
 * @returns {object[]}
 */
export function handleDecorations(project, selection, view) {
  if (!project || !selection || selection.paths || selection.level !== 'sub') return []
  const entries = (selection.entries ?? []).filter((entry) => entry && entry.type === 'node')
  if (!entries.length) return []
  const scale = view.scale > 0 ? view.scale : 1
  const out = []
  for (const entry of entries) {
    const feature = featureOf(project, entry)
    if (!feature) continue
    const points = pointsOfEntry(feature, entry)
    const node = getNode(points, entry.node)
    if (!node) continue
    const ringKey = entry.ring === undefined ? '' : `@k${entry.ring}${entry.hole === undefined || entry.hole === null ? '' : `h${entry.hole}`}`
    drawNodeHandles(out, node, scale, `${entry.kind}:${entry.id}${ringKey}:${entry.node}`)
  }
  return out
}
