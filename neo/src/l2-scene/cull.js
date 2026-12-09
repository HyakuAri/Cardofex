/**
 * l2-scene · 视口裁剪（波次 2 · W2-1；坑 2「先裁后建」）
 *
 * ── 为什么先裁后建（第 7 章 / 坑 2）──────────────────────────────
 * 200 万节点地图里当前视口通常只占 1%–5%。必须先按 **1.7× 预渲染视口** 用空间索引
 * （`l0-spatial` 的 rbush）筛出可见要素，再交由 `build.js` 做 LOD / 端帽 / 样式 / 标注；
 * 视口外要素绝不进入 `Scene.items`，也不白算端帽和弧长。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 空间检索本身用 `l0-spatial/index`（包装 `rbush`）；本文件只做三件事：
 * 1. 计算 1.7× 预渲染世界包围盒（含屏幕余量 `padPx / scale`，防粗路边弹出）；
 * 2. 按 `Project` 对象身份缓存空间索引（结构共享下平移/缩放 0 重建成本）；
 * 3. 按原数组顺序输出可见要素（保持确定性）+ 单独处理 `basemaps`（含旋转角点包围盒）。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * `cullProject()` 返回 `stats`：`{total, visible, culled, hidden, byKind, usedIndex, ms}`。
 */

import RBush from 'rbush'
import { boundsOfPath } from '../l0-geom/bezier.js'
import { mergeBounds } from '../l0-geom/vector.js'
import { viewportWorldBounds } from '../l0-geom/view.js'
import { bboxOfElement, searchBounds } from '../l0-spatial/index.js'
import { now } from '../debug.js'

/** 1.7× 预渲染视口扩充倍率（第 7 章 / PROGRESS 波次 2） */
export const CULL_EXPAND = 1.7

/** 额外屏幕余量（CSS px）：覆盖最大道路半宽 + 描边，避免粗路在视口边缘闪现 */
export const CULL_PAD_PX = 48

/** 超过该要素总数才自动启用 rbush 空间索引（小图直扫比建树更快） */
export const INDEX_THRESHOLD = 128

const KINDS = ['roads', 'regions', 'rails', 'pois', 'texts']

function overlaps(a, b) {
  if (!a || !b) return false
  return !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY)
}

