import type { Context } from 'grammy'
import type { CacheBus } from './cache-bus.ts'
import type { Locale } from './i18n.ts'
import type { Clock } from './kv.ts'
import type { Storage } from './storage/types.ts'

/**
 * 决定每条 update 用什么语言：
 * 1. 聊天里用 /lang 设置过的语言
 * 2. 私聊（或没有聊天的 update）：用户 Telegram 客户端的语言
 * 3. 平台默认语言
 * 群里不跟随发言者的语言，因为回复所有人都能看到。
 */
export class LocaleService {
  private readonly cache = new Map<string, string | null>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    readonly defaultLocale: Locale,
    private readonly bus?: CacheBus,
  ) {
    bus?.on('locale', (key) => (key === null ? this.cache.clear() : this.cache.delete(key)))
  }

  async getChatLocale(botId: string, chatId: number): Promise<string | null> {
    const key = `${botId}:${chatId}`
    let value = this.cache.get(key)
    if (value === undefined) {
      const stored = await this.storage.kvGet(`locale:${botId}`, String(chatId), this.clock())
      value = typeof stored === 'string' ? stored : null
      this.cache.set(key, value)
    }
    return value
  }

  /** locale 传 null 表示恢复自动选择 */
  async setChatLocale(botId: string, chatId: number, locale: string | null): Promise<void> {
    if (locale === null) await this.storage.kvDelete(`locale:${botId}`, String(chatId))
    else await this.storage.kvSet(`locale:${botId}`, String(chatId), locale, null)
    this.cache.set(`${botId}:${chatId}`, locale)
    await this.bus?.invalidate('locale', `${botId}:${chatId}`)
  }

  async resolve(botId: string, ctx: Context): Promise<string> {
    const chat = ctx.chat
    if (chat) {
      const chosen = await this.getChatLocale(botId, chat.id)
      if (chosen) return chosen
    }
    if (!chat || chat.type === 'private') {
      const code = ctx.from?.language_code
      if (code) return code
    }
    return this.defaultLocale
  }
}
