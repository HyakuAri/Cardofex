import { describe, expect, it, vi } from 'vitest'
import { createCanvasBackend } from '../../src/l3-backend/canvas.js'

/* ── 假 canvas / ctx：记录所有调用，用来断言"画了什么、用的是什么参数" ── */

function createFakeCtx() {
  const calls = []
  const ctx = {
    calls,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    setTransform(...a) {
      calls.push(['setTransform', ...a])
      ctx.transform = a
    },
    clearRect: (...a) => calls.push(['clearRect', ...a]),
    fillRect: (...a) => calls.push(['fillRect', ...a]),
    beginPath: () => calls.push(['beginPath']),
    moveTo: (...a) => calls.push(['moveTo', ...a]),
    lineTo: (...a) => calls.push(['lineTo', ...a]),
    bezierCurveTo: (...a) => calls.push(['bezierCurveTo', ...a]),
    closePath: () => calls.push(['closePath']),
    arc: (...a) => calls.push(['arc', ...a]),
    stroke: () => calls.push(['stroke', ctx.strokeStyle, ctx.lineWidth, ctx.lineCap, ctx.lineJoin]),
    fill: (rule) => calls.push(['fill', rule, ctx.fillStyle, ctx.globalAlpha]),
    setLineDash: (d) => {
      ctx.dash = d
      calls.push(['setLineDash', d])
    },
    translate: (...a) => calls.push(['translate', ...a]),
    rotate: (...a) => calls.push(['rotate', ...a]),
    fillText: (...a) => calls.push(['fillText', ...a]),
    strokeText: (...a) => calls.push(['strokeText', ...a]),
    measureText: (s) => ({ width: Array.from(String(s)).length * 8 }),
    drawImage: (...a) => calls.push(['drawImage', ...a]),
  }
  return ctx
}

function createFakeCanvas() {
  const ctx = createFakeCtx()
  const canvas = { width: 0, height: 0, style: {}, ctx, getContext: (type) => (type === '2d' ? ctx : null) }
  return canvas
}

const only = (calls, name) => calls.filter((c) => c[0] === name)

function makeView(over = {}) {
  return { scale: 1000, baseX: 0, baseY: 0, offsetX: 0, offsetY: 0, width: 100, height: 100, dpr: 1, ...over }
}

function makeScene(items = [], over = {}) {
  const view = over.view ?? makeView()
  return { view, zoom: view.scale / 1000, lodLevel: 0, key: 'test', items, decorations: [], images: [], ...over }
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

function lineItem(over = {}) {
  return {
    key: 'surface:road_1:0',
    kind: 'surface',
    z: [2, 0, 0, 0, 0],
    geometry: { type: 'polyline', points: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0], closed: false },
    style: style({ fill: '#FFFFFF', width: 8 }),
    ...over,
  }
}

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}

/* ── 测试 ───────────────────────────────────────────────────── */

describe('创建与尺寸', () => {
  it('没有 canvas 时明确报错', () => {
    expect(() => createCanvasBackend({})).toThrow(/需要 \{ canvas/)
  })

  it('resize 按 dpr 设置像素尺寸（CSS 尺寸 × dpr）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.resize(800, 600, 2)
    expect(canvas.width).toBe(1600)
    expect(canvas.height).toBe(1200)
    expect(canvas.style.width).toBe('800px')
    expect(canvas.style.height).toBe('600px')
  })

  it('render 会按 view.width/height/dpr 同步尺寸', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(makeScene([], { view: makeView({ width: 300, height: 200, dpr: 2 }) }))
    expect(canvas.width).toBe(600)
    expect(canvas.height).toBe(400)
  })
})

