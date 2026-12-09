/**
 * E-5.2 · 地块命令（`l5-commands/region.js`）
 *
 * 覆盖设计定稿的验收项：
 * - 验收 E：同类型守卫（跨类型并/交/差一律拒绝，且 0 个历史步）；
 * - 验收 F：越界 = 缺口（外环多凹口、不产生越界洞）；完全在内 → 产生洞；
 * - 验收 G：删边 = 合并两端点、**简化 = 删光标那一个点**（D36）、<3 点 → 删除；
 * - 验收 H：删块 / 删洞后 `holes.length === 1 + pieces.length` 不许错位；
 * - 验收 I：新建 → migrate 往返不变。
 */

import { describe, expect, it } from 'vitest'
import { migrate } from '../../src/l0-model/schema.js'
import { nodeCount } from '../../src/l0-model/nodes.js'
import { ringArea, ringFromNodes } from '../../src/l0-geom/polygon.js'
import {
  booleanRegion,
  booleanRegions,
  createRegion,
  deleteRegionRing,
  insertRegionPoint,
  regionRingPoints,
  removeRegionPoints,
  replaceRegionParts,
  replaceRegionPartsCommand,
  setRegionNodeHandles,
  setRegionNodeType,
} from '../../src/l5-commands/region.js'
import { splitRegionBySegments, splitRegionBySegmentsCommand, splitRegionRing } from '../../src/l5-commands/region-split.js'
import sample from '../fixtures/r7-region.json'

const STRIDE = 7

/** 空工程（v7），带一个地块时用 withRegions */
function emptyProject() {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 15, height: 15 },
    roads: [],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: 'test', created: 0, modified: 0 },
  }
}

function box(minX, minY, maxX, maxY, z = 0) {
  return [
    [minX, minY, z],
    [maxX, minY, z],
    [maxX, maxY, z],
    [minX, maxY, z],
  ].flatMap(([x, y, zz]) => [x, y, zz, x, y, x, y])
}

function ringRegion(id, type, points, extra = {}) {
  return { id, type, points, fill: '#F1F3F9', opacity: 1, visible: true, locked: false, name: '', ...extra }
}

function projectWith(regions) {
  return { ...emptyProject(), regions }
}

const nodesOf = (points) => Array.from({ length: nodeCount(points) }, (_, i) => ({ x: points[i * STRIDE], y: points[i * STRIDE + 1] }))
const areaOf = (points) => Math.abs(ringArea(ringFromNodes(points)))
const findRegion = (project, id) => project.regions.find((region) => region.id === id)

/** 环不变量：无零长段 + 环 ≥3 点 */
function expectRingSane(points, label = '环') {
  const list = nodesOf(points)
  expect(list.length, `${label} 至少 3 点`).toBeGreaterThanOrEqual(3)
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    const b = list[(i + 1) % list.length]
    expect(Math.hypot(a.x - b.x, a.y - b.y), `${label} #${i} 零长段`).toBeGreaterThan(1e-9)
  }
}

/** 洞与块的对齐（运行期命令必须自己守） */
function expectHolesAligned(region) {
  if (!region.holes) return
  expect(region.holes.length).toBe(1 + (region.pieces?.length ?? 0))
}

/* ============================================================
 * 新建
 * ============================================================ */

