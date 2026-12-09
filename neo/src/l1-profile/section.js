/**
 * l1-profile · 车道 → 绘制规格（决策 D12 的第二段）
 *
 * 输入一份车道规格（`{width, count, divided, separator}`，单位都是**参考 px @20% 缩放**），
 * 输出**画一条路要用的全部数值**。这一步不碰几何（不生成路径），只做算术。
 *
 * ── 模型（D12 · 12.2）────────────────────────────────────────────
 * ```
 * divided = false:  total = count × width
 * divided = true :  lanesL = ceil(count/2), lanesR = floor(count/2)
 *                   cwL = lanesL × width, cwR = lanesR × width
 *                   total = cwL + cwR + sep
 *                   delta = (cwR − cwL) / 2      // 整条带中心相对中线的偏移
 * ```
 * **中线（= 隔离带中心）是锚点，永远不动**；变宽只让两侧向外扩。
 * 奇数车道时整条带不对称，但锚点仍在中线——这就是 `delta` 的全部含义。
 *
 * ── 怎么画（D12 · 12.3，用户 2026-12-02 确认）────────────────────
 * **两段独立道路**：每条车行道各自 casing + surface，中间那道缝**什么都不画**。
 * ```
 * divided=false:  1 × (casing + surface)，中心在中线上
 * divided=true :  2 × (casing + surface)，中心分别在 ±(sep/2 + 车行道宽/2)
 *                 缝 = 真空的，透出底下的地图（绿地就露绿）
 * ```
 * 所以 `delta`（整条带中心）**只用于算外沿与断言**，不是绘制锚点；
 * 绘制锚点是 `carriageways[i].offset`。
 *
 * ⚠ **结构不通单边**：`structure` / `level` / `spans` 永远是**整条路**的属性。
 * 是桥就两条车行道一起是桥，不允许"左边桥、右边地面"（用户 2026-12-02 明确）。
 * 本模块因此不提供任何按车行道的结构字段 —— 要分开就得拆成两条路。
 *
 * ── 变宽怎么画（凸弧，用户已确认允许）──────────────────────────────
 * `ctx.stroke()` 一条路径只有一个 `lineWidth`，宽度变就必须**切段**。
 * 切段后相邻两段在同一个节点相交，两个圆帽**同心**（半径不同）→ 大圆包小圆 → 轮廓平滑。
 * `sectionSteps()` 给出该切几段：步长按**屏幕 px** 算（D4 之后宽度本身就是屏幕量），
 * 所以段数与缩放无关，典型 6–10 段。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────────
 * `expandSection()` 的返回值本身就是可观测数据（测试逐字段断言）；
 * `sectionSteps()` 返回段数与每段的宽度，出问题时能直接看出是哪一段对不上。
 *
 * @see docs/决策记录.md · D12 · 12.2 / 12.3 / 12.6
 */

import { offsetPolylineClean } from '../l0-geom/polyline.js'
import { STRIDE, flatten } from '../l0-geom/bezier.js'
import { resolveLanes } from './lanes.js'

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

/**
 * 一条车行道的绘制位置。
 * @typedef {Object} SectionCarriageway
 * @property {'L'|'R'|'C'} side   L / R = 分离路的左右车行道；C = 未分离的整条带子
 * @property {number} offset      车行道中心相对中线的横向偏移（**正 = 走向右手侧**）
 * @property {number} width       车行道宽度
 */

/**
 * 绘制规格（全部是**参考 px @20% 缩放**，进渲染前还要过 `l1-style/width` 的 D4 曲线）。
 * @typedef {Object} Section
 * @property {number} width              第一条车道宽（含呼吸）
 * @property {number} step               每多一条车道增加多少
 * @property {number} count              总车道数
 * @property {boolean} divided
 * @property {number} cwL                左车行道宽（未分离时 = total/2，仅为让下面两式统一）
 * @property {number} cwR                右车行道宽（同上）
 * @property {number} sep                隔离带宽度（未分离恒 0）
 * @property {number} total              总宽 = cwL + cwR + sep
 * @property {number} delta              整条带中心相对中线的偏移；separator 仍画在中线上
 * @property {number} carriagewayCount   1 | 2
 * @property {SectionCarriageway[]} carriageways  画箭头 / 算 attach 落点时用
 */

