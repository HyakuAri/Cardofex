/**
 * 立交核心六项修复与优化单元测试：
 * 1. 两侧吸附直接落真实坐标 + 在偏移匝道上插点不回弹中线；
 * 2. 任意整数 level（-5 .. +12）全链路透传且不与 area/top 排序碰撞；
 * 3. 路口填充：主路尽头不补反向假臂、锐角合流防长尖刺、2 臂共线不搭隔离带白杠；
 * 4. 圆模式：R+Alt 前后画圆、Ctrl 射线未锁圆不显示且锁圆后以圆心为原点对齐 startAngle；
 * 5. 片段拖动：默认两侧手柄对称跟随、Alt 取消对侧跟随；
 * 6. 贝塞尔平滑缓冲过渡（单↔双幅 + 窄双↔宽双，含曲线贝塞尔）。
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { defaultLanes, defaultStyle } from '../../src/l0-model/catalog.js'
import { migrate } from '../../src/l0-model/schema.js'
import { targetCarriagewaysAtNode } from '../../src/l1-profile/attach.js'
import { collectJunctionFills } from '../../src/l1-derive/junction-fill.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { GROUP, LAYER, compareZ, sortItems, zKey } from '../../src/l2-scene/sort.js'
import { createPenTool } from '../../src/l4-tools/pen.js'
import { computeCircle } from '../../src/l4-tools/pen-arc.js'
import { screenOfWorld } from '../../src/l4-tools/snap.js'
import { moveSegments } from '../../src/l5-commands/common.js'
import { commitDraftCommand } from '../../src/l5-commands/road-draft.js'
import { insertPointOnRoad } from '../../src/l5-commands/road-nodes.js'
import { setSegmentSpan, updateRoadStyle } from '../../src/l5-commands/road-style.js'
import { createStore } from '../../src/l5-store/index.js'

const path = (...nodes) => {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

const makeRoad = (id, nodes, category = 'secondary', over = {}) => ({
  id,
  category,
  style: defaultStyle(category),
  lanes: defaultLanes(category),
  level: 0,
  structure: 'ground',
  oneway: 'no',
  points: path(...nodes),
  ...over,
})

const view = createView({ scale: 400, baseX: 5, baseY: 5, offsetX: 400, offsetY: 300, width: 800, height: 600 })

describe('1. 侧边吸附坐标直接落盘 & 插点不回弹中线', () => {
  it('在已偏移的单行匝道上插点，起点与新插点都严格保持在车行道轨迹上，绝不回弹到主路中线', () => {
    const project = migrate({
      version: 8,
      roads: [
        makeRoad('road_exp', [[1, 5], [5, 5], [9, 5]], 'expressway', {
          lanes: { count: 4, divided: true, separator: 6 },
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const cw = targetCarriagewaysAtNode(project.roads[0], 1, view)
    const store = createStore({ project, storage: null })
    const pen = createPenTool({ ctx: store, commands: { commitDraft: commitDraftCommand }, getView: () => view })
    pen.setParams({ category: 'ramp', oneway: 'yes' })

    const sR = screenOfWorld(view, cw.R)
    const sOut = screenOfWorld(view, { x: 7, y: cw.R.y + 1 })
    pen.pointerDown({ x: sR.x, y: sR.y, button: 0, modifiers: {} })
    pen.pointerUp({ x: sR.x, y: sR.y, button: 0, modifiers: {} })
    // 预览阶段已落点就在 cw.R.y（不在中线 y=5）
    const draftItem = pen.overlay().find((it) => it.key === 'deco:draft-point:0')
    expect(draftItem).toBeTruthy()
    pen.pointerDown({ x: sOut.x, y: sOut.y, button: 0, modifiers: {} })
    pen.pointerUp({ x: sOut.x, y: sOut.y, button: 0, modifiers: {} })
    pen.keyDown({ key: 'Enter', modifiers: {} })

    const afterCommit = store.getState().project
    const ramp = afterCommit.roads[1]
    expect(ramp.points[1]).toBeCloseTo(cw.R.y, 5)
    // 在偏移匝道首段中点插点 → 起点仍在 cw.R.y，中点严格在 (cw.R.y + (cw.R.y+1))/2，无回弹
    const inserted = insertPointOnRoad(afterCommit, ramp.id, 0, 0.5, { preciseHandles: true })
    const r2 = inserted.project.roads[1]
    expect(r2.points[1]).toBeCloseTo(cw.R.y, 5)
    expect(r2.points[7 + 1]).toBeCloseTo(cw.R.y + 0.5, 5)
  })
})

describe('2. 任意整数 level（无穷多层立交）与层序不碰撞', () => {
  it('migrate / updateRoadStyle / setSegmentSpan / pen.setParams 完整保留 -5 / 3 / 12 等任意整数层', () => {
    const raw = migrate({
      version: 8,
      roads: [
        makeRoad('road_1', [[1, 5], [5, 5], [9, 5]], 'expressway', { level: 3, structure: 'bridge' }),
        makeRoad('road_2', [[1, 6], [9, 6]], 'major', { level: -5, structure: 'tunnel' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    expect(raw.roads[0].level).toBe(3)
    expect(raw.roads[1].level).toBe(-5)

    const p2 = updateRoadStyle(raw, 'road_1', { level: 12 })
    expect(p2.roads[0].level).toBe(12)
    expect(p2.roads[0].structure).toBe('bridge')

    const p3 = setSegmentSpan(p2, 'road_1', [1], { kind: 'tunnel', level: -3 })
    expect(p3.roads[0].spans).toEqual([{ from: 1, to: 1, kind: 'tunnel', level: -3 }])

    const store = createStore({ project: raw, storage: null })
    const pen = createPenTool({ ctx: store, commands: { commitDraft: commitDraftCommand }, getView: () => view })
    pen.setParams({ level: 4 })
    expect(pen.getParams().level).toBe(4)

    // 排序验证：basemap < area < level -15 < level 0 < level 15 < top < decorations
    const keys = [
      { name: 'deco', z: [1e6, 0, 0, 0, 0] },
      { name: 'top', z: zKey(LAYER.top, GROUP.label, 0, 0, 0) },
      { name: 'lv15', z: zKey(15, GROUP.surface, 0, 1, 0) },
      { name: 'lv0', z: zKey(0, GROUP.surface, 0, 1, 0) },
      { name: 'lv-15', z: zKey(-15, GROUP.surface, 0, 1, 0) },
      { name: 'area', z: zKey(LAYER.area, GROUP.area, 0, 0, 0) },
      { name: 'base', z: zKey(LAYER.basemap, GROUP.basemap, 0, 0, 0) },
    ]
    sortItems(keys)
    expect(keys.map((k) => k.name)).toEqual(['base', 'area', 'lv-15', 'lv0', 'lv15', 'top', 'deco'])
    expect(compareZ(zKey(2, GROUP.casing, 0, 1, 0), zKey(1, GROUP.surface, 0, 5, 0))).toBeGreaterThan(0)
  })
})

describe('3. 路口填充修复：主路尽头不伸出假块、不搭隔离带白杠', () => {
  it('单行匝道接在分离主路左端尽头（node 0）：不往主路左侧凭空多伸出块状物', () => {
    const project = migrate({
      version: 8,
      roads: [
        makeRoad('road_exp', [[3, 5], [9, 5]], 'expressway', {
          lanes: { count: 4, divided: true, separator: 6 },
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const cw = targetCarriagewaysAtNode(project.roads[0], 0, view)
    // 匝道以 15° 锐角从右上方向接入左端 L 车行道（与图 1 最左侧同构）
    project.roads.push(
      makeRoad('road_ramp', [[3, cw.L.y], [5, cw.L.y - 0.5]], 'ramp', {
        oneway: 'yes',
        attach: { start: { road: 'road_exp', side: 'L' }, end: null },
      }),
    )
    const { junctions } = collectJunctionFills(project.roads, view)
    for (const j of junctions) {
      // 任何路口多边形都不应越过左端 x=3 向左伸出超过 1 个车行道宽
      for (let i = 0; i < j.surfaceRing.length; i += 7) {
        expect(j.surfaceRing[i]).toBeGreaterThan(3 - 0.05)
      }
    }
  })

  it('两条 180° 直线端点对接的分离路：不凭空在隔离带中线搭“白色横杠”', () => {
    const project = migrate({
      version: 8,
      roads: [
        makeRoad('road_a', [[1, 5], [5, 5]], 'expressway', { lanes: { count: 4, divided: true, separator: 6 } }),
        makeRoad('road_b', [[5, 5], [9, 5]], 'expressway', { lanes: { count: 4, divided: true, separator: 6 } }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const { junctions } = collectJunctionFills(project.roads, view)
    expect(junctions).toHaveLength(0)
  })
})

describe('4. 圆模式：R+Alt 前后画圆 + Ctrl 射线圆心对齐且仅锁圆拖扫角显示', () => {
  it('computeCircle 默认沿法线（上下），alt=true 沿切线（前后）', () => {
    const pts = path([0, 0], [2, 0]) // 切向 t = (1, 0)，法向 n = (0, 1)
    const normalArc = computeCircle(pts, { x: 3, y: -1 }, 0.01, { alt: false })
    expect(normalArc.center.x).toBeCloseTo(2, 6)
    expect(normalArc.center.y).toBeCloseTo(-1, 6)

    const altArc = computeCircle(pts, { x: 3, y: -1 }, 0.01, { alt: true })
    expect(altArc.center.x).toBeCloseTo(3, 6)
    expect(altArc.center.y).toBeCloseTo(0, 6)
    expect(altArc.radius).toBeCloseTo(1, 6)
    expect(altArc.alt).toBe(true)
  })

  it('钢笔圆模式：未锁圆定 R 阶段按 Ctrl 不显示射线；锁圆拖动扫角按 Ctrl 时 24 条射线以圆心为原点', () => {
    const project = migrate({ version: 8, roads: [], regions: [], rails: [], pois: [] })
    const store = createStore({ project, storage: null })
    const pen = createPenTool({ ctx: store, commands: { commitDraft: commitDraftCommand }, getView: () => view })

    const s0 = screenOfWorld(view, { x: 4, y: 5 })
    const s1 = screenOfWorld(view, { x: 5, y: 5 })
    pen.pointerDown({ x: s0.x, y: s0.y, button: 0, modifiers: {} })
    pen.pointerUp({ x: s0.x, y: s0.y, button: 0, modifiers: {} })
    pen.pointerDown({ x: s1.x, y: s1.y, button: 0, modifiers: {} })
    pen.pointerUp({ x: s1.x, y: s1.y, button: 0, modifiers: {} })

    // 按住 R 进入圆模式 + 按下 Ctrl，但尚未锁圆拖动 → 不应出现射线
    const sRad = screenOfWorld(view, { x: 5.5, y: 4.5 })
    pen.keyDown({ key: 'r', modifiers: {} })
    pen.pointerMove({ x: sRad.x, y: sRad.y, modifiers: { ctrl: true } })
    const raysBeforeLock = pen.overlay().filter((it) => it.key.startsWith('deco:ray:'))
    expect(raysBeforeLock).toHaveLength(0)

    // 按下左键锁圆，再按住 Ctrl 拖动扫角 → 出现 24 条射线，原点严格等于圆心 (5, 4.5)
    pen.pointerDown({ x: sRad.x, y: sRad.y, button: 0, modifiers: { ctrl: true } })
    const sSweep = screenOfWorld(view, { x: 5.5, y: 4.5 })
    pen.pointerMove({ x: sSweep.x, y: sSweep.y, modifiers: { ctrl: true } })
    const raysLocked = pen.overlay().filter((it) => it.key.startsWith('deco:ray:'))
    expect(raysLocked).toHaveLength(24)
    expect(raysLocked[0].geometry.points[0]).toBeCloseTo(5, 5)
    expect(raysLocked[0].geometry.points[1]).toBeCloseTo(4.5, 5)
  })
})

describe('5. 片段拖动：默认两侧手柄同步跟随，Alt（symmetric=false）取消对侧跟随', () => {
  it('拖动中间段默认保持平滑点双侧手柄同步平移；symmetric=false 时只动被选段一侧手柄', () => {
    // 4 点曲线路，node 1 带对称手柄 in=(2.5,5), out=(3.5,5)
    const pts = [
      0, 5, 0, 0, 5, 0, 5,
      3, 5, 0, 2.5, 5, 3.5, 5,
      6, 5, 0, 5.5, 5, 6.5, 5,
      9, 5, 0, 9, 5, 9, 5,
    ]
    const project = migrate({
      version: 8,
      roads: [makeRoad('road_1', [[0, 5], [3, 5], [6, 5], [9, 5]], 'major', { points: pts })],
      regions: [],
      rails: [],
      pois: [],
    })

    // 拖动段 1（node 1 → node 2），默认对称：node 1 的 in 与 out 一起下移 +1
    const sym = moveSegments(project, [{ id: 'road_1', segment: 1 }], 0, 1)
    const pSym = sym.roads[0].points
    expect(pSym[7 + 1]).toBeCloseTo(6, 6) // node 1 y
    expect(pSym[7 + 4]).toBeCloseTo(6, 6) // node 1 in.y 跟随
    expect(pSym[7 + 6]).toBeCloseTo(6, 6) // node 1 out.y 跟随
    expect(pSym[14 + 4]).toBeCloseTo(6, 6) // node 2 in.y 跟随
    expect(pSym[14 + 6]).toBeCloseTo(6, 6) // node 2 out.y 跟随

    // 按住 Alt（symmetric: false）：只动属于段 1 的 node 1 out 与 node 2 in；对侧手柄留在原 y=5
    const asym = moveSegments(project, [{ id: 'road_1', segment: 1 }], 0, 1, { symmetric: false })
    const pAsym = asym.roads[0].points
    expect(pAsym[7 + 1]).toBeCloseTo(6, 6)
    expect(pAsym[7 + 4]).toBeCloseTo(5, 6) // node 1 in.y 不动
    expect(pAsym[7 + 6]).toBeCloseTo(6, 6) // node 1 out.y 跟随
    expect(pAsym[14 + 4]).toBeCloseTo(6, 6) // node 2 in.y 跟随
    expect(pAsym[14 + 6]).toBeCloseTo(5, 6) // node 2 out.y 不动
  })
})

describe('6. 单双幅 / 变宽 / 变隔离带的贝塞尔平滑过渡缓冲（Taper）', () => {
  it('单幅 → 双幅分离在弯曲贝塞尔上产出 L/R 两对 taper-casing + taper-surface 且主段端帽切 butt', () => {
    // 弯曲贝塞尔 3 点路：段 0 单幅 2 车道，段 1 双幅 4 车道带隔离带
    const curvedPts = [
      2, 5, 0, 2, 5, 3, 4.5,
      5, 5, 0, 4, 5.4, 6, 4.6,
      8, 5, 0, 7, 5.5, 8, 5,
    ]
    const project = migrate({
      version: 8,
      roads: [
        makeRoad('road_taper', [[2, 5], [5, 5], [8, 5]], 'major', {
          points: curvedPts,
          lanes: { count: 2, divided: false, separator: 0 },
          styleRanges: [{ from: 1, to: 1, style: { lanes: { count: 4, divided: true, separator: 5 } } }],
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const scene = buildScene(project, view)
    const taperCasings = scene.items.filter((i) => i.key.startsWith('taper-casing:road_taper:'))
    const taperSurfaces = scene.items.filter((i) => i.key.startsWith('taper-surface:road_taper:'))
    expect(taperCasings).toHaveLength(2) // L & R
    expect(taperSurfaces).toHaveLength(2)
    expect(taperSurfaces.every((it) => it.geometry.type === 'polygon' && it.geometry.points.length >= 10 * 7)).toBe(true)

    // 相邻主段在接缓冲处采用 butt 帽，无缝衔接
    const run0Surf = scene.items.filter((i) => i.key.startsWith('surface:road_taper:0:r0'))
    expect(run0Surf.some((i) => i.style.lineCap === 'butt')).toBe(true)
  })

  it('跨层交界（level 0 → level 1）不生成平滑缓冲，保持立交边界清晰切口', () => {
    const project = migrate({
      version: 8,
      roads: [
        makeRoad('road_lv', [[2, 5], [5, 5], [8, 5]], 'major', {
          lanes: { count: 2, divided: false, separator: 0 },
          styleRanges: [{ from: 1, to: 1, style: { lanes: { count: 4, divided: true, separator: 5 } } }],
          spans: [{ from: 1, to: 1, kind: 'bridge', level: 1 }],
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const scene = buildScene(project, view)
    expect(scene.items.some((i) => i.key.startsWith('taper-'))).toBe(false)
  })
})
