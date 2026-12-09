/**
 * l4-tools · 钢笔**草稿栈**（从 `pen.js` 拆出，守住单文件 ≤600 行）
 *
 * 草稿是一个**纯栈**（§10.3）：只有 `push`（放点）与 `pop`（退一步），不支持删中间点；
 * 草稿**不进历史**，所以不需要旁路代码。落库只在 `Enter` 时发一条 `commitDraft` 命令。
 *
 * 支持：
 * - 多样式绘制与续绘：每条新段可独立记录当时的 `{ category, style, lanes, oneway, level, structure }`，
 *   提交时自动按与基底的差异归并成 `styleRanges` 与 `spans`；
 * - 分离路侧边吸附（D12.6）：在 `snaps[i]` 保留 `side: 'L'|'R'`，侧边连接绝不触发端点合并。
 */

import { makeNode, nodeCount, reverseNodes } from '../l0-model/nodes.js'
import { DEFAULT_ROAD_CATEGORY, defaultLanes, defaultStyle } from '../l0-model/catalog.js'
import { coalesceSegments } from '../l5-commands/ranges.js'

const defaultStyleRoad = defaultStyle(DEFAULT_ROAD_CATEGORY)
const defaultLanesRoad = defaultLanes(DEFAULT_ROAD_CATEGORY)

function samePoint(a, b) {
  return Math.abs(a.x - b.x) <= 1e-6 && Math.abs(a.y - b.y) <= 1e-6
}

function flipOneway(ow) {
  if (ow === 'yes') return '-1'
  if (ow === '-1') return 'yes'
  return 'no'
}

/** 全新草稿（还没放点）。 */
export function emptyDraft() {
  return {
    points: [],
    snaps: [],
    segSpecs: [],
    roadId: null,
    mode: 'new',
    closed: false,
    locked: false,
    mergeTarget: null,
    baseCount: 0,
    anchor: null,
    source: null,
    reversed: false,
    sourceNodeCount: 0,
  }
}

/**
 * 续绘草稿：整条路的拷贝，点起点时先反转（§10.8）。
 * @param {object} road @param {number} node 被点中的端点下标（0 或 n-1）
 */
export function startContinueDraft(road, node) {
  const reversed = node === 0
  const points = reversed ? reverseNodes(road.points, []).points : road.points.slice()
  return {
    points,
    snaps: new Array(nodeCount(points)).fill(null),
    segSpecs: [],
    roadId: road.id,
    mode: 'continue',
    closed: false,
    locked: false,
    mergeTarget: null,
    baseCount: nodeCount(points),
    source: road,
    reversed,
    sourceNodeCount: nodeCount(road.points),
    anchor: { road: road.id, node },
  }
}

/**
 * 放一个点（就地改草稿）。`handles` 存在时是曲线点（C1），否则是角点。
 * 吸回起点 → `closed = true` 且**锁定**（C6）。
 * @param {object} [segSpec] 当前钢笔绘制参数（仅当新加了线段时记录）
 * @returns {string} 给状态栏的提示
 */
