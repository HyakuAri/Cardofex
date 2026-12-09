import { describe, expect, it } from 'vitest'
import { migrate, PROJECT_VERSION, projectStats, validate } from '../../src/l0-model/schema.js'
import { buildDenseProject, DENSE_SPECS } from '../fixtures/generate.mjs'

import empty from '../fixtures/001-empty.json'
import singleRoad from '../fixtures/002-single-road.json'
import crossroad from '../fixtures/003-crossroad.json'
import roundabout from '../fixtures/004-roundabout.json'
import bridge from '../fixtures/005-bridge-over-road.json'

const FIXTURES = {
  '001-empty': empty,
  '002-single-road': singleRoad,
  '003-crossroad': crossroad,
  '004-roundabout': roundabout,
  '005-bridge-over-road': bridge,
}

const STRIDE = 7

/** 节点坐标键集合（6 位小数，避开浮点噪音） */
function nodeKeys(points) {
  const set = new Set()
  for (let k = 0; k + 1 < points.length; k += STRIDE) set.add(`${points[k].toFixed(6)},${points[k + 1].toFixed(6)}`)
  return set
}

function sharedNodeCount(a, b) {
  const kb = nodeKeys(b)
  let n = 0
  for (const key of nodeKeys(a)) if (kb.has(key)) n += 1
  return n
}

const load = (name) => migrate(structuredClone(FIXTURES[name]))

