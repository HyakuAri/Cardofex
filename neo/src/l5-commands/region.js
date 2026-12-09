/**
 * l5-commands · 地块（区域）命令（E-5 定稿 §3 / §5 / §6；规范 §14）
 *
 * 命令 = **纯函数** `apply(project) → project`（第 4.4 节）：不改入参、不碰 store、不读 DOM；
 * 没有可改的东西时返回**同一个对象**，让 store 判成"无变化"、不落历史步。
 *
 * ── 数据形状（存档 v7）──────────────────────────────────────────
 * `{id, type, points, pieces, holes, fill, opacity, visible, locked, name}`；环是 stride-7
 * 节点数组、**不存闭合重复点**（n 个节点 = n 段，末段 `n-1 → 0`）。`z` 由 `type` 推。
 *
 * ── 三条铁律（都在这里守）───────────────────────────────────────
 * 1. **布尔仅限同类型**：跨类型一律拒绝（返回原 project，0 个历史步）；
 * 2. **空结果 = 删掉该区域**（一步历史可撤销；调用方负责清选区，见 §H）；
 * 3. **`holes.length === 1 + pieces.length`**：删块 / 删洞都要同步对齐（运行期命令自己守，
 *    不能指望 `migrate`）。
 *
 * ── 与工具层的分工 ──────────────────────────────────────────────
 * - 命令只改 `Project`；**选区不进历史**，所以"删环后清选区/重编号"由调用方（工具）做；
 * - `Alt`（差集）/ 合并 / 相交的模式判定在工具层，命令只落实参与运算的两个几何。
 *
 * ── 为什么手写（规则 2）──────────────────────────────────────────
 * 布尔本身用 `polygon-clipping`（`l0-geom/polygon` 已经包好）；本文件只做它不做的事：
 * 同类型守卫、空结果删除、`pieces` / `holes` 对齐、手柄回溯、环级增删改。
 */

import { insertNodeAtT, nodeCount } from '../l0-model/nodes.js'
import { idPrefix, scanProject } from '../l0-model/ids.js'
import { ALL_REGION_TYPES, REGION_BASE_TYPES } from '../l0-model/catalog.js'
import {
  difference,
  geometryToParts,
  intersection,
  removeRingPoints,
  union,
} from '../l0-geom/polygon.js'
import { curveRegionSource, curveRingSource, mergeCurveSources, restoreCurveHandles } from '../l0-geom/region-curve.js'

const STRIDE = 7

/** 布尔运算的三种（`Alt` = cut、右键菜单 = union/cut/intersect） */
export const REGION_OPS = ['union', 'cut', 'intersect']

/** 类型 z（类型级共享 Z；`land` 是兜底） */
function zOfType(type) {
  return (REGION_BASE_TYPES[type] ?? REGION_BASE_TYPES.land).z
}

/** 类型缺省填充色 */
function fillOfType(type) {
  return (REGION_BASE_TYPES[type] ?? REGION_BASE_TYPES.land).fill
}

function normalizeType(type) {
  return ALL_REGION_TYPES.includes(type) ? type : 'land'
}

/* ============================================================
 * 环的读写（`{ring, hole}` 是地址里的 k/h 两段）
 * ============================================================ */

/** 地块 → 块列表（`pieces` 可能不存在） */
export function regionBlocks(region) {
  return [region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])]
}

/**
 * 目标环的节点数组。
 * @param {object} region @param {{ring:number, hole?:number|null}} target
 * @returns {number[]|null}
 */
export function regionRingPoints(region, target) {
  const ring = Number.isInteger(target?.ring) ? target.ring : 0
  const blocks = regionBlocks(region)
  const points = blocks[ring]
  if (!Array.isArray(points)) return null
  if (target?.hole === undefined || target?.hole === null) return points
  const holes = Array.isArray(region?.holes) ? region.holes[ring] : null
  return Array.isArray(holes) && Array.isArray(holes[target.hole]) ? holes[target.hole] : null
}

function replaceRegion(project, region) {
  return { ...project, regions: (project.regions ?? []).map((item) => (item.id === region.id ? region : item)) }
}

function removeRegion(project, regionId) {
  const regions = (project.regions ?? []).filter((region) => region.id !== regionId)
  if (regions.length === (project.regions?.length ?? 0)) return project
  return { ...project, regions }
}