export function pushPoint(draft, project, world, snapInfo, handles, segSpec = null) {
  const prevNodes = nodeCount(draft.points)
  const node = makeNode(world.x, world.y, 0)
  if (handles) {
    node[3] = handles.in.x
    node[4] = handles.in.y
    node[5] = handles.out.x
    node[6] = handles.out.y
  }
  draft.points.push(...node)
  if (prevNodes >= 1) draft.segSpecs.push(segSpec ? { ...segSpec, style: { ...segSpec.style }, lanes: { ...segSpec.lanes } } : null)
  draft.snaps.push(
    snapInfo
      ? {
          type: snapInfo.type,
          road: snapInfo.road,
          node: snapInfo.node,
          segment: snapInfo.segment,
          t: snapInfo.t,
          side: snapInfo.side === 'L' || snapInfo.side === 'R' ? snapInfo.side : null,
          members: Array.isArray(snapInfo.members) ? snapInfo.members.map((m) => ({ ...m })) : undefined,
        }
      : null,
  )
  // 只有**最新一点**落在别人的中线端点（非侧边车行道连接）上才算"合并"，后续再点时解除
  let mergeTarget = null
  const isSide = snapInfo?.side === 'L' || snapInfo?.side === 'R'
  if (snapInfo?.type === 'node' && !isSide) {
    const road = (project.roads ?? []).find((item) => item?.id === snapInfo.road)
    if (road && !road.closed && (snapInfo.node === 0 || snapInfo.node === nodeCount(road.points) - 1)) mergeTarget = snapInfo.road
  }
  draft.mergeTarget = mergeTarget
  if (snapInfo?.type === 'start') {
    draft.closed = true
    draft.locked = true
    return '已回到起点（草稿已锁定：Enter 提交 / 右键退一步退出闭合）'
  }
  if (isSide) return `吸附到 ${snapInfo.road} ${snapInfo.side === 'L' ? '左' : '右'}侧车行道`
  if (snapInfo?.type === 'virtual') return '吸附到虚拟交点'
  if (snapInfo?.type === 'node') return `吸附到 ${snapInfo.road}#n${snapInfo.node}`
  if (snapInfo?.type === 'segment') return `吸附到 ${snapInfo.road} 的线段`
  return `放点 ${nodeCount(draft.points)}`
}

/**
 * 退一步（就地改草稿）。C6：锁定时先解锁再退。
 * @returns {{draft: object|null, hint: string}}
 */
export function popPoint(draft) {
  if (!draft) return { draft: null, hint: '' }
  if (draft.locked) {
    draft.locked = false
    draft.closed = false
  }
  const base = draft.baseCount ?? 0
  if (nodeCount(draft.points) <= base) return { draft: null, hint: '草稿已退出（没有点了）' }
  draft.points.splice((nodeCount(draft.points) - 1) * 7, 7)
  draft.snaps.pop()
  if (draft.segSpecs?.length) draft.segSpecs.pop()
  draft.closed = false
  draft.mergeTarget = null
  if (nodeCount(draft.points) <= base) return { draft: null, hint: '草稿已退出（没有点了）' }
  return { draft, hint: '退一步' }
}

function diffSpecStyle(spec, base) {
  if (!spec) return null
  const out = {}
  if (spec.category && spec.category !== base.category) out.category = spec.category
  if (spec.style?.fill && spec.style.fill !== base.style.fill) out.fill = spec.style.fill
  if (spec.style?.stroke && spec.style.stroke !== base.style.stroke) out.stroke = spec.style.stroke
  if (Number.isFinite(spec.style?.width) && Math.abs(spec.style.width - base.style.width) > 1e-9) out.width = spec.style.width
  if (Number.isFinite(spec.style?.step) && Math.abs(spec.style.step - base.style.step) > 1e-9) out.step = spec.style.step
  const ow = spec.oneway ?? 'no'
  if (ow !== (base.oneway ?? 'no')) out.oneway = ow
  if (spec.lanes) {
    const lanes = {}
    if (spec.lanes.count !== base.lanes.count) lanes.count = spec.lanes.count
    if (Boolean(spec.lanes.divided) !== Boolean(base.lanes.divided)) lanes.divided = Boolean(spec.lanes.divided)
    if (Math.abs((spec.lanes.separator ?? 0) - (base.lanes.separator ?? 0)) > 1e-9) lanes.separator = spec.lanes.separator ?? 0
    if (spec.lanes.left && spec.lanes.left !== base.lanes.left) lanes.left = spec.lanes.left
    if (spec.lanes.right && spec.lanes.right !== base.lanes.right) lanes.right = spec.lanes.right
    if (Object.keys(lanes).length) out.lanes = lanes
  }
  return Object.keys(out).length ? out : null
}

function stylePayload(source) {
  return {
    style: source?.style ? { ...source.style } : { ...defaultStyleRoad },
    lanes: source?.lanes ? { ...source.lanes } : { ...defaultLanesRoad },
    category: source?.category ?? DEFAULT_ROAD_CATEGORY,
    level: source?.level ?? 0,
    structure: source?.structure ?? 'ground',
    oneway: source?.oneway ?? 'no',
    drivingSide: source?.drivingSide ?? 'right',
    name: source?.name ?? '',
    nameCustom: source?.nameCustom === true,
    properties: source?.properties ?? {},
    spans: source?.spans ?? [],
    styleRanges: source?.styleRanges ?? [],
  }
}

