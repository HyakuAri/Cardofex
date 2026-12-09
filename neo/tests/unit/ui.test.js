import { describe, expect, it, vi } from 'vitest'
import { createBus } from '../../src/l6-ui/bus.js'
import { attachInputs } from '../../src/l6-ui/input.js'
import { formatCoord, formatStatus } from '../../src/l6-ui/statusbar.js'
import { formatSelectionProperties } from '../../src/l6-ui/workspace.js'
import { PALETTE_SWATCHES, REGION_TYPES, toolOptions } from '../../src/l6-ui/commands.js'
import { drawGridOverlay, formatScaleTick, gridStepForScale, isDarkBackground } from '../../src/l3-backend/grid-overlay.js'
import { nextStep } from '../../src/l6-ui/next-step.js'
import { createToolManager } from '../../src/l4-tools/index.js'
import { emptySelection, featureEntry, nodeEntry, segmentEntry } from '../../src/l4-hit/selection.js'

describe('bus：UI 内部事件（临时契约）', () => {
  it('on / emit / off；负载原样送达', () => {
    const bus = createBus()
    const seen = []
    const off = bus.on('action', (payload) => seen.push(payload))
    expect(bus.emit('action', { action: 'undo' })).toBe(1)
    expect(seen).toEqual([{ action: 'undo' }])
    off()
    expect(bus.emit('action', { action: 'redo' })).toBe(0)
    expect(bus.listeners('action')).toBe(0)
  })

  it('监听器抛错不影响其它监听器（计入 listenerErrors）', () => {
    const bus = createBus()
    const seen = []
    bus.on('state', () => {
      throw new Error('ui boom')
    })
    bus.on('state', () => seen.push('ok'))
    expect(bus.emit('state', {})).toBe(1)
    expect(seen).toEqual(['ok'])
    expect(bus.stats().listenerErrors).toBe(1)
  })

  it('没有频道的 emit 是空操作', () => {
    const bus = createBus()
    expect(bus.emit('nope')).toBe(0)
    expect(bus.stats().channels).toBe(0)
  })
})

describe('formatStatus：状态栏一行字（纯函数）', () => {
  const base = { selection: emptySelection(), snap: true, transaction: null, canUndo: false, canRedo: false, project: {}, filters: { kinds: {} } }

  it('空选 / 要素级 / 子级', () => {
    expect(formatStatus(base)).toContain('选择：空')
    expect(formatStatus({ ...base, selection: { level: 'feature', entries: [featureEntry('road', 'road_1')], active: null } })).toContain('选择：1 个要素')
    const sub = {
      level: 'sub',
      entries: [nodeEntry('road', 'road_1', 0), nodeEntry('road', 'road_1', 1), segmentEntry('road', 'road_1', 0)],
      active: null,
    }
    const text = formatStatus({ ...base, selection: sub })
    expect(text).toContain('子级')
    expect(text).toContain('点 2')
    expect(text).toContain('段 1')
  })

  it('吸附 / 拖动中 / 工具提示', () => {
    expect(formatStatus({ ...base, snap: false })).toContain('吸附 关')
    expect(formatStatus({ ...base, transaction: { active: true, label: 'drag' } })).toContain('拖动中')
    expect(formatStatus(base, { hint: '移动中' })).toContain('移动中')
  })
})

