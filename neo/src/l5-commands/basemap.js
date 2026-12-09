/**
 * l5-commands · 底图纯函数命令（新增 / 更新 / 平移 / 1px→m 校准 / 删除）
 *
 * 约定：
 * - 新导入底图默认按 100% 视图 1:1 像素平铺（1 px = 1 m = 0.001 km）、置顶半透明（opacity 0.5）、锁定手动缩放；
 * - 校准命令只改变目标底图的 `x / y / worldWidth / worldHeight`，绝不改动地图要素与 `crs.scale`。
 */

import { calibrateBasemapByPoints, METERS_PER_KM } from '../l0-geom/measure.js'
import { roundCoord } from '../l0-geom/vector.js'
import { createIds, nextId } from '../l0-model/ids.js'

function clampOpacity(v, fallback = 0.5) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(1, Math.max(0.05, n))
}

function normalizeAngle(deg) {
  const n = Number(deg)
  if (!Number.isFinite(n)) return 0
  let r = n % 360
  if (r > 180) r -= 360
  if (r < -180) r += 360
  return Math.round(r * 100) / 100
}

/**
 * 导入新底图：默认按 100% 视图 1:1 像素平铺居中于 `(centerX, centerY)`，置顶半透明。
 * @param {{
 *   src: string,
 *   originalName?: string,
 *   naturalWidth: number,
 *   naturalHeight: number,
 *   centerX?: number,
 *   centerY?: number,
 *   placement?: 'top'|'bottom',
 *   opacity?: number,
 * }} spec
 */
export function addBasemapCommand(spec) {
  return {
    type: 'basemap.add',
    label: '导入底图',
    apply(project) {
      if (!spec?.src || !(spec.naturalWidth > 0) || !(spec.naturalHeight > 0)) return project
      const crs = Number.isFinite(project?.crs?.scale) && project.crs.scale > 0 ? project.crs.scale : 1
      const nw = Math.round(spec.naturalWidth)
      const nh = Math.round(spec.naturalHeight)
      // 100% 视图（1000 px/km）下 1 图片像素 = 1 m
      const worldWidth = roundCoord(nw / (METERS_PER_KM * crs))
      const worldHeight = roundCoord(nh / (METERS_PER_KM * crs))
      const cx = Number.isFinite(spec.centerX) ? spec.centerX : 0
      const cy = Number.isFinite(spec.centerY) ? spec.centerY : 0
      const bm = {
        id: nextId(createIds(project), 'basemap').id,
        src: String(spec.src),
        originalName: String(spec.originalName || '底图'),
        x: roundCoord(cx - worldWidth / 2),
        y: roundCoord(cy - worldHeight / 2),
        worldWidth,
        worldHeight,
        naturalWidth: nw,
        naturalHeight: nh,
        rotation: 0,
        placement: spec.placement === 'bottom' ? 'bottom' : 'top',
        visible: true,
        locked: false,
        scaleLocked: true,
        opacity: clampOpacity(spec.opacity, 0.5),
      }
      return { ...project, basemaps: [...(project.basemaps ?? []), bm] }
    },
  }
}

