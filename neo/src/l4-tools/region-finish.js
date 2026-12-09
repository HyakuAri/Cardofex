/**
 * l4-tools · 地块工具的**收尾 / 布尔 / 合法化闸门**（从 `region.js` 拆出，守住 600 行上限）
 *
 * ── 为什么单独一个文件（HANDOFF 约定）─────────────────────────────
 * `region.js` 曾达 699 行（距 700 硬上限仅 1 行）。草稿手势状态机（点 / 手柄 / 弧 / 锁定）
 * 留在 `region.js`，而"按下 Enter 之后怎么落库"（恒闭合去重 / 默认并入 vs Alt 差集 /
 * 布尔前合法化闸门 / B8 伴随变化提示）是纯提交逻辑，拆出来两边都 ≤550 行。
 *
 * ── B8 伴随项提示口径（D40 + 2026-12-06 用户确认）───────────────────
 * 布尔之后维持"面积最大 = 主块 `k0`"，不改变 `geometryToParts` 的面积排序，
 * 但当**主块按面积易位**或**洞与边界相接并成缺口**时，在状态栏明确说一句（不静默）。
 */

import { nodeCount } from '../l0-model/nodes.js'
import { geometryArea, intersection, pointInRing, ringRepresentative } from '../l0-geom/polygon.js'
import { detectRegionIllegal } from '../l0-geom/region-legal.js'
import { curveRegionSource, curveRingSource, flattenCurvedRing } from '../l0-geom/region-curve.js'

/** "相交面积 > 0" 的门槛（km²，定稿 §6） */
const AREA_EPS = 1e-9

const TYPE_LABEL = { land: '陆地', green: '绿地', water: '水域', custom: '自定义区划' }

function countHoles(region) {
  let total = 0
  for (const list of region?.holes ?? []) total += Array.isArray(list) ? list.length : 0
  return total
}

function flatPairsOf(points) {
  const flat = flattenCurvedRing(points).ring
  if (flat.length < 3) return []
  const pairs = flat.map((pt) => [pt.x, pt.y])
  pairs.push([pairs[0][0], pairs[0][1]])
  return pairs
}

/** 检测布尔后"原主块是否按面积降成了副块"（D40 提示用） */
function mainBlockSwapped(before, after) {
  if (!before?.points || !after?.points || !Array.isArray(after.pieces) || !after.pieces.length) return false
  const oldFlat = flatPairsOf(before.points)
  if (oldFlat.length < 4) return false
  const rep = ringRepresentative(oldFlat)
  const inNewMain = pointInRing(flatPairsOf(after.points), rep.x, rep.y)
  if (inNewMain) return false
  return after.pieces.some((piece) => pointInRing(flatPairsOf(piece), rep.x, rep.y))
}

/** 对比布尔前后，给出 B8 伴随变化的非静默提示尾巴 */
export function booleanCompanionNote(before, after) {
  if (!before || !after) return ''
  const notes = []
  if (countHoles(after) < countHoles(before)) notes.push('洞已并入边界成缺口')
  if (mainBlockSwapped(before, after)) notes.push('主块已按面积切换')
  return notes.length ? `（${notes.join('，')}）` : ''
}

