import { defineConfig } from 'vitest/config'

// pnpm test:pg（vitest --mode pg）：所有测试改用 PGlite（WASM 版 PostgreSQL），检查插件 SQL 在 PostgreSQL 上也能跑
export default defineConfig(({ mode }) => ({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'plugins/*/test/**/*.test.ts'],
    ...(mode === 'pg'
      ? {
          env: { MEIJIJI_TEST_DB: 'pglite' },
          // 每个测试文件要启动一个 PGlite，比 SQLite 慢得多
          testTimeout: 120_000,
          hookTimeout: 120_000,
        }
      : {}),
  },
}))
