/**
 * l0-model · 节点原语（**插入 / 删除 / 反转 / 拆分 / 合并 + spans 实时跟随**，决策 D5）
 *
 * 数据形状（第 4.6 节）：`points = [x,y,z,ix,iy,ox,oy, …]`；`spans` 里的 `from/to` 是**段**下标
 * （段 `s` = 节点 `s → s+1` 那一段），闭区间，`0 <= from <= to <= 段数-1`。
 *
 * 每个函数都是**纯函数**：接收 `(points, spans, …)`，返回 `{points, spans}`（新数组、新数字），
 * 入参一个字节都不改。`spans` 的映射规则照决策 D5 的表：
 *
 * | 动作 | spans 映射 |
 * |---|---|
 * | 在节点 `i` 处插入 | `from >= i` → `from+1,to+1`；`from < i <= to+1` → `to+1`（D11 修正了 D5 原式） |
 * | 删除节点 `i` | `from > i` → `from-1,to-1`；`from <= i <= to` → `to-1`；`to < from` 则删除该 span |
 * | 反转节点顺序 | `{from,to}` → `{段数-1-to, 段数-1-from}` |
 * | 拆分（在节点 `i` 断开） | 左段留 `to <= i`；右段留 `from > i` 并整体 `-(i+1)` |
 * | 合并两条路 | 右段全部 `+ 左段节点数` |
 *
 * **插入节点会分割曲线**（de Casteljau，`l0-geom/bezier.splitAt`）：不是简单插一个点，
 * 而是把 `(at-1 → at)` 这段按投影参数切开，四侧手柄一起更新，几何**不变形**。
 * 这是"在曲线上加点"与"改形状"的分界线。
 *
 * ── 规则 2（先找轮子）──────────────────────────────────────────
 * 候选：`bezier-js`（能 split）+ 自研增删。不用的理由：节点数组的增删是**本项目的数据语义**
 * （stride 7 + spans 对齐 + z 跟随），库只认自己的 Bezier 实例；`splitAt` 已由 A 线写好并有测试。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数；`validateSpans()` 返回错误列表（空 = 不变量成立），测试与调试 HUD 都用它。
 */

import { closestPointOnSegment, nodeCount as bezierNodeCount, segmentAt, segmentCount as bezierSegmentCount, splitAt } from '../l0-geom/bezier.js'
import { roundCoord } from '../l0-geom/vector.js'

/** 节点数组步长 */
export const STRIDE = 7

/**
 * 节点数（长度不足一组时丢弃尾巴）。
 * @param {number[]} points
 * @param {number} [stride]
 * @returns {number}
 */
export function nodeCount(points, stride = STRIDE) {
  return bezierNodeCount(points, stride)
}

/**
 * 段数：开口 = 节点数-1；闭合 = 节点数。
 * @param {number[]} points
 * @param {boolean} [closed]
 * @param {number} [stride]
 * @returns {number}
 */
export function segmentCountOf(points, closed = false, stride = STRIDE) {
  return bezierSegmentCount(points, closed)
}

/**
 * 取一个节点（深拷贝；越界返回 null）。
 * @param {number[]} points
 * @param {number} index
 * @param {number} [stride]
 * @returns {{x:number, y:number, z:number, ix:number, iy:number, ox:number, oy:number}|null}
 */
export function getNode(points, index, stride = STRIDE) {
  if (!Number.isInteger(index) || index < 0 || index >= nodeCount(points, stride)) return null
  const k = index * stride
  return {
    x: points[k],
    y: points[k + 1],
    z: points[k + 2] ?? 0,
    ix: points[k + 3] ?? points[k],
    iy: points[k + 4] ?? points[k + 1],
    ox: points[k + 5] ?? points[k],
    oy: points[k + 6] ?? points[k + 1],
  }
}

/**
 * 一个角点节点的记录（手柄自指）。
 * @param {number} x @param {number} y @param {number} [z]
 * @returns {number[]}
 */
export function makeNode(x, y, z = 0) {
  return [roundCoord(x), roundCoord(y), Number.isFinite(z) ? z : 0, roundCoord(x), roundCoord(y), roundCoord(x), roundCoord(y)]
}

/**
 * 复制节点数组（纯函数返回新数组用）。
 * @param {number[]} points
 * @param {number} [stride]
 * @returns {number[]}
 */
function copyPoints(points, stride = STRIDE) {
  return Array.isArray(points) ? points.slice(0, nodeCount(points, stride) * stride) : []
}