/**
 * 车行道宽度：`第一条车道 + (车道数-1) × 每多一条`（D12 · 12.2）。
 *
 * 为什么不是 `车道数 × 单车道宽`：第一条车道带"两侧呼吸宽度"（比纯车道宽），
 * 后面每条只是纯车道。所以 3.5 m 起步、每加一条 +3 m。
 * @param {number} n 车道数（<1 时返回 0）
 * @param {number} width 第一条车道宽
 * @param {number} step 每多一条车道增加多少
 * @returns {number}
 */
function carriagewayWidth(n, width, step) {
  const lanes = Math.max(0, Math.trunc(n) || 0)
  if (lanes === 0) return 0
  return width + (lanes - 1) * step
}

/**
 * 车道规格 → 绘制规格。**纯算术，无几何**。
 *
 * ⚠ 入参应当是**已经过 `resolveLanes`（`lanes.js`）校验/钳制**的规格：
 * 本函数只做防御性的内部一致性钳制（`divided` 时 `count ≥ 2`、`sep ≤ cwL+cwR`），
 * **不钳 `width`** —— 宽度的 [0.6, 64] 钳制属于 D4，在 `l1-style/width` 里做。
 * 直接喂未校验的数值（如 `width: 1e9`）会得到同样夸张的 `total`，那是调用方的问题。
 * @param {{width:number, step:number, count:number, divided:boolean, separator:number}} spec
 * @returns {Section}
 */
export function expandSection(spec) {
  const width = Math.max(0, Number(spec?.width) || 0)
  const step = Math.max(0, Number(spec?.step) || 0)
  const divided = spec?.divided === true
  let count = Math.max(1, Math.trunc(Number(spec?.count) || 1))
  // 防御：divided 但车道数不足 2 时 lanesR 会是 0 → 右车行道零宽
  if (divided) count = Math.max(2, count)

  if (!divided) {
    const total = carriagewayWidth(count, width, step)
    return {
      width,
      step,
      count,
      divided: false,
      cwL: total / 2,
      cwR: total / 2,
      sep: 0,
      total,
      delta: 0,
      carriagewayCount: 1,
      carriageways: [{ side: 'C', offset: 0, width: total }],
    }
  }

  const explicitL = Number.isFinite(Number(spec?.left)) && Number(spec.left) >= 1 ? Math.trunc(Number(spec.left)) : null
  const explicitR = Number.isFinite(Number(spec?.right)) && Number(spec.right) >= 1 ? Math.trunc(Number(spec.right)) : null
  const lanesL = explicitL ?? Math.ceil(count / 2)
  const lanesR = explicitR ?? Math.floor(count / 2)
  if (explicitL || explicitR) count = lanesL + lanesR
  const cwL = carriagewayWidth(lanesL, width, step)
  const cwR = carriagewayWidth(lanesR, width, step)
  // sep 的上限是"两条车行道之和"：超过这个数，画面读起来就是两条独立的路（D12 · 12.5）
  const sep = clamp(Number(spec?.separator) || 0, 0, Math.max(0, cwL + cwR))
  const total = cwL + cwR + sep
  return {
    width,
    step,
    count,
    divided: true,
    cwL,
    cwR,
    sep,
    total,
    delta: (cwR - cwL) / 2,
    carriagewayCount: 2,
    carriageways: [
      { side: 'L', offset: -(sep / 2 + cwL / 2), width: cwL },
      { side: 'R', offset: +(sep / 2 + cwR / 2), width: cwR },
    ],
  }
}

/**
 * 一条路 → 绘制规格（`resolveLanes` + `expandSection` 的组合，调用方通常用这个）。
 * @param {import('../l2-scene/types.js').Road} road
 * @param {{stats?:object, lanes?:object}} [options]
 * @returns {{section:Section, warnings:string[]}}
 */
