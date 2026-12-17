import { type Dialect, PostgresDialect } from 'kysely'
import type { CoreLogger } from '../logger.ts'
import { type JobRow, rowsToJobs } from './sqlite.ts'
import type { NotifyHandler, Storage, StoredJob } from './types.ts'

export interface PgResult {
  // biome-ignore lint/suspicious/noExplicitAny: 行的结构由查询决定
  rows: any[]
  rowCount?: number | null
  command?: string
}

export interface PgClient {
  query(sql: string, params?: unknown[]): Promise<PgResult>
  release(destroy?: boolean): void
}

/**
 * PostgresStorage 需要的连接池接口。node-postgres 的 Pool 经 createPgPool() 包装后符合它；
 * 测试工具用 PGlite（WASM 版 PostgreSQL）实现了同样的接口。
 */
export interface PgPool {
  connect(): Promise<PgClient>
  query(sql: string, params?: unknown[]): Promise<PgResult>
  end(): Promise<void>
  /** 订阅 NOTIFY；和数据库的连接断开并重连后，用 null 调用 handler */
  listen?(channel: string, handler: NotifyHandler): Promise<void>
}

export interface PostgresStorageOptions {
  /** postgres://user:pass@host:5432/db */
  connectionString?: string
  /** 直接传入连接池（测试用）；传了它就忽略 connectionString。连接池由存储接管，close() 时关闭 */
  pool?: PgPool
  /** 连接池大小，默认 10 */
  max?: number
  logger?: CoreLogger
}

/** int8（bigint）默认会被读成字符串；Telegram 的 ID 和毫秒时间戳都在安全整数范围内，转成 number */
export function parseInt8(value: string): number | string {
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : value
}

