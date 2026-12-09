/**
 * l5-commands · 道路结构命令（规范 §10；D19 保留拆分 / 合并 / 反转 / 简化）
 *
 * 纯函数：`apply(project) → project`。**所有结构编辑都走同一份区间映射 `remapRanges`**
 * （§10.6 / §10.7 ②），结构改完再同步节点下标到 `Project.junctions`（D14 / D20）。
 *
 * 口径（规范 §10，逐条对应）：
 * - **删段 = 拆分**：开口路 → 两条；闭环 → 一条**开口**路（§10.4 的连通分量特例）；
 * - 拆分 id：起点侧保留原 id，终点侧拿新 id（§10.0）；新 id 由**当前 project 的最大编号 +1** 推出来
 *   （纯函数；新命令会清空 redo，所以不会与"未来"的 id 撞车）；
 * - 合并 id：**数字小的胜**（D19 §19.2，不能字符串比较）；属性取小 id 那条，几何按接点顺序拼；
 * - 反转：`reverseNodes` + 镜像 `styleRanges` / `spans` + 翻转别人的 `attach.side`（§10.5）；
 * - 简化：**删光标指着的那个点**，一次一个（D27 / D36）；新段由前后把手重建，曲线仍是曲线。
 *
 * ── 为什么不拆（682 行 > 600，D37.1）────────────────────────────
 * 拆分 / 合并 / 反转 / 简化四件事共用同一套"下标搬运"（`remapRanges` + junction / pin 同步）
 * 与同一套 id 规则；拆开等于把这条链切成四段、每段都要 import 另外三段的中间产物。
 * 只有到 700 行上限或下标搬运本身被独立抽成模块时才拆。
 */

import { closestPointOnSegment, pointAt, segmentAt } from '../l0-geom/bezier.js'
import { getNode, nodeCount, removeNode, reverseNodes, segmentCountOf } from '../l0-model/nodes.js'
import { idPrefix, parseId, scanProject } from '../l0-model/ids.js'
import {
  dropRoadFromJunctions,
  mapJunctions,
  removeJunctionNode,
  reverseJunctionNodes,
  rotateJunctionNodes,
  splitJunctionRefs,
} from './junction.js'
import {
  dropRoadFromPins,
  mapPins,
  mergePinRefs,
  removePinNode,
  reversePinNodes,
  rotatePinNodes,
  splitPinRefs,
} from './pins.js'
import { coalesceSegments, rangesPerSegment, remapRanges } from './ranges.js'
import { buildMergedRoadProps } from './road-style.js'

export { remapRanges } from './ranges.js'

const EPS = 1e-6

/* ============================================================
 * 小工具
 * ============================================================ */

function findRoad(project, roadId) {
  return (project?.roads ?? []).find((road) => road?.id === roadId) ?? null
}

function replaceRoad(project, road) {
  const roads = (project.roads ?? []).map((item) => (item.id === road.id ? road : item))
  return { ...project, roads }
}

function removeRoad(project, roadId) {
  const roads = (project.roads ?? []).filter((road) => road.id !== roadId)
  if (roads.length === (project.roads?.length ?? 0)) return project
  const out = dropRoadFromJunctions({ ...project, roads }, roadId)
  return dropRoadFromPins(out, roadId)
}

function samePoint(a, b) {
  return !!a && !!b && Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS
}

function idNumber(id) {
  const parsed = parseId(id)
  return parsed ? parsed.n : Number.MAX_SAFE_INTEGER
}

/**
 * 下一个道路 id（当前 project 的最大编号 +1，纯函数）。
 * 安全性：新命令会清空 redo；撤销后重新画也不会与"未来"的 id 撞（因为未来已丢）。
 * @param {object} project
 * @param {'road'|'junction'} [kind]
 */
export function deriveNextId(project, kind = 'road') {
  const { max } = scanProject(project)
  return `${idPrefix(kind)}_${(max[kind] ?? 0) + 1}`
}

