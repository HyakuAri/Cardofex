/**
 * l0-model · 要素字段归一化（schema.js 的内部依赖，同模块拆分文件）
 *
 * 一类要素一个函数，只做"补字段 / 迁移旧字段 / 量化"，不判业务合法性之外的语义
 * （断面展开、样式解析、标注布局都不在这里）。
 *
 * 与 schema.js 的分工：schema.js 管顶层流程与版本；这里管 `Road/Region/Rail/Poi/Text/Style/Basemap`
 * 的字段。拆开是为了守住单文件 ≤600 行（第 1.3 节禁止 5）。
 */

import { roundCoord } from '../l0-geom/vector.js'
import {
  STRIDE,
  bool,
  cleanStyleRanges,
  isHexColor,
  isObj,
  migratePoints,
  nameOf,
  nodeCount,
  normalizeAttach,
  normalizeLanes,
  num,
  str,
  styleRangesFromNodeStyles,
  syncNodeZ,
} from './normalize.js'

import {
  DEFAULT_RAIL_SPACING_M,
  DEFAULT_ROAD_CATEGORY,
  RAIL_PRESETS,
  REGION_BASE_TYPES,
  REGION_TYPES,
  STATION_CONSISTS,
  derivePlatformColor,
  roadCategory,
  stationConsist,
  inspectStationSlots,
  validateStationSlots,
} from './catalog.js'

/** 道路结构缺省（权威目录在 `l0-model/catalog.js`；这里只是查表结果的别名） */
const ROAD_DEFAULTS = roadCategory(DEFAULT_ROAD_CATEGORY)

/** 区域基础类型（第 2.4 节 C4：类型级共享 Z，无逐块 Z） */
export { REGION_TYPES }

/** 铁路样式（catalog 是唯一权威） */
const RAIL_SPEC = RAIL_PRESETS

/** POI 颜色兜底（图标组色由 catalog 提供；这里只保证不是非法颜色） */
const POI_DEFAULT_COLOR = '#8A94A6'

/* ── 道路（第 4.1 / 4.9 节）───────────────────────────────── */

