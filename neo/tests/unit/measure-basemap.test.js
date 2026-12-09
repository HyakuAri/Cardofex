import { describe, expect, it } from 'vitest'
import {
  basemapMetersPerPixel,
  calibrateBasemapByPoints,
  computeDualScalebar,
  formatAreaImperial,
  formatAreaMetric,
  formatLengthImperial,
  formatLengthMetric,
  measurePolygonPoints,
  measurePolylinePoints,
  measureSelection,
  toMeters,
  worldToBasemapPixel,
} from '../../src/l0-geom/measure.js'
import { createView } from '../../src/l0-geom/view.js'
import { createEmptyProject } from '../../src/l0-model/schema.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { LAYER } from '../../src/l2-scene/sort.js'
import { featureEntry, segmentEntry } from '../../src/l4-hit/selection.js'
import { createBasemapTool } from '../../src/l4-tools/basemap.js'
import { createMeasureTool } from '../../src/l4-tools/measure.js'
import { createSelectTool } from '../../src/l4-tools/select.js'
import { BASEMAP_COMMANDS } from '../../src/l5-commands/basemap.js'
import { createStore } from '../../src/l5-store/index.js'

function s7(coords) {
  const out = []
  for (const [x, y, z = 0] of coords) out.push(x, y, z, x, y, x, y)
  return out
}

describe('l0-geom/measure · 双制式比例尺与单位换算', () => {
  it('双制式比例尺：同一缩放下上公制下英制各自按 1/2/5 取整且像素宽准确对应', () => {
    const sb = computeDualScalebar(200, 1, 168) // 200 px/km => 0.2 px/m => 168px = 840m
    expect(sb.metric.meters).toBe(500)
    expect(sb.metric.label).toBe('500 m')
    expect(sb.metric.px).toBeCloseTo(100, 5)
    // 840m ≈ 0.522 mi => 0.5 mi = 804.672 m => ~160.93 px
    expect(sb.imperial.label).toBe('0.5 mi')
    expect(sb.imperial.px).toBeCloseTo(804.672 * 0.2, 3)
    expect(sb.totalPx).toBe(Math.max(sb.metric.px, sb.imperial.px))

    // 高缩放：英制切 ft，公制切 m
    const zoomed = computeDualScalebar(4000, 1, 168) // 4 px/m => max 42 m ≈ 137.8 ft
    expect(zoomed.metric.label).toBe('20 m')
    expect(zoomed.imperial.label).toBe('100 ft')
  })

  it('单位换算与格式化（公制 / 英制）', () => {
    expect(toMeters(500, 'm')).toBe(500)
    expect(toMeters(1.5, 'km')).toBe(1500)
    expect(toMeters(1, 'mi')).toBeCloseTo(1609.344, 5)
    expect(formatLengthMetric(0.45)).toBe('450 m')
    expect(formatLengthMetric(2.5)).toBe('2.5 km')
    expect(formatLengthImperial(1.609344)).toBe('1 mi')
    expect(formatAreaMetric(0.05)).toBe('5 ha')
    expect(formatAreaMetric(2.5)).toBe('2.5 km²')
    expect(formatAreaImperial(2.589988110336)).toBe('1 mi²')
  })
})

