/**
 * l4-tools · 选择工具的**拖动控制器**（从 `select.js` 拆出，守住单文件 ≤600 行）
 *
 * 负责：拖动计划落地（要素 / 段·环边整要素 / 节点组 / 虚拟节点）、吸附（B3）、
 * Alt 拆解（D6）、松手时的合并（端点/端点）；`Esc` 回滚。
 *
 * 手势状态放在共享的 `G`（`{down, drag, box, hover, hint}`）里 —— 与 `select.js` 同一个对象，
 * 这样 `pointerMove/pointerUp` 不必来回传参；本模块**不**处理点击 / 框选 / 键盘。
 */

import { sharedNodeGroup } from '../l4-hit/index.js'
import { applyOperation, entriesEqual, nodeEntry } from '../l4-hit/selection.js'
import { clusterOfEntry } from '../l4-hit/virtual.js'
import { closestPoint } from '../l0-geom/bezier.js'
import { nodeCount } from '../l0-model/nodes.js'
import { isOnewayRoadEnd } from '../l1-profile/attach.js'
import { record } from '../debug-log.js'
import { buildDragPlan, mergeCandidateOf, nodeIndexAt } from './select-drag.js'
import { findSnapTarget, isScreenVisible, screenOfWorld, toScreenPoints } from './snap.js'

const ANGLE_STEP = Math.PI / 12

function pointsOfAnchor(project, anchor) {
  if (!anchor) return null
  const kind = anchor.kind ?? 'road'
  const id = anchor.id ?? anchor.road
  if (kind === 'region' || kind === 'poi') {
    const feat =
      kind === 'poi'
        ? (project?.pois ?? []).find((item) => item?.id === id)
        : (project?.regions ?? []).find((item) => item?.id === id)
    const host = kind === 'poi' ? (feat?.area?.mode !== 'block' ? feat?.area : null) : feat
    if (!host) return null
    const ring = Number.isInteger(anchor.ring) ? anchor.ring : 0
    const hole = anchor.hole === undefined ? null : anchor.hole
    const pts = hole === null ? (ring === 0 ? host.points : host.pieces?.[ring - 1]) : host.holes?.[ring]?.[hole]
    return pts ? { points: pts, closed: true } : null
  }
  if (kind === 'rail') {
    const rail = (project?.rails ?? []).find((item) => item?.id === id)
    return rail ? { points: rail.points, closed: !!rail.closed } : null
  }
  const road = (project?.roads ?? []).find((item) => item?.id === id)
  return road ? { points: road.points, closed: !!road.closed } : null
}

/**
 * 上一个点（`Ctrl` 放射线的原点，统一支持道路 / 轨道 / 地块环）：
 * - 开环 `i > 0 → i-1`；`i = 0 → 1`（从另一端指回来）；
 * - 闭环 `(i-1+n)%n`。
 * @returns {{x:number, y:number, node:number}|null}
 */
export function prevNodeOf(project, anchorOrRoadId, node) {
  const anchor = typeof anchorOrRoadId === 'object' && anchorOrRoadId !== null ? anchorOrRoadId : { kind: 'road', id: anchorOrRoadId, node }
  const idx = Number.isInteger(anchor.node) ? anchor.node : node
  const info = pointsOfAnchor(project, anchor)
  if (!info) return null
  const n = nodeCount(info.points)
  if (!Number.isInteger(idx) || idx < 0 || idx >= n || n < 2) return null
  const index = info.closed ? (idx - 1 + n) % n : idx > 0 ? idx - 1 : 1
  const k = index * 7
  return { x: info.points[k], y: info.points[k + 1], node: index }
}

/**
 * 拖**节点** + `Ctrl`：让"上一个点 → 这个点"落在 **15° 射线**上（2026-12-04 用户口径）。
 * 做法：把目标世界点**投影**到"上一个点"发出、离它最近的 15° 射线上（沿射线取距离，
 * 不是只锁位移方向 —— 只锁位移会留下"原段角度 mod 15°"的偏移）。
 * @returns {{x:number, y:number}|null} 屏幕位移；null = 没有可用的上一点
 */
