/**
 * road-lab · 生成部分（九宫格地图数据）
 *
 * 与 `make-road-lab.mjs`（断言 + CLI）拆开，是为了守住"单文件 ≤600 行"：
 * 生成和断言各自够长，合在一起 600+ 行。
 *
 * 布局（10×10 km，九宫格，每格一个主题）：
 * ```
 * ┌──────────┬──────────┬──────────┐
 * │ A 直线   │ B 曲线   │ C 弧线   │
 * ├──────────┼──────────┼──────────┤
 * │ D 交汇   │ E 断面   │ F 立交   │
 * ├──────────┼──────────┼──────────┤
 * │ G 分支   │ H 端点   │ I 混合   │
 * └──────────┴──────────┴──────────┘
 * ```
 * 生成是**确定性**的（没有随机数），同参数必得同数据 —— 否则断言与性能数字都不可比。
 */

/** 地图边长（km）；第 8 章：10×10 */
export const LAB_SIZE = 10
/** 九宫格每格边长 */
export const CELL = LAB_SIZE / 3
/** 四段三次贝塞尔拟合圆的控制点系数（标准值） */
const KAPPA = 0.5522847498307936

/** C 区几何（生成与断言共用同一份系数，避免"改了生成忘了改断言"） */
export const C_SEMI = { x: 0.9, y: 1.7, r: 0.6 }
export const C_RING = { x: 2.45, y: 1.7, r: 0.4, arm: 0.45 }

/** I 区填充路数：让全图恰好 200 条（第 8 章 I 区"全图 200 条"） */
export const I_FILLERS = 161

/* ============================================================
 * 节点工具（stride 7：x,y,z,ix,iy,ox,oy）
 * ============================================================ */

function round6(v) {
  const r = Math.round((v + Number.EPSILON) * 1e6) / 1e6
  return r === 0 ? 0 : r
}

/** 角点：两侧手柄 = 自身坐标（直线） */
export function corner(x, y, z = 0) {
  return { x, y, z, ix: x, iy: y, ox: x, oy: y }
}

/**
 * 平滑点串：每节点切线取前后节点方向，手柄长度 = tension × 邻距/2。
 * 这就是"点击拖动建平滑点"落库后的数据形态（第 2.4 节 A2），只是由生成器直接算出来。
 */
function smoothPath(pts, tension = 0.6) {
  const n = pts.length
  return pts.map((p, i) => {
    const prev = pts[Math.max(0, i - 1)]
    const next = pts[Math.min(n - 1, i + 1)]
    const tx = next[0] - prev[0]
    const ty = next[1] - prev[1]
    const len = Math.hypot(tx, ty) || 1
    const h = (tension * len) / 2
    const ux = (tx / len) * h
    const uy = (ty / len) * h
    const x = p[0]
    const y = p[1]
    return { x, y, z: p[2] ?? 0, ix: round6(x - ux), iy: round6(y - uy), ox: round6(x + ux), oy: round6(y + uy) }
  })
}

/**
 * 圆弧上的节点链（含切线手柄）：θ 从 startDeg 走到 endDeg，分 segments 段。
 * 手柄长度 = KAPPA × r × 每段圆心角/90°。
 */
function arcPath(cx, cy, r, startDeg, endDeg, segments = 2, z = 0) {
  const out = []
  for (let i = 0; i <= segments; i++) {
    const deg = startDeg + ((endDeg - startDeg) * i) / segments
    const th = (deg * Math.PI) / 180
    const x = cx + r * Math.cos(th)
    const y = cy + r * Math.sin(th)
    const tx = -Math.sin(th) // 切线方向（θ 增大方向；y 向下坐标系）
    const ty = Math.cos(th)
    const h = KAPPA * r * (Math.abs(endDeg - startDeg) / 90 / segments)
    out.push({
      x: round6(x),
      y: round6(y),
      z,
      ix: round6(x - tx * h),
      iy: round6(y - ty * h),
      ox: round6(x + tx * h),
      oy: round6(y + ty * h),
    })
  }
  return out
}

/** 节点数组 -> stride 7 扁平数组 */
function flatten(nodes) {
  const out = []
  for (const nd of nodes) {
    out.push(round6(nd.x), round6(nd.y), round6(nd.z ?? 0), round6(nd.ix), round6(nd.iy), round6(nd.ox), round6(nd.oy))
  }
  return out
}

