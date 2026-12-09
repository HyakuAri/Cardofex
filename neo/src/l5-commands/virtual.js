/**
 * l5-commands · 虚拟节点的实体化 / 解除（`X` / `Z`，决策 D22 / 规范 §6.8）
 *
 * 虚拟节点是**派生**对象（`l4-hit/virtual.js`），没有可删数据。要让它变成真实节点，
 * 只有两条路：默认拖动（D3，物化全部成员）或显式 `X`（P1，只物化选中路）。
 * 物化 = 在每条路上 `insertNodeAtT(t)`（de Casteljau 保形）+ 写 provenance：
 *
 * ```
 * 同点还有第二条真实节点（已存在或被一起物化）→ junction（N 个成员）
 * 只有这一条                               → pin {road, node, t}（单点，D22）
 * ```
 *
 * `Z` 是它的逆：用 `t` 反算原段控制点（规范 §6.8 的公式），删节点、写回前后把手，
 * **重新切一次比对 ≤1e-6 才算成功** —— 已编辑就拒绝（不 silently 变形）。
 * `Z` 的 2 路 junction 例外 / >2 路拒绝见 P4。
 *
 * 纯函数：任何拒绝分支都返回**入参本身**（project 不变、无历史步）。
 */

import { splitAt } from '../l0-geom/bezier.js'
import { getNode, nodeCount, removeNode } from '../l0-model/nodes.js'
import { addJunction, removeJunctionNode } from './junction.js'
import { addPin, dropPinAt, pinAt, removePinNode } from './pins.js'
import { remapRanges } from './ranges.js'
import { insertPointOnRoad } from './road-nodes.js'

const QUANT = 1e6
const EPS = 1e-6
/**
 * 节点**位置**的比对容差：物化时会把各条路的插入节点对齐到同一个共享点（D3 的"仍是路口"），
 * 对齐量与曲线求交的数值误差同量级（≤1e-4 km = 10 cm）。把手仍按 1e-6 比 —— 只要把手没被动过，
 * 还原出来的段就是原段。
 */
const POSITION_EPS = 1e-4

function quant(v) {
  return Math.round(v * QUANT) / QUANT
}

function findRoad(project, roadId) {
  return (project?.roads ?? []).find((road) => road?.id === roadId) ?? null
}

function replaceRoad(project, road) {
  return { ...project, roads: (project.roads ?? []).map((item) => (item.id === road.id ? road : item)) }
}

/** 把某个节点的坐标写成给定点（保证多条路物化后**逐字节相同**，共享节点组才成立） */
function moveNodeTo(points, index, x, y) {
  const out = points.slice()
  const k = index * 7
  const corner = out[k] === out[k + 3] && out[k + 1] === out[k + 4] &&
    out[k] === out[k + 5] && out[k + 1] === out[k + 6]
  out[k] = quant(x)
  out[k + 1] = quant(y)
  if (corner) {
    out[k + 3] = out[k + 5] = out[k]
    out[k + 4] = out[k + 6] = out[k + 1]
  }
  return out
}

/**
 * 实体化一个虚拟节点（`X` 单条 / 默认拖动全组）。
 *
 * @param {object} project
 * @param {{x:number, y:number, level:number,
 *          members:Array<{road:string, seg:number, t:number}>,
 *          existing:Array<{road:string, node:number}>}} cluster
 * @param {{roads?: string[], forcePin?: boolean, junction?: boolean}} [options]
 *   `roads` 只物化这些成员（缺省全部）；`forcePin` 强制写 pin、不建 junction（`Alt` 拖动）
 * @returns {object}
 */
