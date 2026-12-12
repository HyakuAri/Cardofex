import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { hitTest } from '../../src/l4-hit/index.js'
import {
  applyOperation,
  emptySelection,
  escapeSelection,
  featureEntry,
  formatAddress,
  nodeEntry,
  normalizeSelection,
  parseAddress,
  raiseToFeatures,
  resolveBoxOperation,
  resolveClickOperation,
  resolveDragIntent,
  ringEntry,
  ringNodeEntry,
  segmentEntry,
  settleBox,
  settleClick,
} from '../../src/l4-hit/selection.js'

/**
 * E-1 选择运算测试（规范 §13 第 5–11 条 + §1 地址 + §11 不变量）
 *
 * 这一组只用**地址与集合**：几何命中的事在 `hit.test.js`。
 * §13-6 的"两级阶梯"需要真实命中，所以末尾用一条 2 km 的直路跑一遍闭环。
 */

const VIEW = createView({ scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 1000, height: 800 })

const X = featureEntry('poi', 'poi_1')
const A = featureEntry('poi', 'poi_2')
const B = featureEntry('poi', 'poi_3')

function selOf(entries) {
  if (!entries.length) return emptySelection()
  return { level: 'feature', entries, active: entries[entries.length - 1] }
}

const ids = (selection) => selection.entries.map((entry) => entry.id)

/* ============================================================
 * §13-5 点选 3 档 × {命中 / 空地} × {空选 / 单选 / 多选}
 * ============================================================ */

describe('§13-5 点选三档（旁举 18 格）', () => {
  const bases = [
    ['空选', []],
    ['单选 A', [A]],
    ['多选 A+B', [A, B]],
  ]

  it('无修饰键：命中 → 替换；空地 → 清空', () => {
    const expected = [['poi_1'], ['poi_1'], ['poi_1']]
    bases.forEach(([label, entries], i) => {
      expect(ids(settleClick(selOf(entries), { entry: X }, {})), label).toEqual(expected[i])
      expect(settleClick(selOf(entries), null, {})).toEqual(emptySelection())
    })
  })

  it('Shift：命中 → 并（不 toggle）；空地 → 不变', () => {
    const expected = [['poi_1'], ['poi_2', 'poi_1'], ['poi_2', 'poi_3', 'poi_1']]
    bases.forEach(([label, entries], i) => {
      expect(ids(settleClick(selOf(entries), { entry: X }, { shift: true })), label).toEqual(expected[i])
      expect(settleClick(selOf(entries), null, { shift: true })).toEqual(selOf(entries))
    })
  })

  it('Alt：命中 → 差；空地 → 不变', () => {
    // X 不在任何一个 base 里：差集只对"选中成员"生效
    const expected = [[], ['poi_2'], ['poi_2', 'poi_3']]
    bases.forEach(([label, entries], i) => {
      expect(ids(settleClick(selOf(entries), { entry: X }, { alt: true })), label).toEqual(expected[i])
      expect(settleClick(selOf(entries), null, { alt: true })).toEqual(selOf(entries))
    })
  })

  it('Alt 点已选中的成员 → 减选（差集的正面用例）', () => {
    expect(ids(settleClick(selOf([A, B]), { entry: A }, { alt: true }))).toEqual(['poi_3'])
    expect(settleClick(selOf([A]), { entry: A }, { alt: true })).toEqual(emptySelection())
  })

  it('Shift+Alt 不存在：等价于普通点击（不带修饰）', () => {
    bases.forEach(([label, entries]) => {
      expect(settleClick(selOf(entries), { entry: X }, { shift: true, alt: true }), label).toEqual(
        settleClick(selOf(entries), { entry: X }, {}),
      )
    })
  })

  it('Ctrl + 单击 = 普通单击（不让 Ctrl 变死键）', () => {
    expect(settleClick(selOf([A]), { entry: X }, { ctrl: true })).toEqual(settleClick(selOf([A]), { entry: X }, {}))
  })

  it('修饰键解析表：三档点选 / 四档框选', () => {
    expect(resolveClickOperation({})).toBe('replace')
    expect(resolveClickOperation({ shift: true })).toBe('add')
    expect(resolveClickOperation({ alt: true })).toBe('subtract')
    expect(resolveClickOperation({ shift: true, alt: true })).toBe('replace')
    expect(resolveClickOperation({ ctrl: true })).toBe('replace')

    expect(resolveBoxOperation({ ctrl: true })).toBe('replace')
    expect(resolveBoxOperation({ ctrl: true, shift: true })).toBe('add')
    expect(resolveBoxOperation({ ctrl: true, alt: true })).toBe('subtract')
    expect(resolveBoxOperation({ ctrl: true, shift: true, alt: true })).toBe('intersect')
    expect(resolveBoxOperation({})).toBe('replace')
  })
})

