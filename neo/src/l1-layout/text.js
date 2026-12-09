/**
 * l1-layout · 文字测量、字形步进与碰撞足迹（C 线 · 标注的第 1 段）
 *
 * 路名（沿路逐字）、面名、POI 标签都要回答两个问题：**这段字有多宽**、**它占多大地方**。
 * 本模块只做这两件事，不决定"放在哪"（那是 `road-label.js` 的活）。
 *
 * ── 为什么手写而不是引库 ─────────────────────────────────────
 * - 文字测量没有跨环境库：浏览器里是 `ctx.measureText`，node 测试里必须是**确定性假测器**，
 *   否则测试跑不起、结果不可复现。所以测量做成**注入**：`createMeasurer(fn)`，
 *   不给 `fn` 时用保守的字符宽度估计（CJK 1em / ASCII 0.55em）。
 * - 碰撞盒是"沿路径的一串四边形"，需要 SAT；量很小（一个标签 ≤ 6 个盒），
 *   引 SAT 库不如 40 行写完，还省一个依赖。
 *
 * ── 与渲染后端的边界 ─────────────────────────────────────────
 * 本模块产出的是**世界坐标**的盒子（宽度由屏幕 px / view.scale 折回世界），
 * 后端（`l3-backend/canvas.js`）不参与碰撞，只按 `DrawItem` 逐字绘制。
 * 两边用的是同一套字宽（浏览器里都是 `measureText`），所以标签模块算的"放得下"
 * 与后端实际画出来的长度一致；即使差一点，后端也会把整段居中于路径，不会跑出去。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `createMeasurer().stats()` 给出缓存条数；`createCollider().stats()` 给出
 * 已放置足迹数、宽相位测试次数、窄相位命中次数 —— 碰撞开销与丢弃原因都能报出来。
 */

/** 与 `l3-backend/canvas.js` 的 `DEFAULT_FONT` 保持一致（同一个字体栈，测量才对得上） */
export const DEFAULT_FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", "Noto Sans SC", sans-serif'

/** 行高倍数：碰撞盒高度 = 字号 × 1.2（与常规正文行高一致） */
export const LINE_HEIGHT = 1.2

/** 全角字符（CJK、假名、谚文、全角标点）—— 宽度按 1 em 估 */
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/

/**
 * 单字符宽度估计（没有 `measureText` 时的兜底）。
 * 这是**保守上界**：估宽一点，碰撞盒宁大勿小，不会出现"看着放下了其实叠字"。
 * @param {string} ch
 * @param {number} fontSize CSS px
 * @returns {number}
 */
export function estimateCharWidth(ch, fontSize) {
  if (!ch) return 0
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 17
  if (WIDE.test(ch)) return size
  if (ch === ' ') return size * 0.28
  if (/[0-9]/.test(ch)) return size * 0.56
  if (/[A-Z]/.test(ch)) return size * 0.64
  if (/[a-z]/.test(ch)) return size * 0.52
  return size * 0.5
}

/**
 * 把"量一段文本多宽"包成带缓存的测器。
 *
 * `measureText` 的签名按 Canvas 原样：`(text, {fontSize, fontFamily}) -> number | {width}`。
 * 缓存键含字号与字体，换样式不会串。
 * @param {((text:string, style:{fontSize:number, fontFamily:string}) => number|{width:number})|null} [measureText]
 * @returns {((text:string, style?:{fontSize?:number, fontFamily?:string}) => number) & {stats:() => object}}
 */
export function createMeasurer(measureText) {
  const fn = typeof measureText === 'function' ? measureText : null
  const cache = new Map()

  const measurer = (text, style = {}) => {
    const s = text == null ? '' : String(text)
    const fontSize = Number.isFinite(style.fontSize) && style.fontSize > 0 ? style.fontSize : 17
    const fontFamily = style.fontFamily || DEFAULT_FONT_FAMILY
    const key = `${fontSize}\u0000${fontFamily}\u0000${s}`
    const hit = cache.get(key)
    if (hit !== undefined) return hit

    let width = NaN
    if (fn) {
      try {
        const r = fn(s, { fontSize, fontFamily })
        width = typeof r === 'number' ? r : r && Number.isFinite(r.width) ? r.width : NaN
      } catch {
        width = NaN
      }
    }
    if (!Number.isFinite(width) || width < 0) {
      width = 0
      for (const ch of Array.from(s)) width += estimateCharWidth(ch, fontSize)
    }
    cache.set(key, width)
    return width
  }

  measurer.stats = () => ({ cached: cache.size })
  return measurer
}