describe('nextStep：操作联想（纯函数）', () => {
  const base = { selection: emptySelection(), snap: true, transaction: null }
  const feature = { level: 'feature', entries: [featureEntry('road', 'road_1')], active: null }

  it('没有进展就不给联想', () => {
    expect(nextStep(base, { toolId: 'select', gesture: null })).toBe('')
    expect(nextStep(base, { toolId: 'pen', gesture: null })).toBe('')
  })

  it('钢笔有草稿才提示提交', () => {
    expect(nextStep(base, { toolId: 'pen', gesture: 'draft', draft: { nodes: 2, closed: false } })).toContain('Enter 提交')
    expect(nextStep(base, { toolId: 'pen', gesture: 'draft', draft: { nodes: 3, closed: true } })).toContain('Enter 提交')
  })

  it('选区进阶：要素级提示进入子级，子级提示移动与删除', () => {
    expect(nextStep({ ...base, selection: feature }, { toolId: 'select' })).toContain('子级')
    const sub = { level: 'sub', entries: [nodeEntry('road', 'road_1', 0), nodeEntry('road', 'road_1', 1)], active: null }
    expect(nextStep({ ...base, selection: sub }, { toolId: 'select' })).toContain('Delete')
  })

  it('手势与事务优先：框选提示确认，事务提示回滚', () => {
    expect(nextStep(base, { toolId: 'select', gesture: 'box' })).toContain('松开确认')
    expect(nextStep({ ...base, transaction: { active: true, label: 'drag' } }, { toolId: 'select' })).toContain('Esc 回滚')
  })
})

describe('tool manager：只转发给当前工具，切换时旧工具自清', () => {
  it('register / activate / 事件转发 / overlay / status', () => {
    const manager = createToolManager()
    const calls = []
    const tool = {
      id: 'select',
      activate: vi.fn(),
      deactivate: vi.fn(),
      pointerDown: vi.fn((event) => {
        calls.push(['down', event.x])
        return true
      }),
      overlay: () => [{ key: 'x' }],
      status: () => ({ hint: 'ok', cursor: 'crosshair', gesture: null }),
    }
    manager.register(tool)
    manager.activate('select')
    expect(tool.activate).toHaveBeenCalledTimes(1)
    expect(manager.activeId).toBe('select')

    expect(manager.pointerDown({ x: 5 })).toBe(true)
    expect(calls).toEqual([['down', 5]])
    expect(manager.overlay()).toEqual([{ key: 'x' }])
    expect(manager.status().cursor).toBe('crosshair')
  })

  it('切换工具时旧工具 deactivate，事件不再送给它', () => {
    const manager = createToolManager()
    const first = { id: 'a', deactivate: vi.fn(), pointerDown: vi.fn(() => true) }
    const second = { id: 'b', deactivate: vi.fn(), pointerDown: vi.fn(() => true) }
    manager.register(first)
    manager.register(second)
    manager.activate('a')
    manager.activate('b')
    expect(first.deactivate).toHaveBeenCalledTimes(1)
    manager.pointerDown({ x: 1 })
    expect(first.pointerDown).not.toHaveBeenCalled()
    expect(second.pointerDown).toHaveBeenCalledTimes(1)
  })

  it('未注册的工具 / 空管理器安全', () => {
    const manager = createToolManager()
    expect(() => manager.activate('nope')).toThrow('没有工具')
    expect(manager.pointerDown({})).toBe(false)
    expect(manager.overlay()).toEqual([])
    expect(manager.status()).toEqual({ hint: '', cursor: 'default', gesture: null })
  })
})

