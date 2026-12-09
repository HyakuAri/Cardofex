/**
 * l6-ui 命令表
 *
 * 一张表决定左工具列、选项栏与菜单入口。
 * 表里只有外观与入口；能不能用、选没选中，由工具的 status 与 store 上报。
 */

/** @typedef {{id:string, action:string, label:string, icon:string, title:string}} Command */

import { REGION_BASE_TYPES, REGION_TYPES as REGION_TYPE_ORDER, ROAD_CATEGORIES, STATION_PRESETS } from '../l0-model/catalog.js'

/** @type {Command[]} */
export const COMMANDS = [
  { id: 'select', action: 'select', label: '选择', icon: 'select', title: '选择（V）' },
  { id: 'pen', action: 'pen', label: '钢笔', icon: 'pen', title: '钢笔（P）' },
  { id: 'region', action: 'region', label: '地块', icon: 'region', title: '地块（G）' },
  { id: 'station', action: 'station', label: '车站', icon: 'station', title: '车站（M）' },
  { id: 'rail', action: 'rail', label: '轨道', icon: 'rail', title: '轨道（L）' },
  { id: 'passage', action: 'passage', label: '通道', icon: 'passage', title: '通道（E）' },
  { id: 'poi', action: 'poi', label: 'POI', icon: 'poi', title: 'POI（N）' },
  { id: 'text', action: 'text', label: '文字', icon: 'text', title: '文字（T）' },
  { id: 'measure', action: 'measure', label: '测量', icon: 'measure', title: '测量（D）' },
  { id: 'basemap', action: 'basemap', label: '底图', icon: 'basemap', title: '底图（B）' },
  { id: 'fit', action: 'fit', label: '适合画面', icon: 'fit', title: '适合画面' },
  { id: 'zoom-in', action: 'zoom-in', label: '放大', icon: 'zoom-in', title: '放大' },
  { id: 'zoom-out', action: 'zoom-out', label: '缩小', icon: 'zoom-out', title: '缩小' },
  { id: 'undo', action: 'undo', label: '撤销', icon: 'undo', title: '撤销（Ctrl+Z）' },
  { id: 'redo', action: 'redo', label: '重做', icon: 'redo', title: '重做（Ctrl+Y）' },
  { id: 'debug', action: 'debug', label: '调试', icon: 'debug', title: '调试（F2）' },
]

const BY_ID = new Map(COMMANDS.map((command) => [command.id, command]))

export function commandById(id) {
  return BY_ID.get(id) ?? null
}

/** 左工具列的分组，每组之间一条分隔线 */
export const RAIL = [
  ['select'],
  ['pen', 'region'],
  ['station', 'rail', 'passage'],
  ['poi', 'text'],
  ['measure', 'basemap'],
  ['fit', 'zoom-in', 'zoom-out'],
  ['undo', 'redo'],
  ['debug'],
]

/** 地块的画笔类型（三个基础层；颜色取自 catalog 唯一权威） */
export const REGION_TYPES = REGION_TYPE_ORDER.map((id) => ({
  id,
  label: REGION_BASE_TYPES[id].name,
  swatch: REGION_BASE_TYPES[id].fill,
}))

