/**
 * l1-derive · 路口面填充（决策 D15.2 / D52：共享节点 + 同层虚拟交叉 + 同层自交 + 四档取色）
 *
 * ── 绘制层序（D52）────────────────────────────────────────────────
 * 同物理 `level` 内：`junctionCasing (1) < casing (2) < surface (3) < junctionSurface (4)`。
 * - `junctionSurface` 盖在同层所有 `surface` 之上：低等级支路（白色）跨高等级分离主干道（橙色）时，
 *   橙色路口盖子完整盖住白路穿越段与隔离带空洞，绝不露出白色方洞；
 * - 外层排序键仍是物理 `level`，所以 `level 0` 的路口盖子严格压在 `level 1` 高架桥之下。
 *
 * ── 覆盖场景 ──────────────────────────────────────────────────────
 * 1. 同层共享节点路口（十字 / T / Y / 分离路对接）；
 * 2. 同层未物化虚拟交叉（两条未共享节点的同层路在段中相交，或一条路端搭在另一条路段中）；
 * 3. 同层单路自交（如 Ctrl+Z 回退自交拆分后，一笔画五角星的 5 个自交点仍带路口盖子）；
 * 4. 跨层立交（`levelA !== levelB`）严格零路口面。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * 返回 `{ junctions, stats: { nodes, virtuals, emitted, arms } }`。
 */

import { segmentAt, segmentCount, tangentAt } from '../l0-geom/bezier.js'
import { intersectSegments, pathBounds, segmentBounds, selfIntersectSegment } from '../l0-geom/intersect.js'
import { roundCoord } from '../l0-geom/vector.js'
import { tierOfCategory } from '../l0-model/catalog.js'
import { nodeCount } from '../l0-model/nodes.js'
import { resolveAttachOffset } from '../l1-profile/attach.js'
import { expandSection } from '../l1-profile/section.js'
import { baseStyle as resolveBaseRoadStyle, resolveStyleAt } from '../l1-style/resolve.js'
import { edgeWidth, scaledSectionWidths } from '../l1-style/width.js'

const STRIDE = 7
const EPS = 1e-12
const TAU = Math.PI * 2
const END_TOL = 1e-4
const MERGE_TOL = 1e-4

function levelAtSegment(road, segIndex) {
  const base = Number.isFinite(road?.level) ? Math.trunc(road.level) : 0
  const spans = Array.isArray(road?.spans) ? road.spans : null
  if (!spans || !spans.length) return base
  let lv = base
  for (const sp of spans) {
    if (!sp) continue
    if (segIndex >= Number(sp.from) && segIndex <= Number(sp.to) && Number.isFinite(sp.level)) {
      lv = Math.trunc(sp.level)
    }
  }
  return lv
}

/** 计算给定段 (segIndex) 对应的解析样式、断面半宽（世界 km）与分幅标记 */
function segmentMetrics(road, segIndex, view, baseCache) {
  const hasRanges = Array.isArray(road.styleRanges) && road.styleRanges.length > 0
  const style = hasRanges ? resolveStyleAt(road, segIndex) ?? baseCache.style : baseCache.style
  if (!hasRanges) return baseCache
  const section = expandSection({
    width: style.width,
    step: style.step,
    count: style.lanes.count,
    divided: style.lanes.divided,
    separator: style.lanes.separator,
    left: style.lanes.left,
    right: style.lanes.right,
  })
  const px = scaledSectionWidths(section, view)
  const scale = view.scale
  return {
    style,
    divided: section.divided,
    totalPx: px.total,
    halfL: (section.divided ? px.cwL + px.sep / 2 : px.total / 2) / scale,
    halfR: (section.divided ? px.cwR + px.sep / 2 : px.total / 2) / scale,
  }
}

