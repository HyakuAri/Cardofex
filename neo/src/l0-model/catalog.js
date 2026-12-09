/**
 * l0-model · 类别目录（道路 / 铁路 / 用地预设的**唯一权威**）
 *
 * 这里只有数据与查表函数，没有任何渲染逻辑：
 * - 道路：14 个类别（`width` 是决策 D4 的**单车道参考宽度**：20% 缩放下的 CSS px，含两侧呼吸宽度；
 *   `lanes` 是决策 D12 的缺省车道数 / 隔离带）；
 * - 铁路：3 个预设（rail / metro / air）；
 * - 用地：3 个基础类型（land / green / water）+ 12 个特殊预设（楼盘 / 景区 / 医院 / 商场 / 学校 …）。
 *
 * ── `width` 的语义（决策 D12 起）─────────────────────────────
 * **不是整条路的宽度，是一条车道 + 两侧呼吸的宽度**。整条路的总宽是派生量：
 * ```
 * total = count × width + (divided ? separator : 0)
 * ```
 * 这套值的定法见 `docs/决策记录.md` D12 · 12.9：**按"总宽与 D12 之前的目录逐行相等"倒推**，
 * 目的是既有的地图不会因为换模型而突然变胖变瘦。
 *
 * ⚠ 已知不物理：`service` / `branch` / `ramp` 的"单车道"（3–4 px）比 `primary` 的（2.5 px）还宽。
 * 这是"参考 px 制图"的必然结果——D4 起宽度就是**观感量，不是物理量**
 * （20% 缩放下 3.5 m 车道只有 0.7 px）。要物理一致就得接受视觉层级被打平，本表选了保观感。
 *
 * ── 为什么手写目录而不是引库（规则 2）──────────────────────────
 * 这是**本项目的美术与语义数据**，没有可用的现成库；参考旧工程 4 个道路预设与 5 个用地预设
 * （第 5.1 节：`*Presets.js` → `catalog.js`），按第 2.4 节"别抄它的 349 个类别"的要求收敛到 30 出头。
 *
 * ── 与 `elements.js` 的关系 ──────────────────────────────────
 * `elements.js` 原先自带一份临时表（迁移缺字段的旧存档用），它现在**改为调用本模块**，
 * 两边不再各存一份数值。改颜色/宽度只改这里。
 *
 * ── 规则 4（可观测）──────────────────────────────────────────
 * `catalogStats()` 返回各类条目数，测试与调试 HUD 用。
 */

/** 道路缺省类别（旧工程次级路；也是未知类别的兜底） */
export const DEFAULT_ROAD_CATEGORY = 'secondary'

/* ============================================================
 * 米 → 参考 px 的换算（决策 D12 · 12.9）
 * ============================================================ */

/**
 * **制图夸张系数**：真实 1 m 在 20% 缩放下只有 0.2 px，直接画会细到看不见。
 * 旧工程（`_已废弃/src/models/roadPresets.js`）的做法是**把宽度直接写成屏幕 px**，
 * 等效夸张约 4–5×（快速路 16 px ÷ 0.2 px/m = 80 m，实际 15–20 m）。
 * 这里把这个系数**显式命名**，不再藏在"宽度就是 px"里。
 */
export const EXAGGERATION = 5

/** 20% 缩放下 1 m 折合多少参考 px：`0.2 px/m × 夸张系数` = **1.0** */
export const PX_PER_M = 0.2 * EXAGGERATION

/**
 * 米 → 参考 px（20% 缩放下的 CSS px）。
 * @param {number} m
 * @returns {number}
 */
export function mToRefPx(m) {
  const v = Number(m)
  return Number.isFinite(v) ? v * PX_PER_M : 0
}

/**
 * 道路类别的**物理规格**（米）。这是唯一真相，下面的 `ROAD_CATEGORIES` 由它换算而来。
 *
 * - `width`：**第一条车道**的宽（含两侧呼吸宽度）
 * - `step` ：**每多一条车道 +多少**（纯车道宽，不含呼吸）
 * - `count`：缺省总车道数
 * - `divided` / `separator`：是否分离 / 隔离带宽（米）
 *
 * 所以总宽（参考 px）= `width + (count-1) × step + (divided ? separator : 0)`。
 * 与旧目录的总宽对比如下（旧值 → 新值）：快速路 16→16、主干 14→15、次干 12→14、
 * 支路 8→6.5、街巷 6→5.6、居住区 5→4.8、生活性 4→4、内部 3→2.8、匝道 4→3.5。
 * 差异来自"车道宽有物理依据"，不再为了凑旧数字而让支路的车道比次干路还宽。
 */
