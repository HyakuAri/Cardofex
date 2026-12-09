import { describe, expect, it } from 'vitest'
import { PROJECT_VERSION, createEmptyProject, migrate, projectStats, validate } from '../../src/l0-model/schema.js'
import { migratePoints, styleRangesFromNodeStyles } from '../../src/l0-model/normalize.js'

/** 最小 v7 存档（其余字段由归一化补；不写 texts/styles 以验证缺省） */
function rawMap(over = {}) {
  return { version: 7, roads: [], regions: [], rails: [], pois: [], ...over }
}

const nodeCount = (points) => points.length / 7

describe('createEmptyProject / validate', () => {
  it('新存档是当前版本（v7）且带齐全部数组', () => {
    const p = createEmptyProject({ name: '测试' })
    expect(p.version).toBe(PROJECT_VERSION)
    expect(p.meta).toEqual({ name: '测试', created: 0, modified: 0 })
    for (const key of ['roads', 'regions', 'rails', 'pois', 'texts', 'styles', 'basemaps', 'poiIcons']) {
      expect(p[key]).toEqual([])
    }
    expect(p.crs).toEqual({ type: 'local', scale: 1 })
    expect(p.extent).toEqual({ width: 15, height: 15 })
    expect(validate(p)).toBe(true)
  })

  it('结构校验只放行"能迁移"的存档', () => {
    expect(validate(null)).toBe(false)
    expect(validate({})).toBe(false)
    expect(validate({ version: 0, roads: [], regions: [], rails: [], pois: [] })).toBe(false)
    expect(validate({ version: 7, regions: [], rails: [], pois: [] })).toBe(false) // 缺 roads
    expect(validate({ version: 7, roads: [], regions: [], rails: [], pois: [] })).toBe(true)
  })

  it('版本高于本程序 / 结构无效时明确抛错（不静默）', () => {
    expect(() => migrate({ version: PROJECT_VERSION + 1, roads: [], regions: [], rails: [], pois: [] })).toThrow(/高于本程序/)
    expect(() => migrate({ version: 7 })).toThrow(/结构无效/)
  })

  it('v7 起旧存档不再兼容：v≤6 明确报错（E-5 定稿）', () => {
    for (const version of [1, 3, 5, 6]) {
      expect(() => migrate({ version, roads: [], regions: [], rails: [], pois: [] })).toThrow(/不再支持/)
    }
  })
})

describe('缺省字段归一化（第 4.9.1 节字段映射）', () => {
  it('preset -> category、平铺样式 -> style{}、补 lanes/spans（D12）', () => {
    const map = rawMap({
      roads: [
        {
          id: 'road_1',
          preset: 'primary',
          width: 12,
          fill: '#FBEDC0',
          stroke: '#F7CF91',
          z: 0.5,
          closed: false,
          points: [0, 0, 0, 1, 0, 0],
        },
      ],
    })
    const p = migrate(map)
    const road = p.roads[0]
    expect(road.category).toBe('primary')
    expect(road.style).toEqual({ width: 12, step: 12, fill: '#FBEDC0', stroke: '#F7CF91' })
    expect(road.width).toBeUndefined()
    expect(road.fill).toBeUndefined()
    expect(road.preset).toBeUndefined()
    // D12：`profile` 整个字段已删除（不是置 null）
    expect(road.profile).toBeUndefined()
    // 第 4.9.3 节 / D12 · 12.7：不自动升级 —— 旧数据按「一条带子」迁移，总宽 = style.width
    expect(road.lanes).toEqual({ count: 1, divided: false, separator: 0 })
    expect(road.attach).toEqual({ start: null, end: null })
    expect(road.spans).toEqual([])
    expect(road.styleRanges).toEqual([])
    expect(road.nameCustom).toBe(false)
    expect(road.properties).toEqual({})
    expect(road.level).toBe(0)
    expect(road.structure).toBe('ground')
    // stride 3 -> 7，手柄 = 自身坐标（直线）
    expect(nodeCount(road.points)).toBe(2)
    expect(road.points.slice(3, 7)).toEqual([0, 0, 0, 0])
    // v7 起没有"道路级 z 同步到节点"这一步（v≤6 的迁移分支已删），road.z 原样留着
    expect(road.z).toBe(0.5)
    expect(road.points[2]).toBe(0)
  })

  it('stride 5（单出向手柄）-> 入向 = 自身、出向 = 旧手柄', () => {
    const pts = migratePoints([1, 2, 0, 5, 6])
    expect(pts).toEqual([1, 2, 0, 1, 2, 5, 6])
  })

  it('stride 7 的 NaN 节点整颗丢弃', () => {
    const pts = migratePoints([0, 0, 0, 0, 0, 0, 0, NaN, 0, 0, NaN, 0, NaN, 0])
    expect(nodeCount(pts)).toBe(1)
  })

  it('nodeStyles -> styleRanges：连续相同项合并（第 2.4.5 节）', () => {
    const ranges = styleRangesFromNodeStyles([null, { fill: '#FF0000' }, { fill: '#FF0000' }, null], 4, false)
    expect(ranges).toEqual([{ from: 1, to: 2, style: { fill: '#FF0000' } }])
  })

  it('闭合路的最后一段（n-1 -> 0）也算区间', () => {
    const ranges = styleRangesFromNodeStyles([null, null, { width: 5 }], 3, true)
    expect(ranges).toEqual([{ from: 2, to: 2, style: { width: 5 } }])
  })

  it('nodeStyles 字段被搬走并删除', () => {
    const map = rawMap({
      roads: [
        {
          id: 'road_1',
          preset: 'secondary',
          points: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, 0],
          nodeStyles: [null, { fill: '#FF0000' }, null],
        },
      ],
    })
    const road = migrate(map).roads[0]
    expect(road.nodeStyles).toBeUndefined()
    expect(road.styleRanges).toEqual([{ from: 1, to: 1, style: { fill: '#FF0000' } }])
  })
})