/* ============================================================
 * §13-7 多选时点成员：不收缩
 * ============================================================ */

describe('§13-7 替换不收缩（PS 语义）', () => {
  it('多选里点其中一个成员 → 选区不变', () => {
    const before = selOf([A, B])
    expect(settleClick(before, { entry: A }, {})).toEqual(before)
    expect(settleClick(before, { entry: B }, {})).toEqual(before)
  })

  it('`applyOperation` 的替换分支：候选 ⊆ 选区时原样返回', () => {
    const before = selOf([A, B])
    expect(applyOperation('replace', before, [A])).toEqual(before)
    expect(ids(applyOperation('replace', before, [X]))).toEqual(['poi_1'])
  })
})

/* ============================================================
 * §13-8 空白拖动 = 无效
 * ============================================================ */

describe('§13-8 空白拖动 = 无效操作（不画框、不动东西、不开事务）', () => {
  it('命中为空 + 无 Ctrl → invalid；有命中才是 move', () => {
    expect(resolveDragIntent({ hit: null, modifiers: {} })).toBe('invalid')
    expect(resolveDragIntent({ hit: null, modifiers: { shift: true } })).toBe('invalid')
    expect(resolveDragIntent({ hit: { entry: X }, modifiers: {} })).toBe('move')
    expect(resolveDragIntent({ hit: { entry: X }, modifiers: { shift: true } })).toBe('move')
  })

  it('Ctrl 才是框选入口；Alt 按住不许拖（只做减法）', () => {
    expect(resolveDragIntent({ hit: null, modifiers: { ctrl: true } })).toBe('box')
    expect(resolveDragIntent({ hit: { entry: X }, modifiers: { ctrl: true } })).toBe('box')
    expect(resolveDragIntent({ hit: { entry: X }, modifiers: { alt: true } })).toBe('invalid')
    expect(resolveDragIntent({ hit: { entry: X }, modifiers: { shift: true, alt: true } })).toBe('invalid')
  })

  it('纯判定不改选区：invalid 之后选区仍是原样', () => {
    const before = selOf([A, B])
    const intent = resolveDragIntent({ hit: null, modifiers: {} })
    expect(intent).toBe('invalid')
    expect(before).toEqual(selOf([A, B]))
  })
})

/* ============================================================
 * §13-9 框选四档
 * ============================================================ */