function makeBaseCache(road, view) {
  const style = resolveBaseRoadStyle(road)
  const section = expandSection({
    width: style.width,
    step: style.step,
    count: style.lanes.count,
    divided: style.lanes.divided,
    separator: style.lanes.separator,
    left: style.lanes.left,
    right: style.lanes.right,
  })
  const px = scaledSectionWidths(section, view)
  const scale = view.scale
  return {
    style,
    divided: section.divided,
    totalPx: px.total,
    halfL: (section.divided ? px.cwL + px.sep / 2 : px.total / 2) / scale,
    halfR: (section.divided ? px.cwR + px.sep / 2 : px.total / 2) / scale,
  }
}

/** 沿段在参数 t 处的出射单位切向量（forward=true 指向 t 增大方向） */
function unitTangentAt(seg, t, forward) {
  const tan = tangentAt(seg, t)
  let tx = forward ? tan.x : -tan.x
  let ty = forward ? tan.y : -tan.y
  let len = Math.hypot(tx, ty)
  if (!(len > 1e-9)) {
    const a = forward ? seg.p0 : seg.p3
    const b = forward ? seg.p3 : seg.p0
    tx = b.x - a.x
    ty = b.y - a.y
    len = Math.hypot(tx, ty)
  }
  if (!(len > 1e-9)) return null
  return { tx: tx / len, ty: ty / len, angle: Math.atan2(ty, tx) }
}

/** 计算从 nodeIdx 沿段出发的出射臂信息 */
function armFromNode(road, nodeIdx, forward) {
  const n = nodeCount(road.points)
  const closed = !!road.closed
  let segIndex
  if (forward) {
    if (!closed && nodeIdx >= n - 1) return null
    segIndex = nodeIdx
  } else {
    if (!closed && nodeIdx <= 0) return null
    segIndex = (nodeIdx - 1 + n) % n
  }
  const seg = segmentAt(road.points, segIndex, closed)
  if (!seg) return null
  const dir = unitTangentAt(seg, forward ? 0 : 1, forward)
  if (!dir) return null
  return { ...dir, segIndex, level: levelAtSegment(road, segIndex) }
}

/** 两条带方向射线 (pA + u·tA) 与 (pB + v·tB) 求交 */
function intersectLines(pA, tA, pB, tB) {
  const den = tA.x * tB.y - tA.y * tB.x
  if (Math.abs(den) <= EPS) return null
  const dx = pB.x - pA.x
  const dy = pB.y - pA.y
  const u = (dx * tB.y - dy * tB.x) / den
  const v = (dx * tA.y - dy * tA.x) / den
  return { x: pA.x + u * tA.x, y: pA.y + u * tA.y, u, v }
}

function pushRingPoint(out, x, y) {
  const n = out.length
  if (n >= STRIDE && Math.hypot(x - out[n - STRIDE], y - out[n - STRIDE + 1]) <= 1e-9) return
  out.push(x, y, 0, x, y, x, y)
}

/**
 * 由按 `angle` 升序排列的出射臂，生成闭合路口多边形（stride 7）。
 * 两遍法：先算所有凸夹角交点与各臂延伸距离，再把 180° 平角（T 口横路背面）
 * 严格沿横路远边对齐到两侧交点延伸处，既不凸出横路远边，又完整盖住分离带。
 */
