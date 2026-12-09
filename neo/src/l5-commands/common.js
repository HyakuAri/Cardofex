/**
 * l5-commands · 通用命令（移动 / 删除；规范 §6.1 多选共用位移、§10.0 删除范围）
 *
 * 命令 = **纯函数**：`apply(project) → project`（第 4.4 节）。不改入参、不碰 store、
 * 不读 DOM；没有可改的东西时**返回同一个对象**，让 store 判成"无变化"、不落历史。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 没有可复用的库：这是"按要素类别平移 / 删除"的领域语义（道路要连手柄一起搬、
 * 区域要连 pieces / holes 一起搬、POI 只动锚点）。immutable 库只解决复制，
 * 解决不了"手柄是绝对坐标"这条。全部是纯算术，测试成本低。
 *
 * ── 边界 ────────────────────────────────────────────────────────
 * - E-3 只做**要素级**移动与删除；节点拖动的 `moveNodes` 是同一批的补充（选区可以是子级）。
 * - 删除**不做**引用清理：D12 明确"`attach` 引用的路被删除后不算错，按无 attach 处理"；
 *   `spans` / `styleRanges` 随要素一起消失。
 * - 锁定要素不参与移动（规范 §6.4），但**可以删除**（Shift+Del，§10.0）。
 */

import { healRailsAfterDeletingUnits } from './rail-insert.js'

/** 节点 stride（第 4.6 节） */
const STRIDE = 7

/* ============================================================
 * 平移原语
 * ============================================================ */

function shiftPoints(points, dx, dy) {
  if (!Array.isArray(points) || points.length < STRIDE) return points
  const out = points.slice()
  for (let i = 0; i + STRIDE <= out.length; i += STRIDE) {
    out[i] += dx
    out[i + 1] += dy
    // 手柄是**绝对坐标**，必须一起搬，否则形状会变
    out[i + 3] += dx
    out[i + 4] += dy
    out[i + 5] += dx
    out[i + 6] += dy
  }
  return out
}

function shiftRingList(rings, dx, dy) {
  if (!Array.isArray(rings)) return rings
  return rings.map((ring) => shiftPoints(ring, dx, dy))
}

function moveFeature(feature, kind, dx, dy) {
  if (!feature || feature.locked === true) return null
  if (kind === 'road' || kind === 'rail') {
    if (!Array.isArray(feature.points)) return null
    return { ...feature, points: shiftPoints(feature.points, dx, dy) }
  }
  if (kind === 'region') {
    return {
      ...feature,
      points: shiftPoints(feature.points, dx, dy),
      pieces: Array.isArray(feature.pieces) ? feature.pieces.map((piece) => shiftPoints(piece, dx, dy)) : feature.pieces,
      holes: Array.isArray(feature.holes) ? feature.holes.map((list) => shiftRingList(list, dx, dy)) : feature.holes,
    }
  }
  if (kind === 'station') {
    return {
      ...feature,
      units: Array.isArray(feature.units)
        ? feature.units.map((u) => ({ ...u, x: (Number(u.x) || 0) + dx, y: (Number(u.y) || 0) + dy }))
        : feature.units,
      passages: Array.isArray(feature.passages)
        ? feature.passages.map((p) => ({ ...p, points: shiftPoints(p.points, dx, dy) }))
        : feature.passages,
    }
  }
  if (kind === 'poi') {
    const next = { ...feature, x: (Number(feature.x) || 0) + dx, y: (Number(feature.y) || 0) + dy }
    if (feature.area && feature.area.mode !== 'block' && Array.isArray(feature.area.points) && feature.area.points.length >= 21) {
      next.area = {
        ...feature.area,
        points: shiftPoints(feature.area.points, dx, dy),
        ...(Array.isArray(feature.area.pieces) ? { pieces: feature.area.pieces.map((p) => shiftPoints(p, dx, dy)) } : {}),
        ...(Array.isArray(feature.area.holes) ? { holes: feature.area.holes.map((list) => shiftRingList(list, dx, dy)) } : {}),
      }
    }
    return next
  }
  if (kind === 'text' || kind === 'basemap') {
    return { ...feature, x: (Number(feature.x) || 0) + dx, y: (Number(feature.y) || 0) + dy }
  }
  return null
}

