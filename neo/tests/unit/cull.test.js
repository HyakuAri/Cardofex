/**
 * 波次 2 · W2-1 · 视口裁剪单元测试（`l2-scene/cull.js`）
 *
 * 覆盖：1.7× 预渲染视口扩充 / rbush 空间索引缓存命中 / 隐藏项过滤 /
 * 曲线地块外凸手柄不被误裁 / 旋转底图包围盒 / `projectBounds` / 10k 节点裁剪实测。
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { migrate } from '../../src/l0-model/schema.js'
import { CULL_EXPAND, basemapBounds, createSpatialCache, cullBounds, cullProject, projectBounds } from '../../src/l2-scene/cull.js'
import dense10k from '../fixtures/generated/007-dense-10k.json'

function pt(x, y, z = 0) {
  return [x, y, z, x, y, x, y]
}

function makeRoad(id, coords, over = {}) {
  return {
    id,
    points: coords.flatMap(([x, y]) => pt(x, y)),
    closed: false,
    z: 0,
    category: 'primary',
    lanes: { count: 2, divided: false, separator: 0 },
    attach: { start: null, end: null },
    style: { width: 4, step: 3, fill: '#fff', stroke: '#999' },
    styleRanges: [],
    spans: [],
    level: 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: '',
    nameCustom: false,
    ...over,
  }
}

function makeProject(over = {}) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 100, height: 100 },
    roads: [],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'cull-test', created: 0, modified: 0 },
    ...over,
  }
}

describe('cullBounds · 1.7× 预渲染视口', () => {
  it('默认按 1.7× 围绕视口中心扩充并加像素余量', () => {
    // 视口 1000×1000 px @ 100 px/km → 可见范围 [0, 10] × [0, 10] km
    const view = createView({ scale: 100, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 1000 })
    const b = cullBounds(view, { padPx: 0 })
    expect(CULL_EXPAND).toBe(1.7)
    // (1.7 - 1) / 2 × 10 = 3.5 km 边距
    expect(b.minX).toBeCloseTo(-3.5, 9)
    expect(b.maxX).toBeCloseTo(13.5, 9)
    expect(b.minY).toBeCloseTo(-3.5, 9)
    expect(b.maxY).toBeCloseTo(13.5, 9)
  })

  it('padPx 按 scale 折算成世界余量，避免粗路边缘弹出', () => {
    const view = createView({ scale: 100, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 1000 })
    const b = cullBounds(view, { expand: 1, padPx: 50 })
    expect(b.minX).toBeCloseTo(-0.5, 9)
    expect(b.maxX).toBeCloseTo(10.5, 9)
  })
})

describe('cullProject · 裁剪与空间索引', () => {
  const view = createView({ scale: 100, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 1000 })

  it('筛掉视口外与 visible=false 的要素，并保持原始顺序', () => {
    const project = makeProject({
      roads: [
        makeRoad('road_in', [[2, 2], [4, 4]]),
        makeRoad('road_margin', [[12, 5], [13, 5]]), // 落在 1.7× 预渲染边距内（≤13.5）
        makeRoad('road_out', [[30, 30], [32, 32]]), // 视口外
        makeRoad('road_hidden', [[3, 3], [5, 5]], { visible: false }),
      ],
    })
    const res = cullProject(project, view, { padPx: 0 })
    expect(res.roads.map((r) => r.id)).toEqual(['road_in', 'road_margin'])
    expect(res.stats.total).toBe(4)
    expect(res.stats.visible).toBe(2)
    expect(res.stats.hidden).toBe(1)
    expect(res.stats.culled).toBe(1)
  })

  it('曲线地块外凸手柄落在视口内时不会被提前裁掉（D38 控制点凸包口径）', () => {
    // 节点全在 x ∈ [-6, -4]（在 1.7× 视口左界 -3.5 之外），但手柄拉到 x = -1（在视口内）
    const curvedRegion = {
      id: 'region_bulge',
      type: 'green',
      z: -2,
      points: [
        -4, 2, -2, -4, 2, -1, 3,
        -4, 6, -2, -1, 5, -4, 6,
        -6, 6, -2, -6, 6, -6, 6,
        -6, 2, -2, -6, 2, -6, 2,
      ],
      fill: '#CAEEC7',
      opacity: 1,
      visible: true,
      locked: false,
      name: '',
    }
    const project = makeProject({ regions: [curvedRegion] })
    const res = cullProject(project, view, { padPx: 0, forceIndex: true, cache: createSpatialCache() })
    expect(res.regions.map((r) => r.id)).toEqual(['region_bulge'])
  })

  it('旋转底图按旋转后外包框判定可见性', () => {
    const bm = { id: 'bm_1', src: 'data:,', x: 0, y: 0, worldWidth: 4, worldHeight: 2, rotation: 90, visible: true, opacity: 1 }
    const b = basemapBounds(bm)
    // 中心 (2,1)，旋转 90° 后宽 2 高 4 → [1, -1]..[3, 3]
    expect(b.minX).toBeCloseTo(1, 9)
    expect(b.maxX).toBeCloseTo(3, 9)
    expect(b.minY).toBeCloseTo(-1, 9)
    expect(b.maxY).toBeCloseTo(3, 9)
  })

  it('空间索引缓存：同 Project 连续平移/缩放只建一次索引（hits 递增、builds=1）', () => {
    const project = migrate(structuredClone(dense10k))
    const cache = createSpatialCache()
    const v1 = createView({ scale: 200, baseX: 20, baseY: 20, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const v2 = createView({ scale: 200, baseX: 25, baseY: 25, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const r1 = cullProject(project, v1, { cache })
    const r2 = cullProject(project, v2, { cache })
    expect(r1.stats.usedIndex).toBe(true)
    expect(r2.stats.usedIndex).toBe(true)
    expect(cache.stats().builds).toBe(1)
    expect(cache.stats().hits).toBe(1)
    // 局部视口只命中小部分路（1000 条路中大部分被裁掉）
    expect(r1.roads.length).toBeLessThan(project.roads.length)
    expect(r2.stats.ms).toBeLessThan(50)
  })

  it('projectBounds 覆盖道路/地块/POI/文字/底图；空工程返回 null', () => {
    expect(projectBounds(makeProject())).toBeNull()
    const p = makeProject({
      roads: [makeRoad('r1', [[1, 2], [5, 6]])],
      pois: [{ id: 'p1', x: -2, y: 10 }],
      texts: [{ id: 't1', x: 8, y: 0 }],
    })
    const b = projectBounds(p)
    expect(b).toEqual({ minX: -2, minY: 0, maxX: 8, maxY: 10 })
  })
})