/* ============================================================
 * 拆分（段级 Del）
 * ============================================================ */

function splitOpenRoad(project, road, segment) {
  const n = nodeCount(road.points)
  const leftCount = segment + 1
  const rightCount = n - leftCount
  const ranges = remapRanges(road.styleRanges, 'split', { at: segment })
  const spans = remapRanges(road.spans, 'split', { at: segment })

  if (leftCount < 2 && rightCount < 2) return removeRoad(project, road.id)

  if (rightCount < 2) {
    const next = {
      ...road,
      points: road.points.slice(0, leftCount * 7),
      styleRanges: ranges.left,
      spans: spans.left,
      closed: false,
    }
    let out = replaceRoad(project, next)
    out = splitJunctionRefs(out, road.id, null, segment, true)
    return splitPinRefs(out, road.id, null, segment, true)
  }

  if (leftCount < 2) {
    const next = {
      ...road,
      points: road.points.slice(leftCount * 7),
      styleRanges: ranges.right,
      spans: spans.right,
      closed: false,
    }
    let out = replaceRoad(project, next)
    out = splitJunctionRefs(out, road.id, road.id, segment, false)
    return splitPinRefs(out, road.id, road.id, segment, false)
  }

  const newId = deriveNextId(project, 'road')
  const left = {
    ...road,
    points: road.points.slice(0, leftCount * 7),
    styleRanges: ranges.left,
    spans: spans.left,
    closed: false,
  }
  const right = {
    ...road,
    id: newId,
    points: road.points.slice(leftCount * 7),
    styleRanges: ranges.right,
    spans: spans.right,
    closed: false,
  }
  let out = {
    ...project,
    roads: project.roads.map((item) => (item.id === road.id ? left : item)).concat(right),
  }
  out = splitJunctionRefs(out, road.id, newId, segment, true)
  out = splitPinRefs(out, road.id, newId, segment, true)
  return out
}

function splitClosedRoad(project, road, segment) {
  const n = nodeCount(road.points)
  const points = [...road.points.slice((segment + 1) * 7), ...road.points.slice(0, (segment + 1) * 7)]
  const stylePerSegment = rangesPerSegment(road.styleRanges, n)
  const spanPerSegment = rangesPerSegment(road.spans, n)
  const styles = []
  const spans = []
  for (let j = 0; j < n - 1; j++) {
    const old = (segment + 1 + j) % n
    styles.push(stylePerSegment[old])
    spans.push(spanPerSegment[old])
  }
  const next = {
    ...road,
    points,
    closed: false,
    styleRanges: coalesceSegments(styles),
    spans: coalesceSegments(spans),
  }
  let out = replaceRoad(project, next)
  out = rotateJunctionNodes(out, road.id, segment + 1, n)
  out = rotatePinNodes(out, road.id, segment + 1, n)
  return out
}

/**
 * 删一段（= 段级 Del / 拆分，§10.0 / §10.1）。
 * @param {object} project @param {string} roadId @param {number} segment
 */
export function splitRoad(project, roadId, segment) {
  const road = findRoad(project, roadId)
  if (!road) return project
  const count = segmentCountOf(road.points, !!road.closed)
  if (!Number.isInteger(segment) || segment < 0 || segment >= count) return project
  if (road.closed) {
    if (nodeCount(road.points) < 4) return project
    return splitClosedRoad(project, road, segment)
  }
  return splitOpenRoad(project, road, segment)
}

/* ============================================================
 * 合并（§10.2 / §10.9）
 * ============================================================ */

function flipSides(project, roadId) {
  let changed = false
  const roads = (project.roads ?? []).map((road) => {
    if (road.id === roadId) return road
    const attach = road.attach ?? { start: null, end: null }
    let touched = false
    const flip = (end) => {
      if (!end || end.road !== roadId) return end
      touched = true
      return { ...end, side: end.side === 'L' ? 'R' : 'L' }
    }
    const start = flip(attach.start)
    const end = flip(attach.end)
    if (!touched) return road
    changed = true
    return { ...road, attach: { ...attach, start, end } }
  })
  return changed ? { ...project, roads } : project
}