/**
 * 把一条环换成新节点数组；`points` 为空 = 删掉这条环。
 * `holes` 的对齐由 {@link removeRing} 保证，这里只管写。
 * @returns {object|null} 新地块（空数组 = 整块删除，返回 null 由调用方处理）
 */
function withRingPoints(region, target, points) {
  const ring = Number.isInteger(target?.ring) ? target.ring : 0
  const isHole = target?.hole !== undefined && target?.hole !== null
  if (isHole) {
    const holes = Array.isArray(region.holes) ? region.holes.slice() : []
    const list = Array.isArray(holes[ring]) ? holes[ring].slice() : []
    if (points.length) list[target.hole] = points
    else list.splice(target.hole, 1)
    holes[ring] = list
    return compactHoles({ ...region, holes })
  }
  if (ring === 0) {
    if (!points.length) {
      // 同一地块还有其它独立副块时，删主块只删这一块，由首副块晋升为主块（洞列表同步前移）
      const pieces = Array.isArray(region.pieces) ? region.pieces.slice() : []
      if (!pieces.length) return null
      const promoted = pieces.shift()
      const next = { ...region, points: promoted, pieces }
      if (Array.isArray(region.holes)) {
        const holes = region.holes.slice(1)
        if (holes.length) next.holes = holes
        else delete next.holes
      }
      return compactHoles(next)
    }
    return { ...region, points }
  }
  const pieces = Array.isArray(region.pieces) ? region.pieces.slice() : []
  const holes = Array.isArray(region.holes) ? region.holes.slice() : []
  if (points.length) pieces[ring - 1] = points
  else {
    pieces.splice(ring - 1, 1)
    holes.splice(ring, 1) // 块与它的洞列表一起走（对齐）
  }
  const next = { ...region, pieces }
  if (holes.length) next.holes = holes
  else delete next.holes
  return compactHoles(next)
}

/** 丢掉"整列都是空"的 holes / 空 pieces（`pieces` 数组本身不许留空项） */
function compactHoles(region) {
  const next = { ...region }
  if (!Array.isArray(next.pieces) || !next.pieces.length) delete next.pieces
  if (!Array.isArray(next.holes) || !next.holes.some((list) => Array.isArray(list) && list.length)) delete next.holes
  return next
}

/**
 * 删掉一整条环（`Del` / 整环简化到 <3 点）。
 * - 洞 → **填充回来**（只删那条环，动不到块）；
 * - 副块 → 删那一块（连同它的洞列表）；
 * - 主块 → 仍有副块时只删主块并由首副块晋升；已是最后一块时删整个区域。
 * @returns {{project:object, deletedRegion:boolean, removedRing:boolean}}
 */
export function deleteRegionRing(project, regionId, target) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return { project, deletedRegion: false, removedRing: false }
  const next = withRingPoints(region, target, [])
  if (!next) return { project: removeRegion(project, regionId), deletedRegion: true, removedRing: true }
  return { project: replaceRegion(project, next), deletedRegion: false, removedRing: true }
}

/* ============================================================
 * 新建
 * ============================================================ */

/** 去掉连续重复点（含首尾回绕），返回 stride 7 副本 */
function cleanRing(points) {
  const n = Math.floor((points?.length ?? 0) / STRIDE)
  const out = []
  for (let i = 0; i < n; i++) {
    const k = i * STRIDE
    const x = points[k]
    const y = points[k + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const last = out.length ? out[out.length - 1] : null
    if (last && Math.abs(last[0] - x) < 1e-9 && Math.abs(last[1] - y) < 1e-9) continue
    out.push([x, y, points[k + 2] ?? 0, points[k + 3], points[k + 4], points[k + 5], points[k + 6]])
  }
  while (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) out.pop()
    else break
  }
  return out.flat()
}

/** 把整条环的节点 z 写成类型 z（地块是类型级共享 Z，C4） */
function withZ(points, z) {
  const out = points.slice()
  for (let k = 2; k < out.length; k += STRIDE) out[k] = z
  return out
}

/**
 * 新建一块地（`Enter` 默认模式 + 没有选中地块时）。
 * @param {object} project
 * @param {{type?:string, points:number[], fill?:string, name?:string}} payload
 * @returns {{project:object, region:object|null, reason:string|null}}
 */