/**
 * 由草稿生成 `commitDraft` 的载荷（不 dispatch）。
 * @param {object} draft
 * @param {object|null} [activeSpec] 当前钢笔参数（新建草稿兜底用）
 */
export function buildCommitPayload(draft, activeSpec = null) {
  if (!draft) return { ok: false, hint: '没有草稿' }
  let points = draft.points.slice()
  let snaps = draft.snaps.slice()
  let closed = !!draft.closed
  if (draft.mode === 'continue' && nodeCount(points) === (draft.baseCount ?? 0)) {
    return { ok: false, hint: '续绘没有加点（不产生命令）' }
  }
  const n = nodeCount(points)
  if (n >= 2) {
    const first = { x: points[0], y: points[1] }
    const last = { x: points[(n - 1) * 7], y: points[(n - 1) * 7 + 1] }
    if (samePoint(first, last)) {
      points = points.slice(0, (n - 1) * 7)
      snaps = snaps.slice(0, n - 1)
      closed = true
    }
  }
  const count = nodeCount(points)
  if (count < 2 || (closed && count < 3)) {
    return { ok: false, hint: closed ? '闭合至少要 3 个点' : '至少 2 个点才能提交' }
  }

  const segSpecs = Array.isArray(draft.segSpecs) ? draft.segSpecs : []
  const isContinue = draft.mode === 'continue' && draft.source
  const baseSource = isContinue
    ? {
        ...stylePayload(draft.source),
        oneway: draft.reversed ? flipOneway(draft.source.oneway ?? 'no') : (draft.source.oneway ?? 'no'),
      }
    : stylePayload(segSpecs.find(Boolean) ?? activeSpec ?? draft.source)

  // 将新增段中与基底不同的样式/层级聚合成 extraStyleRanges / extraSpans
  const segStart = isContinue ? Math.max(0, (draft.baseCount ?? 1) - 1) : 0
  const totalSegs = closed ? count : count - 1
  const styleSlots = new Array(totalSegs).fill(null)
  const spanSlots = new Array(totalSegs).fill(null)
  for (let i = 0; i < segSpecs.length; i++) {
    const segIdx = segStart + i
    if (segIdx >= totalSegs) break
    const spec = segSpecs[i]
    if (!spec) continue
    const diff = diffSpecStyle(spec, baseSource)
    if (diff) styleSlots[segIdx] = { style: diff }
    const lv = Number.isFinite(spec.level) ? Math.trunc(spec.level) : 0
    const kd = ['ground', 'bridge', 'tunnel'].includes(spec.structure) ? spec.structure : lv > 0 ? 'bridge' : lv < 0 ? 'tunnel' : 'ground'
    if (lv !== (baseSource.level ?? 0) || kd !== (baseSource.structure ?? 'ground')) {
      spanSlots[segIdx] = { kind: kd, level: lv }
    }
  }
  const extraStyleRanges = coalesceSegments(styleSlots)
  const extraSpans = coalesceSegments(spanSlots)

  return {
    ok: true,
    closed,
    payload: {
      points,
      closed,
      roadId: isContinue ? draft.roadId : null,
      targetRoad: closed ? null : draft.mergeTarget,
      snaps,
      reversed: draft.reversed === true,
      sourceNodeCount: draft.sourceNodeCount ?? 0,
      ...baseSource,
      extraStyleRanges,
      extraSpans,
    },
  }
}

/**
 * C5 / D53.1：画 360° → 独立新环的载荷（起点与原路/直路端点写 junction）。
 */
export function ringPayload(draft, ring, snaps, activeSpec = null) {
  return {
    points: ring,
    closed: true,
    roadId: null,
    targetRoad: null,
    snaps,
    reversed: false,
    sourceNodeCount: 0,
    ...stylePayload(draft?.source ?? activeSpec),
  }
}