function retargetAttachments(project, fromId, toId) {
  let changed = false
  const roads = (project.roads ?? []).map((road) => {
    const attach = road.attach ?? { start: null, end: null }
    let touched = false
    const fix = (end) => {
      if (!end || end.road !== fromId) return end
      if (end.road === toId) return end
      touched = true
      return { ...end, road: toId }
    }
    const start = fix(attach.start)
    const end = fix(attach.end)
    if (!touched) return road
    changed = true
    return { ...road, attach: { ...attach, start, end } }
  })
  return changed ? { ...project, roads } : project
}

/**
 * 合并两条开口路（接点必须重合；必要时自动反转）。
 * 属性 / id 取**数字小**的那条（D19）；`spans` 重叠时拒绝（返回原 project）。
 * @param {object} project @param {string} idA @param {string} idB
 */
export function mergeRoads(project, idA, idB) {
  if (!idA || !idB || idA === idB) return project
  const A = findRoad(project, idA)
  const B = findRoad(project, idB)
  if (!A || !B || A.closed || B.closed) return project

  const endA = getNode(A.points, nodeCount(A.points) - 1)
  const startA = getNode(A.points, 0)
  const endB = getNode(B.points, nodeCount(B.points) - 1)
  const startB = getNode(B.points, 0)

  /** 几何顺序：first 在前；需要时反转 second */
  let first = A
  let second = B
  let secondReversed = false
  if (samePoint(endA, startB)) {
    // A + B
  } else if (samePoint(endA, endB)) {
    secondReversed = true // A + reverse(B)
  } else if (samePoint(startA, endB)) {
    first = B // B + A
    second = A
  } else if (samePoint(startA, startB)) {
    first = B // B + reverse(A)
    second = A
    secondReversed = true
  } else {
    return project
  }

  const firstPoints = first.points
  const secondPoints = secondReversed ? reverseNodes(second.points, []).points : second.points
  const firstN = nodeCount(firstPoints)
  const secondN = nodeCount(secondPoints)
  if (firstN < 2 || secondN < 2) return project
  const lastFirst = getNode(firstPoints, firstN - 1)
  const firstSecond = getNode(secondPoints, 0)
  if (!samePoint(lastFirst, firstSecond)) return project

  const offset = firstN - 1
  const mirror = (ranges, reversed, n) =>
    reversed ? remapRanges(ranges, 'reverse', { nodeCount: n }) : (ranges ?? []).map((range) => ({ ...range }))
  const rawSpans = [
    ...mirror(first.spans, false, firstN),
    ...remapRanges(mirror(second.spans, secondReversed, nodeCount(second.points)), 'merge', { offset }),
  ].sort((a, b) => a.from - b.from)
  for (let i = 1; i < rawSpans.length; i++) {
    if (rawSpans[i].from <= rawSpans[i - 1].to) return project // D5 不变量 2：同段不许被两个 span 覆盖
  }

  const joint = [lastFirst.x, lastFirst.y, lastFirst.z ?? 0, lastFirst.ix, lastFirst.iy, firstSecond.ox, firstSecond.oy]
  const points = [...firstPoints.slice(0, (firstN - 1) * 7), ...joint, ...secondPoints.slice(7)]

  const keep = idNumber(A.id) <= idNumber(B.id) ? A : B
  const drop = keep === A ? B : A
  const cleanAttach = (end) => (!end || end.road === keep.id || end.road === drop.id ? null : end)
  const mergedProps = buildMergedRoadProps(first, second, keep, firstN, secondN, secondReversed)
  const merged = {
    ...keep,
    points,
    closed: false,
    oneway: mergedProps.oneway,
    styleRanges: mergedProps.styleRanges,
    spans: mergedProps.spans,
    attach: {
      start: cleanAttach(first.attach?.start),
      end: cleanAttach(secondReversed ? second.attach?.start : second.attach?.end),
    },
  }

  let out = {
    ...project,
    roads: project.roads.filter((road) => road.id !== A.id && road.id !== B.id).concat(merged),
  }

  // 两条成员路的 junctions 引用 → 合并后的 id；几何顺序决定下标偏移
  out = mapJunctions(out, (junction) => {
    const members = []
    const seen = new Set()
    for (const member of junction.members ?? []) {
      let next = member
      if (member.road === second.id) next = { ...member, road: keep.id, node: member.node + offset }
      else if (member.road === first.id) next = { ...member, road: keep.id }
      const key = `${next.road}:${next.node}`
      if (seen.has(key)) continue
      seen.add(key)
      members.push(next)
    }
    const inserted = (junction.inserted ?? []).map((item) => {
      if (item.road === second.id) return { ...item, road: keep.id, node: item.node + offset }
      if (item.road === first.id) return { ...item, road: keep.id }
      return item
    })
    return { ...junction, members, inserted }
  })
  out = retargetAttachments(out, drop.id, keep.id)
  out = mergePinRefs(out, first.id, keep.id, 1)
  out = mergePinRefs(out, second.id, keep.id, firstN)
  return out
}

