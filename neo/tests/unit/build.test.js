/**
 * 波次 2 · W2-2 · 正式 Scene 构建器单元测试（`l2-scene/build.js`）
 *
 * 覆盖：
 * - 黄金样本 001–005 全管线（buildScene → Canvas 2D / SVG 零跳过）；
 * - 端帽压制（004 环岛接入路共享端 butt、自由端 round；单段混合端帽按端拆分）；
 * - spans 段级 level 切段（同条路一部分地面、一部分高架）；
 * - styleRanges 区间样式与车道覆盖；
 * - LOD 分级滞回 + 密图简化（007-dense-10k）；
 * - D13 沿路路名标注（nameCustom=true 出 text+polyline）；
 * - 规则 4 阶段耗时 stats 可观测。
 */

import { describe, expect, it } from 'vitest'
import { migrate } from '../../src/l0-model/schema.js'
import { createView } from '../../src/l0-geom/view.js'
import { createLodPicker } from '../../src/l1-lod/pick.js'
import { createSpatialCache, projectBounds } from '../../src/l2-scene/cull.js'
import { buildScene, buildSceneWithStats } from '../../src/l2-scene/build.js'
import { EDGE_REF_PX, edgeWidth, scaledWidth } from '../../src/l1-style/width.js'
import { createCanvasBackend } from '../../src/l3-backend/canvas.js'
import { sceneToSvg } from '../../src/l3-backend/svg.js'

import empty from '../fixtures/001-empty.json'
import singleRoad from '../fixtures/002-single-road.json'
import crossroad from '../fixtures/003-crossroad.json'
import roundabout from '../fixtures/004-roundabout.json'
import bridge from '../fixtures/005-bridge-over-road.json'
import dense10k from '../fixtures/generated/007-dense-10k.json'

const FIXTURES = {
  '001-empty': empty,
  '002-single-road': singleRoad,
  '003-crossroad': crossroad,
  '004-roundabout': roundabout,
  '005-bridge-over-road': bridge,
}

const load = (name) => migrate(structuredClone(FIXTURES[name]))
const view10 = (over = {}) => createView({ scale: 100, baseX: 5, baseY: 5, offsetX: 300, offsetY: 200, width: 600, height: 400, ...over })

function createFakeCanvas() {
  const ctx = new Proxy(
    {},
    {
      get(target, prop) {
        if (prop in target) return target[prop]
        if (typeof prop === 'symbol') return undefined
        return () => undefined
      },
    },
  )
  return { width: 0, height: 0, style: {}, ctx, getContext: () => ctx }
}

