import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { boxDecoration, pendingDecorations, selectionDecorations } from '../../src/l2-scene/decorate.js'
import { featureEntry, nodeEntry, ringEntry, segmentEntry } from '../../src/l4-hit/selection.js'

/**
 * 临时装饰层测试（波次 2 由 `l2-scene/decorate.js` 取代）
 *
 * 只断言"选中看得见"：每种条目都产出一个 DrawItem、几何/样式随类型正确；
 * 像素级观感不在单测里判（那是出图的事）。
 */

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 900, height: 600 })

const project = {
  version: 7,
  roads: [
    {
      id: 'road_1',
      points: [n(0, 0), n(2, 0)].flat(),
      closed: false,
      visible: true,
      locked: false,
    },
  ],
  regions: [
    {
      id: 'region_1',
      points: [n(0, 0), n(2, 0), n(2, 2), n(0, 2)].flat(),
      pieces: [[n(3, 0), n(4, 0), n(4, 1)].flat()],
      holes: [[[n(0.5, 0.5), n(1, 0.5), n(1, 1)].flat()], []],
      visible: true,
      locked: false,
    },
  ],
  rails: [],
  pois: [{ id: 'poi_1', x: 1, y: 1, visible: true, locked: false }],
  texts: [{ id: 'text_1', x: 2, y: 2, visible: true, locked: false }],
  basemaps: [],
  poiIcons: [],
  styles: [],
  meta: { name: 'e3-deco' },
}

const selectionOf = (...entries) => ({ level: entries.some((e) => e.type !== 'feature') ? 'sub' : 'feature', entries, active: entries[entries.length - 1] ?? null })

describe('selectionDecorations：选中看得见', () => {
  it('要素级：整条路拆成"每段 + 每个点"高亮，区域是 area 高亮（带 pieces / holes 子环）', () => {
    const items = selectionDecorations(project, selectionOf(featureEntry('road', 'road_1'), featureEntry('region', 'region_1')), VIEW)
    // road_1 只有 2 个节点、1 段 → 1 段 casing + 2 个点；区域 1 个 area
    expect(items).toHaveLength(4)

    const seg = items.find((item) => item.key === 'deco:road:road_1@s0')
    expect(seg.kind).toBe('casing')
    // 单段路：段几何就是这两个节点（新数组，内容相同）
    expect(seg.geometry.points).toEqual(project.roads[0].points)

    const dot = items.find((item) => item.key === 'deco:road:road_1@node1')
    expect(dot.kind).toBe('area')
    expect(dot.style.fill).toBe('#1B8DFF')

    const region = items.find((item) => item.key === 'deco:region:region_1')
    expect(region.kind).toBe('area')
    expect(region.geometry.subpaths).toHaveLength(2) // 1 个副块 + 1 个洞
  })

  it('框选待选：同一个点的 key 带 pending 前缀、颜色换成橙色', () => {
    const items = pendingDecorations(project, [nodeEntry('road', 'road_1', 0), segmentEntry('road', 'road_1', 0)], VIEW)
    expect(items).toHaveLength(2)
    const dot = items.find((item) => item.key === 'deco:pending:road:road_1@node0')
    expect(dot.style.stroke).toBe('#FF8A00')
    const seg = items.find((item) => item.key === 'deco:pending:road:road_1@s0')
    expect(seg.style.dash).toEqual([5, 3])
  })

  it('POI / 文字：锚点画圈（area + fill）', () => {
    const items = selectionDecorations(project, selectionOf(featureEntry('poi', 'poi_1'), featureEntry('text', 'text_1')), VIEW)
    expect(items).toHaveLength(2)
    expect(items[0].key).toBe('deco:poi:poi_1')
    expect(items[0].kind).toBe('area')
    expect(items[0].geometry.closed).toBe(true)
    expect(items[0].geometry.points.length).toBe(16 * 7)
    expect(items[0].style.fill).not.toBe('none')
  })

  it('子级：节点 / 段 / 环各有一个高亮', () => {
    const items = selectionDecorations(
      project,
      selectionOf(
        nodeEntry('road', 'road_1', 0),
        segmentEntry('road', 'road_1', 0),
        ringEntry('region', 'region_1', 0),
      ),
      VIEW,
    )
    expect(items).toHaveLength(3)
    expect(items[0].kind).toBe('area') // 节点 = 圆
    expect(items[0].style.fill).not.toBe('none')
    expect(items[1].kind).toBe('casing') // 段 = 粗线
    expect(items[1].geometry.points.length).toBe(2 * 7)
    expect(items[2].kind).toBe('area') // 环 = polyline 环
    expect(items[2].geometry.closed).toBe(true)
  })

  it('空选区 → []', () => {
    expect(selectionDecorations(project, { level: 'feature', entries: [], active: null }, VIEW)).toEqual([])
  })
})

describe('boxDecoration：框选预览', () => {
  it('屏幕矩形 → 世界多边形（4 个节点、闭合、虚线）', () => {
    const item = boxDecoration({ minX: 10, minY: 20, maxX: 110, maxY: 70 }, VIEW)
    expect(item.kind).toBe('area')
    expect(item.geometry.closed).toBe(true)
    expect(item.geometry.points.length).toBe(4 * 7)
    expect(item.style.dash.length).toBeGreaterThan(0)
    // 10 px @200 → 0.05 km；20 px → 0.1 km
    expect(item.geometry.points[0]).toBeCloseTo(0.05, 9)
    expect(item.geometry.points[1]).toBeCloseTo(0.1, 9)
  })
})
