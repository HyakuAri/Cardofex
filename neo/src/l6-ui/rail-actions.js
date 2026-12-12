/**
 * l6-ui 轨交工具事件与方案 A Master-Detail 状态控制器（从 `workspace.js` 拆出，保持单文件 ≤600 行）
 */

import { derivePlatformColor, stationConsist } from '../l0-model/catalog.js'
import {
  deleteRailEntityCommand,
  deleteTransitLineCommand,
  updatePassageCommand,
  updateRailCommand,
  updateStationUnitCommand,
  upsertTransitLineCommand,
} from '../l5-commands/rail.js'

const NEW_LINE_COLORS = ['#E53935', '#1E88E5', '#00897B', '#F59E0B', '#8E24AA', '#D81B60', '#43A047', '#3949AB', '#00ACC1', '#6D4C41']
const NEW_RAIL_COLORS = ['#111111', '#1D5FBF', '#334155']
const NEW_AIR_COLORS = ['#2563EB', '#0D9488', '#0284C7', '#6366F1']

function syncToolParamsForLine(railTool, line, activeToolId) {
  if (!railTool || !line) return
  const patch = { lineId: line.id, level: line.preset === 'metro' ? -1 : 0 }
  if (line.preset === 'air') {
    patch.tracks = 1
  } else if (activeToolId === 'station') {
    const curConsist = railTool.getParams?.()?.consist
    if (line.preset === 'rail' && curConsist && !String(curConsist).startsWith('cr') && curConsist !== 'custom') {
      patch.consist = 'cr8'
    } else if (line.preset === 'metro' && String(curConsist || '').startsWith('cr')) {
      patch.consist = '6B'
    }
  }
  railTool.setParams(patch)
}

/** 确保工程至少有一条默认逻辑线路，避免新建轨道/车站时无可用线路 */
export function ensureDefaultTransitLine(store, railTool) {
  const lines = store.getState().project?.transitLines ?? []
  if (!lines.length) {
    store.dispatch(upsertTransitLineCommand({ preset: 'metro', name: '地铁 1 号线', color: '#E53935' }))
  }
  const updated = store.getState().project?.transitLines ?? []
  const cur = railTool?.getParams?.()?.lineId
  if (updated.length && !updated.some((l) => l.id === cur)) {
    railTool.setParams({ lineId: updated[0].id })
  }
}