/* ============================================================
 * 移动要素
 * ============================================================ */

/**
 * 按要素 id 平移一批要素（多选共用同一个世界位移，规范 §6.1）。
 * 锁定要素自动跳过；没有命中 / 全部锁定时返回**入参本身**。
 *
 * @param {object} project
 * @param {Iterable<string>} ids
 * @param {number} dx 世界 km
 * @param {number} dy
 * @returns {object}
 */
export function moveFeatures(project, ids, dx, dy) {
  if (!project || (!dx && !dy)) return project
  const wanted = new Set(ids ?? [])
  if (!wanted.size) return project

  let changed = false
  const mapList = (list, kind) => {
    if (!Array.isArray(list)) return list
    let touched = false
    const next = list.map((feature) => {
      if (!feature || !wanted.has(feature.id)) return feature
      const moved = moveFeature(feature, kind, dx, dy)
      if (!moved) return feature
      touched = true
      return moved
    })
    if (touched) changed = true
    return touched ? next : list
  }

  const next = {
    ...project,
    roads: mapList(project.roads, 'road'),
    regions: mapList(project.regions, 'region'),
    rails: mapList(project.rails, 'rail'),
    stations: mapList(project.stations, 'station'),
    pois: mapList(project.pois, 'poi'),
    texts: mapList(project.texts, 'text'),
    basemaps: mapList(project.basemaps, 'basemap'),
  }
  return changed ? next : project
}

/* ============================================================
 * 移动节点（子级拖动）
 * ============================================================ */

