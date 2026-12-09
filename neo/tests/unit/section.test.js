import { describe, expect, it } from 'vitest'
import {
  attachOffset,
  expandSection,
  interpolateSection,
  sectionOf,
  sectionSteps,
  shiftPath,
} from '../../src/l1-profile/section.js'
import { classifyTransition, mergeLanes, resolveLanes, suggestLanes, LANE_WARNINGS } from '../../src/l1-profile/lanes.js'
import { PX_PER_M, ROAD_CATEGORIES } from '../../src/l0-model/catalog.js'

/**
 * 便捷构造。`step` 缺省 = width（等宽车道）→ 总数 = count × width，
 * 这样本文件里按旧口径写的期望值仍然成立；专门的 step≠width 用例见"每多一条 +step"那组。
 */
const spec = (width, count, divided = false, separator = 0, step = width) => ({ width, step, count, divided, separator })

describe('expandSection：车行道宽度 = 第一条 + (n−1)×step（D12 · 12.2）', () => {
  it('step = width 时退化成 count × width（与旧口径一致）', () => {
    const s = expandSection(spec(4, 3))
    expect(s.total).toBe(12)
    expect(s.step).toBe(4)
  })

  it('step ≠ width：第一条带呼吸更宽，后面每条是纯车道', () => {
    // 3.5 m 起步、每加一条 +3 m
    const s = expandSection({ width: 3.5, step: 3, count: 4, divided: false, separator: 0 })
    expect(s.total).toBeCloseTo(3.5 + 3 * 3, 12) // 12.5
    const d = expandSection({ width: 3.5, step: 3, count: 4, divided: true, separator: 2 })
    // 每侧 2 条 = 3.5 + 3 = 6.5，总 = 6.5 + 6.5 + 2
    expect(d.cwL).toBeCloseTo(6.5, 12)
    expect(d.cwR).toBeCloseTo(6.5, 12)
    expect(d.total).toBeCloseTo(15, 12)
  })

  it('奇数车道：左 ceil、右 floor，各自按 (n−1)×step 算', () => {
    const s = expandSection({ width: 3.5, step: 3, count: 3, divided: true, separator: 2 })
    expect(s.cwL).toBeCloseTo(6.5, 12) // 2 条
    expect(s.cwR).toBeCloseTo(3.5, 12) // 1 条
    expect(s.delta).toBeCloseTo((3.5 - 6.5) / 2, 12)
  })
})

describe('expandSection：D12 · 12.2 的四个公式', () => {
  it('未分离：total = count × width（step = width 时），delta = 0', () => {
    const s = expandSection(spec(4, 2))
    expect(s.total).toBe(8)
    expect(s.delta).toBe(0)
    expect(s.sep).toBe(0)
    expect(s.carriagewayCount).toBe(1)
    expect(s.carriageways).toEqual([{ side: 'C', offset: 0, width: 8 }])
  })

  it('分离偶数字道：cwL = cwR，total = count × width + sep', () => {
    const s = expandSection(spec(3.25, 4, true, 3))
    expect(s.cwL).toBeCloseTo(6.5, 12)
    expect(s.cwR).toBeCloseTo(6.5, 12)
    expect(s.total).toBeCloseTo(16, 12)
    expect(s.delta).toBeCloseTo(0, 12)
  })

  it('分离奇数字道：左边多一条 → cwL − cwR = width，delta = −width/2', () => {
    const s = expandSection(spec(3, 3, true, 2))
    expect(s.cwL).toBeCloseTo(6, 12)
    expect(s.cwR).toBeCloseTo(3, 12)
    expect(s.total).toBeCloseTo(11, 12)
    expect(s.delta).toBeCloseTo(-1.5, 12)
  })

  it('catalog 的 14 个类别逐条对表（总宽与物理规格一致）', () => {
    // ⚠ 分离路是**两条车行道**，每条都各自有一条"第一条车道"（各带自己的呼吸宽度），
    // 所以总宽 = cwFor(ceil) + cwFor(floor) + sep，**不是** width + (count-1)×step + sep
    const cwFor = (n, w, s) => (n <= 0 ? 0 : w + (n - 1) * s)
    for (const c of ROAD_CATEGORIES) {
      const s = expandSection({ width: c.width, step: c.step, count: c.lanes.count, divided: c.lanes.divided, separator: c.lanes.separator })
      const want = c.lanes.divided
        ? cwFor(Math.ceil(c.lanes.count / 2), c.width, c.step) + cwFor(Math.floor(c.lanes.count / 2), c.width, c.step) + c.lanes.separator
        : cwFor(c.lanes.count, c.width, c.step)
      expect(s.total).toBeCloseTo(want, 12)
      // 同一套式子用"米"算一遍，再乘夸张系数，结果必须一致（px 只是米的缩放）
      const wantM = c.lanes.divided
        ? cwFor(Math.ceil(c.lanes.count / 2), c.meters.width, c.meters.step) +
          cwFor(Math.floor(c.lanes.count / 2), c.meters.width, c.meters.step) +
          c.meters.separator
        : cwFor(c.lanes.count, c.meters.width, c.meters.step)
      expect(s.total).toBeCloseTo(wantM * PX_PER_M, 12)
    }
  })
})

