/**
 * l5-commands · 实体化插入点（`Project.pins`，决策 D22 / 规范 §6.8）
 *
 * pin = `{road, node, t}`：`X` 在一条路上插出来的**单点** provenance。
 * 它不是连接（不建 junction）、不参与渲染 / 命中 / E-7 heal，只有两件事：
 * 1. 告诉 `Z` 怎么反算原段（`t` 是 de Casteljau 的切分参数）；
 * 2. 跟着**结构编辑一起搬 `node` 下标**（和 junction 同一批动作，P5）。
 *
 * 纯函数；没有变化返回**入参本身**（store 判"无操作"的标准）。
 * 与 `junction.js` 的分工：junction 管"谁和谁共点"，pin 管"这个点是我 X 出来的"；
 * 同点出现第二条真实节点时 pin 升级成 junction（`virtual.js` 负责转换，本文件只读写）。
 */

function pinsOf(project) {
  return Array.isArray(project?.pins) ? project.pins : []
}

function samePin(a, b) {
  return a.road === b.road && a.node === b.node
}

function cleanT(t) {
  const n = Number(t)
  if (!Number.isFinite(n)) return 0
  return n < 0 ? 0 : n > 1 ? 1 : n
}

/**
 * 加一条 pin（同 `road+node` 已存在则更新 `t`）。
 * @param {object} project @param {{road:string, node:number, t:number}} pin
 */
export function addPin(project, pin) {
  if (!project || !pin || typeof pin.road !== 'string' || !Number.isInteger(pin.node) || pin.node < 0) return project
  const next = { road: pin.road, node: pin.node, t: cleanT(pin.t) }
  const list = pinsOf(project)
  const index = list.findIndex((item) => samePin(item, next))
  if (index < 0) return { ...project, pins: [...list, next] }
  if (list[index].t === next.t && Object.keys(list[index]).length === 3) return project
  const copy = list.slice()
  copy[index] = next
  return { ...project, pins: copy }
}

/**
 * 删掉某条路上某个节点的 pin。
 * @param {object} project @param {string} roadId @param {number} node
 */
export function dropPinAt(project, roadId, node) {
  const list = pinsOf(project)
  const next = list.filter((item) => !(item.road === roadId && item.node === node))
  return next.length === list.length ? project : { ...project, pins: next }
}

/** 删整条路的所有 pin */
export function dropRoadFromPins(project, roadId) {
  const list = pinsOf(project)
  const next = list.filter((item) => item.road !== roadId)
  return next.length === list.length ? project : { ...project, pins: next }
}

/** 插点：`node >= index` 的 pin 整体 +1 */
export function shiftPinNodes(project, roadId, index) {
  const list = pinsOf(project)
  let changed = false
  const next = list.map((pin) => {
    if (pin.road !== roadId || pin.node < index) return pin
    changed = true
    return { ...pin, node: pin.node + 1 }
  })
  return changed ? { ...project, pins: next } : project
}

/** 删节点：指向它的 pin 删掉，`node > index` 的整体 -1 */
export function removePinNode(project, roadId, index) {
  const list = pinsOf(project)
  let changed = false
  const next = []
  for (const pin of list) {
    if (pin.road !== roadId) {
      next.push(pin)
      continue
    }
    if (pin.node === index) {
      changed = true
      continue
    }
    if (pin.node > index) {
      changed = true
      next.push({ ...pin, node: pin.node - 1 })
      continue
    }
    next.push(pin)
  }
  return changed ? { ...project, pins: next } : project
}

/** 反转：`node -> n-1-node`、`t -> 1-t` */
export function reversePinNodes(project, roadId, nodes) {
  const n = Math.max(1, nodes)
  const list = pinsOf(project)
  let changed = false
  const next = list.map((pin) => {
    if (pin.road !== roadId) return pin
    changed = true
    return { ...pin, node: n - 1 - pin.node, t: cleanT(1 - pin.t) }
  })
  return changed ? { ...project, pins: next } : project
}

/**
 * 拆分：右半 pin 换 `rightId`、下标 `-(at+1)`；左半不足 2 节点被丢弃时删左半 pin。
 * 与 `junction.splitJunctionRefs` 同一口径。
 */
export function splitPinRefs(project, oldId, rightId, at, keepLeft = true) {
  const list = pinsOf(project)
  let changed = false
  const next = []
  for (const pin of list) {
    if (pin.road !== oldId) {
      next.push(pin)
      continue
    }
    if (pin.node > at) {
      changed = true
      if (rightId) next.push({ ...pin, road: rightId, node: pin.node - (at + 1) })
      continue
    }
    if (!keepLeft) {
      changed = true
      continue
    }
    next.push(pin)
  }
  return changed ? { ...project, pins: next } : project
}

/** 合并：被并入那条的 pin 改成 `toId`、下标 `+ (nA-1)` */
export function mergePinRefs(project, fromId, toId, nA) {
  if (fromId === toId) return project
  const offset = Math.max(0, nA - 1)
  const list = pinsOf(project)
  let changed = false
  const next = list.map((pin) => {
    if (pin.road !== fromId) return pin
    changed = true
    return { ...pin, road: toId, node: pin.node + offset }
  })
  return changed ? { ...project, pins: next } : project
}

/** 某条路上有没有 pin（状态栏 / 测试用） */
export function pinAt(project, roadId, node) {
  return pinsOf(project).find((pin) => pin.road === roadId && pin.node === node) ?? null
}

/** 某条路的全部 pin */
export function pinsForRoad(project, roadId) {
  return pinsOf(project).filter((pin) => pin.road === roadId)
}

/**
 * 对每条 pin 做一次映射；返回 `null` 表示删除。没有变化返回原 project。
 * 闭环轮转 / 反转这类"映射不是简单 ±"的编辑用它（与 `mapJunctions` 同构）。
 * @param {object} project @param {(pin:object) => object|null} mapFn
 */
export function mapPins(project, mapFn) {
  const list = pinsOf(project)
  if (!list.length) return project
  let changed = false
  const next = []
  for (const pin of list) {
    const mapped = mapFn(pin)
    if (mapped === null) {
      changed = true
      continue
    }
    if (mapped !== pin) changed = true
    next.push(mapped)
  }
  return changed ? { ...project, pins: next } : project
}

/** 闭合路删段后的节点轮转：`node -> (node - start + n) % n` */
export function rotatePinNodes(project, roadId, start, n) {
  if (!(n > 0)) return project
  return mapPins(project, (pin) =>
    pin.road === roadId ? { ...pin, node: ((pin.node - start) % n + n) % n } : pin,
  )
}
