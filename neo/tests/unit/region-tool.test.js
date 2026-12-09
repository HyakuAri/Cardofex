/**
 * E-5.3 · 地块工具（`l4-tools/region.js`，E-5 定稿 §3 / §4）
 *
 * 屏幕口径与 `pen-tool.test.js` 一致：scale = 200 px/km、原点在左上，
 * 于是 screen(100,100) = world(0.5,0.5)，100 px = 0.5 km。
 *
 * 覆盖：放点 / 收尾（恒闭合）/ 两个模式（默认 · Alt）/ 画笔类型 / 草稿栈 / 圆模式 / Tab。
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createRegionTool } from '../../src/l4-tools/region.js'
import { booleanRegionCommand, createRegionCommand } from '../../src/l5-commands/region.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { ringArea, ringFromNodes } from '../../src/l0-geom/polygon.js'

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 700 })

function nodeRow(x, y, z = 0) {
  return [x, y, z, x, y, x, y]
}

function box(minX, minY, maxX, maxY, z = 0) {
  return [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].flatMap(([x, y]) => nodeRow(x, y, z))
}

function region(id, type, points, extra = {}) {
  return { id, type, points, fill: '#F1F3F9', opacity: 1, visible: true, locked: false, name: '', ...extra }
}

function makeProject(regions = []) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: [],
    regions,
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'e5-region', created: 0, modified: 0 },
  }
}

function setup(regions = []) {
  const store = createStore({ project: makeProject(regions), storage: null })
  const view = { ...VIEW }
  const tool = createRegionTool({
    ctx: store,
    commands: { createRegion: createRegionCommand, booleanRegion: booleanRegionCommand },
    getView: () => view,
  })
  tool.activate()
  return { store, view, tool }
}

function put(tool, x, y, modifiers = {}) {
  tool.pointerDown({ x, y, modifiers })
  tool.pointerUp({ x, y, modifiers })
}

function selectRegion(store, id) {
  store.setSelection({ level: 'feature', entries: [{ kind: 'region', id, type: 'feature' }], active: { kind: 'region', id, type: 'feature' } })
}

const lastRegion = (store) => store.getState().project.regions[store.getState().project.regions.length - 1]
const areaOf = (points) => Math.abs(ringArea(ringFromNodes(points)))

describe('放点 + 收尾（恒闭合）', () => {
  it('4 个点 + Enter → 新建一块地（land，z=-3，缺省 fill），并且选中结果', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 200, 400)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    expect(store.getState().project.regions).toHaveLength(1)
    const created = lastRegion(store)
    expect(created.type).toBe('land')
    expect(created.z).toBe(-3)
    expect(created.fill).toBe('#F1F3F9')
    expect(nodeCount(created.points)).toBe(4)
    // 恒闭合：数据里不存重复点（4 个节点 = 4 段）
    expect(areaOf(created.points)).toBeCloseTo(1, 6) // 1km × 1km
    // A3：提交后选结果
    expect(store.getState().selection.entries).toHaveLength(1)
    expect(store.getState().selection.entries[0].id).toBe(created.id)
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('末点落回起点 12px 内 → 吸到起点并去重（节点数不 +1、无零长段）', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 202, 201) // 距起点 < 12px
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const created = lastRegion(store)
    expect(nodeCount(created.points)).toBe(3)
  })

  it('2 个点 → 拒绝（提示，不落库）', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(0)
    expect(tool.status().hint).toContain('至少要 3 个点')
  })

  it('草稿栈：右键退一步 / Esc 全丢 / Ctrl+Z 退一步（不动全局历史）', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    tool.pointerDown({ x: 0, y: 0, button: 2, modifiers: {} })
    expect(tool.status().draft.nodes).toBe(1)
    put(tool, 400, 400)
    tool.keyDown({ key: 'z', modifiers: { ctrl: true } })
    expect(tool.status().draft.nodes).toBe(1)
    tool.keyDown({ key: 'Escape', modifiers: {} })
    expect(tool.status().draft).toBeNull()
    expect(store.getState().project.regions).toHaveLength(0)
  })
})

describe('两个模式：默认 / Alt', () => {
  /** 目标地块：world (0.5,0.5) - (1.5,1.5) → 屏幕 (100,100) - (300,300) */
  const target = () => region('region_1', 'land', box(0.5, 0.5, 1.5, 1.5, -3), { name: '甲' })

  it('有同类型目标 + 相交 → 并入（保留 id / 名称 / 类型，区域数不变）', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    // 画一块与目标重叠的方块：(1,1)-(2,2)
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 200, 400)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    expect(store.getState().project.regions).toHaveLength(1)
    const merged = store.getState().project.regions[0]
    expect(merged.id).toBe('region_1')
    expect(merged.name).toBe('甲')
    expect(areaOf(merged.points)).toBeCloseTo(1.75, 6) // 1 + 1 − 0.25
    expect(tool.status().hint).toContain('并入')
  })

  it('Alt + 目标 → 差集（挖掉内部一块 → 成洞）', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    // 完全在目标内部的小方块：world (0.75,0.75)-(1.25,1.25) → 屏幕 (150,150)-(250,250)
    put(tool, 150, 150)
    put(tool, 250, 150)
    put(tool, 250, 250)
    put(tool, 150, 250)
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })

    const regionAfter = store.getState().project.regions[0]
    expect(store.getState().project.regions).toHaveLength(1)
    expect(areaOf(regionAfter.points)).toBeCloseTo(1, 6) // 外环不变
    expect(regionAfter.holes?.[0]).toHaveLength(1) // 咬掉的是里面那块 → 成洞
    expect(areaOf(regionAfter.holes[0][0])).toBeCloseTo(0.25, 6)
    expect(tool.status().hint).toContain('挖掉')
  })

  it('Alt + 咬到边界 → 外环出缺口（不产生洞）', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    // 画到目标右上角外面：world (1.25,1.25)-(2,2) → 屏幕 (250,250)-(400,400)
    put(tool, 250, 250)
    put(tool, 400, 250)
    put(tool, 400, 400)
    put(tool, 250, 400)
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })

    const regionAfter = store.getState().project.regions[0]
    expect(regionAfter.holes).toBeUndefined()
    expect(areaOf(regionAfter.points)).toBeCloseTo(1 - 0.0625, 6) // 咬掉 0.25×0.25
  })

  it('Alt + 跨类型目标 → 拒绝（0 个历史步，草稿还在）', () => {
    const water = region('region_1', 'water', box(0.5, 0.5, 1.5, 1.5, -1))
    const { store, tool } = setup([water])
    selectRegion(store, 'region_1')
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })

    expect(store.getState().project.regions).toHaveLength(1)
    expect(store.getState().project.regions[0].type).toBe('water')
    expect(store.storeStats().history.steps).toBe(0)
    expect(tool.status().hint).toContain('跨类型')
    expect(tool.status().draft.nodes).toBe(3) // 草稿没丢
  })

  it('Alt 但没有目标 → 按新建处理 + 提示（不静默）', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })
    expect(store.getState().project.regions).toHaveLength(1)
    expect(tool.status().hint).toContain('Alt 无效')
  })

  it('有选中但类型不同 / 只贴边 → 新建 + 提示', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    tool.setPaintType('water')
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    expect(store.getState().project.regions).toHaveLength(2)
    expect(lastRegion(store).type).toBe('water')
    expect(tool.status().hint).toContain('已新建')
  })

  it('完全在内部（并集不变）→ 新建 + 提示', () => {
    const big = region('region_1', 'land', box(0, 0, 4, 4, -3))
    const { store, tool } = setup([big])
    selectRegion(store, 'region_1')
    // 画一块完全在里面的小方块（world 1..2）
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 200, 400)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(2)
    expect(tool.status().hint).toContain('完全在选中地块内部')
  })

  it('只贴边（相交面积 = 0）→ 新建 + 提示', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    // 与目标右边界 x=1.5 共边：world (1.5,0.5)-(2.5,1.5) → 屏幕 (300,100)-(500,300)
    put(tool, 300, 100)
    put(tool, 500, 100)
    put(tool, 500, 300)
    put(tool, 300, 300)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(2)
    expect(tool.status().hint).toContain('只贴边')
  })
})

