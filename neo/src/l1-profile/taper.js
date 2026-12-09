/**
 * l1-profile · 同层分段样式/车道/隔离带「贝塞尔平滑缓冲过渡」（Taper）
 *
 * ── 解决什么问题 ──────────────────────────────────────────────────
 * 当同一条道路（经 `styleRanges`）在同物理 `level` 内发生断面突变：
 * 1. 单幅 ↔ 双幅分离（`divided: false ↔ true`，如单行接双行分岔/合流）；
 * 2. 双幅隔离带宽度或车道数变化（`cwL / cwR / sep` 阶跃）；
 * 3. 单幅车道数/宽度变化；
 * 直接切段画 `round` 端帽会在交界节点处出现明显台阶与圆帽撞车。
 *
 * ── 几何做法（纯 L1 派生，绝不改存档 `road.points`）───────────────
 * 1. 对相邻两段交界处的两条贝塞尔段按弧长做 de Casteljau 精准裁剪（每侧 ≤ 45% 段长，防止短段重叠）；
 * 2. 沿过渡子贝塞尔按弧长均匀采样真实位置与单位法向量（在急弯曲线上同样顺曲线弯曲，不走直线弦）；
 * 3. 用三次 Smoothstep `3u² - 2u³`（两端斜率为 0，与前后段 C1 相切）插值每幅的内/外边缘偏移；
 * 4. 产出 `casing` + `surface` 闭合多边形带（单幅等价于 `sep=0, cwL=cwR=total/2`），
 *    因同层 `GROUP.casing < GROUP.surface`，接头处自动融为一体、零内部描边缝、Canvas 与 SVG 同口径。
 */

import { STRIDE, arcLength, pointAt, pointAtLength, segmentAt, splitAt, tangentAt } from '../l0-geom/bezier.js'
import { nodeCount } from '../l0-model/nodes.js'

const DIFF_PX_EPS = 0.25

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(u) {
  const t = clamp(u, 0, 1)
  return t * t * (3 - 2 * t)
}

function isDividedPx(px) {
  return Boolean(px && (px.divided === true || (Array.isArray(px.carriageways) && px.carriageways.length > 1) || (px.sep ?? 0) > 0))
}

/** 判定相邻同层两段的屏幕断面是否存在需要缓冲的宽度/分幅变化 */
export function needsSectionTaper(pxA, pxB) {
  if (!pxA || !pxB) return false
  if (isDividedPx(pxA) !== isDividedPx(pxB)) return true
  if (Math.abs((pxA.cwL ?? 0) - (pxB.cwL ?? 0)) > DIFF_PX_EPS) return true
  if (Math.abs((pxA.cwR ?? 0) - (pxB.cwR ?? 0)) > DIFF_PX_EPS) return true
  if (Math.abs((pxA.sep ?? 0) - (pxB.sep ?? 0)) > DIFF_PX_EPS) return true
  if (Math.abs((pxA.total ?? 0) - (pxB.total ?? 0)) > DIFF_PX_EPS) return true
  return false
}

/** 把屏幕断面换算为统一双半幅区间（世界 km；正 = 右手侧法向） */
function bandEdgesWorld(px, scale) {
  if (!isDividedPx(px)) {
    const half = (px.total || 0) / 2 / scale
    return { outerL: -half, innerL: 0, innerR: 0, outerR: half }
  }
  const halfSep = (px.sep || 0) / 2 / scale
  return {
    outerL: -(halfSep + (px.cwL || 0) / scale),
    innerL: -halfSep,
    innerR: halfSep,
    outerR: halfSep + (px.cwR || 0) / scale,
  }
}

function unitNormalAt(seg, t) {
  const tan = tangentAt(seg, t)
  let tx = tan.x
  let ty = tan.y
  let len = Math.hypot(tx, ty)
  if (!(len > 1e-9)) {
    tx = seg.p3.x - seg.p0.x
    ty = seg.p3.y - seg.p0.y
    len = Math.hypot(tx, ty)
  }
  if (!(len > 1e-9)) return { nx: 0, ny: 1 }
  // 与 section.js / attach.js 同口径：y 向下坐标系中，右手侧法向为 (-ty, tx)
  return { nx: -ty / len, ny: tx / len }
}

/** 从一段开放路径末尾截下 `cutLen`（返回保留的前半路径与被截出的尾贝塞尔段） */
function trimTailSegment(points, cutLen) {
  const n = nodeCount(points)
  if (n < 2 || !(cutLen > 1e-9)) return null
  const seg = segmentAt(points, n - 2, false)
  if (!seg) return null
  const len = arcLength(seg)
  if (!(len > 1e-7)) return null
  const actual = Math.min(cutLen, len * 0.45)
  if (!(actual > 1e-7)) return null
  const hit = pointAtLength(seg, len - actual)
  const { left: keep, right: tail } = splitAt(seg, hit.t)
  const out = points.slice()
  const a = (n - 2) * STRIDE
  const b = (n - 1) * STRIDE
  out[a + 5] = keep.p1.x
  out[a + 6] = keep.p1.y
  out[b] = keep.p3.x
  out[b + 1] = keep.p3.y
  out[b + 3] = keep.p2.x
  out[b + 4] = keep.p2.y
  out[b + 5] = keep.p3.x
  out[b + 6] = keep.p3.y
  return { points: out, seg: tail, length: actual }
}

