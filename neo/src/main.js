/**
 * neo · 入口（装配层：波次 0–2.5 渲染管线与交互接线）
 * 数据流：`l5-store` 持有 `project`，`l4-tools` 派发纯命令，`l2-scene` / `l3-backend` / `l6-ui` 响应重画。
 */

import { createCanvasBackend } from './l3-backend/canvas.js'
import { createNavigationRenderer } from './l3-backend/navigation.js'
import { createOverviewManager } from './l3-backend/overview.js'
import { createStore } from './l5-store/index.js'
import { withRegionSettle } from './l5-commands/region-settle.js'
import { updateRegionStyleCommand } from './l5-commands/region-style.js'
import { splitSelfIntersectingRoadCommand, withRoadSettle } from './l5-commands/road-self-split.js'
import {
  clearSegmentStyleCommand,
  setRoadAttachCommand,
  setSegmentSpanCommand,
  setSegmentStyleCommand,
  updateRoadStyleCommand,
} from './l5-commands/road-style.js'
import { createToolManager } from './l4-tools/index.js'
import { createSelectTool } from './l4-tools/select.js'
import { createPenTool } from './l4-tools/pen.js'
import { createRegionTool } from './l4-tools/region.js'
import { createRailTool } from './l4-tools/rail.js'
import { createPoiTool } from './l4-tools/poi.js'
import { createTextTool } from './l4-tools/text.js'
import { createMeasureTool } from './l4-tools/measure.js'
import { createBasemapTool } from './l4-tools/basemap.js'
import { RAIL_COMMANDS } from './l5-commands/rail.js'
import { RAIL_NODE_COMMANDS } from './l5-commands/rail-nodes.js'
import { createPastePreviewController } from './l4-tools/paste-preview.js'
import { copySelection, cutSelectionCommand } from './l5-commands/clipboard.js'
import { createTaskRunner } from './l6-ui/task-runner.js'
import { createFileController } from './l6-ui/file-actions.js'
import { POI_AREA_COMMANDS } from './l5-commands/poi-area-nodes.js'
import { withPoiBlockSettle } from './l5-commands/poi-block-settle.js'
import { ANNOT_COMMANDS } from './l5-commands/poi.js'
import { BASEMAP_COMMANDS } from './l5-commands/basemap.js'
import { createInlineEditor } from './l6-ui/inline-edit.js'
import { createRailModePicker } from './l1-derive/rail.js'
import { selectionDecorations } from './l2-scene/decorate.js'
import { deleteFeaturesCommand, moveFeaturesCommand, moveNodesCommand, moveSegmentsCommand } from './l5-commands/common.js'
import { commitDraftCommand } from './l5-commands/road-draft.js'
import { mergeRoadsCommand, reverseRoadCommand, simplifyBlockedReason, simplifyRoadCommand, splitAtSegmentsCommand } from './l5-commands/road.js'
import { deleteNodeCommand, insertPointCommand, setNodeHandlesCommand, setNodeTypeCommand } from './l5-commands/road-nodes.js'
import {
  booleanRegionCommand,
  createRegionCommand,
  deleteRegionRingCommand,
  insertRegionPointCommand,
  removeRegionPointsCommand,
  setRegionNodeHandlesCommand,
  setRegionNodeTypeCommand,
} from './l5-commands/region.js'
import { splitRegionBySegmentsCommand, splitRegionRingCommand } from './l5-commands/region-split.js'
import { deleteEntriesCommand } from './l5-commands/road-delete.js'
import { dropJunctionMemberCommand } from './l5-commands/junction.js'
import {
  dematerializeAllCommand,
  dematerializeCommand,
  materializeAllCommand,
  materializeCommand,
} from './l5-commands/virtual.js'
import { createBus } from './l6-ui/bus.js'
import { createShell } from './l6-ui/shell.js'
import { createWorkspace } from './l6-ui/workspace.js'
import { createMenu } from './l6-ui/menu.js'
import { attachInputs } from './l6-ui/input.js'
import { createEmptyProject, migrate, projectStats, validate } from './l0-model/schema.js'
import { buildScene, buildSceneWithStats } from './l2-scene/build.js'
import { createOverlapCache } from './l2-scene/overlap-cache.js'
import { createSpatialCache, projectBounds } from './l2-scene/cull.js'
import { createLodPicker } from './l1-lod/pick.js'
import { BASE_SCALE, MAX_SCALE, MIN_SCALE, createView, focusBounds, resize as resizeView, screenToWorld, zoomBy } from './l0-geom/view.js'
import { clamp } from './l0-geom/vector.js'
import { isDebug, log, setDebug, warn } from './debug.js'
import { logSnapshot } from './debug-log.js'
import { createDebugPanel } from './l6-ui/debug-panel.js'
import { buildDebugPanelData } from './debug-panel-data.js'
import { debugDecorations, regionDebugSnapshot, segmentLevels } from './l4-tools/debug-decorate.js'

const DEFAULT_FIXTURE = '004-roundabout'
/** 手写样本目录，其次生成样本目录（road-lab / 006–008） */
const FIXTURE_DIRS = ['../tests/fixtures/', '../tests/fixtures/generated/']
/** 合法化提示的存活时间（ms）：一句话，过一会儿自己消失（不弹模态） */
const FLASH_MS = 6000

