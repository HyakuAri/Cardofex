/**
 * l0-geom · 测量计算、双制式比例尺与底图 1px→m 校准（纯函数，无 DOM / 无副作用）
 *
 * 约定：
 * - 世界坐标单位默认为 km（配合 `crs.scale`，默认 1 世界单位 = 1 km = 1000 m）；
 * - 贝塞尔弧长使用 `l0-geom/bezier.js` 的 Gauss-Legendre 积分（1 mm 精度）；
 * - 连续线测算按 2D 节点坐标建无向图（忽略 `level` / `z`），要求单连通且全顶点度 ≤ 2；
 * - 底图校准基于底图局部原图像素距离 → `1 px = realMeters / pixelDist` 映射，只改底图尺寸，绝不动地图节点。
 */

import { arcLength, flatten, pointsLength, segmentAt, segmentCount } from './bezier.js'
import { roundCoord } from './vector.js'

export const METERS_PER_KM = 1000
export const METERS_PER_FOOT = 0.3048
export const METERS_PER_MILE = 1609.344
export const SQM_PER_HA = 10000
export const SQM_PER_SQKM = 1_000_000
export const SQM_PER_SQFT = METERS_PER_FOOT * METERS_PER_FOOT
export const SQM_PER_ACRE = 4046.8564224
export const SQM_PER_SQMI = METERS_PER_MILE * METERS_PER_MILE

/** 连续路径端点合并容差（km）：1 cm */
const CHAIN_SNAP_KM = 1e-5

/* ── 单位换算与格式化 ────────────────────────────────────── */

/**
 * 将用户输入距离换算为米（非法返回 0）。
 * @param {number|string} value
 * @param {'m'|'km'|'ft'|'mi'} unit
 * @returns {number}
 */
export function toMeters(value, unit = 'm') {
  const v = Number(value)
  if (!Number.isFinite(v) || v <= 0) return 0
  switch (unit) {
    case 'km':
      return v * METERS_PER_KM
    case 'ft':
      return v * METERS_PER_FOOT
    case 'mi':
      return v * METERS_PER_MILE
    case 'm':
    default:
      return v
  }
}

function fmtNum(v, maxDecimals = 2) {
  if (!Number.isFinite(v)) return '0'
  const factor = 10 ** maxDecimals
  const rounded = Math.round(v * factor) / factor
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(maxDecimals).replace(/\.?0+$/, '')
}

/** 格式化公制长度（输入为真实 km） */
export function formatLengthMetric(km) {
  const m = Math.max(0, Number(km) || 0) * METERS_PER_KM
  if (m < 1000) return `${fmtNum(m, m < 10 ? 2 : m < 100 ? 1 : 0)} m`
  const k = m / METERS_PER_KM
  return `${fmtNum(k, k < 10 ? 3 : k < 100 ? 2 : 1)} km`
}

/** 格式化英制长度（输入为真实 km） */
export function formatLengthImperial(km) {
  const m = Math.max(0, Number(km) || 0) * METERS_PER_KM
  const miles = m / METERS_PER_MILE
  if (miles < 0.25) {
    const ft = m / METERS_PER_FOOT
    return `${fmtNum(ft, ft < 10 ? 1 : 0)} ft`
  }
  return `${fmtNum(miles, miles < 10 ? 2 : 1)} mi`
}

/** 格式化公制面积（输入为真实 km²） */
export function formatAreaMetric(sqKm) {
  const sqm = Math.max(0, Number(sqKm) || 0) * SQM_PER_SQKM
  if (sqm < SQM_PER_HA) return `${fmtNum(sqm, sqm < 100 ? 1 : 0)} m²`
  if (sqm < SQM_PER_SQKM) return `${fmtNum(sqm / SQM_PER_HA, 2)} ha`
  return `${fmtNum(sqm / SQM_PER_SQKM, sqm / SQM_PER_SQKM < 10 ? 3 : 2)} km²`
}

