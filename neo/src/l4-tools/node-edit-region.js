/**
 * l4-tools · **node-edit 的地块分支**（E-5 收尾；D35.7 / D36）
 *
 * `select.js` 内置的节点编辑控制器（`node-edit.js`）原本只有道路面：插点 / 简化 / `S`·`C` /
 * 拖手柄都假设"一个路级 `points` 数组"。地块是**多条环**（主块 + 副块 + 洞），
 * 每条环还有自己的 `{ring, hole}` 地址段，所以"光标指的是哪条环上的哪个点"必须单独求。
 *
 * 本文件只做地块这一半，交给 `node-edit` 三件事：
 * - `nearest(screen)`：全工程 6px 内最近的地块角（右键+Alt 删点用；与道路取近的比）；
 * - `insert(screen, entry)`：右键+Shift 在选中地块最近的环边上插点（保形）；
 * - `menu(screen, entry)`：右键菜单（添加节点 / 简化）。
 *
 * ── 为什么单独一个文件 ──────────────────────────────────────────
 * `node-edit.js` 是同一套手势状态机（623 行，已过 600 默认线）；地块分支是**纯几何求值 + 三条命令**，
 * 不碰手势状态机（拖动 / 右键按住 / 事务），拆出来不会让两边来回跳文件。
 *
 * ── 口径（三条，别在别处再写一遍）───────────────────────────────
 * 1. **简化 = 删光标那一个点**（D36）：菜单「简化」调的就是 `removeRegionPoints(id, target, [index])`
 *    —— 一次一个、不看误差、不因"这个点误差大"拒绝；环 < 3 点由命令层删环（洞 → 填回）。
 * 2. **6px** 是角 / 节点的唯一半径（与 `l4-hit` 的 `HIT_RADIUS.node` 同一口径）；
 *    插点**没有半径上限**（与道路一致：光标落在环的哪条边最近就投到哪条边上），
 *    但 `t ≤ 1e-3 / ≥ 1−1e-3` 视为落在角上 → 不插（否则得到零长段）。
 * 3. 菜单只有两项：**添加节点 / 简化**。地块没有方向，所以没有道路的「反转方向」。
 */

import { closestPoint } from '../l0-geom/bezier.js'
import { nodeCount } from '../l0-model/nodes.js'
import { screenOfWorld, toScreenPoints } from './snap.js'
import { snapTargetsOf } from './region-snap.js'

/** 角命中半径（与 `l4-hit` 的 `HIT_RADIUS.node` 同一口径） */
const NODE_RADIUS = 6

/**
 * @param {{
 *   ctx: object,
 *   commands: {insertRegionPoint?:Function, removeRegionPoints?:Function},
 *   getView: () => object,
 *   setHint?: (text:string) => void,
 *   onOverlayChange?: () => void,
 *   onRequestMenu?: (payload:{screen:{x:number,y:number}, items:Array<{id:string,label:string,run:Function}>}) => void,
 * }} options
 */
