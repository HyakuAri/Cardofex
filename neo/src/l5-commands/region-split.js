/**
 * l5-commands · 地块拆分命令（E-5 组 3 / E5-B7 / D43.1）
 *
 * ── 口径（D43.1 + 2026-12-06 用户确认）─────────────────────────────
 * 1. **切边拆分**（连续部分外环边，`2 ≤ m ≤ n - 2`）：沿切口两端点连弦拆成**两个独立 Region**；
 *    含原环边 0（必含原起点 `#0`）的一侧保留原 `id / name / type / fill` 及未参与拆分的独立副块，
 *    另一侧发新 `id`；切口新弦侧手柄归零、外侧保留；被拆外环的洞按展平后代表点归属；
 * 2. **环形拆分 · 副块 / 主块整环**（单选 `@k{r}` 或全选该外环全部边，且地块有多个块）：
 *    将该块（连同其洞）分离为独立 Region；单块地块全选仍拒绝（`reason:'solo'`）；
 * 3. **环形拆分 · 洞环**（单选 `@k{r}h{h}` 或全选洞环全部边）：
 *    将洞环轮廓（保留全部曲线手柄）生成一个新的独立 Region，**原地块中的洞保留**（方便新块嵌在洞内改类型）；
 *    洞环只选部分边 → 拒绝（`reason:'hole-partial'`）；
 * 4. **一步撤销**：上述三种均为同步纯函数命令，`Ctrl+Z` 一步还原。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────
 * `l5-commands/region.js` 已有 587 行（接近 600 默认上限）；拆分是自成一体的一条命令，
 * 拆出来不跨越依赖层（同样只引 `l0-*`），两边各自清爽。
 */

import { nodeCount } from '../l0-model/nodes.js'
import { idPrefix, scanProject } from '../l0-model/ids.js'
import { pointInRing, ringRepresentative } from '../l0-geom/polygon.js'
import { flattenCurvedRing } from '../l0-geom/region-curve.js'

const STRIDE = 7

/** 环上的连续边段：返回 `{start, count, end}`；不连续 / 全选 / 空选返回 `{error}` */
export function findContinuousRingRun(edgeCount, segments) {
  const unique = []
  const seen = new Set()
  for (const seg of segments ?? []) {
    if (!Number.isInteger(seg) || seg < 0 || seg >= edgeCount) continue
    if (seen.has(seg)) continue
    seen.add(seg)
    unique.push(seg)
  }
  if (!unique.length) return { error: 'empty' }
  if (unique.length >= edgeCount) return { error: 'all' }

  // 环上恰好一个起点满足：自己在集合里、前驱不在集合里
  let start = -1
  for (const seg of unique) {
    if (!seen.has((seg - 1 + edgeCount) % edgeCount)) {
      if (start !== -1) return { error: 'discontinuous' }
      start = seg
    }
  }
  if (start === -1) return { error: 'discontinuous' }
  for (let k = 0; k < unique.length; k++) {
    if (!seen.has((start + k) % edgeCount)) return { error: 'discontinuous' }
  }
  if (unique.length < 2 || edgeCount - unique.length < 2) return { error: 'too-short' }
  return {
    error: null,
    start,
    count: unique.length,
    end: (start + unique.length) % edgeCount,
    selectedSet: seen,
  }
}

/**
 * 从环上切出 `from → … → to`（共 `edgeSpan + 1` 个节点），并用直线弦 `to → from` 闭合。
 * - 首点 `from`：保留 `out` 手柄（属 `from → from+1`），`in` 手柄归零（属新闭合弦）；
 * - 末点 `to`：保留 `in` 手柄（属 `to-1 → to`），`out` 手柄归零（属新闭合弦）；
 * - 其余中间点：两侧手柄原样保留。
 */
function sliceArcAsClosedRing(points, n, from, edgeSpan) {
  const count = edgeSpan + 1
  const out = new Array(count * STRIDE)
  for (let i = 0; i < count; i++) {
    const src = ((from + i) % n) * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = points[src + s]
  }
  // 首点 in 归零
  out[3] = out[0]
  out[4] = out[1]
  // 末点 out 归零
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]
  return out
}

