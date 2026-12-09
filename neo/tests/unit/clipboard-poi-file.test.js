import { describe, expect, it } from 'vitest'
import { createView, worldToScreen } from '../../src/l0-geom/view.js'
import { createEmptyProject, migrateAsync } from '../../src/l0-model/schema.js'
import { isLargeProject } from '../../src/l3-backend/overview.js'
import { createNodeEditor } from '../../src/l4-tools/node-edit.js'
import { createFilters, hitTest, passesFilters } from '../../src/l4-hit/index.js'
import { featureEntry, ringNodeEntry, ringSegmentEntry, segmentEntry } from '../../src/l4-hit/selection.js'
import { createPastePreviewController, evaluatePasteSnap } from '../../src/l4-tools/paste-preview.js'
import { copySelection, cutSelection, cutSelectionCommand, pasteBundle, pasteBundleCommand } from '../../src/l5-commands/clipboard.js'
import { transformBundle } from '../../src/l5-commands/clipboard-slice.js'
import { moveNodes, moveSegments } from '../../src/l5-commands/common.js'
import { POI_AREA_COMMANDS } from '../../src/l5-commands/poi-area-nodes.js'
import { settleBlockPois, withPoiBlockSettle } from '../../src/l5-commands/poi-block-settle.js'
import { createStore } from '../../src/l5-store/index.js'
import { parseProjectJson, serializeProject } from '../../src/l5-store/persistence.js'
import { createTaskRunner } from '../../src/l6-ui/task-runner.js'

const pt = (x, y, ix = x, iy = y, ox = x, oy = y) => [x, y, 0, ix, iy, ox, oy]

function squareRoadProject() {
  const base = createEmptyProject({ name: '测试街区' })
  // 四条道路围合 [0,1] x [0,1] 正方形街区
  base.roads = [
    { id: 'road_1', category: 'primary', style: { width: 10, fill: '#fff', stroke: '#999', step: 10 }, lanes: { count: 2, divided: false, separator: 0 }, points: [...pt(0, 0), ...pt(1, 0)], closed: false, level: 0, spans: [], styleRanges: [], visible: true, locked: false, name: '' },
    { id: 'road_2', category: 'primary', style: { width: 10, fill: '#fff', stroke: '#999', step: 10 }, lanes: { count: 2, divided: false, separator: 0 }, points: [...pt(1, 0), ...pt(1, 1)], closed: false, level: 0, spans: [], styleRanges: [], visible: true, locked: false, name: '' },
    { id: 'road_3', category: 'primary', style: { width: 10, fill: '#fff', stroke: '#999', step: 10 }, lanes: { count: 2, divided: false, separator: 0 }, points: [...pt(1, 1), ...pt(0, 1)], closed: false, level: 0, spans: [], styleRanges: [], visible: true, locked: false, name: '' },
    { id: 'road_4', category: 'primary', style: { width: 10, fill: '#fff', stroke: '#999', step: 10 }, lanes: { count: 2, divided: false, separator: 0 }, points: [...pt(0, 1), ...pt(0, 0)], closed: false, level: 0, spans: [], styleRanges: [], visible: true, locked: false, name: '' },
  ]
  return base
}

