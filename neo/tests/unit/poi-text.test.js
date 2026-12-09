import { describe, expect, it } from 'vitest'
import { traceRoadBlockAt, visualCenterOfRing } from '../../src/l0-geom/block-trace.js'
import { pointInRing } from '../../src/l0-geom/polygon.js'
import { createView, worldToScreen } from '../../src/l0-geom/view.js'
import { createEmptyProject, migrate } from '../../src/l0-model/schema.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { selectionDecorations } from '../../src/l2-scene/decorate.js'
import { LAYER } from '../../src/l2-scene/sort.js'
import { sceneToSvg } from '../../src/l3-backend/svg.js'
import { hitTest } from '../../src/l4-hit/index.js'
import { createPoiTool } from '../../src/l4-tools/poi.js'
import { createTextTool } from '../../src/l4-tools/text.js'
import { ANNOT_COMMANDS, addPoiCommand, addTextNoteCommand, updatePoiCommand, updateTextNoteCommand } from '../../src/l5-commands/poi.js'
import { createStore } from '../../src/l5-store/index.js'
import { COMMANDS, RAIL } from '../../src/l6-ui/commands.js'

const corner = (x, y) => [x, y, 0, x, y, x, y]
const segRoad = (id, x0, y0, x1, y1) => ({
  id,
  category: 'secondary',
  points: [...corner(x0, y0), ...corner(x1, y1)],
  closed: false,
  level: 0,
  visible: true,
  locked: false,
})

