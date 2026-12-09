/**
 * 黄金样本生成器 · 006 / 007 / 008（第 8 章波次 0）
 *
 * 001–005 是手写的小样本（可读、可 review、进仓库）；
 * 006–008 是**规模**样本，手写没有意义，必须生成 —— 而且必须**确定性生成**
 * （同一个 seed 永远得到同一份数据，否则性能数字和回归结果不可比）。
 *
 * 用法：
 * ```bash
 * node tests/fixtures/generate.mjs                 # 生成 006 / 007
 * node tests/fixtures/generate.mjs --only=008      # 生成 200 万节点（约 170MB，需 --max-old-space-size=4096）
 * node tests/fixtures/generate.mjs --out=D:/tmp/fx # 换输出目录
 * ```
 *
 * 产物落在 `tests/fixtures/generated/`（**不进仓库**，见 .gitignore）：
 * | 文件 | 规模 | 用途 |
 * |---|---|---|
 * | 006-dense-1k.json | 100 条 × 10 节点 = 1,000 | 常规渲染 |
 * | 007-dense-10k.json | 1,000 条 × 10 节点 = 10,000 | 中等规模 |
 * | 008-full-2m.json | 40,000 条 × 50 节点 = 2,000,000 | 性能（第 7 章） |
 *
 * 测试用 `buildDenseProject()` 在内存里直接建，不读文件（规则 6：独立测试，不起浏览器）。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 确定性 PRNG（mulberry32）：同 seed 必得同序列 */
export function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 样本规格（与第 8 章表格一致） */
export const DENSE_SPECS = {
  '006': { roads: 100, nodesPerRoad: 10, seed: 6006, extent: 10 },
  '007': { roads: 1000, nodesPerRoad: 10, seed: 7007, extent: 20 },
  '008': { roads: 40000, nodesPerRoad: 50, seed: 8008, extent: 60 },
}

const CATEGORIES = ['secondary', 'primary', 'branch']
const STYLES = {
  secondary: { width: 8, fill: '#FFFFFF', stroke: '#BBC3BF' },
  primary: { width: 12, fill: '#FBEDC0', stroke: '#F7CF91' },
  branch: { width: 4, fill: '#FFFFFF', stroke: '#BBC3BF' },
}

function round6(v) {
  const r = Math.round((v + Number.EPSILON) * 1e6) / 1e6
  return r === 0 ? 0 : r
}

/**
 * 生成一张"平行路网 + 抖动节点"的确定性地图（只求规模，不求好看）。
 * @param {{roads?:number, nodesPerRoad?:number, seed?:number, extent?:number}} [spec]
 * @returns {import('../../src/l2-scene/types.js').Project}
 */
export function buildDenseProject(spec = {}) {
  const { roads, nodesPerRoad, seed, extent } = { ...DENSE_SPECS['006'], ...spec }
  if (!(roads > 0) || !(nodesPerRoad >= 2)) throw new Error('[generate] roads / nodesPerRoad 非法')

  const rand = mulberry32(seed)
  const margin = extent * 0.08
  const span = extent - margin * 2
  // 平行路按"车道号"分布，横向与纵向各一半
  const lanesPerDirection = Math.max(1, Math.ceil(roads / 2))
  const pitch = span / (lanesPerDirection + 1)
  const jitter = pitch * 0.2

  const out = []
  for (let i = 0; i < roads; i++) {
    const horizontal = i % 2 === 0
    const lane = Math.floor(i / 2)
    const fixed = margin + pitch * (lane + 1)
    const points = []
    let prev = fixed
    for (let k = 0; k < nodesPerRoad; k++) {
      const t = nodesPerRoad === 1 ? 0.5 : k / (nodesPerRoad - 1)
      const along = margin + span * t
      // 沿路方向的抖动是累积的（形成弯折），垂直方向的小抖动避免完全共线
      prev = fixed + (rand() - 0.5) * jitter * 2
      const x = horizontal ? along : prev
      const y = horizontal ? prev : along
      points.push(round6(x), round6(y), 0, round6(x), round6(y), round6(x), round6(y))
    }
    const category = CATEGORIES[i % CATEGORIES.length]
    out.push({
      id: `road_${i + 1}`,
      points,
      closed: false,
      z: 0,
      category,
      // 决策 D12：一条带子（迁移期口径），总宽 = style.width；step 与 width 等宽
      lanes: { count: 1, divided: false, separator: 0 },
      attach: { start: null, end: null },
      style: { ...STYLES[category], step: STYLES[category].width },
      styleRanges: [],
      spans: [],
      level: 0,
      structure: 'ground',
      oneway: 'no',
      drivingSide: 'right',
      properties: {},
      visible: true,
      locked: false,
      name: '',
      nameCustom: false,
    })
  }

  return {
    version: 9,
    crs: { type: 'local', scale: 1 },
    extent: { width: extent, height: extent },
    roads: out,
    regions: [],
    transitLines: [],
    rails: [],
    stations: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: `dense-${roads}x${nodesPerRoad}`, created: 0, modified: 0 },
  }
}

/* ── CLI ─────────────────────────────────────────────────────── */

function parseArgs(argv) {
  const opts = { only: ['006', '007'], out: join(HERE, 'generated') }
  for (const arg of argv) {
    const m = /^--(\w+)=(.*)$/.exec(arg)
    if (!m) continue
    if (m[1] === 'only') opts.only = m[2].split(',').map((s) => s.trim()).filter(Boolean)
    else if (m[1] === 'out') opts.out = resolve(m[2])
  }
  return opts
}

function main() {
  const { only, out } = parseArgs(process.argv.slice(2))
  mkdirSync(out, { recursive: true })
  for (const key of only) {
    const spec = DENSE_SPECS[key]
    if (!spec) {
      console.error(`[generate] 未知样本：${key}（可选 ${Object.keys(DENSE_SPECS).join(' / ')}）`)
      continue
    }
    const t0 = Date.now()
    const project = buildDenseProject(spec)
    const json = JSON.stringify(project)
    const file = join(out, `${key}-${key === '006' ? 'dense-1k' : key === '007' ? 'dense-10k' : 'full-2m'}.json`)
    writeFileSync(file, json)
    const nodes = project.roads.length * spec.nodesPerRoad
    console.log(
      `[generate] ${key}: ${project.roads.length} 路 / ${nodes} 节点 / ${(json.length / 1e6).toFixed(1)} MB / ${Date.now() - t0} ms -> ${file}`,
    )
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