function buildJunctionRing(cx, cy, arms, pad) {
  const m = arms.length
  if (m < 2) return null

  const sectors = new Array(m)
  const reachL = new Array(m).fill(0)
  const reachR = new Array(m).fill(0)

  // Pass 1：计算凸夹角交点并记录各臂两侧延伸距离
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m
    const a = arms[i]
    const b = arms[j]
    let gap = b.angle - a.angle
    if (gap <= 0) gap += TAU

    // 世界 y 向下坐标中，angle 顺时针递增：
    // A 与 B 之间的扇区位于 A 的右手侧 nR(A)=(-ty, tx) 与 B 的左手侧 nL(B)=(ty, -tx)
    const rA = a.halfR + pad
    const lB = b.halfL + pad
    const pA = { x: cx - a.ty * rA, y: cy + a.tx * rA }
    const pB = { x: cx + b.ty * lB, y: cy - b.tx * lB }
    // 收紧锐角斜交延伸上限，防止 10°–25° 匝道合流甩出超长尖块盖坏主路外沿
    const maxReach = Math.max(rA, lB) * 1.65

    if (gap < Math.PI - 0.12) {
      const hit = intersectLines(pA, { x: a.tx, y: a.ty }, pB, { x: b.tx, y: b.ty })
      if (hit && hit.u >= -1e-6 && hit.v >= -1e-6 && hit.u <= maxReach && hit.v <= maxReach) {
        reachR[i] = Math.max(reachR[i], hit.u)
        reachL[j] = Math.max(reachL[j], hit.v)
        sectors[i] = { kind: 'convex', pts: [{ x: hit.x, y: hit.y }] }
      } else {
        const reach = Math.min(maxReach, Math.max(rA, lB) * 1.15)
        reachR[i] = Math.max(reachR[i], reach)
        reachL[j] = Math.max(reachL[j], reach)
        sectors[i] = {
          kind: 'convex',
          pts: [
            { x: pA.x + a.tx * reach, y: pA.y + a.ty * reach },
            { x: pB.x + b.tx * reach, y: pB.y + b.ty * reach },
          ],
        }
      }
    } else if (gap <= Math.PI + 0.12) {
      sectors[i] = { kind: 'flat', i, j, a, b, pA, pB, rA, lB }
    } else {
      const rad = Math.max(rA, lB)
      const ang0 = Math.atan2(pA.y - cy, pA.x - cx)
      let sweep = Math.atan2(pB.y - cy, pB.x - cx) - ang0
      if (sweep <= 0) sweep += TAU
      const steps = Math.max(2, Math.ceil(sweep / 0.45))
      const pts = []
      for (let k = 0; k <= steps; k++) {
        const ang = ang0 + (sweep * k) / steps
        pts.push({ x: cx + Math.cos(ang) * rad, y: cy + Math.sin(ang) * rad })
      }
      sectors[i] = { kind: 'reflex', pts }
    }
  }

  // Pass 2：展开 180° 平角扇区（沿横路远边对齐两侧交点延伸距离，零凸出、完整矩形）
  const ring = []
  for (const sec of sectors) {
    if (sec.kind === 'flat') {
      const uA = Math.max(0, reachL[sec.i])
      const uB = Math.max(0, reachR[sec.j])
      const fallback = uA === 0 && uB === 0 ? Math.max(sec.rA, sec.lB) * 0.25 : 0
      const dA = uA || fallback
      const dB = uB || fallback
      pushRingPoint(ring, sec.pA.x + sec.a.tx * dA, sec.pA.y + sec.a.ty * dA)
      pushRingPoint(ring, sec.pB.x + sec.b.tx * dB, sec.pB.y + sec.b.ty * dB)
    } else {
      for (const pt of sec.pts) pushRingPoint(ring, pt.x, pt.y)
    }
  }

  if (ring.length >= 2 * STRIDE) {
    const last = ring.length - STRIDE
    if (Math.hypot(ring[last] - ring[0], ring[last + 1] - ring[1]) <= 1e-9) {
      ring.length -= STRIDE
    }
  }
  return ring.length >= 3 * STRIDE ? ring : null
}

/** 四档取色胜者比较（D15.2：tier 高赢 → 总宽大赢 → id 小赢） */
function betterMember(a, b) {
  if (!b) return true
  if (a.tier !== b.tier) return a.tier > b.tier
  if (Math.abs(a.totalPx - b.totalPx) > 1e-6) return a.totalPx > b.totalPx
  return String(a.id) < String(b.id)
}

function registerRoadMember(bucket, road, tier, metrics) {
  const prev = bucket.roads.get(road.id)
  const cand = {
    id: road.id,
    tier,
    totalPx: metrics.totalPx,
    fill: metrics.style.fill,
    stroke: metrics.style.stroke,
  }
  if (!prev || betterMember(cand, prev)) bucket.roads.set(road.id, cand)
  if (metrics.divided) bucket.hasDivided = true
}