/** 格式化英制面积（输入为真实 km²） */
export function formatAreaImperial(sqKm) {
  const sqm = Math.max(0, Number(sqKm) || 0) * SQM_PER_SQKM
  const sqmi = sqm / SQM_PER_SQMI
  if (sqmi >= 0.25) return `${fmtNum(sqmi, sqmi < 10 ? 2 : 1)} mi²`
  const acres = sqm / SQM_PER_ACRE
  if (acres >= 0.25) return `${fmtNum(acres, acres < 10 ? 2 : 1)} ac`
  return `${fmtNum(sqm / SQM_PER_SQFT, 0)} ft²`
}

/**
 * 方位角（0° = 正北 / -Y，90° = 正东 / +X，顺时针 [0, 360)）。
 * @param {{x:number, y:number}} a
 * @param {{x:number, y:number}} b
 * @returns {number}
 */
export function bearingDeg(a, b) {
  const dx = (b?.x ?? 0) - (a?.x ?? 0)
  const dy = (b?.y ?? 0) - (a?.y ?? 0)
  if (Math.hypot(dx, dy) < 1e-12) return 0
  const deg = (Math.atan2(dx, -dy) * 180) / Math.PI
  return ((deg % 360) + 360) % 360
}

/* ── 双制式比例尺（上公制 m/km，下英制 ft/mi）───────────────── */

function niceStepLE(maxVal) {
  if (!(maxVal > 0) || !Number.isFinite(maxVal)) return 1
  const exp = Math.floor(Math.log10(maxVal))
  const pow = 10 ** exp
  const norm = maxVal / pow
  if (norm >= 5) return 5 * pow
  if (norm >= 2) return 2 * pow
  return pow
}

function formatScaleMetricTick(meters) {
  if (meters >= 1000) return `${fmtNum(meters / 1000, 2)} km`
  return `${fmtNum(meters, 2)} m`
}

function formatScaleImperialTick(meters) {
  const miles = meters / METERS_PER_MILE
  if (miles >= 0.25) return `${fmtNum(miles, 2)} mi`
  return `${fmtNum(meters / METERS_PER_FOOT, 1)} ft`
}

/**
 * 计算一条共用主线上的双制式比例尺刻度（上凸公制，下凸英制）。
 * @param {number} scalePxPerKm `view.scale`（px per world unit）
 * @param {number} [crsScale=1] 每世界单位对应 km（默认 1）
 * @param {number} [maxPx=168] 单条比例尺最大像素宽
 * @returns {{
 *   metric: { px:number, meters:number, label:string, midLabel:string },
 *   imperial: { px:number, meters:number, label:string, midLabel:string },
 *   totalPx: number,
 * }}
 */
export function computeDualScalebar(scalePxPerKm, crsScale = 1, maxPx = 168) {
  const s = Number.isFinite(scalePxPerKm) && scalePxPerKm > 0 ? scalePxPerKm : 200
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  const pxPerMeter = s / (METERS_PER_KM * crs)
  const maxMeters = maxPx / pxPerMeter

  // 公制：直接按米取 1 / 2 / 5 步长
  const metricMeters = niceStepLE(maxMeters)
  const metricPx = metricMeters * pxPerMeter

  // 英制：≥ 0.25 mi 用英里步长，否则用英尺步长
  const maxMiles = maxMeters / METERS_PER_MILE
  let imperialMeters
  if (maxMiles >= 0.5) {
    imperialMeters = niceStepLE(maxMiles) * METERS_PER_MILE
  } else if (maxMiles >= 0.25) {
    imperialMeters = 0.25 * METERS_PER_MILE
  } else {
    const maxFeet = maxMeters / METERS_PER_FOOT
    imperialMeters = niceStepLE(maxFeet) * METERS_PER_FOOT
  }
  const imperialPx = imperialMeters * pxPerMeter

  return {
    metric: {
      px: metricPx,
      meters: metricMeters,
      label: formatScaleMetricTick(metricMeters),
      midLabel: formatScaleMetricTick(metricMeters / 2),
    },
    imperial: {
      px: imperialPx,
      meters: imperialMeters,
      label: formatScaleImperialTick(imperialMeters),
      midLabel: formatScaleImperialTick(imperialMeters / 2),
    },
    totalPx: Math.max(metricPx, imperialPx),
  }
}

