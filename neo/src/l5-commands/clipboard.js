/**
 * l5-commands · 全类型剪切 / 复制 / 粘贴纯函数与原子命令
 *
 * 严格遵循「所见即所得，没选到就没选到」：
 * - 道路 / 轨道：整条克隆或按连续选中段切分（切口外悬手柄归零、`spans`/`styleRanges` 区间裁剪）；
 * - 地块 / 自定义手绘 POI 范围：整要素 / 整环 / 子级部分点与边沿切口拉弦成块（≥ 3 点成块，< 3 点消失）；
 * - 街区自动填充 POI（`mode:'block'`）：仅在自身被选中时复制，落盘后自动按新位置周边道路重测防泄露；
 * - 车站 / 单站体 / 独立通道 / 整条线路：精确按粒度复制并重映射内部 `unitId`、`portAttach`、`trackAttach`；
 * - 内部 `junction` / `pin`：仅全部成员均在本次复制集合内时克隆重映射，跨出边界的旧引用自动剥离；
 * - 粘贴落盘支持道路头碰头直接合并（`mergeRoads`）、轨道接站端 `portAttach` 挂接、通道贴边并入。
 */

import { flatten } from '../l0-geom/bezier.js'
import { visualCenterOfRing } from '../l0-geom/block-trace.js'
import { roundCoord } from '../l0-geom/vector.js'
import { createIds, nextId } from '../l0-model/ids.js'
import { nodeCount } from '../l0-model/nodes.js'
import { assignHolesToBlocks, extractPathRuns, extractRingArcs } from './clipboard-slice.js'
import { dropRoadFromJunctions } from './junction.js'
import { dropRoadFromPins } from './pins.js'
import { healRailsAfterDeletingUnits } from './rail-insert.js'
export { pasteBundle, pasteBundleCommand } from './clipboard-paste.js'

const STRIDE = 7

function cloneObj(v) {
  return v ? JSON.parse(JSON.stringify(v)) : v
}

function centerOfRingPoints(points) {
  const flat = flatten(points, { closed: true, tolerance: 0.001 })
  if (flat.length < 3) return { x: roundCoord(points[0] || 0), y: roundCoord(points[1] || 0) }
  return visualCenterOfRing(flat.map((p) => [p.x, p.y]))
}

function compactRegionHost(host) {
  const out = { ...host }
  if (!Array.isArray(out.pieces) || !out.pieces.length) delete out.pieces
  if (!Array.isArray(out.holes) || !out.holes.some((l) => Array.isArray(l) && l.length)) delete out.holes
  return out
}

