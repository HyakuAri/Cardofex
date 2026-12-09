/**
 * 决策 D15.2 · 路口填充与四档取色 + 虚拟节点吸附单元测试
 *
 * 覆盖：
 * - D15.2 四档 tier 唯一权威（catalog.tierOfCategory）；
 * - 分离路十字路口：填满中心透明空洞，且四段层序 junctionCasing < casing < junctionSurface < surface；
 * - T 字路口（5 车道分离撞 2 车道横路）：平角背面不凸出横路远边，高档色赢；
 * - 立交（level 1 桥跨 level 0 地面）：不同 level 零路口面（回归 `junction-proof.html` ④）；
 * - 虚拟节点菱形吸附：findSnapTarget 命中未连接交叉口并产出 type='virtual'，snapDecoration / selectionDecorations 均出菱形；
 * - 钢笔吸附到虚拟交点提交后，在两条交叉路上同时插点并写 3 路 junction。
 */

import { describe, expect, it } from 'vitest'
import { defaultLanes, defaultStyle, tierOfCategory } from '../../src/l0-model/catalog.js'
import { migrate } from '../../src/l0-model/schema.js'
import { createView } from '../../src/l0-geom/view.js'
import { collectJunctionFills } from '../../src/l1-derive/junction-fill.js'
import { buildSceneWithStats } from '../../src/l2-scene/build.js'
import { selectionDecorations, snapDecoration } from '../../src/l2-scene/decorate.js'
import { GROUP } from '../../src/l2-scene/sort.js'
import { virtualEntry } from '../../src/l4-hit/selection.js'
import { findSnapTarget } from '../../src/l4-tools/snap.js'
import { commitDraft } from '../../src/l5-commands/road-draft.js'