/* ============================================================
 * 道路工厂
 * ============================================================ */

/**
 * 单条车道的缺省宽度（= 存档里的 `style.width`，决策 D12：**单车道宽**，不是总宽）。
 * 只在不显式传 `width` 时兜底；总宽永远由 `count × width + separator` 派生。
 */
const PALETTE = {
  expressway: { fill: '#F9D6A4', stroke: '#EFB577', width: 16 },
  primary: { fill: '#FBEDC0', stroke: '#F7CF91', width: 12 },
  secondary: { fill: '#FFFFFF', stroke: '#BBC3BF', width: 8 },
  branch: { fill: '#FFFFFF', stroke: '#BBC3BF', width: 4 },
}

/** 缺省车道：一条带子、不分离、无隔离带（与 `l0-model/normalize` 的 DEFAULT_LANES 一致） */
const SINGLE = Object.freeze({ count: 1, divided: false, separator: 0 })

function makeRoad({
  id,
  nodes,
  category = 'secondary',
  width,
  step,
  lanes = null,
  z = 0,
  closed = false,
  spans = [],
  level = 0,
  structure = 'ground',
  name = '',
  nameCustom = false,
}) {
  const base = PALETTE[category] ?? PALETTE.secondary
  const lane = lanes ?? { ...SINGLE }
  const laneWidth = width ?? base.width
  return {
    id,
    points: flatten(nodes),
    closed,
    z,
    category,
    // 决策 D12：style.width = **第一条车道**宽，style.step = 每多一条车道的增量。
    // lab 的默认是"等宽"（step = width），总宽仍等于 count × width，与改动前的几何完全一致。
    lanes: { count: lane.count, divided: lane.divided, separator: lane.separator },
    attach: { start: null, end: null },
    style: {
      width: laneWidth,
      step: step ?? laneWidth,
      fill: base.fill,
      stroke: base.stroke,
    },
    styleRanges: [],
    spans,
    level,
    structure,
    oneway: 'no',
    drivingSide: 'right',
    properties: { lab: true },
    visible: true,
    locked: false,
    name,
    nameCustom,
  }
}

/* ============================================================
 * 九宫格：每格一个主题
 * ============================================================ */

/** 格原点（col, row 从 0 开始，row 0 在上） */
function cell(col, row) {
  return { ox: col * CELL, oy: row * CELL }
}

/** A 直线：3 条直线，宽 4 / 8 / 16 m */
function zoneA() {
  const { ox, oy } = cell(0, 0)
  return [
    [4, 'branch'],
    [8, 'secondary'],
    [16, 'expressway'],
  ].map(([w, category], i) =>
    makeRoad({
      id: `labA_${w}`,
      category,
      width: w,
      nodes: [corner(ox + 0.35, oy + 0.95 + i * 0.8), corner(ox + 2.95, oy + 0.95 + i * 0.8)],
      name: `A 直线 ${w}m`,
      nameCustom: true,
    }),
  )
}

/** B 曲线：S 形贝塞尔（4 节点双手柄） */
function zoneB() {
  const { ox, oy } = cell(1, 0)
  const pts = [
    [ox + 0.35, oy + 1.95],
    [ox + 1.15, oy + 1.05],
    [ox + 2.15, oy + 2.45],
    [ox + 2.95, oy + 1.55],
  ]
  return [makeRoad({ id: 'labB_s', width: 8, nodes: smoothPath(pts, 0.9), name: 'B S 形', nameCustom: true })]
}

