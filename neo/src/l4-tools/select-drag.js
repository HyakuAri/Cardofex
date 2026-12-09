/**
 * l4-tools · 拖动计划的**纯函数**部分（选择工具用；E-4.1 新增）
 *
 * 规范 §5 / §6 把"拖谁、怎么搬"与"手势状态机"分开：这里只回答
 *
 * | 命中 | 计划 |
 * |---|---|
 * | 要素 | 平移该要素（多选共用位移） |
 * | 段 | **只搬这一段 + 它两端的点**（B1 修订 2026-12-04；相邻段被拉伸） |
 * | 环边 | 整要素平移（区域工具还没做，先按整要素） |
 * | 节点 | 共享节点组一起走（§6.6 ①）；`Alt` 只动这条路的这个点（②，并拆 junction） |
 * | 虚拟节点 | 物化（全部成员 / `Alt` 只这条）后按共享节点组一起走（§6.8） |
 *
 * 纯函数：不 dispatch、不开事务、不改 `Project`。返回 `null` = 没有可拖的东西。
 */

import { getNode, nodeCount } from '../l0-model/nodes.js'
import { indexProject, sharedNodeGroup } from '../l4-hit/index.js'
import { isEndpoint } from './snap.js'

const QUANT = 1e6

function quant(v) {
  return Math.round(v * QUANT) / QUANT
}

/** 在一条路上找坐标等于 (x,y) 的节点下标（物化 / 合并后用） */
export function nodeIndexAt(project, roadId, x, y) {
  const road = (project?.roads ?? []).find((item) => item?.id === roadId)
  if (!road) return -1
  const n = nodeCount(road.points)
  const qx = quant(x)
  const qy = quant(y)
  for (let i = 0; i < n; i++) {
    if (quant(road.points[i * 7]) === qx && quant(road.points[i * 7 + 1]) === qy) return i
  }
  return -1
}

function nodeEntryKey(entry) {
  return `${entry.kind}:${entry.id}:${entry.ring ?? ''}:${entry.hole ?? ''}:${entry.node}`
}

/**
 * 由选区 + 命中构造拖动计划。
 *
 * @param {object} project
 * @param {object} selection
 * @param {object} hit
 * @param {{alt?:boolean}} modifiers
 * @returns {null|{kind:'feature', ids:string[]}
 *   |{kind:'node', refs:object[], anchor:{road:string, node:number},
 *     detach:Array<{road:string, node:number}>|null, excludeRoads:string[]}}
 */