/**
 * 复制 spans（保证返回新对象）。
 * @param {Array<{from:number,to:number,kind?:string,level?:number}>} spans
 * @returns {Array<Object>}
 */
function copySpans(spans) {
  return Array.isArray(spans) ? spans.map((s) => ({ ...s })) : []
}

/* ============================================================
 * spans 映射（决策 D5 的表，逐条对照）
 * ============================================================ */

/**
 * 插入节点 `index` 后的 spans（决策 D11 修正了 D5 的插入条件）。
 *
 * 插入点 `i` 会把段 `i-1` 切成两段，所以判断"span 是否含被切段"要用 `i-1 ∈ [from, to]`，
 * 等价于 `from < i <= to+1` —— 少写这个 `+1` 会让"span 正好以被切段结尾"的桥断掉一截
 * （示意：`docs/changes/images/d5-span-insert.png`）。
 * @param {Array<Object>} spans
 * @param {number} index
 * @returns {Array<Object>}
 */
function spansAfterInsert(spans, index) {
  const out = []
  for (const s of copySpans(spans)) {
    if (s.from >= index) {
      s.from += 1
      s.to += 1
    } else if (index <= s.to + 1) {
      s.to += 1
    }
    out.push(s)
  }
  return out
}

/**
 * 删除节点 `index` 后的 spans；变空的 span 直接丢掉。
 * @param {Array<Object>} spans
 * @param {number} index
 * @returns {Array<Object>}
 */
function spansAfterRemove(spans, index) {
  const out = []
  for (const s of copySpans(spans)) {
    if (s.from > index) {
      s.from -= 1
      s.to -= 1
    } else if (index <= s.to) {
      s.to -= 1
    }
    if (s.to >= s.from) out.push(s)
  }
  return out
}

/**
 * 反转节点顺序后的 spans（闭合路不支持，见文件头）。
 * @param {Array<Object>} spans
 * @param {number} segCount 反转前的段数
 * @returns {Array<Object>}
 */
function spansAfterReverse(spans, segCount) {
  return copySpans(spans)
    .map((s) => ({ ...s, from: segCount - 1 - s.to, to: segCount - 1 - s.from }))
    .filter((s) => s.from >= 0 && s.to >= s.from)
    .sort((a, b) => a.from - b.from)
}

/**
 * 拆分：左段留 `to <= at-1`，右段留 `from >= at+1` 并整体 `-(at+1)`。
 * （D5 表里的 `i` 是切点节点下标；按不变量 `to <= 段数-1` 校验后，左段可用的最大段号是 `at-1`。）
 * @param {Array<Object>} spans
 * @param {number} at
 * @returns {{left: Array<Object>, right: Array<Object>}}
 */
function spansAfterSplit(spans, at) {
  const left = copySpans(spans).filter((s) => s.to <= at - 1)
  const right = copySpans(spans)
    .filter((s) => s.from >= at + 1)
    .map((s) => ({ ...s, from: s.from - (at + 1), to: s.to - (at + 1) }))
  return { left, right }
}

/* ============================================================
 * 插入
 * ============================================================ */

/**
 * 在节点下标 `at` 处插入一个节点（插完后它就在 `at`，原 `at` 及之后的节点后移一位）。
 *
 * `0 < at < 节点数` 时**分割曲线**：把 `(at-1 → at)` 这段按 `(x,y)` 在段上的投影参数切开，
 * 四侧手柄与 z 一起更新（z 默认按 `t` 插值，可用 `options.z` 覆盖）；几何保持不变。
 * `at = 0` 或 `at = 节点数` 时是端点插入（手柄自指，z 取邻居）。
 *
 * @param {number[]} points
 * @param {Array<Object>} spans
 * @param {number} at 新节点的下标（0..节点数）
 * @param {number} x @param {number} y
 * @param {{z?:number, splitSegment?:boolean}} [options]
 * @returns {{points:number[], spans:Array<Object>, index:number, t:number}|null}
 */
