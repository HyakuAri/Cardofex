/**
 * l2-scene · 工具引导装饰件（`decorate.js` 的拆分件，守住单文件 ≤600 行）
 *
 * 管绘制/吸附/约束的瞬时引导覆盖层：吸附环、虚拟节点菱形、24 条 15° 射线、
 * 钢笔/地块草稿与圆模式预览。选区高亮与框选在 `decorate.js`（并由它统一对外转出）。
 *
 * 纯函数、零 DOM：只消费世界几何与 `View`，产出符合 `types.js` 契约的 `DrawItem[]`。
 */

import { arcToBezier } from '../l0-geom/arc.js'
import { getNode, nodeCount } from '../l0-model/nodes.js'

export const SELECT_COLOR = '#1B8DFF'
export const SELECT_SOFT = 'rgba(27,141,255,0.45)'
/** 地块草稿按住 `Alt`（差集）时的"将被减掉"色 */
export const CUT_COLOR = '#E5484D'
export const CUT_SOFT = 'rgba(229,72,77,0.55)'
/** E5-B8 / D45：地块"加"的草稿色 = 绿（红=减、绿=加，预览色就是操作承诺） */
export const ADD_COLOR = '#2E7D32'
export const ADD_SOFT = 'rgba(46,125,50,0.55)'
/** 框选"待选"色（松手前）：与吸附标记同色系，避免和已选中的蓝混淆 */
export const PENDING_COLOR = '#FF8A00'
export const PENDING_SOFT = 'rgba(255,138,0,0.45)'
export const BOX_COLOR = '#2F80ED'
export const BOX_FILL = 'rgba(47,128,237,0.08)'
export const WHITE = '#FFFFFF'

function style(over) {
  return {
    fill: 'none',
    stroke: 'none',
    width: 0,
    dash: null,
    opacity: 1,
    lineCap: 'round',
    lineJoin: 'round',
    fontSize: 17,
    fontFamily: 'system-ui, sans-serif',
    ...over,
  }
}

export function deco(key, kind, geometry, over) {
  return { key, kind, group: 'decorations', z: [1e6, 0, 0, 0, 0], geometry, style: style(over) }
}

export function circles(cx, cy, radius, segments = 16) {
  const points = []
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2
    const x = cx + Math.cos(a) * radius
    const y = cy + Math.sin(a) * radius
    points.push(x, y, 0, x, y, x, y)
  }
  return points
}

const nodeFrom = (p) => [p.x, p.y, 0, p.x, p.y, p.x, p.y]

/** 画单个节点的入/出手柄（角点 = 自身坐标时不画） */
export function drawNodeHandles(out, node, scale, key) {
  const sides = [
    { side: 'in', x: node.ix, y: node.iy },
    { side: 'out', x: node.ox, y: node.oy },
  ]
  for (const handle of sides) {
    const dist = Math.hypot(handle.x - node.x, handle.y - node.y) * scale
    if (dist < 0.5) continue
    out.push(
      deco(`deco:handle:${key}:${handle.side}`, 'casing', {
        type: 'bezier',
        points: [node.x, node.y, 0, node.x, node.y, node.x, node.y, handle.x, handle.y, 0, handle.x, handle.y, handle.x, handle.y],
        closed: false,
      }, { stroke: '#7AB8FF', width: 1.2, opacity: 0.9 }),
      deco(`deco:handle-dot:${key}:${handle.side}`, 'area', {
        type: 'polygon',
        points: circles(handle.x, handle.y, 4 / scale, 12),
        closed: true,
      }, { fill: WHITE, stroke: SELECT_COLOR, width: 1.5 }),
    )
  }
}

/**
 * 吸附标记：圆环 + 十字。`target` 是 `l4-tools/snap.js` 的输出。
 * @param {{x:number,y:number,type:string}} target @param {object} view
 * @param {{ghost?:boolean}} [options] `ghost` = 悬停预览（半透明）
 */