export function sectionOf(road, options = {}) {
  const r = resolveLanes(road, options)
  const section = expandSection({
    width: r.width,
    step: r.step,
    count: r.count,
    divided: r.divided,
    separator: r.separator,
    left: r.left,
    right: r.right,
  })
  return { section, warnings: r.warnings }
}

/**
 * 单行道接到某条车行道时，端点要横向偏移多少（D12 · 12.6）。
 * 返回值是**相对中线的偏移**（正 = 走向右手侧），单位与 `Section` 一致（参考 px）。
 * `side` 不合法（例如接了未分离的路却给了 'L'）→ 0（不偏移）。
 * @param {Section} section 被接入那条路的绘制规格
 * @param {'L'|'R'|'C'|null|undefined} side
 * @returns {number}
 */
export function attachOffset(section, side) {
  if (!section || !side) return 0
  const found = section.carriageways.find((c) => c.side === side)
  return found ? found.offset : 0
}

/**
 * 两个绘制规格之间的线性插值（**在"绘制量"上插值，不在"车道数"上插值**）。
 *
 * 车道数只能是整数，2.5 车道没有意义；但"带子宽 10.5 → 14"可以连续过渡。
 * 所以过渡段只插值 `cwL / cwR / sep / total / delta` 这几个**连续绘制量**。
 * @param {Section} a @param {Section} b @param {number} t 0..1
 * @returns {Section & {t:number}}
 */
export function interpolateSection(a, b, t) {
  const u = clamp(Number(t) || 0, 0, 1)
  const lerp = (x, y) => x + (y - x) * u
  const cwL = lerp(a.cwL, b.cwL)
  const cwR = lerp(a.cwR, b.cwR)
  const sep = lerp(a.sep, b.sep)
  const total = cwL + cwR + sep
  const delta = (cwR - cwL) / 2
  const divided = sep > 0 || a.divided || b.divided
  const carriageways = divided
    ? [
        { side: 'L', offset: -(sep / 2 + cwL / 2), width: cwL },
        { side: 'R', offset: +(sep / 2 + cwR / 2), width: cwR },
      ]
    : [{ side: 'C', offset: 0, width: total }]
  return {
    width: lerp(a.width, b.width),
    count: u < 0.5 ? a.count : b.count,
    divided,
    cwL,
    cwR,
    sep,
    total,
    delta,
    carriagewayCount: divided ? 2 : 1,
    carriageways,
    t: u,
  }
}

/**
 * 变宽过渡要切几段、每段多宽（D12 · 12.3 的凸弧）。
 *
 * 判据：相邻两段的**横向变化**必须小于 `stepPx`，否则圆帽包不住、外沿会出现台阶。
 * 横向变化取三者最大：
 * - `|Δtotal|` —— 外沿两边各动一半；
 * - `|Δdelta| × 2` —— 整条带横向移动，两条边同向各动一份；
 * - `|Δsep|` —— 隔离带自己变宽。
 *
 * ⚠ 单位是**屏幕 px**（调之前先过 `l1-style/width` 的 D4 曲线）。所以段数与缩放无关。
 * @param {Section} from @param {Section} to
 * @param {{stepPx?:number}} [options] 默认 0.5 px
 * @returns {Array<Section & {t:number}>} 首项 = `from`，末项 = `to`，长度 = 段数 + 1
 */
export function sectionSteps(from, to, options = {}) {
  const step = Number(options.stepPx) > 0 ? Number(options.stepPx) : 0.5
  const span = Math.max(
    Math.abs(to.total - from.total),
    Math.abs(to.delta - from.delta) * 2,
    Math.abs(to.sep - from.sep),
  )
  const n = Math.max(1, Math.ceil(span / step))
  const out = []
  for (let i = 0; i <= n; i++) out.push(interpolateSection(from, to, i / n))
  return out
}