describe('l0-geom/measure · 底图 100% 平铺与主画布 1px→m 校准', () => {
  it('导入底图默认按 100% 视图 1:1 像素平铺、置顶半透明、锁定手动缩放', () => {
    const store = createStore({ project: createEmptyProject(), storage: null })
    store.dispatch(
      BASEMAP_COMMANDS.addBasemap({
        src: 'data:image/png;base64,AA',
        originalName: 'demo.png',
        naturalWidth: 2000,
        naturalHeight: 1000,
        centerX: 5,
        centerY: 3,
      }),
    )
    const bm = store.getState().project.basemaps[0]
    expect(bm.worldWidth).toBe(2) // 2000 px * 1 m/px = 2 km
    expect(bm.worldHeight).toBe(1) // 1000 px * 1 m/px = 1 km
    expect(bm.x).toBe(4)
    expect(bm.y).toBe(2.5)
    expect(bm.placement).toBe('top')
    expect(bm.opacity).toBe(0.5)
    expect(bm.scaleLocked).toBe(true)
    expect(basemapMetersPerPixel(bm)).toBeCloseTo(1, 6)

    // 置顶底图应排在 LAYER.basemapTop，切换置底后排在 LAYER.basemap
    const view = createView({ scale: 200, width: 800, height: 600, offsetX: 0, offsetY: 0 })
    const topScene = buildScene(store.getState().project, view)
    const imgTop = topScene.items.find((it) => it.kind === 'image')
    expect(imgTop.z[0]).toBe(LAYER.basemapTop)
    expect(imgTop.worldWidth).toBe(2)
    expect(imgTop.worldHeight).toBe(1)

    store.dispatch(BASEMAP_COMMANDS.updateBasemap(bm.id, { placement: 'bottom' }))
    const botScene = buildScene(store.getState().project, view)
    const imgBot = botScene.items.find((it) => it.kind === 'image')
    expect(imgBot.z[0]).toBe(LAYER.basemap)
  })

  it('主画布两点校准：按原图像素距离算出 1px→m，只放缩底图且锚定中点不动（含旋转底图）', () => {
    const bm = {
      id: 'bm_1',
      src: 'data:,',
      x: 0,
      y: 0,
      worldWidth: 2, // 2000 px @ 1 m/px
      worldHeight: 1, // 1000 px
      naturalWidth: 2000,
      naturalHeight: 1000,
      rotation: 90,
    }
    // 旋转 90° 后，中心在 (1, 0.5)。取沿图水平方向（世界 y 方向）相距 0.2 km = 200 px 的两点
    const worldA = { x: 1, y: 0.4 }
    const worldB = { x: 1, y: 0.6 }
    const pA = worldToBasemapPixel(bm, worldA.x, worldA.y)
    const pB = worldToBasemapPixel(bm, worldB.x, worldB.y)
    expect(Math.hypot(pB.x - pA.x, pB.y - pA.y)).toBeCloseTo(200, 4)

    // 标定这 200 px 实际代表 1000 m => 1 px = 5 m => 2000 px = 10 km, 1000 px = 5 km
    const res = calibrateBasemapByPoints(bm, worldA, worldB, 1000, 1)
    expect(res.pixelDist).toBeCloseTo(200, 4)
    expect(res.metersPerPixel).toBeCloseTo(5, 4)
    expect(res.worldWidth).toBeCloseTo(10, 4)
    expect(res.worldHeight).toBeCloseTo(5, 4)
    // 中点 (1, 0.5) 依然是图心（因为 A/B 对称于中心）
    expect(res.x + res.worldWidth / 2).toBeCloseTo(1, 4)
    expect(res.y + res.worldHeight / 2).toBeCloseTo(0.5, 4)
  })
})

