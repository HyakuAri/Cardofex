/**
 * l4-tools · 选择工具的**命令型动作**（从 `select.js` 拆出，守住单文件 ≤600 行）
 *
 * 三个键：`Delete`（§10.0 三个范围）、`X`（实体化）、`Z`（解除实体化）。
 * 都是"读选区 → 组命令 → dispatch"，不改手势状态；`G` 只用来拿当前 hint / 清手势。
 *
 * 为什么单独一个文件：Delete 要处理"要素 / 点 / 段 / 虚拟节点"四类混合选区，
 * 和拖动的状态机没有关系；放在一起会让 `select.js` 越过 600 行上限。
 */

import { nodeCount } from '../l0-model/nodes.js'
import { featureEntry, nodeEntry, segmentEntry } from '../l4-hit/selection.js'
import { clusterOfEntry, virtualNodes } from '../l4-hit/virtual.js'
import { nodeIndexAt } from './select-drag.js'

function reasonLabel(reason) {
  return (
    {
      edited: '插入点已编辑（还原不精确，已拒绝）',
      'junction-too-big': '>2 路路口不能解除（只能 Ctrl+Z）',
      'not-inserted': '这个点不是 X 插出来的',
      endpoint: '端点不能解除',
      'bad-t': 't 越界',
    }[reason] ?? `不能解除（${reason}）`
  )
}

/**
 * @param {{ctx: object, commands: object, G: object, state: () => object,
 *          setHint: (text:string) => void, onOverlayChange: () => void}} env
 */
