import { describe, expect, it, vi } from 'vitest'
import { SVG_DEFAULTS, createSvgBackend, sceneToSvg } from '../../src/l3-backend/svg.js'

/* ── 手工 Scene 构造（D 线不依赖 build；波次 2 之前只能手搭，见 HANDOFF「临时件命名」） ── */

function makeView(over = {}) {
  return { scale: 200, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 400, height: 200, dpr: 1, ...over }
}

function style(over = {}) {
  return {
    fill: 'none',
    stroke: 'none',
    width: 0,
    dash: null,
    opacity: 1,
    lineCap: 'round',
    lineJoin: 'round',
    fontSize: 17,
    fontFamily: 'sans-serif',
    ...over,
  }
}

/** stride 7：两点直线（手柄 = 自身坐标） */
function straight(x0, y0, x1, y1, z = 0) {
  return [x0, y0, z, x0, y0, x0, y0, x1, y1, z, x1, y1, x1, y1]
}

function lineItem(over = {}) {
  return {
    key: 'surface:road_1:0',
    kind: 'surface',
    z: [0, 2, 0, 0, 0],
    geometry: { type: 'polyline', points: straight(0, 0.5, 1, 0.5), closed: false },
    style: style({ fill: '#FFFFFF', width: 8 }),
    ...over,
  }
}

function makeScene(items = [], over = {}) {
  const view = over.view ?? makeView()
  return { view, zoom: view.scale / 1000, lodLevel: 1, key: 'test', items, decorations: [], images: [], ...over }
}

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}

const count = (hay, needle) => hay.split(needle).length - 1

/** 取某个 `attr="..."` 的值（第一个匹配） */
function attr(svg, name) {
  const m = svg.match(new RegExp(`${name}="([^"]*)"`))
  return m ? m[1] : null
}

/* ── 文档骨架 ───────────────────────────────────────────────── */

describe('文档骨架（D16.2：导出范围 = 当前视口，screen px）', () => {
  it('输出自包含的 <svg>：xmlns（含 xlink）+ width/height + viewBox 都是视口尺寸', () => {
    const { svg } = sceneToSvg(makeScene([lineItem()]))
    expect(svg.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain('xmlns:xlink="http://www.w3.org/1999/xlink"')
    expect(svg).toContain('width="400" height="200"')
    expect(svg).toContain('viewBox="0 0 400 200"')
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true)
  })

  it('pixelRatio 只放大 width/height，viewBox 与几何都不变（矢量稿 2× 输出）', () => {
    const a = sceneToSvg(makeScene([lineItem()]))
    const b = sceneToSvg(makeScene([lineItem()]), { pixelRatio: 2 })
    expect(b.svg).toContain('width="800" height="400"')
    expect(b.svg).toContain('viewBox="0 0 400 200"')
    // 几何与线宽不受倍率影响（矢量缩放，不是重画）
    const dA = attr(a.svg, 'd')
    const dB = attr(b.svg, 'd')
    expect(dB).toBe(dA)
    expect(b.svg).toContain('stroke-width="8"')
  })

  it('background 写成最底层的 rect；不给则不写', () => {
    const withBg = sceneToSvg(makeScene([]), { background: '#ffffff' })
    expect(withBg.svg).toContain('<rect x="0" y="0" width="400" height="200" fill="#ffffff"/>')
    const noBg = sceneToSvg(makeScene([]))
    expect(noBg.svg).not.toContain('<rect')
  })

  it('空 Scene 也是合法文档：零 path、零组', () => {
    const { svg, stats } = sceneToSvg(makeScene([]))
    expect(count(svg, '<path')).toBe(0)
    expect(count(svg, '<g ')).toBe(0)
    expect(stats.items).toBe(0)
    expect(stats.paths).toBe(0)
    expect(stats.bytes).toBeGreaterThan(0)
  })
})

/* ── 路径串 ─────────────────────────────────────────────────── */

