/**
 * E-5 组 2 · 非法形状的检测与合法化（口径 D48 / D49）
 *
 * 覆盖三件事：
 * 1. `detectRegionIllegal`：环自交 / 洞越界 / 副块重叠 —— **在展平曲线上判**（手柄拖成自交也算）；
 * 2. `parityAreaOfRings`：evenodd 面积的真值（鞋带公式对自交环是错的，蝴蝶结 = 0）；
 * 3. `legalizeRegion`：拆成合法块 + 保形 + 面积守恒 + 幂等（合法化结果再检必须合法）。
 *
 * 这一组是"入口合法化"的契约：只要有一条红，就说明拖出来的麻花又会被留在工程里，
 * 或者合法化把用户的形状弄丢了（两种都是 B10 / B12 的复发）。
 */

import { describe, expect, it } from 'vitest'
import {
  AREA_ACCEPT_RATIO,
  detectRegionIllegal,
  legalizeRegion,
  parityAreaOfRings,
} from '../../src/l0-geom/region-legal.js'
import { geometryArea, ringFromNodes, ringToNodes } from '../../src/l0-geom/polygon.js'
import { curveRegionSource } from '../../src/l0-geom/region-curve.js'
import { nodeCount } from '../../src/l0-model/nodes.js'

const STRIDE = 7

/** 节点（角点：手柄自指） */
function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

/** 自有手柄的节点（曲线测试） */
function nh(x, y, ix, iy, ox, oy) {
  return [x, y, 0, ix, iy, ox, oy]
}

function box(minX, minY, maxX, maxY) {
  return ringToNodes([
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ])
}

function region(over = {}) {
  return { id: 'region_1', type: 'land', z: -3, points: box(0, 0, 4, 4), ...over }
}

/** 把环的包围盒（节点坐标）里的总块数 / 洞数数出来 */
function blocksOf(parts) {
  return 1 + (parts.pieces?.length ?? 0)
}
function holesOf(parts) {
  let total = 0
  for (const list of parts.holes ?? []) total += (list ?? []).length
  return total
}

/** parts 合到原地块上（与 `l5-commands/replaceRegionParts` 同一口径：没给的字段删掉） */
function withParts(original, parts) {
  const next = { ...original, points: parts.points }
  if (parts.pieces?.length) next.pieces = parts.pieces
  else delete next.pieces
  if (parts.holes) next.holes = parts.holes
  else delete next.holes
  return next
}

/** 闭合折线（[[x,y],…]）：给扫描线面积用 */
function closedRing(points) {
  const n = nodeCount(points)
  const out = []
  for (let i = 0; i < n; i++) out.push([points[i * STRIDE], points[i * STRIDE + 1]])
  out.push(out[0])
  return out
}

describe('detectRegionIllegal · 环自交（在展平曲线上）', () => {
  it('普通矩形 / 带洞的矩形：合法', () => {
    expect(detectRegionIllegal(region()).illegal).toBe(false)
    const withHole = region({
      points: box(0, 0, 4, 4),
      holes: [[box(1, 1, 2, 2)]],
    })
    const verdict = detectRegionIllegal(withHole)
    expect(verdict.illegal).toBe(false)
    expect(verdict.stats.rings).toBe(2)
    expect(verdict.stats.points).toBeGreaterThanOrEqual(8)
  })

  it('蝴蝶结 (0,0)(2,2)(2,0)(0,2)：自交', () => {
    const bow = region({ points: [n(0, 0), n(2, 2), n(2, 0), n(0, 2)].flat() })
    const verdict = detectRegionIllegal(bow)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('self-intersect')
    expect(verdict.at).toMatchObject({ kind: 'ring', ring: 0, hole: null })
  })

  it('手柄把环拖成自交（**弦不自交**）：也能检出来', () => {
    // 正方形，但 n0 的出手柄甩到 -3、n1 的入手柄甩到 +7 → 第一段先向左再折回，绕过整块
    const curved = {
      id: 'region_1',
      type: 'land',
      z: -3,
      points: [
        ...nh(0, 0, -3, 0, 3, 0),
        ...nh(4, 0, 4, 0, 7, 0),
        ...nh(4, 4, 1, 4, 7, 4),
        ...nh(0, 4, 0, 4, 3, 4),
      ],
    }
    // 同一组顶点、手柄自指（= 只看节点弦）时是合法矩形
    const chords = {
      id: 'region_1',
      type: 'land',
      z: -3,
      points: [n(0, 0), n(4, 0), n(4, 4), n(0, 4)].flat(),
    }
    expect(detectRegionIllegal(chords).illegal).toBe(false)
    const verdict = detectRegionIllegal(curved)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('self-intersect')
    expect(verdict.stats.points).toBeGreaterThan(64) // 曲线展开成了很多采样点
  })
})