describe('U2 · 4 级参考网格 / 标尺步长 / 属性格式化', () => {
  it('gridStepForScale 按缩放自适配 1-2-5 步长，formatScaleTick 正确切换 m / km', () => {
    const zoomedOut = gridStepForScale(20)
    const normal = gridStepForScale(200)
    const zoomedIn = gridStepForScale(2000)
    expect(zoomedOut.majorKm).toBeGreaterThan(normal.majorKm)
    expect(normal.majorKm).toBeGreaterThan(zoomedIn.majorKm)
    expect(formatScaleTick(0.5, 0.5)).toBe('500m')
    expect(formatScaleTick(2, 1)).toBe('2km')
    expect(formatScaleTick(0, 1)).toBe('0')
    expect(isDarkBackground('#1e2126')).toBe(true)
    expect(isDarkBackground('#efece5')).toBe(false)
  })

  it('drawGridOverlay 在深/浅纸底上画出次/主/大区/轴线四级网格', () => {
    const calls = []
    const ctx = {
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      setTransform: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      stroke: () => calls.push('stroke'),
      strokeStyle: '',
      lineWidth: 1,
    }
    const res = drawGridOverlay(
      ctx,
      { scale: 200, baseX: 0, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600, dpr: 2 },
      { background: '#1e2126' },
    )
    expect(res.draws).toBe(4)
    expect(calls.filter((c) => c === 'stroke')).toHaveLength(4)
  })

  it('formatCoord 与 formatSelectionProperties 输出官方简洁字段且无中点/emoji', () => {
    expect(formatCoord({ x: 1.25, y: 3.5 })).toBe('X 1.250 km  Y 3.500 km')
    expect(formatCoord(null)).toBe('X --  Y --')
    const project = {
      roads: [{ id: 'road_1', category: 'expressway', level: 1, closed: false, lanes: { count: 4, divided: true }, points: new Array(21).fill(0) }],
      regions: [{ id: 'region_1', type: 'water', points: new Array(28).fill(0), pieces: [], holes: [[]] }],
    }
    const rProps = formatSelectionProperties(project, { level: 'feature', entries: [featureEntry('road', 'road_1')] }, 'select', true)
    expect(rProps).toContainEqual(['等级', '快速路'])
    expect(rProps).toContainEqual(['层级', '高架'])
    const gProps = formatSelectionProperties(project, { level: 'feature', entries: [featureEntry('region', 'region_1')] }, 'select', true)
    expect(gProps).toContainEqual(['用地', '水域'])
  })

  it('PS 选项栏与调色板契约：4 布尔模式、钢笔全参数、地块 3 基础色块 + custom 区划、16 色卡', () => {
    const selOpts = toolOptions('select')
    expect(selOpts.find((o) => o.id === 'select-mode')?.choices.map((c) => c.id)).toEqual([
      'replace',
      'add',
      'subtract',
      'intersect',
    ])

    const penOpts = toolOptions('pen')
    expect(penOpts.map((o) => o.id)).toEqual(
      expect.arrayContaining(['pen-category', 'pen-fill', 'pen-stroke', 'pen-lanes', 'pen-divided', 'pen-separator', 'pen-oneway', 'pen-level']),
    )

    const regOpts = toolOptions('region')
    expect(regOpts.find((o) => o.id === 'region-mode')?.choices.map((c) => c.id)).toEqual([
      'auto',
      'union',
      'cut',
      'intersect',
    ])
    expect(REGION_TYPES.map((r) => r.id)).toEqual(['land', 'green', 'water'])
    expect(regOpts.some((o) => o.id === 'region-custom')).toBe(true)
    expect(PALETTE_SWATCHES).toHaveLength(16)
  })
})

function makeFakeTarget() {
  const listeners = new Map()
  return {
    style: { cursor: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type)
      if (!list) return
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    emit(type, ev = {}) {
      const event = {
        button: 0,
        buttons: 0,
        clientX: 0,
        clientY: 0,
        offsetX: 0,
        offsetY: 0,
        pointerId: 1,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault: vi.fn(),
        ...ev,
      }
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
      return event
    },
  }
}

