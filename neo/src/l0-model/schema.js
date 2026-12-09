/**
 * l0-model · Project 定义与存档迁移（第 4.1 / 4.9 / 5.1 节）
 *
 * 本模块只做一件事：**把任何版本的存档归一化成当前版本（v4）**。
 * 不做渲染、不碰 DOM、不做样式解析（那是 l1-style 的事），可以纯 node 跑测试。
 *
 * 文件分工（同模块三文件，守住单文件 ≤600 行）：
 * - `schema.js`   ← 你在这里：顶层流程 + 版本 + 公开 API + 统计
 * - `elements.js` ← 一类要素一个归一化函数（Road/Region/Rail/Poi/Text/Style/Basemap）
 * - `normalize.js`← 与类型无关的零件（stride 迁移、区间样式、车道、id 续号、顶层字段）
 *
 * ── 版本 ────────────────────────────────────────────────────────
 * | v1 | 旧工程存档：`preset/width/fill/stroke` 平铺、`nodeStyles`、stride 3/5 |
 * | v2 | neo 第一版：`category` + `style{}` + `styleRanges[]` + `nameCustom`   |
 * | v3 | neo 断面版：v2 + `profile` + `spans`（**已废弃**，`profile` 由 D12 删除）|
 * | v4 | neo 车道版：`lanes{count,divided,separator}` + `attach`（决策 D12）    |
 * | v5 | neo 路口版：v4 + `junctions[]` 连接 provenance（决策 D14 / D20）      |
 * | v6 | neo 插入点版：v5 + `pins[]` 实体化插入点 provenance（决策 D22）      |
 * | v7 | neo 地块版：v6 + 地块只认 `type`（删 `preset/z/typeIndex/closed/stroke`）|
 *
 * **v7 起旧存档不再兼容**（E-5 定稿）：`migrate()` 只接受 v7，v≤6 直接报错。
 * 理由：地块 JSON 换了形状，而工程还没有真正的写盘/导入界面 —— 现在断代最便宜。
 *
 * ── 迁移原则 ────────────────────────────────────────────────────
 * 1. **不丢数据**：认不出的字段原样留着，只补不删。唯一例外是无法渲染且无语义的空文字注记
 *    （空字符串），剔除并计数。
 * 2. **可复现**：同输入必得同输出。缺 `meta.created` 时不造 `Date.now()`
 *    （时间戳由 store 保存时写入）；id 生成按"现存最大编号 +1"续号。
 * 3. **就地迁移**：`migrate()` 直接归一化传入对象并返回它，避免 200 万节点存档二次拷贝
 *    （第 11.2 节：10 万节点载入 ≤2 s）。传入的必须是刚 `JSON.parse` 的临时对象。
 * 4. **不自动升级道路**：`lanes` 缺省恒为「一条车道、不分离、无隔离带」，
 *    只有用户主动改样式才变多车道（第 4.9.3 节：自动升级会改变已有地图外观）。
 */

import { createStats, log } from '../debug.js'
import {
  ID_PREFIX,
  STRIDE_KEYS,
  ensureIds,
  isObj,
  nodeCount,
  normalizeCrs,
  normalizeExtent,
  normalizeMeta,
} from './normalize.js'
import {
  migrateBasemap,
  migrateJunction,
  migratePin,
  migratePoi,
  migratePoiIcons,
  migrateRail,
  migrateRegion,
  migrateRoad,
  migrateStation,
  migrateStyle,
  migrateText,
  migrateTransitLine,
  REGION_TYPES,
} from './elements.js'

export { REGION_TYPES }

/**
 * 当前存档版本（v9 = 轨交多尺度与积木车站版，D53–D55，无损兼容 v7/v8）
 */
export const PROJECT_VERSION = 9
/** 允许自动无损迁移的最低存档版本（v≤6 仍拒绝） */
export const MIN_SUPPORTED_VERSION = 7

/** 顶层数组以外的必补字段（顺序即迁移顺序） */
const ID_ARRAYS = ['roads', 'regions', 'transitLines', 'rails', 'stations', 'pois', 'texts', 'styles', 'basemaps', 'junctions']

/**
 * 新建空存档（v9）。`created/modified` 由调用方（store）写入。
 * @param {{name?: string}} [meta]
 * @returns {import('../l2-scene/types.js').Project}
 */
