/**
 * l5-store · 项目 JSON 存档持久化与 IndexedDB 自动草稿恢复
 *
 * 1. 纯函数 JSON 读写（Node 可测）：
 *    - `serializeProject(project, { includeBasemaps, pretty })`：剔除运行期派生字段（如地块运行期 `z`），写入时间戳与版本；
 *    - `parseProjectJson(text)`：JSON 解析 + `validate()` + `migrate()` 归一化，出错给出可读中文提示；
 * 2. 浏览器端 IndexedDB 自动草稿：
 *    - 突破 `localStorage` 5 MB 限额，稳定容纳多张底图 dataURL；
 *    - 无 IndexedDB 环境（如 Node 单测或隐私受限模式）自动静默降级，不抛异常。
 */

import { PROJECT_VERSION, createEmptyProject, migrate, migrateAsync, validate } from '../l0-model/schema.js'

const DB_NAME = 'cardofex_neo_drafts'
const DB_VERSION = 1
const STORE_NAME = 'drafts'
const DRAFT_KEY = 'autosave_v1'

/**
 * 准备写盘用的干净项目对象（不修改入参；剔除运行期派生字段）。
 * @param {object} project
 * @param {{ includeBasemaps?: boolean, name?: string }} [options]
 */
export function prepareProjectForExport(project, options = {}) {
  const includeBasemaps = options.includeBasemaps !== false
  const nowIso = new Date().toISOString()
  const base = project && typeof project === 'object' ? project : createEmptyProject()
  const prevMeta = base.meta && typeof base.meta === 'object' ? base.meta : {}
  const docName = typeof options.name === 'string' && options.name.trim() ? options.name.trim() : prevMeta.name || '未命名地图'

  const regions = (Array.isArray(base.regions) ? base.regions : []).map((r) => {
    if (!r || typeof r !== 'object') return r
    const copy = { ...r }
    // 地块 `z` 由 `type` 运行期派生，写盘时剔除（见 schema.js v7 口径）
    delete copy.z
    return copy
  })

  return {
    ...base,
    version: PROJECT_VERSION,
    regions,
    basemaps: includeBasemaps && Array.isArray(base.basemaps) ? base.basemaps : [],
    meta: {
      ...prevMeta,
      name: docName,
      created: prevMeta.created || nowIso,
      modified: nowIso,
    },
  }
}

/**
 * 序列化项目为标准 JSON 字符串。
 * @param {object} project
 * @param {{ includeBasemaps?: boolean, pretty?: boolean, name?: string }} [options]
 * @returns {string}
 */
export function serializeProject(project, options = {}) {
  const prepared = prepareProjectForExport(project, options)
  return options.pretty ? JSON.stringify(prepared, null, 2) : JSON.stringify(prepared)
}

/**
 * 解析、校验并迁移项目 JSON 字符串。
 * @param {string} jsonText
 * @returns {{ ok: true, project: object } | { ok: false, error: string }}
 */
export function parseProjectJson(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    return { ok: false, error: '文件内容为空' }
  }
  let raw
  try {
    raw = JSON.parse(jsonText)
  } catch (err) {
    return { ok: false, error: `JSON 格式错误：${err?.message || '无法解析'}` }
  }
  if (!validate(raw)) {
    return { ok: false, error: '不是有效的地图项目存档结构' }
  }
  try {
    const project = migrate(raw)
    return { ok: true, project }
  } catch (err) {
    return { ok: false, error: `存档迁移失败：${err?.message || '版本不受支持'}` }
  }
}

/**
 * 在浏览器端通过临时 Blob Web Worker 离主线程执行大 JSON 解析，避免百万级节点文件锁死页面，且支持即时中止。
 */
export function parseJsonOffThread(jsonText, signal) {
  if (
    typeof Worker !== 'function' ||
    typeof Blob !== 'function' ||
    typeof URL !== 'function' ||
    jsonText.length < 1_500_000
  ) {
    return Promise.resolve(JSON.parse(jsonText))
  }
  return new Promise((resolve, reject) => {
    const code = 'self.onmessage=function(e){try{self.postMessage({ok:true,data:JSON.parse(e.data)})}catch(err){self.postMessage({ok:false,msg:err&&err.message||"解析失败"})}}'
    const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
    let worker = null
    let settled = false
    const cleanup = () => {
      if (worker) {
        try {
          worker.terminate()
        } catch {
          // 忽略终止异常
        }
        worker = null
      }
      URL.revokeObjectURL(blobUrl)
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      const err = new Error('任务已取消')
      err.cancelled = true
      reject(err)
    }
    try {
      worker = new Worker(blobUrl)
    } catch {
      cleanup()
      try {
        resolve(JSON.parse(jsonText))
      } catch (e) {
        reject(e)
      }
      return
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }
    worker.onmessage = (ev) => {
      if (settled) return
      settled = true
      cleanup()
      if (ev.data?.ok) resolve(ev.data.data)
      else reject(new Error(ev.data?.msg || 'JSON 解析失败'))
    }
    worker.onerror = (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(err?.message || 'JSON 解析线程错误'))
    }
    worker.postMessage(jsonText)
  })
}