function blocksOf(region) {
  return [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
}

/** 某个节点条目指向的 stride-7 数组（区域 / 自定义 POI 范围要区分块 / 洞） */
function targetPointsOf(feature, kind, entry) {
  if (kind === 'road' || kind === 'rail') return feature.points
  const polyHost = kind === 'region' ? feature : kind === 'poi' && feature?.area?.mode !== 'block' ? feature.area : null
  if (polyHost) {
    const blocks = blocksOf(polyHost)
    const points = blocks[entry.ring ?? 0]
    if (entry.hole === undefined || entry.hole === null) return points
    const holes = Array.isArray(polyHost.holes) ? polyHost.holes[entry.ring ?? 0] : null
    return Array.isArray(holes) ? holes[entry.hole] : null
  }
  return null
}

function shiftNodeAt(points, index, dx, dy) {
  if (!Array.isArray(points) || !Number.isInteger(index)) return null
  const b = index * STRIDE
  if (b < 0 || b + STRIDE > points.length) return null
  const out = points.slice()
  out[b] += dx
  out[b + 1] += dy
  out[b + 3] += dx
  out[b + 4] += dy
  out[b + 5] += dx
  out[b + 6] += dy
  return out
}

function replacePoints(feature, kind, entry, nextPoints) {
  if (!nextPoints) return null
  if (kind === 'road' || kind === 'rail') return { ...feature, points: nextPoints }
  if (kind !== 'region' && kind !== 'poi') return null
  const host = kind === 'poi' ? feature?.area : feature
  if (!host || (kind === 'poi' && host.mode === 'block')) return null
  const nextHost = { ...host }
  const ringIdx = entry.ring ?? 0
  if (entry.hole === undefined || entry.hole === null) {
    const pieces = Array.isArray(host.pieces) ? host.pieces.slice() : host.pieces
    if (ringIdx === 0) nextHost.points = nextPoints
    else if (Array.isArray(pieces)) pieces[ringIdx - 1] = nextPoints
    nextHost.pieces = pieces
  } else {
    const holes = Array.isArray(host.holes) ? host.holes.slice() : []
    const list = Array.isArray(holes[ringIdx]) ? holes[ringIdx].slice() : []
    list[entry.hole] = nextPoints
    holes[ringIdx] = list
    nextHost.holes = holes
  }
  return kind === 'poi' ? { ...feature, area: nextHost } : nextHost
}

/**
 * 平移选中的节点（子级拖动）。条目形状同 `l4-hit/selection` 的节点条目：
 * `{kind, id, node, ring?, hole?}`；共享节点组由调用方展开后一起传进来。
 *
 * 同一条路上的多个节点会**累积**到同一次替换（不会互相覆盖）。
 *
 * @param {object} project
 * @param {object[]} entries 节点条目（可含共享组）
 * @param {number} dx @param {number} dy
 * @returns {object}
 */
export function moveNodes(project, entries, dx, dy) {
  if (!project || (!dx && !dy) || !Array.isArray(entries) || !entries.length) return project

  /** id → {kind, updates:[entry]}（保持首次出现顺序；同节点重复列出只搬一次） */
  const byFeature = new Map()
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || !entry.id || !Number.isInteger(entry.node)) continue
    const address = `${entry.kind}:${entry.id}:${entry.ring ?? ''}:${entry.hole ?? ''}:${entry.node}`
    if (seen.has(address)) continue
    seen.add(address)
    const key = `${entry.kind}:${entry.id}`
    let bucket = byFeature.get(key)
    if (!bucket) byFeature.set(key, (bucket = { kind: entry.kind, id: entry.id, updates: [] }))
    bucket.updates.push(entry)
  }
  if (!byFeature.size) return project

  const arrays = {
    road: project.roads,
    rail: project.rails,
    region: project.regions,
    poi: project.pois,
  }
  let changed = false
  const nextArrays = { ...arrays }

  for (const bucket of byFeature.values()) {
    // 注意：读 nextArrays 而不是 arrays —— 同一数组里多条要素要**累积**修改
    const list = nextArrays[bucket.kind]
    if (!Array.isArray(list)) continue
    const index = list.findIndex((feature) => feature && feature.id === bucket.id)
    if (index < 0) continue
    if (list[index].locked === true) continue

    let working = list[index]
    let touched = false
    for (const entry of bucket.updates) {
      const points = targetPointsOf(working, bucket.kind, entry)
      if (!Array.isArray(points)) continue
      const shifted = shiftNodeAt(points, entry.node, dx, dy)
      if (!shifted) continue
      const replaced = replacePoints(working, bucket.kind, entry, shifted)
      if (!replaced) continue
      working = replaced
      touched = true
    }
    if (!touched) continue

    const nextList = list.slice()
    nextList[index] = working
    nextArrays[bucket.kind] = nextList
    changed = true
  }

  if (!changed) return project
  return { ...project, roads: nextArrays.road, rails: nextArrays.rail, regions: nextArrays.region, pois: nextArrays.poi }
}

/* ============================================================
 * 移动线段（2026-12-04 验收：段拖动只搬这一段 + 它两端的点）
 * ============================================================ */

/**
 * 平移选中的**线段**：只有这一段（以及它的两个端点）走，相邻段被拉长/压短。
 *
 * 几何口径（B1 修订）：
 * - 节点位置：被选中段的两个端点都跟着走（`-` 连着左右两个 `。`）；
 * - 把手：把手是**段自己的**控制点 —— `节点 k` 的 `out` 属于段 `k`，`in` 属于段 `k-1`，
 *   所以只搬"属于被选段"的那一侧，另一侧不动 → 相邻段自然变成 `/` 和 `\`；
 * - 同一节点被两个相邻选中段共用时，位置只搬一次（位移相同）；
 * - 闭合路的最后一段是 `n-1 → 0`；
 * - **E-5**：地块的"环上的边"同一条口径（`kind:'region'` + `ring` / `hole`；环恒闭合）。
 *
 * @param {object} project
 * @param {Array<{id:string, segment:number, kind?:string, ring?:number, hole?:number|null}>} items
 * @param {number} dx @param {number} dy
 */
