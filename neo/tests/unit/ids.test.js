import { describe, expect, it } from 'vitest'
import {
  ID_KINDS,
  adoptProject,
  createIds,
  idPrefix,
  idsStats,
  nextId,
  parseId,
  scanProject,
} from '../../src/l0-model/ids.js'

/** 一个只有 id 的最小工程 */
function project(ids = { roads: [], regions: [], rails: [], pois: [], texts: [] }) {
  return ids
}

describe('parseId / idPrefix', () => {
  it('解析 `前缀_数字`', () => {
    expect(parseId('road_12')).toEqual({ prefix: 'road', n: 12 })
    expect(parseId('bm_3')).toEqual({ prefix: 'bm', n: 3 })
    expect(parseId('road')).toBeNull()
    expect(parseId('road_')).toBeNull()
    expect(parseId('road_x')).toBeNull()
    expect(parseId(null)).toBeNull()
  })

  it('类别 → 前缀（复用 normalize.js 的权威表）', () => {
    expect(idPrefix('road')).toBe('road')
    expect(idPrefix('region')).toBe('region')
    expect(idPrefix('basemap')).toBe('bm')
    expect(idPrefix('poiIcon')).toBe('picon')
    expect(idPrefix('unknown')).toBe('unknown')
  })
})

describe('扫描与创建（坑 15：计数器不复位）', () => {
  it('scanProject：收集已用 id 与每类最大编号', () => {
    const p = project({
      roads: [{ id: 'road_2' }, { id: 'road_9' }],
      regions: [{ id: 'region_4' }],
      rails: [],
      pois: [{ id: 'custom:x' }], // 不合规则的 id 也算"已用"，但不推进编号
      texts: [],
    })
    const { used, max } = scanProject(p)
    expect(used.has('custom:x')).toBe(true)
    expect(max.road).toBe(9)
    expect(max.region).toBe(4)
    expect(max.rail).toBe(0)
  })

  it('createIds 从现存最大编号继续，不从 0 开始', () => {
    const ids = createIds(project({ roads: [{ id: 'road_5' }], regions: [], rails: [], pois: [], texts: [] }))
    expect(ids.seq.road).toBe(5)
    expect(nextId(ids, 'road').id).toBe('road_6')
  })

  it('空工程从 1 开始，且同一状态连续生成不重复', () => {
    let ids = createIds(project())
    const a = nextId(ids, 'road')
    const b = nextId(a.ids, 'road')
    const c = nextId(b.ids, 'road')
    expect([a.id, b.id, c.id]).toEqual(['road_1', 'road_2', 'road_3'])
  })

  it('不同类别互不影响', () => {
    let ids = createIds(project())
    ids = nextId(ids, 'road').ids
    ids = nextId(ids, 'region').ids
    expect(nextId(ids, 'rail').id).toBe('rail_1')
    expect(nextId(ids, 'region').id).toBe('region_2')
    expect(nextId(ids, 'road').id).toBe('road_2')
  })

  it('跳过已被占用的号（混用前缀的旧存档也不会撞）', () => {
    const p = project({ roads: [{ id: 'road_2' }, { id: 'other_7' }], regions: [], rails: [], pois: [], texts: [] })
    // 人为把 used 里塞一个 road_3（例如另一个文件导入的）
    const ids = createIds(p)
    ids.used.add('road_3')
    expect(nextId(ids, 'road').id).toBe('road_4')
  })
})

describe('纯函数与可观测', () => {
  it('nextId 不修改入参状态', () => {
    const ids = createIds(project({ roads: [{ id: 'road_1' }], regions: [], rails: [], pois: [], texts: [] }))
    const snapshot = JSON.stringify({ seq: ids.seq, used: [...ids.used].sort() })
    nextId(ids, 'road')
    expect(JSON.stringify({ seq: ids.seq, used: [...ids.used].sort() })).toBe(snapshot)
  })

  it('adoptProject：导入工程后推进计数器（used 只读快照，不含"只生成未落盘"的号）', () => {
    let ids = createIds(project())
    ids = nextId(ids, 'road').ids // road_1（还没放进 project，所以不在 used 里）
    const merged = adoptProject(ids, project({ roads: [{ id: 'road_9' }], regions: [], rails: [], pois: [], texts: [] }))
    expect(merged.used.has('road_9')).toBe(true)
    expect(merged.used.has('road_1')).toBe(false)
    // 但 seq 已经推进到 1，导入后从 9 继续：下一个是 10（不会因为 road_1 不在 used 里就重发）
    expect(nextId(merged, 'road').id).toBe('road_10')
  })

  it('idsStats：每类下一个号 + 已用总数', () => {
    const ids = createIds(project({ roads: [{ id: 'road_4' }, { id: 'road_5' }], regions: [], rails: [], pois: [], texts: [] }))
    const stats = idsStats(ids)
    expect(stats.next.road).toBe(6)
    expect(stats.used).toBe(2)
    expect(Object.keys(stats.next)).toEqual(ID_KINDS)
  })
})
