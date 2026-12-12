/**
 * l4-tools · **节点编辑控制器**（规范 §6.5–§6.7 / §0.5；E-4.1 **并入选择工具**，不占工具位）
 *
 * E-4 里它是一支独立工具（工具栏第三个按钮）。A1 之后：「选择本身就包含节点」，
 * 所以本文件只导出 `createNodeEditor()` —— 一支挂在 `select.js` 里的**内部控制器**，
 * 由选择工具在指针 / 键盘事件里先问它"这次你接不接"。
 *
 * ── 接什么 ──────────────────────────────────────────────────────
 * | 手势 | 行为 |
 * |---|---|
 * | 左键按在手柄上（子级 + **单选一个点**） | 拖手柄（默认对称等长，`Alt` 只动这一侧，B2） |
 * | 右键 + Shift | 在选中要素上投影插点（道路 `insertNodeAtT` 保形 / 地块 `insertRegionPoint`） |
 * | 右键 + Alt | 删 6px 内最近的点（道路走 §10.0 的连通分量删除；地块走 `removeRegionPoints`） |
 * | **右键按住 + 左键** | 角点 ⇄ 平滑点；这次右键不再弹菜单（A2） |
 * | 右键（无修饰，抬起时） | 小菜单：添加节点 / 简化（删光标那个点）/ 反转（A4） |
 * | `C` / `S` | 切点型（键盘兜底；`C` 对角点幂等，A5） |
 *
 * **道路与地块按 `entry.kind` 分流**（E-5 收尾）：手势状态机只有一套，环的拾取（多条环、
 * `{ring, hole}`）与地块的三条命令在 `./node-edit-region.js`。菜单项按要素不同：
 * 道路 3 项（添加节点 / 简化 / 反转），地块 2 项（添加节点 / 简化 —— 地块没有方向）。
 *
 * 节点的**拖动**不在这里：选择工具的拖动计划已按共享节点组处理（§6.6 ①/②），
 * 这里只负责"手柄是绝对坐标"这类真正的节点级编辑，避免两份拖动逻辑。
 *
 * ── 依赖方向 ────────────────────────────────────────────────────
 * 与 select 一致：**不 import 任何 l5 模块**，`ctx` / `commands` 由装配层注入。
 *
 * ── 为什么不拆（623 行 > 600，D37.1）────────────────────────────
 * 右键手势（按住 / 组合键 / 抬起才弹菜单）、手柄拖动（事务 / `Shift` 精细 / `Esc` 回滚）与
 * "点型切换"是**一套状态**：`right`、`drag`、`last` 三个变量在三者之间来回读写。
 * 地块那一半（多条环的拾取 + 三条地块命令）已经拆到 `node-edit-region.js`（236 行），
 * 剩下的都是这套手势机本身；再拆只会让每个手势跨文件改两处。距 700 硬上限还有空间，
 * 下次要加东西前先看 `node-edit-region.js` 能不能吃下（那边是纯函数，好扩）。
 */

import { closestPoint } from '../l0-geom/bezier.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'
import { hitTest } from '../l4-hit/index.js'
import { entriesEqual, nodeEntry } from '../l4-hit/selection.js'
import { handleDecorations } from '../l2-scene/decorate.js'
import { createRegionNodeEditor } from './node-edit-region.js'
import { toScreenPoints } from './snap.js'

const ANGLE_STEP = Math.PI / 12
/** 手柄 / 节点命中半径（与 l4-hit 同一口径） */
const HANDLE_RADIUS = 5
const NODE_RADIUS = 6

function lockAngle(v) {
  const len = Math.hypot(v.x, v.y)
  if (!(len > 1e-9)) return { x: 0, y: 0 }
  const angle = Math.round(Math.atan2(v.y, v.x) / ANGLE_STEP) * ANGLE_STEP
  return { x: Math.cos(angle) * len, y: Math.sin(angle) * len }
}

function modifiersOf(input) {
  const m = input?.modifiers ?? {}
  return { shift: !!m.shift, alt: !!m.alt, ctrl: !!m.ctrl }
}