export function moveSegments(project, items, dx, dy, options = {}) {
  if (!project || (!dx && !dy) || !Array.isArray(items) || !items.length) return project
  const roadItems = items.filter((item) => item && item.kind !== 'region' && item.kind !== 'rail' && item.kind !== 'poi')
  const railItems = items.filter((item) => item && item.kind === 'rail')
  const regionItems = items.filter((item) => item && item.kind === 'region')
  const poiItems = items.filter((item) => item && item.kind === 'poi')
  let next = project
  if (roadItems.length) next = movePathSegments(next, 'roads', roadItems, dx, dy, options)
  if (railItems.length) next = movePathSegments(next, 'rails', railItems, dx, dy, options)
  if (regionItems.length) next = moveRegionSegments(next, regionItems, dx, dy, options)
  if (poiItems.length) next = movePolyHostSegments(next, 'pois', 'poi', poiItems, dx, dy, options)
  return next
}

/** 一条路或轨道上的若干段（闭合线的最后一段是 `n-1 → 0`） */
function movePathSegments(project, prop, items, dx, dy, options = {}) {
  const byId = new Map()
  for (const item of items) {
    if (!item || !item.id || !Number.isInteger(item.segment)) continue
    if (!byId.has(item.id)) byId.set(item.id, new Set())
    byId.get(item.id).add(item.segment)
  }
  if (!byId.size) return project

  let changed = false
  const list = (project[prop] ?? []).map((feat) => {
    if (!feat || feat.locked === true || !Array.isArray(feat.points)) return feat
    const wanted = byId.get(feat.id)
    if (!wanted) return feat
    const n = Math.floor(feat.points.length / STRIDE)
    if (n < 2) return feat
    const last = feat.closed ? n - 1 : n - 2
    const segments = [...wanted].filter((s) => Number.isInteger(s) && s >= 0 && s <= last)
    if (!segments.length) return feat
    const out = shiftRingSegments(feat.points, segments, n, dx, dy, options)
    changed = true
    return { ...feat, points: out }
  })
  return changed ? { ...project, [prop]: list } : project
}

/** 地块或自定义手绘 POI 的环上若干段（环恒闭合，`seg` 与节点下标同域） */
function moveRegionSegments(project, items, dx, dy, options = {}) {
  return movePolyHostSegments(project, 'regions', 'region', items, dx, dy, options)
}

function movePolyHostSegments(project, prop, kind, items, dx, dy, options = {}) {
  const byRing = new Map()
  for (const item of items) {
    if (!item || !item.id || !Number.isInteger(item.segment)) continue
    const key = `${item.id}|${item.ring ?? 0}|${item.hole ?? ''}`
    let bucket = byRing.get(key)
    if (!bucket) byRing.set(key, (bucket = { id: item.id, ring: item.ring ?? 0, hole: item.hole ?? null, segs: new Set() }))
    bucket.segs.add(item.segment)
  }
  if (!byRing.size) return project

  let changed = false
  const nextList = (project[prop] ?? []).map((feat) => {
    if (!feat || feat.locked === true) return feat
    let working = feat
    for (const bucket of byRing.values()) {
      if (bucket.id !== feat.id) continue
      const points = targetPointsOf(working, kind, bucket)
      if (!Array.isArray(points)) continue
      const n = Math.floor(points.length / STRIDE)
      if (n < 3) continue
      const segments = [...bucket.segs].filter((s) => Number.isInteger(s) && s >= 0 && s < n)
      if (!segments.length) continue
      const moved = shiftRingSegments(points, segments, n, dx, dy, options)
      const replaced = replacePoints(working, kind, bucket, moved)
      if (!replaced) continue
      working = replaced
      changed = true
    }
    return working
  })
  return changed ? { ...project, [prop]: nextList } : project
}

