import { describe, expect, it } from 'vitest'
import {
  LABEL_DEFAULTS,
  angleWindowOk,
  collectRoadLabels,
  labelRoadId,
  uprightPath,
} from '../../src/l1-layout/road-label.js'

/* ── 测试夹具 ───────────────────────────────────────────────── */

/** stride 7 节点数组（z 与手柄都填 0 / 自身坐标） */
function path(...pairs) {
  const out = []
  for (const [x, y] of pairs) out.push(x, y, 0, x, y, x, y)
  return out
}

function makeView(over = {}) {
  return { scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1200, height: 600, dpr: 1, ...over }
}

function makeRoad(over = {}) {
  return {
    id: 'road_1',
    points: path([0, 0.5], [4, 0.5]),
    closed: false,
    z: 0,
    category: 'secondary',
    style: { width: 3.5, step: 3, fill: '#fff', stroke: '#bbb' },
    lanes: { count: 2, divided: false, separator: 0 },
    attach: { start: null, end: null },
    styleRanges: [],
    spans: [],
    level: 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: '中山路',
    nameCustom: true,
    ...over,
  }
}

/** 3 个字 × 10 px = 30 px（所有用例都用这个确定性测器） */
const measureText = (text) => Array.from(text).length * 10

function collect(roads, view, options = {}) {
  return collectRoadLabels({ roads }, view, { measureText, ...options })
}

/* ── 测试 ───────────────────────────────────────────────────── */

describe('默认参数（D13 · 13.4）', () => {
  it('间距 360 px / 重复 180 px / 角度 22.5° / 字号 17 px', () => {
    expect(LABEL_DEFAULTS.spacingPx).toBe(360)
    expect(LABEL_DEFAULTS.repeatPx).toBe(180)
    expect(LABEL_DEFAULTS.maxAngleDeg).toBe(22.5)
    expect(LABEL_DEFAULTS.fontSize).toBe(17)
    expect(LABEL_DEFAULTS.minZoom).toBe(0.05)
  })
})

describe('长路：沿可见段重复（不是整条中点）', () => {
  it('4 km 直路 → 2 个标签，锚点间距 = spacing / scale', () => {
    const { items, stats } = collect([makeRoad()], makeView())
    expect(stats.placed).toBe(2)
    expect(items).toHaveLength(2)
    const first = items[0].geometry.points
    const second = items[1].geometry.points
    // 每条标签的几何是"正好一个标签长"的折线，首点 = 锚点 − 半个标签
    const dx = second[0] - first[0]
    expect(dx).toBeCloseTo(360 / 200, 9) // 1.8 km
    expect(items[0].text).toBe('中山路')
    expect(items[0].geometry.type).toBe('polyline')
  })

  it('标签长度按 measureText 走：文字更长 → 仍是同一套间距（不被挤成 0）', () => {
    const longName = makeRoad({ name: '很长很长的道路名字' })
    const { items } = collect([longName], makeView())
    expect(items.length).toBeGreaterThan(0)
    // 每个字的节点都是 stride 7
    expect(items[0].geometry.points.length % 7).toBe(0)
  })
})

describe('短路：兜底中点（D13 · 13.2 第 7 条）', () => {
  it('0.2 km 路在 100% 缩放下只有 1 个标签，落在线段中点', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const road = makeRoad({ points: path([0.4, 0.5], [0.6, 0.5]) })
    const { items, stats } = collect([road], view)
    expect(stats.placed).toBe(1)
    const pts = items[0].geometry.points
    const last = pts.length - 7
    expect((pts[0] + pts[last]) / 2).toBeCloseTo(0.5, 9)
  })
})

describe('过滤：不显示的路不产生标签', () => {
  it('nameCustom=false / visible=false / 空名字 / 视口外', () => {
    const view = makeView()
    expect(collect([makeRoad({ nameCustom: false })], view).items).toHaveLength(0)
    expect(collect([makeRoad({ visible: false })], view).items).toHaveLength(0)
    expect(collect([makeRoad({ name: '' })], view).items).toHaveLength(0)
    expect(collect([makeRoad({ name: '   ' })], view).items).toHaveLength(0)
    const outside = makeRoad({ points: path([10, 10], [11, 10]) })
    expect(collect([outside], view).items).toHaveLength(0)
  })

  it('低于类别 minZoom 不标；选中时例外（6.12 缩放门槛）', () => {
    const view = makeView({ scale: 50, width: 1000, height: 1000 }) // zoom 0.05
    const road = makeRoad({
      category: 'tertiary', // minZoom 0.1
      points: path([0, 0.5], [2, 0.5]),
    })
    expect(collect([road], view).items).toHaveLength(0)
    expect(collect([road], view, { selectedIds: ['road_1'] }).items).toHaveLength(1)
  })

  it('名称不是字符串 / 缺省 → 跳过（不抛错）', () => {
    expect(collect([makeRoad({ name: null })], makeView()).items).toHaveLength(0)
    expect(collect([makeRoad({ name: 42 })], makeView()).items).toHaveLength(0)
  })
})

describe('可正读：左向路反几何、不反文字', () => {
  it('从右往左画的路，标签几何首点 x < 末点 x，text 保持原样', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const road = makeRoad({ points: path([0.9, 0.5], [0.1, 0.5]) })
    const { items } = collect([road], view)
    expect(items.length).toBeGreaterThan(0)
    for (const item of items) {
      const pts = item.geometry.points
      const last = pts.length - 7
      expect(pts[0]).toBeLessThan(pts[last])
      expect(item.text).toBe('中山路')
    }
  })

  it('uprightPath 只反几何；朝右 / 朝上的路径不动', () => {
    const right = [{ x: 0, y: 0 }, { x: 1, y: 0 }]
    expect(uprightPath(right)).toBe(right)
    const up = [{ x: 0, y: 1 }, { x: 0, y: 0 }]
    expect(uprightPath(up)).toBe(up)
    const left = [{ x: 1, y: 0 }, { x: 0, y: 0 }]
    expect(uprightPath(left)).toEqual([left[1], left[0]])
  })
})

