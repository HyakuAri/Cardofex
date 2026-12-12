/**
 * l6-ui · 工作区装配控制器（仿 PS 六区联动）
 *
 * 统筹菜单栏 / 选项栏 / 工具列 / 文档页签 / 标尺 / 右侧 PS 面板（色板 + 属性 + 可展开图层 + 次级图标抽屉）/ 状态栏，
 * 避免把所有 UI 事件与状态细节堆在 `src/main.js`。
 */

import { BASE_SCALE, screenToWorld } from '../l0-geom/view.js'
import { REGION_BASE_TYPES, ROAD_CATEGORIES } from '../l0-model/catalog.js'
import { resolveStyleAt } from '../l1-style/resolve.js'
import { featureEntry } from '../l4-hit/selection.js'
import { updateRegionStyleCommand } from '../l5-commands/region-style.js'
import {
  clearSegmentStyleCommand,
  setSegmentSpanCommand,
  setSegmentStyleCommand,
  updateRoadStyleCommand,
} from '../l5-commands/road-style.js'
import {
  setCategoryLockedCommand,
  setCategoryVisibilityCommand,
  setFeatureLockedCommand,
  setFeatureVisibilityCommand,
} from '../l5-commands/visibility.js'
import { PAPER_PRESETS, TOOL_LABEL } from './commands.js'
import { createDock } from './dock.js'
import { createMenubar } from './menubar.js'
import { createOptionsbar } from './optionsbar.js'
import { createRail } from './rail.js'
import { createRailUiController } from './rail-actions.js'
import { createAnnotUiController } from './annot-actions.js'
import { createBasemapMeasureController } from './basemap-actions.js'
import { createRulers } from './rulers.js'
import { createScalebar } from './scalebar.js'
import { createStatusbar } from './statusbar.js'

const ROAD_BY_ID = new Map(ROAD_CATEGORIES.map((c) => [c.id, c]))

