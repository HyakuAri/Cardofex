/**
 * 决策 D52 · 一笔画自交道路自动拆分与两步撤销单元测试
 *
 * 覆盖：
 * - 五角星闭合道路：5 处同 level 自交 → 自动拆成 10 段互不自交子路 + 5 个 4 路共享 junction，二次检测零自交；
 * - 开口 8 字形曲线道路：精确 de Casteljau 插点保手柄，拆成 3 段 + 1 个 4 路 junction，水滴环首尾不误判自交；
 * - 跨 level 螺旋立交（spans 含 level 1）：不同层交叉绝不拆分；
 * - withRoadSettle 两步历史：落自交路 → 自动多落一步拆分 → Ctrl+Z 一次回到一笔画自交原状 → Ctrl+Z 两次回到空图，事务拖动中不拆。
 */

import { describe, expect, it } from 'vitest'
import { defaultLanes, defaultStyle } from '../../src/l0-model/catalog.js'
import { migrate } from '../../src/l0-model/schema.js'
import { createStore } from '../../src/l5-store/index.js'
import {
  findRoadSelfIntersections,
  splitSelfIntersectingRoad,
  withRoadSettle,
} from '../../src/l5-commands/road-self-split.js'

const path = (...nodes) => {
  const out = []
  for (const [x, y, z = 0] of nodes) out.push(x, y, z, x, y, x, y)
  return out
}

const makeRoad = (id, nodes, over = {}) => {
  const category = over.category ?? 'expressway'
  return {
    id,
    category,
    style: defaultStyle(category),
    lanes: defaultLanes(category),
    level: 0,
    points: path(...nodes),
    ...over,
  }
}

describe('D52 · 一笔画自交道路自动拆分（road-self-split）', () => {
  it('闭合五角星：5 处同层自交 → 拆成 10 段无自交子路 + 5 个 4 路 junction，幂等不循环', () => {
    const star = []
    for (let k = 0; k < 5; k++) {
      const ang = -Math.PI / 2 + (k * 4 * Math.PI) / 5
      star.push([5 + 4 * Math.cos(ang), 5 + 4 * Math.sin(ang)])
    }
    const project = migrate({
      version: 7,
      roads: [makeRoad('road_star', star, { closed: true })],
      regions: [],
      rails: [],
      pois: [],
    })

    const hits = findRoadSelfIntersections(project.roads[0])
    expect(hits).toHaveLength(5)

    const res = splitSelfIntersectingRoad(project, 'road_star')
    expect(res.changed).toBe(true)
    expect(res.crossings).toBe(5)
    expect(res.pieces).toBe(10)
    expect(res.project.roads).toHaveLength(10)
    // 首段保留原 id
    expect(res.project.roads[0].id).toBe('road_star')
    // 5 处交点各建 1 条 4 成员 junction
    expect(res.project.junctions).toHaveLength(5)
    expect(res.project.junctions.every((j) => j.members.length === 4)).toBe(true)
    // 拆分后的所有子路都不再自交（幂等）
    for (const r of res.project.roads) {
      expect(findRoadSelfIntersections(r)).toHaveLength(0)
    }
  })

  it('开口 8 字形曲线：拆分保手柄，拆成 3 段 + 1 个 4 路 junction，子环不再触发自交', () => {
    // 4 节点 ribbon：(0,0) -> (6,6) -> (6,0) -> (0,6)，段 0 与段 2 在 (3,3) 相交
    // 并给节点 1/2 加弯曲手柄验证曲线保形
    const pts = [
      0, 0, 0, 0, 0, 0, 0,
      6, 6, 0, 5, 5, 7, 5,
      6, 0, 0, 7, 1, 5, 1,
      0, 6, 0, 0, 6, 0, 6,
    ]
    const project = migrate({
      version: 7,
      roads: [makeRoad('road_ribbon', [], { points: pts, closed: false })],
      regions: [],
      rails: [],
      pois: [],
    })
    const res = splitSelfIntersectingRoad(project, 'road_ribbon')
    expect(res.changed).toBe(true)
    expect(res.crossings).toBe(1)
    expect(res.pieces).toBe(3)
    expect(res.project.roads).toHaveLength(3)
    expect(res.project.junctions).toHaveLength(1)
    expect(res.project.junctions[0].members).toHaveLength(4)
    // 验证弯曲手柄未被清零
    const loop = res.project.roads[1]
    expect(loop.points[1 * 7 + 5]).not.toBe(loop.points[1 * 7])
    for (const r of res.project.roads) {
      expect(findRoadSelfIntersections(r)).toHaveLength(0)
    }
  })

  it('跨 level 螺旋立交（spans 抬高段 2 为 level 1）：不同层交叉绝不拆分', () => {
    const project = migrate({
      version: 7,
      roads: [
        makeRoad('road_spiral', [[0, 0], [6, 6], [6, 0], [0, 6]], {
          level: 0,
          spans: [{ from: 2, to: 2, kind: 'bridge', level: 1 }],
        }),
      ],
      regions: [],
      rails: [],
      pois: [],
    })
    expect(findRoadSelfIntersections(project.roads[0])).toHaveLength(0)
    const res = splitSelfIntersectingRoad(project, 'road_spiral')
    expect(res.changed).toBe(false)
    expect(res.project.roads).toHaveLength(1)
  })

  it('withRoadSettle：自动落第 2 步历史 + 状态栏提示；Ctrl+Z 一次回一笔画原状、两次回空图', () => {
    const notices = []
    const base = migrate({ version: 7, roads: [], regions: [], rails: [], pois: [] })
    const store = withRoadSettle(createStore({ project: base }), {
      onNotice: (t) => notices.push(t),
    })

    const ribbon = makeRoad('road_1', [[0, 0], [6, 6], [6, 0], [0, 6]])
    store.dispatch({
      id: 'test.add-ribbon',
      label: '画自交路',
      apply: (p) => ({ ...p, roads: [...p.roads, ribbon] }),
    })

    // 自动拆成 3 段 + 1 junction，并给出提示
    expect(store.getState().project.roads).toHaveLength(3)
    expect(store.getState().project.junctions).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('Ctrl+Z')

    // 第一次 Ctrl+Z：回到一笔画自交原状（不重新触发拆分）
    store.undo()
    expect(store.getState().project.roads).toHaveLength(1)
    expect(store.getState().project.roads[0].id).toBe('road_1')
    expect(store.getState().project.junctions).toHaveLength(0)

    // 第二次 Ctrl+Z：回到空图
    store.undo()
    expect(store.getState().project.roads).toHaveLength(0)
  })

  it('事务拖动中不拆分，commitTransaction 后才拆', () => {
    const base = migrate({
      version: 7,
      roads: [makeRoad('road_1', [[0, 0], [6, 0], [6, 6], [0, 6]])],
      regions: [],
      rails: [],
      pois: [],
    })
    const store = withRoadSettle(createStore({ project: base }))
    store.beginTransaction('拖节点')
    // 把节点 1 和 2 交叉成领结
    store.dispatch({
      id: 'test.drag',
      label: '拖',
      apply: (p) => ({
        ...p,
        roads: [{ ...p.roads[0], points: path([0, 0], [6, 6], [6, 0], [0, 6]) }],
      }),
    })
    // 事务中未拆
    expect(store.getState().project.roads).toHaveLength(1)
    store.commitTransaction()
    // 提交后拆成 3 段
    expect(store.getState().project.roads).toHaveLength(3)
  })
})