describe('§13-9 框选四种运算', () => {
  const base = selOf([A])

  it('Ctrl = 替换（框住一个子集就收缩）', () => {
    const result = settleBox(null, base, [B], { ctrl: true }, { normalize: false })
    expect(ids(result.selection)).toEqual(['poi_3'])
  })

  it('Ctrl+Shift = 并', () => {
    const result = settleBox(null, base, [B], { ctrl: true, shift: true }, { normalize: false })
    expect(ids(result.selection)).toEqual(['poi_2', 'poi_3'])
  })

  it('Ctrl+Alt = 差', () => {
    const result = settleBox(null, base, [A, B], { ctrl: true, alt: true }, { normalize: false })
    expect(ids(result.selection)).toEqual([])
    const keep = settleBox(null, base, [B], { ctrl: true, alt: true }, { normalize: false })
    expect(ids(keep.selection)).toEqual(['poi_2'])
  })

  it('Ctrl+Shift+Alt = 交', () => {
    const result = settleBox(null, base, [A, B], { ctrl: true, shift: true, alt: true }, { normalize: false })
    expect(ids(result.selection)).toEqual(['poi_2'])
  })

  it.each([{ alt: true }, { shift: true }, { alt: true, shift: true }])(
    '框选运算 %o 保留仍在选区中的活动项',
    (modifiers) => {
      const project = { pois: [{ id: A.id }, { id: B.id }] }
      const selection = { ...selOf([A, B]), active: A }
      const candidates = modifiers.shift ? [A, B] : []
      const result = settleBox(project, selection, candidates, { ctrl: true, ...modifiers })
      expect(result.selection.entries).toEqual([A, B])
      expect(result.selection.active).toBe(result.selection.entries[0])
    },
  )

  it('升到要素级保留首次出现顺序、不同类型和活动要素', () => {
    const road = nodeEntry('road', 'shared', 0)
    const rail = nodeEntry('rail', 'shared', 1)
    const selection = raiseToFeatures(selOf([road, rail, segmentEntry('road', 'shared', 0)]))
    expect(selection.entries).toEqual([featureEntry('road', 'shared'), featureEntry('rail', 'shared')])
    expect(selection.active).toBe(selection.entries[0])
  })

  it('从整条道路减去一个节点，保留其余节点和线段', () => {
    const road = featureEntry('road', 'road_1')
    const project = { roads: [{ id: road.id, points: Array(14).fill(0) }] }
    const result = settleBox(project, selOf([road]), [nodeEntry('road', road.id, 0)], { ctrl: true, alt: true })
    expect(result.selection.entries).toEqual([nodeEntry('road', road.id, 1), segmentEntry('road', road.id, 0)])
  })

  it('空框（替换）= 清空', () => {
    const result = settleBox(null, base, [], { ctrl: true }, { normalize: false })
    expect(result.selection).toEqual(emptySelection())
  })
})

/* ============================================================
 * 框选没有上限（E-5 定稿；旧 §13-10 的 2000 条整批拒绝已删除）
 * ============================================================ */

describe('框选不设上限', () => {
  function many(count) {
    return Array.from({ length: count }, (_, i) => featureEntry('poi', `poi_${i + 1}`))
  }

  it('2 万条照收，不做部分结果、不拒绝', () => {
    const base = selOf([A])
    const lots = settleBox(null, base, many(20000), { ctrl: true }, { normalize: false })
    expect(lots.selection.entries).toHaveLength(20000)
    expect(lots.count).toBe(20000)
    expect(lots.rejected).toBeUndefined()
    expect(lots.reason).toBeUndefined()
  })
})

/* ============================================================
 * §13-11 框选粒度（2026-12-04 修订：不再复位到 feature）
 * ============================================================ */

describe('§13-11 框选结果是 sub 级（点 / 段独立）', () => {
  it('子级选区 + 框选 → 仍是子级，候选原样进选区', () => {
    const sub = { level: 'sub', entries: [nodeEntry('road', 'road_1', 0)], active: nodeEntry('road', 'road_1', 0) }
    const result = settleBox(null, sub, [nodeEntry('road', 'road_9', 2)], { ctrl: true }, { normalize: false })
    expect(result.selection.level).toBe('sub')
    expect(result.selection.entries).toEqual([nodeEntry('road', 'road_9', 2)])
  })
})

/* ============================================================
 * §13-6 两级阶梯（真实命中闭环）
 * ============================================================ */

