/**
 * l5-commands · 删除（规范 §10.0，E-4.1 重写）
 *
 * E-4 的 `deleteNodeAt` 是"删一个点、两侧邻居连起来"，那只在**删中间点**时与规范一致，
 * 而且会把闭环变成一个奇怪的形状。§10.0 给的是一套**通用算法**，开环 / 闭环同一套：
 *
 * ```
 * ① 移除目标：点 → 点 + 两侧段；段 → 该段
 * ② 剩下的节点按「相邻」串成连通分量
 * ③ 每个分量 ≥2 点 → 一条路；<2 点丢弃
 * ④ 缺口数 = 分量数
 * ```
 *
 * 本文件只做**道路 / 铁路**（区域归 E-5）。落库后同步两类 provenance：
 * - `Project.junctions`：成员按下标指向节点，删点后下标全变 —— 这里用**原坐标**回溯
 *   （删除是命令级操作，不在热路径上，坐标回溯比逐 case 推下标更不容易漏）；
 * - `Project.pins`（D22）：同上。
 *
 * 纯函数：没有可删的东西时返回**入参本身**。
 */

import { getNode, nodeCount } from '../l0-model/nodes.js'
import { idPrefix, scanProject } from '../l0-model/ids.js'
import { deleteFeatures } from './common.js'
import { dropRoadFromJunctions, mapJunctions } from './junction.js'
import { dropRoadFromPins } from './pins.js'

const STRIDE = 7
const QUANT = 1e6

function quant(v) {
  return Math.round(v * QUANT) / QUANT
}

function coordKey(x, y, z) {
  return `${quant(x)}|${quant(y)}|${quant(z ?? 0)}`
}

function roadsOf(project, kind) {
  return kind === 'rail' ? project?.rails : project?.roads
}

function arrayKey(kind) {
  return kind === 'rail' ? 'rails' : 'roads'
}

/** 取一段区间映射到分量内的段号（分量段号是从 0 开始的连续段） */
function sliceRanges(ranges, segs) {
  const out = []
  for (const range of Array.isArray(ranges) ? ranges : []) {
    let start = -1
    for (let p = 0; p < segs.length; p++) {
      const inside = segs[p] >= range.from && segs[p] <= range.to
      if (inside && start < 0) start = p
      if (!inside && start >= 0) {
        out.push({ ...range, from: start, to: p - 1 })
        start = -1
      }
    }
    if (start >= 0) out.push({ ...range, from: start, to: segs.length - 1 })
  }
  return out
}

/**
 * 把一条路按"删掉的节点 / 段"切成连通分量。
 * @param {object} feature
 * @param {Set<number>} deletedNodes
 * @param {Set<number>} deletedSegs
 * @returns {Array<{nodes:number[], segs:number[], closed:boolean}>}
 */
export function componentsAfterDelete(feature, deletedNodes, deletedSegs) {
  const points = feature?.points
  const n = nodeCount(points)
  const closed = !!feature?.closed
  if (n < 2) return []
  const segCount = closed ? n : n - 1
  const segDeleted = new Set(deletedSegs)

  // ① 删点 = 点 + 两侧段
  for (const index of deletedNodes) {
    if (!Number.isInteger(index) || index < 0 || index >= n) continue
    if (closed) {
      segDeleted.add(((index - 1) % n + n) % n)
      segDeleted.add(index % n)
    } else {
      if (index - 1 >= 0) segDeleted.add(index - 1)
      if (index <= segCount - 1) segDeleted.add(index)
    }
  }

  const out = []
  if (!closed) {
    let start = -1
    const pushRun = (from, to) => {
      if (to < from) return
      const segs = []
      for (let s = from; s <= to; s++) segs.push(s)
      const nodes = []
      for (let i = from; i <= to + 1; i++) nodes.push(i)
      out.push({ nodes, segs, closed: false })
    }
    for (let s = 0; s < segCount; s++) {
      if (segDeleted.has(s)) {
        if (start >= 0) pushRun(start, s - 1)
        start = -1
      } else if (start < 0) start = s
    }
    if (start >= 0) pushRun(start, segCount - 1)
    return out.filter((component) => component.nodes.length >= 2)
  }

  // 闭环：没有段被删 → 仍是整环
  let anyDeleted = false
  for (let s = 0; s < segCount; s++) {
    if (segDeleted.has(s)) {
      anyDeleted = true
      break
    }
  }
  if (!anyDeleted) {
    const segs = []
    for (let s = 0; s < segCount; s++) segs.push(s)
    const nodes = []
    for (let i = 0; i < n; i++) nodes.push(i)
    return [{ nodes, segs, closed: true }]
  }

  // 从一个被删段的下一段出发，沿环收集连续未删段
  let firstDeleted = 0
  while (firstDeleted < segCount && !segDeleted.has(firstDeleted)) firstDeleted++
  let run = null
  for (let k = 1; k <= segCount; k++) {
    const s = (firstDeleted + k) % segCount
    if (segDeleted.has(s)) {
      if (run) {
        out.push(makeClosedRun(run, n))
        run = null
      }
      continue
    }
    if (!run) run = []
    run.push(s)
  }
  if (run) out.push(makeClosedRun(run, n))
  return out.filter((component) => component.nodes.length >= 2)
}

