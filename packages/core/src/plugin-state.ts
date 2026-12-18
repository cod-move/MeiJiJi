import type { AnyPlugin } from '@meijiji/sdk'
import type { CacheBus } from './cache-bus.ts'
import type { Clock } from './kv.ts'
import type { Storage } from './storage/types.ts'

/** 记录每个聊天里插件的启用状态；带内存缓存，因为每条 update 都要查询。多进程部署时通过 CacheBus 同步失效 */
export class PluginStateService {
  private readonly cache = new Map<string, boolean | null>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly bus?: CacheBus,
  ) {
    bus?.on('plugins', (key) => (key === null ? this.cache.clear() : this.cache.delete(key)))
  }

  private key(botId: string, chatId: number, pluginId: string) {
    return `${botId}:${chatId}:${pluginId}`
  }

  async isEnabled(botId: string, plugin: AnyPlugin, chatId: number): Promise<boolean> {
    const cacheKey = this.key(botId, chatId, plugin.id)
    let stored = this.cache.get(cacheKey)
    if (stored === undefined) {
      const value = await this.storage.kvGet(`plugins:${botId}`, `${chatId}:${plugin.id}`, this.clock())
      stored = typeof value === 'boolean' ? value : null
      this.cache.set(cacheKey, stored)
    }
    return stored ?? plugin.enabledByDefault ?? true
  }

  async setEnabled(botId: string, pluginId: string, chatId: number, enabled: boolean): Promise<void> {
    await this.storage.kvSet(`plugins:${botId}`, `${chatId}:${pluginId}`, enabled, null)
    const key = this.key(botId, chatId, pluginId)
    this.cache.set(key, enabled)
    await this.bus?.invalidate('plugins', key)
  }
}