const app = document.getElementById('app')
if (!app) throw new Error('[neo] #app 不存在，index.html 结构被改坏了')
app.dataset.ready = '1'

/* ── ① 载入存档 ─────────────────────────────────────────── */

/**
 * 先找手写样本，再找生成样本（006–008 / road-lab 都在 generated/ 下）。
 * 注意：dev server 的 SPA 回退会把不存在的 `.json` 也返回成 index.html（200），
 * 所以**每次都要真的解析 + validate**，不能只看 res.ok（否则第一个 404 会把整个搜索打断）。
 */
async function loadFixture(id) {
  const tried = []
  for (const dir of FIXTURE_DIRS) {
    const url = new URL(`${dir}${id}.json`, import.meta.url)
    try {
      const res = await fetch(url)
      if (!res.ok) {
        tried.push(`${url.pathname} → ${res.status}`)
        continue
      }
      const raw = await res.json()
      if (!validate(raw)) {
        tried.push(`${url.pathname} → 不是存档结构`)
        continue
      }
      return { project: migrate(raw), url }
    } catch (err) {
      tried.push(`${url.pathname} → ${err.message}`)
    }
  }
  throw new Error(`找不到样本 ${id}（试过：${tried.join(' / ')}）`)
}

/* ── ③ 视图（走 `l0-geom/view.js` 正式实现）──────────────── */

function fitView(project, width, height, dpr) {
  const base = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: width / 2, offsetY: height / 2, width, height, dpr })
  const b = projectBounds(project)
  return b ? focusBounds(base, b, { paddingPx: 48 }) : base
}

function makeHud(mount) {
  if (!isDebug()) return null
  const el = document.createElement('div')
  el.id = 'neo-hud'
  el.className = 'neo-hud'
  ;(mount ?? document.body).appendChild(el)
  return el
}

