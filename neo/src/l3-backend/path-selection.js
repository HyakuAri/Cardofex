// 总览时按屏幕尺寸抽稀高亮。仅改变绘制，不改变命中、选区或编辑坐标。
function traceOverview(ctx, group, extent) {
  const p = group.points
  ctx.moveTo(p[0], p[1])
  const step = Math.max(1, Math.floor(group.nodes / Math.max(1, extent / 2)))
  for (let i = step; i < group.nodes - 1; i += step) ctx.lineTo(p[i * 7], p[i * 7 + 1])
  ctx.lineTo(p[p.length - 7], p[p.length - 6])
  if (group.segments === group.nodes) ctx.closePath()
}

export function drawPathSelection(ctx, view, geometry) {
  const { groups, color, pending, whole } = geometry
  const scale = view.scale
  const left = view.baseX - (view.offsetX + 8) / scale
  const top = view.baseY - (view.offsetY + 8) / scale
  const right = left + (view.width + 16) / scale
  const bottom = top + (view.height + 16) / scale
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = (pending ? 3 : 5) / scale
  const detailed = []
  let count = 0
  ctx.beginPath()
  for (const group of groups) {
    const b = group.bounds
    if (b && (b.maxX < left || b.minX > right || b.maxY < top || b.minY > bottom)) continue
    const p = group.points
    if (!p?.length) continue
    const extent = b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) * scale : Infinity
    if (!group.hits && extent <= 2) {
      ctx.moveTo(p[0], p[1])
      ctx.lineTo(p[0], p[1])
    } else if (!group.hits && extent < group.nodes * 2 && (b.maxY === b.minY || b.maxX === b.minX) &&
        Math.max(Math.abs(p.at(-7) - p[0]), Math.abs(p.at(-6) - p[1])) * scale === extent) {
      ctx.moveTo(b.minX, b.minY)
      ctx.lineTo(b.maxX, b.maxY)
    } else if (!group.hits && extent <= 24 && group.nodes >= 12) {
      traceOverview(ctx, group, extent)
    } else {
      detailed.push(group)
      const segment = i => {
        const k = i * 7
        const j = (k + 7) % p.length
        ctx.moveTo(p[k], p[k + 1])
        ctx.bezierCurveTo(p[k + 5], p[k + 6], p[j + 3], p[j + 4], p[j], p[j + 1])
      }
      if (group.hits) {
        for (const e of group.hits) if (e.type === 'segment') segment(e.seg)
      } else {
        for (let i = 0; i < group.segments; i++) segment(i)
      }
    }
    if (++count % 1024 === 0) {
      ctx.stroke()
      ctx.beginPath()
    }
  }
  ctx.stroke()
  ctx.lineWidth = 1 / scale
  ctx.strokeStyle = pending ? color : '#fff'
  const r = (whole ? 3.5 : 5) / scale
  ctx.beginPath()
  let dots = 0
  function flush() {
    if (!pending) ctx.fill()
    ctx.stroke()
    ctx.beginPath()
  }
  for (const group of detailed) {
    const p = group.points
    const node = i => {
      const x = p[i * 7], y = p[i * 7 + 1]
      if (x < left || x > right || y < top || y > bottom) return
      ctx.moveTo(x + r, y)
      ctx.arc(x, y, r, 0, Math.PI * 2)
      if (++dots % 1024 === 0) flush()
    }
    if (group.hits) {
      for (const e of group.hits) if (e.type === 'node') node(e.node)
    } else {
      for (let i = 0; i < group.nodes; i++) node(i)
    }
  }
  if (dots % 1024) flush()
  if (whole || pending) return
  // 细节档显示选中节点的控制柄。
  ctx.strokeStyle = '#7AB8FF'
  ctx.beginPath()
  let handles = 0
  for (const group of detailed) {
    const p = group.points
    const handle = i => {
      const k = i * 7
      const x = p[k], y = p[k + 1]
      for (let j = k + 3; j <= k + 5; j += 2) {
        const hx = p[j], hy = p[j + 1]
        if (Math.abs(hx-x) + Math.abs(hy-y) < 0.5 / scale) continue
        ctx.moveTo(x, y)
        ctx.lineTo(hx, hy)
        ctx.moveTo(hx + 4 / scale, hy)
        ctx.arc(hx, hy, 4 / scale, 0, Math.PI * 2)
        handles++
      }
    }
    if (group.hits) {
      for (const e of group.hits) if (e.type === 'node') handle(e.node)
    } else {
      for (let i = 0; i < group.nodes; i++) handle(i)
    }
  }
  if (handles) ctx.stroke()
}