export function insertNodeAt(points, spans, at, x, y, options = {}) {
  const n = nodeCount(points)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (!Number.isInteger(at) || at < 0 || at > n) return null
  const splitSegment = options.splitSegment !== false
  const src = copyPoints(points)

  let node
  let t = 0
  if (at > 0 && at < n && splitSegment) {
    // 分割 (at-1 → at) 这段（开放路；闭合路的 at=n-1 → 0 由调用方传 closed 版本，本模块只处理开口）
    const seg = segmentAt(src, at - 1, false)
    if (!seg) return null
    const near = closestPointOnSegment(seg, x, y)
    t = near.t
    const { left, right, point } = splitAt(seg, t)
    const z0 = src[(at - 1) * STRIDE + 2] ?? 0
    const z1 = src[at * STRIDE + 2] ?? 0
    const z = Number.isFinite(options.z) ? options.z : z0 + (z1 - z0) * t
    node = [roundCoord(point.x), roundCoord(point.y), z, roundCoord(left.p2.x), roundCoord(left.p2.y), roundCoord(right.p1.x), roundCoord(right.p1.y)]
    // 邻居手柄跟着切
    const kPrev = (at - 1) * STRIDE
    const kNext = at * STRIDE
    src[kPrev + 5] = roundCoord(left.p1.x)
    src[kPrev + 6] = roundCoord(left.p1.y)
    src[kNext + 3] = roundCoord(right.p2.x)
    src[kNext + 4] = roundCoord(right.p2.y)
    // 手柄退化（直线段）时写回自身坐标，保持"手柄 == 自身 = 直线"的约定
    if (src[kPrev + 5] === src[kPrev] && src[kPrev + 6] === src[kPrev + 1]) {
      src[kPrev + 5] = src[kPrev]
      src[kPrev + 6] = src[kPrev + 1]
    }
    if (src[kNext + 3] === src[kNext] && src[kNext + 4] === src[kNext + 1]) {
      src[kNext + 3] = src[kNext]
      src[kNext + 4] = src[kNext + 1]
    }
  } else {
    const neighbor = at > 0 ? at - 1 : at
    const z = Number.isFinite(options.z) ? options.z : (src[neighbor * STRIDE + 2] ?? 0)
    node = makeNode(x, y, z)
  }

  const out = src.slice(0, at * STRIDE).concat(node, src.slice(at * STRIDE))
  return { points: out, spans: spansAfterInsert(spans, at), index: at, t }
}

/**
 * 在**段** `segment` 的参数 `t` 处插入节点（分割曲线；`t` 是精确参数，不做投影）。
 * 新节点下标 = `segment + 1`（闭合路的末段 `n-1 → 0` 例外：新节点**追加为第 n 个**，
 * 既有下标一个不动，`closed` 不变 —— 规范 §10.4）。
 * @param {number[]} points
 * @param {Array<Object>} spans
 * @param {number} segment 段下标（0..段数-1）
 * @param {number} t 0..1
 * @param {{z?:number, closed?:boolean, preciseHandles?:boolean}} [options]
 * @returns {{points:number[], spans:Array<Object>, index:number, t:number}|null}
 */
export function insertNodeAtT(points, spans, segment, t, options = {}) {
  const closed = options.closed === true
  const n = nodeCount(points)
  const seg = segmentAt(points, segment, closed)
  if (!seg || !Number.isFinite(t)) return null
  const u = t < 0 ? 0 : t > 1 ? 1 : t
  const src = copyPoints(points)
  const { left, right, point } = splitAt(seg, u)
  const kPrev = segment * STRIDE
  const vNext = closed && segment === n - 1 ? 0 : segment + 1
  const kNext = vNext * STRIDE
  const z0 = src[kPrev + 2] ?? 0
  const z1 = src[kNext + 2] ?? 0
  const z = Number.isFinite(options.z) ? options.z : z0 + (z1 - z0) * u
  // 可逆插点保留控制点精度：Z 除以 t 或 1−t，提前量化会放大舍入误差。
  const handleCoord = options.preciseHandles ? (value) => value : roundCoord
  const x = roundCoord(point.x)
  const y = roundCoord(point.y)
  const node = seg.straight
    ? [x, y, z, x, y, x, y]
    : [x, y, z, handleCoord(left.p2.x), handleCoord(left.p2.y), handleCoord(right.p1.x), handleCoord(right.p1.y)]
  src[kPrev + 5] = handleCoord(left.p1.x)
  src[kPrev + 6] = handleCoord(left.p1.y)
  src[kNext + 3] = handleCoord(right.p2.x)
  src[kNext + 4] = handleCoord(right.p2.y)
  const index = closed && segment === n - 1 ? n : segment + 1
  const out = src.slice(0, index * STRIDE).concat(node, src.slice(index * STRIDE))
  return { points: out, spans: spansAfterInsert(spans, index), index, t: u }
}

/* ============================================================
 * 删除 / 反转 / 拆分 / 合并
 * ============================================================ */

/**
 * 删除节点 `index`（少于 3 个节点时拒绝：一条路至少要 2 个节点）。
 * 邻居手柄**保持不变**（删点不是平滑；需要平滑由命令层另做）。
 * @param {number[]} points
 * @param {Array<Object>} spans
 * @param {number} index
 * @returns {{points:number[], spans:Array<Object>, removed:boolean}}
 */
