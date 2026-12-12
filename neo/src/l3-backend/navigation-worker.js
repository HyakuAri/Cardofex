import { createCanvasBackend } from './canvas.js'
import { createSpatialCache } from '../l2-scene/cull.js'
import { buildSceneWithStats } from '../l2-scene/build.js'
import { createLodPicker } from '../l1-lod/pick.js'
import { drawOrderFromScene } from '../l4-hit/features.js'

const canvas = new OffscreenCanvas(1, 1)
const backend = createCanvasBackend({ canvas })
const spatialCache = createSpatialCache()
const lodPicker = createLodPicker()
const project = { roads: [] }

self.onmessage = ({ data }) => {
  if (data.junctions) {
    project.junctions = data.junctions
    return
  }
  if (data.roads) {
    project.roads.push(...data.roads)
    return
  }
  const { key, view, arrows } = data
  const { scene, stats } = buildSceneWithStats(project, view, { spatialCache, lodPicker, arrows })
  backend.render(scene)
  const bitmap = canvas.transferToImageBitmap()
  const order = drawOrderFromScene(scene)
  self.postMessage({ key, stats, order, bitmap }, [bitmap])
}