export function snapDecoration(target, view, options = {}) {
  if (!target) return []
  const scale = view.scale > 0 ? view.scale : 1
  if (target.type === 'virtual') {
    const opacity = options.ghost ? 0.75 : 1
    const arm = 12 / scale
    return [
      ...virtualDecoration(target, view, { opacity }),
      deco('deco:snap-x', 'casing', {
        type: 'bezier',
        points: [target.x - arm, target.y, 0, target.x - arm, target.y, target.x - arm, target.y, target.x + arm, target.y, 0, target.x + arm, target.y, target.x + arm, target.y],
        closed: false,
      }, { stroke: '#FF8A00', width: 1, opacity: opacity * 0.8, dash: [3, 3] }),
      deco('deco:snap-y', 'casing', {
        type: 'bezier',
        points: [target.x, target.y - arm, 0, target.x, target.y - arm, target.x, target.y - arm, target.x, target.y + arm, 0, target.x, target.y + arm, target.x, target.y + arm],
        closed: false,
      }, { stroke: '#FF8A00', width: 1, opacity: opacity * 0.8, dash: [3, 3] }),
    ]
  }
  const isSideAttach = target.side === 'L' || target.side === 'R'
  const px = isSideAttach && Number.isFinite(target.visualX) ? target.visualX : target.x
  const py = isSideAttach && Number.isFinite(target.visualY) ? target.visualY : target.y
  const radius = (target.type === 'node' ? 9 : 7) / scale
  const color = target.type === 'start' ? '#2F80ED' : isSideAttach ? '#00B8D9' : '#FF8A00'
  const opacity = options.ghost ? 0.65 : 1
  const arm = 12 / scale
  const items = [
    deco('deco:snap', 'area', {
      type: 'polygon',
      points: circles(px, py, radius, 20),
      closed: true,
    }, { fill: 'none', stroke: color, width: 2, opacity }),
    deco('deco:snap-x', 'casing', {
      type: 'bezier',
      points: [px - arm, py, 0, px - arm, py, px - arm, py, px + arm, py, 0, px + arm, py, px + arm, py],
      closed: false,
    }, { stroke: color, width: 1, opacity: opacity * 0.8, dash: [3, 3] }),
    deco('deco:snap-y', 'casing', {
      type: 'bezier',
      points: [px, py - arm, 0, px, py - arm, px, py - arm, px, py + arm, 0, px, py + arm, px, py + arm],
      closed: false,
    }, { stroke: color, width: 1, opacity: opacity * 0.8, dash: [3, 3] }),
  ]
  if (isSideAttach && Number.isFinite(target.centerX) && Number.isFinite(target.centerY)) {
    items.push(
      deco('deco:snap-tether', 'casing', {
        type: 'bezier',
        points: [target.centerX, target.centerY, 0, target.centerX, target.centerY, target.centerX, target.centerY, px, py, 0, px, py, px, py],
        closed: false,
      }, { stroke: color, width: 1.2, opacity: opacity * 0.75, dash: [3, 3] }),
    )
  }
  return items
}

/**
 * 虚拟节点标记（§6.8 悬停才显示）：菱形，与真实节点（实心圆）区分。
 * @param {{x:number,y:number}} point @param {object} view
 */
export function virtualDecoration(point, view, options = {}) {
  if (!point) return []
  const scale = view.scale > 0 ? view.scale : 1
  const r = (options.radius ?? 6.5) / scale
  const diamond = []
  for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    const x = point.x + dx * r
    const y = point.y + dy * r
    diamond.push(x, y, 0, x, y, x, y)
  }
  return [
    deco(options.key ?? 'deco:virtual', 'area', { type: 'polygon', points: diamond, closed: true }, {
      fill: options.fill ?? 'rgba(255,138,0,0.28)',
      stroke: options.stroke ?? '#FF8A00',
      width: options.width ?? 1.8,
      opacity: options.opacity ?? 1,
    }),
  ]
}

/**
 * 24 条 15° 射线（`Ctrl` = 方向固定时的可视化；钢笔与选择工具拖节点共用）。
 * @param {{origin:{x:number,y:number}, length:number, highlightAngle?:number|null}|null} rays
 * @param {object} view
 */
export function rayFanDecorations(rays, view) {
  void view
  const items = []
  if (!rays?.origin || !Number.isFinite(rays.length) || rays.length <= 0) return items
  const { origin, length } = rays
  const base = Number.isFinite(rays.baseAngle) ? rays.baseAngle : 0
  const highlight = Number.isFinite(rays.highlightAngle) ? rays.highlightAngle : null
  for (let i = 0; i < 24; i++) {
    const angle = base + (i * Math.PI) / 12
    const x = origin.x + Math.cos(angle) * length
    const y = origin.y + Math.sin(angle) * length
    const on =
      highlight !== null &&
      Math.abs(Math.atan2(Math.sin(angle - highlight), Math.cos(angle - highlight))) < Math.PI / 24
    items.push(
      deco(
        `deco:ray:${i}`,
        'casing',
        {
          type: 'bezier',
          points: [
            origin.x, origin.y, 0, origin.x, origin.y, origin.x, origin.y,
            x, y, 0, x, y, x, y,
          ],
          closed: false,
        },
        on
          ? { stroke: '#FF8A00', width: 1.8, opacity: 0.95 }
          : { stroke: 'rgba(255,138,0,0.55)', width: 1, opacity: 0.85, dash: [4, 6] },
      ),
    )
  }
  return items
}

/**
 * 草稿装饰（钢笔与地块共用）。
 * @param {object} draft @param {object} view
 */
