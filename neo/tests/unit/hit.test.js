import { describe, expect, it } from 'vitest'
import { createSpatialCache } from '../../src/l2-scene/cull.js'
import { migrate } from '../../src/l0-model/schema.js'
import dense10k from '../fixtures/generated/007-dense-10k.json'
import { createView } from '../../src/l0-geom/view.js'
import { segmentCountOf } from '../../src/l0-model/nodes.js'
import { boxTest, createFilters, drawOrderFromScene, hitTest, sharedNodeGroup } from '../../src/l4-hit/index.js'
import { regionFillBlock } from '../../src/l4-hit/geometry.js'
import { nodeEntry } from '../../src/l4-hit/selection.js'

/**
 * E-1 命中测试（规范 §13 第 1 / 2 / 3 / 4 / 4b / 21 条 + §7 的几何判定）
 *
 * 坐标口径：view.scale = 200 px/km（参考缩放，D4 宽度因子 = 1），
 * 所以 **1 px = 0.005 km**，路面宽 20 参考 px → 半宽 10 px → 线命中半径 12 px。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 800 })

/** 节点（角点：手柄自指） */
function n(x, y, z = 0) {
  return [x, y, z, x, y, x, y]
}

/** 带手柄的节点 */
function nh(x, y, ix, iy, ox, oy, z = 0) {
  return [x, y, z, ix, iy, ox, oy]
}

function makeProject(over = {}) {
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: [],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    meta: { name: 'e1-hit', created: 0, modified: 0 },
    ...over,
  }
}

function makeRoad(id, nodes, over = {}) {
  return {
    id,
    points: nodes.flat(),
    closed: over.closed === true,
    z: 0,
    category: over.category ?? 'primary',
    style: { width: over.width ?? 20, step: 3, fill: '#F2F2F2', stroke: '#000000' },
    lanes: { count: over.count ?? 1, divided: false, separator: 0 },
    attach: { start: null, end: null },
    styleRanges: [],
    spans: [],
    level: over.level ?? 0,
    structure: 'ground',
    oneway: 'no',
    drivingSide: 'right',
    properties: {},
    visible: over.visible !== false,
    locked: over.locked === true,
    name: '',
    nameCustom: false,
  }
}

function makeRegion(id, nodes, over = {}) {
  return {
    id,
    type: over.type ?? 'land',
    preset: over.preset ?? 'land',
    z: -3,
    typeIndex: 0,
    points: nodes.flat(),
    pieces: over.pieces ?? [],
    holes: over.holes ?? [],
    fill: '#EEEEEE',
    stroke: '#000000',
    opacity: 1,
    closed: true,
    visible: over.visible !== false,
    locked: over.locked === true,
    name: '',
  }
}

/** 一条横向 2 km 的路：屏幕 (0,0) → (400,0) */
function straightRoad(over = {}) {
  return makeRoad('road_1', [n(0, 0), n(2, 0)], over)
}

/* ============================================================
 * §13-1 半径 / 判据的两侧边界
 * ============================================================ */

