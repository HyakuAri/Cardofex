/**
 * l5-commands · 剪贴板几何切片与 2D 刚体变换纯函数
 *
 * 严格遵循「所见即所得」与 `region-split.js` 同源几何规则：
 * 1. 道路 / 轨道按选中连续段切分：切口外悬贝塞尔手柄归零、内侧手柄保留，`spans` / `styleRanges` 按区间重排；
 * 2. 地块 / 自定义手绘 POI 范围按选中连续边/点切弦成块：连续节点 ≥ 3 沿首尾拉直线弦闭合，孤立点或 < 3 点碎片直接丢弃；
 * 3. 刚体旋转 + 平移同步变换节点坐标与绝对坐标贝塞尔手柄，弧度 100% 不变形。
 */

import { pointInRing, ringRepresentative } from '../l0-geom/polygon.js'
import { flattenCurvedRing } from '../l0-geom/region-curve.js'
import { roundCoord } from '../l0-geom/vector.js'
import { nodeCount } from '../l0-model/nodes.js'

const STRIDE = 7

/* ============================================================
 * 1. 道路 / 轨道连续段切分（手柄截断 + spans/styleRanges 重排）
 * ============================================================ */

/** 将连续/不连续的段下标集合拆为最大连续段组 `[{ start, count }]`（闭合路支持跨 0 首尾拼合） */
export function groupContiguousSegments(segCount, closed, segSet) {
  if (!(segCount > 0) || !(segSet instanceof Set) || !segSet.size) return []
  const valid = new Set()
  for (const s of segSet) {
    if (Number.isInteger(s) && s >= 0 && s < segCount) valid.add(s)
  }
  if (!valid.size) return []
  if (valid.size === segCount) return [{ start: 0, count: segCount, full: true }]

  const runs = []
  if (closed) {
    // 找所有"自己在集合内、前驱不在集合内"的起点
    const starts = []
    for (const s of valid) {
      if (!valid.has((s - 1 + segCount) % segCount)) starts.push(s)
    }
    starts.sort((a, b) => a - b)
    for (const start of starts) {
      let count = 0
      while (count < segCount && valid.has((start + count) % segCount)) count += 1
      runs.push({ start, count, full: false })
    }
    return runs
  }

  const sorted = [...valid].sort((a, b) => a - b)
  let start = sorted[0]
  let count = 1
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === start + count) {
      count += 1
    } else {
      runs.push({ start, count, full: false })
      start = sorted[i]
      count = 1
    }
  }
  runs.push({ start, count, full: false })
  return runs
}

/** 按原始段下标 → 新局部段下标映射重排 `spans` 或 `styleRanges` */
export function remapRangesForRun(ranges, segIndexToLocal) {
  if (!Array.isArray(ranges) || !ranges.length) return []
  const out = []
  for (const r of ranges) {
    if (!r || !Number.isFinite(r.from) || !Number.isFinite(r.to)) continue
    const locals = []
    for (let s = Math.trunc(r.from); s <= Math.trunc(r.to); s++) {
      const local = segIndexToLocal.get(s)
      if (local !== undefined) locals.push(local)
    }
    if (!locals.length) continue
    locals.sort((a, b) => a - b)
    let start = locals[0]
    let prev = locals[0]
    for (let i = 1; i <= locals.length; i++) {
      const cur = locals[i]
      if (cur === prev + 1) {
        prev = cur
        continue
      }
      out.push({ ...r, from: start, to: prev })
      start = cur
      prev = cur
    }
  }
  return out
}

/**
 * 从路径上按单段连续组 `{ start, count }` 切出开口段（共 `count + 1` 个节点）。
 * - 首点保留 `out` 手柄，`in` 归零；
 * - 末点保留 `in` 手柄，`out` 归零；
 * - 中间点两侧手柄原样保留。
 */
export function sliceOpenPathRun(points, n, run) {
  const count = run.count + 1
  const out = new Array(count * STRIDE)
  const origNodeToNew = new Map()
  const segIndexToLocal = new Map()
  for (let i = 0; i < count; i++) {
    const origIdx = (run.start + i) % n
    const src = origIdx * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = points[src + s]
    if (!origNodeToNew.has(origIdx)) origNodeToNew.set(origIdx, i)
    if (i < run.count) segIndexToLocal.set((run.start + i) % n, i)
  }
  // 首点 in 归零
  out[3] = out[0]
  out[4] = out[1]
  // 末点 out 归零
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]
  return {
    points: out,
    origNodeToNew,
    segIndexToLocal,
    origStartNode: run.start % n,
    origEndNode: (run.start + run.count) % n,
  }
}