const path = (...nodes) => {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

const makeRoad = (id, nodes, over = {}) => {
  const category = over.category ?? 'secondary'
  return {
    id,
    category,
    style: defaultStyle(category),
    lanes: defaultLanes(category),
    level: 0,
    points: path(...nodes),
    ...over,
  }
}

const viewAt = (scale = 200, bx = 5, by = 5) =>
  createView({ scale, baseX: bx, baseY: by, offsetX: 400, offsetY: 300, width: 800, height: 600 })

describe('D15.2 · 路口填充（junction-fill）与四段层序', () => {
  it('catalog.tierOfCategory 严格符合 D15 四档口径', () => {
    expect(tierOfCategory('expressway')).toBe(3)
    expect(tierOfCategory('motorway')).toBe(3)
    expect(tierOfCategory('trunk')).toBe(2)
    expect(tierOfCategory('primary')).toBe(2)
    expect(tierOfCategory('secondary')).toBe(1)
    expect(tierOfCategory('tertiary')).toBe(1)
    expect(tierOfCategory('residential')).toBe(0)
    expect(tierOfCategory('branch')).toBe(0)
  })

  it('分离路十字路口：生成路口面，四段层序严格为 junctionCasing < casing < surface < junctionSurface，且仍压在 level 1 桥之下', () => {
    const project = migrate({
      version: 7,
      roads: [
        makeRoad('road_h', [[0, 5], [5, 5], [10, 5]], { category: 'expressway' }),
        makeRoad('road_v', [[5, 0], [5, 5], [5, 10]], { category: 'secondary' }),
        makeRoad('bridge', [[0, 5, 0.005], [10, 5, 0.005]], { level: 1, category: 'primary' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const { scene, stats } = buildSceneWithStats(project, viewAt(200))
    expect(stats.junctions.emitted).toBe(1)
    expect(GROUP.junctionCasing).toBeLessThan(GROUP.casing)
    expect(GROUP.casing).toBeLessThan(GROUP.surface)
    expect(GROUP.surface).toBeLessThan(GROUP.junctionSurface)

    const idxJC = scene.items.findIndex((i) => i.key.startsWith('junc-casing:'))
    const idxRC = scene.items.findIndex((i) => i.kind === 'casing' && i.z[0] === 0)
    const idxRS = scene.items.findIndex((i) => i.kind === 'surface' && i.z[0] === 0)
    const idxJS = scene.items.findIndex((i) => i.key.startsWith('junc-surface:'))
    const idxBridgeC = scene.items.findIndex((i) => i.kind === 'casing' && i.z[0] === 1)
    expect(idxJC).toBeGreaterThanOrEqual(0)
    expect(idxJC).toBeLessThan(idxRC)
    expect(idxRC).toBeLessThan(idxRS)
    expect(idxRS).toBeLessThan(idxJS)
    expect(idxJS).toBeLessThan(idxBridgeC)
    // 橙色快速路盖住白色次干道
    expect(scene.items[idxJS].style.fill).toBe('#F9D6A4')
  })

  it('同层未共享节点的虚拟交叉口也生成路口填充，跨层虚拟交叉零填充', () => {
    const sameLevel = migrate({
      version: 7,
      roads: [
        makeRoad('r_a', [[0, 5], [10, 5]], { category: 'expressway', level: 0 }),
        makeRoad('r_b', [[5, 0], [5, 10]], { category: 'secondary', level: 0 }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const r1 = collectJunctionFills(sameLevel.roads, viewAt(200))
    expect(r1.junctions).toHaveLength(1)
    expect(r1.junctions[0].virtual).toBe(true)
    expect(r1.junctions[0].fill).toBe('#F9D6A4')
    expect(r1.stats.virtuals).toBe(1)

    const diffLevel = migrate({
      version: 7,
      roads: [
        makeRoad('r_g', [[0, 5], [10, 5]], { category: 'expressway', level: 0 }),
        makeRoad('r_br', [[5, 0, 0.005], [5, 10, 0.005]], { category: 'secondary', level: 1 }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const r2 = collectJunctionFills(diffLevel.roads, viewAt(200))
    expect(r2.junctions).toHaveLength(0)
  })

  it('同层单路五角星自交也生成 5 处路口填充', () => {
    // 5-pointed star vertices on radius 4 around (5,5)
    const star = []
    for (let k = 0; k < 5; k++) {
      const ang = -Math.PI / 2 + (k * 4 * Math.PI) / 5
      star.push([5 + 4 * Math.cos(ang), 5 + 4 * Math.sin(ang)])
    }
    const project = migrate({
      version: 7,
      roads: [makeRoad('star', star, { category: 'expressway', closed: true })],
      regions: [],
      rails: [],
      pois: [],
    })
    const { junctions } = collectJunctionFills(project.roads, viewAt(200))
    expect(junctions).toHaveLength(5)
    expect(junctions.every((j) => j.fill === '#F9D6A4' && j.armCount === 4)).toBe(true)
  })

  it('T 字路口（快速路撞支路）：高档快速路取色胜出，且平角背面不凸出横路远边', () => {
    const project = migrate({
      version: 7,
      roads: [
        makeRoad('stem', [[2, 5], [5, 5]], { category: 'expressway' }),
        makeRoad('bar', [[5, 2], [5, 5], [5, 8]], { category: 'secondary' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const view = viewAt(200)
    const { junctions } = collectJunctionFills(project.roads, view)
    expect(junctions).toHaveLength(1)
    expect(junctions[0].tier).toBe(3)
    expect(junctions[0].fill).toBe('#F9D6A4')

    // bar 在 x=5，总宽 6.5 px @20% → 半宽 3.25 / 200 = 0.01625 km；背面（+x）不应明显凸出 x = 5 + 0.01625
    let maxX = -Infinity
    const ring = junctions[0].surfaceRing
    for (let k = 0; k < ring.length; k += 7) maxX = Math.max(maxX, ring[k])
    expect(maxX).toBeLessThanOrEqual(5.025)
  })

  it('跨层立交（桥 level 1 跨地面 level 0）：零路口面（D15.3 #3）', () => {
    const project = migrate({
      version: 7,
      roads: [
        makeRoad('ground', [[0, 5], [5, 5], [10, 5]], { level: 0, category: 'expressway' }),
        makeRoad('bridge', [[5, 0, 0.005], [5, 5, 0.005], [5, 10, 0.005]], { level: 1, category: 'expressway' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const { junctions } = collectJunctionFills(project.roads, viewAt(200))
    expect(junctions).toHaveLength(0)
  })
})

describe('虚拟节点菱形吸附 + 选中菱形 + 钢笔吸附建 3 路路口', () => {
  const project = migrate({
    version: 7,
    roads: [
      makeRoad('road_1', [[0, 5], [10, 5]]),
      makeRoad('road_2', [[5, 0], [5, 10]]),
    ],
    regions: [],
    rails: [],
    pois: [],
  })
  const view = viewAt(200, 5, 5) // (5,5) 对应屏幕 (400, 300)

  it('findSnapTarget 在 8px 内优先吸附同 level 虚拟交点，snapDecoration 输出菱形', () => {
    const snap = findSnapTarget(project, view, { x: 405, y: 303 })
    expect(snap).toBeTruthy()
    expect(snap.type).toBe('virtual')
    expect(snap.x).toBeCloseTo(5, 5)
    expect(snap.y).toBeCloseTo(5, 5)
    expect(snap.members).toHaveLength(2)

    const items = snapDecoration(snap, view)
    expect(items.some((i) => i.key === 'deco:virtual' && i.geometry.points.length === 28)).toBe(true)
  })

  it('选中虚拟节点时 selectionDecorations 输出蓝色菱形', () => {
    const sel = { level: 'sub', entries: [virtualEntry('road', 'road_1', 0.5, 0)], active: null }
    const items = selectionDecorations(project, sel, view)
    expect(items.some((i) => i.key.includes('@v') && i.geometry.points.length === 28)).toBe(true)
  })

  it('钢笔起/终点吸附虚拟交点并提交 → 在两条交叉路上各插 1 点并建 3 路 junction', () => {
    const snap = findSnapTarget(project, view, { x: 400, y: 300 })
    const next = commitDraft(project, {
      points: path([5, 5], [7, 7]),
      snaps: [
        { type: 'virtual', road: snap.road, segment: snap.segment, t: snap.t, members: snap.members },
        null,
      ],
    })
    expect(next.roads).toHaveLength(3)
    expect(next.roads[0].points.length / 7).toBe(3)
    expect(next.roads[1].points.length / 7).toBe(3)
    expect(next.junctions).toHaveLength(1)
    expect(next.junctions[0].members).toHaveLength(3)
  })
})
