/**
 * l4-tools · 地块工具（E-5 定稿 §3 / §4；规范 §14）
 *
 * 与道路**共用绘制内核**（`draft-kernel.js`）：点 / 对称手柄 / 弧 / 吸附 / 草稿栈完全一样；
 * 只有三件事按 profile 不同：
 * 1. **收尾**（`Enter`）：恒闭合 + 两个模式（默认 / `Alt`）→ 新建 / 并入 / 差集；
 * 2. **吸附**：不吸道路、不吸别的地块，只吸**选中地块自己的环边**（含洞边）+ 自身起点；
 * 3. **没有端点**：不存在续绘，也没有端点合并。
 *
 * ── 两个模式（不用字母键、不用模式按钮；在 `Enter` 那一刻读修饰键）─────────
 * | 模式 | 有选中地块 | 结果 |
 * |---|---|---|
 * | 默认 | 没有 | 新建 |
 * | 默认 | 同类型 + 相交面积 > 0 | 并入（保留 id / 名称 / 类型） |
 * | 默认 | 类型不同 / 只贴边 / 完全在内 | 新建 + 一句提示（不静默） |
 * | `Alt` | 有 | 差集（挖洞或咬掉一块） |
 * | `Alt` | 没有 | 按新建处理 + 提示"没有目标地块，Alt 无效" |
 *
 * ── 不做（定稿 §10）────────────────────────────────────────────
 * 道路式续绘、独立的"增添 / 删除"工具、"放一个洞"的独立工具、地块互吸、跨类型布尔。
 *
 * ── 结构 ────────────────────────────────────────────────────────
 * 本文件管草稿手势状态机（点 / 手柄 / 弧 / 锁定 / 覆盖层）；两个收尾模式与合法化闸门在
 * `region-finish.js`，几何拾取在 `region-snap.js`，绘制内核在 `draft-kernel.js`，
 * 子级编辑在 `node-edit-region.js`。
 *
 * 纯状态机、零 DOM：主线程把 PointerEvent 归一化成 `{x, y, modifiers, button}` 再喂进来。
 */

import { screenToWorld } from '../l0-geom/view.js'
import { nodeCount } from '../l0-model/nodes.js'
import { ALL_REGION_TYPES, REGION_BASE_TYPES } from '../l0-model/catalog.js'
import { draftDecorations } from '../l2-scene/decorate.js'
import { findRegionSnap, snapTargetsOf } from './region-snap.js'
import { createRegionFinisher } from './region-finish.js'
import {
  DRAG_THRESHOLD,
  appendArcToDraft,
  handlesFromDrag,
  lastNodeOf,
  modifiersOf,
  previewNode,
  projectOnRays,
  pushNodeToDraft,
  rayFanInfo,
} from './draft-kernel.js'
import { TAU, computeCircle, updateLockedSweep } from './pen-arc.js'
import { record } from '../debug-log.js'

/** 地块没有宽度，所以圆模式的下限与道路不同：**最大放大倍率下的 4 px**（= 4 m，定稿 §3） */
const MIN_ARC_RADIUS_KM = 4 / 1000
/** 吸附半径（§6.2，CSS px）——地块与道路同一口径 */
const SNAP_RADIUS = 12

const TYPE_LABEL = { land: '陆地', green: '绿地', water: '水域', custom: '自定义区划' }

function typeOf(value) {
  return ALL_REGION_TYPES.includes(value) ? value : 'land'
}

function fillOf(type) {
  return (REGION_BASE_TYPES[type] ?? REGION_BASE_TYPES.land).fill
}

/**
 * @param {{
 *   ctx: object,
 *   commands: {createRegion:Function, booleanRegion:Function},
 *   getView: () => object,
 *   onOverlayChange?: () => void,
 *   snapRadius?: number,
 * }} options
 */