export function createEmptyProject(meta = {}) {
  return {
    version: PROJECT_VERSION,
    crs: { type: 'local', scale: 1 },
    extent: { width: 15, height: 15 },
    roads: [],
    regions: [],
    transitLines: [],
    rails: [],
    stations: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: meta.name ?? '未命名地图', created: 0, modified: 0 },
  }
}

/**
 * 结构校验：只判"能不能进入迁移"，不判字段细节（细节由 migrate 归一化）。
 * @param {unknown} raw
 * @returns {boolean}
 */
export function validate(raw) {
  return (
    isObj(raw) &&
    Number.isInteger(raw.version) &&
    raw.version >= 1 &&
    Array.isArray(raw.roads) &&
    Array.isArray(raw.regions) &&
    Array.isArray(raw.rails) &&
    Array.isArray(raw.pois)
  )
}

/**
 * 把 v7 存档归一化成当前形状（**就地**修改并返回同一对象，见文件头第 3 条）。
 * @param {any} raw
 * @returns {import('../l2-scene/types.js').Project}
 * @throws {Error} 结构无效 / 版本不是 v7（v≤6 已不再兼容）/ 版本高于本程序
 */
export function migrate(raw) {
  if (!validate(raw)) {
    throw new Error('[schema] 存档结构无效：需要 { version>=1, roads[], regions[], rails[], pois[] }')
  }
  const fromVersion = raw.version
  if (fromVersion > PROJECT_VERSION) {
    throw new Error(`[schema] 存档版本 ${fromVersion} 高于本程序支持的 ${PROJECT_VERSION}，请升级程序`)
  }
  if (fromVersion < MIN_SUPPORTED_VERSION) {
    // E-5 定稿：地块 JSON 换形状（只认 type），v≤6 的迁移分支与"特殊预设地块归一"一并删除。
    throw new Error(
      `[schema] 存档版本 ${fromVersion} 已不再支持：v7 起地块只认 type，旧存档需要重新导入`,
    )
  }

  const project = raw
  const stats = createStats('schema.migrate')
  const seenIds = new Set()
  const poiIconIds = new Set()

  // ① 旧单图底图字段 -> basemaps 数组（必须在补空数组之前处理）
  if (!Array.isArray(project.basemaps)) {
    const single = isObj(project.basemap) && typeof project.basemap.src === 'string' && project.basemap.src
    project.basemaps = single ? [project.basemap] : []
    if (single) stats.count('basemapMigrated')
  }
  delete project.basemap

  // ② 必须存在的数组；非对象项是脏数据，剔除并计数
  for (const key of STRIDE_KEYS) {
    if (!Array.isArray(project[key])) project[key] = []
    project[key] = project[key].filter((o) => {
      if (isObj(o)) return true
      stats.count('badItems')
      return false
    })
  }

  project.version = PROJECT_VERSION
  project.crs = normalizeCrs(project.crs)
  project.meta = normalizeMeta(project.meta)

  // ③ 要素字段（PoiIcon 先定 id：POI 的 custom:<id> 引用要查得到）
  for (const road of project.roads) migrateRoad(road, stats)
  for (const region of project.regions) migrateRegion(region, stats)
  for (const line of project.transitLines) migrateTransitLine(line, stats)
  for (const rail of project.rails) migrateRail(rail, stats)
  for (const station of project.stations) migrateStation(station, stats)
  migratePoiIcons(project, stats, poiIconIds)
  for (const id of poiIconIds) seenIds.add(id)
  for (const poi of project.pois) migratePoi(poi, project, poiIconIds, stats)
  for (const style of project.styles) migrateStyle(style, stats)
  for (const bm of project.basemaps) migrateBasemap(bm, stats)
  project.texts = project.texts.filter((t) => migrateText(t, stats))
  project.junctions = project.junctions.filter((j) => migrateJunction(j, stats))
  project.pins = project.pins.filter((p) => migratePin(p, project, stats))

  // ④ id 去重（第 10 章坑 15：id 计数器不许清零；碰号即按最大编号续号）
  for (const key of ID_ARRAYS) ensureIds(project[key], ID_PREFIX[key], seenIds, stats)

  // ⑤ 范围（缺省按内容包围盒推导）
  project.extent = normalizeExtent(project.extent, project, stats)

  log('schema.migrate', {
    fromVersion,
    toVersion: PROJECT_VERSION,
    stats: projectStats(project),
    migration: stats.snapshot().counters,
  })
  return project
}