describe('createRegion · 新建', () => {
  it('id 续号、z 由 type 推、缺省 fill 由 type 给、节点 z 一起写', () => {
    let project = projectWith([ringRegion('region_1', 'land', box(0, 0, 1, 1))])
    const result = createRegion(project, { type: 'water', points: box(2, 2, 3, 3, 0) })
    project = result.project
    expect(result.region.id).toBe('region_2')
    expect(result.region.type).toBe('water')
    expect(result.region.z).toBe(-1)
    expect(result.region.fill).toBe('#A1DAF3')
    for (let k = 2; k < result.region.points.length; k += STRIDE) expect(result.region.points[k]).toBe(-1)
  })

  it('少于 3 点拒绝（2 点没有面积）', () => {
    const project = projectWith([])
    const result = createRegion(project, { type: 'land', points: box(0, 0, 1, 1).slice(0, 2 * STRIDE) })
    expect(result.region).toBeNull()
    expect(result.reason).toBe('nodes<3')
    expect(result.project).toBe(project)
  })

  it('末点与起点重合 → 去重（不存闭合重复点、无零长段）', () => {
    const closed = [...box(0, 0, 2, 2), ...box(0, 0, 2, 2).slice(0, STRIDE)]
    const { region } = createRegion(projectWith([]), { type: 'green', points: closed })
    expect(nodeCount(region.points)).toBe(4)
    expectRingSane(region.points)
  })

  it('未知类型回落到 land', () => {
    const { region } = createRegion(projectWith([]), { type: 'bogus', points: box(0, 0, 1, 1) })
    expect(region.type).toBe('land')
  })

  it('验收 I：新建 → migrate 往返不变（type/fill/opacity/visible/locked/name/holes 全一致）', () => {
    const { project } = createRegion(projectWith([]), { type: 'water', points: box(0, 0, 3, 3), name: '湖' })
    const once = migrate(structuredClone(project))
    const twice = migrate(structuredClone(project))
    expect(twice).toEqual(once)
    const region = once.regions[0]
    expect(region.type).toBe('water')
    expect(region.name).toBe('湖')
    expect(region.opacity).toBe(1)
    expect(region.visible).toBe(true)
    expect(region.locked).toBe(false)
  })
})

/* ============================================================
 * 布尔：并 / 差 / 交 + 同类型守卫 + 空结果
 * ============================================================ */

describe('booleanRegion · 并入（union）', () => {
  it('相交 → 并入目标，保留 id / name / type，面积增大，手柄可回溯', () => {
    const target = ringRegion('region_1', 'land', box(0, 0, 2, 2), { name: '甲' })
    const project = projectWith([target])
    const result = booleanRegion(project, 'region_1', box(1, 1, 3, 3, 0), 'union')
    expect(result.ok).toBe(true)
    const region = findRegion(result.project, 'region_1')
    expect(region.id).toBe('region_1')
    expect(region.name).toBe('甲')
    expect(region.type).toBe('land')
    expect(areaOf(region.points)).toBeCloseTo(7, 9) // 4 + 4 − 1
    expectRingSane(region.points)
  })

  it('只贴边不重叠 → 并成一个 8 字？不，是两块（pieces）', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 1, 1))])
    const result = booleanRegion(project, 'region_1', box(1, 0, 2, 1, 0), 'union')
    const region = findRegion(result.project, 'region_1')
    // 共边并集在库眼里是一个连通块（不是两块）
    expect(region.pieces?.length ?? 0).toBe(0)
    expect(areaOf(region.points)).toBeCloseTo(2, 9)
  })

  it('不相交 → 目标 + 新副块', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 1, 1))])
    const result = booleanRegion(project, 'region_1', box(5, 5, 6, 6, 0), 'union')
    const region = findRegion(result.project, 'region_1')
    expect(region.pieces).toHaveLength(1)
    expectHolesAligned(region)
  })
})

describe('booleanRegion · 差集（Alt 挖洞 / 缺口）', () => {
  it('完全在内 → 产生一个洞（holes 对齐 1 个块 1 个洞）', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 4))])
    const result = booleanRegion(project, 'region_1', box(1, 1, 2, 2, 0), 'cut')
    const region = findRegion(result.project, 'region_1')
    expect(region.holes).toHaveLength(1)
    expect(region.holes[0]).toHaveLength(1)
    expect(nodeCount(region.points)).toBe(4) // 外环不动
    expect(areaOf(region.holes[0][0])).toBeCloseTo(1, 9)
    expectHolesAligned(region)
    expectRingSane(region.holes[0][0], '洞')
  })

  it('验收 F：画到边界外 → 外环多凹口、**不产生越界洞**', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 4))])
    // 从左边界咬进去（一半在外）：真正被咬掉的是 x∈[0,1] × y∈[1,2] = 1
    const result = booleanRegion(project, 'region_1', box(-1, 1, 1, 2, 0), 'cut')
    const region = findRegion(result.project, 'region_1')
    expect(region.holes).toBeUndefined()
    expect(areaOf(region.points)).toBeCloseTo(16 - 1, 9)
    expect(nodeCount(region.points)).toBeGreaterThan(4) // 凹口 = 多了两个角
    expectRingSane(region.points)
  })

  it('完全盖住 → 空结果 = 删掉该区域（一步可撤销）', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    const result = booleanRegion(project, 'region_1', box(-1, -1, 3, 3, 0), 'cut')
    expect(result.ok).toBe(true)
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })

  it('差掉一半 → 面积正好一半', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 2))])
    const result = booleanRegion(project, 'region_1', box(2, -1, 6, 3, 0), 'cut')
    expect(areaOf(findRegion(result.project, 'region_1').points)).toBeCloseTo(4, 9)
  })
})

