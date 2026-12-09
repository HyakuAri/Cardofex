/**
 * l4-tools · 钢笔工具（规范 §9 圆模式 / §10.3 草稿栈 / §10.8 续绘 / §10.9 合并 / §10.10 闭合）
 *
 * 纯状态机、零 DOM：主线程把 PointerEvent 归一化成 `{x, y, modifiers, button}` 再喂进来。
 * 落库只发**一条命令**（`commitDraft`，一个事务）：建路 + 在目标路上插共享节点 + 记 junction。
 *
 * ── E-4.1 改的五件事（C1–C7）───────────────────────────────────
 * C1 点击 = 角点；**按下拖动 ≥4px = 拉出对称手柄**（松手才写进草稿）。
 * C2 切线看上一段的 `in` 把手（`normalize(P_n − in_n)`），不看两个节点的弦。
 * C3 接弧**接管已有末点的 `out`**，不丢弧起点节点（不再 `slice(7)` 写不出把手）。
 * C4 360° 闭合：首点 `in` = 弧末 `in`、`out` = 弧起 `out`，不追加重复节点。
 * C5 续绘中画 360° → **新建一条独立 closed 路** + 起点与原路端点写 junction（原路不动）。
 * C6 吸回起点后**锁定草稿**：只接受 Enter / Backspace / Esc。
 *
 * ── 草稿栈（§10.3）──────────────────────────────────────────────
 * 左键 push；右键 / Backspace pop；Esc 全丢；Enter 提交。**不支持删中间点**。
 *
 * ── 记录（D14 / D20）────────────────────────────────────────────
 * 每个草稿点带一个 snap：`node`（直接共享）/`segment`（提交时在目标路上插点，保形）；
 * 提交时把"目标节点 + 新路节点"写成一条 junction（`Project.junctions`）。
 */

import { arcToBezier } from '../l0-geom/arc.js'
import { screenToWorld, worldToScreen } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { DEFAULT_ROAD_CATEGORY, defaultLanes, defaultStyle } from '../l0-model/catalog.js'
import { isOnewaySpec } from '../l1-profile/attach.js'
import { sectionOf } from '../l1-profile/section.js'
import { scaledSectionWidths } from '../l1-style/width.js'
import { draftDecorations } from '../l2-scene/decorate.js'
import {
  DRAG_THRESHOLD,
  appendArcToDraft,
  handlesFromDrag,
  lastNodeOf,
  modifiersOf,
  previewNode,
  projectOnRays,
  rayFanInfo,
} from './draft-kernel.js'
import { TAU, computeCircle, snapTargetOnCircle, updateLockedSweep } from './pen-arc.js'
import {
  buildCommitPayload,
  emptyDraft,
  popPoint as popDraftPoint,
  pushPoint as pushDraftPoint,
  ringPayload,
  startContinueDraft,
} from './pen-draft.js'
import { findSnapTarget, isEndpoint } from './snap.js'
import { addressOf, record } from '../debug-log.js'

const DEFAULT_SNAP = 12

/**
 * 钢笔的 `Ctrl` 射线：从"下一段会出发的位置"画 24 条 15° 射线（内核只给数据，不画）。
 * @returns {object|null}
 */
function raysOf(origin, view, cursor) {
  if (!origin) return null
  return rayFanInfo({ origin, view, cursor })
}

/**
 * @param {{
 *   ctx: object,
 *   commands: {commitDraft:Function},
 *   getView: () => object, getScene?: () => object|null, onOverlayChange?: () => void,
 *   snapRadius?: number,
 * }} options
 */