export function createRailUiController({ store, tools, selectTool, railTool, dock, setRailScaleMode, requestRedraw }) {
  let inspectingLineId = null
  let selectedSlotIndex = 0

  function resolveActiveStationUnit(state) {
    const railSub = selectTool?.getRailSub?.() ?? null
    const project = state.project
    if (tools.activeId === 'select') {
      if (railSub?.kind === 'unit') {
        const st = (project?.stations ?? []).find((s) => s.id === railSub.stationId)
        const u = (st?.units ?? []).find((x) => x.id === railSub.id)
        if (st && u) return { station: st, unit: u, railSub }
      }
      if (railSub?.kind === 'passage') {
        return { station: null, unit: null, railSub }
      }
      const entries = state.selection?.paths ? [] : state.selection?.entries ?? []
      if (entries.length === 1 && entries[0]?.kind === 'station') {
        const st = (project?.stations ?? []).find((s) => s.id === entries[0].id)
        if (st?.units?.[0]) return { station: st, unit: st.units[0], railSub: { kind: 'unit', stationId: st.id, id: st.units[0].id } }
      }
    }
    return { station: null, unit: null, railSub: null }
  }

  function handleAction(payload = {}) {
    const { action, value, field } = payload
    if (action === 'station' || action === 'rail' || action === 'passage') {
      ensureDefaultTransitLine(store, railTool)
      inspectingLineId = null
      if (action === 'station') {
        const lines = store.getState().project?.transitLines ?? []
        const curLine = lines.find((l) => l.id === railTool?.getParams?.()?.lineId)
        if (!curLine || curLine.preset === 'air') {
          const fallback = lines.find((l) => l.preset !== 'air')
          if (fallback) syncToolParamsForLine(railTool, fallback, 'station')
        }
      }
      tools.activate(action)
      if (action === 'station') dock.setBottomTab?.('station')
      requestRedraw()
      return true
    }
    if (action === 'select' || action === 'pen' || action === 'region') {
      inspectingLineId = null
      return false
    }
    if (action === 'rail-scale-mode') {
      setRailScaleMode?.(value)
      requestRedraw()
      return true
    }
    if (!railTool) return false

    if (action === 'rail-select-line') {
      const lineId = payload.lineId || null
      if (!lineId) return true
      const project = store.getState().project
      const entries = []
      for (const rail of project?.rails ?? []) {
        if (rail?.lineId === lineId && rail.visible !== false && rail.locked !== true) {
          entries.push({ type: 'feature', kind: 'rail', id: rail.id })
        }
      }
      for (const st of project?.stations ?? []) {
        if (!st || st.visible === false || st.locked === true) continue
        const belongs =
          (st.units ?? []).some((u) => (u.slots ?? []).some((s) => s.type === 'track' && s.lineId === lineId)) ||
          (st.passages ?? []).some((p) => p.lineId === lineId || p.toLineId === lineId)
        if (belongs) entries.push({ type: 'feature', kind: 'station', id: st.id })
      }
      inspectingLineId = lineId
      tools.activate?.('select')
      selectTool?.setRailSub?.(null)
      store.setSelection({ level: 'feature', entries, active: entries[0] ?? null })
      requestRedraw()
      return true
    }
    if (action === 'rail-inspect-line') {
      inspectingLineId = payload.lineId || null
      if (inspectingLineId) {
        const line = (store.getState().project?.transitLines ?? []).find((l) => l.id === inspectingLineId)
        if (line && !(tools.activeId === 'station' && line.preset === 'air')) {
          syncToolParamsForLine(railTool, line, tools.activeId)
        }
      }
      requestRedraw()
      return true
    }
    if (action === 'rail-create-line') {
      const preset = ['metro', 'rail', 'air'].includes(payload.preset) ? payload.preset : 'metro'
      const lines = store.getState().project?.transitLines ?? []
      const samePreset = lines.filter((l) => l.preset === preset)
      const usedNames = new Set(samePreset.map((l) => l.name))
      let seq = samePreset.length + 1
      const makeName = (k) => (preset === 'metro' ? `地铁 ${k} 号线` : preset === 'rail' ? `国铁 ${k} 号线` : `航线 ${k}`)
      while (usedNames.has(makeName(seq))) seq += 1
      const name = makeName(seq)

      let spec
      if (preset === 'rail') {
        const color = NEW_RAIL_COLORS[samePreset.length % NEW_RAIL_COLORS.length]
        spec = { preset: 'rail', name, color, width: 6 }
      } else if (preset === 'air') {
        const color = NEW_AIR_COLORS[samePreset.length % NEW_AIR_COLORS.length]
        spec = { preset: 'air', name, color, width: 4, dash: [12, 8] }
      } else {
        const usedColors = new Set(samePreset.map((l) => String(l.color || '').toUpperCase()))
        const color = NEW_LINE_COLORS.find((c) => !usedColors.has(c.toUpperCase())) ?? '#546E7A'
        spec = { preset: 'metro', name, color, width: 4 }
      }

      store.dispatch(upsertTransitLineCommand(spec))
      const after = store.getState().project?.transitLines ?? []
      if (after.length > lines.length) {
        const created = after[after.length - 1]
        inspectingLineId = created.id
        if (!(tools.activeId === 'station' && created.preset === 'air')) {
          syncToolParamsForLine(railTool, created, tools.activeId)
        }
      }
      requestRedraw()
      return true
    }
    if (action === 'rail-update-line') {
      store.dispatch(upsertTransitLineCommand(payload.spec))
      requestRedraw()
      return true
    }
    if (action === 'rail-delete-line') {
      store.dispatch(deleteTransitLineCommand(payload.lineId))
      const after = store.getState().project?.transitLines ?? []
      inspectingLineId = after[0]?.id ?? null
      if (after.length) railTool.setParams({ lineId: after[0].id })
      requestRedraw()
      return true
    }
    if (action === 'rail-select-slot') {
      selectedSlotIndex = Number.isInteger(payload.index) ? payload.index : -1
      inspectingLineId = null
      requestRedraw()
      return true
    }
    if (action === 'rail-preset') {
      const lines = store.getState().project?.transitLines ?? []
      const params = railTool.getParams()
      const lid = params.lineId || lines.find((l) => l.preset !== 'air')?.id || 'line_1'
      const curLine = lines.find((l) => l.id === lid)
      const other =
        lines.find((l) => l.preset === curLine?.preset && l.id !== lid)?.id ??
        lines.find((l) => l.preset !== 'air' && l.id !== lid)?.id ??
        lid
      const lv = value === 'cr-2p4t' || curLine?.preset === 'rail' ? 0 : (params.level ?? -1)
      const patch = { stationPreset: value, stationKind: value === 'depot' ? 'depot' : 'station', partnerLineId: other, level: lv }
      if (value === 'cr-2p4t' && !String(params.consist || '').startsWith('cr')) patch.consist = 'cr8'
      railTool.setParams(patch)
      selectedSlotIndex = 0
      inspectingLineId = null
      requestRedraw()
      return true
    }
    if (action === 'rail-param') {
      if (field === 'tracksBool') railTool.setParams({ tracks: value ? 2 : 1 })
      else if (field === 'passageSplitPct') railTool.setParams({ passageSplitRatio: Number(value) / 100 })
      else if (field === 'lineId') {
        const line = (store.getState().project?.transitLines ?? []).find((l) => l.id === value)
        if (line) syncToolParamsForLine(railTool, line, tools.activeId)
        else railTool.setParams({ lineId: value })
      } else railTool.setParams({ [field]: value })
      requestRedraw()
      return true
    }
    if (action === 'rail-update-unit') {
      store.dispatch(updateStationUnitCommand(payload.stationId, payload.unitId, payload.patch))
      return true
    }
    if (action === 'rail-update-unit-consist') {
      const spec = stationConsist(payload.consist)
      store.dispatch(updateStationUnitCommand(payload.stationId, payload.unitId, { consist: payload.consist, lengthM: spec.lengthM }))
      return true
    }
    if (action === 'rail-update-passage') {
      store.dispatch(updatePassageCommand(payload.stationId, payload.passageId, payload.patch))
      return true
    }
    if (action === 'rail-update-rail') {
      store.dispatch(updateRailCommand(payload.railId, payload.patch))
      return true
    }
    if (action === 'rail-delete-entity') {
      store.dispatch(deleteRailEntityCommand(payload.target))
      selectTool?.setRailSub?.(null)
      store.setSelection({ level: 'feature', entries: [], active: null })
      return true
    }
    return false
  }

  /** 应用右上角色板颜色到当前正在编辑的逻辑线路（返回 true 表示已消费） */
  function applyLinePaletteColor(channel, hex) {
    if (!inspectingLineId) return false
    const line = (store.getState().project?.transitLines ?? []).find((l) => l.id === inspectingLineId)
    if (!line) return false
    if (channel === 'fill') {
      store.dispatch(upsertTransitLineCommand({ ...line, color: hex, platformColor: derivePlatformColor(hex) }))
      return true
    }
    return false
  }

  function buildInfo(state) {
    const params = railTool?.getParams?.() ?? {}
    const { station, unit, railSub } = resolveActiveStationUnit(state)
    const stationTabEnabled = tools.activeId === 'station' || Boolean(station && unit)
    const activeSlots = unit ? unit.slots : (params.slots ?? [])
    if (selectedSlotIndex >= activeSlots.length) selectedSlotIndex = activeSlots.length - 1
    const inspectedLine = inspectingLineId
      ? (state.project?.transitLines ?? []).find((l) => l.id === inspectingLineId) ?? null
      : null
    if (inspectingLineId && !inspectedLine) inspectingLineId = null
    return {
      params,
      railSub,
      activeStation: station,
      activeUnit: unit,
      stationTabEnabled,
      selectedSlotIndex,
      inspectingLineId,
      inspectedLine,
    }
  }

  return {
    handleAction,
    applyLinePaletteColor,
    buildInfo,
    clearInspectingLine() {
      inspectingLineId = null
    },
  }
}
