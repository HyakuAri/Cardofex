import { describe, expect, it } from 'vitest'
import {
  boundsContainsPoint,
  boundsInfo,
  boundsIntersect,
  boundsOfPoints,
  clamp,
  cross,
  dist,
  dist2,
  dot,
  expandBounds,
  formatKm,
  kmToWorld,
  len,
  lerp,
  mergeBounds,
  midpoint,
  near,
  niceDistance,
  normalize,
  angle,
  angleBetween,
  rotate,
  roundCoord,
  roundPoint,
  toKm,
  worldToKm,
} from '../../src/l0-geom/vector.js'

describe('roundCoord（第 4.6 节：1mm 精度）', () => {
  it('量化到 6 位小数', () => {
    expect(roundCoord(1.0000004)).toBe(1)
    expect(roundCoord(0.0000015)).toBe(0.000002)
    expect(roundCoord(1e-6)).toBe(0.000001)
    expect(roundCoord(1.23456789)).toBe(1.234568)
    expect(roundCoord(-2.50000049)).toBe(-2.5)
  })

  it('消除 -0（否则 JSON 里出现 -0，字段级对比会假报警）', () => {
    expect(Object.is(roundCoord(-1e-9), 0)).toBe(true)
    expect(Object.is(roundCoord(-0.0000001), 0)).toBe(true)
  })

  it('非有限值归零（防御脏数据）', () => {
    expect(roundCoord(NaN)).toBe(0)
    expect(roundCoord(Infinity)).toBe(0)
    expect(roundCoord(-Infinity)).toBe(0)
    expect(roundCoord('3')).toBe(0) // 只接受 number，字符串不静默转
  })

  it('roundPoint 逐分量量化', () => {
    expect(roundPoint({ x: 1.00000049, y: 2.00000051 })).toEqual({ x: 1, y: 2.000001 })
  })
})

describe('标量', () => {
  it('clamp / lerp / near', () => {
    expect(clamp(5, 0, 10)).toBe(5)
    expect(clamp(-1, 0, 10)).toBe(0)
    expect(clamp(11, 0, 10)).toBe(10)
    expect(lerp(0, 10, 0.25)).toBe(2.5)
    expect(lerp(0, 10, 2)).toBe(20) // t 不钳制
    expect(near(1, 1 + 1e-12)).toBe(true)
    expect(near(1, 1.1)).toBe(false)
  })
})

describe('向量', () => {
  it('dist / dist2 / len', () => {
    expect(dist(0, 0, 3, 4)).toBe(5)
    expect(dist2(0, 0, 3, 4)).toBe(25)
    expect(len(3, 4)).toBe(5)
  })

  it('normalize：零向量不产生 NaN', () => {
    expect(normalize(0, 0)).toEqual({ x: 0, y: 0 })
    const n = normalize(3, 4)
    expect(n.x).toBeCloseTo(0.6, 12)
    expect(n.y).toBeCloseTo(0.8, 12)
  })

  it('dot / cross 的符号（y 向下坐标系）', () => {
    expect(dot(1, 0, 0, 1)).toBe(0)
    expect(dot(2, 3, 4, 5)).toBe(23)
    // (1,0) 与 (0,1)：y 向下时 (0,1) 在顺时针侧，叉积为正
    expect(cross(1, 0, 0, 1)).toBe(1)
    expect(cross(0, 1, 1, 0)).toBe(-1)
  })

  it('angle / angleBetween', () => {
    expect(angle(1, 0)).toBe(0)
    expect(angle(0, 1)).toBeCloseTo(Math.PI / 2, 12)
    expect(angleBetween(1, 0, 0, 1)).toBeCloseTo(Math.PI / 2, 12)
    expect(angleBetween(1, 0, -1, 0)).toBeCloseTo(Math.PI, 12)
    expect(angleBetween(0, 0, 1, 0)).toBe(0) // 零向量不抛
  })

  it('rotate：绕原点 90°（y 向下 = 顺时针）', () => {
    const p = rotate(1, 0, Math.PI / 2)
    expect(p.x).toBeCloseTo(0, 12)
    expect(p.y).toBeCloseTo(1, 12)
    const q = rotate(2, 0, Math.PI, 1, 0)
    expect(q.x).toBeCloseTo(0, 12)
    expect(q.y).toBeCloseTo(0, 12)
  })

  it('midpoint', () => {
    expect(midpoint(0, 0, 4, 6)).toEqual({ x: 2, y: 3 })
  })
})