/** 钢笔常用道路等级（从 catalog 取色与中文名，含匝道与接入道供单行侧边连接测试） */
const ROAD_BY_ID = new Map(ROAD_CATEGORIES.map((c) => [c.id, c]))
const PEN_ORDER = ['expressway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'ramp', 'branch']
export const PEN_CATEGORIES = PEN_ORDER.map((id) => ROAD_BY_ID.get(id))
  .filter(Boolean)
  .map((spec) => ({
    id: spec.id,
    label: spec.name,
    fill: spec.fill,
    stroke: spec.stroke,
  }))

/** PS 调色板常用制图色卡（路面 / 描边 / 地形 / 自定义区划） */
export const PALETTE_SWATCHES = [
  '#F9D6A4', '#FBEDC0', '#FFFFFF', '#EAF6FB', '#F7F7F5', '#EFB577', '#F7CF91', '#BBC3BF',
  '#F1F3F9', '#CAEEC7', '#A1DAF3', '#5B8DEF', '#22C55E', '#EF4444', '#F59E0B', '#A855F7',
]

/** 选择工具 4 布尔选区模式（仿 PS 选项栏） */
export const SELECT_BOOL_MODES = [
  { id: 'replace', icon: 'bool-new', label: '新建选区' },
  { id: 'add', icon: 'bool-add', label: '添加到选区' },
  { id: 'subtract', icon: 'bool-sub', label: '从选区减去' },
  { id: 'intersect', icon: 'bool-int', label: '与选区交叉' },
]

/** 地块工具 4 布尔绘制模式（仿 PS 套索选项栏） */
export const REGION_BOOL_MODES = [
  { id: 'auto', icon: 'bool-new', label: '新建地块' },
  { id: 'union', icon: 'bool-add', label: '并入地块' },
  { id: 'cut', icon: 'bool-sub', label: '减去挖洞' },
  { id: 'intersect', icon: 'bool-int', label: '与地块相交' },
]

/** 画布纸底预设（色值从 CSS 变量读取） */
export const PAPER_PRESETS = [
  { id: 'dark', label: '深色画布', cssVar: '--c-paper-dark', fallback: '#1e2126' },
  { id: 'warm', label: '浅米纸底', cssVar: '--c-paper-warm', fallback: '#efece5' },
  { id: 'white', label: '纯白纸底', cssVar: '--c-paper-white', fallback: '#f7f7f5' },
]

/** 站体模板选项（统一取自 catalog，纯中文短名） */
export const RAIL_PRESET_CHOICES = STATION_PRESETS.map((p) => ({ id: p.id, label: p.name }))

/** 选择过滤六图标开关（顶部选项栏与文档属性共享） */
export const SELECT_FILTER_ITEMS = [
  { id: 'filter-road', kind: 'road', icon: 'road', label: '可选道路' },
  { id: 'filter-region', kind: 'region', icon: 'region', label: '可选地块' },
  { id: 'filter-rail', kind: 'rail', icon: 'rail', label: '可选轨道' },
  { id: 'filter-station', kind: 'station', icon: 'station', label: '可选车站与通道' },
  { id: 'filter-poi', kind: 'poi', icon: 'poi', label: '可选 POI' },
  { id: 'filter-text', kind: 'text', icon: 'text', label: '可选文字' },
]

/**
 * 选项栏里属于某个工具的参数控件。
 * @param {string} toolId
 * @returns {Array<object>}
 */
export function toolOptions(toolId) {
  if (toolId === 'select') {
    return [
      { id: 'select-mode', kind: 'mode-group', label: '模式', action: 'select-mode', choices: SELECT_BOOL_MODES },
      ...SELECT_FILTER_ITEMS.map((f) => ({ id: f.id, kind: 'icon-toggle', icon: f.icon, label: f.label, action: 'toggle-filter', value: f.kind })),
    ]
  }
  if (toolId === 'pen') {
    return [
      { id: 'pen-category', kind: 'select', label: '等级', action: 'pen-category', choices: PEN_CATEGORIES },
      { id: 'pen-fill', kind: 'color', label: '填充', action: 'pen-param', field: 'fill' },
      { id: 'pen-stroke', kind: 'color', label: '描边', action: 'pen-param', field: 'stroke' },
      { id: 'pen-oneway', kind: 'bool', label: '双向', labelOn: '单行', action: 'pen-param', field: 'oneway' },
      { id: 'pen-lanes', kind: 'number', label: '车道', action: 'pen-param', field: 'count', min: 1, max: 16, step: 1 },
      { id: 'pen-lanes-left', kind: 'number', label: '左', action: 'pen-param', field: 'left', min: 1, max: 8, step: 1 },
      {
        id: 'pen-lanes-link',
        kind: 'icon-bool',
        icon: 'link',
        iconOff: 'unlink',
        label: '同步左右车道',
        action: 'pen-param',
        field: 'lanesLink',
      },
      { id: 'pen-lanes-right', kind: 'number', label: '右', action: 'pen-param', field: 'right', min: 1, max: 8, step: 1 },
      { id: 'pen-divided', kind: 'bool', label: '隔离带', action: 'pen-param', field: 'divided' },
      { id: 'pen-separator', kind: 'number', label: '宽', unit: 'px', action: 'pen-param', field: 'separator', min: 0, max: 20, step: 0.5 },
      {
        id: 'pen-level',
        kind: 'number',
        label: '层',
        action: 'pen-param',
        field: 'level',
        min: -99,
        max: 99,
        step: 1,
      },
    ]
  }
  if (toolId === 'region') {
    return [
      { id: 'region-mode', kind: 'mode-group', label: '模式', action: 'region-mode', choices: REGION_BOOL_MODES },
      { id: 'region-type', kind: 'enum', label: '层', action: 'region-type', choices: REGION_TYPES },
      { id: 'region-custom', kind: 'custom-region', label: '自定义区划' },
    ]
  }
  if (toolId === 'station') {
    return [
      { id: 'rail-line', kind: 'select-dynamic', label: '线路', action: 'rail-param', field: 'lineId' },
      { id: 'rail-preset', kind: 'select', label: '模板', action: 'rail-preset', choices: RAIL_PRESET_CHOICES },
      { id: 'rail-level', kind: 'number', label: '层', action: 'rail-param', field: 'level', min: -99, max: 99, step: 1 },
    ]
  }
  if (toolId === 'rail') {
    return [
      { id: 'rail-line', kind: 'select-dynamic', label: '线路', action: 'rail-param', field: 'lineId' },
      { id: 'rail-tracks', kind: 'bool', label: '单线', labelOn: '双线', action: 'rail-param', field: 'tracksBool' },
      { id: 'rail-level', kind: 'number', label: '层', action: 'rail-param', field: 'level', min: -99, max: 99, step: 1 },
    ]
  }
  if (toolId === 'passage') {
    return [
      { id: 'rail-psg-width', kind: 'number', label: '宽', unit: 'm', action: 'rail-param', field: 'passageWidthM', min: 2, max: 40, step: 1 },
      { id: 'rail-psg-split', kind: 'number', label: '切分', unit: '%', action: 'rail-param', field: 'passageSplitPct', min: 10, max: 90, step: 5 },
    ]
  }
  if (toolId === 'poi') {
    return [
      {
        id: 'poi-mode',
        kind: 'enum',
        label: '方式',
        action: 'poi-param',
        field: 'mode',
        choices: [
          { id: 'point', label: '独立点', title: '独立点（1）' },
          { id: 'block', label: '街区填充', title: '街区填充（2）' },
          { id: 'draw', label: '手绘范围', title: '手绘范围（3）' },
        ],
      },
      { id: 'poi-show-icon', kind: 'bool', label: '图标', action: 'poi-param', field: 'showIcon' },
      { id: 'poi-show-label', kind: 'bool', label: '文字', action: 'poi-param', field: 'showLabel' },
      { id: 'poi-fixed', kind: 'bool', label: '固定大小', action: 'poi-param', field: 'fixed' },
    ]
  }
  if (toolId === 'text') {
    return [
      { id: 'text-size', kind: 'number', label: '字号', unit: 'px', action: 'text-param', field: 'size', min: 8, max: 200, step: 2 },
      { id: 'text-spacing', kind: 'number', label: '字距', unit: 'px', action: 'text-param', field: 'letterSpacing', min: 0, max: 200, step: 2 },
      {
        id: 'text-align',
        kind: 'enum',
        label: '对齐',
        action: 'text-param',
        field: 'align',
        choices: [
          { id: 'left', label: '左' },
          { id: 'center', label: '中' },
          { id: 'right', label: '右' },
        ],
      },
      { id: 'text-rotation', kind: 'number', label: '角度', unit: '°', action: 'text-param', field: 'rotation', min: -180, max: 180, step: 5 },
    ]
  }
  if (toolId === 'measure') {
    return [
      {
        id: 'measure-unit',
        kind: 'enum',
        label: '单位',
        action: 'measure-unit',
        choices: [
          { id: 'metric', label: '公制' },
          { id: 'imperial', label: '英制' },
        ],
      },
      { id: 'measure-clear', kind: 'action-btn', label: '清空', action: 'measure-clear' },
    ]
  }
  if (toolId === 'basemap') {
    return [
      { id: 'basemap-import', kind: 'action-btn', label: '导入底图', action: 'basemap-import' },
      { id: 'basemap-calib', kind: 'basemap-calib', label: '校准比例' },
    ]
  }
  return []
}

/** 工具在选项栏里的显示名 */
export const TOOL_LABEL = {
  select: '选择',
  pen: '钢笔',
  region: '地块',
  station: '车站',
  rail: '轨道',
  passage: '通道',
  poi: 'POI',
  text: '文字',
  measure: '测量',
  basemap: '底图',
}