/**
 * 切分道路或轨道的选中路段（同步返回切出的新片段与剪切后的原图残余片段）。
 * @param {object} feature road 或 rail
 * @param {Iterable<number>} selectedSegs
 * @returns {{ full:boolean, pieces:object[], remainders:object[] }}
 */
export function extractPathRuns(feature, selectedSegs) {
  const points = feature?.points
  const n = nodeCount(points)
  const closed = !!feature?.closed
  const segCount = closed ? n : Math.max(0, n - 1)
  if (n < 2 || segCount < 1) return { full: false, pieces: [], remainders: [] }

  const segSet = new Set()
  for (const s of selectedSegs ?? []) {
    if (Number.isInteger(s) && s >= 0 && s < segCount) segSet.add(s)
  }
  if (!segSet.size) return { full: false, pieces: [], remainders: [] }
  if (segSet.size === segCount) {
    const origNodeToNew = new Map()
    for (let i = 0; i < n; i++) origNodeToNew.set(i, i)
    return {
      full: true,
      pieces: [
        {
          points: points.slice(),
          closed,
          spans: Array.isArray(feature.spans) ? feature.spans.map((sp) => ({ ...sp })) : [],
          styleRanges: Array.isArray(feature.styleRanges) ? feature.styleRanges.map((sr) => ({ ...sr })) : [],
          origNodeToNew,
          keepsStart: true,
          keepsEnd: true,
        },
      ],
      remainders: [],
    }
  }

  const buildPieces = (runs) =>
    runs.map((run) => {
      const sliced = sliceOpenPathRun(points, n, run)
      return {
        points: sliced.points,
        closed: false,
        spans: remapRangesForRun(feature.spans, sliced.segIndexToLocal),
        styleRanges: remapRangesForRun(feature.styleRanges, sliced.segIndexToLocal),
        origNodeToNew: sliced.origNodeToNew,
        keepsStart: !closed && run.start === 0,
        keepsEnd: !closed && run.start + run.count === n - 1,
      }
    })

  const cutRuns = groupContiguousSegments(segCount, closed, segSet)
  const restSet = new Set()
  for (let s = 0; s < segCount; s++) {
    if (!segSet.has(s)) restSet.add(s)
  }
  const restRuns = groupContiguousSegments(segCount, closed, restSet)
  return {
    full: false,
    pieces: buildPieces(cutRuns),
    remainders: buildPieces(restRuns),
  }
}

/* ============================================================
 * 2. 地块 / 自定义手绘 POI 环切弦成块（同源 `region-split.js`）
 * ============================================================ */

/** 切出 `from → … → from + edgeSpan`（共 `edgeSpan + 1` 点），用直线弦闭合，切口外悬手柄归零 */
export function sliceArcAsClosedRing(points, n, from, edgeSpan) {
  const count = edgeSpan + 1
  const out = new Array(count * STRIDE)
  for (let i = 0; i < count; i++) {
    const src = ((from + i) % n) * STRIDE
    const dst = i * STRIDE
    for (let s = 0; s < STRIDE; s++) out[dst + s] = points[src + s]
  }
  out[3] = out[0]
  out[4] = out[1]
  const last = (count - 1) * STRIDE
  out[last + 5] = out[last]
  out[last + 6] = out[last + 1]
  return out
}

function flatPairsOf(points) {
  const flat = flattenCurvedRing(points).ring
  if (flat.length < 3) return []
  const pairs = flat.map((pt) => [pt.x, pt.y])
  pairs.push([pairs[0][0], pairs[0][1]])
  return pairs
}

