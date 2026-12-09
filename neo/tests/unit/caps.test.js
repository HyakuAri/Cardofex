import { describe, expect, it } from 'vitest'
import {
  CAP_BUTT,
  CAP_NONE,
  CAP_ROUND,
  buildNodeIndex,
  capsForRoad,
  collectCaps,
  isSharedEndpoint,
  nodeKey,
} from '../../src/l1-derive/caps.js'

function path(...nodes) {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

function road(id, nodes, over = {}) {
  return { id, points: path(...nodes), closed: false, ...over }
}

const project = (...roads) => ({ roads })

describe('nodeKey：坐标 + z 量化到 1 mm', () => {
  it('1e-6 以内的差视为同一个点，z 不同是不同点', () => {
    expect(nodeKey(0.1 + 1e-9, 0.2, 0)).toBe(nodeKey(0.1, 0.2, 0))
    expect(nodeKey(0.1, 0.2, 0)).not.toBe(nodeKey(0.1, 0.2, 0.005))
  })
})

describe('断头 vs 路口（坑 7）', () => {
  it('孤立断头路：两端都是 round', () => {
    const r = road('road_1', [[0, 0], [1, 0]])
    const index = buildNodeIndex(project(r))
    const caps = capsForRoad(r, index)
    expect(caps).toMatchObject({ start: CAP_ROUND, end: CAP_ROUND })
    expect(caps.shared).toEqual({ start: false, end: false })
  })

  it('T 型支路：压在对方中点上的一端 butt，外端 round', () => {
    const bar = road('road_bar', [[0, 0], [0.5, 0], [1, 0]])
    const stem = road('road_stem', [[0.5, 0], [0.5, 1]])
    const index = buildNodeIndex(project(bar, stem))
    const caps = capsForRoad(stem, index)
    expect(caps.start).toBe(CAP_BUTT) // (0.5,0) 与 bar 的中间节点重合
    expect(caps.end).toBe(CAP_ROUND)
    expect(caps.shared.start).toBe(true)
  })

  it('十字贯通路：两端都不在路口（端点在四角）→ 都是 round', () => {
    const h = road('road_h', [[0, 0], [1, 0], [2, 0]])
    const v = road('road_v', [[1, -1], [1, 0], [1, 1]])
    const index = buildNodeIndex(project(h, v))
    expect(capsForRoad(h, index)).toMatchObject({ start: CAP_ROUND, end: CAP_ROUND })
    expect(capsForRoad(v, index)).toMatchObject({ start: CAP_ROUND, end: CAP_ROUND })
  })

  it('两条断头在角上相接：两端都 butt（角上不该鼓出两个半圆）', () => {
    const a = road('road_a', [[0, 0], [1, 0]])
    const b = road('road_b', [[1, 0], [1, 1]])
    const index = buildNodeIndex(project(a, b))
    expect(capsForRoad(a, index).end).toBe(CAP_BUTT)
    expect(capsForRoad(b, index).start).toBe(CAP_BUTT)
  })

  it('同坐标不同 z（桥端跨在地面路上）不算连接 → round', () => {
    const ground = road('road_ground', [[0, 0], [1, 0]])
    const bridge = road('road_bridge', [[1, 0, 0.005], [2, 0, 0.005]], { level: 1 })
    const index = buildNodeIndex(project(ground, bridge))
    expect(capsForRoad(bridge, index).start).toBe(CAP_ROUND)
  })

  it('闭合路没有端点 → none/none', () => {
    const loop = road('road_loop', [[0, 0], [1, 0], [1, 1], [0, 1]], { closed: true })
    const index = buildNodeIndex(project(loop))
    expect(capsForRoad(loop, index)).toMatchObject({ start: CAP_NONE, end: CAP_NONE })
  })

  it('自己的两个端点重合（U 形）不算共享', () => {
    const u = road('road_u', [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]])
    const index = buildNodeIndex(project(u))
    expect(capsForRoad(u, index)).toMatchObject({ start: CAP_ROUND, end: CAP_ROUND })
  })

  it('isSharedEndpoint 对缺参 / 空索引安全', () => {
    expect(isSharedEndpoint(null, 'road_1', new Map())).toBe(false)
    expect(isSharedEndpoint({ x: 0, y: 0, z: 0 }, 'road_1', null)).toBe(false)
  })
})

describe('collectCaps：全工程统计', () => {
  it('butt / round 数量与共享节点数可观测', () => {
    const bar = road('road_bar', [[0, 0], [0.5, 0], [1, 0]])
    const stem = road('road_stem', [[0.5, 0], [0.5, 1]])
    const dead = road('road_dead', [[2, 2], [3, 2]])
    const { byRoad, stats } = collectCaps(project(bar, stem, dead))
    expect(stats.roads).toBe(3)
    expect(stats.butt).toBe(1) // stem 的起点
    expect(stats.round).toBe(5) // bar 2 + stem 1 + dead 2
    expect(stats.none).toBe(0)
    expect(stats.sharedNodes).toBe(1) // (0.5,0) 被 2 条路共用
    expect(byRoad.get('road_stem').start).toBe(CAP_BUTT)
  })

  it('空工程 / 坏数据不崩', () => {
    expect(collectCaps(null).stats).toMatchObject({ roads: 0, butt: 0, round: 0 })
    expect(collectCaps({ roads: [null, { id: 'x' }, { id: 'y', points: [] }] }).stats.roads).toBe(2)
  })
})