/** 分块读取大文件文本并实时上报读取进度（支持中断） */
export async function readFileTextWithProgress(file, { onProgress, yieldFrame, checkCancelled } = {}) {
  const total = Number(file?.size) || 0
  if (typeof file?.stream !== 'function' || total < 1_500_000) {
    const text = await file.text()
    onProgress?.(1)
    return text
  }
  const reader = file.stream().getReader()
  const decoder = new TextDecoder('utf-8')
  const parts = []
  let loaded = 0
  let ticks = 0
  try {
    while (true) {
      checkCancelled?.()
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        loaded += value.byteLength
        parts.push(decoder.decode(value, { stream: true }))
        ticks += 1
        if (ticks % 8 === 0) {
          onProgress?.(Math.min(1, loaded / total))
          await yieldFrame?.()
        }
      }
    }
    parts.push(decoder.decode())
    onProgress?.(1)
    return parts.join('')
  } finally {
    try {
      reader.releaseLock?.()
    } catch {
      // 忽略释放异常
    }
  }
}

/**
 * 异步分片载入大型 `.json` 存档文件（流式读取 + Worker 解析 + 分片迁移，全程不卡死主线程且可随时取消）。
 */
export async function parseProjectFileAsync(file, { signal, report, yieldFrame, checkCancelled } = {}) {
  report?.(0.05, '读取文件')
  await yieldFrame?.()
  const text = await readFileTextWithProgress(file, {
    onProgress: (r) => report?.(0.05 + r * 0.25, '读取文件'),
    yieldFrame,
    checkCancelled,
  })
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: '文件内容为空' }
  }
  checkCancelled?.()
  report?.(0.32, '解析 JSON')
  await yieldFrame?.()
  let raw
  try {
    raw = await parseJsonOffThread(text, signal)
  } catch (err) {
    if (err?.cancelled) throw err
    return { ok: false, error: `JSON 格式错误：${err?.message || '无法解析'}` }
  }
  if (!validate(raw)) {
    return { ok: false, error: '不是有效的地图项目存档结构' }
  }
  checkCancelled?.()
  report?.(0.55, '迁移要素')
  await yieldFrame?.()
  try {
    const project = await migrateAsync(raw, {
      onProgress: (r, stage) => report?.(0.55 + r * 0.38, stage),
      yieldFrame,
      checkCancelled,
    })
    return { ok: true, project }
  } catch (err) {
    if (err?.cancelled) throw err
    return { ok: false, error: `存档迁移失败：${err?.message || '版本不受支持'}` }
  }
}

/** 生成安全的文件下载名（自动补 `.json`） */
export function buildSaveFilename(name, suffix = '') {
  const raw = String(name || '未命名地图')
    .replace(/\.json$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim()
  const base = raw || '未命名地图'
  return `${base}${suffix}.json`
}

/** 浏览器触发 `.json` 文件下载 */
export function triggerJsonDownload(filename, jsonText) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return false
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}

/* ============================================================
 * IndexedDB 自动草稿（稳定承载底图，无 5MB localStorage 限制）
 * ============================================================ */

function openDraftDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export async function saveDraftToIdb(record) {
  const db = await openDraftDb()
  if (!db) return false
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(record, DRAFT_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve(true)
      }
      tx.onerror = () => {
        db.close()
        resolve(false)
      }
    } catch {
      try {
        db.close()
      } catch {
        // 忽略关闭异常
      }
      resolve(false)
    }
  })
}

export async function loadDraftFromIdb() {
  const db = await openDraftDb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).get(DRAFT_KEY)
      req.onsuccess = () => {
        db.close()
        resolve(req.result ?? null)
      }
      req.onerror = () => {
        db.close()
        resolve(null)
      }
    } catch {
      try {
        db.close()
      } catch {
        // 忽略关闭异常
      }
      resolve(null)
    }
  })
}

export async function clearDraftInIdb() {
  const db = await openDraftDb()
  if (!db) return false
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(DRAFT_KEY)
      tx.oncomplete = () => {
        db.close()
        resolve(true)
      }
      tx.onerror = () => {
        db.close()
        resolve(false)
      }
    } catch {
      try {
        db.close()
      } catch {
        // 忽略关闭异常
      }
      resolve(false)
    }
  })
}