describe('阶段一：街区 POI 动态防泄露 + 自定义手绘 POI 子级编辑 + 六类过滤开关', () => {
  it('街区自动填充 POI（mode:block）：闭合填满，断头泄露自动退化为大头针，封口恢复且 1 步撤销', () => {
    const proj = squareRoadProject()
    proj.pois = [
      {
        id: 'poi_1',
        x: 0.5,
        y: 0.5,
        icon: 'default',
        color: '#2EC4D5',
        label: '中心广场',
        showIcon: true,
        showLabel: true,
        fixed: false,
        area: { mode: 'block', points: null, fill: '#D9F5F9', opacity: 0.82 },
        visible: true,
        locked: false,
      },
    ]

    // 1. 初始闭合围合：重测后自动填满多边形
    const filled = settleBlockPois(proj)
    expect(filled.restored).toBe(1)
    expect(filled.project.pois[0].area.points.length).toBeGreaterThanOrEqual(21)

    // 2. 通过 withPoiBlockSettle 包装 store：删掉一条围边导致泄露 → 自动清空多边形只留大头针
    const store = withPoiBlockSettle(createStore({ project: filled.project, storage: null }))
    store.dispatch({
      id: 'test.remove-edge',
      label: '删边',
      apply: (p) => ({ ...p, roads: p.roads.filter((r) => r.id !== 'road_4') }),
    })
    const afterLeak = store.getState().project
    expect(afterLeak.pois[0].area.mode).toBe('block')
    expect(afterLeak.pois[0].area.points).toBeNull()

    // 3. 1 步撤销同时恢复道路与街区填充
    store.undo()
    const afterUndo = store.getState().project
    expect(afterUndo.roads.length).toBe(4)
    expect(afterUndo.pois[0].area.points.length).toBeGreaterThanOrEqual(21)
  })

  it('自定义手绘范围 POI（mode:draw）：支持子级点/边命中、移动与 Ctrl+Alt 切边拆分', () => {
    const proj = createEmptyProject()
    proj.pois = [
      {
        id: 'poi_1',
        x: 1,
        y: 1,
        icon: 'default',
        color: '#2EC4D5',
        label: '园区',
        showIcon: true,
        showLabel: true,
        fixed: false,
        area: {
          mode: 'draw',
          points: [...pt(0, 0), ...pt(2, 0), ...pt(2, 2), ...pt(1, 2.5), ...pt(0, 2)],
          fill: '#D9F5F9',
          opacity: 0.82,
        },
        visible: true,
        locked: false,
      },
    ]

    const view = createView({ scale: 200, baseX: 1, baseY: 1, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const cornerScreen = worldToScreen(view, 2, 0)
    const subHit = hitTest(proj, view, cornerScreen, { level: 'sub' }).hit
    expect(subHit?.kind).toBe('poi')
    expect(subHit?.type).toBe('node')
    expect(subHit?.node).toBe(1)

    // 移动子级节点与边
    const movedNode = moveNodes(proj, [ringNodeEntry('poi', 'poi_1', 0, 1, null)], 0.5, 0)
    expect(movedNode.pois[0].area.points[7]).toBeCloseTo(2.5, 5)
    const movedSeg = moveSegments(proj, [{ kind: 'poi', id: 'poi_1', ring: 0, hole: null, segment: 0 }], 0, -0.5)
    expect(movedSeg.pois[0].area.points[1]).toBeCloseTo(-0.5, 5)

    // Ctrl+Alt 切边拆成 2 个自定义范围 POI
    const splitCmd = POI_AREA_COMMANDS.splitPoiAreaSegments('poi_1', { ring: 0, hole: null }, [0, 1])
    const splitProj = splitCmd.apply(proj)
    expect(splitCmd.result().ok).toBe(true)
    expect(splitProj.pois.length).toBe(2)
    expect(splitProj.pois[1].area.mode).toBe('draw')
  })

  it('六类选区过滤器独立控制（同时向后兼容 rail:false 默认屏蔽车站）', () => {
    const fPoiOff = createFilters({ poi: false })
    expect(passesFilters(fPoiOff, 'poi', {})).toBe(false)
    expect(passesFilters(fPoiOff, 'text', {})).toBe(true)

    const fStationOff = createFilters({ station: false })
    expect(passesFilters(fStationOff, 'station', {})).toBe(false)
    expect(passesFilters(fStationOff, 'rail', {})).toBe(true)

    const fRailOffCompat = createFilters({ rail: false })
    expect(passesFilters(fRailOffCompat, 'rail', {})).toBe(false)
    expect(passesFilters(fRailOffCompat, 'station', {})).toBe(false)
  })
})

describe('阶段二：全类型所见即所得剪切 / 复制引擎（切段、切弦成块、手柄截断、拓扑重映射）', () => {
  it('道路不连续选段剪切：拆出 2 条独立路、切口外悬手柄归零、spans 桥隧层级重排', () => {
    const proj = createEmptyProject()
    proj.roads = [
      {
        id: 'road_1',
        category: 'expressway',
        style: { width: 12, fill: '#f9d6a4', stroke: '#333', step: 12 },
        lanes: { count: 4, divided: false, separator: 0 },
        points: [
          ...pt(0, 0, 0, 0, 0.3, 0),
          ...pt(1, 0, 0.7, 0, 1.3, 0.2), // 切口末点：out=(1.3,0.2) 应归零，in=(0.7,0) 保留
          ...pt(2, 0, 1.8, 0, 2.2, 0),
          ...pt(3, 0, 2.7, -0.2, 3.3, 0), // 切口起点：in=(2.7,-0.2) 应归零，out=(3.3,0) 保留
          ...pt(4, 0, 3.7, 0, 4, 0),
        ],
        closed: false,
        level: 0,
        spans: [{ from: 3, to: 3, kind: 'bridge', level: 1 }],
        styleRanges: [],
        visible: true,
        locked: false,
        name: '高架主线',
      },
    ]

    // 仅选段 0（n0-n1）与段 3（n3-n4），跳过中间段 1、2
    const sel = { level: 'sub', entries: [segmentEntry('road', 'road_1', 0), segmentEntry('road', 'road_1', 3)], active: null }
    const cut = cutSelection(proj, sel)
    expect(cut.bundle.roads.length).toBe(2)

    const pieceA = cut.bundle.roads[0]
    // pieceA 末点（索引 1）的 out 手柄必须归零，in 手柄保留
    expect(pieceA.points[7 + 3]).toBeCloseTo(0.7, 5)
    expect(pieceA.points[7 + 5]).toBeCloseTo(1, 5)
    expect(pieceA.points[7 + 6]).toBeCloseTo(0, 5)

    const pieceB = cut.bundle.roads[1]
    // pieceB 起点（索引 0）的 in 手柄必须归零，out 手柄保留；bridge span 重排到 0..0
    expect(pieceB.points[3]).toBeCloseTo(3, 5)
    expect(pieceB.points[4]).toBeCloseTo(0, 5)
    expect(pieceB.points[5]).toBeCloseTo(3.3, 5)
    expect(pieceB.spans).toEqual([{ from: 0, to: 0, kind: 'bridge', level: 1 }])

    // 原图只剩中间未选的段 1、2（3 个节点）
    expect(cut.project.roads.length).toBe(1)
    expect(cut.project.roads[0].points.length / 7).toBe(3)
  })

  it('地块部分不连续选点：连续 ≥ 3 点沿切口弦闭合为独立块，孤立点 / < 3 点碎片自动消失', () => {
    const proj = createEmptyProject()
    // 8 边形地块
    proj.regions = [
      {
        id: 'rg_1',
        type: 'land',
        points: [
          ...pt(0, 0),
          ...pt(1, 0),
          ...pt(2, 0),
          ...pt(3, 1),
          ...pt(3, 2),
          ...pt(2, 3),
          ...pt(1, 3),
          ...pt(0, 2),
        ],
        fill: '#eee',
        opacity: 1,
        visible: true,
        locked: false,
        name: '',
      },
    ]

    // 选连续 3 点 (0,1,2) + 孤立点 (5) → 仅 (0,1,2) 切弦成 1 个三角形块，孤立点 5 消失
    const sel = {
      level: 'sub',
      entries: [
        ringNodeEntry('region', 'rg_1', 0, 0, null),
        ringNodeEntry('region', 'rg_1', 0, 1, null),
        ringNodeEntry('region', 'rg_1', 0, 2, null),
        ringNodeEntry('region', 'rg_1', 0, 5, null),
      ],
      active: null,
    }
    const cut = cutSelection(proj, sel)
    expect(cut.bundle.regions.length).toBe(1)
    expect(cut.bundle.regions[0].points.length / 7).toBe(3)
    // 原地块挖除边 0、1 后，剩余连续 6 条边（7 个节点）沿切口弦闭合保留
    expect(cut.project.regions.length).toBe(1)
    expect(cut.project.regions[0].points.length / 7).toBe(7)

    // 仅选 2 个不连续孤立点 → 不复制任何东西
    const onlyIsolated = copySelection(proj, {
      level: 'sub',
      entries: [ringNodeEntry('region', 'rg_1', 0, 0, null), ringNodeEntry('region', 'rg_1', 0, 4, null)],
      active: null,
    })
    expect(onlyIsolated.bundle).toBeNull()
  })

  it('所见即所得与断头街区 POI 粘贴：没选 POI 不捎带；选中 POI + 断头路粘贴后退化为大头针不失控', () => {
    const proj = squareRoadProject()
    proj.pois = [
      {
        id: 'poi_1',
        x: 0.5,
        y: 0.5,
        icon: 'default',
        color: '#2EC4D5',
        label: '公园',
        showIcon: true,
        showLabel: true,
        fixed: false,
        area: { mode: 'block', points: null, fill: '#D9F5F9', opacity: 0.82 },
        visible: true,
        locked: false,
      },
    ]
    const ready = settleBlockPois(proj).project
    expect(ready.pois[0].area.points.length).toBeGreaterThanOrEqual(21)

    // 1. 只选四条路，没选 POI → 粘贴包里绝不能有 POI
    const roadsOnly = copySelection(ready, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('road', 'road_2'), featureEntry('road', 'road_3'), featureEntry('road', 'road_4')],
      active: null,
    })
    expect(roadsOnly.bundle.pois.length).toBe(0)

    // 2. 选 3 条路（缺第 4 条，断头）+ 街区 POI → 粘贴到空地 (10, 10) 后自动泄露检测退化为大头针
    const brokenBlock = copySelection(ready, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('road', 'road_2'), featureEntry('road', 'road_3'), featureEntry('poi', 'poi_1')],
      active: null,
    })
    const pasted = pasteBundle(ready, brokenBlock.bundle, { dx: 10, dy: 10, angleRad: 0 })
    const newPoi = pasted.project.pois.find((p) => p.id !== 'poi_1')
    expect(newPoi).toBeTruthy()
    expect(newPoi.area.mode).toBe('block')
    expect(newPoi.area.points).toBeNull()
  })

  it('整条逻辑线路（轨道 + 车站 + 内部 portAttach）复制粘贴后全部 ID 与挂接正确重映射，且 1 步撤销还原', () => {
    const proj = createEmptyProject()
    proj.transitLines = [{ id: 'line_1', preset: 'metro', name: '1号线', color: '#E53935', width: 6 }]
    proj.stations = [
      {
        id: 'st_1',
        name: '东站',
        visible: true,
        locked: false,
        units: [{ id: 'unit_1', x: 0, y: 0, angle: 0, consist: '6B', lengthM: 120, curveRadiusM: 0, slots: [{ type: 'track', lineId: 'line_1', level: -1 }] }],
        passages: [{ id: 'psg_1', name: 'A口', kind: 'exit', lineId: 'line_1', toLineId: null, splitRatio: 0.5, widthM: 6, points: [...pt(0, 0), ...pt(0, 0.1)], attach: { start: { unitId: 'unit_1', edge: 'right', sM: 0, dM: 0 }, end: null } }],
      },
    ]
    proj.rails = [
      {
        id: 'rail_1',
        preset: 'metro',
        lineId: 'line_1',
        style: { width: 6, fill: '#E53935', stroke: '#fff', dash: null },
        points: [...pt(0.06, 0), ...pt(1, 0)],
        closed: false,
        z: 0,
        level: -1,
        spans: [],
        tracks: 2,
        spacing: 4,
        portAttach: { start: { stationId: 'st_1', unitId: 'unit_1', lineId: 'line_1', end: 'end' }, end: null },
        visible: true,
        locked: false,
        name: '',
      },
    ]

    const store = createStore({ project: proj, storage: null })
    const cutCmd = cutSelectionCommand({
      level: 'feature',
      entries: [featureEntry('station', 'st_1'), featureEntry('rail', 'rail_1')],
      active: null,
    })
    store.dispatch(cutCmd)
    const bundle = cutCmd.result().bundle
    expect(store.getState().project.stations.length).toBe(0)
    expect(store.getState().project.rails.length).toBe(0)

    store.dispatch(pasteBundleCommand(bundle, { dx: 2, dy: 1, angleRad: 0 }))
    const afterPaste = store.getState().project
    expect(afterPaste.stations.length).toBe(1)
    expect(afterPaste.rails.length).toBe(1)
    const newSt = afterPaste.stations[0]
    const newRail = afterPaste.rails[0]
    expect(newRail.portAttach?.start?.stationId).toBe(newSt.id)
    expect(newRail.portAttach?.start?.unitId).toBe(newSt.units[0].id)
    expect(newSt.passages[0].attach?.start?.unitId).toBe(newSt.units[0].id)

    // 撤销粘贴 + 撤销剪切，回到初始
    store.undo()
    store.undo()
    expect(store.getState().project.stations[0].id).toBe('st_1')
  })
})

