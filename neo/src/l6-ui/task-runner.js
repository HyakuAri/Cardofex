/**
 * l6-ui · E-5.4 非模态长任务调度器（进度上报 + 主线程让出 + AbortController 取消）
 *
 * 用于大型 JSON 读写、大规模批量编辑与地块布尔合法化等可能耗时 >50ms 的操作，
 * 将实时进度投递给状态栏内联进度条，支持点「取消」或按 `Esc` 中止且不破坏当前工程状态。
 */

/** 让出一个完整绘制周期（rAF 后再排宏任务），确保浏览器真正把状态栏进度条画到屏幕上再进入下个计算分片 */
export function yieldToMain() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => setTimeout(resolve, 0))
    } else {
      setTimeout(resolve, 0)
    }
  })
}

export class TaskCancelledError extends Error {
  constructor(message = '任务已取消') {
    super(message)
    this.name = 'TaskCancelledError'
    this.cancelled = true
  }
}

/**
 * 创建单通道长任务运行器（同一时刻最多运行一个可取消长任务）。
 * @param {{ onChange?: (snapshot: object|null) => void }} [options]
 */
export function createTaskRunner(options = {}) {
  const onChange = typeof options.onChange === 'function' ? options.onChange : () => {}

  let active = null // { id, label, ratio, stage, controller, cancellable }
  let seq = 0

  function snapshot() {
    if (!active) return null
    return {
      id: active.id,
      label: active.label,
      ratio: active.ratio,
      stage: active.stage,
      cancellable: active.cancellable,
    }
  }

  function emit() {
    onChange(snapshot())
  }

  function cancel() {
    if (!active || !active.cancellable) return false
    active.controller.abort()
    return true
  }

  /**
   * 运行一个支持进度与取消的异步任务。
   * @param {{ label:string, cancellable?:boolean }} meta
   * @param {(ctx: { signal: AbortSignal, report: (ratio:number, stage?:string) => void, yieldFrame: () => Promise<void>, checkCancelled: () => void }) => Promise<any>} fn
   */
  async function run(meta, fn) {
    if (active) {
      throw new Error(`已有任务正在运行：${active.label}`)
    }
    const id = ++seq
    const controller = new AbortController()
    active = {
      id,
      label: String(meta?.label || '处理中'),
      ratio: 0,
      stage: '',
      controller,
      cancellable: meta?.cancellable !== false,
    }
    emit()

    const checkCancelled = () => {
      if (controller.signal.aborted) throw new TaskCancelledError()
    }

    const report = (ratio, stage = '') => {
      if (!active || active.id !== id) return
      const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : active.ratio
      active.ratio = clamped
      if (typeof stage === 'string') active.stage = stage
      emit()
    }

    const yieldFrame = async () => {
      checkCancelled()
      await yieldToMain()
      checkCancelled()
    }

    try {
      const result = await fn({ signal: controller.signal, report, yieldFrame, checkCancelled })
      checkCancelled()
      return { ok: true, cancelled: false, value: result }
    } catch (err) {
      if (err?.cancelled || err?.name === 'TaskCancelledError' || controller.signal.aborted) {
        return { ok: false, cancelled: true, value: null }
      }
      throw err
    } finally {
      if (active && active.id === id) {
        active = null
        emit()
      }
    }
  }

  return {
    run,
    cancel,
    isRunning: () => active !== null,
    getState: snapshot,
  }
}
