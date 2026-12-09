/**
 * l5-commands · 路口连接记录（D14 / D20：`Project.junctions`）
 *
 * 共享节点在数据里**不是"一个对象"**，是 N 个坐标相同的节点（§6.6）。本模块只维护
 * "谁和谁在这里连、谁插的点"这份 **provenance**，并在**结构编辑改变节点下标**时同步搬下标：
 *
 * | 编辑 | 本模块要做的 |
 * |---|---|
 * | 插点 | 该路 `node >= i` 的成员/插入记录 +1 |
 * | 删点 | 指向该节点的记录删掉；成员不足 2 → 整条记录解散 |
 * | 反转 | 节点 → `n-1-node`；插入参数 `t` → `1-t` |
 * | 拆分 | 右半的引用改成新 id，下标 `- (at+1)` |
 * | 合并 | 被并入那条的引用改成合并后的 id，下标 `+ (nA-1)` |
 * | 删整条 | 该路的引用删掉；成员不足 2 → 解散（heal 在 E-7） |
 *
 * 纯函数：没有变化时返回**入参本身**，让 store 判成"无操作"。
 */

import { idPrefix, scanProject } from '../l0-model/ids.js'
import { getNode } from '../l0-model/nodes.js'

function junctionsOf(project) {
  return Array.isArray(project?.junctions) ? project.junctions : []
}

/** 下一条路口 id（`junction_n`，按现存最大编号 +1；纯函数、不依赖 store 计数器） */
export function nextJunctionId(project) {
  const { max } = scanProject(project)
  return `${idPrefix('junction')}_${(max.junction ?? 0) + 1}`
}

