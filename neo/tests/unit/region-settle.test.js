/**
 * E-5 组 2 · 合法化的挂载层（`withRegionSettle`；D48 拍板 1 / D49）
 *
 * 这一层只有四条契约，每条都在这里守着：
 * 1. **任何** 改环几何的 dispatch / 事务提交都会被检一次（不用逐个工具挂）；
 * 2. 合法形状 **一个字节都不改**（不加载 clipper、不多落历史步）；
 * 3. 非法形状 = **两步历史**：原命令 1 步 + 修形状 1 步 → `Ctrl+Z` 先回麻花、再回操作前；
 * 4. **事务中不拆块**（拖动过程每帧 dispatch），只在提交之后。
 *
 * 大部分用例注入假的 `legalize`（流程与历史口径不依赖 clipper）；最后一组用**真的**
 * `legalizeRegion` 跑一遍完整链路（含动态 `import('clipper-lib')`）。
 */

import { describe, expect, it, vi } from 'vitest'
import { createStore } from '../../src/l5-store/index.js'
import { ringToNodes } from '../../src/l0-geom/polygon.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { withRegionSettle } from '../../src/l5-commands/region-settle.js'

function box(minX, minY, maxX, maxY) {
  return ringToNodes([
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ])
}

/** 蝴蝶结（自交） */
function bowtie() {
  return ringToNodes([
    [0, 0],
    [2, 2],
    [2, 0],
    [0, 2],
  ])
}

function makeProject(points) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 20, height: 20 },
    roads: [],
    regions: [{ id: 'region_1', type: 'land', z: -3, points, fill: '#EEEEEE', opacity: 1, visible: true, locked: false, name: '' }],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'settle', created: 0, modified: 0 },
  }
}

/** 一次"结构编辑"（改环的节点数组；换新对象 → 身份比较能看出被改过） */
function setPoints(points) {
  return {
    id: 'test.set-points',
    label: '测试：改环',
    apply: (project) => ({
      ...project,
      regions: project.regions.map((region) => (region.id === 'region_1' ? { ...region, points } : region)),
    }),
  }
}

/** 假的合法化结果：拆成两块（1×1 + 1×1） */
function fakeLegalize(stats = {}) {
  return async () => ({
    changed: true,
    reason: null,
    parts: { points: box(0, 0, 1, 1), pieces: [box(2, 2, 3, 3)] },
    stats: { blocksBefore: 1, blocksAfter: 2, holesBefore: 0, holesAfter: 0, areaBefore: 1, areaAfter: 2, curves: 0, ...stats },
  })
}

const regionOf = (store) => store.getState().project.regions.find((region) => region.id === 'region_1')

describe('withRegionSettle · 合法形状一个字节都不改', () => {
  it('合法 dispatch：只落 1 步历史、不调 legalize、没有 pieces', async () => {
    const legalize = vi.fn(fakeLegalize())
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), {
      legalize,
    })
    store.dispatch(setPoints(box(1, 1, 5, 5)))
    await store.settle.flush()
    expect(store.storeStats().pushed).toBe(1)
    expect(legalize).not.toHaveBeenCalled()
    expect(regionOf(store).pieces).toBeUndefined()
    expect(nodeCount(regionOf(store).points)).toBe(4)
  })

  it('withRegionSettle 需要一个 store（防御）', () => {
    expect(() => withRegionSettle(null)).toThrow(TypeError)
  })
})

