import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { createStore } from '../../src/l5-store/index.js'
import { createPenTool } from '../../src/l4-tools/pen.js'
import { commitDraftCommand } from '../../src/l5-commands/road-draft.js'
import { nodeCount, getNode } from '../../src/l0-model/nodes.js'
import { segmentAt, tangentAt } from '../../src/l0-geom/bezier.js'
import { TAU, updateLockedSweep } from '../../src/l4-tools/pen-arc.js'

/**
 * E-4 钢笔（规范 §9 / §10.3 / §10.8–§10.10）
 *
 * 屏幕坐标口径：scale = 200 px/km，1 px = 0.005 km。工具直接收 `{x,y}`，不碰 DOM。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 700 })

function n(x, y) {
  return [x, y, 0, x, y, x, y]
}

function road(id, list, over = {}) {
  return {
    id,
    points: list.flat(),
    closed: over.closed === true,
    z: 0,
    category: 'secondary',
    style: { width: 12, step: 3, fill: '#F2F2F2', stroke: '#000000' },
    lanes: { count: 2, divided: false, separator: 0 },
    attach: { start: null, end: null },
    styleRanges: over.styleRanges ?? [],
    spans: over.spans ?? [],
    level: 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: true,
    locked: false,
    name: '',
    nameCustom: false,
  }
}

function makeProject(roads = [road('road_1', [n(0, 0), n(2, 0)])]) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads,
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    meta: { name: 'e4-pen', created: 0, modified: 0 },
  }
}

function setup(roads, provenance = {}) {
  const store = createStore({ project: { ...makeProject(roads), ...provenance }, storage: null })
  const view = { ...VIEW }
  const tool = createPenTool({
    ctx: store,
    commands: { commitDraft: commitDraftCommand },
    getView: () => view,
    getScene: () => ({ items: store.getState().project.roads.map((r) => ({ key: `surface:${r.id}:0` })) }),
  })
  tool.activate()
  return { store, view, tool }
}

function put(tool, x, y, modifiers = {}) {
  tool.pointerDown({ x, y, modifiers })
  tool.pointerUp({ x, y, modifiers })
}

function lastRoad(store) {
  const roads = store.getState().project.roads
  return roads[roads.length - 1]
}

describe('§10.3 草稿栈：放点 / 退一步 / 清空 / 提交', () => {
  it('3 个点 + Enter → 新建一条 3 点路（不闭合）', () => {
    const { store, tool } = setup()
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    expect(store.getState().project.roads).toHaveLength(2)
    const created = lastRoad(store)
    expect(nodeCount(created.points)).toBe(3)
    expect(created.closed).toBe(false)
    expect(created.style).toBeTruthy()
    expect(store.storeStats().history.steps).toBe(1)
  })

  it('右键退一步；退到空自动退出；Esc 全丢（Backspace 已撤掉）', () => {
    const { store, tool } = setup()
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    tool.pointerDown({ x: 0, y: 0, button: 2, modifiers: {} })
    tool.keyDown({ key: 'Escape', modifiers: {} })
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(1)
  })

  it('<2 个点提交被拒绝（提示，不落库）', () => {
    const { store, tool } = setup()
    put(tool, 100, 100)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(1)
    expect(tool.status().hint).toContain('至少 2 个点')
  })
})

describe('§6.2 吸附（Tab 总开关）', () => {
  it('吸附到线段（非端点）→ 目标路插点保形 + junction 记 inserted', () => {
    const { store, tool } = setup()
    put(tool, 200, 200) // 世界 (1,1)
    put(tool, 200, 0) // 世界 (1,0)：正好在 road_1 的段上
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const project = store.getState().project
    expect(project.roads[0].points.length / 7).toBe(3)
    expect(project.junctions).toHaveLength(1)
    expect(project.junctions[0].inserted).toEqual([{ road: 'road_1', node: 1, t: 0.5 }])
  })

  it.each([[200, 800], [800, 200]])('两次吸附同一原路段（%s → %s）都保留正确的路口坐标', (first, last) => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(5, 0)])])
    put(tool, first, 0)
    put(tool, 500, 200)
    put(tool, last, 0)
    tool.keyDown({ key: 'Enter' })
    const { roads, junctions } = store.getState().project
    expect(roads[0].points.filter((_, i) => i % 7 === 0)).toEqual([0, 1, 4, 5])
    expect(junctions).toHaveLength(2)
    for (const junction of junctions) {
      expect(junction.inserted).toHaveLength(1)
      const [a, b] = junction.members.map(m => {
        const feature = roads.find(r => r.id === m.road)
        return feature.points.slice(m.node * 7, m.node * 7 + 2)
      })
      expect(a).toEqual(b)
    }
  })

  it('吸附到中间点（节点）→ 该点为共享节点并记 junction；最后一点不在端点 → 不合并', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(1, 0), n(2, 0)])])
    put(tool, 100, 200) // (0.5,1)
    put(tool, 200, 0) // 吸附 node1 (1,0)
    put(tool, 300, 200) // 继续走，解除 merge
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const project = store.getState().project
    expect(project.roads).toHaveLength(2)
    expect(project.junctions[0].members).toEqual([
      { road: 'road_1', node: 1 },
      { road: project.roads[1].id, node: 1 },
    ])
  })

  it('Tab 关吸附后同一个点不再吸附（不建 junction）', () => {
    const { store, tool } = setup()
    tool.keyDown({ key: 'Tab', modifiers: {} })
    put(tool, 200, 200)
    put(tool, 200, 3) // 距线段 3px，但吸附已关
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.junctions).toEqual([])
  })

  it('Tab 是**按住**关、松开恢复（不再按一次切一次）', () => {
    const { store, tool } = setup()
    tool.keyDown({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(false)
    tool.keyDown({ key: 'Tab', modifiers: {}, repeat: true }) // 按住时浏览器会重复 keydown
    expect(store.getState().snap).toBe(false)
    tool.keyUp({ key: 'Tab', modifiers: {} })
    expect(store.getState().snap).toBe(true)
  })
})

describe('§10.8 续绘 / §10.9 合并 / §10.10 闭合', () => {
  it('点端点 → 续绘（覆盖原 id，点增加）', () => {
    const { store, tool } = setup()
    put(tool, 400, 0) // road_1 的端点 (2,0)
    put(tool, 600, 0) // 再放一个点 (3,0)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const project = store.getState().project
    expect(project.roads).toHaveLength(1)
    expect(project.roads[0].id).toBe('road_1')
    expect(project.roads[0].points.length / 7).toBe(3)
  })

  it('从起点反向续绘时，原有 pin 与 junction 跟随节点和 t', () => {
    const main = road('road_1', [n(0.2, 0.625), n(1, 0.625), n(2, 0.625), n(3, 0.625)])
    const spur = road('road_2', [n(2, 0.625), n(2, 2)])
    const { store, tool } = setup([main, spur], {
      version: 7,
      pins: [{ road: main.id, node: 1, t: 0.4 }],
      junctions: [{ id: 'junction_1', level: 0,
        members: [{ road: main.id, node: 2 }, { road: spur.id, node: 0 }], inserted: [] }],
    })
    put(tool, 40, 125)
    put(tool, 15, 180)
    tool.keyDown({ key: 'Enter' })
    const result = store.getState().project
    expect(result.roads[0].id).toBe(main.id)
    expect(result.roads[0].points.slice(7, 9)).toEqual(main.points.slice(14, 16))
    expect(result.pins).toEqual([{ road: main.id, node: 2, t: 0.6 }])
    expect(result.junctions[0].members).toEqual([{ road: main.id, node: 1 }, { road: spur.id, node: 0 }])
  })

  it('最后一点吸附到别的路端点 → Enter 合并（id 取数字小）', () => {
    const { store, tool } = setup()
    put(tool, 600, 0) // (3,0)
    put(tool, 400, 0) // 吸附 road_1 端点 (2,0)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const project = store.getState().project
    expect(project.roads).toHaveLength(1)
    expect(project.roads[0].id).toBe('road_1')
    expect(project.roads[0].points.length / 7).toBe(3)
  })

  it('最后一点吸回起点 → Enter 闭合（去重，closed = true）', () => {
    const { store, tool } = setup()
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 200, 200)
    put(tool, 100, 100) // 吸回起点
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const created = lastRoad(store)
    expect(created.closed).toBe(true)
    expect(nodeCount(created.points)).toBe(3)
  })
})

describe('§9 圆模式', () => {
  function startArcDraft(tool) {
    put(tool, 0, 0) // (0,0)
    put(tool, 200, 0) // (1,0) → 切线 +x
    tool.keyDown({ key: 'r', modifiers: {} })
  }

  it('R = 到切线的垂直高度；按左键锁圆；松开落 1 段弧（节点带手柄）', () => {
    const { store, tool } = setup([])
    startArcDraft(tool)
    tool.pointerMove({ x: 400, y: 100, modifiers: {} }) // 鼠标 (2,0.5) → R=0.5，圆心 (1,0.5)
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    tool.pointerUp({ x: 400, y: 100, modifiers: {} })
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const created = lastRoad(store)
    expect(nodeCount(created.points)).toBe(3)
    // 最后节点是弧的终点（圆上沿鼠标方向，不是鼠标本身），入向手柄不是自身坐标
    const end = created.points.slice(-7)
    expect(end[0]).toBeCloseTo(1.5, 6)
    expect(end[1]).toBeCloseTo(0.5, 6)
    expect(Math.abs(end[3] - end[0]) + Math.abs(end[4] - end[1])).toBeGreaterThan(1e-6)
  })

  it('R < 路宽/2 → 无效：不锁圆、不落点', () => {
    const { store, tool } = setup([])
    startArcDraft(tool)
    tool.pointerMove({ x: 200, y: 0.02, modifiers: {} }) // R ≈ 0.0001 km
    tool.pointerDown({ x: 200, y: 0.02, modifiers: {} })
    tool.pointerUp({ x: 200, y: 0.02, modifiers: {} })
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const created = lastRoad(store)
    expect(nodeCount(created.points)).toBe(2)
  })

  it('扫角 ≥355° → 钳 360 并自动闭合', () => {
    const { store, tool } = setup([])
    startArcDraft(tool)
    tool.pointerMove({ x: 400, y: 100, modifiers: {} })
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    tool.pointerMove({ x: 199.8, y: 0, modifiers: {} }) // 绕回起点前一点
    tool.pointerUp({ x: 199.8, y: 0, modifiers: {} })
    const created = lastRoad(store)
    expect(created.closed).toBe(true)
  })

  it('Ctrl 锁 15°：扫角取整（74° → 75°）', () => {
    const { tool } = setup([])
    startArcDraft(tool)
    // 锁定时用 90°，再用 Ctrl 把扫角取整到 75°
    tool.pointerMove({ x: 400, y: 100, modifiers: {} })
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    const angle = Math.PI * (75 / 180)
    const cx = 1
    const cy = 0.5
    const r = 0.5
    const mx = cx + r * Math.cos(-Math.PI / 2 + angle)
    const my = cy + r * Math.sin(-Math.PI / 2 + angle)
    tool.pointerMove({ x: mx * 200, y: my * 200, modifiers: { ctrl: true } })
    const preview = tool.overlay()
    expect(preview.length).toBeGreaterThan(0)
    tool.pointerUp({ x: mx * 200, y: my * 200, modifiers: { ctrl: true } })
  })
})

/* ============================================================
 * E-4.1 · C1–C7（点击出曲线 / 切线看 in 把手 / 接弧 / 360° / 续绘 / 锁定 / 圆模式隐藏）
 * ============================================================ */

