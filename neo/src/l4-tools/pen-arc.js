/**
 * l4-tools · 圆模式的几何（从 `pen.js` 拆出，守住单文件 ≤600 行）
 *
 * 纯函数：草稿端点 + 鼠标世界坐标（及可选道路吸附目标）→ 圆心 / 半径 / 起点角 / 扫角。
 * `pen.js` / `region.js` 只负责状态机，几何与双向扫角全在这里。
 *
 * 口径（规范 §9.2 / §9.3 + 2026-12-08 升级）：
 * - 切线看**上一段的 `in` 把手**（`P_n − in_n`），退化回落前后点弦，无上一段 → `(1,0)`；
 * - 默认沿法线（上下）定圆心，按住 `Alt` 沿切线（前后）定圆心；
 * - 阶段 A（定半径）：
 *   - 若吸附到道路点 `snapTarget`，精确求过起点且过 `snapTarget`、圆心在当前轴上的唯一圆（一键切入接路）；
 *   - 自由光标：正前方 1/4 圆弧、正侧（|along| ≤ 0.22|h|）1/2 半圆弧、后方 3/4 圆弧；
 * - 阶段 B（锁圆拖扫角）：
 *   - 连续追踪角增量，支持**正反顺/逆时针双向**自由拖扫；
 *   - 支持吸附到圆周附近节点/侧边及圆周与目标道路的精确交点，落弧自动保留 `endSnap`；
 *   - `Ctrl` 按 15° 取整；扫角 ≥355° 钳到 360°。
 */

import { pointAt, segmentAt } from '../l0-geom/bezier.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { targetCarriagewaysAtSegment } from '../l1-profile/attach.js'

export const TAU = Math.PI * 2
export const CLOSE_DEG = (355 * Math.PI) / 180
export const ANGLE_STEP = Math.PI / 12
const HALF_ARC_SLOPE = 0.22

export function normalizeAngle(v) {
  const d = v % TAU
  return d < 0 ? d + TAU : d
}

export function roundTo(step, value) {
  return Math.round(value / step) * step
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * 草稿当前末端的切线（单位向量）。
 * @param {number[]} points stride-7 节点数组
 */
export function tangentOfDraft(points) {
  const n = nodeCount(points)
  if (n < 2) return { x: 1, y: 0 }
  const node = getNode(points, n - 1)
  if (!node) return { x: 1, y: 0 }
  const inLen = Math.hypot(node.ix - node.x, node.iy - node.y)
  if (inLen > 1e-9) return { x: (node.x - node.ix) / inLen, y: (node.y - node.iy) / inLen }
  const prev = getNode(points, n - 2)
  if (!prev) return { x: 1, y: 0 }
  const dx = node.x - prev.x
  const dy = node.y - prev.y
  const len = Math.hypot(dx, dy)
  return len > 1e-9 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 }
}

/**
 * 阶段 A：由鼠标位置（或道路吸附点）算圆弧（不锁）。
 *
 * @param {number[]} points 草稿节点数组
 * @param {{x:number,y:number}} mouseWorld
 * @param {number} halfWidthKm 当前道路半宽（判定 `R` 是否够大）
 * @param {{alt?:boolean, reverse?:boolean, snapTarget?:object|null}} [options]
 * @returns {null|{center:object, radius:number, startAngle:number, sweep:number, rawSweep:number, lastAngle:number, sign:number, alt:boolean, reverse:boolean, preset:'quarter'|'half'|'three-quarter'|'snap', endSnap:object|null, valid:boolean, locked:boolean}}
 */
