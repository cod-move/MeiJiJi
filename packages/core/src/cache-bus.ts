import type { CoreLogger } from './logger.ts'
import type { Storage } from './storage/types.ts'

const CHANNEL = 'tgp_cache'

/** key 为 null 表示清空整个缓存（和数据库的连接断开过，可能漏掉了通知） */
export type InvalidateHandler = (key: string | null) => void

/**
 * 多进程部署时让各进程的内存缓存同时失效。存储支持 publish/subscribe（PostgreSQL）时，
 * 写入方广播“某个键变了”，所有进程（包括自己）删除这个缓存项；单进程存储下什么都不做。
 */
export class CacheBus {
  private readonly handlers = new Map<string, Set<InvalidateHandler>>()
  private started = false

  constructor(
    private readonly storage: Storage,
    private readonly logger: CoreLogger,
  ) {}

  async start(): Promise<void> {
    if (this.started || !this.storage.subscribe) return
    this.started = true
    await this.storage.subscribe(CHANNEL, (message) => this.dispatch(message))
  }

  stop(): void {
    this.started = false
  }

  on(topic: string, handler: InvalidateHandler): void {
    let set = this.handlers.get(topic)
    if (!set) {
      set = new Set()
      this.handlers.set(topic, set)
    }
    set.add(handler)
  }

  /** 通知其他进程这个键变了。失败只记日志：数据已经写入，最坏情况是别的进程暂时读到旧缓存 */
  async invalidate(topic: string, key: string): Promise<void> {
    if (!this.storage.publish) return
    try {
      await this.storage.publish(CHANNEL, JSON.stringify([topic, key]))
    } catch (err) {
      this.logger.warn(`广播缓存失效失败（${topic}）`, err)
    }
  }

  private dispatch(message: string | null): void {
    if (message === null) {
      for (const set of this.handlers.values()) for (const h of set) h(null)
      return
    }
    try {
      const [topic, key] = JSON.parse(message) as [string, string]
      for (const h of this.handlers.get(topic) ?? []) h(key)
    } catch {
      this.logger.warn(`收到无法解析的缓存通知：${message.slice(0, 100)}`)
    }
  }
}