describe('§13-1 命中半径的边界值（5.99 / 6.01）', () => {
  it('节点 6 px：5.99 中节点、6.01 落到段', () => {
    const project = makeProject({ roads: [straightRoad()] })
    const inside = hitTest(project, VIEW, { x: 0, y: 5.99 }, { level: 'sub' })
    expect(inside.hit.type).toBe('node')
    expect(inside.hit.entry).toEqual(nodeEntry('road', 'road_1', 0))

    const outside = hitTest(project, VIEW, { x: 0, y: 6.01 }, { level: 'sub' })
    expect(outside.hit.type).toBe('segment')
    expect(outside.hit.entry).toEqual({ kind: 'road', id: 'road_1', type: 'segment', seg: 0 })
  })

  it('线（半宽 + 2 px = 12）：11.99 中、12.01 不中（要素级）', () => {
    const project = makeProject({ roads: [straightRoad()] })
    expect(hitTest(project, VIEW, { x: 100, y: 11.99 }).hit.type).toBe('line')
    expect(hitTest(project, VIEW, { x: 100, y: 12.01 }).hit).toBeNull()
  })

  it('手柄 5 px：4.99 中手柄、5.01 落到段（不再有手柄）', () => {
    // 中点带一个真实的出向手柄（屏幕 (240,8)）；节点在 (200,0)
    const project = makeProject({ roads: [makeRoad('road_1', [n(0, 0), nh(1, 0, 1, 0, 1.2, 0.04), n(2, 0)])] })
    const selection = { level: 'sub', entries: [nodeEntry('road', 'road_1', 1)], active: nodeEntry('road', 'road_1', 1) }

    const onHandle = hitTest(project, VIEW, { x: 240, y: 12.99 }, { level: 'sub', selection })
    expect(onHandle.hit).toMatchObject({ type: 'handle', handle: 'out', address: 'road:road_1#n1' })

    const offHandle = hitTest(project, VIEW, { x: 240, y: 13.01 }, { level: 'sub', selection })
    expect(offHandle.hit.type).toBe('segment')
  })

  it('环边 6 px：-5.99 中环上的边、-6.01 不中；填充内部是面', () => {
    const square = [n(0, 0), n(2, 0), n(2, 2), n(0, 2)]
    const project = makeProject({ regions: [makeRegion('region_1', square)] })

    // E-5：子级命中环边时产出的是"环上的边"（`@k0s3`），不再是整条环
    expect(hitTest(project, VIEW, { x: -5.99, y: 200 }, { level: 'sub' }).hit).toMatchObject({
      type: 'segment',
      address: 'region:region_1@k0s3',
    })
    expect(hitTest(project, VIEW, { x: -6.01, y: 200 }, { level: 'sub' }).hit).toBeNull()
    expect(hitTest(project, VIEW, { x: 200, y: 200 }, { level: 'sub' }).hit.type).toBe('area')
    expect(hitTest(project, VIEW, { x: 200, y: 200 }).hit.type).toBe('area')
  })

  it('洞内不算命中（evenodd），洞边 6 px 内算环上的边', () => {
    const hole = [n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)]
    const project = makeProject({
      regions: [makeRegion('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)], { holes: [[hole.flat()]] })],
    })
    expect(hitTest(project, VIEW, { x: 200, y: 200 }).hit).toBeNull() // 洞正中心
    expect(hitTest(project, VIEW, { x: 200, y: 105 }, { level: 'sub' }).hit).toMatchObject({
      type: 'segment',
      address: 'region:region_1@k0h0s0',
    })
  })
})

/* ============================================================
 * 洞的三种形态：甜甜圈 / 咬一口 / 洞中岛（evenodd 的边界）
 * ============================================================ */

describe('面：甜甜圈 / 咬一口 / 洞中岛', () => {
  it('咬一口不产生洞：缺口是外环上的折点，命中照常', () => {
    // 方块从顶边咬掉一块 → 外环直接走成凹多边形（不是 holes）
    const bite = [n(0, 0), n(2, 0), n(2, 2), n(1.5, 2), n(1.5, 1), n(0.5, 1), n(0.5, 2), n(0, 2)]
    const project = makeProject({ regions: [makeRegion('region_1', bite)] })

    expect(hitTest(project, VIEW, { x: 200, y: 300 }).hit).toBeNull() // 缺口内（屏幕 y 200..400）不算填充
    expect(hitTest(project, VIEW, { x: 200, y: 100 }).hit.type).toBe('area') // 缺口下方的实体照常命中
    expect(hitTest(project, VIEW, { x: 200, y: 195 }, { level: 'sub' }).hit.type).toBe('segment') // 缺口边 = 环上的边
  })

  it('洞中岛（三层嵌套）按 evenodd 算回填充', () => {
    const outer = [n(0, 0), n(2, 0), n(2, 2), n(0, 2)]
    const hole = [n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)]
    const island = [n(0.75, 0.75), n(1.25, 0.75), n(1.25, 1.25), n(0.75, 1.25)]
    const project = makeProject({
      regions: [makeRegion('region_1', outer, { pieces: [island.flat()], holes: [[hole.flat()], []] })],
    })

    expect(hitTest(project, VIEW, { x: 200, y: 200 }).hit.type).toBe('area') // 岛上：3 次穿越 = 奇数
    expect(hitTest(project, VIEW, { x: 120, y: 200 }).hit).toBeNull() // 洞里：2 次 = 偶数
    expect(hitTest(project, VIEW, { x: 20, y: 200 }).hit.type).toBe('area') // 环上：1 次
  })
})