export function computeCircle(points, mouseWorld, halfWidthKm, options = {}) {
  const n = nodeCount(points)
  if (n < 1) return null
  const pn = getNode(points, n - 1)
  if (!pn) return null
  const t = tangentOfDraft(points)
  const normal = { x: -t.y, y: t.x }
  const alt = options?.alt === true
  const reverse = options?.reverse === true
  const axis = alt ? t : normal
  const perp = alt ? normal : t
  const snapTarget = options?.snapTarget ?? null

  // ① 阶段 A 吸附到道路：求过起点 pn 且精确穿过 snapTarget、圆心在 axis 上的唯一圆
  if (snapTarget && Number.isFinite(snapTarget.x) && Number.isFinite(snapTarget.y)) {
    const dx = snapTarget.x - pn.x
    const dy = snapTarget.y - pn.y
    const d2 = dx * dx + dy * dy
    const dotAxis = dx * axis.x + dy * axis.y
    if (d2 > 1e-10 && Math.abs(dotAxis) > 1e-6) {
      const h = d2 / (2 * dotAxis)
      const radius = Math.abs(h)
      const center = { x: pn.x + axis.x * h, y: pn.y + axis.y * h }
      const startAngle = Math.atan2(pn.y - center.y, pn.x - center.x)
      const endAngle = Math.atan2(snapTarget.y - center.y, snapTarget.x - center.x)
      const forward = normalizeAngle(endAngle - startAngle)
      let sign
      if (alt) {
        const signed = Math.atan2(Math.sin(endAngle - startAngle), Math.cos(endAngle - startAngle))
        sign = signed >= 0 ? 1 : -1
      } else {
        sign = h >= 0 ? 1 : -1
      }
      if (reverse) sign = -sign
      let sweep = sign > 0 ? forward : forward - TAU
      if (Math.abs(sweep) < 1e-9) sweep = sign * 1e-6
      return {
        center,
        radius,
        startAngle,
        sweep,
        rawSweep: sweep,
        lastAngle: endAngle,
        sign,
        alt,
        reverse,
        preset: 'snap',
        endSnap: snapTarget,
        valid: radius >= halfWidthKm,
        locked: false,
      }
    }
  }

  // ② 自由光标：正侧 1/2 半圆弧（直径 = |h|），其余位置 1/4 或 3/4 圆弧；按住 Shift 反方向
  const dx = mouseWorld.x - pn.x
  const dy = mouseWorld.y - pn.y
  const h = dx * axis.x + dy * axis.y
  const along = dx * perp.x + dy * perp.y
  if (!(Math.abs(h) > 0)) return null

  if (Math.abs(along) <= Math.abs(h) * HALF_ARC_SLOPE) {
    const radius = Math.abs(h) / 2
    const center = { x: pn.x + axis.x * (h / 2), y: pn.y + axis.y * (h / 2) }
    const startAngle = Math.atan2(pn.y - center.y, pn.x - center.x)
    const baseSign = h >= 0 ? 1 : -1
    const sign = reverse ? -baseSign : baseSign
    const sweep = sign * Math.PI
    return {
      center,
      radius,
      startAngle,
      sweep,
      rawSweep: sweep,
      lastAngle: startAngle + sweep,
      sign,
      alt,
      reverse,
      preset: 'half',
      endSnap: null,
      valid: radius >= halfWidthKm,
      locked: false,
    }
  }

  const radius = Math.abs(h)
  const center = { x: pn.x + axis.x * h, y: pn.y + axis.y * h }
  const startAngle = Math.atan2(pn.y - center.y, pn.x - center.x)
  const endAngle = Math.atan2(mouseWorld.y - center.y, mouseWorld.x - center.x)
  const forward = normalizeAngle(endAngle - startAngle)
  let sign
  if (alt) {
    const signed = Math.atan2(Math.sin(endAngle - startAngle), Math.cos(endAngle - startAngle))
    sign = signed >= 0 ? 1 : -1
  } else {
    sign = h >= 0 ? 1 : -1
  }
  if (reverse) sign = -sign
  let sweep = sign > 0 ? forward : forward - TAU
  if (Math.abs(sweep) < 1e-9) sweep = sign * 1e-6
  const preset = Math.abs(sweep) > Math.PI ? 'three-quarter' : 'quarter'
  return {
    center,
    radius,
    startAngle,
    sweep,
    rawSweep: sweep,
    lastAngle: endAngle,
    sign,
    alt,
    reverse,
    preset,
    endSnap: null,
    valid: radius >= halfWidthKm,
    locked: false,
  }
}

/**
 * 阶段 B：在锁圆拖动扫角期间，将光标附近的道路吸附目标精确投影/求交到固定圆周上。
 * - 若目标点本身就在圆周 14 px 内：直接采用该点；
 * - 若目标是线段（含分离路 L/R 侧边）：沿段局部求固定圆 `(C, R)` 与线的精确交点。
 */