export function createRegion(project, payload) {
  const type = normalizeType(payload?.type)
  const z = zOfType(type)
  const points = withZ(cleanRing(payload?.points), z)
  if (nodeCount(points) < 3) return { project, region: null, reason: 'nodes<3' }
  const { max } = scanProject(project)
  const spec = REGION_BASE_TYPES[type] ?? REGION_BASE_TYPES.land
  const region = {
    id: `${idPrefix('region')}_${(max.region ?? 0) + 1}`,
    type,
    // z = 类型级共享 Z（运行期派生；存档不落盘）
    z,
    points,
    fill: typeof payload?.fill === 'string' && payload.fill ? payload.fill : fillOfType(type),
    opacity: Number.isFinite(Number(payload?.opacity)) ? Math.min(1, Math.max(0, Number(payload.opacity))) : 1,
    visible: true,
    locked: false,
    name: typeof payload?.name === 'string' ? payload.name : '',
  }
  if (type === 'custom') {
    region.fillOpacity = Number.isFinite(Number(payload?.fillOpacity))
      ? Math.min(1, Math.max(0, Number(payload.fillOpacity)))
      : (spec.fillOpacity ?? 0.22)
    region.stroke = typeof payload?.stroke === 'string' && payload.stroke ? payload.stroke : (spec.stroke ?? '#5B8DEF')
    region.strokeWidth = Number.isFinite(Number(payload?.strokeWidth))
      ? Math.max(0, Math.min(24, Number(payload.strokeWidth)))
      : (spec.strokeWidth ?? 2)
    region.dash =
      payload?.dash === null
        ? null
        : Array.isArray(payload?.dash)
          ? payload.dash.map(Number).filter((d) => Number.isFinite(d) && d > 0)
          : (spec.dash ? spec.dash.slice() : null)
    if (Array.isArray(region.dash) && !region.dash.length) region.dash = null
  }
  return { project: { ...project, regions: [...(project.regions ?? []), region] }, region, reason: null }
}

/* ============================================================
 * 布尔（并 / 差 / 交）
 * ============================================================ */

/** 草稿环 → 曲线源（草稿就是"主体"，没有洞；带手柄，布尔后能保形还原） */
function draftSource(draftPoints) {
  return curveRingSource(cleanRing(draftPoints))
}

function applyOp(op, a, b) {
  if (op === 'cut') return difference(a, b)
  if (op === 'intersect') return intersection(a, b)
  return union(a, b)
}

/**
 * 把草稿环与目标地块做一次布尔，结果写回**目标地块**（保留 id / name / type）。
 *
 * - `op`：`'union' | 'cut' | 'intersect'`（`Alt` = cut）；
 * - **同类型守卫**：`payload.type` 给了且与目标不同 → 拒绝（`reason:'type'`，0 历史步）；
 * - **空结果 → 删掉该区域**（`deletedRegion = true`）；
 * - **曲线口径**（E-5 组 1）：参与运算的是**展平后的贝塞尔**，结果按 `restoreCurveHandles`
 *   把原曲线 / 新交点的手柄保形还原（B10：鼓包不再被弦切掉）；
 * - 洞与副块由 `geometryToParts` 对齐。
 *
 * @param {object} project @param {string} regionId @param {number[]} draftPoints
 * @param {'union'|'cut'|'intersect'} op @param {{type?:string}} [options]
 * @returns {{project:object, ok:boolean, reason:string|null, deletedRegion:boolean,
 *            stats:{rings:number, nodes:number, curves:number, corners:number}|null}}
 */
export function booleanRegion(project, regionId, draftPoints, op, options = {}) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return { project, ok: false, reason: 'missing', deletedRegion: false, stats: null }
  const wanted = options.type ? normalizeType(options.type) : region.type
  if (wanted !== region.type) {
    return { project, ok: false, reason: 'type', deletedRegion: false, stats: null }
  }
  const target = curveRegionSource(region)
  const draft = draftSource(draftPoints)
  if (!draft.geometry.length) return { project, ok: false, reason: 'nodes<3', deletedRegion: false, stats: null }

  const result = applyOp(op, target.geometry, draft.geometry)
  if (!result.length) {
    return { project: removeRegion(project, regionId), ok: true, reason: 'empty', deletedRegion: true, stats: null }
  }

  const z = Number.isFinite(region.z) ? region.z : zOfType(region.type)
  const parts = geometryToParts(result, { z })
  if (!parts.points?.length) {
    return { project: removeRegion(project, regionId), ok: true, reason: 'empty', deletedRegion: true, stats: null }
  }
  const restored = restoreCurveHandles(parts, mergeCurveSources([target, draft]))

  const next = { ...region, points: restored.parts.points }
  if (restored.parts.pieces?.length) next.pieces = restored.parts.pieces
  else delete next.pieces
  if (restored.parts.holes) next.holes = restored.parts.holes
  else delete next.holes

  return { project: replaceRegion(project, next), ok: true, reason: null, deletedRegion: false, stats: restored.stats }
}

