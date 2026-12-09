import { describe, expect, it } from 'vitest'
import { createFilters } from '../../src/l4-hit/index.js'
import { featureEntry, nodeEntry } from '../../src/l4-hit/selection.js'
import { FILTER_STORAGE_KEY, createStore, readStoredFilters, writeStoredFilters } from '../../src/l5-store/index.js'

/**
 * E-2 状态中心测试（D6 事务 / 撤销；规范 §6.1 §2.4 §11.7；B6 数据流）
 *
 * 只测**纯 JS 能观测的东西**：对象身份（结构共享）、历史步数、选区清理计数、
 * 粘住的过滤器、事件次数。渲染 / DOM 一律不碰。
 */

function nodes(list) {
  return list.flat()
}

/** 6 个节点的直路 + 一个区域；road_2 用于锁定用例 */
function makeProject(over = {}) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: [
      {
        id: 'road_1',
        points: nodes([
          [0, 0, 0, 0, 0, 0, 0],
          [1, 0, 0, 1, 0, 1, 0],
          [2, 0, 0, 2, 0, 2, 0],
          [3, 0, 0, 3, 0, 3, 0],
          [4, 0, 0, 4, 0, 4, 0],
          [5, 0, 0, 5, 0, 5, 0],
        ]),
        closed: false,
        visible: true,
        locked: false,
      },
      {
        id: 'road_2',
        points: nodes([
          [0, 1, 0, 0, 1, 0, 1],
          [1, 1, 0, 1, 1, 1, 1],
        ]),
        closed: false,
        visible: true,
        locked: over.lockRoad2 === true,
      },
    ],
    regions: [
      {
        id: 'region_1',
        points: nodes([
          [0, 0, 0, 0, 0, 0, 0],
          [1, 0, 0, 1, 0, 1, 0],
          [1, 1, 0, 1, 1, 1, 1],
          [0, 1, 0, 0, 1, 0, 1],
        ]),
        pieces: [],
        holes: [[]],
        closed: true,
        visible: true,
        locked: false,
      },
    ],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    meta: { name: 'e2-store', created: 0, modified: 0 },
    ...over,
  }
}

/** 平移 road_1（模拟移动命令：纯函数换新对象，其余共享） */
function moveCommand(dx) {
  return {
    id: 'move',
    label: `move ${dx}`,
    apply: (project) => ({
      ...project,
      roads: project.roads.map((road) =>
        road.id === 'road_1'
          ? {
              ...road,
              points: road.points.map((value, i) => (i % 7 === 0 || i % 7 === 3 || i % 7 === 5 ? value + dx : value)),
            }
          : road,
      ),
    }),
  }
}

/** 把 road_1 截成 2 个节点（模拟删点/拆分：让节点地址失效） */
const shortenCommand = {
  id: 'shorten',
  label: 'shorten',
  apply: (project) => ({
    ...project,
    roads: project.roads.map((road) => (road.id === 'road_1' ? { ...road, points: road.points.slice(0, 14) } : road)),
  }),
}

const noopCommand = { id: 'noop', label: 'noop', apply: (project) => project }

function fakeStorage() {
  const map = new Map()
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  }
}

/** 选区（`level` 由条目自己推；测试里懒得每次写全） */
function sel(...entries) {
  return { level: 'feature', entries, active: entries.length ? entries[entries.length - 1] : null }
}

/* ============================================================
 * 初始状态 / 派发 / 撤销
 * ============================================================ */

