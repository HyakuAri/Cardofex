/**
 * l5-commands · 区间映射（§10.6 的唯一一份）
 *
 * `spans`（桥/隧区段）与 `styleRanges`（每段样式）都按下标索引，任何结构编辑都要一起搬。
 * 规范 §10.7 ② 要求"所有结构编辑走同一个原语"—— 本文件就是那个原语：
 *
 * | op | args | 公式 |
 * |---|---|---|
 * | `insert` | `{index}` | `from ≥ i` → `from+1,to+1`；`from < i ≤ to+1` → `to+1` |
 * | `remove` | `{index}` | `from > i` → `from-1,to-1`；`from ≤ i ≤ to` → `to-1`；空区间丢弃 |
 * | `split` | `{at}` | 左 `to ≤ at-1`；右 `from ≥ at+1` 且整体 `-(at+1)` |
 * | `merge` | `{offset}` | 整体 `+offset` |
 * | `reverse` | `{nodeCount}` | `[from,to] → [n-1-to, n-1-from]` |
 *
 * 闭环的段号是 `0..n-1`（末段 `n-1 → 0`），轮转 / 反转用 `rangesPerSegment` +
 * `coalesceSegments` 逐段搬运后重新合并（同值相邻区间会并回去）。
 */

/**
 * @param {Array<{from:number,to:number}>} ranges
 * @param {'insert'|'remove'|'split'|'merge'|'reverse'} op
 * @param {{index?:number, at?:number, offset?:number, nodeCount?:number}} args
 * @returns {Array<object>|{left:Array<object>, right:Array<object>}}
 */
export function remapRanges(ranges, op, args = {}) {
  const list = Array.isArray(ranges) ? ranges : []

  if (op === 'insert') {
    const i = args.index
    return list.map((range) => {
      if (range.from >= i) return { ...range, from: range.from + 1, to: range.to + 1 }
      if (range.from < i && i <= range.to + 1) return { ...range, to: range.to + 1 }
      return { ...range }
    })
  }

  if (op === 'remove') {
    const i = args.index
    return list
      .map((range) => {
        if (range.from > i) return { ...range, from: range.from - 1, to: range.to - 1 }
        if (range.from <= i && i <= range.to) return { ...range, to: range.to - 1 }
        return { ...range }
      })
      .filter((range) => range.to >= range.from)
  }

  if (op === 'split') {
    const at = args.at
    return {
      left: list.filter((range) => range.to <= at - 1).map((range) => ({ ...range })),
      right: list
        .filter((range) => range.from >= at + 1)
        .map((range) => ({ ...range, from: range.from - (at + 1), to: range.to - (at + 1) })),
    }
  }

  if (op === 'merge') {
    const offset = args.offset
    return list.map((range) => ({ ...range, from: range.from + offset, to: range.to + offset }))
  }

  if (op === 'reverse') {
    // `nodeCount` 是节点数；开放路的段数是 n-1（闭环调用方自己逐段搬，不走这里）
    const segments = Math.max(0, (Number.isFinite(args.segmentCount) ? args.segmentCount : args.nodeCount - 1))
    const last = segments - 1
    return list
      .map((range) => ({ ...range, from: last - range.to, to: last - range.from }))
      .filter((range) => range.from >= 0 && range.to >= range.from)
      .sort((a, b) => a.from - b.from)
  }

  return list.map((range) => ({ ...range }))
}

/** 每段取到自己的区间对象（闭环轮转 / 反转用） */
export function rangesPerSegment(ranges, segCount) {
  const out = new Array(segCount).fill(null)
  for (const range of Array.isArray(ranges) ? ranges : []) {
    const from = Math.max(0, range.from)
    const to = Math.min(segCount - 1, range.to)
    for (let s = from; s <= to; s++) out[s] = range
  }
  return out
}

/** 逐段样式 → 合并连续同值区间（保留 from/to 以外的字段） */
export function coalesceSegments(styles) {
  const out = []
  for (let i = 0; i < styles.length; i++) {
    const src = styles[i]
    if (!src) continue
    const signature = JSON.stringify({ ...src, from: 0, to: 0 })
    const last = out[out.length - 1]
    if (last && last.signature === signature && last.to === i - 1) {
      last.to = i
      continue
    }
    const { from, to, ...rest } = src
    out.push({ from: i, to: i, signature, ...rest })
  }
  return out.map(({ signature, ...range }) => range)
}