export function createPenTool(options) {
  const { ctx, commands, getView } = options
  if (!ctx || !commands) throw new Error('[pen] 需要 ctx 与 commands（由装配层注入）')
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const snapRadius = Number.isFinite(options.snapRadius) ? options.snapRadius : DEFAULT_SNAP

  let category = DEFAULT_ROAD_CATEGORY
  let style = defaultStyle(category)
  let lanes = defaultLanes(category)
  let oneway = 'no'
  let level = 0
  let penExplicit = false

  const penSpec = () => ({
    category,
    style: { ...style },
    lanes: { ...lanes },
    oneway,
    level,
    structure: level > 0 ? 'bridge' : level < 0 ? 'tunnel' : 'ground',
  })

  function setCategory(next) {
    if (typeof next !== 'string' || !next) return
    category = next
    style = defaultStyle(category)
    lanes = defaultLanes(category)
    penExplicit = true
    onOverlayChange()
  }

  function setParams(patch = {}) {
    if (typeof patch.category === 'string' && patch.category) {
      category = patch.category
      style = defaultStyle(category)
      lanes = defaultLanes(category)
    }
    if (patch.style && typeof patch.style === 'object') style = { ...style, ...patch.style }
    if (patch.oneway === 'no' || patch.oneway === 'yes' || patch.oneway === '-1') oneway = patch.oneway
    if (patch.lanes && typeof patch.lanes === 'object') {
      lanes = { ...lanes, ...patch.lanes }
      if (oneway !== 'no') {
        lanes.divided = false
        lanes.separator = 0
        delete lanes.left
        delete lanes.right
      } else if (lanes.left !== undefined || lanes.right !== undefined) {
        const l = Math.max(1, Math.round(Number(lanes.left ?? Math.ceil((lanes.count ?? 2) / 2)) || 1))
        const r = Math.max(1, Math.round(Number(lanes.right ?? Math.floor((lanes.count ?? 2) / 2)) || 1))
        lanes.left = l
        lanes.right = r
        lanes.count = l + r
      }
    }
    if (patch.level !== undefined && Number.isFinite(Number(patch.level))) {
      level = Math.trunc(Number(patch.level))
    }
    penExplicit = true
    onOverlayChange()
  }

  /** @type {{points:number[], snaps:Array, roadId:string|null, mode:'new'|'continue',
   *  closed:boolean, locked:boolean, mergeTarget:string|null, baseCount:number,
   *  anchor:{road:string,node:number}|null, source:object|null, reversed:boolean,
   *  sourceNodeCount:number}|null} */
  let draft = null
  let circleMode = false
  /** B-4 诊断：按住 Ctrl 时把 24 条 15° 射线画出来（见 overlay） */
  let ctrlHeld = false
  /** 按住 R+Alt 时进入前后画圆；按住 R+Shift 切反方向预制弧 */
  let altHeld = false
  let shiftHeld = false
  /** B-2：`Tab` 是**按住**临时关吸附（不是切换） */
  let tabHeld = false
  let snapBeforeTab = true
  /** 圆模式预览 / 锁定 */
  let arc = null
  let cursor = null
  let snap = null
  /** C1：左键按下但还没抬（点击 vs 拉动） */
  let pending = null
  let hint = '单击放点，拖动拉手柄，Enter 提交，右键退一步，按住 R 画弧'

  function state() {
    return ctx.getState()
  }
  function view() {
    return getView()
  }
  function scene() {
    return typeof options.getScene === 'function' ? options.getScene() : null
  }
  function worldOf(screen) {
    return screenToWorld(view(), screen.x, screen.y)
  }
  function roadAt(project, id) {
    return (project.roads ?? []).find((road) => road?.id === id) ?? null
  }
  function draftNodeCount() {
    return draft ? nodeCount(draft.points) : 0
  }

  /** 当前道路（新建时用默认样式）的半宽（世界 km） */
  function halfWidthKm() {
    const { section } = sectionOf({ style, lanes })
    const px = scaledSectionWidths(section, view()).total
    const scale = view().scale > 0 ? view().scale : 1
    return px / 2 / scale
  }

  function allowRoad(road) {
    const filters = state().filters
    if (filters?.kinds?.road === false) return false
    if (filters?.roadCategories && !filters.roadCategories.has(road.category)) return false
    return true
  }

  /* ============================================================
   * 吸附
   * ============================================================ */

  function findSnap(screen) {
    const start = draftNodeCount() >= 2 ? { x: draft.points[0], y: draft.points[1] } : null
    const specForSnap = draft?.mode === 'continue' && !penExplicit && draft.source ? draft.source : { lanes, oneway }
    return findSnapTarget(state().project, view(), screen, {
      radius: snapRadius,
      // §6.2 优先级：`Ctrl` 固定（15°）期间不吸附；`Tab` 按住关（B-2）
      snap: state().snap !== false && !ctrlHeld,
      excludeRoads: draft?.roadId ? [draft.roadId] : [],
      draftStart: start,
      allowRoad,
      allowSideSnap: isOnewaySpec(specForSnap),
    })
  }

  /** 草稿的最后一个点（下一段/下一个点的出发点） */
  function lastDraftPoint() {
    return draft ? lastNodeOf(draft) : null
  }

  /**
   * B-4（2026-12-04 用户口径）：`Ctrl` 时把**落点/预览**投影到「上一个草稿点」发出的
   * 15° 射线上 —— 与拖节点同一套（线段必须落在某条射线上，而不是只锁位移方向）。
   * @param {{x:number,y:number}} world
   */
  function projectOnLastRay(world) {
    return projectOnRays(lastDraftPoint(), world)
  }

  /* ============================================================
   * 圆模式（几何在 `pen-arc.js`；这里只管锁圆 / 改扫角 / 落弧）
   * ============================================================ */

  function previewCircle(mouseWorld, alt = altHeld, snapTarget = null, reverse = shiftHeld) {
    return computeCircle(draft.points, mouseWorld, halfWidthKm(), { alt, reverse, snapTarget })
  }

  /** 阶段 A 吸附优先 + 防闪烁迟滞：未离开吸附区时不回退自由预览 */
  function resolveCircleSnap(screen) {
    const found = findSnap(screen)
    if (found) return found
    if (state().snap !== false && !ctrlHeld && arc?.preset === 'snap' && arc.endSnap) {
      const sp = worldToScreen(view(), arc.endSnap.x, arc.endSnap.y)
      if (Math.hypot(screen.x - sp.x, screen.y - sp.y) <= Math.max(snapRadius * 1.5, 18)) return arc.endSnap
    }
    return null
  }

  function refreshCirclePreview(screen) {
    if (!circleMode || !draft || draftNodeCount() < 1 || arc?.locked || !screen) return
    snap = resolveCircleSnap(screen)
    const sameSnapped =
      arc?.preset === 'snap' &&
      arc.endSnap &&
      snap &&
      arc.alt === altHeld &&
      arc.reverse === shiftHeld &&
      Math.hypot(snap.x - arc.endSnap.x, snap.y - arc.endSnap.y) < 1e-6
    if (!sameSnapped) arc = previewCircle(worldOf(screen), altHeld, snap, shiftHeld)
    if (arc) {
      const tag =
        arc.preset === 'snap'
          ? '吸附切圆'
          : `${arc.reverse ? '反向' : ''}${arc.alt ? '前后' : ''}${arc.preset === 'half' ? '1/2 半圆' : arc.preset === 'three-quarter' ? '3/4 圆弧' : '1/4 圆弧'}`
      hint = arc.valid ? `${tag} R ${(arc.radius * 1000).toFixed(0)} m，${Math.round((arc.sweep * 180) / Math.PI)}°` : 'R 太小（无效）'
    }
  }

  /** 构造 360° 闭合圆环节点数组（首点 in = 弧末 in、out = 弧起 out，不追加重合终点） */
  function buildClosedRingPoints(circle) {
    const nodes = arcToBezier(circle.center, circle.radius, circle.startAngle, circle.startAngle + circle.sweep)
    const m = nodeCount(nodes)
    if (m < 4) return null
    const ring = nodes.slice(0, (m - 1) * 7)
    ring[3] = nodes[(m - 1) * 7 + 3]
    ring[4] = nodes[(m - 1) * 7 + 4]
    ring[5] = nodes[5]
    ring[6] = nodes[6]
    return ring
  }

  /**
   * 落弧（C3 / C4 / C5 / D53.1）。
   * - C5：续绘未新增点时画 360° → 独立新环（原路不动 + 共享 junction）；
   * - D53.1：新草稿（或续绘已新增点）已有 ≥2 点时在末点画 360° → 1 步事务落盘为「直路 + 独立闭合圆环 + 共享 junction」。
   */
  function appendArc() {
    if (!arc || !arc.valid || !draft) return false
    const full = Math.abs(arc.sweep) >= TAU - 1e-9
    const count = draftNodeCount()
    if (full && draft.mode === 'continue' && draft.anchor && count <= (draft.baseCount ?? 0)) {
      // C5：续绘未加点直接画 360° → 独立新环（原路一个字节不改）
      const ring = buildClosedRingPoints(arc)
      if (!ring) return false
      const snaps = new Array(nodeCount(ring)).fill(null)
      snaps[0] = { type: 'node', road: draft.anchor.road, node: draft.anchor.node }
      commitPayload(ringPayload(draft, ring, snaps, penSpec()))
      draft = null
      arc = null
      snap = null
      hint = '360°：已新建独立环路（起点与原路端点写 junction）'
      onOverlayChange()
      return true
    }

    if (full && count >= 2) {
      // D53.1（方案 A）：已有 ≥2 点直线/折线后在末点扫满 360° → 1 步事务落盘直路 + 独立闭合圆环 + 共享 junction
      const ring = buildClosedRingPoints(arc)
      if (!ring) return false
      const main = buildCommitPayload(draft, penSpec())
      if (!main.ok || !main.payload) return false
      const ringSpec = draft.mode === 'continue' && !penExplicit ? draft.source : penSpec()
      const attachedRing = ringPayload(null, ring, [], ringSpec)
      commitPayload({ ...main.payload, targetRoad: null, attachedRing })
      draft = null
      arc = null
      snap = null
      pending = null
      hint = '360°：已落盘直路与独立闭合圆环（共享路口）'
      onOverlayChange()
      return true
    }

    const result = appendArcToDraft(draft, arc)
    if (!result.ok) return false
    arc = null
    if (result.full) {
      commit()
      return true
    }
    draft.closed = false
    draft.mergeTarget = null
    hint = '已接弧（继续放点 / Enter 提交）'
    onOverlayChange()
    return true
  }

  /* ============================================================
   * 草稿（结构在 `pen-draft.js`，这里只接事件 / 发命令）
   * ============================================================ */

  function startContinue(road, node) {
    draft = startContinueDraft(road, node)
    hint = `继续绘制 ${road.id}（Enter 提交 / Esc 取消）`
    onOverlayChange()
  }

  function popPoint() {
    if (!draft) return false
    const result = popDraftPoint(draft)
    draft = result.draft
    hint = result.hint
    onOverlayChange()
    return true
  }

  function commitPayload(payload) {
    ctx.dispatch(commands.commitDraft(payload))
  }

  function commit() {
    if (!draft) return false
    const result = buildCommitPayload(draft, penSpec())
    if (!result.ok) {
      hint = result.hint
      onOverlayChange()
      return false
    }
    if (result.payload) commitPayload(result.payload)
    draft = null
    arc = null
    snap = null
    pending = null
    hint = result.closed ? '已提交（闭合路）' : '已提交道路'
    onOverlayChange()
    return true
  }

  /* ============================================================
   * 指针：C1 点击 = 角点 / 拖动 = 对称手柄（几何在内核 `draft-kernel.js`）
   * ============================================================ */

  function pointerDown(input) {
    if (input?.rightChord) return
    if (input?.button === 2) {
      if (draft) popPoint()
      return
    }
    if (input?.button !== undefined && input.button !== 0) return
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    ctrlHeld = modifiers.ctrl
    altHeld = modifiers.alt
    shiftHeld = modifiers.shift
    cursor = screen
    const s = state()

    // 圆模式：按下左键锁定 R / 圆心（§9.2；阶段 A 吸附优先且防闪烁）
    if (circleMode && draft && draftNodeCount() >= 1) {
      if (!arc?.locked) {
        snap = resolveCircleSnap(screen)
        const circle = previewCircle(worldOf(screen), altHeld, snap, shiftHeld)
        if (!circle) return
        if (!circle.valid) {
          arc = { ...circle, valid: false }
          hint = `R 太小（< 路宽/2 = ${(halfWidthKm() * 1000).toFixed(1)} m）`
          onOverlayChange()
          return
        }
        arc = { ...circle, locked: true }
        hint = '圆弧已锁定，正反双向拖扫角（靠近道路可吸附），Ctrl 15°，松开左键落弧'
        onOverlayChange()
      }
      return
    }

    snap = findSnap(screen)

    // 没有草稿时：点到其它路的中线**端点** = 续绘（§10.8）；侧边车行道吸附绝不续绘而是新建单行接头
    if (!draft && snap?.type === 'node' && !snap.side) {
      const road = roadAt(s.project, snap.road)
      if (isEndpoint(road, snap.node)) {
        startContinue(road, snap.node)
        return
      }
    }

    if (draft?.locked) {
      hint = '草稿已闭合（Enter 提交 / 右键退一步 / Esc 取消）'
      onOverlayChange()
      return
    }

    if (!draft) draft = emptyDraft()
    let world = snap ? { x: snap.x, y: snap.y } : worldOf(screen)
    if (modifiers.ctrl) world = projectOnLastRay(world)
    // C1：先只记下"按下"，抬起时再决定是角点还是曲线点
    pending = { screen, world, snap, handles: null }
    hint = '放点中（拖动 = 拉手柄）'
    record('pen.point', {
      x: Math.round(screen.x),
      y: Math.round(screen.y),
      world: `${world.x.toFixed(4)},${world.y.toFixed(4)}`,
      snap: snap ? `${snap.type} ${addressOf({ kind: 'road', id: snap.road, type: 'node', node: snap.node })}` : 'none',
      ctrl: modifiers.ctrl,
      shift: modifiers.shift,
      nodes: draftNodeCount(),
    })
    onOverlayChange()
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    ctrlHeld = modifiers.ctrl
    altHeld = modifiers.alt
    shiftHeld = modifiers.shift
    cursor = screen

    if (pending) {
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      pending.handles = dist >= DRAG_THRESHOLD ? handlesFromDrag(pending.screen, screen, pending.world, modifiers, view()) : null
      hint = pending.handles ? '拉手柄，松手落点，Ctrl 15°' : '单击 = 角点'
      onOverlayChange()
      return
    }

    if (arc?.locked) {
      const rawSnap = state().snap !== false && !modifiers.ctrl ? findSnap(screen) : null
      const circleSnap = snapTargetOnCircle(arc, state().project, view(), rawSnap)
      snap = circleSnap
      arc = updateLockedSweep(arc, worldOf(screen), modifiers, halfWidthKm(), {
        // B-2：吸附关掉（Tab 按住）时不做 355° → 360° 的近似
        clampClose: state().snap !== false,
        snapTarget: circleSnap,
      })
      onOverlayChange()
      return
    }
    if (circleMode && draft && draftNodeCount() >= 1) {
      refreshCirclePreview(screen)
      onOverlayChange()
      return
    }
    snap = findSnap(screen)
    if (snap) {
      hint =
        snap.type === 'start'
          ? '可闭合（Enter）'
          : snap.type === 'virtual'
            ? '吸附：虚拟交点'
            : `吸附：${snap.type === 'node' ? `${snap.road}#n${snap.node}` : snap.road}`
    }
    onOverlayChange()
  }

  function pointerUp(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    if (arc?.locked) {
      appendArc()
      onOverlayChange()
      return
    }
    if (pending) {
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      const handles = dist >= DRAG_THRESHOLD ? handlesFromDrag(pending.screen, screen, pending.world, modifiers, view()) : null
      const segSpec = draft.mode === 'continue' && !penExplicit ? null : penSpec()
      hint = pushDraftPoint(draft, state().project, pending.world, pending.snap, handles, segSpec)
      pending = null
      onOverlayChange()
    }
  }

  /* ============================================================
   * 键盘
   * ============================================================ */

  function keyDown(input) {
    const key = String(input?.key ?? '')
    if (key === 'Control') {
      // B-4 诊断：Ctrl 是"15° 固定"的修饰键，按住时把 24 条射线画出来（不消费按键）
      ctrlHeld = true
      if (arc?.locked && cursor) {
        arc = updateLockedSweep(arc, worldOf(cursor), { ctrl: true }, halfWidthKm(), { clampClose: state().snap !== false })
      }
      onOverlayChange()
      return false
    }
    if (key === 'Alt') {
      if (input?.repeat) return false
      altHeld = true
      refreshCirclePreview(cursor)
      onOverlayChange()
      return false
    }
    if (key === 'Shift') {
      if (input?.repeat) return false
      shiftHeld = true
      if (circleMode && !arc?.locked) {
        refreshCirclePreview(cursor)
        onOverlayChange()
      }
      return false
    }
    if (key === 'r' || key === 'R') {
      if (input?.repeat) return false
      circleMode = true
      if (input?.modifiers?.alt !== undefined) altHeld = !!input.modifiers.alt
      if (input?.modifiers?.shift !== undefined) shiftHeld = !!input.modifiers.shift
      if (draft && draftNodeCount() >= 1) {
        refreshCirclePreview(cursor)
        if (!arc) hint = '圆模式：按住 R 移动定弧，Shift 反方向，Alt 前后圆，左键锁圆'
      }
      onOverlayChange()
      return false
    }
    if (key === 'Enter') {
      commit()
      return true
    }
    if (key === 'Escape') {
      if (arc) {
        arc = null
        hint = '取消圆弧'
      } else if (pending) {
        pending = null
        hint = '取消这个点'
      } else if (draft) {
        draft = null
        hint = '草稿已清空'
      }
      onOverlayChange()
      return true
    }
    if (key === 'Backspace') {
      // 2026-12-04 验收：`Backspace` 这条额外操作撤掉 —— 右键退一步已经够用，
      // 也不再需要"用退一步把闭合草稿重新开环"这个隐藏功能。
      return false
    }
    if (key === 'Tab') {
      // B-2（2026-12-04 用户口径）：`Tab` = **按住**关吸附，松开恢复；不再"按一次切一次"
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = state().snap !== false
        ctx.setSnap(false)
      }
      hint = '吸附 关'
      onOverlayChange()
      return true
    }
    if (input?.modifiers?.ctrl && key.toLowerCase() === 'z') {
      // 2026-12-04 用户定：**绘制中 Ctrl+Z = 退一步（与右键同一动作）**，
      // 不是全局撤销 —— 草稿还没落库，撤全局会把之前画好的路删掉。
      if (draft) {
        popPoint()
        hint = draft ? '已退一步' : '已取消草稿'
      } else {
        const result = ctx.undo()
        hint = result?.ok ? '撤销' : result?.reason === 'transaction' ? '拖动中不能撤销' : '没有可撤销的'
      }
      onOverlayChange()
      return true
    }
    if (input?.modifiers?.ctrl && key.toLowerCase() === 'y') {
      // 草稿不进历史 → 绘制中没有可重做的东西；不给全局重做，免得把旧路"复活"在草稿下面
      if (draft) {
        hint = '绘制中不能重做，Ctrl+Z 退一步，Enter 提交'
      } else {
        const result = ctx.redo()
        hint = result?.ok ? '重做' : '没有可重做的'
      }
      onOverlayChange()
      return true
    }
    return false
  }

  function keyUp(input) {
    if (String(input?.key) === 'Tab') {
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap(snapBeforeTab)
        hint = `吸附 ${snapBeforeTab ? '开' : '关'}`
        onOverlayChange()
      }
      return true
    }
    if (String(input?.key) === 'Control') {
      ctrlHeld = false
      if (arc?.locked && cursor) {
        arc = updateLockedSweep(arc, worldOf(cursor), { ctrl: false }, halfWidthKm(), { clampClose: state().snap !== false })
      }
      onOverlayChange()
      return false
    }
    if (String(input?.key) === 'Alt') {
      altHeld = false
      refreshCirclePreview(cursor)
      onOverlayChange()
      return false
    }
    if (String(input?.key) === 'r' || String(input?.key) === 'R') {
      circleMode = false
      if (!arc?.locked) arc = null
      onOverlayChange()
      return false
    }
    if (String(input?.key) === 'Shift') {
      shiftHeld = false
      if (pending) pending.handles = null
      else if (circleMode && !arc?.locked) refreshCirclePreview(cursor)
      onOverlayChange()
      return false
    }
    return false
  }

  function resetTransient() {
    draft = null
    arc = null
    snap = null
    pending = null
    ctrlHeld = false
    altHeld = false
    shiftHeld = false
  }

  function activate() {
    resetTransient()
    hint = '单击放点，拖动拉手柄，Enter 提交，右键退一步，按住 R 画弧'
    onOverlayChange()
  }

  function deactivate() {
    resetTransient()
    if (tabHeld) {
      tabHeld = false
      ctx.setSnap(snapBeforeTab)
    }
  }

  /**
   * B-4 诊断：按住 `Ctrl` 时画 24 条 15° 射线：
   * - 圆模式下：未锁圆拖动扫角时不显示；锁圆拖动扫角时以**圆心 `arc.center`** 为原点、对齐 `arc.startAngle` 显示；
   * - 普通绘制：从"下一段会出发的位置"画 24 条 15° 射线。
   */
  function raysInfo() {
    if (!ctrlHeld || !draft || draft.locked) return null
    if (circleMode || arc?.locked) {
      if (!arc?.locked || !arc.center) return null
      return rayFanInfo({
        origin: arc.center,
        view: view(),
        cursor,
        baseAngle: arc.startAngle,
        highlightAngle: arc.startAngle + arc.sweep,
      })
    }
    return raysOf(pending?.world ?? lastDraftPoint(), view(), cursor)
  }

  const snapView = (s) =>
    s
      ? { x: s.x, y: s.y, centerX: s.centerX, centerY: s.centerY, visualX: s.visualX, visualY: s.visualY, side: s.side, kind: s.type }
      : null

  function overlay() {
    const items = []
    if (draft) {
      const preview = previewNode(pending)
      const points = preview ? [...draft.points, ...preview] : draft.points
      const cursorWorld = cursor ? worldOf(cursor) : null
      // B-1：**预览 = 落点** —— 有吸附目标时橡皮筋停在吸附点，而不是原始光标（两套坐标是 B-1 的第二个病根）
      const target = snap ? { x: snap.x, y: snap.y } : cursorWorld
      // B-4：按住 Ctrl 时，橡皮筋端点也投影到 15° 射线上（预览 = 落点）
      const shownCursor = target && ctrlHeld ? projectOnLastRay(target) : target
      items.push(
        ...draftDecorations(
          {
            points,
            activeHandleIndex: pending?.handles ? nodeCount(points) - 1 : null,
            cursor: draft.locked ? null : preview ? null : shownCursor,
            snap: snapView(snap && !pending ? snap : pending?.snap),
            circle: arc,
            hideDraftPath: circleMode,
            rays: raysInfo(),
          },
          view(),
        ),
      )
    } else if (snap) {
      items.push(...draftDecorations({ points: [], snap: snapView(snap) }, view()))
    }
    return items
  }

  function status() {
    return {
      hint,
      // 调试面板要的是"光标屏幕坐标"（它自己再换算世界坐标）；CSS 光标由 input.js 管
      cursor: cursor ? { ...cursor } : null,
      gesture: draft ? 'draft' : null,
      draft: draft
        ? {
            nodes: nodeCount(draft.points),
            closed: !!draft.closed,
            locked: !!draft.locked,
            roadId: draft.roadId ?? null,
          }
        : null,
      snap: snap ?? null,
      cursorScreen: cursor ? { ...cursor } : null,
      circle: arc
        ? { valid: !!arc.valid, locked: !!arc.locked, radius: arc.radius, sweepDeg: (arc.sweep * 180) / Math.PI }
        : null,
    }
  }

  return {
    id: 'pen', activate, deactivate, pointerDown, pointerMove, pointerUp, keyDown, keyUp, overlay, status,
    cancel: deactivate, setCategory, setParams, getCategory: () => category, getParams: () => penSpec(),
  }
}