/** 将一批洞按代表点落入关系分配给若干新闭合块 */
export function assignHolesToBlocks(blocks, origHoles) {
  const holeLists = blocks.map(() => [])
  if (!Array.isArray(origHoles) || !origHoles.length || !blocks.length) return holeLists
  const flats = blocks.map((pts) => flatPairsOf(pts))
  for (const hole of origHoles) {
    const flatHole = flatPairsOf(hole)
    if (flatHole.length < 4) continue
    const rep = ringRepresentative(flatHole)
    for (let i = 0; i < flats.length; i++) {
      if (flats[i].length >= 4 && pointInRing(flats[i], rep.x, rep.y)) {
        holeLists[i].push(hole.slice())
        break
      }
    }
  }
  return holeLists
}

/**
 * 从一条闭合环中提取选中的有效块（连续节点 ≥ 3 沿切口拉弦闭合；孤立点或 < 3 点碎片直接消失）。
 *
 * 规则：
 * - 显式选中的边直接计入 `edgeSet`；
 * - 选中的相邻节点对 `(i, (i+1)%n)` 自动导出两者之间的边计入 `edgeSet`；
 * - 若所有 `n` 条边均被选中 → 完整保留原环；
 * - 否则按环上最大连续边段分组：边数 `≥ 2`（即节点数 `≥ 3`）切弦成块；`< 2` 条边直接消失；
 * - 剪切残余：从 `0..n-1` 中挖去已切出的有效边段，剩余连续边数 `≥ 2` 的部分同样切弦保留，`< 2` 的碎段消失。
 *
 * @param {number[]} ringPoints stride-7
 * @param {Iterable<number>} selectedNodes
 * @param {Iterable<number>} selectedSegs
 * @returns {{ full:boolean, blocks:number[][], remainders:number[][] }}
 */
export function extractRingArcs(ringPoints, selectedNodes, selectedSegs) {
  const n = nodeCount(ringPoints)
  if (n < 3) return { full: false, blocks: [], remainders: [] }

  const nodeSet = new Set()
  for (const idx of selectedNodes ?? []) {
    if (Number.isInteger(idx) && idx >= 0 && idx < n) nodeSet.add(idx)
  }
  const edgeSet = new Set()
  for (const seg of selectedSegs ?? []) {
    if (Number.isInteger(seg) && seg >= 0 && seg < n) edgeSet.add(seg)
  }
  // 连续选中节点导出对应边
  for (const idx of nodeSet) {
    if (nodeSet.has((idx + 1) % n)) edgeSet.add(idx)
  }

  if (!edgeSet.size) return { full: false, blocks: [], remainders: [] }
  if (edgeSet.size === n) {
    return { full: true, blocks: [ringPoints.slice()], remainders: [] }
  }

  const runs = groupContiguousSegments(n, true, edgeSet)
  const validRuns = runs.filter((r) => r.count >= 2)
  if (!validRuns.length) return { full: false, blocks: [], remainders: [] }

  const blocks = validRuns.map((run) => sliceArcAsClosedRing(ringPoints, n, run.start, run.count))

  // 计算剪切后原环的残余边集（仅挖除真正成块切走的边）
  const cutEdges = new Set()
  for (const run of validRuns) {
    for (let k = 0; k < run.count; k++) cutEdges.add((run.start + k) % n)
  }
  const restEdges = new Set()
  for (let s = 0; s < n; s++) {
    if (!cutEdges.has(s)) restEdges.add(s)
  }
  const restRuns = groupContiguousSegments(n, true, restEdges).filter((r) => r.count >= 2)
  const remainders = restRuns.map((run) => sliceArcAsClosedRing(ringPoints, n, run.start, run.count))

  return { full: false, blocks, remainders }
}

/* ============================================================
 * 3. 刚体 2D 变换（围绕 origin 旋转 + 平移，同步旋转绝对手柄坐标）
 * ============================================================ */

export function transformPoint(x, y, origin, dx, dy, cos, sin) {
  const rx = x - origin.x
  const ry = y - origin.y
  return {
    x: roundCoord(origin.x + rx * cos - ry * sin + dx),
    y: roundCoord(origin.y + rx * sin + ry * cos + dy),
  }
}