describe('路径串（世界 → 屏幕，第 4.6 节）', () => {
  it('polyline 走 L，不产生 C（手柄被忽略）', () => {
    const pts = [0, 0, 0, 0, 0, 0.3, 0.4, 1, 0, 0, 0.7, -0.4, 1, 0]
    const { svg } = sceneToSvg(makeScene([lineItem({ geometry: { type: 'polyline', points: pts, closed: false } })]))
    expect(svg).toContain('d="M0 0L200 0"')
    expect(svg).not.toContain('C')
  })

  it('bezier 有手柄时走 C，四个控制点都换算到屏幕', () => {
    // 世界 (0,0) C (0.25,0) (0.75,0) (1,0)；scale 200 → 0 → 200
    const pts = [0, 0, 0, 0, 0, 0.25, 0, 1, 0, 0, 0.75, 0, 1, 0]
    const { svg } = sceneToSvg(makeScene([lineItem({ geometry: { type: 'bezier', points: pts, closed: false } })]))
    expect(svg).toContain('d="M0 0C50 0 150 0 200 0"')
    expect(count(svg, 'C')).toBe(1)
  })

  it('屏幕坐标 = (world − base) × scale + offset（View 公式）', () => {
    const view = makeView({ scale: 100, baseX: 1, baseY: 2, offsetX: 10, offsetY: 20 })
    const { svg } = sceneToSvg(
      makeScene([lineItem({ geometry: { type: 'polyline', points: straight(1, 2, 2, 3), closed: false } })], { view }),
    )
    // (1,2) → (10,20)； (2,3) → ((2−1)*100+10, (3−2)*100+20) = (110,120)
    expect(svg).toContain('d="M10 20L110 120"')
  })

  it('闭合路在末尾补最后一段并 Z', () => {
    const ring = [...straight(0, 0, 1, 0), 1, 1, 0, 1, 1, 1, 1]
    const { svg } = sceneToSvg(makeScene([lineItem({ geometry: { type: 'polygon', points: ring, closed: true } })]))
    expect(svg).toContain('d="M0 0L200 0L200 200L0 0Z"')
  })

  it('subpaths（洞 / 副块）进同一个 path，配 fill-rule="evenodd"', () => {
    const outer = [
      ...straight(0, 0, 1, 0),
      1, 1, 0, 1, 1, 1, 1,
    ]
    const hole = [...straight(0.25, 0.25, 0.5, 0.25), 0.5, 0.5, 0, 0.5, 0.5, 0.5, 0.5]
    const { svg } = sceneToSvg(
      makeScene([
        lineItem({
          key: 'area:region_1:0',
          kind: 'area',
          z: [-10, 0, 0, 0, 0],
          geometry: { type: 'polygon', points: outer, closed: true, subpaths: [hole] },
          style: style({ fill: '#CAEEC7' }),
        }),
      ]),
    )
    expect(svg).toContain('fill-rule="evenodd"')
    expect(count(svg, 'M')).toBe(2) // 主环 + 洞
    expect(count(svg, 'Z')).toBe(2)
  })
})

/* ── 描边与样式 ─────────────────────────────────────────────── */

describe('描边与样式（与 canvas 后端逐项等价）', () => {
  it('surface 用 style.fill 描边、casing 用 style.stroke（路面是描出来的带子）', () => {
    const { svg } = sceneToSvg(makeScene([lineItem()]))
    expect(svg).toContain('stroke="#FFFFFF"')
    const casing = sceneToSvg(makeScene([lineItem({ kind: 'casing', style: style({ stroke: '#BBC3BF', width: 9 }) })]))
    expect(casing.svg).toContain('stroke="#BBC3BF"')
  })

  it('stroke-width = style.width（CSS px 直接用，不除 scale）', () => {
    const { svg } = sceneToSvg(makeScene([lineItem({ style: style({ fill: '#111111', width: 6.5 }) })]))
    expect(svg).toContain('stroke-width="6.5"')
  })

  it('lineCap / lineJoin 原样写进属性（端帽压制靠它）', () => {
    const { svg } = sceneToSvg(
      makeScene([lineItem({ style: style({ fill: '#111111', width: 4, lineCap: 'butt', lineJoin: 'bevel' }) })]),
    )
    expect(svg).toContain('stroke-linecap="butt"')
    expect(svg).toContain('stroke-linejoin="bevel"')
  })

  it('dash 写 stroke-dasharray；null 不写', () => {
    const withDash = sceneToSvg(makeScene([lineItem({ style: style({ fill: '#111111', width: 2, dash: [12, 8] }) })]))
    expect(withDash.svg).toContain('stroke-dasharray="12 8"')
    const noDash = sceneToSvg(makeScene([lineItem()]))
    expect(noDash.svg).not.toContain('stroke-dasharray')
  })

  it('opacity：1 不写；0 跳过整项并计 invisible', () => {
    const half = sceneToSvg(makeScene([lineItem({ style: style({ fill: '#111111', width: 4, opacity: 0.5 }) })]))
    expect(half.svg).toContain('opacity="0.5"')
    const none = sceneToSvg(makeScene([lineItem({ style: style({ fill: '#111111', width: 4, opacity: 0 }) })]))
    expect(none.svg).not.toContain('<path')
    expect(none.stats.skipped).toBe(1)
  })

  it('颜色为 none / 空 时整项跳过并计数（不写一个看不见的图元）', () => {
    const { svg, stats } = sceneToSvg(makeScene([lineItem({ style: style({ fill: 'none', width: 4 }) })]))
    expect(svg).not.toContain('<path')
    expect(stats.skipped).toBe(1)
  })

  it('area 常态无描边（第 2.4 节 E6）：没有 stroke 属性', () => {
    const item = lineItem({
      key: 'area:region_1:0',
      kind: 'area',
      z: [-10, 0, 0, 0, 0],
      geometry: { type: 'polygon', points: [...straight(0, 0, 1, 0), 1, 1, 0, 1, 1, 1, 1], closed: true },
      style: style({ fill: '#A1DAF3' }),
    })
    const { svg, stats } = sceneToSvg(makeScene([item]))
    expect(svg).toContain('fill="#A1DAF3"')
    expect(svg).not.toContain('stroke=')
    expect(stats.fills).toBe(1)
    expect(stats.strokes).toBe(0)
  })
})