/** 把环旋转到把下标 `shift` 挪到 0 位（用来让保留原 id 的环继续以原 #0 起步） */
function rotateRing(points, shift) {
  const n = nodeCount(points)
  if (!n || shift <= 0 || shift >= n) return points
  const cut = shift * STRIDE
  return [...points.slice(cut), ...points.slice(0, cut)]
}

/** 展平 stride-7 环成闭合坐标对 `[[x,y], …]`，用于曲线精确包含判定 */
function flatPairsOf(points) {
  const flat = flattenCurvedRing(points).ring
  if (flat.length < 3) return []
  const pairs = flat.map((pt) => [pt.x, pt.y])
  pairs.push([pairs[0][0], pairs[0][1]])
  return pairs
}

function compactRegion(region) {
  const next = { ...region }
  if (!Array.isArray(next.pieces) || !next.pieces.length) delete next.pieces
  if (!Array.isArray(next.holes) || !next.holes.some((list) => Array.isArray(list) && list.length)) delete next.holes
  return next
}

/**
 * 环形拆分（2026-12-06 用户口径）：把一整条环（独立副块 / 主块 / 洞环）拆成独立 Region。
 * - 洞环：原地块**保留该洞**，洞轮廓原样（含曲线手柄）生成新独立 Region；
 * - 副块（`ring ≥ 1`）：从原地块移出该副块及其洞列表，生成新独立 Region；
 * - 主块（`ring === 0`，且有其它副块）：原 id 保留主块及其洞，其余副块迁入新独立 Region；
 * - 独立单块外环（无 `pieces`）：拒绝（`reason: 'solo'`）。
 *
 * @param {object} project
 * @param {string} regionId
 * @param {{ring?:number, hole?:number|null}} target
 * @returns {{project:object, ok:boolean, mode:string|null, reason:string|null, keepId:string|null, newId:string|null, droppedHoles:number}}
 */
export function splitRegionRing(project, regionId, target) {
  const fail = (reason) => ({ project, ok: false, mode: null, reason, keepId: null, newId: null, droppedHoles: 0 })
  const regions = Array.isArray(project?.regions) ? project.regions : []
  const regionIndex = regions.findIndex((item) => item?.id === regionId)
  if (regionIndex < 0) return fail('missing')
  const region = regions[regionIndex]
  if (region.locked === true) return fail('locked')

  const ring = Number.isInteger(target?.ring) ? target.ring : 0
  const isHole = target?.hole !== undefined && target?.hole !== null
  const { max } = scanProject(project)
  const newId = `${idPrefix('region')}_${(max.region ?? 0) + 1}`

  if (isHole) {
    const holePoints = region.holes?.[ring]?.[target.hole]
    if (!Array.isArray(holePoints) || nodeCount(holePoints) < 3) return fail('missing')
    // 原地块完全不动（保留原洞），用洞环轮廓生成独立 Region 嵌在洞内
    const newRegion = {
      id: newId,
      type: region.type,
      ...(Number.isFinite(region.z) ? { z: region.z } : {}),
      points: holePoints.slice(),
      fill: region.fill,
      opacity: region.opacity ?? 1,
      visible: region.visible !== false,
      locked: false,
      name: '',
    }
    const nextRegions = regions.slice()
    nextRegions.splice(regionIndex + 1, 0, newRegion)
    return { project: { ...project, regions: nextRegions }, ok: true, mode: 'detach-hole', reason: null, keepId: region.id, newId, droppedHoles: 0 }
  }

  const pieces = Array.isArray(region.pieces) ? region.pieces.slice() : []
  if (!pieces.length) return fail('solo')

  const origHoles = Array.isArray(region.holes) ? region.holes.slice() : []
  let keepRegion
  let newRegion
  if (ring === 0) {
    // 拆出主块：原 id 保留主块（D43.1），其余副块迁入新独立 Region
    const keepHoles = origHoles.length ? [origHoles[0] ?? []] : []
    keepRegion = compactRegion({ ...region, pieces: [], holes: keepHoles })
    const movedMain = pieces[0]
    const movedRest = pieces.slice(1)
    const movedHoles = origHoles.length > 1 ? origHoles.slice(1) : []
    newRegion = compactRegion({
      id: newId,
      type: region.type,
      ...(Number.isFinite(region.z) ? { z: region.z } : {}),
      points: movedMain.slice(),
      pieces: movedRest,
      holes: movedHoles,
      fill: region.fill,
      opacity: region.opacity ?? 1,
      visible: region.visible !== false,
      locked: false,
      name: '',
    })
  } else {
    const pieceIndex = ring - 1
    const piecePoints = pieces[pieceIndex]
    if (!Array.isArray(piecePoints) || nodeCount(piecePoints) < 3) return fail('missing')
    pieces.splice(pieceIndex, 1)
    const pieceHoles = Array.isArray(origHoles[ring]) ? origHoles[ring] : []
    if (origHoles.length > ring) origHoles.splice(ring, 1)
    keepRegion = compactRegion({ ...region, pieces, holes: origHoles })
    newRegion = compactRegion({
      id: newId,
      type: region.type,
      ...(Number.isFinite(region.z) ? { z: region.z } : {}),
      points: piecePoints.slice(),
      holes: pieceHoles.length ? [pieceHoles] : [],
      fill: region.fill,
      opacity: region.opacity ?? 1,
      visible: region.visible !== false,
      locked: false,
      name: '',
    })
  }

  const nextRegions = regions.slice()
  nextRegions[regionIndex] = keepRegion
  nextRegions.splice(regionIndex + 1, 0, newRegion)
  return { project: { ...project, regions: nextRegions }, ok: true, mode: 'detach-piece', reason: null, keepId: keepRegion.id, newId, droppedHoles: 0 }
}