describe('id 归一化（第 10 章坑 15：计数器不许清零）', () => {
  it('重复 id 续号、缺 id 补号，都不碰已有的号', () => {
    const map = rawMap({
      roads: [
        { id: 'road_1', points: [0, 0, 0, 0, 0] },
        { id: 'road_1', points: [1, 0, 0, 1, 0] },
        { points: [2, 0, 0, 2, 0] },
      ],
    })
    const ids = migrate(map).roads.map((r) => r.id)
    expect(ids).toEqual(['road_1', 'road_2', 'road_3'])
  })

  it('跨要素类型的 id 也不许撞', () => {
    const map = rawMap({
      roads: [{ id: 'shared', points: [0, 0, 0, 0, 0] }],
      pois: [{ id: 'shared', x: 1, y: 1 }],
    })
    const p = migrate(map)
    expect(p.roads[0].id).not.toBe(p.pois[0].id)
  })
})

describe('区域（v7：type 唯一权威 / 类型级 Z / 洞与块对齐）', () => {
  it('未知类型回退陆地；z 由 type 推；节点 z 写成类型 z；不写 stroke/closed/preset', () => {
    const map = rawMap({
      regions: [{ id: 'region_1', type: 'bogus', points: [0, 0, 0, 10, 0, 0, 10, 10, 0] }],
    })
    const r = migrate(map).regions[0]
    expect(r.type).toBe('land')
    expect(r.z).toBe(-3)
    // E-5 定稿：这三项已从地块数据格式删除
    expect(r.stroke).toBeUndefined()
    expect(r.closed).toBeUndefined()
    expect(r.preset).toBeUndefined()
    expect(r.fill).toBe('#F1F3F9')
    for (let k = 2; k < r.points.length; k += 7) expect(r.points[k]).toBe(-3)
  })

  it('水域 z = -1；`preset` 不再参与（特殊用地归 POI 批次）', () => {
    const map = rawMap({
      regions: [
        { id: 'region_1', type: 'water', points: [0, 0, 0, 1, 0, 0, 1, 1, 0] },
        // 旧存档里的特殊预设现在只按 type 归一：hospital 这个 preset 被忽略
        { id: 'region_2', type: 'land', preset: 'hospital', points: [0, 0, 0, 2, 0, 0, 2, 2, 0] },
      ],
    })
    const [water, hospital] = migrate(map).regions
    expect(water.z).toBe(-1)
    expect(hospital.type).toBe('land')
    expect(hospital.preset).toBeUndefined()
    expect(hospital.z).toBe(-3)
    expect(hospital.typeIndex).toBeUndefined()
    expect(hospital.fill).toBe('#F1F3F9')
  })

  it('用户覆盖的 fill 保留（不落回类型缺省）', () => {
    const map = rawMap({
      regions: [{ id: 'region_1', type: 'green', fill: '#00FF00', points: [0, 0, 0, 1, 0, 0, 1, 1, 0] }],
    })
    const r = migrate(map).regions[0]
    expect(r.type).toBe('green')
    expect(r.fill).toBe('#00FF00')
  })

  it('洞与 [points, ...pieces] 对齐，且洞节点 z 同步', () => {
    const map = rawMap({
      regions: [
        {
          id: 'region_1',
          type: 'water',
          points: [0, 0, 0, 10, 0, 0, 10, 10, 0],
          pieces: [[0, 0, 0, 1, 0, 0, 1, 1, 0]],
          holes: [[[2, 2, 0, 3, 2, 0, 3, 3, 0]]],
        },
      ],
    })
    const r = migrate(map).regions[0]
    expect(r.pieces.length).toBe(1)
    expect(r.holes.length).toBe(2) // 1 个主块 + 1 个副块
    expect(r.holes[0].length).toBe(1)
    expect(r.holes[1]).toEqual([])
    expect(nodeCount(r.holes[0][0])).toBe(3)
    for (let k = 2; k < r.holes[0][0].length; k += 7) expect(r.holes[0][0][k]).toBe(-1)
  })
})

