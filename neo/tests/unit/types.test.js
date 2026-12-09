import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as types from '../../src/l2-scene/types.js'

const TYPES_FILE = fileURLToPath(new URL('../../src/l2-scene/types.js', import.meta.url))

describe('l2-scene/types.js（契约文件：只写 JSDoc，没有任何运行时代码）', () => {
  it('模块没有任何运行时导出', () => {
    expect(Object.keys(types)).toEqual([])
  })

  it('去掉块注释后只剩 export {}（说明全部是 JSDoc，没有可执行代码）', () => {
    const src = readFileSync(TYPES_FILE, 'utf8')
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '') // 去块注释（含 JSDoc）
      .replace(/^\s*\/\/.*$/gm, '') // 去行注释
      .trim()
    expect(codeOnly).toBe('export {}')
  })

  it('冻结的核心契约都在文件里出现（D12 起是 Lanes / RoadAttach，不再是 Profile / Band）', () => {
    const src = readFileSync(TYPES_FILE, 'utf8')
    for (const name of ['Project', 'View', 'Scene', 'DrawItem', 'Command', 'Tool', 'Lanes', 'RoadAttach']) {
      expect(src).toContain(`@typedef {Object} ${name}`)
    }
    // D12：断面系统的两个类型必须已经删干净，否则下一个人会照旧模型写代码
    expect(src).not.toContain('@typedef {Object} Profile')
    expect(src).not.toContain('@typedef {Object} Band')
  })

  it('stride 7 与三条强制保证写在契约里', () => {
    const src = readFileSync(TYPES_FILE, 'utf8')
    expect(src).toContain('stride 7')
    expect(src).toContain('只含可见项')
    expect(src).toContain('已排序')
    expect(src).toContain('纯函数产物')
  })
})