/* ============================================================
 * 曲线口径（E-5 组 1：B1 / B3 / B4 / B5 的根）
 *
 * 约定：view.scale = 200 px/km，所以 **1 px = 0.005 km**；环边带 = 6 px = 0.03 km。
 * 这一组全都取"弦外、曲线内、且离环边 > 6px"的点 —— 弦口径必红、曲线口径必绿。
 * ============================================================ */

describe('地块的曲线口径（画面 = 命中）', () => {
  it('B4：手柄把下边鼓到 y=−0.9，鼓包里的点得中', () => {
    // 2×2 方块，下边是三次曲线、鼓到 y=−0.9（屏幕 y = −180；弦是 y = 0）
    const ring = [nh(0, 0, 0, 0, 0.8, -1.2), nh(2, 0, 1.2, -1.2, 2, 0), n(2, 2), n(0, 2)]
    const project = makeProject({ regions: [makeRegion('region_1', ring)] })

    // 屏幕 (200, −120)：曲线内、弦外（到曲线 60 px，到弦 120 px）→ 只有曲线口径能中
    expect(hitTest(project, VIEW, { x: 200, y: -120 }).hit).toMatchObject({ type: 'area', kind: 'region' })
    // 鼓包外面（y = −220 屏幕，比 −0.9 还远）→ 不中
    expect(hitTest(project, VIEW, { x: 200, y: -220 }).hit).toBeNull()
  })

  it('B1：贴住环边 6 px 也算要素级命中（与选道路同口径），6 px 外不算', () => {
    const square = [n(0, 0), n(2, 0), n(2, 2), n(0, 2)]
    const project = makeProject({ regions: [makeRegion('region_1', square)] })
    // 方块左边界在屏幕 x = 0；−5.99 / −6.01 是 6 px 的两侧
    expect(hitTest(project, VIEW, { x: -5.99, y: 200 }).hit).toMatchObject({ type: 'area', kind: 'region' })
    expect(hitTest(project, VIEW, { x: -6.01, y: 200 }).hit).toBeNull()
  })

  it('B3：洞跨出主环右边界 → 曲线右侧（弦外）的点仍然得中', () => {
    // 主环：右边用曲线鼓到 x = 2.675（y = 1 处）；上边界还是 y ∈ [0,2]
    const main = [n(0, 0), nh(2, 0, 2, -0.8, 2.9, 0.7), nh(2, 2, 2.9, 1.3, 2, 2.8), n(0, 2)]
    // 洞从上边压进来（y ∈ [1,3]），盖住主环右上角 —— 就是"洞的拓扑跨出主环"
    const hole = [n(1.5, 1), n(3, 1), n(3, 3), n(1.5, 3)]
    const project = makeProject({ regions: [makeRegion('region_1', main, { holes: [[hole.flat()]] })] })

    // 屏幕 (460, 180) = 世界 (2.3, 0.9)：曲线内（鼓到 2.675）、弦外（弦在 x = 2）、不在洞里
    expect(hitTest(project, VIEW, { x: 460, y: 180 }).hit).toMatchObject({ type: 'area' })
    // 洞里（世界 (2.3, 1.5)）→ evenodd 不算填充，也离边 > 6 px → 空地
    expect(hitTest(project, VIEW, { x: 460, y: 300 }).hit).toBeNull()
  })

  it('B12：洞被拖出主环后，evenodd 填起来的那一块也点得中（D48 拍板 2）', () => {
    // 主环 0..4；洞 (1,1)-(3,5) 上探出 1 km。探出那段在 evenodd 下**被填上**（看得见），
    // 但它不在任何外环里 → 以前返回 -1（点不中）。现在按"包含它的洞环所属块"归到主块 @k0。
    const main = [n(0, 0), n(4, 0), n(4, 4), n(0, 4)]
    const hole = [n(1, 1), n(3, 1), n(3, 5), n(1, 5)]
    const project = makeProject({ regions: [makeRegion('region_1', main, { holes: [[hole.flat()]] })] })

    const fill = hitTest(project, VIEW, { x: 400, y: 900 }) // 世界 (2, 4.5)：只在洞环里
    expect(fill.hit).toMatchObject({ type: 'area', kind: 'region' })
    expect(fill.hit.entry).toMatchObject({ kind: 'region', id: 'region_1' })
    // 块号就是"洞环所属的块"（主块 k0），不是 -1
    expect(regionFillBlock(project.regions[0], VIEW, { x: 400, y: 900 })).toBe(0)
    // 子级同口径：面命中给的是 k0 的 ring 条目
    expect(hitTest(project, VIEW, { x: 400, y: 900 }, { level: 'sub' }).hit).toMatchObject({ type: 'area' })

    // 洞里（世界 (2,2)）：evenodd 不算填充、离边 > 6 px → 空地
    expect(hitTest(project, VIEW, { x: 400, y: 400 }).hit).toBeNull()
    // 探出段外面（世界 (2,5.5)）→ 空地
    expect(hitTest(project, VIEW, { x: 400, y: 1100 }).hit).toBeNull()
  })

  it('B5：简化（删一个点）后新段鼓出去，鼓出的地方也点得中', () => {
    // 4 点圆角方 → 删掉 #1：新段 cubic((0,0)|out=(0.4,0) → (2,2)|in=(2.4,2)) 鼓到 (1.3,1.0)
    const ring = [nh(0, 0, -0.4, 0, 0.4, 0), nh(2, 0, 2, -0.4, 2, 0.4), nh(2, 2, 2.4, 2, 1.6, 2), nh(0, 2, 0, 2.4, 0, 1.6)]
    const simplified = [ring.slice(0, 7), ...ring.slice(14)].flat()
    const project = makeProject({ regions: [makeRegion('region_1', simplified)] })

    // 世界 (1.2, 1.0) = 屏幕 (240, 200)：新段鼓包内（曲线在 x = 1.3）、弦（对角线 x = 1）外
    expect(hitTest(project, VIEW, { x: 240, y: 200 }).hit).toMatchObject({ type: 'area' })
  })

  it('框选同样按曲线：只框住鼓包的框能框到地块', () => {
    const ring = [nh(0, 0, 0, 0, 0.8, -1.2), nh(2, 0, 1.2, -1.2, 2, 0), n(2, 2), n(0, 2)]
    const project = makeProject({ regions: [makeRegion('region_1', ring)] })
    // 屏幕 y ∈ [−180, −100]：整块框在弦外，只与鼓包相交
    const result = boxTest(project, VIEW, { minX: 250, minY: -180, maxX: 350, maxY: -100 })
    expect(result.candidates.map((entry) => entry.id)).toEqual(['region_1'])
  })
})