/** 草稿与目标地块的包围盒有没有重叠（只看节点坐标；粗筛，用来决定"要不要先修目标"） */
function boxesOverlap(region, points) {
  const bboxOf = (rings) => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const ring of rings) {
      if (!Array.isArray(ring)) continue
      const count = nodeCount(ring)
      for (let i = 0; i < count; i++) {
        const x = ring[i * 7]
        const y = ring[i * 7 + 1]
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    return minX === Infinity ? null : { minX, minY, maxX, maxY }
  }
  const a = bboxOf([points])
  const b = bboxOf([region?.points, ...(Array.isArray(region?.pieces) ? region.pieces : [])])
  if (!a || !b) return false
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

/**
 * 创建地块收尾控制器。
 * @param {{
 *   ctx: object,
 *   commands: {createRegion:Function, booleanRegion:Function},
 *   state: () => object,
 *   view: () => object,
 *   snapRadius: number,
 *   getDraft: () => object|null,
 *   getPaintType: () => string,
 *   getLastModifiers: () => object,
 *   selectedRegion: () => object|null,
 *   setHint: (text:string) => void,
 *   resetDraft: () => void,
 *   onOverlayChange: () => void,
 * }} env
 */
export function createRegionFinisher(env) {
  const {
    ctx,
    commands,
    state,
    view,
    snapRadius,
    getDraft,
    getPaintType,
    getBooleanMode,
    getCustomStyle,
    getLastModifiers,
    selectedRegion,
    setHint,
    resetDraft,
    onOverlayChange,
  } = env

  /** 草稿 → 去掉"末点吸回起点"的重复点 */
  function closedRingPoints(modifiers) {
    const draft = getDraft()
    let points = draft?.points.slice() ?? []
    const n = nodeCount(points)
    if (n >= 3 && !modifiers.ctrl) {
      const first = { x: points[0], y: points[1] }
      const last = { x: points[(n - 1) * 7], y: points[(n - 1) * 7 + 1] }
      const dist = Math.hypot(last.x - first.x, last.y - first.y) * view().scale
      if (state().snap !== false && dist <= snapRadius) points = points.slice(0, (n - 1) * 7)
    }
    return points
  }

  function intersectionAreaWith(target, points) {
    if (!target) return 0
    return geometryArea(intersection(curveRegionSource(target).geometry, curveRingSource(points).geometry))
  }

  /** 落库后把选区换成结果（A3：提交后选结果） */
  function selectRegion(id) {
    const project = state().project
    if (!id || !(project.regions ?? []).some((region) => region.id === id)) return
    ctx.setSelection({ level: 'feature', entries: [{ kind: 'region', id, type: 'feature' }], active: { kind: 'region', id, type: 'feature' } })
  }

  /**
   * 布尔前的闸门（E-5 组 2 / D45）：目标地块非法 → 让 `ctx.settle` 先拆块，这次不提交。
   * @returns {boolean} `true` = 已拦下（草稿保留，拆完再按 Enter）
   */
  function repairGate(target) {
    if (!target) return false
    let check = null
    try {
      check = detectRegionIllegal(target)
    } catch {
      check = null
    }
    if (!check?.illegal) return false
    const settle = ctx.settle
    if (settle && typeof settle.settleNow === 'function') {
      void settle.settleNow([target.id])
      setHint('目标地块形状非法（自交 / 洞越界），已自动拆块 —— 再按一次 Enter')
    } else {
      setHint('目标地块形状非法（自交 / 洞越界），不能参与布尔')
    }
    onOverlayChange()
    return true
  }

  function commitCreate(points, note) {
    const paintType = getPaintType()
    const before = new Set((state().project.regions ?? []).map((region) => region.id))
    const custom = paintType === 'custom' && typeof getCustomStyle === 'function' ? getCustomStyle() : null
    ctx.dispatch(commands.createRegion(custom ? { type: paintType, points, ...custom } : { type: paintType, points }))
    const after = state().project.regions ?? []
    const created = after.find((region) => !before.has(region.id)) ?? null
    resetDraft()
    setHint(note ?? `已新建地块（${TYPE_LABEL[paintType]}，${nodeCount(points)} 点）`)
    if (created) selectRegion(created.id)
    onOverlayChange()
  }

  function commitBoolean(target, points, op) {
    if (repairGate(target)) return false
    const paintType = getPaintType()
    ctx.dispatch(commands.booleanRegion(target.id, points, op, { type: paintType }))
    const after = (state().project.regions ?? []).find((region) => region.id === target.id) ?? null
    resetDraft()
    if (!after) {
      setHint(op === 'cut' ? '已清空地块' : '结果为空，已移除地块')
      ctx.setSelection({ level: 'feature', entries: [], active: null })
    } else {
      const note = booleanCompanionNote(target, after)
      setHint((op === 'cut' ? '已挖掉一块' : '已并入目标地块') + note)
      selectRegion(target.id)
    }
    onOverlayChange()
    return true
  }

  /**
   * `Enter`：提交一块地（恒闭合）。
   * @param {{alt?:boolean, shift?:boolean, ctrl?:boolean}} [modifiers]
   * @returns {boolean} 是否落库
   */
  function finish(modifiers = getLastModifiers()) {
    const draft = getDraft()
    if (!draft) return false
    const paintType = getPaintType()
    const points = closedRingPoints(modifiers)
    const n = nodeCount(points)
    if (n < 3) {
      setHint('地块至少要 3 个点')
      draft.points = points
      onOverlayChange()
      return false
    }

    const target = selectedRegion()
    if (target && boxesOverlap(target, points) && repairGate(target)) return false
    const mode = typeof getBooleanMode === 'function' ? getBooleanMode() : 'auto'
    const alt = !!modifiers.alt || mode === 'cut'
    if (alt && !target) {
      commitCreate(points, modifiers.alt ? '无目标地块，Alt 无效，已新建' : '无目标地块，已新建')
      return true
    }
    if (alt) {
      if (target.type !== paintType) {
        setHint(`跨类型不能相减（目标 ${TYPE_LABEL[target.type]}，画笔 ${TYPE_LABEL[paintType]}）`)
        draft.points = points
        onOverlayChange()
        return false
      }
      return commitBoolean(target, points, 'cut')
    }
    if (mode === 'intersect') {
      if (!target) {
        commitCreate(points, '无目标地块，已新建')
        return true
      }
      if (target.type !== paintType) {
        setHint(`跨类型不能相交（目标 ${TYPE_LABEL[target.type]}，画笔 ${TYPE_LABEL[paintType]}）`)
        draft.points = points
        onOverlayChange()
        return false
      }
      return commitBoolean(target, points, 'intersect')
    }

    let note = null
    if (target) {
      note = target.type !== paintType ? '类型不同 → 已新建' : '没有可并入的重叠（只贴边）→ 已新建'
      if (target.type === paintType) {
        const overlap = intersectionAreaWith(target, points)
        const draftArea = geometryArea(curveRingSource(points).geometry)
        const fullyInside = overlap > AREA_EPS && overlap >= draftArea - AREA_EPS
        if (overlap > AREA_EPS && !fullyInside) return commitBoolean(target, points, 'union')
        if (fullyInside) note = '完全在选中地块内部 → 已新建'
      }
    }
    commitCreate(points, note)
    return true
  }

  return { finish, commitCreate, commitBoolean, repairGate }
}
