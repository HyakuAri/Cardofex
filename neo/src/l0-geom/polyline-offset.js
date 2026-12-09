/**
 * l0-geom · 健壮平行折线偏移（外侧圆角过渡 + 内侧自交回环裁剪）
 *
 * ── 为什么需要它（取代仅按顶点数 1:1 平移的简化版 `offsetPolyline`）──
 * 分离车行道（D12）在急转弯或低缩放（世界偏移量 `|d| = offsetPx / scale` 变大）时，
 * 简单逐顶点 miter 平移会在转弯内侧出现：
 * 1. 短段反向翻转（内侧点越过上一点倒走，直接穿进对向车道）；
 * 2. 曲率半径 `R < |d|` 处的内侧燕尾回环（bow-tie / swallowtail），使 L/R 两条车道交错相反；
 * 3. 外侧尖角被 miterLimit 削偏或甩出长刺。
 *
 * 本模块按"真实段法线 → 外侧圆弧包络 / 内侧求交 → 局部自交回环裁剪"生成严格单侧、无打结的平行折线，
 * 全纯几何实现，**零第三方依赖、不引入 Clipper 到主包**。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * `offsetPolylineClean()` 为纯函数，可传入 `statsOut` 记录 `{rawPoints, outPoints, loopsTrimmed, arcs}`。
 */

const EPS = 1e-12

/** 右手侧单位法线（世界 y 向下：+x 的右手侧是 +y） */
function rightNormal(dx, dy) {
  const len = Math.hypot(dx, dy)
  if (!(len > EPS)) return null
  return { x: -dy / len, y: dx / len, tx: dx / len, ty: dy / len, len }
}

/** 两条线段 (a→b) 与 (c→d) 的精确交点（不含端点极近处） */
function segmentIntersection(a, b, c, d, margin = 1e-9) {
  const rX = b.x - a.x
  const rY = b.y - a.y
  const sX = d.x - c.x
  const sY = d.y - c.y
  const denom = rX * sY - rY * sX
  if (Math.abs(denom) <= EPS) return null
  const qpX = c.x - a.x
  const qpY = c.y - a.y
  const t = (qpX * sY - qpY * sX) / denom
  const u = (qpX * rY - qpY * rX) / denom
  if (t < -margin || t > 1 + margin || u < -margin || u > 1 + margin) return null
  const tc = t < 0 ? 0 : t > 1 ? 1 : t
  return { x: a.x + tc * rX, y: a.y + tc * rY, t: tc, u }
}

/** 点 p 到线段 (a→b) 的距离平方 */
function pointToSegDistSq(px, py, a, b) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lenSq = dx * dx + dy * dy
  let t = lenSq > EPS ? ((px - a.x) * dx + (py - a.y) * dy) / lenSq : 0
  if (t < 0) t = 0
  else if (t > 1) t = 1
  const qx = a.x + t * dx
  const qy = a.y + t * dy
  const ex = px - qx
  const ey = py - qy
  return ex * ex + ey * ey
}

/** 点 p 到原始中心折线的最短距离平方 */
function minDistSqToPolyline(px, py, pts, closed) {
  let best = Infinity
  const segCount = closed ? pts.length : pts.length - 1
  for (let i = 0; i < segCount; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const d2 = pointToSegDistSq(px, py, a, b)
    if (d2 < best) best = d2
  }
  return best
}

/** 去重连续零长点 */
function dedupePoints(points, closed) {
  const out = []
  for (const p of points) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
    const last = out[out.length - 1]
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) {
      out.push(p._innerConn || p._innerEnd ? p : { x: p.x, y: p.y })
    }
  }
  if (closed && out.length > 2) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-9) out.pop()
  }
  return out
}

/** 多边形有向面积（闭合环防内缩翻转） */
function signedArea(pts) {
  let area = 0
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % n]
    area += a.x * b.y - b.x * a.y
  }
  return area * 0.5
}

function pushUnique(arr, pt) {
  const last = arr[arr.length - 1]
  if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 1e-9) arr.push(pt)
}