describe('状态与撤销（D6）', () => {
  it('初始：project 原样、空选区、吸附开、无历史', () => {
    const project = makeProject()
    const store = createStore({ project, storage: null })
    const state = store.getState()
    expect(state.project).toBe(project)
    expect(state.selection).toEqual({ level: 'feature', entries: [], active: null })
    expect(state.snap).toBe(true)
    expect(state.canUndo).toBe(false)
    expect(state.canRedo).toBe(false)
    expect(state.transaction).toBeNull()
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('dispatch → 一步；undo 回到原对象、redo 回到新对象（结构共享 = 对象身份）', () => {
    const project = makeProject()
    const store = createStore({ project, storage: null })
    const next = store.dispatch(moveCommand(1))

    expect(next).not.toBe(project)
    expect(store.getState().project).toBe(next)
    expect(store.getState().canUndo).toBe(true)

    const undone = store.undo()
    expect(undone).toEqual({ ok: true, project })
    expect(store.getState().project).toBe(project)
    expect(store.getState().canRedo).toBe(true)

    const redone = store.redo()
    expect(redone.project).toBe(next)
    expect(store.storeStats()).toMatchObject({ dispatches: 1, pushed: 1, undone: 1, redone: 1 })
  })

  it('命令返回同一对象 = 无变化：不落历史、计数 skipped', () => {
    const store = createStore({ project: makeProject(), storage: null })
    expect(store.dispatch(noopCommand)).toBeNull()
    expect(store.getState().canUndo).toBe(false)
    expect(store.storeStats()).toMatchObject({ dispatches: 1, pushed: 0, skipped: 1 })
  })

  it('dispatch 非命令对象直接抛 TypeError（不静默吞掉接线错误）', () => {
    const store = createStore({ project: makeProject(), storage: null })
    expect(() => store.dispatch({ id: 'x' })).toThrow(TypeError)
  })

  it('空历史时 undo / redo 返回 ok:false，不抛错', () => {
    const store = createStore({ project: makeProject(), storage: null })
    expect(store.undo()).toEqual({ ok: false, reason: 'empty' })
    expect(store.redo()).toEqual({ ok: false, reason: 'empty' })
  })
})

/* ============================================================
 * 事务（规范 §6.1：一次拖动 = 一个事务）
 * ============================================================ */

describe('事务：一次拖动 = 一个事务（§6.1 / D6）', () => {
  it('拖动中多次 dispatch 只落 1 步；undo 一次回到拖动前', () => {
    const project = makeProject()
    const store = createStore({ project, storage: null })

    store.beginTransaction('drag')
    store.dispatch(moveCommand(1))
    store.dispatch(moveCommand(1))
    store.dispatch(moveCommand(1))
    expect(store.storeStats().history.steps).toBe(0) // 还没提交
    expect(store.getState().transaction).toMatchObject({ active: true, label: 'drag' })

    const committed = store.commitTransaction()
    expect(committed).toEqual({ committed: true, steps: 1 })
    expect(store.storeStats().history.steps).toBe(1)

    store.undo()
    expect(store.getState().project).toBe(project)
  })

  it('草稿没变 → 提交 0 步', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.beginTransaction('click')
    expect(store.commitTransaction()).toEqual({ committed: false, steps: 0 })
    expect(store.getState().canUndo).toBe(false)
  })

  it('Esc 回滚：草稿丢弃、不留历史、选区还原', () => {
    const project = makeProject()
    const store = createStore({ project, storage: null })
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', 5)], active: nodeEntry('road', 'road_1', 5) })

    store.beginTransaction('drag')
    store.dispatch(shortenCommand) // 节点 5 在这份草稿里失效 → 选区会被清理
    expect(store.getState().selection.entries).toEqual([])

    expect(store.rollbackTransaction()).toBe(true)
    expect(store.getState().project).toBe(project)
    // 回滚后选区还原（选区本身仍不进历史）
    expect(store.getState().selection.entries).toEqual([nodeEntry('road', 'road_1', 5)])
    expect(store.storeStats().history.steps).toBe(0)
  })

  it('嵌套事务抛错；事务中撤销被拒绝；无事务时 commit/rollback 安全返回', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.beginTransaction('drag')
    expect(() => store.beginTransaction('again')).toThrow('已有事务在跑')
    expect(store.undo()).toEqual({ ok: false, reason: 'transaction' })
    store.commitTransaction()
    expect(store.commitTransaction()).toEqual({ committed: false, steps: 0 })
    expect(store.rollbackTransaction()).toBe(false)
  })
})

/* ============================================================
 * 选区（规范 §11.7：不进撤销；数据变化后清理）
 * ============================================================ */