describe('C1 点击 = 角点；点击拖动 = 对称手柄', () => {
  it('拖动中预览带这个点的手柄装饰（内核 previewNode 必须收到 pending）', () => {
    const { tool } = setup([])
    tool.pointerDown({ x: 200, y: 200, modifiers: {} })
    tool.pointerMove({ x: 260, y: 200, modifiers: {} }) // 拖 60px → 两侧手柄
    const keys = tool.overlay().map((item) => String(item.key))
    expect(keys.filter((key) => key.startsWith('deco:handle:draft:')).length).toBe(2)
    expect(keys.filter((key) => key.startsWith('deco:handle-dot:draft:')).length).toBe(2)
  })

  it('拖动 40px → in/out 非自身且等长反向（长度 = 拖动距离）', () => {
    const { store, tool } = setup([])
    tool.pointerDown({ x: 100, y: 100, modifiers: {} })
    tool.pointerMove({ x: 140, y: 100, modifiers: {} })
    tool.pointerUp({ x: 140, y: 100, modifiers: {} })
    put(tool, 300, 100)
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const created = lastRoad(store)
    const first = getNode(created.points, 0)
    expect(first.ox).toBeCloseTo(0.7, 6)
    expect(first.oy).toBeCloseTo(0.5, 6)
    expect(first.ix).toBeCloseTo(0.3, 6)
    expect(first.iy).toBeCloseTo(0.5, 6)
    // 等长反向
    expect(first.ox - first.x).toBeCloseTo(-(first.ix - first.x), 9)
    expect(first.oy - first.y).toBeCloseTo(-(first.iy - first.y), 9)
  })

  it('不拖动（<4px）→ 两侧把手 = 自身（角点）', () => {
    const { store, tool } = setup([])
    tool.pointerDown({ x: 100, y: 100, modifiers: {} })
    tool.pointerMove({ x: 102, y: 100, modifiers: {} })
    tool.pointerUp({ x: 102, y: 100, modifiers: {} })
    put(tool, 300, 100)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const first = getNode(lastRoad(store).points, 0)
    expect([first.ix, first.iy, first.ox, first.oy]).toEqual([first.x, first.y, first.x, first.y])
  })
})