/** 环上一段连续段 → 开口分量（节点按行进方向展开，首尾不重复） */
function makeClosedRun(segs, n) {
  const nodes = []
  for (let i = 0; i < segs.length; i++) nodes.push((segs[0] + i) % n)
  nodes.push((segs[segs.length - 1] + 1) % n)
  return { nodes, segs, closed: false }
}

function pointsOfNodes(points, nodes) {
  const out = []
  for (const index of nodes) out.push(...points.slice(index * STRIDE, index * STRIDE + STRIDE))
  return out
}

/**
 * 按分量重建一条路（第一个分量沿用原 id；其余取新 id）。
 * @returns {{roads:object[], family:object[]}} family = 新建 / 保留的路（供 provenance 回溯）
 */
function rebuildFeature(feature, components, nextRoadId) {
  const family = []
  const roads = []
  for (let i = 0; i < components.length; i++) {
    const component = components[i]
    const id = i === 0 ? feature.id : nextRoadId()
    const next = {
      ...feature,
      id,
      points: pointsOfNodes(feature.points, component.nodes),
      closed: component.closed === true,
      styleRanges: sliceRanges(feature.styleRanges, component.segs),
      spans: sliceRanges(feature.spans, component.segs),
    }
    roads.push(next)
    family.push({ road: id, nodes: component.nodes })
  }
  return { roads, family }
}

/**
 * 用**原坐标**把 junction / pin 的成员搬到删除后的节点上。
 * @param {object} before 删除前的 project
 * @param {object} after 删除后的 project
 * @param {Map<string, Array<{road:string, nodes:number[]}>>} families
 */
function reconcileRefs(before, after, families) {
  const beforeRoads = new Map()
  for (const road of before.roads ?? []) beforeRoads.set(road.id, road)
  const afterRoads = new Map()
  for (const road of after.roads ?? []) afterRoads.set(road.id, road)

  const remap = (member) => {
    if (!member || typeof member.road !== 'string') return null
    const family = families.get(member.road)
    if (!family) return member
    const source = beforeRoads.get(member.road)
    const node = source ? getNode(source.points, member.node) : null
    if (!node) return null
    const key = coordKey(node.x, node.y, node.z)
    for (const candidate of family) {
      const road = afterRoads.get(candidate.road)
      if (!road) continue
      for (const index of candidate.nodes) {
        const p = getNode(road.points, index)
        if (p && coordKey(p.x, p.y, p.z) === key) return { ...member, road: candidate.road, node: index }
      }
    }
    return null
  }

  let out = after
  out = mapJunctions(out, (junction) => {
    const members = (junction.members ?? []).map(remap).filter(Boolean)
    const inserted = (junction.inserted ?? []).map(remap).filter(Boolean)
    return { ...junction, members, inserted }
  })
  if (Array.isArray(out.pins)) {
    const pins = []
    const seen = new Set()
    for (const pin of out.pins) {
      const next = remap(pin)
      if (!next) continue
      const key = `${next.road}:${next.node}`
      if (seen.has(key)) continue
      seen.add(key)
      pins.push(next)
    }
    if (pins.length !== out.pins.length) out = { ...out, pins }
  }
  return out
}

/**
 * 删除一批子级条目（§10.0）。
 *
 * `entries` 是选区条目：`feature` 直接删整条；`node` / `segment` 按连通分量切；
 * `virtual` / `ring` 本命令**不动**（虚拟节点没有可删数据，D7；区域归 E-5）。
 *
 * @param {object} project
 * @param {object[]} entries
 * @param {{scope?: 'all'|'active', activeRoad?: string|null, kind?: 'road'|'rail'}} [options]
 *   `scope='active'`（`Alt+Del`）时只处理 `activeRoad` 上的节点 / 段
 * @returns {object}
 */