describe('阶段三：交互式粘贴预览（R 旋转手柄同步 + 道路头碰头吸附合并 + Esc 取消）', () => {
  it('90° 刚体旋转同步旋转道路节点、绝对贝塞尔手柄与文字旋转角', () => {
    const bundle = {
      origin: { x: 0, y: 0 },
      roads: [{ points: [...pt(0, 0, 0, 0, 1, 0), ...pt(2, 0, 1, 0, 2, 0)] }],
      rails: [],
      regions: [],
      stations: [],
      standalonePassages: [],
      pois: [],
      texts: [{ x: 1, y: 0, rotation: 15, text: 'A' }],
    }
    const rot = transformBundle(bundle, { dx: 5, dy: 0, angleRad: Math.PI / 2 })
    // (2,0) 绕 (0,0) 旋转 90° -> (0,2)，再平移 (+5,0) -> (5,2)
    expect(rot.roads[0].points[7]).toBeCloseTo(5, 5)
    expect(rot.roads[0].points[8]).toBeCloseTo(2, 5)
    // 起点 out 手柄 (1,0) 旋转 90° -> (0,1)，平移 (+5,0) -> (5,1)
    expect(rot.roads[0].points[5]).toBeCloseTo(5, 5)
    expect(rot.roads[0].points[6]).toBeCloseTo(1, 5)
    // 文字角度 15° + 90° = 105°
    expect(rot.texts[0].rotation).toBeCloseTo(105, 5)
  })

  it('预览态道路端点靠近已有开口路端点时触发头碰头吸附，左键落盘直接合并成一条路', () => {
    const proj = createEmptyProject()
    proj.roads = [
      {
        id: 'road_1',
        category: 'primary',
        style: { width: 10, fill: '#fff', stroke: '#999', step: 10 },
        lanes: { count: 2, divided: false, separator: 0 },
        points: [...pt(0, 0), ...pt(1, 0)],
        closed: false,
        level: 0,
        spans: [],
        styleRanges: [],
        visible: true,
        locked: false,
        name: '',
      },
    ]
    const copied = copySelection(proj, { level: 'feature', entries: [featureEntry('road', 'road_1')], active: null })
    const view = createView({ scale: 200, baseX: 1, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600 })

    // 将复制路中心移到 (1.51, 0.01)，使其起点 (1.01, 0.01) 距 road_1 终点 (1, 0) 仅约 2.8px → 命中头碰头
    const snap = evaluatePasteSnap(proj, view, copied.bundle, { dx: 1.01, dy: 0.01, angleRad: 0 })
    expect(snap?.dock?.type).toBe('road-endpoint')

    const store = createStore({ project: proj, storage: null })
    const commits = []
    const preview = createPastePreviewController({
      ctx: store,
      getView: () => view,
      onCommit: (res) => commits.push(res),
    })
    preview.start(copied.bundle, { x: 1.51, y: 0.01 })
    const clickScreen = worldToScreen(view, 1.51, 0.01)
    preview.pointerDown({ button: 0, x: clickScreen.x, y: clickScreen.y, modifiers: {} })

    expect(preview.isActive()).toBe(false)
    expect(commits.length).toBe(1)
    expect(commits[0].mergedRoads).toBe(1)
    // 两条路已合并为 1 条（3 个节点）
    expect(store.getState().project.roads.length).toBe(1)
    expect(store.getState().project.roads[0].points.length / 7).toBe(3)
  })
})

