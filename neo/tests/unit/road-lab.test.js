import { describe, expect, it } from 'vitest'
import { LAB_SIZE, buildRoadLab, checkRoadLab } from '../../tools/make-road-lab.mjs'
import { migrate, projectStats, validate } from '../../src/l0-model/schema.js'
import { expandSection } from '../../src/l1-profile/section.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { createCanvasBackend } from '../../src/l3-backend/canvas.js'

const CELL = LAB_SIZE / 3
const STRIDE = 7

/** 造一个假 canvas（只记录调用） */
function fakeCanvas() {
  const calls = []
  const ctx = new Proxy(
    {},
    {
      get: (_t, prop) => (typeof prop === 'symbol' ? undefined : (...args) => calls.push([prop, ...args])),
      set: () => true,
    },
  )
  return { width: 0, height: 0, style: {}, ctx, calls, getContext: () => ctx }
}

function nodesOf(points) {
  const out = []
  for (let k = 0; k + 1 < points.length; k += STRIDE) out.push({ x: points[k], y: points[k + 1] })
  return out
}

describe('road-lab：断言全绿（第 8 章"三层判定"的第一、二层）', () => {
  const project = buildRoadLab()
  const { results, failed, pending } = checkRoadLab(project)

  it('所有可自动化的断言都通过', () => {
    const bad = results.filter((r) => !r.ok && !r.pending)
    expect(bad.map((r) => `${r.zone}/${r.name}: ${r.detail}`)).toEqual([])
    expect(failed).toBe(0)
  })

  it('pending 只有依赖后续波次的那些（不会悄悄多出来）', () => {
    const pendingNames = results.filter((r) => r.pending).map((r) => `${r.zone}/${r.name}`)
    expect(pendingNames.sort()).toEqual(
      [
        // B 区：simplify 已实现，但 tools 里的断言接线留到波次 2
        'B/简化后最大偏差 ≤ 阈值',
        // 合并命令在 l5-commands（E 线）
        'H/相接合并成一条（命令语义）',
      ].sort(),
    )
    // 2026-12-02：端帽（caps）、跨层求交（overlap）已由真实实现接管，D / F / G 三条转 PASS
    expect(pending).toBe(2)
  })

  it('F 区跨层顺序：隧道整条 < 地面路整条 < 桥整条（覆盖包括 casing）', () => {
    const project = migrate(buildRoadLab())
    const view = { scale: 200, baseX: 5, baseY: 5, offsetX: 400, offsetY: 400, width: 800, height: 800, dpr: 1 }
    const order = buildScene(project, view, { cullExpand: 4 }).items.map((i) => i.key)
    const tCasing = order.indexOf('casing:labF_tunnel:0')
    const gCasing = order.indexOf('casing:labF_ground:0')
    const gSurface = order.indexOf('surface:labF_ground:0')
    const bCasing = order.indexOf('casing:labF_bridge:0')
    const bSurface = order.indexOf('surface:labF_bridge:0')
    expect(tCasing).toBeGreaterThan(-1)
    expect(gCasing).toBeGreaterThan(-1)
    // 隧道整条在地面路之前（被地面路盖住）
    expect(tCasing).toBeLessThan(gCasing)
    // 桥整条在地面路之后（桥的 casing 也要盖住地面路的路面）
    expect(bCasing).toBeGreaterThan(gSurface)
    expect(bSurface).toBeGreaterThan(bCasing)
  })

  it('G 区匝道配色跟随主路（不是支路白）', () => {
    const project = buildRoadLab()
    const main = project.roads.find((r) => r.id === 'labG_main')
    const ramp = project.roads.find((r) => r.id === 'labG_ramp')
    const merge = project.roads.find((r) => r.id === 'labG_merge')
    expect(main.category).toBe('expressway')
    for (const r of [ramp, merge]) {
      expect(r.category).toBe(main.category)
      expect(r.style.fill).toBe(main.style.fill)
      expect(r.style.stroke).toBe(main.style.stroke)
      expect(r.style.width).toBeLessThan(main.style.width) // 匝道更窄
    }
  })

  it('九宫格各格都在自己的格子里（不串格）', () => {
    const zones = [
      ['labA_', 0, 0],
      ['labB_', 1, 0],
      ['labC_', 2, 0],
      ['labD_', 0, 1],
      ['labE_', 1, 1],
      ['labF_', 2, 1],
      ['labG_', 0, 2],
      ['labH_', 1, 2],
      ['labI_', 2, 2],
    ]
    for (const [prefix, col, row] of zones) {
      const roads = project.roads.filter((r) => r.id.startsWith(prefix))
      expect(roads.length, `${prefix} 没有路`).toBeGreaterThan(0)
      for (const road of roads) {
        for (const p of nodesOf(road.points)) {
          expect(p.x, `${road.id} x 越界`).toBeGreaterThanOrEqual(col * CELL)
          expect(p.x, `${road.id} x 越界`).toBeLessThanOrEqual((col + 1) * CELL)
          expect(p.y, `${road.id} y 越界`).toBeGreaterThanOrEqual(row * CELL)
          expect(p.y, `${road.id} y 越界`).toBeLessThanOrEqual((row + 1) * CELL)
        }
      }
    }
  })

  it('全局都在 10×10 内，且没有退化路（≥2 节点）', () => {
    for (const road of project.roads) {
      expect(road.points.length / STRIDE).toBeGreaterThanOrEqual(2)
      for (const p of nodesOf(road.points)) {
        expect(p.x).toBeGreaterThanOrEqual(0)
        expect(p.x).toBeLessThanOrEqual(LAB_SIZE)
        expect(p.y).toBeGreaterThanOrEqual(0)
        expect(p.y).toBeLessThanOrEqual(LAB_SIZE)
      }
    }
  })
})