function radialDelta(project, drag, target, v) {
  const anchor = drag.plan?.anchor
  if (!anchor || !drag.anchorWorld) return null
  const prev = prevNodeOf(project, anchor)
  if (!prev) return null
  const desired = { x: drag.anchorWorld.x + target.x / v.scale, y: drag.anchorWorld.y + target.y / v.scale }
  const dx = desired.x - prev.x
  const dy = desired.y - prev.y
  if (!(Math.hypot(dx, dy) > 1e-9)) return null
  const angle = Math.round(Math.atan2(dy, dx) / ANGLE_STEP) * ANGLE_STEP
  const dir = { x: Math.cos(angle), y: Math.sin(angle) }
  const along = dx * dir.x + dy * dir.y
  return {
    x: (prev.x + dir.x * along - drag.anchorWorld.x) * v.scale,
    y: (prev.y + dir.y * along - drag.anchorWorld.y) * v.scale,
  }
}

function lockAngle(v) {
  const len = Math.hypot(v.x, v.y)
  if (!(len > 1e-9)) return { x: 0, y: 0 }
  const angle = Math.round(Math.atan2(v.y, v.x) / ANGLE_STEP) * ANGLE_STEP
  return { x: Math.cos(angle) * len, y: Math.sin(angle) * len }
}

/**
 * @param {{
 *   ctx: object, commands: object, G: object,
 *   state: () => object, view: () => object, setHint: (text:string) => void,
 *   onOverlayChange: () => void,
 * }} env
 */
