/**
 * l0-geom · 偏移（**包一层 `clipper-lib`**：闭合环外扩/内缩 + 开放路径描边成多边形）
 *
 * ── 为什么用库（规则 2）────────────────────────────────────────
 * 多边形偏移是规则 2 点名的"必须用现成库"，PROGRESS 也指定 `clipper-lib`
 * （旧工程验证过的 Clipper 6 端口）。偏移的难点不在算，而在**自交、锐角、斜接限长、
 * 内缩到消失**这些边角：自己写 200 行一定会在某个凹角上崩掉。本模块只做三件事：
 * 1. stride 7 节点数组 ↔ Clipper 的整数路径（1 单位 = **1 mm**，与坐标精度一致）；
 * 2. 选项归一（接头 / 端帽 / 斜接限长 / 圆弧容差），并在输出上做 1mm 量化；
 * 3. 兜底（空输入、退化环、非有限坐标、`delta = 0`）。
 *
 * ── 用途边界（为什么两个入口）────────────────────────────────
 * - `offsetRings()`：**闭合**环（区域 / 洞）整体外扩（`delta > 0`）或内缩（`delta < 0`）。
 *   外环与洞一起传进来，Clipper 的 even-odd 规则会自动"洞跟着缩"（实测见报告）。
 * - `strokePath()`：**开放**路径（道路中心线）按 `halfWidth` 描成一条多边形（路面本体）。
 *   路面由中心线 + 半宽生成，不需要自己算左右边线 —— 这是审计 C3 说的"用库，别补偿"。
 *
 * ── 精度与代价 ────────────────────────────────────────────────
 * - 内部整数坐标：1 km = 1e6，即 1 单位 = 1 mm；结果量化到 1mm（`polygon.ringToNodes`）。
 *   所以小于 0.5 mm 的偏移会被吃掉（数据本身就只到 1mm，无所谓）。
 * - `join: 'round'` 会按 `arcTolerance`（默认 1e-4 km = 0.1 m）细分圆弧；一个圆角方块
 *   约 76 个点。默认 `miter` 更省点。
 * - `clipper-lib` 是 CJS 大包（未压缩约 260 KB）：**它只被 `offset.js` 引**，
 *   而 `offset.js` 目前没有调用方（PROGRESS 的"只在需要时引"）。接线时如果要控体积，
 *   在调用方用 `await import('./offset.js')` 动态加载即可，本模块不需要改。
 *
 * ── 规则 4（可观测）────────────────────────────────────────────
 * 纯函数；可观测数据 = 返回环的个数、每个环的顶点数与面积（配合 `polygon.ringArea`）。
 * 实测数字（面积/顶点数/耗时）见 `docs/changes/2026-12-01-波次1-A线-收尾.md`。
 */

import ClipperLib from 'clipper-lib'
import { ringArea, ringFromNodes, ringToNodes } from './polygon.js'

/** 节点数组步长（与 `l2-scene/types.js` 第 4.6 节一致） */
export const STRIDE = 7

/** 世界坐标（km）→ Clipper 整数坐标的倍率：1 km = 1e6（1 单位 = 1 mm） */
export const OFFSET_SCALE = 1e6

/** 默认斜接限长（Clipper 默认值；超过就切角，防止长刺） */
export const DEFAULT_MITER_LIMIT = 2

/** 默认圆弧容差（km）：1e-4 km = 10 cm，只有 round 接头/端帽才用到 */
export const DEFAULT_ARC_TOLERANCE = 1e-4

/** 可用的接头样式 → Clipper JoinType */
const JOIN_TYPES = {
  miter: ClipperLib.JoinType.jtMiter,
  round: ClipperLib.JoinType.jtRound,
  square: ClipperLib.JoinType.jtSquare,
}

/** 可用的端帽样式 → Clipper EndType（开放路径） */
const END_TYPES = {
  butt: ClipperLib.EndType.etOpenButt,
  square: ClipperLib.EndType.etOpenSquare,
  round: ClipperLib.EndType.etOpenRound,
}

/** 环上两点视为同一点的阈值（km）：1 µm */
const SAME_POINT_EPS = 1e-9

/**
 * stride 7 节点数组 → 开放折线（`[[x,y],…]`，去连续重复点，不闭合）。
 * @param {number[]} points
 * @param {number} [stride]
 * @returns {number[][]}
 */
