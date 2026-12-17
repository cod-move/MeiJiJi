import { randomBytes } from 'node:crypto'
import type { Kysely } from 'kysely'
import { type Migration, Migrator } from 'kysely/migration'
import type { Clock } from './kv.ts'
import type { CoreLogger } from './logger.ts'

export interface AuditEntry {
  id: string
  botId: string
  chatId: number
  /** 毫秒时间戳 */
  at: number
  /** 群管动作（ban、mute、warn…）或后台操作（plugin.enable、config.update、data.remove…） */
  action: string
  /** 来源：插件 ID，或 web（后台操作） */
  source: string
  actor: { id: number; name: string } | null
  target: { id: number; name: string } | null
  /** 原因、时长等附加信息 */
  detail: Record<string, unknown>
}

export type AuditInput = Omit<AuditEntry, 'id' | 'at'>

interface AuditTable {
  _tgp_audit: {
    id: string
    bot_id: string
    chat_id: number
    at: number
    action: string
    source: string
    actor_id: number | null
    actor_name: string | null
    target_id: number | null
    target_name: string | null
    detail: string
  }
}

const migrations: Record<string, Migration> = {
  '001_audit': {
    async up(db) {
      await db.schema
        .createTable('_tgp_audit')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('bot_id', 'text', (c) => c.notNull())
        .addColumn('chat_id', 'bigint', (c) => c.notNull())
        .addColumn('at', 'bigint', (c) => c.notNull())
        .addColumn('action', 'text', (c) => c.notNull())
        .addColumn('source', 'text', (c) => c.notNull())
        .addColumn('actor_id', 'bigint')
        .addColumn('actor_name', 'text')
        .addColumn('target_id', 'bigint')
        .addColumn('target_name', 'text')
        .addColumn('detail', 'text', (c) => c.notNull())
        .execute()
      await db.schema
        .createIndex('_tgp_audit_chat')
        .on('_tgp_audit')
        .columns(['bot_id', 'chat_id', 'at'])
        .execute()
      await db.schema.createIndex('_tgp_audit_at').on('_tgp_audit').column('at').execute()
    },
  },
}

let sequence = 0

/**
 * 按时间排序的 ID：时间戳 + 进程内序号 + 随机后缀。同一毫秒里的记录按写入顺序排列，
 * 多个进程同时写入也不会重复。
 */
function auditId(at: number): string {
  sequence = (sequence + 1) % 36 ** 4
  return `${at.toString(36).padStart(9, '0')}${sequence.toString(36).padStart(4, '0')}${randomBytes(4).toString('hex')}`
}

/** 默认保留 90 天 */
export const DEFAULT_AUDIT_RETENTION_DAYS = 90

/**
 * 操作日志：记录群管动作（来自 moderation 事件）和后台操作，供 Web 后台查看。
 * 存在平台自己的表 _tgp_audit 里；存储不支持 SQL（MemoryStorage）时不记录。
 */
export class AuditLog {
  // biome-ignore lint/suspicious/noExplicitAny: 和插件共用一个 Kysely 实例
  private db?: Kysely<any>

  constructor(
    private readonly clock: Clock,
    private readonly logger: CoreLogger,
    private readonly retentionMs = DEFAULT_AUDIT_RETENTION_DAYS * 24 * 60 * 60_000,
  ) {}

  get enabled(): boolean {
    return this.db !== undefined
  }

  // biome-ignore lint/suspicious/noExplicitAny: 同上
  async migrate(db: Kysely<any> | undefined): Promise<void> {
    this.db = db
    if (!db) return
    const migrator = new Migrator({
      db,
      provider: { getMigrations: async () => migrations },
      migrationTableName: '_tgp_core_migrations',
      migrationLockTableName: '_tgp_core_migration_lock',
    })
    const { error } = await migrator.migrateToLatest()
    if (error) {
      throw new Error(`平台数据表迁移失败：${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      })
    }
  }

  detach(): void {
    this.db = undefined
  }

  private get table() {
    return (this.db as Kysely<AuditTable> | undefined) ?? null
  }

  /** 写入一条记录；失败只记日志，不影响业务 */
  async record(input: AuditInput): Promise<void> {
    const db = this.table
    if (!db) return
    try {
      const at = this.clock()
      await db
        .insertInto('_tgp_audit')
        .values({
          id: auditId(at),
          bot_id: input.botId,
          chat_id: input.chatId,
          at,
          action: input.action,
          source: input.source,
          actor_id: input.actor?.id ?? null,
          actor_name: input.actor?.name ?? null,
          target_id: input.target?.id ?? null,
          target_name: input.target?.name ?? null,
          detail: JSON.stringify(input.detail ?? {}),
        })
        .execute()
    } catch (err) {
      this.logger.warn(`写入操作日志失败（${input.action}）`, err)
    }
  }

  /**
   * 按时间倒序列出某个群的记录。翻页时传上一页返回的 next（"时间:ID"），
   * 同一毫秒里的多条记录按 ID（写入顺序）排序，不会漏掉。
   */
  async list(
    botId: string,
    chatId: number,
    options: { cursor?: string; limit?: number; action?: string } = {},
  ): Promise<{ entries: AuditEntry[]; next: string | null }> {
    const db = this.table
    if (!db) return { entries: [], next: null }
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
    let query = db
      .selectFrom('_tgp_audit')
      .selectAll()
      .where('bot_id', '=', botId)
      .where('chat_id', '=', chatId)
    const cursor = options.cursor?.match(/^(\d+):([0-9a-z]+)$/)
    if (cursor) {
      const at = Number(cursor[1])
      const id = cursor[2] as string
      query = query.where((eb) => eb.or([eb('at', '<', at), eb.and([eb('at', '=', at), eb('id', '<', id)])]))
    }
    if (options.action) query = query.where('action', '=', options.action)
    const rows = await query
      .orderBy('at', 'desc')
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute()
    const more = rows.length > limit
    const entries = rows.slice(0, limit).map((r) => ({
      id: r.id,
      botId: r.bot_id,
      chatId: Number(r.chat_id),
      at: Number(r.at),
      action: r.action,
      source: r.source,
      actor: r.actor_id === null ? null : { id: Number(r.actor_id), name: r.actor_name ?? '' },
      target: r.target_id === null ? null : { id: Number(r.target_id), name: r.target_name ?? '' },
      detail: JSON.parse(r.detail) as Record<string, unknown>,
    }))
    const last = entries.at(-1)
    return { entries, next: more && last ? `${last.at}:${last.id}` : null }
  }

  /** 删除超过保留期的记录，返回删除数量 */
  async purge(): Promise<number> {
    const db = this.table
    if (!db) return 0
    const result = await db
      .deleteFrom('_tgp_audit')
      .where('at', '<', this.clock() - this.retentionMs)
      .executeTakeFirst()
    return Number(result.numDeletedRows ?? 0)
  }
}