/** 从一段开放路径开头截下 `cutLen`（返回保留的后半路径与被截出的首贝塞尔段） */
function trimHeadSegment(points, cutLen) {
  const n = nodeCount(points)
  if (n < 2 || !(cutLen > 1e-9)) return null
  const seg = segmentAt(points, 0, false)
  if (!seg) return null
  const len = arcLength(seg)
  if (!(len > 1e-7)) return null
  const actual = Math.min(cutLen, len * 0.45)
  if (!(actual > 1e-7)) return null
  const hit = pointAtLength(seg, actual)
  const { left: head, right: keep } = splitAt(seg, hit.t)
  const out = points.slice()
  const a = 0
  const b = STRIDE
  out[a] = keep.p0.x
  out[a + 1] = keep.p0.y
  out[a + 3] = keep.p0.x
  out[a + 4] = keep.p0.y
  out[a + 5] = keep.p1.x
  out[a + 6] = keep.p1.y
  out[b + 3] = keep.p2.x
  out[b + 4] = keep.p2.y
  return { points: out, seg: head, length: actual }
}

function pushStride7(ring, x, y, z) {
  ring.push(x, y, z, x, y, x, y)
}

/** 根据采样序列与左右边界数组，构造闭合多边形（stride 7） */
function buildRibbonPolygon(samples, leftOffs, rightOffs, z) {
  const m = samples.length
  if (m < 2) return null
  const ring = []
  for (let i = 0; i < m; i++) {
    const s = samples[i]
    pushStride7(ring, s.x + s.nx * leftOffs[i], s.y + s.ny * leftOffs[i], z)
  }
  for (let i = m - 1; i >= 0; i--) {
    const s = samples[i]
    pushStride7(ring, s.x + s.nx * rightOffs[i], s.y + s.ny * rightOffs[i], z)
  }
  return ring.length >= 3 * STRIDE ? ring : null
}

/** 沿 `[segA, segB]` 按弧长采样 `{ x, y, nx, ny, u }` */
function sampleBridgeCurve(segA, lenA, segB, lenB, scale) {
  const total = lenA + lenB
  if (!(total > 1e-7)) return []
  const stepsA = lenA > 1e-7 ? clamp(Math.ceil((lenA * scale) / 3), 5, 14) : 0
  const stepsB = lenB > 1e-7 ? clamp(Math.ceil((lenB * scale) / 3), 5, 14) : 0
  const out = []

  const pushAt = (seg, t, dist) => {
    const p = pointAt(seg, t)
    const { nx, ny } = unitNormalAt(seg, t)
    out.push({ x: p.x, y: p.y, nx, ny, u: clamp(dist / total, 0, 1) })
  }

  if (stepsA > 0) {
    for (let i = 0; i <= stepsA; i++) {
      const d = (lenA * i) / stepsA
      const t = i === 0 ? 0 : i === stepsA ? 1 : pointAtLength(segA, d).t
      pushAt(segA, t, d)
    }
  }
  if (stepsB > 0) {
    const startIdx = stepsA > 0 ? 1 : 0
    for (let i = startIdx; i <= stepsB; i++) {
      const d = (lenB * i) / stepsB
      const t = i === 0 ? 0 : i === stepsB ? 1 : pointAtLength(segB, d).t
      pushAt(segB, t, lenA + d)
    }
  }
  return out
}

/**
 * 为一条道路的同层相邻分段准备裁剪后的主段与平滑过渡多边形带。
 *
 * @param {Array<{sub:{points:number[],closed:boolean}, px:object, level:number, style:object, z:number, grade:number}>} preparedRuns
 * @param {{scale:number}} view
 * @param {number} edgePx
 * @returns {{
 *   tapers: Array<{key:string, level:number, z:number, grade:number, fill:string, stroke:string, casingRing:number[], surfaceRing:number[]}>
 * }}
 */
