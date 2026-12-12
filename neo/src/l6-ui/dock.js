/**
 * l6-ui 右侧 PS 面板停靠区（次级图标条 + 左浮出抽屉 + 右上角调色板 + 属性/图层双区）
 *
 * 布局对标 Photoshop 右侧工作区：
 * - 左侧细图标条（32 px）：样式预设 / 历史记录 / 调试（开启调试时出现），点击向左弹出抽屉（`.neo-flyout`）；
 * - 主停靠区顶部：PS 颜色调色板（前景色=路面/填充、背景色=描边、互换按钮 + 16 制图色卡）；
 * - 主停靠区上组：「属性」（空画布=文档属性；选中道路/路段/地块=可编辑样式参数）；
 * - 主停靠区下组：「图层」（可展开类别树，严格分离眼睛显隐 `visible` 与锁头锁定 `locked`）。
 */

import { PEN_CATEGORIES, REGION_TYPES } from './commands.js'
import { createColorPalette } from './color-picker.js'
import { createLayersPanel } from './dock-layers.js'
import { renderMeasurePane } from './dock-measure.js'
import { renderPropsPane } from './dock-props.js'
import { renderLinesTab, renderStationSlotsTab } from './dock-rail-tabs.js'
import { icon } from './icons.js'

const HELP_SECTIONS = [
  {
    title: '画布与视图',
    rows: [
      ['滚轮', '缩放画布'],
      ['空格 + 拖动 / 中键拖动', '平移画布'],
      ['方向箭头（A）', '显示或隐藏道路方向箭头'],
      ['调试（F2）', '显示或隐藏调试视图'],
      ['撤销 / 重做（Ctrl+Z / Ctrl+Y）', '撤销或重做操作'],
      ['保存 / 打开（Ctrl+S / Ctrl+O）', '导出项目 JSON 或载入存档'],
    ],
  },
  {
    title: '工具切换',
    rows: [
      ['选择（V） / 钢笔（P） / 地块（G）', '选择、绘制道路或地块'],
      ['车站（M） / 轨道（L） / 通道（E）', '放置车站、绘制轨道或通道'],
      ['POI（N） / 文字（T） / 吸管（I）', '标注 POI、文字或取色'],
      ['测量（D） / 底图（B）', '测距测面积或导入校准底图'],
    ],
  },
  {
    title: '选择与删改',
    rows: [
      ['单击', '选中要素；再点已选要素进入子级'],
      ['Shift+单击 / Alt+单击', '加选 / 减选'],
      ['Ctrl+左键拖动框选', '替换框选；+Shift 并，+Alt 减，+Shift+Alt 交'],
      ['Ctrl+A / Esc', '升回要素级 / 取消或清空选区'],
      ['Delete / Shift+Delete', '删除当前选区 / 删除整条要素'],
      ['Alt+Delete', '仅从当前道路移除共享节点'],
      ['Ctrl+Alt', '拆分选中连续路段、轨道段、环边、洞环或自定义 POI 范围'],
      ['Ctrl+C / Ctrl+X / Ctrl+V', '复制 / 剪切 / 进入粘贴预览（所见即所得）'],
      ['粘贴预览（按住 R / Shift+左键）', '原地旋转（Ctrl 15°）、端点吸附合并，Shift+左键连贴'],
    ],
  },
  {
    title: '节点与交点',
    rows: [
      ['角点（C） / 平滑（S）', '批量切换选中道路、轨道或地块节点类型'],
      ['右键按住 + 左键', '在节点上快速切换角点与平滑点'],
      ['右键 / Shift+右键 / Alt+右键', '快捷菜单 / 插点 / 删点（道路、轨道、地块）'],
      ['X / Shift+X', '实体化虚拟交点 / 整条选中道路交点'],
      ['Z / Shift+Z', '解除插入点 / 整条选中道路插入点'],
    ],
  },
  {
    title: '拖动与修饰键',
    rows: [
      ['拖动手柄 / Alt+拖动手柄', '对称联动 / 单独调整单侧'],
      ['Alt+拖动节点 / 线段', '拆解共享路口 / 取消线段手柄对称'],
      ['Ctrl+拖动', '15° 角度射线固定（节点、要素、站体、底图、测量）'],
      ['按住 Tab', '临时关闭吸附，松开恢复'],
    ],
  },
  {
    title: '钢笔与圆弧',
    rows: [
      ['单击 / 拖动', '角点 / 对称切线手柄'],
      ['右键 / Ctrl+Z / Enter', '退一步 / 提交'],
      ['按住 R / R+Shift / R+Alt', '圆弧预览 / 反向弧 / 前后画圆'],
      ['按住 R → 左键锁圆 → 拖动', '自由扫角，Ctrl 按 15° 对齐'],
    ],
  },
  {
    title: '地块与调色板',
    rows: [
      ['闭合 / Enter / Alt', '提交地块，按住 Alt 挖洞或裁切'],
      ['按住 R / R+Shift / R+Alt', '圆弧绘制 / 反向弧 / 前后画圆'],
      ['色板色块 / 预设色卡', '左键填充色，右键描边色'],
    ],
  },
  {
    title: '轨道与车站',
    rows: [
      ['车站（M）', '贴合道路切线，按住 R 旋转（Ctrl 15°），下组车站页签调槽位'],
      ['轨道（L）', '双线吸附站端，按住 Alt 吸附单股含越行线，按住 R 画弧'],
      ['通道（E）', '从站台边框起笔，连至另站形成换乘通道'],
    ],
  },
  {
    title: 'POI 与文字',
    rows: [
      ['POI（N）', '独立点（1）/ 街区填充（2）/ 手绘范围（3）'],
      ['文字（T）', '支持字号、字间距、旋转与描边'],
      ['双击 POI 或文字', '画布原位编辑名称或内容'],
    ],
  },
  {
    title: '测量与底图',
    rows: [
      ['测量（D）', '单击测距，点回起点闭合测面积，Ctrl 15° 射线'],
      ['底图（B）', '主画布两点校准比例，Ctrl 15° 移动，按住 R 旋转（Ctrl 15°）'],
    ],
  },
]

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * @param {{mount: HTMLElement, bus?: {emit:(type:string, payload:object)=>number}}} options
 */
