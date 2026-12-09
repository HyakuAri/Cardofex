/**
 * 存档 v8 · 自定义区划地块（custom：描边 / 虚线 / 填充透明度 / z=-0.5）单元测试
 */

import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { REGION_BASE_TYPES } from '../../src/l0-model/catalog.js'
import { PROJECT_VERSION, migrate } from '../../src/l0-model/schema.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { createCanvasBackend } from '../../src/l3-backend/canvas.js'
import { sceneToSvg } from '../../src/l3-backend/svg.js'
import { createRegion } from '../../src/l5-commands/region.js'
import { updateRegionStyle, updateRegionStyleCommand } from '../../src/l5-commands/region-style.js'

const square = (x, y, s = 2) => [
  x, y, 0, x, y, x, y,
  x + s, y, 0, x + s, y, x + s, y,
  x + s, y + s, 0, x + s, y + s, x + s, y + s,
  x, y + s, 0, x, y + s, x, y + s,
]

const view = createView({ scale: 100, baseX: 2, baseY: 2, offsetX: 300, offsetY: 300, width: 600, height: 600 })

describe('存档 v8 · custom 自定义区划地块', () => {
  it('v7 无损自动迁移到 v8；custom 固定在 z=-0.5（高于 water=-1，低于道路 0）', () => {
    const p = migrate({
      version: 7,
      roads: [],
      regions: [
        { id: 'r_water', type: 'water', points: square(0, 0) },
        { id: 'r_custom', type: 'custom', points: square(0, 0) },
      ],
      rails: [],
      pois: [],
    })
    expect(p.version).toBe(PROJECT_VERSION)
    expect(PROJECT_VERSION).toBeGreaterThanOrEqual(8)

    const [water, custom] = p.regions
    expect(water.z).toBe(-1)
    expect(water.stroke).toBeUndefined()
    expect(custom.type).toBe('custom')
    expect(custom.z).toBe(-0.5)
    expect(custom.z).toBeGreaterThan(REGION_BASE_TYPES.water.z)
    expect(custom.z).toBeLessThan(0)
    expect(custom.fillOpacity).toBeCloseTo(0.22, 6)
    expect(custom.stroke).toBe('#5B8DEF')
    expect(custom.strokeWidth).toBe(2)
    expect(custom.dash).toEqual([8, 4])
    // 节点 z 同步到 -0.5
    for (let k = 2; k < custom.points.length; k += 7) expect(custom.points[k]).toBe(-0.5)
  })

  it('建场景排序：custom 始终画在 water 之上、道路之下，并正确导出 SVG fill-opacity 与 stroke-dasharray', () => {
    const p = migrate({
      version: 8,
      roads: [
        {
          id: 'road_1',
          category: 'secondary',
          level: 0,
          points: [0, 1, 0, 0, 1, 0, 1, 4, 1, 0, 4, 1, 4, 1],
        },
      ],
      regions: [
        { id: 'r_water', type: 'water', points: square(0, 0, 4) },
        {
          id: 'r_zone',
          type: 'custom',
          fill: '#FF6B6B',
          fillOpacity: 0.3,
          stroke: '#D93838',
          strokeWidth: 3,
          dash: [10, 5],
          points: square(1, 1, 2),
        },
      ],
      rails: [],
      pois: [],
    })

    const scene = buildScene(p, view)
    const iWater = scene.items.findIndex((i) => i.key === 'area:r_water:0')
    const iZone = scene.items.findIndex((i) => i.key === 'area:r_zone:0')
    const iRoad = scene.items.findIndex((i) => i.kind === 'casing')
    expect(iWater).toBeGreaterThanOrEqual(0)
    expect(iWater).toBeLessThan(iZone)
    expect(iZone).toBeLessThan(iRoad)
    expect(scene.items[iZone].style).toMatchObject({
      fill: '#FF6B6B',
      fillOpacity: 0.3,
      stroke: '#D93838',
      width: 3,
      dash: [10, 5],
    })

    const { svg } = sceneToSvg(scene)
    expect(svg).toContain('fill-opacity="0.3"')
    expect(svg).toContain('stroke="#D93838"')
    expect(svg).toContain('stroke-dasharray="10 5"')
  })

  it('Canvas 后端绘制 custom 地块时分别应用 fillOpacity 与 setLineDash', () => {
    const p = migrate({
      version: 8,
      roads: [],
      regions: [
        {
          id: 'r_zone',
          type: 'custom',
          fill: '#5B8DEF',
          fillOpacity: 0.25,
          stroke: '#1E40AF',
          strokeWidth: 2,
          dash: [6, 3],
          points: square(1, 1, 2),
        },
      ],
      rails: [],
      pois: [],
    })
    const scene = buildScene(p, view)
    const calls = []
    const ctx = {
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      bezierCurveTo() {},
      closePath() {},
      setLineDash(arr) {
        calls.push({ op: 'dash', arr: arr.slice() })
      },
      fill() {
        calls.push({ op: 'fill', alpha: this.globalAlpha, style: this.fillStyle })
      },
      stroke() {
        calls.push({ op: 'stroke', alpha: this.globalAlpha, style: this.strokeStyle, lw: this.lineWidth })
      },
    }
    const fakeCanvas = { width: 600, height: 600, style: {}, getContext: () => ctx }
    const backend = createCanvasBackend({ canvas: fakeCanvas, dpr: 1 })
    backend.render(scene)

    const fillCall = calls.find((c) => c.op === 'fill')
    const dashCall = calls.find((c) => c.op === 'dash')
    const strokeCall = calls.find((c) => c.op === 'stroke')
    expect(fillCall).toMatchObject({ alpha: 0.25, style: '#5B8DEF' })
    expect(dashCall.arr.length).toBe(2)
    expect(dashCall.arr[0]).toBeCloseTo(6 / 100, 5)
    expect(strokeCall).toMatchObject({ alpha: 1, style: '#1E40AF' })
  })

  it('createRegion + updateRegionStyleCommand 支持新建 custom 与切换类型/描边/虚线/实线/透明度', () => {
    const base = migrate({ version: 8, roads: [], regions: [], rails: [], pois: [] })
    const created = createRegion(base, {
      type: 'custom',
      points: square(0, 0),
      fill: '#22C55E',
      fillOpacity: 0.15,
      stroke: '#15803D',
      strokeWidth: 2.5,
      dash: null,
    })
    expect(created.region.type).toBe('custom')
    expect(created.region.z).toBe(-0.5)
    expect(created.region.dash).toBeNull()

    // 幂等无变更返回原对象
    expect(updateRegionStyle(created.project, created.region.id, { strokeWidth: 2.5 })).toBe(created.project)

    // 改为虚线与半透明
    const cmd = updateRegionStyleCommand(created.region.id, { dash: [12, 6], fillOpacity: 0.4, strokeWidth: 4 })
    const updated = cmd.apply(created.project)
    expect(updated.regions[0]).toMatchObject({ dash: [12, 6], fillOpacity: 0.4, strokeWidth: 4 })

    // 切回 land → 清除描边字段且同步 z=-3
    const asLand = updateRegionStyle(updated, created.region.id, { type: 'land' })
    expect(asLand.regions[0].type).toBe('land')
    expect(asLand.regions[0].z).toBe(-3)
    expect(asLand.regions[0].stroke).toBeUndefined()
    expect(asLand.regions[0].dash).toBeUndefined()
    expect(asLand.regions[0].points[2]).toBe(-3)
  })
})
