import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { applyBoxSelect, boxRectOf } from '../../src/l4-tools/box-select.js'
import { featureEntry, segmentEntry } from '../../src/l4-hit/selection.js'

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

function road(id, list) {
  return {
    id,
    points: list.flat(),
    closed: false,
    style: { width: 20, step: 3 },
    lanes: { count: 1, divided: false, separator: 0 },
    visible: true,
    locked: false,
  }
}

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 900, height: 600 })

function makeProject() {
  return {
    version: 7,
    roads: [road('road_1', [n(0, 0), n(2, 0)]), road('road_2', [n(0, 1), n(2, 1)])],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    basemaps: [],
    poiIcons: [],
    styles: [],
    meta: { name: 'e3-box' },
  }
}

const selectionOf = (...entries) => ({ level: 'feature', entries, active: entries[entries.length - 1] ?? null })

describe('boxRectOf：两点 → 归一化矩形', () => {
  it('任意方向都归一化（不做 AutoCAD 的窗口/交叉）', () => {
    expect(boxRectOf({ x: 30, y: 40 }, { x: 10, y: 20 })).toEqual({ minX: 10, minY: 20, maxX: 30, maxY: 40 })
    expect(boxRectOf({ x: 10, y: 20 }, { x: 30, y: 40 })).toEqual({ minX: 10, minY: 20, maxX: 30, maxY: 40 })
  })
})

describe('applyBoxSelect：几何 + 集合运算（2026-12-04：框选产出点 / 段）', () => {
  const project = makeProject()

  it('Ctrl = 替换：框住哪一段就选哪一段（粒度留在 sub）', () => {
    const result = applyBoxSelect({
      project,
      view: VIEW,
      rect: { minX: 50, minY: -20, maxX: 250, maxY: 20 },
      selection: selectionOf(featureEntry('road', 'road_2')),
      modifiers: { ctrl: true },
    })
    expect(result.rejected).toBeUndefined()
    expect(result.selection.level).toBe('sub')
    expect(result.selection.entries).toEqual([segmentEntry('road', 'road_1', 0)])
    expect(result.count).toBe(1)
  })

  it('Ctrl+Shift = 并；Ctrl+Alt = 差；Ctrl+Shift+Alt = 交（在段上做集合运算）', () => {
    const rect2 = { minX: 50, minY: 180, maxX: 250, maxY: 220 }
    const add = applyBoxSelect({
      project,
      view: VIEW,
      rect: rect2,
      selection: selectionOf(segmentEntry('road', 'road_1', 0)),
      modifiers: { ctrl: true, shift: true },
    })
    expect(add.selection.entries).toEqual([segmentEntry('road', 'road_1', 0), segmentEntry('road', 'road_2', 0)])

    const subtract = applyBoxSelect({
      project,
      view: VIEW,
      rect: rect2,
      selection: selectionOf(segmentEntry('road', 'road_1', 0), segmentEntry('road', 'road_2', 0)),
      modifiers: { ctrl: true, alt: true },
    })
    expect(subtract.selection.entries).toEqual([segmentEntry('road', 'road_1', 0)])

    const intersect = applyBoxSelect({
      project,
      view: VIEW,
      rect: rect2,
      selection: selectionOf(segmentEntry('road', 'road_1', 0)),
      modifiers: { ctrl: true, shift: true, alt: true },
    })
    expect(intersect.selection.entries).toEqual([])
  })

  it('没有上限：框住多少收多少（E-5 定稿删掉 rejected 分支）', () => {
    const result = applyBoxSelect({
      project,
      view: VIEW,
      rect: { minX: 0, minY: -20, maxX: 400, maxY: 220 },
      selection: selectionOf(featureEntry('road', 'road_1')),
      modifiers: { ctrl: true },
    })
    expect(result.rejected).toBeUndefined()
    expect(result.count).toBe(6) // 2 条路 ×（2 个点 + 1 段）
    expect(result.selection.entries).toHaveLength(6)
  })
})