/**
 * 段位移的公共算术：
 * - 默认（`options.symmetric !== false`）：被选段两端点的**两侧手柄（in & out）同步平移**，
 *   保持节点原有平滑连续性或角点属性，避免对侧手柄留原地扭出尖/钝折角；
 * - 取消对称（`options.symmetric === false`，拖动中按住 Alt）：只搬属于被选段那一侧的手柄。
 * @param {number[]} points stride 7
 * @param {number[]} segments 段下标（环 / 闭合路：`s → (s+1) % n`）
 * @param {number} n 节点数
 * @param {number} dx @param {number} dy
 * @param {{symmetric?:boolean}} [options]
 */
function shiftRingSegments(points, segments, n, dx, dy, options = {}) {
  const picked = new Set(segments)
  const symmetric = options?.symmetric !== false
  const out = points.slice()
  const movedNodes = new Set()
  for (const s of picked) {
    movedNodes.add(s % n)
    movedNodes.add((s + 1) % n)
  }
  for (const k of movedNodes) {
    const b = k * STRIDE
    out[b] += dx
    out[b + 1] += dy
    if (symmetric || picked.has((k - 1 + n) % n)) {
      out[b + 3] += dx
      out[b + 4] += dy
    }
    if (symmetric || picked.has(k)) {
      out[b + 5] += dx
      out[b + 6] += dy
    }
  }
  return out
}

/**
 * @param {Array<{id:string, segment:number}>} items @param {number} dx @param {number} dy
 * @param {{symmetric?:boolean}} [options]
 */
export function moveSegmentsCommand(items, dx, dy, options = {}) {
  return {
    id: 'common.move-segments',
    label: `移动 ${items?.length ?? 0} 段`,
    apply: (project) => moveSegments(project, items, dx, dy, options),
  }
}

/* ============================================================
 * 删除
 * ============================================================ */

/**
 * 删除要素（§10.0 的 Shift+Del：整条要素，无视粒度）。
 * 不做引用清理（D12：attach 指向已删的路时按"无 attach"处理）。
 * @param {object} project @param {Iterable<string>} ids
 * @returns {object}
 */
export function deleteFeatures(project, ids) {
  const drop = new Set(ids ?? [])
  if (!project || !drop.size) return project
  let changed = false
  const filterList = (list) => {
    if (!Array.isArray(list)) return list
    const hit = list.some((feature) => feature && drop.has(feature.id))
    if (!hit) return list // 没命中就保留原数组（结构共享）
    changed = true
    return list.filter((feature) => !(feature && drop.has(feature.id)))
  }
  const deletedUnits = []
  for (const st of project.stations ?? []) {
    if (st && drop.has(st.id)) deletedUnits.push(...(st.units ?? []))
  }
  const next = {
    ...project,
    roads: filterList(project.roads),
    regions: filterList(project.regions),
    rails: filterList(project.rails),
    stations: filterList(project.stations),
    pois: filterList(project.pois),
    texts: filterList(project.texts),
    basemaps: filterList(project.basemaps),
  }
  if (!changed) return project
  return deletedUnits.length ? healRailsAfterDeletingUnits(next, deletedUnits) : next
}

/* ============================================================
 * 命令对象（给 store.dispatch 用）
 * ============================================================ */

/**
 * @param {string[]} ids @param {number} dx @param {number} dy
 * @returns {{id:string, label:string, apply:(project:object)=>object}}
 */
export function moveFeaturesCommand(ids, dx, dy) {
  return { id: 'common.move', label: `移动 ${ids?.length ?? 0} 个要素`, apply: (project) => moveFeatures(project, ids, dx, dy) }
}

/**
 * @param {object[]} entries 节点条目 @param {number} dx @param {number} dy
 */
export function moveNodesCommand(entries, dx, dy) {
  return { id: 'common.move-nodes', label: `移动 ${entries?.length ?? 0} 个节点`, apply: (project) => moveNodes(project, entries, dx, dy) }
}

/**
 * @param {string[]} ids
 */
export function deleteFeaturesCommand(ids) {
  return { id: 'common.delete', label: `删除 ${ids?.length ?? 0} 个要素`, apply: (project) => deleteFeatures(project, ids) }
}