const ROAD_SPECS_M = [
  { id: 'expressway', name: '快速路', tier: 3, width: 3.5, step: 3.0, count: 4, divided: true, separator: 3, fill: '#F9D6A4', stroke: '#EFB577', minZoom: 0, dividable: true },
  { id: 'trunk', name: '主干路', tier: 2, width: 3.5, step: 3.0, count: 4, divided: true, separator: 2, fill: '#FBEDC0', stroke: '#F7CF91', minZoom: 0, dividable: true },
  { id: 'primary', name: '次干路', tier: 2, width: 3.25, step: 2.75, count: 4, divided: true, separator: 2, fill: '#FBEDC0', stroke: '#F7CF91', minZoom: 0.02, dividable: true },
  { id: 'secondary', name: '支路', tier: 1, width: 3.5, step: 3.0, count: 2, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#BBC3BF', minZoom: 0.05, dividable: true },
  { id: 'tertiary', name: '街巷', tier: 1, width: 3.0, step: 2.6, count: 2, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#C9CFCB', minZoom: 0.1, dividable: true },
  { id: 'residential', name: '居住区路', tier: 0, width: 2.6, step: 2.2, count: 2, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#D3D8D4', minZoom: 0.15, dividable: false },
  { id: 'living', name: '生活性道路', tier: 0, width: 2.2, step: 1.8, count: 2, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#D3D8D4', minZoom: 0.2, dividable: false },
  { id: 'service', name: '内部道路', tier: 0, width: 2.8, step: 2.4, count: 1, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#DDE1DE', minZoom: 0.25, dividable: false },
  { id: 'branch', name: '匝道', tier: 0, width: 3.5, step: 3.0, count: 1, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#BBC3BF', minZoom: 0.25, dividable: false },
  { id: 'ramp', name: '接入道', tier: 0, width: 3.5, step: 3.0, count: 1, divided: false, separator: 0, fill: '#FBEDC0', stroke: '#F7CF91', minZoom: 0.2, dividable: false },
  { id: 'pedestrian', name: '步行道', tier: 0, width: 2.0, step: 1.6, count: 1, divided: false, separator: 0, fill: '#F7F7F5', stroke: '#C9CFCB', minZoom: 0.4, dividable: false },
  { id: 'cycleway', name: '非机动车道', tier: 0, width: 2.0, step: 1.6, count: 1, divided: false, separator: 0, fill: '#EAF6FB', stroke: '#9FC3D6', minZoom: 0.4, dividable: false },
  { id: 'track', name: '土路', tier: 0, width: 2.2, step: 1.8, count: 1, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#C9CFCB', minZoom: 0.5, dividable: false },
  { id: 'steps', name: '阶梯', tier: 0, width: 2.0, step: 1.6, count: 1, divided: false, separator: 0, fill: '#FFFFFF', stroke: '#B9BFBB', minZoom: 0.5, dividable: false },
]

/**
 * 道路类别。
 * - `width`：**第一条车道**的参考宽度（含两侧呼吸宽度），20% 缩放下的 CSS px；
 *   实际渲染按 `w × (缩放/0.2)^0.5` 钳制到 [0.6, 64]（见 `l1-style/width`）；
 * - `step` ：**每多一条车道 +多少**（纯车道宽）；
 * - `fill` / `stroke`：路面 / 描边色；
 * - `minZoom`：低于这个缩放不画（与 LOD 一起解决性能）；
 * - `lanes`：缺省车道参数（`{count, divided, separator}`，隔离带也是参考 px）；
 * - `meters`：上面那份**物理规格**的原样副本，给 UI 显示"这条车道几米"用；
 * - `dividable`：该类别允许出现隔离带与多车道。
 * @type {Array<{id:string, name:string, width:number, step:number, fill:string, stroke:string,
 *               minZoom:number, lanes:{count:number, divided:boolean, separator:number},
 *               meters:{width:number, step:number, separator:number}, dividable:boolean}>}
 */
export const ROAD_CATEGORIES = ROAD_SPECS_M.map((s) => ({
  id: s.id,
  name: s.name,
  tier: s.tier,
  width: mToRefPx(s.width),
  step: mToRefPx(s.step),
  fill: s.fill,
  stroke: s.stroke,
  minZoom: s.minZoom,
  dividable: s.dividable,
  lanes: { count: s.count, divided: s.divided, separator: mToRefPx(s.separator) },
  meters: { width: s.width, step: s.step, separator: s.separator },
}))

/** 道路类别索引（id → 条目） */
const ROAD_BY_ID = new Map(ROAD_CATEGORIES.map((c) => [c.id, c]))

/** 双线轨道缺省中心距（真实世界米，D54.3） */
export const DEFAULT_RAIL_SPACING_M = 4.5

/**
 * 铁路 / 地铁 / 航线预设（D53 / D54）：
 * - `rail`：国铁/城际（6px 黑白相间，微观细版双线黑白相间，可改主色）
 * - `metro`：地铁/轻轨（3px 彩色单线，微观同色细平行双线；level<0 无描边，level>=0 描边）
 * - `air`：航线/轮渡（自定义虚线，全缩放单线，无箭头）
 * @type {Object<string, {id:string, name:string, width:number, fill:string, stroke:string, dash:number[]|null, tracks:1|2, spacing:number, trackWidthM:number}>}
 */
export const RAIL_PRESETS = {
  rail: { id: 'rail', name: '铁路', width: 6, fill: '#FFFFFF', stroke: '#111111', dash: null, tracks: 2, spacing: 4.5, trackWidthM: 1.8 },
  metro: { id: 'metro', name: '地铁', width: 3, fill: '#4A5F70', stroke: 'none', dash: null, tracks: 2, spacing: 4.5, trackWidthM: 1.4 },
  air: { id: 'air', name: '航线', width: 8, fill: '#5B8DEF', stroke: 'none', dash: [12, 8], tracks: 1, spacing: 0, trackWidthM: 0 },
}

/**
 * 车站编组长度与缺省站台宽度预设（真实世界米，D54.3）。
 * @type {Object<string, {id:string, name:string, lengthM:number, widthM:number, kind:'metro'|'rail'}>}
 */
export const STATION_CONSISTS = {
  '4B': { id: '4B', name: '4B 编组', lengthM: 80, widthM: 11, kind: 'metro' },
  '6B': { id: '6B', name: '6B 编组', lengthM: 120, widthM: 12, kind: 'metro' },
  '8B': { id: '8B', name: '8B 编组', lengthM: 160, widthM: 13, kind: 'metro' },
  '6A': { id: '6A', name: '6A 编组', lengthM: 140, widthM: 13, kind: 'metro' },
  '8A': { id: '8A', name: '8A 编组', lengthM: 186, widthM: 14, kind: 'metro' },
  cr8: { id: 'cr8', name: '国铁 8 编', lengthM: 220, widthM: 16, kind: 'rail' },
  cr16: { id: 'cr16', name: '国铁 16 编', lengthM: 430, widthM: 18, kind: 'rail' },
}

/**
 * 查车站编组预设（未知回落 6B）。
 * @param {string} id
 */
export function stationConsist(id) {
  return STATION_CONSISTS[String(id)] ?? STATION_CONSISTS['6B']
}

/**
 * 把线路主色柔化为 100% 不透明的浅明实色（用于站台与通道平涂，绝不靠降 opacity 透底，D55.4）。
 * @param {string} hex
 * @param {number} [mixWhite]
 * @returns {string}
 */
export function derivePlatformColor(hex, mixWhite = 0.54) {
  if (typeof hex !== 'string') return '#CBD5E1'
  const clean = hex.trim().replace(/^#/, '')
  let r = 148
  let g = 163
  let b = 184
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16)
    g = parseInt(clean[1] + clean[1], 16)
    b = parseInt(clean[2] + clean[2], 16)
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16)
    g = parseInt(clean.slice(2, 4), 16)
    b = parseInt(clean.slice(4, 6), 16)
  }
  if (![r, g, b].every(Number.isFinite)) return '#CBD5E1'
  const m = Math.max(0, Math.min(1, mixWhite))
  const toHex = (v) => Math.round(v + (255 - v) * m).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

/** 站体模板列表（正式界面与试验场统一口径，纯中文短名，零数字与地名杂讯） */
export const STATION_PRESETS = Object.freeze([
  { id: 'island', name: '岛式' },
  { id: 'side', name: '双侧' },
  { id: 'island-side', name: '一岛一侧' },
  { id: 'spanish', name: '西班牙' },
  { id: 'stacked-single', name: '叠岛' },
  { id: 'stacked-shayuan', name: '同台叠岛' },
  { id: 'dual-island-transfer', name: '双岛四线' },
  { id: 'cr-2p4t', name: '国铁多台' },
  { id: 'depot', name: '停车场' },
])

/**
 * 常用站体积木断面预设生成器（D55.3）。
 * 全部返回严格满足「platform 两边只能是 track」语法的 `slots[]`。
 */
export function buildSlotsFromPreset(presetId, { lineId = 'line_1', line2Id = 'line_2', level = -1, leftWidthM = 0, centerWidthM = 12, rightWidthM = 0 } = {}) {
  const mkTrack = (lid, lv = level, extra = {}) => ({ type: 'track', lineId: lid, level: lv, ...extra })
  const mkPlat = (w) => ({ type: 'platform', widthM: Math.max(1, Number(w) || 0) })

  if (presetId === 'custom-3w') {
    const out = []
    if (leftWidthM > 0) out.push(mkPlat(leftWidthM))
    out.push(mkTrack(lineId))
    if (centerWidthM > 0) out.push(mkPlat(centerWidthM))
    out.push(mkTrack(lineId))
    if (rightWidthM > 0) out.push(mkPlat(rightWidthM))
    return out
  }
  if (presetId === 'island') return [mkTrack(lineId), mkPlat(12), mkTrack(lineId)]
  if (presetId === 'side') return [mkPlat(5), mkTrack(lineId), mkTrack(lineId), mkPlat(5)]
  if (presetId === 'island-side') return [mkPlat(6), mkTrack(lineId), mkPlat(6), mkTrack(lineId)]
  if (presetId === 'spanish') return [mkPlat(5), mkTrack(lineId), mkPlat(10), mkTrack(lineId), mkPlat(5)]
  if (presetId === 'express-4t') {
    return [mkPlat(5), mkTrack(lineId), mkTrack(lineId, level, { passing: true }), mkTrack(lineId, level, { passing: true }), mkTrack(lineId), mkPlat(5)]
  }
  if (presetId === 'stacked-single') {
    const lvs = [level, level - 1]
    return [mkPlat(6), { type: 'track', lineId, stacked: true, levels: lvs }]
  }
  if (presetId === 'stacked-shayuan') {
    const lvs = [level, level - 1]
    return [
      { type: 'track', lineId, stacked: true, levels: lvs },
      mkPlat(10),
      { type: 'track', lineId: line2Id, stacked: true, levels: lvs },
    ]
  }
  if (presetId === 'dual-island-transfer') {
    return [mkTrack(lineId), mkPlat(12), mkTrack(line2Id), mkTrack(line2Id), mkPlat(12), mkTrack(lineId)]
  }
  if (presetId === 'cr-2p4t') {
    return [mkTrack(lineId, 0), mkPlat(12), mkTrack(lineId, 0, { passing: true }), mkTrack(lineId, 0, { passing: true }), mkPlat(12), mkTrack(lineId, 0)]
  }
  if (presetId === 'depot') {
    return [mkTrack(lineId, level)]
  }
  return [mkTrack(lineId), mkPlat(12), mkTrack(lineId)]
}

/**
 * 宽容检查 `StationUnit.slots[]`：保留用户拖拽中的全部槽位顺序，同时精确标出非法槽位下标，
 * 供 UI 标红提示、渲染层暂时隐藏非法叠块，直到用户摆放到合法位置。
 * @param {Array<object>} rawSlots
 * @returns {{valid:boolean, slots:Array<object>, validSlots:Array<object>, invalidIndices:Set<number>, errors:string[]}}
 */
export function inspectStationSlots(rawSlots) {
  const errors = []
  const slots = []
  const validSlots = []
  const invalidIndices = new Set()
  if (!Array.isArray(rawSlots) || !rawSlots.length) {
    return { valid: false, slots: [], validSlots: [], invalidIndices, errors: ['槽位不能为空'] }
  }

  const stackedLines = new Set()
  const nonPassingByLine = new Map()
  let stackedPlatCount = 0
  let hasTrack = false

  for (let i = 0; i < rawSlots.length; i++) {
    const s = rawSlots[i]
    if (!s || (s.type !== 'track' && s.type !== 'platform')) {
      errors.push(`槽位 #${i} 类型非法`)
      continue
    }
    const outIdx = slots.length
    if (s.type === 'platform') {
      const w = Number(s.widthM)
      if (!(w > 0)) continue
      const norm = { type: 'platform', widthM: Math.max(1, Math.min(60, w)) }
      slots.push(norm)
      const prevValid = validSlots[validSlots.length - 1]
      if (prevValid && prevValid.type === 'platform') {
        invalidIndices.add(outIdx)
        errors.push('站台不可相邻，请将多余站台拖至两条轨道之间')
      } else if (stackedLines.size > 0 && stackedPlatCount >= 1) {
        invalidIndices.add(outIdx)
        errors.push('叠岛站体仅允许单块共享站台')
      } else {
        if (stackedLines.size > 0) stackedPlatCount += 1
        validSlots.push(norm)
      }
    } else {
      hasTrack = true
      const lineId = typeof s.lineId === 'string' && s.lineId.trim() ? s.lineId.trim() : 'line_1'
      const trackExtra = {}
      if (typeof s.consist === 'string' && (s.consist === 'custom' || STATION_CONSISTS[s.consist])) {
        trackExtra.consist = s.consist
      }
      if (Number.isFinite(Number(s.lengthM)) && Number(s.lengthM) > 0) {
        trackExtra.lengthM = Math.max(20, Math.min(1200, Number(s.lengthM)))
      } else if (trackExtra.consist && trackExtra.consist !== 'custom') {
        trackExtra.lengthM = STATION_CONSISTS[trackExtra.consist].lengthM
      }
      const isPassing = s.passing === true && !s.stacked
      if (isPassing) trackExtra.passing = true
      let norm
      if (s.stacked) {
        const rawLv = Array.isArray(s.levels) && s.levels.length >= 2 ? s.levels : [Number.isFinite(Number(s.level)) ? Math.trunc(Number(s.level)) : -1, -2]
        const u = Math.trunc(Number(rawLv[0]) || -1)
        const l = Math.trunc(Number(rawLv[1]) || (u - 1))
        norm = { type: 'track', lineId, stacked: true, levels: [u, l], ...trackExtra }
      } else {
        const level = Number.isFinite(Number(s.level)) ? Math.trunc(Number(s.level)) : -1
        norm = { type: 'track', lineId, level, ...trackExtra }
      }
      slots.push(norm)

      let bad = false
      if (norm.stacked) {
        if (!stackedLines.has(lineId) && stackedLines.size >= 2) {
          bad = true
          errors.push('叠岛最多只允许 2 条叠放线路同台')
        }
      }
      if (!bad && !isPassing) {
        const prevCount = nonPassingByLine.get(lineId) ?? 0
        const addCount = norm.stacked ? 2 : 1
        if (prevCount + addCount > 2) {
          bad = true
          errors.push('同一线路最多保留 2 条非越行线，其余请设为越行线或换线')
        } else {
          nonPassingByLine.set(lineId, prevCount + addCount)
        }
      }
      if (bad) {
        invalidIndices.add(outIdx)
      } else {
        if (norm.stacked) stackedLines.add(lineId)
        validSlots.push(norm)
      }
    }
  }

  if (!hasTrack) errors.push('站体至少需要 1 条轨道槽位')
  if (stackedLines.size > 0) {
    let seenPlat = 0
    for (let i = 0; i < slots.length; i++) {
      if (invalidIndices.has(i) || slots[i].type !== 'platform') continue
      seenPlat += 1
      if (seenPlat > 1) {
        invalidIndices.add(i)
        errors.push('叠岛仅允许单块共享站台')
      }
    }
  }
  const finalValid = slots.filter((_, idx) => !invalidIndices.has(idx))
  return {
    valid: errors.length === 0 && invalidIndices.size === 0 && finalValid.length > 0,
    slots,
    validSlots: finalValid,
    invalidIndices,
    errors,
  }
}

/**
 * 严格校验 `StationUnit.slots[]`（D55.3 硬规则；兼容既有调用与单测）。
 * @param {Array<object>} rawSlots
 * @returns {{valid:boolean, slots:Array<object>, errors:string[]}}
 */
export function validateStationSlots(rawSlots) {
  const res = inspectStationSlots(rawSlots)
  return { valid: res.valid, slots: res.validSlots, errors: res.errors }
}

/**
 * 区域基础类型（第 2.4 节 C4：类型级共享 Z；z 越低越靠下；v8 D52 新增 custom 区划在最上层 -0.5）。
 * @type {Object<string, {id:string, name:string, fill:string, z:number, typeIndex:number,
 *                       fillOpacity?:number, stroke?:string, strokeWidth?:number, dash?:number[]|null}>}
 */
export const REGION_BASE_TYPES = {
  land: { id: 'land', name: '陆地', fill: '#F1F3F9', z: -3, typeIndex: 0 },
  green: { id: 'green', name: '绿地', fill: '#CAEEC7', z: -2, typeIndex: 1 },
  water: { id: 'water', name: '水域', fill: '#A1DAF3', z: -1, typeIndex: 2 },
  custom: {
    id: 'custom',
    name: '自定义区划',
    fill: '#5B8DEF',
    z: -0.5,
    typeIndex: 3,
    fillOpacity: 0.22,
    stroke: '#5B8DEF',
    strokeWidth: 2,
    dash: [8, 4],
  },
}

/** 三个基础地形地块 id 列表（顺序即 typeIndex 顺序；保留给地形工具条与统计） */
export const REGION_TYPES = ['land', 'green', 'water']

/** 全部合法地块类型（含 v8 新增的 custom 区划） */
export const ALL_REGION_TYPES = ['land', 'green', 'water', 'custom']

/**
 * 特殊用地预设（旧工程 5 个 + 本项目补齐到 12 个）。
 * `z` 从 -2.9 起每条 +0.05：都在陆地（-3）之上、道路（0）之下；`typeIndex` 决定同 z 时的稳定次序。
 * 这些预设**属于 land 类型**（`baseType: 'land'`）。
 * @type {Object<string, {id:string, name:string, fill:string, z:number, typeIndex:number}>}
 */
export const LAND_USE_PRESETS = {
  community: { id: 'community', name: '楼盘', fill: '#E4EBF2', z: -2.9, typeIndex: 3 },
  ancientTravelSpot: { id: 'ancientTravelSpot', name: '景区', fill: '#FCF3EE', z: -2.85, typeIndex: 4 },
  hospital: { id: 'hospital', name: '医院', fill: '#FEEEEC', z: -2.8, typeIndex: 5 },
  shopping: { id: 'shopping', name: '商场', fill: '#F6ECF9', z: -2.75, typeIndex: 6 },
  school: { id: 'school', name: '学校', fill: '#EAF6FB', z: -2.7, typeIndex: 7 },
  industrial: { id: 'industrial', name: '工业', fill: '#EDEDEA', z: -2.65, typeIndex: 8 },
  airport: { id: 'airport', name: '机场', fill: '#E8EAF2', z: -2.6, typeIndex: 9 },
  park: { id: 'park', name: '公园', fill: '#DFF3DA', z: -2.55, typeIndex: 10 },
  scenic: { id: 'scenic', name: '风景区', fill: '#FCF3EE', z: -2.5, typeIndex: 11 },
  university: { id: 'university', name: '高校', fill: '#EEF3FB', z: -2.45, typeIndex: 12 },
  plaza: { id: 'plaza', name: '广场', fill: '#F2F2EF', z: -2.4, typeIndex: 13 },
  cemetery: { id: 'cemetery', name: '墓园', fill: '#E7EDE7', z: -2.35, typeIndex: 14 },
}

/**
 * 查道路类别（未知 id 回落到 `secondary`）。
 * @param {string} id
 * @returns {{id:string, name:string, width:number, fill:string, stroke:string, minZoom:number,
 *            lanes:{count:number, divided:boolean, separator:number}, dividable:boolean}}
 */
export function roadCategory(id) {
  return ROAD_BY_ID.get(String(id)) ?? ROAD_BY_ID.get(DEFAULT_ROAD_CATEGORY)
}

/**
 * 某类别的缺省车道参数（拷贝，调用方可以改）。
 * @param {string} id
 * @returns {{count:number, divided:boolean, separator:number}}
 */
export function defaultLanes(id) {
  return { ...roadCategory(id).lanes }
}

/**
 * 某类别新建道路时的缺省样式（拷贝）。
 * `width` = 第一条车道宽、`step` = 每多一条车道增加多少，都是参考 px。
 * @param {string} id
 * @returns {{width:number, step:number, fill:string, stroke:string}}
 */
export function defaultStyle(id) {
  const c = roadCategory(id)
  return { width: c.width, step: c.step, fill: c.fill, stroke: c.stroke }
}

/**
 * 查铁路预设（未知 id 回落 `rail`）。
 * @param {string} id
 * @returns {{id:string, name:string, width:number, fill:string, stroke:string, dash:number[]|null}}
 */
export function railPreset(id) {
  return RAIL_PRESETS[String(id)] ?? RAIL_PRESETS.rail
}

/**
 * 该类别是否**允许**出现隔离带（= 原先的 `smartRoadAllowed`，含义在 D12 里改成"带分离的双向"）。
 * `motorway` 是 `expressway` 的同义写法，两套都认。
 * @param {string} category
 * @returns {boolean}
 */
export function canBeDivided(category) {
  const id = String(category)
  if (id === 'motorway') return true
  return !!ROAD_BY_ID.get(id)?.dividable
}

/**
 * D15.2 四档路口等级（3=expressway，2=trunk/primary，1=secondary/tertiary，0=其余）。
 * 排序与路口面取色共用此唯一来源。
 * @param {string} category
 * @returns {0|1|2|3}
 */
export function tierOfCategory(category) {
  const id = String(category ?? '')
  if (id === 'motorway') return 3
  return ROAD_BY_ID.get(id)?.tier ?? 0
}

/**
 * @deprecated 决策 D12 起语义已改为"允许带隔离带的多车道"，新代码用 {@link canBeDivided}。
 * 保留这个名字只为不打断既有调用方与测试。
 * @param {string} category
 * @returns {boolean}
 */
export function smartRoadAllowed(category) {
  return canBeDivided(category)
}

/**
 * 用地预设解析：先查特殊预设，再查基础类型；都没有则回落到 land。
 * 返回**归一后的完整规格**（旧存档缺 z / fill 时就是靠它补齐）。
 * @param {string} preset
 * @param {string} [type] 基础类型（land/green/water）
 * @returns {{id:string, name:string, fill:string, z:number, typeIndex:number, baseType:string}}
 */
export function regionSpec(preset, type) {
  const id = String(preset ?? '')
  const special = LAND_USE_PRESETS[id]
  if (special) return { ...special, baseType: 'land' }
  const base = REGION_BASE_TYPES[id] ?? REGION_BASE_TYPES[String(type ?? '')] ?? REGION_BASE_TYPES.land
  return { ...base, baseType: base.id }
}

/**
 * 目录规模（规则 4：调试 HUD / 测试用）。
 * @returns {{roads:number, rails:number, baseTypes:number, landUse:number, total:number}}
 */
export function catalogStats() {
  const roads = ROAD_CATEGORIES.length
  const rails = Object.keys(RAIL_PRESETS).length
  const baseTypes = REGION_TYPES.length
  const landUse = Object.keys(LAND_USE_PRESETS).length
  return { roads, rails, baseTypes, landUse, total: roads + rails + baseTypes + landUse }
}
