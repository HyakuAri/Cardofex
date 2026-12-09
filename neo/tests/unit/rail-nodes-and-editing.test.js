import { describe, expect, it, vi } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createEmptyProject } from '../../src/l0-model/schema.js'
import { nodeEntry, segmentEntry } from '../../src/l4-hit/selection.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { prevNodeOf } from '../../src/l4-tools/select-move.js'
import { RAIL_NODE_COMMANDS } from '../../src/l5-commands/rail-nodes.js'
import { deleteEntriesCommand } from '../../src/l5-commands/road-delete.js'
import { setNodeHandlesCommand, setNodeTypeCommand } from '../../src/l5-commands/road-nodes.js'
import { createStore } from '../../src/l5-store/index.js'
import { attachInputs } from '../../src/l6-ui/input.js'

function s7(coords) {
  const out = []
  for (const [x, y, z = 0] of coords) out.push(x, y, z, x, y, x, y)
  return out
}

describe('l5-commands/rail-nodes · 轨道子级节点与段编辑平权', () => {
  it('插点 / 手柄 / 角点平滑切换 / 简化 / 反转 / Ctrl+Alt 连续段拆分', () => {
    const project = {
      ...createEmptyProject(),
      rails: [
        {
          id: 'rail_1',
          preset: 'metro',
          lineId: 'line_1',
          tracks: 2,
          level: -1,
          closed: false,
          points: s7([[0, 0], [1, 0], [2, 1], [3, 1]]),
          spans: [],
          portAttach: { start: { stationId: 'st_1', portId: 'p0' } },
        },
      ],
    }
    const store = createStore({ project, storage: null })

    // 1. 保形插点
    store.dispatch(RAIL_NODE_COMMANDS.insertRailPoint('rail_1', 0, 0.5))
    expect(store.getState().project.rails[0].points.length / 7).toBe(5)

    // 2. 平滑点切换 + 幂等性
    store.dispatch(RAIL_NODE_COMMANDS.setRailNodeType('rail_1', 2, 'smooth'))
    const ptsSmooth = store.getState().project.rails[0].points
    expect(Math.hypot(ptsSmooth[2 * 7 + 5] - ptsSmooth[2 * 7], ptsSmooth[2 * 7 + 6] - ptsSmooth[2 * 7 + 1])).toBeGreaterThan(0.1)
    store.dispatch(RAIL_NODE_COMMANDS.setRailNodeType('rail_1', 2, 'corner'))
    const ptsCorner = store.getState().project.rails[0].points
    expect(ptsCorner[2 * 7 + 5]).toBeCloseTo(ptsCorner[2 * 7], 9)

    // 3. 反转方向同步翻转 portAttach
    store.dispatch(RAIL_NODE_COMMANDS.reverseRail('rail_1'))
    expect(store.getState().project.rails[0].portAttach.end).toEqual({ stationId: 'st_1', portId: 'p0' })
    expect(store.getState().project.rails[0].portAttach.start).toBeUndefined()

    // 4. 简化中间点
    store.dispatch(RAIL_NODE_COMMANDS.simplifyRail('rail_1', 2))
    expect(store.getState().project.rails[0].points.length / 7).toBe(4)

    // 5. 拆分中间连续段 (seg 1) → 变成 3 条独立轨道
    store.dispatch(RAIL_NODE_COMMANDS.splitRailSegments('rail_1', [1]))
    expect(store.getState().project.rails).toHaveLength(3)
    expect(store.getState().project.rails.every((r) => r.lineId === 'line_1')).toBe(true)
  })

  it('选择工具内：轨道节点批量 C/S、Ctrl+Alt 拆轨、地块/轨道 prevNodeOf 15° 射线源点', () => {
    const project = {
      ...createEmptyProject(),
      roads: [{ id: 'road_1', level: 0, closed: false, points: s7([[0, 0], [1, 0], [2, 1]]) }],
      rails: [{ id: 'rail_1', preset: 'metro', lineId: 'line_1', tracks: 2, level: -1, closed: false, points: s7([[0, 2], [1, 2], [2, 3], [3, 3]]) }],
      regions: [{ id: 'region_1', type: 'land', points: s7([[0, 0], [2, 0], [2, 2], [0, 2]]), pieces: [], holes: [[]] }],
    }
    const store = createStore({ project, storage: null })
    const view = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 800, height: 600 })
    const selectTool = createSelectTool({
      ctx: store,
      commands: {
        setHandles: setNodeHandlesCommand,
        setNodeType: setNodeTypeCommand,
        deleteEntries: deleteEntriesCommand,
        ...RAIL_NODE_COMMANDS,
      },
      getView: () => view,
    })

    // 批量选中道路节点 + 轨道节点按 S → 一次事务同时转平滑
    store.setSelection({
      level: 'sub',
      entries: [nodeEntry('road', 'road_1', 1), nodeEntry('rail', 'rail_1', 1)],
      active: nodeEntry('rail', 'rail_1', 1),
    })
    selectTool.keyDown({ key: 's', modifiers: {} })
    const r1 = store.getState().project.roads[0].points
    const l1 = store.getState().project.rails[0].points
    expect(Math.hypot(r1[7 + 5] - r1[7], r1[7 + 6] - r1[7 + 1])).toBeGreaterThan(0.05)
    expect(Math.hypot(l1[7 + 5] - l1[7], l1[7 + 6] - l1[7 + 1])).toBeGreaterThan(0.05)

    // 选中轨道中间段按 Ctrl+Alt → 拆分成功
    store.setSelection({
      level: 'sub',
      entries: [segmentEntry('rail', 'rail_1', 1)],
      active: segmentEntry('rail', 'rail_1', 1),
    })
    selectTool.keyDown({ key: 'Alt', modifiers: { ctrl: true, alt: true } })
    expect(store.getState().project.rails.length).toBe(3)

    // prevNodeOf 统一支持地块角点与轨道节点
    expect(prevNodeOf(project, { kind: 'region', id: 'region_1', ring: 0, hole: null, node: 0 })).toMatchObject({ x: 0, y: 2, node: 3 })
    expect(prevNodeOf(project, { kind: 'rail', id: 'rail_1', node: 2 })).toMatchObject({ x: 1, y: 2, node: 1 })
  })

  it('全局 Ctrl+Z / Ctrl+Y 兜底：当前工具（如测量/底图）未消费时自动执行撤销重做', () => {
    const prevWindow = globalThis.window
    const listeners = new Map()
    const fakeTarget = () => ({
      style: { cursor: '' },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      addEventListener(type, fn) {
        listeners.set(type, [...(listeners.get(type) ?? []), fn])
      },
      removeEventListener() {},
      emit(type, ev) {
        for (const fn of listeners.get(type) ?? []) fn({ preventDefault: vi.fn(), ...ev })
      },
    })
    const win = fakeTarget()
    globalThis.window = win
    try {
      const canvas = fakeTarget()
      const onUndo = vi.fn()
      const onRedo = vi.fn()
      const inputs = attachInputs({
        canvas,
        getView: () => ({}),
        setView: () => {},
        tools: {
          pointerDown: () => false,
          pointerMove: () => false,
          pointerUp: () => false,
          keyDown: () => false,
          keyUp: () => false,
          cancel: () => {},
          status: () => ({}),
        },
        requestRedraw: vi.fn(),
        onUndo,
        onRedo,
      })

      win.emit('keydown', { key: 'z', ctrlKey: true, shiftKey: false, altKey: false })
      win.emit('keydown', { key: 'y', ctrlKey: true, shiftKey: false, altKey: false })
      win.emit('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, altKey: false })
      expect(onUndo).toHaveBeenCalledTimes(1)
      expect(onRedo).toHaveBeenCalledTimes(2)
      inputs.destroy()
    } finally {
      globalThis.window = prevWindow
    }
  })
})
