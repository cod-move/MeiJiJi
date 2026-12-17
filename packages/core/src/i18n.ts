import type { Role } from '@tgp/sdk'

/** 平台内置提示文本。插件级 i18n（Fluent）在 M1 阶段接入 */
const zhCN = {
  'role.user': '普通成员',
  'role.admin': '管理员',
  'role.creator': '群主',
  'role.superuser': '平台超管',
  'error.noPermission': '⛔ 这个命令需要{role}权限',
  'help.title': '可用命令：',
  'help.empty': '当前没有可用命令',
  'plugins.title': '插件列表（✅ 已启用 · ⛔ 已停用 · ➖ 不适用于此聊天）：',
  'plugins.unknown': '未找到插件：{id}',
  'plugins.usage': '用法：/{command} <插件ID>',
  'plugins.enabled': '✅ 已启用插件 {id}',
  'plugins.disabled': '⛔ 已停用插件 {id}',
  'plugins.notInScope': '插件 {id} 不适用于此类聊天',
  'config.usage': '用法：/{command} <插件ID> <配置项> <值>',
  'config.none': '插件 {id} 没有配置项',
  'config.title': '插件 {id} 的配置（当前聊天）：',
  'config.titleGlobal': '插件 {id} 的全局配置：',
  'config.unknownKey': '插件 {id} 没有配置项 {key}',
  'config.invalid': '❌ 配置无效：{error}',
  'config.saved': '✅ 已保存 {key} = {value}',
  'config.noChat': '这个命令只能在聊天中使用',
  'cmd.help': '查看可用命令',
  'cmd.plugins': '查看插件列表',
  'cmd.enable': '在当前聊天启用插件',
  'cmd.disable': '在当前聊天停用插件',
  'cmd.config': '查看插件配置',
  'cmd.set': '修改插件在当前聊天的配置',
  'cmd.setglobal': '修改插件的全局配置',
  'cmd.settings': '打开设置菜单',
  'cmd.lang': '设置当前聊天的语言',
  'cmd.admin': '打开 Web 管理后台',
  'admin.link': '🔐 Web 管理后台的登录链接，{minutes} 分钟内有效，只能用一次，请不要转发给别人：\n\n{url}',
  'admin.open': '打开管理后台',
  'admin.private': '请私聊我获取 Web 管理后台的登录链接。登录后可以在网页上管理本群的插件和配置。',
  'admin.openPrivate': '私聊获取登录链接',
  'lang.current':
    '当前语言：{locale}\n可选：{available}\n用法：/lang <语言>；/lang auto 恢复自动（私聊跟随用户的 Telegram 语言）',
  'lang.unknown': '不支持的语言：{locale}\n可选：{available}',
  'lang.set': '✅ 当前聊天的语言已设为 {locale}',
  'lang.auto': '✅ 已恢复自动选择语言',
  'settings.title': '⚙️ 设置 {chat}\n选择要设置的插件（✅ 已启用 · ⛔ 已停用）：',
  'settings.noPlugins': '当前聊天没有可以设置的插件',
  'settings.statusOn': '状态：✅ 已启用',
  'settings.statusOff': '状态：⛔ 已停用',
  'settings.enable': '启用插件',
  'settings.disable': '停用插件',
  'settings.fieldsHint': '点击下方按钮修改配置：开关类直接切换，选项类依次切换，其他类型会请你回复新值。',
  'settings.reset': '↺ 恢复默认配置',
  'settings.resetDone': '已恢复默认配置',
  'settings.back': '« 返回',
  'settings.close': '✖ 关闭',
  'settings.adminOnly': '只有管理员可以修改设置',
  'settings.expired': '这个设置菜单已过期，请重新发送 /settings',
  'settings.prompt': '请回复这条消息，发送 {key} 的新值\n当前值：{value}\n{description}',
} as const

export type MessageKey = keyof typeof zhCN