describe('buildScene · 001–005 黄金样本与跨后端闭环', () => {
  it.each(Object.keys(FIXTURES))('%s 经正式 buildScene 后可无损落到 Canvas 与 SVG 两个后端', (name) => {
    const project = load(name)
    const { scene, stats } = buildSceneWithStats(project, view10())
    const canvasStats = createCanvasBackend({ canvas: createFakeCanvas() }).render(scene)
    const svgOut = sceneToSvg(scene)
    expect(canvasStats.skipped).toBe(0)
    expect(canvasStats.items).toBe(scene.items.length)
    expect(svgOut.svg).toContain('<svg')
    expect(stats.totalMs).toBeGreaterThanOrEqual(0)
    expect(stats.items).toBe(scene.items.length)
  })

  it('005 立体交叉：桥整条（casing + surface）严格画在地面路之后，且带上语义 group', () => {
    const scene = buildScene(load('005-bridge-over-road'), view10())
    const keys = scene.items.map((i) => i.key)
    const gCasing = keys.indexOf('casing:road_ground:0')
    const gSurface = keys.indexOf('surface:road_ground:0')
    const bCasing = keys.indexOf('casing:road_bridge:0')
    const bSurface = keys.indexOf('surface:road_bridge:0')
    expect(gCasing).toBeLessThan(gSurface)
    expect(bCasing).toBeGreaterThan(gSurface)
    expect(bSurface).toBeGreaterThan(bCasing)
    expect(scene.items[gCasing].group).toBe('ground-casing')
    expect(scene.items[bSurface].group).toBe('bridge-surface')
  })

  it('004 环岛：4 条接入路与环岛共享的一端被压制为 butt，自由外端保持 round（坑 7）', () => {
    const { scene, stats } = buildSceneWithStats(load('004-roundabout'), view10())
    expect(stats.caps.butt).toBe(4)
    expect(stats.caps.round).toBe(4)
    // 每条接入路两端帽不同 → 拆成 :a / :b 两段，一端 butt 一端 round
    const eastSurfaces = scene.items.filter((i) => i.kind === 'surface' && i.key.startsWith('surface:road_e:'))
    expect(eastSurfaces).toHaveLength(2)
    expect(eastSurfaces.map((i) => i.style.lineCap).sort()).toEqual(['butt', 'round'])
    // 环岛本身闭合且为 bezier
    const ring = scene.items.find((i) => i.key === 'casing:road_ring:0')
    expect(ring.geometry.closed).toBe(true)
    expect(ring.geometry.type).toBe('bezier')
  })

  it('002 单路与 D4 宽度：casing = 路面宽 + 2 × edge，edge 只随缩放变且钳制在 [0.25, 4]', () => {
    const view = view10()
    const scene = buildScene(load('002-single-road'), view)
    expect(scene.items.map((i) => i.key)).toEqual(['casing:road_1:0', 'surface:road_1:0'])
    const [casing, surface] = scene.items
    const surfacePx = scaledWidth(8, view)
    expect(surfacePx).toBeCloseTo(8 * Math.SQRT1_2, 10)
    expect(surface.style.width).toBeCloseTo(surfacePx, 10)
    expect(edgeWidth(view)).toBeCloseTo(EDGE_REF_PX * Math.SQRT1_2, 10)
    expect(casing.style.width).toBeCloseTo(surfacePx + 2 * edgeWidth(view), 10)
    expect(casing.style.lineCap).toBe('round')
    expect(edgeWidth({ scale: 1 })).toBe(0.25)
    expect(edgeWidth({ scale: 200 })).toBeCloseTo(EDGE_REF_PX, 12)
    expect(edgeWidth({ scale: 1000 })).toBe(4)
  })

  it('003 十字 + 区域（洞/副块）+ 铁路 dash + POI icon + projectBounds', () => {
    const cross = buildScene(load('003-crossroad'), view10())
    expect(cross.items.filter((i) => i.kind === 'casing')).toHaveLength(2)
    expect(cross.items.filter((i) => i.kind === 'surface')).toHaveLength(2)

    const p = migrate({
      version: 7,
      roads: [],
      regions: [
        {
          id: 'region_1',
          type: 'water',
          points: [0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0],
          pieces: [[5, 5, 0, 6, 5, 0, 6, 6, 0]],
          holes: [[[1, 1, 0, 2, 1, 0, 2, 2, 0]]],
        },
      ],
      rails: [{ id: 'rail_1', preset: 'air', z: 0, points: [0, 0, 0, 2, 0, 0] }],
      pois: [{ id: 'poi_1', x: 3, y: 4, icon: 'default' }],
    })
    const scene = buildScene(p, view10({ baseX: 3, baseY: 3 }))
    const area = scene.items.find((i) => i.kind === 'area')
    expect(area.style.stroke).toBe('none')
    expect(area.style.fill).toBe('#A1DAF3')
    expect(area.geometry.closed).toBe(true)
    expect(area.geometry.subpaths).toHaveLength(2)

    const rail = scene.items.find((i) => i.key === 'surface:rail_1:0')
    expect(rail.style.dash).toEqual([12, 8])

    const poi = scene.items.find((i) => i.key === 'icon:poi_1')
    expect(poi.geometry).toEqual({ type: 'point', points: [3, 4], closed: false })

    const b = projectBounds(load('004-roundabout'))
    expect(b.minX).toBeCloseTo(1, 6)
    expect(b.maxX).toBeCloseTo(9, 6)
    expect(b.minY).toBeCloseTo(1, 6)
    expect(b.maxY).toBeCloseTo(9, 6)
    expect(projectBounds(load('001-empty'))).toBeNull()
  })
})