describe('expandSection：锚点与不变量（D12 · 12.12）', () => {
  it('左边界 = −sep/2 − cwL，右边界 = +sep/2 + cwR（整条带以 C+delta 为中心）', () => {
    for (const s of [expandSection(spec(3, 3, true, 2)), expandSection(spec(2, 4, true, 5)), expandSection(spec(4, 7, true, 1))]) {
      const left = s.delta - s.total / 2
      const right = s.delta + s.total / 2
      expect(left).toBeCloseTo(-s.sep / 2 - s.cwL, 12)
      expect(right).toBeCloseTo(s.sep / 2 + s.cwR, 12)
    }
  })

  it('隔离带永远在中线：|delta| + sep/2 ≤ total/2（背景色不会盖住车行道）', () => {
    for (let count = 1; count <= 12; count++) {
      for (const sep of [0, 0.5, 2, 8, 1e6]) {
        const s = expandSection(spec(3.5, count, true, sep))
        expect(Math.abs(s.delta) + s.sep / 2).toBeLessThanOrEqual(s.total / 2 + 1e-9)
      }
    }
  })

  it('车行道位置：L 在左、R 在右，且内沿贴住隔离带边', () => {
    const s = expandSection(spec(3, 4, true, 2))
    const L = s.carriageways.find((c) => c.side === 'L')
    const R = s.carriageways.find((c) => c.side === 'R')
    expect(L.offset).toBeCloseTo(-(1 + 3), 12) // −(sep/2 + cwL/2), cwL = 6
    expect(R.offset).toBeCloseTo(+(1 + 3), 12)
    expect(L.offset + L.width / 2).toBeCloseTo(-s.sep / 2, 12) // 内沿
    expect(R.offset - R.width / 2).toBeCloseTo(s.sep / 2, 12)
  })
})