describe('黄金样本 001–005：格式契约', () => {
  it.each(Object.keys(FIXTURES))('%s 能通过校验并迁移成当前版本', (name) => {
    const raw = structuredClone(FIXTURES[name])
    expect(validate(raw)).toBe(true)
    const p = migrate(raw)
    expect(p.version).toBe(PROJECT_VERSION)
    expect(validate(p)).toBe(true)
    for (const key of ['roads', 'regions', 'rails', 'pois', 'texts', 'styles', 'basemaps', 'poiIcons', 'junctions']) {
      expect(Array.isArray(p[key])).toBe(true)
    }
  })

  it.each(Object.keys(FIXTURES))('%s 的节点数组都是 stride 7 且坐标为 1mm 精度', (name) => {
    const p = load(name)
    const check = (points) => {
      expect(points.length % STRIDE).toBe(0)
      for (const v of points) expect(Math.round(v * 1e6) / 1e6).toBe(v)
    }
    for (const r of p.roads) check(r.points)
    for (const r of p.rails) check(r.points)
    for (const r of p.regions) {
      check(r.points)
      for (const piece of r.pieces ?? []) check(piece)
      for (const rings of r.holes ?? []) for (const hole of rings) check(hole)
    }
  })

  it.each(Object.keys(FIXTURES))('%s 的 id 唯一', (name) => {
    const p = load(name)
    const ids = [...p.roads, ...p.regions, ...p.rails, ...p.pois, ...p.texts].map((o) => o.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('001 empty：边界', () => {
  it('零要素，统计全零，不抛错', () => {
    const p = load('001-empty')
    const st = projectStats(p)
    expect(st.roads).toBe(0)
    expect(st.nodes).toBe(0)
    expect(st.regions).toBe(0)
    expect(p.extent).toEqual({ width: 15, height: 15 })
  })
})

describe('002 single-road：最小渲染', () => {
  it('一条路 3 个节点，样式原样保留', () => {
    const p = load('002-single-road')
    expect(p.roads.length).toBe(1)
    const road = p.roads[0]
    expect(road.points.length / STRIDE).toBe(3)
    expect(road.style).toEqual({ width: 8, step: 8, fill: '#FFFFFF', stroke: '#BBC3BF' })
    // D12：profile 字段已删除；旧样本按「一条带子」迁移，总宽仍等于 style.width
    expect(road.profile).toBeUndefined()
    expect(road.lanes).toEqual({ count: 1, divided: false, separator: 0 })
    // D12 · 12.2：step = 每多一条车道的增量；旧数据缺省与 width 等宽（总数 = count × width）
    expect(road.style.step).toBe(8)
    expect(projectStats(p).nodes).toBe(3)
  })
})

describe('003 crossroad：路口融合', () => {
  it('两条路恰好共享 1 个节点（5,5）', () => {
    const p = load('003-crossroad')
    const [a, b] = p.roads
    expect(sharedNodeCount(a.points, b.points)).toBe(1)
    expect(nodeKeys(a.points).has('5.000000,5.000000')).toBe(true)
  })
})

describe('004 roundabout：圆 + 端帽', () => {
  it('环岛闭合、4 个节点都在半径 0.8 km 上', () => {
    const p = load('004-roundabout')
    const ring = p.roads.find((r) => r.id === 'road_ring')
    expect(ring.closed).toBe(true)
    expect(ring.points.length / STRIDE).toBe(4)
    for (let k = 0; k < ring.points.length; k += STRIDE) {
      const d = Math.hypot(ring.points[k] - 5, ring.points[k + 1] - 5)
      expect(Math.abs(d - 0.8)).toBeLessThan(1e-6)
    }
  })

  it('4 条接入各与环岛共享 1 个节点', () => {
    const p = load('004-roundabout')
    const ring = p.roads.find((r) => r.id === 'road_ring')
    const approaches = p.roads.filter((r) => r.id !== 'road_ring')
    expect(approaches.length).toBe(4)
    for (const road of approaches) expect(sharedNodeCount(ring.points, road.points)).toBe(1)
  })

  it('环岛节点带切线手柄（真曲线，不是折线近似）', () => {
    const ring = load('004-roundabout').roads.find((r) => r.id === 'road_ring')
    for (let k = 0; k < ring.points.length; k += STRIDE) {
      const hasIn = ring.points[k + 3] !== ring.points[k] || ring.points[k + 4] !== ring.points[k + 1]
      const hasOut = ring.points[k + 5] !== ring.points[k] || ring.points[k + 6] !== ring.points[k + 1]
      expect(hasIn && hasOut).toBe(true)
    }
  })

  it('环岛的**曲线本身**在半径 0.8 上（采样贝塞尔，而不是只看节点）', () => {
    // 只看节点半径会漏掉"手柄方向错"这类 bug：节点都在圆上，曲线却凹进去。
    // 所以这里真的把每段三次贝塞尔采样出来验半径。
    const ring = load('004-roundabout').roads.find((r) => r.id === 'road_ring')
    const n = ring.points.length / STRIDE
    const at = (i, t) => {
      const p0 = [ring.points[(i % n) * STRIDE], ring.points[(i % n) * STRIDE + 1]]
      const c1 = [ring.points[(i % n) * STRIDE + 5], ring.points[(i % n) * STRIDE + 6]]
      const j = (i + 1) % n
      const c2 = [ring.points[j * STRIDE + 3], ring.points[j * STRIDE + 4]]
      const p1 = [ring.points[j * STRIDE], ring.points[j * STRIDE + 1]]
      const u = 1 - t
      return {
        x: u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0],
        y: u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1],
      }
    }
    let worst = 0
    for (let i = 0; i < n; i++) {
      for (const t of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        const p = at(i, t)
        worst = Math.max(worst, Math.abs(Math.hypot(p.x - 5, p.y - 5) - 0.8))
      }
    }
    // 四段三次贝塞尔拟合圆的经典误差量级 ~2.7e-4 × r；留到 5e-4 km（0.5 m）足够严格
    expect(worst).toBeLessThan(5e-4)
  })
})

describe('005 bridge-over-road：跨层遮挡', () => {
  it('桥 z=+5m，地面路 z=0，结构区段落库', () => {
    const p = load('005-bridge-over-road')
    const ground = p.roads.find((r) => r.id === 'road_ground')
    const bridgeRoad = p.roads.find((r) => r.id === 'road_bridge')
    expect(ground.points[2]).toBe(0)
    expect(bridgeRoad.points[2]).toBe(0.005)
    expect(bridgeRoad.z).toBe(0.005)
    expect(bridgeRoad.structure).toBe('bridge')
    expect(bridgeRoad.level).toBe(1)
    expect(bridgeRoad.spans).toEqual([{ from: 0, to: 1, kind: 'bridge', level: 1 }])
  })

  it('两路在 (5,5) 交叉（几何上重叠，靠 z 分层）', () => {
    const p = load('005-bridge-over-road')
    const [ground, bridgeRoad] = p.roads
    expect(sharedNodeCount(ground.points, bridgeRoad.points)).toBe(0) // 不共享节点：桥是独立要素
    const b = bridgeRoad.points
    const g = ground.points
    expect(b[0]).toBe(5)
    expect(g[0]).toBe(1)
  })
})

describe('006/007 规模样本：确定性生成', () => {
  it('006 规格 = 100 路 × 10 节点', () => {
    const p = buildDenseProject(DENSE_SPECS['006'])
    expect(p.roads.length).toBe(100)
    expect(p.roads[0].points.length / STRIDE).toBe(10)
    expect(projectStats(p).nodes).toBe(1000)
  })

  it('同 seed 必得同一份数据（性能与回归数字可比）', () => {
    const a = buildDenseProject({ roads: 8, nodesPerRoad: 4, seed: 42, extent: 10 })
    const b = buildDenseProject({ roads: 8, nodesPerRoad: 4, seed: 42, extent: 10 })
    expect(b).toEqual(a)
    const c = buildDenseProject({ roads: 8, nodesPerRoad: 4, seed: 43, extent: 10 })
    expect(c).not.toEqual(a)
  })

  it('生成的样本能直接迁移（当前版本幂等）', () => {
    const p = buildDenseProject({ roads: 4, nodesPerRoad: 3, seed: 7, extent: 5 })
    const before = structuredClone(p)
    expect(migrate(p)).toEqual(before)
  })
})
