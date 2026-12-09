/**
 * vitest 专用配置（`vite.config.js` 只管打包，两份分开，互不影响）。
 *
 * 为什么需要它：本机 `npx vitest run` 直接跑会 `spawn EPERM`，两条链都炸：
 * 1. vitest 默认的 `forks` 池要 `fork` 子进程 —— 受限环境下建不了子进程；
 * 2. vite 在 Windows 上会调 `windowsSafeRealPathSync()`，里面 `exec("net use")` 去探测网络盘，
 *    同样是 spawn，抛在 `optimizeSafeRealPathSync` 里，连 19 个测试文件都收集不到。
 *
 * 对应两行：
 * - `pool: 'threads'` —— 用 worker_threads，不建子进程；
 * - `resolve.preserveSymlinks: true` —— 让模块解析走路径而不做 realpath，
 *   于是完全不进 `windowsSafeRealPathSync`。本工程没有 symlink，这两项**不改变任何解析结果**。
 *
 * ⚠ 只放测试相关配置。任何会影响 `npm run build` 的东西都不许写在这。
 */
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { preserveSymlinks: true },
  test: {
    pool: 'threads',
    include: ['tests/**/*.test.js'],
    environment: 'node',
  },
})
