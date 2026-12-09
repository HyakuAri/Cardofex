/**
 * l0-geom · 圆弧 → 贝塞尔（决策 D19 / 规范 §9.4）
 *
 * 为什么单独一个文件而不是加进 `bezier.js`：那边已经 599 行，再加 70 行就破 600 行硬上限。
 * 本文件与 `bezier.js` 同层、零 import（只有 `Math`），只输出**普通 stride 7 节点** ——
 * 下游（build / 后端 / 命中）完全不知道这是弧（D19：不加段类型、不加字段）。
 *
 * 落库口径（规范 §9.4）：按 **≤90°** 切段，每段用 `k = 4/3 · tan(Δθ/4)` 生成手柄。
 * 90° 一段的径向误差 ≈ `2.7e-4 × R`（R = 400 m → 12 cm → 100% 缩放下 0.12 px），
 * 与规范给的数字一致；`tests/unit/arc.test.js` 用解析解逐点对。
 *
 * 方向：`a1 > a0` 逆时针、`a1 < a0` 顺时针（数学坐标；世界 y 向下时视觉方向相反，几何不受影响）。
 * 手柄由 `k` 的符号自动跟随方向，不需要调用方再翻。
 */

/** 坐标量化到 1e-6 km（与 vector.roundCoord 同口径；本文件零 import，故本地实现） */
function round6(v) {
  if (!Number.isFinite(v)) return 0
  const r = Math.round((v + Number.EPSILON) * 1e6) / 1e6
  return r === 0 ? 0 : r
}

/**
 * 圆弧 → stride 7 节点数组（**含两端点**；调用方若要接到草稿上，丢掉第一个即可）。
 *
 * @param {{x:number,y:number}|number[]} center 圆心（世界 km）
 * @param {number} radius 半径（km，正数）
 * @param {number} a0 起始角（弧度）
 * @param {number} a1 结束角（弧度）
 * @param {number|{maxSweep?:number, z?:number}} [options] 每段最大扫角（默认 90°）或选项对象
 * @returns {number[]} `[x,y,z,ix,iy,ox,oy, ...]`；非法输入返回 `[]`
 */
export function arcToBezier(center, radius, a0, a1, options = {}) {
  const opt = typeof options === 'number' ? { maxSweep: options } : options || {}
  const cx = Number(center?.x ?? center?.[0])
  const cy = Number(center?.y ?? center?.[1])
  const r = Math.abs(Number(radius))
  const start = Number(a0)
  const end = Number(a1)
  if (![cx, cy, r, start, end].every(Number.isFinite) || r <= 0) return []
  const z = Number.isFinite(opt.z) ? opt.z : 0
  const maxSweep = Number(opt.maxSweep) > 0 ? Number(opt.maxSweep) : Math.PI / 2
  const sweep = end - start
  if (Math.abs(sweep) < 1e-12) return []

  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / maxSweep - 1e-9))
  const step = sweep / pieces
  const k = (4 / 3) * Math.tan(step / 4)

  /** 每段的端点（后续补手柄） */
  const points = []
  for (let i = 0; i <= pieces; i++) {
    const a = start + step * i
    points.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), ix: null, iy: null, ox: null, oy: null })
  }

  for (let i = 0; i < pieces; i++) {
    const a = start + step * i
    const b = a + step
    const p0 = points[i]
    const p3 = points[i + 1]
    // 圆在角 a 处的切向量 = R·(-sin a, cos a)；k 带符号 → 顺/逆时针自动正确
    const ta = { x: -Math.sin(a), y: Math.cos(a) }
    const tb = { x: -Math.sin(b), y: Math.cos(b) }
    p0.ox = p0.x + k * r * ta.x
    p0.oy = p0.y + k * r * ta.y
    p3.ix = p3.x - k * r * tb.x
    p3.iy = p3.y - k * r * tb.y
  }

  // 两端缺的那侧手柄 = 自身（直线语义，§4.6）
  const first = points[0]
  const last = points[points.length - 1]
  if (first.ix === null) {
    first.ix = first.x
    first.iy = first.y
  }
  if (last.ox === null) {
    last.ox = last.x
    last.oy = last.y
  }

  const out = []
  for (const p of points) {
    out.push(round6(p.x), round6(p.y), z, round6(p.ix), round6(p.iy), round6(p.ox), round6(p.oy))
  }
  return out
}
