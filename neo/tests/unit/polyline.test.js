import { describe, expect, it } from 'vitest'
import {
  bounds,
  clipPolyline,
  clipSegment,
  length,
  nearestPoint,
  pointAtDistance,
  sample,
} from '../../src/l0-geom/polyline.js'

/** L 形折线：(0,0) → (3,0) → (3,4)，总长 7 */
const L_SHAPE = [
  { x: 0, y: 0 },
  { x: 3, y: 0 },
  { x: 3, y: 4 },
]

const RECT = { minX: 0, minY: 0, maxX: 10, maxY: 10 }

describe('长度与包围盒', () => {
  it('L 形折线长度 = 3 + 4 = 7', () => {
    expect(length(L_SHAPE)).toBe(7)
  })

  it('零长 / 空 / 单点不会 NaN', () => {
    expect(length([])).toBe(0)
    expect(length([{ x: 1, y: 1 }])).toBe(0)
    expect(length([{ x: 1, y: 1 }, { x: 1, y: 1 }])).toBe(0)
  })

  it('非有限坐标的点被跳过（脏数据防御）', () => {
    expect(length([{ x: 0, y: 0 }, { x: NaN, y: 0 }, { x: 3, y: 4 }])).toBe(0)
  })

  it('bounds：正常 / 空 / 全非法', () => {
    expect(bounds(L_SHAPE)).toEqual({ minX: 0, minY: 0, maxX: 3, maxY: 4 })
    expect(bounds([])).toBeNull()
    expect(bounds([{ x: NaN, y: 0 }])).toBeNull()
  })
})

describe('沿弧长取点', () => {
  it('拐点处 index/t 正确', () => {
    const atCorner = pointAtDistance(L_SHAPE, 3)
    expect(atCorner.x).toBeCloseTo(3, 12)
    expect(atCorner.y).toBeCloseTo(0, 12)
    expect(atCorner.index).toBe(0)
    expect(atCorner.t).toBeCloseTo(1, 12)
  })

  it('第二段中点', () => {
    const p = pointAtDistance(L_SHAPE, 5)
    expect(p.index).toBe(1)
    expect(p.t).toBeCloseTo(0.5, 12)
    expect(p.x).toBeCloseTo(3, 12)
    expect(p.y).toBeCloseTo(2, 12)
    expect(p.length).toBe(7)
  })

  it('越界钳制到两端；零长折线返回首点', () => {
    const start = pointAtDistance(L_SHAPE, -5)
    expect([start.x, start.y]).toEqual([0, 0])
    const end = pointAtDistance(L_SHAPE, 99)
    expect([end.x, end.y]).toEqual([3, 4])
    const zero = pointAtDistance([{ x: 2, y: 2 }, { x: 2, y: 2 }], 1)
    expect([zero.x, zero.y]).toEqual([2, 2])
  })
})

describe('等距采样', () => {
  it('count 模式：恰好 n 个点、均匀、含首尾', () => {
    const pts = sample([{ x: 0, y: 0 }, { x: 10, y: 0 }], { count: 5 })
    expect(pts.map((p) => p.x)).toEqual([0, 2.5, 5, 7.5, 10])
  })

  it('step 模式：按步长取点，末点恒补上', () => {
    const pts = sample([{ x: 0, y: 0 }, { x: 10, y: 0 }], { step: 3 })
    const xs = pts.map((p) => p.x)
    expect(xs.length).toBe(5)
    expect(xs[0]).toBe(0)
    expect(xs[1]).toBeCloseTo(3, 12)
    expect(xs[3]).toBeCloseTo(9, 12)
    expect(xs[4]).toBeCloseTo(10, 12)
  })

  it('采样点落在折线上（拐角折线）', () => {
    const pts = sample(L_SHAPE, { count: 15 })
    expect(pts).toHaveLength(15)
    for (const p of pts) {
      // 只可能落在 x 轴段（y=0, 0≤x≤3）或 y 轴段（x=3, 0≤y≤4）
      const onFirst = Math.abs(p.y) < 1e-9 && p.x >= -1e-9 && p.x <= 3 + 1e-9
      const onSecond = Math.abs(p.x - 3) < 1e-9 && p.y >= -1e-9 && p.y <= 4 + 1e-9
      expect(onFirst || onSecond).toBe(true)
    }
  })

  it('空 / 单点 / 零长', () => {
    expect(sample([], { count: 3 })).toEqual([])
    expect(sample([{ x: 1, y: 2 }], { count: 3 })).toEqual([{ x: 1, y: 2 }])
    expect(sample([{ x: 1, y: 1 }, { x: 1, y: 1 }], { count: 3 })).toEqual([{ x: 1, y: 1 }])
  })
})