/**
 * 底图的世界包围盒（含绕中心旋转）。
 * @param {object} basemap
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function basemapBounds(basemap) {
  if (!basemap) return null
  const x = Number(basemap.x)
  const y = Number(basemap.y)
  const w = Number(basemap.worldWidth)
  const h = Number(basemap.worldHeight)
  if (!Number.isFinite(x) || !Number.isFinite(y) || !(w > 0) || !(h > 0)) return null
  const rot = Number(basemap.rotation) || 0
  if (Math.abs(rot) < 1e-9) return { minX: x, minY: y, maxX: x + w, maxY: y + h }
  const cx = x + w / 2
  const cy = y + h / 2
  const rad = (rot * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const hw = w / 2
  const hh = h / 2
  const dx = Math.abs(hw * cos) + Math.abs(hh * sin)
  const dy = Math.abs(hw * sin) + Math.abs(hh * cos)
  return { minX: cx - dx, minY: cy - dy, maxX: cx + dx, maxY: cy + dy }
}

/**
 * 1.7× 预渲染视口的世界包围盒（含额外像素余量）。
 * @param {import('./types.js').View} view
 * @param {{expand?:number, padPx?:number}} [options]
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function cullBounds(view, options = {}) {
  if (!view || !(view.scale > 0)) return null
  const vp = viewportWorldBounds(view)
  const expand = Number.isFinite(options.expand) && options.expand >= 1 ? options.expand : CULL_EXPAND
  const padPx = Number.isFinite(options.padPx) && options.padPx >= 0 ? options.padPx : CULL_PAD_PX
  const w = vp.maxX - vp.minX
  const h = vp.maxY - vp.minY
  const mx = ((expand - 1) * w) / 2 + padPx / view.scale
  const my = ((expand - 1) * h) / 2 + padPx / view.scale
  return {
    minX: vp.minX - mx,
    minY: vp.minY - my,
    maxX: vp.maxX + mx,
    maxY: vp.maxY + my,
  }
}

function cullBBoxOf(kind, el) {
  if (kind === 'regions') {
    // 地块按控制点凸包（D38 口径），确保外凸曲线鼓包不会被视口裁剪误裁
    let box = boundsOfPath(el?.points, true)
    for (const piece of el?.pieces ?? []) box = mergeBounds(box, boundsOfPath(piece, true))
    return box
  }
  if (kind === 'pois' && el?.area?.points) {
    let box = bboxOfElement(kind, el)
    box = mergeBounds(box, boundsOfPath(el.area.points, true))
    for (const piece of el.area.pieces ?? []) box = mergeBounds(box, boundsOfPath(piece, true))
    return box
  }
  return bboxOfElement(kind, el)
}

function buildCullIndex(project) {
  const items = []
  const map = new Map()
  const order = new Map()
  let seq = 0
  for (const kind of KINDS) {
    const list = Array.isArray(project?.[kind]) ? project[kind] : []
    for (const element of list) {
      if (!element?.id) continue
      const key = `${kind}:${element.id}`
      map.set(key, element)
      order.set(key, seq++)
      const box = cullBBoxOf(kind, element)
      if (box) items.push({ ...box, id: element.id, kind })
    }
  }
  const index = new RBush()
  index.load(items)
  return { index, map, order }
}

/**
 * 按 `Project` 对象身份缓存空间索引（结构共享下平移/缩放 0 重建成本）。
 * @returns {{get:(project:object)=>{index:object, map:Map<string,object>, order:Map<string,number>}, clear:()=>void, stats:()=>object}}
 */
export function createSpatialCache() {
  let cachedProject = null
  let cached = null
  let builds = 0
  let hits = 0

  function get(project) {
    if (project === cachedProject && cached) {
      hits += 1
      return cached
    }
    const t0 = now()
    const built = buildCullIndex(project)
    cachedProject = project
    cached = { ...built, buildMs: now() - t0 }
    builds += 1
    return cached
  }

  return {
    get,
    clear() {
      cachedProject = null
      cached = null
    },
    stats() {
      return { builds, hits, buildMs: cached?.buildMs ?? 0 }
    },
  }
}

/**
 * 全工程内容包围盒（适合画面 / 飞入用，取代 `fake-build.js · projectBounds`）。
 * 含道路/地块（控制点凸包）/铁路/POI/文字/底图。
 * @param {import('./types.js').Project} project
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}|null}
 */
export function projectBounds(project) {
  let box = null
  for (const r of project?.regions ?? []) {
    box = mergeBounds(box, boundsOfPath(r.points, true))
    for (const piece of r.pieces ?? []) box = mergeBounds(box, boundsOfPath(piece, true))
  }
  for (const r of project?.roads ?? []) box = mergeBounds(box, boundsOfPath(r.points, !!r.closed))
  for (const r of project?.rails ?? []) box = mergeBounds(box, boundsOfPath(r.points, !!r.closed))
  for (const p of project?.pois ?? []) {
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) {
      box = mergeBounds(box, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })
    }
  }
  for (const t of project?.texts ?? []) {
    if (Number.isFinite(t?.x) && Number.isFinite(t?.y)) {
      box = mergeBounds(box, { minX: t.x, minY: t.y, maxX: t.x, maxY: t.y })
    }
  }
  for (const bm of project?.basemaps ?? []) box = mergeBounds(box, basemapBounds(bm))
  return box
}

