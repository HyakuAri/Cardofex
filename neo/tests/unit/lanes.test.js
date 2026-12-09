import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LANES,
  LANE_MAX_REF_PX,
  LANE_MIN_REF_PX,
  cleanLanesOverride,
  normalizeAttach,
  normalizeLanes,
} from '../../src/l0-model/normalize.js'

const codes = (r) => r.warnings

describe('normalizeLanes：常规输入', () => {
  it('缺省 = 一条带子、不分离、无隔离带（迁移期口径）', () => {
    expect(normalizeLanes(undefined)).toEqual({ ...DEFAULT_LANES, warnings: [] })
    expect(normalizeLanes(null)).toEqual({ ...DEFAULT_LANES, warnings: [] })
    expect(DEFAULT_LANES).toEqual({ count: 1, divided: false, separator: 0 })
  })

  it('合法的分离路原样保留', () => {
    const r = normalizeLanes({ count: 4, divided: true, separator: 3 }, { width: 3.25 })
    expect(r).toMatchObject({ count: 4, divided: true, separator: 3 })
    expect(codes(r)).toEqual([])
  })

  it('双向单车道（count=2, 不分隔）合法 —— 最常见的城市支路', () => {
    const r = normalizeLanes({ count: 2, divided: false, separator: 0 }, { width: 4 })
    expect(r).toMatchObject({ count: 2, divided: false, separator: 0 })
    expect(codes(r)).toEqual([])
  })
})

describe('normalizeLanes：钳制（D12 · 12.5）', () => {
  it('count < 1 / 非整数 → 1', () => {
    expect(normalizeLanes({ count: 0 }).count).toBe(1)
    expect(normalizeLanes({ count: -3 }).count).toBe(1)
    expect(normalizeLanes({ count: 1.7 }).count).toBe(1)
    expect(codes(normalizeLanes({ count: 0 }))).toContain('lanesCountClamped')
  })

  it('divided 但 count < 2 → 强制 2（否则右车行道零宽）', () => {
    const r = normalizeLanes({ count: 1, divided: true, separator: 2 }, { width: 3.5 })
    expect(r.count).toBe(2)
    expect(codes(r)).toContain('lanesCountForcedTwo')
  })

  it('不分隔却写了隔离带 → 忽略 + 告警（没有东西可隔）', () => {
    const r = normalizeLanes({ count: 2, divided: false, separator: 3 }, { width: 4 })
    expect(r.separator).toBe(0)
    expect(codes(r)).toContain('lanesSeparatorIgnored')
  })

  it('负隔离带 → 0', () => {
    const r = normalizeLanes({ count: 4, divided: true, separator: -5 }, { width: 3 })
    expect(r.separator).toBe(0)
    expect(codes(r)).toContain('lanesSeparatorClamped')
  })
})