describe('铁路 / POI / 文字 / 底图', () => {
  it('铁路旧字段 -> style{}，未知预设回退 rail，节点 z 同步', () => {
    const map = rawMap({
      rails: [
        { id: 'rail_1', preset: 'air', width: 3, fill: '#5B8DEF', dashed: true, z: 2, points: [0, 0, 0, 1, 0, 0] },
        { id: 'rail_2', preset: 'maglev', points: [0, 0, 0, 1, 0, 0] },
      ],
    })
    const [air, unknown] = migrate(map).rails
    expect(air.preset).toBe('air')
    expect(air.style.width).toBe(3) // 显式宽度优先，不被第 6.7 节缺省覆盖
    expect(air.style.dash).toEqual([12, 8])
    expect(air.z).toBe(2)
    expect(air.points[2]).toBe(2)
    expect(air.dashed).toBeUndefined()
    expect(unknown.preset).toBe('rail')
    expect(unknown.style).toEqual({ width: 6, fill: '#FFFFFF', stroke: '#111111', dash: null })
  })

  it('POI：内联 SVG 迁移成 poiIcons 引用；未知 custom 引用回退 default', () => {
    const map = rawMap({
      pois: [
        { id: 'poi_1', x: 1, y: 2, icon: '<svg viewBox="0 0 1 1"></svg>', label: '车站' },
        { id: 'poi_2', x: 3, y: 4, icon: 'custom:picon_99' },
      ],
    })
    const p = migrate(map)
    expect(p.poiIcons.length).toBe(1)
    expect(p.poiIcons[0].id).toBe('picon_1')
    expect(p.pois[0].icon).toBe('custom:picon_1')
    expect(p.pois[0].label).toBe('车站')
    expect(p.pois[0].labelCustom).toBe(true)
    expect(p.pois[1].icon).toBe('default')
    expect(p.pois[1].color).toBe('#8A94A6')
  })

  it('文字注记：空文本剔除，其余补默认值', () => {
    const map = rawMap({
      texts: [
        { id: 'text_1', x: 1, y: 2, text: '   ' },
        { id: 'text_2', x: 3.0000004, y: 4, text: ' 城北 ' },
        { id: 'text_3', x: 0, y: 0, text: '公园', align: 'center', size: 0 },
      ],
    })
    const p = migrate(map)
    expect(p.texts.map((t) => t.id)).toEqual(['text_2', 'text_3'])
    expect(p.texts[0].text).toBe('城北')
    expect(p.texts[0].x).toBe(3)
    expect(p.texts[0].size).toBe(28)
    expect(p.texts[0].align).toBe('center')
    expect(p.texts[0].rotation).toBe(0)
    expect(p.texts[0].color).toBe('#3C4658')
    expect(p.texts[1].size).toBe(28) // size<=0 归缺省
  })

  it('旧单图 basemap -> basemaps 数组，并补字段', () => {
    const map = rawMap({ basemap: { src: 'data:image/png;base64,AA', x: 1 } })
    const p = migrate(map)
    expect(p.basemap).toBeUndefined()
    expect(p.basemaps.length).toBe(1)
    expect(p.basemaps[0]).toMatchObject({ x: 1, y: 0, rotation: 0, visible: true, opacity: 1 })
    expect(p.basemaps[0].originalName).toBe('底图')
  })
})

