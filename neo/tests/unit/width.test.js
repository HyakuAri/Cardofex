import { describe, expect, it } from 'vitest'
import {
  EDGE_MAX_PX,
  EDGE_MIN_PX,
  EDGE_REF_PX,
  MAX_WIDTH_PX,
  MIN_WIDTH_PX,
  REF_SCALE,
  edgeWidth,
  scaledSectionWidths,
  scaledWidth,
  visibleAtZoom,
  widthFactor,
  widthStats,
} from '../../src/l1-style/width.js'

const view = (scale) => ({ scale })

describe('D4 宽度曲线：clamp(参考宽度 × (缩放/0.2)^0.5, 0.6, 64)', () => {
  it('参考缩放 = 20%（200 px/km），此时因子是 1（观感基线）', () => {
    expect(REF_SCALE).toBe(200)
    expect(widthFactor(view(200))).toBeCloseTo(1, 12)
    expect(scaledWidth(8, view(200))).toBeCloseTo(8, 12)
  })

  it('100% 缩放（1000 px/km）因子 = √5', () => {
    expect(widthFactor(view(1000))).toBeCloseTo(Math.sqrt(5), 12)
    expect(scaledWidth(8, view(1000))).toBeCloseTo(8 * Math.sqrt(5), 12)
  })

  it('按平方根而不是线性：缩放翻 4 倍，宽度只翻 2 倍', () => {
    const a = widthFactor(view(200))
    const b = widthFactor(view(800))
    expect(b / a).toBeCloseTo(2, 12)
  })

  it('下界 0.6 px / 上界 64 px', () => {
    expect(MIN_WIDTH_PX).toBe(0.6)
    expect(MAX_WIDTH_PX).toBe(64)
    expect(scaledWidth(1e-6, view(5))).toBe(0.6)
    expect(scaledWidth(1e6, view(1000))).toBe(64)
  })

  it('非法输入收敛成 0（不产生 NaN / 负宽）', () => {
    for (const bad of [NaN, undefined, null, -3, 0]) expect(scaledWidth(bad, view(200))).toBe(0)
    for (const bad of [NaN, 0, -1, undefined]) expect(widthFactor(view(bad))).toBe(0)
    expect(scaledWidth(8, null)).toBe(0)
  })

  it('pixelFactor（D10 · B3 的导出倍率）线性放大，默认 1 不改变结果', () => {
    expect(scaledWidth(8, view(200), 2)).toBeCloseTo(16, 12)
    expect(scaledWidth(8, view(200), 1)).toBe(scaledWidth(8, view(200)))
    expect(scaledWidth(8, view(200), 0)).toBe(scaledWidth(8, view(200))) // 非法倍率当 1
  })
})

describe('edge 钳制（第 5.4 节 / 坑 8）', () => {
  it('**描边与道路宽度无关**，只随缩放变（2026-12-02 修的 bug）', () => {
    const at20 = edgeWidth({ scale: 200 })
    // 20% 缩放下恒为 EDGE_REF_PX，跟"这条路多宽"完全没关系
    expect(at20).toBeCloseTo(EDGE_REF_PX, 12)
    // 同一个 view，不管路面是 4 px 还是 64 px，edge 都一样
    const edges = [0.6, 3, 12, 30, 64].map(() => edgeWidth({ scale: 200 }))
    expect(new Set(edges).size).toBe(1)
  })

  it('只随缩放变化：20% → 1×，100% 撞到 4 px 上限', () => {
    expect(edgeWidth({ scale: 200 })).toBeCloseTo(EDGE_REF_PX, 12)
    // 2 × √5 = 4.47 > 上限 4，所以 100% 时正好是 4
    expect(edgeWidth({ scale: 1000 })).toBe(EDGE_MAX_PX)
    expect(edgeWidth({ scale: 50 })).toBeCloseTo(EDGE_REF_PX * 0.5, 12) // 5% 缩放
  })

  it('缩到很小时不低于 0.25 px（否则描边消失），放大时不超过 4 px', () => {
    expect(edgeWidth({ scale: 1 })).toBe(EDGE_MIN_PX)
    expect(edgeWidth({ scale: 1e6 })).toBe(EDGE_MAX_PX)
  })

  it('非法 view → 下限（不产生 NaN）', () => {
    for (const bad of [null, undefined, {}, { scale: NaN }, { scale: 0 }, { scale: -5 }]) {
      expect(edgeWidth(bad)).toBe(EDGE_MIN_PX)
    }
  })

  it('pixelFactor 线性放大（D10 · B3 的导出倍率）', () => {
    expect(edgeWidth({ scale: 200 }, 2)).toBeCloseTo(EDGE_REF_PX * 2, 12)
  })
})

