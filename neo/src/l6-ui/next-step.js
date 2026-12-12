/**
 * l6-ui 操作联想
 *
 * 状态栏右侧那一句：此刻还能按什么得到结果。
 * 只在"已经有进展"时出现：草稿有点、选区非空、手势进行中、事务未提交。
 * 空场景不提示，避免和工具自己的提示重复。
 * 纯函数，node 可测。
 */

/**
 * @param {object} state store.getState()
 * @param {object} status 工具的 status()
 */
function hasProgress(state, status) {
  if (state?.transaction) return true
  if ((status?.draft?.nodes ?? 0) > 0) return true
  if (status?.gesture) return true
  return (state?.selection?.paths?.count ?? state?.selection?.entries?.length ?? 0) > 0
}

/**
 * @param {object} state store.getState()
 * @param {object} [status] 工具 status 加 toolId
 * @returns {string} 空字符串表示不给联想
 */
export function nextStep(state, status = {}) {
  if (status?.toolId === 'eyedropper') return '单击取色，右键或 Esc 退出'
  if (status?.gesture === 'paste') return '左键放置，按住 R 旋转（Ctrl 15°），Shift+左键连贴，Esc 取消'
  if (!hasProgress(state, status)) return ''

  if (state?.transaction) return '松开完成，Esc 回滚'

  switch (status.gesture) {
    case 'box':
      return '松开确认框选，+Shift 并，+Alt 减，+Shift+Alt 交'
    case 'move':
      return '松开完成，Esc 回滚'
    case 'handle':
      return '松开落点，Alt 单侧，Ctrl 15°'
    case 'invalid':
      return '松开取消'
    default:
      break
  }

  const draft = status.draft
  if ((draft?.nodes ?? 0) > 0) {
    return draft.closed ? 'Enter 提交，右键退一步，Esc 丢弃' : '继续放点，Enter 提交，右键退一步'
  }

  if (status.toolId === 'pen') return '单击放点，Enter 提交'
  if (status.toolId !== 'select') return ''

  const entries = state?.selection?.paths ? [] : state?.selection?.entries ?? []
  if (state?.selection?.level === 'sub') {
    const kinds = new Set(entries.map((entry) => entry.type))
    if (state.selection.paths?.segments || kinds.has('segment') || kinds.has('ring')) return '拖动平移，Ctrl+Alt 拆分'
    return '拖动移动，Delete 删除，右键更多'
  }
  return '再点一次进入子级，拖动移动'
}