/** O(1) 粗网格索引的桶表：按 MERGE_TOL 建 3×3 邻格查找，避免 O(V²) */
function createBucketIndex() {
  const buckets = new Map()
  const grid = new Map()
  const cellSize = MERGE_TOL * 2
  const cellKey = (level, cx, cy) => `${level}|${cx}|${cy}`

  function findOrCreate(x, y, level) {
    const qx = roundCoord(x)
    const qy = roundCoord(y)
    const exactKey = `${qx}|${qy}|${level}`
    const exact = buckets.get(exactKey)
    if (exact) return exact

    const gx = Math.floor(x / cellSize)
    const gy = Math.floor(y / cellSize)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(cellKey(level, gx + dx, gy + dy))
        if (!list) continue
        for (const b of list) {
          if (Math.hypot(b.cx - x, b.cy - y) <= MERGE_TOL) return b
        }
      }
    }

    const bucket = {
      key: exactKey,
      cx: x,
      cy: y,
      level,
      zSum: 0,
      zCount: 0,
      roads: new Map(),
      arms: [],
      hasDivided: false,
      isVirtual: false,
      isSelfCrossing: false,
      nodeRoads: new Set(),
      segHits: new Set(),
    }
    buckets.set(exactKey, bucket)
    const ck = cellKey(level, gx, gy)
    let list = grid.get(ck)
    if (!list) {
      list = []
      grid.set(ck, list)
    }
    list.push(bucket)
    return bucket
  }

  return { buckets, findOrCreate }
}

function addVirtualArmsForHit(bucket, meta, segInfo, t) {
  const hitTag = `${meta.road.id}|${segInfo.index}|${Math.round(t * 1000)}`
  if (bucket.segHits.has(hitTag)) return
  // 若该路在桶坐标处已由真实节点贡献过出射臂，且命中就在端点附近，不再重复添加
  if (bucket.nodeRoads.has(meta.road.id) && (t <= END_TOL || t >= 1 - END_TOL)) return
  bucket.segHits.add(hitTag)

  const metrics = segmentMetrics(meta.road, segInfo.index, meta.view, meta.baseCache)
  const z = Number.isFinite(segInfo.zMid) ? segInfo.zMid : 0
  if (t < 1 - END_TOL) {
    const dir = unitTangentAt(segInfo.seg, t, true)
    if (dir) bucket.arms.push({ ...dir, segIndex: segInfo.index, level: segInfo.level, halfL: metrics.halfL, halfR: metrics.halfR })
  }
  if (t > END_TOL) {
    const dir = unitTangentAt(segInfo.seg, t, false)
    if (dir) bucket.arms.push({ ...dir, segIndex: segInfo.index, level: segInfo.level, halfL: metrics.halfR, halfR: metrics.halfL })
  }
  bucket.zSum += z
  bucket.zCount += 1
  registerRoadMember(bucket, meta.road, meta.tier, metrics)
}

/**
 * 收集可见道路上的全部同 level 路口填充面（共享节点 + 同层虚拟交叉 + 同层自交）。
 *
 * @param {Array<object>} roads 可见道路列表
 * @param {{scale:number}} view
 * @param {{edgePx?:number}} [options]
 * @returns {{
 *   junctions: Array<{key:string, cx:number, cy:number, level:number, z:number, tier:number,
 *                     fill:string, stroke:string, casingRing:number[], surfaceRing:number[],
 *                     roadIds:string[], armCount:number, virtual:boolean}>,
 *   stats: {nodes:number, virtuals:number, emitted:number, arms:number}
 * }}
 */