function readCssVar(name, fallback) {
  if (typeof getComputedStyle !== 'function' || typeof document === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function paperColorOf(paperId) {
  const preset = PAPER_PRESETS.find((p) => p.id === paperId) ?? PAPER_PRESETS[0]
  return readCssVar(preset.cssVar, preset.fallback)
}

/** 依据当前选区组装属性面板键值行（保留导出供单测验证官方措辞） */
export function formatSelectionProperties(project, selection, toolId, snap) {
  const entries = Array.isArray(selection?.entries) ? selection.entries : []
  if (entries.length === 1) {
    const entry = entries[0]
    if (entry.kind === 'road') {
      const road = (project?.roads ?? []).find((r) => r.id === entry.id)
      if (road) {
        const cat = ROAD_BY_ID.get(road.category)?.name ?? road.category ?? '未指定'
        const levelLabel = road.level > 0 ? '高架' : road.level < 0 ? '隧道' : '地面'
        const nodes = Math.floor((road.points?.length ?? 0) / 7)
        const isSeg = entry.type === 'segment' && Number.isInteger(entry.seg)
        const segStyle = isSeg ? resolveStyleAt(road, entry.seg) : null
        const lanes = segStyle ? segStyle.lanes.count : (road.lanes?.count ?? 1)
        const divided = segStyle ? segStyle.lanes.divided : !!road.lanes?.divided
        const rows = [
          ['类型', isSeg ? `道路段 ${entry.seg}` : '道路'],
          ['编号', road.id],
          ['等级', cat],
          ['车道', divided ? `${lanes} 车道分离` : `${lanes} 车道`],
          ['层级', levelLabel],
          ['节点', `${nodes}`],
          ['闭合', road.closed ? '是' : '否'],
        ]
        if (Array.isArray(road.styleRanges) && road.styleRanges.length) {
          rows.push(['区间样式', `${road.styleRanges.length} 段覆盖`])
        }
        return rows
      }
    }
    if (entry.kind === 'region') {
      const reg = (project?.regions ?? []).find((r) => r.id === entry.id)
      if (reg) {
        const typeName = REGION_BASE_TYPES[reg.type]?.name ?? reg.type ?? '陆地'
        const blocks = 1 + (reg.pieces?.length ?? 0)
        let holes = 0
        for (const list of reg.holes ?? []) holes += list?.length ?? 0
        const nodes = Math.floor((reg.points?.length ?? 0) / 7)
        const rows = [
          ['类型', '地块'],
          ['编号', reg.id],
          ['用地', typeName],
          ['分块', `${blocks}`],
          ['洞环', `${holes}`],
          ['主环节点', `${nodes}`],
        ]
        if (reg.type === 'custom') {
          rows.push(
            ['填充透明', `${Math.round((reg.fillOpacity ?? 0.22) * 100)}%`],
            ['描边', reg.stroke && reg.stroke !== 'none' ? `${reg.strokeWidth ?? 2} px` : '无'],
            ['线型', Array.isArray(reg.dash) && reg.dash.length ? '虚线' : '实线'],
          )
        }
        return rows
      }
    }
  }
  return [
    ['工具', TOOL_LABEL[toolId] ?? toolId],
    ['选择', selection?.level === 'sub' ? `子级 ${entries.length}` : `${entries.length} 个要素`],
    ['吸附', snap === false ? '关' : '开'],
  ]
}

export function createWorkspace(deps) {
  const {
    shell,
    bus,
    store,
    tools,
    selectTool,
    penTool,
    regionTool,
    railTool,
    poiTool,
    textTool,
    measureTool,
    basemapTool,
    backend,
    overview,
    projectBounds,
  } = deps

  let gridEnabled = true
  let rulersVisible = true
  let scalebarVisible = true
  let penLanesLinked = true
  let paperId = 'dark'
  let dockCollapsed = false
  let eyedropperActive = false
  let cursorScreen = null
  let paletteColors = { fill: '#FFFFFF', stroke: '#BBC3BF' }

  const menubar = createMenubar({ mount: shell.regions.menu, bus })
  const rail = createRail({ mount: shell.regions.rail, bus })
  const optionsbar = createOptionsbar({ mount: shell.regions.options, bus })
  const dock = createDock({ mount: shell.regions.dock, bus })
  const statusbar = createStatusbar({
    mount: shell.regions.status,
    onCancelTask: () => deps.onCancelTask?.(),
  })
  const rulers = createRulers({
    mountX: shell.regions.rulerX,
    mountY: shell.regions.rulerY,
    corner: shell.regions.corner,
  })
  const scalebar = createScalebar({ mount: shell.regions.canvas })
  const railUi = createRailUiController({
    store,
    tools,
    selectTool,
    railTool,
    dock,
    setRailScaleMode: deps.setRailScaleMode,
    requestRedraw: deps.requestRedraw,
  })
  const annotUi = createAnnotUiController({
    store,
    tools,
    poiTool,
    textTool,
    railUi,
    requestRedraw: deps.requestRedraw,
  })
  const bmMeasureUi = createBasemapMeasureController({
    store,
    tools,
    measureTool,
    basemapTool,
    railUi,
    dock,
    getView: deps.getView,
    setView: deps.setView,
    showNotice: deps.showNotice,
    requestRedraw: deps.requestRedraw,
  })

  function applyPaper(id) {
    paperId = id
    const color = paperColorOf(paperId)
    document.documentElement.style.setProperty('--c-paper', color)
    backend.setBackground(color)
  }

  backend.setGrid(gridEnabled)
  applyPaper(paperId)
  shell.setRulersVisible(rulersVisible)

  function toggleFilterKind(kind) {
    const cur = store.getState().filters
    const nextKinds = { ...(cur?.kinds ?? {}) }
    nextKinds[kind] = nextKinds[kind] === false
    store.setFilters({
      kinds: nextKinds,
      roadCategories: cur?.roadCategories ? [...cur.roadCategories] : null,
    })
  }

  function setDockCollapsed(next) {
    dockCollapsed = Boolean(next)
    shell.setDockCollapsed(dockCollapsed)
    dock.setCollapsed(dockCollapsed)
  }

  function applyPaletteColor(channel, hex) {
    if (typeof hex !== 'string' || !hex) return
    paletteColors = { ...paletteColors, [channel]: hex }
    if (railUi.applyLinePaletteColor(channel, hex)) return
    if (annotUi.applyPaletteColor(channel, hex)) return
    const sel = store.getState().selection
    if (tools.activeId === 'pen') {
      penTool.setParams?.({ style: { [channel]: hex } })
    } else if (tools.activeId === 'region') {
      if (regionTool.status?.().region?.type === 'custom') {
        regionTool.setCustomStyle?.({ [channel]: hex })
      }
    } else if (sel?.entries?.length) {
      const first = sel.entries[0]
      if (first.kind === 'road') {
        if (sel.level === 'sub') {
          const segs = sel.entries.filter((e) => e.kind === 'road' && e.id === first.id && e.type === 'segment').map((e) => e.seg)
          if (segs.length) store.dispatch(setSegmentStyleCommand(first.id, segs, { [channel]: hex }))
        } else {
          store.dispatch(updateRoadStyleCommand(first.id, { style: { [channel]: hex } }))
        }
      } else if (first.kind === 'region') {
        store.dispatch(updateRegionStyleCommand(first.id, { [channel]: hex }))
      }
    }
  }

  const TOOL_SWITCH_ACTIONS = new Set([
    'select',
    'pen',
    'region',
    'station',
    'rail',
    'passage',
    'poi',
    'text',
    'measure',
    'basemap',
    'basemap-select',
    'select-feature',
    'poi-bind-area',
  ])

  function setEyedropperActive(next) {
    const on = Boolean(next)
    if (eyedropperActive === on) return
    eyedropperActive = on
    deps.setEyedropper?.(eyedropperActive)
  }

  bus.on('action', (payload = {}) => {
    const { action, value, field, patch } = payload
    if (action === 'toggle-eyedropper') {
      setEyedropperActive(!eyedropperActive)
      deps.requestRedraw()
      return
    }
    if (action === 'cancel-eyedropper') {
      if (eyedropperActive) {
        setEyedropperActive(false)
        deps.requestRedraw()
      }
      return
    }
    if (action === 'eyedropper-pick') {
      setEyedropperActive(false)
      const ch = dock.getPaletteChannel?.() === 'stroke' ? 'stroke' : 'fill'
      applyPaletteColor(ch, value)
      deps.requestRedraw()
      return
    }
    if (TOOL_SWITCH_ACTIONS.has(action) && eyedropperActive) {
      setEyedropperActive(false)
    }
    if (action === 'palette-focus') {
      dock.selectPaletteChannel?.(payload.channel === 'stroke' ? 'stroke' : 'fill')
      return
    }
    if (railUi.handleAction(payload)) return
    if (annotUi.handleAction(payload)) return
    if (bmMeasureUi.handleAction(payload)) return
    if (action === 'select' || action === 'pen' || action === 'region') {
      railUi.clearInspectingLine()
      tools.activate(action)
      deps.requestRedraw()
      return
    }
    if (action === 'select-mode') {
      selectTool?.setBoxMode?.(value)
      deps.requestRedraw()
      return
    }
    if (action === 'region-mode') {
      regionTool.setBooleanMode?.(value)
      deps.requestRedraw()
      return
    }
    if (action === 'region-type') {
      regionTool.setPaintType(value)
      const sel = store.getState().selection
      if (tools.activeId === 'select' && sel?.entries?.length === 1 && sel.entries[0].kind === 'region') {
        store.dispatch(updateRegionStyleCommand(sel.entries[0].id, { type: value }))
      }
      deps.requestRedraw()
      return
    }
    if (action === 'region-custom-style') {
      regionTool.setCustomStyle?.(patch)
      deps.requestRedraw()
      return
    }
    if (action === 'pen-category') {
      penTool.setCategory(value)
      const curPen = penTool.getParams?.()
      if (curPen?.style) paletteColors = { fill: curPen.style.fill, stroke: curPen.style.stroke }
      const sel = store.getState().selection
      if (tools.activeId === 'select' && sel?.entries?.length) {
        if (sel.level === 'sub') {
          const byRoad = new Map()
          for (const e of sel.entries) {
            if (e.kind === 'road' && e.type === 'segment' && Number.isInteger(e.seg)) {
              const list = byRoad.get(e.id) ?? []
              list.push(e.seg)
              byRoad.set(e.id, list)
            }
          }
          for (const [roadId, segs] of byRoad) {
            store.dispatch(setSegmentStyleCommand(roadId, segs, { category: value }))
          }
        } else if (sel.level === 'feature') {
          for (const e of sel.entries) {
            if (e.kind === 'road' && e.id) store.dispatch(updateRoadStyleCommand(e.id, { category: value }))
          }
        }
      }
      deps.requestRedraw()
      return
    }
    if (action === 'pen-param') {
      const cur = penTool.getParams?.() ?? {}
      if (field === 'fill' || field === 'stroke') {
        penTool.setParams?.({ style: { [field]: value } })
        paletteColors = { ...paletteColors, [field]: value }
      } else if (field === 'count') {
        penTool.setParams?.({ lanes: { count: Math.max(1, Math.min(16, Math.round(Number(value) || 1))), divided: false, separator: 0 } })
      } else if (field === 'lanesLink') {
        penLanesLinked = Boolean(value)
        if (penLanesLinked) {
          const l = cur.lanes?.left ?? Math.max(1, Math.ceil((cur.lanes?.count ?? 2) / 2))
          const r = cur.lanes?.right ?? Math.max(1, Math.floor((cur.lanes?.count ?? 2) / 2))
          if (l !== r) penTool.setParams?.({ lanes: { left: l, right: l, count: l * 2 } })
        }
      } else if (field === 'left') {
        const l = Math.max(1, Math.min(8, Math.round(Number(value) || 1)))
        const r = penLanesLinked ? l : (cur.lanes?.right ?? Math.max(1, Math.floor((cur.lanes?.count ?? 2) / 2)))
        penTool.setParams?.({ lanes: { left: l, right: r, count: l + r } })
      } else if (field === 'right') {
        const r = Math.max(1, Math.min(8, Math.round(Number(value) || 1)))
        const l = penLanesLinked ? r : (cur.lanes?.left ?? Math.max(1, Math.ceil((cur.lanes?.count ?? 2) / 2)))
        penTool.setParams?.({ lanes: { left: l, right: r, count: l + r } })
      } else if (field === 'divided') {
        const on = Boolean(value)
        const curL = cur.lanes?.left ?? Math.max(1, Math.ceil((cur.lanes?.count ?? 2) / 2))
        const curR = cur.lanes?.right ?? Math.max(1, Math.floor((cur.lanes?.count ?? 2) / 2))
        penTool.setParams?.({
          lanes: on
            ? { divided: true, left: curL, right: curR, count: curL + curR, separator: Math.max(2, cur.lanes?.separator || 3) }
            : { divided: false, left: curL, right: curR, count: curL + curR, separator: 0 },
        })
      } else if (field === 'separator') {
        penTool.setParams?.({ lanes: { separator: Math.max(0, Number(value) || 0) } })
      } else if (field === 'oneway') {
        const toOneway = Boolean(value)
        if (toOneway) {
          penTool.setParams?.({ oneway: 'yes', lanes: { count: Math.max(1, cur.lanes?.count ?? 2), divided: false, separator: 0 } })
        } else {
          const half = Math.max(1, Math.ceil((cur.lanes?.count ?? 2) / 2))
          penTool.setParams?.({ oneway: 'no', lanes: { count: half * 2, left: half, right: half, divided: false, separator: 0 } })
        }
      } else if (field === 'level') {
        penTool.setParams?.({ level: Number(value) || 0 })
      }
      deps.requestRedraw()
      return
    }
    if (action === 'edit-road-style') {
      store.dispatch(updateRoadStyleCommand(payload.roadId, patch))
      return
    }
    if (action === 'edit-segment-style') {
      store.dispatch(setSegmentStyleCommand(payload.roadId, payload.segments, patch))
      return
    }
    if (action === 'clear-segment-style') {
      store.dispatch(clearSegmentStyleCommand(payload.roadId, payload.segments))
      return
    }
    if (action === 'edit-segment-span') {
      store.dispatch(setSegmentSpanCommand(payload.roadId, payload.segments, payload.spec))
      return
    }
    if (action === 'edit-region-style') {
      store.dispatch(updateRegionStyleCommand(payload.regionId, patch))
      return
    }
    if (action === 'palette-fill') {
      applyPaletteColor('fill', value)
      deps.requestRedraw()
      return
    }
    if (action === 'palette-stroke') {
      applyPaletteColor('stroke', value)
      deps.requestRedraw()
      return
    }
    if (action === 'palette-swap') {
      const nextFill = paletteColors.stroke
      const nextStroke = paletteColors.fill
      paletteColors = { fill: nextFill, stroke: nextStroke }
      applyPaletteColor('fill', nextFill)
      applyPaletteColor('stroke', nextStroke)
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-category-visible') {
      store.dispatch(setCategoryVisibilityCommand(payload.kind, payload.visible))
      return
    }
    if (action === 'toggle-category-locked') {
      store.dispatch(setCategoryLockedCommand(payload.kind, payload.locked))
      return
    }
    if (action === 'toggle-feature-visible') {
      store.dispatch(setFeatureVisibilityCommand(payload.kind, payload.id, payload.visible))
      return
    }
    if (action === 'toggle-feature-locked') {
      store.dispatch(setFeatureLockedCommand(payload.kind, payload.id, payload.locked))
      return
    }
    if (action === 'select-feature') {
      railUi.clearInspectingLine()
      tools.activate('select')
      const entry = featureEntry(payload.kind, payload.id)
      store.setSelection({ level: 'feature', entries: [entry], active: entry })
      if (payload.kind === 'station') {
        const st = (store.getState().project?.stations ?? []).find((s) => s.id === payload.id)
        if (st?.units?.[0]) selectTool?.setRailSub?.({ kind: 'unit', stationId: st.id, id: st.units[0].id })
      } else {
        selectTool?.setRailSub?.(null)
      }
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-filter') {
      toggleFilterKind(value)
      return
    }
    if (action === 'clear-selection') {
      store.setSelection({ level: 'feature', entries: [], active: null })
      return
    }
    if (action === 'edit-copy') {
      deps.onCopy?.()
      return
    }
    if (action === 'edit-cut') {
      deps.onCut?.()
      return
    }
    if (action === 'edit-paste') {
      deps.onPaste?.()
      return
    }
    if (action === 'file-new') {
      deps.onFileNew?.()
      return
    }
    if (action === 'file-open') {
      deps.onFileOpen?.()
      return
    }
    if (action === 'file-save') {
      deps.onFileSave?.({ includeBasemaps: true })
      return
    }
    if (action === 'file-export-vector') {
      deps.onFileSave?.({ includeBasemaps: false })
      return
    }
    if (action === 'undo') {
      store.undo()
      return
    }
    if (action === 'redo') {
      store.redo()
      return
    }
    if (action === 'history-jump') {
      store.jumpToHistory?.(Number(payload.index))
      return
    }
    if (action === 'toggle-snap') {
      store.toggleSnap()
      return
    }
    if (action === 'toggle-grid') {
      gridEnabled = !gridEnabled
      backend.setGrid(gridEnabled)
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-arrows') {
      const next = !(deps.getArrows ? deps.getArrows() : true)
      deps.setArrows?.(next)
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-rulers') {
      rulersVisible = !rulersVisible
      shell.setRulersVisible(rulersVisible)
      rulers.setVisible(rulersVisible)
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-scalebar') {
      scalebarVisible = !scalebarVisible
      scalebar.setVisible(scalebarVisible)
      deps.requestRedraw()
      return
    }
    if (action === 'paper-set') {
      applyPaper(value)
      deps.requestRedraw()
      return
    }
    if (action === 'rail-wide') {
      shell.setRailWide(Boolean(value))
      deps.requestRedraw()
      return
    }
    if (action === 'toggle-dock') {
      setDockCollapsed(!dockCollapsed)
      deps.requestRedraw()
      return
    }
    if (action === 'dock-tab') {
      dock.openTab(value)
      deps.requestRedraw()
      return
    }
    if (action === 'zoom-in') {
      deps.zoomBy(1.25)
      return
    }
    if (action === 'zoom-out') {
      deps.zoomBy(1 / 1.25)
      return
    }
    if (action === 'zoom-set') {
      deps.zoomToPercent(Number(value))
      return
    }
    if (action === 'fit') {
      deps.fitView()
      return
    }
    if (action === 'debug') {
      deps.toggleDebug()
    }
  })

  function updateCursor(screenPt) {
    cursorScreen = screenPt
    rulers.setCursor(screenPt)
    const view = deps.getView()
    if (screenPt && view?.scale > 0) {
      statusbar.setCoord(screenToWorld(view, screenPt.x, screenPt.y))
    } else {
      statusbar.setCoord(null)
    }
  }

  function renderRulers(view) {
    rulers.render(view)
    const crs = store.getState().project?.crs?.scale ?? 1
    scalebar.render(view, crs, paperColorOf(paperId))
  }

  const boundsCache = new WeakMap()
  function refresh() {
    const state = store.getState()
    const view = deps.getView()
    const scale = Math.round((view.scale / BASE_SCALE) * 100)
    const toolStatus = { ...tools.status(), toolId: tools.activeId, debug: deps.isDebug() }
    const world = cursorScreen && view?.scale > 0 ? screenToWorld(view, cursorScreen.x, cursorScreen.y) : null
    if (toolStatus.gesture === 'box') {
      statusbar.update(state, toolStatus, deps.getFlash(), { scale, world, task: deps.getTask?.() })
      return
    }
    const regionType = toolStatus.region?.type ?? 'land'
    const regionMode = regionTool.getBooleanMode?.() ?? 'auto'
    const regionCustomStyle = regionTool.getCustomStyle?.() ?? null
    const penParams = penTool.getParams?.() ?? {}
    const penCategory = penTool.getCategory?.() ?? 'secondary'
    const selectMode = selectTool?.getBoxMode?.() ?? 'replace'
    const railInfo = railUi.buildInfo(state)
    const annotInfo = annotUi.buildInfo()
    const bmMeasureInfo = bmMeasureUi.buildInfo()
    const railParams = railInfo.params
    const railScaleMode = deps.getRailScaleMode ? deps.getRailScaleMode() : 'auto'
    const allTransitLines = state.project?.transitLines ?? []
    const transitLineOptions = (tools.activeId === 'station' ? allTransitLines.filter((l) => l.preset !== 'air') : allTransitLines).map((l) => ({
      id: l.id,
      label: l.name,
    }))
    const activeRailLine = allTransitLines.find((l) => l.id === railParams.lineId) ?? null

    // 同步调色板显示色（正在编辑的逻辑线路 / 钢笔 / POI / 文字 / 当前单选要素）
    if (railInfo.inspectedLine) {
      paletteColors = { ...paletteColors, fill: railInfo.inspectedLine.color }
    } else if (tools.activeId === 'poi') {
      paletteColors = { ...paletteColors, fill: annotInfo.poi.color || '#2EC4D5' }
    } else if (tools.activeId === 'text') {
      paletteColors = { fill: annotInfo.text.color || '#3C4658', stroke: annotInfo.text.stroke && annotInfo.text.stroke !== 'none' ? annotInfo.text.stroke : '#FFFFFF' }
    } else if (tools.activeId === 'pen' && penParams.style) {
      paletteColors = { fill: penParams.style.fill, stroke: penParams.style.stroke }
    } else if (!state.selection?.paths && state.selection?.entries?.length === 1) {
      const e = state.selection.entries[0]
      if (e.kind === 'road') {
        const r = (state.project.roads ?? []).find((x) => x.id === e.id)
        if (r?.style) paletteColors = { fill: r.style.fill, stroke: r.style.stroke }
      } else if (e.kind === 'region') {
        const g = (state.project.regions ?? []).find((x) => x.id === e.id)
        if (g) paletteColors = { fill: g.fill, stroke: g.stroke && g.stroke !== 'none' ? g.stroke : paletteColors.stroke }
      } else if (e.kind === 'poi') {
        const p = (state.project.pois ?? []).find((x) => x.id === e.id)
        if (p) paletteColors = { fill: p.color || '#2EC4D5', stroke: p.area?.fill || paletteColors.stroke }
      } else if (e.kind === 'text') {
        const t = (state.project.texts ?? []).find((x) => x.id === e.id)
        if (t) paletteColors = { fill: t.color || '#3C4658', stroke: t.stroke && t.stroke !== 'none' ? t.stroke : paletteColors.stroke }
      }
    }

    rail.update(state, toolStatus)
    optionsbar.update({
      toolId: tools.activeId,
      state,
      scale,
      grid: gridEnabled,
      rulers: rulersVisible,
      params: {
        'select-mode': selectMode,
        'region-mode': regionMode,
        'region-type': regionType,
        'region-custom-style': regionCustomStyle,
        'pen-category': penCategory,
        'pen-fill': penParams.style?.fill,
        'pen-stroke': penParams.style?.stroke,
        'pen-lanes': penParams.lanes?.count ?? 2,
        'pen-lanes-left': penParams.lanes?.left ?? Math.max(1, Math.ceil((penParams.lanes?.count ?? 2) / 2)),
        'pen-lanes-link': penLanesLinked,
        'pen-lanes-right': penParams.lanes?.right ?? Math.max(1, Math.floor((penParams.lanes?.count ?? 2) / 2)),
        'pen-divided': penParams.lanes?.divided === true,
        'pen-separator': penParams.lanes?.separator ?? 0,
        'pen-oneway': (penParams.oneway ?? 'no') !== 'no',
        'pen-level': String(penParams.level ?? 0),
        'filter-road': state.filters?.kinds?.road !== false,
        'filter-region': state.filters?.kinds?.region !== false,
        'filter-rail': state.filters?.kinds?.rail !== false,
        'filter-station': state.filters?.kinds?.station !== false,
        'filter-poi': state.filters?.kinds?.poi !== false,
        'filter-text': state.filters?.kinds?.text !== false,
        'rail-line': railParams.lineId ?? '',
        'rail-line-options': transitLineOptions,
        'rail-is-air': activeRailLine?.preset === 'air',
        'rail-preset': railParams.stationPreset ?? 'island',
        'rail-tracks': (railParams.tracks ?? 2) === 2,
        'rail-level': String(railParams.level ?? -1),
        'rail-psg-width': railParams.passageWidthM ?? 6,
        'rail-psg-split': Math.round((railParams.passageSplitRatio ?? 0.5) * 100),
        'poi-mode': annotInfo.poi.mode ?? 'point',
        'poi-show-icon': annotInfo.poi.showIcon !== false,
        'poi-show-label': annotInfo.poi.showLabel !== false,
        'poi-fixed': annotInfo.poi.fixed === true,
        'text-size': annotInfo.text.size ?? 28,
        'text-spacing': annotInfo.text.letterSpacing ?? 0,
        'text-align': annotInfo.text.align ?? 'center',
        'text-rotation': annotInfo.text.rotation ?? 0,
        'measure-unit': measureTool?.getUnit?.() ?? 'metric',
        'basemap-calib': bmMeasureInfo.basemapInfo,
      },
    })
    menubar.update({
      canUndo: state.canUndo,
      canRedo: state.canRedo,
      hasSelection: (state.selection?.paths?.count ?? state.selection?.entries?.length ?? 0) > 0,
      canPaste: Boolean(deps.canPaste?.()),
      grid: gridEnabled,
      rulers: rulersVisible,
      scalebar: scalebarVisible,
      arrows: deps.getArrows ? deps.getArrows() : true,
      railScaleAuto: railScaleMode === 'auto',
      railScaleMacro: railScaleMode === 'macro',
      railScaleMicro: railScaleMode === 'micro',
      paperDark: paperId === 'dark',
      paperWarm: paperId === 'warm',
      paperWhite: paperId === 'white',
      debug: deps.isDebug(),
      dockCollapsed,
    })
    const pasteStatus = deps.getPasteStatus?.() ?? null
    const statusForBar = eyedropperActive
      ? { hint: '吸管取色', gesture: null, toolId: 'eyedropper' }
      : pasteStatus
        ? pasteStatus
        : toolStatus
    const activeTask = deps.getTask?.() ?? null
    statusbar.update(state, statusForBar, deps.getFlash(), { scale, world, task: activeTask })
    const rawDocName = deps.getDocName?.() || state.project?.meta?.name || state.project?.name || '未命名地图'
    shell.setDoc({
      name: deps.isDirty?.() ? `${rawDocName} *` : rawDocName,
      scale,
      meta: `${(state.project?.roads ?? []).length} 路  ${(state.project?.regions ?? []).length} 块  ${(state.project?.stations ?? []).length} 站`,
    })

    const histList = store.historyEntries?.() ?? { currentIndex: 0, total: 1, entries: [{ index: 0, label: '初始状态', state: 'current' }] }
    if (!boundsCache.has(state.project) && typeof projectBounds === 'function') {
      boundsCache.set(state.project, projectBounds(state.project))
    }
    const bounds = boundsCache.get(state.project) ?? null
    dock.update({
      project: state.project,
      selection: state.selection,
      toolId: tools.activeId,
      railInfo,
      annotInfo,
      measureResult: bmMeasureInfo.measureResult,
      basemapInfo: bmMeasureInfo.basemapInfo,
      eyedropper: eyedropperActive,
      colors: paletteColors,
      docInfo: {
        bounds,
        paper: paperId,
        rulers: rulersVisible,
        grid: gridEnabled,
        arrows: deps.getArrows ? deps.getArrows() : true,
        filters: {
          road: state.filters?.kinds?.road !== false,
          region: state.filters?.kinds?.region !== false,
          rail: state.filters?.kinds?.rail !== false,
          station: state.filters?.kinds?.station !== false,
          poi: state.filters?.kinds?.poi !== false,
          text: state.filters?.kinds?.text !== false,
        },
        snap: state.snap !== false,
        zoomPct: scale,
      },
      history: {
        canUndo: state.canUndo,
        canRedo: state.canRedo,
        currentIndex: histList.currentIndex,
        entries: histList.entries,
      },
      activeStyles: { road: penCategory, region: regionType },
    })
  }

  return {
    dock,
    rulers,
    scalebar,
    refresh,
    renderRulers,
    updateCursor,
    setTask: (task) => {
      statusbar.setTask(task)
      statusbar.next.hidden = Boolean(task) || !statusbar.next.textContent
    },
    importBasemapFile: (file) => bmMeasureUi.importFile(file),
    setDebugPanel: (node) => dock.setDebug(node),
    state: () => ({ grid: gridEnabled, rulers: rulersVisible, scalebar: scalebarVisible, paper: paperId, dockCollapsed }),
  }
}
