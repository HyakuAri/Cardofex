/**
 * l6-ui 顶部菜单栏（仿 PS 菜单栏）
 *
 * 只放已接线的真实动作：编辑 / 视图 / 窗口。不出现空按钮或未接线的占位菜单。
 * 点击只向 bus 发 action，状态勾选由装配层在 update(state) 里刷入。
 */

import { icon } from './icons.js'

const MENUS = [
  {
    id: 'file',
    label: '文件',
    items: [
      { id: 'file-new', action: 'file-new', label: '新建地图' },
      { id: 'file-open', action: 'file-open', label: '打开存档（Ctrl+O）' },
      { sep: true },
      { id: 'file-save', action: 'file-save', label: '保存存档（Ctrl+S）' },
      { id: 'file-export-vector', action: 'file-export-vector', label: '导出纯矢量 JSON' },
    ],
  },
  {
    id: 'edit',
    label: '编辑',
    items: [
      { id: 'undo', action: 'undo', label: '撤销（Ctrl+Z）' },
      { id: 'redo', action: 'redo', label: '重做（Ctrl+Y）' },
      { sep: true },
      { id: 'edit-cut', action: 'edit-cut', label: '剪切（Ctrl+X）' },
      { id: 'edit-copy', action: 'edit-copy', label: '复制（Ctrl+C）' },
      { id: 'edit-paste', action: 'edit-paste', label: '粘贴（Ctrl+V）' },
      { sep: true },
      { id: 'clear-selection', action: 'clear-selection', label: '取消选择' },
    ],
  },
  {
    id: 'view',
    label: '视图',
    items: [
      { id: 'fit', action: 'fit', label: '适合画面' },
      { id: 'zoom-in', action: 'zoom-in', label: '放大' },
      { id: 'zoom-out', action: 'zoom-out', label: '缩小' },
      { id: 'zoom-100', action: 'zoom-set', value: 100, label: '实际比例' },
      { sep: true },
      { id: 'toggle-grid', action: 'toggle-grid', label: '参考网格', check: 'grid' },
      { id: 'toggle-rulers', action: 'toggle-rulers', label: '标尺', check: 'rulers' },
      { id: 'toggle-scalebar', action: 'toggle-scalebar', label: '比例尺', check: 'scalebar' },
      { id: 'toggle-arrows', action: 'toggle-arrows', label: '方向箭头', check: 'arrows' },
      { sep: true },
      { id: 'rail-scale-auto', action: 'rail-scale-mode', value: 'auto', label: '轨道自动比例', check: 'railScaleAuto' },
      { id: 'rail-scale-macro', action: 'rail-scale-mode', value: 'macro', label: '轨道宏观视图', check: 'railScaleMacro' },
      { id: 'rail-scale-micro', action: 'rail-scale-mode', value: 'micro', label: '轨道微观视图', check: 'railScaleMicro' },
      { sep: true },
      { id: 'paper-dark', action: 'paper-set', value: 'dark', label: '深色画布', check: 'paperDark' },
      { id: 'paper-warm', action: 'paper-set', value: 'warm', label: '浅米纸底', check: 'paperWarm' },
      { id: 'paper-white', action: 'paper-set', value: 'white', label: '纯白纸底', check: 'paperWhite' },
      { sep: true },
      { id: 'debug', action: 'debug', label: '调试可见性', check: 'debug' },
    ],
  },
  {
    id: 'window',
    label: '窗口',
    items: [
      { id: 'tab-props', action: 'dock-tab', value: 'props', label: '属性面板' },
      { id: 'tab-styles', action: 'dock-tab', value: 'styles', label: '样式面板' },
      { id: 'tab-structure', action: 'dock-tab', value: 'structure', label: '结构面板' },
      { sep: true },
      { id: 'tab-layers', action: 'dock-tab', value: 'layers', label: '图层面板' },
      { id: 'tab-history', action: 'dock-tab', value: 'history', label: '历史记录' },
      { id: 'tab-help', action: 'dock-tab', value: 'help', label: '操作与快捷键' },
      { sep: true },
      { id: 'toggle-dock', action: 'toggle-dock', label: '折叠右侧面板', check: 'dockCollapsed' },
    ],
  },
]

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * @param {{mount: HTMLElement, bus: {emit:(type:string, payload:object)=>number}}} options
 */