describe('expandSection：极端输入', () => {
  it('divided 且 count=1 → 强制 2（不允许零宽车行道）', () => {
    const s = expandSection(spec(3.5, 1, true, 2))
    expect(s.count).toBe(2)
    expect(s.cwR).toBeGreaterThan(0)
    expect(s.carriageways.every((c) => c.width > 0)).toBe(true)
  })

  it('separator=1e6 → 夹到 cwL+cwR，画面仍是一条路（不是一条空白带）', () => {
    const s = expandSection(spec(3, 2, true, 1e6))
    expect(s.sep).toBeCloseTo(6, 12)
    expect(s.total).toBeCloseTo(12, 12)
    // 两条车行道各 3，隔离带 6 —— 仍然是"路 + 缝 + 路"
    expect(s.cwL).toBeGreaterThan(0)
    expect(s.cwR).toBeGreaterThan(0)
  })

  it('count 巨大 / width 为 0：不抛错、不产生 NaN', () => {
    const big = expandSection(spec(3, 1e9, true, 2))
    expect(Number.isFinite(big.total)).toBe(true)
    expect(big.cwL).toBeGreaterThan(0)
    const zero = expandSection(spec(0, 2))
    expect(zero.total).toBe(0)
    expect(Number.isNaN(zero.delta)).toBe(false)
  })

  it('负 separator → 0（不产生负宽）', () => {
    const s = expandSection(spec(3, 2, true, -5))
    expect(s.sep).toBe(0)
    expect(s.total).toBeCloseTo(6, 12)
  })
})

describe('sectionSteps：变宽过渡该切几段（凸弧）', () => {
  it('宽度差越大段数越多，且首尾就是两端', () => {
    const a = expandSection(spec(3, 2, true, 0))
    const b = expandSection(spec(3, 2, true, 6))
    const steps = sectionSteps(a, b)
    expect(steps[0].total).toBeCloseTo(a.total, 12)
    expect(steps[steps.length - 1].total).toBeCloseTo(b.total, 12)
    // 6 px 的 total 变化 → ≥ 12 段（步长 0.5 px）
    expect(steps.length - 1).toBeGreaterThanOrEqual(12)
  })

  it('两端相同时至少也有 1 段（不产生空数组）', () => {
    const a = expandSection(spec(3, 2, true, 0))
    expect(sectionSteps(a, a).length).toBe(2)
  })

  it('段数由"屏幕 px"决定：步长放宽到 2 px 时段数约减到 1/4', () => {
    const a = expandSection(spec(3, 2, true, 0))
    const b = expandSection(spec(3, 2, true, 8))
    const fine = sectionSteps(a, b, { stepPx: 0.5 }).length
    const coarse = sectionSteps(a, b, { stepPx: 2 }).length
    expect(coarse).toBeLessThan(fine / 3)
  })
})

describe('interpolateSection：在绘制量上插值（不在车道数上）', () => {
  it('t=0 / t=1 还原两端；中间是线性的', () => {
    const a = expandSection(spec(3, 2, true, 0))
    const b = expandSection(spec(3, 4, true, 2))
    const mid = interpolateSection(a, b, 0.5)
    expect(mid.total).toBeCloseTo((a.total + b.total) / 2, 12)
    expect(mid.cwL).toBeCloseTo((a.cwL + b.cwL) / 2, 12)
    expect(interpolateSection(a, b, 0).total).toBeCloseTo(a.total, 12)
    expect(interpolateSection(a, b, 1).total).toBeCloseTo(b.total, 12)
  })

  it('count 只能是整数：取最近的端点，绝不出现 2.5 车道', () => {
    const a = expandSection(spec(3, 2, true, 0))
    const b = expandSection(spec(3, 4, true, 2))
    for (const t of [0.1, 0.49, 0.51, 0.9]) {
      const s = interpolateSection(a, b, t)
      expect(Number.isInteger(s.count)).toBe(true)
    }
  })
})

describe('attachOffset：单行道接到哪条车行道（D12 · 12.6）', () => {
  it('分离路：L 为负、R 为正，绝对值 = sep/2 + 车行道宽/2', () => {
    const s = expandSection(spec(3, 4, true, 2))
    expect(attachOffset(s, 'L')).toBeCloseTo(-(1 + 3), 12)
    expect(attachOffset(s, 'R')).toBeCloseTo(+(1 + 3), 12)
  })

  it('未分离路 / 非法 side → 0（不偏移）', () => {
    const s = expandSection(spec(4, 2))
    expect(attachOffset(s, 'L')).toBe(0)
    expect(attachOffset(s, 'R')).toBe(0)
    expect(attachOffset(s, null)).toBe(0)
    expect(attachOffset(null, 'L')).toBe(0)
  })

  it('奇数车道的两侧不对称（这是 attach 落点最容易被"对称"假设坑的地方）', () => {
    const s = expandSection(spec(3, 3, true, 2))
    expect(attachOffset(s, 'L')).toBeCloseTo(-(1 + 3), 12) // cwL = 6
    expect(attachOffset(s, 'R')).toBeCloseTo(+(1 + 1.5), 12) // cwR = 3
  })
})