describe('attachInputs · 吸管覆盖态高优先级（绝不与底层工具冲突）', () => {
  it('吸管开启时：移动不触发底层吸附/光标覆盖，左/右键与 Esc 全拦且同步退出后也不漏 pointerup', () => {
    const prevWindow = globalThis.window
    const fakeWin = makeFakeTarget()
    globalThis.window = fakeWin
    try {
      const canvas = makeFakeTarget()
      let view = { offsetX: 0, offsetY: 0, scale: 200 }
      let eyedropperOn = true
      const tools = {
        pointerDown: vi.fn(() => true),
        pointerMove: vi.fn(() => true),
        pointerUp: vi.fn(() => true),
        keyDown: vi.fn(() => true),
        keyUp: vi.fn(() => true),
        cancel: vi.fn(),
        status: () => ({ cursorCss: 'pointer', gesture: null }),
      }
      const picked = []
      const canceled = vi.fn(() => {
        eyedropperOn = false
      })
      const requestRedraw = vi.fn()
      const inputs = attachInputs({
        canvas,
        getView: () => view,
        setView: (v) => {
          view = v
        },
        tools,
        requestRedraw,
        override: {
          isActive: () => eyedropperOn,
          cursor: () => 'crosshair',
          pointerDown: (ev) => {
            if (ev.button === 2) {
              canceled()
              return
            }
            picked.push({ x: ev.x, y: ev.y })
            // 同步关闭吸管，模拟真实取色后立即退出
            eyedropperOn = false
          },
          cancel: canceled,
        },
      })

      // 1. 悬停移动：绝不调 tools.pointerMove，光标保持 crosshair
      canvas.emit('pointermove', { clientX: 120, clientY: 80 })
      expect(tools.pointerMove).not.toHaveBeenCalled()
      expect(canvas.style.cursor).toBe('crosshair')

      // 2. 空格平移仍然可用
      fakeWin.emit('keydown', { key: ' ', code: 'Space' })
      expect(canvas.style.cursor).toBe('grab')
      canvas.emit('pointerdown', { button: 0, buttons: 1, clientX: 100, clientY: 100, pointerId: 2 })
      canvas.emit('pointermove', { buttons: 1, clientX: 130, clientY: 120, pointerId: 2 })
      canvas.emit('pointerup', { button: 0, buttons: 0, clientX: 130, clientY: 120, pointerId: 2 })
      fakeWin.emit('keyup', { key: ' ', code: 'Space' })
      expect(view.offsetX).toBe(30)
      expect(view.offsetY).toBe(20)
      expect(picked).toHaveLength(0)
      expect(tools.pointerDown).not.toHaveBeenCalled()

      // 3. 普通按键（如 Delete / Tab）绝不漏给底层工具
      fakeWin.emit('keydown', { key: 'Delete' })
      fakeWin.emit('keydown', { key: 'Tab' })
      expect(tools.keyDown).not.toHaveBeenCalled()

      // 4. 左键点击取色：同步关闭吸管后，随后的 pointermove / pointerup 仍不漏给底层工具
      canvas.emit('pointerdown', { button: 0, buttons: 1, clientX: 200, clientY: 150, pointerId: 3 })
      canvas.emit('pointermove', { buttons: 1, clientX: 202, clientY: 151, pointerId: 3 })
      canvas.emit('pointerup', { button: 0, buttons: 0, clientX: 202, clientY: 151, pointerId: 3 })
      expect(picked).toEqual([{ x: 200, y: 150 }])
      expect(eyedropperOn).toBe(false)
      expect(tools.pointerDown).not.toHaveBeenCalled()
      expect(tools.pointerMove).not.toHaveBeenCalled()
      expect(tools.pointerUp).not.toHaveBeenCalled()

      // 5. 再次开启吸管后按 Esc 或右键退出，均不触碰底层工具
      eyedropperOn = true
      fakeWin.emit('keydown', { key: 'Escape' })
      expect(canceled).toHaveBeenCalledTimes(1)
      expect(eyedropperOn).toBe(false)
      expect(tools.keyDown).not.toHaveBeenCalled()

      eyedropperOn = true
      canvas.emit('pointerdown', { button: 2, buttons: 2, clientX: 50, clientY: 50, pointerId: 4 })
      canvas.emit('pointerup', { button: 2, buttons: 0, clientX: 50, clientY: 50, pointerId: 4 })
      expect(canceled).toHaveBeenCalledTimes(2)
      expect(tools.pointerDown).not.toHaveBeenCalled()
      expect(tools.pointerUp).not.toHaveBeenCalled()

      // 6. 退出吸管后，底层工具恢复正常接收事件
      canvas.emit('pointerdown', { button: 0, buttons: 1, clientX: 60, clientY: 60, pointerId: 5 })
      expect(tools.pointerDown).toHaveBeenCalledTimes(1)

      // 7. 状态栏操作联想
      expect(nextStep({ selection: emptySelection(), snap: true, transaction: null }, { toolId: 'eyedropper' })).toContain('取色')

      inputs.destroy()
    } finally {
      globalThis.window = prevWindow
    }
  })
})