/**
 * 多选布尔（右键菜单「合并 / 相减 / 相交」）：主体 = **第一个选中**。
 * 仅当全部同类型；参与运算的地块在成功后**从 project 里删掉**（结果并进主体）。
 * 几何口径与 {@link booleanRegion} 相同（展平曲线 + 手柄保形还原）。
 *
 * @param {object} project @param {string[]} regionIds @param {'union'|'cut'|'intersect'} op
 * @returns {{project:object, ok:boolean, reason:string|null, deletedRegion:boolean}}
 */
export function booleanRegions(project, regionIds, op) {
  const ids = []
  for (const id of regionIds ?? []) if (id && !ids.includes(id)) ids.push(id)
  if (ids.length < 2) return { project, ok: false, reason: 'count', deletedRegion: false }
  const regions = ids.map((id) => (project.regions ?? []).find((item) => item?.id === id) ?? null)
  if (regions.some((region) => !region)) return { project, ok: false, reason: 'missing', deletedRegion: false }
  const type = regions[0].type
  if (regions.some((region) => region.type !== type)) {
    return { project, ok: false, reason: 'type', deletedRegion: false }
  }

  const [subject, ...rest] = regions
  const z = Number.isFinite(subject.z) ? subject.z : zOfType(subject.type)
  const sources = regions.map((region) => curveRegionSource(region))
  let result = sources[0].geometry
  for (let i = 1; i < sources.length; i++) result = applyOp(op, result, sources[i].geometry)
  if (!result.length) {
    let out = project
    for (const id of ids) out = removeRegion(out, id)
    return { project: out, ok: true, reason: 'empty', deletedRegion: true }
  }
  const parts = geometryToParts(result, { z })
  if (!parts.points?.length) {
    let out = project
    for (const id of ids) out = removeRegion(out, id)
    return { project: out, ok: true, reason: 'empty', deletedRegion: true }
  }
  const restored = restoreCurveHandles(parts, mergeCurveSources(sources))
  const next = { ...subject, points: restored.parts.points }
  if (restored.parts.pieces?.length) next.pieces = restored.parts.pieces
  else delete next.pieces
  if (restored.parts.holes) next.holes = restored.parts.holes
  else delete next.holes

  let out = replaceRegion(project, next)
  for (const other of rest) out = removeRegion(out, other.id)
  return { project: out, ok: true, reason: null, deletedRegion: false }
}

/* ============================================================
 * 合法化落库（E-5 组 2 / D48：同步纯函数、只 1 步）
 * ============================================================ */

/**
 * 把原地块的 **块/洞整份换掉**（合法化专用：`l0-geom/region-legal.js` 算出 `parts` 之后写回）。
 *
 * 为什么是独立命令、而不是"再来一次布尔"：合法化要改的是**同一条记录的块/洞结构**
 * （主块 + 副块 + 洞），布尔会重算面积与 id 语义；这里只换几何。
 * 同步、纯函数、1 步历史 —— 于是 `Ctrl+Z` 先回"麻花"、再回操作前（D48 的历史口径）。
 *
 * `parts` 里没给的字段会被**删掉**（不是留着旧值）：合法化可能把洞变成缺口、
 * 把副块并进主块，旧的 `pieces` / `holes` 必须跟着走。
 *
 * @param {object} project @param {string} regionId
 * @param {{points:number[], pieces?:number[][], holes?:number[][][]}} parts
 * @returns {object} 新 project（找不到地块 / 数据不合法时返回原对象 = 0 步历史）
 */
export function replaceRegionParts(project, regionId, parts) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return project
  if (!Array.isArray(parts?.points) || parts.points.length < 3 * STRIDE) return project
  const next = { ...region, points: parts.points }
  if (Array.isArray(parts.pieces) && parts.pieces.length) next.pieces = parts.pieces
  else delete next.pieces
  const hasHoles = Array.isArray(parts.holes) && parts.holes.some((list) => Array.isArray(list) && list.length)
  if (hasHoles) next.holes = parts.holes
  else delete next.holes
  return replaceRegion(project, next)
}

/* ============================================================
 * 环上的点级编辑（删点 / 删边 / 简化 / 插点 / 手柄 / 点型）
 * ============================================================ */