describe('shiftPath：整体沿法线平移（stride 7）', () => {
  const line = [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0]

  it('正数 = 走向的右手侧（+x 走向时右手侧是 +y，因为世界 y 向下）', () => {
    const out = shiftPath(line, 0.001)
    expect(out[1]).toBeCloseTo(0.001, 9)
    expect(out[8]).toBeCloseTo(0.001, 9)
    expect(out[0]).toBeCloseTo(0, 12)
    expect(out[7]).toBeCloseTo(1, 12)
  })

  it('直线段的手柄仍然等于自身（"手柄 == 自身 = 直线"的约定不破）', () => {
    const out = shiftPath(line, 0.001)
    expect(out[3]).toBeCloseTo(out[0], 12)
    expect(out[4]).toBeCloseTo(out[1], 12)
    expect(out[5]).toBeCloseTo(out[0], 12)
    expect(out[6]).toBeCloseTo(out[1], 12)
  })

  it('z 不被改动', () => {
    const withZ = [0, 0, 0.5, 0, 0, 0, 0, 1, 0, 0.008, 1, 0, 1, 0]
    const out = shiftPath(withZ, 0.002)
    expect(out[2]).toBe(0.5)
    expect(out[9]).toBe(0.008)
  })

  it('distance = 0 / 非法 → 原样拷贝（不是同一引用）', () => {
    expect(shiftPath(line, 0)).toEqual(line)
    expect(shiftPath(line, 0)).not.toBe(line)
    expect(shiftPath(line, NaN)).toEqual(line)
    expect(shiftPath([], 1)).toEqual([])
  })

  it('急转弯贝塞尔曲线（2 点 U 形弯 & 3 点发卡弯）：按真实切线法线偏移，L/R 不交叉不换边', () => {
    // 2 点 U 形弯：起点 (0,0) 向 +x 出发，终点 (0,0.5) 向 -x 回弯
    const uturn = [0, 0, 0, 0, 0, 1, 0, 0, 0.5, 0, 1, 0.5, 0, 0.5]
    const left = shiftPath(uturn, -0.05)
    const right = shiftPath(uturn, +0.05)
    // 起点切线 = +x → 左侧应在 y = -0.05，右侧应在 y = +0.05（旧实现误按弦向偏移到 x = ±0.05）
    expect(left[0]).toBeCloseTo(0, 2)
    expect(left[1]).toBeCloseTo(-0.05, 2)
    expect(right[0]).toBeCloseTo(0, 2)
    expect(right[1]).toBeCloseTo(+0.05, 2)
    // 终点切线 = -x → 左侧应在 y = +0.55，右侧应在 y = +0.45
    const ln = left.length - 7
    const rn = right.length - 7
    expect(left[ln + 1]).toBeCloseTo(0.55, 2)
    expect(right[rn + 1]).toBeCloseTo(0.45, 2)

    // 3 点急弯（弯顶曲率半径 R < d）：内侧燕尾回环被裁剪，L/R 零交错
    const hairpin = [0, 0, 0, 0, 0, 0.4, 0, 0.5, 0.2, 0, 0.5, 0.02, 0.5, 0.38, 0, 0.5, 0, 0.4, 0.5, 0, 0.5]
    const hL = shiftPath(hairpin, -0.08)
    const hR = shiftPath(hairpin, +0.08)
    expect(hL.length).toBeGreaterThanOrEqual(21)
    expect(hR.length).toBeGreaterThanOrEqual(21)
    // 弯顶最右端：外侧 L 应严格在原弯顶 x=0.5 之外，内侧 R 应严格在原弯顶之内
    let maxLX = -Infinity
    let maxRX = -Infinity
    for (let k = 0; k < hL.length; k += 7) maxLX = Math.max(maxLX, hL[k])
    for (let k = 0; k < hR.length; k += 7) maxRX = Math.max(maxRX, hR[k])
    expect(maxLX).toBeGreaterThan(0.55)
    expect(maxRX).toBeLessThan(0.48)
  })
})

