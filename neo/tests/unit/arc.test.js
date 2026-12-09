import { describe, expect, it } from 'vitest'
import { arcToBezier } from '../../src/l0-geom/arc.js'
import { pointAt, segmentAt } from '../../src/l0-geom/bezier.js'

/**
 * D19 / 规范 §9.4：圆弧 → 贝塞尔
 *
 * 判据：① 端点在圆上；② 手柄 = `4/3·tan(Δθ/4)` 的解析值；③ 每段 ≤90°；
 * ④ 径向误差 ≤ 2.7e-4 × R（规范给的数字）；⑤ 顺/逆时针手柄自动翻。
 */

const TAU = Math.PI * 2
const K90 = (4 / 3) * Math.tan(Math.PI / 8)

function near(a, b, eps = 1e-6) {
  // 坐标写回时量化到 1e-6 km（1 mm），比较容差按同一口径
  expect(Math.abs(a - b)).toBeLessThanOrEqual(eps)
}

describe('arcToBezier：基本几何', () => {
  it('90°（R=1，0 → π/2）：两端点 + 解析手柄', () => {
    const nodes = arcToBezier({ x: 0, y: 0 }, 1, 0, Math.PI / 2)
    expect(nodes.length).toBe(2 * 7)
    const n0 = nodes.slice(0, 7)
    const n1 = nodes.slice(7, 14)
    near(n0[0], 1)
    near(n0[1], 0)
    near(n0[5], 1) // 出向手柄 x
    near(n0[6], K90) // 出向手柄 y
    near(n1[0], 0)
    near(n1[1], 1)
    near(n1[3], K90) // 入向手柄 x
    near(n1[4], 1)
  })

  it('180° 切成 2 段（每段 ≤90°），中间节点两侧手柄都接上', () => {
    const nodes = arcToBezier({ x: 0, y: 0 }, 2, 0, Math.PI)
    expect(nodes.length).toBe(3 * 7)
    const mid = nodes.slice(7, 14)
    near(mid[0], 0, 1e-9)
    near(mid[1], 2, 1e-9)
    expect(mid[3]).not.toBe(mid[0]) // 入向手柄不是自身
    expect(mid[5]).not.toBe(mid[0]) // 出向手柄也不是自身
  })

  it('360°（maxSweep=90°）= 4 段 / 5 节点，首尾重合', () => {
    const nodes = arcToBezier({ x: 0, y: 0 }, 1, 0, TAU)
    expect(nodes.length).toBe(5 * 7)
    near(nodes[0], nodes[28], 1e-9)
    near(nodes[1], nodes[29], 1e-9)
  })

  it('顺时针（a1 < a0）：手柄自动翻向', () => {
    const nodes = arcToBezier({ x: 0, y: 0 }, 1, 0, -Math.PI / 2)
    near(nodes[0], 1)
    near(nodes[1], 0)
    near(nodes[6], -K90) // 切向变成 -y
    near(nodes[7], 0, 1e-9)
    near(nodes[8], -1, 1e-9)
    near(nodes[10], K90) // 入向手柄 x 仍为正（从 -y 点往回）
    near(nodes[11], -1)
  })

  it('maxSweep 可用数字（规范签名）；非法输入返回 []', () => {
    expect(arcToBezier({ x: 0, y: 0 }, 1, 0, TAU, Math.PI / 4).length).toBe(9 * 7)
    expect(arcToBezier({ x: 0, y: 0 }, 0, 0, 1)).toEqual([])
    expect(arcToBezier({ x: 0, y: 0 }, 1, Number.NaN, 1)).toEqual([])
  })
})

describe('arcToBezier：精度（径向误差 ≤ 2.7e-4·R）', () => {
  it('R = 400 km 的 90° 段，中点径向误差 < 0.108 km（= 2.7e-4 × 400）', () => {
    const R = 400
    const nodes = arcToBezier({ x: 0, y: 0 }, R, 0, Math.PI / 2)
    const seg = segmentAt(nodes, 0, false)
    const p = pointAt(seg, 0.5)
    const err = Math.abs(Math.hypot(p.x, p.y) - R)
    expect(err).toBeLessThan(2.7e-4 * R)
    expect(err).toBeGreaterThan(0) // 不是"恰好落回圆上"的巧合
  })

  it('一整圈每段都满足同一上限', () => {
    const R = 1
    const nodes = arcToBezier({ x: 0, y: 0 }, R, 0, TAU)
    for (let i = 0; i < 4; i++) {
      const seg = segmentAt(nodes, i, false)
      for (const t of [0.25, 0.5, 0.75]) {
        const p = pointAt(seg, t)
        expect(Math.abs(Math.hypot(p.x, p.y) - R)).toBeLessThan(2.7e-4 * R)
      }
    }
  })
})