/**
 * 判断候选自交回环 `loopPts` 是否属于“偏移产生的非法内侧打结回环”。
 * 依据：真正的大尺度 8 字路外环各点与中心线保持 `≈ |d|`；而内侧燕尾/发卡回环被困在
 * 中心线 `|d|` 管内，其局部弧长有限且内部点距中心线严格小于 `|d| × 0.96`。
 */
function isInvalidInnerLoop(loopPts, origPts, closed, absD) {
  if (!loopPts.length) return false
  let arcLen = 0
  for (let k = 1; k < loopPts.length; k++) {
    arcLen += Math.hypot(loopPts[k].x - loopPts[k - 1].x, loopPts[k].y - loopPts[k - 1].y)
  }
  // 局部急弯回环的尺度上限（避免误伤极大型合法 8 字立交）
  if (arcLen > Math.max(absD * 24, 1e-4)) return false

  const threshSq = (absD * 0.96) * (absD * 0.96)
  // 抽样检查回环顶点与各段中点（至少有一个严格闯入 |d| 管内即判定为内侧打结回环）
  for (let k = 0; k < loopPts.length; k++) {
    const p = loopPts[k]
    if (minDistSqToPolyline(p.x, p.y, origPts, closed) < threshSq) return true
    if (k + 1 < loopPts.length) {
      const mx = (p.x + loopPts[k + 1].x) * 0.5
      const my = (p.y + loopPts[k + 1].y) * 0.5
      if (minDistSqToPolyline(mx, my, origPts, closed) < threshSq) return true
    }
  }
  return false
}

/** 裁掉开放折线的内侧自交回环（贪心先裁最宽局部回环，消除多重燕尾结） */
function trimOpenLoops(raw, origPts, absD, stats) {
  const pts = raw.slice()
  const maxWindow = 64
  let i = 0
  let guard = 0
  while (i < pts.length - 3 && guard < 4000) {
    guard += 1
    const a = pts[i]
    const b = pts[i + 1]
    let cutAt = -1
    let cutPt = null
    const jMax = Math.min(pts.length - 2, i + maxWindow)
    for (let j = jMax; j >= i + 2; j--) {
      const hit = segmentIntersection(a, b, pts[j], pts[j + 1], 1e-9)
      if (!hit) continue
      const loop = [hit, ...pts.slice(i + 1, j + 1), hit]
      if (isInvalidInnerLoop(loop, origPts, false, absD)) {
        cutAt = j
        cutPt = { x: hit.x, y: hit.y }
        break
      }
    }
    if (cutAt >= 0 && cutPt) {
      pts.splice(i + 1, cutAt - i, cutPt)
      stats.loopsTrimmed += 1
      // 回退一步，捕捉紧贴前一段的级联回环
      if (i > 0) i -= 1
    } else {
      i += 1
    }
  }
  return dedupePoints(pts, false)
}