/* ============================================================
 * 反转（§10.5）
 * ============================================================ */

function rotatePointsRight(points, shift) {
  const n = nodeCount(points)
  const out = []
  for (let i = 0; i < n; i++) {
    const src = ((i - shift) % n + n) % n
    out.push(...points.slice(src * 7, src * 7 + 7))
  }
  return out
}

/**
 * 反转方向（§10.5）：`spans` 镜像、`styleRanges` 镜像、别人指向它的 `attach.side` 翻转。
 * 闭环：节点 0 保持，其余倒序（`i -> (n-i)%n`）。
 */
function swapLanesSides(lanes, fallbackDivided = false) {
  const divided = lanes?.divided !== undefined ? lanes.divided : fallbackDivided
  if (!lanes || !divided || (!lanes.left && !lanes.right)) return lanes
  const l = lanes.left ?? Math.max(1, Math.ceil((lanes.count || 2) / 2))
  const r = lanes.right ?? Math.max(1, Math.floor((lanes.count || 2) / 2))
  return { ...lanes, left: r, right: l, ...(lanes.count !== undefined ? { count: l + r } : {}) }
}

function swapStyleRangeLanes(ranges, baseDivided = false) {
  if (!Array.isArray(ranges) || !ranges.length) return ranges
  return ranges.map((rg) =>
    rg?.style?.lanes ? { ...rg, style: { ...rg.style, lanes: swapLanesSides(rg.style.lanes, baseDivided) } } : rg,
  )
}

export function reverseRoad(project, roadId) {
  const road = findRoad(project, roadId)
  if (!road) return project
  const n = nodeCount(road.points)
  if (n < 2) return project

  if (!road.closed) {
    const reversed = reverseNodes(road.points, road.spans)
    const next = {
      ...road,
      points: reversed.points,
      spans: reversed.spans,
      lanes: swapLanesSides(road.lanes),
      styleRanges: swapStyleRangeLanes(remapRanges(road.styleRanges, 'reverse', { nodeCount: n }), !!road.lanes?.divided),
    }
    let out = replaceRoad(project, next)
    out = flipSides(out, roadId)
    out = reverseJunctionNodes(out, roadId, n)
    out = reversePinNodes(out, roadId, n)
    return out
  }

  // 闭环：reverse + 右旋 1，节点 0 不动
  const reversed = reverseNodes(road.points, [])
  const points = rotatePointsRight(reversed.points, 1)
  const oldStyles = rangesPerSegment(road.styleRanges, n)
  const oldSpans = rangesPerSegment(road.spans, n)
  const styles = []
  const spans = []
  for (let j = 0; j < n; j++) {
    const old = (n - j - 1) % n
    styles.push(oldStyles[old])
    spans.push(oldSpans[old])
  }
  const next = {
    ...road,
    lanes: swapLanesSides(road.lanes),
    points,
    styleRanges: swapStyleRangeLanes(coalesceSegments(styles), !!road.lanes?.divided),
    spans: coalesceSegments(spans),
  }
  let out = replaceRoad(project, next)
  out = flipSides(out, roadId)
  out = mapJunctions(out, (junction) => {
    const move = (member) => (member.road === roadId ? { ...member, node: (n - member.node) % n } : member)
    return {
      ...junction,
      members: (junction.members ?? []).map(move),
      inserted: (junction.inserted ?? []).map((member) =>
        member.road === roadId ? { ...move(member), t: 1 - (member.t ?? 0) } : member,
      ),
    }
  })
  out = mapPins(out, (pin) =>
    pin.road === roadId ? { ...pin, node: (n - pin.node) % n, t: 1 - pin.t } : pin,
  )
  return out
}

