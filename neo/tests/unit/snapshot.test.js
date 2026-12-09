import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LIMIT,
  DEFAULT_MAX_BYTES,
  canRedo,
  canUndo,
  createHistory,
  estimateProjectBytes,
  historyStats,
  push,
  redo,
  undo,
} from '../../src/l0-history/snapshot.js'

/** [x,y,z,ix,iy,ox,oy] → stride 7 */
function nodes(list) {
  return list.flat()
}

/** 一份最小工程（两条路共享同一个 roads 数组） */
function makeProject(name) {
  return {
    version: 7,
    roads: [
      { id: 'road_1', points: nodes([[0, 0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 1, 0]]), spans: [], styleRanges: [] },
      { id: 'road_2', points: nodes([[0, 1, 0, 0, 1, 0, 1], [1, 1, 0, 1, 1, 1, 1]]), spans: [], styleRanges: [] },
    ],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    basemaps: [],
    poiIcons: [],
    meta: { name, created: 0, modified: 0 },
  }
}

/** 只改一条路（模拟命令：纯函数返回新对象，其余共享） */
function withMovedRoad(project) {
  const roads = [...project.roads]
  roads[0] = { ...roads[0], points: nodes([[0, 0, 0, 0, 0, 0, 0], [9, 0, 0, 9, 0, 9, 0]]) }
  return { ...project, roads }
}

describe('基本的撤销 / 重做', () => {
  it('push → undo → redo 回到正确对象', () => {
    const p0 = makeProject('a')
    const p1 = withMovedRoad(p0)
    let h = createHistory(p0)
    expect(canUndo(h)).toBe(false)
    h = push(h, p1)
    expect(h.present).toBe(p1)
    expect(canUndo(h)).toBe(true)

    const back = undo(h)
    expect(back.project).toBe(p0)
    expect(back.history.present).toBe(p0)
    expect(canRedo(back.history)).toBe(true)

    const again = redo(back.history)
    expect(again.project).toBe(p1)
    expect(again.history.present).toBe(p1)
    expect(canRedo(again.history)).toBe(false)
  })

  it('新的一步清空 redo', () => {
    let h = createHistory(makeProject('a'))
    const p1 = withMovedRoad(makeProject('a'))
    h = push(h, p1)
    h = undo(h).history
    expect(canRedo(h)).toBe(true)
    const p2 = withMovedRoad(p1)
    h = push(h, p2)
    expect(canRedo(h)).toBe(false)
    expect(h.present).toBe(p2)
  })

  it('空历史 undo / redo 返回 null', () => {
    const h = createHistory(makeProject('a'))
    expect(undo(h)).toBeNull()
    expect(redo(h)).toBeNull()
  })

  it('不修改传入的 history（纯函数）', () => {
    const h = createHistory(makeProject('a'))
    const p1 = withMovedRoad(makeProject('a'))
    const snapshot = { past: h.past.length, present: h.present }
    push(h, p1)
    expect(h.past.length).toBe(snapshot.past)
    expect(h.present).toBe(snapshot.present)
  })
})

describe('结构共享（决策 D6）', () => {
  it('没改的部分共享同一份对象，undo 拿回的是原引用', () => {
    const p0 = makeProject('a')
    const p1 = withMovedRoad(p0)
    const h = push(createHistory(p0), p1)
    // 只换了 roads[0]，roads[1] 与 regions 数组还是同一份
    expect(p1.roads[1]).toBe(p0.roads[1])
    expect(p1.regions).toBe(p0.regions)
    expect(undo(h).project).toBe(p0)
  })

  it('估算字节：随节点数增长，空的/坏的工程给 0 起步', () => {
    const small = estimateProjectBytes(makeProject('a'))
    const big = { ...makeProject('a'), roads: [{ ...makeProject('a').roads[0], points: new Array(7 * 100).fill(0) }] }
    expect(small).toBeGreaterThan(0)
    expect(estimateProjectBytes(big)).toBeGreaterThan(small)
    expect(estimateProjectBytes(null)).toBe(0)
  })
})

describe('上限（步数 100 / 内存 256MB）', () => {
  it('默认上限来自决策 D6', () => {
    const h = createHistory(makeProject('a'))
    expect(h.limit).toBe(DEFAULT_LIMIT)
    expect(h.maxBytes).toBe(DEFAULT_MAX_BYTES)
  })

  it('步数上限：丢最老的', () => {
    let h = createHistory(makeProject('a'), { limit: 3 })
    let p = makeProject('a')
    for (let i = 1; i <= 6; i++) {
      p = { ...p, meta: { ...p.meta, name: `p${i}` } }
      h = push(h, p)
    }
    expect(h.past).toHaveLength(3)
    // 还能撤销 3 步，第 4 步撤不动
    expect(undo(undo(undo(h).history).history)).not.toBeNull()
    const threeBack = undo(undo(undo(h).history).history)
    expect(undo(threeBack.history)).toBeNull()
  })

  it('内存上限：超了就丢最老的，但至少留 1 步', () => {
    const p0 = makeProject('a')
    const tiny = estimateProjectBytes(p0)
    let h = createHistory(p0, { maxBytes: tiny * 2, limit: 100 })
    let p = p0
    for (let i = 0; i < 5; i++) {
      p = withMovedRoad(p)
      h = push(h, p)
    }
    expect(h.past.length).toBeGreaterThanOrEqual(1)
    expect(h.bytes.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(h.maxBytes)
  })
})

describe('历史自述', () => {
  it('historyStats：步数 / 字节 / 上限', () => {
    let h = createHistory(makeProject('a'))
    const stats0 = historyStats(h)
    expect(stats0.steps).toBe(0)
    expect(stats0.redoSteps).toBe(0)
    expect(stats0.presentBytes).toBeGreaterThan(0)

    h = push(h, withMovedRoad(makeProject('a')))
    const stats1 = historyStats(h)
    expect(stats1.steps).toBe(1)
    expect(stats1.bytes).toBeGreaterThan(0)
    expect(stats1.limit).toBe(DEFAULT_LIMIT)
  })
})