/* ── 文字（D16） ────────────────────────────────────────────── */

describe('文字 · textPath（决策 D16）', () => {
  /** 一条 3 节点的折线（有转角，用来验证 textLength = 弧长而不是弦长） */
  function labelItem(over = {}) {
    const points = [...straight(0, 0.5, 0.5, 0.5), 1, 0.5, 0, 1, 0.5, 1, 0.5]
    return {
      key: 'label:road_1:0:0',
      kind: 'text',
      z: [9, 4, 0, 0, 0],
      geometry: { type: 'polyline', points, closed: false },
      style: style({ fill: '#24303C', stroke: '#FFFFFF', width: 3, textAlign: 'center' }),
      text: '中山大道',
      ...over,
    }
  }

  it('路径进 <defs>，文字用 <textPath>（不是逐字 <text>）', () => {
    const { svg, stats } = sceneToSvg(makeScene([labelItem()]))
    expect(svg).toContain('<defs>')
    expect(svg).toMatch(/<path id="[^"]+" d="M0 100L100 100L200 100"\/>/)
    expect(svg).toContain('<textPath href="#')
    expect(stats.textPaths).toBe(1)
    expect(stats.texts).toBe(1)
    expect(stats.chars).toBe(4)
  })

  it('startOffset=50% + text-anchor=middle + textLength + lengthAdjust=spacing（D16.1–16.3）', () => {
    const { svg } = sceneToSvg(makeScene([labelItem()]))
    expect(svg).toContain('startOffset="50%"')
    expect(svg).toContain('text-anchor="middle"')
    expect(svg).toContain('lengthAdjust="spacing"')
    // 3 节点折线：0→100 px + 100→200 px = 200 px（弧长，不是首尾弦长 200 的巧合）
    expect(attr(svg, 'textLength')).toBe('200')
  })

  it('textLength 用弧长：折线长度 ≠ 弦长', () => {
    const points = [
      0, 0, 0, 0, 0, 0, 0, // (0,0)
      0.5, 0, 0, 0.5, 0, 0.5, 0, // (0.5,0)
      0.5, 0.5, 0, 0.5, 0.5, 0.5, 0.5, // (0.5,0.5) 直角
    ]
    const { svg } = sceneToSvg(makeScene([labelItem({ geometry: { type: 'polyline', points, closed: false } })]))
    // 100 + 100 = 200；弦长 = √2×100 ≈ 141.42
    expect(attr(svg, 'textLength')).toBe('200')
  })

  it('白描边默认 paint-order="stroke"（一次绘制）；layers 模式叠两层 <text>', () => {
    const one = sceneToSvg(makeScene([labelItem()]))
    expect(one.svg).toContain('paint-order="stroke"')
    expect(count(one.svg, '<text ')).toBe(1)

    const two = sceneToSvg(makeScene([labelItem()]), { textHalo: 'layers' })
    expect(two.svg).not.toContain('paint-order')
    expect(count(two.svg, '<text ')).toBe(2)
    // 第一层只有描边，第二层只有填充；两层引用同一条 defs 路径
    const texts = two.svg.match(/<text [^>]*>.*?<\/text>/g) ?? []
    expect(texts).toHaveLength(2)
    expect(texts[0]).toContain('fill="none"')
    expect(texts[0]).toContain('stroke="#FFFFFF"')
    expect(texts[1]).toContain('fill="#24303C"')
    expect(texts[1]).not.toContain('stroke-width')
    // 每层都同时写 href（SVG2）与 xlink:href（SVG1.1，AI 只认这个），指向同一条路径
    const hrefs = [...two.svg.matchAll(/href="#([^"]+)"/g)].map((m) => m[1])
    expect(hrefs).toHaveLength(4)
    expect(new Set(hrefs).size).toBe(1)
  })

  it('没有白描边时不写 stroke / paint-order', () => {
    const { svg } = sceneToSvg(makeScene([labelItem({ style: style({ fill: '#24303C', textHalo: null }) })]))
    expect(svg).not.toContain('paint-order')
    expect(svg).not.toContain('stroke-width')
  })

  it('text + point：translate 定位、rotate 取 transform 的旋转分量、anchor 跟 textAlign', () => {
    const item = labelItem({
      key: 'label:text_1',
      geometry: { type: 'point', points: [1, 2], closed: false },
      transform: [0, 1, -1, 0, 0, 0], // 90°
      style: style({ fill: '#333333', textAlign: 'left', fontSize: 20 }),
      text: '北',
    })
    const { svg } = sceneToSvg(makeScene([item]))
    expect(svg).toContain('transform="translate(200 400) rotate(90)"')
    expect(svg).toContain('text-anchor="start"')
    expect(svg).toContain('font-size="20"')
    expect(svg).toContain('>北</text>')
  })

  it('文本与属性里的 XML 特殊字符被转义（AI / Inkscape 打开不炸）', () => {
    const { svg } = sceneToSvg(makeScene([labelItem({ text: 'A&B <c> "d"' })]))
    expect(svg).toContain('A&amp;B &lt;c&gt; &quot;d&quot;')
    expect(svg).not.toContain('<c>')
  })

  it('空文字：跳过并计 emptyText', () => {
    const { stats } = sceneToSvg(makeScene([labelItem({ text: '' })]))
    expect(stats.texts).toBe(0)
    expect(stats.skipped).toBe(1)
  })
})