/* ── 底图 1px→m 映射校准（主画布纯几何，绝不改地图节点）──── */

/**
 * 世界坐标 → 底图原图像素坐标 `(px, py)`（原点为原图左上角，考虑旋转与缩放）。
 * 若缺少自然尺寸，返回 `null`。
 */
export function worldToBasemapPixel(bm, wx, wy) {
  if (!bm || !(bm.worldWidth > 0) || !(bm.worldHeight > 0)) return null
  const nw = bm.naturalWidth > 0 ? bm.naturalWidth : bm.worldWidth * METERS_PER_KM
  const nh = bm.naturalHeight > 0 ? bm.naturalHeight : bm.worldHeight * METERS_PER_KM
  const cx = (Number(bm.x) || 0) + bm.worldWidth / 2
  const cy = (Number(bm.y) || 0) + bm.worldHeight / 2
  const rad = -(((Number(bm.rotation) || 0) * Math.PI) / 180)
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const dx = wx - cx
  const dy = wy - cy
  // 旋转回底图未旋转局部坐标（原点在中心）
  const lx = dx * cos - dy * sin
  const ly = dx * sin + dy * cos
  const u = lx / bm.worldWidth + 0.5
  const v = ly / bm.worldHeight + 0.5
  return { x: u * nw, y: v * nh, u, v }
}