export function createRegionTool(options) {
  const { ctx, commands, getView } = options
  if (!ctx || !commands) throw new Error('[region] 需要 ctx 与 commands（由装配层注入）')
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const snapRadius = Number.isFinite(options.snapRadius) ? options.snapRadius : SNAP_RADIUS

  /** 画笔类型：**独立状态**，不跟随选中、切走工具不记忆（定稿 §3.1） */
  let paintType = 'land'
  let booleanMode = 'auto'
  const customSpec = REGION_BASE_TYPES.custom
  let customStyle = {
    fill: customSpec.fill,
    fillOpacity: customSpec.fillOpacity ?? 0.22,
    stroke: customSpec.stroke ?? '#5B8DEF',
    strokeWidth: customSpec.strokeWidth ?? 2,
    dash: Array.isArray(customSpec.dash) ? customSpec.dash.slice() : [8, 4],
  }
  /** @type {{points:number[], mode:'new'}|null} */
  let draft = null
  let circleMode = false
  let ctrlHeld = false
  let tabHeld = false
  let snapBeforeTab = true
  let arc = null
  let cursor = null
  let snap = null
  let pending = null
  /** `Enter` 那一刻的修饰键（模式只在这里读，定稿 §3.1） */
  let lastModifiers = { shift: false, alt: false, ctrl: false }
  let hint = '单击放点，拖动拉手柄，Enter 收尾，右键退一步，按住 R 画弧'

  function state() {
    return ctx.getState()
  }
  function view() {
    return getView()
  }
  function draftNodeCount() {
    return draft ? nodeCount(draft.points) : 0
  }
  function draftStart() {
    return draftNodeCount() >= 2 ? { x: draft.points[0], y: draft.points[1] } : null
  }
  /** 当前选中的地块（`Esc` 之前的第一项；多选时取第一个） */
  function selectedRegion() {
    const s = state()
    const entry = (s.selection?.entries ?? []).find((item) => item?.kind === 'region' && item.type === 'feature')
      ?? (s.selection?.entries ?? []).find((item) => item?.kind === 'region')
    if (!entry) return null
    return (s.project.regions ?? []).find((region) => region.id === entry.id) ?? null
  }
  function targetRings() {
    return snapTargetsOf(selectedRegion())
  }

  function findSnap(screen) {
    return findRegionSnap(view(), targetRings(), screen, {
      radius: snapRadius,
      snap: state().snap !== false && !ctrlHeld,
      draftStart: draftStart(),
    })
  }

  /* ============================================================
   * 圆模式（几何在 `pen-arc.js`，与道路同一套）
   * ============================================================ */

  function previewCircle(mouseWorld, alt = !!lastModifiers.alt, reverse = !!lastModifiers.shift) {
    return computeCircle(draft.points, mouseWorld, MIN_ARC_RADIUS_KM, { alt, reverse })
  }

  /* ============================================================
   * 收尾：恒闭合 + 两个模式 + 合法化闸门（抽在 `region-finish.js`）
   * ============================================================ */

  function resetDraft() {
    draft = null
    arc = null
    snap = null
    pending = null
  }

  const finisher = createRegionFinisher({
    ctx,
    commands,
    state,
    view,
    snapRadius,
    getDraft: () => draft,
    getPaintType: () => paintType,
    getBooleanMode: () => booleanMode,
    getCustomStyle: () => customStyle,
    getLastModifiers: () => lastModifiers,
    selectedRegion,
    setHint: (text) => {
      hint = text
    },
    resetDraft,
    onOverlayChange,
  })
  const { finish } = finisher

  /* ============================================================
   * 指针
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
    cursor = screen
    lastModifiers = modifiers

    if (circleMode && draft && draftNodeCount() >= 1) {
      if (!arc?.locked) {
        const circle = previewCircle(screenToWorld(view(), screen.x, screen.y), modifiers.alt, modifiers.shift)
        if (!circle) return
        if (!circle.valid) {
          arc = { ...circle, valid: false }
          hint = 'R 太小（至少 4 px 的半径）'
          onOverlayChange()
          return
        }
        arc = { ...circle, locked: true }
        hint = '圆弧已锁定，拖鼠标改扫角，Ctrl 15°，松开左键落弧'
        onOverlayChange()
      }
      return
    }

    snap = findSnap(screen)
    if (draft?.locked) {
      hint = '草稿已闭合（Enter 收尾 / 右键退一步 / Esc 取消）'
      onOverlayChange()
      return
    }
    if (!draft) draft = { points: [], mode: 'new' }
    let world = snap ? { x: snap.x, y: snap.y } : screenToWorld(view(), screen.x, screen.y)
    if (modifiers.ctrl) world = projectOnRays(lastNodeOf(draft), world)
    pending = { screen, world, snap, handles: null }
    hint = '放点中（拖动 = 拉手柄）'
    record('region.point', {
      x: Math.round(screen.x),
      y: Math.round(screen.y),
      world: `${world.x.toFixed(4)},${world.y.toFixed(4)}`,
      snap: snap ? `${snap.type} k${snap.ring}${snap.hole !== null ? `h${snap.hole}` : ''}` : 'none',
      type: paintType,
      nodes: draftNodeCount(),
    })
    onOverlayChange()
  }

  function pointerMove(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    ctrlHeld = modifiers.ctrl
    lastModifiers = modifiers
    cursor = screen

    // B9：闭合之后不再是"可继续加点"的草稿：没有橡皮筋、不吸、不再给"可闭合"提示
    if (draft?.locked) {
      snap = null
      hint = '草稿已闭合（Enter 收尾 / 右键退一步 / Esc 取消）'
      onOverlayChange()
      return
    }

    if (pending) {
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      pending.handles =
        dist >= DRAG_THRESHOLD ? handlesFromDrag(pending.screen, screen, pending.world, modifiers, view()) : null
      hint = pending.handles ? '拉手柄，松手落点，Ctrl 15°' : '单击 = 角点'
      onOverlayChange()
      return
    }
    if (arc?.locked) {
      arc = updateLockedSweep(arc, screenToWorld(view(), screen.x, screen.y), modifiers, 0, {
        clampClose: state().snap !== false,
      })
      onOverlayChange()
      return
    }
    if (circleMode && draft && draftNodeCount() >= 1) {
      arc = previewCircle(screenToWorld(view(), screen.x, screen.y), modifiers.alt, modifiers.shift)
      if (arc) hint = arc.valid ? `${arc.reverse ? '反向' : ''}${arc.alt ? '前后' : ''}圆弧 R ${(arc.radius * 1000).toFixed(0)} m` : 'R 太小（无效）'
      onOverlayChange()
      return
    }
    snap = findSnap(screen)
    if (snap) hint = snap.type === 'start' ? '可闭合（Enter）' : `吸附：${snap.type === 'node' ? '角' : '边'}`
    onOverlayChange()
  }

  function pointerUp(input) {
    const screen = { x: Number(input?.x) || 0, y: Number(input?.y) || 0 }
    const modifiers = modifiersOf(input)
    lastModifiers = modifiers
    if (arc?.locked) {
      const result = appendArcToDraft(draft, arc)
      arc = null
      if (result.ok && result.full) {
        // 360° = **立即提交**（与道路完全一致）
        finish(modifiers)
      } else {
        hint = result.ok ? '已接弧（继续放点 / Enter 收尾）' : '弧无效'
        onOverlayChange()
      }
      return
    }
    if (pending) {
      // B9：**吸附到起点 = 闭合**（照钢笔 C6 的口径）——
      // 不落一个与起点重合的重复点、不画橡皮筋、也不再接受后续新点；Enter 才是提交。
      if (pending.snap?.type === 'start' && nodeCount(draft.points) >= 3) {
        draft.locked = true
        pending = null
        snap = null
        hint = '草稿已闭合（Enter 收尾 / 右键退一步 / Esc 取消）'
        onOverlayChange()
        return
      }
      const dist = Math.hypot(screen.x - pending.screen.x, screen.y - pending.screen.y)
      const handles =
        dist >= DRAG_THRESHOLD ? handlesFromDrag(pending.screen, screen, pending.world, modifiers, view()) : null
      const count = pushNodeToDraft(draft, pending.world, handles)
      pending = null
      hint = `放点 ${count}`
      onOverlayChange()
    }
  }

  function popPoint() {
    if (!draft) return false
    // B9：闭合之后右键 = **解锁**（回到"可以继续放点"），不再顺手删掉一个点
    if (draft.locked) {
      draft.locked = false
      hint = '已解锁草稿（可以继续放点）'
      onOverlayChange()
      return true
    }
    if (!draftNodeCount()) {
      resetDraft()
      hint = '草稿已退出（没有点了）'
      onOverlayChange()
      return true
    }
    draft.points.splice((nodeCount(draft.points) - 1) * 7, 7)
    hint = nodeCount(draft.points) ? '退一步' : '草稿已退出（没有点了）'
    if (!nodeCount(draft.points)) resetDraft()
    onOverlayChange()
    return true
  }

  /* ============================================================
   * 键盘
   * ============================================================ */

  function keyDown(input) {
    const key = String(input?.key ?? '')
    const modifiers = modifiersOf(input)
    lastModifiers = modifiers
    // B8：按住 Alt 的**那一刻**预览就要变红（否则"蓝/绿预览 + Enter 执行减"同样是在骗人）
    if (key === 'Alt') {
      if (circleMode && draft && draftNodeCount() >= 1 && !arc?.locked && cursor) {
        arc = previewCircle(screenToWorld(view(), cursor.x, cursor.y), true, !!modifiers.shift)
      }
      if (draft) hint = circleMode ? '前后圆弧' : modifiers.alt ? 'Alt：减（红）' : '加（绿）'
      onOverlayChange()
      return false
    }
    if (key === 'Shift') {
      if (circleMode && draft && draftNodeCount() >= 1 && !arc?.locked && cursor) {
        arc = previewCircle(screenToWorld(view(), cursor.x, cursor.y), !!modifiers.alt, true)
        onOverlayChange()
      }
      return false
    }
    if (key === 'Control') {
      ctrlHeld = true
      if (arc?.locked && cursor) {
        arc = updateLockedSweep(arc, screenToWorld(view(), cursor.x, cursor.y), { ctrl: true }, 0, {
          clampClose: state().snap !== false,
        })
      }
      onOverlayChange()
      return false
    }
    if (key === 'r' || key === 'R') {
      circleMode = true
      if (draft && draftNodeCount() >= 1) hint = '圆模式：按住 R 移动鼠标定 R，按下左键锁圆'
      onOverlayChange()
      return false
    }
    if (key === 'Enter') {
      finish(modifiers)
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
        resetDraft()
        hint = '草稿已清空'
      }
      onOverlayChange()
      return true
    }
    if (key === 'Backspace') return false
    if (key === 'Tab') {
      if (!tabHeld) {
        tabHeld = true
        snapBeforeTab = state().snap !== false
        ctx.setSnap(false)
      }
      hint = '吸附 关'
      onOverlayChange()
      return true
    }
    if (modifiers.ctrl && key.toLowerCase() === 'z') {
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
    if (modifiers.ctrl && key.toLowerCase() === 'y') {
      if (draft) hint = '绘制中不能重做，Ctrl+Z 退一步，Enter 收尾'
      else {
        const result = ctx.redo()
        hint = result?.ok ? '重做' : '没有可重做的'
      }
      onOverlayChange()
      return true
    }
    return false
  }

  function keyUp(input) {
    const key = String(input?.key ?? '')
    // B8：**修饰键松开也要同步**——否则"按住 Alt 画完 → 松开 Alt"时预览仍是红的，
    // 而 Enter 却按"加"执行（D41-A：预览色就是操作承诺，提交与预览必须同源）
    lastModifiers = modifiersOf(input)
    if (key === 'Alt') {
      if (circleMode && draft && draftNodeCount() >= 1 && !arc?.locked && cursor) {
        arc = previewCircle(screenToWorld(view(), cursor.x, cursor.y), false, !!lastModifiers.shift)
      }
      if (draft) hint = lastModifiers.alt ? 'Alt：减（红）' : '加（绿）'
      onOverlayChange()
      return false
    }
    if (key === 'Shift') {
      if (circleMode && draft && draftNodeCount() >= 1 && !arc?.locked && cursor) {
        arc = previewCircle(screenToWorld(view(), cursor.x, cursor.y), !!lastModifiers.alt, false)
      }
      onOverlayChange()
      return false
    }
    if (key === 'Tab') {
      if (tabHeld) {
        tabHeld = false
        ctx.setSnap(snapBeforeTab)
        hint = `吸附 ${snapBeforeTab ? '开' : '关'}`
        onOverlayChange()
      }
      return true
    }
    if (key === 'Control') {
      ctrlHeld = false
      if (arc?.locked && cursor) {
        arc = updateLockedSweep(arc, screenToWorld(view(), cursor.x, cursor.y), { ctrl: false }, 0, {
          clampClose: state().snap !== false,
        })
      }
      onOverlayChange()
      return false
    }
    if (key === 'r' || key === 'R') {
      circleMode = false
      if (!arc?.locked) arc = null
      onOverlayChange()
      return false
    }
    return false
  }

  /* ============================================================
   * 预览 / 状态
   * ============================================================ */

  function overlay() {
    const items = []
    if (!draft) {
      // 画笔模式的悬停吸附提示（定稿 §3.2：画笔模式下显示，哪怕还没开始画）
      if (snap) items.push(...draftDecorations({ points: [], snap: { x: snap.x, y: snap.y, kind: snap.type } }, view()))
      return items
    }
    // B9：闭合之后不再拼"橡皮筋"预览点（否则就是截图里那条甩不掉的线）
    const preview = draft.locked ? null : previewNode(pending, 0)
    const points = preview ? [...draft.points, ...preview] : draft.points
    const cursorWorld = cursor ? screenToWorld(view(), cursor.x, cursor.y) : null
    const target = snap ? { x: snap.x, y: snap.y } : cursorWorld
    const shownCursor = target && ctrlHeld ? projectOnRays(lastNodeOf(draft), target) : target
    // B8：预览色就是"将要执行什么"——红 = 减、绿 = 加；只有真的会减（有目标 + 按住 Alt 或减选模式）才红
    const cut = (!!lastModifiers.alt || booleanMode === 'cut') && !!selectedRegion()
    const fill = paintType === 'custom' ? customStyle.fill : fillOf(paintType)
    const fillOpacity = paintType === 'custom' ? Math.max(0.12, customStyle.fillOpacity) : 0.28
    items.push(
      ...draftDecorations(
        {
          points,
          activeHandleIndex: pending?.handles ? nodeCount(points) - 1 : null,
          cursor: draft.locked ? null : preview ? null : shownCursor,
          snap: snap ? { x: snap.x, y: snap.y, kind: snap.type } : null,
          circle: arc,
          hideDraftPath: circleMode,
          rays:
            ctrlHeld && !draft.locked
              ? circleMode || arc?.locked
                ? arc?.locked && arc.center
                  ? rayFanInfo({
                      origin: arc.center,
                      view: view(),
                      cursor,
                      baseAngle: arc.startAngle,
                      highlightAngle: arc.startAngle + arc.sweep,
                    })
                  : null
                : rayFanInfo({ origin: pending?.world ?? lastNodeOf(draft), view: view(), cursor })
              : null,
          // 地块专用：恒闭合的提示（虚线回到起点）+ 填色预览 + 红=减 / 绿=加
          closeRing: true,
          fill: { color: fill, opacity: fillOpacity },
          tone: cut ? 'cut' : 'add',
        },
        view(),
      ),
    )
    return items
  }

  function status() {
    const target = selectedRegion()
    return {
      hint,
      cursor: cursor ? { ...cursor } : null,
      cursorScreen: cursor ? { ...cursor } : null,
      gesture: draft ? 'draft' : null,
      draft: draft
        ? {
            nodes: nodeCount(draft.points),
            closed: true, // 地块恒闭合（收尾时补隐含闭合段）
            locked: !!draft.locked,
            regionType: paintType,
          }
        : null,
      snap: snap ?? null,
      circle: arc
        ? { valid: !!arc.valid, locked: !!arc.locked, radius: arc.radius, sweepDeg: (arc.sweep * 180) / Math.PI }
        : null,
      region: {
        type: paintType,
        mode: lastModifiers.alt || booleanMode === 'cut' ? 'cut' : booleanMode,
        booleanMode,
        customStyle: { ...customStyle },
        target: target ? { id: target.id, type: target.type } : null,
      },
    }
  }

  /* ============================================================
   * 生命周期 / 画笔类型
   * ============================================================ */

  /** 切画笔类型（色块 UI 调；不在工具切换时记忆，定稿 §3.1） */
  function setPaintType(type) {
    paintType = typeOf(type)
    hint = `画笔：${TYPE_LABEL[paintType]}`
    onOverlayChange()
    return paintType
  }

  function setBooleanMode(mode) {
    if (['auto', 'union', 'cut', 'intersect'].includes(mode)) {
      booleanMode = mode
      onOverlayChange()
    }
    return booleanMode
  }

  function setCustomStyle(patch = {}) {
    if (typeof patch.fill === 'string' && patch.fill) customStyle.fill = patch.fill
    if (patch.fillOpacity !== undefined && Number.isFinite(Number(patch.fillOpacity))) {
      customStyle.fillOpacity = Math.min(1, Math.max(0, Number(patch.fillOpacity)))
    }
    if (typeof patch.stroke === 'string' && patch.stroke) customStyle.stroke = patch.stroke
    if (patch.strokeWidth !== undefined && Number.isFinite(Number(patch.strokeWidth))) {
      customStyle.strokeWidth = Math.max(0, Math.min(24, Number(patch.strokeWidth)))
    }
    if (patch.dash !== undefined) {
      customStyle.dash = Array.isArray(patch.dash) && patch.dash.length ? patch.dash.slice() : null
    }
    onOverlayChange()
    return { ...customStyle }
  }

  function activate() {
    resetDraft()
    ctrlHeld = false
    paintType = 'land' // 切走工具再回来不记忆
    hint = '单击放点，拖动拉手柄，Enter 收尾，右键退一步，按住 R 画弧'
    onOverlayChange()
  }

  function deactivate() {
    resetDraft()
    ctrlHeld = false
    if (tabHeld) {
      tabHeld = false
      ctx.setSnap(snapBeforeTab)
    }
  }

  return {
    id: 'region',
    activate,
    deactivate,
    pointerDown,
    pointerMove,
    pointerUp,
    keyDown,
    keyUp,
    overlay,
    status,
    setPaintType,
    setBooleanMode,
    getBooleanMode: () => booleanMode,
    setCustomStyle,
    getCustomStyle: () => ({ ...customStyle }),
    cancel: deactivate,
  }
}
