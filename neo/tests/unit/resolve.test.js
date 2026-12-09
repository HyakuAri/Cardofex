import { describe, expect, it } from 'vitest'
import {
  baseStyle,
  resolveProjectStyles,
  resolveSegments,
  resolveStyleAt,
  segmentCount,
} from '../../src/l1-style/resolve.js'

function path(...pairs) {
  const out = []
  for (const [x, y] of pairs) out.push(x, y, 0, x, y, x, y)
  return out
}

function road(over = {}) {
  return {
    id: 'road_1',
    points: path([0, 0], [1, 0], [2, 0], [3, 0]), // 4 节点 → 3 段
    closed: false,
    style: { fill: '#FFFFFF', stroke: '#BBC3BF', width: 4, step: 3 },
    lanes: { count: 2, divided: false, separator: 0 },
    styleRanges: [],
    ...over,
  }
}

describe('baseStyle / segmentCount', () => {
  it('开口路 4 节点 = 3 段；闭合路 = 4 段', () => {
    expect(segmentCount(road())).toBe(3)
    expect(segmentCount(road({ closed: true }))).toBe(4)
    expect(segmentCount(road({ points: path([0, 0]) }))).toBe(0)
  })

  it('缺字段回落，不产生 NaN', () => {
    const s = baseStyle({ style: {}, lanes: {} })
    expect(s.width).toBeGreaterThan(0)
    expect(Number.isFinite(s.step)).toBe(true)
    expect(s.lanes).toMatchObject({ count: 2, divided: false })
  })
})

describe('resolveSegments：区间覆盖', () => {
  it('没有区间 → 1 个整段', () => {
    const segs = resolveSegments(road())
    expect(segs).toHaveLength(1)
    expect(segs[0]).toMatchObject({ from: 0, to: 2 })
  })

  it('中间一段改 fill → 切成 3 段', () => {
    const segs = resolveSegments(road({ styleRanges: [{ from: 1, to: 1, style: { fill: '#F00' } }] }))
    expect(segs.map((s) => [s.from, s.to, s.style.fill])).toEqual([
      [0, 0, '#FFFFFF'],
      [1, 1, '#F00'],
      [2, 2, '#FFFFFF'],
    ])
  })

  it('后写的区间覆盖先写的（同一段）', () => {
    const segs = resolveSegments(
      road({
        styleRanges: [
          { from: 0, to: 2, style: { fill: '#0F0' } },
          { from: 1, to: 1, style: { fill: '#00F' } },
        ],
      }),
    )
    expect(segs.map((s) => s.style.fill)).toEqual(['#0F0', '#00F', '#0F0'])
  })

  it('width / step / stroke 一起覆盖', () => {
    const segs = resolveSegments(road({ styleRanges: [{ from: 2, to: 2, style: { width: 9, step: 5, stroke: '#000' } }] }))
    const last = segs[segs.length - 1]
    expect(last.style).toMatchObject({ width: 9, step: 5, stroke: '#000' })
  })

  it('lanes 部分覆盖：只改 count，divided/separator 继承道路级', () => {
    const segs = resolveSegments(
      road({
        lanes: { count: 2, divided: true, separator: 3 },
        styleRanges: [{ from: 0, to: 0, style: { lanes: { count: 6 } } }],
      }),
    )
    expect(segs[0].style.lanes).toEqual({ count: 6, divided: true, separator: 3 })
  })

  it('区间越界被钳到段范围；整段在范围外则丢弃', () => {
    const segs = resolveSegments(
      road({
        styleRanges: [
          { from: -5, to: 99, style: { fill: '#111' } },
          { from: 50, to: 60, style: { fill: '#999' } }, // 整段越界 → 丢
        ],
      }),
    )
    expect(segs).toHaveLength(1)
    expect(segs[0].style.fill).toBe('#111')
  })

  it('闭合路的最后一段（n−1 → 0）也能被覆盖', () => {
    const segs = resolveSegments(
      road({ closed: true, styleRanges: [{ from: 3, to: 3, style: { fill: '#00F' } }] }),
    )
    expect(segs[segs.length - 1]).toMatchObject({ from: 3, to: 3 })
    expect(segs[segs.length - 1].style.fill).toBe('#00F')
  })

  it('相邻同一样式会合并（不会切出无意义的碎段）', () => {
    const segs = resolveSegments(
      road({
        styleRanges: [
          { from: 0, to: 0, style: { fill: '#F00' } },
          { from: 1, to: 2, style: { fill: '#F00' } },
        ],
      }),
    )
    expect(segs).toHaveLength(1)
    expect(segs[0]).toMatchObject({ from: 0, to: 2 })
  })

  it('selected 只透传，不改用户样式', () => {
    const segs = resolveSegments(road({ styleRanges: [{ from: 0, to: 0, style: { fill: '#F00' } }] }), { selected: true })
    expect(segs.every((s) => s.selected)).toBe(true)
    expect(segs[0].style.fill).toBe('#F00')
  })
})

describe('resolveStyleAt：单段查询', () => {
  it('命中区间 / 未命中 / 越界钳制', () => {
    const r = road({ styleRanges: [{ from: 1, to: 1, style: { fill: '#00F' } }] })
    expect(resolveStyleAt(r, 0).fill).toBe('#FFFFFF')
    expect(resolveStyleAt(r, 1).fill).toBe('#00F')
    expect(resolveStyleAt(r, 99).fill).toBe('#FFFFFF')
    expect(resolveStyleAt(r, 1, { selected: true }).selected).toBe(true)
  })

  it('空路 → null', () => {
    expect(resolveStyleAt(road({ points: path([0, 0]) }), 0)).toBe(null)
  })
})

describe('resolveProjectStyles：全工程', () => {
  it('按路输出段，stats 可观测', () => {
    const p = {
      roads: [
        road({ id: 'road_1', styleRanges: [{ from: 0, to: 0, style: { fill: '#F00' } }] }),
        road({ id: 'road_2' }),
        { id: 'road_3', points: [] }, // 空路跳过
      ],
    }
    const { byRoad, stats } = resolveProjectStyles(p, { selectedIds: ['road_2'] })
    expect(byRoad.size).toBe(2)
    expect(stats.roads).toBe(2)
    expect(stats.ranges).toBe(1)
    expect(stats.segments).toBe(3) // road_1 切 2 段 + road_2 1 段
    expect(byRoad.get('road_2')[0].selected).toBe(true)
  })

  it('空工程不崩', () => {
    expect(resolveProjectStyles(null).stats.roads).toBe(0)
    expect(resolveProjectStyles({ roads: [] }).byRoad.size).toBe(0)
  })
})
