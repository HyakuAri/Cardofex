/**
 * l6-ui 图标
 *
 * 全部是内联 SVG 线稿，随 currentColor 变色，尺寸由 CSS 决定。
 * 新增图标只在这里加一条，命令表与面板按名字引用。
 */

const PATHS = {
  select: '<path d="M4.5 2.8l10.5 6.8-4.5 1.3-1.4 5.3z"/>',
  pen: '<path d="M12.8 3.2l4 4-7.2 7.2-4.8 1.2 1.2-4.8z"/><path d="M11.1 4.9l4 4"/>',
  road: '<path d="M7.2 2.8v14.4M12.8 2.8v14.4"/><path d="M10 4.8v2.2M10 9.4v2.2M10 14v2"/>',
  region: '<path d="M10 2.6l6.8 4.1v6.6L10 17.4l-6.8-4.1V6.7z"/>',
  poi: '<path d="M10 17.2s4.8-4.6 4.8-8.2A4.8 4.8 0 005.2 9c0 3.6 4.8 8.2 4.8 8.2z"/><circle cx="10" cy="8.9" r="1.7"/>',
  'zoom-in': '<circle cx="8.6" cy="8.6" r="5"/><path d="M12.4 12.4L17 17M6.6 8.6h4M8.6 6.6v4"/>',
  'zoom-out': '<circle cx="8.6" cy="8.6" r="5"/><path d="M12.4 12.4L17 17M6.6 8.6h4"/>',
  pan: '<path d="M10 3v14M3 10h14"/><path d="M7.6 5.4L10 3l2.4 2.4M7.6 14.6L10 17l2.4-2.4M5.4 7.6L3 10l2.4 2.4M14.6 7.6L17 10l-2.4 2.4"/>',
  fit: '<path d="M3.2 7.2V3.2h4M16.8 7.2V3.2h-4M3.2 12.8v4h4M16.8 12.8v4h-4"/>',
  undo: '<path d="M7.4 6L3.8 9.6l3.6 3.6"/><path d="M3.8 9.6h7.2a3.8 3.8 0 010 7.6H8.8"/>',
  redo: '<path d="M12.6 6l3.6 3.6-3.6 3.6"/><path d="M16.2 9.6H9a3.8 3.8 0 000 7.6h2.2"/>',
  debug: '<path d="M2.8 10h3.2l1.9-4.6 2.6 9.2 1.9-4.6H17.6"/>',
  chevron: '<path d="M5.5 8L10 12.5 14.5 8"/>',
  'double-right': '<path d="M5.5 6L9.5 10l-4 4M10.5 6l4 4-4 4"/>',
  'double-left': '<path d="M14.5 6L10.5 10l4 4M9.5 6l-4 4 4 4"/>',
  grid: '<path d="M3.5 3.5h13v13h-13zM8 3.5v13M12 3.5v13M3.5 8h13M3.5 12h13"/>',
  ruler: '<path d="M3 7h14v6H3zM6.5 7v2.6M10 7v3.4M13.5 7v2.6"/>',
  layers: '<path d="M10 3.2l7 3.8-7 3.8-7-3.8z"/><path d="M3 10.6l7 3.8 7-3.8M3 13.8l7 3.8 7-3.8"/>',
  style: '<circle cx="10" cy="10" r="6.5"/><circle cx="7.5" cy="8.5" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="13" cy="9.5" r="1"/>',
  history: '<path d="M4.2 10a5.8 5.8 0 101.6-4"/><path d="M4 3.8v2.8h2.8M10 6.8V10l2.4 1.6"/>',
  props: '<path d="M4 5.5h12M4 10h12M4 14.5h12"/><circle cx="7.5" cy="5.5" r="1.4"/><circle cx="12.5" cy="10" r="1.4"/><circle cx="8.5" cy="14.5" r="1.4"/>',
  eye: '<path d="M2.6 10s2.8-4.5 7.4-4.5 7.4 4.5 7.4 4.5-2.8 4.5-7.4 4.5-7.4-4.5-7.4-4.5z"/><circle cx="10" cy="10" r="2"/>',
  'eye-off': '<path d="M3 3l14 14M6.2 6.4A8.2 8.2 0 002.6 10s2.8 4.5 7.4 4.5c1.5 0 2.8-.4 3.9-1.1M9.4 5.6c.2 0 .4-.1.6-.1 4.6 0 7.4 4.5 7.4 4.5a11 11 0 01-1.9 2.3"/>',
  check: '<path d="M4.5 10.5l3.6 3.6 7.4-7.8"/>',
  lock: '<rect x="5" y="9" width="10" height="7.5" rx="1.2"/><path d="M7.2 9V6.8a2.8 2.8 0 015.6 0V9"/>',
  unlock: '<rect x="5" y="9" width="10" height="7.5" rx="1.2"/><path d="M7.2 9V6.8a2.8 2.8 0 015.4-1"/>',
  'chevron-right': '<path d="M7.5 5.5L12 10l-4.5 4.5"/>',
  'chevron-down': '<path d="M5.5 7.5L10 12l4.5-4.5"/>',
  'bool-new': '<rect x="5" y="5" width="10" height="10" rx="1" fill="currentColor" stroke="none"/>',
  'bool-add': '<rect x="3.5" y="3.5" width="8.5" height="8.5" rx="1" fill="currentColor" stroke="none"/><rect x="8" y="8" width="8.5" height="8.5" rx="1" fill="currentColor" stroke="none"/>',
  'bool-sub': '<rect x="3.5" y="3.5" width="8.5" height="8.5" rx="1" fill="currentColor" stroke="none"/><rect x="8" y="8" width="8.5" height="8.5" rx="1"/>',
  'bool-int': '<rect x="3.5" y="3.5" width="8.5" height="8.5" rx="1"/><rect x="8" y="8" width="8.5" height="8.5" rx="1"/><rect x="8" y="8" width="4" height="4" fill="currentColor" stroke="none"/>',
  doc: '<path d="M5.5 3h6l3.5 3.5V17h-9.5z"/><path d="M11.5 3v3.5H15"/>',
  snap: '<path d="M6 4v5.5a4 4 0 008 0V4"/><path d="M4.8 4h2.4M12.8 4h2.4"/>',
  swap: '<path d="M5 7h8M11 4.5L13.5 7 11 9.5M15 13H7M9 10.5L6.5 13 9 15.5"/>',
  help: '<circle cx="10" cy="10" r="7"/><path d="M7.8 7.8a2.2 2.2 0 113.8 1.5c-.6.6-1.6 1-1.6 2.1"/><circle cx="10" cy="14.2" r=".7" fill="currentColor" stroke="none"/>',
  link: '<path d="M8.5 11.5l3-3"/><path d="M7.2 13.8l-1.4 1.4a2.8 2.8 0 01-4-4l1.4-1.4a2.8 2.8 0 014 0"/><path d="M12.8 6.2l1.4-1.4a2.8 2.8 0 014 4l-1.4 1.4a2.8 2.8 0 01-4 0"/>',
  unlink: '<path d="M7.2 13.8l-1.4 1.4a2.8 2.8 0 01-4-4l1.4-1.4"/><path d="M12.8 6.2l1.4-1.4a2.8 2.8 0 014 4l-1.4 1.4"/><path d="M4.5 4.5l11 11"/>',
  arrow: '<path d="M3.5 10h12.5M12 6.5L16 10l-4 3.5"/>',
  rail: '<path d="M7.2 2.6v14.8M12.8 2.6v14.8M5 5h10M5 8.3h10M5 11.7h10M5 15h10"/>',
  station: '<rect x="7.4" y="4.2" width="5.2" height="11.6" rx="1"/><path d="M4.4 2.8v14.4M15.6 2.8v14.4"/>',
  passage: '<path d="M4.2 15.8V8.6a2 2 0 012-2h9.2M12.4 3.8L15.6 6.6l-3.2 2.8"/>',
  eyedropper: '<path d="M13.6 3.4l3 3-2 2-1.1-1.1-6.2 6.2-3 .9.9-3 6.2-6.2-1.1-1.1z"/><path d="M9.6 6.4l4 4"/>',
  poi: '<path d="M10 17.4S4.6 12.2 4.6 8.2a5.4 5.4 0 1110.8 0c0 4-5.4 9.2-5.4 9.2z"/><circle cx="10" cy="8.2" r="2"/>',
  text: '<path d="M4.5 5.2h11M10 5.2v10.2M7.5 15.4h5"/>',
  measure: '<path d="M3.2 13.8L13.8 3.2l3 3L6.2 16.8z"/><path d="M6.8 10.2l1.6 1.6M9.3 7.7l1.6 1.6M11.8 5.2l1.6 1.6"/>',
  basemap: '<rect x="3" y="4" width="14" height="12" rx="1.2"/><circle cx="7.5" cy="8" r="1.3"/><path d="M3.5 14l4.2-4 3 2.8 2.4-2.2 3.4 3.4"/>',
  close: '<path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/>',
  grip: '<circle cx="7.5" cy="5.5" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="5.5" r="1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="7.5" cy="14.5" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="14.5" r="1" fill="currentColor" stroke="none"/>',
}

const WRAP = 'fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"'

/**
 * @param {string} name PATHS 的键
 * @returns {SVGElement|null}
 */
export function icon(name) {
  const body = PATHS[name]
  if (!body) return null
  const template = document.createElement('template')
  template.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true" ${WRAP}>${body}</svg>`
  return template.content.firstElementChild
}

export function iconNames() {
  return Object.keys(PATHS)
}