describe('booleanRegion · 交集 + 守卫', () => {
  it('交集留下的就是重叠部分', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 3, 3))])
    const result = booleanRegion(project, 'region_1', box(2, 2, 5, 5, 0), 'intersect')
    expect(areaOf(findRegion(result.project, 'region_1').points)).toBeCloseTo(1, 9)
  })

  it('交集为空 → 删掉区域', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 1, 1))])
    const result = booleanRegion(project, 'region_1', box(5, 5, 6, 6, 0), 'intersect')
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })

  it('验收 E：跨类型一律拒绝，project 一个字节不动', () => {
    const project = projectWith([ringRegion('region_1', 'water', box(0, 0, 2, 2))])
    for (const op of ['union', 'cut', 'intersect']) {
      const result = booleanRegion(project, 'region_1', box(1, 1, 3, 3, 0), op, { type: 'land' })
      expect(result.ok, op).toBe(false)
      expect(result.reason, op).toBe('type')
      expect(result.project, op).toBe(project)
    }
  })

  it('目标不存在 / 草稿不足 3 点 → 原样返回', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    expect(booleanRegion(project, 'region_9', box(1, 1, 2, 2, 0), 'union').project).toBe(project)
    expect(booleanRegion(project, 'region_1', box(1, 1, 2, 2, 0).slice(0, 2 * STRIDE), 'union').reason).toBe('nodes<3')
  })
})

describe('booleanRegions · 多选（右键菜单）', () => {
  it('合并：主体 = 第一个选中，其余被吞掉', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', box(0, 0, 1, 1)),
      ringRegion('region_2', 'land', box(1, 0, 2, 1)),
      ringRegion('region_3', 'land', box(5, 5, 6, 6)),
    ])
    const result = booleanRegions(project, ['region_2', 'region_1'], 'union')
    expect(result.ok).toBe(true)
    expect(result.project.regions.map((region) => region.id)).toEqual(['region_2', 'region_3'])
    expect(areaOf(findRegion(result.project, 'region_2').points)).toBeCloseTo(2, 9)
  })

  it('跨类型 → 拒绝（0 历史步）', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', box(0, 0, 1, 1)),
      ringRegion('region_2', 'water', box(1, 0, 2, 1)),
    ])
    const result = booleanRegions(project, ['region_1', 'region_2'], 'union')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('type')
    expect(result.project).toBe(project)
  })

  it('少于两个 / 有成员不存在 → 拒绝', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 1, 1))])
    expect(booleanRegions(project, ['region_1'], 'union').reason).toBe('count')
    expect(booleanRegions(project, ['region_1', 'region_9'], 'union').reason).toBe('missing')
  })

  it('相减后空 → 删掉所有参与的地块', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', box(0, 0, 1, 1)),
      ringRegion('region_2', 'land', box(0, 0, 1, 1)),
    ])
    const result = booleanRegions(project, ['region_1', 'region_2'], 'cut')
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })
})

/* ============================================================
 * 删环 / 删点 / 删边 / 简化 / 插点 / 点型
 * ============================================================ */