/* ============================================================
 * 简化（D27：删"右键指着的那个点"，一次一个）
 * ============================================================ */

/**
 * 简化**一个点**：删掉 `node`，让它左右两侧的邻居直接连起来（规范 §10.1）。
 *
 * 用户口径（2026-12-04 当面确认，取代 D25.3 的"整条路批删"）：
 * - **一次只删一个点**，删哪个由右键位置决定 —— 不做"整条路从头逐点删"；
 * - **不设点数下限**：3 点闭环删一个 → 2 点、`closed = false`（降级成直线路）；
 *   2 点路再删 → 不足 2 点，整条路删除。用户明确"这是特性，不要禁止"；
 * - **共点 / 路口点允许删**（"本身就是来自谁的线简化谁的点"），别的路一个字节不动；
 * - 唯一拒绝：该点**左右两段的 `level` 不同**（桥/隧/上下层边界，删了会把两段结构并掉）。
 *
 * 删除后：新段 = `cubic(prev, prev.out, next.in, next)`（`removeNode` 保留邻居把手）；
 * `spans` / `styleRanges` / junction / pin 的下标按 §10.6 重映射，不整片清空。
 *
 * @param {object} project @param {string} roadId @param {number} node 要删的节点下标
 * @returns {'no-road'|'bad-node'|'level'|null} `null` = 可以删
 */
export function simplifyBlockedReason(project, roadId, node) {
  const road = findRoad(project, roadId)
  if (!road) return 'no-road'
  const n = nodeCount(road.points)
  if (!Number.isInteger(node) || node < 0 || node >= n) return 'bad-node'
  const closed = !!road.closed
  // 只有"两侧都有段"的点才谈得上 level 边界：开环两端只有一侧
  if (!closed && (node === 0 || node === n - 1)) return null
  const per = rangesPerSegment(road.spans, closed ? n : n - 1)
  const levelOf = (segment) => (per[segment] && Number.isFinite(per[segment].level) ? per[segment].level : (road.level ?? 0))
  const leftSegment = (node - 1 + n) % n
  const rightSegment = node % n
  return levelOf(leftSegment) !== levelOf(rightSegment) ? 'level' : null
}

/**
 * 删掉 `roadId` 的第 `node` 个节点（左右邻居接起来）。
 * 被拒绝 / 没有变化时返回**入参本身**（store 判成"无操作"，不落历史步）。
 * @param {object} project @param {string} roadId @param {number} node
 */
export function simplifyRoad(project, roadId, node) {
  if (simplifyBlockedReason(project, roadId, node)) return project
  const road = findRoad(project, roadId)
  const removed = removeNode(road.points, road.spans, node)
  // 只剩 1 个点 = 不成路 → 整条删掉（用户口径：特性，不禁止）
  if (!removed.removed) return removeRoad(project, roadId)
  const remaining = nodeCount(removed.points)
  const next = {
    ...road,
    points: removed.points,
    spans: removed.spans,
    styleRanges: remapRanges(road.styleRanges, 'remove', { index: node }),
    closed: remaining >= 3 ? !!road.closed : false,
  }
  let out = replaceRoad(project, next)
  out = removeJunctionNode(out, roadId, node)
  out = removePinNode(out, roadId, node)
  return out
}