export function migrateRoad(road, stats) {
  const style = isObj(road.style) ? { ...road.style } : {}

  // ① 样式：旧平铺字段 -> style{}
  if (style.width == null) style.width = num(road.width, ROAD_DEFAULTS.width)
  if (style.fill == null) style.fill = str(road.fill ?? road.color, ROAD_DEFAULTS.fill)
  if (style.stroke == null) style.stroke = str(road.stroke ?? road.outlineColor, ROAD_DEFAULTS.stroke)
  style.width = num(style.width, ROAD_DEFAULTS.width)
  style.fill = str(style.fill, ROAD_DEFAULTS.fill)
  style.stroke = str(style.stroke, ROAD_DEFAULTS.stroke)
  // 决策 D12：`step` = 每多一条车道的增量。缺省与 width 等宽 → 总数 = count × width（旧数据口径）
  const step = num(style.step, NaN)
  style.step = Number.isFinite(step) && step > 0 ? step : style.width

  // ② 类别：旧 preset 就是类别（第 4.9.1 节：重命名）
  road.category = str(road.category ?? road.preset, ROAD_DEFAULTS.category) || ROAD_DEFAULTS.category
  road.style = style
  delete road.width
  delete road.fill
  delete road.stroke
  delete road.color
  delete road.outlineColor
  delete road.preset
  delete road.styleId

  // ③ 几何
  road.points = migratePoints(road.points, stats)
  road.closed = bool(road.closed, false)
  road.z = num(road.z, 0)
  const n = nodeCount(road.points)
  if (n < 2) stats.count('roadDegenerate')

  // ④ 节点级样式 -> 区间样式（第 2.4.5 节）
  if (Array.isArray(road.styleRanges)) {
    road.styleRanges = cleanStyleRanges(road.styleRanges)
  } else if (Array.isArray(road.nodeStyles) && road.nodeStyles.length) {
    road.styleRanges = styleRangesFromNodeStyles(road.nodeStyles, n, road.closed)
    stats.count('nodeStylesMigrated')
  } else {
    road.styleRanges = []
  }
  delete road.nodeStyles

  // ⑤ 结构（桥/隧/地面 + level；第 6.5 节）
  road.structure = ['ground', 'bridge', 'tunnel'].includes(road.structure) ? road.structure : 'ground'
  const level = num(road.level, NaN)
  road.level = Number.isFinite(level)
    ? Math.trunc(level)
    : road.structure === 'bridge'
      ? 1
      : road.structure === 'tunnel'
        ? -1
        : 0
  road.spans = Array.isArray(road.spans)
    ? road.spans
        .filter((s) => isObj(s) && Number.isFinite(num(s.from, NaN)))
        .map((s) => ({
          from: Math.trunc(num(s.from, 0)),
          to: Math.trunc(num(s.to, num(s.from, 0))),
          kind: ['bridge', 'tunnel', 'ground'].includes(s.kind) ? s.kind : 'ground',
          level: num(s.level, road.level),
        }))
    : []

  // ⑥ 车道（决策 D12）
  //    v3 的 `profile` 直接丢弃：它存的是**物理米**，而 D4 起 `style.width` 是**参考 px**，
  //    两套语义不可换算（3.5 m 车道在 20% 缩放下只有 0.7 px，硬转会成发丝）。不静默丢，记数。
  if (isObj(road.profile)) stats.count('profileDropped')
  delete road.profile
  //    缺省 = 一条车道、不分离、无隔离带 → 总宽 = style.width，
  //    与 D12 之前的一条带子**像素一致**（12.7「视觉足迹不丢」）。
  //    ⚠ 这里**不用** `defaultLanes(category)`：那是"新建道路"的缺省，
  //    用在旧数据上会把总宽再乘一遍车道数，整张图立刻变胖。
  const lanes = normalizeLanes(road.lanes, { width: style.width, stats })
  road.lanes = {
    count: lanes.count,
    divided: lanes.divided,
    separator: lanes.separator,
    ...(lanes.left ? { left: lanes.left } : {}),
    ...(lanes.right ? { right: lanes.right } : {}),
  }
  if (road.lanes.divided) stats.count('dividedRoads')
  if (road.lanes.separator > 0) stats.count('separatorRoads')
  road.attach = normalizeAttach(road.attach)

  // ⑦ 现状字段
  road.oneway = ['no', 'yes', '-1'].includes(road.oneway) ? road.oneway : 'no'
  road.drivingSide = road.drivingSide === 'left' ? 'left' : 'right'
  road.properties = isObj(road.properties) ? road.properties : {}
  road.visible = road.visible !== false
  road.locked = road.locked === true
  road.name = nameOf(road.name)
  road.nameCustom = typeof road.nameCustom === 'boolean' ? road.nameCustom : !!road.name
}

/* ── 区域（E-5 定稿：`type` 唯一权威，z / 同层次序由它推）──────────
 *
 * 数据格式（v7）：`{id, type, points, pieces, holes, fill, opacity, visible, locked, name}`。
 * - **删掉** `preset` / `z` / `typeIndex` / `closed` / `stroke`：地块只认三个基础类型，
 *   没有"特殊用地预设"（那留给 POI 批次，见 `catalog.LAND_USE_PRESETS`）；
 * - `z` 在这里**运行期补齐**（渲染排序要它），写盘时由序列化层剔除 —— 目前工程还没有写盘代码；
 * - 节点 z 仍按类型级共享 Z（第 2.4 节 C4）同步，与道路的 stride-7 编码完全一致。
 */

/** 基础类型规格：catalog 是唯一权威，未知类型一律回落到 land */
function regionBaseSpec(type) {
  return REGION_BASE_TYPES[String(type ?? '')] ?? REGION_BASE_TYPES.land
}

function normalizeHoleRings(hs) {
  if (!Array.isArray(hs)) return []
  return hs.map((h) => migratePoints(h)).filter((h) => nodeCount(h) >= 3)
}

function normalizeRegionDash(raw, fallback) {
  if (raw === null) return null
  if (Array.isArray(raw)) {
    const clean = raw.map((d) => Number(d)).filter((d) => Number.isFinite(d) && d > 0)
    return clean.length ? clean : null
  }
  return Array.isArray(fallback) ? fallback.slice() : null
}