describe('顶层字段与可复现性', () => {
  it('crs.scale 恒为 1（决策 D10 · B1：不让"每图一个比例尺"有两个真相）', () => {
    const p = migrate(rawMap({ crs: { type: 'local', scale: 2.5 } }))
    expect(p.crs).toEqual({ type: 'local', scale: 1 })
    expect(migrate(rawMap({ crs: { scale: -1 } })).crs.scale).toBe(1)
    expect(migrate(rawMap()).crs).toEqual({ type: 'local', scale: 1 })
  })

  it('缺 extent 时按内容包围盒推导', () => {
    const map = rawMap({ roads: [{ id: 'road_1', points: [0, 0, 0, 10, 0, 0] }] })
    const p = migrate(map)
    expect(p.extent.width).toBe(10)
    expect(p.extent.height).toBe(0.000001) // 退化尺寸给 1mm，不允许 0
  })

  it('空地图给 15×15（第 1.1 节最小城市尺度）', () => {
    expect(migrate(rawMap()).extent).toEqual({ width: 15, height: 15 })
  })

  it('meta 缺省不造时间戳（保证迁移可复现）', () => {
    const p = migrate(rawMap())
    expect(p.meta).toEqual({ name: '未命名地图', created: 0, modified: 0 })
  })

  it('就地迁移：返回同一个对象', () => {
    const map = rawMap()
    expect(migrate(map)).toBe(map)
  })

  it('幂等：连续迁移两次结果一致', () => {
    const map = rawMap({
      roads: [{ id: 'road_1', preset: 'secondary', points: [0, 0, 0, 1, 0, 0], nodeStyles: [null, { fill: '#F00' }] }],
      regions: [{ id: 'region_1', type: 'green', points: [0, 0, 0, 1, 0, 0, 1, 1, 0] }],
      pois: [{ id: 'poi_1', x: 1, y: 1, icon: '<svg></svg>' }],
    })
    const once = structuredClone(migrate(map))
    const twice = structuredClone(migrate(map))
    expect(twice).toEqual(once)
  })

  it('projectStats 给出字段级计数', () => {
    const p = migrate(
      rawMap({
        roads: [
          { id: 'road_1', points: [0, 0, 0, 1, 0, 0], closed: true, name: 'A' },
          { id: 'road_2', points: [2, 2, 0] }, // 退化：1 个节点
        ],
        regions: [{ id: 'region_1', type: 'water', points: [0, 0, 0, 1, 0, 0, 1, 1, 0] }],
      }),
    )
    const st = projectStats(p)
    expect(st.version).toBe(PROJECT_VERSION)
    expect(st.roads).toBe(2)
    expect(st.regions).toBe(1)
    expect(st.nodes).toBe(2 + 1 + 3)
    expect(st.closed).toBe(1)
    expect(st.degenerate).toBe(1)
    // D12 替换掉 profileRoads
    expect(st.dividedRoads).toBe(0)
    expect(st.separatorRoads).toBe(0)
    expect(st.laneTotal).toBe(2) // 两条路各 1 条车道
    expect(st.attachedEnds).toBe(0)
    expect(st.regionHoles).toBe(0)
  })
})

describe('路口连接记录（D14 / D20）', () => {
  const base = () => ({
    version: 7,
    roads: [
      { id: 'road_1', points: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0], closed: false },
      { id: 'road_2', points: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1], closed: false },
    ],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    junctions: [
      { id: 'junction_1', level: 0, members: [{ road: 'road_1', node: 0 }, { road: 'road_2', node: 0 }], inserted: [{ road: 'road_1', node: 0, t: 2 }] },
      { id: 'junction_2', level: 0, members: [{ road: 'road_1', node: 0 }], inserted: [] },
    ],
  })

  it('缺 junctions 的存档补空数组；成员 <2 的记录被剔除；t 钳到 [0,1]', () => {
    const raw = base()
    delete raw.junctions
    const migrated = migrate(raw)
    expect(migrated.version).toBe(PROJECT_VERSION)
    expect(migrated.junctions).toEqual([])

    const withJunctions = migrate(base())
    expect(withJunctions.junctions).toHaveLength(1)
    expect(withJunctions.junctions[0].inserted[0].t).toBe(1)
    expect(withJunctions.junctions[0].members).toHaveLength(2)
  })

  it('projectStats 报路口数；createEmptyProject 带空 junctions', () => {
    expect(createEmptyProject().junctions).toEqual([])
    expect(projectStats(migrate(base())).junctions).toBe(1)
  })
})