/** C 弧线：半圆弧（2 段）+ 环岛（整圆 + 4 接入） */
function zoneC() {
  const { ox, oy } = cell(2, 0)
  const roads = []

  roads.push(
    makeRoad({
      id: 'labC_semicircle',
      width: 8,
      nodes: arcPath(ox + C_SEMI.x, oy + C_SEMI.y, C_SEMI.r, -90, 90, 2),
      name: 'C 半圆',
      nameCustom: true,
    }),
  )

  const cx = ox + C_RING.x
  const cy = oy + C_RING.y
  const r = C_RING.r
  const ringNodes = arcPath(cx, cy, r, 0, 360, 4).slice(0, 4)
  roads.push(
    makeRoad({
      id: 'labC_ring',
      width: 8,
      nodes: ringNodes,
      closed: true,
      name: 'C 环岛',
      nameCustom: true,
    }),
  )

  // 4 条接入：各自与环岛共享 1 个节点（坐标逐位相同，容差 1e-6 = 1mm）
  for (const [tag, dx, dy] of [
    ['e', 1, 0],
    ['s', 0, 1],
    ['w', -1, 0],
    ['n', 0, -1],
  ]) {
    const tx = cx + dx * r
    const ty = cy + dy * r
    const shared = ringNodes.find((nd) => Math.abs(nd.x - tx) < 1e-6 && Math.abs(nd.y - ty) < 1e-6)
    if (!shared) throw new Error(`[road-lab] 环岛接入 ${tag} 找不到共享节点 (${tx},${ty})`)
    roads.push(
      makeRoad({
        id: `labC_arm_${tag}`,
        width: 8,
        // 外端在 r+arm 处（留在本格内），内端就是环岛节点本身
        nodes: [corner(cx + dx * (r + C_RING.arm), cy + dy * (r + C_RING.arm)), shared],
      }),
    )
  }
  return roads
}

/** D 交汇：十字 / T 型 / 45° 斜交 / Y 型（每对道路共享节点数 = 1） */
function zoneD() {
  const { ox, oy } = cell(0, 1)
  const roads = []

  const x1 = ox + 0.7
  const y1 = oy + 0.75
  roads.push(
    makeRoad({ id: 'labD_cross_h', width: 8, nodes: [corner(x1 - 0.55, y1), corner(x1, y1), corner(x1 + 0.55, y1)] }),
    makeRoad({ id: 'labD_cross_v', width: 8, nodes: [corner(x1, y1 - 0.55), corner(x1, y1), corner(x1, y1 + 0.55)] }),
  )

  const x2 = ox + 2.15
  const y2 = oy + 0.75
  roads.push(
    makeRoad({ id: 'labD_t_bar', width: 8, nodes: [corner(x2 - 0.6, y2), corner(x2, y2), corner(x2 + 0.6, y2)] }),
    makeRoad({ id: 'labD_t_stem', width: 8, nodes: [corner(x2, y2 + 0.6), corner(x2, y2)] }),
  )

  const x3 = ox + 0.75
  const y3 = oy + 2.35
  roads.push(
    makeRoad({ id: 'labD_diag_h', width: 8, nodes: [corner(x3 - 0.6, y3), corner(x3, y3), corner(x3 + 0.6, y3)] }),
    makeRoad({
      id: 'labD_diag_d',
      width: 8,
      nodes: [corner(x3 - 0.42, y3 + 0.42), corner(x3, y3), corner(x3 + 0.42, y3 - 0.42)],
    }),
  )

  const x4 = ox + 2.15
  const y4 = oy + 2.35
  roads.push(
    makeRoad({ id: 'labD_y_l', width: 8, nodes: [corner(x4 - 0.7, y4 + 0.5), corner(x4, y4)] }),
    makeRoad({ id: 'labD_y_r', width: 8, nodes: [corner(x4 + 0.7, y4 + 0.5), corner(x4, y4)] }),
    makeRoad({ id: 'labD_y_u', width: 8, nodes: [corner(x4, y4 - 0.7), corner(x4, y4)] }),
  )

  return roads
}

/**
 * E 车道：5 种车道组合（决策 D12 取代了 D2 的 profile/band）。
 *
 * 覆盖：单行道 / 双向单车道不分隔 / 双向 4 车道带隔离带 / 双向 6 车道 / **奇数 3 车道（2+1）**。
 * 每条都只存「单车道宽 + 车道数 + 是否分离 + 隔离带」，总宽是派生量。
 */
function zoneE() {
  const { ox, oy } = cell(1, 1)
  /** [id, category, 单车道宽, lanes] */
  const specs = [
    ['labE_oneway', 'branch', 4.0, { count: 1, divided: false, separator: 0 }],
    ['labE_2lane', 'secondary', 4.0, { count: 2, divided: false, separator: 0 }],
    ['labE_4lane', 'primary', 2.5, { count: 4, divided: true, separator: 2 }],
    ['labE_6lane', 'expressway', 3.25, { count: 6, divided: true, separator: 3 }],
    ['labE_odd', 'tertiary', 3.0, { count: 3, divided: true, separator: 2 }],
  ]
  return specs.map(([id, category, width, lanes], i) =>
    makeRoad({
      id,
      category,
      width,
      lanes,
      nodes: [corner(ox + 0.3, oy + 0.5 + i * 0.58), corner(ox + 3.0, oy + 0.5 + i * 0.58)],
      name: `E ${lanes.count}道${lanes.divided ? '/分离' : ''}`,
      nameCustom: true,
    }),
  )
}

