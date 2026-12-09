import { describe, expect, it } from 'vitest'
import { migrate } from '../../src/l0-model/schema.js'
import { createStore } from '../../src/l5-store/index.js'
import {
  setCategoryLockedCommand,
  setCategoryVisibilityCommand,
  setFeatureLockedCommand,
  setFeatureVisibilityCommand,
} from '../../src/l5-commands/visibility.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { hitTest } from '../../src/l4-hit/index.js'
import { createView } from '../../src/l0-geom/view.js'

function sampleProject() {
  return migrate({
    version: 8,
    roads: [
      { id: 'road_1', category: 'major', points: [0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 2, 0, 2, 0] },
      { id: 'road_2', category: 'minor', points: [0, 1, 0, 0, 1, 0, 1, 2, 1, 0, 2, 1, 2, 1] },
    ],
    regions: [],
    rails: [],
    pois: [],
  })
}

describe('l5-commands/visibility：显隐（visible）与锁定（locked）严格分离', () => {
  it('单要素显隐与锁定互不干扰且支持撤销重做', () => {
    const store = createStore({ project: sampleProject(), storage: null })

    // 隐藏 road_1：只改 visible，不碰 locked
    store.dispatch(setFeatureVisibilityCommand('road', 'road_1', false))
    let r1 = store.getState().project.roads[0]
    expect(r1.visible).toBe(false)
    expect(r1.locked).toBeFalsy()

    // 幂等：重复隐藏不落空历史步
    const before = store.getState().project
    store.dispatch(setFeatureVisibilityCommand('road', 'road_1', false))
    expect(store.getState().project).toBe(before)

    // 锁定 road_2：仍然可见但已锁定
    store.dispatch(setFeatureLockedCommand('road', 'road_2', true))
    const r2 = store.getState().project.roads[1]
    expect(r2.visible).not.toBe(false)
    expect(r2.locked).toBe(true)

    // 撤销恢复 road_2 解锁
    store.undo()
    expect(store.getState().project.roads[1].locked).toBe(false)
    // 再撤销恢复 road_1 可见
    store.undo()
    expect(store.getState().project.roads[0].visible).toBe(true)
  })

  it('类别级显隐与锁定分别作用于整组要素', () => {
    const store = createStore({ project: sampleProject(), storage: null })
    store.dispatch(setCategoryVisibilityCommand('road', false))
    expect(store.getState().project.roads.every((r) => r.visible === false)).toBe(true)
    expect(store.getState().project.roads.every((r) => !r.locked)).toBe(true)

    store.dispatch(setCategoryLockedCommand('road', true))
    expect(store.getState().project.roads.every((r) => r.locked === true)).toBe(true)
    expect(store.getState().project.roads.every((r) => r.visible === false)).toBe(true)

    store.dispatch(setCategoryVisibilityCommand('road', true))
    expect(store.getState().project.roads.every((r) => r.visible === true)).toBe(true)
    expect(store.getState().project.roads.every((r) => r.locked === true)).toBe(true)
  })

  it('visible=false 不绘制也不可命中；locked=true 照常绘制但不可命中', () => {
    const view = createView({ scale: 100, offsetX: 200, offsetY: 200, width: 600, height: 400 })
    const p = sampleProject()

    // 隐藏 road_1，锁定 road_2
    const pHiddenLocked = {
      ...p,
      roads: [
        { ...p.roads[0], visible: false, locked: false },
        { ...p.roads[1], visible: true, locked: true },
      ],
    }

    const scene = buildScene(pHiddenLocked, view)
    expect(scene.items.some((it) => it.key.includes(':road_1:'))).toBe(false)
    expect(scene.items.some((it) => it.key.includes(':road_2:'))).toBe(true)

    // 命中测试：road_1 隐藏不可中，road_2 锁定不可中
    const h1 = hitTest(pHiddenLocked, view, { x: 300, y: 200 }, { level: 'feature' }).hit
    const h2 = hitTest(pHiddenLocked, view, { x: 300, y: 300 }, { level: 'feature' }).hit
    expect(h1).toBeNull()
    expect(h2).toBeNull()
  })
})