describe('绘制通路', () => {
  it('空 Scene：清屏但零 draw call', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(makeScene([]))
    expect(stats.items).toBe(0)
    expect(stats.drawCalls).toBe(0)
    expect(only(canvas.ctx.calls, 'clearRect').length).toBe(1)
  })

  it('surface：用 fill 色描路径，线宽 = CSS 宽 / scale（屏幕恒定宽度）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(makeScene([lineItem()]))
    expect(stats.drawCalls).toBe(1)
    expect(stats.strokes).toBe(1)
    const strokes = only(canvas.ctx.calls, 'stroke')
    expect(strokes.length).toBe(1)
    expect(strokes[0][1]).toBe('#FFFFFF') // 路面用 fill 色（第 2.4 节：描边差是反例）
    expect(strokes[0][2]).toBeCloseTo(8 / 1000, 12) // 8 CSS px @ 1000 px/km
    expect(strokes[0][3]).toBe('round')
  })

  it('casing：用 stroke 色，宽度含外扩', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        lineItem({
          key: 'casing:road_1:0',
          kind: 'casing',
          style: style({ stroke: '#BBC3BF', width: 8 + 2 * 1.44 }),
        }),
      ]),
    )
    const stroke = only(canvas.ctx.calls, 'stroke')[0]
    expect(stroke[1]).toBe('#BBC3BF')
    expect(stroke[2]).toBeCloseTo(10.88 / 1000, 12)
  })

  it('世界变换 = view 公式 × dpr', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas, dpr: 2 })
    backend.render(makeScene([lineItem()], { view: makeView({ dpr: 2, scale: 500, baseX: 10, baseY: 20, offsetX: 100, offsetY: 200 }) }))
    const transforms = only(canvas.ctx.calls, 'setTransform')
    const t = transforms[transforms.length - 1] // 最后一次是要素的世界变换（之前那次是清屏的恒等变换）
    // s = scale*dpr = 1000；e = dpr*(offsetX - baseX*scale) = 2*(100-5000) = -9800
    expect(t.slice(1)).toEqual([1000, 0, 0, 1000, -9800, 2 * (200 - 20 * 500)])
  })

  it('bezier：有手柄的段用 C，直线段用 L', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        lineItem({
          geometry: {
            type: 'bezier',
            points: [0, 0, 0, 0, 0, 0.3, 0.4, 1, 0, 0, 0.7, -0.4, 1, 0],
            closed: false,
          },
        }),
      ]),
    )
    expect(only(canvas.ctx.calls, 'bezierCurveTo').length).toBe(1)
    expect(only(canvas.ctx.calls, 'lineTo').length).toBe(0)
  })

  it('polyline：忽略手柄，全走 L', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        lineItem({
          geometry: { type: 'polyline', points: [0, 0, 0, 0, 0, 0.3, 0.4, 1, 0, 0, 0.7, -0.4, 1, 0], closed: false },
        }),
      ]),
    )
    expect(only(canvas.ctx.calls, 'bezierCurveTo').length).toBe(0)
    expect(only(canvas.ctx.calls, 'lineTo').length).toBe(1)
  })

  it('闭合路径 closePath，虚线按 scale 折算', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        lineItem({
          geometry: { type: 'polyline', points: [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1, 0], closed: true },
          style: style({ fill: '#5B8DEF', width: 8, dash: [12, 8] }),
        }),
      ]),
    )
    expect(only(canvas.ctx.calls, 'closePath').length).toBe(1)
    expect(canvas.ctx.dash).toEqual([12 / 1000, 8 / 1000])
  })

  it('area：evenodd 填充，洞走 subpaths', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const item = {
      key: 'area:region_1:0',
      kind: 'area',
      z: [0, -1, 2, 0, 0],
      geometry: {
        type: 'polygon',
        points: [0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 4, 0, 4, 0, 4, 4, 0, 4, 4, 4, 4],
        closed: true,
        subpaths: [[1, 1, 0, 1, 1, 1, 1, 2, 1, 0, 2, 1, 2, 1, 2, 1, 0, 2, 2, 2, 2]],
      },
      style: style({ fill: '#A1DAF3', stroke: 'none', width: 0 }),
    }
    const stats = backend.render(makeScene([item]))
    const fills = only(canvas.ctx.calls, 'fill')
    expect(fills.length).toBe(1)
    expect(fills[0][1]).toBe('evenodd')
    expect(fills[0][2]).toBe('#A1DAF3')
    expect(only(canvas.ctx.calls, 'moveTo').length).toBe(2) // 主块 + 1 个洞环
    expect(stats.fills).toBe(1)
  })

  it('区域有描边时才 stroke（第 2.4 节 E6：常态无描边）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const base = {
      key: 'area:region_1:0',
      kind: 'area',
      z: [0],
      geometry: { type: 'polygon', points: [0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1], closed: true },
    }
    backend.render(makeScene([{ ...base, style: style({ fill: '#CAEEC7', width: 0 }) }]))
    expect(only(canvas.ctx.calls, 'stroke').length).toBe(0)
    backend.render(makeScene([{ ...base, style: style({ fill: '#CAEEC7', stroke: '#000', width: 2 }) }]))
    expect(only(canvas.ctx.calls, 'stroke').length).toBe(1)
  })

  it('text：屏幕空间绘制、字号屏幕恒定、先描边后填充（paint-order）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(
      makeScene(
        [
          {
            key: 'label:road_1',
            kind: 'text',
            z: [4],
            geometry: { type: 'point', points: [5, 6], closed: false },
            style: style({ fill: '#333333', stroke: '#FFFFFF', width: 3, fontSize: 17, fontFamily: 'TestFont', textAlign: 'left' }),
            text: '建设大道',
          },
        ],
        { view: makeView({ dpr: 2 }) },
      ),
    )
    // 文字用 dpr 变换（不是世界变换），位置换算到屏幕坐标
    const transforms = only(canvas.ctx.calls, 'setTransform')
    expect(transforms[transforms.length - 1].slice(1)).toEqual([2, 0, 0, 2, 0, 0])
    const translate = only(canvas.ctx.calls, 'translate')[0]
    expect(translate.slice(1)).toEqual([5000, 6000])
    expect(canvas.ctx.font).toBe('17px TestFont')
    expect(canvas.ctx.textAlign).toBe('left')
    // 先 strokeText 再 fillText
    const strokeTextAt = canvas.ctx.calls.findIndex((c) => c[0] === 'strokeText')
    const fillTextAt = canvas.ctx.calls.findIndex((c) => c[0] === 'fillText')
    expect(strokeTextAt).toBeGreaterThan(-1)
    expect(fillTextAt).toBeGreaterThan(strokeTextAt)
    expect(stats.texts).toBe(1)
  })

  it('text：旋转取 transform 的旋转分量', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        {
          key: 'label:text_1',
          kind: 'text',
          z: [4],
          geometry: { type: 'point', points: [1, 1], closed: false },
          style: style({ fill: '#333333', stroke: 'none', width: 0, fontSize: 20 }),
          text: '北',
          transform: [0, 1, -1, 0, 0, 0], // 90°
        },
      ]),
    )
    const rotate = only(canvas.ctx.calls, 'rotate')[0]
    expect(rotate[1]).toBeCloseTo(Math.PI / 2, 12)
  })

  it('textPath（D13）：逐字排、每字一个 rotate，先 stroke 后 fill', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    // 世界 0..1 km、scale 1000 → 屏幕 1000 px；3 个字 × 8 px = 24 px，整段居中
    const points = []
    for (let i = 0; i <= 10; i++) {
      const x = i / 10
      points.push(x, 0.5, 0, x, 0.5, x, 0.5)
    }
    const stats = backend.render(
      makeScene([
        {
          key: 'label:road_1:0:0',
          kind: 'text',
          z: [4],
          geometry: { type: 'polyline', points, closed: false },
          style: style({ fill: '#333333', stroke: '#FFFFFF', width: 3 }),
          text: '中山路',
        },
      ]),
    )
    expect(stats.texts).toBe(1)
    expect(stats.glyphs).toBe(3)
    expect(only(canvas.ctx.calls, 'fillText').map((c) => c[1])).toEqual(['中', '山', '路'])
    // 两遍：所有 strokeText 都在第一个 fillText 之前
    const firstFill = canvas.ctx.calls.findIndex((c) => c[0] === 'fillText')
    const lastStroke = canvas.ctx.calls.map((c, i) => (c[0] === 'strokeText' ? i : -1)).filter((i) => i >= 0).pop()
    expect(lastStroke).toBeLessThan(firstFill)
    const translates = only(canvas.ctx.calls, 'translate')
    expect(translates).toHaveLength(6) // 3 字 × 2 遍
    expect(translates[0][1]).toBeGreaterThan(480) // 居中：(1000 − 24) / 2 + 4
    expect(translates[1][1]).toBeGreaterThan(translates[0][1])
  })

  it('icon：缺图时画确定性占位并计数（不静默）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(
      makeScene([
        {
          key: 'icon:poi_1',
          kind: 'icon',
          z: [4],
          geometry: { type: 'point', points: [2, 3], closed: false },
          style: style({ fill: '#E4572E' }),
        },
      ]),
    )
    const arc = only(canvas.ctx.calls, 'arc')[0]
    expect(arc[1]).toBe(2000) // 屏幕 x
    expect(arc[3]).toBe(3) // 占位半径（CSS px）
    expect(stats.iconFallback ?? stats.skipped).toBeTruthy()
    expect(stats.byKind.icon).toBe(1)
  })

  it('未知 kind：计数并告警，不抛错', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(makeScene([lineItem({ kind: 'weird' })]))
    expect(stats.skipped).toBe(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('按数组顺序绘制，不重排（第 4.3 节保证 3）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([
        lineItem({ key: 'a', style: style({ fill: '#111111', width: 4 }) }),
        lineItem({ key: 'b', style: style({ fill: '#222222', width: 4 }) }),
        lineItem({ key: 'c', style: style({ fill: '#333333', width: 4 }) }),
      ]),
    )
    expect(only(canvas.ctx.calls, 'stroke').map((c) => c[1])).toEqual(['#111111', '#222222', '#333333'])
  })

  it('decorations 画在 items 之后', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    backend.render(
      makeScene([lineItem({ key: 'base', style: style({ fill: '#111111', width: 2 }) })], {
        decorations: [lineItem({ key: 'sel', style: style({ fill: '#FF0000', width: 1 }) })],
      }),
    )
    expect(only(canvas.ctx.calls, 'stroke').map((c) => c[1])).toEqual(['#111111', '#FF0000'])
  })
})