export function deleteRoadEntries(project, entries, options = {}) {
  if (!project || !Array.isArray(entries) || !entries.length) return project
  const scope = options.scope === 'active' ? 'active' : 'all'
  const activeRoad = options.activeRoad ?? null
  const kind = options.kind === 'rail' ? 'rail' : 'road'
  const list = roadsOf(project, kind) ?? []
  if (!list.length) return project

  const featureIds = new Set()
  /** roadId → {nodes:Set, segs:Set} */
  const targets = new Map()

  // 共享节点组：同坐标同高度的全部 road#n（§1 / §6.6）
  const sharedIndex = new Map()
  for (const road of list) {
    const n = nodeCount(road.points)
    for (let i = 0; i < n; i++) {
      const node = getNode(road.points, i)
      const key = coordKey(node.x, node.y, node.z)
      let group = sharedIndex.get(key)
      if (!group) sharedIndex.set(key, (group = []))
      group.push({ road: road.id, node: i })
    }
  }

  const touch = (roadId, field, value) => {
    if (scope === 'active' && activeRoad && roadId !== activeRoad) return
    let bucket = targets.get(roadId)
    if (!bucket) targets.set(roadId, (bucket = { nodes: new Set(), segs: new Set() }))
    bucket[field].add(value)
  }

  for (const entry of entries) {
    if (!entry) continue
    if (entry.type === 'feature') {
      if (entry.kind === kind) featureIds.add(entry.id)
      continue
    }
    if (entry.kind !== kind) continue
    if (entry.type === 'node') {
      if (scope === 'active' && activeRoad && entry.id !== activeRoad) continue
      const road = list.find((item) => item.id === entry.id)
      if (!road) continue
      if (scope === 'all' && kind === 'road') {
        const node = getNode(road.points, entry.node)
        const group = node ? sharedIndex.get(coordKey(node.x, node.y, node.z)) : null
        for (const member of group ?? [{ road: entry.id, node: entry.node }]) touch(member.road, 'nodes', member.node)
      } else {
        touch(entry.id, 'nodes', entry.node)
      }
      continue
    }
    if (entry.type === 'segment') touch(entry.id, 'segs', entry.seg)
    // virtual / ring：本命令不动
  }

  let out = project
  if (featureIds.size) {
    out = deleteFeatures(out, featureIds)
    for (const id of featureIds) {
      out = dropRoadFromJunctions(out, id)
      out = dropRoadFromPins(out, id)
    }
  }
  if (!targets.size) return out

  const families = new Map()
  const replaced = new Map()
  const created = []
  const idKind = kind === 'rail' ? 'rail' : 'road'
  let maxId = scanProject(out).max[idKind] ?? 0
  const nextRoadId = () => `${idPrefix(idKind)}_${++maxId}`
  for (const [roadId, target] of targets) {
    const source = (roadsOf(out, kind) ?? []).find((item) => item.id === roadId)
    if (!source) continue
    const components = componentsAfterDelete(source, target.nodes, target.segs)
    if (!components.length) {
      replaced.set(roadId, null)
      families.set(roadId, [])
      continue
    }
    // 完全没变（没有目标落在有效范围）→ 不动
    const untouched =
      components.length === 1 &&
      components[0].closed === !!source.closed &&
      components[0].nodes.length === nodeCount(source.points)
    if (untouched) continue
    const built = rebuildFeature(source, components, nextRoadId)
    replaced.set(roadId, built.roads[0] ?? null)
    created.push(...built.roads)
    families.set(roadId, built.family)
  }
  if (!families.size) return out

  const keep = (roadsOf(out, kind) ?? []).filter((road) => !replaced.has(road.id))
  const nextKey = arrayKey(kind)
  out = { ...out, [nextKey]: [...keep, ...created] }
  return reconcileRefs(project, out, families)
}

/* ============================================================
 * 命令对象
 * ============================================================ */

/**
 * @param {object[]} entries 选区条目
 * @param {{scope?:'all'|'active', activeRoad?:string|null}} [options]
 */
export function deleteEntriesCommand(entries, options = {}) {
  const label = options.scope === 'active' ? '只删当前路' : '删除'
  return {
    id: 'road.delete-entries',
    label: `${label} ${entries?.length ?? 0} 项`,
    apply: (project) => deleteRoadEntries(project, entries, options),
  }
}