export function buildRoadTapers(preparedRuns, view, edgePx) {
  const tapers = []
  if (!Array.isArray(preparedRuns) || preparedRuns.length < 2 || !view || !(view.scale > 0)) {
    return { tapers }
  }
  const scale = view.scale
  const edgeWorld = edgePx / scale

  for (let i = 0; i < preparedRuns.length - 1; i++) {
    const runA = preparedRuns[i]
    const runB = preparedRuns[i + 1]
    if (runA.level !== runB.level) continue
    if (runA.sub.closed || runB.sub.closed) continue
    if (!needsSectionTaper(runA.px, runB.px)) continue

    const eA = bandEdgesWorld(runA.px, scale)
    const eB = bandEdgesWorld(runB.px, scale)
    const maxDeltaPx =
      Math.max(
        Math.abs(eA.outerL - eB.outerL),
        Math.abs(eA.innerL - eB.innerL),
        Math.abs(eA.innerR - eB.innerR),
        Math.abs(eA.outerR - eB.outerR),
      ) * scale
    const wantHalfWorld = clamp(maxDeltaPx * 2.2, 10, 48) / scale

    const cutA = trimTailSegment(runA.sub.points, wantHalfWorld)
    const cutB = trimHeadSegment(runB.sub.points, wantHalfWorld)
    if (!cutA && !cutB) continue

    if (cutA) {
      runA.sub = { ...runA.sub, points: cutA.points }
      runA.taperEnd = true
    }
    if (cutB) {
      runB.sub = { ...runB.sub, points: cutB.points }
      runB.taperStart = true
    }

    const samples = sampleBridgeCurve(cutA?.seg ?? null, cutA?.length ?? 0, cutB?.seg ?? null, cutB?.length ?? 0, scale)
    if (samples.length < 2) continue

    const lerp = (a, b, w) => a + (b - a) * w
    const isDivided = isDividedPx(runA.px) || isDividedPx(runB.px)
    const zMid = (runA.z + runB.z) / 2
    const grade = Math.max(runA.grade, runB.grade)

    const emitSlice = (sliceSamples, style, tag) => {
      if (sliceSamples.length < 2) return
      if (!isDivided) {
        const lSurf = sliceSamples.map((s) => lerp(eA.outerL, eB.outerL, smoothstep(s.u)))
        const rSurf = sliceSamples.map((s) => lerp(eA.outerR, eB.outerR, smoothstep(s.u)))
        const lCase = lSurf.map((v) => v - edgeWorld)
        const rCase = rSurf.map((v) => v + edgeWorld)
        const surfaceRing = buildRibbonPolygon(sliceSamples, lSurf, rSurf, zMid)
        const casingRing = buildRibbonPolygon(sliceSamples, lCase, rCase, zMid)
        if (surfaceRing && casingRing) {
          tapers.push({
            key: `t${i}${tag}:C`,
            level: runA.level,
            z: zMid,
            grade,
            fill: style.fill,
            stroke: style.stroke,
            casingRing,
            surfaceRing,
          })
        }
        return
      }
      // 双幅（含 单幅 ↔ 双幅 劈叉）：分别生成左幅 [outerL, innerL] 与右幅 [innerR, outerR]
      const lOut = sliceSamples.map((s) => lerp(eA.outerL, eB.outerL, smoothstep(s.u)))
      const lIn = sliceSamples.map((s) => lerp(eA.innerL, eB.innerL, smoothstep(s.u)))
      const rIn = sliceSamples.map((s) => lerp(eA.innerR, eB.innerR, smoothstep(s.u)))
      const rOut = sliceSamples.map((s) => lerp(eA.outerR, eB.outerR, smoothstep(s.u)))

      const leftSurf = buildRibbonPolygon(sliceSamples, lOut, lIn, zMid)
      const leftCase = buildRibbonPolygon(
        sliceSamples,
        lOut.map((v) => v - edgeWorld),
        lIn.map((v) => v + edgeWorld),
        zMid,
      )
      if (leftSurf && leftCase) {
        tapers.push({
          key: `t${i}${tag}:L`,
          level: runA.level,
          z: zMid,
          grade,
          fill: style.fill,
          stroke: style.stroke,
          casingRing: leftCase,
          surfaceRing: leftSurf,
        })
      }

      const rightSurf = buildRibbonPolygon(sliceSamples, rIn, rOut, zMid)
      const rightCase = buildRibbonPolygon(
        sliceSamples,
        rIn.map((v) => v - edgeWorld),
        rOut.map((v) => v + edgeWorld),
        zMid,
      )
      if (rightSurf && rightCase) {
        tapers.push({
          key: `t${i}${tag}:R`,
          level: runA.level,
          z: zMid,
          grade,
          fill: style.fill,
          stroke: style.stroke,
          casingRing: rightCase,
          surfaceRing: rightSurf,
        })
      }
    }

    const sameColor = runA.style.fill === runB.style.fill && runA.style.stroke === runB.style.stroke
    if (sameColor || !cutA || !cutB) {
      emitSlice(samples, cutA ? runA.style : runB.style, '')
    } else {
      const splitU = cutA.length / (cutA.length + cutB.length)
      let midIdx = samples.findIndex((s) => s.u >= splitU - 1e-6)
      if (midIdx < 1) midIdx = 1
      if (midIdx >= samples.length) midIdx = samples.length - 1
      emitSlice(samples.slice(0, midIdx + 1), runA.style, 'a')
      emitSlice(samples.slice(midIdx), runB.style, 'b')
    }
  }

  return { tapers }
}