const PG_INT8_OID = 20
/** 建表时用的 advisory lock 键，随便取的固定值 */
const INIT_LOCK = 7_365_421_001

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (
    ns TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at BIGINT,
    PRIMARY KEY (ns, key)
  )`,
  'CREATE INDEX IF NOT EXISTS kv_expires_at ON kv (expires_at) WHERE expires_at IS NOT NULL',
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    name TEXT NOT NULL,
    payload TEXT NOT NULL,
    run_at BIGINT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS jobs_run_at ON jobs (run_at)',
]

/** 用 node-postgres 建连接池。LISTEN 用一条单独的连接，断开后自动重连 */
export async function createPgPool(
  connectionString: string,
  options: { max?: number; logger?: CoreLogger } = {},
): Promise<PgPool> {
  const { default: pg } = await import('pg')
  const types = {
    // biome-ignore lint/suspicious/noExplicitAny: pg 的类型解析函数签名是重载的
    getTypeParser: ((oid: number, format?: any) =>
      oid === PG_INT8_OID ? parseInt8 : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
  }
  const config = { connectionString, types }
  const pool = new pg.Pool({ ...config, max: options.max ?? 10 })
  // 空闲连接出错（比如数据库重启）时 pg 会触发 error 事件，不处理的话进程会退出
  pool.on('error', (err) => options.logger?.warn('PostgreSQL 空闲连接出错', err))

  let stopped = false
  let listener: InstanceType<typeof pg.Client> | undefined
  const channels = new Map<string, NotifyHandler>()

  const connectListener = async (): Promise<void> => {
    const client = new pg.Client(config)
    client.on('notification', (msg) => channels.get(msg.channel)?.(msg.payload ?? ''))
    client.on('error', (err) => {
      options.logger?.warn('PostgreSQL 通知连接断开，稍后重连', err)
      void client.end().catch(() => {})
      if (listener === client) listener = undefined
      scheduleReconnect()
    })
    await client.connect()
    for (const channel of channels.keys()) await client.query(`LISTEN "${channel}"`)
    listener = client
  }
  const scheduleReconnect = () => {
    if (stopped) return
    setTimeout(() => {
      if (stopped) return
      connectListener().then(
        // 断开期间的通知收不到了，让订阅方自行清空缓存
        () => {
          for (const handler of channels.values()) handler(null)
        },
        (err) => {
          options.logger?.warn('PostgreSQL 通知连接重连失败', err)
          scheduleReconnect()
        },
      )
    }, 5000).unref()
  }

  return {
    connect: () => pool.connect(),
    query: (sql, params) => pool.query(sql, params),
    async end() {
      stopped = true
      await listener?.end().catch(() => {})
      listener = undefined
      await pool.end()
    },
    async listen(channel, handler) {
      channels.set(channel, handler)
      if (!listener) await connectListener()
      else await listener.query(`LISTEN "${channel}"`)
    },
  }
}

/**
 * PostgreSQL 存储。表结构和 SQLite 一致（kv、jobs 两张表），插件表通过 Kysely 的 PostgreSQL 方言访问。
 * 支持多个进程共用一个数据库：任务用 FOR UPDATE SKIP LOCKED 领取，启动用 advisory lock 串行化，
 * 缓存失效通过 LISTEN/NOTIFY 广播。
 */
export class PostgresStorage implements Storage {
  private pool?: PgPool
  private readonly handlers = new Map<string, Set<NotifyHandler>>()

  constructor(private readonly options: PostgresStorageOptions) {
    if (!options.pool && !options.connectionString) {
      throw new Error('PostgresStorage 需要 connectionString 或 pool')
    }
  }

  async init(): Promise<void> {
    if (this.pool) return
    const pool =
      this.options.pool ??
      (await createPgPool(this.options.connectionString as string, {
        max: this.options.max,
        logger: this.options.logger,
      }))
    try {
      await this.withLock(pool, INIT_LOCK, async () => {
        for (const statement of SCHEMA) await pool.query(statement)
      })
    } catch (err) {
      await pool.end().catch(() => {})
      throw err
    }
    this.pool = pool
  }

  async close(): Promise<void> {
    const pool = this.pool
    this.pool = undefined
    this.handlers.clear()
    await pool?.end()
  }

  private get conn(): PgPool {
    if (!this.pool) throw new Error('PostgresStorage 尚未初始化，请先调用 init()')
    return this.pool
  }

  getDialect(): Dialect {
    const pool = this.conn
    // Kysely 销毁时会调用 end()；连接池由存储管理，这里不关闭
    return new PostgresDialect({ pool: { connect: () => pool.connect(), end: async () => {} } as never })
  }

  /** 在会话级 advisory lock 里执行 fn；锁和 fn 用的不是同一条连接，所以连接池至少要有 2 条连接 */
  private async withLock<T>(pool: PgPool, key: number | string, fn: () => Promise<T>): Promise<T> {
    const client = await pool.connect()
    const lockArg = typeof key === 'number' ? '$1::bigint' : 'hashtext($1::text)'
    let broken = false
    try {
      await client.query(`SELECT pg_advisory_lock(${lockArg})`, [key])
      try {
        return await fn()
      } finally {
        await client.query(`SELECT pg_advisory_unlock(${lockArg})`, [key]).catch(() => {
          broken = true
        })
      }
    } finally {
      // 解锁失败时丢弃这条连接，连接关闭后锁会自动释放
      client.release(broken)
    }
  }

  exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.withLock(this.conn, `tgp:${name}`, fn)
  }

  async publish(channel: string, message: string): Promise<void> {
    await this.conn.query('SELECT pg_notify($1, $2)', [channel, message])
  }

  async subscribe(channel: string, handler: NotifyHandler): Promise<void> {
    let set = this.handlers.get(channel)
    if (!set) {
      set = new Set()
      this.handlers.set(channel, set)
      const handlers = set
      await this.conn.listen?.(channel, (message) => {
        for (const h of handlers) h(message)
      })
    }
    set.add(handler)
  }

  async kvGet(ns: string, key: string, now: number): Promise<unknown | undefined> {
    const { rows } = await this.conn.query(
      'SELECT value FROM kv WHERE ns = $1 AND key = $2 AND (expires_at IS NULL OR expires_at > $3)',
      [ns, key, now],
    )
    return rows[0] ? JSON.parse(rows[0].value) : undefined
  }

  async kvSet(ns: string, key: string, value: unknown, expiresAt: number | null): Promise<void> {
    await this.conn.query(
      `INSERT INTO kv (ns, key, value, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (ns, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      [ns, key, JSON.stringify(value), expiresAt],
    )
  }

  async kvDelete(ns: string, key: string): Promise<void> {
    await this.conn.query('DELETE FROM kv WHERE ns = $1 AND key = $2', [ns, key])
  }

  async kvList(ns: string, now: number): Promise<Array<{ key: string; value: unknown }>> {
    // COLLATE "C"：按字节排序，和 SQLite 一致，不受数据库排序规则影响
    const { rows } = await this.conn.query(
      `SELECT key, value FROM kv WHERE ns = $1 AND (expires_at IS NULL OR expires_at > $2)
       ORDER BY key COLLATE "C"`,
      [ns, now],
    )
    return rows.map((r: { key: string; value: string }) => ({ key: r.key, value: JSON.parse(r.value) }))
  }

  async kvPurgeExpired(now: number): Promise<number> {
    const result = await this.conn.query('DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= $1', [
      now,
    ])
    return result.rowCount ?? 0
  }

  async kvSetIfAbsent(
    ns: string,
    key: string,
    value: unknown,
    expiresAt: number | null,
    now: number,
  ): Promise<boolean> {
    const result = await this.conn.query(
      `INSERT INTO kv (ns, key, value, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (ns, key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at
       WHERE kv.expires_at IS NOT NULL AND kv.expires_at <= $5
       RETURNING 1`,
      [ns, key, JSON.stringify(value), expiresAt, now],
    )
    return result.rows.length > 0
  }

  async kvIncr(ns: string, key: string, by: number, expiresAt: number | null, now: number): Promise<number> {
    const { rows } = await this.conn.query(
      `INSERT INTO kv (ns, key, value, expires_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (ns, key) DO UPDATE SET
         value = CASE WHEN kv.expires_at IS NOT NULL AND kv.expires_at <= $5 THEN excluded.value
                      ELSE (kv.value::bigint + $6::bigint)::text END,
         expires_at = CASE WHEN kv.expires_at IS NOT NULL AND kv.expires_at <= $5 THEN excluded.expires_at
                           ELSE kv.expires_at END
       RETURNING value`,
      [ns, key, JSON.stringify(by), expiresAt, now, by],
    )
    return Number(rows[0].value)
  }

  async jobInsert(job: StoredJob): Promise<void> {
    await this.conn.query(
      'INSERT INTO jobs (id, bot_id, plugin_id, name, payload, run_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [job.id, job.botId, job.pluginId, job.name, JSON.stringify(job.payload ?? null), job.runAt],
    )
  }

  async jobDelete(id: string): Promise<void> {
    await this.conn.query('DELETE FROM jobs WHERE id = $1', [id])
  }

  async jobsClaim(now: number, limit: number): Promise<StoredJob[]> {
    const { rows } = await this.conn.query(
      `DELETE FROM jobs WHERE id IN (
         SELECT id FROM jobs WHERE run_at <= $1 ORDER BY run_at LIMIT $2 FOR UPDATE SKIP LOCKED
       ) RETURNING id, bot_id, plugin_id, name, payload, run_at`,
      [now, limit],
    )
    return rowsToJobs(rows as JobRow[])
  }
}
