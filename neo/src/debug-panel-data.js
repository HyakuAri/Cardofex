/**
 * 调试面板取数器（从 `src/main.js` 拆出，守住单文件 ≤700 行红线）
 */

import { logSnapshot } from './debug-log.js'
import { eventLines } from './l6-ui/debug-panel.js'
import { addressOf, regionDebugLines, segmentLevels } from './l4-tools/debug-decorate.js'

export function buildDebugPanelData({ state, status, stats, view, activeToolId }) {
  const head = [
    `${activeToolId}  snap ${state.snap === false ? 'OFF' : 'ON'}  ${Math.round(view.scale)} px/km`,
    `view ${Math.round(view.width)}×${Math.round(view.height)}  base ${view.baseX.toFixed(2)},${view.baseY.toFixed(2)}`,
    `items ${stats.items} draw ${stats.drawCalls} ${Math.round(stats.ms)}ms`,
  ]
  const cursor = status?.cursorScreen ?? null
  if (cursor) {
    const world = { x: (cursor.x - view.offsetX) / view.scale + view.baseX, y: (cursor.y - view.offsetY) / view.scale + view.baseY }
    head.push(`cursor ${Math.round(cursor.x)},${Math.round(cursor.y)} → ${world.x.toFixed(4)},${world.y.toFixed(4)}`)
  }
  const selection = [`${state.selection.level} × ${state.selection.paths?.count ?? state.selection.entries.length}`]
  for (const entry of (state.selection.paths?.groups ?? state.selection.entries).slice(0, 8)) selection.push(`  ${addressOf(entry)}`)
  const hover = [
    status?.hit?.entry
      ? `${addressOf(status.hit.entry)}  type=${status.hit.type ?? '?'}  d=${Number(status.hit.dist ?? 0).toFixed(1)}px`
      : '(无命中)',
  ]
  const snap = []
  if (status?.snap) {
    const t = status.snap
    snap.push(
      `${t.type} ${t.road ?? ''}${t.node !== undefined ? `#n${t.node}` : ''}${t.segment !== undefined ? `@s${t.segment}` : ''}` +
        `${Number.isFinite(t.t) ? ` t=${t.t.toFixed(3)}` : ''} d=${Number(t.dist ?? 0).toFixed(1)}px`,
    )
  } else {
    snap.push('(无)')
  }
  const drag = [`gesture ${status?.gesture ?? 'idle'}`]
  if (status?.draft) {
    drag.push(`draft ${status.draft.nodes}点${status.draft.closed ? ' 闭合' : ''}${status.draft.locked ? ' 锁定' : ''}`)
  }
  if (status?.circle) {
    drag.push(`circle r=${status.circle.radius.toFixed(3)}km sweep=${Math.round(status.circle.sweepDeg)}°${status.circle.locked ? ' 锁' : ''}`)
  }
  if (status?.snapFrom && status?.snap) {
    drag.push(
      `snap P=${status.snapFrom.x.toFixed(4)},${status.snapFrom.y.toFixed(4)}` +
        ` → S=${status.snap.x.toFixed(4)},${status.snap.y.toFixed(4)} d=${Number(status.snap.dist ?? 0).toFixed(1)}px`,
    )
  }
  const all = state.project.roads ?? []
  const roads = [
    `roads ${all.length}  regions ${(state.project.regions ?? []).length}  stations ${(state.project.stations ?? []).length}  rails ${(state.project.rails ?? []).length}`,
  ]
  for (const road of all.slice(0, 12)) {
    const n = Math.round((road.points?.length ?? 0) / 7)
    const levels = segmentLevels(road)
    const uniform = levels.every((level) => level === levels[0])
    roads.push(
      `${road.id} L${road.level ?? 0} ${n}n${road.closed ? ' 环' : ''}${road.locked ? ' 锁' : ''}` +
        `${uniform ? '' : ` segLv[${levels.join(',')}]`}`,
    )
  }
  const regions = regionDebugLines(state.project.regions)
  const refs = []
  for (const [i, junction] of (state.project.junctions ?? []).entries()) {
    refs.push(
      `J${i + 1} ${(junction.members ?? []).map((m) => `${m.road}#n${m.node}`).join(' + ')}` +
        `${(junction.inserted ?? []).length ? `  ins[${(junction.inserted ?? []).map((x) => `${x.road}#n${x.node} t=${Number(x.t).toFixed(3)}`).join(';')}]` : ''}`,
    )
  }
  for (const [i, pin] of (state.project.pins ?? []).entries()) {
    refs.push(`P${i + 1} ${pin.road}#n${pin.node} t=${Number(pin.t).toFixed(3)}`)
  }
  return { head, selection, hover, snap, drag, draft: [], roads, regions, refs, events: eventLines(logSnapshot()) }
}