export function materializeCluster(project, cluster, options = {}) {
  if (!project || !cluster || !Array.isArray(cluster.members)) return project
  const wanted = Array.isArray(options.roads) && options.roads.length ? new Set(options.roads) : null
  let working = project
  const inserted = []
  for (const member of cluster.members) {
    if (wanted && !wanted.has(member.road)) continue
    if (!(member.t > 1e-9 && member.t < 1 - 1e-9)) continue
    const result = insertPointOnRoad(working, member.road, member.seg, member.t, { preciseHandles: true })
    if (!result || result.index < 0) continue
    let next = result.project
    const road = findRoad(next, member.road)
    if (!road) continue
    next = replaceRoad(next, { ...road, points: moveNodeTo(road.points, result.index, cluster.x, cluster.y) })
    working = next
    inserted.push({ road: member.road, node: result.index, t: member.t })
  }
  if (!inserted.length) return project

  const allNodes = [...inserted.map((item) => ({ road: item.road, node: item.node })), ...(cluster.existing ?? [])]
  if (allNodes.length >= 2 && options.forcePin !== true) {
    // pin 升级：原本的单点插入把 `t` 一并交给 junction（不然 `Z` 就查不回插入参数了）
    const insertedAll = [...inserted]
    for (const item of cluster.existing ?? []) {
      const pin = pinAt(working, item.road, item.node)
      if (pin) insertedAll.push({ road: pin.road, node: pin.node, t: pin.t })
    }
    working = addJunction(working, { level: cluster.level, members: allNodes, inserted: insertedAll })
    for (const item of allNodes) working = dropPinAt(working, item.road, item.node)
    return working
  }
  for (const item of inserted) working = addPin(working, { road: item.road, node: item.node, t: item.t })
  return working
}

/* ============================================================
 * Z：解除一个插入点
 * ============================================================ */

/** 读一个节点两侧的邻居（闭环绕回） */
function neighborsOf(points, index, closed) {
  const n = nodeCount(points)
  if (n < 2) return null
  const prevIndex = (index - 1 + n) % n
  const nextIndex = (index + 1) % n
  if (!closed && (index <= 0 || index >= n - 1)) return null
  if (closed && n < 3) return null
  return { prevIndex, nextIndex, prev: getNode(points, prevIndex), next: getNode(points, nextIndex), node: getNode(points, index) }
}

function closeEnough(a, b, tol = EPS) {
  return Math.abs(a - b) <= tol
}

function splitMatches(segment, t, node) {
  const { point, left, right } = splitAt(segment, t)
  if (!closeEnough(point.x, node.x, POSITION_EPS) || !closeEnough(point.y, node.y, POSITION_EPS)) return false
  if (segment.straight && node.ix === node.x && node.iy === node.y && node.ox === node.x && node.oy === node.y) {
    return true // 对齐过的角点仍保留自指把手；位置已按 D23 单独比对。
  }
  return closeEnough(left.p2.x, node.ix) && closeEnough(left.p2.y, node.iy) &&
    closeEnough(right.p1.x, node.ox) && closeEnough(right.p1.y, node.oy)
}

/**
 * 早期 v6 存档把四个切分后的控制点都量化了。直接除以小 t 会放大误差。
 * 用条件更好的内把手公式估计原控制点，再在六位小数格上复切核对四个把手。
 */
function restoreRoundedAxis(p0, a, leftIn, rightOut, d, p3, t) {
  if (![a, leftIn, rightOut, d].every((value) => quant(value) === value)) return null
  const s = 1 - t
  let p1 = p0 + (a - p0) / t
  let p2 = p3 + (d - p3) / s
  if (t < 0.25) p1 = ((rightOut - t * d) / s - t * p2) / s
  if (s < 0.25) p2 = ((leftIn - s * a) / t - s * p1) / t
  const offsets = [0, -1, 1, -2, 2]
  for (const i of offsets) {
    const first = (Math.round(p1 * QUANT) + i) / QUANT
    for (const j of offsets) {
      const second = (Math.round(p2 * QUANT) + j) / QUANT
      const { left, right } = splitAt({
        p0: { x: p0, y: 0 }, p1: { x: first, y: 0 },
        p2: { x: second, y: 0 }, p3: { x: p3, y: 0 },
        straight: false,
      }, t)
      if (quant(left.p1.x) === a && quant(left.p2.x) === leftIn &&
          quant(right.p1.x) === rightOut && quant(right.p2.x) === d) return [first, second]
    }
  }
  return null
}

/**
 * `Z`：把 `roadId#node` 这个**插入点**解除，精确还原原段。
 *
 * 反算公式（规范 §6.8，`A` / `D` 是插入时写回给前后节点的把手）：
 * ```
 * P1 = (A − (1−t)·P0) / t = P0 + (A − P0) / t
 * P2 = (D − t·P3) / (1−t) = P3 + (D − P3) / (1−t)
 * ```
 * 还原后重新按 `t` 切一次：切点 = 当前节点、`left.p2` = 节点入把手、`right.p1` = 出把手，
 * 三者都在 1e-6 内才算成功（已编辑 → 拒绝）。
 *
 * @param {object} project @param {string} roadId @param {number} node
 * @returns {{project:object, ok:boolean, reason?:string}}
 */