/**
 * 逐字步进：每个字的 advance 与起点偏移，总宽是最后一个字的 offset + advance。
 * 后端（`canvas.js`）用同一套规则排字，所以这里的"总宽"就是画出来的长度。
 * @param {string} text
 * @param {{fontSize?:number, fontFamily?:string}} style
 * @param {(text:string, style?:object) => number} measure
 * @returns {{glyphs:Array<{ch:string, advance:number, offset:number}>, total:number}}
 */
export function glyphAdvances(text, style, measure) {
  const s = text == null ? '' : String(text)
  const glyphs = []
  let total = 0
  for (const ch of Array.from(s)) {
    const advance = measure(ch, style)
    glyphs.push({ ch, advance, offset: total })
    total += advance
  }
  return { glyphs, total }
}

/**
 * 标签行高（世界单位或 px，调用方自己保持同一单位）。
 * @param {number} fontSize
 * @returns {number}
 */
export function textHeight(fontSize) {
  const size = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 17
  return size * LINE_HEIGHT
}

/* ============================================================
 * 路径几何小工具（不做插值之外的任何事）
 * ============================================================ */

/**
 * 折线累计长度。
 * @param {Array<{x:number, y:number}>} points
 * @returns {number[]}
 */
export function cumulativeLengths(points) {
  const cum = new Array(points.length)
  if (points.length === 0) return cum
  cum[0] = 0
  for (let i = 1; i < points.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y)
  }
  return cum
}

/**
 * 折线上按弧长取点与切线角。
 * @param {Array<{x:number, y:number}>} points
 * @param {number} distance
 * @param {number[]} [cum] 已算好的累计长度（省一次遍历）
 * @returns {{x:number, y:number, angle:number}}
 */
export function pointAtPathDistance(points, distance, cum) {
  const acc = cum || cumulativeLengths(points)
  const total = acc[acc.length - 1] || 0
  if (points.length === 0) return { x: 0, y: 0, angle: 0 }
  if (points.length === 1 || total <= 0) return { x: points[0].x, y: points[0].y, angle: 0 }
  const d = Math.max(0, Math.min(total, distance))
  let i = 1
  while (i < points.length - 1 && acc[i] < d) i++
  const a = points[i - 1]
  const b = points[i]
  const seg = acc[i] - acc[i - 1]
  const t = seg > 0 ? (d - acc[i - 1]) / seg : 0
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    angle: seg > 0 ? Math.atan2(b.y - a.y, b.x - a.x) : 0,
  }
}

/* ============================================================
 * 碰撞足迹
 * ============================================================ */

/** 点集的轴对齐包围盒 */
export function aabbOfPoints(points) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY }
}