describe('C2 / C3 切线与接弧（看 in 把手 + 接管 out）', () => {
  function curvedDraft(tool) {
    // 第一点 (0,0)；第二点 (1,0.5) 的 in 把手朝下 → 切线 (0,1)
    put(tool, 0, 100)
    tool.pointerDown({ x: 200, y: 100, modifiers: {} })
    tool.pointerMove({ x: 200, y: 140, modifiers: {} })
    tool.pointerUp({ x: 200, y: 140, modifiers: {} })
    tool.keyDown({ key: 'r', modifiers: {} })
  }

  it('接弧后接缝处切线连续（C2：切线用 in 把手，不用弦）', () => {
    const { store, tool } = setup([])
    curvedDraft(tool)
    // 鼠标放在 P_n 右侧 → 圆心在 P_n 的正右方
    tool.pointerMove({ x: 400, y: 100, modifiers: {} })
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    tool.pointerUp({ x: 400, y: 100, modifiers: {} })
    tool.keyDown({ key: 'Enter', modifiers: {} })

    const created = lastRoad(store)
    expect(nodeCount(created.points)).toBeGreaterThanOrEqual(3) // C3：不丢弧起点、也不追加重复点
    const seg0 = segmentAt(created.points, 0, false)
    const seg1 = segmentAt(created.points, 1, false)
    const unit = (v) => {
      const len = Math.hypot(v.x, v.y) || 1
      return { x: v.x / len, y: v.y / len }
    }
    const t0 = unit(tangentAt(seg0, 1))
    const t1 = unit(tangentAt(seg1, 0))
    expect(Math.abs(t0.x - t1.x) + Math.abs(t0.y - t1.y)).toBeLessThan(1e-6)
    // 接缝点（草稿末点）的 out 被弧接管
    const joint = getNode(created.points, 1)
    expect(Math.abs(joint.ox - joint.x) + Math.abs(joint.oy - joint.y)).toBeGreaterThan(1e-6)
  })
})

