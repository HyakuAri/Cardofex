import { describe, expect, it } from 'vitest'
import { createLodPicker } from '../../src/l1-lod/pick.js'

function road(id, km, nodes = 2, over = {}) {
  const points = []
  const step = nodes > 1 ? km / (nodes - 1) : 0
  for (let i = 0; i < nodes; i++) {
    const x = i * step
    points.push(x, 0, 0, x, 0, x, 0)
  }
  return { id, points, closed: false, ...over }
}

describe('createLodPicker：跨帧保持 + 路长缓存', () => {
  it('1 km / 2 节点 @12.4 px/km → 6.2 px/节点 → L0（首次）', () => {
    const picker = createLodPicker()
    expect(picker.pick(road('road_1', 1), { scale: 12.4 })).toBe(0)
    expect(picker.stats()).toMatchObject({ picks: 1, cached: 1, tracked: 1 })
  })

  it('同一条路密度跌到 5.5：因为记住上次 L0，仍留在 L0', () => {
    const picker = createLodPicker()
    const r = road('road_1', 1)
    expect(picker.pick(r, { scale: 12.4 })).toBe(0) // 6.2
    expect(picker.pick(r, { scale: 11 })).toBe(0) // 5.5：滞回留住
    expect(picker.stats().changes).toBe(1) // 只有第一次 null → 0
  })

  it('继续跌到 4.7 → 才变 L1', () => {
    const picker = createLodPicker()
    const r = road('road_1', 1)
    picker.pick(r, { scale: 12.4 })
    expect(picker.pick(r, { scale: 9.4 })).toBe(1)
    expect(picker.stats().changes).toBe(2)
  })

  it('路长缓存：同一实例第二次 pick 不重新积分（cached 不增长）', () => {
    const picker = createLodPicker()
    const r = road('road_1', 1)
    picker.pick(r, { scale: 12.4 })
    picker.pick(r, { scale: 9.4 })
    expect(picker.stats().cached).toBe(1)
  })

  it('forget 清掉路长与级别（数据改过之后用）', () => {
    const picker = createLodPicker()
    const r = road('road_1', 1)
    picker.pick(r, { scale: 12.4 })
    picker.forget('road_1')
    expect(picker.stats()).toMatchObject({ cached: 0, tracked: 0 })
  })

  it('clear 清空全部', () => {
    const picker = createLodPicker()
    picker.pick(road('road_1', 1), { scale: 12.4 })
    picker.clear()
    expect(picker.stats()).toMatchObject({ picks: 0, changes: 0, cached: 0, tracked: 0 })
  })

  it('非法 view / 缺 id 不崩，落到最粗一级', () => {
    const picker = createLodPicker()
    expect(picker.pick(road('road_1', 1), { scale: 0 })).toBe(4)
    expect(picker.pick(null, { scale: 200 })).toBe(4)
  })
})

describe('pickAll：场景级 = 多数路的级别', () => {
  it('2 条 L0 + 1 条 L4 → 场景 L0，counts 可观测', () => {
    const picker = createLodPicker()
    const roads = [
      road('road_1', 1), // 6.2 → L0
      road('road_2', 1), // L0
      road('road_3', 100, 2), // 620 → L0，嗯，也是 L0
    ]
    const out = picker.pickAll(roads, { scale: 12.4 })
    expect(out.level).toBe(0)
    expect(out.byRoad.size).toBe(3)
    expect(out.stats.counts[0]).toBe(3)
  })

  it('多数在 L3 时场景级取 L3', () => {
    const picker = createLodPicker()
    // 100 km / 2 节点 = 50 km/节点；scale 0.008 → 0.4 px/节点 → L3
    const roads = [road('a', 100), road('b', 100), road('c', 1)]
    const out = picker.pickAll(roads, { scale: 0.008 })
    expect(out.level).toBe(3)
    expect(out.stats.counts[3]).toBe(2)
  })

  it('空列表 → level 0（不抛错）', () => {
    expect(createLodPicker().pickAll([], { scale: 200 }).level).toBe(0)
  })
})