function stairProject() {
  const n = (x, y) => [x, y, 0, x, y, x, y]
  return {
    version: 7,
    crs: { type: 'local', scale: 1 },
    extent: { width: 10, height: 10 },
    roads: [
      {
        id: 'road_1',
        points: [n(0, 0), n(2, 0)].flat(),
        closed: false,
        z: 0,
        category: 'primary',
        style: { width: 20, step: 3, fill: '#FFF', stroke: '#000' },
        lanes: { count: 1, divided: false, separator: 0 },
        attach: { start: null, end: null },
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
      },
    ],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    meta: { name: 'e1-selection', created: 0, modified: 0 },
  }
}

describe('§13-6 单击两级阶梯', () => {
  const project = stairProject()

  /** 按"当前粒度"取命中（§3：cand = hitTest(pt, S.level)） */
  function clickAt(selection, pt) {
    const level = selection.level === 'sub' ? 'sub' : 'feature'
    const hit = hitTest(project, VIEW, pt, { level, selection }).hit
    const subHit = level === 'feature' ? hitTest(project, VIEW, pt, { level: 'sub', selection }).hit : null
    return settleClick(selection, hit, {}, { subHit })
  }

  it('两次点击走完"要素 → 子级"，第 3 次不变', () => {
    const first = clickAt(emptySelection(), { x: 0, y: 0 })
    expect(first.level).toBe('feature')
    expect(first.entries).toEqual([featureEntry('road', 'road_1')])

    const second = clickAt(first, { x: 0, y: 0 })
    expect(second.level).toBe('sub')
    expect(second.entries).toEqual([nodeEntry('road', 'road_1', 0)])

    const third = clickAt(second, { x: 0, y: 0 })
    expect(third).toEqual(second)
  })

  it('Esc 一步回升；Ctrl+A 一次到要素级', () => {
    const sub = { level: 'sub', entries: [nodeEntry('road', 'road_1', 1)], active: nodeEntry('road', 'road_1', 1) }
    expect(escapeSelection(sub)).toEqual({ level: 'feature', entries: [featureEntry('road', 'road_1')], active: featureEntry('road', 'road_1') })
    expect(raiseToFeatures(sub).entries).toEqual([featureEntry('road', 'road_1')])
    expect(escapeSelection(selOf([A]))).toEqual(emptySelection())
    expect(raiseToFeatures(emptySelection())).toEqual(emptySelection())
  })

  it('子级里 6px 内拿点、6px 外拿段（同一层互不抢占）', () => {
    const featureSel = selOf([featureEntry('road', 'road_1')])
    expect(hitTest(project, VIEW, { x: 0, y: 5.99 }, { level: 'sub', selection: featureSel }).hit.type).toBe('node')
    expect(hitTest(project, VIEW, { x: 0, y: 6.01 }, { level: 'sub', selection: featureSel }).hit.type).toBe('segment')
  })
})

/* ============================================================
 * §1 地址与 §11 不变量
 * ============================================================ */

describe('§1 地址：格式化 / 解析往返', () => {
  const cases = [
    featureEntry('road', 'road_5'),
    segmentEntry('road', 'road_5', 2),
    nodeEntry('road', 'road_5', 3),
    ringEntry('region', 'region_2', 0),
    ringEntry('region', 'region_2', 0, 1),
    ringEntry('region', 'region_2', 1),
    ringNodeEntry('region', 'region_2', 0, 4, 1),
    nodeEntry('rail', 'rail_1', 2),
    featureEntry('basemap', 'bm_1'),
  ]

  it('每个形状都能 format → parse 回同一条目', () => {
    for (const entry of cases) {
      const address = formatAddress(entry)
      expect(address).not.toBe('')
      expect(parseAddress(address)).toEqual(entry)
    }
  })

  it('规范 §1 的地址串形状', () => {
    expect(formatAddress(featureEntry('road', 'road_5'))).toBe('road:road_5')
    expect(formatAddress(segmentEntry('road', 'road_5', 2))).toBe('road:road_5@s2')
    expect(formatAddress(nodeEntry('road', 'road_5', 3))).toBe('road:road_5#n3')
    expect(formatAddress(ringEntry('region', 'region_2', 0))).toBe('region:region_2@k0')
    expect(formatAddress(ringNodeEntry('region', 'region_2', 0, 4, 1))).toBe('region:region_2@k0h1#n4')
    expect(formatAddress(featureEntry('basemap', 'bm_1'))).toBe('basemap:bm_1')
  })

  it('非法地址返回 null（不抛错）', () => {
    expect(parseAddress('')).toBeNull()
    expect(parseAddress('road')).toBeNull()
    expect(parseAddress('road:road_5@sX')).toBeNull()
  })
})

