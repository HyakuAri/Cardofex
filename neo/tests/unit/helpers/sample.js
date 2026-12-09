/**
 * 测试用：把一条路按**弧长等距**采样成折线（比较"改前 / 改后"形状用）。
 *
 * 为什么按弧长而不是按节点：插点 / 删点会改变节点数，按节点比没有意义；
 * 等距采样让两份形状可以直接逐点比距离（E-4.1 的 P3"采样差 ≤1e-6"就是这么验的）。
 */

import { pointAtDistance, pointsLength } from '../../../src/l0-geom/bezier.js'

/**
 * @param {number[]} points stride-7 节点数组
 * @param {number} [count] 采样段数（返回 count+1 个点）
 * @param {boolean} [closed]
 * @returns {Array<{x:number, y:number}>}
 */
export function sampleRoad(points, count = 64, closed = false) {
  const total = pointsLength(points, closed)
  const out = []
  for (let i = 0; i <= count; i++) {
    const p = pointAtDistance(points, total > 0 ? (total * i) / count : 0, { closed })
    out.push({ x: p.x, y: p.y })
  }
  return out
}