export function dematerializeNode(project, roadId, node) {
  const road = findRoad(project, roadId)
  if (!road) return { project, ok: false, reason: 'no-road' }
  const closed = !!road.closed
  const n = nodeCount(road.points)
  if (!Number.isInteger(node) || node < 0 || node >= n) return { project, ok: false, reason: 'bad-node' }

  // ① 找 provenance：pin 优先，其次 junction.inserted
  const pin = pinAt(project, roadId, node)
  let junction = null
  for (const item of project.junctions ?? []) {
    if (!(item.members ?? []).some((m) => m.road === roadId && m.node === node)) continue
    if (!(item.inserted ?? []).some((m) => m.road === roadId && m.node === node)) continue
    junction = item
    break
  }
  if (!pin && !junction) return { project, ok: false, reason: 'not-inserted' }
  if (junction && (junction.members ?? []).length > 2) return { project, ok: false, reason: 'junction-too-big' }

  const t = pin ? pin.t : Number((junction.inserted ?? []).find((m) => m.road === roadId && m.node === node)?.t ?? 0)
  if (!(t > 1e-9 && t < 1 - 1e-9)) return { project, ok: false, reason: 'bad-t' }

  const near = neighborsOf(road.points, node, closed)
  if (!near) return { project, ok: false, reason: 'endpoint' }
  const { prev, next, prevIndex, nextIndex } = near

  // ② 反算原段控制点
  const p1 = { x: prev.x + (prev.ox - prev.x) / t, y: prev.y + (prev.oy - prev.y) / t }
  const p2 = { x: next.x + (next.ix - next.x) / (1 - t), y: next.y + (next.iy - next.y) / (1 - t) }
  // 两侧把手都退化 → 原段是直线；`splitAt` 对直线走解析分支（`left.p2` = 切点本身），
  // 不标这个 flag 会让"重新切一次比对"在直线路上误判成已编辑。
  const straight = prev.ox === prev.x && prev.oy === prev.y && next.ix === next.x && next.iy === next.y
  const restored = {
    p0: { x: prev.x, y: prev.y },
    p1,
    p2,
    p3: { x: next.x, y: next.y },
    straight,
    from: 0,
    to: 0,
  }

  // ③ 重新切一次，三方比对（切点 / 入把手 / 出把手）
  if (!splitMatches(restored, t, near.node)) {
    const { node: current } = near
    if (straight) return { project, ok: false, reason: 'edited' }
    const x = restoreRoundedAxis(prev.x, prev.ox, current.ix, current.ox, next.ix, next.x, t)
    const y = restoreRoundedAxis(prev.y, prev.oy, current.iy, current.oy, next.iy, next.y, t)
    if (!x || !y) return { project, ok: false, reason: 'edited' }
    p1.x = x[0]
    p1.y = y[0]
    p2.x = x[1]
    p2.y = y[1]
    if (!splitMatches(restored, t, current)) return { project, ok: false, reason: 'edited' }
  }

  // ④ 写回前后把手 + 删节点（一次落库）
  //    写回**不量化**：p1/p2 是从当前 A/D 反算出来的，量化会给"重新切一次比对"引入 1e-6 量级噪声。
  const points = road.points.slice()
  points[prevIndex * 7 + 5] = p1.x
  points[prevIndex * 7 + 6] = p1.y
  points[nextIndex * 7 + 3] = p2.x
  points[nextIndex * 7 + 4] = p2.y
  const removed = removeNode(points, road.spans, node)
  if (!removed.removed) return { project, ok: false, reason: 'remove-failed' }
  const remaining = nodeCount(removed.points)
  if (remaining < 2) return { project, ok: false, reason: 'degenerate' }
  const nextRoad = {
    ...road,
    points: removed.points,
    spans: removed.spans,
    styleRanges: remapRanges(road.styleRanges, 'remove', { index: node }),
    closed: remaining >= 3 ? closed : false,
  }
  let out = replaceRoad(project, nextRoad)
  out = removePinNode(out, roadId, node)
  out = removeJunctionNode(out, roadId, node)
  // 2→1 解散：剩下的那个若是插入点，降级为 pin（P5）。
  const other = junction?.inserted?.find((m) => m.road !== roadId && m.node >= 0)
  if (other) out = addPin(out, other)
  return { project: out, ok: true }
}

