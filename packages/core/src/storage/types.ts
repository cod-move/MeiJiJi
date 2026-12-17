import type { Dialect } from 'kysely'

export interface StoredJob {
  id: string
  botId: string
  pluginId: string
  name: string
  payload: unknown
  /** 毫秒时间戳 */
  runAt: number
}

/** 收到通知时调用；参数为 null 表示和数据库的连接断开过，期间的通知可能漏掉了 */
export type NotifyHandler = (message: string | null) => void

/**
 * 存储后端接口。平台只需要两类数据：
 * - kv：带命名空间和过期时间的键值对（配置、插件开关、插件数据）
 * - jobs：持久化的延时任务
 * 值一律经过 JSON 序列化。
 *
 * 多个进程共用一个数据库时（多实例部署），下面标注“原子”的方法必须保证并发正确。
 */
export interface Storage {
  init(): Promise<void>
  close(): Promise<void>

  kvGet(ns: string, key: string, now: number): Promise<unknown | undefined>
  kvSet(ns: string, key: string, value: unknown, expiresAt: number | null): Promise<void>
  kvDelete(ns: string, key: string): Promise<void>
  /** 列出命名空间下所有没过期的键值，按键排序 */
  kvList(ns: string, now: number): Promise<Array<{ key: string; value: unknown }>>
  /** 清理过期的键，返回清理数量 */
  kvPurgeExpired(now: number): Promise<number>
  /** 原子：键不存在或已过期时写入并返回 true，否则什么都不做并返回 false。可以当作跨进程的锁 */
  kvSetIfAbsent(
    ns: string,
    key: string,
    value: unknown,
    expiresAt: number | null,
    now: number,
  ): Promise<boolean>
  /**
   * 原子：把整数值加上 by 并返回新值。键不存在或已过期时从 0 开始，并使用 expiresAt 作为过期时间；
   * 已有的键保持原来的过期时间。已有的值不是整数时结果未定义。
   */
  kvIncr(ns: string, key: string, by: number, expiresAt: number | null, now: number): Promise<number>

  jobInsert(job: StoredJob): Promise<void>
  jobDelete(id: string): Promise<void>
  /** 原子：取出（同时删除）最多 limit 个到期任务，按时间排序。多个进程同时调用时，每个任务只会被一个进程取到 */
  jobsClaim(now: number, limit: number): Promise<StoredJob[]>

  /** 支持 SQL 的存储返回 Kysely 方言，插件才能使用 db()；在 init() 之后调用 */
  getDialect?(): Dialect

  /**
   * 可选：在跨进程的排他锁里执行 fn。多个进程同时启动时，平台用它串行化数据库迁移和安装钩子。
   * 单进程的存储不需要实现。
   */
  exclusive?<T>(name: string, fn: () => Promise<T>): Promise<T>
  /** 可选：跨进程通知（PostgreSQL 用 LISTEN/NOTIFY），平台用它让各进程的缓存同时失效 */
  publish?(channel: string, message: string): Promise<void>
  subscribe?(channel: string, handler: NotifyHandler): Promise<void>
}