/**
 * 分片异步版 `migrate`（供百万级节点大文件载入使用：每处理一批让出主线程并上报进度，支持中途取消）。
 * @param {any} raw
 * @param {{ onProgress?:(ratio:number, stage:string)=>void, yieldFrame?:()=>Promise<void>, checkCancelled?:()=>void, chunkSize?:number }} [opts]
 */
export async function migrateAsync(raw, opts = {}) {
  if (!validate(raw)) {
    throw new Error('[schema] 存档结构无效：需要 { version>=1, roads[], regions[], rails[], pois[] }')
  }
  const fromVersion = raw.version
  if (fromVersion > PROJECT_VERSION) {
    throw new Error(`[schema] 存档版本 ${fromVersion} 高于本程序支持的 ${PROJECT_VERSION}，请升级程序`)
  }
  if (fromVersion < MIN_SUPPORTED_VERSION) {
    throw new Error(`[schema] 存档版本 ${fromVersion} 已不再支持：v7 起地块只认 type，旧存档需要重新导入`)
  }

  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {}
  const yieldFrame = typeof opts.yieldFrame === 'function' ? opts.yieldFrame : async () => {}
  const checkCancelled = typeof opts.checkCancelled === 'function' ? opts.checkCancelled : () => {}
  const chunk = Math.max(200, Number(opts.chunkSize) || 1500)

  const project = raw
  const stats = createStats('schema.migrate')
  const seenIds = new Set()
  const poiIconIds = new Set()

  if (!Array.isArray(project.basemaps)) {
    const single = isObj(project.basemap) && typeof project.basemap.src === 'string' && project.basemap.src
    project.basemaps = single ? [project.basemap] : []
    if (single) stats.count('basemapMigrated')
  }
  delete project.basemap

  for (const key of STRIDE_KEYS) {
    if (!Array.isArray(project[key])) project[key] = []
    project[key] = project[key].filter((o) => {
      if (isObj(o)) return true
      stats.count('badItems')
      return false
    })
  }

  project.version = PROJECT_VERSION
  project.crs = normalizeCrs(project.crs)
  project.meta = normalizeMeta(project.meta)

  const totalWork = Math.max(1, project.roads.length + project.regions.length + project.rails.length + project.pois.length)
  let doneWork = 0

  const runChunked = async (list, fn, label) => {
    for (let i = 0; i < list.length; i++) {
      fn(list[i], stats)
      doneWork += 1
      if ((i + 1) % chunk === 0) {
        checkCancelled()
        onProgress(Math.min(0.92, doneWork / totalWork), label)
        await yieldFrame()
      }
    }
  }

  await runChunked(project.roads, migrateRoad, '归一化道路')
  await runChunked(project.regions, migrateRegion, '归一化地块')
  for (const line of project.transitLines) migrateTransitLine(line, stats)
  await runChunked(project.rails, migrateRail, '归一化轨道')
  for (const station of project.stations) migrateStation(station, stats)
  migratePoiIcons(project, stats, poiIconIds)
  for (const id of poiIconIds) seenIds.add(id)
  await runChunked(project.pois, (p, st) => migratePoi(p, project, poiIconIds, st), '归一化 POI')
  for (const style of project.styles) migrateStyle(style, stats)
  for (const bm of project.basemaps) migrateBasemap(bm, stats)
  project.texts = project.texts.filter((t) => migrateText(t, stats))
  project.junctions = project.junctions.filter((j) => migrateJunction(j, stats))
  project.pins = project.pins.filter((p) => migratePin(p, project, stats))

  checkCancelled()
  onProgress(0.95, '整理编号与范围')
  await yieldFrame()
  for (const key of ID_ARRAYS) ensureIds(project[key], ID_PREFIX[key], seenIds, stats)
  project.extent = normalizeExtent(project.extent, project, stats)
  onProgress(1, '完成')
  return project
}

/* ── 统计（规则 4：字段级计数，测试与报告都引用它）─────────── */

