import { describe, expect, it } from 'vitest'
import { createView } from '../../src/l0-geom/view.js'
import { defaultStyle } from '../../src/l0-model/catalog.js'
import { normalizeLanes } from '../../src/l0-model/normalize.js'
import { migrate } from '../../src/l0-model/schema.js'
import { CAP_BUTT, CAP_ROUND, collectCaps } from '../../src/l1-derive/caps.js'
import { arrowTracksForCarriageway, carriagewayDirection, collectCarriagewayArrows } from '../../src/l1-derive/road-arrows.js'
import { collectRoadLabels } from '../../src/l1-layout/road-label.js'
import { expandSection } from '../../src/l1-profile/section.js'
import { buildScene } from '../../src/l2-scene/build.js'
import { GROUP } from '../../src/l2-scene/sort.js'
import { appendArcToDraft } from '../../src/l4-tools/draft-kernel.js'
import { computeCircle, snapTargetOnCircle, updateLockedSweep } from '../../src/l4-tools/pen-arc.js'
import { updateRegionStyleCommand } from '../../src/l5-commands/region-style.js'
import { reverseRoadCommand } from '../../src/l5-commands/road.js'
import { setSegmentStyleCommand, updateRoadStyleCommand } from '../../src/l5-commands/road-style.js'
import { createStore } from '../../src/l5-store/index.js'
import { hexToHsv, hsvToHex } from '../../src/l6-ui/color-picker.js'

const corner = (x, y) => [x, y, 0, x, y, x, y]
const makeProject = (patch = {}) =>
  migrate({
    version: 8,
    roads: [],
    regions: [],
    rails: [],
    pois: [],
    texts: [],
    junctions: [],
    ...patch,
  })

describe('1. 独立左右分离车道 (lanes.left / lanes.right)', () => {
  it('显式 left/right 生成非对称左右幅宽，未指定时保持旧版对象结构兼容', () => {
    const legacy = normalizeLanes({ count: 4, divided: true, separator: 1 })
    expect(legacy).toEqual({ count: 4, divided: true, separator: 1, warnings: [] })
    expect('left' in legacy).toBe(false)

    const asym = normalizeLanes({ divided: true, left: 3, right: 1, separator: 1 })
    expect(asym).toEqual({ count: 4, divided: true, separator: 1, left: 3, right: 1, warnings: [] })

    const sec = expandSection({
      width: 5,
      step: 4,
      count: asym.count,
      left: asym.left,
      right: asym.right,
      divided: true,
      separator: 4,
    })
    expect(sec.divided).toBe(true)
    expect(sec.cwL).toBeGreaterThan(sec.cwR)
    expect(sec.cwL).toBe(5 + 2 * 4)
    expect(sec.cwR).toBe(5)
    expect(sec.count).toBe(4)
  })

  it('反转道路 (reverseRoad) 同步互换主样式与 styleRanges 中的 left ↔ right', () => {
    const base = makeProject({
      roads: [
        {
          id: 'road_1',
          category: 'trunk',
          style: defaultStyle('trunk'),
          points: [...corner(0, 0), ...corner(1, 0), ...corner(2, 0)],
          lanes: { divided: true, left: 3, right: 1, count: 4, separator: 3 },
          level: 0,
        },
      ],
    })
    const store = createStore({ project: base })
    store.dispatch(setSegmentStyleCommand('road_1', [0], { lanes: { divided: true, left: 4, right: 2, count: 6, separator: 3 } }))

    store.dispatch(reverseRoadCommand('road_1'))
    const road = store.getState().project.roads[0]
    expect(road.lanes.left).toBe(1)
    expect(road.lanes.right).toBe(3)
    expect(road.lanes.count).toBe(4)
    expect(road.styleRanges[0].style.lanes.left).toBe(2)
    expect(road.styleRanges[0].style.lanes.right).toBe(4)
  })
})

