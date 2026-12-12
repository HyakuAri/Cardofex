/**
 * l4-tools · 框选（规范 §7：唯一入口 = `Ctrl` + 左键拖动）
 *
 * 纯函数：几何判定在 `l4-hit/index.js · boxTest`，落地在 `l4-hit/selection.js · settleBox`；
 * 这里只做"两点 → 归一化矩形"和"一次框选结算"的粘合，方便工具层与单测共用。
 *
 * 规范 §7 的硬约束（都在被调用的两个模块里，本文件不重复实现）：
 * - 方向性 = 没有（不做窗口 / 交叉）；
 * - **落子级**：道路产出点 / 段，地块产出角 / 边（E-5 定稿；不再升到要素级）；
 * - **没有上限**（E-5 定稿删掉 2000 条拒绝分支）；
 * - 排除锁定 / 隐藏 / 被过滤器关闭的。
 */

import { combinePaths } from '../l4-hit/path-selection.js'
import { boxTest } from '../l4-hit/index.js'
import { resolveBoxOperation, settleBox } from '../l4-hit/selection.js'

/**
 * 两个屏幕点 → 归一化矩形（`minX/minY/maxX/maxY`，CSS px）。
 * @param {{x:number,y:number}} start @param {{x:number,y:number}} current
 * @returns {{minX:number,minY:number,maxX:number,maxY:number}}
 */
export function boxRectOf(start, current) {
  const x1 = Number(start?.x) || 0
  const y1 = Number(start?.y) || 0
  const x2 = Number(current?.x) || 0
  const y2 = Number(current?.y) || 0
  return { minX: Math.min(x1, x2), minY: Math.min(y1, y2), maxX: Math.max(x1, x2), maxY: Math.max(y1, y2) }
}

/**
 * 框选一次结算。
 *
 * @param {{
 *   project: object, view: object, rect: {minX:number,minY:number,maxX:number,maxY:number},
 *   selection: object, modifiers: {shift?:boolean, alt?:boolean, ctrl?:boolean},
 *   scene?: object, filters?: object,
 * }} input
 * @returns {{selection:object, count:number, op:string, candidates:number, stats:object}}
 */
export function applyBoxSelect(input) {
  const { project, view, rect, selection, modifiers, scene, filters, spatial } = input
  const op = resolveBoxOperation(modifiers)
  const grouped = selection?.paths || selection?.wholePaths
  const replace = op === 'replace' || (op === 'add' && !grouped && !selection?.entries?.length)
  const hit = boxTest(project, view, rect, {
    scene, filters, spatial, compact: !!grouped || replace,
    keepSmallGroups: !!grouped && !replace, boxCache: input.boxCache,
  })
  const count = hit.stats.matched
  if (replace && hit.selection) {
    return { selection: hit.selection, count, op, candidates: count, stats: hit.stats }
  }
  if (grouped && !replace && (hit.selection || !count)) {
    const next = combinePaths(selection, hit.selection, op)
    return { selection: next, count, op, candidates: count, stats: hit.stats }
  }
  const outcome = settleBox(project, selection, hit.candidates, modifiers)
  return {
    selection: outcome.selection,
    count: outcome.count,
    op: outcome.op,
    candidates: hit.candidates.length,
    stats: hit.stats,
  }
}