/** 更新指定底图属性（位置 / 尺寸 / 旋转 / 透明度 / 叠放位置 / 显隐 / 锁定 / 手动缩放锁） */
export function updateBasemapCommand(id, patch) {
  return {
    type: 'basemap.update',
    label: '更新底图',
    apply(project) {
      const list = project?.basemaps ?? []
      const idx = list.findIndex((b) => b && b.id === id)
      if (idx < 0 || !patch || typeof patch !== 'object') return project
      const cur = list[idx]
      const next = { ...cur }
      let changed = false
      if (patch.originalName !== undefined && String(patch.originalName) !== cur.originalName) {
        next.originalName = String(patch.originalName) || '底图'
        changed = true
      }
      if (patch.x !== undefined && Number.isFinite(Number(patch.x))) {
        const v = roundCoord(Number(patch.x))
        if (v !== cur.x) {
          next.x = v
          changed = true
        }
      }
      if (patch.y !== undefined && Number.isFinite(Number(patch.y))) {
        const v = roundCoord(Number(patch.y))
        if (v !== cur.y) {
          next.y = v
          changed = true
        }
      }
      if (patch.worldWidth !== undefined && Number(patch.worldWidth) > 0) {
        const v = roundCoord(Number(patch.worldWidth))
        if (v !== cur.worldWidth) {
          next.worldWidth = v
          changed = true
        }
      }
      if (patch.worldHeight !== undefined && Number(patch.worldHeight) > 0) {
        const v = roundCoord(Number(patch.worldHeight))
        if (v !== cur.worldHeight) {
          next.worldHeight = v
          changed = true
        }
      }
      if (patch.rotation !== undefined && Number.isFinite(Number(patch.rotation))) {
        const v = normalizeAngle(Number(patch.rotation))
        if (v !== cur.rotation) {
          next.rotation = v
          changed = true
        }
      }
      if (patch.opacity !== undefined) {
        const v = clampOpacity(patch.opacity, cur.opacity ?? 0.5)
        if (v !== cur.opacity) {
          next.opacity = v
          changed = true
        }
      }
      if (patch.placement === 'top' || patch.placement === 'bottom') {
        if (patch.placement !== cur.placement) {
          next.placement = patch.placement
          changed = true
        }
      }
      if (patch.visible !== undefined) {
        const v = Boolean(patch.visible)
        if (v !== cur.visible) {
          next.visible = v
          changed = true
        }
      }
      if (patch.locked !== undefined) {
        const v = Boolean(patch.locked)
        if (v !== cur.locked) {
          next.locked = v
          changed = true
        }
      }
      if (patch.scaleLocked !== undefined) {
        const v = Boolean(patch.scaleLocked)
        if (v !== cur.scaleLocked) {
          next.scaleLocked = v
          changed = true
        }
      }
      if (!changed) return project
      const nextList = list.slice()
      nextList[idx] = next
      return { ...project, basemaps: nextList }
    },
  }
}

/** 按增量平移单张底图 */
export function moveBasemapCommand(id, dx, dy) {
  return {
    type: 'basemap.move',
    label: '移动底图',
    apply(project) {
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return project
      const list = project?.basemaps ?? []
      const idx = list.findIndex((b) => b && b.id === id)
      if (idx < 0) return project
      const cur = list[idx]
      const nextList = list.slice()
      nextList[idx] = { ...cur, x: roundCoord((cur.x || 0) + dx), y: roundCoord((cur.y || 0) + dy) }
      return { ...project, basemaps: nextList }
    },
  }
}

/** 主画布两点校准底图比例（1px → m 映射，仅改该底图世界尺寸与锚点） */
export function calibrateBasemapCommand(id, worldA, worldB, realMeters) {
  return {
    type: 'basemap.calibrate',
    label: '校准底图比例',
    apply(project) {
      const list = project?.basemaps ?? []
      const idx = list.findIndex((b) => b && b.id === id)
      if (idx < 0) return project
      const cur = list[idx]
      const crs = Number.isFinite(project?.crs?.scale) && project.crs.scale > 0 ? project.crs.scale : 1
      const res = calibrateBasemapByPoints(cur, worldA, worldB, realMeters, crs)
      if (!res) return project
      const nextList = list.slice()
      nextList[idx] = {
        ...cur,
        x: res.x,
        y: res.y,
        worldWidth: res.worldWidth,
        worldHeight: res.worldHeight,
      }
      return { ...project, basemaps: nextList }
    },
  }
}

/** 删除指定底图 */
export function deleteBasemapCommand(id) {
  return {
    type: 'basemap.delete',
    label: '删除底图',
    apply(project) {
      const list = project?.basemaps ?? []
      if (!list.some((b) => b && b.id === id)) return project
      return { ...project, basemaps: list.filter((b) => b && b.id !== id) }
    },
  }
}

export const BASEMAP_COMMANDS = {
  addBasemap: addBasemapCommand,
  updateBasemap: updateBasemapCommand,
  moveBasemap: moveBasemapCommand,
  calibrateBasemap: calibrateBasemapCommand,
  deleteBasemap: deleteBasemapCommand,
}