/**
 * 项目字段级计数：载入节点数、要素数、各状态数。
 * @param {any} project
 * @returns {{
 *   version:number, roads:number, regions:number, rails:number, pois:number, texts:number,
 *   junctions:number, pins:number, styles:number, basemaps:number, poiIcons:number, nodes:number, hidden:number, locked:number,
 *   closed:number, dividedRoads:number, separatorRoads:number, laneTotal:number, attachedEnds:number,
 *   spans:number, styleRanges:number, regionPieces:number,
 *   regionHoles:number, degenerate:number
 * }}
 */
export function projectStats(project) {
  const roads = Array.isArray(project?.roads) ? project.roads : []
  const regions = Array.isArray(project?.regions) ? project.regions : []
  const rails = Array.isArray(project?.rails) ? project.rails : []
  const stations = Array.isArray(project?.stations) ? project.stations : []
  const pois = Array.isArray(project?.pois) ? project.pois : []
  const texts = Array.isArray(project?.texts) ? project.texts : []

  let nodes = 0
  let degenerate = 0
  let closed = 0
  let hidden = 0
  let locked = 0
  let dividedRoads = 0
  let separatorRoads = 0
  let laneTotal = 0
  let attachedEnds = 0
  let spans = 0
  let styleRanges = 0
  let regionPieces = 0
  let regionHoles = 0

  for (const r of roads) {
    const n = nodeCount(r.points)
    nodes += n
    if (n < 2) degenerate += 1
    if (r.closed) closed += 1
    if (r.visible === false) hidden += 1
    if (r.locked) locked += 1
    if (r.lanes?.divided) dividedRoads += 1
    if (Number(r.lanes?.separator) > 0) separatorRoads += 1
    laneTotal += Number(r.lanes?.count) || 0
    if (r.attach?.start) attachedEnds += 1
    if (r.attach?.end) attachedEnds += 1
    spans += Array.isArray(r.spans) ? r.spans.length : 0
    styleRanges += Array.isArray(r.styleRanges) ? r.styleRanges.length : 0
  }
  for (const r of regions) {
    const n = nodeCount(r.points)
    nodes += n
    if (n < 3) degenerate += 1
    if (r.visible === false) hidden += 1
    if (r.locked) locked += 1
    if (Array.isArray(r.pieces)) {
      regionPieces += r.pieces.length
      for (const p of r.pieces) nodes += nodeCount(p)
    }
    if (Array.isArray(r.holes)) {
      for (const hs of r.holes) {
        if (!Array.isArray(hs)) continue
        regionHoles += hs.length
        for (const h of hs) nodes += nodeCount(h)
      }
    }
  }
  for (const r of rails) {
    const n = nodeCount(r.points)
    nodes += n
    if (n < 2) degenerate += 1
    if (r.closed) closed += 1
    if (r.visible === false) hidden += 1
    if (r.locked) locked += 1
  }
  let stationUnits = 0
  let stationPassages = 0
  for (const st of stations) {
    if (st.visible === false) hidden += 1
    if (st.locked) locked += 1
    stationUnits += Array.isArray(st.units) ? st.units.length : 0
    stationPassages += Array.isArray(st.passages) ? st.passages.length : 0
  }
  for (const p of pois) if (p.visible === false) hidden += 1
  for (const t of texts) if (t.visible === false) hidden += 1

  return {
    version: Number(project?.version) || 0,
    roads: roads.length,
    regions: regions.length,
    transitLines: Array.isArray(project?.transitLines) ? project.transitLines.length : 0,
    rails: rails.length,
    stations: stations.length,
    stationUnits,
    stationPassages,
    pois: pois.length,
    texts: texts.length,
    junctions: Array.isArray(project?.junctions) ? project.junctions.length : 0,
    pins: Array.isArray(project?.pins) ? project.pins.length : 0,
    styles: Array.isArray(project?.styles) ? project.styles.length : 0,
    basemaps: Array.isArray(project?.basemaps) ? project.basemaps.length : 0,
    poiIcons: Array.isArray(project?.poiIcons) ? project.poiIcons.length : 0,
    nodes,
    hidden,
    locked,
    closed,
    dividedRoads,
    separatorRoads,
    laneTotal,
    attachedEnds,
    spans,
    styleRanges,
    regionPieces,
    regionHoles,
    degenerate,
  }
}
