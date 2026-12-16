import type { AnyPlugin } from '@tgp/sdk'
import type { Clock } from './kv'
import type { Storage } from './storage/types'

/** 记录每个聊天里插件的启用状态；带内存缓存，因为每条 update 都要查询 */
export class PluginStateService {
  private readonly cache = new Map<string, boolean | null>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
  ) {}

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
    this.cache.set(this.key(botId, chatId, pluginId), enabled)
  }
}