export function createActions(env) {
  const { ctx, commands, G, state, setHint, onOverlayChange } = env

  function activeRoadId() {
    const s = state()
    if (s.selection.entries.length !== 1) return null
    const entry = s.selection.entries[0]
    return entry.kind === 'road' ? entry.id : null
  }

  /**
   * 删整条要素：道路 / 铁路走 `deleteEntries`（它会一并清 junction / pin 引用，§10.0），
   * 其余类型（区域 / POI / 文字 / 底图）走 `deleteFeatures`。
   * @param {object[]} features 要素级条目
   * @returns {Array<() => object|null>} 命令步骤
   */
  function featureDeleteSteps(features) {
    const roads = features.filter((entry) => entry.kind === 'road')
    const rails = features.filter((entry) => entry.kind === 'rail')
    const others = features.filter((entry) => entry.kind !== 'road' && entry.kind !== 'rail')
    const steps = []
    if (others.length) steps.push(() => ctx.dispatch(commands.deleteFeatures(others.map((entry) => entry.id))))
    if (roads.length) steps.push(() => ctx.dispatch(commands.deleteEntries(roads, { scope: 'all' })))
    if (rails.length) steps.push(() => ctx.dispatch(commands.deleteEntries(rails, { kind: 'rail' })))
    return steps
  }

  function runSteps(steps) {
    if (!steps.length) return 0
    const multi = steps.length > 1
    if (multi) ctx.beginTransaction('delete')
    let changed = 0
    for (const step of steps) {
      if (step()) changed += 1
    }
    if (multi) ctx.commitTransaction()
    return changed
  }

  /**
   * 地块子级删除（E-5 定稿 §5 + 组 3 独立子块删除）：
   * - 选中**独立块 / 洞环**（`type:'ring'`，`@k0` / `@k1` / `@k0h0`）→ 单独删除该环
   *   （主块仍有副块时首副块晋升，不会连带删掉其它独立块；`Shift+Del` 才删整个 Region）；
   * - 选中**点** → 删这个点；
   * - 选中**边** → 合并两端点 = 删掉这条边的后一个端点（保留前一个）；
   * - 环 < 3 点 → 整条环消失，由命令层处理；
   * - 删完**清空选区**（验收 H：下标会前移，不许静默指到另一个环）。
   * @param {object[]} entries `kind:'region'` 的子级条目
   * @returns {number} 改了几步
   */
  function deleteRegionEntries(entries) {
    const ringTargets = []
    const seenRing = new Set()
    const groups = new Map()
    for (const entry of entries) {
      if (!entry || (entry.kind !== 'region' && entry.kind !== 'poi')) continue
      const kind = entry.kind
      const ring = entry.ring ?? 0
      const hole = entry.hole ?? null
      const key = `${kind}|${entry.id}|${ring}|${hole ?? ''}`
      if (entry.type === 'ring') {
        if (!seenRing.has(key)) {
          seenRing.add(key)
          ringTargets.push({ kind, id: entry.id, ring, hole })
        }
        continue
      }
      let group = groups.get(key)
      if (!group) groups.set(key, (group = { kind, id: entry.id, ring, hole, nodes: [], segs: [] }))
      if (entry.type === 'node' && Number.isInteger(entry.node)) group.nodes.push(entry.node)
      if (entry.type === 'segment' && Number.isInteger(entry.seg)) group.segs.push(entry.seg)
    }
    if (!ringTargets.length && !groups.size) return 0

    ctx.beginTransaction('delete-region-sub')
    let changed = 0
    let removedRings = 0
    let removedPoints = 0
    let clamped = 0

    // ① 先删整环（同要素内：先删洞按 hole 降序，再删块按 ring 降序，防止下标漂移）
    if (ringTargets.length) {
      ringTargets.sort((a, b) => {
        if (a.id !== b.id) return a.id.localeCompare(b.id)
        const aHole = a.hole !== null ? 1 : 0
        const bHole = b.hole !== null ? 1 : 0
        if (aHole !== bHole) return bHole - aHole
        if (aHole) return b.ring - a.ring || b.hole - a.hole
        return b.ring - a.ring
      })
      for (const target of ringTargets) {
        const delRingCmd = target.kind === 'poi' ? commands.deletePoiAreaRing : commands.deleteRegionRing
        if (typeof delRingCmd !== 'function') continue
        const before = state().project
        ctx.dispatch(delRingCmd(target.id, { ring: target.ring, hole: target.hole }))
        if (state().project !== before) {
          changed += 1
          removedRings += 1
        }
      }
    }

    // ② 再删点 / 边（跳过已被整环删掉的环）
    if (groups.size) {
      for (const group of groups.values()) {
        if (seenRing.has(`${group.kind}|${group.id}|${group.ring}|${group.hole ?? ''}`)) continue
        const removePtsCmd = group.kind === 'poi' ? commands.removePoiAreaPoints : commands.removeRegionPoints
        if (typeof removePtsCmd !== 'function') continue
        const host =
          group.kind === 'poi'
            ? (state().project.pois ?? []).find((item) => item?.id === group.id)?.area ?? null
            : (state().project.regions ?? []).find((item) => item?.id === group.id) ?? null
        if (!host) continue
        const ringPoints =
          group.hole === null
            ? group.ring === 0
              ? host.points
              : host.pieces?.[group.ring - 1]
            : host.holes?.[group.ring]?.[group.hole]
        const n = Array.isArray(ringPoints) ? Math.floor(ringPoints.length / 7) : 0
        if (n < 3) continue
        // 删边 = 删这条边的**后一个端点**（环恒闭合：`(seg + 1) % n`）
        const indices = [...group.nodes, ...group.segs.map((seg) => (seg + 1) % n)]
        const unique = [...new Set(indices)].sort((a, b) => b - a)
        for (const index of unique) {
          const before = state().project
          const cmd = removePtsCmd(group.id, { ring: group.ring, hole: group.hole }, [index])
          ctx.dispatch(cmd)
          if (state().project !== before) {
            changed += 1
            removedPoints += 1
            clamped += cmd?.result?.clamped ?? 0
          }
        }
      }
    }

    ctx.commitTransaction()
    if (changed) {
      ctx.setSelection({ level: 'feature', entries: [], active: null })
      const parts = []
      if (removedRings) parts.push(`${removedRings} 个独立块`)
      if (removedPoints) parts.push(`${removedPoints} 个点`)
      const clampNote = clamped > 0 ? '，已钳制手柄防反转' : ''
      setHint(`已删除地块 ${parts.join('、')}${clampNote}`)
    } else {
      setHint('无可删除项')
    }
    onOverlayChange()
    return changed
  }


  /**
   * `Delete` / `Backspace`（§10.0）：
   * - `Shift` = 整条要素；
   * - `Alt` = 只当前这条路（单选时；多选时退化为普通 Del）；
   * - 无修饰 = 当前粒度（点 / 段走连通分量删除；路口点波及全部成员路）；
   * - 虚拟节点不删（D7），只提示。
   */
  function deleteSelection(modifiers) {
    const s = state()
    const entries = s.selection.entries
    if (!entries.length) return true

    if (modifiers.shift) {
      const unique = []
      const seen = new Set()
      for (const entry of entries) {
        if (!entry || seen.has(entry.id)) continue
        seen.add(entry.id)
        unique.push(featureEntry(entry.kind, entry.id))
      }
      const changed = runSteps(featureDeleteSteps(unique))
      setHint(changed ? `已删除 ${unique.length} 个要素` : '无可删除项')
      return true
    }

    const real = entries.filter((entry) => entry.type !== 'virtual')
    const virtuals = entries.length - real.length
    const features = real.filter((entry) => entry.type === 'feature')
    const subRoad = real.filter((entry) => entry.kind === 'road' && entry.type !== 'feature')
    const subRail = real.filter((entry) => entry.kind === 'rail' && entry.type !== 'feature')
    // E-5：地块与手绘范围 POI 的子级（角 / 环上的边）—— `Alt` 在环上没有"切断"的几何定义，等同全删（定稿 §5）
    const subRegion = real.filter((entry) => (entry.kind === 'region' || entry.kind === 'poi') && entry.type !== 'feature')
    if (modifiers.alt && subRegion.length === entries.length) {
      const unique = []
      const seen = new Set()
      for (const entry of subRegion) {
        if (!entry || seen.has(entry.id)) continue
        seen.add(entry.id)
        unique.push(featureEntry(entry.kind, entry.id))
      }
      const changed = runSteps(featureDeleteSteps(unique))
      setHint(changed ? `已删除 ${unique.length} 块地` : '无可删除项')
      return true
    }
    const scope = modifiers.alt && entries.length === 1 ? 'active' : 'all'
    const activeRoad = scope === 'active' ? activeRoadId() : null

    const steps = featureDeleteSteps(features)
    if (subRoad.length) steps.push(() => ctx.dispatch(commands.deleteEntries(subRoad, { scope, activeRoad })))
    if (subRail.length) steps.push(() => ctx.dispatch(commands.deleteEntries(subRail, { kind: 'rail' })))
    if (subRegion.length) steps.push(() => deleteRegionEntries(subRegion))
    if (!steps.length) {
      setHint(virtuals ? '虚拟节点不可删除' : '无可删除项')
      return true
    }
    const changed = runSteps(steps)
    // 若只有地块子级被删，保留 deleteRegionEntries 写好的更具体提示（含独立块 / 手柄钳制说明）
    if (subRegion.length && !features.length && !subRoad.length && !subRail.length && !virtuals) return true
    setHint(
      (changed ? '已删除' : '无可删除项') +
        (virtuals ? `，跳过 ${virtuals} 个虚拟节点` : ''),
    )
    return true
  }

  /** 选中线段在道路上/环上的"连续段"：返回首尾节点坐标与段数（与 splitAtSegments 同一口径） */
  function selectedRunOf(road, segments) {
    const n = nodeCount(road.points)
    if (n < 3) return null
    const edgeCount = road.closed ? n : n - 1
    const list = [...new Set(segments.filter((seg) => Number.isInteger(seg) && seg >= 0 && seg < edgeCount))].sort((a, b) => a - b)
    if (!list.length || list.length >= edgeCount) return null
    let start = list[0]
    if (road.closed) {
      const set = new Set(list)
      let found = null
      for (const candidate of list) {
        let ok = true
        for (let k = 0; k < list.length; k++) {
          if (!set.has((candidate + k) % edgeCount)) {
            ok = false
            break
          }
        }
        if (ok) {
          found = candidate
          break
        }
      }
      if (found === null) return null
      start = found
    } else {
      for (let k = 0; k < list.length; k++) if (list[k] !== start + k) return null
    }
    const lastNode = (start + list.length) % n
    return {
      count: list.length,
      first: { x: road.points[start * 7], y: road.points[start * 7 + 1] },
      last: { x: road.points[lastNode * 7], y: road.points[lastNode * 7 + 1] },
    }
  }

  function regionSplitReasonLabel(reason) {
    return (
      {
        'hole-partial': '拆分：洞环请全选所有边（形成闭环）后再按 Ctrl+Alt 拆成独立地块',
        solo: '拆分：该地块已是独立单块，请选中部分连续环边切开',
        'too-few-nodes': '拆分：地块至少需要 4 个角才能切边拆分',
        all: '拆分：全选环边不能拆分',
        discontinuous: '拆分：选中的地块环边不连续',
        'too-short': '拆分：两侧各需至少 2 条连续环边（每块至少 3 个角）',
        locked: '拆分：地块已锁定',
      }[reason] ?? '拆分：无法拆分该地块'
    )
  }

  function finishRegionSplit(res) {
    if (res.mode === 'detach-hole') {
      const created = featureEntry('region', res.newId)
      ctx.setSelection({ level: 'feature', entries: [created], active: created })
      return `已将洞环拆为独立地块（${res.newId}）`
    }
    const entries = [featureEntry('region', res.keepId), featureEntry('region', res.newId)]
    ctx.setSelection({ level: 'feature', entries, active: entries[1] })
    if (res.mode === 'detach-piece') {
      return `已分离为 2 个独立地块（${res.keepId}、${res.newId}）`
    }
    const dropNote = res.droppedHoles > 0 ? `，移除 ${res.droppedHoles} 个跨界洞` : ''
    return `已拆成 2 个独立地块（${res.keepId}、${res.newId}）${dropNote}`
  }

  /** Ctrl+Alt：把选中的**连续线段**或**地块整环**切开（道路 → 拆路；地块 → 切边拆 / 环形分离，E5-B7） */
  function splitSelection() {
    const s = state()
    const entries = s.selection.entries ?? []
    const segs = entries.filter((entry) => entry && entry.type === 'segment' && Number.isInteger(entry.seg))
    const regionRings = entries.filter((entry) => entry && entry.kind === 'region' && entry.type === 'ring')
    const poiRings = entries.filter((entry) => entry && entry.kind === 'poi' && entry.type === 'ring')
    if (!segs.length && !regionRings.length && !poiRings.length) return '拆分：先在子级选中要切开的线段、环边或独立块（Ctrl+Alt）'

    const roadSegs = segs.filter((entry) => entry.kind === 'road')
    const railSegs = segs.filter((entry) => entry.kind === 'rail')
    const regionSegs = segs.filter((entry) => entry.kind === 'region')
    const poiSegs = segs.filter((entry) => entry.kind === 'poi')
    const kindCount =
      (roadSegs.length ? 1 : 0) +
      (railSegs.length ? 1 : 0) +
      (regionSegs.length || regionRings.length ? 1 : 0) +
      (poiSegs.length || poiRings.length ? 1 : 0)
    if (kindCount > 1) return '拆分：不能同时混选不同类型要素'

    // 自定义范围 POI 拆分（Ctrl+Alt）
    if (poiRings.length && !poiSegs.length) {
      if (typeof commands.splitPoiAreaRing !== 'function') return '拆分：POI 范围拆分未接线'
      if (poiRings.length > 1) return '拆分：一次只能分离一个独立块或洞环'
      const target = poiRings[0]
      const cmd = commands.splitPoiAreaRing(target.id, { ring: target.ring ?? 0, hole: target.hole ?? null })
      const next = ctx.dispatch(cmd)
      const res = cmd?.result?.()
      if (!next || !res?.ok) return regionSplitReasonLabel(res?.reason)
      ctx.setSelection({ level: 'feature', entries: [featureEntry('poi', res.keepId), featureEntry('poi', res.newId)], active: featureEntry('poi', res.newId) })
      return `已拆成 2 个范围 POI（${res.keepId}、${res.newId}）`
    }
    if (poiSegs.length) {
      if (typeof commands.splitPoiAreaSegments !== 'function') return '拆分：POI 范围拆分未接线'
      const byRing = new Map()
      for (const entry of poiSegs) {
        const ring = entry.ring ?? 0
        const hole = entry.hole ?? null
        const key = `${entry.id}|${ring}|${hole ?? ''}`
        let group = byRing.get(key)
        if (!group) byRing.set(key, (group = { id: entry.id, ring, hole, segs: [] }))
        group.segs.push(entry.seg)
      }
      if (byRing.size > 1) return '拆分：一次只能拆分同一个 POI 同一条环的边'
      const [group] = byRing.values()
      const cmd = commands.splitPoiAreaSegments(group.id, { ring: group.ring, hole: group.hole }, group.segs)
      const next = ctx.dispatch(cmd)
      const res = cmd?.result?.()
      if (!next || !res?.ok) return regionSplitReasonLabel(res?.reason)
      ctx.setSelection({ level: 'feature', entries: [featureEntry('poi', res.keepId), featureEntry('poi', res.newId)], active: featureEntry('poi', res.newId) })
      return `已拆成 2 个范围 POI（${res.keepId}、${res.newId}）`
    }

    // 轨道连续段拆分（Ctrl+Alt）
    if (railSegs.length) {
      if (typeof commands.splitRailSegments !== 'function') return '拆分：轨道拆分未接线'
      const byRail = new Map()
      for (const entry of railSegs) {
        if (!byRail.has(entry.id)) byRail.set(entry.id, [])
        byRail.get(entry.id).push(entry.seg)
      }
      let done = 0
      for (const [railId, list] of byRail) {
        if (ctx.dispatch(commands.splitRailSegments(railId, list))) done += 1
      }
      if (done) ctx.setSelection({ level: 'feature', entries: [], active: null })
      return done ? `已拆分 ${done} 条轨道` : '选中的轨道段不连续'
    }

    // 地块整环拆分（子级单选副块/主块/洞环 `type:'ring'` → 变成独立地块）
    if (regionRings.length && !regionSegs.length) {
      if (typeof commands.splitRegionRing !== 'function') return '拆分：地块环形拆分未接线'
      if (regionRings.length > 1) return '拆分：一次只能分离一个独立块或洞环'
      const target = regionRings[0]
      const cmd = commands.splitRegionRing(target.id, { ring: target.ring ?? 0, hole: target.hole ?? null })
      const next = ctx.dispatch(cmd)
      const res = cmd?.result
      if (!next || !res?.ok) return regionSplitReasonLabel(res?.reason)
      return finishRegionSplit(res)
    }

    if (regionSegs.length) {
      if (typeof commands.splitRegionSegments !== 'function') return '拆分：地块拆分未接线'
      const byRing = new Map()
      for (const entry of regionSegs) {
        const ring = entry.ring ?? 0
        const hole = entry.hole ?? null
        const key = `${entry.id}|${ring}|${hole ?? ''}`
        let group = byRing.get(key)
        if (!group) byRing.set(key, (group = { id: entry.id, ring, hole, segs: [] }))
        group.segs.push(entry.seg)
      }
      if (byRing.size > 1) return '拆分：一次只能拆分同一地块同一条环的边'
      const [group] = byRing.values()
      const cmd = commands.splitRegionSegments(group.id, { ring: group.ring, hole: group.hole }, group.segs)
      const next = ctx.dispatch(cmd)
      const res = cmd?.result
      if (!next || !res?.ok) return regionSplitReasonLabel(res?.reason)
      return finishRegionSplit(res)
    }

    const byRoad = new Map()
    for (const entry of roadSegs) {
      if (!byRoad.has(entry.id)) byRoad.set(entry.id, [])
      byRoad.get(entry.id).push(entry.seg)
    }
    let done = 0
    const keep = []
    for (const [roadId, list] of byRoad) {
      const road = (s.project.roads ?? []).find((item) => item.id === roadId)
      const run = road ? selectedRunOf(road, list) : null
      if (!ctx.dispatch(commands.splitSegments(roadId, list))) continue
      done += 1
      if (!run) continue
      const piece = (state().project.roads ?? []).find((item) => {
        const m = nodeCount(item.points)
        if (m !== run.count + 1) return false
        const x0 = item.points[0]
        const y0 = item.points[1]
        const x1 = item.points[(m - 1) * 7]
        const y1 = item.points[(m - 1) * 7 + 1]
        const near = (ax, ay, bx, by) => Math.abs(ax - bx) < 1e-9 && Math.abs(ay - by) < 1e-9
        return near(x0, y0, run.first.x, run.first.y) && near(x1, y1, run.last.x, run.last.y)
      })
      if (!piece) continue
      for (let i = 0; i < run.count; i++) keep.push(segmentEntry('road', piece.id, i))
    }
    if (keep.length) ctx.setSelection({ level: 'sub', entries: keep, active: keep[keep.length - 1] })
    return done ? `已拆分 ${done} 条道路` : '选中的线段不连续'
  }

  /** `X`：虚拟节点实体化（P1/P2） */
  function materialize(modifiers) {
    const s = state()
    const entries = s.selection.entries
    if (!entries.length) {
      setHint('X：先选中一个虚拟节点（或一条路 + Shift+X）')
      return true
    }
    const roadFeatures =
      modifiers.shift && entries.every((e) => e.kind === 'road' && e.type === 'feature')
        ? [...new Set(entries.map((e) => e.id))]
        : []
    if (roadFeatures.length) {
      ctx.beginTransaction('materialize')
      let total = 0
      for (const roadId of roadFeatures) {
        const clusters = virtualNodes(state().project, { roadId })
        const command = commands.materializeAll(roadId, clusters)
        ctx.dispatch(command)
        total += command.result?.count ?? 0
      }
      const committed = ctx.commitTransaction()
      setHint(committed.committed ? `Shift+X：实体化 ${total} 个交点` : 'Shift+X：选中道路上没有可实体化的虚拟节点')
      return true
    }
    const virtuals = entries.filter((entry) => entry.type === 'virtual')
    if (!virtuals.length) {
      setHint('X：选中的不是虚拟节点（Shift+X = 整条路的虚拟节点）')
      return true
    }
    const targets = virtuals.map((entry) => ({ entry, original: clusterOfEntry(s.project, entry) }))
    ctx.beginTransaction('materialize')
    let count = 0
    for (const { entry, original } of targets) {
      if (!original) continue
      const before = state().project
      const cluster = before === s.project ? original : clusterOfEntry(before, entry, original)
      if (!cluster) continue
      ctx.dispatch(commands.materialize(cluster, { roads: [entry.id] }))
      if (before === state().project) continue
      const index = nodeIndexAt(state().project, entry.id, cluster.x, cluster.y)
      if (index >= 0) {
        const node = nodeEntry('road', entry.id, index)
        ctx.setSelection({ level: 'sub', entries: [node], active: node })
      }
      count += 1
    }
    const committed = ctx.commitTransaction()
    setHint(count && committed.committed ? `X：实体化 ${count} 个插入点` : 'X：没有可实体化的虚拟节点')
    return true
  }

  /** `Z`：解除实体化（P3/P4/P5） */
  function dematerialize(modifiers) {
    const s = state()
    const entries = s.selection.entries
    if (!entries.length) {
      setHint('Z：先选中一个插入点（或一条路 + Shift+Z）')
      return true
    }
    const roadFeatures =
      modifiers.shift && entries.every((e) => e.kind === 'road' && e.type === 'feature')
        ? [...new Set(entries.map((e) => e.id))]
        : []
    if (roadFeatures.length) {
      ctx.beginTransaction('dematerialize')
      let total = 0
      let remaining = 0
      let reason = null
      for (const roadId of roadFeatures) {
        const command = commands.dematerializeAll(roadId)
        ctx.dispatch(command)
        total += command.result?.count ?? 0
        remaining += command.result?.remaining ?? 0
        if (!reason && command.result?.reason) reason = command.result.reason
      }
      const committed = ctx.commitTransaction()
      if (committed.committed) {
        setHint(`Shift+Z：已解除 ${total} 个插入点${remaining ? `，${remaining} 个未解除` : ''}`)
      } else {
        setHint(reason ? `Shift+Z：${reasonLabel(reason)}` : 'Shift+Z：选中道路上没有插入点')
      }
      return true
    }
    const nodes = entries.filter((entry) => entry.type === 'node' && entry.kind === 'road')
    if (!nodes.length) {
      setHint('Z：选中的不是节点')
      return true
    }
    ctx.beginTransaction('dematerialize')
    let ok = 0
    let reason = null
    nodes.sort((a, b) => a.id.localeCompare(b.id) || b.node - a.node)
    for (const entry of nodes) {
      const command = commands.dematerialize(entry.id, entry.node)
      const before = state().project
      ctx.dispatch(command)
      if (command.result?.ok) ok += 1
      else reason = command.result?.reason ?? (before === state().project ? 'not-inserted' : null)
    }
    const committed = ctx.commitTransaction()
    setHint(ok && committed.committed ? `Z：已解除 ${ok} 个插入点` : reasonLabel(reason ?? 'not-inserted'))
    return true
  }

  return { deleteSelection, splitSelection, materialize, dematerialize }
}
