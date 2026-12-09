import { describe, expect, it } from 'vitest'
import { createView, worldToScreen } from '../../src/l0-geom/view.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { sceneToSvg } from '../../src/l3-backend/svg.js'
import { createRailTool } from '../../src/l4-tools/rail.js'
import {
  addPassageCommand,
  addStationUnitCommand,
  commitRailCommand,
  deleteRailEntityCommand,
  movePassageNodeCommand,
  updatePassageCommand,
  updateRailCommand,
  updateStationUnitCommand,
  upsertTransitLineCommand,
} from '../../src/l5-commands/rail.js'
import { createStore } from '../../src/l5-store/index.js'
import { buildRailLab, checkRailLab } from '../../tools/make-rail-lab.mjs'

const commands = {
  upsertTransitLine: upsertTransitLineCommand,
  addStationUnit: addStationUnitCommand,
  updateStationUnit: updateStationUnitCommand,
  addPassage: addPassageCommand,
  movePassageNode: movePassageNodeCommand,
  updatePassage: updatePassageCommand,
  commitRail: commitRailCommand,
  updateRail: updateRailCommand,
  deleteRailEntity: deleteRailEntityCommand,
}

describe('rail-lab · D53–D55 积木站体、唯一线路、硬切通道与道岔双态', () => {
  it('全部 rail-lab 自动化断言 100% 通过', () => {
    const project = buildRailLab()
    const { results, failed } = checkRailLab(project)
    expect(failed).toBe(0)
    expect(results.length).toBeGreaterThanOrEqual(15)
  })

  it('宏观与微观场景均可无损输出到 SVG 后端且保留轨交语义分组', () => {
    const project = buildRailLab()
    const macroView = createView({ scale: 800, baseX: 1.8, baseY: 1.15, offsetX: 600, offsetY: 400, width: 1200, height: 800 })
    const microView = createView({ scale: 2200, baseX: 1.8, baseY: 1.75, offsetX: 600, offsetY: 400, width: 1200, height: 800 })

    const macroSvg = sceneToSvg(buildScene(project, macroView)).svg
    const microSvg = sceneToSvg(buildScene(project, microView)).svg

    expect(macroSvg).toContain('rail-metro')
    expect(macroSvg).toContain('rail-rail')
    expect(macroSvg).toContain('rail-air')
    expect(macroSvg).toContain('stations')
    expect(macroSvg).toContain('station-labels')
    expect(microSvg).toContain('南村万博')
    expect(microSvg).toContain('沙园（叠岛同台）')
  })

  it('l4-tools/rail：放站吸附道路中线切线（零道路 junction）+ R 旋转 + 撤销重做', () => {
    const store = createStore({ project: buildRailLab() })
    const view = createView({ scale: 2000, baseX: 1.86, baseY: 1.75, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const tool = createRailTool({ ctx: store, commands, getView: () => view })

    const beforeStations = store.getState().project.stations.length
    const beforeJunctions = store.getState().project.junctions.length

    // 悬停靠近汉溪大道（x=1.86 竖直道路）自动吸附切线 π/2 并落站
    const ptRoad = worldToScreen(view, 1.862, 1.75)
    tool.pointerMove({ x: ptRoad.x, y: ptRoad.y, modifiers: {} })
    tool.pointerDown({ x: ptRoad.x, y: ptRoad.y, button: 0, modifiers: {} })

    const after = store.getState().project
    expect(after.stations.length).toBe(beforeStations + 1)
    expect(after.junctions.length).toBe(beforeJunctions) // 绝不污染道路 junction
    const createdUnit = after.stations[after.stations.length - 1].units[0]
    expect(createdUnit.x).toBeCloseTo(1.86, 3)
    expect(Math.abs(Math.abs(createdUnit.angle) - Math.PI / 2)).toBeLessThan(0.02)

    // 撤销恢复原状
    store.undo()
    expect(store.getState().project.stations.length).toBe(beforeStations)
  })

  it('不同编组同台（4B vs 8A）：相交共享站台取最大长 186m，不相交外侧站台与各自轨道取自身编组长', async () => {
    const { layoutUnitSlots, buildUnitMicroPrimitives } = await import('../../src/l1-derive/station-unit.js')
    const lineById = new Map([
      ['line_1', { id: 'line_1', preset: 'metro', name: '1号线', color: '#E53935' }],
      ['line_2', { id: 'line_2', preset: 'metro', name: '2号线', color: '#1E88E5' }],
    ])
    const unit = {
      id: 'u_mix',
      x: 1,
      y: 1,
      angle: 0,
      consist: '6B',
      lengthM: 120,
      curveRadiusM: 0,
      slots: [
        { type: 'platform', widthM: 5 }, // 仅贴 4B 轨 → 80m
        { type: 'track', lineId: 'line_1', level: -1, consist: '4B', lengthM: 80 },
        { type: 'platform', widthM: 12 }, // 4B 与 8A 共享相交 → max(80, 186) = 186m
        { type: 'track', lineId: 'line_2', level: -1, consist: '8A', lengthM: 186 },
        { type: 'platform', widthM: 5 }, // 仅贴 8A 轨 → 186m
      ],
    }
    const { items } = layoutUnitSlots(unit, lineById)
    expect(items[0].lengthM).toBe(80)
    expect(items[1].lengthM).toBe(80)
    expect(items[2].lengthM).toBe(186)
    expect(items[3].lengthM).toBe(186)
    expect(items[4].lengthM).toBe(186)

    const view = createView({ scale: 2000, baseX: 1, baseY: 1, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const prims = buildUnitMicroPrimitives(unit, lineById, view)
    const outer4B = prims.find((p) => p.suffix === 'u:u_mix:p0')
    const sharedL = prims.find((p) => p.suffix === 'u:u_mix:p2:L')
    const sharedR = prims.find((p) => p.suffix === 'u:u_mix:p2:R')
    const spanX = (pts) => {
      let min = Infinity
      let max = -Infinity
      for (let i = 0; i < pts.length; i += 7) {
        min = Math.min(min, pts[i])
        max = Math.max(max, pts[i])
      }
      return (max - min) * 1000
    }
    expect(spanX(outer4B.geometry.points)).toBeCloseTo(80, 1)
    expect(spanX(sharedL.geometry.points)).toBeCloseTo(186, 1)
    expect(spanX(sharedR.geometry.points)).toBeCloseTo(186, 1)
  })

  it('通道命名规则：仅单端吸附自由末端显示出入口名（如 A），两端都连接站点时永不显示', async () => {
    const { buildStationPrimitives } = await import('../../src/l1-derive/station.js')
    const lineById = new Map([
      ['line_1', { id: 'line_1', preset: 'metro', name: '1号线', color: '#E53935' }],
      ['line_2', { id: 'line_2', preset: 'metro', name: '2号线', color: '#1E88E5' }],
    ])
    const view = createView({ scale: 2200, baseX: 1, baseY: 1, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const station = {
      id: 'st_psg',
      name: '测试站',
      visible: true,
      units: [
        { id: 'u1', x: 1, y: 1, angle: 0, consist: '6B', lengthM: 120, curveRadiusM: 0, slots: [{ type: 'track', lineId: 'line_1', level: -1 }, { type: 'platform', widthM: 10 }] },
      ],
      passages: [
        {
          id: 'psg_exit',
          name: 'A',
          kind: 'exit',
          lineId: 'line_1',
          widthM: 5,
          points: [1.0, 1.005, 0, 1.0, 1.005, 1.0, 1.005, 1.0, 1.04, 0, 1.0, 1.04, 1.0, 1.04],
          attach: { start: { unitId: 'u1', edge: 'right', sM: 0, dM: 5 }, end: null },
        },
        {
          id: 'psg_both',
          name: 'B',
          kind: 'transfer',
          lineId: 'line_1',
          toLineId: 'line_2',
          widthM: 8,
          points: [1.0, 1.005, 0, 1.0, 1.005, 1.0, 1.005, 1.05, 1.005, 0, 1.05, 1.005, 1.05, 1.005],
          attach: {
            start: { unitId: 'u1', edge: 'right', sM: 0, dM: 5 },
            end: { unitId: 'u2', edge: 'left', sM: 0, dM: -5 },
          },
        },
      ],
    }
    const prims = buildStationPrimitives(station, lineById, view, { micro: true, labels: true })
    const exitLbl = prims.find((p) => p.suffix === 'psg:psg_exit:label')
    const bothLbl = prims.find((p) => p.suffix === 'psg:psg_both:label')
    expect(exitLbl).toBeDefined()
    expect(exitLbl.text).toBe('A')
    expect(exitLbl.geometry.points[1]).toBeGreaterThan(1.04) // 位于自由末端外侧
    expect(bothLbl).toBeUndefined() // 双端均吸附时绝不显示
  })

  it('编辑态拖动车站保持吸附道路切线 + 拖出通道两端脱附后松手自动删除', () => {
    const store = createStore({ project: buildRailLab() })
    const view = createView({ scale: 2000, baseX: 1.86, baseY: 2.12, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const tool = createRailTool({ ctx: store, commands, getView: () => view })

    // 1. 放一个偏离汉溪大道（x=1.86）的水平站，切 edit 模式拖近道路，验证自动吸附回 x=1.86 且切线转正
    const pOff = worldToScreen(view, 1.80, 2.12)
    tool.pointerDown({ x: pOff.x, y: pOff.y, button: 0, modifiers: {} })
    const addedSt = store.getState().project.stations[store.getState().project.stations.length - 1]
    const addedUnitId = addedSt.units[0].id

    tool.setMode('edit')
    const downOnUnit = worldToScreen(view, 1.80, 2.12)
    const dragToRoad = worldToScreen(view, 1.861, 2.12)
    tool.pointerDown({ x: downOnUnit.x, y: downOnUnit.y, button: 0, modifiers: {} })
    tool.pointerMove({ x: dragToRoad.x, y: dragToRoad.y, modifiers: {} })
    tool.pointerUp({ x: dragToRoad.x, y: dragToRoad.y, button: 0, modifiers: {} })
    const movedUnit = store.getState().project.stations.find((s) => s.id === addedSt.id).units.find((u) => u.id === addedUnitId)
    expect(movedUnit.x).toBeCloseTo(1.86, 3)
    expect(Math.abs(Math.abs(movedUnit.angle) - Math.PI / 2)).toBeLessThan(0.02)

    // 2. 给该站加一条仅起点吸附的出入口通道，编辑态把起点拖到远处空白处，松手应自动删除该通道
    store.dispatch(
      addPassageCommand({
        stationId: addedSt.id,
        passage: {
          kind: 'exit',
          name: 'A',
          lineId: 'line_1',
          widthM: 5,
          points: [1.86, 2.12, 0, 1.86, 2.12, 1.86, 2.12, 1.82, 2.12, 0, 1.82, 2.12, 1.82, 2.12],
          attach: { start: { unitId: addedUnitId, edge: 'right', sM: 0, dM: 5 }, end: null },
        },
      }),
    )
    const psgBefore = store.getState().project.stations.find((s) => s.id === addedSt.id).passages
    expect(psgBefore.length).toBe(1)

    const pNode0 = worldToScreen(view, 1.86, 2.12)
    const pFar = worldToScreen(view, 1.65, 2.22)
    tool.pointerDown({ x: pNode0.x, y: pNode0.y, button: 0, modifiers: {} })
    tool.pointerMove({ x: pFar.x, y: pFar.y, modifiers: {} })
    tool.pointerUp({ x: pFar.x, y: pFar.y, button: 0, modifiers: {} })
    const psgAfter = store.getState().project.stations.find((s) => s.id === addedSt.id).passages
    expect(psgAfter.length).toBe(0)
  })

  it('主工作区集成：选轨道过滤器透明穿透直选下方道路 + 车站显隐锁定 + 预设文案纯净无杂讯', async () => {
    const { createFilters, hitTest } = await import('../../src/l4-hit/index.js')
    const { setCategoryLocked, setCategoryVisibility } = await import('../../src/l5-commands/visibility.js')
    const { RAIL_PRESET_CHOICES, COMMANDS, toolOptions } = await import('../../src/l6-ui/commands.js')

    // 1. 预设文案纯净（零数字比、零地名、零中点）
    const labels = RAIL_PRESET_CHOICES.map((c) => c.label)
    expect(labels).toEqual(['岛式', '双侧', '一岛一侧', '西班牙', '叠岛', '同台叠岛', '双岛四线', '国铁多台', '停车场'])
    expect(COMMANDS.some((c) => c.id === 'rail')).toBe(true)
    expect(toolOptions('select').some((o) => o.id === 'filter-rail')).toBe(true)

    // 2. 轨道+车站压在汉溪大道正上方时：开启选轨道命中车站，关闭选轨道透明穿透直选道路
    const project = buildRailLab()
    const view = createView({ scale: 2200, baseX: 1.86, baseY: 1.75, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const scene = buildScene(project, view)
    const pt = worldToScreen(view, 1.86, 1.75)

    const hitAll = hitTest(project, view, pt, { scene, filters: createFilters({ rail: true }) }).hit
    expect(hitAll?.kind).toBe('station')

    const hitUnder = hitTest(project, view, pt, { scene, filters: createFilters({ rail: false }) }).hit
    expect(hitUnder?.kind).toBe('road')
    expect(hitUnder?.feature?.id).toBe('road_E_hanxi')

    // 3. 车站图层显隐与锁定命令生效
    const locked = setCategoryLocked(project, 'station', true)
    expect(locked.stations.every((s) => s.locked === true)).toBe(true)
    const hidden = setCategoryVisibility(project, 'station', false)
    expect(hidden.stations.every((s) => s.visible === false)).toBe(true)

    // 4. 左栏独立轨交分类块 + 过滤选项纯图标（无文字）
    const { RAIL } = await import('../../src/l6-ui/commands.js')
    expect(RAIL[2]).toEqual(['station', 'rail', 'passage'])
    const selOpts = toolOptions('select')
    expect(selOpts.filter((o) => o.kind === 'icon-toggle').map((o) => o.id)).toEqual([
      'filter-road',
      'filter-region',
      'filter-rail',
      'filter-station',
      'filter-poi',
      'filter-text',
    ])
  })

  it('站台与通道群组半透明固定合成（0.45，零叠暗且 SVG 带 group opacity）+ 越行线/Alt 单股识别 + 铁路 overlay 三修', async () => {
    const { validateStationSlots } = await import('../../src/l0-model/catalog.js')
    const { STATION_AREA_ALPHA, computeUnitPorts } = await import('../../src/l1-derive/station-unit.js')

    // 1. 站台与通道均带 layerGroup='stationArea' 与固定 layerAlpha=0.45，且 SVG 产出组级 opacity="0.45"
    const project = buildRailLab()
    const microView = createView({ scale: 2200, baseX: 1.8, baseY: 1.75, offsetX: 600, offsetY: 400, width: 1200, height: 800 })
    const microScene = buildScene(project, microView)
    const stAreas = microScene.items.filter((it) => it.layerGroup === 'stationArea')
    expect(stAreas.length).toBeGreaterThan(10)
    expect(stAreas.every((it) => it.layerAlpha === STATION_AREA_ALPHA && it.style.opacity === 1)).toBe(true)
    const microSvg = sceneToSvg(microScene).svg
    expect(microSvg).toContain(`opacity="${STATION_AREA_ALPHA}"`)

    // 2. 越行线规则：同色非越行线最多 2 条；第 3 条须设为 passing:true；linePorts 仅配对 2 条非越行线
    const bad3 = validateStationSlots([
      { type: 'track', lineId: 'line_1', level: -1 },
      { type: 'platform', widthM: 8 },
      { type: 'track', lineId: 'line_1', level: -1 },
      { type: 'track', lineId: 'line_1', level: -1 },
    ])
    expect(bad3.valid).toBe(false)

    const okPassing = validateStationSlots([
      { type: 'platform', widthM: 5 },
      { type: 'track', lineId: 'line_1', level: -1 },
      { type: 'track', lineId: 'line_1', level: -1, passing: true },
      { type: 'track', lineId: 'line_1', level: -1, passing: true },
      { type: 'track', lineId: 'line_1', level: -1 },
      { type: 'platform', widthM: 5 },
    ])
    expect(okPassing.valid).toBe(true)
    const passUnit = { id: 'u_pass', x: 1, y: 1, angle: 0, consist: '6B', lengthM: 120, curveRadiusM: 0, slots: okPassing.slots }
    const { linePorts, slotPorts } = computeUnitPorts(passUnit, new Map(), 'st_p')
    const lpEnd = linePorts.find((p) => p.end === 'end')
    expect(lpEnd.trackCount).toBe(2) // 只配对 2 条非越行线
    expect(slotPorts.filter((p) => p.end === 'end').length).toBe(4) // 全部 4 条单股（含 2 条越行线）均开放给 Alt 单线模式

    // 3. 画轨工具：起笔前吸附小圆圈 + 按住 Alt 吸附单股越行线并落盘单线 + 拖拉手柄可见 + 按住 R 无残留直线橡皮筋
    const store = createStore({ project })
    const tool = createRailTool({ ctx: store, commands, getView: () => microView })
    tool.setMode('rail')
    const pStart = worldToScreen(microView, 1.86, 1.75)
    tool.pointerMove({ x: pStart.x, y: pStart.y, modifiers: {} })
    const preOverlay = tool.overlay()
    expect(preOverlay.some((d) => d.key?.startsWith('deco:snap'))).toBe(true)

    // 按下并拖动拉出贝塞尔手柄 → overlay 必须含手柄装饰
    const p1 = worldToScreen(microView, 1.70, 1.75)
    const p1Drag = { x: p1.x + 30, y: p1.y }
    tool.pointerDown({ x: p1.x, y: p1.y, button: 0, modifiers: { alt: true } })
    tool.pointerMove({ x: p1Drag.x, y: p1Drag.y, modifiers: { alt: true } })
    const handleOverlay = tool.overlay()
    expect(handleOverlay.some((d) => d.key?.includes('handle'))).toBe(true)
    tool.pointerUp({ x: p1Drag.x, y: p1Drag.y, button: 0, modifiers: { alt: true } })

    // 按住 R 进入圆弧模式 → 不应出现直线橡皮筋 deco:draft，而应出现圆弧预览
    const p2 = worldToScreen(microView, 1.76, 1.78)
    tool.keyDown({ key: 'r', repeat: false, modifiers: {} })
    tool.pointerMove({ x: p2.x, y: p2.y, modifiers: {} })
    const arcOverlay = tool.overlay()
    expect(arcOverlay.some((d) => d.key === 'deco:draft')).toBe(false)
    expect(arcOverlay.some((d) => d.key?.startsWith('deco:circle'))).toBe(true)
  })

  it('轨道末端头端接车站自动绑 portAttach + 越行联络宏观收束且圆点居中 + R+Alt 不触发单轨冲突且支持切圆吸附', async () => {
    const { computeUnitPorts } = await import('../../src/l1-derive/station-unit.js')

    // 1. 先画一段向东延伸到 (2.10, 1.00) 的双线轨道，再用车站工具悬停其末端 → 站体头部 0mm 对齐 (2.10, 1.00)，落站自动绑 portAttach
    const store = createStore({ project: buildRailLab() })
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 2,
        points: [1.90, 1.00, 0, 1.90, 1.00, 1.90, 1.00, 2.10, 1.00, 0, 2.10, 1.00, 2.10, 1.00],
      }),
    )
    const addedRail = store.getState().project.rails[store.getState().project.rails.length - 1]
    const view = createView({ scale: 2200, baseX: 2.10, baseY: 1.00, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const tool = createRailTool({ ctx: store, commands, getView: () => view })
    tool.setMode('station')
    tool.setParams({ lineId: 'line_1', lengthM: 120 })

    const endScr = worldToScreen(view, 2.101, 1.00)
    tool.pointerMove({ x: endScr.x, y: endScr.y, modifiers: {} })
    tool.pointerDown({ x: endScr.x, y: endScr.y, button: 0, modifiers: {} })

    const after = store.getState().project
    const newSt = after.stations[after.stations.length - 1]
    const newUnit = newSt.units[0]
    const linkedRail = after.rails.find((r) => r.id === addedRail.id)
    expect(linkedRail.portAttach?.end?.unitId).toBe(newUnit.id)
    expect(linkedRail.portAttach?.end?.end).toBe('start')
    const lineById = new Map(after.transitLines.map((l) => [l.id, l]))
    const startPort = computeUnitPorts(newUnit, lineById, newSt.id).linePorts.find((p) => p.end === 'start')
    expect(startPort.x).toBeCloseTo(2.10, 3)
    expect(startPort.y).toBeCloseTo(1.00, 3)

    // 2. 非对称越行站（含 1 条单侧越行槽 + 同线越行联络单轨）：宏观下联络单轨自动收束不露旁叉，且站圆点居中在非越行正线上
    store.dispatch(
      updateStationUnitCommand(newSt.id, newUnit.id, {
        slots: [
          { type: 'track', lineId: 'line_1', level: -1 },
          { type: 'platform', widthM: 12 },
          { type: 'track', lineId: 'line_1', level: -1 },
          { type: 'track', lineId: 'line_1', level: -1, passing: true },
        ],
      }),
    )
    const uPass = store.getState().project.stations.find((s) => s.id === newSt.id).units[0]
    const passSlotPort = computeUnitPorts(uPass, lineById, newSt.id).slotPorts.find((p) => p.passing && p.end === 'start')
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 1,
        points: [passSlotPort.x, passSlotPort.y, 0, passSlotPort.x, passSlotPort.y, passSlotPort.x, passSlotPort.y, 2.00, 1.00, 0, 2.00, 1.00, 2.00, 1.00],
        portAttach: { start: { stationId: newSt.id, unitId: uPass.id, lineId: 'line_1', end: 'start', slotIndex: passSlotPort.slotIndex }, end: null },
        trackAttach: { start: null, end: { railId: addedRail.id, side: 'R' } },
      }),
    )
    const sidingRail = store.getState().project.rails[store.getState().project.rails.length - 1]
    const macroView = createView({ scale: 600, baseX: 2.10, baseY: 1.00, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const macroScene = buildScene(store.getState().project, macroView)
    expect(macroScene.items.some((it) => it.key.includes(sidingRail.id))).toBe(false) // 宏观不露出越行旁叉
    const macroLine = macroScene.items.find((it) => it.key.startsWith(`surface:${newSt.id}:u:${uPass.id}:ml:line_1`))
    const macroDot = macroScene.items.find((it) => it.key === `area:${newSt.id}:dot:out`)
    const dotCenterY = (Math.min(...macroDot.geometry.points.filter((_, idx) => idx % 7 === 1)) + Math.max(...macroDot.geometry.points.filter((_, idx) => idx % 7 === 1))) / 2
    expect(dotCenterY).toBeCloseTo(macroLine.geometry.points[1], 4) // 宏观圆点严格落在红线正中

    // 3. R + Alt 前后圆不与单轨冲突，且靠近目标轨路自动进入切圆吸附（preset === 'snap'）
    tool.setMode('rail')
    tool.setParams({ tracks: 2 })
    const q1 = worldToScreen(view, 2.00, 1.10)
    const q2 = worldToScreen(view, 2.05, 1.10)
    tool.pointerDown({ x: q1.x, y: q1.y, button: 0, modifiers: {} })
    tool.pointerUp({ x: q1.x, y: q1.y, button: 0, modifiers: {} })
    tool.pointerDown({ x: q2.x, y: q2.y, button: 0, modifiers: {} })
    tool.pointerUp({ x: q2.x, y: q2.y, button: 0, modifiers: {} })
    tool.keyDown({ key: 'r', repeat: false, modifiers: {} })
    const qTarget = worldToScreen(view, 2.08, 1.00) // 吸附到上方现有双线轨道
    tool.pointerMove({ x: qTarget.x, y: qTarget.y, modifiers: { alt: true } })
    expect(tool.status().hint).toContain('吸附切圆')
    // 结束绘制验证依然是双线（R+Alt 未误触发单轨）
    tool.pointerDown({ x: qTarget.x, y: qTarget.y, button: 0, modifiers: { alt: true } })
    tool.pointerUp({ x: qTarget.x, y: qTarget.y, button: 0, modifiers: { alt: true } })
    tool.keyDown({ key: 'Enter', modifiers: {} })
    const committed = store.getState().project.rails[store.getState().project.rails.length - 1]
    expect(committed.tracks).toBe(2)
  })

  it('蓝找蓝红找红端口隔离 + 宏观大层优先 + 站体选中描边 + 非法叠块宽容隐藏 + 停车场梯形（2点引出/取最长编组）', async () => {
    const { inspectStationSlots } = await import('../../src/l0-model/catalog.js')
    const { buildUnitMicroPrimitives, computeUnitPorts, depotMetrics } = await import('../../src/l1-derive/station-unit.js')
    const { selectionDecorations } = await import('../../src/l2-scene/decorate.js')
    const { snapForRail } = await import('../../src/l4-tools/rail-snap.js')

    const project = buildRailLab()
    const store = createStore({ project })
    // 1. 对称四线两线同轴站体：[站台2, 蓝2, 红1, 站台1, 红1, 蓝2, 站台2] → 蓝红端口中心重合于同一点，但按活动线路严格隔离
    store.dispatch(
      addStationUnitCommand({
        name: '同轴测试站',
        unit: {
          x: 3.0,
          y: 1.0,
          angle: 0,
          consist: '6B',
          lengthM: 120,
          slots: [
            { type: 'platform', widthM: 8 },
            { type: 'track', lineId: 'line_2', level: 0 },
            { type: 'track', lineId: 'line_1', level: -1 },
            { type: 'platform', widthM: 12 },
            { type: 'track', lineId: 'line_1', level: -1 },
            { type: 'track', lineId: 'line_2', level: 0 },
            { type: 'platform', widthM: 8 },
          ],
        },
      }),
    )
    const p1 = store.getState().project
    const st = p1.stations[p1.stations.length - 1]
    const u = st.units[0]
    const lineById = new Map(p1.transitLines.map((l) => [l.id, l]))
    const ports = computeUnitPorts(u, lineById, st.id)
    const blueStart = ports.linePorts.find((p) => p.lineId === 'line_2' && p.end === 'start')
    const redStart = ports.linePorts.find((p) => p.lineId === 'line_1' && p.end === 'start')
    expect(blueStart.x).toBeCloseTo(redStart.x, 5)
    expect(blueStart.y).toBeCloseTo(redStart.y, 5)

    const microView = createView({ scale: 2200, baseX: 3.0, baseY: 1.0, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const snapBlue = snapForRail(p1, microView, { x: blueStart.x, y: blueStart.y }, { railTracks: 2, micro: true, activeLineId: 'line_2' })
    const snapRed = snapForRail(p1, microView, { x: redStart.x, y: redStart.y }, { railTracks: 2, micro: true, activeLineId: 'line_1' })
    expect(snapBlue?.type).toBe('port')
    expect(snapBlue.port.lineId).toBe('line_2')
    expect(snapRed?.type).toBe('port')
    expect(snapRed.port.lineId).toBe('line_1')

    // 2. 宏观图层优先：蓝线 level=0 > 红线 level=-1，宏观排序中蓝线必排在红线之后（显示在最上方）
    const macroView = createView({ scale: 600, baseX: 3.0, baseY: 1.0, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const macroScene = buildScene(p1, macroView)
    const redIdx = macroScene.items.findIndex((it) => it.key === `surface:${st.id}:u:${u.id}:ml:line_1:s`)
    const blueIdx = macroScene.items.findIndex((it) => it.key === `surface:${st.id}:u:${u.id}:ml:line_2:s`)
    expect(redIdx).toBeGreaterThanOrEqual(0)
    expect(blueIdx).toBeGreaterThan(redIdx)

    // 3. 单击与框选车站：normalizeSelection 必须保留 station，boxTest 不抛错，待选橙色描边 + 选中蓝色描边正常产出
    const { boxTest } = await import('../../src/l4-hit/index.js')
    const { featureEntry, normalizeSelection } = await import('../../src/l4-hit/selection.js')
    const { pendingDecorations } = await import('../../src/l2-scene/decorate.js')
    const stEntry = featureEntry('station', st.id)
    const norm = normalizeSelection(p1, { level: 'feature', entries: [stEntry], active: stEntry })
    expect(norm.selection.entries).toHaveLength(1)
    expect(norm.selection.entries[0].kind).toBe('station')

    const stScr = worldToScreen(microView, u.x, u.y)
    const boxOut = boxTest(p1, microView, { minX: stScr.x - 40, minY: stScr.y - 40, maxX: stScr.x + 40, maxY: stScr.y + 40 })
    expect(boxOut.candidates.some((c) => c.kind === 'station' && c.id === st.id)).toBe(true)
    const pendDecos = pendingDecorations(p1, boxOut.candidates, microView)
    expect(pendDecos.some((d) => d.key === `deco:pending:station:${st.id}:${u.id}`)).toBe(true)

    const sel = { level: 'feature', entries: [stEntry], active: stEntry }
    const microDecos = selectionDecorations(p1, sel, microView)
    expect(microDecos.some((d) => d.key === `deco:station:${st.id}:${u.id}` && d.style.stroke)).toBe(true)
    const macroDecos = selectionDecorations(p1, sel, macroView)
    expect(macroDecos.some((d) => d.key === `deco:station:${st.id}:${u.id}:ring`)).toBe(true)

    // 4. 非法叠块（尾部再加一块相邻站台）：命令宽容保存，inspectStationSlots 标出非法下标，且画布渲染隐藏非法站台直到摆合法
    const badSlots = [...u.slots, { type: 'platform', widthM: 8 }]
    const inspected = inspectStationSlots(badSlots)
    expect(inspected.valid).toBe(false)
    expect(inspected.invalidIndices.has(badSlots.length - 1)).toBe(true)
    store.dispatch(updateStationUnitCommand(st.id, u.id, { slots: badSlots }))
    const updatedUnit = store.getState().project.stations.find((s) => s.id === st.id).units[0]
    expect(updatedUnit.slots.length).toBe(badSlots.length)
    const validPrims = buildUnitMicroPrimitives(u, lineById, microView, st.id)
    const badPrims = buildUnitMicroPrimitives(updatedUnit, lineById, microView, st.id)
    expect(badPrims.length).toBe(validPrims.length) // 非法相邻站台在画布上被隐藏不渲染

    // 5. 停车场（kind: 'depot'）：梯形无内部轨线、仅窄端 2 个引出点、多车型（4B=80m vs 8A=186m）自动取最长 186m
    store.dispatch(
      addStationUnitCommand({
        name: '东郊停车场',
        unit: {
          kind: 'depot',
          x: 4.0,
          y: 1.0,
          angle: 0,
          consist: '4B',
          lengthM: 80,
          slots: [
            { type: 'track', lineId: 'line_1', level: 0, consist: '4B', lengthM: 80 },
            { type: 'track', lineId: 'line_2', level: 0, consist: '8A', lengthM: 186 },
          ],
        },
      }),
    )
    const p2 = store.getState().project
    const depotSt = p2.stations[p2.stations.length - 1]
    const depotUnit = depotSt.units[0]
    expect(depotUnit.kind).toBe('depot')
    expect(depotMetrics(depotUnit).lengthM).toBe(186)

    const depotPrims = buildUnitMicroPrimitives(depotUnit, lineById, microView, depotSt.id)
    expect(depotPrims.length).toBe(1) // 仅 1 个半透明梯形，内部零轨线
    expect(depotPrims[0].kind).toBe('area')
    expect(depotPrims[0].layerGroup).toBe('stationArea')

    const depotPorts = computeUnitPorts(depotUnit, lineById, depotSt.id)
    expect(depotPorts.slotPorts.length).toBe(2) // 仅窄口 2 个引出点
    expect(depotPorts.slotPorts.every((p) => p.end === 'start')).toBe(true)
    expect(depotPorts.linePorts.every((p) => p.end === 'start' && p.tracks.length === 2)).toBe(true)
  })

  it('双线轨道插入站点（断轨接首尾）与删除站点逆向复原（首尾重连），单线轨道禁止插入与合并', () => {
    const project = buildRailLab()
    const store = createStore({ project })
    // 1. 新建一条 1 km 长直线双线地铁 1 号线
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 2,
        points: [5.0, 2.0, 0, 5.0, 2.0, 5.0, 2.0, 6.0, 2.0, 0, 6.0, 2.0, 6.0, 2.0],
      }),
    )
    const beforeCount = store.getState().project.rails.length
    const targetRail = store.getState().project.rails[beforeCount - 1]
    const view = createView({ scale: 2200, baseX: 5.5, baseY: 2.0, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const tool = createRailTool({ ctx: store, commands, getView: () => view })
    tool.setMode('station')
    tool.setParams({ lineId: 'line_1', stationPreset: 'island', lengthM: 120 })

    // 鼠标移到双线中点 (5.5, 2.0) 并点击插入站点
    const midScr = worldToScreen(view, 5.5, 2.0)
    tool.pointerMove({ x: midScr.x, y: midScr.y, modifiers: {} })
    expect(tool.status().hint).toContain('插入车站')
    tool.pointerDown({ x: midScr.x, y: midScr.y, button: 0, modifiers: {} })

    const afterInsert = store.getState().project
    expect(afterInsert.rails.length).toBe(beforeCount + 1) // 原 1 条双线被精确拆成首尾 2 段
    const insertedSt = afterInsert.stations[afterInsert.stations.length - 1]
    const insertedUnit = insertedSt.units[0]
    const segA = afterInsert.rails.find((r) => r.portAttach?.end?.unitId === insertedUnit.id)
    const segB = afterInsert.rails.find((r) => r.portAttach?.start?.unitId === insertedUnit.id)
    expect(segA).toBeTruthy()
    expect(segB).toBeTruthy()
    expect(segA.id).toBe(targetRail.id)
    expect(segA.points[segA.points.length - 7]).toBeCloseTo(5.44, 3) // 5.5 - 0.06 km
    expect(segB.points[0]).toBeCloseTo(5.56, 3) // 5.5 + 0.06 km

    // 2. 删除该站点 → 逆过程自动断开并合并复原回原 1 条 2 节点直线双线轨
    store.dispatch(deleteRailEntityCommand({ kind: 'unit', stationId: insertedSt.id, id: insertedUnit.id }))
    const afterDelete = store.getState().project
    expect(afterDelete.rails.length).toBe(beforeCount)
    expect(afterDelete.stations.some((s) => s.id === insertedSt.id)).toBe(false)
    const healed = afterDelete.rails.find((r) => r.id === targetRail.id)
    expect(healed.points.length).toBe(14) // 精确复原 2 节点直线（5.0 → 6.0）
    expect(healed.points[0]).toBeCloseTo(5.0, 3)
    expect(healed.points[7]).toBeCloseTo(6.0, 3)
    expect(healed.portAttach).toBeUndefined()

    // 2b. 曲线双线轨道插入站点后再删除：还原的两个过渡节点入/出把手必须严格对称（等长且 180° 反向）
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 2,
        points: [7.0, 2.0, 0, 7.0, 2.0, 7.35, 2.35, 8.0, 2.0, 0, 7.65, 2.35, 8.0, 2.0],
      }),
    )
    const curveRail = store.getState().project.rails[store.getState().project.rails.length - 1]
    const vCurve = createView({ scale: 2200, baseX: 7.5, baseY: 2.2625, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const toolC = createRailTool({ ctx: store, commands, getView: () => vCurve })
    toolC.setMode('station')
    toolC.setParams({ lineId: 'line_1', stationPreset: 'island', lengthM: 120 })
    const cScr = worldToScreen(vCurve, 7.5, 2.2625)
    toolC.pointerMove({ x: cScr.x, y: cScr.y, modifiers: {} })
    toolC.pointerDown({ x: cScr.x, y: cScr.y, button: 0, modifiers: {} })
    const curveSt = store.getState().project.stations[store.getState().project.stations.length - 1]
    store.dispatch(deleteRailEntityCommand({ kind: 'unit', stationId: curveSt.id, id: curveSt.units[0].id }))
    const healedCurve = store.getState().project.rails.find((r) => r.id === curveRail.id)
    expect(healedCurve.points.length).toBe(28) // 4 节点：起点 + 2 个对称还原点 + 终点
    for (const ni of [1, 2]) {
      const k = ni * 7
      const px = healedCurve.points[k]
      const py = healedCurve.points[k + 1]
      const inDx = healedCurve.points[k + 3] - px
      const inDy = healedCurve.points[k + 4] - py
      const outDx = healedCurve.points[k + 5] - px
      const outDy = healedCurve.points[k + 6] - py
      expect(Math.hypot(inDx, inDy)).toBeGreaterThan(1e-4)
      expect(inDx + outDx).toBeCloseTo(0, 3) // 对称等长反向
      expect(inDy + outDy).toBeCloseTo(0, 3)
    }

    // 3. 单线轨道（tracks: 1）禁止插入断开，且删站绝不合并单线轨道
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 1,
        points: [5.0, 2.5, 0, 5.0, 2.5, 5.0, 2.5, 6.0, 2.5, 0, 6.0, 2.5, 6.0, 2.5],
      }),
    )
    const singleCount = store.getState().project.rails.length
    const singleRail = store.getState().project.rails[singleCount - 1]
    const vSingle = createView({ scale: 2200, baseX: 5.5, baseY: 2.5, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const toolS = createRailTool({ ctx: store, commands, getView: () => vSingle })
    toolS.setMode('station')
    toolS.setParams({ lineId: 'line_1', stationPreset: 'island', lengthM: 120 })
    const sMid = worldToScreen(vSingle, 5.5, 2.5)
    toolS.pointerMove({ x: sMid.x, y: sMid.y, modifiers: {} })
    expect(toolS.status().hint).toContain('单线轨道不支持插入')
    toolS.pointerDown({ x: sMid.x, y: sMid.y, button: 0, modifiers: {} })
    expect(store.getState().project.rails.length).toBe(singleCount) // 单线未被拆分！

    // 手动把 2 条单线轨挂在同一站点两端，删站后绝不合并（仍为 2 条且悬空 portAttach 已清）
    const singleSt = store.getState().project.stations[store.getState().project.stations.length - 1]
    const singleU = singleSt.units[0]
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 1,
        points: [5.0, 2.6, 0, 5.0, 2.6, 5.0, 2.6, 5.44, 2.6, 0, 5.44, 2.6, 5.44, 2.6],
        portAttach: { start: null, end: { stationId: singleSt.id, unitId: singleU.id, lineId: 'line_1', end: 'start', slotIndex: 0 } },
      }),
    )
    store.dispatch(
      commitRailCommand({
        lineId: 'line_1',
        preset: 'metro',
        level: -1,
        tracks: 1,
        points: [5.56, 2.6, 0, 5.56, 2.6, 5.56, 2.6, 6.0, 2.6, 0, 6.0, 2.6, 6.0, 2.6],
        portAttach: { start: { stationId: singleSt.id, unitId: singleU.id, lineId: 'line_1', end: 'end', slotIndex: 0 }, end: null },
      }),
    )
    const beforeSingleDel = store.getState().project.rails.length
    store.dispatch(deleteRailEntityCommand({ kind: 'station', id: singleSt.id }))
    const afterSingleDel = store.getState().project
    expect(afterSingleDel.rails.length).toBe(beforeSingleDel) // 两条单线均保留未合并
    expect(afterSingleDel.rails.some((r) => r.portAttach?.start?.unitId === singleU.id || r.portAttach?.end?.unitId === singleU.id)).toBe(false)
    expect(afterSingleDel.rails.some((r) => r.id === singleRail.id)).toBe(true)
  })

  it('国铁（rail）与航线（air）主工作区全链路接入：三类新建、切换联动同步、吸附隔离与曲线航线标注', async () => {
    const { snapForRail } = await import('../../src/l4-tools/rail-snap.js')
    const { createRailUiController } = await import('../../src/l6-ui/rail-actions.js')

    const project = buildRailLab()
    const store = createStore({ project })
    const view = createView({ scale: 2200, baseX: 1.8, baseY: 1.75, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const railTool = createRailTool({ ctx: store, commands, getView: () => view })
    let activeTool = 'rail'
    const fakeTools = { get activeId() { return activeTool }, activate(id) { activeTool = id } }
    const railUi = createRailUiController({
      store,
      tools: fakeTools,
      selectTool: null,
      railTool,
      dock: { setBottomTab() {} },
      requestRedraw() {},
    })

    // 1. 新建国铁与新建航线：自动匹配各自默认色/宽/虚线/层级/股道
    railUi.handleAction({ action: 'rail-create-line', preset: 'rail' })
    const crLine = store.getState().project.transitLines[store.getState().project.transitLines.length - 1]
    expect(crLine.preset).toBe('rail')
    expect(crLine.width).toBe(6)
    expect(railTool.getParams().lineId).toBe(crLine.id)
    expect(railTool.getParams().level).toBe(0)

    railUi.handleAction({ action: 'rail-create-line', preset: 'air' })
    const airLine = store.getState().project.transitLines[store.getState().project.transitLines.length - 1]
    expect(airLine.preset).toBe('air')
    expect(Array.isArray(airLine.dash)).toBe(true)
    expect(railTool.getParams().tracks).toBe(1)

    // 切到车站工具时，若当前是航线自动回退到非航线线路
    railUi.handleAction({ action: 'station' })
    const activeAfterStation = store.getState().project.transitLines.find((l) => l.id === railTool.getParams().lineId)
    expect(activeAfterStation.preset).not.toBe('air')

    // 2. 航线画轨不吸附地铁站端口；国铁单线道岔不跨类吸附到地铁双线
    const pCur = store.getState().project
    const stB = pCur.stations.find((s) => s.id === 'station_D_island')
    const airSnapAtStation = snapForRail(pCur, view, { x: stB.units[0].x - 0.055, y: stB.units[0].y }, { railTracks: 1, micro: true, activeLineId: airLine.id, activePreset: 'air' })
    expect(airSnapAtStation?.type).not.toBe('port')

    // 3. 修改逻辑线路类别 metro -> air 自动同步已绘轨道（preset='air', tracks=1, spacing=0）
    store.dispatch(
      commitRailCommand({
        lineId: crLine.id,
        preset: 'rail',
        level: 0,
        tracks: 2,
        points: [4.0, 0.5, 0, 4.0, 0.5, 4.2, 0.8, 4.6, 0.5, 0, 4.4, 0.8, 4.6, 0.5],
      }),
    )
    const testRail = store.getState().project.rails[store.getState().project.rails.length - 1]
    store.dispatch(upsertTransitLineCommand({ ...crLine, preset: 'air', dash: [14, 6] }))
    const syncedRail = store.getState().project.rails.find((r) => r.id === testRail.id)
    expect(syncedRail.preset).toBe('air')
    expect(syncedRail.tracks).toBe(1)
    expect(syncedRail.spacing).toBe(0)

    // 4. 弯曲航线名称标注精确落在贝塞尔曲线中点（而非弦中点 y=0.5）
    store.dispatch(updateRailCommand(testRail.id, { name: '滨海快航' }))
    const airView = createView({ scale: 1000, baseX: 4.3, baseY: 0.725, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const airScene = buildScene(store.getState().project, airView)
    const airLbl = airScene.items.find((it) => it.key === `label:${testRail.id}:air`)
    expect(airLbl?.text).toBe('滨海快航')
    expect(airLbl.geometry.points[1]).toBeGreaterThan(0.65) // 曲线中点 y≈0.725，明显大于弦中点 0.5
  })
})