describe('选区不进撤销，但每次数据变化后清理（§11.7 / 不变量 5–7）', () => {
  it('数据变化让地址失效 → 剔除并计数，不抛错', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.setSelection({ level: 'sub', entries: [nodeEntry('road', 'road_1', 5)], active: nodeEntry('road', 'road_1', 5) })
    expect(store.getState().selection.entries).toHaveLength(1)

    store.dispatch(shortenCommand)
    expect(store.getState().selection.entries).toEqual([])
    expect(store.storeStats().selection).toMatchObject({ stale: 1, kept: 0 })
  })

  it('数据变化不影响仍然有效的选区', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.setSelection(sel(featureEntry('road', 'road_1')))
    store.dispatch(moveCommand(2))
    expect(store.getState().selection.entries).toEqual([featureEntry('road', 'road_1')])
  })

  it('锁定要素进不了选区（不变量 5）', () => {
    const store = createStore({ project: makeProject({ lockRoad2: true }), storage: null })
    store.setSelection(sel(featureEntry('road', 'road_2')))
    expect(store.getState().selection.entries).toEqual([])
    expect(store.storeStats().selection).toMatchObject({ locked: 1 })
  })

  it('撤销后按新数据清理选区', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.dispatch(shortenCommand)
    store.setSelection(sel(featureEntry('road', 'road_1')))
    store.undo() // 回到 6 节点：road_1 仍存在 → 选区保留
    expect(store.getState().selection.entries).toEqual([featureEntry('road', 'road_1')])

    store.redo() // 再回到 2 节点：road_1 仍存在 → 仍保留
    expect(store.getState().selection.entries).toEqual([featureEntry('road', 'road_1')])
  })
})

/* ============================================================
 * 过滤器（D18.5 / §2.4：二级、粘住、不进存档）
 * ============================================================ */

describe('过滤器：二级、粘住、不进存档', () => {
  it('setFilters 写存储；新 store 读回同一份', () => {
    const storage = fakeStorage()
    const a = createStore({ project: makeProject(), storage })
    a.setFilters({ kinds: { region: false } })
    expect(storage.map.has(FILTER_STORAGE_KEY)).toBe(true)

    const b = createStore({ project: makeProject(), storage })
    expect(b.getState().filters.kinds.region).toBe(false)
    expect(b.getState().filters.kinds.road).toBe(true)
  })

  it('全部恢复开启 → 存储里不再有"关闭项"，新 store 回默认', () => {
    const storage = fakeStorage()
    const a = createStore({ project: makeProject(), storage })
    a.setFilters({ kinds: { region: false } })
    a.setFilters({ kinds: { region: true } })
    expect(readStoredFilters(storage)).toBeNull()
    expect(createStore({ project: makeProject(), storage }).getState().filters.kinds.region).toBe(true)
  })

  it('道路等级子项也粘住', () => {
    const storage = fakeStorage()
    createStore({ project: makeProject(), storage }).setFilters({ roadCategories: ['primary'] })
    const loaded = createStore({ project: makeProject(), storage }).getState().filters
    expect(loaded.roadCategories).toEqual(new Set(['primary']))
  })

  it('空类别集合 ≠ 不筛（"一个类别都不放过"是可表达的状态）', () => {
    const storage = fakeStorage()
    const a = createStore({ project: makeProject(), storage })
    a.setFilters({ roadCategories: [] })
    expect(a.getState().filters.roadCategories).toEqual(new Set())
    expect(createStore({ project: makeProject(), storage }).getState().filters.roadCategories).toEqual(new Set())
  })

  it('坏数据 / 存储抛错都静默回默认，不影响启动', () => {
    const storage = fakeStorage()
    storage.map.set(FILTER_STORAGE_KEY, '{ 坏 json')
    expect(readStoredFilters(storage)).toBeNull()
    const store = createStore({ project: makeProject(), storage })
    expect(store.getState().filters.kinds.road).toBe(true)

    const broken = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    const b = createStore({ project: makeProject(), storage: broken })
    expect(() => b.setFilters({ kinds: { poi: false } })).not.toThrow()
    expect(writeStoredFilters(broken, createFilters({ poi: false }))).toBe(false)
  })

  it('过滤器不进存档：project 对象上没有任何过滤字段', () => {
    const project = makeProject()
    const store = createStore({ project, storage: fakeStorage() })
    store.setFilters({ kinds: { text: false } })
    expect(store.getState().project).toBe(project)
    expect(Object.keys(project)).not.toContain('filters')
  })
})

