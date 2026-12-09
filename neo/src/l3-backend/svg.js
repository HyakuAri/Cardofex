/**
 * l3-backend · SVG 线描后端（D 线 · 后端第 1 个文件）
 *
 * 一句话：**纯 `Scene` → 一段自包含的 SVG 字符串**。不碰 DOM、不读文件、不测量文字。
 *
 * ── 为什么手写路径串（规则 2 的判定）──────────────────────────
 * 这里没有"算法"，只有序列化：`M/L/C/Z` 的生成是 30 行（`canvas.js` 里同一套 trace 逻辑的
 * 字符串版）。能替它做的库都自带宿主假设 —— `d3-shape` 被第 1.3 节禁（禁 d3）、
 * `svg.js` / `canvg` 要 DOM 且是可变的文档对象模型，`satori` 是另一套布局引擎（还引字体文件）。
 * 本项目的 SVG 只有一个消费者：把**已经排好序、已经裁好、已经解析完样式**的 `Scene` 落成文件，
 * 用 3 行数学（世界 → 屏幕）就能完成。引库只会把「同输入同输出」这条保证弄丢。
 *
 * ── 与 Canvas 后端的等价关系（这是 D 线真正的验收口径）────────
 * 两个后端吃同一个 `Scene`，必须画出**同一张图**：
 * | Canvas 调用 | 这里的 SVG |
 * |---|---|
 * | `ctx.setTransform(s,0,0,s,…)` 世界变换 | 生成 path 时就折算成屏幕坐标（不做 `transform` 矩阵） |
 * | `ctx.lineWidth = w/scale` | `stroke-width="w"`（用户单位 = CSS px，见下） |
 * | surface 用 `strokeStyle=style.fill` | `stroke="style.fill"`（路面是"描出来的带子"，不是填充） |
 * | `fill('evenodd')` + subpaths | 一个 `<path>` 多条子路径 + `fill-rule="evenodd"` |
 * | textPath 逐字 `rotate` | `<textPath>`（决策 D16：允许几像素字体差） |
 * | `paint-order` 先 stroke 后 fill | `paint-order="stroke"`（可选叠两层 `<text>`） |
 * | `globalAlpha` | `opacity`（同时作用于 fill 与 stroke，与 canvas 一致） |
 *
 * 坐标系：`viewBox="0 0 w h"`，**用户单位 = CSS px = 屏幕坐标**（决策 D16.2：导出范围 =
 * 当前视口）。`pixelRatio` 只放大 `width/height` 属性（出 2× 位图用的矢量稿），不改 viewBox，
 * 所以线宽、字号、虚线长度都不需要跟着改 —— 这也是矢量导出与位图导出的本质区别。
 *
 * ── 分组（B4 未加 `group` 字段，D16.3 的过渡口径）────────────────
 * `item.group` 有就用；没有就从 `z[0]`（层）+ `kind` 推一个名字（`ground-casing`）。
 * **只合并连续的同类项**：Scene 已经排好序，若把同一个 group 的项全收进一个 `<g>`，
 * 中间夹着的别的 group 就会被提到前面去，画面顺序就变了。所以遇到组切换就开新 `<g>`，
 * 同名组第二次出现时加 `-2` 后缀（`id` 必须唯一）。这样既能在 AI / Inkscape 里分层看，
 * 又保证"后端不得重排"。
 *
 * 规则 4（可观测）：`sceneToSvg()` 返回 `{ svg, stats }`，`stats` 里有图元数、各类计数、
 * 丢弃原因（`emptyGeometry` / `unknownKind` / `invisible` / `iconFallback` / `imagePending`）、
 * 分组数、**字节数**和耗时。少画了东西，能立刻知道少在哪一类。
 *
 * @see docs/决策记录.md · D16（SVG 文字）、D4（线宽换算）、B4（不再加 group 字段）
 */

import { createStats, isDebug, log, now, warn } from '../debug.js'

/** 节点 stride（第 4.6 节：契约固定 7 个数一节点，后端只读不解释） */
const STRIDE = 7