describe('画笔类型（独立状态）', () => {
  it('setPaintType → 新建的 type / z / fill 都跟着变', () => {
    const { store, tool } = setup()
    tool.setPaintType('green')
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const created = lastRegion(store)
    expect(created.type).toBe('green')
    expect(created.z).toBe(-2)
    expect(created.fill).toBe('#CAEEC7')
  })

  it('切走工具再回来不记忆（activate 重置为 land）', () => {
    const { tool } = setup()
    tool.setPaintType('water')
    tool.deactivate()
    tool.activate()
    expect(tool.status().region.type).toBe('land')
  })

  it('未知类型回落到 land', () => {
    const { tool } = setup()
    expect(tool.setPaintType('bogus')).toBe('land')
  })
})

describe('吸附：只吸自己的环边 / 自身起点', () => {
  const target = () => region('region_1', 'land', box(0.5, 0.5, 1.5, 1.5, -3))

  it('选中地块后，靠近它的角会吸附到角上', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    tool.pointerMove({ x: 304, y: 303, modifiers: {} }) // 角 (1.5,1.5) = 屏幕 (300,300) 附近
    const snap = tool.status().snap
    expect(snap?.type).toBe('node')
    expect(snap.x).toBeCloseTo(1.5, 6)
    expect(snap.y).toBeCloseTo(1.5, 6)
  })

  it('没有选中地块时不吸任何东西（不吸道路、不吸别的地块）', () => {
    const { tool } = setup([target()])
    tool.pointerMove({ x: 301, y: 301, modifiers: {} })
    expect(tool.status().snap).toBeNull()
  })

  it('按住 Tab → 吸附关（不落吸附点）', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    tool.keyDown({ key: 'Tab', modifiers: {} })
    tool.pointerMove({ x: 301, y: 301, modifiers: {} })
    expect(tool.status().snap).toBeNull()
    tool.keyUp({ key: 'Tab', modifiers: {} })
    tool.pointerMove({ x: 301, y: 301, modifiers: {} })
    expect(tool.status().snap?.type).toBe('node')
  })
})