/* ============================================================
 * 吸附开关 / 事件 / 换图
 * ============================================================ */

describe('吸附（Tab）与事件通知', () => {
  it('默认开；toggle 只切一次；同值 set 不重复通知', () => {
    const store = createStore({ project: makeProject(), storage: null })
    const events = []
    store.subscribe((state, type) => events.push([type, state.snap]))

    expect(store.getState().snap).toBe(true)
    store.toggleSnap()
    expect(store.getState().snap).toBe(false)
    store.setSnap(false)
    expect(events).toEqual([['snap', false]])
  })

  it('每次状态变化通知一次；取消订阅后不再收到', () => {
    const store = createStore({ project: makeProject(), storage: null })
    const types = []
    const unsubscribe = store.subscribe((state, type) => types.push(type))
    store.dispatch(moveCommand(1))
    store.undo()
    store.redo()
    expect(types).toEqual(['dispatch', 'undo', 'redo'])

    unsubscribe()
    store.dispatch(moveCommand(1))
    expect(types).toEqual(['dispatch', 'undo', 'redo'])
  })

  it('监听器抛错不影响其它监听器（计入 listenerErrors）', () => {
    const store = createStore({ project: makeProject(), storage: null })
    const seen = []
    store.subscribe(() => {
      throw new Error('ui boom')
    })
    store.subscribe((state, type) => seen.push(type))
    store.dispatch(moveCommand(1))
    expect(seen).toEqual(['dispatch'])
    expect(store.storeStats().listenerErrors).toBe(1)
  })

  it('setSelection 值没变时不发通知', () => {
    const store = createStore({ project: makeProject(), storage: null })
    const entry = featureEntry('road', 'road_1')
    store.setSelection(sel(entry))
    const types = []
    store.subscribe((state, type) => types.push(type))
    store.setSelection(sel(entry))
    expect(types).toEqual([])
  })
})

describe('换图（新建 / 打开）', () => {
  it('loadProject 清历史、清选区，但保留过滤器与吸附', () => {
    const store = createStore({ project: makeProject(), storage: fakeStorage() })
    store.setFilters({ kinds: { rail: false } })
    store.toggleSnap()
    store.dispatch(moveCommand(1))
    store.setSelection(sel(featureEntry('road', 'road_1')))

    const other = { ...makeProject(), meta: { name: 'other', created: 0, modified: 0 } }
    store.loadProject(other)

    const state = store.getState()
    expect(state.project).toBe(other)
    expect(state.selection.entries).toEqual([])
    expect(state.canUndo).toBe(false)
    expect(state.canRedo).toBe(false)
    expect(state.filters.kinds.rail).toBe(false)
    expect(state.snap).toBe(false)
  })

  it('事务进行中不许换图', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.beginTransaction('drag')
    expect(() => store.loadProject(makeProject())).toThrow('事务进行中')
  })
})

describe('规则 4：storeStats', () => {
  it('计数覆盖 dispatch / 事务 / 撤销 / 跳过', () => {
    const store = createStore({ project: makeProject(), storage: null })
    store.dispatch(moveCommand(1))
    store.dispatch(noopCommand)
    store.beginTransaction()
    store.dispatch(moveCommand(1))
    store.commitTransaction()
    store.undo()

    expect(store.storeStats()).toMatchObject({
      dispatches: 3,
      pushed: 2,
      skipped: 1,
      txns: 1,
      undone: 1,
      listeners: 0,
    })
    expect(store.storeStats().history.steps).toBe(1)
  })
})