/** 路径是否包含非直线贝塞尔手柄 */
function pathHasCurves(points, closed) {
  const n = Math.floor(points.length / STRIDE)
  if (n < 2) return false
  const eps = 1e-9
  const segCount = closed ? n : n - 1
  for (let i = 0; i < segCount; i++) {
    const a = i * STRIDE
    const b = ((i + 1) % n) * STRIDE
    if (
      Math.abs(points[a + 5] - points[a]) > eps ||
      Math.abs(points[a + 6] - points[a + 1]) > eps ||
      Math.abs(points[b + 3] - points[b]) > eps ||
      Math.abs(points[b + 4] - points[b + 1]) > eps
    ) {
      return true
    }
  }
  return false
}

/**
 * 把一条 stride 7 路径整体沿法线平移（D12 分离车行道 / `attach` 落点用）。
 *
 * ── 为什么先展平再走 `offsetPolylineClean`（2026-12-07 修复急弯交叉/反边）──
 * 1. 旧实现直接拿锚点弦给 `offsetPolyline` 并原样平移手柄：2–3 点急弯曲线上弦向与真实切线可差 90°，
 *    手柄也未随曲率缩放，导致左右车道在急转弯处交叉换边；
 * 2. 旧实现未裁内侧自交回环：短段或缩远后 `|d|` 变大时，内侧偏移点会反向越过中心线冲入对向车道。
 *
 * 现在：
 * - 两点直线段走精确 2 点平移（保留各节点独立 z，零额外点）；
 * - 曲线先按 `tolerance` 展平拿到真实逐点切线，再经 `offsetPolylineClean` 做外侧圆角包络 + 内侧回环裁剪，
 *   最后回填 stride 7（手柄 = 自身），保证无论转角多急、缩放多远，左右车行道绝不交错相反。
 *
 * @param {number[]} points stride 7 节点数组
 * @param {number} distance 有符号偏移（正 = 走向右手侧）
 * @param {{closed?:boolean, miterLimit?:number, tolerance?:number}} [options]
 * @returns {number[]} 新数组（不改入参）
 */
export function shiftPath(points, distance, options = {}) {
  if (!Array.isArray(points) || points.length === 0) return []
  const d = Number(distance)
  if (!Number.isFinite(d) || d === 0) return points.slice()

  const n = Math.floor(points.length / STRIDE)
  if (n < 2) return points.slice()
  const closed = options.closed === true
  const curved = pathHasCurves(points, closed)

  // 快速路径：单段两点直线，保留各自 z 与精确 2 点平移
  if (n === 2 && !closed && !curved) {
    const dx = points[STRIDE] - points[0]
    const dy = points[STRIDE + 1] - points[1]
    const len = Math.hypot(dx, dy)
    if (!(len > 1e-12)) return points.slice()
    const ox = (-dy / len) * d
    const oy = (dx / len) * d
    const out = points.slice()
    for (let i = 0; i < 2; i++) {
      const k = i * STRIDE
      out[k] += ox
      out[k + 1] += oy
      out[k + 3] = out[k]
      out[k + 4] = out[k + 1]
      out[k + 5] = out[k]
      out[k + 6] = out[k + 1]
    }
    return out
  }

  let flat
  if (curved) {
    const tol = options.tolerance > 0 ? options.tolerance : Math.max(1e-4, Math.min(Math.abs(d) * 0.04, 0.005))
    flat = flatten(points, { closed, tolerance: tol })
  } else {
    flat = []
    for (let i = 0; i < n; i++) flat.push({ x: points[i * STRIDE], y: points[i * STRIDE + 1] })
  }

  const shifted = offsetPolylineClean(flat, d, { closed, miterLimit: options.miterLimit })
  if (shifted.length < 2) return points.slice()

  const z = Number.isFinite(points[2]) ? points[2] : 0
  const out = new Array(shifted.length * STRIDE)
  for (let i = 0; i < shifted.length; i++) {
    const k = i * STRIDE
    const x = shifted[i].x
    const y = shifted[i].y
    out[k] = x
    out[k + 1] = y
    out[k + 2] = z
    out[k + 3] = x
    out[k + 4] = y
    out[k + 5] = x
    out[k + 6] = y
  }
  return out
}