export function collectJunctionFills(roads, view, options = {}) {
  const stats = { nodes: 0, virtuals: 0, emitted: 0, arms: 0 }
  if (!Array.isArray(roads) || roads.length < 1 || !view || !(view.scale > 0)) {
    return { junctions: [], stats }
  }
  const edgePx = Number.isFinite(options.edgePx) ? options.edgePx : edgeWidth(view)
  const edgeWorld = edgePx / view.scale

  const bucketIndex = createBucketIndex()
  const buckets = bucketIndex.buckets
  const metas = []
  const roadById = options.roadById instanceof Map ? options.roadById : new Map(roads.map((r) => [r?.id, r]))
  /** 记录已成功侧边接入目标车行道的单行端点，防止步骤 ② 虚拟扫描在主路中线误造跨隔离带白块 */
  const attachedEnds = new Map()
  /** 按物理 level 分组的段列表，供扫描线 O(K log K) 找同层交叉 */
  const segsByLevel = new Map()

  // ① 收集共享节点桶，同时按 level 汇集段供扫描线复用
  for (let rIdx = 0; rIdx < roads.length; rIdx++) {
    const road = roads[rIdx]
    if (!road || !road.id || road.visible === false || !Array.isArray(road.points)) continue
    const n = nodeCount(road.points)
    if (n < 2) continue
    const tier = tierOfCategory(road.category)
    const baseCache = makeBaseCache(road, view)
    const bounds = pathBounds(road.points)
    const closed = !!road.closed
    const segCount = segmentCount(road.points, closed)
    const segs = []
    const meta = { road, roadIdx: rIdx, tier, baseCache, bounds, segs, segCount, closed, view }
    for (let s = 0; s < segCount; s++) {
      const seg = segmentAt(road.points, s, closed)
      if (!seg) continue
      const z0 = Number.isFinite(road.points[s * STRIDE + 2]) ? road.points[s * STRIDE + 2] : 0
      const z1 = Number.isFinite(road.points[((s + 1) % n) * STRIDE + 2]) ? road.points[((s + 1) % n) * STRIDE + 2] : 0
      const sb = segmentBounds(seg)
      const lv = levelAtSegment(road, s)
      const segInfo = { index: s, seg, bounds: sb, level: lv, zMid: (z0 + z1) / 2, meta }
      segs.push(segInfo)
      let lvList = segsByLevel.get(lv)
      if (!lvList) {
        lvList = []
        segsByLevel.set(lv, lvList)
      }
      lvList.push(segInfo)
    }
    metas.push(meta)

    for (let i = 0; i < n; i++) {
      const b = i * STRIDE
      const x = road.points[b]
      const y = road.points[b + 1]
      const z = Number.isFinite(road.points[b + 2]) ? road.points[b + 2] : 0
      const fwd = armFromNode(road, i, true)
      const bwd = armFromNode(road, i, false)
      const localArms = []
      if (fwd) {
        const m = segmentMetrics(road, fwd.segIndex, view, baseCache)
        localArms.push({ arm: { ...fwd, halfL: m.halfL, halfR: m.halfR }, metrics: m })
      }
      if (bwd) {
        const m = segmentMetrics(road, bwd.segIndex, view, baseCache)
        // 反向离开节点时，左右半宽互换
        localArms.push({ arm: { ...bwd, halfL: m.halfR, halfR: m.halfL }, metrics: m })
      }
      if (!localArms.length) continue

      for (const { arm, metrics } of localArms) {
        // D12.6：单行道侧边接头（attach.start / attach.end）落在目标分离路的单侧车行道，
        // 绝不混入中线桶去填实隔离带；而是在单侧车行道处独立生成单幅路口盖子。
        const endName = !closed && i === 0 && road.attach?.start ? 'start' : !closed && i === n - 1 && road.attach?.end ? 'end' : null
        const att = endName ? resolveAttachOffset(road, endName, roadById, view) : null
        if (att) {
          attachedEnds.set(`${road.id}|${endName}`, att.targetRoad.id)
          const targetLv = levelAtSegment(att.targetRoad, att.targetSeg)
          if (targetLv === arm.level) {
            const sideBucket = bucketIndex.findOrCreate(att.visualX, att.visualY, arm.level)
            sideBucket.zSum += z
            sideBucket.zCount += 1
            sideBucket.arms.push(arm)
            sideBucket.nodeRoads.add(road.id)
            registerRoadMember(sideBucket, road, tier, metrics)
            // 仅补上目标单幅车行道真实存在的方向臂（若落在主路尽头端点，绝不凭空补反向假臂）
            if (!sideBucket.nodeRoads.has(att.targetRoad.id)) {
              const halfCw = att.cwWorld / 2
              const tBase = makeBaseCache(att.targetRoad, view)
              const tMetrics = segmentMetrics(att.targetRoad, att.targetSeg, view, tBase)
              if (!att.atEnd) {
                sideBucket.arms.push({
                  tx: att.tx,
                  ty: att.ty,
                  angle: Math.atan2(att.ty, att.tx),
                  segIndex: att.targetSeg,
                  level: targetLv,
                  halfL: halfCw,
                  halfR: halfCw,
                })
              }
              if (!att.atStart) {
                sideBucket.arms.push({
                  tx: -att.tx,
                  ty: -att.ty,
                  angle: Math.atan2(-att.ty, -att.tx),
                  segIndex: att.targetSeg,
                  level: targetLv,
                  halfL: halfCw,
                  halfR: halfCw,
                })
              }
              sideBucket.nodeRoads.add(att.targetRoad.id)
              // 侧边合流只盖单幅，不把主路标记成全宽跨隔离带桶
              registerRoadMember(sideBucket, att.targetRoad, tierOfCategory(att.targetRoad.category), {
                ...tMetrics,
                divided: false,
              })
            }
          }
          continue
        }
        const bucket = bucketIndex.findOrCreate(x, y, arm.level)
        bucket.zSum += z
        bucket.zCount += 1
        bucket.arms.push(arm)
        bucket.nodeRoads.add(road.id)
        registerRoadMember(bucket, road, tier, metrics)
      }
    }
  }

  // ② 同层虚拟交叉 + 同层单路自交（按 level 分桶后 X 轴扫描线；超过虚拟扫描预算时仅保留 O(V) 共享节点填充以守 60fps）
  const maxVirtualSegs = Number.isFinite(options.maxVirtualSegments) ? options.maxVirtualSegments : 600
  let totalSegCount = 0
  for (const lvList of segsByLevel.values()) totalSegCount += lvList.length
  if (totalSegCount <= maxVirtualSegs) {
    for (const lvList of segsByLevel.values()) {
      lvList.sort((a, b) => a.bounds.minX - b.bounds.minX)
      const total = lvList.length
      for (let p = 0; p < total; p++) {
        const sa = lvList[p]
        // 单条曲线段自身打结
        if (!sa.seg.straight) {
          for (const hit of selfIntersectSegment(sa.seg, { samples: 16 })) {
            const bucket = bucketIndex.findOrCreate(hit.x, hit.y, sa.level)
            bucket.isVirtual = true
            bucket.isSelfCrossing = true
            addVirtualArmsForHit(bucket, sa.meta, sa, hit.ta)
            addVirtualArmsForHit(bucket, sa.meta, sa, hit.tb)
          }
        }
        const maxX = sa.bounds.maxX + MERGE_TOL
        for (let q = p + 1; q < total; q++) {
          const sb = lvList[q]
          if (sb.bounds.minX > maxX) break
          if (sb.bounds.minY > sa.bounds.maxY + MERGE_TOL || sa.bounds.minY > sb.bounds.maxY + MERGE_TOL) continue
          const sameRoad = sa.meta === sb.meta
          if (sameRoad) {
            const diff = Math.abs(sa.index - sb.index)
            if (diff <= 1) continue
            if (sa.meta.closed && diff === sa.meta.segCount - 1) continue
          }
          const hits = intersectSegments(sa.seg, sb.seg, {
            boundsA: sa.bounds,
            boundsB: sb.bounds,
            samples: 16,
          })
          for (const hit of hits) {
            if (!sameRoad) {
              const aEnd = hit.ta <= END_TOL || hit.ta >= 1 - END_TOL
              const bEnd = hit.tb <= END_TOL || hit.tb >= 1 - END_TOL
              if (aEnd && bEnd) continue // 已由步骤 ① 共享节点覆盖
              // 单行侧边接头端点附近命中其目标分离路中线时跳过，绝不在中线造跨隔离带假盖子
              const isAttachedHit = (segA, ta, roadBId) => {
                if (segA.meta.closed) return false
                if (segA.index === 0 && ta <= 0.08 && attachedEnds.get(`${segA.meta.road.id}|start`) === roadBId) return true
                if (segA.index === segA.meta.segCount - 1 && ta >= 0.92 && attachedEnds.get(`${segA.meta.road.id}|end`) === roadBId) return true
                return false
              }
              if (isAttachedHit(sa, hit.ta, sb.meta.road.id) || isAttachedHit(sb, hit.tb, sa.meta.road.id)) continue
            }
            const bucket = bucketIndex.findOrCreate(hit.x, hit.y, sa.level)
            bucket.isVirtual = true
            if (sameRoad) bucket.isSelfCrossing = true
            addVirtualArmsForHit(bucket, sa.meta, sa, hit.ta)
            addVirtualArmsForHit(bucket, sb.meta, sb, hit.tb)
          }
        }
      }
    }
  }

  // ④ 输出路口填充多边形
  const junctions = []
  for (const bucket of buckets.values()) {
    if (bucket.roads.size < 2 && !bucket.isSelfCrossing) continue
    if (bucket.isVirtual) stats.virtuals += 1
    else stats.nodes += 1
    if (bucket.arms.length < 3 && !bucket.hasDivided) continue

    const sorted = bucket.arms.slice().sort((a, b) => a.angle - b.angle)
    const merged = []
    for (const arm of sorted) {
      const prev = merged[merged.length - 1]
      if (prev && Math.abs(arm.angle - prev.angle) < 0.05) {
        prev.halfL = Math.max(prev.halfL, arm.halfL)
        prev.halfR = Math.max(prev.halfR, arm.halfR)
      } else {
        merged.push({ ...arm })
      }
    }
    if (merged.length >= 2 && TAU - (merged[merged.length - 1].angle - merged[0].angle) < 0.05) {
      const last = merged.pop()
      merged[0].halfL = Math.max(merged[0].halfL, last.halfL)
      merged[0].halfR = Math.max(merged[0].halfR, last.halfR)
    }
    if (merged.length < 2) continue
    // 只有 2 根几乎反向共线的臂（180° 平角直通）不是交叉路口：跳过，绝不在分离路中间凭空搭“白色横杠”
    if (merged.length === 2) {
      let span = merged[1].angle - merged[0].angle
      if (span <= 0) span += TAU
      if (Math.abs(span - Math.PI) < 0.15) continue
    }

    const surfaceRing = buildJunctionRing(bucket.cx, bucket.cy, merged, 0)
    const casingRing = buildJunctionRing(bucket.cx, bucket.cy, merged, edgeWorld)
    if (!surfaceRing || !casingRing) continue

    let winner = null
    for (const member of bucket.roads.values()) {
      if (betterMember(member, winner)) winner = member
    }
    if (!winner) continue

    junctions.push({
      key: bucket.key,
      cx: bucket.cx,
      cy: bucket.cy,
      level: bucket.level,
      z: bucket.zCount ? bucket.zSum / bucket.zCount : 0,
      tier: winner.tier,
      fill: winner.fill,
      stroke: winner.stroke,
      casingRing,
      surfaceRing,
      roadIds: [...bucket.roads.keys()].sort(),
      armCount: merged.length,
      virtual: bucket.isVirtual,
    })
    stats.emitted += 1
    stats.arms += merged.length
  }

  return { junctions, stats }
}