describe('圆模式（与道路同一套）', () => {
  it('按住 R → 按下锁圆 → 拖扫角 → 松开落弧（草稿点变多）', () => {
    const { tool } = setup()
    put(tool, 200, 300) // 起点
    put(tool, 400, 300) // 第二点，切线朝右
    tool.keyDown({ key: 'R', modifiers: {} })
    tool.pointerDown({ x: 400, y: 500, modifiers: {} }) // 锁圆（R 由鼠标到切线的距离决定）
    expect(tool.status().circle?.locked).toBe(true)
    tool.pointerMove({ x: 200, y: 500, modifiers: {} }) // 扫角
    tool.pointerUp({ x: 200, y: 500, modifiers: {} })
    expect(tool.status().draft.nodes).toBeGreaterThan(2)
  })

  it('放开 R 退出圆模式（不残留锁定）', () => {
    const { tool } = setup()
    put(tool, 200, 300)
    tool.keyDown({ key: 'R', modifiers: {} })
    expect(tool.status().circle?.locked).not.toBe(true)
    tool.keyUp({ key: 'R', modifiers: {} })
    expect(tool.status().circle).toBeNull()
  })
})

/* ============================================================
 * B9：点回起点 = 闭合（锁住），不再有橡皮筋 / 重复点 / 继续加点
 * ============================================================ */