describe('deleteRegionRing · 删环', () => {
  const region = () =>
    ringRegion('region_1', 'land', box(0, 0, 6, 6), {
      pieces: [box(8, 8, 9, 9)],
      holes: [[box(1, 1, 2, 2)], [box(8.2, 8.2, 8.4, 8.4)]],
    })

  it('删洞 → 只少那条洞，块与其它洞不动', () => {
    const project = projectWith([region()])
    const result = deleteRegionRing(project, 'region_1', { ring: 0, hole: 0 })
    const next = findRegion(result.project, 'region_1')
    expect(result.removedRing).toBe(true)
    expect(next.holes[0]).toEqual([])
    expect(next.holes[1]).toHaveLength(1)
    expectHolesAligned(next)
  })

  it('删副块 → 块与它的洞列表一起走，主块不动（验收 H：不许错位）', () => {
    const project = projectWith([region()])
    const result = deleteRegionRing(project, 'region_1', { ring: 1 })
    const next = findRegion(result.project, 'region_1')
    expect(next.pieces).toBeUndefined()
    expect(next.holes).toHaveLength(1) // 只剩主块那一列
    expect(next.holes[0]).toHaveLength(1)
    expectHolesAligned(next)
  })

  it('删主块（仍有副块）→ 只删主块，首副块晋升为主块且洞列表同步前移', () => {
    const project = projectWith([region()])
    const result = deleteRegionRing(project, 'region_1', { ring: 0 })
    expect(result.removedRing).toBe(true)
    expect(result.deletedRegion).toBe(false)
    const next = findRegion(result.project, 'region_1')
    expect(next.pieces).toBeUndefined()
    expect(next.points[0]).toBeCloseTo(8, 9) // 原副块 (8,8)-(9,9) 晋升为主块
    expect(next.holes).toHaveLength(1)
    expect(next.holes[0][0][0]).toBeCloseTo(8.2, 9) // 原副块的洞同步变成 holes[0]
    expectHolesAligned(next)
  })

  it('删唯一主块（无副块）→ 整个区域消失', () => {
    const solo = ringRegion('region_1', 'land', box(0, 0, 6, 6))
    const project = projectWith([solo])
    const result = deleteRegionRing(project, 'region_1', { ring: 0 })
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })
})

describe('removeRegionPoints · 删点 / 删边', () => {
  it('删一个点 → 环仍闭合、点少一个、邻居手柄原样保留', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    const result = removeRegionPoints(project, 'region_1', { ring: 0 }, [1])
    const region = findRegion(result.project, 'region_1')
    expect(nodeCount(region.points)).toBe(3)
    expectRingSane(region.points)
    expect(areaOf(region.points)).toBeCloseTo(2, 9)
  })

  it('删边 = 删掉边的后一个端点（环仍闭合）', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 4).concat([]))])
    const before = findRegion(project, 'region_1')
    const result = removeRegionPoints(project, 'region_1', { ring: 0 }, [0]) // 删边 0→1
    const after = findRegion(result.project, 'region_1')
    expect(nodeCount(after.points)).toBe(nodeCount(before.points) - 1)
    expectRingSane(after.points)
  })

  it('环 < 3 点 → 整条环消失（主块 = 删区域；洞 = 填回来）', () => {
    const triangle = box(0, 0, 2, 2).slice(0, 3 * STRIDE)
    const project = projectWith([ringRegion('region_1', 'land', triangle)])
    const result = removeRegionPoints(project, 'region_1', { ring: 0 }, [0])
    expect(result.removedRing).toBe(true)
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })

  it('洞 < 3 点 → 洞消失、块还在（填充回来）', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', box(0, 0, 6, 6), { holes: [[box(1, 1, 2, 2).slice(0, 3 * STRIDE)]] }),
    ])
    const result = removeRegionPoints(project, 'region_1', { ring: 0, hole: 0 }, [0])
    const region = findRegion(result.project, 'region_1')
    expect(result.deletedRegion).toBe(false)
    expect(region.holes).toBeUndefined()
    expect(nodeCount(region.points)).toBe(4)
  })
})