/* ============================================================
 * 拆分（Ctrl+Alt：把选中的连续线段切成独立的路）
 * ============================================================ */

/** 取"边序列 start..start+count-1"对应的节点（含两端）；closed 时按环回绕 */
function nodesFromEdges(points, n, closed, startEdge, count) {
  const out = []
  for (let i = 0; i <= count; i++) {
    const index = closed ? (startEdge + i) % n : startEdge + i
    out.push(...points.slice(index * 7, index * 7 + 7))
  }
  return out
}

const SEG_EPS = 1e-9

/**
 * 拆分：选中**编号连续**的一段（或多段，但必须首尾相接）线段 → 那条路被切成几段。
 *
 * 语义（2026-12-04 用户口径）：
 * - 选中的线段本身成为一条独立的路；它左右剩下的部分各自成路；
 * - **环线**被切后变成**开口路**（选中段拿走，剩下的那条开口）；
 * - 直线选一段 → 左 / 本段 / 右 **三段**；
 * - 片段的 `styleRanges` / `spans` 按各自的边区间搬过去；junction / pin 按新下标重映射，
 *   不在片段里的引用丢弃；
 * - **起点侧保留原 id**（片段里含原节点 0 的那条），其它拿新 id（§10.0）。
 *
 * @param {object} project @param {string} roadId @param {number[]} segments
 * @returns {object} 非连续/非法输入时返回入参本身
 */