/**
 * 拆分地块的一条环为两个独立 Region（同步纯函数、1 步历史）。
 * - 全选整条环的所有边 → 走 {@link splitRegionRing}（环形拆分：副块分离 / 洞环独立并保留原洞）；
 * - 选中外环部分连续边（`2 ≤ m ≤ n - 2`）→ 沿切口弦切成两个独立 Region。
 *
 * @param {object} project
 * @param {string} regionId
 * @param {{ring?:number, hole?:number|null}} target
 * @param {number[]} segments 选中的边下标
 * @returns {{project:object, ok:boolean, mode:string|null, reason:string|null, keepId:string|null, newId:string|null, droppedHoles:number}}
 */
export function splitRegionBySegments(project, regionId, target, segments) {
  const fail = (reason) => ({ project, ok: false, mode: null, reason, keepId: null, newId: null, droppedHoles: 0 })
  const regions = Array.isArray(project?.regions) ? project.regions : []
  const regionIndex = regions.findIndex((item) => item?.id === regionId)
  if (regionIndex < 0) return fail('missing')
  const region = regions[regionIndex]
  if (region.locked === true) return fail('locked')

  const ring = Number.isInteger(target?.ring) ? target.ring : 0
  const isHole = target?.hole !== undefined && target?.hole !== null
  const ringPoints = isHole ? region.holes?.[ring]?.[target.hole] : ring === 0 ? region.points : region.pieces?.[ring - 1]
  const n = nodeCount(ringPoints)
  if (!Array.isArray(ringPoints) || n < 3) return fail('too-few-nodes')

  const uniqueSegs = new Set()
  for (const seg of segments ?? []) {
    if (Number.isInteger(seg) && seg >= 0 && seg < n) uniqueSegs.add(seg)
  }
  if (!uniqueSegs.size) return fail('empty')

  // 环形拆分：全选整条环的所有边 → 变成独立地块（副块分离 / 洞环独立并保留原洞）
  if (uniqueSegs.size === n) return splitRegionRing(project, regionId, target)
  if (isHole) return fail('hole-partial')
  if (n < 4) return fail('too-few-nodes')

  const run = findContinuousRingRun(n, [...uniqueSegs])
  if (run.error) return fail(run.error)

  const arcSelected = sliceArcAsClosedRing(ringPoints, n, run.start, run.count)
  const arcRest = sliceArcAsClosedRing(ringPoints, n, run.end, n - run.count)

  // 含原边 0（必含原主环起点 #0）的那一块保留原 id；旋转使其继续从原 #0 起步
  const keepIsSelected = run.selectedSet.has(0)
  const rawKeep = keepIsSelected ? arcSelected : arcRest
  const keepStartOrig = keepIsSelected ? run.start : run.end
  const zeroPosInKeep = (n - keepStartOrig) % n
  const keepRing = rotateRing(rawKeep, zeroPosInKeep)
  const newRing = keepIsSelected ? arcRest : arcSelected

  // 被拆外环的洞按代表点落入关系分配到两块；落不进任何一块则丢弃并计数
  const origHoles = Array.isArray(region.holes?.[ring]) ? region.holes[ring] : []
  const keepHoles = []
  const newHoles = []
  let droppedHoles = 0
  if (origHoles.length) {
    const flatKeep = flatPairsOf(keepRing)
    const flatNew = flatPairsOf(newRing)
    for (const hole of origHoles) {
      const flatHole = flatPairsOf(hole)
      if (flatHole.length < 4) {
        droppedHoles += 1
        continue
      }
      const rep = ringRepresentative(flatHole)
      if (pointInRing(flatKeep, rep.x, rep.y)) keepHoles.push(hole)
      else if (pointInRing(flatNew, rep.x, rep.y)) newHoles.push(hole)
      else droppedHoles += 1
    }
  }

  // 组装保留原 id 的地块（其它未参与拆分的独立副块及它们的洞全部保留在原 id 上）
  const nextHoles = Array.isArray(region.holes) ? region.holes.slice() : []
  if (origHoles.length || nextHoles.length > ring) nextHoles[ring] = keepHoles

  let keepRegion
  if (ring === 0) {
    keepRegion = compactRegion({ ...region, points: keepRing, holes: nextHoles })
  } else {
    const pieces = Array.isArray(region.pieces) ? region.pieces.slice() : []
    pieces[ring - 1] = keepRing
    keepRegion = compactRegion({ ...region, pieces, holes: nextHoles })
  }

  // 组装新独立地块
  const { max } = scanProject(project)
  const newId = `${idPrefix('region')}_${(max.region ?? 0) + 1}`
  const newRegion = {
    id: newId,
    type: region.type,
    ...(Number.isFinite(region.z) ? { z: region.z } : {}),
    points: newRing,
    ...(newHoles.length ? { holes: [newHoles] } : {}),
    fill: region.fill,
    opacity: region.opacity ?? 1,
    visible: region.visible !== false,
    locked: false,
    name: '',
  }

  const nextRegions = regions.slice()
  nextRegions[regionIndex] = keepRegion
  nextRegions.splice(regionIndex + 1, 0, newRegion)
  return {
    project: { ...project, regions: nextRegions },
    ok: true,
    mode: 'cut',
    reason: null,
    keepId: keepRegion.id,
    newId,
    droppedHoles,
  }
}

export function splitRegionRingCommand(regionId, target) {
  const cmd = {
    id: 'region.split-ring',
    label: '分离独立地块',
    result: null,
    apply(project) {
      const outcome = splitRegionRing(project, regionId, target)
      cmd.result = {
        ok: outcome.ok,
        mode: outcome.mode,
        reason: outcome.reason,
        keepId: outcome.keepId,
        newId: outcome.newId,
        droppedHoles: outcome.droppedHoles,
      }
      return outcome.project
    },
  }
  return cmd
}

export function splitRegionBySegmentsCommand(regionId, target, segments) {
  const cmd = {
    id: 'region.split-segments',
    label: '拆分地块',
    result: null,
    apply(project) {
      const outcome = splitRegionBySegments(project, regionId, target, segments)
      cmd.result = {
        ok: outcome.ok,
        mode: outcome.mode,
        reason: outcome.reason,
        keepId: outcome.keepId,
        newId: outcome.newId,
        droppedHoles: outcome.droppedHoles,
      }
      return outcome.project
    },
  }
  return cmd
}
