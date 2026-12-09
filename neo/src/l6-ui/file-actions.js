/**
 * l6-ui · 文件存取与自动草稿控制器（新建 / 打开 JSON / 保存导出 JSON / IndexedDB 防抖草稿）
 */

import { estimateProjectBytes } from '../l0-history/snapshot.js'
import { createEmptyProject } from '../l0-model/schema.js'
import {
  buildSaveFilename,
  clearDraftInIdb,
  loadDraftFromIdb,
  parseProjectFileAsync,
  parseProjectJson,
  saveDraftToIdb,
  serializeProject,
  triggerJsonDownload,
} from '../l5-store/persistence.js'

const DRAFT_DEBOUNCE_MS = 1500
/** 超过 40 MB（约 70 万节点）的超大型压测工程跳过后台 IndexedDB 自动草稿，避免结构化克隆阻塞主线程 */
const MAX_DRAFT_BYTES = 40 * 1024 * 1024

/**
 * @param {{
 *   store: object,
 *   taskRunner: object,
 *   onProjectLoaded?: (project:object) => void,
 *   showNotice?: (text:string) => void,
 *   requestRedraw?: () => void,
 * }} options
 */
export function createFileController(options) {
  const { store, taskRunner } = options
  const onProjectLoaded = typeof options.onProjectLoaded === 'function' ? options.onProjectLoaded : () => {}
  const showNotice = typeof options.showNotice === 'function' ? options.showNotice : () => {}
  const requestRedraw = typeof options.requestRedraw === 'function' ? options.requestRedraw : () => {}

  let docName = store.getState().project?.meta?.name || '未命名地图'
  let dirty = false
  let draftTimer = null
  let suppressNextDirty = false

  function setDocMeta(name, isDirty) {
    if (typeof name === 'string' && name.trim()) docName = name.trim()
    dirty = Boolean(isDirty)
    requestRedraw()
  }

  function scheduleDraftSave() {
    if (draftTimer) clearTimeout(draftTimer)
    draftTimer = setTimeout(async () => {
      draftTimer = null
      const project = store.getState().project
      if (!project) return
      if (estimateProjectBytes(project) > MAX_DRAFT_BYTES) return
      await saveDraftToIdb({
        name: docName,
        savedAt: Date.now(),
        project,
      })
    }, DRAFT_DEBOUNCE_MS)
  }

  function markProjectMutated() {
    if (suppressNextDirty) {
      suppressNextDirty = false
      return
    }
    dirty = true
    scheduleDraftSave()
  }

  function confirmDiscardIfDirty(actionName) {
    if (!dirty) return true
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return window.confirm(`当前文档「${docName}」有未保存改动，确定要${actionName}吗？`)
    }
    return true
  }

  async function newProject() {
    if (!confirmDiscardIfDirty('新建空白地图')) return false
    suppressNextDirty = true
    const empty = createEmptyProject({ name: '未命名地图' })
    store.loadProject(empty)
    docName = '未命名地图'
    dirty = false
    await clearDraftInIdb()
    onProjectLoaded(empty)
    showNotice('已新建空白地图')
    return true
  }

  async function saveJson({ includeBasemaps = true } = {}) {
    const project = store.getState().project
    if (!project) return false
    const label = includeBasemaps ? '导出项目存档' : '导出纯矢量存档'
    const outcome = await taskRunner.run({ label, cancellable: true }, async ({ report, yieldFrame }) => {
      report(0.15, '整理要素')
      await yieldFrame()
      report(0.55, '序列化 JSON')
      const jsonText = serializeProject(project, { includeBasemaps, name: docName })
      await yieldFrame()
      report(0.9, '生成下载文件')
      const filename = buildSaveFilename(docName, includeBasemaps ? '' : '_vector')
      triggerJsonDownload(filename, jsonText)
      report(1, '完成')
      return { filename, bytes: jsonText.length }
    })
    if (outcome.cancelled) {
      showNotice('已取消保存')
      return false
    }
    if (outcome.ok) {
      if (includeBasemaps) {
        dirty = false
        await clearDraftInIdb()
      }
      const kb = Math.max(1, Math.round((outcome.value.bytes || 0) / 1024))
      showNotice(`已导出 ${outcome.value.filename}（${kb} KB）`)
      requestRedraw()
      return true
    }
    return false
  }

  async function loadJsonFile(file) {
    if (!file) return false
    if (!confirmDiscardIfDirty('打开新存档')) return false
    const outcome = await taskRunner.run({ label: '打开存档', cancellable: true }, async ({ signal, report, yieldFrame, checkCancelled }) => {
      const parsed = await parseProjectFileAsync(file, { signal, report, yieldFrame, checkCancelled })
      if (!parsed.ok) return parsed
      report(0.95, '载入画布与索引')
      await yieldFrame()
      const baseName = String(file.name || '').replace(/\.json$/i, '').trim()
      const loadedName = parsed.project?.meta?.name || baseName || '未命名地图'
      suppressNextDirty = true
      store.loadProject(parsed.project)
      docName = loadedName
      dirty = false
      await clearDraftInIdb()
      onProjectLoaded(parsed.project)
      report(1, '完成')
      await yieldFrame()
      return { ok: true, loadedName }
    })
    if (outcome.cancelled) {
      showNotice('已取消打开存档')
      return false
    }
    const res = outcome.value
    if (!res?.ok) {
      showNotice(res?.error || '存档读取失败')
      return false
    }
    showNotice(`已载入存档：${res.loadedName}`)
    return true
  }

  function openJsonPicker() {
    if (typeof document === 'undefined') return
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.style.display = 'none'
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (file) loadJsonFile(file)
      input.remove()
    })
    document.body.appendChild(input)
    input.click()
  }

  async function tryRestoreDraft() {
    const draft = await loadDraftFromIdb()
    if (!draft?.project) return false
    const parsed = parseProjectJson(JSON.stringify(draft.project))
    if (!parsed.ok) return false
    suppressNextDirty = true
    store.loadProject(parsed.project)
    docName = draft.name || parsed.project?.meta?.name || '未命名地图'
    dirty = true
    onProjectLoaded(parsed.project)
    showNotice(`已恢复上次自动保存草稿：${docName}`)
    return true
  }

  return {
    getDocName: () => docName,
    isDirty: () => dirty,
    setDocMeta,
    markProjectMutated,
    newProject,
    saveJson,
    loadJsonFile,
    openJsonPicker,
    tryRestoreDraft,
    dispose() {
      if (draftTimer) clearTimeout(draftTimer)
    },
  }
}