describe('D56 · POI（独立点 / 街区自动填充 / 手绘范围）与纯净文字工具', () => {
  it('街区最小面追踪：4 条路围合街区（含内部断头支路）精准提取且质心严格落在多边形内，开放区返回 null', () => {
    const roads = [
      segRoad('r1', 0, 0, 1, 0),
      segRoad('r2', 1, 0, 1, 1),
      segRoad('r3', 1, 1, 0, 1),
      segRoad('r4', 0, 1, 0, 0),
      // 内部尽端支路，不应撕裂街区外环
      segRoad('r_spur', 0.5, 0, 0.5, 0.4),
    ]
    const hit = traceRoadBlockAt(roads, { x: 0.3, y: 0.6 })
    expect(hit).not.toBeNull()
    expect(hit.area).toBeCloseTo(1.0, 3)
    expect(pointInRing(hit.pairs, hit.center.x, hit.center.y)).toBe(true)

    // 开放区域返回 null
    expect(traceRoadBlockAt(roads, { x: 2.5, y: 2.5 })).toBeNull()

    // 凹 L 形多边形视觉中心严格落在多边形内部
    const lShape = [[0, 0], [2, 0], [2, 0.4], [0.4, 0.4], [0.4, 2], [0, 2]]
    const lCenter = visualCenterOfRing(lShape)
    expect(pointInRing(lShape, lCenter.x, lCenter.y)).toBe(true)
  })

  it('POI 层序严格隔离：普通地块 < POI范围块(-50000) < 道路(0) < POI大头针与文字(100000)，且绝不混入 regions', () => {
    const base = createEmptyProject({ name: 'poi-layers' })
    const project = migrate({
      ...base,
      regions: [{ id: 'reg_1', type: 'custom', points: [...corner(0, 0), ...corner(2, 0), ...corner(2, 2), ...corner(0, 2)] }],
      roads: [segRoad('road_1', 0, 1, 2, 1)],
      pois: [
        {
          id: 'poi_1',
          x: 1,
          y: 1,
          icon: 'hospital',
          label: '市中心医院',
          color: '#F45B6A',
          showIcon: true,
          showLabel: true,
          area: { points: [...corner(0.2, 0.2), ...corner(1.8, 0.2), ...corner(1.8, 1.8), ...corner(0.2, 1.8)] },
        },
      ],
    })
    expect(project.regions.length).toBe(1) // POI 范围块绝不混入普通地块

    const view = createView({ scale: 600, baseX: 1, baseY: 1, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const scene = buildScene(project, view)
    const idxReg = scene.items.findIndex((it) => it.key === 'area:reg_1:0')
    const idxPoiArea = scene.items.findIndex((it) => it.key === 'area:poi_1:area')
    const idxRoad = scene.items.findIndex((it) => it.key.includes('road_1'))
    const idxPoiIcon = scene.items.findIndex((it) => it.key === 'icon:poi_1')
    const idxPoiLbl = scene.items.findIndex((it) => it.key === 'text:poi_1:label')

    expect(idxReg).toBeGreaterThanOrEqual(0)
    expect(idxPoiArea).toBeGreaterThan(idxReg)
    expect(idxRoad).toBeGreaterThan(idxPoiArea)
    expect(idxPoiIcon).toBeGreaterThan(idxRoad)
    expect(idxPoiLbl).toBeGreaterThan(idxRoad)
    expect(scene.items[idxPoiArea].z[0]).toBe(LAYER.poiArea)
    expect(scene.items[idxPoiIcon].z[0]).toBe(LAYER.top)
  })

  it('POI 图标/文字双独立开关 + 未命名永不显示占位文字 + SVG 矢量水滴导出', () => {
    const store = createStore({ project: createEmptyProject({ name: 'poi-toggles' }) })
    // 1. 未命名 + showIcon=true + showLabel=true -> 仅出图标，不出文字
    store.dispatch(addPoiCommand({ x: 1, y: 1, icon: 'school', label: '', showIcon: true, showLabel: true }))
    // 2. 仅文字（关闭大头针）
    store.dispatch(addPoiCommand({ x: 1.3, y: 1, icon: 'shopping', label: '万达广场', showIcon: false, showLabel: true }))
    // 3. 仅图标（关闭文字）
    store.dispatch(addPoiCommand({ x: 1.6, y: 1, icon: 'hospital', label: '第一医院', showIcon: true, showLabel: false }))

    const p = store.getState().project
    const view = createView({ scale: 1000, baseX: 1.3, baseY: 1, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const scene = buildScene(p, view)

    expect(scene.items.some((it) => it.key === 'icon:poi_1')).toBe(true)
    expect(scene.items.some((it) => it.key === 'text:poi_1:label')).toBe(false)

    expect(scene.items.some((it) => it.key === 'icon:poi_2')).toBe(false)
    const lbl2 = scene.items.find((it) => it.key === 'text:poi_2:label')
    expect(lbl2?.text).toBe('万达广场')
    expect(lbl2?.style.textAlign).toBe('center')

    expect(scene.items.some((it) => it.key === 'icon:poi_3')).toBe(true)
    expect(scene.items.some((it) => it.key === 'text:poi_3:label')).toBe(false)

    const { svg } = sceneToSvg(scene)
    expect(svg).toContain('M0 -28.5') // 矢量水滴路径无损导出到 SVG
    expect(svg).toContain('万达广场')
  })

  it('纯净文字：支持字号与字间距 letterSpacing 横向拉宽（渲染、SVG、命中盒与选框同步生效）', () => {
    const store = createStore({ project: createEmptyProject({ name: 'text-spacing' }) })
    store.dispatch(addTextNoteCommand({ x: 2, y: 2, text: '广州市', size: 32, letterSpacing: 40, color: '#223344' }))
    const p = store.getState().project
    const note = p.texts[0]
    expect(note.size).toBe(32)
    expect(note.letterSpacing).toBe(40)

    const view = createView({ scale: 1000, baseX: 2, baseY: 2, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const scene = buildScene(p, view)
    const item = scene.items.find((it) => it.key === `text:${note.id}`)
    expect(item?.style.letterSpacing).toBe(40)

    const { svg } = sceneToSvg(scene)
    expect(svg).toContain('letter-spacing="40px"')

    // 命中测试：由于字间距 40px 拉宽，锚点右侧 80px 处依然精准命中该文字
    const centerScr = worldToScreen(view, 2, 2)
    const hitWide = hitTest(p, view, { x: centerScr.x + 80, y: centerScr.y }, { scene }).hit
    expect(hitWide?.kind).toBe('text')
    expect(hitWide?.entry?.id).toBe(note.id)

    // 选区装饰框同步拉宽
    const decos = selectionDecorations(p, { level: 'feature', entries: [{ type: 'feature', kind: 'text', id: note.id }] }, view)
    expect(decos.length).toBe(1)
    const xs = decos[0].geometry.points.filter((_, i) => i % 7 === 0)
    const boxWidthPx = (Math.max(...xs) - Math.min(...xs)) * view.scale
    expect(boxWidthPx).toBeGreaterThan(170)

    // 更新字间距与内容
    store.dispatch(updateTextNoteCommand(note.id, { letterSpacing: 60 }))
    expect(store.getState().project.texts[0].letterSpacing).toBe(60)
  })

  it('POI 工具三模式（独立点 / 街区填充 / 手绘范围）+ 左工具列标注分组布局', () => {
    const project = migrate({
      ...createEmptyProject({ name: 'poi-tools' }),
      roads: [segRoad('r1', 0, 0, 1, 0), segRoad('r2', 1, 0, 1, 1), segRoad('r3', 1, 1, 0, 1), segRoad('r4', 0, 1, 0, 0)],
    })
    const store = createStore({ project })
    const view = createView({ scale: 600, baseX: 0.5, baseY: 0.5, offsetX: 500, offsetY: 400, width: 1000, height: 800 })
    const inlineCalls = []
    const poiTool = createPoiTool({
      ctx: store,
      commands: ANNOT_COMMANDS,
      getView: () => view,
      onRequestInlineEdit: (req) => inlineCalls.push(req),
    })

    // 1. 独立点模式（不画范围块）
    poiTool.setParams({ mode: 'point', icon: 'bus' })
    const ptScr = worldToScreen(view, 1.5, 0.5)
    poiTool.pointerDown({ x: ptScr.x, y: ptScr.y, button: 0, modifiers: {} })
    expect(store.getState().project.pois.length).toBe(1)
    expect(store.getState().project.pois[0].area).toBeUndefined()
    expect(inlineCalls.length).toBe(1)

    // 2. 街区填充模式
    poiTool.setParams({ mode: 'block', icon: 'university' })
    const blkScr = worldToScreen(view, 0.5, 0.5)
    poiTool.pointerMove({ x: blkScr.x, y: blkScr.y, modifiers: {} })
    expect(poiTool.overlay().some((d) => d.key === 'deco:poi-block-preview')).toBe(true)
    poiTool.pointerDown({ x: blkScr.x, y: blkScr.y, button: 0, modifiers: {} })
    expect(store.getState().project.pois.length).toBe(2)
    expect(store.getState().project.pois[1].area?.points?.length).toBeGreaterThanOrEqual(21)

    // 3. 手绘范围模式：支持 1/2/3 热键切模式、实时填充预览、回原点虚线与吸附起点闭合
    poiTool.keyDown({ key: '3', modifiers: {} })
    expect(poiTool.getParams().mode).toBe('draw')
    const drawPts = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]
    for (const [wx, wy] of drawPts) {
      const s = worldToScreen(view, wx, wy)
      poiTool.pointerDown({ x: s.x, y: s.y, button: 0, modifiers: {} })
      poiTool.pointerUp({ x: s.x, y: s.y, button: 0, modifiers: {} })
    }
    // 移动至起点附近：同时具备预览填充(area)、回原点虚线(draft-close)与起点吸附圆(snap)
    const startScr = worldToScreen(view, 0.1, 0.1)
    poiTool.pointerMove({ x: startScr.x + 2, y: startScr.y + 1, modifiers: {} })
    const ov = poiTool.overlay()
    expect(ov.some((d) => d.kind === 'area' && d.key !== 'deco:snap')).toBe(true)
    expect(ov.some((d) => d.key === 'deco:draft-close')).toBe(true)
    expect(ov.some((d) => d.key === 'deco:snap')).toBe(true)
    // 单击起点直接吸附闭合提交
    poiTool.pointerDown({ x: startScr.x + 2, y: startScr.y + 1, button: 0, modifiers: {} })
    expect(store.getState().project.pois.length).toBe(3)
    expect(store.getState().project.pois[2].area?.points?.length).toBe(28)

    // 4. 文字工具点击唤起原位输入并带出字距参数
    const textTool = createTextTool({
      ctx: store,
      commands: ANNOT_COMMANDS,
      getView: () => view,
      onRequestInlineEdit: (req) => inlineCalls.push(req),
    })
    textTool.setParams({ size: 36, letterSpacing: 24 })
    textTool.pointerDown({ x: 500, y: 400, button: 0 })
    const lastReq = inlineCalls[inlineCalls.length - 1]
    expect(lastReq.kind).toBe('text-new')
    expect(lastReq.style.letterSpacing).toBe(24)

    // 5. 左工具列在轨交分组下方有独立标注分组 ['poi', 'text']，且快捷键重排无冲突（G地块/L轨道/N地点/T文字）
    const railGroupIdx = RAIL.findIndex((g) => g.includes('rail'))
    expect(RAIL[railGroupIdx + 1]).toEqual(['poi', 'text'])
    expect(COMMANDS.find((c) => c.id === 'region')?.title).toContain('G')
    expect(COMMANDS.find((c) => c.id === 'rail')?.title).toContain('L')
    expect(COMMANDS.find((c) => c.id === 'poi')?.title).toContain('N')
    expect(COMMANDS.find((c) => c.id === 'text')?.title).toContain('T')
  })
})