export function migrateRegion(region, stats) {
  const spec = regionBaseSpec(region.type)
  if (spec.id !== str(region.type)) stats.count('regionTypeFixed')

  region.type = spec.id
  delete region.preset
  delete region.closed
  delete region.typeIndex
  // z = 类型级共享 Z（land -3 < green -2 < water -1 < custom -0.5 < 道路 0）：不落盘，运行期补齐
  region.z = spec.z

  region.points = migratePoints(region.points, stats)
  if (nodeCount(region.points) < 3) stats.count('regionDegenerate')
  // 类型级共享 Z：节点 z 一律写类型 z（C4：无逐块 Z）
  syncNodeZ(region.points, region.z)

  const isCustom = region.type === 'custom'
  if (isCustom) {
    region.fill = isHexColor(region.fill) || region.fill === 'none' ? region.fill : spec.fill
    region.fillOpacity = Math.min(1, Math.max(0, num(region.fillOpacity, spec.fillOpacity ?? 0.22)))
    region.stroke = isHexColor(region.stroke) || region.stroke === 'none' ? region.stroke : spec.stroke
    region.strokeWidth = Math.max(0, Math.min(24, num(region.strokeWidth, spec.strokeWidth ?? 2)))
    region.dash = normalizeRegionDash(region.dash, spec.dash)
  } else {
    delete region.stroke
    delete region.strokeWidth
    delete region.dash
    delete region.fillOpacity
    region.fill = isHexColor(region.fill) ? region.fill : spec.fill
  }
  region.opacity = Math.min(1, Math.max(0, num(region.opacity, 1)))
  region.visible = region.visible !== false
  region.locked = region.locked === true
  region.name = nameOf(region.name)

  // 多块（合并后的区域）：每块独立量化 + 写类型 z；空块剔除
  region.pieces = Array.isArray(region.pieces)
    ? region.pieces.map((p) => migratePoints(p, stats)).filter((p) => nodeCount(p) >= 3)
    : []
  for (const piece of region.pieces) syncNodeZ(piece, region.z)
  if (!region.pieces.length) delete region.pieces

  // 洞：与 [points, ...pieces] 对齐（第 6.4 节）
  const pieceCount = 1 + (region.pieces?.length ?? 0)
  const aligned = Array.isArray(region.holes) && region.holes.length > 0 && Array.isArray(region.holes[0])
  const rawList = !Array.isArray(region.holes)
    ? []
    : aligned
      ? region.holes.map(normalizeHoleRings)
      : [normalizeHoleRings(region.holes)]
  while (rawList.length < pieceCount) rawList.push([])
  const kept = rawList.slice(0, pieceCount)
  for (const hs of kept) for (const hole of hs) syncNodeZ(hole, region.z)
  if (kept.some((hs) => hs.length)) region.holes = kept
  else delete region.holes
}

/* ── 逻辑线路表（v9 / D55.2：metro 颜色+名字唯一；rail/air 名字唯一）── */

export function migrateTransitLine(line, stats) {
  const preset = ['rail', 'metro', 'air'].includes(line.preset) ? line.preset : 'metro'
  const spec = RAIL_SPEC[preset]
  line.preset = preset
  line.name = nameOf(line.name) || `${spec.name}线`
  const fallbackColor = preset === 'rail' ? spec.stroke : spec.fill
  line.color = isHexColor(line.color) ? line.color : fallbackColor
  line.platformColor = isHexColor(line.platformColor) ? line.platformColor : derivePlatformColor(line.color)
  line.width = Math.max(1, Math.min(24, num(line.width, spec.width)))
  if (preset === 'air') {
    line.dash = Array.isArray(line.dash) && line.dash.length >= 2 ? line.dash.map((v) => Math.max(1, num(v, 8))) : [...(spec.dash ?? [12, 8])]
  } else {
    delete line.dash
  }
}

/* ── 铁路 / 地铁 / 航线（v9 / D53–D55）─────────────────────── */

