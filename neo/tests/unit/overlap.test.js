import { describe, expect, it } from 'vitest'
import { collectOverlaps, roadBands } from '../../src/l1-derive/overlap.js'

function path(...nodes) {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

function road(id, nodes, over = {}) {
  return {
    id,
    points: path(...nodes),
    closed: false,
    level: 0,
    category: 'secondary',
    style: { width: 8, step: 3, fill: '#fff', stroke: '#bbb' },
    lanes: { count: 1, divided: false, separator: 0 },
    ...over,
  }
}

const view = (scale = 200) => ({ scale })

describe('roadBands：中心线 → 路面 / casing 带', () => {
  it('单车道 8px @20%：路面半宽 0.02 km、casing 半宽 0.03 km（edge 2px）', () => {
    const r = road('road_1', [[0, 0.5], [1, 0.5]])
    const bands = roadBands(r, view(200), 2)
    expect(bands).toHaveLength(1)
    // 带子都是闭合环，节点是 stride 7
    const ring = bands[0].surface[0]
    expect(ring.length % 7).toBe(0)
    const ys = []
    for (let k = 1; k < ring.length; k += 7) ys.push(ring[k])
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.04, 6) // 路面 8px / 200
    const casingYs = []
    const casing = bands[0].casing[0]
    for (let k = 1; k < casing.length; k += 7) casingYs.push(casing[k])
    expect(Math.max(...casingYs) - Math.min(...casingYs)).toBeCloseTo(0.06, 6) // (8+4)px / 200
  })

  it('分离路 → 每个车行道一条带子（2 个）', () => {
    const r = road('road_1', [[0, 0.5], [1, 0.5]], {
      lanes: { count: 4, divided: true, separator: 2 },
    })
    expect(roadBands(r, view(200), 2)).toHaveLength(2)
  })
})

describe('collectOverlaps：跨层重叠区', () => {
  it('桥（level 1）跨地面（level 0）：面积 = casing 宽 × 地面路面宽', () => {
    const ground = road('road_ground', [[0, 0], [0, 1]], { level: 0, style: { width: 8, step: 3 } })
    const bridge = road('road_bridge', [[-0.5, 0.5], [0.5, 0.5]], {
      level: 1,
      style: { width: 12, step: 3 },
    })
    const { regions, stats } = collectOverlaps({ roads: [ground, bridge] }, view(200))
    expect(stats.regions).toBe(1)
    expect(stats.area).toBeCloseTo(0.0032, 5) // 0.08 × 0.04
    expect(regions[0].upperId).toBe('road_bridge')
    expect(regions[0].lowerId).toBe('road_ground')
    expect(regions[0].rings[0].length % 7).toBe(0)
  })

  it('隧道（level −1）在地面下：上层是地面路', () => {
    const ground = road('road_ground', [[-0.5, 0.5], [0.5, 0.5]], { level: 0, style: { width: 8, step: 3 } })
    const tunnel = road('road_tunnel', [[0, 0], [0, 1]], { level: -1, style: { width: 12, step: 3 } })
    const { regions } = collectOverlaps({ roads: [ground, tunnel] }, view(200))
    expect(regions).toHaveLength(1)
    expect(regions[0].upperId).toBe('road_ground')
    expect(regions[0].lowerId).toBe('road_tunnel')
  })

  it('同层路口不产生重叠区（交给共享节点 + 端帽）', () => {
    const a = road('road_a', [[-0.5, 0.5], [0.5, 0.5]])
    const b = road('road_b', [[0, 0], [0, 1]])
    const { regions, stats } = collectOverlaps({ roads: [a, b] }, view(200))
    expect(regions).toHaveLength(0)
    expect(stats.levelPairs).toBe(0)
  })

  it('不同层但不相交 → 0 个区，pairs 记为 0', () => {
    const a = road('road_a', [[0, 0], [1, 0]], { level: 0 })
    const b = road('road_b', [[5, 5], [6, 5]], { level: 1 })
    const { regions, stats } = collectOverlaps({ roads: [a, b] }, view(200))
    expect(regions).toHaveLength(0)
    expect(stats.regions).toBe(0)
    expect(stats.pairs).toBe(0)
  })

  it('缩放影响带宽：100% 缩放比 20% 窄（宽度是屏幕量）', () => {
    const ground = road('road_ground', [[0, 0], [0, 1]], { level: 0 })
    const bridge = road('road_bridge', [[-0.5, 0.5], [0.5, 0.5]], { level: 1, style: { width: 12, step: 3 } })
    const at200 = collectOverlaps({ roads: [ground, bridge] }, view(200)).stats.area
    const at1000 = collectOverlaps({ roads: [ground, bridge] }, view(1000)).stats.area
    expect(at1000).toBeLessThan(at200)
    expect(at200 / at1000).toBeGreaterThan(1)
  })

  it('低缩放下的平行路：粗筛余量按各自半宽算（固定 0.05 km 会漏判）', () => {
    // 5 px/km：16 px 宽的路在世界里约 0.5 km 宽；两条平行路只差 0.3 km，带子已经叠上
    const a = road('road_a', [[0, 0], [1, 0]], { level: 0, style: { width: 16, step: 3 } })
    const b = road('road_b', [[0, 0.3], [1, 0.3]], { level: 1, style: { width: 16, step: 3 } })
    const { regions } = collectOverlaps({ roads: [a, b] }, view(5))
    expect(regions.length).toBe(1)
    expect(regions[0].area).toBeGreaterThan(0)
  })

  it('空工程 / 非法 view 不崩', () => {
    expect(collectOverlaps(null, view()).regions).toEqual([])
    expect(collectOverlaps({ roads: [] }, view()).regions).toEqual([])
    expect(collectOverlaps({ roads: [road('a', [[0, 0], [1, 0]])] }, { scale: 0 }).regions).toEqual([])
    expect(roadBands(road('a', [[0, 0], [1, 0]]), { scale: 0 }, 2)).toEqual([])
  })
})