describe('§11 规范化', () => {
  const n = (x, y) => [x, y, 0, x, y, x, y]
  const road = {
    id: 'road_1',
    points: [n(0, 0), n(2, 0)].flat(),
    closed: false,
    style: { width: 20, step: 3 },
    lanes: { count: 1, divided: false, separator: 0 },
    visible: true,
    locked: false,
  }
  const region = {
    id: 'region_1',
    points: [n(0, 0), n(1, 0), n(1, 1), n(0, 1)].flat(),
    pieces: [],
    holes: [[]],
    visible: true,
    locked: false,
  }
  const project = { roads: [road], regions: [region], rails: [], pois: [], texts: [], basemaps: [] }

  it('去重（不变量 3）', () => {
    const roadEntry = featureEntry('road', 'road_1')
    const result = normalizeSelection(project, selOf([roadEntry, roadEntry, featureEntry('poi', 'poi_99')]))
    // poi_99 在 project 里不存在 → missing；road_1 出现两次 → duplicate
    expect(result.stats).toMatchObject({ duplicate: 1, missing: 1, kept: 1 })
    expect(result.selection.entries).toEqual([roadEntry])
  })

  it('地址失效剔除并计数（不变量 6，不抛错）', () => {
    const result = normalizeSelection(project, selOf([nodeEntry('road', 'road_1', 99), segmentEntry('road', 'road_1', 0)]))
    expect(result.stats).toMatchObject({ stale: 1, kept: 1 })
    expect(result.selection.entries).toEqual([segmentEntry('road', 'road_1', 0)])
  })

  it('区域环地址：k0 与 k0h0 的边界按 holes 长度判', () => {
    expect(normalizeSelection(project, selOf([ringEntry('region', 'region_1', 0)])).stats.stale).toBe(0)
    expect(normalizeSelection(project, selOf([ringEntry('region', 'region_1', 1)])).stats.stale).toBe(1)
    expect(normalizeSelection(project, selOf([ringEntry('region', 'region_1', 0, 0)])).stats.stale).toBe(1)
  })

  it('锁定 / 隐藏剔除并计数（不变量 5）', () => {
    const lockedProject = { ...project, roads: [{ ...road, locked: true }] }
    expect(normalizeSelection(lockedProject, selOf([featureEntry('road', 'road_1')])).stats).toMatchObject({ locked: 1, kept: 0 })
    const hiddenProject = { ...project, regions: [{ ...region, visible: false }] }
    expect(normalizeSelection(hiddenProject, selOf([featureEntry('region', 'region_1')])).stats).toMatchObject({ hidden: 1 })
  })

  it('父子折叠（不变量 4）：整条在选区时不再记它的点', () => {
    const result = normalizeSelection(project, selOf([featureEntry('road', 'road_1'), nodeEntry('road', 'road_1', 0)]))
    expect(result.selection.entries).toEqual([featureEntry('road', 'road_1')])
    expect(result.selection.level).toBe('feature')
  })

  it('active 必须 ∈ entries（不变量 9）', () => {
    const selection = { level: 'feature', entries: [A, B], active: featureEntry('poi', 'poi_99') }
    const result = normalizeSelection(project, selection)
    expect(result.selection.entries).toEqual([]) // 两个 poi 都不在 project 里
    expect(result.selection.active).toBeNull()

    const withFeature = normalizeSelection(project, { level: 'feature', entries: [featureEntry('road', 'road_1')], active: A })
    expect(withFeature.selection.active).toEqual(featureEntry('road', 'road_1'))
  })
})