/** 底图原图像素坐标 `(px, py)` → 世界坐标 `(wx, wy)` */
export function basemapPixelToWorld(bm, px, py) {
  if (!bm || !(bm.worldWidth > 0) || !(bm.worldHeight > 0)) return null
  const nw = bm.naturalWidth > 0 ? bm.naturalWidth : bm.worldWidth * METERS_PER_KM
  const nh = bm.naturalHeight > 0 ? bm.naturalHeight : bm.worldHeight * METERS_PER_KM
  const u = px / nw
  const v = py / nh
  const lx = (u - 0.5) * bm.worldWidth
  const ly = (v - 0.5) * bm.worldHeight
  const rad = ((Number(bm.rotation) || 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const cx = (Number(bm.x) || 0) + bm.worldWidth / 2
  const cy = (Number(bm.y) || 0) + bm.worldHeight / 2
  return {
    x: cx + lx * cos - ly * sin,
    y: cy + lx * sin + ly * cos,
  }
}

/** 读取底图当前每像素对应多少米（`1 px = ? m`） */
export function basemapMetersPerPixel(bm, crsScale = 1) {
  if (!bm || !(bm.worldWidth > 0)) return 0
  const nw = bm.naturalWidth > 0 ? bm.naturalWidth : 0
  if (!(nw > 0)) return 0
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  return (bm.worldWidth * METERS_PER_KM * crs) / nw
}

/**
 * 主画布两点定距校准：
 * 将两点映射到原图像素算出 `pixelDist`，得到 `metersPerPixel = realMeters / pixelDist`，
 * 仅更新该底图的 `worldWidth / worldHeight` 并锚定两点中点在原世界位置不动。
 *
 * @param {object} bm
 * @param {{x:number, y:number}} worldA
 * @param {{x:number, y:number}} worldB
 * @param {number} realMeters
 * @param {number} [crsScale=1]
 */
export function calibrateBasemapByPoints(bm, worldA, worldB, realMeters, crsScale = 1) {
  if (!bm || !worldA || !worldB || !(realMeters > 0)) return null
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  const nw = bm.naturalWidth > 0 ? bm.naturalWidth : bm.worldWidth * METERS_PER_KM
  const nh = bm.naturalHeight > 0 ? bm.naturalHeight : bm.worldHeight * METERS_PER_KM
  if (!(nw > 0) || !(nh > 0)) return null

  const pA = worldToBasemapPixel(bm, worldA.x, worldA.y)
  const pB = worldToBasemapPixel(bm, worldB.x, worldB.y)
  if (!pA || !pB) return null

  const pixelDist = Math.hypot(pB.x - pA.x, pB.y - pA.y)
  if (!(pixelDist > 1e-6)) return null

  const metersPerPixel = realMeters / pixelDist
  const newW = (nw * metersPerPixel) / (METERS_PER_KM * crs)
  const newH = (nh * metersPerPixel) / (METERS_PER_KM * crs)
  if (!(newW > 0) || !(newH > 0) || !Number.isFinite(newW) || !Number.isFinite(newH)) return null

  // 锚定 A/B 中点：使校准前后中点留在同一世界位置
  const midU = (pA.u + pB.u) / 2
  const midV = (pA.v + pB.v) / 2
  const midWorldX = (worldA.x + worldB.x) / 2
  const midWorldY = (worldA.y + worldB.y) / 2
  const rad = ((Number(bm.rotation) || 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const lx = (midU - 0.5) * newW
  const ly = (midV - 0.5) * newH
  const newCx = midWorldX - (lx * cos - ly * sin)
  const newCy = midWorldY - (lx * sin + ly * cos)

  return {
    x: roundCoord(newCx - newW / 2),
    y: roundCoord(newCy - newH / 2),
    worldWidth: roundCoord(newW),
    worldHeight: roundCoord(newH),
    pixelDist,
    metersPerPixel,
  }
}

/* ── 手绘折线 / 多边形测算 ────────────────────────────────── */

/** 多边形有符号面积（鞋带公式，输入 `[{x,y}]`） */
export function polygonSignedArea(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

/** 手绘折线测距明细 */
export function measurePolylinePoints(pts, crsScale = 1) {
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  if (!Array.isArray(pts) || pts.length < 2) {
    return { totalKm: 0, segments: [], pointCount: Array.isArray(pts) ? pts.length : 0 }
  }
  const segments = []
  let totalKm = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const lengthKm = Math.hypot(b.x - a.x, b.y - a.y) * crs
    totalKm += lengthKm
    segments.push({ index: i, lengthKm, bearing: bearingDeg(a, b) })
  }
  return { totalKm, segments, pointCount: pts.length }
}

/** 手绘多边形测面积与周长明细 */
export function measurePolygonPoints(pts, crsScale = 1) {
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  if (!Array.isArray(pts) || pts.length < 2) {
    return { areaSqKm: 0, perimeterKm: 0, segments: [], pointCount: Array.isArray(pts) ? pts.length : 0 }
  }
  const segments = []
  let perimeterKm = 0
  const n = pts.length
  const edgeCount = n >= 3 ? n : n - 1
  for (let i = 0; i < edgeCount; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    const lengthKm = Math.hypot(b.x - a.x, b.y - a.y) * crs
    perimeterKm += lengthKm
    segments.push({ index: i, lengthKm, bearing: bearingDeg(a, b) })
  }
  const areaSqKm = n >= 3 ? Math.abs(polygonSignedArea(pts)) * crs * crs : 0
  return { areaSqKm, perimeterKm, segments, pointCount: n }
}

/* ── 选中要素自动测算（连续道路 / 轨道 / 线路 / 地块 / POI 范围） */

function ringMetrics(points, crsScale = 1) {
  if (!Array.isArray(points) || points.length < 21) return { areaSqKm: 0, perimeterKm: 0 }
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  const flat = flatten(points, { closed: true, tolerance: 1e-4 })
  const areaSqKm = Math.abs(polygonSignedArea(flat)) * crs * crs
  const perimeterKm = pointsLength(points, true) * crs
  return { areaSqKm, perimeterKm }
}

/**
 * 校验一组线段是否构成**单一连通、无分叉**的连续路径（按 2D 坐标匹配，忽略 `level` / `z`）。
 * @param {Array<{ax:number, ay:number, bx:number, by:number, lengthKm:number, featureId:string}>} segments
 */
export function measurePolylineChain(segments) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return { valid: false, reason: 'empty', message: '无有效路段' }
  }
  const keyOf = (x, y) => `${Math.round(x / CHAIN_SNAP_KM)},${Math.round(y / CHAIN_SNAP_KM)}`
  const adj = new Map()
  const addAdj = (k, next) => {
    let list = adj.get(k)
    if (!list) {
      list = []
      adj.set(k, list)
    }
    list.push(next)
  }

  let totalKm = 0
  const featureIds = new Set()
  for (const seg of segments) {
    if (!(seg.lengthKm > 0)) continue
    totalKm += seg.lengthKm
    if (seg.featureId) featureIds.add(seg.featureId)
    const ka = keyOf(seg.ax, seg.ay)
    const kb = keyOf(seg.bx, seg.by)
    if (ka === kb) {
      // 自环单段（极罕见）：自身度数 +2
      addAdj(ka, ka)
      addAdj(ka, ka)
    } else {
      addAdj(ka, kb)
      addAdj(kb, ka)
    }
  }

  if (adj.size === 0) {
    return { valid: false, reason: 'empty', message: '无有效路段' }
  }

  // 检查是否分叉（任一顶点度数 > 2）
  let allDegTwo = true
  for (const neighbors of adj.values()) {
    if (neighbors.length > 2) {
      return {
        valid: false,
        reason: 'branch',
        message: '选区存在分叉',
        rawTotalKm: totalKm,
        segmentCount: segments.length,
        featureCount: featureIds.size,
      }
    }
    if (neighbors.length !== 2) allDegTwo = false
  }

  // 检查单连通（BFS 从首个顶点遍历）
  const startKey = adj.keys().next().value
  const visited = new Set([startKey])
  const queue = [startKey]
  while (queue.length) {
    const cur = queue.shift()
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt)
        queue.push(nxt)
      }
    }
  }
  if (visited.size !== adj.size) {
    return {
      valid: false,
      reason: 'disconnected',
      message: '选区不连续',
      rawTotalKm: totalKm,
      segmentCount: segments.length,
      featureCount: featureIds.size,
    }
  }

  return {
    valid: true,
    closed: allDegTwo,
    lengthKm: totalKm,
    segmentCount: segments.length,
    featureCount: featureIds.size,
  }
}