export function createRegionNodeEditor(options) {
  const { ctx, commands, getView } = options
  if (!ctx || !commands) throw new Error('[node-edit-region] 需要 ctx 与 commands（由装配层注入）')
  const setHint = typeof options.setHint === 'function' ? options.setHint : () => {}
  const onOverlayChange = typeof options.onOverlayChange === 'function' ? options.onOverlayChange : () => {}
  const onRequestMenu = typeof options.onRequestMenu === 'function' ? options.onRequestMenu : null

  function state() {
    return ctx.getState()
  }
  function view() {
    return getView()
  }
  function hostOf(id, kind = 'region') {
    if (kind === 'poi') {
      const p = (state().project.pois ?? []).find((poi) => poi?.id === id)
      return p && p.area && p.area.mode !== 'block' && Array.isArray(p.area.points) && p.area.points.length >= 21 ? p.area : null
    }
    return (state().project.regions ?? []).find((region) => region?.id === id) ?? null
  }

  /** `{ring, hole}` → 地址里的 `@k0` / `@k0h1`（写法与 `l4-hit/address` 一致） */
  function ringLabel(target) {
    const hole = target.hole === undefined || target.hole === null ? '' : `h${target.hole}`
    return `@k${Number.isInteger(target.ring) ? target.ring : 0}${hole}`
  }

  /** 某条环的节点数组（不存在 → null） */
  function ringPoints(host, target) {
    const ring = Number.isInteger(target.ring) ? target.ring : 0
    if (target.hole !== undefined && target.hole !== null) return host?.holes?.[ring]?.[target.hole] ?? null
    if (ring === 0) return host?.points ?? null
    return host?.pieces?.[ring - 1] ?? null
  }

  /** 环上的点数；环已不存在 → 0；宿主已不存在 → -1（提示文案要分开） */
  function ringNodeCount(project, id, target, kind = 'region') {
    const host =
      kind === 'poi'
        ? (project.pois ?? []).find((item) => item?.id === id)?.area ?? null
        : (project.regions ?? []).find((item) => item?.id === id) ?? null
    if (!host) return -1
    const points = ringPoints(host, target)
    return Array.isArray(points) ? nodeCount(points) : 0
  }

  /* ============================================================
   * 拾取：6px 内的角 / 最近环边上的投影
   * ============================================================ */

  /** 一块地上 6px 内最近的角（`{ring, hole, node, dist}`） */
  function nearestInRegion(region, screen) {
    const v = view()
    let best = null
    for (const ring of snapTargetsOf(region)) {
      const n = nodeCount(ring.points)
      for (let i = 0; i < n; i++) {
        const s = screenOfWorld(v, { x: ring.points[i * 7], y: ring.points[i * 7 + 1] })
        const dist = Math.hypot(s.x - screen.x, s.y - screen.y)
        if (dist <= NODE_RADIUS && (!best || dist < best.dist)) {
          best = { ring: ring.ring, hole: ring.hole, node: i, dist }
        }
      }
    }
    return best
  }

  /**
   * 全工程 6px 内最近的地块角（右键+Alt 删点用）。
   * 与 `node-edit` 里道路那半返回同一个形状（多一个 `id`），好按 `dist` 一起比。
   * @returns {{id:string, ring:number, hole:number|null, node:number, dist:number}|null}
   */
  function nearest(screen) {
    let best = null
    for (const region of state().project.regions ?? []) {
      if (!region || region.visible === false || region.locked === true) continue
      const cand = nearestInRegion(region, screen)
      if (cand && (!best || cand.dist < best.dist)) best = { kind: 'region', id: region.id, ...cand }
    }
    for (const poi of state().project.pois ?? []) {
      if (!poi || poi.visible === false || poi.locked === true) continue
      if (!poi.area || poi.area.mode === 'block' || !Array.isArray(poi.area.points) || poi.area.points.length < 21) continue
      const cand = nearestInRegion(poi.area, screen)
      if (cand && (!best || cand.dist < best.dist)) best = { kind: 'poi', id: poi.id, ...cand }
    }
    return best
  }

  /**
   * 光标到这块地**最近一条环边**上的投影（逐条环取全局最近的）。
   * @returns {{ring:number, hole:number|null, seg:number, t:number, dist:number}|null}
   */
  function projection(region, screen) {
    if (!region) return null
    const v = view()
    let best = null
    for (const ring of snapTargetsOf(region)) {
      const near = closestPoint(toScreenPoints(ring.points, v), screen.x, screen.y, { closed: true })
      if (!near) continue
      if (near.t <= 1e-3 || near.t >= 1 - 1e-3) continue // 落在角上：插点只会得到零长段
      if (!best || near.dist < best.dist) {
        best = { ring: ring.ring, hole: ring.hole, seg: near.from, t: near.t, dist: near.dist }
      }
    }
    return best
  }

  /* ============================================================
   * 三条动作
   * ============================================================ */

  /**
   * 删一个角 —— **这就是地块的「简化」**（D36：一次一个、不看误差）。
   * @param {{id:string, ring:number, hole:number|null, node:number}} target
   */
  function remove(target) {
    const kind = target?.kind === 'poi' ? 'poi' : 'region'
    const removeCmd = kind === 'poi' ? commands.removePoiAreaPoints : commands.removeRegionPoints
    if (typeof removeCmd !== 'function') return false
    const ringTarget = { ring: target.ring, hole: target.hole }
    const before = ringNodeCount(state().project, target.id, ringTarget, kind)
    const cmd = removeCmd(target.id, ringTarget, [target.node])
    const next = ctx.dispatch(cmd)
    if (!next) {
      setHint('简化没有变化')
      onOverlayChange()
      return false
    }
    const after = ringNodeCount(next, target.id, ringTarget, kind)
    const where = `${target.id}${ringLabel(ringTarget)}#n${target.node}`
    const tail =
      after < 0
        ? kind === 'poi'
          ? '（不足 3 点，已清除范围）'
          : '（不足 3 点，整块已删除）'
        : after === 0
          ? target.hole !== null
            ? '（洞不足 3 点，已填回）'
            : '（该独立块不足 3 点，已删除）'
          : `（${before} → ${after} 点）`
    const clampNote = cmd?.result?.clamped > 0 ? '，已钳制手柄防反转' : ''
    setHint(`已简化：删掉 ${where}${tail}${clampNote}`)
    onOverlayChange()
    return true
  }

  /**
   * 在最近的环边上插点（保形）。
   * @param {{x:number,y:number}} screen @param {{id:string, kind?:string}} entry
   * @param {{ring:number,hole:number|null,seg:number,t:number}|null} [preset] 菜单已算过的投影
   */
  function insert(screen, entry, preset) {
    const kind = entry?.kind === 'poi' ? 'poi' : 'region'
    const insertCmd = kind === 'poi' ? commands.insertPoiAreaPoint : commands.insertRegionPoint
    if (typeof insertCmd !== 'function') {
      setHint('插点不可用')
      onOverlayChange()
      return false
    }
    const proj = preset ?? projection(hostOf(entry?.id, kind), screen)
    if (!proj) {
      setHint('光标附近没有环边（或正落在角上，插点会得到零长段）')
      onOverlayChange()
      return false
    }
    const ringTarget = { ring: proj.ring, hole: proj.hole }
    const next = ctx.dispatch(insertCmd(entry.id, ringTarget, proj.seg, proj.t))
    setHint(
      next
        ? `已插点：${entry.id}${ringLabel(ringTarget)}s${proj.seg} t=${proj.t.toFixed(2)}`
        : '插点没有变化',
    )
    onOverlayChange()
    return !!next
  }

  /**
   * 右键菜单（地块与自定义 POI 范围版）：添加节点 / 简化。
   * @param {{x:number,y:number}} screen @param {{id:string, kind?:string}} entry
   * @returns {boolean} 是否弹了菜单
   */
  function menu(screen, entry) {
    if (!onRequestMenu) return false
    const kind = entry?.kind === 'poi' ? 'poi' : 'region'
    const host = hostOf(entry?.id, kind)
    if (!host) return false
    const proj = projection(host, screen)
    const near = nearestInRegion(host, screen)
    const items = []
    if (proj) {
      items.push({
        id: 'add-node',
        label: `添加节点（${ringLabel(proj)} t=${proj.t.toFixed(2)}）`,
        run: () => insert(screen, entry, proj),
      })
    }
    items.push({
      id: 'simplify',
      label: near ? `简化：删掉第 ${near.node} 点` : '简化：光标放在要删的点上',
      run: () => {
        if (!near) {
          setHint('简化：把光标放在要删的点上，6px 内')
          onOverlayChange()
          return
        }
        remove({ kind, id: entry.id, ring: near.ring, hole: near.hole, node: near.node })
      },
    })
    onRequestMenu({ screen, items })
    onOverlayChange()
    return true
  }

  return { nearest, remove, insert, menu }
}