/** 与 `canvas.js` / `text-path.js` 同一个字体栈（跨后端测量与换行才对得上） */
export const SVG_FONT_FAMILY =
  'system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", "Noto Sans SC", sans-serif'

/** 缺图时图标占位半径（CSS px）：与 `canvas.js` 的 `ICON_FALLBACK_RADIUS` 同值，像素 diff 才对得上 */
const ICON_FALLBACK_RADIUS = 3

const XMLNS = 'http://www.w3.org/2000/svg'

/**
 * xlink 命名空间：`<textPath>` 的引用同时写 `href`（SVG 2）与 `xlink:href`（SVG 1.1）。
 * 浏览器只认前者、Illustrator 只认后者；两个都写才能"Chrome 里看得到、AI 里也打不开丢字"。
 */
const XLINK_NS = 'http://www.w3.org/1999/xlink'

/**
 * 缺省选项。
 * @property {string|null} background  背景色（null = 透明；与 canvas 后端的 `background` 同义）
 * @property {number} pixelRatio       输出位图倍率：只放大 width/height，geometry 仍是 CSS px
 * @property {number} decimals         坐标保留几位小数（0.01 px 足够，默认 2）
 * @property {'paint-order'|'layers'} textHalo  白描边写法（D16.5：AI 不支持 paint-order 时叠两层）
 * @property {string} fontFamily       缺省字体栈
 * @property {boolean} includeDecorations 是否输出 `Scene.decorations`（选择框/手柄）
 */
export const SVG_DEFAULTS = Object.freeze({
  background: null,
  pixelRatio: 1,
  decimals: 2,
  textHalo: 'paint-order',
  fontFamily: SVG_FONT_FAMILY,
  includeDecorations: true,
})

/** `z[0]` 的层名（与 `fake-build` 的 LAYER 一致；波次 2 的 sort 会给出正式的 paintClass） */
const LAYER_NAMES = Object.freeze({ '-10': 'area', '-1': 'tunnel', 0: 'ground', 1: 'bridge', 9: 'top' })

/* ============================================================
 * 小工具：数字 / 转义 / id
 * ============================================================ */

function clamp01(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return n < 0 ? 0 : n > 1 ? 1 : n
}

function isNone(color) {
  return !color || color === 'none' || color === 'transparent'
}

/** 数字格式化：定小数位、消 `-0`（SVG 里 `-0` 合法但会让 diff 假报警） */
function makeNum(decimals) {
  const m = 10 ** Math.max(0, Math.min(6, decimals))
  return (v) => {
    if (!Number.isFinite(v)) return '0'
    const n = Math.round(v * m) / m
    return n === 0 ? '0' : String(n)
  }
}

/** XML 转义：文本节点与属性值共用（`&` 必须最先） */
function escapeXml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&apos;',
  )
}