function addPointsToBounds(bounds, points) {
  if (!Array.isArray(points)) return
  for (let i = 0; i + STRIDE <= points.length; i += STRIDE) {
    const x = Number(points[i])
    const y = Number(points[i + 1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (x < bounds.minX) bounds.minX = x
    if (x > bounds.maxX) bounds.maxX = x
    if (y < bounds.minY) bounds.minY = y
    if (y > bounds.maxY) bounds.maxY = y
  }
}

function addPointToBounds(bounds, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return
  if (x < bounds.minX) bounds.minX = x
  if (x > bounds.maxX) bounds.maxX = x
  if (y < bounds.minY) bounds.minY = y
  if (y > bounds.maxY) bounds.maxY = y
}

function computeBundleBounds(bundle) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  for (const r of bundle.roads) addPointsToBounds(b, r.points)
  for (const r of bundle.rails) addPointsToBounds(b, r.points)
  for (const reg of bundle.regions) {
    addPointsToBounds(b, reg.points)
    for (const p of reg.pieces ?? []) addPointsToBounds(b, p)
    for (const hl of reg.holes ?? []) for (const h of hl ?? []) addPointsToBounds(b, h)
  }
  for (const st of bundle.stations) {
    for (const u of st.units ?? []) addPointToBounds(b, Number(u.x), Number(u.y))
    for (const p of st.passages ?? []) addPointsToBounds(b, p.points)
  }
  for (const p of bundle.standalonePassages) addPointsToBounds(b, p.points)
  for (const poi of bundle.pois) {
    addPointToBounds(b, Number(poi.x), Number(poi.y))
    if (poi.area?.points) addPointsToBounds(b, poi.area.points)
    for (const p of poi.area?.pieces ?? []) addPointsToBounds(b, p)
  }
  for (const t of bundle.texts) addPointToBounds(b, Number(t.x), Number(t.y))
  if (!Number.isFinite(b.minX)) return { bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, origin: { x: 0, y: 0 } }
  return {
    bounds: b,
    origin: { x: roundCoord((b.minX + b.maxX) / 2), y: roundCoord((b.minY + b.maxY) / 2) },
  }
}

/** 按选区条目归类整理（整要素 vs 子级点/段/环） */
function classifyEntries(selection) {
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  const whole = { road: new Set(), rail: new Set(), region: new Set(), station: new Set(), poi: new Set(), text: new Set() }
  const roadSegs = new Map()
  const railSegs = new Map()
  const polySub = { region: new Map(), poi: new Map() }

  const ensurePolyMap = (kind, id) => {
    const m = polySub[kind]
    if (!m.has(id)) m.set(id, { rings: [], byRing: new Map() })
    return m.get(id)
  }
  const ensureRingBucket = (rec, ring, hole) => {
    const key = `${ring}|${hole ?? ''}`
    if (!rec.byRing.has(key)) rec.byRing.set(key, { ring, hole, nodes: new Set(), segs: new Set() })
    return rec.byRing.get(key)
  }

  for (const e of entries) {
    if (!e || !e.kind || !e.id || e.type === 'virtual') continue
    if (e.type === 'feature') {
      if (whole[e.kind]) whole[e.kind].add(e.id)
      continue
    }
    if (e.kind === 'road' && e.type === 'segment' && Number.isInteger(e.seg)) {
      if (!roadSegs.has(e.id)) roadSegs.set(e.id, new Set())
      roadSegs.get(e.id).add(e.seg)
    } else if (e.kind === 'rail' && e.type === 'segment' && Number.isInteger(e.seg)) {
      if (!railSegs.has(e.id)) railSegs.set(e.id, new Set())
      railSegs.get(e.id).add(e.seg)
    } else if (e.kind === 'region' || e.kind === 'poi') {
      const rec = ensurePolyMap(e.kind, e.id)
      const ring = Number.isInteger(e.ring) ? e.ring : 0
      const hole = e.hole !== undefined && e.hole !== null ? e.hole : null
      if (e.type === 'ring') {
        rec.rings.push({ ring, hole })
      } else if (e.type === 'node' && Number.isInteger(e.node)) {
        ensureRingBucket(rec, ring, hole).nodes.add(e.node)
      } else if (e.type === 'segment' && Number.isInteger(e.seg)) {
        ensureRingBucket(rec, ring, hole).segs.add(e.seg)
      }
    }
  }
  return { whole, roadSegs, railSegs, polySub }
}

function ringPointsOfHost(host, ring, hole) {
  if (!host) return null
  if (hole !== null && hole !== undefined) return host.holes?.[ring]?.[hole] ?? null
  return ring === 0 ? host.points ?? null : host.pieces?.[ring - 1] ?? null
}

/**
 * 提取单个地块（或手绘范围 POI）的子级选区切片与原图残余。
 * @returns {{ cutBlocks:Array<{points:number[], holes:number[][]}>, cutOps:Array<object> }}
 */
function extractPolyHostSub(host, subRec) {
  const cutBlocks = []
  const cutOps = []
  const handledRingKeys = new Set()

  // ① 整环选中（副块 / 主块 / 洞环）
  for (const r of subRec.rings) {
    const key = `${r.ring}|${r.hole ?? ''}`
    if (handledRingKeys.has(key)) continue
    const pts = ringPointsOfHost(host, r.ring, r.hole)
    if (!Array.isArray(pts) || nodeCount(pts) < 3) continue
    handledRingKeys.add(key)
    const ringHoles = r.hole === null ? (Array.isArray(host.holes?.[r.ring]) ? host.holes[r.ring].map((h) => h.slice()) : []) : []
    cutBlocks.push({ points: pts.slice(), holes: ringHoles })
    cutOps.push({ type: 'remove-ring', ring: r.ring, hole: r.hole })
  }

  // ② 环上部分点 / 边（复用 region-split 切弦逻辑：≥ 3 点成块，< 3 点直接消失）
  for (const [key, bucket] of subRec.byRing) {
    if (handledRingKeys.has(key)) continue
    const pts = ringPointsOfHost(host, bucket.ring, bucket.hole)
    if (!Array.isArray(pts) || nodeCount(pts) < 3) continue
    const res = extractRingArcs(pts, bucket.nodes, bucket.segs)
    if (!res.blocks.length) continue
    if (res.full) {
      const ringHoles =
        bucket.hole === null ? (Array.isArray(host.holes?.[bucket.ring]) ? host.holes[bucket.ring].map((h) => h.slice()) : []) : []
      cutBlocks.push({ points: pts.slice(), holes: ringHoles })
      cutOps.push({ type: 'remove-ring', ring: bucket.ring, hole: bucket.hole })
      continue
    }
    const origHoles = bucket.hole === null && Array.isArray(host.holes?.[bucket.ring]) ? host.holes[bucket.ring] : []
    const allNewRings = [...res.blocks, ...res.remainders]
    const assigned = assignHolesToBlocks(allNewRings, origHoles)
    for (let i = 0; i < res.blocks.length; i++) {
      cutBlocks.push({ points: res.blocks[i], holes: assigned[i] })
    }
    const remHoles = assigned.slice(res.blocks.length)
    cutOps.push({
      type: 'replace-ring',
      ring: bucket.ring,
      hole: bucket.hole,
      remainders: res.remainders,
      remHoles,
    })
  }

  return { cutBlocks, cutOps }
}

/** 将 `cutOps` 应用回原地块/POI 的多边形宿主（供 `cutSelection` 精确挖除） */
function applyPolyCutOps(host, cutOps) {
  if (!cutOps.length) return host
  const blocks = [host.points.slice(), ...(Array.isArray(host.pieces) ? host.pieces.map((p) => p.slice()) : [])]
  const holesByRing = blocks.map((_, i) => (Array.isArray(host.holes?.[i]) ? host.holes[i].map((h) => h.slice()) : []))

  // 先处理洞（按 hole 降序）
  const holeOps = cutOps.filter((op) => op.hole !== null).sort((a, b) => b.ring - a.ring || b.hole - a.hole)
  for (const op of holeOps) {
    const list = holesByRing[op.ring]
    if (!Array.isArray(list) || op.hole >= list.length) continue
    if (op.type === 'remove-ring') {
      list.splice(op.hole, 1)
    } else if (op.type === 'replace-ring') {
      list.splice(op.hole, 1, ...op.remainders)
    }
  }

  // 再处理外环（按 ring 降序，防止下标漂移）
  const ringOps = cutOps.filter((op) => op.hole === null).sort((a, b) => b.ring - a.ring)
  for (const op of ringOps) {
    if (op.ring >= blocks.length) continue
    if (op.type === 'remove-ring') {
      blocks.splice(op.ring, 1)
      holesByRing.splice(op.ring, 1)
    } else if (op.type === 'replace-ring') {
      if (op.remainders.length) {
        blocks.splice(op.ring, 1, ...op.remainders)
        holesByRing.splice(op.ring, 1, ...op.remHoles)
      } else {
        blocks.splice(op.ring, 1)
        holesByRing.splice(op.ring, 1)
      }
    }
  }

  if (!blocks.length) return null
  return compactRegionHost({
    ...host,
    points: blocks[0],
    pieces: blocks.slice(1),
    holes: holesByRing,
  })
}

/* ============================================================
 * 对外：复制（copySelection）与剪切（cutSelection）
 * ============================================================ */

/**
 * 从当前选区提取严格「所见即所得」的剪贴板包 `ClipBundle`。
 * @param {object} project
 * @param {object} selection
 * @param {{ railSub?: { kind:'unit'|'passage', stationId:string, id:string }|null }} [options]
 */
export function copySelection(project, selection, options = {}) {
  const { whole, roadSegs, railSegs, polySub } = classifyEntries(selection)
  const railSub = options.railSub ?? null

  const bundle = {
    version: 1,
    origin: { x: 0, y: 0 },
    bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    roads: [],
    rails: [],
    regions: [],
    stations: [],
    standalonePassages: [],
    pois: [],
    texts: [],
    junctions: [],
    pins: [],
  }

  // 记录剪切回写计划，供 cutSelection 直接复用（确保复制与剪切 100% 对称）
  const cutPlan = {
    deleteWhole: { road: new Set(), rail: new Set(), region: new Set(), station: new Set(), poi: new Set(), text: new Set() },
    roadRemainders: new Map(), // origRoadId -> pieces[]
    railRemainders: new Map(), // origRailId -> pieces[]
    regionCutOps: new Map(), // origRegionId -> cutOps[]
    poiCutOps: new Map(), // origPoiId -> cutOps[]
    deleteUnit: null, // { stationId, unitId }
    deletePassage: null, // { stationId, passageId }
  }

  // 原始道路节点到剪贴板道路下标的映射（用于内部 junction/pin 重映射）
  const roadNodeMaps = new Map() // origRoadId -> Array<{ bundleIndex, map: Map<origNode, newNode> }>
  const railBundleIndexByOrig = new Map() // origRailId -> bundleRailIndex（仅整轨保留 trackAttach）
  const unitKeyToBundle = new Map() // `${origStationId}:${origUnitId}` -> { stationIdx, unitIdx }

  // 1. 道路（整条 + 子级连续段切分）
  for (const road of project?.roads ?? []) {
    if (!road || road.locked === true) continue
    if (whole.road.has(road.id)) {
      const idx = bundle.roads.length
      const copy = cloneObj(road)
      delete copy.attach
      bundle.roads.push(copy)
      const map = new Map()
      const n = nodeCount(road.points)
      for (let i = 0; i < n; i++) map.set(i, i)
      roadNodeMaps.set(road.id, [{ bundleIndex: idx, map }])
      cutPlan.deleteWhole.road.add(road.id)
      continue
    }
    const segs = roadSegs.get(road.id)
    if (!segs || !segs.size) continue
    const sliced = extractPathRuns(road, segs)
    if (!sliced.pieces.length) continue
    if (sliced.full) {
      const idx = bundle.roads.length
      const copy = cloneObj(road)
      delete copy.attach
      bundle.roads.push(copy)
      roadNodeMaps.set(road.id, [{ bundleIndex: idx, map: sliced.pieces[0].origNodeToNew }])
      cutPlan.deleteWhole.road.add(road.id)
    } else {
      const list = []
      for (const piece of sliced.pieces) {
        const idx = bundle.roads.length
        const copy = {
          ...cloneObj(road),
          points: piece.points,
          closed: false,
          spans: piece.spans,
          styleRanges: piece.styleRanges,
        }
        delete copy.attach
        bundle.roads.push(copy)
        list.push({ bundleIndex: idx, map: piece.origNodeToNew })
      }
      roadNodeMaps.set(road.id, list)
      cutPlan.roadRemainders.set(road.id, sliced.remainders)
    }
  }

  // 2. 车站 / 单站体 / 单通道
  const onlySingleStation =
    whole.station.size === 1 &&
    whole.road.size === 0 &&
    whole.rail.size === 0 &&
    whole.region.size === 0 &&
    whole.poi.size === 0 &&
    whole.text.size === 0 &&
    roadSegs.size === 0 &&
    railSegs.size === 0 &&
    polySub.region.size === 0 &&
    polySub.poi.size === 0

  for (const st of project?.stations ?? []) {
    if (!st || st.locked === true || !whole.station.has(st.id)) continue
    if (onlySingleStation && railSub?.stationId === st.id && railSub.kind === 'passage') {
      const psg = (st.passages ?? []).find((p) => p?.id === railSub.id)
      if (psg) {
        const copy = cloneObj(psg)
        delete copy.attach
        bundle.standalonePassages.push(copy)
        cutPlan.deletePassage = { stationId: st.id, passageId: psg.id }
      }
      continue
    }
    if (onlySingleStation && railSub?.stationId === st.id && railSub.kind === 'unit' && (st.units?.length ?? 0) > 1) {
      const unit = (st.units ?? []).find((u) => u?.id === railSub.id)
      if (unit) {
        const stIdx = bundle.stations.length
        const keptPassages = (st.passages ?? [])
          .filter((p) => {
            const sU = p.attach?.start?.unitId
            const eU = p.attach?.end?.unitId
            return (sU === unit.id && (!eU || eU === unit.id)) || (!sU && eU === unit.id)
          })
          .map(cloneObj)
        bundle.stations.push({
          ...cloneObj(st),
          units: [cloneObj(unit)],
          passages: keptPassages,
        })
        unitKeyToBundle.set(`${st.id}:${unit.id}`, { stationIdx: stIdx, unitIdx: 0 })
        cutPlan.deleteUnit = { stationId: st.id, unitId: unit.id }
      }
      continue
    }
    // 整站复制
    const stIdx = bundle.stations.length
    const copy = cloneObj(st)
    bundle.stations.push(copy)
    ;(st.units ?? []).forEach((u, uIdx) => {
      if (u?.id) unitKeyToBundle.set(`${st.id}:${u.id}`, { stationIdx: stIdx, unitIdx: uIdx })
    })
    cutPlan.deleteWhole.station.add(st.id)
  }

  // 3. 轨道（整条 + 子级连续段切分；按内部站体/轨道映射保留或剥离 portAttach / trackAttach）
  const rawRailsMeta = []
  for (const rail of project?.rails ?? []) {
    if (!rail || rail.locked === true) continue
    if (whole.rail.has(rail.id)) {
      const idx = bundle.rails.length
      bundle.rails.push(cloneObj(rail))
      railBundleIndexByOrig.set(rail.id, idx)
      rawRailsMeta.push({ bundleIndex: idx, orig: rail, keepsStart: true, keepsEnd: true })
      cutPlan.deleteWhole.rail.add(rail.id)
      continue
    }
    const segs = railSegs.get(rail.id)
    if (!segs || !segs.size) continue
    const sliced = extractPathRuns(rail, segs)
    if (!sliced.pieces.length) continue
    if (sliced.full) {
      const idx = bundle.rails.length
      bundle.rails.push(cloneObj(rail))
      railBundleIndexByOrig.set(rail.id, idx)
      rawRailsMeta.push({ bundleIndex: idx, orig: rail, keepsStart: true, keepsEnd: true })
      cutPlan.deleteWhole.rail.add(rail.id)
    } else {
      for (const piece of sliced.pieces) {
        const idx = bundle.rails.length
        const copy = {
          ...cloneObj(rail),
          points: piece.points,
          closed: false,
          spans: piece.spans,
        }
        delete copy.portAttach
        delete copy.trackAttach
        bundle.rails.push(copy)
        rawRailsMeta.push({ bundleIndex: idx, orig: rail, keepsStart: piece.keepsStart, keepsEnd: piece.keepsEnd })
      }
      cutPlan.railRemainders.set(rail.id, sliced.remainders)
    }
  }
  // 清洗轨道外部引用，仅保留指向本批同复制车站/轨道的内部挂接
  for (const meta of rawRailsMeta) {
    const r = bundle.rails[meta.bundleIndex]
    const origPA = meta.orig.portAttach
    if (origPA) {
      const mapEnd = (endKey, keep) => {
        if (!keep || !origPA[endKey]) return null
        const pa = origPA[endKey]
        const target = unitKeyToBundle.get(`${pa.stationId}:${pa.unitId}`)
        return target ? { ...pa, _bundleStationIdx: target.stationIdx, _bundleUnitIdx: target.unitIdx } : null
      }
      const start = mapEnd('start', meta.keepsStart)
      const end = mapEnd('end', meta.keepsEnd)
      if (start || end) r.portAttach = { start, end }
      else delete r.portAttach
    }
    const origTA = meta.orig.trackAttach
    if (origTA) {
      const mapEnd = (endKey, keep) => {
        if (!keep || !origTA[endKey]) return null
        const ta = origTA[endKey]
        const targetIdx = railBundleIndexByOrig.get(ta.railId)
        return targetIdx !== undefined ? { ...ta, _bundleRailIdx: targetIdx } : null
      }
      const start = mapEnd('start', meta.keepsStart)
      const end = mapEnd('end', meta.keepsEnd)
      if (start || end) r.trackAttach = { start, end }
      else delete r.trackAttach
    }
  }

  // 4. 地块（整地块 + 整环 + 子级部分点/边按 region-split 切弦成块）
  for (const region of project?.regions ?? []) {
    if (!region || region.locked === true) continue
    if (whole.region.has(region.id)) {
      bundle.regions.push(cloneObj(region))
      cutPlan.deleteWhole.region.add(region.id)
      continue
    }
    const subRec = polySub.region.get(region.id)
    if (!subRec) continue
    const { cutBlocks, cutOps } = extractPolyHostSub(region, subRec)
    if (!cutBlocks.length) continue
    for (const blk of cutBlocks) {
      const built = compactRegionHost({
        ...cloneObj(region),
        points: blk.points,
        pieces: [],
        holes: blk.holes.length ? [blk.holes] : [],
        name: '',
      })
      bundle.regions.push(built)
    }
    cutPlan.regionCutOps.set(region.id, cutOps)
  }

  // 5. POI（整 POI + 自定义手绘范围子级切弦成块）
  for (const poi of project?.pois ?? []) {
    if (!poi || poi.locked === true) continue
    if (whole.poi.has(poi.id)) {
      bundle.pois.push(cloneObj(poi))
      cutPlan.deleteWhole.poi.add(poi.id)
      continue
    }
    const subRec = polySub.poi.get(poi.id)
    if (!subRec || !poi.area || poi.area.mode === 'block' || !Array.isArray(poi.area.points)) continue
    const { cutBlocks, cutOps } = extractPolyHostSub(poi.area, subRec)
    if (!cutBlocks.length) continue
    for (const blk of cutBlocks) {
      const center = centerOfRingPoints(blk.points)
      const nextArea = compactRegionHost({
        ...cloneObj(poi.area),
        mode: 'draw',
        points: blk.points,
        pieces: [],
        holes: blk.holes.length ? [blk.holes] : [],
      })
      bundle.pois.push({
        ...cloneObj(poi),
        x: roundCoord(center.x),
        y: roundCoord(center.y),
        area: nextArea,
      })
    }
    cutPlan.poiCutOps.set(poi.id, cutOps)
  }

  // 6. 文字注记
  for (const text of project?.texts ?? []) {
    if (!text || text.locked === true || !whole.text.has(text.id)) continue
    bundle.texts.push(cloneObj(text))
    cutPlan.deleteWhole.text.add(text.id)
  }

  // 7. 内部路口 junctions 与图钉 pins（仅所有成员都在本次复制集合内时保留）
  const mapMemberToBundle = (m) => {
    const slices = roadNodeMaps.get(m?.road)
    if (!slices) return null
    for (const sl of slices) {
      const mapped = sl.map.get(m.node)
      if (mapped !== undefined) return { bundleRoadIdx: sl.bundleIndex, node: mapped }
    }
    return null
  }
  for (const j of project?.junctions ?? []) {
    if (!j || !Array.isArray(j.members) || j.members.length < 2) continue
    const mapped = j.members.map(mapMemberToBundle)
    if (mapped.every(Boolean)) bundle.junctions.push({ members: mapped })
  }
  for (const p of project?.pins ?? []) {
    if (!p || !Array.isArray(p.members) || p.members.length < 2) continue
    const mapped = p.members.map(mapMemberToBundle)
    if (mapped.every(Boolean)) bundle.pins.push({ members: mapped })
  }

  const count =
    bundle.roads.length +
    bundle.rails.length +
    bundle.regions.length +
    bundle.stations.length +
    bundle.standalonePassages.length +
    bundle.pois.length +
    bundle.texts.length

  if (!count) {
    return { bundle: null, cutPlan: null, count: 0, reason: '当前选区无可复制的有效要素（零散点或不足 3 点的地块片段不会复制）' }
  }

  const { bounds, origin } = computeBundleBounds(bundle)
  bundle.bounds = bounds
  bundle.origin = origin
  return { bundle, cutPlan, count, reason: null }
}

/**
 * 执行剪切（复制 + 从原项目精确挖除选中部分，1 步不可变更新）。
 */
export function cutSelection(project, selection, options = {}) {
  const copied = copySelection(project, selection, options)
  if (!copied.bundle || !copied.cutPlan) return { project, bundle: null, count: 0, reason: copied.reason }

  const plan = copied.cutPlan
  let ids = createIds(project)
  const allocId = (kind) => {
    const res = nextId(ids, kind)
    ids = res.ids
    return res.id
  }
  let next = { ...project }

  // 1. 道路：删除整路 + 切片残余回写
  if (plan.deleteWhole.road.size || plan.roadRemainders.size) {
    const nextRoads = []
    for (const road of project.roads ?? []) {
      if (!road) continue
      if (plan.deleteWhole.road.has(road.id)) {
        next = dropRoadFromJunctions(dropRoadFromPins(next, road.id), road.id)
        continue
      }
      if (plan.roadRemainders.has(road.id)) {
        const rems = plan.roadRemainders.get(road.id)
        next = dropRoadFromJunctions(dropRoadFromPins(next, road.id), road.id)
        rems.forEach((piece, i) => {
          const id = i === 0 ? road.id : allocId('road')
          nextRoads.push({
            ...cloneObj(road),
            id,
            points: piece.points,
            closed: false,
            spans: piece.spans,
            styleRanges: piece.styleRanges,
          })
        })
        continue
      }
      nextRoads.push(road)
    }
    next = { ...next, roads: nextRoads }
  }

  // 2. 轨道：删除整轨 + 切片残余回写
  if (plan.deleteWhole.rail.size || plan.railRemainders.size) {
    const nextRails = []
    for (const rail of project.rails ?? []) {
      if (!rail) continue
      if (plan.deleteWhole.rail.has(rail.id)) continue
      if (plan.railRemainders.has(rail.id)) {
        const rems = plan.railRemainders.get(rail.id)
        rems.forEach((piece, i) => {
          const id = i === 0 ? rail.id : allocId('rail')
          const built = { ...cloneObj(rail), id, points: piece.points, closed: false, spans: piece.spans }
          if (!piece.keepsStart) {
            if (built.portAttach) built.portAttach.start = null
            if (built.trackAttach) built.trackAttach.start = null
          }
          if (!piece.keepsEnd) {
            if (built.portAttach) built.portAttach.end = null
            if (built.trackAttach) built.trackAttach.end = null
          }
          if (built.portAttach && !built.portAttach.start && !built.portAttach.end) delete built.portAttach
          if (built.trackAttach && !built.trackAttach.start && !built.trackAttach.end) delete built.trackAttach
          nextRails.push(built)
        })
        continue
      }
      nextRails.push(rail)
    }
    next = { ...next, rails: nextRails }
  }

  // 3. 车站 / 单站体 / 单通道
  const deletedUnitIds = new Set()
  if (plan.deleteWhole.station.size) {
    for (const st of project.stations ?? []) {
      if (st && plan.deleteWhole.station.has(st.id)) {
        for (const u of st.units ?? []) if (u?.id) deletedUnitIds.add(u.id)
      }
    }
    next = { ...next, stations: (next.stations ?? []).filter((s) => s && !plan.deleteWhole.station.has(s.id)) }
  }
  if (plan.deleteUnit) {
    deletedUnitIds.add(plan.deleteUnit.unitId)
    next = {
      ...next,
      stations: (next.stations ?? [])
        .map((st) => {
          if (!st || st.id !== plan.deleteUnit.stationId) return st
          const units = (st.units ?? []).filter((u) => u?.id !== plan.deleteUnit.unitId)
          const passages = (st.passages ?? []).filter(
            (p) => p?.attach?.start?.unitId !== plan.deleteUnit.unitId && p?.attach?.end?.unitId !== plan.deleteUnit.unitId,
          )
          return units.length ? { ...st, units, passages } : null
        })
        .filter(Boolean),
    }
  }
  if (plan.deletePassage) {
    next = {
      ...next,
      stations: (next.stations ?? []).map((st) =>
        st && st.id === plan.deletePassage.stationId
          ? { ...st, passages: (st.passages ?? []).filter((p) => p?.id !== plan.deletePassage.passageId) }
          : st,
      ),
    }
  }
  if (deletedUnitIds.size) {
    next = healRailsAfterDeletingUnits(next, deletedUnitIds)
  }

  // 4. 地块：整删 + 切弦挖除残余
  if (plan.deleteWhole.region.size || plan.regionCutOps.size) {
    const nextRegions = []
    for (const region of project.regions ?? []) {
      if (!region) continue
      if (plan.deleteWhole.region.has(region.id)) continue
      if (plan.regionCutOps.has(region.id)) {
        const rem = applyPolyCutOps(region, plan.regionCutOps.get(region.id))
        if (rem) nextRegions.push(rem)
        continue
      }
      nextRegions.push(region)
    }
    next = { ...next, regions: nextRegions }
  }

  // 5. POI：整删 + 自定义手绘范围切弦挖除残余
  if (plan.deleteWhole.poi.size || plan.poiCutOps.size) {
    const nextPois = []
    for (const poi of project.pois ?? []) {
      if (!poi) continue
      if (plan.deleteWhole.poi.has(poi.id)) continue
      if (plan.poiCutOps.has(poi.id) && poi.area) {
        const rem = applyPolyCutOps(poi.area, plan.poiCutOps.get(poi.id))
        const updated = { ...poi }
        if (rem) updated.area = { ...rem, mode: 'draw' }
        else delete updated.area
        nextPois.push(updated)
        continue
      }
      nextPois.push(poi)
    }
    next = { ...next, pois: nextPois }
  }

  // 6. 文字注记
  if (plan.deleteWhole.text.size) {
    next = { ...next, texts: (next.texts ?? []).filter((t) => t && !plan.deleteWhole.text.has(t.id)) }
  }

  return { project: next, bundle: copied.bundle, count: copied.count, reason: null }
}

export function cutSelectionCommand(selection, options = {}) {
  let meta = null
  return {
    id: 'clipboard.cut',
    label: '剪切',
    apply(project) {
      meta = cutSelection(project, selection, options)
      return meta.project
    },
    result: () => meta,
  }
}