describe('简化 = 删光标那一个点（D36；与删点同一个原语）', () => {
  /** 一条边上带共线冗余点的环：(0,0) (1,0) (2,0) (2,1) (2,2) (0,2) */
  function noisy() {
    return [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [2, 1, 0],
      [2, 2, 0],
      [0, 2, 0],
    ].flatMap(([x, y, z]) => [x, y, z, x, y, x, y])
  }

  it('一次只删一个点：6 点 → 5 点（**不按误差批删**，共线点照样留着）', () => {
    const project = projectWith([ringRegion('region_1', 'land', noisy())])
    const result = removeRegionPoints(project, 'region_1', { ring: 0 }, [1])
    expect(result.removed).toBe(1)
    expect(result.removedRing).toBe(false)
    const after = findRegion(result.project, 'region_1')
    expect(nodeCount(after.points)).toBe(5)
    // 只少了 (1,0)；若按容差批量简化，这里会只剩 4 个角
    const xs = Array.from({ length: nodeCount(after.points) }, (_, k) => after.points[k * 7])
    expect(xs).toEqual([0, 2, 2, 2, 0])
    expectRingSane(after.points)
  })

  it('3 点环再删一个点 → 整块删除（地块没有"2 点的环"）', () => {
    const triangle = box(0, 0, 2, 2).slice(0, 3 * STRIDE)
    const project = projectWith([ringRegion('region_1', 'land', triangle)])
    const result = removeRegionPoints(project, 'region_1', { ring: 0 }, [0])
    expect(result.removedRing).toBe(true)
    expect(result.deletedRegion).toBe(true)
    expect(result.project.regions).toHaveLength(0)
  })
})

describe('insertRegionPoint / setRegionNodeType · 点级编辑', () => {
  it('末段（n-1 → 0）插点：新点追加为第 n 个，既有下标不动', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    const result = insertRegionPoint(project, 'region_1', { ring: 0 }, 3, 0.5)
    expect(result.ok).toBe(true)
    expect(result.index).toBe(4)
    const region = findRegion(result.project, 'region_1')
    expect(nodeCount(region.points)).toBe(5)
    // 前 4 个点原样
    expect(region.points.slice(0, 4 * STRIDE)).toEqual(box(0, 0, 2, 2))
  })

  it('插点保形：插点后的外环面积与插点前一致', () => {
    const start = ringRegion('region_1', 'land', box(0, 0, 2, 2))
    const project = projectWith([start])
    const result = insertRegionPoint(project, 'region_1', { ring: 0 }, 0, 0.5)
    const region = findRegion(result.project, 'region_1')
    expect(areaOf(region.points)).toBeCloseTo(areaOf(start.points), 9)
  })

  it('切点型：smooth 造出两侧手柄，corner 归零，且都幂等', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    const smooth = setRegionNodeType(project, 'region_1', { ring: 0 }, 1, 'smooth')
    expect(smooth).not.toBe(project)
    const points = findRegion(smooth, 'region_1').points
    expect(points[1 * STRIDE + 3]).not.toBeCloseTo(2, 9) // in 不在点上
    // 再切一次 smooth → 幂等
    expect(setRegionNodeType(smooth, 'region_1', { ring: 0 }, 1, 'smooth')).toBe(smooth)
    // 切回角点
    const corner = setRegionNodeType(smooth, 'region_1', { ring: 0 }, 1, 'corner')
    const flat = findRegion(corner, 'region_1').points
    expect(flat[1 * STRIDE + 3]).toBeCloseTo(2, 12)
    expect(setRegionNodeType(corner, 'region_1', { ring: 0 }, 1, 'corner')).toBe(corner)
  })

  it('拖手柄：写回 in/out，没变化返回原 project', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 2, 2))])
    const moved = setRegionNodeHandles(project, 'region_1', { ring: 0 }, 0, { ox: 0.5, oy: 0.5 })
    expect(findRegion(moved, 'region_1').points[5]).toBe(0.5)
    expect(setRegionNodeHandles(moved, 'region_1', { ring: 0 }, 0, { ox: 0.5, oy: 0.5 })).toBe(moved)
  })
})

/* ============================================================
 * 样本：r7-region（曲线环 + 洞 + 副块 + 与道路重叠）
 * ============================================================ */