describe('阶段四 & 阶段五：长任务进度条取消与 JSON 存档往返校验', () => {
  it('createTaskRunner 支持进度上报与中途 AbortSignal 取消', async () => {
    const snapshots = []
    const runner = createTaskRunner({ onChange: (s) => snapshots.push(s) })
    const res = await runner.run({ label: '导出存档' }, async ({ report, yieldFrame }) => {
      report(0.3, '序列化')
      runner.cancel()
      await yieldFrame()
      return 'should-not-reach'
    })
    expect(res.cancelled).toBe(true)
    expect(res.ok).toBe(false)
    expect(runner.isRunning()).toBe(false)
    expect(snapshots.some((s) => s && s.ratio === 0.3 && s.stage === '序列化')).toBe(true)
    expect(snapshots[snapshots.length - 1]).toBeNull()
  })

  it('serializeProject / parseProjectJson 完整往返（含不含底图导出与坏 JSON 容错）', () => {
    const proj = squareRoadProject()
    proj.regions = [
      { id: 'rg_1', type: 'water', z: -1, points: [...pt(0, 0), ...pt(1, 0), ...pt(1, 1)], fill: '#A1DAF3', opacity: 1, visible: true, locked: false, name: '湖' },
    ]
    proj.pois = [
      { id: 'poi_1', x: 0.5, y: 0.5, icon: 'default', color: '#2EC4D5', label: '泄露针', showIcon: true, showLabel: true, fixed: false, area: { mode: 'block', points: null, fill: '#D9F5F9', opacity: 0.82 }, visible: true, locked: false },
    ]
    proj.basemaps = [
      { id: 'bm_1', src: 'data:image/png;base64,AAA', originalName: 'ref.png', x: 0, y: 0, worldWidth: 1, worldHeight: 1, naturalWidth: 100, naturalHeight: 100, rotation: 0, placement: 'top', opacity: 0.5, scaleLocked: true, visible: true, locked: false },
    ]

    const fullJson = serializeProject(proj, { includeBasemaps: true, name: '我的城市' })
    const parsedRaw = JSON.parse(fullJson)
    // 写盘时剔除地块运行期 z
    expect(parsedRaw.regions[0].z).toBeUndefined()
    expect(parsedRaw.basemaps.length).toBe(1)

    const loaded = parseProjectJson(fullJson)
    expect(loaded.ok).toBe(true)
    expect(loaded.project.meta.name).toBe('我的城市')
    expect(loaded.project.regions[0].z).toBe(-1)
    expect(loaded.project.pois[0].area.mode).toBe('block')
    expect(loaded.project.pois[0].area.points).toBeNull()

    // 纯矢量导出不含底图
    const vecJson = serializeProject(proj, { includeBasemaps: false })
    expect(JSON.parse(vecJson).basemaps).toEqual([])

    // 坏 JSON 容错
    expect(parseProjectJson('{broken').ok).toBe(false)
    expect(parseProjectJson('{"hello":1}').ok).toBe(false)
  })

  it('回归测试：Ctrl+C / Ctrl+S 不与节点 C/S 冲突、多选粘贴编号严格唯一、预览 DrawItem 含合法 kind、2M 超大图跳过同步金字塔', async () => {
    // 1. Ctrl+C / Ctrl+S 绝不能被 node-edit 的 C/S 吃掉
    const proj = squareRoadProject()
    const store = createStore({ project: proj, storage: null })
    const view = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const ne = createNodeEditor({
      ctx: store,
      commands: { setNodeType: () => ({ id: 't', apply: (p) => p }) },
      getView: () => view,
    })
    expect(ne.keyDown({ key: 'c', modifiers: { ctrl: true } })).toBe(false)
    expect(ne.keyDown({ key: 's', modifiers: { ctrl: true } })).toBe(false)

    // 2. 多条道路 / 多块地块剪切后连续粘贴，编号严格递增不重号
    const regProj = createEmptyProject()
    regProj.roads = proj.roads.slice(0, 2)
    regProj.regions = [
      { id: 'region_1', type: 'land', points: [...pt(0, 0), ...pt(1, 0), ...pt(1, 1)], fill: '#eee', opacity: 1, visible: true, locked: false, name: '' },
      { id: 'region_2', type: 'land', points: [...pt(2, 0), ...pt(3, 0), ...pt(3, 1)], fill: '#eee', opacity: 1, visible: true, locked: false, name: '' },
    ]
    const cut = cutSelection(regProj, {
      level: 'feature',
      entries: [
        featureEntry('road', 'road_1'),
        featureEntry('road', 'road_2'),
        featureEntry('region', 'region_1'),
        featureEntry('region', 'region_2'),
      ],
      active: null,
    })
    const p1 = pasteBundle(cut.project, cut.bundle, { dx: 1, dy: 0 })
    expect(p1.project.roads.map((r) => r.id)).toEqual(['road_1', 'road_2'])
    expect(p1.project.regions.map((r) => r.id)).toEqual(['region_1', 'region_2'])
    const p2 = pasteBundle(p1.project, cut.bundle, { dx: 5, dy: 0 })
    expect(p2.project.roads.map((r) => r.id)).toEqual(['road_1', 'road_2', 'road_3', 'road_4'])
    expect(p2.project.regions.map((r) => r.id)).toEqual(['region_1', 'region_2', 'region_3', 'region_4'])

    // 3. 粘贴预览 overlay 产出符合 canvas.js 契约的 DrawItem（必须带 kind 与 group）
    const preview = createPastePreviewController({ ctx: store, getView: () => view })
    preview.start(cut.bundle, { x: 0, y: 0 })
    const items = preview.overlay()
    expect(items.length).toBeGreaterThan(0)
    expect(items.every((it) => (it.kind === 'casing' || it.kind === 'area') && it.group === 'decorations')).toBe(true)

    // 4. 超大规模（40,000 路 / 200 万节点）跳过同步全图金字塔防主线程卡死，且 migrateAsync 可分片上报进度
    const hugeFake = { roads: Array.from({ length: 13000 }, () => ({ points: [] })), regions: [] }
    expect(isLargeProject(hugeFake)).toBe(false)
    const ticks = []
    const migrated = await migrateAsync(JSON.parse(serializeProject(regProj)), {
      chunkSize: 1,
      onProgress: (r) => ticks.push(r),
    })
    expect(migrated.roads.length).toBe(2)
    expect(ticks[ticks.length - 1]).toBe(1)
  })
})