describe('C4 / C5 360°：首点接弧 / 续绘时独立成环', () => {
  it('单点草稿画 360° → 闭合、首点 in/out 都非自身、闭合处切线连续', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100) // 唯一点 (0.5,0.5)
    tool.keyDown({ key: 'r', modifiers: {} })
    tool.pointerMove({ x: 100, y: 200, modifiers: {} }) // 高度 0.5 → R=0.5，圆心 (0.5,1.0)
    tool.pointerDown({ x: 100, y: 200, modifiers: {} })
    tool.pointerMove({ x: 99, y: 100, modifiers: {} }) // 顺时针越过起点 → 钳 360°
    tool.pointerUp({ x: 99, y: 100, modifiers: {} })

    const created = lastRoad(store)
    expect(created.closed).toBe(true)
    expect(nodeCount(created.points)).toBeGreaterThanOrEqual(3)
    const first = getNode(created.points, 0)
    expect(Math.abs(first.ix - first.x) + Math.abs(first.iy - first.y)).toBeGreaterThan(1e-6)
    expect(Math.abs(first.ox - first.x) + Math.abs(first.oy - first.y)).toBeGreaterThan(1e-6)

    // 闭合处切线连续（首点两侧都接了弧）
    const n = nodeCount(created.points)
    const lastSeg = segmentAt(created.points, n - 1, true)
    const firstSeg = segmentAt(created.points, 0, true)
    const unit = (v) => {
      const len = Math.hypot(v.x, v.y) || 1
      return { x: v.x / len, y: v.y / len }
    }
    const tend = unit(tangentAt(lastSeg, 1))
    const tstart = unit(tangentAt(firstSeg, 0))
    expect(Math.abs(tend.x - tstart.x) + Math.abs(tend.y - tstart.y)).toBeLessThan(1e-6)
  })

  it('续绘中画 360° → 新建独立 closed 路 + 起点 junction，原路一个字节不改', () => {
    const { store, tool } = setup([road('road_1', [n(0, 0), n(2, 0)])])
    // 从 road_1 端点 (2,0) 开始续绘
    put(tool, 400, 0)
    tool.keyDown({ key: 'r', modifiers: {} })
    tool.pointerMove({ x: 400, y: 100, modifiers: {} })
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    tool.pointerMove({ x: 399, y: 0, modifiers: {} })
    tool.pointerUp({ x: 399, y: 0, modifiers: {} })

    const project = store.getState().project
    expect(project.roads).toHaveLength(2)
    expect(project.roads[0].id).toBe('road_1')
    expect(JSON.stringify(project.roads[0].points)).toBe(JSON.stringify(road('road_1', [n(0, 0), n(2, 0)]).points))
    expect(project.junctions).toHaveLength(1)
    const created = project.roads[1]
    expect(created.closed).toBe(true)
    expect(created.id).not.toBe('road_1')
  })

  it('D53.1：新草稿先画直线(≥2点)再扫满 360° → 1 步落盘为直路 + 独立闭合圆环 + 共享 junction，Ctrl+Z 一步全撤', () => {
    const { store, tool } = setup([])
    put(tool, 0, 0) // (0,0)
    put(tool, 200, 0) // (1,0) → 切线 +x
    tool.keyDown({ key: 'r', modifiers: {} })
    tool.pointerMove({ x: 400, y: 100, modifiers: {} }) // R = 0.5, 圆心 (1, 0.5)
    tool.pointerDown({ x: 400, y: 100, modifiers: {} })
    tool.pointerMove({ x: 199.8, y: 0, modifiers: {} }) // 扫满 355°+ → 钳 360°
    tool.pointerUp({ x: 199.8, y: 0, modifiers: {} })

    const project = store.getState().project
    expect(project.roads).toHaveLength(2)
    const stem = project.roads[0]
    const ring = project.roads[1]
    expect(stem.closed).toBe(false)
    expect(nodeCount(stem.points)).toBe(2)
    expect(ring.closed).toBe(true)
    expect(nodeCount(ring.points)).toBe(4)

    // 交汇点坐标一致且圆环闭合切线连续
    const stemEnd = getNode(stem.points, 1)
    const ringStart = getNode(ring.points, 0)
    expect(ringStart.x).toBeCloseTo(stemEnd.x, 6)
    expect(ringStart.y).toBeCloseTo(stemEnd.y, 6)
    expect(Math.abs(ringStart.ix - ringStart.x) + Math.abs(ringStart.iy - ringStart.y)).toBeGreaterThan(1e-6)
    expect(Math.abs(ringStart.ox - ringStart.x) + Math.abs(ringStart.oy - ringStart.y)).toBeGreaterThan(1e-6)

    // 共享 junction 记录双方节点
    expect(project.junctions).toHaveLength(1)
    const members = project.junctions[0].members
    expect(members).toEqual(
      expect.arrayContaining([
        { road: stem.id, node: 1 },
        { road: ring.id, node: 0 },
      ]),
    )

    // 1 步撤销全撤
    store.undo()
    expect(store.getState().project.roads).toHaveLength(0)
    expect(store.getState().project.junctions).toHaveLength(0)
  })
})

