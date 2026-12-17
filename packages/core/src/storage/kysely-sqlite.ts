import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { type Dialect, SqliteDialect } from 'kysely'

/** 没有 StatementSync.columns()（Node 22.16 之前）时，用 SQL 文本判断是否返回行 */
const RETURNS_ROWS = /^\s*(select|with|pragma|values|explain)\b|\breturning\b/i

/** node:sqlite 不接受布尔值和 undefined，这里统一转换 */
function toParam(value: unknown): SQLInputValue {
  if (value === undefined) return null
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof Date) return value.toISOString()
  return value as SQLInputValue
}

/**
 * 让 Kysely 的 SQLite 方言使用 Node 内置的 node:sqlite 连接。
 * 连接由 SqliteStorage 统一管理，Kysely 销毁时不关闭它。
 */
export function createNodeSqliteDialect(db: DatabaseSync): Dialect {
  return new SqliteDialect({
    database: {
      close() {},
      prepare(sql) {
        const stmt = db.prepare(sql)
        const reader = typeof stmt.columns === 'function' ? stmt.columns().length > 0 : RETURNS_ROWS.test(sql)
        const args = (params: ReadonlyArray<unknown>) => params.map(toParam)
        return {
          reader,
          all: (params) => stmt.all(...args(params)),
          run: (params) => stmt.run(...args(params)),
          iterate: (params) => stmt.iterate(...args(params)),
        }
      },
    },
  })
}