/**
 * 裁剪工程：只留下 `visible !== false` 且包围盒与 1.7× 视口相交的要素（保持原顺序）。
 *
 * @param {import('./types.js').Project} project
 * @param {import('./types.js').View} view
 * @param {{expand?:number, padPx?:number, cache?:ReturnType<typeof createSpatialCache>, index?:object, forceIndex?:boolean}} [options]
 * @returns {{
 *   bounds:{minX:number,minY:number,maxX:number,maxY:number}|null,
 *   roads:object[], regions:object[], rails:object[], pois:object[], texts:object[], basemaps:object[],
 *   stats:{total:number, visible:number, culled:number, hidden:number, byKind:object, usedIndex:boolean, ms:number}
 * }}
 */
export function cullProject(project, view, options = {}) {
  const t0 = now()
  const bounds = cullBounds(view, options)
  const out = { roads: [], regions: [], rails: [], pois: [], texts: [], basemaps: [] }
  const stats = {
    total: 0,
    visible: 0,
    culled: 0,
    hidden: 0,
    byKind: { roads: 0, regions: 0, rails: 0, pois: 0, texts: 0, basemaps: 0 },
    usedIndex: false,
    ms: 0,
  }
  if (!project || !bounds) {
    stats.ms = now() - t0
    return { bounds, ...out, stats }
  }

  let totalIndexedKinds = 0
  for (const kind of KINDS) {
    const list = Array.isArray(project[kind]) ? project[kind] : []
    totalIndexedKinds += list.length
  }
  const basemaps = Array.isArray(project.basemaps) ? project.basemaps : []
  stats.total = totalIndexedKinds + basemaps.length

  // 底图数量极少，直接包围盒判定
  for (const bm of basemaps) {
    if (!bm) continue
    if (bm.visible === false) {
      stats.hidden += 1
      continue
    }
    if (!overlaps(basemapBounds(bm), bounds)) {
      stats.culled += 1
      continue
    }
    out.basemaps.push(bm)
    stats.byKind.basemaps += 1
    stats.visible += 1
  }

  const useIndex = Boolean(options.index || options.forceIndex || (options.cache && totalIndexedKinds >= INDEX_THRESHOLD))
  if (useIndex) {
    stats.usedIndex = true
    let index = options.index ?? null
    let map = null
    let order = null
    if (!index && options.cache) {
      const entry = options.cache.get(project)
      index = entry.index
      map = entry.map
      order = entry.order
    }
    if (!map) {
      map = new Map()
      order = new Map()
      let seq = 0
      for (const kind of KINDS) {
        for (const el of Array.isArray(project[kind]) ? project[kind] : []) {
          if (!el?.id) continue
          const key = `${kind}:${el.id}`
          map.set(key, el)
          order.set(key, seq++)
        }
      }
    }
    const hits = searchBounds(index, bounds)
    // 按原始数组顺序排回，保证场景项序号稳定可复现
    hits.sort((a, b) => (order.get(`${a.kind}:${a.id}`) ?? 0) - (order.get(`${b.kind}:${b.id}`) ?? 0))
    const seen = new Set()
    for (const hit of hits) {
      const key = `${hit.kind}:${hit.id}`
      if (seen.has(key)) continue
      seen.add(key)
      const el = map.get(key)
      if (!el) continue
      if (el.visible === false) {
        stats.hidden += 1
        continue
      }
      out[hit.kind].push(el)
      stats.byKind[hit.kind] += 1
      stats.visible += 1
    }
    // 索引命中的可见项之外的全部视口外/隐藏项计入 culled（扣除已计入 hidden 的）
    stats.culled = Math.max(0, stats.total - stats.visible - stats.hidden)
  } else {
    for (const kind of KINDS) {
      const list = Array.isArray(project[kind]) ? project[kind] : []
      for (const el of list) {
        if (!el) continue
        if (el.visible === false) {
          stats.hidden += 1
          continue
        }
        const box = cullBBoxOf(kind, el)
        if (!overlaps(box, bounds)) {
          stats.culled += 1
          continue
        }
        out[kind].push(el)
        stats.byKind[kind] += 1
        stats.visible += 1
      }
    }
  }

  stats.ms = now() - t0
  return { bounds, ...out, stats }
}
