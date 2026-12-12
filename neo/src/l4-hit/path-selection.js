/**
 * 大框选按绘制顺序保留路径。整条道路只需点数和段数，边界处保留精确命中。
 * 只有逐点编辑等需要完整数组的命令才展开 entries。
 */
import { nodeEntry, segmentEntry, featureEntry, entriesEqual, formatAddress } from './address.js'

export function pathEntries(group) {
  if (group.hits) return group.hits
  const { kind, id, nodes, segments } = group
  const out = []
  for (let i = 0; i < nodes; i++) out.push(nodeEntry(kind, id, i))
  for (let i = 0; i < segments; i++) out.push(segmentEntry(kind, id, i))
  return out
}

function includes(group, entry) {
  if (!entry || entry.id !== group.id || entry.kind !== group.kind) return false
  if (group.hits) return group.hits.some(e => entriesEqual(e, entry))
  if (entry.type === 'node') return entry.node >= 0 && entry.node < group.nodes
  return entry.type === 'segment' && entry.seg >= 0 && entry.seg < group.segments
}

export function pathSelection(groups, nodes, segments, prefer = null) {
  const last = groups.at(-1)
  const active = prefer && groups.some(g => includes(g, prefer)) ? prefer :
    last.hits?.at(-1) ?? (last.segments
      ? segmentEntry(last.kind, last.id, last.segments - 1)
      : nodeEntry(last.kind, last.id, last.nodes - 1))
  let entries
  const selection = {
    level: 'sub',
    get entries() {
      if (!entries) {
        entries = new Array(nodes + segments)
        let i = 0
        for (const group of groups) {
          for (const entry of pathEntries(group)) {
            entries[i++] = entry.id === active.id && entriesEqual(entry, active) ? active : entry
          }
        }
      }
      return entries
    },
    active,
  }
  Object.defineProperty(selection, 'paths', { value: { groups, nodes, segments, count: nodes + segments } })
  return selection
}

export function pathFeatures(selection) {
  const entries = []
  const seen = new Set()
  let active
  for (const group of selection.paths.groups) {
    if (seen.has(group.id)) continue
    seen.add(group.id)
    const entry = featureEntry(group.kind, group.id)
    entries.push(entry)
    if (entry.id === selection.active.id) active = entry
  }
  const raised = { level: 'feature', entries, active }
  // 只有每条路径都完整时，提升粒度才可直接复用同一份几何。
  if (selection.paths.groups.every(g => !g.hits)) {
    Object.defineProperty(raised, 'wholePaths', { value: selection.paths })
  }
  return raised
}

// 同一条道路可能多次加选。按原顺序保留各段，只在部分相交时比较地址。
export function combinePaths(base, hit, op) {
  const current = base.paths ?? base.wholePaths
  const incoming = hit?.paths?.groups ?? []
  const intersect = op === 'intersect'
  const add = op === 'add'
  const mask = new Map()
  for (const g of op === 'subtract' ? incoming : current.groups) {
    if (!g.hits) mask.set(g.id, true)
    else if (mask.get(g.id) !== true) {
      const keys = mask.get(g.id) ?? new Set()
      for (const e of g.hits) keys.add(formatAddress(e))
      mask.set(g.id, keys)
    }
  }
  const groups = add ? current.groups.slice() : []
  let nodes = add ? current.nodes : 0
  let segments = add ? current.segments : 0
  for (let g of op === 'subtract' ? current.groups : incoming) {
    const keys = mask.get(g.id)
    if (keys instanceof Set) {
      const hits = pathEntries(g).filter(e => keys.has(formatAddress(e)) === intersect)
      if (!hits.length) continue
      const count = hits.filter(e => e.type === 'node').length
      g = { ...g, hits, nodes: count, segments: hits.length - count }
    } else if (Boolean(keys) !== intersect) continue
    groups.push(g)
    nodes += g.nodes
    segments += g.segments
  }
  if (!groups.length) return { level: 'feature', entries: [], active: null }
  const prefer = add && groups.length > current.groups.length ? null : base.active
  const result = pathSelection(groups, nodes, segments, prefer)
  // 小选区恢复常规手柄命中、逐点编辑和普通高亮。
  return nodes + segments < 4096 ? { ...result } : result
}
