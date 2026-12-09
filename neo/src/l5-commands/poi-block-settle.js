/**
 * l5-commands · 街区自动填充 POI（`area.mode === 'block'`）动态围合检测与防泄露退化
 *
 * ── 行为口径 ──────────────────────────────────────────────────────
 * 1. 只处理 `poi.area?.mode === 'block'` 的街区自动填充 POI；手绘范围（`'draw'`）与纯点 POI 不受影响；
 * 2. 只要道路几何发生变化，或某 `block` POI 被新增/移动，即以大头针当前坐标 `(poi.x, poi.y)`
 *    重新运行 `traceRoadBlockAt(project.roads, { x: poi.x, y: poi.y })`：
 *    - 依然闭合 → 自动贴合更新后的街区轮廓（保留大头针坐标不乱跑）；
 *    - 街道断头/缺边发生泄露 → 清空 `area.points`（设为 `null`），仅留大头针本身，
 *      同时保留 `area.mode = 'block'` 身份，后续封口或拖入闭合街区可自动恢复填充；
 * 3. 与触发它的命令合并在同一次历史快照内（1 步 `Ctrl+Z` 同步还原道路与填充块）。
 */

import { traceRoadBlockAt } from '../l0-geom/block-trace.js'

function pointsEqual(a, b) {
  if (a === b) return true
  if (!Array.isArray(a) || !Array.isArray(b)) return false
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (Math.abs((Number(a[i]) || 0) - (Number(b[i]) || 0)) > 1e-6) return false
  }
  return true
}

function hasBlockPoi(project) {
  return Array.isArray(project?.pois) && project.pois.some((p) => p?.area?.mode === 'block')
}

function blockPoiPositionsChanged(before, after) {
  const prevMap = new Map()
  for (const p of before?.pois ?? []) {
    if (p?.id && p.area?.mode === 'block') prevMap.set(p.id, p)
  }
  for (const p of after?.pois ?? []) {
    if (!p?.id || p.area?.mode !== 'block') continue
    const old = prevMap.get(p.id)
    if (!old) return true
    if (old.x !== p.x || old.y !== p.y) return true
  }
  return false
}

function roadsChanged(before, after) {
  if (before?.roads === after?.roads) return false
  const prev = Array.isArray(before?.roads) ? before.roads : []
  const next = Array.isArray(after?.roads) ? after.roads : []
  if (prev.length !== next.length) return true
  for (let i = 0; i < next.length; i++) {
    if (prev[i] !== next[i]) return true
  }
  return false
}

/**
 * 纯函数：以每个 `area.mode === 'block'` 的 POI 当前大头针坐标重测道路围合。
 * @param {object} project
 * @param {{poiIds?:Set<string>|null}} [options]
 * @returns {{project:object, updated:number, leaked:number, restored:number}}
 */
export function settleBlockPois(project, options = {}) {
  const pois = Array.isArray(project?.pois) ? project.pois : []
  if (!pois.length || !hasBlockPoi(project)) {
    return { project, updated: 0, leaked: 0, restored: 0 }
  }
  const targetIds = options.poiIds instanceof Set ? options.poiIds : null
  const roads = Array.isArray(project?.roads) ? project.roads : []

  let changed = false
  let updated = 0
  let leaked = 0
  let restored = 0

  const nextPois = pois.map((poi) => {
    if (!poi || poi.area?.mode !== 'block') return poi
    if (targetIds && !targetIds.has(poi.id)) return poi
    const hit = traceRoadBlockAt(roads, { x: Number(poi.x) || 0, y: Number(poi.y) || 0 })
    const prevPts = Array.isArray(poi.area.points) && poi.area.points.length >= 21 ? poi.area.points : null
    const nextPts = hit && Array.isArray(hit.points) && hit.points.length >= 21 ? hit.points : null

    if (prevPts === null && nextPts === null) return poi
    if (prevPts && nextPts && pointsEqual(prevPts, nextPts)) return poi

    changed = true
    if (prevPts && !nextPts) leaked += 1
    else if (!prevPts && nextPts) restored += 1
    else updated += 1

    const nextArea = { ...poi.area, mode: 'block', points: nextPts }
    delete nextArea.pieces
    delete nextArea.holes
    return { ...poi, area: nextArea }
  })

  return {
    project: changed ? { ...project, pois: nextPois } : project,
    updated,
    leaked,
    restored,
  }
}

export function settleBlockPoisCommand(options = {}) {
  return {
    id: 'poi.settle-block',
    label: '更新街区填充',
    apply: (project) => settleBlockPois(project, options).project,
  }
}

/**
 * 包装 store：在道路变动或 block POI 移动/新增时，在同一步历史内自动重测街区围合与泄露退化。
 * @param {object} store
 * @param {{onNotice?:(text:string)=>void}} [options]
 */
export function withPoiBlockSettle(store, options = {}) {
  if (!store || typeof store.getState !== 'function' || typeof store.dispatch !== 'function') {
    throw new TypeError('withPoiBlockSettle 需要一个 store')
  }
  const onNotice = typeof options.onNotice === 'function' ? options.onNotice : () => {}
  let txBefore = null

  function emitNotice(res) {
    if (!res) return
    if (res.leaked > 0) onNotice(`街区围合已断开，${res.leaked} 个街区 POI 已退化为大头针`)
  }

  return {
    ...store,
    dispatch(command) {
      if (!command || typeof command.apply !== 'function') return store.dispatch(command)
      // 事务中（如实时拖动帧）跳过逐帧重测，等到 commitTransaction 一次性结算
      if (store.getState().transaction) return store.dispatch(command)

      let outcome = null
      const wrapped = {
        ...command,
        apply(project) {
          const next = command.apply(project)
          if (!next || next === project) return next
          if (!hasBlockPoi(next)) return next
          if (!roadsChanged(project, next) && !blockPoiPositionsChanged(project, next)) return next
          outcome = settleBlockPois(next)
          return outcome.project
        },
      }
      const res = store.dispatch(wrapped)
      emitNotice(outcome)
      return res
    },
    beginTransaction(label) {
      txBefore = store.getState().project
      return store.beginTransaction(label)
    },
    commitTransaction() {
      const before = txBefore
      txBefore = null
      const current = store.getState().project
      let outcome = null
      if (before && current && current !== before && hasBlockPoi(current)) {
        if (roadsChanged(before, current) || blockPoiPositionsChanged(before, current)) {
          outcome = settleBlockPois(current)
          if (outcome.project !== current) {
            store.dispatch({
              id: 'poi.settle-block',
              label: '更新街区填充',
              apply: () => outcome.project,
            })
          }
        }
      }
      const committed = store.commitTransaction()
      if (committed?.committed) emitNotice(outcome)
      return committed
    },
    rollbackTransaction() {
      txBefore = null
      return store.rollbackTransaction()
    },
  }
}
