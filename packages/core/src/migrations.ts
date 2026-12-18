import type { AnyPlugin } from '@meijiji/sdk'
import type { Kysely } from 'kysely'
import { Migrator } from 'kysely/migration'
import type { CoreLogger } from './logger.ts'

/** 插件的表名前缀：插件 ID 的短横线换成下划线，再加下划线。例如 daily-report → daily_report_ */
export function tablePrefix(pluginId: string): string {
  return `${pluginId.replace(/-/g, '_')}_`
}

/**
 * 依次执行各插件的数据库迁移（Kysely Migrator，每个插件单独记录已执行的迁移）。
 * 迁移完成后检查新建的表是否都带插件前缀，避免插件之间表名冲突。
 */
export async function runPluginMigrations(
  // biome-ignore lint/suspicious/noExplicitAny: 平台不知道各插件的表结构
  db: Kysely<any> | undefined,
  plugins: readonly AnyPlugin[],
  logger: CoreLogger,
): Promise<void> {
  for (const plugin of plugins) {
    const migrations = plugin.migrations
    if (!migrations || Object.keys(migrations).length === 0) continue
    if (!db) {
      throw new Error(`插件 ${plugin.id} 需要数据库，但当前存储不支持 SQL，请改用 SqliteStorage`)
    }

    const prefix = tablePrefix(plugin.id)
    const listTables = async () =>
      (await db.introspection.getTables({ withInternalKyselyTables: true })).map((t) => t.name)
    const before = new Set(await listTables())

    const migrator = new Migrator({
      db,
      provider: { getMigrations: async () => migrations },
      migrationTableName: `_tgp_${prefix}migrations`,
      migrationLockTableName: `_tgp_${prefix}migration_lock`,
    })
    const { error, results } = await migrator.migrateToLatest()
    for (const result of results ?? []) {
      if (result.status === 'Success')
        logger.info(`插件 ${plugin.id} 已执行数据库迁移 ${result.migrationName}`)
    }
    if (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`插件 ${plugin.id} 的数据库迁移失败：${message}`, { cause: error })
    }

    const foreign = (await listTables()).filter(
      (n) => !before.has(n) && !n.startsWith('_tgp_') && !n.startsWith(prefix),
    )
    if (foreign.length > 0) {
      throw new Error(`插件 ${plugin.id} 创建的表名必须以 ${prefix} 开头：${foreign.join(', ')}`)
    }
  }
}
