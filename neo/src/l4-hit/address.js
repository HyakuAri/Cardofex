/**
 * l4-hit · 地址编解码（**私有**，`selection.js` 转出）
 *
 * 为什么单独一个文件：地址是"选区的身份串"，`selection.js` 已经承担四种集合运算 +
 * 两级粒度 + 规范化，合在一起会越过 600 行上限。这里只放**纯字符串与条目互转**，
 * 没有业务运算，也不 import 任何模块。
 *
 * 地址语法（规范 §1；E-5 定稿 §4 加了"环上的边"）：
 * | 条目 | 地址 | 例 |
 * |---|---|---|
 * | 要素 | `kind:id` | `road:road_5` |
 * | 段 | `kind:id@s{n}` | `road:road_5@s2` |
 * | 点 | `kind:id#n{n}` | `road:road_5#n3` |
 * | 环 | `kind:id@k{ring}` / 洞 `@k{ring}h{hole}` | `region:region_1@k0` / `region:region_1@k0h0` |
 * | 环上的点 | 环地址 + `#n{n}` | `region:region_1@k0h0#n4` |
 * | **环上的边** | `kind:id@k{ring}[h{hole}]s{seg}` | `region:region_1@k0h1s3`（E-5） |
 *
 * **两处下标口径**：`ring` 是块下标（0 = `points`，n = `pieces[n-1]`）；
 * `hole` 是 `holes[ring]` 的 **0 基下标**（规范举例的 `k0h1` 是口语"第 1 个洞"，落码写成 `k0h0`）。
 */

/**
 * 要素级条目。
 * @param {string} kind road / region / rail / poi / text / basemap
 * @param {string} id
 * @returns {{kind:string, id:string, type:'feature'}}
 */
export function featureEntry(kind, id) {
  return { kind, id, type: 'feature' }
}

/**
 * 段条目（`i → i+1`；闭合路末段是 `n-1 → 0`）。
 * @param {string} kind @param {string} id @param {number} seg
 */
export function segmentEntry(kind, id, seg) {
  return { kind, id, type: 'segment', seg }
}

/**
 * 节点条目。
 * @param {string} kind @param {string} id @param {number} node
 */
export function nodeEntry(kind, id, node) {
  return { kind, id, type: 'node', node }
}

/**
 * 环条目。`hole` 为 `null` 表示块的外环本体。
 * @param {string} kind @param {string} id @param {number} ring @param {number|null} [hole]
 */
export function ringEntry(kind, id, ring, hole = null) {
  const entry = { kind, id, type: 'ring', ring }
  if (hole !== null && hole !== undefined) entry.hole = hole
  return entry
}

/**
 * 环上的点条目。
 * @param {string} kind @param {string} id @param {number} ring @param {number} node @param {number|null} [hole]
 */
export function ringNodeEntry(kind, id, ring, node, hole = null) {
  const entry = { kind, id, type: 'node', node, ring }
  if (hole !== null && hole !== undefined) entry.hole = hole
  return entry
}

/**
 * 虚拟节点条目（规范 §6.8）：同 level 交点在**某一条路**上的派生点，绑定这条路的 `t`。
 * 它不在 `Project` 里、不可删；`X` 才把它变成真实节点（D22）。
 * @param {string} kind @param {string} id @param {number} t 0..1（段内参数）
 * @param {number} [seg] 段下标（可选，只为显示/调试）
 */
export function virtualEntry(kind, id, t, seg) {
  const entry = { kind, id, type: 'virtual', t: Number(t) }
  if (Number.isInteger(seg)) entry.seg = seg
  return entry
}

/**
 * 环上的边条目（E-5 定稿 §4）：`region:region_1@k0h1s3`。
 * 与道路的段条目是同一个 `type: 'segment'`，区别只在带 `ring`（以及可能的 `hole`）。
 * @param {string} kind @param {string} id @param {number} ring @param {number} seg @param {number|null} [hole]
 */
export function ringSegmentEntry(kind, id, ring, seg, hole = null) {
  const entry = { kind, id, type: 'segment', seg, ring }
  if (hole !== null && hole !== undefined) entry.hole = hole
  return entry
}

/**
 * 条目 → 地址串。
 * @param {object} entry
 * @returns {string}
 */
export function formatAddress(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const kind = String(entry.kind ?? '')
  const id = String(entry.id ?? '')
  if (!kind || !id) return ''
  let out = `${kind}:${id}`
  if (entry.type === 'segment') {
    // 环上的边：`@k{ring}[h{hole}]s{seg}`；道路的段仍是 `@s{seg}`
    if (entry.ring !== undefined && entry.ring !== null) {
      out += `@k${entry.ring}`
      if (entry.hole !== undefined && entry.hole !== null) out += `h${entry.hole}`
      out += `s${entry.seg}`
    } else {
      out += `@s${entry.seg}`
    }
  }
  if (entry.type === 'virtual') out += `@v${Number(entry.t ?? 0).toFixed(6)}`
  if (entry.type === 'ring' || (entry.type === 'node' && entry.ring !== undefined)) {
    out += `@k${entry.ring}`
    if (entry.hole !== undefined && entry.hole !== null) out += `h${entry.hole}`
  }
  if (entry.type === 'node' || (entry.node !== undefined && entry.type !== 'ring' && entry.type !== 'segment')) {
    out += `#n${entry.node}`
  }
  return out
}

/** 环上的边：`@k{ring}[h{hole}]s{seg}`（先于通用正则匹配，避免多分支歧义） */
const RING_SEGMENT_RE = /^([a-z]+):([A-Za-z0-9_]+)@k(\d+)(?:h(\d+))?s(\d+)$/
const ADDRESS_RE = /^([a-z]+):([A-Za-z0-9_]+)(?:@s(\d+)|@v(\d+(?:\.\d+)?)|@k(\d+)(?:h(\d+))?)?(?:#n(\d+))?$/

/**
 * 地址串 → 条目；不合法返回 `null`（不抛错，不变量 6）。
 * @param {string} address
 * @returns {object|null}
 */
export function parseAddress(address) {
  const text = String(address ?? '')
  const ringSegment = RING_SEGMENT_RE.exec(text)
  if (ringSegment) {
    return ringSegmentEntry(ringSegment[1], ringSegment[2], Number(ringSegment[3]), Number(ringSegment[5]), ringSegment[4] !== undefined ? Number(ringSegment[4]) : null)
  }
  const m = ADDRESS_RE.exec(text)
  if (!m) return null
  const kind = m[1]
  const id = m[2]
  if (m[3] !== undefined) return segmentEntry(kind, id, Number(m[3]))
  if (m[4] !== undefined) return virtualEntry(kind, id, Number(m[4]))
  const ring = m[5] !== undefined ? Number(m[5]) : null
  const hole = m[6] !== undefined ? Number(m[6]) : null
  const node = m[7] !== undefined ? Number(m[7]) : null
  if (node !== null && ring !== null) return ringNodeEntry(kind, id, ring, node, hole)
  if (node !== null) return nodeEntry(kind, id, node)
  if (ring !== null) return ringEntry(kind, id, ring, hole)
  return featureEntry(kind, id)
}

/**
 * 两个条目是否同一地址（`active ∈ entries`、去重、集合运算都用它）。
 * @returns {boolean}
 */
export function entriesEqual(a, b) {
  return formatAddress(a) === formatAddress(b)
}
