import { describe, expect, it } from 'vitest'
import {
  createCollider,
  createMeasurer,
  cumulativeLengths,
  estimateCharWidth,
  glyphAdvances,
  pathFootprint,
  pointAtPathDistance,
  aabbOverlap,
  boxesOverlap,
  textHeight,
} from '../../src/l1-layout/text.js'

const style = { fontSize: 17, fontFamily: 'sans-serif' }

describe('字符宽度估计（没有 measureText 时的兜底）', () => {
  it('CJK / 全角按 1 em，ASCII 按比例，空格最窄', () => {
    expect(estimateCharWidth('中', 17)).toBe(17)
    expect(estimateCharWidth('，', 17)).toBe(17)
    expect(estimateCharWidth('A', 20)).toBeCloseTo(12.8, 10)
    expect(estimateCharWidth('a', 20)).toBeCloseTo(10.4, 10)
    expect(estimateCharWidth('9', 20)).toBeCloseTo(11.2, 10)
    expect(estimateCharWidth(' ', 20)).toBeCloseTo(5.6, 10)
    expect(estimateCharWidth('', 20)).toBe(0)
  })

  it('非法字号回落 17（不产生 NaN）', () => {
    expect(estimateCharWidth('中', NaN)).toBe(17)
    expect(estimateCharWidth('中', 0)).toBe(17)
  })
})

describe('createMeasurer：注入 + 缓存', () => {
  it('注入的测量函数优先，结果带缓存', () => {
    let calls = 0
    const measure = createMeasurer((text) => {
      calls += 1
      return Array.from(text).length * 10
    })
    expect(measure('中山路', style)).toBe(30)
    expect(measure('中山路', style)).toBe(30)
    expect(calls).toBe(1)
    expect(measure.stats().cached).toBe(1)
  })

  it('字号 / 字体不同不串缓存', () => {
    let calls = 0
    const measure = createMeasurer((text) => {
      calls += 1
      return text.length
    })
    measure('ab', style)
    measure('ab', { fontSize: 20, fontFamily: 'sans-serif' })
    measure('ab', { fontSize: 17, fontFamily: 'serif' })
    expect(calls).toBe(3)
  })

  it('测量函数抛错 / 返回 NaN → 用估计值（不静默当 0 宽）', () => {
    const broken = createMeasurer(() => NaN)
    expect(broken('中', style)).toBe(17)
    const throws = createMeasurer(() => {
      throw new Error('no ctx')
    })
    expect(throws('中', style)).toBe(17)
    expect(createMeasurer(null)('中', style)).toBe(17)
  })
})

describe('glyphAdvances：逐字步进', () => {
  it('每个字的 offset 是前面所有 advance 之和', () => {
    const measure = createMeasurer((ch) => (ch === '中' ? 17 : 8))
    const { glyphs, total } = glyphAdvances('中a', style, measure)
    expect(glyphs.map((g) => g.ch)).toEqual(['中', 'a'])
    expect(glyphs[0]).toMatchObject({ advance: 17, offset: 0 })
    expect(glyphs[1]).toMatchObject({ advance: 8, offset: 17 })
    expect(total).toBe(25)
  })

  it('空串 → 0 宽（不是 NaN）', () => {
    const measure = createMeasurer(null)
    expect(glyphAdvances('', style, measure).total).toBe(0)
    expect(glyphAdvances(null, style, measure).total).toBe(0)
  })
})

describe('路径小工具', () => {
  const line = [
    { x: 0, y: 0 },
    { x: 30, y: 0 },
    { x: 30, y: 40 },
  ]

  it('累计长度', () => {
    expect(cumulativeLengths(line)).toEqual([0, 30, 70])
  })

  it('按弧长取点与切线角', () => {
    const cum = cumulativeLengths(line)
    expect(pointAtPathDistance(line, 0, cum)).toMatchObject({ x: 0, y: 0, angle: 0 })
    const p = pointAtPathDistance(line, 50, cum)
    expect(p.x).toBeCloseTo(30, 9)
    expect(p.y).toBeCloseTo(20, 9)
    expect(p.angle).toBeCloseTo(Math.PI / 2, 9)
    // 超出末端钳到末点
    expect(pointAtPathDistance(line, 999, cum)).toMatchObject({ x: 30, y: 40 })
  })
})