export function transformPoints(points, origin, dx, dy, angleRad = 0) {
  if (!Array.isArray(points) || points.length < STRIDE) return points
  const cos = Math.cos(angleRad)
  const sin = Math.sin(angleRad)
  const ox = origin.x
  const oy = origin.y
  const out = new Array(points.length)
  for (let i = 0; i + STRIDE <= points.length; i += STRIDE) {
    const px = points[i] - ox
    const py = points[i + 1] - oy
    const ix = points[i + 3] - ox
    const iy = points[i + 4] - oy
    const tx = points[i + 5] - ox
    const ty = points[i + 6] - oy
    out[i] = roundCoord(ox + px * cos - py * sin + dx)
    out[i + 1] = roundCoord(oy + px * sin + py * cos + dy)
    out[i + 2] = points[i + 2]
    out[i + 3] = roundCoord(ox + ix * cos - iy * sin + dx)
    out[i + 4] = roundCoord(oy + ix * sin + iy * cos + dy)
    out[i + 5] = roundCoord(ox + tx * cos - ty * sin + dx)
    out[i + 6] = roundCoord(oy + tx * sin + ty * cos + dy)
  }
  return out
}

/**
 * 将整个剪贴板包绕 `bundle.origin` 旋转 `angleRad` 并平移 `(dx, dy)`（纯函数，预览与落盘共用）。
 */
export function transformBundle(bundle, { dx = 0, dy = 0, angleRad = 0 } = {}) {
  if (!bundle) return null
  const origin = bundle.origin ?? { x: 0, y: 0 }
  const cos = Math.cos(angleRad)
  const sin = Math.sin(angleRad)
  const angleDeg = (angleRad * 180) / Math.PI
  const tp = (pts) => transformPoints(pts, origin, dx, dy, angleRad)

  const roads = (bundle.roads ?? []).map((r) => ({ ...r, points: tp(r.points) }))
  const rails = (bundle.rails ?? []).map((r) => ({ ...r, points: tp(r.points) }))
  const regions = (bundle.regions ?? []).map((reg) => ({
    ...reg,
    points: tp(reg.points),
    ...(Array.isArray(reg.pieces) ? { pieces: reg.pieces.map(tp) } : {}),
    ...(Array.isArray(reg.holes) ? { holes: reg.holes.map((list) => list.map(tp)) } : {}),
  }))
  const stations = (bundle.stations ?? []).map((st) => ({
    ...st,
    units: (st.units ?? []).map((u) => {
      const p = transformPoint(u.x, u.y, origin, dx, dy, cos, sin)
      return { ...u, x: p.x, y: p.y, angle: (Number(u.angle) || 0) + angleRad }
    }),
    passages: (st.passages ?? []).map((psg) => ({ ...psg, points: tp(psg.points) })),
  }))
  const standalonePassages = (bundle.standalonePassages ?? []).map((psg) => ({
    ...psg,
    points: tp(psg.points),
  }))
  const pois = (bundle.pois ?? []).map((poi) => {
    const p = transformPoint(poi.x, poi.y, origin, dx, dy, cos, sin)
    let nextArea = poi.area
    if (poi.area && poi.area.mode !== 'block' && Array.isArray(poi.area.points)) {
      nextArea = {
        ...poi.area,
        points: tp(poi.area.points),
        ...(Array.isArray(poi.area.pieces) ? { pieces: poi.area.pieces.map(tp) } : {}),
        ...(Array.isArray(poi.area.holes) ? { holes: poi.area.holes.map((list) => list.map(tp)) } : {}),
      }
    } else if (poi.area && poi.area.mode === 'block') {
      // block POI 落盘时由围合检测重算，预览中保持大头针与原参考轮廓随动
      nextArea = {
        ...poi.area,
        points: Array.isArray(poi.area.points) ? tp(poi.area.points) : null,
      }
    }
    return { ...poi, x: p.x, y: p.y, ...(nextArea !== undefined ? { area: nextArea } : {}) }
  })
  const texts = (bundle.texts ?? []).map((t) => {
    const p = transformPoint(t.x, t.y, origin, dx, dy, cos, sin)
    return { ...t, x: p.x, y: p.y, rotation: roundCoord((Number(t.rotation) || 0) + angleDeg) }
  })

  return {
    ...bundle,
    origin: { x: roundCoord(origin.x + dx), y: roundCoord(origin.y + dy) },
    roads,
    rails,
    regions,
    stations,
    standalonePassages,
    pois,
    texts,
  }
}