export function draftDecorations(draft, view) {
  const items = []
  const points = Array.isArray(draft?.points) ? draft.points : []
  if (!points.length && !draft?.snap && !draft?.circle) return items
  const scale = view.scale > 0 ? view.scale : 1
  const hidePath = draft.hideDraftPath === true
  const tone = draft.tone === 'cut' ? CUT_COLOR : draft.tone === 'add' ? ADD_COLOR : SELECT_COLOR
  const toneSoft = draft.tone === 'cut' ? CUT_SOFT : draft.tone === 'add' ? ADD_SOFT : SELECT_SOFT

  items.push(...rayFanDecorations(draft?.rays, view))

  if (draft.fill && nodeCount(points) >= 3) {
    items.push(
      deco('deco:draft-fill', 'area', {
        type: 'bezier',
        points: points.slice(0, nodeCount(points) * 7),
        closed: true,
      }, { fill: draft.fill.color, stroke: 'none', width: 0, opacity: draft.fill.opacity ?? 0.25 }),
    )
  }

  const path = draft.cursor && !hidePath ? [...points, ...nodeFrom(draft.cursor)] : points
  if (nodeCount(path) >= 2) {
    items.push(
      deco('deco:draft', 'casing', { type: 'bezier', points: path, closed: false }, {
        stroke: tone,
        width: 7,
        opacity: 0.55,
      }),
    )
  }

  if (draft.closeRing && nodeCount(points) >= 3) {
    const first = getNode(points, 0)
    const last = getNode(points, nodeCount(points) - 1)
    items.push(
      deco('deco:draft-close', 'casing', {
        type: 'bezier',
        points: [
          last.x, last.y, 0, last.ox, last.oy, last.ox, last.oy,
          first.x, first.y, 0, first.ix, first.iy, first.ix, first.iy,
        ],
        closed: false,
      }, { stroke: toneSoft, width: 4, dash: [6, 4], opacity: 0.9 }),
    )
  }

  for (let i = 0; i < nodeCount(points); i++) {
    const node = getNode(points, i)
    items.push(
      deco(`deco:draft-point:${i}`, 'area', {
        type: 'polygon',
        points: circles(node.x, node.y, 4 / scale, 12),
        closed: true,
      }, { fill: WHITE, stroke: SELECT_COLOR, width: 1.5 }),
    )
  }

  if (!hidePath && Number.isInteger(draft.activeHandleIndex)) {
    const node = getNode(points, draft.activeHandleIndex)
    if (node) drawNodeHandles(items, node, scale, `draft:${draft.activeHandleIndex}`)
  }

  if (draft.snap) {
    if (draft.snap.kind === 'virtual') {
      items.push(...virtualDecoration(draft.snap, view))
    } else {
      const isSide = draft.snap.side === 'L' || draft.snap.side === 'R'
      const sx = isSide && Number.isFinite(draft.snap.visualX) ? draft.snap.visualX : draft.snap.x
      const sy = isSide && Number.isFinite(draft.snap.visualY) ? draft.snap.visualY : draft.snap.y
      const color = isSide ? '#00B8D9' : '#FF8A00'
      const size = 9 / scale
      items.push(
        deco('deco:snap', 'area', {
          type: 'polygon',
          points: circles(sx, sy, size, 16),
          closed: true,
        }, { fill: 'none', stroke: color, width: 2 }),
      )
      if (isSide && Number.isFinite(draft.snap.centerX) && Number.isFinite(draft.snap.centerY)) {
        items.push(
          deco('deco:snap-tether', 'casing', {
            type: 'bezier',
            points: [draft.snap.centerX, draft.snap.centerY, 0, draft.snap.centerX, draft.snap.centerY, draft.snap.centerX, draft.snap.centerY, sx, sy, 0, sx, sy, sx, sy],
            closed: false,
          }, { stroke: color, width: 1.2, opacity: 0.8, dash: [3, 3] }),
        )
      }
    }
  }

  if (draft.circle) {
    const circle = draft.circle
    const color = circle.valid === false ? '#E5484D' : SELECT_COLOR
    items.push(
      deco('deco:circle-hint', 'area', {
        type: 'polygon',
        points: circles(circle.center.x, circle.center.y, circle.radius, 48),
        closed: true,
      }, { fill: 'none', stroke: '#B9BEC4', width: 0.8, dash: [4, 4] }),
    )
    if (Number.isFinite(circle.startAngle) && Number.isFinite(circle.sweep) && Math.abs(circle.sweep) > 1e-6) {
      const arc = arcToBezier(circle.center, circle.radius, circle.startAngle, circle.startAngle + circle.sweep)
      if (arc.length >= 2 * 7) {
        items.push(
          deco('deco:circle-arc', 'casing', { type: 'bezier', points: arc, closed: false }, {
            stroke: color,
            width: 8,
            opacity: 0.55,
          }),
        )
      }
    }
    const start = {
      x: circle.center.x + Math.cos(circle.startAngle) * circle.radius,
      y: circle.center.y + Math.sin(circle.startAngle) * circle.radius,
    }
    items.push(
      deco('deco:circle-radius', 'casing', {
        type: 'bezier',
        points: [circle.center.x, circle.center.y, 0, circle.center.x, circle.center.y, circle.center.x, circle.center.y, start.x, start.y, 0, start.x, start.y, start.x, start.y],
        closed: false,
      }, { stroke: color, width: 1, dash: [3, 3] }),
    )
  }
  return items
}
