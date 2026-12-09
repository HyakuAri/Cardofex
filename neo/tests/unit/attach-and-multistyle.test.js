/**
 * D12.6 + D52 · 一条路任意多样式无损合并 + 分离路单行侧边吸附（含普通节点与中点保留）单元测试
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { defaultLanes, defaultStyle } from '../../src/l0-model/catalog.js'
import { migrate } from '../../src/l0-model/schema.js'
import { isOnewaySpec, targetCarriagewaysAtNode } from '../../src/l1-profile/attach.js'
import { collectJunctionFills } from '../../src/l1-derive/junction-fill.js'
import { resolveSegments, resolveStyleAt } from '../../src/l1-style/resolve.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { createPenTool } from '../../src/l4-tools/pen.js'
import { findSnapTarget, screenOfWorld } from '../../src/l4-tools/snap.js'
import { mergeRoads } from '../../src/l5-commands/road.js'
import { commitDraftCommand } from '../../src/l5-commands/road-draft.js'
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

const view = createView({ scale: 200, baseX: 5, baseY: 5, offsetX: 400, offsetY: 300, width: 800, height: 600 })

describe('1. 一条路任意多样式无损合并（等级 / 宽度 / 车道数 / 隔离带 / 层级 / 单双行）', () => {
  it('合并 4 车道分离快速路（地面）+ 2 车道单行支路（高架）：无论 ID 谁小、是否反转，双方外观与宽/层零丢失', () => {
    // 情况 A：road_1(快速路) + road_2(支路高架单行)，反向拼接（端点对端点）
    const pA = migrate({
      version: 8,
      roads: [
        makeRoad('road_1', [[0, 5], [5, 5]], 'expressway', { level: 0, structure: 'ground', oneway: 'no' }),
        makeRoad('road_2', [[10, 5], [5, 5]], 'secondary', { level: 1, structure: 'bridge', oneway: 'yes' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const mA = mergeRoads(pA, 'road_1', 'road_2')
    expect(mA.roads).toHaveLength(1)
    const rA = mA.roads[0]
    expect(rA.id).toBe('road_1')
    const s0 = resolveStyleAt(rA, 0)
    const s1 = resolveStyleAt(rA, 1)
    expect(s0).toMatchObject({ category: 'expressway', fill: '#F9D6A4', oneway: 'no', lanes: { count: 4, divided: true, separator: 3 } })
    expect(s1).toMatchObject({ category: 'secondary', fill: '#FFFFFF', oneway: '-1', lanes: { count: 2, divided: false, separator: 0 } })
    expect(rA.spans).toEqual([{ from: 1, to: 1, kind: 'bridge', level: 1 }])

    // 情况 B：ID 反过来（road_1 是支路、road_2 是快速路），结果同样双边无损！
    const pB = migrate({
      version: 8,
      roads: [
        makeRoad('road_2', [[0, 5], [5, 5]], 'expressway', { level: 0, structure: 'ground' }),
        makeRoad('road_1', [[5, 5], [10, 5]], 'secondary', { level: 1, structure: 'bridge', oneway: 'yes' }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    const mB = mergeRoads(pB, 'road_2', 'road_1')
    const rB = mB.roads[0]
    expect(rB.id).toBe('road_1')
    expect(resolveStyleAt(rB, 0)).toMatchObject({
      category: 'expressway',
      fill: '#F9D6A4',
      lanes: { count: 4, divided: true, separator: 3 },
    })
    expect(resolveStyleAt(rB, 1)).toMatchObject({
      category: 'secondary',
      fill: '#FFFFFF',
      oneway: 'yes',
      lanes: { count: 2, divided: false, separator: 0 },
    })
    expect(rB.spans).toEqual([{ from: 0, to: 0, kind: 'ground', level: 0 }])

    // 建场景验证：快速路段在 level 0 出 L/R 两幅橙色路面（跨层端帽按端拆成 :a/:b），支路段在 level 1 出白色单幅路面
    const scene = buildScene(mA, view)
    const groundSurf = scene.items.filter((i) => i.kind === 'surface' && i.z[0] === 0)
    const bridgeSurf = scene.items.filter((i) => i.kind === 'surface' && i.z[0] === 1)
    expect(groundSurf.length).toBeGreaterThanOrEqual(2)
    expect(groundSurf.every((i) => i.style.fill === '#F9D6A4')).toBe(true)
    expect(groundSurf.some((i) => i.key.includes(':L:'))).toBe(true)
    expect(groundSurf.some((i) => i.key.includes(':R:'))).toBe(true)
    expect(bridgeSurf.length).toBeGreaterThanOrEqual(1)
    expect(bridgeSurf.every((i) => i.style.fill === '#FFFFFF')).toBe(true)
  })

  it('钢笔绘制中途切换等级/车道/隔离带/单行/层级，以及续绘/端点合并，全部精确落入 styleRanges + spans', () => {
    const base = migrate({ version: 8, roads: [], regions: [], rails: [], pois: [] })
    const store = createStore({ project: base })
    const pen = createPenTool({ ctx: store, commands: { commitDraft: commitDraftCommand }, getView: () => view })
    const clickW = (wx, wy) => {
      const s = screenOfWorld(view, { x: wx, y: wy })
      pen.pointerDown({ x: s.x, y: s.y, button: 0, modifiers: {} })
      pen.pointerUp({ x: s.x, y: s.y, button: 0, modifiers: {} })
    }

    pen.setParams({ category: 'expressway', level: 0 })
    clickW(2, 5)
    clickW(5, 5) // 段 0：快速路 4 车道分离 地面
    pen.setParams({ category: 'secondary', lanes: { count: 1, divided: false, separator: 0 }, oneway: 'yes', level: 1 })
    clickW(8, 5) // 段 1：单行 1 车道支路 高架
    pen.keyDown({ key: 'Enter', modifiers: {} })

    const r = store.getState().project.roads[0]
    expect(resolveSegments(r)).toHaveLength(2)
    expect(resolveStyleAt(r, 0)).toMatchObject({ category: 'expressway', lanes: { count: 4, divided: true, separator: 3 } })
    expect(resolveStyleAt(r, 1)).toMatchObject({ category: 'secondary', oneway: 'yes', lanes: { count: 1, divided: false, separator: 0 } })
    expect(r.spans).toEqual([{ from: 1, to: 1, kind: 'bridge', level: 1 }])
  })
})

describe('2. D12.6 分离路单行侧边吸附（普通节点 + 路段）与保留中点路口吸附', () => {
  const highwayProject = () =>
    migrate({
      version: 8,
      roads: [
        makeRoad('road_exp', [[1, 5], [5, 5], [9, 5]], 'expressway', {
          lanes: { count: 4, divided: true, separator: 6 }, // 放大隔离带确保屏幕上有清晰 L / C / R 三轨间距
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })

  it('单行道判定：分离路=false，双向支路=false，oneway=yes/1车道=true', () => {
    expect(isOnewaySpec({ lanes: { count: 4, divided: true }, oneway: 'no' })).toBe(false)
    expect(isOnewaySpec({ lanes: { count: 2, divided: false }, oneway: 'no' })).toBe(false)
    expect(isOnewaySpec({ lanes: { count: 2, divided: false }, oneway: 'yes' })).toBe(true)
    expect(isOnewaySpec({ lanes: { count: 1, divided: false }, oneway: 'no' })).toBe(true)
  })

  it('单行模式在分离路普通节点与路段上：靠近左/右车行道吸侧边 L/R，靠近中点仍保留中线吸附；双向模式永远只吸中线', () => {
    const project = highwayProject()
    const v = createView({ scale: 400, baseX: 5, baseY: 5, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const cwNode = targetCarriagewaysAtNode(project.roads[0], 1, v)
    expect(cwNode).toBeTruthy()

    const sL = screenOfWorld(v, cwNode.L)
    const sC = screenOfWorld(v, { x: 5, y: 5 })
    const sR = screenOfWorld(v, cwNode.R)

    // 单行道：普通节点 #1 的 L / C / R 三个锚点全部独立可吸；侧边 L/R 直接产出车行道真实世界坐标
    const hitL = findSnapTarget(project, v, { x: sL.x, y: sL.y - 1 }, { allowSideSnap: true })
    expect(hitL).toMatchObject({ type: 'node', road: 'road_exp', node: 1, side: 'L', centerX: 5, centerY: 5 })
    expect(hitL.y).toBeCloseTo(cwNode.L.y, 6)

    const hitR = findSnapTarget(project, v, { x: sR.x, y: sR.y + 1 }, { allowSideSnap: true })
    expect(hitR).toMatchObject({ type: 'node', road: 'road_exp', node: 1, side: 'R', centerX: 5, centerY: 5 })
    expect(hitR.y).toBeCloseTo(cwNode.R.y, 6)

    const hitC = findSnapTarget(project, v, { x: sC.x, y: sC.y }, { allowSideSnap: true })
    expect(hitC).toMatchObject({ type: 'node', road: 'road_exp', node: 1, side: null, x: 5, y: 5 })

    // 双向道：即使光标落在 R 车行道上，也绝不侧边吸附（allowSideSnap=false）
    const hitTwoWay = findSnapTarget(project, v, { x: sR.x, y: sR.y }, { allowSideSnap: false })
    expect(hitTwoWay?.side ?? null).toBeNull()

    // 单行道在视口内路段中段 (x=4.5 → screen.x=200) 同样支持 R 侧边与中点双轨吸附
    const segR = screenOfWorld(v, { x: 4.5, y: cwNode.R.y })
    const hitSegR = findSnapTarget(project, v, { x: segR.x, y: segR.y + 1 }, { allowSideSnap: true })
    expect(hitSegR).toMatchObject({ type: 'segment', road: 'road_exp', side: 'R' })
    expect(hitSegR.centerY).toBeCloseTo(5, 4)
    expect(hitSegR.y).toBeCloseTo(cwNode.R.y, 4)

    const segC = screenOfWorld(v, { x: 4.5, y: 5 })
    const hitSegC = findSnapTarget(project, v, { x: segC.x, y: segC.y }, { allowSideSnap: true })
    expect(hitSegC).toMatchObject({ type: 'segment', road: 'road_exp', side: null })
  })

  it('钢笔单行匝道吸到分离路 R 侧边提交：偏移坐标直接落盘、不插主路中线假节点，且路口盖子仅盖 R 单幅不填实隔离带', () => {
    const project = highwayProject()
    const v = createView({ scale: 400, baseX: 5, baseY: 5, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const store = createStore({ project })
    const pen = createPenTool({ ctx: store, commands: { commitDraft: commitDraftCommand }, getView: () => v })
    pen.setParams({ category: 'ramp', oneway: 'yes' })

    const cwNode = targetCarriagewaysAtNode(project.roads[0], 1, v)
    const sR = screenOfWorld(v, cwNode.R)
    const sOut = screenOfWorld(v, { x: 6, y: 7 })
    pen.pointerDown({ x: sR.x, y: sR.y + 1, button: 0, modifiers: {} })
    pen.pointerUp({ x: sR.x, y: sR.y + 1, button: 0, modifiers: {} })
    pen.pointerDown({ x: sOut.x, y: sOut.y, button: 0, modifiers: {} })
    pen.pointerUp({ x: sOut.x, y: sOut.y, button: 0, modifiers: {} })
    pen.keyDown({ key: 'Enter', modifiers: {} })

    const next = store.getState().project
    expect(next.roads).toHaveLength(2)
    const ramp = next.roads[1]
    // 偏移坐标直接算好存在 road.points，且保留 attach.start 供单幅路口盖子识别
    expect(ramp.attach.start).toEqual({ road: 'road_exp', side: 'R' })
    expect(ramp.points[0]).toBeCloseTo(5, 6)
    expect(ramp.points[1]).toBeCloseTo(cwNode.R.y, 6)

    // 渲染与数据坐标完全一致（无二次偏移，无两张皮）
    const scene1 = buildScene(next, v)
    const rampSurf1 = scene1.items.find((i) => i.key.startsWith(`surface:${ramp.id}:`))
    expect(rampSurf1.geometry.points[1]).toBeCloseTo(cwNode.R.y, 5)

    // 路口填充验证：侧边连接只在 R 车行道处生成单幅盖子（cy ≈ cwNode.R.y > 5），绝不填实中线隔离带（cy = 5）
    const { junctions } = collectJunctionFills(next.roads, v)
    expect(junctions).toHaveLength(1)
    expect(junctions[0].cy).toBeCloseTo(cwNode.R.y, 5)

    // 对比：若一条普通道路直接连到中线 (5, 5) 且 attach = null，路口盖子生成在中线 cy = 5 跨越隔离带
    const throughProject = structuredClone(next)
    throughProject.roads[1].attach.start = null
    throughProject.roads[1].points[1] = 5
    throughProject.roads[1].points[4] = 5
    throughProject.roads[1].points[6] = 5
    const throughJ = collectJunctionFills(throughProject.roads, v)
    expect(throughJ.junctions).toHaveLength(1)
    expect(throughJ.junctions[0].cy).toBeCloseTo(5, 5)
  })
})
