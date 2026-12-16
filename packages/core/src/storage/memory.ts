import type { Storage, StoredJob } from './types'

interface Entry {
  json: string
  expiresAt: number | null
}

/** 内存存储：用于测试和临时运行，进程退出后数据丢失 */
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

  async jobInsert(job: StoredJob): Promise<void> {
    this.jobs.set(job.id, JSON.stringify(job))
  }

  async jobDelete(id: string): Promise<void> {
    this.jobs.delete(id)
  }

  async jobsDue(now: number, limit: number): Promise<StoredJob[]> {
    return [...this.jobs.values()]
      .map((json) => JSON.parse(json) as StoredJob)
      .filter((job) => job.runAt <= now)
      .sort((a, b) => a.runAt - b.runAt)
      .slice(0, limit)
  }
}
