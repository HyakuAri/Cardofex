/**
 * l5-commands · 图层显隐（visible）与锁定（locked）命令
 *
 * 严格区分「可见性（画布是否绘制与命中）」与「锁定（可见但不可选中与编辑）」：
 * - 单要素级：`setFeatureVisibilityCommand` / `setFeatureLockedCommand`
 * - 类别级（道路 / 地块 / 铁路 / 兴趣点 / 文字）：`setCategoryVisibilityCommand` / `setCategoryLockedCommand`
 *
 * 纯函数：无变更时返回原 `project` 引用，不落空历史步。
 */

const ARRAY_BY_KIND = Object.freeze({
  basemap: 'basemaps',
  road: 'roads',
  region: 'regions',
  rail: 'rails',
  station: 'stations',
  poi: 'pois',
  text: 'texts',
})

function updateItemFlag(project, kind, id, flag, value) {
  const key = ARRAY_BY_KIND[kind]
  if (!key || !project || !Array.isArray(project[key])) return project
  const list = project[key]
  const idx = list.findIndex((item) => item?.id === id)
  if (idx < 0) return project
  const cur = list[idx]
  const prev = flag === 'visible' ? cur.visible !== false : cur.locked === true
  const nextVal = Boolean(value)
  if (prev === nextVal) return project
  const copy = list.slice()
  copy[idx] = { ...cur, [flag]: nextVal }
  return { ...project, [key]: copy }
}

function updateCategoryFlag(project, kind, flag, value) {
  const key = ARRAY_BY_KIND[kind]
  if (!key || !project || !Array.isArray(project[key]) || !project[key].length) return project
  const nextVal = Boolean(value)
  let changed = false
  const copy = project[key].map((item) => {
    if (!item) return item
    const prev = flag === 'visible' ? item.visible !== false : item.locked === true
    if (prev === nextVal) return item
    changed = true
    return { ...item, [flag]: nextVal }
  })
  return changed ? { ...project, [key]: copy } : project
}

export function setFeatureVisibility(project, kind, id, visible) {
  return updateItemFlag(project, kind, id, 'visible', visible)
}

export function setFeatureLocked(project, kind, id, locked) {
  return updateItemFlag(project, kind, id, 'locked', locked)
}

export function setCategoryVisibility(project, kind, visible) {
  return updateCategoryFlag(project, kind, 'visible', visible)
}

export function setCategoryLocked(project, kind, locked) {
  return updateCategoryFlag(project, kind, 'locked', locked)
}

export function setFeatureVisibilityCommand(kind, id, visible) {
  return {
    id: 'layer.feature-visible',
    label: visible ? '显示要素' : '隐藏要素',
    apply: (project) => setFeatureVisibility(project, kind, id, visible),
  }
}

export function setFeatureLockedCommand(kind, id, locked) {
  return {
    id: 'layer.feature-locked',
    label: locked ? '锁定要素' : '解锁要素',
    apply: (project) => setFeatureLocked(project, kind, id, locked),
  }
}

export function setCategoryVisibilityCommand(kind, visible) {
  return {
    id: 'layer.category-visible',
    label: visible ? '显示图层' : '隐藏图层',
    apply: (project) => setCategoryVisibility(project, kind, visible),
  }
}

export function setCategoryLockedCommand(kind, locked) {
  return {
    id: 'layer.category-locked',
    label: locked ? '锁定图层' : '解锁图层',
    apply: (project) => setCategoryLocked(project, kind, locked),
  }
}