describe('l0-geom/measure · 选区自动测算（连续道路/轨道/线路/地块/POI 范围）', () => {
  const project = {
    ...createEmptyProject(),
    roads: [
      { id: 'road_1', level: 0, closed: false, points: s7([[0, 0], [1, 0]]) }, // 1 km
      { id: 'road_2', level: 1, closed: false, points: s7([[1, 0], [2, 0]]) }, // 1 km, 异层连续
      { id: 'road_3', level: 0, closed: false, points: s7([[1, 0], [1, 1]]) }, // 1 km, T 分叉
      { id: 'road_4', level: 0, closed: false, points: s7([[5, 5], [6, 5]]) }, // 断开
    ],
    transitLines: [{ id: 'line_1', preset: 'metro', name: '地铁 1 号线', color: '#E53935' }],
    rails: [
      { id: 'rail_1', lineId: 'line_1', level: -1, closed: false, points: s7([[0, 0], [3, 0]]) },
      { id: 'rail_2', lineId: 'line_1', level: 0, closed: false, points: s7([[3, 0], [3, 4]]) },
    ],
    regions: [
      {
        id: 'region_1',
        type: 'land',
        points: s7([[0, 0], [2, 0], [2, 2], [0, 2]]), // 4 km²
        pieces: [],
        holes: [[s7([[0.5, 0.5], [1.5, 0.5], [1.5, 1.5], [0.5, 1.5]])]], // -1 km²
      },
    ],
    pois: [
      { id: 'poi_1', x: 0.5, y: 0.5, label: '校园', area: { points: s7([[0, 0], [1, 0], [1, 0.5], [0, 0.5]]) } },
      { id: 'poi_2', x: 3, y: 3, label: '独立点' },
    ],
  }

  it('连续跨层道路合法求和；T 字分叉 / 断开 / 混类均明确拦截', () => {
    const ok = measureSelection(project, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('road', 'road_2')],
    })
    expect(ok.valid).toBe(true)
    expect(ok.lengthKm).toBeCloseTo(2, 5)

    // 选 T 字三岔 → 拒绝
    const branch = measureSelection(project, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('road', 'road_2'), featureEntry('road', 'road_3')],
    })
    expect(branch.valid).toBe(false)
    expect(branch.reason).toBe('branch')

    // 子级选转弯两段（road_1 + road_3）→ 合法连续
    const turn = measureSelection(project, {
      level: 'sub',
      entries: [segmentEntry('road', 'road_1', 0), segmentEntry('road', 'road_3', 0)],
    })
    expect(turn.valid).toBe(true)
    expect(turn.lengthKm).toBeCloseTo(2, 5)

    // 断开道路 → 拒绝
    const disc = measureSelection(project, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('road', 'road_4')],
    })
    expect(disc.valid).toBe(false)
    expect(disc.reason).toBe('disconnected')

    // 混合要素类型 → 拒绝
    const mixed = measureSelection(project, {
      level: 'feature',
      entries: [featureEntry('road', 'road_1'), featureEntry('rail', 'rail_1')],
    })
    expect(mixed.valid).toBe(false)
    expect(mixed.reason).toBe('mixed')
  })

  it('轨道与逻辑线路里程、地块扣洞净面积与周长、带范围块 POI 面积与周长', () => {
    const railSel = measureSelection(project, {
      level: 'feature',
      entries: [featureEntry('rail', 'rail_1'), featureEntry('rail', 'rail_2')],
    })
    expect(railSel.valid).toBe(true)
    expect(railSel.lengthKm).toBeCloseTo(7, 5)

    // 无选区时按当前查看逻辑线路统计
    const lineRes = measureSelection(project, { level: 'feature', entries: [] }, project.transitLines[0])
    expect(lineRes.valid).toBe(true)
    expect(lineRes.kind).toBe('line')
    expect(lineRes.lengthKm).toBeCloseTo(7, 5)

    // 地块净面积 4 - 1 = 3 km²，外周长 8 km，洞周长 4 km
    const regRes = measureSelection(project, { level: 'feature', entries: [featureEntry('region', 'region_1')] })
    expect(regRes.valid).toBe(true)
    expect(regRes.areaSqKm).toBeCloseTo(3, 4)
    expect(regRes.outerPerimeterKm).toBeCloseTo(8, 4)
    expect(regRes.holePerimeterKm).toBeCloseTo(4, 4)

    // 有地块范围的 POI → 显示面积 0.5 km² 与周长 3 km
    const poiAreaRes = measureSelection(project, { level: 'feature', entries: [featureEntry('poi', 'poi_1')] })
    expect(poiAreaRes.valid).toBe(true)
    expect(poiAreaRes.areaSqKm).toBeCloseTo(0.5, 4)
    expect(poiAreaRes.perimeterKm).toBeCloseTo(3, 4)

    // 独立点 POI → 无地块范围
    const poiPtRes = measureSelection(project, { level: 'feature', entries: [featureEntry('poi', 'poi_2')] })
    expect(poiPtRes.valid).toBe(false)
    expect(poiPtRes.reason).toBe('no-area')
  })
})