describe('pathFootprint：沿路的四边形足迹', () => {
  it('直路按行高分块，包围盒覆盖路两侧', () => {
    const fp = pathFootprint([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20)
    expect(fp.boxes.length).toBe(5)
    expect(fp.aabb).toEqual({ minX: 0, minY: -10, maxX: 100, maxY: 10 })
  })

  it('padding 同时向外和向两端扩', () => {
    const fp = pathFootprint([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20, { padding: 5 })
    expect(fp.aabb.minX).toBeCloseTo(-5, 9)
    expect(fp.aabb.maxX).toBeCloseTo(105, 9)
    expect(fp.aabb.minY).toBeCloseTo(-15, 9)
    expect(fp.aabb.maxY).toBeCloseTo(15, 9)
  })

  it('弯曲路径的足迹跟着弯，不铺成大矩形', () => {
    const fp = pathFootprint(
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
      ],
      10,
    )
    expect(fp.boxes.length).toBeGreaterThan(5)
    // 转折处的一个盒子必须落在 x≈50 的竖段上
    const nearCorner = fp.boxes.some((b) => b.every((p) => p.x >= 44 && p.x <= 56))
    expect(nearCorner).toBe(true)
  })

  it('退化输入 → 空足迹（不抛错）', () => {
    expect(pathFootprint([], 20).boxes).toEqual([])
    expect(pathFootprint([{ x: 0, y: 0 }], 20).boxes).toEqual([])
    expect(pathFootprint([{ x: 0, y: 0 }, { x: 0, y: 0 }], 20).boxes).toEqual([])
  })
})

describe('boxesOverlap / aabbOverlap：SAT', () => {
  const square = (x, y, s) => [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
  ]

  it('相交 / 分离 / 只接触', () => {
    expect(boxesOverlap(square(0, 0, 10), square(5, 5, 10))).toBe(true)
    expect(boxesOverlap(square(0, 0, 10), square(20, 0, 10))).toBe(false)
    expect(boxesOverlap(square(0, 0, 10), square(10, 0, 10))).toBe(true) // 边贴边算碰
  })

  it('旋转 45° 的盒子也能判（SAT 不是 AABB）', () => {
    const diamond = [
      { x: 5, y: 0 },
      { x: 10, y: 5 },
      { x: 5, y: 10 },
      { x: 0, y: 5 },
    ]
    expect(boxesOverlap(square(0, 0, 10), diamond)).toBe(true)
  })

  it('aabbOverlap 对称', () => {
    const a = { minX: 0, minY: 0, maxX: 10, maxY: 10 }
    const b = { minX: 5, minY: 5, maxX: 15, maxY: 15 }
    expect(aabbOverlap(a, b)).toBe(true)
    expect(aabbOverlap(b, a)).toBe(true)
    expect(aabbOverlap(a, null)).toBe(false)
  })
})

describe('createCollider：先到先得', () => {
  it('重叠拒绝、分离接纳，统计可观测', () => {
    const collider = createCollider()
    const a = pathFootprint([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20)
    const b = pathFootprint([{ x: 50, y: 0 }, { x: 150, y: 0 }], 20)
    const c = pathFootprint([{ x: 0, y: 100 }, { x: 100, y: 100 }], 20)
    expect(collider.tryAdd(a)).toBe(true)
    expect(collider.tryAdd(b)).toBe(false)
    expect(collider.tryAdd(c)).toBe(true)
    expect(collider.size).toBe(2)
    const s = collider.stats()
    expect(s.placed).toBe(2)
    expect(s.narrowHits).toBe(1)
    expect(s.broadTests).toBeGreaterThan(0)
  })

  it('空足迹直接放行（不占位）', () => {
    const collider = createCollider()
    expect(collider.tryAdd({ boxes: [], aabb: null })).toBe(true)
    expect(collider.size).toBe(0)
  })
})

describe('textHeight', () => {
  it('字号 × 1.2', () => {
    expect(textHeight(17)).toBeCloseTo(20.4, 10)
    expect(textHeight(0)).toBeCloseTo(20.4, 10) // 非法回落 17
  })
})