/** 裁掉闭合环的内侧自交回环（支持跨过 0 号点的转角） */
function trimClosedLoops(raw, origPts, absD, stats) {
  let pts = dedupePoints(raw, true)
  const origArea = signedArea(origPts)
  let guard = 0
  let changed = true
  while (changed && pts.length >= 4 && guard < 200) {
    changed = false
    guard += 1
    const m = pts.length
    outer: for (let i = 0; i < m; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % m]
      for (let step = 2; step <= Math.min(m - 2, 48); step++) {
        const j = (i + step) % m
        const c = pts[j]
        const d = pts[(j + 1) % m]
        const hit = segmentIntersection(a, b, c, d, 1e-9)
        if (!hit) continue

        // 两条候选弧：前向 (i+1..j) 与反向 (j+1..i)
        const fwd = [hit]
        for (let k = (i + 1) % m; k !== (j + 1) % m; k = (k + 1) % m) fwd.push(pts[k])
        fwd.push(hit)

        const bwd = [hit]
        for (let k = (j + 1) % m; k !== (i + 1) % m; k = (k + 1) % m) bwd.push(pts[k])
        bwd.push(hit)

        const cutFwd = fwd.length <= bwd.length && isInvalidInnerLoop(fwd, origPts, true, absD)
        const cutBwd = !cutFwd && bwd.length < fwd.length && isInvalidInnerLoop(bwd, origPts, true, absD)
        if (cutFwd) {
          // 保留反向弧 + hit
          const kept = [{ x: hit.x, y: hit.y }]
          for (let k = (j + 1) % m; k !== (i + 1) % m; k = (k + 1) % m) kept.push(pts[k])
          pts = dedupePoints(kept, true)
          stats.loopsTrimmed += 1
          changed = true
          break outer
        }
        if (cutBwd) {
          const kept = [{ x: hit.x, y: hit.y }]
          for (let k = (i + 1) % m; k !== (j + 1) % m; k = (k + 1) % m) kept.push(pts[k])
          pts = dedupePoints(kept, true)
          stats.loopsTrimmed += 1
          changed = true
          break outer
        }
      }
    }
  }
  // 防内缩反转：若闭合环缩过头导致绕向翻面（跑到对向一侧），退回几何中心避免穿出外环
  if (pts.length >= 3 && Math.abs(origArea) > EPS) {
    const newArea = signedArea(pts)
    if (origArea * newArea <= 0) {
      let cx = 0
      let cy = 0
      for (const p of origPts) {
        cx += p.x
        cy += p.y
      }
      cx /= origPts.length
      cy /= origPts.length
      return origPts.map((p) => ({ x: cx + (p.x - cx) * 0.05, y: cy + (p.y - cy) * 0.05 }))
    }
  }
  return pts
}

/**
 * 健壮平行折线偏移（外侧圆角包络 + 内侧回环裁剪）。
 *
 * @param {Array<{x:number, y:number}>} points
 * @param {number} distance 有符号偏移（正 = 右手侧，负 = 左手侧）
 * @param {{closed?:boolean, miterLimit?:number, arcStepRad?:number, statsOut?:object}} [options]
 * @returns {Array<{x:number, y:number}>}
 */