export function snapTargetOnCircle(arc, project, view, snap) {
  if (!arc?.locked || !snap || !view || !(view.scale > 0)) return null
  const scale = view.scale
  const distErrPx = Math.abs(Math.hypot(snap.x - arc.center.x, snap.y - arc.center.y) - arc.radius) * scale
  if (distErrPx <= 14) return snap

  if (snap.type === 'segment' && snap.road && Number.isInteger(snap.segment)) {
    const road = (project?.roads ?? []).find((r) => r?.id === snap.road)
    if (!road) return null
    const seg = segmentAt(road.points, snap.segment, !!road.closed)
    if (!seg) return null
    const evalPt = (t) => {
      if (snap.side === 'L' || snap.side === 'R') {
        const cw = targetCarriagewaysAtSegment(road, snap.segment, t, view)
        if (cw?.[snap.side]) return { x: cw[snap.side].x, y: cw[snap.side].y }
      }
      return pointAt(seg, t)
    }
    const f = (t) => {
      const p = evalPt(t)
      return Math.hypot(p.x - arc.center.x, p.y - arc.center.y) - arc.radius
    }
    // 在 snap.t 附近搜索变号区间并二分求精确交点
    const t0 = clamp(Number(snap.t) || 0.5, 0, 1)
    const span = 0.25
    const aMin = Math.max(0, t0 - span)
    const aMax = Math.min(1, t0 + span)
    const N = 16
    let bestT = null
    let bestDist = Infinity
    let prevT = aMin
    let prevF = f(prevT)
    for (let i = 1; i <= N; i++) {
      const curT = aMin + ((aMax - aMin) * i) / N
      const curF = f(curT)
      if (prevF === 0 || curF === 0 || (prevF < 0) !== (curF < 0)) {
        let lo = prevT
        let hi = curT
        let flo = prevF
        for (let k = 0; k < 14; k++) {
          const mid = (lo + hi) / 2
          const fm = f(mid)
          if (Math.abs(fm) < 1e-7) {
            lo = hi = mid
            break
          }
          if ((flo < 0) === (fm < 0)) {
            lo = mid
            flo = fm
          } else {
            hi = mid
          }
        }
        const hitT = (lo + hi) / 2
        const distToSnap = Math.abs(hitT - t0)
        if (distToSnap < bestDist) {
          bestDist = distToSnap
          bestT = hitT
        }
      }
      prevT = curT
      prevF = curF
    }
    if (bestT !== null) {
      const hitPt = evalPt(bestT)
      const screenDist = Math.hypot(hitPt.x - snap.x, hitPt.y - snap.y) * scale
      if (screenDist <= 32) {
        const centerPt = pointAt(seg, bestT)
        return {
          ...snap,
          t: bestT,
          x: hitPt.x,
          y: hitPt.y,
          visualX: hitPt.x,
          visualY: hitPt.y,
          ...(snap.side ? { centerX: centerPt.x, centerY: centerPt.y } : {}),
        }
      }
    }
  }
  return null
}

/**
 * 阶段 B：锁定后改扫角（正反顺/逆时针双向连续拖动；`Ctrl` 15° 取整；≥355° 钳 360°；支持道路吸附）。
 * @param {object} arc
 * @param {{x:number,y:number}} mouseWorld
 * @param {{ctrl?:boolean}} modifiers
 * @param {number} halfWidthKm
 * @param {{clampClose?:boolean, snapTarget?:object|null}} [options]
 */
export function updateLockedSweep(arc, mouseWorld, modifiers, halfWidthKm, options = {}) {
  if (!arc?.locked) return arc
  const endSnap = options?.snapTarget ?? null
  const pt = endSnap && Number.isFinite(endSnap.x) && Number.isFinite(endSnap.y) ? endSnap : mouseWorld
  const endAngle = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x)

  const hasTrack = Number.isFinite(arc.lastAngle) && Number.isFinite(arc.rawSweep)
  const prevAngle = hasTrack ? arc.lastAngle : arc.startAngle + arc.sweep
  const prevRaw = hasTrack ? arc.rawSweep : arc.sweep
  const dTheta = Math.atan2(Math.sin(endAngle - prevAngle), Math.cos(endAngle - prevAngle))

  let rawSweep
  if (hasTrack && Math.abs(dTheta) <= 1.25) {
    // 连续拖动：直接累加带符号角增量，跨过 0° 丝滑切向反方向（顺/逆时针双向自由扫角）
    rawSweep = clamp(prevRaw + dTheta, -TAU, TAU)
  } else {
    // 单次大角度跳变或无轨迹直调：保持当前方向
    const forward = normalizeAngle(endAngle - arc.startAngle)
    rawSweep = (arc.sign || 1) > 0 ? forward : forward - TAU
  }

  let sweep = rawSweep
  if (Math.abs(sweep) < 1e-9) sweep = (arc.sign || 1) * 1e-6
  if (modifiers?.ctrl && !endSnap) sweep = roundTo(ANGLE_STEP, sweep)
  if (Math.abs(sweep) < 1e-6) sweep = (arc.sign || 1) * 1e-6
  const nextSign = sweep >= 0 ? 1 : -1
  if (options.clampClose !== false && !endSnap && Math.abs(sweep) >= CLOSE_DEG) sweep = nextSign * TAU
  return {
    ...arc,
    sweep,
    rawSweep,
    lastAngle: endAngle,
    sign: nextSign,
    endSnap,
    valid: arc.radius >= halfWidthKm,
  }
}
