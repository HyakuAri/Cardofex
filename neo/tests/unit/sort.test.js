/**
 * 波次 2 · W2-1 · 正式分层排序与 SVG 分组单元测试（`l2-scene/sort.js`）
 */

import { describe, expect, it } from 'vitest'
import { GROUP, LAYER, compareZ, gradeOfCategory, groupNameOf, sortItems, zKey } from '../../src/l2-scene/sort.js'

describe('l2-scene/sort · 物理层 × 阶段 × Z × 等级', () => {
  it('物理层严格升序：底图 < 地块 < 隧道 < 地面 < 桥梁 < 顶层标注', () => {
    expect(LAYER.basemap).toBeLessThan(LAYER.area)
    expect(LAYER.area).toBeLessThan(LAYER.tunnel)
    expect(LAYER.tunnel).toBeLessThan(LAYER.ground)
    expect(LAYER.ground).toBeLessThan(LAYER.bridge)
    expect(LAYER.bridge).toBeLessThan(LAYER.top)
  })

  it('跨层覆盖：桥的 casing 在地面路 surface 之后（整条桥盖住地面路）', () => {
    const items = [
      { key: 'bridge-surface', z: zKey(LAYER.bridge, GROUP.surface, 0.005, 2, 0) },
      { key: 'ground-surface', z: zKey(LAYER.ground, GROUP.surface, 0, 3, 1) },
      { key: 'bridge-casing', z: zKey(LAYER.bridge, GROUP.casing, 0.005, 2, 2) },
      { key: 'ground-casing', z: zKey(LAYER.ground, GROUP.casing, 0, 3, 3) },
      { key: 'area', z: zKey(LAYER.area, GROUP.area, -3, 0, 4) },
    ]
    sortItems(items)
    expect(items.map((x) => x.key)).toEqual(['area', 'ground-casing', 'ground-surface', 'bridge-casing', 'bridge-surface'])
  })

  it('同层同高度：高等级道路（expressway）压在低等级道路（branch）之上', () => {
    expect(gradeOfCategory('expressway')).toBeGreaterThan(gradeOfCategory('primary'))
    expect(gradeOfCategory('primary')).toBeGreaterThan(gradeOfCategory('secondary'))
    expect(gradeOfCategory('secondary')).toBeGreaterThan(gradeOfCategory('branch'))
    const a = zKey(LAYER.ground, GROUP.surface, 0, gradeOfCategory('branch'), 0)
    const b = zKey(LAYER.ground, GROUP.surface, 0, gradeOfCategory('expressway'), 1)
    expect(compareZ(a, b)).toBeLessThan(0)
  })

  it('同层段级 Z：z 高的后画', () => {
    const low = zKey(LAYER.ground, GROUP.surface, 0.001, 5, 0)
    const high = zKey(LAYER.ground, GROUP.surface, 0.004, 1, 1)
    expect(compareZ(low, high)).toBeLessThan(0)
  })

  it('groupNameOf 产出与 SVG 后端对齐的语义组名', () => {
    expect(groupNameOf('basemap')).toBe('basemap')
    expect(groupNameOf('area', { regionType: 'water' })).toBe('area-water')
    expect(groupNameOf('casing', { layer: 0 })).toBe('ground-casing')
    expect(groupNameOf('surface', { layer: 1 })).toBe('bridge-surface')
    expect(groupNameOf('casing', { layer: -1 })).toBe('tunnel-casing')
    expect(groupNameOf('rail')).toBe('rail')
    expect(groupNameOf('road-label')).toBe('road-labels')
    expect(groupNameOf('poi')).toBe('pois')
  })
})