describe('去重：同文本 repeatDistance（只删显示，不删 id）', () => {
  it('两条同名平行路（相距 20 px）→ 第二条被 droppedRepeat', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const a = makeRoad({ id: 'road_1', points: path([0, 0.5], [1, 0.5]) })
    const b = makeRoad({ id: 'road_2', points: path([0, 0.52], [1, 0.52]) })
    const { items, stats } = collect([a, b], view)
    expect(stats.droppedRepeat).toBeGreaterThan(0)
    expect(items.every((it) => labelRoadId(it.key) === 'road_1')).toBe(true)
  })

  it('每条标签的 key 都能还原道路 id', () => {
    const { items } = collect([makeRoad({ id: 'road_42' })], makeView())
    expect(items.length).toBeGreaterThan(0)
    for (const item of items) expect(labelRoadId(item.key)).toBe('road_42')
    expect(labelRoadId('surface:road_42:0')).toBe(null)
    expect(labelRoadId('label:road_42:0:1')).toBe('road_42')
    expect(labelRoadId('label:a:b:0:1')).toBe('a:b') // id 里允许冒号
  })
})

describe('闭合环：首尾相接的那一段也能标', () => {
  it('1×1 km 环 @100%：多个标签、key 不重复、几何不出环', () => {
    const view = makeView({ scale: 1000, width: 1200, height: 1200 })
    const ring = makeRoad({
      points: path([0, 0], [1, 0], [1, 1], [0, 1]),
      closed: true,
      name: '环城路',
    })
    const { items } = collect([ring], view)
    expect(items.length).toBeGreaterThan(1)
    expect(new Set(items.map((it) => it.key)).size).toBe(items.length)
    for (const item of items) {
      const pts = item.geometry.points
      for (let k = 0; k < pts.length; k += 7) {
        expect(pts[k]).toBeGreaterThanOrEqual(-0.05)
        expect(pts[k]).toBeLessThanOrEqual(1.05)
        expect(pts[k + 1]).toBeGreaterThanOrEqual(-0.05)
        expect(pts[k + 1]).toBeLessThanOrEqual(1.05)
      }
    }
  })
})

describe('落位：优先级 + 碰撞', () => {
  it('不同名的两条短路在中心相撞 → 只活一个，另一个计入 droppedCollision', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const a = makeRoad({ id: 'road_1', name: '东西路', points: path([0.4, 0.5], [0.6, 0.5]) })
    const b = makeRoad({ id: 'road_2', name: '南北路', points: path([0.5, 0.4], [0.5, 0.6]) })
    const { items, stats } = collect([a, b], view)
    expect(stats.placed).toBe(1)
    expect(stats.droppedCollision).toBe(1)
    expect(labelRoadId(items[0].key)).toBe('road_1')
  })

  it('选中优先：选中项后参与排序也能占位', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const a = makeRoad({ id: 'road_1', name: '东西路', points: path([0.4, 0.5], [0.6, 0.5]) })
    const b = makeRoad({ id: 'road_2', name: '南北路', points: path([0.5, 0.4], [0.5, 0.6]) })
    const { items, stats } = collect([a, b], view, { selectedIds: new Set(['road_2']) })
    expect(stats.placed).toBe(1)
    expect(items[0].key.startsWith('label:road_2:')).toBe(true)
  })
})

describe('角度关：急弯不放字', () => {
  it('L 形路（每边 150 px、唯一候选落在折角）→ droppedAngle，0 个标签', () => {
    const view = makeView({ scale: 1000, width: 1000, height: 1000 })
    const road = makeRoad({ points: path([0, 0.5], [0.15, 0.5], [0.15, 0.65]) })
    const { items, stats } = collect([road], view)
    expect(items).toHaveLength(0)
    expect(stats.droppedAngle).toBeGreaterThan(0)
  })

  it('angleWindowOk：90° 折角失败、直线通过', () => {
    const corner = [{ x: 0, y: 0 }, { x: 0.15, y: 0 }, { x: 0.15, y: 0.15 }]
    expect(angleWindowOk(corner, (22.5 * Math.PI) / 180, 0.0102)).toBe(false)
    const straight = [{ x: 0, y: 0 }, { x: 0.3, y: 0 }]
    expect(angleWindowOk(straight, (22.5 * Math.PI) / 180, 0.0102)).toBe(true)
  })
})

describe('可观测：stats 把丢弃原因分开计', () => {
  it('长路 stats 有 roads / runs / candidates / placed', () => {
    const { stats } = collect([makeRoad()], makeView())
    expect(stats.roads).toBe(1)
    expect(stats.runs).toBe(1)
    expect(stats.candidates).toBe(2)
    expect(stats.placed).toBe(2)
    expect(stats.collider.placed).toBe(2)
  })

  it('空工程 / 非法 view 不崩', () => {
    expect(collectRoadLabels(null, makeView()).items).toEqual([])
    expect(collectRoadLabels({ roads: [] }, { scale: 0 }).items).toEqual([])
    expect(collectRoadLabels({ roads: [] }, null).items).toEqual([])
  })
})