describe('包围盒', () => {
  const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 }

  it('boundsOfPoints：stride 7 只取前两个数；空数组返回 null', () => {
    const pts = [1, 2, 0, 1, 2, 1, 2, 5, 8, 0, 5, 8, 5, 8]
    expect(boundsOfPoints(pts)).toEqual({ minX: 1, minY: 2, maxX: 5, maxY: 8 })
    expect(boundsOfPoints([])).toBeNull()
    expect(boundsOfPoints(null)).toBeNull()
  })

  it('boundsOfPoints：跳过 NaN 节点', () => {
    const pts = [NaN, NaN, 0, NaN, NaN, NaN, NaN, 3, 4, 0, 3, 4, 3, 4]
    expect(boundsOfPoints(pts)).toEqual({ minX: 3, minY: 4, maxX: 3, maxY: 4 })
  })

  it('contains / intersect / merge / expand / info', () => {
    expect(boundsContainsPoint(box, 5, 5)).toBe(true)
    expect(boundsContainsPoint(box, 5, 10)).toBe(true) // 含边界
    expect(boundsContainsPoint(box, -0.1, 5)).toBe(false)
    expect(boundsIntersect(box, { minX: 10, minY: 0, maxX: 20, maxY: 5 })).toBe(true)
    expect(boundsIntersect(box, { minX: 10.1, minY: 0, maxX: 20, maxY: 5 })).toBe(false)
    expect(mergeBounds(null, box)).toBe(box)
    expect(mergeBounds(null, null)).toBeNull()
    expect(mergeBounds({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, { minX: 2, minY: -1, maxX: 3, maxY: 0 })).toEqual({
      minX: 0,
      minY: -1,
      maxX: 3,
      maxY: 1,
    })
    expect(expandBounds(box, 1)).toEqual({ minX: -1, minY: -1, maxX: 11, maxY: 11 })
    expect(boundsInfo(box)).toEqual({ cx: 5, cy: 5, width: 10, height: 10 })
  })
})

describe('单位换算（附录 B：1 世界单位 = 1 km）', () => {
  it('toKm：米/千米/里/英里，非法值返回 0', () => {
    expect(toKm(2, 'km')).toBe(2)
    expect(toKm(2000, 'm')).toBe(2)
    expect(toKm(2, 'li')).toBe(1)
    expect(toKm(1, 'mile')).toBeCloseTo(1.609344, 9)
    expect(toKm(1, 'unknown')).toBe(1) // 未知单位按 km
    expect(toKm(0, 'km')).toBe(0)
    expect(toKm(-3, 'km')).toBe(0)
    expect(toKm('abc', 'km')).toBe(0)
  })

  it('worldToKm / kmToWorld：crs.scale 非法时按 1', () => {
    expect(worldToKm(3)).toBe(3)
    expect(worldToKm(3, 2)).toBe(6)
    expect(kmToWorld(6, 2)).toBe(3)
    expect(kmToWorld(6, 0)).toBe(6)
  })

  it('niceDistance：落在 1/2/5×10^n 阶梯上，且像素宽度在区间内', () => {
    const r = niceDistance(1 / 1000) // 1 px = 1 m
    // px = km / 0.001 = km * 1000，要落在 [60,120] -> km ∈ [0.06,0.12] -> 取 0.1 km = 100 px
    expect(r.km).toBe(0.1)
    expect(r.px).toBeCloseTo(100, 9)
    expect(niceDistance(0)).toEqual({ km: 0, px: 0 })
    expect(niceDistance(NaN)).toEqual({ km: 0, px: 0 })
  })

  it('formatKm', () => {
    expect(formatKm(0.25)).toBe('250 m')
    expect(formatKm(1.234)).toBe('1.23 km')
    expect(formatKm(150.4)).toBe('150 km')
    expect(formatKm(0)).toBe('0 m')
  })
})