describe('road-lab：可复现与数据契约', () => {
  it('同参数两次生成完全一致（否则断言与性能数字都不可比）', () => {
    expect(buildRoadLab()).toEqual(buildRoadLab())
  })

  it('生成物能过 validate 并直接 migrate（当前版本幂等）', () => {
    const p = buildRoadLab()
    expect(validate(p)).toBe(true)
    const before = structuredClone(p)
    expect(migrate(p)).toEqual(before)
  })

  it('压力版：I 区按 stress 倍数放大（第 8 章"I 区 ×50"）', () => {
    const small = buildRoadLab({ stress: 1, fillerRoads: 10 })
    const big = buildRoadLab({ stress: 5, fillerRoads: 10 })
    const fillers = (p) => p.roads.filter((r) => r.id.startsWith('labI_fill_')).length
    expect(fillers(small)).toBe(10)
    expect(fillers(big)).toBe(50)
    // 常规版整图约 200 条：I 区 filler 默认 200
    expect(buildRoadLab().roads.length).toBeGreaterThanOrEqual(200)
  })

  it('E 区 5 条车道组合的总宽与奇偶分配（D12 取代 D2 的 band 计数）', () => {
    const roads = buildRoadLab().roads.filter((r) => r.id.startsWith('labE_'))
    expect(roads).toHaveLength(5)
    const byId = Object.fromEntries(roads.map((r) => [r.id, r]))
    const total = (id) => {
      const r = byId[id]
      return r.lanes.count * r.style.width + (r.lanes.divided ? r.lanes.separator : 0)
    }
    expect(total('labE_oneway')).toBeCloseTo(4, 10) // 1 道 × 4
    expect(total('labE_2lane')).toBeCloseTo(8, 10) // 2 道 × 4（不分隔）
    expect(total('labE_4lane')).toBeCloseTo(12, 10) // 4 × 2.5 + 2
    expect(total('labE_6lane')).toBeCloseTo(22.5, 10) // 6 × 3.25 + 3
    expect(total('labE_odd')).toBeCloseTo(11, 10) // 3 × 3 + 2

    // 奇数 3 车道：左侧 2 条、右侧 1 条
    const odd = byId.labE_odd
    const s = expandSection({ width: odd.style.width, step: odd.style.step, count: odd.lanes.count, divided: odd.lanes.divided, separator: odd.lanes.separator })
    expect(s.cwL).toBeCloseTo(6, 10)
    expect(s.cwR).toBeCloseTo(3, 10)
    expect(s.delta).toBeCloseTo(-1.5, 10)
  })
})

describe('road-lab：能画（端到端）', () => {
  it('正式 buildScene 全量渲染 road-lab：draw call 数与 item 数一致、0 跳过', () => {
    const project = migrate(buildRoadLab())
    const view = { scale: 60, baseX: 5, baseY: 5, offsetX: 500, offsetY: 500, width: 1000, height: 1000, dpr: 1 }
    const scene = buildScene(project, view)
    const stats = createCanvasBackend({ canvas: fakeCanvas() }).render(scene)
    // 决策 D12 · 12.3：分离路是两段独立道路（E 区 3 条）；混合端帽的路按端拆段（坑 7）
    const divided = project.roads.filter((r) => r.lanes.divided).length
    expect(divided).toBe(3)
    const minExpected = project.roads.length * 2 + divided * 2 + project.rails.length
    expect(scene.items.length).toBeGreaterThanOrEqual(minExpected)
    expect(stats.items).toBe(scene.items.length)
    // 正式 buildScene 带出 D13 沿路文字（逐字描边+填充），故 drawCalls ≥ items 且零跳过
    expect(stats.drawCalls).toBeGreaterThanOrEqual(scene.items.length)
    expect(stats.skipped).toBe(0)
    expect(projectStats(project).nodes).toBeGreaterThan(400)
  })

  it('分离路的 key 用 :L / :R 区分两条车行道，未分离路沿用 :0', () => {
    const project = migrate(buildRoadLab())
    const view = { scale: 60, baseX: 5, baseY: 5, offsetX: 500, offsetY: 500, width: 1000, height: 1000, dpr: 1 }
    const keys = buildScene(project, view).items.map((i) => i.key)
    for (const side of ['L', 'R']) {
      expect(keys).toContain(`casing:labE_4lane:${side}`)
      expect(keys).toContain(`surface:labE_4lane:${side}`)
    }
    expect(keys).toContain('casing:labE_2lane:0')
    expect(keys.filter((k) => k.startsWith('casing:labE_4lane')).length).toBe(2)
  })
})