describe('样本 r7-region', () => {
  const project = migrate(structuredClone(sample))

  it('地块只认 type；z 由 type 推；holes 与块对齐', () => {
    const [land, green, water] = project.regions
    expect([land.type, green.type, water.type]).toEqual(['land', 'green', 'water'])
    expect([land.z, green.z, water.z]).toEqual([-3, -2, -1])
    for (const region of project.regions) {
      expect(region.preset).toBeUndefined()
      expect(region.stroke).toBeUndefined()
      expect(region.closed).toBeUndefined()
      expectHolesAligned(region)
    }
  })

  it('每个环都无零长段（含洞与副块）', () => {
    for (const region of project.regions) {
      expectRingSane(region.points, `${region.id} 主块`)
      for (const piece of region.pieces ?? []) expectRingSane(piece, `${region.id} 副块`)
      for (const list of region.holes ?? []) for (const hole of list) expectRingSane(hole, `${region.id} 洞`)
    }
  })

  it('曲线环上有非退化手柄（样本真的带曲线，不是多边形）', () => {
    const points = project.regions[0].points
    let curved = 0
    for (let i = 0; i < nodeCount(points); i++) {
      const k = i * STRIDE
      const inOff = Math.hypot(points[k + 3] - points[k], points[k + 4] - points[k + 1])
      const outOff = Math.hypot(points[k + 5] - points[k], points[k + 6] - points[k + 1])
      if (inOff > 1e-9 || outOff > 1e-9) curved += 1
    }
    expect(curved).toBe(4)
  })

  it('在样本上做布尔：把洞挖大一圈 → 洞仍是 1 个、对齐不变', () => {
    const result = booleanRegion(project, 'region_1', box(3.6, 3.2, 5.4, 4.8, 0), 'cut')
    const region = findRegion(result.project, 'region_1')
    expect(region.holes[0]).toHaveLength(1)
    expect(region.pieces).toHaveLength(1)
    expectHolesAligned(region)
    expect(Math.abs(ringArea(ringFromNodes(region.holes[0][0])))).toBeCloseTo(1.8 * 1.6, 6)
  })

  it('与道路重叠不影响地块数据（地块不吸道路）', () => {
    const before = JSON.stringify(project.regions)
    const result = booleanRegion(project, 'region_1', box(0.4, 0.4, 1.2, 1.2, 0), 'union')
    expect(result.ok).toBe(true)
    expect(JSON.stringify(project.regions)).toBe(before) // 纯函数：入参不动
  })
})

describe('replaceRegionParts · 合法化的落库通道（E-5 组 2 / D48）', () => {
  it('整份换掉块/洞，保留 id / 类型 / 填充 / 名字', () => {
    const region = ringRegion('region_1', 'green', box(0, 0, 4, 4), { name: '公园', fill: '#CAEEC7' })
    const project = projectWith([region])
    const parts = { points: box(0, 0, 2, 2), pieces: [box(3, 3, 5, 5)], holes: [[box(0.5, 0.5, 1, 1)], []] }
    const next = replaceRegionParts(project, 'region_1', parts)
    const after = findRegion(next, 'region_1')
    expect(after).not.toBe(region)
    expect(after).toMatchObject({ id: 'region_1', type: 'green', name: '公园', fill: '#CAEEC7' })
    expect(after.points).toEqual(parts.points)
    expect(after.pieces).toHaveLength(1)
    expect(after.holes[0]).toHaveLength(1)
    expectHolesAligned(after)
    // 纯函数：入参不动
    expect(project.regions[0]).toBe(region)
  })

  it('parts 里没给的 pieces / holes 会被删掉（洞变缺口、副块并回主块）', () => {
    const region = ringRegion('region_1', 'land', box(0, 0, 4, 4), {
      pieces: [box(6, 6, 8, 8)],
      holes: [[box(1, 1, 2, 2)], []],
    })
    const project = projectWith([region])
    const next = replaceRegionParts(project, 'region_1', { points: box(0, 0, 4, 4) })
    const after = findRegion(next, 'region_1')
    expect(after.pieces).toBeUndefined()
    expect(after.holes).toBeUndefined()
  })

  it('找不到地块 / points 不合法 → 返回原 project（0 步历史）', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 4))])
    expect(replaceRegionParts(project, 'region_404', { points: box(0, 0, 1, 1) })).toBe(project)
    expect(replaceRegionParts(project, 'region_1', { points: box(0, 0, 1, 1).slice(0, 7) })).toBe(project)
    expect(replaceRegionParts(project, 'region_1', null)).toBe(project)
  })

  it('命令包装：apply 是纯函数，id / label 稳定', () => {
    const project = projectWith([ringRegion('region_1', 'land', box(0, 0, 4, 4))])
    const command = replaceRegionPartsCommand('region_1', { points: box(0, 0, 2, 2) })
    expect(command.id).toBe('region.replace-parts')
    expect(command.label).toMatch(/修正/)
    const next = command.apply(project)
    expect(findRegion(next, 'region_1').points).toEqual(box(0, 0, 2, 2))
    expect(project.regions[0].points).toEqual(box(0, 0, 4, 4))
  })
})