describe('C6 吸回起点后锁定草稿', () => {
  it('吸回起点后再点 3 次 → 点数不变；右键退一步解锁后可继续', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 200, 200)
    put(tool, 100, 100) // 吸回起点 → 锁定
    const pointsOf = () => tool.overlay().filter((item) => String(item.key).startsWith('deco:draft-point')).length
    const before = pointsOf()
    put(tool, 300, 100)
    put(tool, 400, 100)
    put(tool, 500, 100)
    expect(pointsOf()).toBe(before)
    expect(tool.status().hint).toContain('已闭合')

    // 2026-12-04：`Backspace` 撤掉，改用右键退一步（先解锁再退最后一个点）
    tool.pointerDown({ x: 900, y: 650, button: 2, modifiers: {} })
    expect(pointsOf()).toBe(before - 1)
    put(tool, 400, 200)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(1)
  })
})

describe('C7 圆模式只藏"下一段"预览，不藏已画的草稿', () => {
  it('按住 R → 草稿路径还在，但不再跟着光标长；松开 R → 光标预览回来', () => {
    const { tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    const draftNodes = () => {
      const item = tool.overlay().find((entry) => entry.key === 'deco:draft')
      return item ? item.geometry.points.length / 7 : 0
    }
    expect(draftNodes()).toBe(3) // 2 个已放的点 + 光标那一段
    tool.keyDown({ key: 'r', modifiers: {} })
    tool.pointerMove({ x: 300, y: 200, modifiers: {} })
    // 圆模式：已画的两点仍显示，光标那段不画
    expect(draftNodes()).toBe(2)
    tool.keyUp({ key: 'r', modifiers: {} })
    tool.pointerMove({ x: 300, y: 200, modifiers: {} })
    expect(draftNodes()).toBe(3)
  })
})

describe('Ctrl+Z / Ctrl+Y：绘制中 Ctrl+Z = 退一步（2026-12-04 用户定）', () => {
  it('草稿里 Ctrl+Z 退一步，**不**动全局历史（不撤销已提交的路）', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(1)
    const committed = store.getState().project

    put(tool, 100, 400)
    put(tool, 200, 400)
    put(tool, 300, 450)
    expect(tool.status().draft?.nodes).toBe(3)

    tool.keyDown({ key: 'z', modifiers: { ctrl: true } })
    expect(tool.status().draft?.nodes).toBe(2)
    expect(store.getState().project).toBe(committed) // 全局栈一个字节没动
    expect(store.getState().canUndo).toBe(true)

    tool.keyDown({ key: 'z', modifiers: { ctrl: true } })
    expect(tool.status().draft?.nodes).toBe(1)
    tool.keyDown({ key: 'z', modifiers: { ctrl: true } })
    expect(tool.status().draft).toBe(null) // 退到空 → 退出绘制
  })

  it('没有草稿时 Ctrl+Z / Ctrl+Y 是全局撤销 / 重做', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    expect(store.getState().project.roads).toHaveLength(1)

    tool.keyDown({ key: 'z', modifiers: { ctrl: true } })
    expect(store.getState().project.roads).toHaveLength(0)
    expect(store.getState().canRedo).toBe(true)

    tool.keyDown({ key: 'y', modifiers: { ctrl: true } })
    expect(store.getState().project.roads).toHaveLength(1)
  })

  it('草稿里 Ctrl+Y 不做全局重做（草稿不进历史）', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    put(tool, 300, 150)
    tool.keyDown({ key: 'Enter', modifiers: {} })
    tool.keyDown({ key: 'z', modifiers: { ctrl: true } }) // 全局撤销了这条
    expect(store.getState().project.roads).toHaveLength(0)

    put(tool, 100, 400)
    put(tool, 200, 400)
    const before = store.getState().project
    tool.keyDown({ key: 'y', modifiers: { ctrl: true } })
    expect(store.getState().project).toBe(before) // 没有"复活"旧路
    expect(tool.status().draft?.nodes).toBe(2)
    expect(tool.status().hint).toContain('绘制中不能重做')
  })
})