/** F 立交：桥跨地面（z=+5m）/ 隧道穿地面（z=−5m） */
function zoneF() {
  const { ox, oy } = cell(2, 1)
  const ground = makeRoad({
    id: 'labF_ground',
    width: 8,
    nodes: [corner(ox + 0.3, oy + 1.6), corner(ox + 3.0, oy + 1.6)],
  })
  const bridge = makeRoad({
    id: 'labF_bridge',
    category: 'primary',
    width: 12,
    z: 0.005,
    level: 1,
    structure: 'bridge',
    nodes: [corner(ox + 1.0, oy + 0.3, 0.005), corner(ox + 1.0, oy + 2.9, 0.005)],
    spans: [{ from: 0, to: 1, kind: 'bridge', level: 1 }],
    name: 'F 桥 +5m',
    nameCustom: true,
  })
  const tunnel = makeRoad({
    id: 'labF_tunnel',
    category: 'primary',
    width: 12,
    z: -0.005,
    level: -1,
    structure: 'tunnel',
    nodes: [corner(ox + 2.35, oy + 0.3, -0.005), corner(ox + 2.35, oy + 2.9, -0.005)],
    spans: [{ from: 0, to: 1, kind: 'tunnel', level: -1 }],
    name: 'F 隧道 −5m',
    nameCustom: true,
  })
  return [ground, bridge, tunnel]
}

/** G 分支：匝道 30° 分出 + 切向并入（匝道**配色跟随主路**，不是支路白） */
function zoneG() {
  const { ox, oy } = cell(0, 2)
  const start = { x: ox + 0.35, y: oy + 2.75 }
  const split = { x: ox + 1.55, y: oy + 1.55 }
  const end = { x: ox + 3.0, y: oy + 0.45 }

  // 主路用快速路配色；匝道同 category（= 同 fill/stroke），只是更窄
  const main = makeRoad({
    id: 'labG_main',
    category: 'expressway',
    width: 16,
    nodes: [corner(start.x, start.y), corner(split.x, split.y), corner(end.x, end.y)],
    name: 'G 主路',
    nameCustom: true,
  })

  // 分流方向 = 主路在分岔点之后的方向，绕 30°
  const dx = end.x - split.x
  const dy = end.y - split.y
  const len = Math.hypot(dx, dy)
  const rad = (30 * Math.PI) / 180
  const rx = (dx / len) * Math.cos(rad) - (dy / len) * Math.sin(rad)
  const ry = (dx / len) * Math.sin(rad) + (dy / len) * Math.cos(rad)
  const ramp = makeRoad({
    id: 'labG_ramp',
    category: 'expressway',
    width: 10,
    nodes: [corner(split.x, split.y), corner(split.x + rx * 0.95, split.y + ry * 0.95)],
    name: 'G 匝道 30°',
    nameCustom: true,
  })

  // 并入：从主路前进方向的侧后方**浅角度**切入末节点（20° 左右，像真的合流线），配色跟随主路
  const ux = dx / len
  const uy = dy / len
  const mergeStart = { x: end.x - ux * 1.2 + -uy * 0.45, y: end.y - uy * 1.2 + ux * 0.45 }
  const merge = makeRoad({
    id: 'labG_merge',
    category: 'expressway',
    width: 10,
    nodes: [corner(mergeStart.x, mergeStart.y), corner(end.x, end.y)],
    name: 'G 并入',
    nameCustom: true,
  })

  return [main, ramp, merge]
}

/** H 端点：断头 / 两条端点相接 / 闭合环路 */
function zoneH() {
  const { ox, oy } = cell(1, 2)
  const dead = makeRoad({ id: 'labH_dead', width: 8, nodes: [corner(ox + 0.4, oy + 0.7), corner(ox + 2.0, oy + 0.7)] })

  const jx = ox + 1.75
  const jy = oy + 1.6
  const a = makeRoad({ id: 'labH_join_a', width: 8, nodes: [corner(ox + 0.4, jy), corner(jx, jy)] })
  const b = makeRoad({ id: 'labH_join_b', width: 8, nodes: [corner(jx, jy), corner(ox + 2.95, jy)] })

  const loop = makeRoad({
    id: 'labH_loop',
    width: 8,
    closed: true,
    nodes: [
      corner(ox + 0.7, oy + 2.25),
      corner(ox + 2.4, oy + 2.25),
      corner(ox + 2.4, oy + 2.95),
      corner(ox + 0.7, oy + 2.95),
    ],
    name: 'H 闭合环',
    nameCustom: true,
  })

  return [dead, a, b, loop]
}