describe('健壮性与可复现性', () => {
  it('缺字段的 style 会兜底，但不修改传入的 Scene（Scene 可重复渲染）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const item = lineItem()
    delete item.style.width
    const scene = deepFreeze(makeScene([item]))
    // 模块是严格模式：如果后端往冻结的 Scene 上写字段，这里会抛 TypeError
    expect(() => backend.render(scene)).not.toThrow()
  })

  it('同一 Scene 连渲染两次，调用序列一致', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const scene = makeScene([
      lineItem(),
      lineItem({ kind: 'casing', style: style({ stroke: '#BBC3BF', width: 10 }) }),
    ])
    backend.render(scene)
    const first = canvas.ctx.calls.length
    const firstCalls = JSON.stringify(canvas.ctx.calls.map((c) => c.slice(0, 3)))
    backend.render(scene)
    const secondCalls = JSON.stringify(canvas.ctx.calls.slice(first).map((c) => c.slice(0, 3)))
    expect(secondCalls).toBe(firstCalls)
  })

  it('render 参数非法时明确报错', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    expect(() => backend.render(null)).toThrow(/缺少 scene/)
    expect(() => backend.render({ view: { scale: 0 } })).toThrow(/scene.view 非法/)
  })

  it('统计字段齐全（规则 4：每帧有 fps / 耗时 / draw call）', () => {
    const canvas = createFakeCanvas()
    const backend = createCanvasBackend({ canvas })
    const stats = backend.render(makeScene([lineItem()]))
    for (const key of ['items', 'drawCalls', 'strokes', 'fills', 'texts', 'skipped', 'byKind', 'ms', 'fps']) {
      expect(stats).toHaveProperty(key)
    }
    expect(typeof stats.ms).toBe('number')
    expect(stats.ms).toBeGreaterThanOrEqual(0)
    expect(backend.stats()).toBe(stats)
    expect(typeof backend.fps()).toBe('number')
  })
})