describe('2. 圆模式道路吸附、1/2 预设半圆与双向拖扫', () => {
  const draft = { points: [...corner(-1, 0), ...corner(0, 0)], snaps: [null, null], segSpecs: [null] }

  it('阶段 A：吸附到目标点时精确计算过吸附点的相切圆', () => {
    const snapTarget = { type: 'node', road: 'road_1', node: 0, x: 1, y: 1 }
    const arc = computeCircle(draft.points, { x: 1.02, y: 0.98 }, 0.01, { snapTarget })
    expect(arc.valid).toBe(true)
    expect(arc.center.x).toBeCloseTo(0, 6)
    expect(arc.center.y).toBeCloseTo(1, 6)
    expect(arc.radius).toBeCloseTo(1, 6)
    expect(Math.hypot(snapTarget.x - arc.center.x, snapTarget.y - arc.center.y)).toBeCloseTo(arc.radius, 6)
    expect(arc.sweep).toBeCloseTo(Math.PI / 2, 5)
    expect(arc.endSnap).toBe(snapTarget)
  })

  it('阶段 A：自由光标沿法线移动触发 1/2 半圆弧预设 (±180°)', () => {
    const arc = computeCircle(draft.points, { x: 0.05, y: 2.0 }, 0.01)
    expect(arc.valid).toBe(true)
    expect(arc.preset).toBe('half')
    expect(arc.radius).toBeCloseTo(1.0, 5)
    expect(arc.center.x).toBeCloseTo(0, 5)
    expect(arc.center.y).toBeCloseTo(1, 5)
    expect(Math.abs(arc.sweep)).toBeCloseTo(Math.PI, 6)
  })

  it('阶段 A：按住 Shift 反方向支持反向 1/4、1/2、3/4 与 Alt 前后圆 1/2 和 3/4', () => {
    // 普通模式 + Shift：后方变反向 1/4 (-90°)，前方变反向 3/4 (-270°)，正侧变反向 1/2 (-180°)
    const revQuarter = computeCircle(draft.points, { x: -1, y: 1 }, 0.01, { reverse: true })
    expect(revQuarter.preset).toBe('quarter')
    expect(revQuarter.sweep).toBeCloseTo(-Math.PI / 2, 5)

    const revThreeQuarter = computeCircle(draft.points, { x: 1, y: 1 }, 0.01, { reverse: true })
    expect(revThreeQuarter.preset).toBe('three-quarter')
    expect(revThreeQuarter.sweep).toBeCloseTo((-3 * Math.PI) / 2, 5)

    const revHalf = computeCircle(draft.points, { x: 0.05, y: 2.0 }, 0.01, { reverse: true })
    expect(revHalf.preset).toBe('half')
    expect(revHalf.sweep).toBeCloseTo(-Math.PI, 5)

    // Alt 前后圆也支持 1/2 半圆与 Shift 反向 3/4 圆弧
    const altHalf = computeCircle(draft.points, { x: 2.0, y: 0.05 }, 0.01, { alt: true })
    expect(altHalf.preset).toBe('half')
    expect(Math.abs(altHalf.sweep)).toBeCloseTo(Math.PI, 5)

    const altRev34 = computeCircle(draft.points, { x: 1.0, y: -1.0 }, 0.01, { alt: true, reverse: true })
    expect(altRev34.preset).toBe('three-quarter')
    expect(Math.abs(altRev34.sweep)).toBeCloseTo((3 * Math.PI) / 2, 5)
  })

  it('阶段 B：锁圆后支持顺/逆时针双向连续扫角跨过 0°', () => {
    const preview = computeCircle(draft.points, { x: 1, y: 1 }, 0.01)
    let locked = { ...preview, locked: true }
    const stepAt = (sweepRad) => {
      const a = locked.startAngle + sweepRad
      const pt = { x: locked.center.x + Math.cos(a) * locked.radius, y: locked.center.y + Math.sin(a) * locked.radius }
      locked = updateLockedSweep(locked, pt, {}, 0.01)
    }
    stepAt(Math.PI / 4)
    expect(locked.sweep).toBeCloseTo(Math.PI / 4, 4)
    stepAt(0.1)
    stepAt(-0.2)
    expect(locked.sweep).toBeLessThan(0)
    stepAt(-Math.PI / 2)
    expect(locked.sweep).toBeCloseTo(-Math.PI / 2, 4)
    expect(locked.sign).toBe(-1)
  })

  it('阶段 B：锁圆扫角与道路线段精确求交并落盘 endSnap', () => {
    const project = makeProject({
      roads: [
        {
          id: 'road_target',
          category: 'secondary',
          style: defaultStyle('secondary'),
          points: [...corner(-2, 1), ...corner(2, 1)],
          lanes: { count: 2, divided: false, separator: 0 },
          level: 0,
          closed: false,
        },
      ],
    })
    const view = createView({ scale: 1000, baseX: 0, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const arc = { ...computeCircle(draft.points, { x: 1, y: 1 }, 0.01), locked: true }
    const rawSnap = { type: 'segment', road: 'road_target', segment: 0, t: 0.745, x: 0.98, y: 1.0 }
    const hit = snapTargetOnCircle(arc, project, view, rawSnap)
    expect(hit).not.toBeNull()
    expect(hit.x).toBeCloseTo(1.0, 4)
    expect(hit.y).toBeCloseTo(1.0, 4)
    expect(Math.hypot(hit.x - arc.center.x, hit.y - arc.center.y)).toBeCloseTo(arc.radius, 4)

    const draftCopy = { points: [...draft.points], snaps: [...draft.snaps], segSpecs: [...draft.segSpecs] }
    const swept = updateLockedSweep(arc, { x: 0.98, y: 1.0 }, {}, 0.01, { snapTarget: hit })
    const res = appendArcToDraft(draftCopy, swept)
    expect(res.ok).toBe(true)
    const saved = draftCopy.snaps[draftCopy.snaps.length - 1]
    expect(saved).toMatchObject({ type: 'segment', road: 'road_target', segment: 0 })
    expect(saved.t).toBeCloseTo(0.75, 4)
  })
})

describe('3. 道路方向箭头（所有道路支持，≥ 75% 且开关开启时显示）与虚拟 T 路口端帽', () => {
  it('scale < 750 或 arrows=false 不生成箭头；scale ≥ 750 为单行、分离双向与普通双向全部生成带把小 V 箭头', () => {
    const project = makeProject({
      roads: [
        {
          id: 'r_oneway',
          category: 'secondary',
          points: [...corner(0, 0), ...corner(0.4, 0)],
          lanes: { count: 2, divided: false, separator: 0 },
          oneway: 'yes',
          level: 0,
          style: { fill: '#FFFFFF', stroke: '#BBC3BF' },
        },
        {
          id: 'r_divided',
          category: 'trunk',
          points: [...corner(0, 0.1), ...corner(0.4, 0.1)],
          lanes: { count: 4, divided: true, separator: 3, left: 2, right: 2 },
          oneway: 'no',
          level: 0,
          style: { fill: '#F7C96F', stroke: '#C89135' },
        },
        {
          id: 'r_twoway',
          category: 'secondary',
          points: [...corner(0, 0.2), ...corner(0.4, 0.2)],
          lanes: { count: 2, divided: false, separator: 0 },
          oneway: 'no',
          level: 0,
          style: { fill: '#FFFFFF', stroke: '#BBC3BF' },
        },
      ],
    })

    const view74 = createView({ scale: 740, baseX: 0.2, baseY: 0.1, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const scene74 = buildScene(project, view74)
    expect(scene74.items.filter((it) => String(it.key).startsWith('arrow:'))).toHaveLength(0)

    const view75 = createView({ scale: 750, baseX: 0.2, baseY: 0.1, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const sceneOff = buildScene(project, view75, { arrows: false })
    expect(sceneOff.items.filter((it) => String(it.key).startsWith('arrow:'))).toHaveLength(0)

    const scene75 = buildScene(project, view75)
    const arrows = scene75.items.filter((it) => String(it.key).startsWith('arrow:'))
    expect(arrows.length).toBeGreaterThan(0)
    expect(arrows.some((it) => it.key.startsWith('arrow:r_oneway:') && it.key.endsWith(':s'))).toBe(true)
    expect(arrows.some((it) => it.key.startsWith('arrow:r_oneway:') && it.key.endsWith(':h'))).toBe(true)
    expect(arrows.some((it) => it.key.startsWith('arrow:r_divided:'))).toBe(true)
    // 普通未分离双向路同样生成左右错位双排反向箭头
    expect(arrows.some((it) => it.key.includes('r_twoway:') && it.key.includes(':r:'))).toBe(true)
    expect(arrows.some((it) => it.key.includes('r_twoway:') && it.key.includes(':l:'))).toBe(true)
    for (const it of arrows) {
      expect(it.kind).toBe('casing')
      expect(it.z[1]).toBe(GROUP.arrow)
      expect(it.z[0]).toBe(0)
    }

    expect(carriagewayDirection(true, 'L', 'no', 'right')).toBe(-1)
    expect(carriagewayDirection(true, 'R', 'no', 'right')).toBe(1)
    expect(carriagewayDirection(true, 'L', 'no', 'left')).toBe(1)
    expect(carriagewayDirection(true, 'R', 'no', 'left')).toBe(-1)
    expect(arrowTracksForCarriageway(false, 'C', 'no', 'right')).toHaveLength(2)
    expect(collectCarriagewayArrows(null, view75)).toEqual([])
  })

  it('虚拟 T 路口端点贴合对方线段内部时削平圆帽 (CAP_BUTT)，跨层高架不削平', () => {
    const project = {
      roads: [
        { id: 'main', level: 0, closed: false, points: [...corner(0, 0), ...corner(1, 0)] },
        // stem 起点 (0.5, 0) 落在 main 线段中段（main 在此无节点 → 虚拟 T 路口）
        { id: 'stem', level: 0, closed: false, points: [...corner(0.5, 0), ...corner(0.5, 1)] },
        // bridge 起点在同 xy 但 level=1, z=0.005 → 不应削平
        {
          id: 'bridge',
          level: 1,
          closed: false,
          points: [0.5, 0, 0.005, 0.5, 0, 0.5, 0, 0.5, -1, 0.005, 0.5, -1, 0.5, -1],
        },
      ],
    }
    const { byRoad, stats } = collectCaps(project)
    expect(byRoad.get('stem').start).toBe(CAP_BUTT)
    expect(byRoad.get('stem').end).toBe(CAP_ROUND)
    expect(byRoad.get('bridge').start).toBe(CAP_ROUND)
    expect(stats.virtualButt).toBe(1)
  })
})

describe('4. HSV 调色板数学转换、路名编辑与自定义虚线长度', () => {
  it('hexToHsv ↔ hsvToHex 往返无误差', () => {
    for (const hex of ['#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#000000', '#5B8DEF', '#F7C96F']) {
      const hsv = hexToHsv(hex)
      expect(hsvToHex(hsv.h, hsv.s, hsv.v)).toBe(hex)
    }
  })

  it('路名编辑写入 nameCustom 且多层高架不遮挡路名标注', () => {
    const base = makeProject({
      roads: [
        {
          id: 'road_1',
          category: 'trunk',
          style: defaultStyle('trunk'),
          lanes: { count: 4, divided: false, separator: 0 },
          level: 15,
          points: [...corner(0, 0), ...corner(2, 0)],
        },
      ],
    })
    const store = createStore({ project: base })
    store.dispatch(updateRoadStyleCommand('road_1', { name: '长安大道' }))
    const road = store.getState().project.roads[0]
    expect(road.name).toBe('长安大道')
    expect(road.nameCustom).toBe(true)

    const view = createView({ scale: 500, baseX: 1, baseY: 0, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const res = collectRoadLabels(store.getState().project, view)
    expect(res.items.length).toBeGreaterThan(0)
    expect(res.items[0].z[0]).toBeGreaterThan(15)

    store.dispatch(updateRoadStyleCommand('road_1', { name: '' }))
    expect(store.getState().project.roads[0].name).toBe('')
    expect(store.getState().project.roads[0].nameCustom).toBe(false)
  })

  it('自定义区划虚线长度 [dashLen, dashGap] 完整持久化并进入场景渲染', () => {
    const base = makeProject({
      regions: [
        {
          id: 'region_1',
          type: 'custom',
          points: [...corner(0, 0), ...corner(1, 0), ...corner(1, 1), ...corner(0, 1)],
          fill: '#5B8DEF',
          fillOpacity: 0.25,
          stroke: '#3A6FD8',
          strokeWidth: 2,
          dash: [8, 4],
        },
      ],
    })
    const store = createStore({ project: base })
    store.dispatch(updateRegionStyleCommand('region_1', { dash: [14, 6] }))
    expect(store.getState().project.regions[0].dash).toEqual([14, 6])

    const view = createView({ scale: 500, baseX: 0.5, baseY: 0.5, offsetX: 400, offsetY: 300, width: 800, height: 600 })
    const scene = buildScene(store.getState().project, view)
    const border = scene.items.find((it) => String(it.key).includes('region_1') && it.style?.dash)
    expect(border?.style?.dash).toEqual([14, 6])
  })
})