function findFeature(project, entry) {
  const arrays = { road: project?.roads, region: project?.regions, rail: project?.rails, poi: project?.pois }
  return (arrays[entry?.kind] ?? []).find((feature) => feature && feature.id === entry.id) ?? null
}

function pointsOfEntry(feature, entry) {
  if (entry.kind === 'region' || entry.kind === 'poi') {
    const host = entry.kind === 'poi' ? feature.area : feature
    if (!host) return null
    const ring = entry.ring ?? 0
    if (entry.hole === undefined || entry.hole === null) {
      return ring === 0 ? host.points : host.pieces?.[ring - 1]
    }
    return host.holes?.[ring]?.[entry.hole]
  }
  return feature.points
}

/**
 * @param {{
 *   ctx: object,
 *   commands: {insertPoint:Function, deleteEntries:Function, setHandles:Function,
 *              setNodeType:Function, simplifyRoad:Function, simplifyBlockedReason?:Function,
 *              reverseRoad:Function},
 *   getView: () => object,
 *   getScene?: () => object|null,
 *   onOverlayChange?: () => void,
 *   onRequestMenu?: (payload:{screen:{x:number,y:number}, items:Array<{id:string,label:string,run:Function}>}) => void,
 *   setHint?: (text:string) => void,
 * }} options
 */
