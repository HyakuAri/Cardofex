/**
 * l5-commands · 地块样式与类型编辑命令（v8 · D52：`custom` 区划描边 / 虚线 / 填充透明度）
 *
 * 独立拆出以守住 `region.js` ≤ 600 行（规则 5）。
 * - 切换 `type` 时自动重算类型级 `z` 并同步全部主块 / 副块 / 洞环节点 z；
 * - 切到 `custom` 时补全缺省描边 / 虚线 / 填充透明度；切回 `land / green / water` 时清除描边字段；
 * - 无实际变更时返回原 `project` 引用（不落空历史步）。
 */

import { ALL_REGION_TYPES, REGION_BASE_TYPES } from '../l0-model/catalog.js'

const STRIDE = 7

function syncZ(points, z) {
  if (!Array.isArray(points)) return points
  const out = points.slice()
  for (let k = 2; k < out.length; k += STRIDE) out[k] = z
  return out
}

function sameDash(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b)) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-9) return false
  return true
}

function cleanDash(raw) {
  if (raw === null) return null
  if (!Array.isArray(raw)) return null
  const arr = raw.map(Number).filter((d) => Number.isFinite(d) && d > 0)
  return arr.length ? arr : null
}

/**
 * 更新地块样式或类型（纯函数）。
 * @param {object} project
 * @param {string} regionId
 * @param {{
 *   type?: 'land'|'green'|'water'|'custom',
 *   fill?: string,
 *   opacity?: number,
 *   fillOpacity?: number,
 *   stroke?: string,
 *   strokeWidth?: number,
 *   dash?: number[]|null,
 *   name?: string,
 * }} patch
 */
export function updateRegionStyle(project, regionId, patch) {
  if (!patch || typeof patch !== 'object') return project
  const regions = Array.isArray(project?.regions) ? project.regions : []
  const idx = regions.findIndex((r) => r?.id === regionId)
  if (idx < 0) return project
  const prev = regions[idx]
  const next = { ...prev }
  let changed = false

  if (typeof patch.type === 'string' && ALL_REGION_TYPES.includes(patch.type) && patch.type !== prev.type) {
    const spec = REGION_BASE_TYPES[patch.type]
    next.type = spec.id
    next.z = spec.z
    next.points = syncZ(prev.points, spec.z)
    if (Array.isArray(prev.pieces)) next.pieces = prev.pieces.map((p) => syncZ(p, spec.z))
    if (Array.isArray(prev.holes)) next.holes = prev.holes.map((hs) => hs.map((h) => syncZ(h, spec.z)))
    if (patch.fill === undefined) next.fill = spec.fill
    if (spec.id === 'custom') {
      next.fillOpacity = spec.fillOpacity ?? 0.22
      next.stroke = spec.stroke ?? '#5B8DEF'
      next.strokeWidth = spec.strokeWidth ?? 2
      next.dash = Array.isArray(spec.dash) ? spec.dash.slice() : null
    } else {
      delete next.fillOpacity
      delete next.stroke
      delete next.strokeWidth
      delete next.dash
    }
    changed = true
  }

  if (typeof patch.fill === 'string' && patch.fill.trim()) {
    const val = patch.fill.trim()
    if (val !== next.fill && (next.type === 'custom' || val !== 'none')) {
      next.fill = val
      changed = true
    }
  }

  if (patch.opacity !== undefined && Number.isFinite(Number(patch.opacity))) {
    const val = Math.min(1, Math.max(0, Number(patch.opacity)))
    if (Math.abs(val - (next.opacity ?? 1)) > 1e-9) {
      next.opacity = val
      changed = true
    }
  }

  if (typeof patch.name === 'string' && patch.name !== (next.name ?? '')) {
    next.name = patch.name
    changed = true
  }

  if (next.type === 'custom') {
    if (patch.fillOpacity !== undefined && Number.isFinite(Number(patch.fillOpacity))) {
      const val = Math.min(1, Math.max(0, Number(patch.fillOpacity)))
      if (Math.abs(val - (next.fillOpacity ?? 0.22)) > 1e-9) {
        next.fillOpacity = val
        changed = true
      }
    }
    if (typeof patch.stroke === 'string' && patch.stroke.trim()) {
      const val = patch.stroke.trim()
      if (val !== next.stroke) {
        next.stroke = val
        changed = true
      }
    }
    if (patch.strokeWidth !== undefined && Number.isFinite(Number(patch.strokeWidth))) {
      const val = Math.max(0, Math.min(24, Number(patch.strokeWidth)))
      if (Math.abs(val - (next.strokeWidth ?? 2)) > 1e-9) {
        next.strokeWidth = val
        changed = true
      }
    }
    if (patch.dash !== undefined) {
      const val = cleanDash(patch.dash)
      if (!sameDash(val, next.dash ?? null)) {
        next.dash = val
        changed = true
      }
    }
  }

  if (!changed) return project
  const out = regions.slice()
  out[idx] = next
  return { ...project, regions: out }
}

export function updateRegionStyleCommand(regionId, patch) {
  return {
    id: 'region.update-style',
    label: '修改地块样式',
    apply: (project) => updateRegionStyle(project, regionId, patch),
  }
}
