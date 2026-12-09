/**
 * l6-ui 外壳（仿 PS 六行四列深色工作区）
 *
 * 只负责分区与挂载点，不持有任何业务状态。
 * 关键不变量：`.neo-canvas`（承载 `#map`）在 DOM 中排在标尺 `<canvas>` 之前，
 * 确保 `#app canvas` 始终命中主地图画布；视觉排布完全由 CSS Grid `grid-area` 决定。
 */

const MIN_DOCK_W = 220
const MAX_DOCK_W = 420

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * @param {{mount: HTMLElement}} options
 */
export function createShell({ mount }) {
  if (!mount) throw new Error('[shell] 需要 mount')

  const menu = element('div', 'neo-menubar')
  menu.setAttribute('role', 'menubar')
  menu.setAttribute('aria-label', '菜单栏')

  const options = element('div', 'neo-options')
  options.setAttribute('role', 'toolbar')
  options.setAttribute('aria-label', '工具选项')

  const rail = element('div', 'neo-rail')
  rail.setAttribute('role', 'toolbar')
  rail.setAttribute('aria-label', '工具')

  const doc = element('div', 'neo-doc')
  const tab = element('div', 'neo-doc__tab')
  const docName = element('span', 'neo-doc__name', '')
  const docScale = element('span', 'neo-doc__scale', '')
  tab.append(docName, docScale)
  const docSpacer = element('span', 'neo-doc__spacer')
  const docMeta = element('span', 'neo-doc__meta', '')
  doc.append(tab, docSpacer, docMeta)

  // 主画布槽位必须在标尺之前挂载，保证 `#app canvas` 恒指向 `#map`
  const canvas = element('div', 'neo-canvas')

  const corner = element('div', 'neo-ruler-corner', 'km')
  const rulerX = element('div', 'neo-ruler-x')
  const rulerY = element('div', 'neo-ruler-y')

  const dock = element('div', 'neo-dock')
  dock.setAttribute('aria-label', '面板')

  const resizer = element('div', 'neo-dock__resizer')
  resizer.title = '拖动调整面板宽度'
  dock.appendChild(resizer)

  const status = element('div', 'neo-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')

  mount.append(menu, options, rail, doc, canvas, corner, rulerX, rulerY, dock, status)

  // 外壳范围内不出现浏览器右键菜单；画布自己的菜单由工具发起。
  function onContextMenu(event) {
    event.preventDefault()
  }
  mount.addEventListener('contextmenu', onContextMenu)

  // 右侧停靠区拖拽调宽
  let dragging = false
  let startX = 0
  let startW = 268
  function onResizeDown(e) {
    if (e.button !== 0 || mount.classList.contains('is-dock-collapsed')) return
    e.preventDefault()
    dragging = true
    startX = e.clientX
    startW = dock.getBoundingClientRect().width || 268
    resizer.classList.add('is-dragging')
  }
  function onResizeMove(e) {
    if (!dragging) return
    const next = Math.max(MIN_DOCK_W, Math.min(MAX_DOCK_W, Math.round(startW + (startX - e.clientX))))
    mount.style.setProperty('--w-dock', `${next}px`)
  }
  function onResizeUp() {
    if (!dragging) return
    dragging = false
    resizer.classList.remove('is-dragging')
  }
  resizer.addEventListener('pointerdown', onResizeDown)
  window.addEventListener('pointermove', onResizeMove)
  window.addEventListener('pointerup', onResizeUp)

  function setDoc(next = {}) {
    docName.textContent = next.name ?? ''
    docScale.textContent = typeof next.scale === 'number' ? `@ ${Math.round(next.scale)}%` : ''
    if (next.meta !== undefined) docMeta.textContent = next.meta
  }

  function setRulersVisible(visible) {
    mount.classList.toggle('is-rulers-off', !visible)
  }

  function setRailWide(wide) {
    mount.classList.toggle('is-rail-wide', !!wide)
  }

  function setDockCollapsed(collapsed) {
    mount.classList.toggle('is-dock-collapsed', !!collapsed)
  }

  return {
    regions: { menu, options, rail, doc, canvas, corner, rulerX, rulerY, dock, status },
    setDoc,
    setRulersVisible,
    setRailWide,
    setDockCollapsed,
    destroy() {
      mount.removeEventListener('contextmenu', onContextMenu)
      resizer.removeEventListener('pointerdown', onResizeDown)
      window.removeEventListener('pointermove', onResizeMove)
      window.removeEventListener('pointerup', onResizeUp)
      menu.remove()
      options.remove()
      rail.remove()
      doc.remove()
      canvas.remove()
      corner.remove()
      rulerX.remove()
      rulerY.remove()
      dock.remove()
      status.remove()
    },
  }
}
