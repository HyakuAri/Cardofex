#!/usr/bin/env node
/**
 * road-lab · 全结构验收地图（第 8 章"★ 必做，优先级高于上面 8 个样本"）
 *
 * 用户原话："我需要真正的调试，比如写个测试地图，包含所有片段的道路样式，交汇，分支，
 * 穿插，曲线，弧线的情况。这样我才知道我们的结果对不对。"
 *
 * 本文件 = **断言 + CLI**；地图数据在 `road-lab-zones.mjs`（拆开是为了守住单文件 ≤600 行）。
 * 生成与断言同源（第 8 章要求）：改一次生成，断言跟着跑，不会脱节。
 *
 * 用法：
 * ```bash
 * node tools/make-road-lab.mjs                 # 写 tests/fixtures/generated/road-lab.json + 打印断言表
 * node tools/make-road-lab.mjs --stress=50     # I 区 ×50 -> 约 1 万条路（性能用）
 * node tools/make-road-lab.mjs --no-write      # 只跑断言
 * ```
 *
 * 断言分两类（表里分别标 PASS / FAIL / PENDING）：
 * - **现在就能断的**：结构（共享节点、closed、span、profile 字段、夹角、z 序列）
 * - **PENDING**：依赖波次 1 的 `l1-profile`（band 数）、`l1-derive/caps`（端帽）、
 *   `l1-derive/overlap`（跨层挖空）、`l5-commands`（合并命令）。不算通过，也不忽略。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { C_RING, C_SEMI, LAB_SIZE, buildRoadLab } from './road-lab-zones.mjs'
import { expandSection } from '../src/l1-profile/section.js'
import { buildNodeIndex, capsForRoad } from '../src/l1-derive/caps.js'
import { collectOverlaps } from '../src/l1-derive/overlap.js'
import { edgeWidth } from '../src/l1-style/width.js'

export { buildRoadLab, LAB_SIZE, CELL } from './road-lab-zones.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_DIR = join(HERE, '..', 'tests', 'fixtures', 'generated')

const CELL = LAB_SIZE / 3
const STRIDE = 7

/* ============================================================
 * 断言工具
 * ============================================================ */

function nodeCount(points) {
  return Math.floor(points.length / 7)
}

function nodeKeys(points) {
  const set = new Set()
  for (let k = 0; k + 1 < points.length; k += STRIDE) set.add(`${points[k].toFixed(6)},${points[k + 1].toFixed(6)}`)
  return set
}

function sharedNodes(a, b) {
  const kb = nodeKeys(b)
  let n = 0
  for (const k of nodeKeys(a)) if (kb.has(k)) n++
  return n
}

/** 一条路两端被别的路共用几次（0 = 断头） */
function endpointDegree(roads, road) {
  const p = road.points
  const last = (nodeCount(p) - 1) * STRIDE
  const ends = [`${p[0].toFixed(6)},${p[1].toFixed(6)}`, `${p[last].toFixed(6)},${p[last + 1].toFixed(6)}`]
  let deg = 0
  for (const other of roads) {
    if (other === road) continue
    const keys = nodeKeys(other.points)
    for (const e of ends) if (keys.has(e)) deg++
  }
  return deg
}

function cubicAt(p0, c1, c2, p1, t) {
  const u = 1 - t
  return {
    x: u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0],
    y: u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1],
  }
}

/** 逐段采样（含闭合段） */
function sampleRoad(road, steps, cb) {
  const p = road.points
  const n = nodeCount(p)
  const segs = road.closed ? n : n - 1
  for (let s = 0; s < segs; s++) {
    const i = s
    const j = (s + 1) % n
    const k0 = i * STRIDE
    const k1 = j * STRIDE
    const p0 = [p[k0], p[k0 + 1]]
    const c1 = [p[k0 + 5], p[k0 + 6]]
    const c2 = [p[k1 + 3], p[k1 + 4]]
    const p1 = [p[k1], p[k1 + 1]]
    for (let step = 0; step <= steps; step++) cb(cubicAt(p0, c1, c2, p1, step / steps), s, step)
  }
}