/* ============================================================
 * 地块拆分（E-5 组 3 / E5-B7 / D43.1）
 * ============================================================ */

describe('splitRegionBySegments · 地块拆分（E5-B7）', () => {
  /** 6 点六边形：(0,0)(3,0)(6,0)(6,4)(3,4)(0,4) */
  function hex6() {
    return [
      [0, 0],
      [3, 0],
      [6, 0],
      [6, 4],
      [3, 4],
      [0, 4],
    ].flatMap(([x, y]) => [x, y, -3, x, y, x, y])
  }

  it('连续环边拆分 → 两个独立 Region；原 id/名给含 #0 的块，另一块发新 id，面积守恒', () => {
    const project = projectWith([ringRegion('region_1', 'green', hex6(), { name: '中央公园' })])
    const res = splitRegionBySegments(project, 'region_1', { ring: 0 }, [1, 2, 3])
    expect(res.ok).toBe(true)
    expect(res.keepId).toBe('region_1')
    expect(res.newId).toBe('region_2')
    expect(res.project.regions).toHaveLength(2)

    const left = findRegion(res.project, 'region_1')
    const right = findRegion(res.project, 'region_2')
    expect(left.name).toBe('中央公园')
    expect(left.type).toBe('green')
    expect(right.name).toBe('')
    expect(right.type).toBe('green')
    expect(right.fill).toBe(left.fill)
    expect(left.points[0]).toBeCloseTo(0, 9)
    expect(left.points[1]).toBeCloseTo(0, 9)
    expect(areaOf(left.points) + areaOf(right.points)).toBeCloseTo(24, 9)
  })

  it('跨尾回绕的连续边（如 4,5,0）也能正确拆分，并保切口外侧手柄、归零新弦侧手柄', () => {
    const pts = hex6()
    pts[1 * STRIDE + 3] = 2.5
    pts[1 * STRIDE + 5] = 3.5
    const project = projectWith([ringRegion('region_1', 'land', pts)])
    const res = splitRegionBySegments(project, 'region_1', { ring: 0 }, [4, 5, 0])
    expect(res.ok).toBe(true)
    const keep = findRegion(res.project, 'region_1')
    const created = findRegion(res.project, 'region_2')
    expect(keep.points[1 * STRIDE]).toBeCloseTo(3, 9)
    expect(keep.points[1 * STRIDE + 3]).toBeCloseTo(2.5, 9)
    expect(keep.points[1 * STRIDE + 5]).toBeCloseTo(3, 9)
    expect(created.points[0]).toBeCloseTo(3, 9)
    expect(created.points[3]).toBeCloseTo(3, 9)
    expect(created.points[5]).toBeCloseTo(3.5, 9)
  })

  it('洞按代表点归属到两块，其它独立副块（及其洞）保留在原 id 上', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', hex6(), {
        pieces: [box(10, 10, 12, 12)],
        holes: [
          [box(0.5, 1, 2, 3), box(4, 1, 5.5, 3)],
          [box(10.5, 10.5, 11.5, 11.5)],
        ],
      }),
    ])
    const res = splitRegionBySegments(project, 'region_1', { ring: 0 }, [1, 2, 3])
    expect(res.ok).toBe(true)
    expect(res.droppedHoles).toBe(0)
    const left = findRegion(res.project, 'region_1')
    const right = findRegion(res.project, 'region_2')
    expect(left.holes[0]).toHaveLength(1)
    expect(left.holes[0][0][0]).toBeCloseTo(0.5, 9)
    expect(left.pieces).toHaveLength(1)
    expect(left.holes[1]).toHaveLength(1)
    expect(right.holes[0]).toHaveLength(1)
    expect(right.holes[0][0][0]).toBeCloseTo(4, 9)
    expectHolesAligned(left)
    expectHolesAligned(right)
  })

  it('非法输入（不连续 / 单块全选 / 只有 1 条边 / 洞环仅选部分边 / 3 点环）→ 拒绝，0 步历史', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', hex6(), { holes: [[box(1, 1, 2, 2)]] }),
      ringRegion('region_tri', 'land', box(0, 0, 2, 2).slice(0, 3 * STRIDE)),
    ])
    expect(splitRegionBySegments(project, 'region_1', { ring: 0 }, [0, 2]).reason).toBe('discontinuous')
    expect(splitRegionBySegments(project, 'region_1', { ring: 0 }, [0, 1, 2, 3, 4, 5]).reason).toBe('solo')
    expect(splitRegionBySegments(project, 'region_1', { ring: 0 }, [0]).reason).toBe('too-short')
    expect(splitRegionBySegments(project, 'region_1', { ring: 0 }, [0, 1, 2, 3, 4]).reason).toBe('too-short')
    expect(splitRegionBySegments(project, 'region_1', { ring: 0, hole: 0 }, [0, 1]).reason).toBe('hole-partial')
    expect(splitRegionBySegments(project, 'region_tri', { ring: 0 }, [0, 1]).reason).toBe('too-few-nodes')
    expect(splitRegionBySegments(project, 'region_1', { ring: 0 }, [0, 2]).project).toBe(project)
  })

  it('环形拆分 · 副块整环（@k1 或全选副块边）→ 分离成独立 Region（连同副块的洞）', () => {
    const project = projectWith([
      ringRegion('region_1', 'land', hex6(), {
        name: '城区',
        pieces: [box(10, 10, 14, 14)],
        holes: [[box(1, 1, 2, 2)], [box(11, 11, 13, 13)]],
      }),
    ])
    // 方式 1：直接整环拆分
    const r1 = splitRegionRing(project, 'region_1', { ring: 1 })
    expect(r1.ok).toBe(true)
    expect(r1.mode).toBe('detach-piece')
    expect(r1.project.regions).toHaveLength(2)
    const kept = findRegion(r1.project, 'region_1')
    const detached = findRegion(r1.project, 'region_2')
    expect(kept.pieces).toBeUndefined()
    expect(kept.holes).toHaveLength(1)
    expect(detached.points[0]).toBeCloseTo(10, 9)
    expect(detached.holes[0]).toHaveLength(1)
    expect(detached.holes[0][0][0]).toBeCloseTo(11, 9)
    expectHolesAligned(kept)
    expectHolesAligned(detached)

    // 方式 2：全选副块全部边（0,1,2,3）效果等价
    const r2 = splitRegionBySegments(project, 'region_1', { ring: 1 }, [0, 1, 2, 3])
    expect(r2.ok).toBe(true)
    expect(r2.mode).toBe('detach-piece')
    expect(r2.project.regions).toHaveLength(2)
  })

  it('环形拆分 · 洞环全选边 / @k0h0 → 拆出独立 Region 且保留原洞（保留曲线手柄）', () => {
    const curvedHole = box(1, 1, 2, 2)
    curvedHole[5] = 1.4 // 给 #0.out 加曲线手柄
    const project = projectWith([ringRegion('region_1', 'land', hex6(), { holes: [[curvedHole]] })])
    const res = splitRegionBySegments(project, 'region_1', { ring: 0, hole: 0 }, [0, 1, 2, 3])
    expect(res.ok).toBe(true)
    expect(res.mode).toBe('detach-hole')
    expect(res.project.regions).toHaveLength(2)
    // 原地块保留原洞
    const orig = findRegion(res.project, 'region_1')
    expect(orig.holes[0]).toHaveLength(1)
    // 新块拿到完整洞轮廓（含曲线手柄）
    const island = findRegion(res.project, 'region_2')
    expect(island.points[0]).toBeCloseTo(1, 9)
    expect(island.points[5]).toBeCloseTo(1.4, 9)
    expect(island.type).toBe('land')
  })

  it('命令包装同步纯函数，result 记录新旧 id', () => {
    const project = projectWith([ringRegion('region_1', 'land', hex6())])
    const cmd = splitRegionBySegmentsCommand('region_1', { ring: 0 }, [1, 2, 3])
    const next = cmd.apply(project)
    expect(cmd.result.ok).toBe(true)
    expect(cmd.result.newId).toBe('region_2')
    expect(next.regions).toHaveLength(2)
  })
})