describe('buildScene · 段级 spans × styleRanges × 路名 × LOD', () => {
  it('spans 段级 level 切段：同条路第 1 段走桥层（level 1），两端走地面（level 0）', () => {
    const p = migrate({
      version: 7,
      roads: [
        {
          id: 'road_span',
          category: 'primary',
          level: 0,
          points: [
            0, 0, 0, 0, 0, 0, 0,
            2, 0, 0, 2, 0, 2, 0,
            4, 0, 0.005, 4, 0, 4, 0,
            6, 0, 0, 6, 0, 6, 0,
          ],
          spans: [{ from: 1, to: 1, kind: 'bridge', level: 1 }],
        },
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const scene = buildScene(p, view10({ baseX: 3, baseY: 0 }))
    const surfaces = scene.items.filter((i) => i.kind === 'surface')
    const groundItems = surfaces.filter((i) => i.z[0] === 0)
    const bridgeItems = surfaces.filter((i) => i.z[0] === 1)
    expect(groundItems.length).toBeGreaterThanOrEqual(2)
    expect(bridgeItems).toHaveLength(1)
    expect(bridgeItems[0].group).toBe('bridge-surface')
    expect(bridgeItems[0].style.lineCap).toBe('butt')
    // 桥段严格排在全部地面段之后
    const lastGround = surfaces.findLastIndex((i) => i.z[0] === 0)
    const firstBridge = surfaces.findIndex((i) => i.z[0] === 1)
    expect(firstBridge).toBeGreaterThan(lastGround)
  })

  it('styleRanges 区间样式覆盖：不同区间按各自颜色与车道宽出独立 DrawItem', () => {
    const p = migrate({
      version: 7,
      roads: [
        {
          id: 'road_sr',
          category: 'secondary',
          style: { width: 4, step: 3, fill: '#FFFFFF', stroke: '#999999' },
          lanes: { count: 2, divided: false, separator: 0 },
          points: [
            0, 0, 0, 0, 0, 0, 0,
            3, 0, 0, 3, 0, 3, 0,
            6, 0, 0, 6, 0, 6, 0,
          ],
          styleRanges: [{ from: 1, to: 1, style: { fill: '#FFE082', lanes: { count: 4 } } }],
        },
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const scene = buildScene(p, view10({ scale: 200, baseX: 3, baseY: 0 }))
    const surfaces = scene.items.filter((i) => i.kind === 'surface')
    const white = surfaces.filter((i) => i.style.fill === '#FFFFFF')
    const yellow = surfaces.filter((i) => i.style.fill === '#FFE082')
    expect(white.length).toBeGreaterThanOrEqual(1)
    expect(yellow.length).toBeGreaterThanOrEqual(1)
    expect(yellow[0].style.width).toBeGreaterThan(white[0].style.width)
    expect(scene.items.some((i) => i.key.startsWith('taper-surface:road_sr:'))).toBe(true)
  })

  it('D13 路名：nameCustom=true 的可见路产出 text+polyline 项并归入 road-labels 组', () => {
    const p = migrate({
      version: 7,
      roads: [
        {
          id: 'road_named',
          category: 'primary',
          name: '中山大道',
          nameCustom: true,
          points: [
            0, 0, 0, 0, 0, 0, 0,
            5, 0, 0, 5, 0, 5, 0,
          ],
        },
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const { scene, stats } = buildSceneWithStats(p, view10({ scale: 200, baseX: 2.5, baseY: 0 }))
    const labels = scene.items.filter((i) => i.kind === 'text')
    expect(labels.length).toBeGreaterThanOrEqual(1)
    expect(labels[0].text).toBe('中山大道')
    expect(labels[0].geometry.type).toBe('polyline')
    expect(labels[0].group).toBe('road-labels')
    expect(stats.labels.placed).toBe(labels.length)
  })

  it('总览短路只留首尾，保留远控制柄、分块边界和全精度数据', () => {
    const project = load('002-single-road')
    const road = project.roads[0]
    const geometry = (lod = true) => buildScene(project, view10({ scale: 5 }), {
      lod,
      lodPicker: { pickAll: () => ({ level: 4, byRoad: new Map([[road.id, 4]]) }) },
    }).items.find(item => item.kind === 'surface').geometry
    const path = n => Array.from({ length: n }, (_, i) => {
      const x = i / (n - 1)
      return [x, 0, 0, x - 0.005, 0, x + 0.005, 0]
    }).flat()
    road.points = path(50)
    expect(geometry().points).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0])
    expect(geometry(false).points).toHaveLength(350)
    road.points[6] = 12
    expect(geometry().points.length).toBeGreaterThan(14)
    road.points = path(2049)
    expect(geometry().points).toHaveLength(21)
  })

  it('高密路径缩小视角触发 LOD（L2 展平 + DP 简化成 polyline，节点显著下降）', () => {
    // 100 节点、5 km 正弦曲线 → 节点密度 0.05 km/node；@20 px/km → pxPerNode ≈ 1.0 → L2
    const pts = []
    for (let i = 0; i < 100; i++) {
      const x = (i / 99) * 5
      const y = Math.sin(x * 2) * 0.2
      pts.push(x, y, 0, x, y, x, y)
    }
    const p = migrate({
      version: 7,
      roads: [{ id: 'road_dense', category: 'primary', points: pts }],
      regions: [],
      rails: [],
      pois: [],
    })
    const { scene } = buildSceneWithStats(p, createView({ scale: 20, baseX: 2.5, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600 }))
    expect(scene.lodLevel).toBeGreaterThanOrEqual(2)
    const surf = scene.items.find((i) => i.kind === 'surface')
    expect(surf.geometry.type).toBe('polyline')
    expect(surf.geometry.points.length / 7).toBeLessThan(100)
  })

  it('密图（007-dense-10k）空间索引裁剪 + 稳态构建耗时可控，同输入 key 稳定', () => {
    const project = migrate(structuredClone(dense10k))
    const cache = createSpatialCache()
    const picker = createLodPicker()
    const localView = createView({ scale: 200, baseX: 20, baseY: 20, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const r1 = buildSceneWithStats(project, localView, { spatialCache: cache, lodPicker: picker })
    const r2 = buildSceneWithStats(project, localView, { spatialCache: cache, lodPicker: picker })
    expect(r2.stats.cull.usedIndex).toBe(true)
    expect(r2.stats.cull.visible).toBeLessThan(project.roads.length)
    expect(r2.stats.totalMs).toBeLessThan(100)
    expect(r1.scene.key).toBe(r2.scene.key)
  })
})