describe('最近点', () => {
  it('拐角附近选对段', () => {
    const r = nearestPoint(L_SHAPE, 3.5, -1)
    expect(r.index).toBe(0)
    expect(r.t).toBeCloseTo(1, 12)
    expect(r.dist).toBeCloseTo(Math.hypot(0.5, 1), 12)
  })

  it('第二段上的垂足', () => {
    const r = nearestPoint(L_SHAPE, 5, 2)
    expect(r.index).toBe(1)
    expect(r.t).toBeCloseTo(0.5, 12)
    expect(r.dist).toBeCloseTo(2, 12)
  })

  it('少于两点返回 null', () => {
    expect(nearestPoint([], 0, 0)).toBeNull()
    expect(nearestPoint([{ x: 0, y: 0 }], 0, 0)).toBeNull()
  })
})

describe('Liang-Barsky 裁剪', () => {
  it('完全在内：t0=0 / t1=1', () => {
    const c = clipSegment(RECT, 2, 2, 8, 8)
    expect(c).not.toBeNull()
    expect(c.t0).toBe(0)
    expect(c.t1).toBe(1)
    expect([c.x0, c.y0, c.x1, c.y1]).toEqual([2, 2, 8, 8])
  })

  it('完全在外：null', () => {
    expect(clipSegment(RECT, 11, 0, 20, 10)).toBeNull()
    expect(clipSegment(RECT, -5, -5, -1, -1)).toBeNull()
  })

  it('横穿：参数与端点正确', () => {
    const c = clipSegment(RECT, -5, 5, 15, 5)
    expect(c.t0).toBeCloseTo(0.25, 12)
    expect(c.t1).toBeCloseTo(0.75, 12)
    expect(c.x0).toBeCloseTo(0, 12)
    expect(c.x1).toBeCloseTo(10, 12)
  })

  it('贴边与零长段', () => {
    const edge = clipSegment(RECT, 10, 0, 15, 0)
    expect(edge).not.toBeNull()
    expect(edge.t0).toBe(0)
    expect(edge.t1).toBe(0)
    const dot = clipSegment(RECT, 5, 5, 5, 5)
    expect(dot).not.toBeNull()
    expect(dot.t0).toBe(0)
    expect(dot.t1).toBe(1)
  })

  it('缺 rect 返回 null', () => {
    expect(clipSegment(null, 0, 0, 1, 1)).toBeNull()
  })
})

describe('折线裁剪（多个 run）', () => {
  it('一次进出：一个 run，保留进/出点', () => {
    const runs = clipPolyline(
      [
        { x: -5, y: 5 },
        { x: 5, y: 5 },
        { x: 15, y: 5 },
      ],
      RECT,
    )
    expect(runs).toHaveLength(1)
    expect(runs[0].from).toBe(0)
    expect(runs[0].to).toBe(1)
    expect(runs[0].t0).toBeCloseTo(0.5, 12)
    expect(runs[0].t1).toBeCloseTo(0.5, 12)
    expect(runs[0].points.map((p) => [p.x, p.y])).toEqual([
      [0, 5],
      [5, 5],
      [10, 5],
    ])
  })

  it('两次进出：两个 run，段索引与参数正确', () => {
    const runs = clipPolyline(
      [
        { x: -5, y: 5 }, // 0
        { x: 5, y: 5 }, // 1（向右上出顶边）
        { x: 5, y: 20 }, // 2
        { x: 0, y: 20 }, // 3（向下进左边）
        { x: 0, y: 5 }, // 4（向右出右边）
        { x: 15, y: 5 }, // 5
      ],
      RECT,
    )
    expect(runs).toHaveLength(2)
    expect(runs[0]).toMatchObject({ from: 0, to: 1 })
    expect(runs[0].t0).toBeCloseTo(0.5, 12)
    expect(runs[0].t1).toBeCloseTo(1 / 3, 12)
    expect(runs[0].points[0]).toEqual({ x: 0, y: 5 })
    expect(runs[0].points[runs[0].points.length - 1].y).toBeCloseTo(10, 12)

    expect(runs[1]).toMatchObject({ from: 3, to: 4 })
    expect(runs[1].points[0]).toEqual({ x: 0, y: 10 })
    expect(runs[1].points[runs[1].points.length - 1]).toEqual({ x: 10, y: 5 })
  })

  it('完全在内 / 完全在外 / 不足两点', () => {
    const inside = clipPolyline([{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 1 }], RECT)
    expect(inside).toHaveLength(1)
    expect(inside[0]).toMatchObject({ from: 0, to: 1, t0: 0, t1: 1 })
    expect(inside[0].points).toHaveLength(3)

    expect(clipPolyline([{ x: 20, y: 20 }, { x: 30, y: 30 }], RECT)).toEqual([])
    expect(clipPolyline([{ x: 1, y: 1 }], RECT)).toEqual([])
  })
})