const en: Record<MessageKey, string> = {
  'role.user': 'member',
  'role.admin': 'admin',
  'role.creator': 'owner',
  'role.superuser': 'platform superuser',
  'error.noPermission': '⛔ This command requires {role} permission',
  'help.title': 'Available commands:',
  'help.empty': 'No commands available',
  'plugins.title': 'Plugins (✅ enabled · ⛔ disabled · ➖ not applicable here):',
  'plugins.unknown': 'Plugin not found: {id}',
  'plugins.usage': 'Usage: /{command} <plugin-id>',
  'plugins.enabled': '✅ Plugin {id} enabled',
  'plugins.disabled': '⛔ Plugin {id} disabled',
  'plugins.notInScope': 'Plugin {id} does not apply to this kind of chat',
  'config.usage': 'Usage: /{command} <plugin-id> <key> <value>',
  'config.none': 'Plugin {id} has no settings',
  'config.title': 'Settings of {id} (this chat):',
  'config.titleGlobal': 'Global settings of {id}:',
  'config.unknownKey': 'Plugin {id} has no setting {key}',
  'config.invalid': '❌ Invalid value: {error}',
  'config.saved': '✅ Saved {key} = {value}',
  'config.noChat': 'This command can only be used in a chat',
  'cmd.help': 'Show available commands',
  'cmd.admin': 'Open the web admin panel',
  'admin.link':
    '🔐 Login link for the web admin panel. It works once and expires in {minutes} minutes. Do not share it:\n\n{url}',
  'admin.open': 'Open admin panel',
  'admin.private':
    'Message me privately to get a login link for the web admin panel, where you can manage this group’s plugins and settings.',
  'admin.openPrivate': 'Get login link',
  'cmd.plugins': 'List plugins',
  'cmd.enable': 'Enable a plugin in this chat',
  'cmd.disable': 'Disable a plugin in this chat',
  'cmd.config': 'Show plugin settings',
  'cmd.set': 'Change a plugin setting for this chat',
  'cmd.setglobal': 'Change a plugin setting globally',
  'cmd.settings': 'Open the settings menu',
  'cmd.lang': 'Set the language of this chat',
  'lang.current':
    'Current language: {locale}\nAvailable: {available}\nUsage: /lang <language>; /lang auto to choose automatically (private chats follow your Telegram language)',
  'lang.unknown': 'Unsupported language: {locale}\nAvailable: {available}',
  'lang.set': '✅ Language of this chat set to {locale}',
  'lang.auto': '✅ Language will be chosen automatically',
  'settings.title': '⚙️ Settings {chat}\nChoose a plugin (✅ enabled · ⛔ disabled):',
  'settings.noPlugins': 'No plugins can be configured in this chat',
  'settings.statusOn': 'Status: ✅ enabled',
  'settings.statusOff': 'Status: ⛔ disabled',
  'settings.enable': 'Enable plugin',
  'settings.disable': 'Disable plugin',
  'settings.fieldsHint':
    'Tap a setting below: switches toggle, choices cycle, anything else asks you to reply with a value.',
  'settings.reset': '↺ Reset to defaults',
  'settings.resetDone': 'Settings reset',
  'settings.back': '« Back',
  'settings.close': '✖ Close',
  'settings.adminOnly': 'Only admins can change settings',
  'settings.expired': 'This menu has expired, send /settings again',
  'settings.prompt': 'Reply to this message with the new value of {key}\nCurrent: {value}\n{description}',
}

export type Locale = 'zh-CN' | 'en'

const dictionaries: Record<Locale, Record<MessageKey, string>> = { 'zh-CN': zhCN, en }

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

/** 平台内置提示支持的语言 */
export const CORE_LOCALES: readonly Locale[] = ['zh-CN', 'en']

/**
 * 在 available 里找与 tag 最匹配的语言：先精确匹配（不区分大小写），再按主语言匹配。
 * 例如 en-US → en，zh-hans → zh-CN。找不到返回 undefined。
 */
export function matchLocale(
  tag: string | undefined | null,
  available: readonly string[],
): string | undefined {
  if (!tag) return undefined
  const lower = tag.toLowerCase().replace(/_/g, '-')
  const exact = available.find((l) => l.toLowerCase() === lower)
  if (exact) return exact
  const base = lower.split('-')[0]
  return available.find((l) => l.toLowerCase().split(/[-_]/)[0] === base)
}

const translators = new Map<Locale, Translate>()

export function createTranslator(locale: Locale): Translate {
  let translate = translators.get(locale)
  if (!translate) {
    const dict = dictionaries[locale]
    translate = (key, params = {}) =>
      dict[key].replace(/\{(\w+)\}/g, (whole, name: string) =>
        name in params ? String(params[name]) : whole,
      )
    translators.set(locale, translate)
  }
  return translate
}

/** 按语言标签（如 en-US）取平台内置提示的翻译函数；不支持的语言用 fallback */
export function translatorFor(tag: string | undefined, fallback: Locale): Translate {
  return createTranslator((matchLocale(tag, CORE_LOCALES) as Locale | undefined) ?? fallback)
}

export function roleKey(role: Role): MessageKey {
  return `role.${role}`
}