export function createMenubar({ mount, bus }) {
  if (!mount) throw new Error('[menubar] 需要 mount')
  if (!bus) throw new Error('[menubar] 需要 bus')

  const brand = element('div', 'neo-menubar__brand')
  brand.append(element('span', 'neo-menubar__badge', 'Cx'), element('span', '', 'Cardofex'))
  mount.appendChild(brand)

  let openId = null
  const menuNodes = new Map()
  const actionButtons = new Map()
  let lastState = {}

  function closeAll() {
    if (!openId) return
    const entry = menuNodes.get(openId)
    if (entry) {
      entry.wrap.classList.remove('is-open')
      entry.drop.hidden = true
      entry.trigger.setAttribute('aria-expanded', 'false')
    }
    openId = null
  }

  function openMenu(id) {
    if (openId === id) return
    closeAll()
    const entry = menuNodes.get(id)
    if (!entry) return
    entry.wrap.classList.add('is-open')
    entry.drop.hidden = false
    entry.trigger.setAttribute('aria-expanded', 'true')
    openId = id
    syncChecks(lastState)
  }

  for (const menu of MENUS) {
    const wrap = element('div', 'neo-menubar__item')
    const trigger = element('button', 'neo-menubar__trigger', menu.label)
    trigger.type = 'button'
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')

    const drop = element('div', 'neo-menubar__drop')
    drop.setAttribute('role', 'menu')
    drop.hidden = true

    for (const item of menu.items) {
      if (item.sep) {
        drop.appendChild(element('div', 'neo-menubar__sep'))
        continue
      }
      const btn = element('button', 'neo-menubar__action')
      btn.type = 'button'
      btn.setAttribute('role', 'menuitem')
      btn.dataset.menuAction = item.id
      const left = element('span', 'neo-menubar__action-left')
      const checkSlot = element('span', 'neo-menubar__check')
      const text = element('span', '', item.label)
      left.append(checkSlot, text)
      btn.appendChild(left)
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        closeAll()
        bus.emit('action', { action: item.action, value: item.value })
        btn.blur()
      })
      drop.appendChild(btn)
      actionButtons.set(item.id, { btn, checkSlot, item })
    }

    trigger.addEventListener('click', (e) => {
      e.stopPropagation()
      if (openId === menu.id) closeAll()
      else openMenu(menu.id)
    })
    trigger.addEventListener('pointerenter', () => {
      if (openId && openId !== menu.id) openMenu(menu.id)
    })

    wrap.append(trigger, drop)
    mount.appendChild(wrap)
    menuNodes.set(menu.id, { wrap, trigger, drop })
  }

  const spacer = element('span', 'neo-menubar__spacer')
  const workspace = element('span', 'neo-menubar__workspace', '工作区')
  mount.append(spacer, workspace)

  function onDocPointerDown(e) {
    if (openId && !mount.contains(e.target)) closeAll()
  }
  function onDocKeyDown(e) {
    if (e.key === 'Escape' && openId) closeAll()
  }
  document.addEventListener('pointerdown', onDocPointerDown)
  document.addEventListener('keydown', onDocKeyDown)

  function syncChecks(state = {}) {
    lastState = state
    for (const { btn, checkSlot, item } of actionButtons.values()) {
      if (item.id === 'undo') btn.disabled = !state.canUndo
      if (item.id === 'redo') btn.disabled = !state.canRedo
      if (item.id === 'edit-cut' || item.id === 'edit-copy') btn.disabled = !state.hasSelection
      if (item.id === 'edit-paste') btn.disabled = !state.canPaste
      if (item.id === 'clear-selection') btn.disabled = !state.hasSelection
      if (item.check) {
        const checked = Boolean(state[item.check])
        checkSlot.textContent = ''
        if (checked) {
          const glyph = icon('check')
          if (glyph) checkSlot.appendChild(glyph)
        }
      }
    }
  }

  return {
    el: mount,
    update: syncChecks,
    close: closeAll,
    destroy() {
      document.removeEventListener('pointerdown', onDocPointerDown)
      document.removeEventListener('keydown', onDocKeyDown)
      mount.textContent = ''
    },
  }
}