function normalizeRailSpans(rawSpans, defaultLevel) {
  if (!Array.isArray(rawSpans)) return []
  const out = []
  for (const sp of rawSpans) {
    if (!isObj(sp)) continue
    const from = Math.max(0, Math.trunc(num(sp.from, -1)))
    const to = Math.max(from, Math.trunc(num(sp.to, -1)))
    if (from < 0 || to < 0) continue
    const level = Math.trunc(num(sp.level, defaultLevel))
    const kind = ['ground', 'bridge', 'tunnel'].includes(sp.kind)
      ? sp.kind
      : level > 0
        ? 'bridge'
        : level < 0
          ? 'tunnel'
          : 'ground'
    out.push({ from, to, level, kind })
  }
  return out
}

function normalizePortAttachEnd(raw) {
  if (!isObj(raw) || typeof raw.unitId !== 'string' || !raw.unitId.trim()) return null
  return {
    stationId: typeof raw.stationId === 'string' ? raw.stationId.trim() : '',
    unitId: raw.unitId.trim(),
    lineId: typeof raw.lineId === 'string' ? raw.lineId.trim() : '',
    end: raw.end === 'start' ? 'start' : 'end',
    ...(Number.isInteger(raw.slotIndex) && raw.slotIndex >= 0 ? { slotIndex: raw.slotIndex } : {}),
  }
}

function normalizeTrackAttachEnd(raw) {
  if (!isObj(raw) || typeof raw.railId !== 'string' || !raw.railId.trim()) return null
  if (raw.side !== 'L' && raw.side !== 'R') return null
  return { railId: raw.railId.trim(), side: raw.side }
}

export function migrateRail(rail, stats) {
  const preset = ['rail', 'metro', 'air'].includes(rail.preset) ? rail.preset : 'rail'
  if (preset !== rail.preset) stats.count('railPresetFixed')
  const spec = RAIL_SPEC[preset]

  const style = isObj(rail.style) ? { ...rail.style } : {}
  style.width = num(style.width ?? rail.width, spec.width)
  style.fill = str(style.fill ?? rail.fill, spec.fill)
  style.stroke = str(style.stroke ?? rail.stroke, spec.stroke)
  if (style.dash === undefined) {
    const legacyDashed = rail.dashed === true
    style.dash = Array.isArray(rail.dash) ? rail.dash : legacyDashed ? (spec.dash ?? [12, 8]) : spec.dash
  }

  rail.preset = preset
  rail.lineId = typeof rail.lineId === 'string' && rail.lineId.trim() ? rail.lineId.trim() : null
  rail.style = style
  delete rail.width
  delete rail.fill
  delete rail.stroke
  delete rail.dashed
  delete rail.dashArray

  rail.points = migratePoints(rail.points, stats)
  rail.closed = bool(rail.closed, false)
  rail.z = num(rail.z, 0)
  rail.level = Math.trunc(num(rail.level, 0))
  rail.spans = normalizeRailSpans(rail.spans, rail.level)
  if (preset === 'air') {
    rail.tracks = 1
    rail.spacing = 0
  } else {
    rail.tracks = rail.tracks === 1 ? 1 : rail.tracks === 2 ? 2 : spec.tracks
    const rawSpacing = num(rail.spacing, spec.spacing ?? DEFAULT_RAIL_SPACING_M)
    rail.spacing = Math.max(1, Math.min(40, rawSpacing))
  }
  if (isObj(rail.portAttach)) {
    const start = normalizePortAttachEnd(rail.portAttach.start)
    const end = normalizePortAttachEnd(rail.portAttach.end)
    if (start || end) rail.portAttach = { start, end }
    else delete rail.portAttach
  }
  if (isObj(rail.trackAttach)) {
    const start = normalizeTrackAttachEnd(rail.trackAttach.start)
    const end = normalizeTrackAttachEnd(rail.trackAttach.end)
    if (start || end) rail.trackAttach = { start, end }
    else delete rail.trackAttach
  }
  if (nodeCount(rail.points) < 2) stats.count('railDegenerate')
  syncNodeZ(rail.points, rail.z)

  rail.visible = rail.visible !== false
  rail.locked = rail.locked === true
  rail.name = nameOf(rail.name)
}

/* ── 车站（v9 / D55：积木站体 units + 伪道路通道 passages）──── */