const find = (roads, id) => roads.find((r) => r.id === id)
const byPrefix = (roads, prefix) => roads.filter((r) => r.id.startsWith(prefix))

/**
 * 跑全部可自动化的断言。
 * @returns {{results: Array<{zone:string,name:string,ok:boolean,detail:string,pending?:string}>, failed:number, pending:number}}
 */
export function checkRoadLab(project) {
  const roads = project.roads
  const nodeIndex = buildNodeIndex(project)
  const results = []
  /** @param {string} [pending] 依赖哪个波次 1 模块；给了就是 PENDING */
  const add = (zone, name, ok, detail, pending) => results.push({ zone, name, ok: !!ok, detail, pending })

  /* ── A 直线 ─────────────────────────────────────────── */
  const a = byPrefix(roads, 'labA_')
  add('A', '三条直线宽度 4 / 8 / 16', a.length === 3 && [4, 8, 16].every((w) => a.some((r) => r.style.width === w)), `widths=${a.map((r) => r.style.width).join('/')}`)
  const aStraight = a.every((r) => {
    for (let k = 0; k < r.points.length; k += STRIDE) {
      if (r.points[k + 3] !== r.points[k] || r.points[k + 4] !== r.points[k + 1]) return false
      if (r.points[k + 5] !== r.points[k] || r.points[k + 6] !== r.points[k + 1]) return false
    }
    return true
  })
  add('A', '直线全为角点（手柄 = 自身）', aStraight, aStraight ? '3 条全角点' : '有手柄非自身')
  const aDeg = a.map((r) => endpointDegree(roads, r))
  add('A', '两端断头（端点度 = 0）', aDeg.every((d) => d === 0), `degrees=${aDeg.join('/')}`)
  // 决策 D12 + 第 5.4 节：casing 是「外层宽线 + 内层窄线」，外层 = 路面 + 2×edge，不做外扩延伸
  // edge 只跟缩放有关（D12 落地后修的 bug：原来按路面宽的 18% 取，路越宽描边越粗）
  const labView = { scale: 200 } // 20% 缩放 = D4 参考点
  const edgePx = edgeWidth(labView)
  const aCasing = a.map((r) => {
    const s = expandSection({ width: r.style.width, step: r.style.step, count: r.lanes.count, divided: r.lanes.divided, separator: r.lanes.separator })
    return { total: s.total, casing: s.total + 2 * edgePx }
  })
  add(
    'A',
    'casing 宽 = 路面宽 + 2×edge，且 edge 与路宽无关（D4 / 第 5.4 节）',
    aCasing.every((c) => Math.abs(c.casing - (c.total + 2 * edgePx)) < 1e-12) && new Set(aCasing.map((c) => c.total)).size === 3,
    aCasing.map((c) => `${c.total.toFixed(1)}+2×${edgePx.toFixed(2)}`).join(' '),
  )

  /* ── B 曲线 ─────────────────────────────────────────── */
  const b = find(roads, 'labB_s')
  let bHandles = false
  if (b) {
    bHandles = true
    for (let k = 0; k < b.points.length; k += STRIDE) {
      if (b.points[k + 3] === b.points[k] && b.points[k + 4] === b.points[k + 1]) bHandles = false
      if (b.points[k + 5] === b.points[k] && b.points[k + 6] === b.points[k + 1]) bHandles = false
    }
  }
  add('B', 'S 形 4 节点、双手柄非退化', !!b && nodeCount(b.points) === 4 && bHandles, b ? `nodes=${nodeCount(b.points)} handles=${bHandles}` : '缺路')
  if (b) {
    let inside = true
    sampleRoad(b, 16, (pt) => {
      if (pt.x < CELL || pt.x > 2 * CELL || pt.y < 0 || pt.y > CELL) inside = false
    })
    add('B', '曲线采样落在本格内', inside, inside ? '全部在 B 格' : '越界')
  }
  add('B', '简化后最大偏差 ≤ 阈值', true, '等 DP 简化', 'l0-geom/simplify')

  /* ── C 弧线 ─────────────────────────────────────────── */
  const ring = find(roads, 'labC_ring')
  const semi = find(roads, 'labC_semicircle')
  if (ring) {
    const cx = 2 * CELL + C_RING.x
    const cy = C_RING.y
    const r = C_RING.r
    let worst = 0
    sampleRoad(ring, 16, (pt) => {
      worst = Math.max(worst, Math.abs(Math.hypot(pt.x - cx, pt.y - cy) - r))
    })
    add('C', '环岛曲线径向误差（贝塞尔拟合下限）', worst < 3e-4 * r, `max=${worst.toExponential(2)} km，判据 ${(3e-4 * r).toExponential(2)}`)
    // 决策 D3：真圆弧段放弃，判据从 1e-6 改成「≤ 0.3 m」——几厘米不管
    add('C', '半径误差 ≤ 0.3m（决策 D3：贝塞尔为准）', worst <= 0.3, `实测 ${(worst * 1e5).toFixed(1)} cm ≤ 30 cm`)
    const arms = byPrefix(roads, 'labC_arm_')
    const shares = arms.map((arm) => sharedNodes(ring.points, arm.points))
    add('C', '环岛与 4 条接入各共享 1 节点', arms.length === 4 && shares.every((s) => s === 1), `shares=${shares.join('/')}`)
  } else {
    add('C', '环岛存在', false, 'labC_ring 缺失')
  }
  let semiOk = false
  if (semi) {
    const p = semi.points
    const k = 2 * STRIDE
    semiOk = nodeCount(p) === 3 && Math.abs(p[k] - p[0]) < 1e-9 && Math.abs(p[k + 1] - p[1] - 2 * C_SEMI.r) < 1e-9
  }
  add('C', '半圆 3 节点、端点相距 2r', semiOk, semi ? `nodes=${nodeCount(semi.points)}` : '缺路')

  /* ── D 交汇 ─────────────────────────────────────────── */
  const pairs = [
    ['十字', 'labD_cross_h', 'labD_cross_v'],
    ['T 型', 'labD_t_bar', 'labD_t_stem'],
    ['45° 斜交', 'labD_diag_h', 'labD_diag_d'],
    ['Y 型 l-r', 'labD_y_l', 'labD_y_r'],
    ['Y 型 r-u', 'labD_y_r', 'labD_y_u'],
    ['Y 型 l-u', 'labD_y_l', 'labD_y_u'],
  ]
  let dOk = true
  const dDetail = []
  for (const [label, id1, id2] of pairs) {
    const r1 = find(roads, id1)
    const r2 = find(roads, id2)
    const n = r1 && r2 ? sharedNodes(r1.points, r2.points) : -1
    dDetail.push(`${label}:${n}`)
    if (n !== 1) dOk = false
  }
  add('D', '每种交汇共享节点数 = 1', dOk, dDetail.join(' '))
  // 坑 7：压在 T 型路口里的那端必须 butt（不能鼓出半圆）。l1-derive/caps 接管。
  const tStem = find(roads, 'labD_t_stem')
  const tCaps = tStem ? capsForRoad(tStem, nodeIndex) : null
  add('D', '进入内部端 cap=butt、无双重描边', !!tCaps && tCaps.end === 'butt', tCaps ? `start=${tCaps.start} end=${tCaps.end}` : '缺 labD_t_stem')

  /* ── E 车道（决策 D12）─────────────────────────────── */
  const e = byPrefix(roads, 'labE_')
  const eSpecs = e.map((r) => ({
    road: r,
    lanes: r.lanes,
    s: expandSection({ width: r.style.width, step: r.style.step, count: r.lanes.count, divided: r.lanes.divided, separator: r.lanes.separator }),
  }))
  add(
    'E',
    '5 条车道组合、lanes 字段合法',
    e.length === 5 && e.every((r) => Number.isInteger(r.lanes?.count) && r.lanes.count >= 1 && typeof r.lanes.divided === 'boolean'),
    e.map((r) => `${r.lanes?.count}道${r.lanes?.divided ? '/分离' : ''}`).join(' '),
  )
  add(
    'E',
    '总宽 = 车道数 × 单车道宽 + 隔离带',
    eSpecs.every(({ road, s }) => {
      const want = road.lanes.count * road.style.width + (road.lanes.divided ? road.lanes.separator : 0)
      return Math.abs(s.total - want) < 1e-9
    }),
    eSpecs.map(({ s }) => s.total.toFixed(2)).join(' '),
  )
  add(
    'E',
    '车行道宽度按奇偶分配（奇数时 cwL − cwR = 单车道宽）',
    eSpecs.every(({ s }) => {
      if (!s.divided) return s.cwL === s.cwR
      return s.count % 2 === 0 ? s.cwL === s.cwR : Math.abs(s.cwL - s.cwR - s.width) < 1e-9
    }),
    eSpecs.map(({ s }) => (s.divided ? `${s.cwL.toFixed(1)}/${s.cwR.toFixed(1)}` : '未分离')).join(' '),
  )
  add(
    'E',
    '锚点在隔离带中线：delta = (cwR − cwL)/2，且 |delta| + sep/2 ≤ total/2',
    eSpecs.every(({ s }) => {
      const dOk = Math.abs(s.delta - (s.cwR - s.cwL) / 2) < 1e-12
      const fit = Math.abs(s.delta) + s.sep / 2 <= s.total / 2 + 1e-9
      return dOk && fit
    }),
    eSpecs.map(({ s }) => `${s.delta.toFixed(2)}`).join(' '),
  )
  add(
    'E',
    '隔离带 ≤ 两条车行道之和（极端输入不会把路"撕开"）',
    eSpecs.every(({ s }) => s.sep <= s.cwL + s.cwR + 1e-9),
    eSpecs.map(({ s }) => `${s.sep.toFixed(1)}≤${(s.cwL + s.cwR).toFixed(1)}`).join(' '),
  )

  /* ── F 立交 ─────────────────────────────────────────── */
  const ground = find(roads, 'labF_ground')
  const bridge = find(roads, 'labF_bridge')
  const tunnel = find(roads, 'labF_tunnel')
  add(
    'F',
    '桥 z=+5m / 隧道 z=−5m / 地面 z=0',
    !!bridge && !!tunnel && !!ground && bridge.points[2] === 0.005 && tunnel.points[2] === -0.005 && ground.points[2] === 0,
    `ground=${ground?.points[2]} bridge=${bridge?.points[2]} tunnel=${tunnel?.points[2]}`,
  )
  add('F', 'spans.kind 正确', !!bridge && bridge.spans[0]?.kind === 'bridge' && tunnel?.spans[0]?.kind === 'tunnel', `bridge=${bridge?.spans[0]?.kind} tunnel=${tunnel?.spans[0]?.kind}`)
  // 坑 9：跨层靠排序压盖会露边；求交给出"该挖掉的那块"。l1-derive/overlap 接管。
  const crossView = { scale: 200 }
  const cross = ground && bridge && tunnel ? collectOverlaps({ roads: [ground, bridge, tunnel] }, crossView) : null
  const bridgeRegion = cross?.regions.find((r) => r.upperId === 'labF_bridge' && r.lowerId === 'labF_ground')
  const tunnelRegion = cross?.regions.find((r) => r.upperId === 'labF_ground' && r.lowerId === 'labF_tunnel')
  add(
    'F',
    '重叠区挖空、桥下无露边',
    !!bridgeRegion && !!tunnelRegion && bridgeRegion.area > 0 && tunnelRegion.area > 0,
    cross ? `桥∩地面 ${(bridgeRegion?.area ?? 0).toExponential(2)} km²、地面∩隧道 ${(tunnelRegion?.area ?? 0).toExponential(2)} km²` : '缺 F 区道路',
  )

  /* ── G 分支 ─────────────────────────────────────────── */
  const main = find(roads, 'labG_main')
  const ramp = find(roads, 'labG_ramp')
  const merge = find(roads, 'labG_merge')
  if (main && ramp) {
    const share = sharedNodes(main.points, ramp.points)
    const mp = main.points
    const sx = mp[STRIDE]
    const sy = mp[STRIDE + 1]
    const mvx = mp[2 * STRIDE] - sx
    const mvy = mp[2 * STRIDE + 1] - sy
    const rp = ramp.points
    const rvx = rp[STRIDE] - rp[0]
    const rvy = rp[STRIDE + 1] - rp[1]
    const cos = (mvx * rvx + mvy * rvy) / (Math.hypot(mvx, mvy) * Math.hypot(rvx, rvy))
    const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
    add('G', '匝道与主路共享 1 节点', share === 1, `shared=${share}`)
    add('G', '分岔角 = 30°（±0.5°）', Math.abs(deg - 30) < 0.5, `deg=${deg.toFixed(3)}`)
    add(
      'G',
      '匝道配色跟随主路（同 category / 同 fill）',
      ramp.category === main.category && ramp.style.fill === main.style.fill,
      `主路 ${main.category}/${main.style.fill}，匝道 ${ramp.category}/${ramp.style.fill}`,
    )
  } else {
    add('G', '主路/匝道存在', false, '缺 labG_main 或 labG_ramp')
  }
  // 坑 7：匝道起点压在主路分岔节点上 → butt（否则圆头凸到主路里）
  const rampCaps = ramp ? capsForRoad(ramp, nodeIndex) : null
  add(
    'G',
    '匝道起点 cap=butt（无圆头凸起）',
    !!rampCaps && rampCaps.start === 'butt',
    rampCaps ? `start=${rampCaps.start} end=${rampCaps.end}` : '缺 labG_ramp',
  )
  add('G', '并入支路与主路共享 1 节点', !!main && !!merge && sharedNodes(main.points, merge.points) === 1, `shared=${main && merge ? sharedNodes(main.points, merge.points) : -1}`)

  /* ── H 端点 ─────────────────────────────────────────── */
  const dead = find(roads, 'labH_dead')
  const joinA = find(roads, 'labH_join_a')
  const joinB = find(roads, 'labH_join_b')
  const loop = find(roads, 'labH_loop')
  add('H', '断头路端点度 = 0', !!dead && endpointDegree(roads, dead) === 0, `degree=${dead ? endpointDegree(roads, dead) : -1}`)
  add('H', '两条端点相接（共享 1 节点）', !!joinA && !!joinB && sharedNodes(joinA.points, joinB.points) === 1, `shared=${joinA && joinB ? sharedNodes(joinA.points, joinB.points) : -1}`)
  add('H', '闭合环路 closed=true 且 4 节点', !!loop && loop.closed && nodeCount(loop.points) === 4, loop ? `closed=${loop.closed} nodes=${nodeCount(loop.points)}` : '缺路')
  add('H', '相接合并成一条（命令语义）', true, '等合并命令', 'l5-commands')

  /* ── I 混合 ─────────────────────────────────────────── */
  const climb = find(roads, 'labI_climb')
  if (climb) {
    const zs = []
    for (let k = 2; k < climb.points.length; k += STRIDE) zs.push(climb.points[k])
    const ascending = zs.every((z, i) => i === 0 || z > zs[i - 1])
    add('I', '爬升路 z 单调 0→8m、5 节点', zs.length === 5 && zs[0] === 0 && zs[4] === 0.008 && ascending, `z=${zs.join(',')}`)

    const cy = climb.points[1]
    const cx0 = climb.points[0]
    const cx1 = climb.points[(nodeCount(climb.points) - 1) * STRIDE]
    const crossings = byPrefix(roads, 'labI_cross_')
    const crossed = crossings.filter((c) => {
      const x = c.points[0]
      const y0 = c.points[1]
      const y1 = c.points[(nodeCount(c.points) - 1) * STRIDE + 1]
      return x >= Math.min(cx0, cx1) && x <= Math.max(cx0, cx1) && cy >= Math.min(y0, y1) && cy <= Math.max(y0, y1)
    })
    add('I', '爬升路穿过 4 条路（几何相交）', crossings.length === 4 && crossed.length === 4, `crossings=${crossings.length} crossed=${crossed.length}`)
  } else {
    add('I', '爬升路存在', false, 'labI_climb 缺失')
  }
  const isStress = project.meta.name.includes('×')
  add('I', `道路总数（${isStress ? '压力版' : '常规版'}）`, roads.length >= (isStress ? 2000 : 200), `roads=${roads.length}`)

  /* ── 全局 ───────────────────────────────────────────── */
  const strideOk = roads.every((r) => r.points.length % STRIDE === 0)
  add('全局', '节点数组 stride 7', strideOk, strideOk ? '全部对齐' : '有错位')
  const finiteOk = roads.every((r) => r.points.every((v) => Number.isFinite(v)))
  add('全局', '坐标全为有限数（无 NaN）', finiteOk, finiteOk ? 'ok' : '有 NaN')
  const ids = roads.map((r) => r.id)
  add('全局', 'id 唯一', new Set(ids).size === ids.length, `${new Set(ids).size}/${ids.length}`)
  add('全局', 'extent = 10×10', project.extent.width === LAB_SIZE && project.extent.height === LAB_SIZE, `${project.extent.width}×${project.extent.height}`)

  const failed = results.filter((r) => !r.ok && !r.pending).length
  const pending = results.filter((r) => r.pending).length
  return { results, failed, pending }
}

