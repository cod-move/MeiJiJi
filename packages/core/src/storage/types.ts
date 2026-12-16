export interface StoredJob {
  id: string
  botId: string
  pluginId: string
  name: string
  payload: unknown
  /** 毫秒时间戳 */
  runAt: number
}

/**
 * 存储后端接口。平台只需要两类数据：
 * - kv：带命名空间和过期时间的键值对（配置、插件开关、插件数据）
 * - jobs：持久化的延时任务
 * 值一律经过 JSON 序列化。
 */
export interface Storage {
  init(): Promise<void>
  close(): Promise<void>

  kvGet(ns: string, key: string, now: number): Promise<unknown | undefined>
  kvSet(ns: string, key: string, value: unknown, expiresAt: number | null): Promise<void>
  kvDelete(ns: string, key: string): Promise<void>
  /** 清理过期的键，返回清理数量 */
  kvPurgeExpired(now: number): Promise<number>

  jobInsert(job: StoredJob): Promise<void>
  jobDelete(id: string): Promise<void>
  jobsDue(now: number, limit: number): Promise<StoredJob[]>
}