function safeStorage() {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/* ── 装配 ───────────────────────────────────────────────── */

async function main() {
  const params = new URLSearchParams(location.search)
  const explicitFixture = params.get('fixture')
  const fixtureId = explicitFixture || (import.meta.env?.PROD ? null : DEFAULT_FIXTURE)

  let project
  let loadNote = null
  if (!fixtureId) {
    loadNote = 'blank'
    project = migrate(createEmptyProject({ name: '未命名地图' }))
  } else {
    try {
      const loaded = await loadFixture(fixtureId)
      project = loaded.project
      loadNote = loaded.url.pathname
      log('main', `样本来自 ${loadNote}`)
    } catch (err) {
      // 失败不藏在控制台里（规则 4）：HUD 上也要看得见
      loadNote = `! ${fixtureId} 载入失败：${err.message}`
      warn('main', `样本 ${fixtureId} 载入失败，改用空地图：`, err.message)
      project = migrate(createEmptyProject({ name: '未命名地图' }))
    }
  }
  log('main', 'loaded', projectStats(project))

  const shell = createShell({ mount: app })

  const canvas = document.createElement('canvas')
  canvas.id = 'map'
  shell.regions.canvas.appendChild(canvas)

  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1))

  // 调试用视图覆盖（规则 4：要能按缩放级别看；第 8 章 I 区要求 4 个缩放级别都正确）
  //   ?scale=400      固定 px/km
  //   ?at=8.7,8.5     把这个世界点放到屏幕中央
  const scaleParam = Number(params.get('scale'))
  const overrideScale = scaleParam > 0 ? clamp(scaleParam, MIN_SCALE, MAX_SCALE) : null
  const atParam = (params.get('at') || '').split(',').map(Number)
  const overrideAt = atParam.length === 2 && atParam.every(Number.isFinite) ? atParam : null

  function buildView() {
    const v = fitView(project, shell.regions.canvas.clientWidth || innerWidth, shell.regions.canvas.clientHeight || innerHeight, dpr)
    if (overrideScale) v.scale = overrideScale
    if (overrideAt) {
      v.baseX = overrideAt[0]
      v.baseY = overrideAt[1]
    }
    return v
  }

  let view = buildView()
  const paper = getComputedStyle(document.documentElement).getPropertyValue('--c-paper').trim() || null
  let baseFrame = null
  const navigation = createNavigationRenderer(requestRedraw)
  let navigationPending = false
  let navigationTimer = null
  function previewNavigation() {
    if (!baseFrame) return
    navigationPending = true
    clearTimeout(navigationTimer)
    navigationTimer = setTimeout(() => {
      navigationTimer = null
      requestRedraw()
    }, 140)
  }
  const invalidateFrame = () => { baseFrame = null; requestRedraw() }
  const backend = createCanvasBackend({ canvas, dpr, background: paper, onImageLoad: invalidateFrame })
  let hud = makeHud(shell.regions.canvas)
  let panel = createDebugPanel({ inline: true })

  /* ── E-3：状态中心 + 工具 + UI ───────────────────────── */

  /**
   * E-5 组 2：合法化挂在**装配层**（D48 拍板 1 / D49）。
   * 会改环几何的提交（草稿收尾 / 拖角 / 拖边 / 拖手柄 / 删点 / 插点 / 点型 / 布尔）
   * 全都要经过 store 的 `dispatch` / `commitTransaction`，在这里拦一次就覆盖全部；
   * 逐个工具挂必然漏。非法形状被拆成合法块，状态栏说一句（`Ctrl+Z` 先回麻花）。
   */
  let flash = null
  const showNotice = (text) => {
    flash = { text, until: Date.now() + FLASH_MS }
    requestRedraw()
  }
  const store = withPoiBlockSettle(
    withRoadSettle(
      withRegionSettle(createStore({ project, storage: safeStorage() }), { onNotice: showNotice }),
      { onNotice: showNotice },
    ),
    { onNotice: showNotice },
  )
  project = store.getState().project

  const bus = createBus()
  const tools = createToolManager()
  const menu = createMenu({ mount: app })
  const spatialCache = createSpatialCache()
  const lodPicker = createLodPicker()
  const railModePicker = createRailModePicker()
  let railScaleMode = 'auto'
  const overlapCache = createOverlapCache({ onReady: invalidateFrame })
  const overview = createOverviewManager({
    buildScene: (p, v) => buildScene(p, v, { spatialCache, labels: false }),
    projectBounds,
    background: null,
    onReady: invalidateFrame,
  })
  overview.schedule(project)
  let lastRoadRefs = new Map((project.roads ?? []).map((r) => [r.id, r]))
  let lastBuildStats = null
  let lastScene = null
  /** rAF 合并：一次事件循环里多次 requestRedraw 只画一帧 */
  let raf = 0

  /** 右键菜单：工具给屏幕坐标（画布内），这里换成 client 坐标 */
  function requestMenu({ screen, items }) {
    const rect = canvas.getBoundingClientRect()
    menu.open({ clientX: rect.left + screen.x, clientY: rect.top + screen.y, items })
  }

  const selectTool = createSelectTool({
    ctx: store,
    commands: {
      moveFeatures: moveFeaturesCommand,
      moveNodes: moveNodesCommand,
      moveSegments: moveSegmentsCommand,
      deleteFeatures: deleteFeaturesCommand,
      deleteEntries: deleteEntriesCommand,
      mergeRoads: mergeRoadsCommand,
      reverseRoad: reverseRoadCommand,
      simplifyRoad: simplifyRoadCommand,
      simplifyBlockedReason,
      splitSegments: splitAtSegmentsCommand,
      insertPoint: insertPointCommand,
      deleteNode: deleteNodeCommand,
      setHandles: setNodeHandlesCommand,
      setNodeType: setNodeTypeCommand,
      setRoadAttach: setRoadAttachCommand,
      detachJunction: dropJunctionMemberCommand,
      materialize: materializeCommand,
      materializeAll: materializeAllCommand,
      dematerialize: dematerializeCommand,
      dematerializeAll: dematerializeAllCommand,
      // E-5：地块子级的删点 / 删边 / 独立块删除 / 切边与环形拆分（组 3）
      removeRegionPoints: removeRegionPointsCommand,
      deleteRegionRing: deleteRegionRingCommand,
      splitRegionSegments: splitRegionBySegmentsCommand,
      splitRegionRing: splitRegionRingCommand,
      // E-5 收尾：node-edit 的地块分支（插点 / 拖手柄 / 切点型）
      insertRegionPoint: insertRegionPointCommand,
      setRegionHandles: setRegionNodeHandlesCommand,
      setRegionNodeType: setRegionNodeTypeCommand,
      // 轨交站体与通道原生编辑（统一收归唯一选择工具）
      ...RAIL_COMMANDS,
      ...RAIL_NODE_COMMANDS,
      ...POI_AREA_COMMANDS,
    },
    getView: () => view,
    getScene: () => lastScene,
    getSpatial: () => spatialCache.get(store.getState().project).index,
    onOverlayChange: () => requestRedraw(),
    onRequestMenu: requestMenu,
  })

  const penTool = createPenTool({
    ctx: store,
    commands: { commitDraft: commitDraftCommand },
    getView: () => view,
    getScene: () => lastScene,
    onOverlayChange: () => requestRedraw(),
  })

  const regionTool = createRegionTool({
    ctx: store,
    commands: { createRegion: createRegionCommand, booleanRegion: booleanRegionCommand },
    getView: () => view,
    onOverlayChange: () => requestRedraw(),
  })

  const railTool = createRailTool({
    ctx: store,
    commands: RAIL_COMMANDS,
    getView: () => view,
    getRailMode: () => railScaleMode,
    onOverlayChange: () => requestRedraw(),
    onSelectionChange: () => requestRedraw(),
  })

  const inlineEditor = createInlineEditor({
    mount: shell.regions.canvas,
    getView: () => view,
    onCommit: (res) => {
      if (res.kind === 'poi') store.dispatch(ANNOT_COMMANDS.updatePoi(res.id, { label: res.value }))
      else if (res.kind === 'text-new' && res.value) store.dispatch(ANNOT_COMMANDS.addTextNote({ x: res.x, y: res.y, text: res.value, ...res.style }))
      else if (res.kind === 'text-edit') store.dispatch(ANNOT_COMMANDS.updateTextNote(res.id, { text: res.value }))
      requestRedraw()
    },
  })

  const poiTool = createPoiTool({
    ctx: store,
    commands: ANNOT_COMMANDS,
    getView: () => view,
    onOverlayChange: () => requestRedraw(),
    onRequestInlineEdit: (req) => inlineEditor.open(req),
  })

  const textTool = createTextTool({
    ctx: store,
    commands: ANNOT_COMMANDS,
    getView: () => view,
    onOverlayChange: () => requestRedraw(),
    onRequestInlineEdit: (req) => inlineEditor.open(req),
  })

  const measureTool = createMeasureTool({
    ctx: store,
    getView: () => view,
    onOverlayChange: () => requestRedraw(),
  })

  const basemapTool = createBasemapTool({
    ctx: store,
    commands: BASEMAP_COMMANDS,
    getView: () => view,
    onOverlayChange: () => requestRedraw(),
    onNotice: showNotice,
  })

  tools.register(selectTool)
  tools.register(penTool)
  tools.register(regionTool)
  tools.register(railTool.createModeTool('station', 'station'))
  tools.register(railTool.createModeTool('rail', 'rail'))
  tools.register(railTool.createModeTool('passage', 'passage'))
  tools.register(poiTool)
  tools.register(textTool)
  tools.register(measureTool)
  tools.register(basemapTool)
  tools.activate('select')

  let arrowsEnabled = true
  let eyedropperOn = false
  let inputs = null
  let suppressDblClickUntil = 0
  let clipboardBundle = null
  let lastCursorWorld = null

  const taskRunner = createTaskRunner({
    onChange: (snap) => {
      workspace?.setTask?.(snap)
      if (!snap) requestRedraw()
    },
  })

  const fileCtrl = createFileController({
    store,
    taskRunner,
    onProjectLoaded: (nextProj) => {
      project = nextProj
      pastePreview.cancel()
      lodPicker.reset?.()
      lastRoadRefs = new Map((nextProj.roads ?? []).map((r) => [r.id, r]))
      view = fitView(nextProj, shell.regions.canvas.clientWidth || innerWidth, shell.regions.canvas.clientHeight || innerHeight, dpr)
      overview.schedule(nextProj)
      requestRedraw()
    },
    showNotice,
    requestRedraw,
  })

  const pastePreview = createPastePreviewController({
    ctx: store,
    getView: () => view,
    onCommit: (res) => {
      if (!res.keepPreview) {
        tools.activate('select')
        selectTool.setRailSub?.(null)
        if (res.pastedEntries?.length) {
          store.setSelection({ level: 'feature', entries: res.pastedEntries, active: res.pastedEntries[0] })
        }
      }
      const mergeNote = res.mergedRoads ? '（已与目标道路端点合并）' : ''
      showNotice(`已粘贴 ${res.count} 个要素${mergeNote}`)
    },
    onCancel: () => {
      showNotice('已取消粘贴预览')
    },
    onOverlayChange: () => {
      inputs?.syncCursor?.()
      requestRedraw()
    },
  })

  async function doCopy() {
    const s = store.getState()
    const railSub = selectTool.getRailSub?.() ?? null
    const heavy = (s.selection?.entries?.length ?? 0) >= 200
    let res
    if (heavy && !taskRunner.isRunning()) {
      const outcome = await taskRunner.run({ label: '复制选区', cancellable: true }, async ({ report, yieldFrame }) => {
        report(0.2, `打包 ${s.selection.entries.length} 项`)
        await yieldFrame()
        const out = copySelection(s.project, s.selection, { railSub })
        report(1, '完成')
        return out
      })
      if (outcome.cancelled) {
        showNotice('已取消复制')
        return
      }
      res = outcome.value
    } else {
      res = copySelection(s.project, s.selection, { railSub })
    }
    if (!res?.bundle) {
      showNotice(res?.reason || '当前选区无可复制要素')
      return
    }
    clipboardBundle = res.bundle
    showNotice(`已复制 ${res.count} 个要素，按 Ctrl+V 进入粘贴预览`)
  }

  async function doCut() {
    const s = store.getState()
    const railSub = selectTool.getRailSub?.() ?? null
    const heavy = (s.selection?.entries?.length ?? 0) >= 200
    let next = null
    let res = null
    if (heavy && !taskRunner.isRunning()) {
      const outcome = await taskRunner.run({ label: '剪切选区', cancellable: true }, async ({ report, yieldFrame }) => {
        report(0.2, `裁切 ${s.selection.entries.length} 项`)
        await yieldFrame()
        const cmd = cutSelectionCommand(s.selection, { railSub })
        const applied = store.dispatch(cmd)
        report(1, '完成')
        return { applied, res: cmd.result?.() }
      })
      if (outcome.cancelled) {
        showNotice('已取消剪切')
        return
      }
      next = outcome.value?.applied
      res = outcome.value?.res
    } else {
      const cmd = cutSelectionCommand(s.selection, { railSub })
      next = store.dispatch(cmd)
      res = cmd.result?.()
    }
    if (!next || !res?.bundle) {
      showNotice(res?.reason || '当前选区无可剪切要素')
      return
    }
    clipboardBundle = res.bundle
    selectTool.setRailSub?.(null)
    store.setSelection({ level: 'feature', entries: [], active: null })
    showNotice(`已剪切 ${res.count} 个要素，按 Ctrl+V 进入粘贴预览`)
  }

  function doPaste() {
    if (!clipboardBundle) {
      showNotice('剪贴板为空，请先 Ctrl+C 复制')
      return
    }
    if (eyedropperOn) bus.emit('action', { action: 'cancel-eyedropper' })
    pastePreview.start(clipboardBundle, lastCursorWorld)
    inputs?.syncCursor?.()
    requestRedraw()
  }

  const workspace = createWorkspace({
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
    showNotice,
    setEyedropper: (on) => {
      eyedropperOn = Boolean(on)
      if (eyedropperOn) pastePreview.cancel()
      inputs?.syncCursor?.()
      if (!inputs) canvas.style.cursor = eyedropperOn ? 'crosshair' : ''
    },
    onCopy: doCopy,
    onCut: doCut,
    onPaste: doPaste,
    canPaste: () => Boolean(clipboardBundle),
    getPasteStatus: () => pastePreview.status(),
    getTask: () => taskRunner.getState(),
    onCancelTask: () => {
      if (taskRunner.cancel()) showNotice('正在取消任务...')
    },
    onFileNew: () => fileCtrl.newProject(),
    onFileOpen: () => fileCtrl.openJsonPicker(),
    onFileSave: (opts) => fileCtrl.saveJson(opts),
    getDocName: () => fileCtrl.getDocName(),
    isDirty: () => fileCtrl.isDirty(),
    getRailScaleMode: () => railScaleMode,
    setRailScaleMode: (next) => {
      if (next === 'auto' || next === 'macro' || next === 'micro') {
        railScaleMode = next
        railModePicker.reset()
      }
    },
    backend,
    overview,
    projectBounds,
    getArrows: () => arrowsEnabled,
    setArrows: (next) => {
      arrowsEnabled = Boolean(next)
      showNotice(arrowsEnabled ? '方向箭头 开' : '方向箭头 关')
    },
    getView: () => view,
    setView: (next) => {
      view = next
    },
    fitView: () => {
      view = fitView(project, shell.regions.canvas.clientWidth || innerWidth, shell.regions.canvas.clientHeight || innerHeight, dpr)
      requestRedraw()
    },
    zoomBy: (factor) => {
      const anchor = { x: view.width / 2, y: view.height / 2 }
      view = zoomBy(view, factor, anchor)
      requestRedraw()
    },
    zoomToPercent: (pct) => {
      if (!(pct > 0)) return
      const targetScale = clamp((pct / 100) * BASE_SCALE, MIN_SCALE, MAX_SCALE)
      const anchor = { x: view.width / 2, y: view.height / 2 }
      view = zoomBy(view, targetScale / view.scale, anchor)
      requestRedraw()
    },
    toggleDebug,
    isDebug,
    requestRedraw,
    getFlash: () => {
      if (flash && Date.now() > flash.until) flash = null
      return flash?.text ?? ''
    },
  })
  workspace.setDebugPanel(panel ? panel.element : null)

  function draw() {
    const state = store.getState()
    const status = tools.status()
    project = state.project
    const decorations = eyedropperOn
      ? []
      : [
          ...selectionDecorations(project, state.selection, view),
          ...tools.overlay(),
          ...pastePreview.overlay(),
          ...debugDecorations(project, view, { selection: state.selection, status }),
        ]
    let scene
    let stats
    let usedPyramid = false
    if (overview.canUse(project, view)) {
      const targetDpr = view.dpr > 0 ? view.dpr : dpr
      backend.resize(view.width, view.height, targetDpr)
      const ctx2d = canvas.getContext('2d')
      if (ctx2d) {
        // 先由主后端画纸底与 4 级参考网格，再叠透明总览位图金字塔，保证任何缩放档位背景网格都不消失
        const bgScene = { view, zoom: view.scale / BASE_SCALE, lodLevel: 4, key: `pyramid-bg:${view.scale}`, items: [], decorations: [], images: [] }
        backend.render(bgScene, { clear: true, items: false })
        if (overview.draw(ctx2d, project, view, { width: canvas.width, height: canvas.height, clear: false })) {
          usedPyramid = true
          scene = { view, zoom: view.scale / BASE_SCALE, lodLevel: 4, key: `pyramid:${view.scale}`, items: [], decorations, images: [] }
          stats = backend.render(scene, { clear: false, items: false })
        }
      }
    }
    if (!usedPyramid) {
      const large = (project.roads?.length ?? 0) >= 1000
      const ui = workspace.state()
      const key = [view.width, view.height, view.scale, view.dpr, view.baseX, view.baseY,
        view.offsetX, view.offsetY, ui.grid, ui.paper, railScaleMode, arrowsEnabled].join('|')
      // 导航期间按新视图投影上一帧。吸管始终使用精确重绘。
      const canPreview = navigationPending && !eyedropperOn && baseFrame?.project === project &&
        baseFrame.key !== key && baseFrame.canvas.width === canvas.width && baseFrame.canvas.height === canvas.height
      const result = canPreview && !navigationTimer ? navigation.get(project, key, view, arrowsEnabled) : null
      if (!navigationTimer && !result?.pending) navigationPending = false
      if (result?.bitmap) {
        const ctx = canvas.getContext('2d')
        scene = { view, items: [], images: [], decorations: [], lodLevel: result.stats.lodLevel, order: result.order }
        backend.render(scene)
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.drawImage(result.bitmap, 0, 0)
        ctx.restore()
        result.bitmap.close()
        lastBuildStats = result.stats
        const buffer = baseFrame.canvas
        buffer.width = canvas.width
        buffer.height = canvas.height
        buffer.getContext('2d').drawImage(canvas, 0, 0)
        baseFrame = { project, key, canvas: buffer, scene, view: { ...view } }
        scene = { ...scene, decorations }
        stats = backend.render(scene, { clear: false, items: false })
      } else if (canPreview && (navigationTimer || result?.pending)) {
        const prev = baseFrame.view
        const ratio = view.scale / prev.scale
        const dx = view.offsetX - prev.offsetX * ratio + (prev.baseX - view.baseX) * view.scale
        const dy = view.offsetY - prev.offsetY * ratio + (prev.baseY - view.baseY) * view.scale
        const ctx = canvas.getContext('2d')
        scene = { view, items: [], images: [], decorations: [], lodLevel: baseFrame.scene.lodLevel }
        backend.render(scene)
        ctx.save()
        ctx.setTransform(ratio, 0, 0, ratio, dx * view.dpr, dy * view.dpr)
        ctx.drawImage(baseFrame.canvas, 0, 0)
        ctx.restore()
        scene.decorations = decorations
        stats = backend.render(scene, { clear: false, items: false })
      } else if (large && baseFrame?.project === project && baseFrame.key === key &&
          (!baseFrame.labels || baseFrame.selection === state.selection)) {
        const ctx = canvas.getContext('2d')
        ctx.save()
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.globalCompositeOperation = 'copy'
        ctx.drawImage(baseFrame.canvas, 0, 0)
        ctx.restore()
        scene = { ...baseFrame.scene, decorations }
        stats = backend.render(scene, { clear: false, items: false })
      } else {
        const selectedIds = (state.selection.paths?.groups ?? state.selection.entries).map((e) => e.id)
        const ov = overlapCache.get(project, view)
        const built = buildSceneWithStats(project, view, {
          spatialCache,
          lodPicker,
          railMode: railScaleMode,
          railModePicker,
          selectedIds,
          overlaps: ov.regions,
          arrows: arrowsEnabled,
        })
        scene = built.scene
        lastBuildStats = built.stats
        if (large) {
          backend.render(scene)
          const buffer = baseFrame?.canvas ?? document.createElement('canvas')
          buffer.width = canvas.width
          buffer.height = canvas.height
          buffer.getContext('2d').drawImage(canvas, 0, 0)
          baseFrame = { project, key, canvas: buffer, scene, view: { ...view }, selection: state.selection,
            labels: project.roads.some(road => road.nameCustom && road.name) }
          scene = { ...scene, decorations }
          stats = backend.render(scene, { clear: false, items: false })
        } else {
          baseFrame = null
          scene.decorations = decorations
          stats = backend.render(scene)
        }
      }
    }
    if (hud) {
      const bMs = lastBuildStats ? lastBuildStats.totalMs.toFixed(1) : '0.0'
      const cullTxt = lastBuildStats ? `${lastBuildStats.cull.visible}/${lastBuildStats.cull.total}` : '-'
      hud.textContent =
        `fixture ${fixtureId}\n` +
        `${loadNote}\n` +
        `items ${stats.items}  draw ${stats.drawCalls}  ${usedPyramid ? 'PYR' : `L${scene.lodLevel}`}\n` +
        `build ${bMs} ms  render ${stats.ms} ms  fps ${stats.fps}\n` +
        `cull ${cullTxt}  scale ${Math.round(view.scale)} px/km (${Math.round((view.scale / BASE_SCALE) * 100)}%)\n` +
        `snap ${state.snap === false ? 'OFF' : 'ON'}  ${tools.activeId}`
    }
    if (panel) panel.update(buildDebugPanelData({ state, status, stats, view, activeToolId: tools.activeId }))
    workspace.renderRulers(view)
    log('main', 'frame', stats)
    return scene
  }

  /** 调试开关（工具列「调试」/ F2 / ?debug=1 三条路都走这里）：开关后立刻生效，不用刷新 */
  function toggleDebug() {
    const next = !isDebug()
    setDebug(next)
    if (hud) {
      hud.remove()
      hud = null
    }
    if (panel) {
      panel.element.remove()
      panel = null
    }
    if (next) {
      hud = makeHud(shell.regions.canvas)
      panel = createDebugPanel({ inline: true })
    }
    workspace.setDebugPanel(panel ? panel.element : null)
    requestRedraw()
    workspace.refresh()
    return next
  }

  function requestRedraw() {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      lastScene = draw()
      if (!navigationTimer) workspace.refresh()
    })
  }

  lastScene = draw()
  workspace.refresh()

  store.subscribe(() => {
    const nextProject = store.getState().project
    if (nextProject !== project) {
      navigation.reset()
      navigationPending = false
      baseFrame = null
      // 仅对几何发生变化的道路清 LOD 路长缓存，保留其余道路的滞回状态
      const nextRefs = new Map()
      for (const road of nextProject.roads ?? []) {
        nextRefs.set(road.id, road)
        if (lastRoadRefs.get(road.id) !== road) lodPicker.forget(road.id)
      }
      for (const oldId of lastRoadRefs.keys()) {
        if (!nextRefs.has(oldId)) lodPicker.forget(oldId)
      }
      lastRoadRefs = nextRefs
      overview.schedule(nextProject)
      fileCtrl.markProjectMutated()
    }
    project = nextProject
    requestRedraw()
  })

  /* ── 输入接线（指针 / 键盘 / 空格平移）────────────────── */

  canvas.addEventListener('pointermove', (e) => {
    lastCursorWorld = screenToWorld(view, e.offsetX, e.offsetY)
    workspace.updateCursor({ x: e.offsetX, y: e.offsetY })
  })
  canvas.addEventListener('pointerleave', () => {
    workspace.updateCursor(null)
  })

  function sampleCanvasHex(screenX, screenY) {
    // 若开启吸管后的纯画面重绘仍在队列中，先同步刷一帧，确保不采到任何吸附/高亮装饰像素
    if (raf) {
      cancelAnimationFrame(raf)
      raf = 0
      lastScene = draw()
    }
    const ctx2d = canvas.getContext('2d')
    if (!ctx2d || !(canvas.width > 0) || !(canvas.height > 0)) return null
    const rect = canvas.getBoundingClientRect()
    const scaleX = rect.width > 0 ? canvas.width / rect.width : dpr
    const scaleY = rect.height > 0 ? canvas.height / rect.height : dpr
    const px = Math.max(0, Math.min(canvas.width - 1, Math.round(screenX * scaleX)))
    const py = Math.max(0, Math.min(canvas.height - 1, Math.round(screenY * scaleY)))
    const [r, g, b] = ctx2d.getImageData(px, py, 1, 1).data
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
  }

  inputs = attachInputs({
    canvas,
    getView: () => view,
    setView: (next) => {
      view = next
      previewNavigation()
    },
    tools,
    requestRedraw,
    onUndo: () => store.undo(),
    onRedo: () => store.redo(),
    onCopy: doCopy,
    onCut: doCut,
    onPaste: doPaste,
    onSave: () => fileCtrl.saveJson({ includeBasemaps: true }),
    onOpen: () => fileCtrl.openJsonPicker(),
    onEscapeTask: () => {
      if (taskRunner.isRunning()) {
        taskRunner.cancel()
        showNotice('正在取消任务...')
        return true
      }
      return false
    },
    override: {
      isActive: () => eyedropperOn || pastePreview.isActive(),
      cursor: () => (eyedropperOn ? 'crosshair' : pastePreview.status()?.cursor || 'crosshair'),
      pointerDown: (ev) => {
        if (eyedropperOn) {
          suppressDblClickUntil = Date.now() + 400
          if (ev.button === 2) {
            bus.emit('action', { action: 'cancel-eyedropper' })
            showNotice('已退出吸管')
            return
          }
          if (ev.button !== 0) return
          const hex = sampleCanvasHex(ev.x, ev.y)
          if (hex) {
            bus.emit('action', { action: 'eyedropper-pick', value: hex })
            showNotice(`吸管取色 ${hex}`)
          }
          return
        }
        if (pastePreview.isActive()) {
          suppressDblClickUntil = Date.now() + 300
          pastePreview.pointerDown(ev)
        }
      },
      pointerMove: (ev) => {
        if (!eyedropperOn && pastePreview.isActive()) return pastePreview.pointerMove(ev)
        return false
      },
      pointerUp: (ev) => {
        if (!eyedropperOn && pastePreview.isActive()) return pastePreview.pointerUp(ev)
        return false
      },
      keyDown: (ev) => {
        if (!eyedropperOn && pastePreview.isActive()) return pastePreview.keyDown(ev)
        return false
      },
      keyUp: (ev) => {
        if (!eyedropperOn && pastePreview.isActive()) return pastePreview.keyUp(ev)
        return false
      },
      cancel: () => {
        if (eyedropperOn) {
          bus.emit('action', { action: 'cancel-eyedropper' })
          showNotice('已退出吸管')
          return
        }
        if (pastePreview.isActive()) pastePreview.cancel()
      },
    },
  })

  canvas.addEventListener('dblclick', () => {
    if (eyedropperOn || Date.now() < suppressDblClickUntil) return
    if (tools.activeId !== 'select') return
    const sel = store.getState().selection
    if (sel?.paths || sel?.entries?.length !== 1) return
    const e = sel.entries[0]
    if (e.kind === 'poi') {
      const p = (store.getState().project?.pois ?? []).find((x) => x?.id === e.id)
      if (p) inlineEditor.open({ kind: 'poi', id: p.id, x: p.x, y: p.y, initialText: p.label ?? '' })
    } else if (e.kind === 'text') {
      const t = (store.getState().project?.texts ?? []).find((x) => x?.id === e.id)
      if (t) inlineEditor.open({ kind: 'text-edit', id: t.id, x: t.x, y: t.y, initialText: t.text ?? '' })
    }
  })

  // 拖拽图片到画布直接导入底图（按 100% 视图 1:1 像素平铺，默认置顶半透明）
  shell.regions.canvas.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault()
  })
  shell.regions.canvas.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0]
    if (!file) return
    e.preventDefault()
    if (/\.json$/i.test(file.name) || file.type === 'application/json') {
      fileCtrl.loadJsonFile(file)
      return
    }
    if (!file.type || file.type.startsWith('image/')) {
      workspace.importBasemapFile(file)
    }
  })

  // 全局快捷键：F2 调试、A 方向箭头、I 吸管、单键工具 V/P/G/M/L/E/N/T/D/B（输入框内不触发）
  const TOOL_KEYS = {
    v: 'select',
    p: 'pen',
    g: 'region',
    m: 'station',
    l: 'rail',
    e: 'passage',
    n: 'poi',
    t: 'text',
    d: 'measure',
    b: 'basemap',
  }
  window.addEventListener('keydown', (event) => {
    if (event.key === 'F2') {
      event.preventDefault()
      toggleDebug()
      return
    }
    if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.repeat) {
      if (pastePreview.isActive()) return
      const tag = document.activeElement?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return
      const low = event.key.toLowerCase()
      if (low === 'a') {
        event.preventDefault()
        bus.emit('action', { action: 'toggle-arrows' })
      } else if (low === 'i') {
        event.preventDefault()
        bus.emit('action', { action: 'toggle-eyedropper' })
      } else if (TOOL_KEYS[low]) {
        event.preventDefault()
        bus.emit('action', { action: TOOL_KEYS[low] })
      }
    }
  })

  // 滚轮缩放：以光标为锚点（第 6.1 节）
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const anchor = { x: e.offsetX, y: e.offsetY }
      const next = clamp(view.scale * Math.exp(-e.deltaY * 0.0015), MIN_SCALE, MAX_SCALE)
      if (next === view.scale) return
      const wx = (anchor.x - view.offsetX) / view.scale + view.baseX
      const wy = (anchor.y - view.offsetY) / view.scale + view.baseY
      view.offsetX = anchor.x - (wx - view.baseX) * next
      view.offsetY = anchor.y - (wy - view.baseY) * next
      view.scale = next
      previewNavigation()
      requestRedraw()
    },
    { passive: false },
  )

  // 画布槽位尺寸变化（窗口缩放、右栏收放、面板折叠）：走 `l0-geom/view.resize` 保持缩放与中心
  function syncCanvasSize() {
    const w = shell.regions.canvas.clientWidth || innerWidth
    const h = shell.regions.canvas.clientHeight || innerHeight
    if (w === view.width && h === view.height) return
    view = resizeView(view, w, h)
    requestRedraw()
  }

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(syncCanvasSize).observe(shell.regions.canvas)
  } else {
    addEventListener('resize', syncCanvasSize)
  }

  // 启动自动草稿恢复（显式通过 ?fixture= 指定调试样本时不覆盖）
  if (!params.has('fixture')) {
    fileCtrl.tryRestoreDraft()
  }

  // 调试入口：控制台能拿到全部中间产物（规则 4：Scene 可导出检查）
  window.__neo = {
    get project() {
      return store.getState().project
    },
    store,
    tools,
    inputs,
    menu,
    backend,
    commands: {
      setSegmentStyle: setSegmentStyleCommand,
      clearSegmentStyle: clearSegmentStyleCommand,
      setSegmentSpan: setSegmentSpanCommand,
      updateRoadStyle: updateRoadStyleCommand,
      setRoadAttach: setRoadAttachCommand,
      updateRegionStyle: updateRegionStyleCommand,
      splitSelfIntersectingRoad: splitSelfIntersectingRoadCommand,
    },
    getView: () => view,
    getScene: () => lastScene,
    stats: () => backend.stats(),
    projectStats: () => projectStats(store.getState().project),
    /** 一键导出当前调试快照（复制粘贴给 issue / 报告） */
    debug: () => ({
      view: { ...view },
      snap: store.getState().snap,
      tool: tools.activeId,
      status: tools.status(),
      selection: store.getState().selection,
      roads: (store.getState().project.roads ?? []).map((road) => ({
        id: road.id,
        level: road.level,
        closed: !!road.closed,
        nodes: Math.round((road.points?.length ?? 0) / 7),
        segmentLevels: segmentLevels(road),
        spans: road.spans ?? [],
      })),
      regions: regionDebugSnapshot(store.getState().project.regions),
      /** E-5 组 2：最近几次合法化的可观测数据（拆了几块 / 面积 / 手柄） */
      legalize: store.settle.stats(),
      /** 波次 2：最近一帧正式建场景 / 跨层重叠缓存 / 总览位图金字塔的可观测快照 */
      build: lastBuildStats,
      overlaps: overlapCache.stats(),
      pyramid: overview.stats(),
      ui: workspace.state(),
      junctions: store.getState().project.junctions ?? [],
      pins: store.getState().project.pins ?? [],
      events: logSnapshot(),
    }),
  }
}

main().catch((err) => {
  console.error('[neo] 装配失败', err)
  const box = document.createElement('pre')
  box.style.cssText = 'padding:16px;color:#b00020;white-space:pre-wrap'
  box.textContent = `neo 启动失败：\n${err?.stack || err}`
  app.appendChild(box)
})