function pathFromNodes(points, stride = STRIDE) {
  const n = Array.isArray(points) ? Math.floor(points.length / stride) : 0
  const path = []
  for (let i = 0; i < n; i++) {
    const x = points[i * stride]
    const y = points[i * stride + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const last = path[path.length - 1]
    if (last && Math.abs(last[0] - x) <= SAME_POINT_EPS && Math.abs(last[1] - y) <= SAME_POINT_EPS) continue
    path.push([x, y])
  }
  return path
}

/**
 * 折线 → Clipper 整数路径。
 * @param {number[][]} path
 * @returns {{X:number, Y:number}[]}
 */
function toClipperPath(path) {
  return path.map(([x, y]) => ({ X: Math.round(x * OFFSET_SCALE), Y: Math.round(y * OFFSET_SCALE) }))
}

/**
 * 选项归一。
 * @param {Object} options
 * @returns {{join:number, end:number, miterLimit:number, arcTolerance:number, z:number|null, stride:number}}
 */
function normalizeOptions(options = {}) {
  return {
    join: JOIN_TYPES[options.join] ?? JOIN_TYPES.miter,
    end: END_TYPES[options.end] ?? END_TYPES.butt,
    miterLimit: Number.isFinite(options.miterLimit) && options.miterLimit >= 1 ? options.miterLimit : DEFAULT_MITER_LIMIT,
    arcTolerance:
      Number.isFinite(options.arcTolerance) && options.arcTolerance > 0 ? options.arcTolerance : DEFAULT_ARC_TOLERANCE,
    z: Number.isFinite(options.z) ? options.z : null,
    stride: Number.isInteger(options.stride) && options.stride > 0 ? options.stride : STRIDE,
  }
}

/**
 * 跑一次 ClipperOffset。
 * @param {number[][][]} paths 每项是 [[x,y],…]（闭合环或开放路径）
 * @param {number} delta 偏移距离（km；正 = 向外）
 * @param {{join:number, end:number, miterLimit:number, arcTolerance:number}} opts
 * @param {boolean} closed
 * @returns {number[][][]} 输出的环（[[x,y],…]，首尾相等）
 */
function runOffset(paths, delta, opts, closed) {
  const offsetter = new ClipperLib.ClipperOffset(opts.miterLimit, opts.arcTolerance * OFFSET_SCALE)
  let added = 0
  for (const path of paths) {
    if (closed ? path.length < 3 : path.length < 2) continue
    offsetter.AddPath(toClipperPath(path), opts.join, closed ? ClipperLib.EndType.etClosedPolygon : opts.end)
    added++
  }
  if (added === 0) return []
  const solution = new ClipperLib.Paths()
  offsetter.Execute(solution, delta * OFFSET_SCALE)
  return solution.map((p) => p.map((pt) => [pt.X / OFFSET_SCALE, pt.Y / OFFSET_SCALE]))
}

/**
 * 把 Clipper 输出的环转成 stride 7 节点数组（1mm 量化、不含闭合重复点）。
 * 输出按**面积降序**排序，保证同一输入的结果可复现。
 * @param {number[][][]} rings
 * @param {number} z
 * @param {number} stride
 * @returns {number[][]}
 */
function ringsToNodes(rings, z, stride) {
  const withArea = []
  for (const ring of rings) {
    const nodes = ringToNodes(ring, z, stride)
    if (nodes.length) withArea.push({ nodes, area: Math.abs(ringArea(ring)) })
  }
  withArea.sort((a, b) => b.area - a.area)
  return withArea.map((item) => item.nodes)
}

/**
 * **闭合环集合**的偏移（区域外扩 / 内缩）。
 *
 * 外环与洞要一起传进来（even-odd）：`delta > 0` 时外环变大、洞变小；`delta < 0` 反之。
 * 内缩到消失时返回空数组（不是错误，是合法的"缩没了"）。
 * @param {number[][]} rings 每项是 stride 7 节点数组（环）
 * @param {number} delta 偏移距离（km，正 = 向外）
 * @param {{stride?:number, z?:number, join?:'miter'|'round'|'square', miterLimit?:number, arcTolerance?:number}} [options]
 * @returns {number[][]} 偏移后的环（stride 7 节点数组，按面积降序）
 */
export function offsetRings(rings, delta, options = {}) {
  if (!Array.isArray(rings) || rings.length === 0) return []
  if (!Number.isFinite(delta)) return []
  const opts = normalizeOptions(options)
  if (delta === 0) {
    // 0 偏移：原样返回量化后的副本，不跑 Clipper
    const out = []
    for (const ring of rings) {
      const nodes = ringToNodes(ringFromNodes(ring, opts.stride), opts.z ?? firstZ([ring]), opts.stride)
      if (nodes.length) out.push(nodes)
    }
    return out
  }
  const paths = []
  for (const ring of rings) {
    const r = pathFromNodes(ring, opts.stride)
    if (r.length >= 3) paths.push(r)
  }
  if (paths.length === 0) return []
  const z = opts.z ?? firstZ(rings)
  return ringsToNodes(runOffset(paths, delta, opts, true), z, opts.stride)
}

/**
 * 单个闭合环的偏移（`offsetRings([points], …)` 的便捷写法）。
 * @param {number[]} points stride 7 节点数组
 * @param {number} delta km
 * @param {Object} [options]
 * @returns {number[][]}
 */
export function offsetRing(points, delta, options = {}) {
  return offsetRings([points], delta, options)
}

/**
 * **开放路径**描边成多边形（道路中心线 → 路面本体）。
 *
 * `halfWidth` 是**中心线到边线的距离**（半宽），所以路面总宽 = `2 × halfWidth`。
 * 端帽：`butt`（平头，道路接入路口用）/ `square`（方头，向外延伸半个宽度）/ `round`（圆头）。
 * @param {number[]} points stride 7 节点数组（开放路径）
 * @param {number} halfWidth 半宽（km，必须 > 0）
 * @param {{stride?:number, z?:number, end?:'butt'|'square'|'round', join?:'miter'|'round'|'square', miterLimit?:number, arcTolerance?:number}} [options]
 * @returns {number[][]} 描边后的多边形（stride 7 节点数组，按面积降序；退化输入返回 [])
 */
export function strokePath(points, halfWidth, options = {}) {
  if (!Number.isFinite(halfWidth) || halfWidth <= 0) return []
  const opts = normalizeOptions(options)
  const path = pathFromNodes(points, opts.stride)
  if (path.length < 2) return []
  const z = opts.z ?? firstZ([points], opts.stride)
  return ringsToNodes(runOffset([path], halfWidth, opts, false), z, opts.stride)
}

/**
 * 取第一个有限 z（缺省 0）。
 * @param {number[][]} rings
 * @returns {number}
 */
function firstZ(rings) {
  for (const ring of rings) {
    const z = ring?.[2]
    if (Number.isFinite(z)) return z
  }
  return 0
}