export function splitAtSegments(project, roadId, segments) {
  const road = findRoad(project, roadId)
  if (!road) return project
  const n = nodeCount(road.points)
  if (n < 3) return project
  const closed = !!road.closed
  const edgeCount = closed ? n : n - 1
  const list = [...new Set((segments ?? []).filter((s) => Number.isInteger(s) && s >= 0 && s < edgeCount))].sort((a, b) => a - b)
  if (!list.length) return project
  if (list.length >= edgeCount) return project // 全选等于没切
  let start = list[0]
  if (closed) {
    // 环线上 {3,0} 也是连续（3 → 0 回绕）：找一个能让整组按 (start+k)%m 对齐的起点
    const set = new Set(list)
    let found = null
    for (const candidate of list) {
      let ok = true
      for (let k = 0; k < list.length; k++) {
        if (!set.has((candidate + k) % edgeCount)) {
          ok = false
          break
        }
      }
      if (ok) {
        found = candidate
        break
      }
    }
    if (found === null) return project
    start = found
  } else {
    for (let k = 0; k < list.length; k++) if (list[k] !== start + k) return project // 中间断了
  }
  const run = Array.from({ length: list.length }, (_, k) => (start + k) % edgeCount)

  const perStyle = rangesPerSegment(road.styleRanges, edgeCount)
  const perSpan = rangesPerSegment(road.spans, edgeCount)
  const pickEdges = (from, count) => {
    const styles = []
    const spans = []
    for (let i = 0; i < count; i++) {
      const e = (from + i) % edgeCount
      styles.push(perStyle[e])
      spans.push(perSpan[e])
    }
    return { styleRanges: coalesceSegments(styles), spans: coalesceSegments(spans) }
  }

  /** 片段：{points, edgeStart, edgeCount, hasNode0} */
  const pieces = []
  const pushPiece = (edgeStart, count) => {
    const points = nodesFromEdges(road.points, n, closed, edgeStart, count)
    if (nodeCount(points) < 2) return
    const { styleRanges: sr, spans: sp } = pickEdges(edgeStart, count)
    pieces.push({
      points,
      edgeStart,
      count,
      styleRanges: sr,
      spans: sp,
      hasNode0: closed ? false : edgeStart === 0,
    })
  }

  if (!closed) {
    if (start > 0) pushPiece(0, start)
    pushPiece(start, run.length)
    const rest = edgeCount - (start + run.length)
    if (rest > 0) pushPiece(start + run.length, rest)
  } else {
    // 环线：选中段拿走（开口），剩下的首尾接起来 = 一条开口路
    pushPiece(start, run.length)
    const restStart = (start + run.length) % edgeCount
    const restCount = edgeCount - run.length
    pushPiece(restStart, restCount)
  }
  if (pieces.length < 2) return project

  // 谁保留原 id：开口路 = 含原节点 0 的那片（起点侧，§10.0）；环线 = 剩下那一片（保持环的"主体"）
  let keepIndex = pieces.findIndex((piece) => piece.hasNode0)
  if (keepIndex < 0) keepIndex = closed ? pieces.length - 1 : 0

  // 新 id 从当前 project 的最大编号往后发
  const startNumber = Number(deriveNextId(project, 'road').split('_')[1])
  let nextNumber = startNumber
  const pieceIds = pieces.map((piece, index) => (index === keepIndex ? road.id : `road_${nextNumber++}`))
  const roads = (project.roads ?? []).filter((item) => item.id !== roadId)
  pieces.forEach((piece, index) => {
    roads.push({
      ...road,
      id: pieceIds[index],
      points: piece.points,
      closed: false,
      styleRanges: piece.styleRanges,
      spans: piece.spans,
    })
  })

  let out = { ...project, roads }
  // junction / pin：按"原下标 → 片段内下标"重映射；不在片段里的引用丢弃
  const mapFor = (piece) => {
    const map = new Map()
    const count = nodeCount(piece.points)
    for (let i = 0; i < count; i++) {
      const original = closed ? (piece.edgeStart + i) % n : piece.edgeStart + i
      map.set(original, i)
    }
    return map
  }
  const mapsByPiece = pieces.map((piece) => mapFor(piece))
  const refMap = new Map()
  pieces.forEach((piece, index) => {
    const map = mapsByPiece[index]
    for (const [original, local] of map.entries()) refMap.set(original, { road: pieceIds[index], node: local })
  })
  out = mapJunctions(out, (junction) => {
    const members = []
    const inserted = []
    for (const member of junction.members ?? []) {
      if (member.road !== roadId) {
        members.push(member)
        continue
      }
      const mapped = refMap.get(member.node)
      if (mapped) members.push({ ...member, road: mapped.road, node: mapped.node })
    }
    for (const item of junction.inserted ?? []) {
      if (item.road !== roadId) {
        inserted.push(item)
        continue
      }
      const mapped = refMap.get(item.node)
      if (mapped) inserted.push({ ...item, road: mapped.road, node: mapped.node })
    }
    return { ...junction, members, inserted }
  })
  out = mapPins(out, (pin) => {
    if (pin.road !== roadId) return pin
    const mapped = refMap.get(pin.node)
    return mapped ? { ...pin, road: mapped.road, node: mapped.node } : null
  })
  return out
}

export function splitAtSegmentsCommand(roadId, segments) {
  return { id: 'road.split-segments', label: '拆分', apply: (project) => splitAtSegments(project, roadId, segments) }
}

/* ============================================================
 * 命令对象（装配层注入给工具）
 * ============================================================ */

export function splitRoadCommand(roadId, segment) {
  return { id: 'road.split', label: '拆分', apply: (project) => splitRoad(project, roadId, segment) }
}

export function mergeRoadsCommand(idA, idB) {
  return { id: 'road.merge', label: '合并', apply: (project) => mergeRoads(project, idA, idB) }
}

export function reverseRoadCommand(roadId) {
  return { id: 'road.reverse', label: '反转', apply: (project) => reverseRoad(project, roadId) }
}

export function simplifyRoadCommand(roadId, node) {
  return { id: 'road.simplify', label: '简化（删一个点）', apply: (project) => simplifyRoad(project, roadId, node) }
}