export function removeNode(points, spans, index) {
  const n = nodeCount(points)
  if (!Number.isInteger(index) || index < 0 || index >= n || n <= 2) {
    return { points: copyPoints(points), spans: copySpans(spans), removed: false }
  }
  const src = copyPoints(points)
  const out = src.slice(0, index * STRIDE).concat(src.slice((index + 1) * STRIDE))
  return { points: out, spans: spansAfterRemove(spans, index), removed: true }
}

/**
 * 反转节点顺序（同时交换每个节点的入/出向手柄，spans 镜像）。
 * 开口路；闭合路的 span 反转语义另说（当前不支持，调用方自己处理）。
 * @param {number[]} points
 * @param {Array<Object>} spans
 * @returns {{points:number[], spans:Array<Object>}}
 */
export function reverseNodes(points, spans) {
  const n = nodeCount(points)
  const src = copyPoints(points)
  const out = new Array(n * STRIDE)
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE
    const d = (n - 1 - i) * STRIDE
    out[d] = src[k]
    out[d + 1] = src[k + 1]
    out[d + 2] = src[k + 2]
    // 入/出向手柄交换
    out[d + 3] = src[k + 5]
    out[d + 4] = src[k + 6]
    out[d + 5] = src[k + 3]
    out[d + 6] = src[k + 4]
  }
  return { points: out, spans: spansAfterReverse(spans, Math.max(0, n - 1)) }
}

/**
 * 在节点 `at` 处拆成两条路：左 = `0..at`，右 = `at+1..n-1`（**不复制共享节点**，两侧各需 ≥2 节点）。
 * spans：左留 `to <= at-1`，右留 `from >= at+1` 并整体 `-(at+1)`（跨切点的 span 丢弃，与 D5 一致）。
 * @param {number[]} points
 * @param {Array<Object>} spans
 * @param {number} at
 * @returns {{left:{points:number[], spans:Array<Object>}, right:{points:number[], spans:Array<Object>}}|null}
 */
export function splitNodes(points, spans, at) {
  const n = nodeCount(points)
  if (!Number.isInteger(at) || at < 1 || at > n - 3) return null
  const src = copyPoints(points)
  const { left, right } = spansAfterSplit(spans, at)
  return {
    left: { points: src.slice(0, (at + 1) * STRIDE), spans: left },
    right: { points: src.slice((at + 1) * STRIDE), spans: right },
  }
}

/**
 * 合并两条路：右段接在左段之后，右段 spans 整体 `+ 左段节点数`（D5）。
 * @param {{points:number[], spans?:Array<Object>}} a
 * @param {{points:number[], spans?:Array<Object>}} b
 * @returns {{points:number[], spans:Array<Object>}}
 */
export function mergeNodes(a, b) {
  const pa = copyPoints(a?.points)
  const pb = copyPoints(b?.points)
  const offset = nodeCount(pa)
  const spans = copySpans(a?.spans).concat(
    copySpans(b?.spans).map((s) => ({ ...s, from: s.from + offset, to: s.to + offset })),
  )
  return { points: pa.concat(pb), spans }
}

/* ============================================================
 * 不变量（决策 D5 的三条，写成可调用的校验）
 * ============================================================ */

/**
 * 校验 spans 的不变量。
 * 1. 整数且 `0 <= from <= to <= 段数-1`；
 * 2. 同一段不被两个 span 覆盖（不允许重叠）；
 * 3. （段数由调用方给，本函数不重算节点数）
 * @param {Array<Object>} spans
 * @param {number} segCount
 * @returns {string[]} 错误描述（空数组 = 通过）
 */
export function validateSpans(spans, segCount) {
  /** @type {string[]} */
  const errors = []
  if (!Array.isArray(spans)) return ['spans 不是数组']
  const sorted = [...spans].sort((a, b) => a.from - b.from)
  for (const s of sorted) {
    if (!Number.isInteger(s.from) || !Number.isInteger(s.to)) {
      errors.push(`span 的下标不是整数：${JSON.stringify(s)}`)
      continue
    }
    if (s.from < 0 || s.to < s.from || s.to > segCount - 1) {
      errors.push(`span 越界：${s.from}..${s.to}（段数 ${segCount}）`)
    }
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].from <= sorted[i - 1].to) {
      errors.push(`span 重叠：${sorted[i - 1].from}..${sorted[i - 1].to} 与 ${sorted[i].from}..${sorted[i].to}`)
    }
  }
  return errors
}