function cleanMembers(members) {
  const out = []
  const seen = new Set()
  for (const m of members ?? []) {
    if (!m || typeof m.road !== 'string' || !m.road || !Number.isInteger(m.node) || m.node < 0) continue
    const key = `${m.road}:${m.node}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ road: m.road, node: m.node })
  }
  return out
}

function cleanInserted(inserted, members) {
  const out = []
  for (const item of inserted ?? []) {
    if (!item || typeof item.road !== 'string' || !Number.isInteger(item.node) || item.node < 0) continue
    if (!members.some((m) => m.road === item.road && m.node === item.node)) continue
    const t = Number(item.t)
    out.push({ road: item.road, node: item.node, t: Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0 })
  }
  return out
}

/**
 * 加一条连接；若已有连接共享同一个成员节点，则**并入那一条**（T 口再连第三条路）。
 * 成员不足 2 → 返回原 project。
 * @param {object} project
 * @param {{level?:number, members:Array<{road:string,node:number}>, inserted?:Array}} input
 * @returns {object}
 */
export function addJunction(project, input) {
  const members = cleanMembers(input?.members)
  if (members.length < 2) return project
  const level = Math.trunc(Number(input?.level) || 0)
  const inserted = cleanInserted(input?.inserted, members)
  const list = junctionsOf(project)

  const existing = list.find((junction) => junction.members?.some((m) => members.some((add) => add.road === m.road && add.node === m.node)))
  if (existing) {
    const mergedMembers = cleanMembers([...(existing.members ?? []), ...members])
    const mergedInserted = cleanInserted([...(existing.inserted ?? []), ...inserted], mergedMembers)
    const next = list.map((junction) => (junction === existing ? { ...junction, members: mergedMembers, inserted: mergedInserted } : junction))
    return { ...project, junctions: next }
  }

  const junction = { id: nextJunctionId(project), level, members, inserted }
  return { ...project, junctions: [...list, junction] }
}

/**
 * 对每条连接做一次映射；返回 `null` 表示删除。没有变化时返回原 project。
 * @param {object} project
 * @param {(junction:object) => object|null} mapFn
 */
export function mapJunctions(project, mapFn) {
  const list = junctionsOf(project)
  if (!list.length) return project
  let changed = false
  const next = []
  for (const junction of list) {
    const mapped = mapFn(junction)
    if (mapped === null) {
      changed = true
      continue
    }
    if (mapped !== junction) changed = true
    if (mapped.members?.length >= 2) next.push(mapped)
    else changed = true
  }
  return changed ? { ...project, junctions: next } : project
}

export function removeJunction(project, junctionId) {
  const list = junctionsOf(project)
  const next = list.filter((junction) => junction.id !== junctionId)
  return next.length === list.length ? project : { ...project, junctions: next }
}

/** 插入节点：`node >= index` 的引用整体 +1 */
export function shiftJunctionNodes(project, roadId, index) {
  return mapJunctions(project, (junction) => {
    const shift = (list) => list.map((m) => (m.road === roadId && m.node >= index ? { ...m, node: m.node + 1 } : m))
    return { ...junction, members: shift(junction.members ?? []), inserted: shift(junction.inserted ?? []) }
  })
}

/** 删节点：指向它的引用删掉，`node > index` 的引用整体 -1；成员不足 2 解散 */
export function removeJunctionNode(project, roadId, index) {
  return mapJunctions(project, (junction) => {
    const next = (m) => {
      if (m.road !== roadId) return m
      if (m.node === index) return null
      return m.node > index ? { ...m, node: m.node - 1 } : m
    }
    const members = (junction.members ?? []).map(next).filter(Boolean)
    const inserted = (junction.inserted ?? []).map(next).filter(Boolean)
    return { ...junction, members, inserted }
  })
}

/** 反转：`node -> n-1-node`；插入参数 `t -> 1-t` */
export function reverseJunctionNodes(project, roadId, nodes) {
  const n = Math.max(1, nodes)
  return mapJunctions(project, (junction) => {
    const flip = (m) => (m.road === roadId ? { ...m, node: n - 1 - m.node } : m)
    return {
      ...junction,
      members: (junction.members ?? []).map(flip),
      inserted: (junction.inserted ?? []).map((m) => (m.road === roadId ? { ...flip(m), t: 1 - (m.t ?? 0) } : m)),
    }
  })
}

/**
 * 拆分（`at` 是左半最后一个节点）：右半引用换 `rightId`、下标 `-(at+1)`。
 * `keepLeft=false`（左半不足 2 个节点被丢弃）时，左半引用也删掉。
 * @param {object} project
 * @param {string} oldId
 * @param {string|null} rightId 右半的新 id；`null` = 右半被丢弃
 * @param {number} at
 * @param {boolean} [keepLeft]
 */
export function splitJunctionRefs(project, oldId, rightId, at, keepLeft = true) {
  return mapJunctions(project, (junction) => {
    const move = (m) => {
      if (m.road !== oldId) return m
      if (m.node > at) return rightId ? { ...m, road: rightId, node: m.node - (at + 1) } : null
      return keepLeft ? m : null
    }
    return {
      ...junction,
      members: (junction.members ?? []).map(move).filter(Boolean),
      inserted: (junction.inserted ?? []).map(move).filter(Boolean),
    }
  })
}

/** 闭合路删段后的节点轮转：`node -> (node - start + n) % n` */
export function rotateJunctionNodes(project, roadId, start, n) {
  if (!(n > 0)) return project
  return mapJunctions(project, (junction) => {
    const move = (m) => (m.road === roadId ? { ...m, node: ((m.node - start) % n + n) % n } : m)
    return { ...junction, members: (junction.members ?? []).map(move), inserted: (junction.inserted ?? []).map(move) }
  })
}

/** 合并（B 接到 A 后，A 有 `nA` 个节点）：B 的引用改成 `toId`、下标 `+ (nA-1)`；A 的引用也改成 `toId` */
export function mergeJunctionRefs(project, fromId, toId, nA) {
  const offset = Math.max(0, nA - 1)
  if (toId === fromId) return project
  return mapJunctions(project, (junction) => {
    const move = (m) => {
      if (m.road === fromId) return { ...m, road: toId, node: m.node + offset }
      if (m.road === toId) return m
      return m
    }
    const members = []
    const seen = new Set()
    for (const m of (junction.members ?? []).map(move)) {
      const key = `${m.road}:${m.node}`
      if (seen.has(key)) continue
      seen.add(key)
      members.push(m)
    }
    const inserted = (junction.inserted ?? []).map(move)
    return { ...junction, members, inserted }
  })
}

/** 删整条路：该路的引用删掉 */
export function dropRoadFromJunctions(project, roadId) {
  return mapJunctions(project, (junction) => ({
    ...junction,
    members: (junction.members ?? []).filter((m) => m.road !== roadId),
    inserted: (junction.inserted ?? []).filter((m) => m.road !== roadId),
  }))
}

/**
 * `Alt` 拆解一个真实共享节点（§6.6 ② / D6）：把该路的这个成员从连接里移除。
 * 成员不足 2 → 整条记录解散（`mapJunctions` 负责）。默认全组移动**不动** junction。
 * @param {object} project @param {string} roadId @param {number} node
 */
export function dropJunctionMember(project, roadId, node) {
  return mapJunctions(project, (junction) => {
    const has = (junction.members ?? []).some((m) => m.road === roadId && m.node === node)
    if (!has) return junction
    return {
      ...junction,
      members: (junction.members ?? []).filter((m) => !(m.road === roadId && m.node === node)),
      inserted: (junction.inserted ?? []).filter((m) => !(m.road === roadId && m.node === node)),
    }
  })
}

/** 某条路的全部连接（E-7 heal / 状态栏用） */
export function junctionsForRoad(project, roadId) {
  return junctionsOf(project).filter((junction) => junction.members?.some((m) => m.road === roadId))
}

/** 节点坐标（共享节点判等用；调用方保证下标有效） */
export function nodePointOf(project, roadId, index) {
  const road = (project?.roads ?? []).find((r) => r?.id === roadId)
  if (!road) return null
  return getNode(road.points, index)
}

/* ============================================================
 * 命令对象
 * ============================================================ */

/** `Alt` 拆解节点时同步 junction（D6） */
export function dropJunctionMemberCommand(roadId, node) {
  return {
    id: 'junction.detach',
    label: '拆解节点',
    apply: (project) => dropJunctionMember(project, roadId, node),
  }
}