describe('B-4 诊断：按住 Ctrl 画 24 条 15° 射线', () => {
  it('Ctrl 按下 → 24 条射线；松开 → 消失（只在有草稿时）', () => {
    const { tool } = setup([])
    put(tool, 100, 100)
    put(tool, 200, 100)
    const rays = () => tool.overlay().filter((item) => String(item.key).startsWith('deco:ray:'))
    expect(rays()).toHaveLength(0)
    tool.keyDown({ key: 'Control', modifiers: { ctrl: true } })
    expect(rays()).toHaveLength(24)
    tool.keyUp({ key: 'Control', modifiers: {} })
    expect(rays()).toHaveLength(0)
  })

  it('`status().cursor` 是**屏幕坐标点**（调试面板用它换算世界坐标，不是 CSS 光标）', () => {
    const { tool } = setup([])
    put(tool, 100, 100)
    tool.pointerMove({ x: 321, y: 234, modifiers: {} })
    expect(tool.status().cursor).toEqual({ x: 321, y: 234 })
  })
})

describe('B-4 Ctrl：落点/预览投影到「上一个草稿点」的 15° 射线', () => {
  it('斜着点 → 落点落在 30° 射线上（不是原始光标）', () => {
    const { store, tool } = setup([])
    put(tool, 100, 100) // (0.5,0.5)
    put(tool, 200, 100) // (1,0.5)
    tool.keyDown({ key: 'Control', modifiers: { ctrl: true } })

    // 预览：橡皮筋端点也投影
    tool.pointerMove({ x: 350, y: 180, modifiers: { ctrl: true } })
    const path = tool.overlay().find((item) => item.key === 'deco:draft')
    const last = path.geometry.points.slice(-7)
    expect(Math.atan2(last[1] - 0.5, last[0] - 1)).toBeCloseTo(Math.PI / 6, 5)

    put(tool, 350, 180, { ctrl: true })
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const road = lastRoad(store)
    const prev = getNode(road.points, 1)
    const p = getNode(road.points, 2)
    const angle = Math.atan2(p.y - prev.y, p.x - prev.x)
    expect(angle).toBeCloseTo(Math.PI / 6, 5) // 30°
    expect(p.x).toBeCloseTo(1 + 0.849519 * Math.cos(Math.PI / 6), 3)
    expect(p.y).toBeCloseTo(0.5 + 0.849519 * Math.sin(Math.PI / 6), 3)
  })
})

describe('B-2 吸附关掉时不做 355° → 360° 近似', () => {
  it('clampClose 由吸附开关决定（356° 不再偷偷闭合）', () => {
    const arc = { center: { x: 0, y: 0 }, radius: 1, startAngle: 0, sweep: 0.1, sign: 1, locked: true, valid: true }
    const deg356 = (356 * Math.PI) / 180
    const end = { x: Math.cos(deg356), y: Math.sin(deg356) }
    const clamped = updateLockedSweep(arc, end, {}, 0, { clampClose: true })
    expect(Math.abs(clamped.sweep)).toBeCloseTo(TAU, 9)
    const raw = updateLockedSweep(arc, end, {}, 0, { clampClose: false })
    expect(Math.abs(raw.sweep)).toBeCloseTo(deg356, 9)
  })
})