describe('l4-tools · 测量工具（D）、底图工具（B）与选择防穿透', () => {
  it('测量工具单模式：开环测距，点回起点自动闭合测面积与周长，右键可重新开环', () => {
    const store = createStore({ project: createEmptyProject(), storage: null })
    const view = createView({ scale: 100, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 800, height: 600 })
    const tool = createMeasureTool({ ctx: store, getView: () => view })

    // 1. 开环折线测距
    tool.pointerDown({ x: 0, y: 0, button: 0 })
    tool.pointerDown({ x: 100, y: 0, button: 0 })
    tool.pointerDown({ x: 100, y: 100, button: 0 })
    tool.keyDown({ key: 'Enter' })
    expect(tool.getResult().closed).toBe(false)
    expect(tool.getResult().totalKm).toBeCloseTo(2, 4)
    expect(measurePolylinePoints([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]).totalKm).toBeCloseTo(2, 4)

    // 2. 清空后围矩形并点回起点 (0, 0) → 自动闭合出面积 2 km²、周长 6 km
    tool.clear()
    tool.pointerDown({ x: 0, y: 0, button: 0 })
    tool.pointerDown({ x: 200, y: 0, button: 0 })
    tool.pointerDown({ x: 200, y: 100, button: 0 })
    tool.pointerDown({ x: 0, y: 100, button: 0 })
    tool.pointerDown({ x: 0, y: 0, button: 0 }) // 点回起点闭合
    expect(tool.getResult().closed).toBe(true)
    expect(tool.getResult().locked).toBe(true)
    expect(tool.getResult().areaSqKm).toBeCloseTo(2, 4)
    expect(tool.getResult().perimeterKm).toBeCloseTo(6, 4)
    expect(measurePolygonPoints([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 0, y: 1 }]).areaSqKm).toBeCloseTo(2, 4)

    // 3. 右键开环回退为折线
    tool.pointerDown({ x: 50, y: 50, button: 2 })
    expect(tool.getResult().closed).toBe(false)
  })

  it('历史记录时间线：记录中文操作名并支持任意步直跳（撤销/重做）', () => {
    const store = createStore({ project: createEmptyProject(), storage: null })
    expect(store.historyEntries()).toEqual({
      currentIndex: 0,
      total: 1,
      entries: [{ index: 0, label: '初始状态', state: 'current' }],
    })

    store.dispatch(
      BASEMAP_COMMANDS.addBasemap({
        src: 'data:image/png;base64,AA',
        originalName: '图1',
        naturalWidth: 1000,
        naturalHeight: 1000,
      }),
    )
    store.beginTransaction('drag')
    store.dispatch(BASEMAP_COMMANDS.moveBasemap('bm_1', 1, 2))
    store.commitTransaction()
    store.dispatch(BASEMAP_COMMANDS.updateBasemap('bm_1', { opacity: 0.8 }))

    const full = store.historyEntries()
    expect(full.currentIndex).toBe(3)
    expect(full.entries.map((e) => e.label)).toEqual(['初始状态', '导入底图', '移动底图', '更新底图'])

    // 直接跳回第 1 步（导入底图后、移动前）
    const back = store.jumpToHistory(1)
    expect(back.ok).toBe(true)
    expect(store.getState().project.basemaps[0].x).toBeCloseTo(-0.5, 4)
    expect(store.historyEntries().entries.map((e) => e.state)).toEqual(['past', 'current', 'future', 'future'])

    // 再直接跳到第 3 步（重做两步）
    const fwd = store.jumpToHistory(3)
    expect(fwd.ok).toBe(true)
    expect(store.getState().project.basemaps[0].opacity).toBe(0.8)
    expect(store.historyEntries().currentIndex).toBe(3)
  })

  it('选择工具（V）完全穿透底图，仅底图工具（B）可选中并完成主画布两点校准', () => {
    const store = createStore({ project: createEmptyProject(), storage: null })
    store.dispatch(
      BASEMAP_COMMANDS.addBasemap({
        src: 'data:image/png;base64,AA',
        originalName: 'ref.png',
        naturalWidth: 1000,
        naturalHeight: 1000,
        centerX: 1,
        centerY: 1,
      }),
    )
    const view = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 800, height: 600 })

    // V 选择工具点击底图中心 (200, 200) → 选区保持为空（防误触穿透）
    const selTool = createSelectTool({ ctx: store, commands: {}, getView: () => view })
    selTool.pointerDown({ x: 200, y: 200, button: 0 })
    selTool.pointerUp({ x: 200, y: 200, button: 0 })
    expect(store.getState().selection.entries).toHaveLength(0)

    // B 底图工具点击底图中心 → 选中底图，进入校准点选两点并应用 1px→m
    const bmTool = createBasemapTool({ ctx: store, commands: BASEMAP_COMMANDS, getView: () => view })
    bmTool.pointerDown({ x: 200, y: 200, button: 0 })
    bmTool.pointerUp({ x: 200, y: 200, button: 0 })
    expect(bmTool.getSelectedId()).toBe('bm_1')

    expect(bmTool.startCalibration()).toBe(true)
    // 底图当前 1000px = 1 km（200px 屏幕宽）；在屏幕上选相距 20px = 0.1 km = 100px 原图
    bmTool.pointerDown({ x: 190, y: 200, button: 0 })
    bmTool.pointerUp({ x: 190, y: 200, button: 0 })
    bmTool.pointerDown({ x: 210, y: 200, button: 0 })
    bmTool.pointerUp({ x: 210, y: 200, button: 0 })
    expect(bmTool.getCalibrationState().pixelDist).toBeCloseTo(100, 2)

    // 标定 100 px = 500 m => 1 px = 5 m => 整图 1000 px = 5 km
    expect(bmTool.applyCalibration(500, 'm')).toBe(true)
    const updated = store.getState().project.basemaps[0]
    expect(updated.worldWidth).toBeCloseTo(5, 3)
    expect(updated.worldHeight).toBeCloseTo(5, 3)
  })
})