describe('visibleAtZoom：每类的最小显示缩放', () => {
  it('低于 minZoom 不画，等于或高于则画', () => {
    const spec = { minZoom: 0.05 }
    expect(visibleAtZoom(spec, 0.04)).toBe(false)
    expect(visibleAtZoom(spec, 0.05)).toBe(true)
    expect(visibleAtZoom(spec, 1)).toBe(true)
  })

  it('minZoom 缺失 / 缩放非法 → 画（宁可多画不可凭空消失）', () => {
    expect(visibleAtZoom({}, 0)).toBe(true)
    expect(visibleAtZoom(null, 0.5)).toBe(true)
  })
})

describe('scaledSectionWidths：两段独立道路的像素宽度（D12 · 12.3）', () => {
  const v = { scale: 200 } // factor = 1，参考 px == 屏幕 px

  it('未分离路：只有一条车行道，中心在中线上', () => {
    const px = scaledSectionWidths({ divided: false, total: 8, cwL: 4, cwR: 4, sep: 0 }, v)
    expect(px.carriageways).toEqual([{ side: 'C', offset: 0, width: 8 }])
    expect(px.total).toBe(8)
    expect(px.delta).toBe(0)
  })

  it('分离路：两条车行道，中心在 ±(sep/2 + 各自宽/2)', () => {
    const px = scaledSectionWidths({ divided: true, total: 12, cwL: 5, cwR: 5, sep: 2 }, v)
    expect(px.carriageways).toHaveLength(2)
    const L = px.carriageways.find((c) => c.side === 'L')
    const R = px.carriageways.find((c) => c.side === 'R')
    expect(L.offset).toBeCloseTo(-3.5, 12) // −(2/2 + 5/2)
    expect(R.offset).toBeCloseTo(+3.5, 12)
    expect(L.width).toBe(5)
    expect(R.width).toBe(5)
    expect(px.total).toBeCloseTo(12, 12)
  })

  it('奇数车道：两条宽度不等，偏移不对称', () => {
    const px = scaledSectionWidths({ divided: true, total: 11, cwL: 6, cwR: 3, sep: 2 }, v)
    const L = px.carriageways.find((c) => c.side === 'L')
    const R = px.carriageways.find((c) => c.side === 'R')
    expect(L.width).toBe(6)
    expect(R.width).toBe(3)
    expect(L.offset).toBeCloseTo(-(1 + 3), 12)
    expect(R.offset).toBeCloseTo(+(1 + 1.5), 12)
  })

  it('不变量：total === cwL + cwR + sep（像素空间里也成立）', () => {
    for (const scale of [5, 50, 200, 1000]) {
      for (const s of [
        { divided: true, total: 12, cwL: 5, cwR: 5, sep: 2 },
        { divided: true, total: 11, cwL: 6, cwR: 3, sep: 2 },
        { divided: false, total: 7, cwL: 3.5, cwR: 3.5, sep: 0 },
      ]) {
        const px = scaledSectionWidths(s, { scale })
        expect(px.total).toBeCloseTo(px.cwL + px.cwR + px.sep, 9)
      }
    }
  })

  it('极端：每条车行道各自钳到 [0.6, 64]，不会出现负宽 / 零宽', () => {
    const huge = scaledSectionWidths({ divided: true, total: 1e9, cwL: 2e9, cwR: 2e9, sep: 10 }, v)
    expect(huge.cwL).toBe(64)
    expect(huge.cwR).toBe(64)
    expect(huge.sep).toBe(10)
    expect(huge.total).toBe(138)

    const tiny = scaledSectionWidths({ divided: true, total: 1e-9, cwL: 1e-9, cwR: 1e-9, sep: 1e-9 }, v)
    expect(tiny.cwL).toBe(0.6)
    expect(tiny.cwR).toBe(0.6)
    expect(tiny.carriageways.every((c) => c.width > 0)).toBe(true)
  })

  it('空 / null → 全零、空车行道（渲染层不用特判）', () => {
    expect(scaledSectionWidths(null, v)).toEqual({ cwL: 0, cwR: 0, sep: 0, total: 0, delta: 0, carriageways: [] })
  })
})

describe('widthStats：规则 4 的可观测快照', () => {
  it('给出缩放、zoom、因子与钳制区间', () => {
    const st = widthStats(view(400))
    expect(st.scale).toBe(400)
    expect(st.zoom).toBeCloseTo(0.4, 12)
    expect(st.factor).toBeCloseTo(Math.sqrt(2), 12)
    expect(st).toMatchObject({ refScale: 200, minPx: 0.6, maxPx: 64 })
  })
})
