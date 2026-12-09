import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ROAD_CATEGORY,
  LAND_USE_PRESETS,
  RAIL_PRESETS,
  REGION_BASE_TYPES,
  REGION_TYPES,
  ROAD_CATEGORIES,
  PX_PER_M,
  catalogStats,
  defaultLanes,
  defaultStyle,
  railPreset,
  regionSpec,
  roadCategory,
  smartRoadAllowed,
} from '../../src/l0-model/catalog.js'

describe('道路类别', () => {
  it('14 个类别，id 唯一，宽度与最小缩放都是合法数', () => {
    expect(ROAD_CATEGORIES).toHaveLength(14)
    expect(new Set(ROAD_CATEGORIES.map((c) => c.id)).size).toBe(14)
    for (const c of ROAD_CATEGORIES) {
      expect(c.width).toBeGreaterThan(0)
      expect(c.step).toBeGreaterThan(0)
      // 第一条车道含呼吸宽度，所以应当 ≥ 纯车道（step）
      expect(c.width).toBeGreaterThanOrEqual(c.step)
      expect(c.minZoom).toBeGreaterThanOrEqual(0)
      expect(c.minZoom).toBeLessThan(1)
      expect(c.fill).toMatch(/^#[0-9A-F]{6}$/i)
      expect(c.stroke).toMatch(/^#[0-9A-F]{6}$/i)
      expect(typeof c.name).toBe('string')
      // 决策 D12：每个类别都带一份合法的缺省 lanes
      expect(c.lanes.count).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(c.lanes.count)).toBe(true)
      expect(typeof c.lanes.divided).toBe('boolean')
      expect(c.lanes.separator).toBeGreaterThanOrEqual(0)
    }
  })

  it('旧工程的 4 个类别 id 必须还在（旧存档直接引用）', () => {
    const ids = ROAD_CATEGORIES.map((c) => c.id)
    for (const id of ['expressway', 'primary', 'secondary', 'branch']) expect(ids).toContain(id)
  })

  it('roadCategory：查得到用查到的，未知回落 secondary', () => {
    // D12 起 width 是**第一条车道**宽（含呼吸），不再是整条路宽
    expect(roadCategory('expressway').width).toBeCloseTo(3.5, 12)
    expect(roadCategory('expressway').step).toBeCloseTo(3.0, 12)
    expect(roadCategory('secondary')).toEqual(roadCategory(DEFAULT_ROAD_CATEGORY))
    expect(roadCategory('nonsense')).toEqual(roadCategory(DEFAULT_ROAD_CATEGORY))
    expect(roadCategory(undefined).id).toBe(DEFAULT_ROAD_CATEGORY)
  })

  it('D12 · 12.9：总宽 = 第一条车道 + (n−1)×step + 隔离带，且与物理米 × 夸张系数一致', () => {
    // 米是唯一真相，px 由 mToRefPx 换算；这条断言把"物理 → 像素"钉死
    expect(PX_PER_M).toBeCloseTo(1.0, 12) // 0.2 px/m × 5 倍夸张
    for (const c of ROAD_CATEGORIES) {
      const totalPx = c.width + (c.lanes.count - 1) * c.step + (c.lanes.divided ? c.lanes.separator : 0)
      const totalM = c.meters.width + (c.lanes.count - 1) * c.meters.step + (c.lanes.divided ? c.meters.separator : 0)
      expect(totalPx).toBeCloseTo(totalM * PX_PER_M, 12)
      // 物理换算：px = m × PX_PER_M
      expect(c.width).toBeCloseTo(c.meters.width * PX_PER_M, 12)
      expect(c.step).toBeCloseTo(c.meters.step * PX_PER_M, 12)
    }
  })

  it('D12 · 12.9：总宽逐条对表（分离路每条车行道各有一条"第一条车道"）', () => {
    // 分离路的每侧都有自己的呼吸宽度，所以总宽 = cwFor(ceil) + cwFor(floor) + sep
    const cwFor = (n, w, s) => (n <= 0 ? 0 : w + (n - 1) * s)
    const totalOf = (id) => {
      const c = roadCategory(id)
      return c.lanes.divided
        ? cwFor(Math.ceil(c.lanes.count / 2), c.width, c.step) + cwFor(Math.floor(c.lanes.count / 2), c.width, c.step) + c.lanes.separator
        : cwFor(c.lanes.count, c.width, c.step)
    }
    // 旧目录（D12 之前）的总宽：快速路 16 / 主干 14 / 次干 12 / 支路 8 …
    // 新口径下快速路正好还是 16；其余按物理车道宽略变（差异写进 D12 · 12.9 的表）
    expect(totalOf('expressway')).toBeCloseTo(16, 12)
    expect(totalOf('trunk')).toBeCloseTo(15, 12)
    expect(totalOf('primary')).toBeCloseTo(14, 12)
    expect(totalOf('secondary')).toBeCloseTo(6.5, 12)
    expect(totalOf('tertiary')).toBeCloseTo(5.6, 12)
    expect(totalOf('residential')).toBeCloseTo(4.8, 12)
    expect(totalOf('living')).toBeCloseTo(4.0, 12)
    // 层级必须单调：快速路 > 主干 > 次干 > 支路 > 街巷 > 居住区 > 生活性
    const order = ['expressway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'living']
    for (let i = 1; i < order.length; i++) expect(totalOf(order[i - 1])).toBeGreaterThan(totalOf(order[i]))
  })

  it('D12：defaultLanes() / defaultStyle() 都返回拷贝，改它不会污染目录', () => {
    const a = defaultLanes('expressway')
    a.count = 99
    expect(defaultLanes('expressway').count).toBe(4)
    const b = defaultStyle('expressway')
    b.step = 99
    expect(defaultStyle('expressway').step).toBeCloseTo(3.0, 12)
    expect(roadCategory('expressway').lanes.count).toBe(4)
  })
})

describe('断面资格（第 4.7.5 节）', () => {
  it('只有快速路/主干/次干/支路/街巷允许断面', () => {
    for (const id of ['expressway', 'trunk', 'primary', 'secondary', 'tertiary']) {
      expect(smartRoadAllowed(id)).toBe(true)
    }
    for (const id of ['residential', 'living', 'service', 'branch', 'ramp', 'pedestrian']) {
      expect(smartRoadAllowed(id)).toBe(false)
    }
  })

  it('motorway 是 expressway 的同义写法', () => {
    expect(smartRoadAllowed('motorway')).toBe(true)
    expect(smartRoadAllowed('unknown')).toBe(false)
    expect(smartRoadAllowed(undefined)).toBe(false)
  })
})

describe('铁路与用地', () => {
  it('rail 预设三个，air 带虚线', () => {
    expect(Object.keys(RAIL_PRESETS)).toEqual(['rail', 'metro', 'air'])
    expect(RAIL_PRESETS.air.dash).toEqual([12, 8])
    expect(RAIL_PRESETS.rail.dash).toBeNull()
    expect(railPreset('metro').width).toBe(3)
    expect(railPreset('unknown')).toEqual(RAIL_PRESETS.rail)
  })

  it('基础类型 z 递增：land < green < water < 0', () => {
    expect(REGION_TYPES).toEqual(['land', 'green', 'water'])
    expect(REGION_BASE_TYPES.land.z).toBeLessThan(REGION_BASE_TYPES.green.z)
    expect(REGION_BASE_TYPES.green.z).toBeLessThan(REGION_BASE_TYPES.water.z)
    expect(REGION_BASE_TYPES.water.z).toBeLessThan(0)
  })

  it('特殊用地都在陆地之上、道路之下，z 互不相同', () => {
    const zs = Object.values(LAND_USE_PRESETS).map((p) => p.z)
    expect(new Set(zs).size).toBe(zs.length)
    for (const z of zs) {
      expect(z).toBeGreaterThan(REGION_BASE_TYPES.land.z)
      expect(z).toBeLessThan(0)
    }
  })

  it('regionSpec：特殊预设 / 基础类型 / 未知回落', () => {
    const hospital = regionSpec('hospital', 'land')
    expect(hospital.baseType).toBe('land')
    expect(hospital.z).toBe(-2.8)
    expect(hospital.fill).toBe('#FEEEEC')

    expect(regionSpec('water')).toMatchObject({ id: 'water', baseType: 'water', z: -1 })
    expect(regionSpec('green')).toMatchObject({ baseType: 'green' })

    // 未知 preset 但有 type → 用 type
    expect(regionSpec('nonsense', 'green')).toMatchObject({ id: 'green', baseType: 'green' })
    // 全未知 → land
    expect(regionSpec('nonsense', 'nonsense')).toMatchObject({ id: 'land', baseType: 'land' })
    expect(regionSpec(undefined, undefined).baseType).toBe('land')
  })
})

describe('目录自述', () => {
  it('catalogStats：14 + 3 + 3 + 12 = 32（落在 30–40 类的要求内）', () => {
    const stats = catalogStats()
    expect(stats).toEqual({ roads: 14, rails: 3, baseTypes: 3, landUse: 12, total: 32 })
  })
})
