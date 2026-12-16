import { type AnyPlugin, ConfigValidationError, z } from '@tgp/sdk'
import type { Clock } from './kv'
import type { CoreLogger } from './logger'
import type { Storage } from './storage/types'

type Raw = Record<string, unknown>
const GLOBAL_KEY = 'global'

/**
 * 配置分层：Schema 默认值 ← Bot 全局配置 ← 聊天配置。
 * 存储里只保存用户改过的字段（原始值），读取时合并后再用 Schema 解析。
 */
export class ConfigService {
  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly logger: CoreLogger,
  ) {}

  /** 启动时检查：没有任何存储值时 Schema 也必须能解析成功 */
  static assertDefaults(plugin: AnyPlugin): void {
    if (!plugin.config) return
    const result = plugin.config.safeParse({})
    if (!result.success) {
      throw new Error(
        `插件 ${plugin.id} 的配置 Schema 缺少默认值：${z.prettifyError(result.error)}\n每个配置项都必须有 .default() 或 .optional()`,
      )
    }
  }

  private ns(botId: string, pluginId: string) {
    return `cfg:${botId}:${pluginId}`
  }

  private async raw(botId: string, pluginId: string, key: string): Promise<Raw> {
    return ((await this.storage.kvGet(this.ns(botId, pluginId), key, this.clock())) as Raw) ?? {}
  }

  async resolve(botId: string, plugin: AnyPlugin, chatId: number | null): Promise<Raw> {
    if (!plugin.config) return {}
    const global = await this.raw(botId, plugin.id, GLOBAL_KEY)
    const chat = chatId === null ? {} : await this.raw(botId, plugin.id, String(chatId))
    const merged: Raw = { ...global, ...chat }

    const schema = plugin.config as z.ZodObject
    const result = schema.safeParse(merged)
    if (result.success) return result.data as Raw

    // Schema 升级后旧值可能不再合法：丢弃不合法的字段，回退到默认值
    const bad = new Set(result.error.issues.map((i) => i.path[0]).filter((k) => k !== undefined))
    this.logger.warn(
      `插件 ${plugin.id} 在聊天 ${chatId ?? GLOBAL_KEY} 的配置有无效字段，已回退为默认值：${[...bad].join(', ')}`,
    )
    for (const key of bad) delete merged[key as string]
    return schema.parse(merged) as Raw
  }

  async patch(botId: string, plugin: AnyPlugin, chatId: number | null, patch: Raw): Promise<Raw> {
    if (!plugin.config) throw new ConfigValidationError(`插件 ${plugin.id} 没有配置项`, [])
    const schema = plugin.config as z.ZodObject
    const shape = schema.shape as Record<string, unknown>
    const unknownKeys = Object.keys(patch).filter((k) => !(k in shape))
    if (unknownKeys.length > 0) {
      throw new ConfigValidationError(
        `未知配置项：${unknownKeys.join(', ')}`,
        unknownKeys.map((k) => ({ path: [k], message: 'unknown key' })),
      )
    }

    const key = chatId === null ? GLOBAL_KEY : String(chatId)
    const global = await this.raw(botId, plugin.id, GLOBAL_KEY)
    const current = chatId === null ? global : await this.raw(botId, plugin.id, key)
    const next: Raw = { ...current, ...patch }
    const merged = chatId === null ? next : { ...global, ...next }

    const result = schema.safeParse(merged)
    if (!result.success) {
      throw new ConfigValidationError(
        z.prettifyError(result.error),
        result.error.issues.map((i) => ({ path: i.path, message: i.message })),
      )
    }
    await this.storage.kvSet(this.ns(botId, plugin.id), key, next, null)
    return result.data as Raw
  }
}
