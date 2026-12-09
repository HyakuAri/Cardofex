/**
 * l6-ui · 底图与测量工具事件控制器（从 `workspace.js` 拆出，守住单文件行数）
 */

import { focusBounds, screenToWorld } from '../l0-geom/view.js'
import { basemapBounds } from '../l2-scene/cull.js'
import { BASEMAP_COMMANDS } from '../l5-commands/basemap.js'

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.onload = () => {
      const img = new Image()
      img.onload = () =>
        resolve({
          src: String(reader.result || ''),
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          originalName: file.name || '底图',
        })
      img.onerror = () => reject(new Error('图片解码失败'))
      img.src = String(reader.result || '')
    }
    reader.readAsDataURL(file)
  })
}

export function createBasemapMeasureController({
  store,
  tools,
  measureTool,
  basemapTool,
  railUi,
  dock,
  getView,
  setView,
  showNotice,
  requestRedraw,
}) {
  let fileInput = null

  function ensureFileInput() {
    if (fileInput || typeof document === 'undefined') return fileInput
    fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/*'
    fileInput.hidden = true
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0]
      fileInput.value = ''
      if (file) importFile(file)
    })
    document.body.appendChild(fileInput)
    return fileInput
  }

  function importFile(file) {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      showNotice?.('请选择图片文件')
      return
    }
    loadImageFile(file)
      .then(({ src, naturalWidth, naturalHeight, originalName }) => {
        const view = getView?.()
        const center =
          view && view.scale > 0
            ? screenToWorld(view, (view.width || 0) / 2, (view.height || 0) / 2)
            : { x: 0, y: 0 }
        const prevLen = (store.getState().project?.basemaps ?? []).length
        store.dispatch(
          BASEMAP_COMMANDS.addBasemap({
            src,
            originalName,
            naturalWidth,
            naturalHeight,
            centerX: center.x,
            centerY: center.y,
            placement: 'top',
            opacity: 0.5,
          }),
        )
        const list = store.getState().project?.basemaps ?? []
        const created = list.length > prevLen ? list[list.length - 1] : null
        railUi?.clearInspectingLine?.()
        tools.activate('basemap')
        if (created) basemapTool?.selectBasemap?.(created.id)
        dock?.setTopTab?.('props')
        showNotice?.(`已导入底图 ${originalName}`)
        requestRedraw?.()
      })
      .catch((err) => {
        showNotice?.(err?.message || '底图导入失败')
      })
  }

  function exportBasemap(id) {
    const bm = (store.getState().project?.basemaps ?? []).find((b) => b && b.id === id)
    if (!bm?.src || typeof document === 'undefined') return
    const a = document.createElement('a')
    a.href = bm.src
    a.download = bm.originalName || `${bm.id}.png`
    document.body.appendChild(a)
    a.click()
    a.remove()
  }

  function focusBasemap(id) {
    const bm = (store.getState().project?.basemaps ?? []).find((b) => b && b.id === id)
    const view = getView?.()
    if (!bm || !view || typeof setView !== 'function') return
    const bounds = basemapBounds(bm)
    if (!bounds) return
    setView(focusBounds(view, bounds, { paddingPx: 48 }))
    requestRedraw?.()
  }

  function handleAction(payload = {}) {
    const { action, value, id, patch, unit, file } = payload

    if (action === 'measure') {
      railUi?.clearInspectingLine?.()
      tools.activate('measure')
      dock?.setTopTab?.('measure')
      requestRedraw?.()
      return true
    }
    if (action === 'measure-unit' && measureTool) {
      measureTool.setUnit(value)
      requestRedraw?.()
      return true
    }
    if (action === 'measure-clear' && measureTool) {
      measureTool.clear()
      requestRedraw?.()
      return true
    }

    if (action === 'basemap') {
      railUi?.clearInspectingLine?.()
      tools.activate('basemap')
      dock?.setTopTab?.('props')
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-import') {
      if (file) importFile(file)
      else ensureFileInput()?.click()
      return true
    }
    if (action === 'basemap-select') {
      railUi?.clearInspectingLine?.()
      if (tools.activeId !== 'basemap') tools.activate('basemap')
      basemapTool?.selectBasemap?.(id)
      dock?.setTopTab?.('props')
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-update') {
      store.dispatch(BASEMAP_COMMANDS.updateBasemap(id, patch))
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-delete') {
      store.dispatch(BASEMAP_COMMANDS.deleteBasemap(id))
      if (basemapTool?.getSelectedId?.() === id) basemapTool.selectBasemap(null)
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-focus') {
      focusBasemap(id ?? basemapTool?.getSelectedId?.())
      return true
    }
    if (action === 'basemap-export') {
      exportBasemap(id ?? basemapTool?.getSelectedId?.())
      return true
    }
    if (action === 'basemap-calib-start') {
      if (tools.activeId !== 'basemap') tools.activate('basemap')
      basemapTool?.startCalibration?.()
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-calib-cancel') {
      basemapTool?.cancelCalibration?.()
      requestRedraw?.()
      return true
    }
    if (action === 'basemap-calib-apply') {
      basemapTool?.applyCalibration?.(value, unit || 'm')
      requestRedraw?.()
      return true
    }
    return false
  }

  function buildInfo() {
    return {
      measureResult: measureTool?.getResult?.() ?? null,
      basemapInfo: {
        selectedId: basemapTool?.getSelectedId?.() ?? null,
        calibration: basemapTool?.getCalibrationState?.() ?? { active: false, points: 0, pixelDist: 0 },
      },
    }
  }

  return {
    handleAction,
    importFile,
    buildInfo,
    destroy() {
      fileInput?.remove()
      fileInput = null
    },
  }
}