describe('B9 草稿闭合（照钢笔 C6）', () => {
  const draftPathNodes = (tool) => {
    const item = tool.overlay().find((x) => x.key === 'deco:draft')
    return item ? item.geometry.points.length / 7 : 0
  }

  it('3 点 + 点回起点 → locked、点数不变、没有预览点；再点不加点；右键解锁', () => {
    const { tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 202, 201) // 距起点 < 12px → 吸附到起点

    expect(tool.status().draft).toMatchObject({ nodes: 3, locked: true })
    // 闭合后没有"最后一点 → 光标"的橡皮筋：路径点数 = 草稿点数
    tool.pointerMove({ x: 700, y: 650, modifiers: {} })
    expect(draftPathNodes(tool)).toBe(3)

    // 闭合之后再点别的 → 不加点
    put(tool, 700, 650)
    expect(tool.status().draft.nodes).toBe(3)

    // 右键 = 解锁（不删点），之后可以继续加
    tool.pointerDown({ x: 0, y: 0, button: 2, modifiers: {} })
    expect(tool.status().draft.locked).toBe(false)
    expect(tool.status().draft.nodes).toBe(3)
    put(tool, 700, 650)
    expect(tool.status().draft.nodes).toBe(4)
  })

  it('闭合后 Enter 正常收尾（3 点方块，数据里不存重复点）', () => {
    const { store, tool } = setup()
    put(tool, 200, 200)
    put(tool, 400, 200)
    put(tool, 400, 400)
    put(tool, 202, 201)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.regions).toHaveLength(1)
    expect(nodeCount(lastRegion(store).points)).toBe(3)
  })
})

/* ============================================================
 * B8：预览色 = 将要执行的操作（红=减、绿=加；提交与预览同源）
 * ============================================================ */

describe('B8 预览色即操作承诺', () => {
  const target = () => region('region_1', 'land', box(0.5, 0.5, 1.5, 1.5, -3))
  const toneOf = (tool) => tool.overlay().find((x) => x.key === 'deco:draft')?.style?.stroke ?? null
  function drawSquare(tool, modifiers) {
    put(tool, 200, 200, modifiers)
    put(tool, 400, 200, modifiers)
    put(tool, 400, 400, modifiers)
    put(tool, 200, 400, modifiers)
  }

  it('按住 Alt 画 → 红；松开 Alt 预览立刻变绿，Enter 走并入（不再"红着却并"）', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    drawSquare(tool, { alt: true })
    expect(toneOf(tool)).toBe('#E5484D')
    tool.keyUp({ key: 'Alt', modifiers: {} })
    expect(toneOf(tool)).toBe('#2E7D32')
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(tool.status().hint).toContain('并入')
    expect(store.getState().project.regions[0].holes ?? []).toHaveLength(0)
  })

  it('不按 Alt 画 → 绿；按下 Alt 预览立刻变红，Enter 走差集', () => {
    const { store, tool } = setup([target()])
    selectRegion(store, 'region_1')
    put(tool, 150, 150)
    put(tool, 250, 150)
    put(tool, 250, 250)
    put(tool, 150, 250)
    expect(toneOf(tool)).toBe('#2E7D32')
    tool.keyDown({ key: 'Alt', modifiers: { alt: true } })
    expect(toneOf(tool)).toBe('#E5484D')
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })
    expect(tool.status().hint).toContain('挖掉')
  })

  it('没有目标地块时按 Alt 也不红（会按新建处理，预览必须诚实）', () => {
    const { tool } = setup()
    drawSquare(tool, { alt: true })
    expect(toneOf(tool)).toBe('#2E7D32')
  })

  it('B8 伴随项（D40）：洞并入边界成缺口时在状态栏给出明确提示（不静默）', () => {
    const holed = region('region_1', 'land', box(0.5, 0.5, 2.5, 2.5, -3), {
      holes: [[box(1.0, 1.0, 2.0, 2.0, -3)]],
    })
    const { store, tool } = setup([holed])
    selectRegion(store, 'region_1')
    // 用 Alt 从洞内部切通到右边界 (1.5,1.2)→(3.0,1.2)→(3.0,1.8)→(1.5,1.8)：屏幕 scale=200
    put(tool, 300, 240, { alt: true })
    put(tool, 600, 240, { alt: true })
    put(tool, 600, 360, { alt: true })
    put(tool, 300, 360, { alt: true })
    tool.keyDown({ key: 'Enter', modifiers: { alt: true } })
    expect(tool.status().hint).toMatch(/洞已并入边界成缺口/)
    expect(store.getState().project.regions[0].holes ?? []).toHaveLength(0)
  })
})