export function createNodeEditor(options) {
  const { ctx, commands, getView } = options
  if (!ctx || !commands) throw new Error('[node-edit] 需要 ctx 与 commands（由装配层注入）')
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const onRequestMenu = typeof options.onRequestMenu === 'function' ? options.onRequestMenu : null
  const setHint = typeof options.setHint === 'function' ? options.setHint : () => {}

  /** 拖手柄：{entry, side, node, base, other, otherSide, applied, mapping} */
  let drag = null
  /** 最近一次指针（Shift 边沿算增量） */
  let last = null
  /** 右键按住：{screen, modifiers, hit, consumed}（A2 要靠它） */
  let right = null

  function state() {
    return ctx.getState()
  }
  function view() {
    return getView()
  }
  function scene() {
    return typeof options.getScene === 'function' ? options.getScene() : null
  }
  function hitSub(screen) {
    const s = state()
    return hitTest(s.project, view(), screen, {
      level: 'sub',
      selection: s.selection,
      filters: s.filters,
      scene: scene() || undefined,
    }).hit
  }

  /** E-5：地块那一半（多条环的拾取 + 三条地块命令） */
  const regionEdit = createRegionNodeEditor({ ctx, commands, getView, setHint, onOverlayChange, onRequestMenu })

  /** 地块条目的 `{ring, hole}` 目标（道路条目没有这两段） */
  function ringTargetOf(entry) {
    return { ring: Number.isInteger(entry?.ring) ? entry.ring : 0, hole: entry?.hole === undefined ? null : entry.hole }
  }

  /** 手柄 / 点型按 `entry.kind` 分流到道路 / 轨道 / 地块 / 自定义 POI 范围命令 */
  function applyHandles(entry, handles) {
    if (entry?.kind === 'region') {
      if (typeof commands.setRegionHandles !== 'function') return null
      return ctx.dispatch(commands.setRegionHandles(entry.id, ringTargetOf(entry), entry.node, handles))
    }
    if (entry?.kind === 'poi') {
      if (typeof commands.setPoiAreaNodeHandles !== 'function') return null
      return ctx.dispatch(commands.setPoiAreaNodeHandles(entry.id, ringTargetOf(entry), entry.node, handles))
    }
    if (entry?.kind === 'rail') {
      if (typeof commands.setRailNodeHandles !== 'function') return null
      return ctx.dispatch(commands.setRailNodeHandles(entry.id, entry.node, handles))
    }
    return ctx.dispatch(commands.setHandles(entry.id, entry.node, handles))
  }

  function applyNodeTypeOf(entry, type) {
    if (entry?.kind === 'region') {
      if (typeof commands.setRegionNodeType !== 'function') return null
      return ctx.dispatch(commands.setRegionNodeType(entry.id, ringTargetOf(entry), entry.node, type))
    }
    if (entry?.kind === 'poi') {
      if (typeof commands.setPoiAreaNodeType !== 'function') return null
      return ctx.dispatch(commands.setPoiAreaNodeType(entry.id, ringTargetOf(entry), entry.node, type))
    }
    if (entry?.kind === 'rail') {
      if (typeof commands.setRailNodeType !== 'function') return null
      return ctx.dispatch(commands.setRailNodeType(entry.id, entry.node, type))
    }
    return ctx.dispatch(commands.setNodeType(entry.id, entry.node, type))
  }

  /** 选区里**恰好一个节点条目**（手柄只对单选开放，A7 / §13-4b） */
  function singleNodeEntry() {
    if (state().selection.paths) return null
    const entries = state().selection.entries ?? []
    if (entries.length !== 1) return null
    return entries[0]?.type === 'node' ? entries[0] : null
  }

  /** 选区里第一条路（右键菜单 / 插点的目标） */
  function selectedRoadId() {
    const s = state()
    for (const entry of s.selection.entries ?? []) if (entry.kind === 'road') return entry.id
    return null
  }

  /** 选区里第一块地或手绘范围 POI（要素级或它的某个角 / 边都算） */
  function selectedRegionEntry() {
    const s = state()
    for (const entry of s.selection.entries ?? []) {
      if (!entry?.id) continue
      if (entry.kind === 'region' && (s.project.regions ?? []).some((region) => region?.id === entry.id)) return entry
      if (
        entry.kind === 'poi' &&
        (s.project.pois ?? []).some((p) => p?.id === entry.id && p.area && p.area.mode !== 'block' && Array.isArray(p.area.points) && p.area.points.length >= 21)
      ) {
        return entry
      }
    }
    return null
  }

  /** 选区里第一条轨道（右键菜单 / 插点的目标） */
  function selectedRailId() {
    const s = state()
    for (const entry of s.selection.entries ?? []) {
      if (entry?.kind === 'rail' && entry.id && (s.project.rails ?? []).some((r) => r?.id === entry.id)) return entry.id
    }
    return null
  }

  /**
   * 右键面 / 插点的目标：优先路，其次轨道，再其次地块。
   * @returns {{kind:'road', id:string}|{kind:'rail', id:string}|{kind:'region', id:string, entry:object}|null}
   */
  function editTarget() {
    const roadId = selectedRoadId()
    if (roadId) return { kind: 'road', id: roadId }
    const railId = selectedRailId()
    if (railId) return { kind: 'rail', id: railId }
    const entry = selectedRegionEntry()
    return entry ? { kind: 'region', id: entry.id, entry } : null
  }

  function reset() {
    drag = null
    right = null
  }

  function busy() {
    return drag !== null
  }

  /* ============================================================
   * 手柄拖动（B2：默认对称**等长**；Alt 只动一侧）
   * ============================================================ */

  function startHandleDrag(screen, modifiers) {
    const hit = hitSub(screen)
    if (hit?.type !== 'handle') return false
    const entry = singleNodeEntry()
    if (!entry || !hit.entry || !entriesEqual(entry, hit.entry)) return false
    const feature = findFeature(state().project, entry)
    if (!feature) return false
    const points = pointsOfEntry(feature, entry)
    const node = getNode(points, entry.node)
    if (!node) return false
    const side = hit.handle
    const base = side === 'in' ? { x: node.ix, y: node.iy } : { x: node.ox, y: node.oy }
    ctx.beginTransaction('handle')
    drag = {
      kind: 'handle',
      entry,
      side,
      node: { x: node.x, y: node.y },
      base,
      otherSide: side === 'in' ? 'out' : 'in',
      applied: { ...base },
      modifiers,
    }
    setHint('拖手柄：默认两侧等长，Alt 只动这一侧，Ctrl 15°')
    onOverlayChange()
    return true
  }

  function applyHandle(screen, modifiers) {
    if (drag?.kind !== 'handle') return
    const v = view()
    if (!(v.scale > 0)) return
    const down = drag.downScreen ?? last ?? screen
    let delta = { x: screen.x - down.x, y: screen.y - down.y }
    if (modifiers.ctrl) delta = lockAngle(delta)
    const next = { x: drag.base.x + delta.x / v.scale, y: drag.base.y + delta.y / v.scale }
    const handles = { [drag.side === 'in' ? 'ix' : 'ox']: next.x, [drag.side === 'in' ? 'iy' : 'oy']: next.y }
    if (!modifiers.alt) {
      // B2：两侧**等长反向**（不是"反向但保留对侧旧长度"）
      const dx = next.x - drag.node.x
      const dy = next.y - drag.node.y
      const len = Math.hypot(dx, dy)
      if (len > 1e-9) {
        const opposite = { x: drag.node.x - (dx / len) * len, y: drag.node.y - (dy / len) * len }
        handles[drag.otherSide === 'in' ? 'ix' : 'ox'] = opposite.x
        handles[drag.otherSide === 'in' ? 'iy' : 'oy'] = opposite.y
      }
    }
    applyHandles(drag.entry, handles)
    drag.applied = next
  }

  /* ============================================================
   * 右键 = 点的编辑面
   * ============================================================ */

  /**
   * 光标在选中路上的投影。落点贴着端点（t≈0/1）时返回 `null` ——
   * 那时候"插点"只会插出一个和端点重合的零长段，没有意义。
   */
  function projectionOnSelectedRoad(screen, hintWhenEmpty) {
    const roadId = selectedRoadId()
    const s = state()
    const road = (s.project.roads ?? []).find((item) => item.id === roadId)
    if (!road) {
      setHint('先选中一条路')
      return null
    }
    const near = closestPoint(toScreenPoints(road.points, view()), screen.x, screen.y, { closed: !!road.closed })
    if (!near) {
      setHint(hintWhenEmpty)
      return null
    }
    if (near.t <= 1e-3 || near.t >= 1 - 1e-3) {
      setHint('投影落在端点上（不插点：会得到零长段）')
      return null
    }
    return { roadId, near }
  }

  function insertAt(screen) {
    const target = editTarget()
    if (!target) {
      setHint('先选中一条路、轨道或一块地')
      onOverlayChange()
      return
    }
    // 地块：插点在"最近的环边"上（多条环，拾取交给 node-edit-region）
    if (target.kind === 'region') {
      regionEdit.insert(screen, target.entry)
      return
    }
    if (target.kind === 'rail') {
      const rail = (state().project.rails ?? []).find((item) => item?.id === target.id)
      const near = rail ? closestPoint(toScreenPoints(rail.points, view()), screen.x, screen.y, { closed: !!rail.closed }) : null
      if (!near || near.t <= 1e-3 || near.t >= 1 - 1e-3 || typeof commands.insertRailPoint !== 'function') {
        setHint('光标附近没有这条轨道的段')
        onOverlayChange()
        return
      }
      ctx.dispatch(commands.insertRailPoint(target.id, near.from, near.t))
      setHint(`已插点：${target.id}@s${near.from} t=${near.t.toFixed(2)}`)
      onOverlayChange()
      return
    }
    const proj = projectionOnSelectedRoad(screen, '光标附近没有这条路的段')
    if (!proj) {
      onOverlayChange()
      return
    }
    const { roadId, near } = proj
    ctx.dispatch(commands.insertPoint(roadId, near.from, near.t))
    setHint(`已插点：${roadId}@s${near.from} t=${near.t.toFixed(2)}`)
    onOverlayChange()
  }

  function deleteNearest(screen) {
    const s = state()
    let best = null
    for (const road of s.project.roads ?? []) {
      if (!road || road.visible === false || road.locked === true) continue
      const n = nodeCount(road.points)
      for (let i = 0; i < n; i++) {
        const p = { x: road.points[i * 7], y: road.points[i * 7 + 1] }
        const sp = { x: (p.x - view().baseX) * view().scale + view().offsetX, y: (p.y - view().baseY) * view().scale + view().offsetY }
        const dist = Math.hypot(sp.x - screen.x, sp.y - screen.y)
        if (dist <= NODE_RADIUS && (!best || dist < best.dist)) best = { kind: 'road', id: road.id, node: i, dist }
      }
    }
    if (s.filters?.kinds?.rail !== false) {
      for (const rail of s.project.rails ?? []) {
        if (!rail || rail.visible === false || rail.locked === true) continue
        const n = nodeCount(rail.points)
        for (let i = 0; i < n; i++) {
          const p = { x: rail.points[i * 7], y: rail.points[i * 7 + 1] }
          const sp = { x: (p.x - view().baseX) * view().scale + view().offsetX, y: (p.y - view().baseY) * view().scale + view().offsetY }
          const dist = Math.hypot(sp.x - screen.x, sp.y - screen.y)
          if (dist <= NODE_RADIUS && (!best || dist < best.dist)) best = { kind: 'rail', id: rail.id, node: i, dist }
        }
      }
    }
    // E-5：地块的角也参与"最近的那个"（同一个 6px、按距离取胜）
    const ring = regionEdit.nearest(screen)
    if (ring && (!best || ring.dist < best.dist)) {
      regionEdit.remove(ring)
      return
    }
    if (!best) {
      setHint('右键+Alt 删点：6px 内没有节点')
      onOverlayChange()
      return
    }
    if (best.kind === 'rail') {
      ctx.dispatch(commands.deleteEntries([nodeEntry('rail', best.id, best.node)], { kind: 'rail' }))
    } else {
      ctx.dispatch(commands.deleteEntries([nodeEntry('road', best.id, best.node)], { scope: 'all' }))
    }
    setHint(`已删点：${best.id}#n${best.node}`)
    onOverlayChange()
  }

  /** 右键 6px 内最近的节点（「简化」的目标；与 右键+Alt 同一半径口径） */
  function nearestNodeOnRoad(road, screen) {
    const v = view()
    let best = null
    const n = nodeCount(road.points)
    for (let i = 0; i < n; i++) {
      const sx = (road.points[i * 7] - v.baseX) * v.scale + v.offsetX
      const sy = (road.points[i * 7 + 1] - v.baseY) * v.scale + v.offsetY
      const dist = Math.hypot(sx - screen.x, sy - screen.y)
      if (dist <= NODE_RADIUS && (!best || dist < best.dist)) best = { node: i, dist }
    }
    return best
  }

  /** 右键（无修饰）抬起 → 小菜单（A4）；没选中路 / 地块就不弹 */
  function requestMenu(screen) {
    const edit = editTarget()
    if (!edit || !onRequestMenu) {
      setHint('右键：先选中一条路或一块地（菜单：添加节点 / 简化）')
      onOverlayChange()
      return
    }
    if (edit.kind === 'region') {
      regionEdit.menu(screen, edit.entry)
      return
    }
    if (edit.kind === 'rail') {
      const railId = edit.id
      const rail = (state().project.rails ?? []).find((item) => item?.id === railId)
      if (!rail) return
      const near = closestPoint(toScreenPoints(rail.points, view()), screen.x, screen.y, { closed: !!rail.closed })
      const target = nearestNodeOnRoad(rail, screen)
      const items = []
      if (near && near.t > 1e-3 && near.t < 1 - 1e-3 && typeof commands.insertRailPoint === 'function') {
        items.push({
          id: 'add-node',
          label: `添加节点（t=${near.t.toFixed(2)}）`,
          run: () => {
            ctx.dispatch(commands.insertRailPoint(railId, near.from, near.t))
            setHint('已添加节点')
            onOverlayChange()
          },
        })
      }
      if (typeof commands.simplifyRail === 'function') {
        items.push({
          id: 'simplify',
          label: target ? `简化：删掉第 ${target.node} 点` : '简化：光标放在要删的点上',
          run: () => {
            if (!target) {
              setHint('简化：把光标放在要删的点上')
              onOverlayChange()
              return
            }
            const next = ctx.dispatch(commands.simplifyRail(railId, target.node))
            setHint(next ? `已简化轨道节点 ${railId}#n${target.node}` : '该节点无法简化')
            onOverlayChange()
          },
        })
      }
      if (typeof commands.reverseRail === 'function') {
        items.push({
          id: 'reverse',
          label: '反转方向',
          run: () => {
            ctx.dispatch(commands.reverseRail(railId))
            setHint('已反转轨道方向')
            onOverlayChange()
          },
        })
      }
      if (items.length) onRequestMenu({ screen, items })
      onOverlayChange()
      return
    }
    const roadId = edit.id
    const state0 = state()
    const road = (state0.project.roads ?? []).find((item) => item.id === roadId)
    if (!road) return
    const near = closestPoint(toScreenPoints(road.points, view()), screen.x, screen.y, { closed: !!road.closed })
    const target = nearestNodeOnRoad(road, screen)
    const blocked =
      target && typeof commands.simplifyBlockedReason === 'function'
        ? commands.simplifyBlockedReason(state0.project, roadId, target.node)
        : null
    const items = []
    if (near && near.t > 1e-3 && near.t < 1 - 1e-3) {
      items.push({
        id: 'add-node',
        label: `添加节点（t=${near.t.toFixed(2)}）`,
        run: () => {
          ctx.dispatch(commands.insertPoint(roadId, near.from, near.t))
          setHint('已添加节点')
          onOverlayChange()
        },
      })
    }
    items.push({
      id: 'simplify',
      label: !target
        ? '简化：光标放在要删的点上'
        : blocked
          ? `简化：第 ${target.node} 点前后 level 不同`
          : `简化：删掉第 ${target.node} 点`,
      run: () => {
        if (!target) {
          setHint('简化：把光标放在要删的点上，6px 内')
          onOverlayChange()
          return
        }
        if (blocked) {
          setHint(`简化被拒绝：${roadId}#n${target.node} 前后 level 不同（桥/隧边界）`)
          onOverlayChange()
          return
        }
        const before = nodeCount(road.points)
        const next = ctx.dispatch(commands.simplifyRoad(roadId, target.node))
        if (!next) {
          setHint('简化没有变化')
          onOverlayChange()
          return
        }
        const after = (next.roads ?? []).find((item) => item.id === roadId)
        setHint(
          after
            ? `已简化：删掉 ${roadId}#n${target.node}，${before} 到 ${nodeCount(after.points)} 点${after.closed ? '，仍是闭环' : ''}`
            : `已简化：删掉 ${roadId}#n${target.node}（不足 2 点，整条路已删除）`,
        )
        onOverlayChange()
      },
    })
    items.push({
      id: 'reverse',
      label: '反转方向',
      run: () => {
        ctx.dispatch(commands.reverseRoad(roadId))
        setHint('已反转方向')
        onOverlayChange()
      },
    })
    onRequestMenu({ screen, items })
    onOverlayChange()
  }

  /** A2 / A5：切点型（有把手 → 角点；角点 → 平滑） */
  function toggleNodeType(entry) {
    const feature = findFeature(state().project, entry)
    if (!feature) return false
    const points = pointsOfEntry(feature, entry)
    const node = getNode(points, entry.node)
    if (!node) return false
    const hasHandles =
      Math.abs(node.ix - node.x) > 1e-9 ||
      Math.abs(node.iy - node.y) > 1e-9 ||
      Math.abs(node.ox - node.x) > 1e-9 ||
      Math.abs(node.oy - node.y) > 1e-9
    const type = hasHandles ? 'corner' : 'smooth'
    ctx.setSelection({ level: 'sub', entries: [entry], active: entry })
    const next = applyNodeTypeOf(entry, type)
    setHint(next ? (type === 'smooth' ? '已切平滑点' : '已切角点') : '无变化')
    onOverlayChange()
    return true
  }

  function applyNodeType(type) {
    const nodes = (state().selection.entries ?? []).filter((e) => e && e.type === 'node')
    if (!nodes.length) {
      setHint('先选中一个或多个节点')
      onOverlayChange()
      return
    }
    const multi = nodes.length > 1
    if (multi) ctx.beginTransaction(type === 'smooth' ? '批量平滑' : '批量角点')
    let changed = 0
    for (const entry of nodes) {
      if (applyNodeTypeOf(entry, type)) changed += 1
    }
    if (multi) ctx.commitTransaction()
    setHint(changed ? (type === 'smooth' ? `已切平滑点（${changed}）` : `已切角点（${changed}）`) : '没有变化')
    onOverlayChange()
  }

  /* ============================================================
   * 指针
   * ============================================================ */

  /**
   * 按下。返回 `true` = 本控制器接管（选择工具不要再处理这次按下）。
   */
  function pointerDown(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    const button = input?.button ?? 0
    last = screen

    if (button === 2) {
      const hit = hitSub(screen)
      right = { screen, modifiers, hit, consumed: false }
      if (modifiers.shift) {
        right.consumed = true
        insertAt(screen)
        return true
      }
      if (modifiers.alt) {
        right.consumed = true
        deleteNearest(screen)
        return true
      }
      return true
    }

    if (button !== 0) return false

    // 右键按住 + 左键 = 切点型（A2）
    // A2 补充（2026-12-04 验收）：**只要组合键里的左键按下来，就吞掉这次右键手势** ——
    // 否则左键没落准（点到空处 / 点在段上）时 `consumed` 仍是 false，
    // 松右键会按"普通右击"弹 A4 菜单；两种松键顺序（先松左 / 先松右）都会踩到。
    if (right && !right.consumed) {
      right.consumed = true
      const hit = hitSub(screen)
      const target = hit?.type === 'node' ? hit.entry : null
      const selected = singleNodeEntry()
      const entry = target && selected && entriesEqual(target, selected) ? selected : target
      if (entry) return toggleNodeType(entry)
      setHint('没落在节点上')
      onOverlayChange()
      return true
    }

    // 手柄：子级 + 单选一个点（§6.5）
    if (singleNodeEntry() && hitSub(screen)?.type === 'handle') {
      if (startHandleDrag(screen, modifiers)) {
        drag.downScreen = screen
        return true
      }
    }
    return false
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    last = screen
    if (drag?.kind === 'handle') {
      applyHandle(screen, modifiers)
      onOverlayChange()
      return true
    }
    return false
  }

  function pointerUp(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    const button = input?.button ?? 0
    last = screen

    if (button === 2) {
      const held = right
      right = null
      if (held && !held.consumed) requestMenu(screen)
      return true
    }

    if (drag?.kind === 'handle') {
      applyHandle(screen, modifiers)
      const result = ctx.commitTransaction()
      setHint(result.committed ? '手柄已更新' : '无变化')
      drag = null
      onOverlayChange()
      return true
    }
    return false
  }

  /* ============================================================
   * 键盘（只认 C / S 与拖动中的 Esc）
   * ============================================================ */

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'Escape' && right) {
      // Esc：这次右键手势作废（不弹菜单，也不切点型）
      right = null
      onOverlayChange()
      return true
    }
    if (drag?.kind === 'handle' && key === 'Escape') {
      ctx.rollbackTransaction()
      drag = null
      setHint('Esc：已取消手柄拖动')
      onOverlayChange()
      return true
    }
    if (drag) return false
    const m = modifiersOf(input)
    if (m.ctrl || m.alt) return false
    if (key === 'c' || key === 'C') {
      applyNodeType('corner')
      return true
    }
    if (key === 's' || key === 'S') {
      applyNodeType('smooth')
      return true
    }
    return false
  }

  function keyUp() {
    return false
  }

  /* ============================================================
   * 对外
   * ============================================================ */

  function cancel() {
    if (drag?.kind === 'handle') ctx.rollbackTransaction()
    reset()
  }

  function overlay() {
    const s = state()
    return handleDecorations(s.project, s.selection, view())
  }

  return {
    pointerDown,
    pointerMove,
    pointerUp,
    keyDown,
    keyUp,
    cancel,
    overlay,
    busy,
    reset,
    rightHeld: () => !!right,
    hoverRadius: { handle: HANDLE_RADIUS, node: NODE_RADIUS },
  }
}