describe('resolveLanes / suggestLanes / mergeLanes / classifyTransition', () => {
  const road = (over = {}) => ({ category: 'primary', style: { width: 2.5 }, lanes: { count: 4, divided: true, separator: 2 }, ...over })

  it('resolveLanes 读 road.lanes 与 style.width', () => {
    expect(resolveLanes(road())).toMatchObject({ width: 2.5, count: 4, divided: true, separator: 2 })
  })

  it('没有 lanes 的路按"一条带子"算（与迁移口径一致，绝不悄悄乘车道数）', () => {
    const r = resolveLanes({ category: 'primary', style: { width: 12 } })
    expect(r.count).toBe(1)
    expect(r.divided).toBe(false)
  })

  it('width 非法 → 退回类别缺省 + 告警', () => {
    const r = resolveLanes({ category: 'expressway', style: { width: 0 } })
    expect(r.width).toBeCloseTo(3.5, 12) // catalog 的第一条车道宽
    expect(r.warnings).toContain(LANE_WARNINGS.widthClamped)
  })

  it('width 超界 → 夹到 [0.6, 64]', () => {
    expect(resolveLanes(road({ style: { width: 1e9 } })).width).toBe(64)
    expect(resolveLanes(road({ style: { width: 1e-9 } })).width).toBe(0.6)
  })

  it('区间覆盖只改写了的那一个字段', () => {
    const r = resolveLanes(road(), { lanes: { count: 6 } })
    expect(r.count).toBe(6)
    expect(r.separator).toBe(2) // 继承
  })

  it('suggestLanes 给新建道路用（与迁移缺省不同：这里是"主干路 4 车道"）', () => {
    const s = suggestLanes('primary')
    // primary：第一条车道 3.25 m、每多一条 +2.75 m、4 车道、隔离带 2 m（PX_PER_M = 1）
    expect(s.style.width).toBeCloseTo(3.25, 12)
    expect(s.style.step).toBeCloseTo(2.75, 12)
    expect(s.lanes).toEqual({ count: 4, divided: true, separator: 2 })
    expect(suggestLanes('nonsense').lanes.count).toBe(2) // 回落 secondary
  })

  it('mergeLanes 不修改入参', () => {
    const base = { count: 2, divided: false, separator: 0 }
    const out = mergeLanes(base, { count: 4 })
    expect(base.count).toBe(2)
    expect(out.count).toBe(4)
  })

  it('classifyTransition：0 ↔ 非0 是分岔，非0 之间才是变宽', () => {
    expect(classifyTransition({ separator: 0 }, { separator: 10 })).toBe('fork')
    expect(classifyTransition({ separator: 10 }, { separator: 0 })).toBe('fork')
    expect(classifyTransition({ separator: 3 }, { separator: 10 })).toBe('widen')
    expect(classifyTransition({ separator: 3 }, { separator: 3 })).toBe('none')
  })
})

describe('sectionOf：一条路 → 绘制规格', () => {
  it('分离路走完整链路，并带出 lanes 的告警', () => {
    const { section, warnings } = sectionOf({ category: 'primary', style: { width: 3 }, lanes: { count: 1, divided: true, separator: 2 } })
    expect(section.count).toBe(2)
    expect(warnings).toContain('lanesCountForcedTwo')
  })
})