/* ============================================================
 * 批量（Shift+X / Shift+Z）
 * ============================================================ */

/**
 * `Shift+X`：把一条路上**所有**虚拟节点实体化（P2）。
 * @param {object} project @param {string} roadId
 * @param {Array<object>} clusters 该路的虚拟节点（调用方用 `virtualNodes({roadId})` 给）
 * @returns {{project:object, count:number}}
 */
export function materializeAllOnRoad(project, roadId, clusters) {
  const crossings = []
  for (const cluster of clusters ?? []) {
    const member = cluster.members.find((item) => item.road === roadId)
    if (member) crossings.push({ cluster, member })
  }
  crossings.sort((a, b) => a.member.seg - b.member.seg || a.member.t - b.member.t)

  let working = project
  let count = 0
  let lastSegment = -1
  let lastT = 0
  for (const { cluster, member } of crossings) {
    if (member.seg !== lastSegment) {
      lastSegment = member.seg
      lastT = 0
    }
    // 向前分割：已插节点推后段号，同段只在剩余右半段上换算局部参数。
    const local = { ...member, seg: member.seg + count, t: (member.t - lastT) / (1 - lastT) }
    const next = materializeCluster(working, { ...cluster, members: [local] })
    if (next === working) continue
    working = next
    count += 1
    lastT = member.t
  }
  return { project: working, count }
}
/**
 * `Shift+Z`：解除这条路上所有插入点（pin + junction.inserted）（P2）。
 * @param {object} project @param {string} roadId
 */
export function dematerializeAllOnRoad(project, roadId) {
  let working = project
  let count = 0
  let previousCount = -1
  let remaining = []
  let reason = null
  while (previousCount !== count) {
    previousCount = count
    const candidates = [
      ...(working.pins ?? []),
      ...(working.junctions ?? []).flatMap((junction) => junction.inserted ?? []),
    ]
    remaining = [...new Set(candidates.filter((item) => item.road === roadId).map((item) => item.node))]
      .sort((a, b) => b - a)
    reason = null
    // 从后向前删时，当前这一轮剩余待处理节点的下标不会变。
    for (const node of remaining) {
      const result = dematerializeNode(working, roadId, node)
      if (result.ok) {
        working = result.project
        count += 1
      } else {
        reason ??= result.reason
      }
    }
    // 若相邻点的创建顺序不同，移除后创建的邻居后再检查其余点。
  }
  return { project: working, count, remaining: remaining.length, reason }
}
/* ============================================================
 * 命令对象
 * ============================================================ */

export function materializeCommand(cluster, options = {}) {
  return {
    id: 'virtual.materialize',
    label: '实体化',
    apply: (project) => materializeCluster(project, cluster, options),
  }
}

/** `Shift+X` 的命令（范围在工具层已按 P2 判好） */
export function materializeAllCommand(roadId, clusters) {
  const result = { count: 0 }
  return {
    id: 'virtual.materialize-all',
    label: '实体化整条路',
    result,
    apply: (project) => {
      const outcome = materializeAllOnRoad(project, roadId, clusters)
      result.count = outcome.count
      return outcome.project
    },
  }
}
/**
 * `Z` 的命令。命令对象上带一个 `result`：`apply` 时写入 `{ok, reason}`，
 * 工具层据此给状态栏提示（纯函数本身仍不改入参）。
 */
export function dematerializeCommand(roadId, node) {
  const result = { ok: false, reason: null }
  return {
    id: 'virtual.dematerialize',
    label: '解除实体化',
    result,
    apply: (project) => {
      const outcome = dematerializeNode(project, roadId, node)
      result.ok = outcome.ok
      result.reason = outcome.reason ?? null
      return outcome.project
    },
  }
}

/** `Shift+Z` 的命令 */
export function dematerializeAllCommand(roadId) {
  const result = { count: 0, remaining: 0, reason: null }
  return {
    id: 'virtual.dematerialize-all',
    label: '解除整条路',
    result,
    apply: (project) => {
      const outcome = dematerializeAllOnRoad(project, roadId)
      result.count = outcome.count
      result.remaining = outcome.remaining
      result.reason = outcome.reason
      return outcome.project
    },
  }
}