export function buildDragPlan(project, selection, hit, modifiers = {}) {
  const index = indexProject(project)
  const entries = Array.isArray(selection?.entries) ? selection.entries : []

  // ① 环边 → 整要素平移；**段 → 只搬这一段和它两端的点**（B1 修订，2026-12-04 验收）
  const rings = entries.filter((entry) => entry && entry.type === 'ring')
  if (rings.length) {
    const ids = []
    for (const entry of rings) {
      const rec = index.get(entry.id)
      if (!rec || rec.feature.locked === true) continue
      if (!ids.includes(entry.id)) ids.push(entry.id)
    }
    return ids.length ? { kind: 'feature', ids } : null
  }
  const segments = entries.filter((entry) => entry && entry.type === 'segment' && Number.isInteger(entry.seg))
  if (segments.length) {
    const items = []
    const seen = new Set()
    for (const entry of segments) {
      const rec = index.get(entry.id)
      if (!rec || rec.feature.locked === true) continue
      // E-5：地块的"环上的边"要带上环 / 洞，命令层才知道去改哪条环
      const key = `${entry.kind}:${entry.id}:${entry.ring ?? ''}:${entry.hole ?? ''}:${entry.seg}`
      if (seen.has(key)) continue
      seen.add(key)
      items.push({ id: entry.id, segment: entry.seg, kind: entry.kind, ring: entry.ring, hole: entry.hole })
    }
    return items.length ? { kind: 'segment', items } : null
  }

  // ② 要素级 / 命中要素
  if (selection.level === 'feature' || hit?.type === 'feature') {
    const ids = []
    for (const entry of entries) {
      if (!entry || entry.type !== 'feature') continue
      const rec = index.get(entry.id)
      if (!rec || rec.feature.locked === true) continue
      ids.push(entry.id)
    }
    if (!ids.length && hit?.entry?.type === 'feature') {
      const rec = index.get(hit.entry.id)
      if (rec && rec.feature.locked !== true) ids.push(hit.entry.id)
    }
    return ids.length ? { kind: 'feature', ids } : null
  }

  // ③ 节点 / 虚拟节点
  const nodeEntries = entries.filter((entry) => entry && (entry.type === 'node' || entry.type === 'virtual'))
  const source = nodeEntries.length
    ? nodeEntries
    : hit?.entry && (hit.entry.type === 'node' || hit.entry.type === 'virtual')
      ? [hit.entry]
      : []
  if (!source.length) return null

  const detach = []
  const refs = []
  const seen = new Set()
  const excludeRoads = []
  const pushRef = (entry) => {
    const rec = index.get(entry.id)
    if (!rec || rec.feature.locked === true) return
    const key = nodeEntryKey(entry)
    if (seen.has(key)) return
    seen.add(key)
    refs.push({ kind: entry.kind, id: entry.id, type: 'node', node: entry.node, ring: entry.ring, hole: entry.hole })
    if (!excludeRoads.includes(entry.id)) excludeRoads.push(entry.id)
  }

  for (const entry of source) {
    if (entry.type === 'virtual') {
      // 由 select 在 begin 时物化；这里只记标记，refs 由物化后填
      continue
    }
    const rec = index.get(entry.id)
    if (!rec || rec.feature.locked === true) continue
    if (modifiers.alt) {
      pushRef(entry)
      detach.push({ road: entry.id, node: entry.node })
      continue
    }
    const group = entry.kind === 'road' ? sharedNodeGroup(project, entry.id, entry.node) : [entry]
    for (const member of group) pushRef(member)
  }

  if (!refs.length && !source.some((entry) => entry.type === 'virtual')) return null
  const anchorEntry = source.find((entry) => entry.type === 'node') ?? null
  return {
    kind: 'node',
    refs,
    anchor: anchorEntry
      ? {
          kind: anchorEntry.kind,
          id: anchorEntry.id,
          road: anchorEntry.id,
          node: anchorEntry.node,
          ring: anchorEntry.ring,
          hole: anchorEntry.hole,
        }
      : null,
    detach: modifiers.alt ? detach : null,
    excludeRoads,
    virtual: source.some((entry) => entry.type === 'virtual'),
  }
}

/**
 * 落点吸附是否构成"端点/端点合并"（B3 / §10.9 入口 B）。
 *
 * 条件：被拖的是一个**端点**，吸附目标也是一个**端点**（头碰头），且不是同一条路。
 * @returns {{road:string, node:number, otherRoad:string}|null}
 */
export function mergeCandidateOf(project, plan, anchorEntry, snapTarget) {
  if (!plan || plan.kind !== 'node' || !anchorEntry || anchorEntry.type !== 'node') return null
  if (!snapTarget || snapTarget.type !== 'node' || !snapTarget.endpoint) return null
  if (snapTarget.road === anchorEntry.id) return null
  const road = (project?.roads ?? []).find((item) => item.id === anchorEntry.id)
  if (!road || !isEndpoint(road, anchorEntry.node) || road.closed) return null
  return { road: anchorEntry.id, node: anchorEntry.node, otherRoad: snapTarget.road }
}

/** 计划里代表"整组位移"的参照点（世界 km；吸附按它算） */
export function anchorWorldOf(project, plan) {
  if (!plan) return null
  if (plan.kind === 'feature') {
    const road = (project?.roads ?? []).find((item) => item.id === plan.ids[0])
    if (!road) return null
    return getNode(road.points, 0)
  }
  const ref = plan.refs[0]
  if (!ref) return null
  const road = (project?.roads ?? []).find((item) => item.id === ref.id)
  if (!road) return null
  return getNode(road.points, ref.node)
}