/* ============================================================
 * §13-2 同点堆叠：绘制逆序
 * ============================================================ */

describe('§13-2 同点堆叠 = 绘制逆序（铁律 1）', () => {
  it('后画的先中；交换顺序结果跟着变', () => {
    const project = makeProject({ roads: [straightRoad(), makeRoad('road_2', [n(0, 0), n(2, 0)])] })
    const pt = { x: 100, y: 0 }

    expect(hitTest(project, VIEW, pt, { order: ['road_1', 'road_2'] }).hit.entry.id).toBe('road_2')
    expect(hitTest(project, VIEW, pt, { order: ['road_2', 'road_1'] }).hit.entry.id).toBe('road_1')
  })

  it('默认顺序（区域在下、路在上）也满足 §2.1 的"线在面之上"', () => {
    const project = makeProject({
      roads: [makeRoad('road_1', [n(0, 1), n(2, 1)])],
      regions: [makeRegion('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)])],
    })
    expect(hitTest(project, VIEW, { x: 200, y: 200 }).hit.entry).toEqual({ kind: 'road', id: 'road_1', type: 'feature' })
  })

  it('旧存档 / 导入数据的 id（`road_ring` 这种没有数字后缀）也能从 Scene 顺序里提出来', () => {
    const project = makeProject({ roads: [makeRoad('road_ring', [n(0, 0), n(2, 0)])] })
    const scene = { items: [{ key: 'casing:road_ring:0' }, { key: 'surface:road_ring:0' }] }
    expect(drawOrderFromScene(scene)).toEqual(['road_ring'])
    expect(hitTest(project, VIEW, { x: 100, y: 0 }, { scene }).hit.entry.id).toBe('road_ring')
  })

  it('`Scene.items` 的顺序就是命中顺序（波次 2 的 sort 是唯一比较器）', () => {
    const project = makeProject({ roads: [straightRoad(), makeRoad('road_2', [n(0, 0), n(2, 0)])] })
    const sceneA = { items: [{ key: 'surface:road_1:0' }, { key: 'surface:road_2:0' }] }
    const sceneB = { items: [{ key: 'surface:road_2:0' }, { key: 'surface:road_1:0' }] }

    expect(drawOrderFromScene(sceneA)).toEqual(['road_1', 'road_2'])
    expect(hitTest(project, VIEW, { x: 100, y: 0 }, { scene: sceneA }).hit.entry.id).toBe('road_2')
    expect(hitTest(project, VIEW, { x: 100, y: 0 }, { scene: sceneB }).hit.entry.id).toBe('road_1')

    // 同一要素的 casing / surface / label 取**最后**出现的位置（高的才压过别人）
    const layered = { items: [{ key: 'surface:road_1:0' }, { key: 'label:road_1' }, { key: 'surface:road_2:0' }] }
    expect(drawOrderFromScene(layered)).toEqual(['road_1', 'road_2'])
  })
})

/* ============================================================
 * §13-3 过滤器 = 透明，不是变空
 * ============================================================ */

describe('§13-3 过滤器让类型对指针透明', () => {
  const project = makeProject({
    roads: [makeRoad('road_1', [n(0, 1), n(2, 1)])],
    regions: [makeRegion('region_1', [n(0, 0), n(2, 0), n(2, 2), n(0, 2)])],
  })
  const pt = { x: 200, y: 200 }
  const order = ['road_1', 'region_1'] // 区域画在上面

  it('区域在上 → 先中区域；关掉区域 → 穿透到下面的路', () => {
    expect(hitTest(project, VIEW, pt, { order }).hit.entry.id).toBe('region_1')

    const filtered = hitTest(project, VIEW, pt, { order, filters: createFilters({ region: false }) })
    expect(filtered.hit.entry.id).toBe('road_1')
    expect(filtered.stats.skippedFiltered).toBe(1)
  })

  it('全部关掉才是空地（不是"命中为空"提前清空）', () => {
    const filters = createFilters({ region: false, road: false })
    const none = hitTest(project, VIEW, pt, { order, filters })
    expect(none.hit).toBeNull()
    expect(none.stats.skippedFiltered).toBe(2)
  })

  it('道路等级子项是第二级过滤器', () => {
    // 路画在区域上面 → 不筛时是路；按类别筛掉后落到区域
    const roadOnTop = ['region_1', 'road_1']
    expect(hitTest(project, VIEW, pt, { order: roadOnTop }).hit.entry.id).toBe('road_1')
    const filters = createFilters({ roadCategories: ['expressway'] })
    expect(hitTest(project, VIEW, pt, { order: roadOnTop, filters }).hit.entry.id).toBe('region_1')
  })
})

/* ============================================================
 * §13-4 锁定 / 隐藏
 * ============================================================ */

describe('§13-4 锁定 / 隐藏要素不被命中，且计数', () => {
  it('锁定路：不命中 + skippedLocked = 1', () => {
    const project = makeProject({ roads: [straightRoad({ locked: true })] })
    const result = hitTest(project, VIEW, { x: 100, y: 0 })
    expect(result.hit).toBeNull()
    expect(result.stats).toMatchObject({ skippedLocked: 1, considered: 1 })
  })

  it('隐藏路：不命中 + skippedHidden = 1', () => {
    const project = makeProject({ roads: [straightRoad({ visible: false })] })
    const result = hitTest(project, VIEW, { x: 100, y: 0 })
    expect(result.hit).toBeNull()
    expect(result.stats).toMatchObject({ skippedHidden: 1 })
  })
})

/* ============================================================
 * §13-4b 把手只在"子级 + 单选一个点"时存在
 * ============================================================ */

describe('§13-4b 把手的可见性', () => {
  const project = makeProject({ roads: [makeRoad('road_1', [n(0, 0), nh(1, 0, 1, 0, 1.2, 0.04), n(2, 0)])] })
  const handlePt = { x: 240, y: 8 }
  const single = { level: 'sub', entries: [nodeEntry('road', 'road_1', 1)], active: nodeEntry('road', 'road_1', 1) }
  const multi = {
    level: 'sub',
    entries: [nodeEntry('road', 'road_1', 0), nodeEntry('road', 'road_1', 1)],
    active: nodeEntry('road', 'road_1', 1),
  }

  it('要素级：把手位置命中线，不是把手', () => {
    expect(hitTest(project, VIEW, handlePt, { level: 'feature' }).hit.type).toBe('line')
  })

  it('子级多选：不是把手（落到段）', () => {
    expect(hitTest(project, VIEW, handlePt, { level: 'sub', selection: multi }).hit.type).toBe('segment')
  })

  it('子级单选别的点：也不是把手', () => {
    const other = { level: 'sub', entries: [nodeEntry('road', 'road_1', 0)], active: nodeEntry('road', 'road_1', 0) }
    expect(hitTest(project, VIEW, handlePt, { level: 'sub', selection: other }).hit.type).toBe('segment')
  })

  it('子级刚好选中这个点：才是把手', () => {
    expect(hitTest(project, VIEW, handlePt, { level: 'sub', selection: single }).hit).toMatchObject({
      type: 'handle',
      handle: 'out',
      entry: nodeEntry('road', 'road_1', 1),
    })
  })
})

/* ============================================================
 * §13-21 4 点闭环：段数 = 4，末段可点中
 * ============================================================ */

describe('§13-21 4 点闭环', () => {
  const square = [n(0, 0), n(1, 0), n(1, 1), n(0, 1)]
  const project = makeProject({ roads: [makeRoad('road_1', square, { closed: true })] })

  it('段数 = 4（不是 n-1）', () => {
    expect(segmentCountOf(project.roads[0].points, true)).toBe(4)
  })

  it('@s3（末段 n-1 → 0）能被点中，命中距离用它自己的几何', () => {
    const onLast = hitTest(project, VIEW, { x: 0, y: 100 }, { level: 'sub' })
    expect(onLast.hit).toMatchObject({ type: 'segment', seg: 3, address: 'road:road_1@s3' })

    // 距末段 11 px（< 12）：仍中；13 px（> 12）且不在任何段上：不中
    expect(hitTest(project, VIEW, { x: 11, y: 100 }, { level: 'sub' }).hit.seg).toBe(3)
    expect(hitTest(project, VIEW, { x: 13, y: 100 }, { level: 'sub' }).hit).toBeNull()
  })

  it('要素级点闭环内部不中（路是线，不是面）', () => {
    expect(hitTest(project, VIEW, { x: 100, y: 100 }).hit).toBeNull()
  })
})

/* ============================================================
 * 共享节点组（§1）
 * ============================================================ */

describe('§1 共享节点组', () => {
  it('同坐标同高度的 road#n 归组，代表 = 稳定 id 最小的那个', () => {
    const project = makeProject({
      roads: [makeRoad('road_10', [n(0, 0), n(2, 0)]), makeRoad('road_2', [n(0, 0), n(0, 2)])],
    })
    const group = sharedNodeGroup(project, 'road_10', 0)
    expect(group).toEqual([nodeEntry('road', 'road_2', 0), nodeEntry('road', 'road_10', 0)])

    const hit = hitTest(project, VIEW, { x: 0, y: 0 }, { level: 'sub' })
    expect(hit.hit.entry).toEqual(nodeEntry('road', 'road_2', 0))
    expect(hit.hit.group).toHaveLength(2)
  })
})

/* ============================================================
 * §7 框选的几何判定（上限与落库在 selection.test.js）
 * ============================================================ */

describe('§7 框选几何', () => {
  const square = [n(0, 0), n(2, 0), n(2, 2), n(0, 2)]
  const hole = [n(0.5, 0.5), n(1.5, 0.5), n(1.5, 1.5), n(0.5, 1.5)]

  it('线 / 面 / 点：折线相交、面相交、锚点在框内', () => {
    const project = makeProject({
      roads: [makeRoad('road_1', [n(0, 1), n(2, 1)])],
      regions: [makeRegion('region_1', square)],
      pois: [{ id: 'poi_1', x: 0.2, y: 0.2, icon: 'dot', label: '', labelCustom: false, color: '#000', fixed: false, visible: true, locked: false }],
      texts: [],
      basemaps: [],
    })
    const result = boxTest(project, VIEW, { minX: 0, minY: 0, maxX: 300, maxY: 250 })
    // 2026-12-04：道路框选产出**节点 + 线段**两类条目（id 会重复），其余要素仍是单条
    expect([...new Set(result.candidates.map((e) => e.id))].sort()).toEqual(['poi_1', 'region_1', 'road_1'])
    expect(result.candidates.some((e) => e.type === 'segment' && e.id === 'road_1')).toBe(true)
    expect(result.candidates.some((e) => e.type === 'node' && e.id === 'road_1')).toBe(true)
  })

  it('框完全落在洞里 → 区域不被选中', () => {
    const project = makeProject({
      regions: [makeRegion('region_1', square, { holes: [[hole.flat()]] })],
    })
    const result = boxTest(project, VIEW, { minX: 150, minY: 150, maxX: 250, maxY: 250 })
    expect(result.candidates).toEqual([])
  })

  it('锁定 / 隐藏不进候选，且计数', () => {
    const project = makeProject({
      regions: [makeRegion('region_1', square, { locked: true })],
      roads: [makeRoad('road_1', [n(0, 1), n(2, 1)], { visible: false })],
    })
    const result = boxTest(project, VIEW, { minX: 0, minY: 0, maxX: 400, maxY: 400 })
    expect(result.candidates).toEqual([])
    expect(result.stats).toMatchObject({ skippedLocked: 1, skippedHidden: 1 })
  })

  it('被过滤器关闭的类型不进候选', () => {
    const project = makeProject({
      roads: [makeRoad('road_1', [n(0, 1), n(2, 1)])],
      regions: [makeRegion('region_1', square)],
    })
    const result = boxTest(project, VIEW, { minX: 0, minY: 0, maxX: 400, maxY: 400 }, { filters: createFilters({ region: false }) })
    expect([...new Set(result.candidates.map((e) => e.id))]).toEqual(['road_1'])
  })
})

describe('W2-3 · l0-spatial 空间索引预筛（与全扫零偏差且大幅降候选）', () => {
  const project = migrate(structuredClone(dense10k))
  const spatial = createSpatialCache().get(project).index
  const sampleRoad = project.roads[Math.floor(project.roads.length / 2)]
  const localView = {
    scale: 200,
    baseX: sampleRoad.points[0],
    baseY: sampleRoad.points[1],
    offsetX: 400,
    offsetY: 300,
    width: 800,
    height: 600,
    dpr: 1,
  }

  it('hitTest（feature + sub）开 spatial 与全扫命中完全一致，且 spatialCandidates 远小于总数', () => {
    const pt = { x: 400, y: 300 }
    const fullF = hitTest(project, localView, pt, { level: 'feature' })
    const fastF = hitTest(project, localView, pt, { level: 'feature', spatial })
    expect(fullF.hit).toBeTruthy()
    expect(fastF.hit?.entry).toEqual(fullF.hit?.entry)
    expect(fastF.stats.usedSpatial).toBe(true)
    expect(fastF.stats.spatialCandidates).toBeLessThan(project.roads.length / 5)

    const fullS = hitTest(project, localView, pt, { level: 'sub' })
    const fastS = hitTest(project, localView, pt, { level: 'sub', spatial })
    expect(fastS.hit?.entry).toEqual(fullS.hit?.entry)
    expect(fastS.stats.usedSpatial).toBe(true)
  })

  it('boxTest 开 spatial 与全扫候选完全一致，且 spatialCandidates 远小于总数', () => {
    const rect = { minX: 320, minY: 240, maxX: 480, maxY: 360 }
    const full = boxTest(project, localView, rect)
    const fast = boxTest(project, localView, rect, { spatial })
    expect(full.candidates.length).toBeGreaterThan(0)
    expect(fast.candidates).toEqual(full.candidates)
    expect(fast.stats.usedSpatial).toBe(true)
    expect(fast.stats.spatialCandidates).toBeLessThan(project.roads.length / 4)
  })
})