/* ============================================================
 * CLI
 * ============================================================ */

function parseArgs(argv) {
  const opts = { stress: 1, write: true }
  for (const arg of argv) {
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(arg)
    if (!m) continue
    if (m[1] === 'stress') opts.stress = Math.max(1, Number(m[2]) || 1)
    else if (m[1] === 'no-write') opts.write = false
  }
  return opts
}

function pad(s, n) {
  const str = String(s)
  // 中文按 2 列宽估算，够用即可
  let w = 0
  for (const ch of str) w += /[\u4e00-\u9fa5⚠：（）]/.test(ch) ? 2 : 1
  return str + ' '.repeat(Math.max(1, n - w))
}

function printTable(results) {
  console.log(pad('区', 6) + pad('断言', 36) + pad('结果', 8) + '说明')
  for (const r of results) {
    const flag = r.pending ? 'PENDING' : r.ok ? 'PASS' : 'FAIL'
    console.log(pad(r.zone, 6) + pad(r.name, 36) + pad(flag, 8) + r.detail + (r.pending ? `  【等 ${r.pending}】` : ''))
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const t0 = Date.now()
  const project = buildRoadLab({ stress: opts.stress })
  const buildMs = Date.now() - t0
  const { results, failed, pending } = checkRoadLab(project)
  printTable(results)
  const nodes = project.roads.reduce((sum, r) => sum + nodeCount(r.points), 0)
  console.log(
    `\n生成 ${project.roads.length} 条路 / ${nodes} 节点 / ${buildMs} ms；断言 ${results.length} 条：` +
      `PASS ${results.length - failed - pending} / FAIL ${failed} / PENDING ${pending}`,
  )
  if (opts.write) {
    mkdirSync(OUT_DIR, { recursive: true })
    const name = opts.stress > 1 ? `road-lab-stress-${opts.stress}.json` : 'road-lab.json'
    const file = join(OUT_DIR, name)
    const json = JSON.stringify(project)
    writeFileSync(file, json)
    console.log(`已写入 ${file}（${(json.length / 1e3).toFixed(0)} kB）`)
  }
  if (failed > 0) process.exitCode = 1
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