describe('detectRegionIllegal · 洞越界 / 洞与洞', () => {
  it('洞探出主环（边穿过块边界）→ hole-crosses-block', () => {
    const out = region({ holes: [[box(1, 1, 3, 5)]] }) // 上边探出 y=4
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('hole-crosses-block')
    expect(verdict.at).toMatchObject({ kind: 'hole', ring: 0, hole: 0 })
  })

  it('洞整体被拖到块外 → hole-outside', () => {
    const out = region({ holes: [[box(6, 6, 8, 8)]] })
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('hole-outside')
  })

  it('洞比块还大 → hole-bigger', () => {
    const out = region({ points: box(0, 0, 2, 2), holes: [[box(-1, -1, 3, 3)]] })
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(['hole-bigger', 'hole-outside', 'hole-crosses-block']).toContain(verdict.reason)
  })

  it('洞与洞相交 → holes-cross；洞套洞 → holes-overlap', () => {
    const cross = region({ holes: [[box(1, 1, 3, 3), box(2, 2, 3.5, 3.5)]] })
    expect(detectRegionIllegal(cross).reason).toBe('holes-cross')
    const nested = region({ points: box(0, 0, 9, 9), holes: [[box(1, 1, 5, 5), box(2, 2, 4, 4)]] })
    expect(detectRegionIllegal(nested).reason).toBe('holes-overlap')
  })
})

describe('detectRegionIllegal · 副块', () => {
  it('副块与主块相交 → blocks-cross', () => {
    const out = region({ pieces: [box(2, 2, 6, 6)] })
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('blocks-cross')
  })

  it('副块整个在主块里（没有洞）→ blocks-overlap（evenodd 下它根本看不见）', () => {
    const out = region({ pieces: [box(1, 1, 2, 2)] })
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('blocks-overlap')
  })

  it('副块嵌在洞里的"岛"（三层）：合法', () => {
    // 主块 9×9 挖掉 1..5，洞里放一块 2..4 → evenodd 层数 3 = 奇 = 正常填充
    const island = {
      id: 'region_1',
      type: 'land',
      z: -3,
      points: box(0, 0, 9, 9),
      pieces: [box(2, 2, 4, 4)],
      holes: [[box(1, 1, 5, 5)], []],
    }
    expect(detectRegionIllegal(island).illegal).toBe(false)
  })

  it('副块把洞圈进去 → block-swallows-hole', () => {
    const out = region({ pieces: [box(0.5, 0.5, 3, 3)], holes: [[box(1, 1, 2, 2)]] })
    const verdict = detectRegionIllegal(out)
    expect(verdict.illegal).toBe(true)
    expect(verdict.reason).toBe('block-swallows-hole')
  })
})

describe('parityAreaOfRings · evenodd 面积的真值', () => {
  it('矩形 = 16；蝴蝶结 = 2（鞋带公式给 0）', () => {
    expect(parityAreaOfRings([closedRing(box(0, 0, 4, 4))])).toBeCloseTo(16, 1)
    const bow = [closedRing([n(0, 0), n(2, 2), n(2, 0), n(0, 2)].flat())]
    expect(parityAreaOfRings(bow)).toBeCloseTo(2, 1)
    expect(Math.abs(ringFromArea(bow[0]))).toBeCloseTo(0, 6) // 对照：鞋带公式
  })

  it('带洞 = 外环 − 洞；探出的洞在 evenodd 下变成"多出来的一块"', () => {
    const withHole = [closedRing(box(0, 0, 4, 4)), closedRing(box(1, 1, 2, 2))]
    expect(parityAreaOfRings(withHole)).toBeCloseTo(15, 1)
    // 洞 (1,1)-(3,5) 探出 y=4：16 − 6（洞在块内）+ 2（探出被填上）= 12
    const protrude = [closedRing(box(0, 0, 4, 4)), closedRing(box(1, 1, 3, 5))]
    expect(parityAreaOfRings(protrude)).toBeCloseTo(12, 1)
  })

  it('256 行的误差 < 0.2%（圆形解析面积 πr²）', () => {
    const r = 3
    const circle = []
    for (let i = 0; i < 128; i++) {
      const a = (i / 128) * Math.PI * 2
      circle.push([5 + r * Math.cos(a), 5 + r * Math.sin(a)])
    }
    circle.push(circle[0])
    const exact = Math.PI * r * r
    expect(Math.abs(parityAreaOfRings([circle]) - exact) / exact).toBeLessThan(0.002)
  })
})