describe('withRegionSettle · 非法形状 = 2 步历史（先回麻花，再回操作前）', () => {
  it('拖成蝴蝶结 → 自动拆两块；Ctrl+Z 一次回麻花、两次回操作前', async () => {
    const notices = []
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), {
      legalize: fakeLegalize(),
      onNotice: (text) => notices.push(text),
    })
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    expect(store.storeStats().pushed).toBe(2) // 原命令 + 修形状
    expect(regionOf(store).pieces).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatch(/已自动拆成 2 块/)
    expect(notices[0]).toMatch(/Ctrl\+Z 可回退/)
    expect(store.settle.stats().last.at(-1)).toMatchObject({ id: 'region_1', reason: 'self-intersect', changed: true })

    const undo1 = store.undo()
    expect(undo1.ok).toBe(true)
    expect(regionOf(store).pieces).toBeUndefined() // 回到麻花
    expect(nodeCount(regionOf(store).points)).toBe(4)

    const undo2 = store.undo()
    expect(undo2.ok).toBe(true)
    expect(regionOf(store).points).toEqual(box(0, 0, 4, 4)) // 回到操作前（4×4 方块）
  })

  it('事务（拖动）中不拆块，提交之后才拆', async () => {
    const legalize = vi.fn(fakeLegalize())
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), {
      legalize,
    })
    store.beginTransaction('drag')
    store.dispatch(setPoints(bowtie()))
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    expect(legalize).not.toHaveBeenCalled() // 拖动中：一次都不拆
    expect(store.storeStats().pushed).toBe(0)

    const committed = store.commitTransaction()
    expect(committed.committed).toBe(true)
    await store.settle.flush()
    expect(legalize).toHaveBeenCalledTimes(1)
    expect(store.storeStats().pushed).toBe(2) // 事务 1 步 + 修形状 1 步
    expect(regionOf(store).pieces).toHaveLength(1)
  })

  it('clipper 还没回来用户又改了 → 重排一次再落库（不会丢形状）', async () => {
    let calls = 0
    let store = null
    const legalize = vi.fn(async () => {
      calls += 1
      if (calls === 1) {
        // 模拟"clipper 正在加载时用户又拖了一下"——**仍然是非法形状**（麻花拖得更歪）
        store.dispatch(setPoints(bowtie()))
      }
      return {
        changed: true,
        reason: null,
        parts: { points: box(0, 0, 1, 1) },
        stats: { blocksBefore: 1, blocksAfter: 1, holesBefore: 0, holesAfter: 0, areaBefore: 4, areaAfter: 1, curves: 0 },
      }
    })
    store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), { legalize })
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    expect(calls).toBeGreaterThanOrEqual(2) // 第一次作废（项目已变）→ 重排后落库
    expect(regionOf(store).points).toEqual(box(0, 0, 1, 1))
    expect(store.settle.stats().attempts.region_1).toBeGreaterThanOrEqual(2)
    expect(store.storeStats().pushed).toBe(3) // 两次编辑 + 修形状
  })

  it('期间用户把它改合法了 → 放弃，不覆盖用户的最新形状', async () => {
    let calls = 0
    let store = null
    const legalize = vi.fn(async () => {
      calls += 1
      if (calls === 1) store.dispatch(setPoints(box(2, 2, 6, 6))) // 用户改回合法形状
      return {
        changed: true,
        reason: null,
        parts: { points: box(0, 0, 1, 1) },
        stats: { blocksBefore: 1, blocksAfter: 1, holesBefore: 0, holesAfter: 0, areaBefore: 4, areaAfter: 1, curves: 0 },
      }
    })
    store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), { legalize })
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    expect(calls).toBe(1)
    expect(regionOf(store).points).toEqual(box(2, 2, 6, 6)) // 用户最新形状原样保留
    expect(store.storeStats().pushed).toBe(2) // 两次编辑，修形状那步没有落
  })

  it('不会无限重试：拆不动就放弃（最多 MAX_ATTEMPTS 次）', async () => {
    let calls = 0
    const legalize = vi.fn(async () => {
      calls += 1
      return { changed: false, reason: 'area', parts: null, stats: null }
    })
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), { legalize })
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    expect(calls).toBe(1) // 拆不动 → 不重试
    expect(store.settle.stats().last.at(-1)).toMatchObject({ changed: false, why: 'area' })
    expect(nodeCount(regionOf(store).points)).toBe(4) // 原样保留
  })

  it('修成功之后计数清零：同一块地可以反复被修（不会用满 3 次就罢工）', async () => {
    const legalize = vi.fn(fakeLegalize())
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }), { legalize })
    for (let i = 0; i < 5; i++) {
      store.dispatch(setPoints(bowtie()))
      await store.settle.flush()
      expect(regionOf(store).pieces).toHaveLength(1)
      store.undo() // 回到麻花
      store.undo() // 回到 4×4 方块
    }
    expect(legalize).toHaveBeenCalledTimes(5)
  })
})

describe('withRegionSettle · 真 clipper 链路（动态 import）', () => {
  it('蝴蝶结走完整链路：2 块、面积 2、Ctrl+Z 两次回原地', async () => {
    const store = withRegionSettle(createStore({ project: makeProject(box(0, 0, 4, 4)), storage: null }))
    store.dispatch(setPoints(bowtie()))
    await store.settle.flush()
    const region = regionOf(store)
    expect(region.pieces).toHaveLength(1)
    expect(nodeCount(region.points)).toBe(3)
    expect(nodeCount(region.pieces[0])).toBe(3)
    expect(store.storeStats().pushed).toBe(2)
    const entry = store.settle.stats().last.at(-1)
    expect(entry.areaAfter).toBeCloseTo(2, 3)

    store.undo()
    expect(regionOf(store).pieces).toBeUndefined()
    store.undo()
    expect(regionOf(store).points).toEqual(box(0, 0, 4, 4))
  })
})
