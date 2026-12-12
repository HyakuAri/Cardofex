// Run from neo with node tools/bench-selection.mjs [raw|raise|curve].
// The raw mode also exercises the legacy materialized-array interface.
import assert from 'node:assert/strict'
import { createView } from '../src/l0-geom/view.js'
import { boxTest } from '../src/l4-hit/index.js'
import { nodeEntry, raiseToFeatures, settleBox } from '../src/l4-hit/selection.js'
import { applyBoxSelect } from '../src/l4-tools/box-select.js'

const mode = process.argv[2] ?? 'box'
const roads = Array.from({ length: 40000 }, (_, i) => {
  const points = []
  for (let n = 0; n < 50; n++) {
    const x = i % 200 + n / 50
    const y = Math.floor(i / 200) + (mode === 'curve' ? 0.1 * Math.sin(n * 0.2) : 0)
    const d = mode === 'curve' ? 0.005 : 0
    points.push(x, y, 0, x - d, y - d / 5, x + d, y + d / 5)
  }
  return { id: 'road_' + i, points, closed: false }
})
const project = { roads }
const view = createView({ width: 1200, height: 1200, scale: 5, offsetX: 5, offsetY: 5 })
const rect = { minX: 4, minY: 4, maxX: 1010, maxY: 1010 }
const modifiers = { ctrl: true }
function timed(label, fn) {
  const t = performance.now()
  const result = fn()
  console.log(label, (performance.now() - t).toFixed(1), 'ms, peak RSS', Math.round(process.resourceUsage().maxRSS / 1024), 'MiB')
  return result
}
if (mode === 'raw') {
  const candidates = timed('hit', () => boxTest(project, view, rect, { order: roads.map(r => r.id) }).candidates)
  const { selection } = timed('settle', () => settleBox(project, null, candidates, modifiers))
  assert.equal(selection.entries.length, 3960000)
  assert.ok(selection.entries.every((e, i) => e === candidates[i]))
  assert.equal(selection.active, candidates.at(-1))
} else if (mode === 'raise') {
  const entries = roads.flatMap(r => Array.from({ length: 50 }, (_, n) => nodeEntry('road', r.id, n)))
  for (let i = 0; i < 3; i++) {
    const result = timed('raise', () => raiseToFeatures({ entries, active: entries[1234500] }))
    assert.equal(result.entries.length, 40000)
    assert.equal(result.active.id, roads[24690].id)
  }
} else {
  const boxCache = {}
  const run = (selection, area, mods = modifiers) => applyBoxSelect({ project, view, rect: area, selection, modifiers: mods, boxCache })
  const input = timed('full cold', () => run(null, rect))
  assert.equal(input.count, 3960000)
  const full = timed('full warm', () => run(input.selection, rect))
  const raised = timed('raise', () => raiseToFeatures(full.selection))
  assert.equal(raised.entries.length, roads.length)
  const local = { ...rect, maxX: 54.95, maxY: 53 }
  const cut = timed('subtract', () => run(raised, local, { ctrl: true, alt: true }))
  assert.equal(cut.selection.paths.count, 3960000 - 9900)
  const again = timed('add', () => run(cut.selection, local, { ctrl: true, shift: true }))
  assert.equal(again.selection.paths.count, 3960000)
  assert.equal(timed('replace', () => run(raised, local)).count, 9900)
}
