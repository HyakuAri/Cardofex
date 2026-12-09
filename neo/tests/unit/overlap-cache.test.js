/**
 * 波次 2 · W2-4a · 跨层重叠区动态缓存单元测试（`l2-scene/overlap-cache.js`）
 *
 * 验证：
 * - 单层地图绝不触发 loader（保持主包与合法路径 0 clipper）；
 * - 跨层地图（005 桥跨地面 / D5 段级 spans）触发按需加载、缓存命中、onReady 通知；
 * - buildSceneWithStats 消费缓存结果并上报 stats.overlaps。
 */

import { describe, expect, it, vi } from 'vitest'
import { migrate } from '../../src/l0-model/schema.js'
import { createView } from '../../src/l0-geom/view.js'
import { buildSceneWithStats } from '../../src/l2-scene/build.js'
import { createOverlapCache, expandRoadsBySpanLevel, hasMultiLevelRoads } from '../../src/l2-scene/overlap-cache.js'
import crossroad from '../fixtures/003-crossroad.json'
import bridge from '../fixtures/005-bridge-over-road.json'

const viewAt = (scale = 200) => createView({ scale, baseX: 5, baseY: 5, offsetX: 300, offsetY: 200, width: 600, height: 400 })

describe('l2-scene/overlap-cache · 按需加载与 D5 spans 切片', () => {
  it('单层地图（003 十字）：同步返回空，绝不调用 loader（0 clipper）', () => {
    const project = migrate(structuredClone(crossroad))
    const loader = vi.fn(() => import('../../src/l1-derive/overlap.js'))
    const cache = createOverlapCache({ loader })

    expect(hasMultiLevelRoads(project.roads)).toBe(false)
    const out = cache.get(project, viewAt(200))
    expect(out.ready).toBe(true)
    expect(out.regions).toEqual([])
    expect(out.promise).toBeNull()
    expect(loader).not.toHaveBeenCalled()
    expect(cache.stats().loaded).toBe(false)
  })

  it('跨层地图（005 立体交叉）：动态加载一次 → 产出重叠区 → 回调 onReady → 同缩放命中缓存', async () => {
    const project = migrate(structuredClone(bridge))
    const loader = vi.fn(() => import('../../src/l1-derive/overlap.js'))
    const onReady = vi.fn()
    const cache = createOverlapCache({ loader, onReady })

    expect(hasMultiLevelRoads(project.roads)).toBe(true)
    const first = cache.get(project, viewAt(200))
    expect(first.ready).toBe(false)
    expect(first.promise).toBeTruthy()
    await first.promise

    expect(loader).toHaveBeenCalledTimes(1)
    expect(onReady).toHaveBeenCalledTimes(1)

    // 同工程、同缩放桶（或轻微平移）同步命中缓存
    const second = cache.get(project, createView({ scale: 202, baseX: 6, baseY: 5, offsetX: 300, offsetY: 200, width: 600, height: 400 }))
    expect(second.ready).toBe(true)
    expect(second.regions.length).toBe(1)
    expect(second.regions[0].upperId).toBe('road_bridge')
    expect(second.regions[0].lowerId).toBe('road_ground')
    expect(cache.stats().hits).toBe(1)

    const built = buildSceneWithStats(project, viewAt(200), { overlaps: second.regions })
    expect(built.stats.overlaps.regions).toBe(1)
    expect(built.stats.overlaps.area).toBeGreaterThan(0)
  })

  it('D5 段级 spans：单条路上仅中间段是桥（level 1）也能识别跨层并算出重叠区', async () => {
    const project = migrate({
      version: 7,
      roads: [
        {
          id: 'road_ground',
          category: 'secondary',
          level: 0,
          points: [
            3, 0, 0, 3, 0, 3, 0,
            3, 6, 0, 3, 6, 3, 6,
          ],
        },
        {
          id: 'road_span_bridge',
          category: 'primary',
          level: 0,
          points: [
            0, 3, 0, 0, 3, 0, 3,
            2, 3, 0, 2, 3, 2, 3,
            4, 3, 0.005, 4, 3, 4, 3,
            6, 3, 0, 6, 3, 6, 3,
          ],
          spans: [{ from: 1, to: 1, kind: 'bridge', level: 1 }],
        },
      ],
      regions: [],
      rails: [],
      pois: [],
    })

    expect(hasMultiLevelRoads(project.roads)).toBe(true)
    const expanded = expandRoadsBySpanLevel(project.roads)
    expect(expanded.some((r) => r.level === 1 && r.id.startsWith('road_span_bridge'))).toBe(true)

    const cache = createOverlapCache()
    const first = cache.get(project, viewAt(200))
    await first.promise
    const second = cache.get(project, viewAt(200))
    expect(second.regions.length).toBe(1)
    expect(second.regions[0].upperLevel).toBe(1)
    expect(second.regions[0].lowerLevel).toBe(0)
  })
})
