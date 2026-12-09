/**
 * 决策 D12 / D52 · 「一条路多样式（styleRanges）」与分段结构（spans）编辑命令单元测试
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { defaultLanes, defaultStyle } from '../../src/l0-model/catalog.js'
import { migrate } from '../../src/l0-model/schema.js'
import { resolveSegments, resolveStyleAt } from '../../src/l1-style/resolve.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { createStore } from '../../src/l5-store/index.js'
import {
  clearSegmentStyle,
  clearSegmentStyleCommand,
  setSegmentSpan,
  setSegmentSpanCommand,
  setSegmentStyle,
  setSegmentStyleCommand,
  updateRoadStyle,
  updateRoadStyleCommand,
} from '../../src/l5-commands/road-style.js'

const path = (...nodes) => {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

const makeRoad = (id, nodes, category = 'secondary') => ({
  id,
  category,
  style: defaultStyle(category),
  lanes: defaultLanes(category),
  level: 0,
  points: path(...nodes),
})

const view = createView({ scale: 200, baseX: 5, baseY: 5, offsetX: 400, offsetY: 300, width: 800, height: 600 })

describe('一条路多样式（styleRanges）编辑与渲染', () => {
  it('setSegmentStyle：单段覆盖 category 展开样式与分离车道，建场景切出多段且分离段双幅绘制', () => {
    const base = migrate({
      version: 8,
      roads: [makeRoad('road_1', [[0, 5], [3, 5], [6, 5], [9, 5]], 'secondary')],
      regions: [],
      rails: [],
      pois: [],
    })

    // 仅把中间段 @s1 改为快速路（橙色 4 车道分离）
    const p1 = setSegmentStyle(base, 'road_1', [1], { category: 'expressway' })
    const r = p1.roads[0]
    expect(r.styleRanges).toHaveLength(1)
    expect(r.styleRanges[0].from).toBe(1)
    expect(r.styleRanges[0].to).toBe(1)
    expect(r.styleRanges[0].style.fill).toBe('#F9D6A4')
    expect(r.styleRanges[0].style.lanes).toMatchObject({ count: 4, divided: true, separator: 3 })

    // 样式解析切出 3 段：0(白)、1(橙分幅)、2(白)
    const segs = resolveSegments(r)
    expect(segs).toHaveLength(3)
    expect(segs[0].style.fill).toBe('#FFFFFF')
    expect(segs[1].style.fill).toBe('#F9D6A4')
    expect(segs[1].style.lanes.divided).toBe(true)
    expect(segs[2].style.fill).toBe('#FFFFFF')

    // 建场景：中间分离段产出 L/R 两条车行道，首尾各为白色单幅，交界处生成平滑缓冲带（taper）
    const scene = buildScene(p1, view)
    const surfaces = scene.items.filter((i) => i.kind === 'surface')
    expect(surfaces.filter((i) => i.style.fill === '#F9D6A4')).toHaveLength(2)
    expect(surfaces.filter((i) => i.style.fill === '#FFFFFF').length).toBeGreaterThanOrEqual(2)
    expect(scene.items.some((i) => i.key.startsWith('taper-surface:road_1:'))).toBe(true)
  })

  it('相邻段设置同样式自动合并区间；改回基底样式自动清空冗余覆盖；幂等返回原 project', () => {
    const base = migrate({
      version: 8,
      roads: [makeRoad('road_1', [[0, 0], [2, 0], [4, 0], [6, 0], [8, 0]], 'secondary')],
      regions: [],
      rails: [],
      pois: [],
    })

    const p1 = setSegmentStyle(base, 'road_1', [1], { fill: '#FF0000' })
    const p2 = setSegmentStyle(p1, 'road_1', [2], { fill: '#FF0000' })
    expect(p2.roads[0].styleRanges).toEqual([{ from: 1, to: 2, style: { fill: '#FF0000' } }])

    // 重复应用相同 patch 幂等
    expect(setSegmentStyle(p2, 'road_1', [1, 2], { fill: '#FF0000' })).toBe(p2)

    // 改回基底色 #FFFFFF 自动清理冗余区间
    const p3 = setSegmentStyle(p2, 'road_1', [1, 2], { fill: '#FFFFFF' })
    expect(p3.roads[0].styleRanges).toEqual([])
  })

  it('clearSegmentStyle 精准清除局部覆盖，并支持 store 撤销/重做', () => {
    const base = migrate({
      version: 8,
      roads: [makeRoad('road_1', [[0, 0], [2, 0], [4, 0], [6, 0]], 'secondary')],
      regions: [],
      rails: [],
      pois: [],
    })
    const store = createStore({ project: base })
    store.dispatch(setSegmentStyleCommand('road_1', { from: 0, to: 2 }, { fill: '#00AAFF', lanes: { count: 4 } }))
    expect(store.getState().project.roads[0].styleRanges).toHaveLength(1)

    store.dispatch(clearSegmentStyleCommand('road_1', [1]))
    expect(store.getState().project.roads[0].styleRanges).toEqual([
      { from: 0, to: 0, style: { fill: '#00AAFF', lanes: { count: 4 } } },
      { from: 2, to: 2, style: { fill: '#00AAFF', lanes: { count: 4 } } },
    ])

    store.undo()
    expect(store.getState().project.roads[0].styleRanges).toEqual([
      { from: 0, to: 2, style: { fill: '#00AAFF', lanes: { count: 4 } } },
    ])
    expect(resolveStyleAt(store.getState().project.roads[0], 1).fill).toBe('#00AAFF')

    // 全清
    const cleared = clearSegmentStyle(store.getState().project, 'road_1')
    expect(cleared.roads[0].styleRanges).toEqual([])
  })

  it('setSegmentSpan + updateRoadStyle 正常写入并去重合并', () => {
    const base = migrate({
      version: 8,
      roads: [makeRoad('road_1', [[0, 0], [2, 0], [4, 0], [6, 0]], 'secondary')],
      regions: [],
      rails: [],
      pois: [],
    })
    const bridged = setSegmentSpanCommand('road_1', [1], { kind: 'bridge', level: 1 }).apply(base)
    expect(bridged.roads[0].spans).toEqual([{ from: 1, to: 1, kind: 'bridge', level: 1 }])
    // 改回地面自动清理
    const grounded = setSegmentSpan(bridged, 'road_1', [1], { kind: 'ground', level: 0 })
    expect(grounded.roads[0].spans).toEqual([])

    const upgraded = updateRoadStyleCommand('road_1', { category: 'expressway', level: 1 }).apply(base)
    expect(upgraded.roads[0].category).toBe('expressway')
    expect(upgraded.roads[0].style.fill).toBe('#F9D6A4')
    expect(upgraded.roads[0].lanes.divided).toBe(true)
    expect(upgraded.roads[0].level).toBe(1)
    expect(upgraded.roads[0].structure).toBe('bridge')
    expect(updateRoadStyle(upgraded, 'road_1', { category: 'expressway', level: 1 })).toBe(upgraded)
  })
})