export function migrateStation(station, stats) {
  station.name = nameOf(station.name)
  station.visible = station.visible !== false
  station.locked = station.locked === true

  const rawUnits = Array.isArray(station.units) ? station.units : []
  const units = []
  for (let i = 0; i < rawUnits.length; i++) {
    const u = rawUnits[i]
    if (!isObj(u)) continue
    const checked = inspectStationSlots(u.slots)
    if (!checked.slots.length) continue
    const consistId = typeof u.consist === 'string' && (u.consist === 'custom' || STATION_CONSISTS[u.consist]) ? u.consist : '6B'
    const preset = stationConsist(consistId)
    const curveR = num(u.curveRadiusM, 0)
    units.push({
      id: typeof u.id === 'string' && u.id.trim() ? u.id.trim() : `unit_${i + 1}`,
      ...(u.kind === 'depot' ? { kind: 'depot' } : {}),
      x: roundCoord(num(u.x, 0)),
      y: roundCoord(num(u.y, 0)),
      angle: Number.isFinite(Number(u.angle)) ? Number(u.angle) : 0,
      consist: consistId,
      lengthM: Math.max(20, Math.min(1200, num(u.lengthM, preset.lengthM))),
      curveRadiusM: Math.abs(curveR) >= 50 ? Math.max(-50000, Math.min(50000, curveR)) : 0,
      slots: checked.slots,
    })
  }
  station.units = units

  const rawPassages = Array.isArray(station.passages) ? station.passages : []
  const passages = []
  for (let i = 0; i < rawPassages.length; i++) {
    const p = rawPassages[i]
    if (!isObj(p)) continue
    const pts = migratePoints(p.points, stats)
    if (nodeCount(pts) < 2) continue
    const kind = p.kind === 'transfer' ? 'transfer' : 'exit'
    const lineId = typeof p.lineId === 'string' && p.lineId.trim() ? p.lineId.trim() : 'line_1'
    const toLineId = typeof p.toLineId === 'string' && p.toLineId.trim() ? p.toLineId.trim() : null
    const normalizePsgAttach = (raw) =>
      isObj(raw) && typeof raw.unitId === 'string' && raw.unitId.trim()
        ? {
            unitId: raw.unitId.trim(),
            edge: ['left', 'right', 'start', 'end'].includes(raw.edge) ? raw.edge : 'right',
            sM: num(raw.sM, 0),
            dM: num(raw.dM, 0),
          }
        : null
    const attach = isObj(p.attach)
      ? { start: normalizePsgAttach(p.attach.start), end: normalizePsgAttach(p.attach.end) }
      : null
    passages.push({
      id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `psg_${i + 1}`,
      name: nameOf(p.name),
      kind,
      lineId,
      toLineId: kind === 'transfer' ? toLineId : null,
      splitRatio: Math.max(0.05, Math.min(0.95, num(p.splitRatio, 0.5))),
      widthM: Math.max(2, Math.min(40, num(p.widthM, kind === 'transfer' ? 8 : 5))),
      points: pts,
      ...(attach && (attach.start || attach.end) ? { attach } : {}),
    })
  }
  station.passages = passages
}

/* ── POI（第 4.1 节）─────────────────────────────────────── */

export function migratePoiIcons(project, stats, poiIconIds) {
  project.poiIcons = project.poiIcons.filter((c) => typeof c.svg === 'string' && c.svg.trim())
  for (const c of project.poiIcons) {
    c.name = nameOf(c.name) || '图标'
    c.svg = String(c.svg)
  }
  // id 在此先定：pois 里的 `custom:<id>` 引用要能查到。只在本数组内去重
  // （跨要素类型共用 id 由 schema.js 的全局 seen 处理，且不会改这里的 id）。
  let max = 0
  for (const c of project.poiIcons) {
    const m = /_(\d+)$/.exec(str(c.id))
    if (m) max = Math.max(max, Number(m[1]))
  }
  const localSeen = new Set()
  for (const c of project.poiIcons) {
    const id = str(c.id)
    if (!id || localSeen.has(id)) {
      max += 1
      c.id = `picon_${max}`
      stats.count('idFixed')
    }
    localSeen.add(c.id)
  }
  for (const c of project.poiIcons) poiIconIds.add(c.id)
}

