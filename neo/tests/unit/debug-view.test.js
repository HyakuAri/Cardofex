import { afterEach, describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { resetDebug, setDebug } from '../../src/debug.js'
import { addressOf, clearLog, formatEvent, logSnapshot, record } from '../../src/debug-log.js'
import { debugDecorations, regionDebugLines, regionDebugSnapshot, ringTagOf, segmentLevels } from '../../src/l4-tools/debug-decorate.js'
import { formatAddress } from '../../src/l4-hit/selection.js'

/**
 * 2026-12-04 · 调试可见性（D26）
 *
 * 只测"看得见的东西"：编号文本、段 level、地址写法、事件流。
 * 像素位置不测（那是截图的事）。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 700 })

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

function project(over = {}) {
  return {
    version: 7,
    roads: [
      {
        id: 'road_1',
        points: [n(0, 0), n(1, 0), n(2, 0)].flat(),
        closed: false,
        level: 0,
        visible: true,
        locked: false,
        spans: [
          { from: 0, to: 0, kind: 'ground', level: 0 },
          { from: 1, to: 1, kind: 'bridge', level: 1 },
        ],
      },
    ],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    basemaps: [],
    junctions: [],
    pins: [],
    ...over,
  }
}

/** 一块地 = 主环 4 点 + 1 个洞 + 1 个副块（三条环，正好覆盖 k / h 两段） */
function regionProject() {
  const main = [n(0, 0), n(2, 0), n(2, 2), n(0, 2)].flat()
  const hole = [n(0.5, 0.5), n(1, 0.5), n(1, 1), n(0.5, 1)].flat()
  const piece = [n(3, 0), n(4, 0), n(4, 1), n(3, 1)].flat()
  return project({
    regions: [
      { id: 'region_1', type: 'land', z: -3, points: main, pieces: [piece], holes: [[hole]], visible: true, locked: false },
    ],
  })
}

afterEach(() => {
  setDebug(false)
  resetDebug()
  clearLog()
})

describe('segmentLevels', () => {
  it('有 spans 时按段给 level；没有 spans 时全是 road.level', () => {
    expect(segmentLevels(project().roads[0])).toEqual([0, 1])
    const plain = { ...project().roads[0], spans: [], level: 1 }
    expect(segmentLevels(plain)).toEqual([1, 1])
  })
})

describe('debugDecorations（画布编号）', () => {
  it('关闭调试时什么都不画', () => {
    setDebug(false)
    resetDebug()
    expect(debugDecorations(project(), VIEW, {})).toEqual([])
  })

  it('打开后画出 路名 / 节点号 / 段号（带 level）', () => {
    setDebug(true)
    const items = debugDecorations(project(), VIEW, {})
    const texts = items.filter((item) => item.kind === 'text').map((item) => item.text)
    expect(texts).toContain('road_1 L0 3n')
    expect(texts).toContain('#0')
    expect(texts).toContain('#2')
    expect(texts).toContain('s0 L0')
    expect(texts).toContain('s1 L1')
    expect(items.some((item) => item.key === 'dbg:dot:road_1:1')).toBe(true)
  })

  it('选中 / 悬停的点会换颜色（编号仍在）', () => {
    setDebug(true)
    const selection = { level: 'sub', entries: [{ kind: 'road', id: 'road_1', type: 'node', node: 1 }] }
    const items = debugDecorations(project(), VIEW, { selection })
    const dot = items.find((item) => item.key === 'dbg:dot:road_1:1')
    expect(dot.style.fill).toBe('#0B7A44')
    expect(items.some((item) => item.text === '#1')).toBe(true)
  })

  it('吸附目标画出 SNAP 行与方框', () => {
    setDebug(true)
    const status = { snap: { type: 'node', road: 'road_1', node: 2, x: 2, y: 0, dist: 4.2 } }
    const items = debugDecorations(project(), VIEW, { status })
    expect(items.some((item) => item.key === 'dbg:snap-box')).toBe(true)
    const label = items.find((item) => item.key === 'dbg:snap-label')
    expect(label.text).toBe('SNAP node road_1#n2 d=4.2')
  })
})

/* ============================================================
 * 地块的调试信息（E-5 增补：每个角 / 每条边 / 每条环）
 * ============================================================ */

describe('ringTagOf', () => {
  it('主环空、洞 h、副块 k、副块的洞 kh', () => {
    expect(ringTagOf({ ring: 0, hole: null })).toBe('')
    expect(ringTagOf({ ring: 0, hole: 0 })).toBe('h0')
    expect(ringTagOf({ ring: 2, hole: null })).toBe('k2')
    expect(ringTagOf({ ring: 1, hole: 0 })).toBe('k1h0')
  })
})

describe('画面的地块编号（与道路同一套写法）', () => {
  it('地块头 / 环标签 / 每个角 / 每条边都画出来（洞与副块带 k·h 前缀）', () => {
    setDebug(true)
    const items = debugDecorations(regionProject(), VIEW, {})
    const texts = items.filter((item) => item.kind === 'text').map((item) => item.text)
    // 头：id / type / z / 块数 / 洞数
    expect(texts).toContain('region_1 land z-3 2块 1洞')
    // 主环：`#i` / `s{i}`
    for (let i = 0; i < 4; i++) {
      expect(texts).toContain(`#${i}`)
      expect(texts).toContain(`s${i}`)
    }
    // 洞：h0 前缀 + 单独的环标签
    expect(texts).toContain('h0 4n')
    for (let i = 0; i < 4; i++) {
      expect(texts).toContain(`h0#${i}`)
      expect(texts).toContain(`h0s${i}`)
    }
    // 副块：k1 前缀
    expect(texts).toContain('k1 4n')
    for (let i = 0; i < 4; i++) {
      expect(texts).toContain(`k1#${i}`)
      expect(texts).toContain(`k1s${i}`)
    }
    // 点 / 边都有装饰 key（12 个角 = 3 条环 × 4；边同理）
    expect(items.filter((item) => item.key.startsWith('dbg:region-dot:')).length).toBe(12)
    expect(items.filter((item) => item.key.startsWith('dbg:region-node:')).length).toBe(12)
    expect(items.filter((item) => item.key.startsWith('dbg:region-seg:')).length).toBe(12)
  })

  it('选中洞上的角 → 那个角变绿（不同环的同号角互不冒充）', () => {
    setDebug(true)
    const selection = { level: 'sub', entries: [{ kind: 'region', id: 'region_1', type: 'node', node: 1, ring: 0, hole: 0 }] }
    const items = debugDecorations(regionProject(), VIEW, { selection })
    const holeDot = items.find((item) => item.key === 'dbg:region-dot:region_1:0:0:1')
    const mainDot = items.find((item) => item.key === 'dbg:region-dot:region_1:0:x:1')
    expect(holeDot.style.fill).toBe('#0B7A44')
    expect(mainDot.style.fill).toBe('#FFFFFF')
  })

  it('悬停洞上的边 → 标签用带 h 的地址（与命中条目同一写法）', () => {
    setDebug(true)
    const status = {
      hit: { entry: { kind: 'region', id: 'region_1', type: 'segment', seg: 2, ring: 0, hole: 0 }, dist: 3.2 },
      cursor: { x: 200, y: 100 },
    }
    const items = debugDecorations(regionProject(), VIEW, { status })
    const label = items.find((item) => item.key === 'dbg:hover')
    expect(label.text).toContain('region:region_1@k0h0s2')
  })
})

describe('地块调试摘要 / 快照（面板与 __neo.debug 共用）', () => {
  it('面板两行：要素一行、环清单一行', () => {
    const lines = regionDebugLines(regionProject().regions)
    expect(lines[0]).toBe('region_1 land z-3 2块 1洞')
    expect(lines[1]).toBe('  k0 4n  h0 4n  k1 4n')
  })

  it('快照：每条环一个地址、逐点坐标、逐边地址', () => {
    const [region] = regionDebugSnapshot(regionProject().regions)
    expect(region.rings.map((ring) => ring.address)).toEqual([
      'region:region_1@k0',
      'region:region_1@k0h0',
      'region:region_1@k1',
    ])
    expect(region.rings[0].points).toEqual([
      [0, 0, 0],
      [2, 0, 0],
      [2, 2, 0],
      [0, 2, 0],
    ])
    expect(region.rings[1].segments).toEqual([
      'region:region_1@k0h0s0',
      'region:region_1@k0h0s1',
      'region:region_1@k0h0s2',
      'region:region_1@k0h0s3',
    ])
    // 逐点 / 逐环的个数与几何一致
    expect(region.rings.map((ring) => ring.nodes)).toEqual([4, 4, 4])
    expect(region.nodes).toBe(4)
    expect(region.pieces).toEqual([4])
    expect(region.holes).toEqual([[4]])
  })
})

describe('debug-log（事件流）', () => {
  it('调试关闭时不记录；打开后能拿到格式化的一行', () => {
    setDebug(false)
    resetDebug()
    record('pointerdown', { x: 1, y: 2 })
    expect(logSnapshot()).toHaveLength(0)

    setDebug(true)
    record('pen.point', { x: 10, y: 20, snap: 'node road_1#n1', ctrl: true })
    const events = logSnapshot()
    expect(events).toHaveLength(1)
    const line = formatEvent(events[0])
    expect(line).toContain('pen.point')
    expect(line).toContain('x=10')
    expect(line).toContain('ctrl=true')
  })

  it('地址写法统一：节点 / 段 / 要素', () => {
    expect(addressOf({ kind: 'road', id: 'road_1', type: 'node', node: 3 })).toBe('road:road_1#n3')
    expect(addressOf({ kind: 'road', id: 'road_1', type: 'segment', seg: 2 })).toBe('road:road_1@s2')
    expect(addressOf({ kind: 'road', id: 'road_1', type: 'feature' })).toBe('road:road_1(feature)')
  })

  it('地块的地址与选区的 `formatAddress` 逐字一致（环 / 洞 / 边 / 环本体）', () => {
    const entries = [
      { kind: 'region', id: 'region_1', type: 'node', node: 2, ring: 0 },
      { kind: 'region', id: 'region_1', type: 'node', node: 1, ring: 0, hole: 0 },
      { kind: 'region', id: 'region_1', type: 'node', node: 3, ring: 2 },
      { kind: 'region', id: 'region_1', type: 'segment', seg: 3, ring: 0 },
      { kind: 'region', id: 'region_1', type: 'segment', seg: 2, ring: 1, hole: 0 },
      { kind: 'region', id: 'region_1', type: 'ring', ring: 0 },
      { kind: 'region', id: 'region_1', type: 'ring', ring: 1, hole: 0 },
      { kind: 'road', id: 'road_1', type: 'node', node: 3 },
      { kind: 'road', id: 'road_1', type: 'segment', seg: 2 },
    ]
    // 要素级故意不同：调试面板把 `feature` 写成 `road:road_1(feature)`，一眼能和子级区分
    expect(addressOf({ kind: 'road', id: 'road_1', type: 'feature' })).toBe('road:road_1(feature)')
    expect(formatAddress({ kind: 'road', id: 'road_1', type: 'feature' })).toBe('road:road_1')
    for (const entry of entries) expect(addressOf(entry)).toBe(formatAddress(entry))
  })
})
