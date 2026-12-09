/**
 * l6-ui · POI 与纯净文字工具事件控制器（从 `workspace.js` 拆出，守住单文件 ≤650 行）
 */

import { flatten } from '../l0-geom/bezier.js'
import { visualCenterOfRing } from '../l0-geom/block-trace.js'
import { addPoiIconCommand, updatePoiCommand, updateTextNoteCommand } from '../l5-commands/poi.js'

export function createAnnotUiController({ store, tools, poiTool, textTool, railUi, requestRedraw }) {
  function handleAction(payload = {}) {
    const { action, field, value, id, patch } = payload
    if (action === 'poi' || action === 'text') {
      railUi?.clearInspectingLine?.()
      tools.activate(action)
      requestRedraw()
      return true
    }
    if (action === 'poi-param' && poiTool) {
      poiTool.setParams({ [field]: value })
      requestRedraw()
      return true
    }
    if (action === 'poi-update') {
      store.dispatch(updatePoiCommand(id, patch))
      return true
    }
    if (action === 'poi-center-anchor') {
      const poi = (store.getState().project?.pois ?? []).find((p) => p?.id === id)
      if (poi?.area?.points?.length >= 21) {
        const flat = flatten(poi.area.points, { closed: true, tolerance: 0.001 })
        const center = visualCenterOfRing(flat.map((p) => [p.x, p.y]))
        store.dispatch(updatePoiCommand(id, { x: center.x, y: center.y }))
      }
      return true
    }
    if (action === 'poi-bind-area' && poiTool) {
      railUi?.clearInspectingLine?.()
      poiTool.setParams({ mode: payload.mode === 'draw' ? 'draw' : 'block', attachPoiId: id })
      tools.activate('poi')
      requestRedraw()
      return true
    }
    if (action === 'poi-import-svg') {
      const prevLen = (store.getState().project?.poiIcons ?? []).length
      store.dispatch(addPoiIconCommand({ name: payload.name, svg: payload.svg }))
      const icons = store.getState().project?.poiIcons ?? []
      if (icons.length > prevLen) {
        const created = icons[icons.length - 1]
        const cid = `custom:${created.id}`
        if (payload.targetPoiId) store.dispatch(updatePoiCommand(payload.targetPoiId, { icon: cid }))
        else poiTool?.setParams?.({ icon: cid })
      }
      requestRedraw()
      return true
    }
    if (action === 'text-param' && textTool) {
      textTool.setParams({ [field]: value })
      requestRedraw()
      return true
    }
    if (action === 'text-update') {
      store.dispatch(updateTextNoteCommand(id, patch))
      return true
    }
    return false
  }

  /** 应用右上角 PS 调色板颜色到 POI / 纯净文字（返回 true 表示已消费） */
  function applyPaletteColor(channel, hex) {
    const sel = store.getState().selection
    if (tools.activeId === 'poi' && poiTool) {
      if (channel === 'fill') {
        poiTool.setParams({ color: hex })
        requestRedraw()
        return true
      }
      return false
    }
    if (tools.activeId === 'text' && textTool) {
      textTool.setParams(channel === 'stroke' ? { stroke: hex } : { color: hex })
      requestRedraw()
      return true
    }
    if (sel?.entries?.length === 1) {
      const e = sel.entries[0]
      if (e.kind === 'poi') {
        if (channel === 'stroke') store.dispatch(updatePoiCommand(e.id, { area: { fill: hex } }))
        else store.dispatch(updatePoiCommand(e.id, { color: hex }))
        return true
      }
      if (e.kind === 'text') {
        store.dispatch(updateTextNoteCommand(e.id, channel === 'stroke' ? { stroke: hex } : { color: hex }))
        return true
      }
    }
    return false
  }

  function buildInfo() {
    return {
      poi: poiTool?.getParams?.() ?? {},
      text: textTool?.getParams?.() ?? {},
    }
  }

  return { handleAction, applyPaletteColor, buildInfo }
}