/* ── 图标 / 位图 ────────────────────────────────────────────── */

describe('图标与位图', () => {
  it('icon 画成与 canvas 同一半径的占位圆（像素 diff 才可比）', () => {
    const item = {
      key: 'icon:poi_1',
      kind: 'icon',
      z: [9, 4, 0, 0, 0],
      geometry: { type: 'point', points: [1, 1.5], closed: false },
      style: style({ fill: '#E4572E' }),
    }
    const { svg, stats } = sceneToSvg(makeScene([item]))
    expect(svg).toContain('<circle cx="200" cy="300" r="3" fill="#E4572E"/>')
    expect(stats.icons).toBe(1)
  })

  it('image（底图）不内嵌：计数 + 告警，绝不静默丢失（SceneImage 缺 width/height）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const item = {
      key: 'image:basemap_1',
      kind: 'image',
      z: [9, 5, 0, 0, 0],
      imageId: 'basemap_1',
      geometry: { type: 'point', points: [0, 0], closed: false },
      style: style(),
    }
    const { svg, stats } = sceneToSvg(makeScene([item]))
    expect(svg).not.toContain('<image')
    expect(stats.imagePending).toBe(1)
    expect(stats.skipped).toBe(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('未知 kind：计数 + 告警，不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { stats } = sceneToSvg(makeScene([lineItem({ kind: 'weird' })]))
    expect(stats.skipped).toBe(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

/* ── 分组（B4 未加 group 字段，D16.3 的过渡口径） ───────────── */

describe('分组（只合并连续同类项，绝不重排）', () => {
  function trio() {
    return [
      lineItem({ key: 'a', kind: 'casing', style: style({ stroke: '#AAA', width: 10 }) }),
      lineItem({ key: 'b', kind: 'surface', style: style({ fill: '#111', width: 8 }) }),
      lineItem({ key: 'c', kind: 'casing', style: style({ stroke: '#BBB', width: 10 }) }),
    ]
  }

  it('从 z[0] + kind 推组名；中间的组切换会开新 <g>（同名加 -2，id 唯一）', () => {
    const { svg, stats } = sceneToSvg(makeScene(trio()))
    const ids = [...svg.matchAll(/<g id="([^"]+)"/g)].map((m) => m[1])
    expect(ids).toEqual(['ground-casing', 'ground-surface', 'ground-casing-2'])
    expect(stats.groups).toBe(3)
    // 顺序铁律：绘制顺序与 items 完全一致
    expect(svg.indexOf('#AAA')).toBeLessThan(svg.indexOf('#111'))
    expect(svg.indexOf('#111')).toBeLessThan(svg.indexOf('#BBB'))
  })

  it('item.group 优先于 z/kind（波次 2 的 decorate 加了字段就直接用）', () => {
    const items = trio().map((it, i) => ({ ...it, group: i === 2 ? 'roads' : 'roads' }))
    const { svg } = sceneToSvg(makeScene(items))
    const ids = [...svg.matchAll(/<g id="([^"]+)"/g)].map((m) => m[1])
    expect(ids).toEqual(['roads'])
  })

  it('组名里的非法字符被洗成合法 id', () => {
    const { svg } = sceneToSvg(makeScene([lineItem({ group: 'my group/1:2' })]))
    expect(svg).toContain('<g id="my-group-1-2"')
  })

  it('decorations 单独成组（前缀 deco-），且排在 items 之后', () => {
    const { svg, stats } = sceneToSvg(
      makeScene([lineItem({ style: style({ fill: '#111', width: 4 }) })], {
        decorations: [lineItem({ key: 'sel', style: style({ fill: '#F00', width: 2 }) })],
      }),
    )
    expect(svg).toContain('<g id="deco-ground-surface"')
    expect(svg.indexOf('#111')).toBeLessThan(svg.indexOf('#F00'))
    expect(stats.decorations).toBe(1)
  })

  it('includeDecorations=false 时不输出叠加层', () => {
    const { svg, stats } = sceneToSvg(
      makeScene([], { decorations: [lineItem({ style: style({ fill: '#F00', width: 2 }) })] }),
      { includeDecorations: false },
    )
    expect(svg).not.toContain('#F00')
    expect(stats.groups).toBe(0)
  })
})

/* ── 健壮性与可复现性 ───────────────────────────────────────── */

describe('健壮性与可复现性（规则 4 / 契约第 4.3 节）', () => {
  it('同一 Scene 两次输出逐字节相同（可哈希）', () => {
    const scene = makeScene([
      lineItem(),
      lineItem({ key: 'label:road_1:0:0', kind: 'text', geometry: { type: 'polyline', points: straight(0, 0, 1, 0), closed: false }, style: style({ fill: '#333', stroke: '#fff', width: 3 }), text: '中山路' }),
    ])
    expect(sceneToSvg(scene).svg).toBe(sceneToSvg(scene).svg)
  })

  it('不修改传入的 Scene（冻结后也不抛）', () => {
    const scene = deepFreeze(makeScene([lineItem()]))
    expect(() => sceneToSvg(scene)).not.toThrow()
  })

  it('参数非法时明确报错', () => {
    expect(() => sceneToSvg(null)).toThrow(/缺少 scene/)
    expect(() => sceneToSvg({ view: { scale: 0 } })).toThrow(/scene\.view 非法/)
    expect(() => sceneToSvg({ view: { scale: 1, width: 0, height: 0 } })).toThrow(/width\/height/)
  })

  it('stats 字段齐全（规则 4：每批都要有可观测数字）', () => {
    const { stats } = sceneToSvg(makeScene([lineItem()]))
    for (const key of ['items', 'groups', 'paths', 'strokes', 'fills', 'texts', 'textPaths', 'skipped', 'byKind', 'bytes', 'ms']) {
      expect(stats).toHaveProperty(key)
    }
    expect(stats.bytes).toBeGreaterThan(0)
    expect(stats.ms).toBeGreaterThanOrEqual(0)
    expect(stats.byKind.surface).toBe(1)
  })

  it('缺字段的 style 不炸（后端兜底，不写 NaN）', () => {
    const item = lineItem()
    delete item.style.width
    delete item.style.lineCap
    const { svg } = sceneToSvg(makeScene([item]))
    expect(svg).not.toContain('NaN')
    expect(svg).toContain('stroke-width="0"')
  })

  it('createSvgBackend：render / svg / dataUrl / destroy', () => {
    const backend = createSvgBackend({ background: '#fff' })
    expect(backend.svg()).toBeNull()
    expect(backend.dataUrl()).toBeNull()
    const stats = backend.render(makeScene([lineItem()]))
    expect(stats.paths).toBe(1)
    expect(backend.svg()).toContain('<svg')
    const url = backend.dataUrl()
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true)
    expect(decodeURIComponent(url.slice(38))).toContain('<svg')
    backend.destroy()
    expect(backend.svg()).toBeNull()
  })

  it('SVG_DEFAULTS 是冻结的缺省值（装配层不会误改全局）', () => {
    expect(Object.isFrozen(SVG_DEFAULTS)).toBe(true)
    expect(SVG_DEFAULTS.pixelRatio).toBe(1)
    expect(SVG_DEFAULTS.textHalo).toBe('paint-order')
  })
})