export function offsetPolylineClean(points, distance, options = {}) {
  if (!Array.isArray(points) || points.length < 2) return []
  const d = Number(distance)
  const closed = options.closed === true
  const pts = dedupePoints(points, closed)
  if (pts.length < 2) return []
  if (!Number.isFinite(d) || d === 0) return pts.map((p) => ({ x: p.x, y: p.y }))

  const absD = Math.abs(d)
  const arcStepRad = options.arcStepRad > 0 ? options.arcStepRad : 0.32 // ~18° 一步
  const miterLimit = options.miterLimit > 0 ? options.miterLimit : 2
  const stats = { rawPoints: 0, outPoints: 0, loopsTrimmed: 0, arcs: 0 }

  // ① 为每条非零段生成平移线段 S[i] = (a → b)
  const segCount = closed ? pts.length : pts.length - 1
  const segs = []
  for (let i = 0; i < segCount; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const n = rightNormal(b.x - a.x, b.y - a.y)
    if (!n) continue
    const nx = n.x * d
    const ny = n.y * d
    segs.push({
      a: { x: a.x + nx, y: a.y + ny },
      b: { x: b.x + nx, y: b.y + ny },
      pivotEnd: b,
      tx: n.tx,
      ty: n.ty,
      nx,
      ny,
      len: n.len,
    })
  }
  if (!segs.length) return pts.map((p) => ({ x: p.x, y: p.y }))
  if (segs.length === 1) return [segs[0].a, segs[0].b]

  // ② 逐转角拼接：外侧圆弧包络，内侧求交或留给裁剪器收割
  const raw = []
  if (!closed) pushUnique(raw, segs[0].a)

  const joinCount = closed ? segs.length : segs.length - 1
  for (let i = 0; i < joinCount; i++) {
    const s0 = segs[i]
    const s1 = segs[(i + 1) % segs.length]
    const pivot = s0.pivotEnd
    const cross = s0.tx * s1.ty - s0.ty * s1.tx
    const dot = Math.max(-1, Math.min(1, s0.tx * s1.tx + s0.ty * s1.ty))

    // 近共线同向：直接取中点
    if (Math.abs(cross) < 1e-8 && dot > 0) {
      pushUnique(raw, { x: (s0.b.x + s1.a.x) * 0.5, y: (s0.b.y + s1.a.y) * 0.5 })
      continue
    }

    const isInner = cross * d > 0
    if (isInner) {
      // 内侧转角：优先直接裁到相邻两段真实交点
      const hit = segmentIntersection(s0.a, s0.b, s1.a, s1.b, 1e-9)
      if (hit) {
        pushUnique(raw, { x: hit.x, y: hit.y })
      } else {
        // 相邻段未直接相交（极短段或连续弯曲 R < |d|）：先保留原端点供步骤 ③ 裁回环，
        // 同时附带内侧角平分线兜底点；若步骤 ③ 仍无法消掉（两腿在相交前就结束了），再折叠到内侧楔心
        const sx = s0.nx + s1.nx
        const sy = s0.ny + s1.ny
        const sl = Math.hypot(sx, sy)
        const bx = sl > EPS ? sx / sl : -s0.tx
        const by = sl > EPS ? sy / sl : -s0.ty
        const reach = Math.min(s0.len, s1.len) * 0.9
        const fallback = { x: pivot.x + bx * reach, y: pivot.y + by * reach }
        pushUnique(raw, { x: s0.b.x, y: s0.b.y, _innerConn: fallback })
        pushUnique(raw, { x: s1.a.x, y: s1.a.y, _innerEnd: true })
      }
      continue
    }

    // 外侧转角（含 180° 折返）：小转角走精确 miter，较大转角走平滑圆弧（恒距 |d|，不甩刺、不削角）
    const theta = Math.atan2(Math.abs(cross), dot)
    const cosHalf = Math.cos(theta * 0.5)
    if (theta <= 0.28 && cosHalf > 1 / miterLimit) {
      // 射线求交得到精确 miter 点
      const denom = s0.tx * s1.ty - s0.ty * s1.tx
      if (Math.abs(denom) > EPS) {
        const t = ((s1.a.x - s0.b.x) * s1.ty - (s1.a.y - s0.b.y) * s1.tx) / denom
        pushUnique(raw, { x: s0.b.x + s0.tx * t, y: s0.b.y + s0.ty * t })
        continue
      }
    }

    const a0 = Math.atan2(s0.b.y - pivot.y, s0.b.x - pivot.x)
    // 外侧弧绕向与转弯方向一致（cross > 0 → 顺时针 +θ；cross < 0 → 逆时针 -θ）
    const sweep = cross >= 0 ? theta : -theta
    const steps = Math.max(2, Math.ceil(theta / arcStepRad))
    stats.arcs += 1
    for (let k = 0; k <= steps; k++) {
      const ang = a0 + (sweep * k) / steps
      pushUnique(raw, { x: pivot.x + Math.cos(ang) * absD, y: pivot.y + Math.sin(ang) * absD })
    }
  }

  if (!closed) pushUnique(raw, segs[segs.length - 1].b)
  stats.rawPoints = raw.length

  // ③ 裁剪内侧自交回环（彻底根除急弯蝴蝶结/对向穿越）
  const trimmed = closed ? trimClosedLoops(raw, pts, absD, stats) : trimOpenLoops(raw, pts, absD, stats)
  // ④ 若仍有未被回环裁剪吞掉的孤立内侧跨接段（极短 2 段发卡弯在相交前就结束），折叠到内侧角平分线楔心
  const clean = []
  for (let i = 0; i < trimmed.length; i++) {
    const cur = trimmed[i]
    const next = trimmed[i + 1]
    if (cur._innerConn && next?._innerEnd) {
      pushUnique(clean, cur._innerConn)
      i += 1
    } else {
      pushUnique(clean, { x: cur.x, y: cur.y })
    }
  }
  stats.outPoints = clean.length
  if (options.statsOut && typeof options.statsOut === 'object') Object.assign(options.statsOut, stats)
  return clean
}
