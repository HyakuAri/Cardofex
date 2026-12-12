import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { boxTest } from '../../src/l4-hit/index.js'
import { applyBoxSelect } from '../../src/l4-tools/box-select.js'
import { emptySelection, raiseToFeatures, settleBox } from '../../src/l4-hit/selection.js'
import { selectionDecorations, pendingDecorations } from '../../src/l2-scene/decorate.js'
import { createStore } from '../../src/l5-store/index.js'
import { formatStatus } from '../../src/l6-ui/statusbar.js'

const view = createView({ scale: 10, width: 1200, height: 1200 })
const project = {
  roads: Array.from({ length: 60 }, (_, i) => {
    const points = []
    for (let n = 0; n < 50; n++) points.push(n, i, 0, n, i, n, i)
    return { id: 'road_' + i, points, closed: i % 2 === 0, locked: i === 1, visible: i !== 2 }
  }),
}
const all = { minX: -1, minY: -1, maxX: 600, maxY: 600 }
const part = { ...all, minX: 145, maxX: 311, maxY: 175 }
const outside = { ...all, minX: 601, maxX: 700 }
const ctrl = { ctrl: true }
function select(selection, rect, modifiers = ctrl) {
  return applyBoxSelect({ project, view, rect, selection, modifiers }).selection
}
function reference(selection, rect, modifiers) {
  const { candidates } = boxTest(project, view, rect)
  return settleBox(project, selection, candidates, modifiers).selection
}

describe('大选区与逐条运算一致', () => {
  it('保留闭环末段，剔除锁定与隐藏，状态栏和高亮不需要展开数组', () => {
    const selection = select(emptySelection(), all)
    expect(selection.paths.count).toBe(5771)
    expect(selection.paths.groups).toHaveLength(58)
    const store = createStore({ project })
    store.setSelection(selection, { normalize: false })
    expect(store.getState().selection).toBe(selection)
    expect(formatStatus(store.getState())).toContain('点 2900 / 段 2871')
    expect(selectionDecorations(project, selection, view)).toHaveLength(1)
    expect(pendingDecorations(project, selection, view)).toHaveLength(1)
    expect(selection.entries).toEqual(boxTest(project, view, all).candidates)
    expect(selection.active).toBe(selection.entries.at(-1))
    const raised = raiseToFeatures(selection)
    expect(raised.entries).toHaveLength(58)
    expect(selectionDecorations(project, raised, view)).toHaveLength(1)
  })

  it.each([
    { ctrl: true, alt: true },
    { ctrl: true, shift: true },
    { ctrl: true, shift: true, alt: true },
  ])('部分命中和空框 %o', modifiers => {
    const base = select(emptySelection(), all)
    for (const rect of [part, outside]) {
      const actual = select(base, rect, modifiers)
      const expected = reference({ ...base }, rect, modifiers)
      expect(actual.entries).toEqual(expected.entries)
      expect(actual.active).toEqual(expected.active)
      if (actual.active) expect(actual.entries).toContain(actual.active)
    }
  })

  it('先减再加保留新条目的追加顺序与活动项', () => {
    const base = select(null, all)
    const sub = select(base, part, { ctrl: true, alt: true })
    const result = select(sub, all, { ctrl: true, shift: true })
    const expected = reference({ ...sub }, all, { ctrl: true, shift: true })
    expect(result.entries).toEqual(expected.entries)
    expect(result.active).toEqual(expected.active)
    expect(raiseToFeatures(result)).toEqual(raiseToFeatures(expected))
  })

  it('交集可保留非末尾活动项', () => {
    const sub = select(select(null, all), part, { ctrl: true, alt: true })
    const added = select(sub, part, { ctrl: true, shift: true })
    const result = select(added, all, { ctrl: true, shift: true, alt: true })
    expect(result.active).toEqual(added.active)
    expect(result.active).not.toEqual(result.entries.at(-1))
    expect(result.entries).toContain(result.active)
  })

  it('重复或过期地址仍走规范化', () => {
    const { candidates } = boxTest(project, view, all)
    const stale = { ...candidates.at(-1), seg: 100 }
    const result = settleBox(project, null, [...candidates, stale, candidates[0]], ctrl)
    expect(result.stats.stale).toBe(1)
    expect(result.selection.entries).toEqual(candidates)
  })
})