/** I 混合：一条路穿 4 条路、z 从 0 升到 8m；外加 fillerRoads 条填充路 */
function zoneI(stress = 1, fillerRoads = I_FILLERS) {
  const { ox, oy } = cell(2, 2)
  const roads = []

  roads.push(
    makeRoad({
      id: 'labI_climb',
      category: 'primary',
      width: 10,
      nodes: [
        corner(ox + 0.25, oy + 1.65, 0),
        corner(ox + 0.95, oy + 1.65, 0.002),
        corner(ox + 1.65, oy + 1.65, 0.004),
        corner(ox + 2.35, oy + 1.65, 0.006),
        corner(ox + 3.0, oy + 1.65, 0.008),
      ],
      name: 'I 爬升 0→8m',
      nameCustom: true,
    }),
  )

  // 被它穿的 4 条南北向路（不共享节点，靠 z 分层遮挡）；x 必须在爬升路跨度内
  for (let i = 0; i < 4; i++) {
    const x = ox + 0.95 + i * 0.65
    roads.push(makeRoad({ id: `labI_cross_${i + 1}`, width: 8, nodes: [corner(x, oy + 0.35), corner(x, oy + 2.95)] }))
  }

  // 填充路：横向/纵向各一半，密到能压出性能问题
  const n = Math.max(0, Math.round(fillerRoads * stress))
  const lanesH = Math.ceil(n / 2)
  const lanesV = n - lanesH
  const pitchH = 3.0 / (lanesH + 1)
  const pitchV = 3.0 / (lanesV + 1)
  for (let i = 0; i < lanesH; i++) {
    const y = oy + 0.15 + pitchH * (i + 1)
    roads.push(
      makeRoad({ id: `labI_fill_h${i + 1}`, width: 4, category: 'branch', nodes: [corner(ox + 0.15, y), corner(ox + 3.15, y)] }),
    )
  }
  for (let i = 0; i < lanesV; i++) {
    const x = ox + 0.15 + pitchV * (i + 1)
    roads.push(
      makeRoad({ id: `labI_fill_v${i + 1}`, width: 4, category: 'branch', nodes: [corner(x, oy + 0.15), corner(x, oy + 3.15)] }),
    )
  }
  return roads
}

/**
 * 生成 road-lab。
 * @param {{stress?: number, fillerRoads?: number}} [opts]
 * @returns {import('../src/l2-scene/types.js').Project}
 */
export function buildRoadLab({ stress = 1, fillerRoads = I_FILLERS } = {}) {
  const roads = [
    ...zoneA(),
    ...zoneB(),
    ...zoneC(),
    ...zoneD(),
    ...zoneE(),
    ...zoneF(),
    ...zoneG(),
    ...zoneH(),
    ...zoneI(stress, fillerRoads),
  ]
  return {
    version: 9,
    crs: { type: 'local', scale: 1 },
    extent: { width: LAB_SIZE, height: LAB_SIZE },
    roads,
    regions: [],
    transitLines: [],
    rails: [
      // 铁路单独一条，压在九宫格下面的空白条上（第 6.7 节 rail：6px 黑描边 + 黑白相间）
      {
        id: 'labRail_1',
        lineId: null,
        points: [0.3, 9.85, 0, 0.3, 9.85, 0.3, 9.85, 9.7, 9.85, 0, 9.7, 9.85, 9.7, 9.85],
        closed: false,
        z: 0,
        level: 0,
        spans: [],
        preset: 'rail',
        tracks: 2,
        spacing: 4.5,
        style: { width: 6, fill: '#FFFFFF', stroke: '#111111', dash: null },
        visible: true,
        locked: false,
        name: 'lab 铁路',
      },
    ],
    stations: [],
    pois: [],
    texts: [],
    styles: [],
    basemaps: [],
    poiIcons: [],
    junctions: [],
    pins: [],
    meta: { name: stress > 1 ? `road-lab ×${stress}` : 'road-lab', created: 0, modified: 0 },
  }
}