/** 把任意 key 洗成合法的 XML id（冒号在 id 里是命名空间保留字符，统一换成 `-`） */
function sanitizeId(s) {
  const out = String(s ?? '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return out || 'item'
}

/* ============================================================
 * 路径串
 * ============================================================ */

/**
 * 一段（含手柄）的路径命令。手柄等于自身坐标 → `L`，否则 `C`（第 4.6 节）。
 * 坐标在这里就折算成屏幕 px：SVG 不做世界变换矩阵，少一层出错的机会。
 */
function segmentCommand(points, from, to, useBezier, toX, toY, num) {
  const k0 = from * STRIDE
  const k1 = to * STRIDE
  const x0 = points[k0]
  const y0 = points[k0 + 1]
  const c1x = points[k0 + 5]
  const c1y = points[k0 + 6]
  const c2x = points[k1 + 3]
  const c2y = points[k1 + 4]
  const x = points[k1]
  const y = points[k1 + 1]
  const curved =
    useBezier && (c1x !== x0 || c1y !== y0 || c2x !== x || c2y !== y)
  if (curved) {
    return `C${num(toX(c1x))} ${num(toY(c1y))} ${num(toX(c2x))} ${num(toY(c2y))} ${num(toX(x))} ${num(toY(y))}`
  }
  return `L${num(toX(x))} ${num(toY(y))}`
}

/** 一个环（闭合或开放）的 `d` 片段 */
function ringData(points, closed, useBezier, toX, toY, num) {
  const n = Math.floor(points.length / STRIDE)
  if (n === 0) return ''
  let d = `M${num(toX(points[0]))} ${num(toY(points[1]))}`
  for (let i = 1; i < n; i++) d += segmentCommand(points, i - 1, i, useBezier, toX, toY, num)
  if (closed && n >= 2) {
    d += segmentCommand(points, n - 1, 0, useBezier, toX, toY, num)
    d += 'Z'
  } else if (closed) {
    d += 'Z'
  }
  return d
}

/**
 * 完整几何 → `d`（主环 + `subpaths` 的洞 / 多块，按 evenodd 一起填）。
 * @returns {{d:string, nodes:number}}
 */
function geometryData(geometry, toX, toY, num) {
  if (!geometry || !Array.isArray(geometry.points)) return { d: '', nodes: 0 }
  const useBezier = geometry.type === 'bezier'
  let nodes = 0
  let d = ''
  const main = ringData(geometry.points, !!geometry.closed, useBezier, toX, toY, num)
  if (main) {
    d += main
    nodes += Math.floor(geometry.points.length / STRIDE)
  }
  if (Array.isArray(geometry.subpaths)) {
    for (const ring of geometry.subpaths) {
      if (!Array.isArray(ring) || ring.length < STRIDE * 2) continue
      // 子环一律闭合：区域里只有"洞 / 副块"这一种语义（第 4.3 节）
      d += ringData(ring, true, useBezier, toX, toY, num)
      nodes += Math.floor(ring.length / STRIDE)
    }
  }
  return { d, nodes }
}

/** 屏幕折线的累计长度（textPath 的 `textLength` 用它，避免在 SVG 后端里测量文字） */
function screenLength(screen) {
  let len = 0
  for (let i = 1; i < screen.length; i++) {
    len += Math.hypot(screen[i][0] - screen[i - 1][0], screen[i][1] - screen[i - 1][1])
  }
  return len
}

/** 世界节点数组 → 去重后的屏幕折线（缺人手柄无所谓；text 的 z 恒 0） */
function toScreenPolyline(points, toX, toY) {
  const out = []
  for (let k = 0; k + 1 < points.length; k += STRIDE) {
    const p = [toX(points[k]), toY(points[k + 1])]
    const last = out[out.length - 1]
    if (!last || Math.abs(last[0] - p[0]) > 1e-6 || Math.abs(last[1] - p[1]) > 1e-6) out.push(p)
  }
  return out
}

/* ============================================================
 * 分组
 * ============================================================ */

/** 从 `item.group` 或 `z[0]` + `kind` 得到分组键与可读名（D16.3） */
function groupOf(item, isDecoration) {
  const explicit = typeof item.group === 'string' && item.group.trim() !== '' ? item.group.trim() : null
  const layer = Array.isArray(item.z) && item.z.length ? item.z[0] : 0
  const layerName = LAYER_NAMES[layer] ?? `layer${layer}`
  const kind = item.kind || 'unknown'
  const base = explicit ?? (kind === layerName ? layerName : `${layerName}-${kind}`)
  return { key: `${isDecoration ? 'deco:' : ''}${base}`, id: sanitizeId(`${isDecoration ? 'deco-' : ''}${base}`), kind, layer }
}

/* ============================================================
 * 主入口
 * ============================================================ */

/**
 * `Scene` → SVG 字符串。
 *
 * @param {import('../l2-scene/types.js').Scene} scene
 * @param {Partial<typeof SVG_DEFAULTS>} [options]
 * @returns {{svg:string, stats:object}}
 * @example
 * const { svg, stats } = sceneToSvg(scene, { background: '#ffffff', pixelRatio: 2 })
 * img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
 */
export function sceneToSvg(scene, options = {}) {
  if (!scene || typeof scene !== 'object') throw new Error('[svg] sceneToSvg(scene) 缺少 scene')
  const view = scene.view
  if (!view || !(view.scale > 0)) throw new Error('[svg] scene.view 非法（需要 scale > 0）')
  if (!(view.width > 0) || !(view.height > 0)) throw new Error('[svg] scene.view 缺少 width/height')

  const o = { ...SVG_DEFAULTS, ...options }
  const num = makeNum(o.decimals)
  const st = createStats('svg.backend')
  const t0 = now()
  const toX = (x) => (x - view.baseX) * view.scale + view.offsetX
  const toY = (y) => (y - view.baseY) * view.scale + view.offsetY

  const usedIds = new Map()
  function uniqId(base) {
    const n = (usedIds.get(base) ?? 0) + 1
    usedIds.set(base, n)
    return n === 1 ? base : `${base}-${n}`
  }

  const defs = []
  /** 连续同类项合并：`{id, kind, layer, items:[]}` */
  const segments = []
  const byKind = Object.create(null)

  function pushSegmented(item, isDecoration, markup) {
    const g = groupOf(item, isDecoration)
    const lAlpha = item.layerGroup && Number(item.layerAlpha) > 0 && Number(item.layerAlpha) < 1 ? Number(item.layerAlpha) : 1
    const segKey = item.layerGroup ? `${g.key}|lg:${item.layerGroup}:${lAlpha}` : g.key
    const last = segments[segments.length - 1]
    if (last && last.key === segKey) last.items.push(markup)
    else segments.push({ key: segKey, id: uniqId(g.id), kind: g.kind, layer: g.layer, layerAlpha: lAlpha, items: [markup] })
  }

  /* ── 各类图元 ───────────────────────────────────────────── */

  function pathAttrs(style, color) {
    const parts = [`stroke="${escapeXml(color)}"`, `stroke-width="${num(Math.max(0, style.width || 0))}"`]
    if (style.lineCap) parts.push(`stroke-linecap="${style.lineCap}"`)
    if (style.lineJoin) parts.push(`stroke-linejoin="${style.lineJoin}"`)
    const dash = Array.isArray(style.dash) && style.dash.length && style.dash.some((d) => d > 0)
    if (dash) parts.push(`stroke-dasharray="${style.dash.map((d) => num(d > 0 ? d : 0)).join(' ')}"`)
    const alpha = clamp01(style.opacity)
    if (alpha !== 1) parts.push(`opacity="${num(alpha)}"`)
    return parts.join(' ')
  }

  /** casing / surface：都是**描边**（路面用 fill 色描一条带子，第 2.4 节） */
  function strokeMarkup(item, style) {
    const color = item.kind === 'casing' ? style.stroke : style.fill
    if (isNone(color)) {
      st.count('invisible')
      return null
    }
    const { d, nodes } = geometryData(item.geometry, toX, toY, num)
    if (!nodes || !d) {
      st.count('emptyGeometry')
      return null
    }
    st.count('paths')
    st.count('strokes')
    return `<path d="${d}" fill="none" ${pathAttrs(style, color)}/>`
  }

  function areaMarkup(item, style) {
    const { d, nodes } = geometryData(item.geometry, toX, toY, num)
    if (!nodes || !d) {
      st.count('emptyGeometry')
      return null
    }
    const alpha = clamp01(style.opacity)
    const fillOpacity = style.fillOpacity === undefined ? 1 : clamp01(style.fillOpacity)
    const parts = [`d="${d}"`, `fill="${escapeXml(isNone(style.fill) ? 'none' : style.fill)}"`, 'fill-rule="evenodd"']
    if (fillOpacity !== 1) parts.push(`fill-opacity="${num(fillOpacity)}"`)
    if (!isNone(style.stroke) && style.width > 0) {
      parts.push(`stroke="${escapeXml(style.stroke)}"`, `stroke-width="${num(style.width)}"`)
      if (style.lineJoin) parts.push(`stroke-linejoin="${style.lineJoin}"`)
      const dash = Array.isArray(style.dash) && style.dash.length && style.dash.some((v) => v > 0)
      if (dash) parts.push(`stroke-dasharray="${style.dash.map((v) => num(v > 0 ? v : 0)).join(' ')}"`)
    }
    if (alpha !== 1) parts.push(`opacity="${num(alpha)}"`)
    st.count('paths')
    if (!isNone(style.fill)) st.count('fills')
    if (!isNone(style.stroke) && style.width > 0) st.count('strokes')
    return `<path ${parts.join(' ')}/>`
  }

  function textAttrs(style) {
    const parts = [
      `font-size="${num(style.fontSize > 0 ? style.fontSize : 17)}"`,
      `font-family="${escapeXml(style.fontFamily || o.fontFamily)}"`,
    ]
    if (Number.isFinite(Number(style.letterSpacing)) && Number(style.letterSpacing) > 0) {
      parts.push(`letter-spacing="${num(Number(style.letterSpacing))}px"`)
    }
    const alpha = clamp01(style.opacity)
    if (alpha !== 1) parts.push(`opacity="${num(alpha)}"`)
    return parts.join(' ')
  }

  /** 白描边：`paint-order` 一次绘制；`layers` 叠两层（D16.5 给 AI 的兜底） */
  function textPaint(style) {
    const fill = isNone(style.fill) ? 'none' : style.fill
    const hasStroke = !isNone(style.stroke) && style.width > 0
    if (!hasStroke) return [{ fill, extra: '' }]
    const strokeAttrs =
      `stroke="${escapeXml(style.stroke)}" stroke-width="${num(style.width)}" stroke-linejoin="round"`
    if (o.textHalo === 'layers') {
      return [
        { fill: 'none', extra: ` ${strokeAttrs}` },
        { fill, extra: '' },
      ]
    }
    return [{ fill, extra: ` ${strokeAttrs} paint-order="stroke"` }]
  }

  function textMarkup(item, style) {
    const raw = typeof item.text === 'string' ? item.text : ''
    if (!raw) {
      st.count('emptyText')
      return null
    }
    const points = item.geometry?.points
    if (!Array.isArray(points) || points.length < 2) {
      st.count('emptyGeometry')
      return null
    }
    const layers = textPaint(style)
    const common = textAttrs(style)

    // ① text + polyline（D13/D16）：沿路排字，`<textPath>` 自带切线旋转
    if (item.geometry.type === 'polyline' && points.length >= 2 * STRIDE) {
      const screen = toScreenPolyline(points, toX, toY)
      if (screen.length < 2) {
        st.count('emptyGeometry')
        return null
      }
      const len = screenLength(screen)
      if (!(len > 0)) {
        st.count('emptyGeometry')
        return null
      }
      const pid = uniqId(`${sanitizeId(item.key || 'text')}-tp`)
      let d = `M${num(screen[0][0])} ${num(screen[0][1])}`
      for (let i = 1; i < screen.length; i++) d += `L${num(screen[i][0])} ${num(screen[i][1])}`
      // 路径放 defs：两个 <text>（描边层 + 填充层）共用同一条（D16.5）
      defs.push(`<path id="${pid}" d="${d}"/>`)
      const inner = `<textPath href="#${pid}" xlink:href="#${pid}" startOffset="50%" textLength="${num(len)}" lengthAdjust="spacing">${escapeXml(raw)}</textPath>`
      st.count('textPaths')
      st.count('texts')
      st.count('chars', Array.from(raw).length)
      return layers
        .map(
          (l) =>
            `<text ${common} text-anchor="middle" dominant-baseline="central" fill="${escapeXml(l.fill)}"${l.extra}>${inner}</text>`,
        )
        .join('')
    }

    // ② text + point：屏幕坐标定位，`transform` 只取旋转分量（与 canvas.js 一致）
    const sx = toX(points[0])
    const sy = toY(points[1])
    const rotation = Array.isArray(item.transform) ? Math.atan2(item.transform[1], item.transform[0]) : 0
    const deg = (rotation * 180) / Math.PI
    const transform = `translate(${num(sx)} ${num(sy)})${rotation ? ` rotate(${num(deg)})` : ''}`
    const anchor = style.textAlign === 'left' ? 'start' : style.textAlign === 'right' ? 'end' : 'middle'
    st.count('texts')
    st.count('chars', Array.from(raw).length)
    return layers
      .map(
        (l) =>
          `<text transform="${transform}" text-anchor="${anchor}" dominant-baseline="central" ${common} fill="${escapeXml(l.fill)}"${l.extra}>${escapeXml(raw)}</text>`,
      )
      .join('')
  }

  /** 图标：矢量 POI 水滴原样出 `<g><path/></g>`，其余走兜底圆点 */
  function iconMarkup(item, style) {
    const points = item.geometry?.points
    if (!Array.isArray(points) || points.length < 2) {
      st.count('emptyGeometry')
      return null
    }
    const alpha = clamp01(style.opacity)
    if (item.poiPin) {
      const k = item.poiPin.scalePx > 0 ? item.poiPin.scalePx : 1.15
      const sx = num(toX(points[0]))
      const sy = num(toY(points[1]))
      const pinColor = escapeXml(item.poiPin.color || '#2EC4D5')
      const pinD = 'M0 -28.5 C6.07 -28.5 11 -23.57 11 -17.5 C11 -10.3 0 0 0 0 C0 0 -11 -10.3 -11 -17.5 C-11 -23.57 -6.07 -28.5 0 -28.5 Z'
      const inner = (item.poiPin.paths ?? [])
        .filter((p) => p?.d)
        .map((p) => {
          const f = escapeXml(p.fill || '#FFFFFF')
          const sAttr = p.stroke ? ` stroke="${escapeXml(p.stroke)}"` : ''
          return `<path d="${escapeXml(p.d)}" fill="${f}"${sAttr}/>`
        })
        .join('')
      const opAttr = alpha !== 1 ? ` opacity="${num(alpha)}"` : ''
      st.count('icons')
      st.count('paths')
      return `<g transform="translate(${sx} ${sy}) scale(${num(k)})"${opAttr}><path d="${pinD}" fill="${pinColor}"/><g transform="translate(-6 -23.5) scale(0.5)">${inner}</g></g>`
    }
    st.count('iconFallback')
    const fill = isNone(style.fill) ? '#7A8288' : style.fill
    const attrs = [
      `cx="${num(toX(points[0]))}"`,
      `cy="${num(toY(points[1]))}"`,
      `r="${num(ICON_FALLBACK_RADIUS)}"`,
      `fill="${escapeXml(fill)}"`,
    ]
    if (alpha !== 1) attrs.push(`opacity="${num(alpha)}"`)
    return `<circle ${attrs.join(' ')}/>`
  }

  /* ── 单条 item ─────────────────────────────────────────── */

  function emit(item, isDecoration) {
    if (!item || typeof item !== 'object') {
      st.count('badItem')
      return
    }
    st.count(isDecoration ? 'decorations' : 'items')
    if (item.kind) byKind[item.kind] = (byKind[item.kind] ?? 0) + 1
    const style = item.style || {}
    if (clamp01(style.opacity ?? 1) === 0) {
      st.count('invisible')
      return
    }
    let markup = null
    switch (item.kind) {
      case 'casing':
      case 'surface':
        markup = strokeMarkup(item, style)
        break
      case 'area':
        markup = areaMarkup(item, style)
        break
      case 'text':
        markup = textMarkup(item, style)
        break
      case 'icon':
        markup = iconMarkup(item, style)
        break
      case 'image':
        // 位图未内嵌：`SceneImage` 只有 `{id, src, transform}`，没有自然像素尺寸，
        // 而 SVG 的 `<image>` 必须给 width/height（给了错的尺寸比不画更糟）。
        // 计数 + 注释，绝不静默丢失（规则 4）；契约补 width/height 属导出对话框的活（波次 3）。
        st.count('imagePending')
        warn('svg', `位图未内嵌到 SVG：${item.key ?? item.imageId ?? '?'}（SceneImage 缺 width/height）`)
        return
      default:
        st.count('unknownKind')
        warn('svg', `未识别的 DrawItem.kind：${item.kind}（key=${item.key}）`)
        return
    }
    if (markup) pushSegmented(item, isDecoration, markup)
  }

  const items = Array.isArray(scene.items) ? scene.items : []
  for (const item of items) emit(item, false)
  const decorations = o.includeDecorations && Array.isArray(scene.decorations) ? scene.decorations : []
  for (const item of decorations) emit(item, true)

  /* ── 拼文档 ───────────────────────────────────────────── */

  const ratio = o.pixelRatio > 0 ? o.pixelRatio : 1
  const w = Math.max(1, Math.round(view.width * ratio))
  const h = Math.max(1, Math.round(view.height * ratio))
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="${XMLNS}" xmlns:xlink="${XLINK_NS}" width="${w}" height="${h}" viewBox="0 0 ${num(view.width)} ${num(view.height)}">`,
  ]
  if (!isNone(o.background)) {
    out.push(
      `<rect x="0" y="0" width="${num(view.width)}" height="${num(view.height)}" fill="${escapeXml(o.background)}"/>`,
    )
    st.count('background')
  }
  if (defs.length) {
    out.push('<defs>')
    out.push(defs.join('\n'))
    out.push('</defs>')
  }
  for (const seg of segments) {
    st.count('groups')
    const opAttr = seg.layerAlpha < 1 ? ` opacity="${num(seg.layerAlpha)}"` : ''
    out.push(`<g id="${seg.id}" data-kind="${escapeXml(seg.kind)}" data-layer="${escapeXml(String(seg.layer))}"${opAttr}>`)
    out.push(seg.items.join('\n'))
    out.push('</g>')
  }
  out.push('</svg>')
  const svg = out.join('\n')

  const counters = st.snapshot().counters
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(svg).length : svg.length
  const stats = {
    items: items.length,
    decorations: Array.isArray(scene.decorations) ? scene.decorations.length : 0,
    groups: counters.groups ?? 0,
    paths: counters.paths ?? 0,
    strokes: counters.strokes ?? 0,
    fills: counters.fills ?? 0,
    texts: counters.texts ?? 0,
    textPaths: counters.textPaths ?? 0,
    chars: counters.chars ?? 0,
    icons: counters.iconFallback ?? 0,
    images: 0,
    skipped:
      (counters.emptyGeometry ?? 0) +
      (counters.unknownKind ?? 0) +
      (counters.invisible ?? 0) +
      (counters.imagePending ?? 0) +
      (counters.badItem ?? 0) +
      (counters.emptyText ?? 0),
    imagePending: counters.imagePending ?? 0,
    byKind: { ...byKind },
    bytes,
    ms: Math.round((now() - t0) * 100) / 100,
    pixelRatio: ratio,
  }
  if (isDebug()) log('svg', stats)
  return { svg, stats }
}

/**
 * SVG 后端对象（与 `createCanvasBackend` 同形：`render(scene)` 返回 stats）。
 * 只是把「上一次的字符串」留住，方便导出对话框 / 出图工具取用。
 *
 * @param {Partial<typeof SVG_DEFAULTS>} [options]
 * @returns {{render:(scene:object)=>object, svg:()=>string|null, stats:()=>object|null,
 *           dataUrl:()=>string|null, blobUrl:()=>string|null, destroy:()=>void}}
 */
export function createSvgBackend(options = {}) {
  let lastSvg = null
  let lastStats = null
  let lastUrl = null
  return {
    render(scene) {
      const r = sceneToSvg(scene, options)
      lastSvg = r.svg
      lastStats = r.stats
      return r.stats
    },
    svg: () => lastSvg,
    stats: () => lastStats,
    /** `data:` URL：不依赖 Blob / URL.createObjectURL，file:// 下也能直接塞给 `<img>` */
    dataUrl() {
      if (!lastSvg) return null
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(lastSvg)}`
    },
    /** 同内容的 object URL（浏览器），用完记得 revoke —— 这里只负责生成 */
    blobUrl() {
      if (!lastSvg) return null
      if (typeof Blob !== 'function' || typeof URL === 'undefined' || !URL.createObjectURL) return null
      if (lastUrl) URL.revokeObjectURL(lastUrl)
      lastUrl = URL.createObjectURL(new Blob([lastSvg], { type: 'image/svg+xml' }))
      return lastUrl
    },
    destroy() {
      if (lastUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(lastUrl)
      lastSvg = null
      lastStats = null
      lastUrl = null
    },
  }
}