/** AABB 是否相交（含接触；碰撞宁可多判一点） */
export function aabbOverlap(a, b) {
  return !!a && !!b && a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

/**
 * 把一条路径变成"沿路径的一串四边形"（标签足迹）。
 *
 * 为什么不是一个大矩形：弯路的大矩形会把路外的空白也占掉，别的标签明明放得下却被挤走。
 * 分块长度 = 行高，块数 ≈ 标签长 / 行高（17 px 字号、4 个字 ≈ 4 块）。
 *
 * @param {Array<{x:number, y:number}>} points 世界坐标
 * @param {number} height 行高（世界单位）
 * @param {{padding?:number}} [options] 额外外扩（世界单位）
 * @returns {{boxes:Array<Array<{x:number,y:number}>>, aabb:{minX:number,minY:number,maxX:number,maxY:number}|null}}
 */
export function pathFootprint(points, height, options = {}) {
  const pts = Array.isArray(points) ? points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) : []
  const h = Number.isFinite(height) && height > 0 ? height : 1e-9
  const pad = Number.isFinite(options.padding) && options.padding > 0 ? options.padding : 0
  if (pts.length < 2) return { boxes: [], aabb: null }

  const half = h / 2 + pad
  const cum = cumulativeLengths(pts)
  const total = cum[cum.length - 1]
  if (!(total > 0)) return { boxes: [], aabb: null }

  // 两端各外扩 pad：把首尾点沿切线推出去，标签之间的空隙才算得进去
  const head = pointAtPathDistance(pts, 0, cum)
  const tail = pointAtPathDistance(pts, total, cum)
  const ext = [
    { x: head.x - Math.cos(head.angle) * pad, y: head.y - Math.sin(head.angle) * pad },
    ...pts,
    { x: tail.x + Math.cos(tail.angle) * pad, y: tail.y + Math.sin(tail.angle) * pad },
  ]
  const extCum = cumulativeLengths(ext)
  const extTotal = extCum[extCum.length - 1]
  const chunks = Math.max(1, Math.ceil(extTotal / h))
  const boxes = []
  for (let i = 0; i < chunks; i++) {
    const a = (i / chunks) * extTotal
    const b = ((i + 1) / chunks) * extTotal
    const pa = pointAtPathDistance(ext, a, extCum)
    const pb = pointAtPathDistance(ext, b, extCum)
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const len = Math.hypot(dx, dy) || 1
    const nx = (-dy / len) * half
    const ny = (dx / len) * half
    boxes.push([
      { x: pa.x - nx, y: pa.y - ny },
      { x: pb.x - nx, y: pb.y - ny },
      { x: pb.x + nx, y: pb.y + ny },
      { x: pa.x + nx, y: pa.y + ny },
    ])
  }
  const aabb = aabbOfPoints(boxes.flat())
  return { boxes, aabb }
}

/**
 * 两个凸多边形（四边形）是否相交：分离轴定理。
 * @param {Array<{x:number,y:number}>} a
 * @param {Array<{x:number,y:number}>} b
 * @returns {boolean}
 */
export function boxesOverlap(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length < 3 || b.length < 3) return false
  return !hasSeparatingAxis(a, b) && !hasSeparatingAxis(b, a)
}

function hasSeparatingAxis(poly, other) {
  for (let i = 0; i < poly.length; i++) {
    const p1 = poly[i]
    const p2 = poly[(i + 1) % poly.length]
    const nx = p2.y - p1.y
    const ny = p1.x - p2.x
    if (nx === 0 && ny === 0) continue
    let minA = Infinity
    let maxA = -Infinity
    let minB = Infinity
    let maxB = -Infinity
    for (const p of poly) {
      const d = p.x * nx + p.y * ny
      if (d < minA) minA = d
      if (d > maxA) maxA = d
    }
    for (const p of other) {
      const d = p.x * nx + p.y * ny
      if (d < minB) minB = d
      if (d > maxB) maxB = d
    }
    if (maxA < minB || maxB < minA) return true
  }
  return false
}

/**
 * 碰撞器：按"先到先得"接纳足迹；新足迹与已接纳的任一盒相交就拒绝。
 *
 * 宽相位用标签级 AABB（一个标签一个），窄相位才逐盒 SAT。
 * 屏幕上的标签数量是几百的量级，这个结构够用，不需要 rbush
 * （rbush 留给 10 万要素的命中查询，见 `l0-spatial`）。
 * @returns {{tryAdd:(fp:{boxes:Array, aabb:object|null}) => boolean, size:number, stats:()=>object}}
 */
export function createCollider() {
  /** @type {Array<{boxes:Array, aabb:object}>} */
  const placed = []
  let broadTests = 0
  let narrowHits = 0

  return {
    tryAdd(fp) {
      if (!fp || !fp.aabb || fp.boxes.length === 0) return true
      for (const other of placed) {
        broadTests += 1
        if (!aabbOverlap(other.aabb, fp.aabb)) continue
        for (const box of fp.boxes) {
          for (const o of other.boxes) {
            if (boxesOverlap(box, o)) {
              narrowHits += 1
              return false
            }
          }
        }
      }
      placed.push({ boxes: fp.boxes, aabb: fp.aabb })
      return true
    },
    get size() {
      return placed.length
    },
    stats: () => ({ placed: placed.length, broadTests, narrowHits }),
  }
}