export function createMoveController(env) {
  const { ctx, commands, G, state, view, setHint, onOverlayChange } = env

  function snapEnabled() {
    return state().snap !== false
  }

  function ensureHitSelected(hitEntry, modifiers) {
    const s0 = state()
    if (!hitEntry) return
    if (s0.selection.entries.some((entry) => entriesEqual(entry, hitEntry))) return
    const op = modifiers.shift ? 'add' : 'replace'
    ctx.setSelection(applyOperation(op, s0.selection, [hitEntry]))
  }

  function anchorWorldOfPlan(plan, project) {
    if (plan?.anchor) {
      const info = pointsOfAnchor(project, plan.anchor)
      if (info && Number.isInteger(plan.anchor.node)) {
        const k = plan.anchor.node * 7
        if (k + 1 < info.points.length) return { x: info.points[k], y: info.points[k + 1] }
      }
    }
    const ref = plan?.refs?.[0]
    if (!ref) return null
    const info = pointsOfAnchor(project, ref)
    if (!info) return null
    const k = ref.node * 7
    return k + 1 < info.points.length ? { x: info.points[k], y: info.points[k + 1] } : null
  }

  function makeDrag(plan, anchorWorld, noSnap) {
    G.drag = {
      kind: 'move',
      plan,
      anchorWorld,
      snapTarget: null,
      noSnap: noSnap === true,
      appliedWorld: { x: 0, y: 0 },
      // 整条路平移：记住两个端点在**拖动开始时**的位置。
      // 不能每次从当前 points 读 —— 它们已经被本次拖动改过了（会二次累加位移）。
      featureStart: null,
    }
    if (plan?.kind === 'feature' && plan.ids.length === 1) {
      const road = (state().project.roads ?? []).find((item) => item.id === plan.ids[0])
      if (road) {
        const n = nodeCount(road.points)
        if (n >= 2) {
          const nodes = []
          const step = Math.max(1, Math.ceil(n / 64))
          for (let i = 0; i < n; i += step) nodes.push({ index: i, x: road.points[i * 7], y: road.points[i * 7 + 1] })
          G.drag.featureStart = {
            start: { x: road.points[0], y: road.points[1] },
            end: { x: road.points[(n - 1) * 7], y: road.points[(n - 1) * 7 + 1] },
            closed: !!road.closed,
            nodes,
          }
          if (road.closed) {
            // 逆向（D33）：环线没有端点 —— 让**别人的端点**去捕获环线**线上的任意一点**。
            // 拖动开始时把"环线屏幕折线 + bbox + 其它路的端点"缓存下来（拖动中只变位移）。
            const v = view()
            const snapshot = road.points.slice()
            const screenPts = toScreenPoints(snapshot, v)
            let minX = Infinity
            let minY = Infinity
            let maxX = -Infinity
            let maxY = -Infinity
            for (let i = 0; i < n; i++) {
              const s = screenOfWorld(v, { x: snapshot[i * 7], y: snapshot[i * 7 + 1] })
              minX = Math.min(minX, s.x); minY = Math.min(minY, s.y)
              maxX = Math.max(maxX, s.x); maxY = Math.max(maxY, s.y)
            }
            const endpoints = []
            for (const other of state().project.roads ?? []) {
              if (!other || other.id === road.id || other.closed || other.visible === false || other.locked === true) continue
              const m = nodeCount(other.points)
              if (m < 2) continue
              for (const index of [0, m - 1]) {
                endpoints.push({ road: other.id, node: index, x: other.points[index * 7], y: other.points[index * 7 + 1] })
                if (endpoints.length >= 4000) break
              }
              if (endpoints.length >= 4000) break
            }
            G.drag.featureStart.ring = { screenPts, bbox: { minX, minY, maxX, maxY }, endpoints }
          }
        }
      }
    }
    return G.drag
  }

  function start(screen, plan) {
    if (!plan) {
      G.drag = { kind: 'invalid' }
      setHint('没有可移动的项（锁定 / 空选）')
      return
    }
    const project = state().project
    ctx.beginTransaction('drag')
    makeDrag(plan, anchorWorldOfPlan(plan, project), plan.kind === 'segment')
    setHint(
      plan.kind === 'node'
        ? isFreeEndpoint(project, plan.anchor)
          ? '移动中：Ctrl 15°，Alt 拆解，吸附端点合并'
          : '移动中：Ctrl 15°，内部点与环线点只吸端点'
        : plan.kind === 'segment'
          ? '移动线段：两侧手柄默认联动，按住 Alt 取消对称，Ctrl 15°，Esc 回滚'
          : '移动中：Ctrl 方向固定 15°，Esc 回滚',
    )
  }

  /** 虚拟节点拖动：先物化（D3 全部 / D4 只这条），再按共享节点组移动 */
  function startVirtual(screen, modifiers) {
    const entry = G.down?.hit?.entry
    const project = state().project
    const cluster = clusterOfEntry(project, entry)
    if (!cluster) {
      G.drag = { kind: 'invalid' }
      setHint('交点已经不在了（虚拟节点是派生的）')
      return
    }
    ctx.beginTransaction('virtual')
    if (modifiers.alt) {
      // D4：只物化选中路，不写 junction
      ctx.dispatch(commands.materialize(cluster, { roads: [entry.id], forcePin: true }))
      const index = nodeIndexAt(state().project, entry.id, cluster.x, cluster.y)
      if (index < 0) {
        ctx.rollbackTransaction()
        G.drag = { kind: 'invalid' }
        setHint('物化失败')
        return
      }
      makeDrag(
        {
          kind: 'node',
          refs: [{ kind: 'road', id: entry.id, type: 'node', node: index }],
          anchor: { road: entry.id, node: index },
          detach: null,
          excludeRoads: [entry.id],
        },
        { x: cluster.x, y: cluster.y },
        true,
      )
      setHint('Alt：只物化/移动这条路（不写 junction）')
      return
    }

    // D3：物化全部成员 + junction，然后整组移动
    ctx.dispatch(commands.materialize(cluster, {}))
    const anchorIndex = nodeIndexAt(state().project, entry.id, cluster.x, cluster.y)
    if (anchorIndex < 0) {
      ctx.rollbackTransaction()
      G.drag = { kind: 'invalid' }
      setHint('物化失败')
      return
    }
    const group = sharedNodeGroup(state().project, entry.id, anchorIndex)
    const refs = group.length ? group : [nodeEntry('road', entry.id, anchorIndex)]
    makeDrag(
      {
        kind: 'node',
        refs,
        anchor: { road: entry.id, node: anchorIndex },
        detach: null,
        excludeRoads: refs.map((ref) => ref.id),
      },
      { x: cluster.x, y: cluster.y },
      true,
    )
    setHint(`虚拟节点已物化 ${refs.length} 条路（1 步历史）`)
  }

  /** 吸附：只对节点计划生效；Shift 精细 / Ctrl 固定 / Tab 关都让吸附失效（§6.2 优先级） */
  function roadAllowed(road) {
    const filters = state().filters
    if (filters?.kinds?.road === false) return false
    if (filters?.roadCategories && !filters.roadCategories.has(road.category)) return false
    return true
  }

  /**
   * 整条路拖动时的吸附（2026-12-04 验收的"移动拼接"）。
   *
   * 只拿**开口路的两个端点**去吸（环线没有端点 → 点对点合并天然禁止）。
   * 吸上之后位移改成"让那个端点正好落在目标上"，松手时由 `finish` 决定：
   * 目标也是端点 → 合并成一条；其余（目标线段 / 目标中间节点）→ 不额外落库，
   * 留给虚拟节点（D1）自然派生，`X` 再实体化。
   */
  function snapFeatureTranslation(desiredWorld, modifiers) {
    const drag = G.drag
    const plan = drag?.plan
    if (!plan || plan.kind !== 'feature' || plan.ids.length !== 1) return { world: desiredWorld, target: null, from: null }
    if (!snapEnabled() || drag.noSnap || modifiers.ctrl) return { world: desiredWorld, target: null, from: null }
    const fs = drag.featureStart
    if (!fs) return { world: desiredWorld, target: null, from: null }
    const project = state().project
    const road = (project.roads ?? []).find((item) => item.id === plan.ids[0])
    if (!road) return { world: desiredWorld, target: null, from: null }
    const v = view()
    // 环线（逆向）：别人的**端点**去捕获环线**线上的任意一点**（D33）
    const ring = fs.closed === true ? fs.ring : null
    if (ring) {
      const dx = desiredWorld.x * v.scale
      const dy = desiredWorld.y * v.scale
      const pad = 12
      let best = null
      for (const ep of ring.endpoints) {
        const s = screenOfWorld(v, ep)
        if (s.x < ring.bbox.minX + dx - pad || s.x > ring.bbox.maxX + dx + pad) continue
        if (s.y < ring.bbox.minY + dy - pad || s.y > ring.bbox.maxY + dy + pad) continue
        const near = closestPoint(ring.screenPts, s.x - dx, s.y - dy, { closed: true })
        if (!near || near.dist > 12) continue
        if (!best || near.dist < best.dist) best = { ep, near, dist: near.dist }
      }
      if (!best) return { world: desiredWorld, target: null, from: null }
      const nearWorld = { x: (best.near.x - v.offsetX) / v.scale + v.baseX, y: (best.near.y - v.offsetY) / v.scale + v.baseY }
      return {
        world: { x: best.ep.x - nearWorld.x, y: best.ep.y - nearWorld.y },
        target: {
          type: 'node',
          road: best.ep.road,
          node: best.ep.node,
          endpoint: true,
          x: best.ep.x,
          y: best.ep.y,
          dist: best.dist,
        },
        from: { x: nearWorld.x + desiredWorld.x, y: nearWorld.y + desiredWorld.y },
      }
    }
    // 开口路：两个端点去吸（点/线段都行）
    const bases = [
      { index: 0, base: fs.start },
      { index: nodeCount(road.points) - 1, base: fs.end },
    ]
    let best = null
    for (const { index, base } of bases) {
      // **拖动开始时的端点** + 本次原始位移；不能读 road.points（已被本次拖动改过，会二次累加）
      const moved = { x: base.x + desiredWorld.x, y: base.y + desiredWorld.y }
      const s = screenOfWorld(v, moved)
      if (!isScreenVisible(v, s)) continue
      const target = findSnapTarget(project, v, s, {
        excludeRoads: plan.ids,
        allowRoad: roadAllowed,
      })
      if (!target) continue
      if (!best || target.dist < best.target.dist) best = { index, target, base, moved }
    }
    if (!best) return { world: desiredWorld, target: null, from: null }
    return {
      world: { x: best.target.x - best.base.x, y: best.target.y - best.base.y },
      target: best.target,
      // 调试：**吸附前**那个端点的位置（P）
      from: { x: best.moved.x, y: best.moved.y, node: best.index },
    }
  }

  /**
   * 吸附的"侦测头"只有**开口路的自由端点**（2026-12-04 用户口径）。
   *
   * "一条路要么 0 个裸露点、要么 2 个" —— 内部点和**环线上的点**都不是自由端，
   * 拿它们去吸附近的点/线段没有"两条路的头碰头"这个语义，所以直接不吸。
   * （T 字路口的共享点仍然会作为**目标**被吸 —— 因为它本身是另一条路的端点。）
   */
  function isFreeEndpoint(project, anchor) {
    if (!anchor) return false
    const road = (project?.roads ?? []).find((item) => item?.id === anchor.road)
    if (!road || road.closed) return false
    const n = nodeCount(road.points)
    if (n < 2 || !Number.isInteger(anchor.node)) return false
    return anchor.node === 0 || anchor.node === n - 1
  }

  /**
   * 拖动落点的吸附。
   *
   * 2026-12-04（D33）：吸附的"侦测头"按来源分两档 ——
   * - **开口路的自由端点**（`#0`/`#n-1`）：节点 / 线段都能吸；
   * - **内部点 / 环线上的点**：**只吸端点**（"拖动环线找端点也可以"，逆向连接），不吸线段。
   */
  function snapWorldTranslation(desiredWorld, modifiers) {
    const drag = G.drag
    const plan = drag?.plan
    if (!plan || plan.kind !== 'node' || !drag.anchorWorld) return { world: desiredWorld, target: null }
    if ((plan.anchor?.kind ?? 'road') !== 'road') return { world: desiredWorld, target: null }
    if (!snapEnabled() || drag.noSnap || modifiers.ctrl) return { world: desiredWorld, target: null }
    const project = state().project
    const free = isFreeEndpoint(project, plan.anchor)
    const dragRoad = free ? (project.roads ?? []).find((r) => r?.id === plan.anchor?.road) : null
    const allowSideSnap = !!(dragRoad && isOnewayRoadEnd(dragRoad, plan.anchor.node === 0 ? 'start' : 'end'))
    const v = view()
    const moved = { x: drag.anchorWorld.x + desiredWorld.x, y: drag.anchorWorld.y + desiredWorld.y }
    const target = findSnapTarget(project, v, screenOfWorld(v, moved), {
      excludeRoads: plan.excludeRoads ?? [],
      nodesOnly: !free,
      allowSideSnap,
      allowRoad: (road) => {
        const filters = state().filters
        if (filters?.kinds?.road === false) return false
        if (filters?.roadCategories && !filters.roadCategories.has(road.category)) return false
        return true
      },
    })
    if (!target) return { world: desiredWorld, target: null }
    return { world: { x: target.x - drag.anchorWorld.x, y: target.y - drag.anchorWorld.y }, target }
  }

  function applyMove(screen, modifiers) {
    const drag = G.drag
    if (drag?.kind !== 'move' || !G.down) return
    const v = view()
    if (!(v.scale > 0)) return
    let target = { x: screen.x - G.down.screen.x, y: screen.y - G.down.screen.y }
    if (modifiers.ctrl) {
      // 拖**节点**：落在"上一个点"的 15° 射线上；其余（整条路平移 / 段平移）仍按位移方向固定
      const radial = drag.plan.kind === 'node' ? radialDelta(state().project, drag, target, v) : null
      if (radial) {
        target = radial
        drag.radial = true
      } else {
        drag.radial = false
        target = lockAngle(target)
      }
    } else {
      drag.radial = false
    }

    let desiredWorld = { x: target.x / v.scale, y: target.y / v.scale }
    /** 吸附前的原始落点（调试：用户看到的"点坐标"） */
    let rawWorld = { ...desiredWorld }
    if (drag.plan.kind === 'node') {
      const snapped = snapWorldTranslation(desiredWorld, modifiers)
      desiredWorld = snapped.world
      drag.snapFrom = snapped.target
        ? { x: drag.anchorWorld.x + rawWorld.x, y: drag.anchorWorld.y + rawWorld.y }
        : null
      if (snapped.target !== drag.snapTarget) {
        record('drag.snap', {
          kind: 'node',
          target: snapped.target
            ? `${snapped.target.type} ${snapped.target.road}${snapped.target.node !== undefined ? `#n${snapped.target.node}` : `@s${snapped.target.segment}`} d=${Number(snapped.target.dist ?? 0).toFixed(1)}`
            : 'none',
        })
      }
      drag.snapTarget = snapped.target
      if (snapped.target) {
        setHint(
          snapped.target.side
            ? `${snapped.target.road} ${snapped.target.side === 'L' ? '左' : '右'}侧车行道（单行连接）`
            : snapped.target.type === 'node'
              ? `${snapped.target.road}#n${snapped.target.node}${snapped.target.endpoint ? '（端点：可合并）' : ''}`
              : `${snapped.target.road} 的线段（投影）`,
        )
      }
    } else if (drag.plan.kind === 'feature') {
      const snapped = snapFeatureTranslation(desiredWorld, modifiers)
      desiredWorld = snapped.world
      drag.snapTarget = snapped.target
      drag.snapFrom = snapped.target ? snapped.from ?? null : null
      const hit = snapped.target
      if (hit) {
        const closed = drag.featureStart?.closed === true
        setHint(
          hit.type === 'node'
            ? hit.endpoint
              ? closed
                ? `环线吸附 ${hit.road}#n${hit.node}（端点：只对齐坐标，不合并）`
                : `吸附 ${hit.road}#n${hit.node}（端点：松手合并成一条路）`
              : `吸附 ${hit.road}#n${hit.node}（节点：松手落成虚拟节点）`
            : `吸附 ${hit.road} 的线段（松手落成虚拟节点）`,
        )
      }
    }

    const deltaWorld = {
      x: desiredWorld.x - drag.appliedWorld.x,
      y: desiredWorld.y - drag.appliedWorld.y,
    }
    if (Math.abs(deltaWorld.x) < 1e-12 && Math.abs(deltaWorld.y) < 1e-12) return

    const command =
      drag.plan.kind === 'feature'
        ? commands.moveFeatures(drag.plan.ids, deltaWorld.x, deltaWorld.y)
        : drag.plan.kind === 'segment'
          ? commands.moveSegments(drag.plan.items, deltaWorld.x, deltaWorld.y, { symmetric: !modifiers.alt })
          : commands.moveNodes(drag.plan.refs, deltaWorld.x, deltaWorld.y)
    if (ctx.dispatch(command) === null) return
    drag.appliedWorld = desiredWorld
    // 冻结这次拖动用的修饰键：松手前先松开 Ctrl 不应该让点"跳"回未约束位置
    drag.lastModifiers = { ...modifiers }
  }

  /** 松手：合并 / 拆 junction / 普通提交 都在这一个事务里 */
  /** 合并提示：两条路的 `lanes` / 基础 `style` 不同时，说清"采用谁"（D19 §10.2） */
  function mergeNote(project, idA, idB) {
    const a = (project.roads ?? []).find((road) => road.id === idA)
    const b = (project.roads ?? []).find((road) => road.id === idB)
    if (!a || !b) return ''
    const same = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null)
    if (same(a.lanes, b.lanes) && same(a.style, b.style) && a.level === b.level && a.oneway === b.oneway) return ''
    return '（已按段保留双方样式、车道与层级）'
  }

  function finish(modifiers) {
    const drag = G.drag
    if (drag?.kind !== 'move') return
    const plan = drag.plan
    // 调试（2026-12-04）：拖动中开不了控制台 —— 松手后仍能用 `__neo.debug().status.lastDrag`
    // 取到"这次拖动最后落在哪个吸附目标上"，不必一边按住一边抄数字。
    G.lastDrag = {
      planKind: plan.kind,
      anchor: drag.anchorWorld ? { ...drag.anchorWorld } : null,
      applied: { ...drag.appliedWorld },
      snap: drag.snapTarget ? { ...drag.snapTarget } : null,
      from: drag.snapFrom ? { ...drag.snapFrom } : null,
      scale: view().scale,
    }
    const project = state().project
    if (plan.kind === 'node') {
      const anchorEntry = plan.anchor ? nodeEntry('road', plan.anchor.road, plan.anchor.node) : null
      const freeEnd = isFreeEndpoint(project, plan.anchor)
      const endName = freeEnd ? (plan.anchor.node === 0 ? 'start' : 'end') : null
      const sideTarget = drag.snapTarget?.side === 'L' || drag.snapTarget?.side === 'R' ? drag.snapTarget : null
      const merged = sideTarget ? null : mergeCandidateOf(project, plan, anchorEntry, drag.snapTarget)
      if (sideTarget && endName && commands.setRoadAttach) {
        ctx.dispatch(commands.setRoadAttach(plan.anchor.road, endName, { road: sideTarget.road, side: sideTarget.side }))
        setHint(`已连接至 ${sideTarget.road} ${sideTarget.side === 'L' ? '左' : '右'}侧车行道`)
      } else if (merged) {
        const note = mergeNote(project, merged.road, merged.otherRoad)
        ctx.dispatch(commands.mergeRoads(merged.road, merged.otherRoad))
        setHint(`端点合并：${merged.road} + ${merged.otherRoad}${note}`)
      } else if (plan.detach?.length) {
        for (const item of plan.detach) ctx.dispatch(commands.detachJunction(item.road, item.node))
        if (endName && commands.setRoadAttach) ctx.dispatch(commands.setRoadAttach(plan.anchor.road, endName, null))
        setHint('Alt：已只动这条路的这个点')
      } else {
        if (endName && commands.setRoadAttach) ctx.dispatch(commands.setRoadAttach(plan.anchor.road, endName, null))
        setHint('节点已移动')
      }
    } else if (plan.kind === 'segment') {
      // 段搬走之后，原共享节点不再重合：把它们从 junction 里摘掉（与 D6 `Alt` 拆解同一套语义）
      const roads = new Map((project.roads ?? []).map((item) => [item.id, item]))
      let detached = 0
      for (const item of plan.items) {
        const road = roads.get(item.id)
        if (!road) continue
        const n = Math.floor((road.points?.length ?? 0) / 7)
        if (n < 2) continue
        for (const node of new Set([item.segment, (item.segment + 1) % n])) {
          if (ctx.dispatch(commands.detachJunction(item.id, node))) detached += 1
        }
      }
      setHint(detached ? `线段已移动，解开 ${detached} 个路口` : '线段已移动')
    } else if (plan.kind === 'feature') {
      // 移动拼接（2026-12-04 验收）：吸附到**另一个开口路的端点**才合并；
      // 吸附到线段 / 中间节点 = 默认虚拟节点，不在这里落库（松手后 D1 自然派生）。
      const target = drag.snapTarget
      const draggedClosed = drag.featureStart?.closed === true
      if (draggedClosed) {
        // 逆向：拖环线找端点 —— 只对齐坐标（环线没有端点，不合并；junction 留 E-7）
        setHint(target ? `环线已对齐 ${target.road}${target.node !== undefined ? `#n${target.node}` : ''}` : '环线已移动')
      } else if (target && target.type === 'node' && target.endpoint) {
        const targetRoad = (project.roads ?? []).find((item) => item.id === target.road)
        if (targetRoad && !targetRoad.closed) {
          const note = mergeNote(project, plan.ids[0], target.road)
          const next = ctx.dispatch(commands.mergeRoads(plan.ids[0], target.road))
          setHint(next ? `端点合并：${plan.ids[0]} + ${target.road}${note}` : '未合并')
        } else {
          setHint('保持虚拟节点')
        }
      } else if (target) {
        setHint('已形成虚拟节点')
      } else {
        setHint('道路已移动')
      }
    }
    const result = ctx.commitTransaction()
    if (!result.committed) setHint('没有位移')
  }

  function cancel() {
    if (G.drag?.kind === 'move') ctx.rollbackTransaction()
    G.drag = null
  }

  return { start, startVirtual, applyMove, finish, cancel, ensureHitSelected }
}