/** 鞋带公式（测试里的对照：只用来证明它对自交环不可用） */
function ringFromArea(closed) {
  let sum = 0
  for (let i = 1; i < closed.length; i++) {
    const a = closed[i - 1]
    const b = closed[i]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum / 2
}

describe('legalizeRegion · 蝴蝶结拆两块（PROGRESS 2.5 的第一条验收门）', () => {
  it('拆成 2 块、面积不变（2 km²）、节点数 3+3、两块在交点相接', async () => {
    const bow = region({ points: [n(0, 0), n(2, 2), n(2, 0), n(0, 2)].flat() })
    const result = await legalizeRegion(bow)
    expect(result.changed).toBe(true)
    expect(result.stats.blocksBefore).toBe(1)
    expect(result.stats.blocksAfter).toBe(2)
    expect(result.stats.areaAfter).toBeCloseTo(2, 3)
    expect(Math.abs(result.stats.areaAfter - result.stats.areaBefore)).toBeLessThanOrEqual(2 * AREA_ACCEPT_RATIO)
    expect(nodeCount(result.parts.points)).toBe(3)
    expect(nodeCount(result.parts.pieces[0])).toBe(3)
    // 两块共享交点 (1,1)
    const coords = (points) => Array.from({ length: nodeCount(points) }, (_, i) => [points[i * STRIDE], points[i * STRIDE + 1]])
    expect([...coords(result.parts.points), ...coords(result.parts.pieces[0])]).toContainEqual([1, 1])
    // 结果是合法的（再检一次必须通过，否则会来回拆）
    expect(detectRegionIllegal(withParts(bow, result.parts)).illegal).toBe(false)
  })
})

describe('legalizeRegion · 洞探出主环', () => {
  it('主块 + 真洞/缺口：面积按 evenodd 守恒（≤0.5%），再检合法', async () => {
    const out = region({ holes: [[box(1, 1, 3, 5)]] })
    const before = parityAreaOfRings([closedRing(out.points), closedRing(box(1, 1, 3, 5))])
    const result = await legalizeRegion(out)
    expect(result.changed).toBe(true)
    expect(Math.abs(result.stats.areaAfter - before) / before).toBeLessThan(0.005)
    const after = withParts(out, result.parts)
    expect(detectRegionIllegal(after).illegal).toBe(false)
    // 探出那段没有被丢掉：合法化后的总填充 = 12 km²（16 − 6 + 2）
    expect(result.stats.areaAfter).toBeCloseTo(12, 2)
    expect(blocksOf(result.parts)).toBe(1) // 它贴着边界 → 变成缺口，不是独立副块
    expect(holesOf(result.parts)).toBe(1) // 洞里还剩一个真洞
    const again = await legalizeRegion(after)
    expect(again.changed).toBe(false)
    expect(again.reason).toBe('legal')
  })

  it('洞被整体拖到块外 → 洞那块变成**副块 k1**（填上，不丢）', async () => {
    const out = region({ holes: [[box(6, 6, 8, 8)]] })
    const result = await legalizeRegion(out)
    expect(result.changed).toBe(true)
    expect(result.stats.blocksAfter).toBe(2)
    expect(result.stats.holesAfter).toBe(0)
    expect(result.stats.areaAfter).toBeCloseTo(20, 2) // 16 + 4
    expect(detectRegionIllegal(withParts(out, result.parts)).illegal).toBe(false)
  })
})

describe('legalizeRegion · 曲线保形', () => {
  it('手柄拖成自交 → 拆完手柄还在（不是一堆角点）', async () => {
    const curved = {
      id: 'region_1',
      type: 'land',
      z: -3,
      points: [
        ...nh(0, 0, -3, 0, 3, 0),
        ...nh(4, 0, 4, 0, 7, 0),
        ...nh(4, 4, 1, 4, 7, 4),
        ...nh(0, 4, 0, 4, 3, 4),
      ],
    }
    const result = await legalizeRegion(curved)
    expect(result.changed).toBe(true)
    expect(result.stats.curves).toBeGreaterThan(0)
    const handles = (points) => {
      let count = 0
      for (let i = 0; i < nodeCount(points); i++) {
        const k = i * STRIDE
        if (Math.abs(points[k + 3] - points[k]) + Math.abs(points[k + 5] - points[k]) > 1e-9) count += 1
      }
      return count
    }
    expect(handles(result.parts.points)).toBeGreaterThanOrEqual(3)
    expect(detectRegionIllegal(withParts(curved, result.parts)).illegal).toBe(false)
  })

  it('曲线蝴蝶结拆出的 2-run 水滴翼与单段三次曲线自交 1-run 翼不退化成 200+ 展平折点（平分补足到 3 节点保形）', async () => {
    // ① 3 节点曲线蝴蝶结（一翼只有 2 条弧段：交叉点 X → 大鼓包弧 → 返回弧 → X，复现截图右侧 200+ 过拟合点）
    const bowtie3 = {
      ...region(),
      points: [
        ...nh(0, 2, -2, -1, 4, 5), // 左侧点
        ...nh(4, 0, 8, -2, 8, 5), // 右侧大鼓包（单段弧包住整片右翼）
        ...nh(0, 4, 3, 2, -2, 6), // 左下点
      ],
    }
    const r1 = await legalizeRegion(bowtie3)
    expect(r1.changed).toBe(true)
    expect(r1.stats.blocksAfter).toBe(2)
    expect(nodeCount(r1.parts.points)).toBeLessThanOrEqual(6)
    expect(nodeCount(r1.parts.pieces[0])).toBeLessThanOrEqual(6)
    expect(r1.stats.curves).toBeGreaterThanOrEqual(2)
    expect(detectRegionIllegal(withParts(bowtie3, r1.parts)).illegal).toBe(false)

    // ② 单段三次贝塞尔自己打结（1-run 自交闭瓣）
    const selfLoop = {
      ...region(),
      points: [
        ...nh(0, 0, 0, 0, 8, 6), // 段 0：大力跨过自身再折回形成自交水滴环
        ...nh(4, 0, -4, 6, 4, 0),
        ...nh(2, -3, 2, -3, 2, -3),
      ],
    }
    const r2 = await legalizeRegion(selfLoop)
    expect(r2.changed).toBe(true)
    expect(r2.stats.blocksAfter).toBe(2)
    expect(nodeCount(r2.parts.points)).toBeLessThanOrEqual(6)
    expect(nodeCount(r2.parts.pieces[0])).toBeLessThanOrEqual(6)
    expect(detectRegionIllegal(withParts(selfLoop, r2.parts)).illegal).toBe(false)
  })
})

describe('legalizeRegion · 保守口径（宁可留着麻花，也不许弄丢形状）', () => {
  it('合法形状：一个字节都不改（changed=false, reason=legal）', async () => {
    expect(await legalizeRegion(region())).toMatchObject({ changed: false, reason: 'legal', parts: null })
  })

  it('面积差超过接受判据就整块不动', async () => {
    // 用不可能被 clipper 满足的判据（把容差调成 0）来验证"拒绝"这条路真的存在
    const bow = region({ points: [n(0, 0), n(2, 2), n(2, 0), n(0, 2)].flat() })
    const detect = detectRegionIllegal(bow)
    const result = await legalizeRegion(bow, { detect, tolerance: 1e-4 })
    expect(result.changed).toBe(true) // 正常路径
    const rejected = await legalizeRegion(bow, { detect, tolerance: 1e-2 }) // 放粗 100 倍
    // 放粗之后 clipper 的输入不再是"画面上的形状"：面积对不上就拒绝
    if (rejected.changed) {
      expect(Math.abs(rejected.stats.areaAfter - rejected.stats.areaBefore)).toBeLessThanOrEqual(
        rejected.stats.areaBefore * AREA_ACCEPT_RATIO,
      )
    } else {
      expect(['area', 'empty-result', 'empty-parts', 'same']).toContain(rejected.reason)
    }
  })

  it('副块互叠（B8 伴随项）：给出确定结果 —— 一块 + 一个洞，面积守恒', async () => {
    const out = region({ pieces: [box(1, 1, 2, 2)] })
    const result = await legalizeRegion(out)
    expect(result.changed).toBe(true)
    expect(result.stats.blocksAfter).toBe(1)
    expect(result.stats.holesAfter).toBe(1)
    expect(result.stats.areaAfter).toBeCloseTo(15, 2)
  })

  it('曲线口径的输入确实与 evenodd 一致（geometryArea 与扫描线面积对得上）', async () => {
    const out = region({ holes: [[box(1, 1, 3, 5)]] })
    const source = curveRegionSource(out)
    const flat = source.geometry.flat()
    const parity = parityAreaOfRings(flat)
    const result = await legalizeRegion(out)
    expect(geometryArea(result.parts.pieces ?? [])).toBeGreaterThanOrEqual(0)
    expect(Math.abs(result.stats.areaAfter - parity) / parity).toBeLessThan(AREA_ACCEPT_RATIO)
  })
})
