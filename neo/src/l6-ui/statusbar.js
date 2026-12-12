/**
 * l6-ui 状态栏（仿 PS 底部信息条）
 *
 * 左侧：缩放读数 | 实时世界坐标（km）| 选区摘要、吸附、拖动中、工具提示。
 * 右侧：操作联想。
 * `formatStatus` 与 `nextStep` 保持纯函数接口，node 单测与端到端脚本直接消费。
 */

import { nextStep } from './next-step.js'

function selectionSummary(selection) {
  const entries = selection?.paths?.groups ?? (Array.isArray(selection?.entries) ? selection.entries : [])
  if (!entries.length) return '选择：空'
  if (selection.level !== 'sub') return `选择：${entries.length} 个要素`
  const counts = { node: 0, segment: 0, ring: 0 }
  if (selection.paths) {
    counts.node = selection.paths.nodes
    counts.segment = selection.paths.segments
  } else for (const entry of entries) {
    if (entry && counts[entry.type] !== undefined) counts[entry.type] += 1
  }
  const bits = []
  if (counts.node) bits.push(`点 ${counts.node}`)
  if (counts.segment) bits.push(`段 ${counts.segment}`)
  if (counts.ring) bits.push(`环 ${counts.ring}`)
  return `选择：子级 ${bits.join(' / ') || '空'}`
}

const GAP = '　'

/**
 * 状态栏左侧一行。
 * @param {object} state store.getState()
 * @param {{hint?:string, gesture?:string|null}} [toolStatus]
 * @param {string} [notice]
 * @returns {string}
 */
export function formatStatus(state, toolStatus = {}, notice = '') {
  const parts = [selectionSummary(state?.selection)]
  parts.push(`吸附 ${state?.snap === false ? '关' : '开'}`)
  if (state?.transaction) parts.push('拖动中')
  const hint = typeof toolStatus?.hint === 'string' ? toolStatus.hint : ''
  if (hint) parts.push(hint)
  if (typeof notice === 'string' && notice) parts.push(notice)
  return parts.join(GAP)
}

/**
 * 格式化实时世界坐标。
 * @param {{x:number, y:number}|null} world
 * @returns {string}
 */
export function formatCoord(world) {
  if (!world || !Number.isFinite(world.x) || !Number.isFinite(world.y)) return 'X --  Y --'
  return `X ${world.x.toFixed(3)} km  Y ${world.y.toFixed(3)} km`
}

/**
 * 状态栏右侧的操作联想。
 * @param {object} state
 * @param {object} [toolStatus]
 */
export function formatNext(state, toolStatus = {}) {
  const step = nextStep(state, toolStatus)
  return step ? `下一步：${step}` : ''
}

function sep() {
  const el = document.createElement('span')
  el.className = 'neo-status__sep'
  return el
}

/**
 * 填充状态栏。
 * @param {{mount: HTMLElement, onCancelTask?: () => void}} options
 */
export function createStatusbar({ mount, onCancelTask } = {}) {
  if (!mount) throw new Error('[statusbar] 需要 mount')

  const zoom = document.createElement('span')
  zoom.className = 'neo-status__cell'
  zoom.textContent = '100%'

  const coord = document.createElement('span')
  coord.className = 'neo-status__coord'
  coord.textContent = formatCoord(null)

  const main = document.createElement('span')
  main.className = 'neo-status__main'

  // E-5.4：非模态内联长任务进度槽（空闲时 hidden，不弹遮罩窗）
  const taskWrap = document.createElement('span')
  taskWrap.className = 'neo-status__task'
  taskWrap.hidden = true
  const taskLabel = document.createElement('span')
  taskLabel.className = 'neo-status__task-label'
  const taskTrack = document.createElement('span')
  taskTrack.className = 'neo-status__task-track'
  const taskFill = document.createElement('span')
  taskFill.className = 'neo-status__task-fill'
  taskTrack.appendChild(taskFill)
  const taskPct = document.createElement('span')
  taskPct.className = 'neo-status__task-pct'
  const taskCancel = document.createElement('button')
  taskCancel.type = 'button'
  taskCancel.className = 'neo-status__task-cancel'
  taskCancel.textContent = '取消'
  taskCancel.addEventListener('click', () => {
    onCancelTask?.()
    taskCancel.blur()
  })
  taskWrap.append(taskLabel, taskTrack, taskPct, taskCancel)

  const next = document.createElement('span')
  next.className = 'neo-status__next'

  mount.append(zoom, sep(), coord, sep(), main, taskWrap, next)

  function setCoord(world) {
    coord.textContent = formatCoord(world)
  }

  function setTask(task) {
    if (!task) {
      taskWrap.hidden = true
      return
    }
    const pct = Math.round(Math.max(0, Math.min(1, Number(task.ratio) || 0)) * 100)
    taskLabel.textContent = task.stage ? `${task.label}（${task.stage}）` : task.label
    taskFill.style.width = `${pct}%`
    taskPct.textContent = `${pct}%`
    taskCancel.hidden = task.cancellable === false
    taskWrap.hidden = false
  }

  function update(state, toolStatus, notice = '', extra = {}) {
    if (typeof extra.scale === 'number') zoom.textContent = `${Math.round(extra.scale)}%`
    if (extra.world !== undefined) setCoord(extra.world)
    if (extra.task !== undefined) setTask(extra.task)
    main.textContent = formatStatus(state, toolStatus, notice)
    const step = formatNext(state, toolStatus)
    next.textContent = step
    next.hidden = !step || !taskWrap.hidden
    mount.title = toolStatus?.hint || ''
  }

  function destroy() {
    mount.textContent = ''
  }

  return { el: mount, zoom, coord, main, taskWrap, next, setCoord, setTask, update, destroy }
}