describe('normalizeLanes：极端输入（用户要的"现实里不可能但允许"）', () => {
  it('隔离带 1e6 被夹到"两条车行道之和"——车行道不会被背景色盖掉', () => {
    const width = 3.5
    const r = normalizeLanes({ count: 2, divided: true, separator: 1e6 }, { width })
    // cwL = cwR = 1 × 3.5 → 上限 7
    expect(r.separator).toBe(7)
    expect(codes(r)).toContain('lanesSeparatorCapped')
    // 保底：两条车行道各 3.5，隔离带 7 → 总宽 14，不会出现"路消失"
    expect(r.count * width).toBe(7)
  })

  it('隔离带比车道还宽（但未超上限）→ 只告警，不改画法', () => {
    const r = normalizeLanes({ count: 8, divided: true, separator: 10 }, { width: 2 })
    // cwL = cwR = 4 × 2 = 8，上限 16，10 不超上限
    expect(r.separator).toBe(10)
    expect(codes(r)).toContain('lanesSeparatorWiderThanLane')
    expect(codes(r)).not.toContain('lanesSeparatorCapped')
  })

  it('width 极小 / 极大都不让上限失控', () => {
    const tiny = normalizeLanes({ count: 2, divided: true, separator: 1e9 }, { width: 1e-9 })
    // width 被夹到 LANE_MIN_REF_PX → 上限 = 2 × 0.6
    expect(tiny.separator).toBeCloseTo(2 * LANE_MIN_REF_PX, 12)

    const huge = normalizeLanes({ count: 2, divided: true, separator: 1e9 }, { width: 1e9 })
    // width 被夹到 LANE_MAX_REF_PX → 上限 = 2 × 64
    expect(huge.separator).toBeCloseTo(2 * LANE_MAX_REF_PX, 12)
  })

  it('count 巨大：不失精、不抛错', () => {
    const r = normalizeLanes({ count: 1e9, divided: true, separator: 2 }, { width: 3 })
    expect(r.count).toBe(1e9)
    expect(Number.isFinite(r.separator)).toBe(true)
  })

  it('脏数据不会抛错：字符串 / 数组 / 布尔都收敛成合法值', () => {
    for (const raw of ['x', [], true, 42, { count: 'abc', divided: 'yes', separator: {} }]) {
      const r = normalizeLanes(raw, { width: 3 })
      expect(Number.isInteger(r.count)).toBe(true)
      expect(r.count).toBeGreaterThanOrEqual(1)
      expect(typeof r.divided).toBe('boolean')
      expect(r.separator).toBeGreaterThanOrEqual(0)
    }
  })

  it('告警码同时计入 stats（规则 4：可观测）', () => {
    const seen = []
    const stats = { count: (k) => seen.push(k) }
    normalizeLanes({ count: 1, divided: true, separator: 2 }, { width: 3, stats })
    expect(seen).toContain('lanesCountForcedTwo')
  })
})

describe('cleanLanesOverride：区间样式的部分覆盖', () => {
  it('只保留用户写了的字段', () => {
    expect(cleanLanesOverride({ count: 4 })).toEqual({ count: 4 })
    expect(cleanLanesOverride({ separator: 0 })).toEqual({ separator: 0 })
    expect(cleanLanesOverride({ divided: false })).toEqual({ divided: false })
    expect(cleanLanesOverride({ count: 4, divided: true, separator: 3 })).toEqual({ count: 4, divided: true, separator: 3 })
  })

  it('空 / 非法 → null（不制造空对象）', () => {
    expect(cleanLanesOverride(null)).toBeNull()
    expect(cleanLanesOverride({})).toBeNull()
    expect(cleanLanesOverride({ count: 'x' })).toBeNull()
    expect(cleanLanesOverride({ count: 0 })).toBeNull()
    expect(cleanLanesOverride({ separator: -1 })).toBeNull()
  })
})

describe('normalizeAttach（D12 · 12.6）', () => {
  it('缺省两端 null', () => {
    expect(normalizeAttach(undefined)).toEqual({ start: null, end: null })
    expect(normalizeAttach({})).toEqual({ start: null, end: null })
  })

  it('合法值保留；缺 road / side 非法的一端丢弃', () => {
    expect(normalizeAttach({ start: { road: 'road_5', side: 'L' }, end: { road: 'road_5', side: 'R' } })).toEqual({
      start: { road: 'road_5', side: 'L' },
      end: { road: 'road_5', side: 'R' },
    })
    expect(normalizeAttach({ start: { road: 'road_5', side: 'X' } })).toEqual({ start: null, end: null })
    expect(normalizeAttach({ end: { side: 'L' } })).toEqual({ start: null, end: null })
  })

  it('悬空引用（road 不存在）**不算错**：保留原样，渲染时按"无 attach"处理', () => {
    expect(normalizeAttach({ end: { road: 'road_gone', side: 'R' } }).end).toEqual({ road: 'road_gone', side: 'R' })
  })
})
