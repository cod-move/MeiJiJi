import { type AnyPlugin, type PluginI18n, renderTemplate } from '@meijiji/sdk'
import { matchLocale } from './i18n.ts'
import type { LocaleService } from './locale.ts'
import type { CoreLogger } from './logger.ts'

export function createPluginI18n(
  plugin: AnyPlugin,
  botId: string,
  locales: LocaleService,
  logger: CoreLogger,
): PluginI18n {
  const messages = plugin.locales ?? {}
  const available = Object.keys(messages)
  const fallback = matchLocale(locales.defaultLocale, available) ?? available[0]
  const warned = new Set<string>()

  return {
    locales: available,
    t(target, key, params = {}) {
      const tag = typeof target === 'string' ? target : target.meijiji?.locale
      const locale = matchLocale(tag, available) ?? fallback
      const text =
        (locale === undefined ? undefined : messages[locale]?.[key]) ??
        (fallback === undefined ? undefined : messages[fallback]?.[key])
      if (text === undefined) {
        if (!warned.has(key)) {
          warned.add(key)
          logger.warn(`插件 ${plugin.id} 缺少文本 ${key}`)
        }
        return key
      }
      return renderTemplate(text, params)
    },
    async chatLocale(chatId) {
      return (await locales.getChatLocale(botId, chatId)) ?? locales.defaultLocale
    },
  }
}

/** 启动时检查：各语言的键是否和第一种语言一致，缺的打警告 */
export function checkPluginLocales(plugin: AnyPlugin, logger: CoreLogger): void {
  const entries = Object.entries(plugin.locales ?? {})
  const [first] = entries
  if (!first) return
  const keys = new Set(Object.keys(first[1]))
  for (const [locale, dict] of entries.slice(1)) {
    const missing = [...keys].filter((k) => !(k in dict))
    if (missing.length > 0) {
      logger.warn(`插件 ${plugin.id} 的 ${locale} 文本缺少：${missing.join(', ')}（将使用默认语言）`)
    }
  }
}