export function createDock({ mount, bus } = {}) {
  if (!mount) throw new Error('[dock] 需要 mount')
  const emit = (payload) => bus?.emit?.('action', payload)

  // ① 次级图标条（紧贴停靠区左侧：顶部折展按钮 + 样式 / 历史 / 调试，点击弹出左向抽屉）
  const sideRail = element('div', 'neo-side-rail')
  sideRail.setAttribute('aria-label', '快捷抽屉')

  const railTop = element('div', 'neo-side-rail__head')
  const collapseBtn = element('button', 'neo-dock__collapse')
  collapseBtn.type = 'button'
  collapseBtn.title = '折叠或展开面板'
  collapseBtn.setAttribute('aria-label', '折叠或展开面板')

  let collapsed = false
  function renderCollapseIcon() {
    collapseBtn.textContent = ''
    const glyph = icon(collapsed ? 'double-left' : 'double-right')
    if (glyph) collapseBtn.appendChild(glyph)
  }
  renderCollapseIcon()
  collapseBtn.addEventListener('click', () => {
    emit({ action: 'toggle-dock' })
    collapseBtn.blur()
  })
  railTop.appendChild(collapseBtn)
  sideRail.appendChild(railTop)

  const flyout = element('div', 'neo-flyout')
  flyout.hidden = true
  const flyoutHead = element('div', 'neo-flyout__head')
  const flyoutTitle = element('span', 'neo-flyout__title', '')
  const flyoutClose = element('button', 'neo-dock__collapse')
  flyoutClose.type = 'button'
  flyoutClose.title = '关闭抽屉'
  const closeG = icon('double-right')
  if (closeG) flyoutClose.appendChild(closeG)
  flyoutHead.append(flyoutTitle, flyoutClose)
  const flyoutBody = element('div', 'neo-flyout__body')
  flyout.append(flyoutHead, flyoutBody)

  /** @type {Map<string, {label:string, btn:HTMLButtonElement, pane:HTMLDivElement}>} */
  const drawers = new Map()
  let activeDrawer = null

  function setDrawer(id) {
    if (id && !drawers.has(id)) return
    activeDrawer = activeDrawer === id ? null : id
    flyout.hidden = !activeDrawer
    for (const [key, entry] of drawers) {
      const on = key === activeDrawer
      entry.btn.classList.toggle('is-active', on)
      entry.btn.setAttribute('aria-pressed', on ? 'true' : 'false')
      entry.pane.hidden = !on
    }
    if (activeDrawer) flyoutTitle.textContent = drawers.get(activeDrawer).label
  }

  function addDrawer(id, label, iconName) {
    if (drawers.has(id)) return drawers.get(id).pane
    const btn = element('button', 'neo-side-rail__btn')
    btn.type = 'button'
    btn.dataset.drawer = id
    btn.title = label
    btn.setAttribute('aria-label', label)
    const g = icon(iconName)
    if (g) btn.appendChild(g)
    btn.addEventListener('click', () => {
      setDrawer(id)
      btn.blur()
    })
    sideRail.appendChild(btn)
    const pane = element('div', 'neo-pane')
    pane.dataset.drawerPane = id
    pane.hidden = true
    flyoutBody.appendChild(pane)
    drawers.set(id, { label, btn, pane })
    return pane
  }

  function removeDrawer(id) {
    const entry = drawers.get(id)
    if (!entry) return
    if (activeDrawer === id) setDrawer(null)
    entry.btn.remove()
    entry.pane.remove()
    drawers.delete(id)
  }

  flyoutClose.addEventListener('click', () => {
    setDrawer(null)
    flyoutClose.blur()
  })

  const stylesPane = addDrawer('styles', '样式预设', 'style')
  const historyPane = addDrawer('history', '历史记录', 'history')
  const helpPane = addDrawer('help', '操作与快捷键', 'help')

  function buildHelpPane() {
    helpPane.textContent = ''
    for (const group of HELP_SECTIONS) {
      const sec = element('div', 'neo-help-sec')
      sec.appendChild(element('div', 'neo-help-title', group.title))
      for (const [kbd, desc] of group.rows) {
        const row = element('div', 'neo-help-row')
        row.append(element('div', 'neo-help-kbd', kbd), element('div', 'neo-help-desc', desc))
        sec.appendChild(row)
      }
      helpPane.appendChild(sec)
    }
  }
  buildHelpPane()

  // 样式预设卡（道路 + 地形 + 自定义区划）
  const styleChips = new Map()
  function buildStylesPane() {
    stylesPane.textContent = ''
    stylesPane.appendChild(element('div', 'neo-section-title', '道路预设'))
    const roadGrid = element('div', 'neo-style-grid')
    for (const cat of PEN_CATEGORIES) {
      const chip = element('button', 'neo-style-chip')
      chip.type = 'button'
      chip.title = cat.label
      const dot = element('span', 'neo-style-chip__dot')
      dot.style.background = cat.fill
      dot.style.borderColor = cat.stroke
      chip.append(dot, element('span', 'neo-style-chip__name', cat.label))
      chip.addEventListener('click', () => {
        emit({ action: 'pen-category', value: cat.id })
        chip.blur()
      })
      roadGrid.appendChild(chip)
      styleChips.set(`road:${cat.id}`, chip)
    }
    stylesPane.appendChild(roadGrid)

    stylesPane.appendChild(element('div', 'neo-section-title', '地块预设'))
    const regionGrid = element('div', 'neo-style-grid')
    for (const reg of [...REGION_TYPES, { id: 'custom', label: '自定义区划', swatch: '#5B8DEF' }]) {
      const chip = element('button', 'neo-style-chip')
      chip.type = 'button'
      chip.title = reg.label
      const dot = element('span', 'neo-style-chip__dot')
      dot.style.background = reg.swatch
      chip.append(dot, element('span', 'neo-style-chip__name', reg.label))
      chip.addEventListener('click', () => {
        emit({ action: 'region-type', value: reg.id })
        chip.blur()
      })
      regionGrid.appendChild(chip)
      styleChips.set(`region:${reg.id}`, chip)
    }
    stylesPane.appendChild(regionGrid)
  }
  buildStylesPane()

  // ② 主停靠区外壳（PS 颜色调色板 + 属性 + 图层）
  const mainCol = element('div', 'neo-dock__main')

  // ③ PS 右上角完整 HSV 调色板 + 2 行 16 预设色卡同步可见
  const palette = createColorPalette(emit)
  const paletteSec = palette.el

  // ④ 上组「属性」 + 下组「图层」
  const panesWrap = element('div', 'neo-dock__panes')

  const propsGroup = element('section', 'neo-tabgroup neo-tabgroup--top')
  const propsTabs = element('div', 'neo-tabs')
  const topTabDefs = [
    { id: 'props', label: '属性' },
    { id: 'measure', label: '测量' },
  ]
  const topTabBtns = new Map()
  const topTabPanes = new Map()
  const propsBody = element('div', 'neo-tabbody')
  let activeTopTab = 'props'

  let latestData
  function setTopTab(id) {
    if (id === 'measure' && latestData) renderMeasurePane(measurePane, latestData, emit)
    if (!topTabPanes.has(id)) return
    activeTopTab = id
    for (const [tid, btn] of topTabBtns) {
      btn.classList.toggle('is-active', tid === activeTopTab)
    }
    for (const [tid, pane] of topTabPanes) {
      pane.hidden = tid !== activeTopTab
    }
  }

  for (const def of topTabDefs) {
    const btn = element('button', `neo-tab neo-tab--btn${def.id === activeTopTab ? ' is-active' : ''}`, def.label)
    btn.type = 'button'
    btn.dataset.topTab = def.id
    btn.addEventListener('click', () => {
      setTopTab(def.id)
      btn.blur()
    })
    propsTabs.appendChild(btn)
    topTabBtns.set(def.id, btn)

    const pane = element('div', 'neo-pane')
    pane.hidden = def.id !== activeTopTab
    propsBody.appendChild(pane)
    topTabPanes.set(def.id, pane)
  }
  const propsPane = topTabPanes.get('props')
  const measurePane = topTabPanes.get('measure')
  propsGroup.append(propsTabs, propsBody)

  const layersGroup = element('section', 'neo-tabgroup neo-tabgroup--bottom')
  const layersTabs = element('div', 'neo-tabs')
  const tabDefs = [
    { id: 'layers', label: '图层' },
    { id: 'lines', label: '线路' },
    { id: 'station', label: '车站' },
  ]
  const bottomTabBtns = new Map()
  const bottomTabPanes = new Map()
  const layersBody = element('div', 'neo-tabbody')
  let activeBottomTab = 'layers'
  let stationTabEnabled = false

  function setBottomTab(id) {
    if (id === 'station' && !stationTabEnabled) return
    if (!bottomTabPanes.has(id)) return
    activeBottomTab = id
    for (const [tid, btn] of bottomTabBtns) {
      btn.classList.toggle('is-active', tid === activeBottomTab)
    }
    for (const [tid, pane] of bottomTabPanes) {
      pane.hidden = tid !== activeBottomTab
    }
  }

  for (const def of tabDefs) {
    const btn = element('button', `neo-tab neo-tab--btn${def.id === activeBottomTab ? ' is-active' : ''}`, def.label)
    btn.type = 'button'
    btn.dataset.bottomTab = def.id
    btn.addEventListener('click', () => {
      setBottomTab(def.id)
      btn.blur()
    })
    layersTabs.appendChild(btn)
    bottomTabBtns.set(def.id, btn)

    const pane = element('div', 'neo-pane')
    pane.hidden = def.id !== activeBottomTab
    layersBody.appendChild(pane)
    bottomTabPanes.set(def.id, pane)
  }
  layersGroup.append(layersTabs, layersBody)

  panesWrap.append(propsGroup, layersGroup)
  mainCol.append(paletteSec, panesWrap)

  const layersPanel = createLayersPanel(bottomTabPanes.get('layers'), emit)
  const linesPane = bottomTabPanes.get('lines')
  const stationPane = bottomTabPanes.get('station')

  mount.append(flyout, sideRail, mainCol)

  let lastHistorySig = ''
  function renderHistory(historyInfo) {
    const entries = Array.isArray(historyInfo?.entries) ? historyInfo.entries : []
    const currentIndex = Number.isInteger(historyInfo?.currentIndex) ? historyInfo.currentIndex : 0
    const sig = `${historyInfo?.canUndo ? 1 : 0}|${historyInfo?.canRedo ? 1 : 0}|${currentIndex}|${entries.map((e) => `${e.index}:${e.state}:${e.label}`).join(',')}`
    if (sig === lastHistorySig) return
    lastHistorySig = sig

    historyPane.textContent = ''
    const bar = element('div', 'neo-history-bar')
    const undoBtn = element('button', 'neo-btn', '撤销')
    undoBtn.type = 'button'
    undoBtn.disabled = !historyInfo?.canUndo
    undoBtn.addEventListener('click', () => {
      emit({ action: 'undo' })
      undoBtn.blur()
    })
    const redoBtn = element('button', 'neo-btn', '重做')
    redoBtn.type = 'button'
    redoBtn.disabled = !historyInfo?.canRedo
    redoBtn.addEventListener('click', () => {
      emit({ action: 'redo' })
      redoBtn.blur()
    })
    const maxStep = Math.max(0, entries.length - 1)
    const counter = element('span', 'neo-history-count', `${currentIndex} / ${maxStep}`)
    bar.append(undoBtn, redoBtn, counter)
    historyPane.appendChild(bar)

    const list = element('div', 'neo-history-list')
    let currentEl = null
    for (const item of entries) {
      const cls =
        item.state === 'current'
          ? 'neo-history-item is-current'
          : item.state === 'future'
            ? 'neo-history-item is-future'
            : 'neo-history-item is-past'
      const row = element('button', cls)
      row.type = 'button'
      row.dataset.historyIndex = String(item.index)
      row.append(
        element('span', 'neo-history-item__idx', String(item.index)),
        element('span', 'neo-history-item__label', item.label || '编辑操作'),
      )
      if (item.state !== 'current') {
        row.addEventListener('click', () => {
          emit({ action: 'history-jump', index: item.index })
          row.blur()
        })
      } else {
        row.setAttribute('aria-current', 'step')
        currentEl = row
      }
      list.appendChild(row)
    }
    historyPane.appendChild(list)
    currentEl?.scrollIntoView?.({ block: 'nearest' })
  }

  function update(data = {}) {
    if (data.colors) palette.update(data.colors)
    if (data.eyedropper !== undefined) palette.setEyedropperActive(data.eyedropper)
    renderPropsPane(propsPane, data, emit)
    latestData = data
    if (activeTopTab === 'measure') renderMeasurePane(measurePane, data, emit)

    // 下组「车站」标签可用状态：仅在车站工具或选中车站时可用，否则置灰并自动退回「图层」
    stationTabEnabled = Boolean(data.railInfo?.stationTabEnabled)
    const stBtn = bottomTabBtns.get('station')
    if (stBtn) {
      stBtn.disabled = !stationTabEnabled
      stBtn.classList.toggle('is-disabled', !stationTabEnabled)
    }
    if (!stationTabEnabled && activeBottomTab === 'station') {
      setBottomTab('layers')
    }

    if (data.project) {
      layersPanel.render(data.project, data.selection)
      renderLinesTab(linesPane, {
        project: data.project,
        activeLineId: data.railInfo?.params?.lineId,
        inspectingLineId: data.railInfo?.inspectingLineId,
        emit,
      })
      if (stationTabEnabled) {
        renderStationSlotsTab(stationPane, {
          project: data.project,
          station: data.railInfo?.activeStation,
          unit: data.railInfo?.activeUnit,
          draftParams: data.railInfo?.params,
          selectedSlotIndex: data.railInfo?.selectedSlotIndex,
          emit,
        })
      } else {
        stationPane.textContent = ''
      }
    }
    if (data.history) renderHistory(data.history)
    if (data.activeStyles) {
      for (const [key, chip] of styleChips) {
        const on = key === `road:${data.activeStyles.road}` || key === `region:${data.activeStyles.region}`
        chip.classList.toggle('is-active', on)
      }
    }
  }

  function setCollapsed(next) {
    collapsed = Boolean(next)
    mainCol.hidden = collapsed
    renderCollapseIcon()
  }

  function mountDebug(debugEl) {
    if (!debugEl) {
      removeDrawer('debug')
      return
    }
    const pane = addDrawer('debug', '调试', 'debug')
    if (debugEl.parentNode !== pane) pane.appendChild(debugEl)
  }

  function openTab(id) {
    if (drawers.has(id)) {
      activeDrawer = null
      setDrawer(id)
    } else if (topTabPanes.has(id)) {
      if (collapsed) emit({ action: 'toggle-dock' })
      setTopTab(id)
    } else if (bottomTabPanes.has(id)) {
      if (collapsed) emit({ action: 'toggle-dock' })
      setBottomTab(id)
    } else if (collapsed) {
      emit({ action: 'toggle-dock' })
    }
  }

  return {
    el: mount,
    update,
    setCollapsed,
    mountDebug,
    setDebug: mountDebug,
    openTab,
    setTopTab,
    setBottomTab,
    selectPaletteChannel: (ch) => palette.selectChannel(ch),
    getPaletteChannel: () => palette.getChannel(),
    destroy() {
      mount.textContent = ''
    },
  }
}