function extractLinearSegments(feature, segIndices, crsScale = 1) {
  const crs = Number.isFinite(crsScale) && crsScale > 0 ? crsScale : 1
  const closed = Boolean(feature?.closed)
  const count = segmentCount(feature?.points, closed)
  const indices = segIndices ? [...new Set(segIndices)].filter((i) => Number.isInteger(i) && i >= 0 && i < count) : Array.from({ length: count }, (_, i) => i)
  const out = []
  for (const idx of indices) {
    const seg = segmentAt(feature.points, idx, closed)
    if (!seg) continue
    out.push({
      ax: seg.p0.x,
      ay: seg.p0.y,
      bx: seg.p3.x,
      by: seg.p3.y,
      lengthKm: arcLength(seg) * crs,
      featureId: feature.id,
      segIndex: idx,
    })
  }
  return out
}

/**
 * 测算当前选区或当前查看的逻辑线路。
 * @param {object} project
 * @param {object} selection
 * @param {object|null} [inspectedLine]
 */
export function measureSelection(project, selection, inspectedLine = null) {
  const crs = Number.isFinite(project?.crs?.scale) && project.crs.scale > 0 ? project.crs.scale : 1
  const entries = Array.isArray(selection?.entries) ? selection.entries : []

  // 若无画布选区但右侧正在查看逻辑线路，则统计该逻辑线路里程
  if (!entries.length) {
    if (inspectedLine?.id) {
      const rails = (project?.rails ?? []).filter((r) => r && r.lineId === inspectedLine.id)
      if (!rails.length) {
        return { kind: 'line', valid: false, title: inspectedLine.name || inspectedLine.id, message: '该线路暂无轨道段' }
      }
      const segs = []
      for (const r of rails) segs.push(...extractLinearSegments(r, null, crs))
      const chain = measurePolylineChain(segs)
      const totalKm = chain.valid ? chain.lengthKm : (chain.rawTotalKm ?? 0)
      return {
        kind: 'line',
        valid: true,
        continuous: chain.valid,
        branchNote: chain.valid ? (chain.closed ? '闭环线路' : '连续单线') : chain.reason === 'branch' ? '含支线或渡线' : '分段不连续',
        title: inspectedLine.name || inspectedLine.id,
        lengthKm: totalKm,
        segmentCount: segs.length,
        featureCount: rails.length,
      }
    }
    return { kind: 'empty', valid: false, message: '未选中要素' }
  }

  const kinds = new Set(entries.map((e) => e?.kind).filter(Boolean))
  if (kinds.size > 1) {
    return { kind: 'mixed', valid: false, reason: 'mixed', message: '选区包含多种要素' }
  }
  const kind = [...kinds][0]

  // 1. 道路 / 轨道（连续长度，忽略 level，禁分叉）
  if (kind === 'road' || kind === 'rail') {
    const list = kind === 'road' ? (project?.roads ?? []) : (project?.rails ?? [])
    const byId = new Map(list.map((f) => [f.id, f]))
    const segsByFeature = new Map()
    const wholeIds = new Set()
    for (const e of entries) {
      if (!e?.id || !byId.has(e.id)) continue
      if (selection.level === 'sub' && e.type === 'segment' && Number.isInteger(e.seg)) {
        const arr = segsByFeature.get(e.id) ?? []
        arr.push(e.seg)
        segsByFeature.set(e.id, arr)
      } else if (selection.level === 'feature') {
        wholeIds.add(e.id)
      }
    }
    if (selection.level === 'sub' && segsByFeature.size === 0) {
      return { kind, valid: false, reason: 'nodes-only', message: '请选中要素或连续路段' }
    }
    const segs = []
    for (const id of wholeIds) segs.push(...extractLinearSegments(byId.get(id), null, crs))
    for (const [id, idxs] of segsByFeature) {
      if (wholeIds.has(id)) continue
      segs.push(...extractLinearSegments(byId.get(id), idxs, crs))
    }
    const chain = measurePolylineChain(segs)
    return {
      kind,
      label: kind === 'road' ? '道路' : '轨道',
      ...chain,
    }
  }

  // 2. 地块（精确净面积 + 外周长 + 洞周长）
  if (kind === 'region') {
    const ids = [...new Set(entries.map((e) => e?.id).filter(Boolean))]
    const regs = (project?.regions ?? []).filter((r) => r && ids.includes(r.id))
    if (!regs.length) return { kind: 'region', valid: false, message: '未找到地块' }
    let areaSqKm = 0
    let outerPerimeterKm = 0
    let holePerimeterKm = 0
    let pieceCount = 0
    let holeCount = 0
    for (const reg of regs) {
      const rings = [reg.points, ...(reg.pieces ?? [])]
      for (const ring of rings) {
        const m = ringMetrics(ring, crs)
        areaSqKm += m.areaSqKm
        outerPerimeterKm += m.perimeterKm
        pieceCount += 1
      }
      for (const hList of reg.holes ?? []) {
        for (const hole of hList ?? []) {
          const m = ringMetrics(hole, crs)
          areaSqKm -= m.areaSqKm
          holePerimeterKm += m.perimeterKm
          holeCount += 1
        }
      }
    }
    areaSqKm = Math.max(0, areaSqKm)
    return {
      kind: 'region',
      valid: true,
      count: regs.length,
      pieceCount,
      holeCount,
      areaSqKm,
      outerPerimeterKm,
      holePerimeterKm,
      perimeterKm: outerPerimeterKm + holePerimeterKm,
    }
  }

  // 3. POI（若带范围块 `poi.area`，显示面积与周长）
  if (kind === 'poi') {
    const ids = [...new Set(entries.map((e) => e?.id).filter(Boolean))]
    const pois = (project?.pois ?? []).filter((p) => p && ids.includes(p.id))
    const withArea = pois.filter((p) => Array.isArray(p.area?.points) && p.area.points.length >= 21)
    if (!withArea.length) {
      return { kind: 'poi', valid: false, reason: 'no-area', message: '所选 POI 无地块范围' }
    }
    let areaSqKm = 0
    let perimeterKm = 0
    for (const p of withArea) {
      const m = ringMetrics(p.area.points, crs)
      areaSqKm += m.areaSqKm
      perimeterKm += m.perimeterKm
    }
    return {
      kind: 'poi',
      valid: true,
      count: withArea.length,
      totalSelected: pois.length,
      areaSqKm,
      perimeterKm,
    }
  }

  return { kind, valid: false, reason: 'unsupported', message: '当前选区不支持长度或面积测算' }
}