export function migratePoi(poi, project, poiIconIds, stats) {
  poi.x = roundCoord(num(poi.x, 0))
  poi.y = roundCoord(num(poi.y, 0))

  let icon = str(poi.icon)
  if (!icon) {
    icon = 'default'
  } else if (icon.startsWith('custom:')) {
    if (!poiIconIds.has(icon.slice(7))) {
      icon = 'default'
      stats.count('poiIconFallback')
    }
  } else if (/<svg/i.test(icon)) {
    // 更旧的格式：icon 直接存 SVG 源码 -> 迁移成 poiIcons 引用（编号续号，不复位）
    let max = 0
    for (const c of project.poiIcons) {
      const m = /_(\d+)$/.exec(c.id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    const id = `picon_${max + 1}`
    project.poiIcons.push({ id, name: nameOf(poi.label) || '图标', svg: icon })
    poiIconIds.add(id)
    icon = `custom:${id}`
    stats.count('poiInlineSvgMigrated')
  }
  poi.icon = icon

  const label = nameOf(poi.label)
  poi.label = label
  poi.labelCustom = typeof poi.labelCustom === 'boolean' ? poi.labelCustom : !!label
  poi.color = isHexColor(poi.color) ? poi.color : POI_DEFAULT_COLOR
  poi.showIcon = poi.showIcon !== false
  poi.showLabel = poi.showLabel !== false
  poi.fixed = poi.fixed === true
  if (poi.area && typeof poi.area === 'object') {
    const areaMode = poi.area.mode === 'block' ? 'block' : 'draw'
    const pts = Array.isArray(poi.area.points) ? migratePoints(poi.area.points, stats) : []
    if (pts.length >= 21) {
      const pieces = Array.isArray(poi.area.pieces)
        ? poi.area.pieces.map((p) => migratePoints(p, stats)).filter((p) => p.length >= 21)
        : []
      const holes = Array.isArray(poi.area.holes)
        ? poi.area.holes.map((list) =>
            Array.isArray(list) ? list.map((h) => migratePoints(h, stats)).filter((h) => h.length >= 21) : [],
          )
        : []
      poi.area = {
        mode: areaMode,
        points: pts,
        ...(pieces.length ? { pieces } : {}),
        ...(holes.some((h) => h.length) ? { holes } : {}),
        ...(isHexColor(poi.area.fill) ? { fill: poi.area.fill } : {}),
        ...(Number.isFinite(Number(poi.area.opacity)) ? { opacity: Math.max(0.05, Math.min(1, Number(poi.area.opacity))) } : {}),
      }
    } else if (areaMode === 'block') {
      // 街区自动填充 POI 发生泄露时，清空多边形但保留 block 大头针身份以便后续封口恢复
      poi.area = {
        mode: 'block',
        points: null,
        ...(isHexColor(poi.area.fill) ? { fill: poi.area.fill } : {}),
        ...(Number.isFinite(Number(poi.area.opacity)) ? { opacity: Math.max(0.05, Math.min(1, Number(poi.area.opacity))) } : {}),
      }
    } else {
      poi.area = null
    }
  } else if (poi.area !== undefined) {
    poi.area = null
  }
  poi.visible = poi.visible !== false
  poi.locked = poi.locked === true
}

/* ── 文字注记 / 样式 / 底图 ───────────────────────────────── */

/** @returns {boolean} 是否保留（空文字注记剔除，无法渲染且没有语义） */
export function migrateText(t, stats) {
  const text = typeof t.text === 'string' ? t.text.trim() : ''
  if (!text) {
    stats.count('emptyTextDropped')
    return false
  }
  t.x = roundCoord(num(t.x, 0))
  t.y = roundCoord(num(t.y, 0))
  t.text = text
  t.size = num(t.size, 28) > 0 ? num(t.size, 28) : 28
  t.letterSpacing = Math.max(0, Math.min(200, num(t.letterSpacing, 0)))
  t.strokeWidth = Math.max(0, Math.min(24, num(t.strokeWidth, 3)))
  t.color = isHexColor(t.color) ? t.color : '#3C4658'
  t.stroke = typeof t.stroke === 'string' ? t.stroke : '#FFFFFF'
  t.rotation = num(t.rotation, 0)
  t.align = ['left', 'center', 'right'].includes(t.align) ? t.align : 'center'
  t.visible = t.visible !== false
  t.locked = t.locked === true
  return true
}

export function migrateStyle(style, stats) {
  style.name = nameOf(style.name) || '自定义样式'
  style.category = str(style.category ?? style.preset, ROAD_DEFAULTS.category)
  style.width = num(style.width, ROAD_DEFAULTS.width)
  style.fill = isHexColor(style.fill) ? style.fill : ROAD_DEFAULTS.fill
  style.stroke = isHexColor(style.stroke) ? style.stroke : ROAD_DEFAULTS.stroke
  style.builtin = false
  delete style.preset
  stats.count('styles')
}

export function migrateBasemap(bm, stats) {
  bm.src = str(bm.src)
  bm.originalName = str(bm.originalName) || '底图'
  bm.x = roundCoord(num(bm.x, 0))
  bm.y = roundCoord(num(bm.y, 0))
  bm.worldWidth = Math.max(0, num(bm.worldWidth, 0))
  bm.worldHeight = Math.max(0, num(bm.worldHeight, 0))
  bm.naturalWidth = Math.max(0, Math.round(num(bm.naturalWidth, 0)))
  bm.naturalHeight = Math.max(0, Math.round(num(bm.naturalHeight, 0)))
  bm.rotation = num(bm.rotation, 0)
  bm.placement = bm.placement === 'top' ? 'top' : 'bottom'
  bm.visible = bm.visible !== false
  bm.locked = bm.locked === true
  bm.scaleLocked = bm.scaleLocked !== false
  bm.opacity = Math.min(1, Math.max(0.05, num(bm.opacity, 1)))
  stats.count('basemaps')
}

/* ── 路口连接（v5，D14 / D20）────────────────────────────── */

/**
 * 归一化一条路口连接记录；成员少于 2 个视为脏数据剔除（`return false`）。
 * `t` 钳到 [0,1]；`inserted` 必须指向一个成员节点（否则 heal 无从下手）。
 * @param {object} junction
 * @param {object} stats
 * @returns {boolean} 是否保留
 */
export function migrateJunction(junction, stats) {
  const rawMembers = Array.isArray(junction.members) ? junction.members : []
  const members = []
  const seen = new Set()
  for (const m of rawMembers) {
    if (!isObj(m)) continue
    const road = str(m.road)
    if (!road || !Number.isInteger(m.node) || m.node < 0) continue
    const key = `${road}:${m.node}`
    if (seen.has(key)) continue
    seen.add(key)
    members.push({ road, node: m.node })
  }

  const inserted = []
  for (const item of Array.isArray(junction.inserted) ? junction.inserted : []) {
    if (!isObj(item)) continue
    const road = str(item.road)
    if (!road || !Number.isInteger(item.node) || item.node < 0) continue
    if (!members.some((m) => m.road === road && m.node === item.node)) continue
    inserted.push({ road, node: item.node, t: Math.min(1, Math.max(0, num(item.t, 0))) })
  }

  junction.id = str(junction.id)
  junction.level = Math.trunc(num(junction.level, 0))
  junction.members = members
  junction.inserted = inserted
  if (members.length < 2) {
    stats.count('emptyJunction')
    return false
  }
  stats.count('junctions')
  return true
}

/* ── 实体化插入点（v6，D22）────────────────────────────────── */

/**
 * 归一化一条 pin（`X` 实体化出来的单条节点记录，D22）。
 * 形状 `{road, node, t}`；`road` 必须存在、`node` 必须是整数、`t` 钳到 [0,1]。
 * pin 不参与渲染 / 命中 / E-7 heal，只是"这个点是 X 插出来的"的 provenance。
 * @param {object} pin
 * @param {object} project
 * @param {object} stats
 * @returns {boolean} 是否保留
 */
export function migratePin(pin, project, stats) {
  const road = str(pin.road)
  if (!road || !Number.isInteger(pin.node) || pin.node < 0) {
    stats.count('badPins')
    return false
  }
  const exists = Array.isArray(project?.roads) && project.roads.some((item) => isObj(item) && item.id === road)
  if (!exists) {
    stats.count('danglingPins')
    return false
  }
  pin.road = road
  pin.t = Math.min(1, Math.max(0, num(pin.t, 0)))
  stats.count('pins')
  return true
}