/**
 * 删点（`Del` / 删边 = 删掉边的**后一个端点** / **简化 = 删光标那一个点**，D36）。
 * 「简化」不是一个独立算法：地块的简化就是**删一个环上的点**（一次一个、不看误差），
 * 所以命令层只有这一个原语，菜单里的「简化」直接调 `removeRegionPoints(id, target, [index])`。
 * 环 < 3 点 → 整条环消失（`removedRing = true`）。
 *
 * @param {object} project @param {string} regionId @param {{ring:number, hole?:number|null}} target
 * @param {Iterable<number>} indices
 * @returns {{project:object, ok:boolean, removedRing:boolean, deletedRegion:boolean, removed:number}}
 */
export function removeRegionPoints(project, regionId, target, indices) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return { project, ok: false, removedRing: false, deletedRegion: false, removed: 0, clamped: 0 }
  const points = regionRingPoints(region, target)
  if (!Array.isArray(points)) return { project, ok: false, removedRing: false, deletedRegion: false, removed: 0, clamped: 0 }
  const result = removeRingPoints(points, indices)
  if (!result.removed) return { project, ok: false, removedRing: false, deletedRegion: false, removed: 0, clamped: 0 }
  if (result.collapsed) {
    const next = deleteRegionRing(project, regionId, target)
    return {
      project: next.project,
      ok: true,
      removedRing: true,
      deletedRegion: next.deletedRegion,
      removed: result.removed,
      clamped: 0,
    }
  }
  const next = withRingPoints(region, target, result.points)
  if (!next) {
    return { project: removeRegion(project, regionId), ok: true, removedRing: true, deletedRegion: true, removed: result.removed, clamped: 0 }
  }
  return {
    project: replaceRegion(project, next),
    ok: true,
    removedRing: false,
    deletedRegion: false,
    removed: result.removed,
    clamped: result.clamped ?? 0,
  }
}

/**
 * 在环的第 `segment` 段插一个点（保形：de Casteljau 切开，四侧手柄一起更新）。
 * 环恒闭合，所以末段 `n-1 → 0` 也支持（新点追加为第 n 个，既有下标不动）。
 * @returns {{project:object, ok:boolean, index:number}}
 */
export function insertRegionPoint(project, regionId, target, segment, t) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return { project, ok: false, index: -1 }
  const points = regionRingPoints(region, target)
  if (!Array.isArray(points)) return { project, ok: false, index: -1 }
  const inserted = insertNodeAtT(points, [], segment, t, { closed: true, preciseHandles: true })
  if (!inserted) return { project, ok: false, index: -1 }
  const next = withRingPoints(region, target, inserted.points)
  if (!next) return { project, ok: false, index: -1 }
  return { project: replaceRegion(project, next), ok: true, index: inserted.index }
}

/**
 * 写环上一个点的手柄（缺哪侧保留原值；没变化返回原 project）。
 * @param {object} project @param {string} regionId @param {{ring:number, hole?:number|null}} target
 * @param {number} index @param {{ix?:number, iy?:number, ox?:number, oy?:number}} handles
 */
export function setRegionNodeHandles(project, regionId, target, index, handles) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return project
  const points = regionRingPoints(region, target)
  if (!Array.isArray(points) || !Number.isInteger(index) || index < 0 || index >= nodeCount(points)) return project
  const next = points.slice()
  const k = index * STRIDE
  let changed = false
  const set = (offset, value) => {
    if (!Number.isFinite(value) || next[k + offset] === value) return
    next[k + offset] = value
    changed = true
  }
  set(3, handles?.ix)
  set(4, handles?.iy)
  set(5, handles?.ox)
  set(6, handles?.oy)
  if (!changed) return project
  const replaced = withRingPoints(region, target, next)
  return replaced ? replaceRegion(project, replaced) : project
}

/**
 * 切点型（环恒闭合，两侧邻居一定有）：`smooth` 按前后邻居弦向 ÷3 造把手；`corner` 归零。
 * 幂等口径与道路的 `setNodeType` 完全一致（D24.2：已经是平滑点/角点就不动）。
 */
