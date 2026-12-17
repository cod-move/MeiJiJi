import type { Storage, StoredJob } from './types.ts'

interface Entry {
  json: string
  expiresAt: number | null
}

/**
 * 纯内存存储：进程退出后数据丢失，且不支持 SQL（插件不能用 db()）。
 * 需要临时存储又要用 db() 时，请用 new SqliteStorage(':memory:')。
 */
export class MemoryStorage implements Storage {
  private readonly kv = new Map<string, Map<string, Entry>>()
  private readonly jobs = new Map<string, string>()

  async init(): Promise<void> {}
  async close(): Promise<void> {}

  async kvGet(ns: string, key: string, now: number): Promise<unknown | undefined> {
    const entry = this.kv.get(ns)?.get(key)
    if (!entry) return undefined
    if (entry.expiresAt !== null && entry.expiresAt <= now) {
      this.kv.get(ns)?.delete(key)
      return undefined
    }
    return JSON.parse(entry.json)
  }

  async kvSet(ns: string, key: string, value: unknown, expiresAt: number | null): Promise<void> {
    let bucket = this.kv.get(ns)
    if (!bucket) {
      bucket = new Map()
      this.kv.set(ns, bucket)
    }
    bucket.set(key, { json: JSON.stringify(value), expiresAt })
  }

  async kvDelete(ns: string, key: string): Promise<void> {
    this.kv.get(ns)?.delete(key)
  }

  async kvList(ns: string, now: number): Promise<Array<{ key: string; value: unknown }>> {
    const bucket = this.kv.get(ns)
    if (!bucket) return []
    return [...bucket]
      .filter(([, e]) => e.expiresAt === null || e.expiresAt > now)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, e]) => ({ key, value: JSON.parse(e.json) }))
  }

  async kvPurgeExpired(now: number): Promise<number> {
    let count = 0
    for (const bucket of this.kv.values()) {
      for (const [key, entry] of bucket) {
        if (entry.expiresAt !== null && entry.expiresAt <= now) {
          bucket.delete(key)
          count++
        }
      }
    }
    return count
  }

  async kvSetIfAbsent(
    ns: string,
    key: string,
    value: unknown,
    expiresAt: number | null,
    now: number,
  ): Promise<boolean> {
    if ((await this.kvGet(ns, key, now)) !== undefined) return false
    await this.kvSet(ns, key, value, expiresAt)
    return true
  }

  async kvIncr(ns: string, key: string, by: number, expiresAt: number | null, now: number): Promise<number> {
    const current = await this.kvGet(ns, key, now)
    if (current === undefined) {
      await this.kvSet(ns, key, by, expiresAt)
      return by
    }
    const next = Number(current) + by
    await this.kvSet(ns, key, next, this.kv.get(ns)?.get(key)?.expiresAt ?? null)
    return next
  }

  async jobInsert(job: StoredJob): Promise<void> {
    this.jobs.set(job.id, JSON.stringify(job))
  }

  async jobDelete(id: string): Promise<void> {
    this.jobs.delete(id)
  }

  async jobsClaim(now: number, limit: number): Promise<StoredJob[]> {
    const due = [...this.jobs.values()]
      .map((json) => JSON.parse(json) as StoredJob)
      .filter((job) => job.runAt <= now)
      .sort((a, b) => a.runAt - b.runAt)
      .slice(0, limit)
    for (const job of due) this.jobs.delete(job.id)
    return due
  }
}
