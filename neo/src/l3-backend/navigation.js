// 大型纯道路工程在导航结束后后台重绘。分批发送不可变快照，
// 每次只保留最新视图。切换工程时立即终止旧线程，失败则走同步渲染。
export function createNavigationRenderer(redraw) {
  let worker, project, timer, request, frame
  let busy = false
  let failed = false

  function reset() {
    clearTimeout(timer)
    worker?.terminate()
    worker = project = request = null
    frame?.bitmap.close()
    frame = null
    busy = false
  }

  function fail() {
    failed = true
    reset()
    redraw()
  }

  function send() {
    if (busy || !request || !worker) return
    busy = true
    worker.postMessage(request)
  }

  function start(snapshot) {
    project = snapshot
    worker = new Worker(new URL('./navigation-worker.js', import.meta.url), { type: 'module' })
    worker.onerror = fail
    const current = worker
    worker.onmessage = ({ data }) => {
      if (current !== worker) { data.bitmap.close(); return }
      busy = false
      if (data.key !== request?.key) {
        data.bitmap.close()
        send()
        return
      }
      frame = data
      redraw()
    }
    busy = true
    worker.postMessage({ junctions: project.junctions ?? [] })
    let offset = 0
    function upload() {
      try {
        const roads = snapshot.roads.slice(offset, offset + 800)
        worker.postMessage({ roads })
        offset += roads.length
        if (offset < snapshot.roads.length) timer = setTimeout(upload, 0)
        else {
          busy = false
          send()
        }
      } catch {
        fail()
      }
    }
    upload()
  }

  return {
    reset,
    get(snapshot, key, view, arrows) {
      if (failed || typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined') return null
      if (project !== snapshot) {
        reset()
        if (snapshot.roads.length < 12000 ||
            ['regions', 'basemaps', 'rails', 'stations', 'pois', 'texts'].some(k => snapshot[k]?.length) ||
            snapshot.roads.some(r => r.nameCustom && r.name)) return null
        try { start(snapshot) } catch { fail(); return null }
        if (failed) return null
      }
      if (frame?.key === key) {
        const ready = frame
        frame = request = null
        return ready
      }
      frame?.bitmap.close()
      frame = null
      request = { key, view: { ...view }, arrows }
      send()
      return { pending: true }
    },
  }
}