export function setRegionNodeType(project, regionId, target, index, type) {
  const region = (project.regions ?? []).find((item) => item?.id === regionId)
  if (!region) return project
  const points = regionRingPoints(region, target)
  if (!Array.isArray(points)) return project
  const n = nodeCount(points)
  if (!Number.isInteger(index) || index < 0 || index >= n) return project
  const k = index * STRIDE
  const x = points[k]
  const y = points[k + 1]
  const ix = points[k + 3]
  const iy = points[k + 4]
  const ox = points[k + 5]
  const oy = points[k + 6]

  if (type !== 'smooth') {
    const alreadyCorner = Math.abs(ix - x) < 1e-9 && Math.abs(iy - y) < 1e-9 && Math.abs(ox - x) < 1e-9 && Math.abs(oy - y) < 1e-9
    return alreadyCorner ? project : setRegionNodeHandles(project, regionId, target, index, { ix: x, iy: y, ox: x, oy: y })
  }

  const vin = { x: ix - x, y: iy - y }
  const vout = { x: ox - x, y: oy - y }
  const lin = Math.hypot(vin.x, vin.y)
  const lout = Math.hypot(vout.x, vout.y)
  if (lin > 1e-9 && lout > 1e-9) {
    const cross = (vin.x * vout.y - vin.y * vout.x) / (lin * lout)
    const dot = (vin.x * vout.x + vin.y * vout.y) / (lin * lout)
    if (Math.abs(cross) < 1e-6 && dot < -1e-6) return project
  }

  const prev = ((index - 1 + n) % n) * STRIDE
  const next = ((index + 1) % n) * STRIDE
  const dx = points[next] - points[prev]
  const dy = points[next + 1] - points[prev + 1]
  const len = Math.hypot(dx, dy)
  if (!(len > 0)) return project
  const ux = dx / len
  const uy = dy / len
  const pa = Math.hypot(x - points[prev], y - points[prev + 1]) / 3
  const pb = Math.hypot(points[next] - x, points[next + 1] - y) / 3
  return setRegionNodeHandles(project, regionId, target, index, {
    ix: x - ux * pa,
    iy: y - uy * pa,
    ox: x + ux * pb,
    oy: y + uy * pb,
  })
}

/* ============================================================
 * 命令对象（装配层注入给工具）
 * ============================================================ */

export function createRegionCommand(payload) {
  return {
    id: 'region.create',
    label: `新建地块（${payload?.type ?? 'land'}）`,
    apply: (project) => createRegion(project, payload).project,
  }
}

export function booleanRegionCommand(regionId, points, op, options) {
  return {
    id: `region.${op}`,
    label: op === 'cut' ? '挖掉一块' : op === 'intersect' ? '取交集' : '并入地块',
    apply: (project) => booleanRegion(project, regionId, points, op, options).project,
  }
}

export function booleanRegionsCommand(regionIds, op) {
  return {
    id: `region.batch-${op}`,
    label: `地块${op === 'cut' ? '相减' : op === 'intersect' ? '相交' : '合并'}`,
    apply: (project) => booleanRegions(project, regionIds, op).project,
  }
}

export function replaceRegionPartsCommand(regionId, parts) {
  return {
    id: 'region.replace-parts',
    label: '修正自交形状',
    apply: (project) => replaceRegionParts(project, regionId, parts),
  }
}

export function deleteRegionRingCommand(regionId, target) {
  return {
    id: 'region.delete-ring',
    label: '删除环',
    apply: (project) => deleteRegionRing(project, regionId, target).project,
  }
}

export function removeRegionPointsCommand(regionId, target, indices) {
  const cmd = {
    id: 'region.remove-points',
    label: `删点（${[...indices].length}）`,
    result: null,
    apply(project) {
      const outcome = removeRegionPoints(project, regionId, target, indices)
      cmd.result = {
        ok: outcome.ok,
        removed: outcome.removed,
        removedRing: outcome.removedRing,
        deletedRegion: outcome.deletedRegion,
        clamped: outcome.clamped,
      }
      return outcome.project
    },
  }
  return cmd
}

export function insertRegionPointCommand(regionId, target, segment, t) {
  return {
    id: 'region.insert-point',
    label: '插点',
    apply: (project) => insertRegionPoint(project, regionId, target, segment, t).project,
  }
}

export function setRegionNodeHandlesCommand(regionId, target, index, handles) {
  return {
    id: 'region.set-handles',
    label: '拖手柄',
    apply: (project) => setRegionNodeHandles(project, regionId, target, index, handles),
  }
}

export function setRegionNodeTypeCommand(regionId, target, index, type) {
  return {
    id: 'region.set-node-type',
    label: type === 'smooth' ? '平滑' : '角点',
    apply: (project) => setRegionNodeType(project, regionId, target, index, type),
  }
}
