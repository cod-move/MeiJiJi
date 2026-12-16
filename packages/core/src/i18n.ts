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
  'cmd.plugins': 'List plugins',
  'cmd.enable': 'Enable a plugin in this chat',
  'cmd.disable': 'Disable a plugin in this chat',
  'cmd.config': 'Show plugin settings',
  'cmd.set': 'Change a plugin setting for this chat',
  'cmd.setglobal': 'Change a plugin setting globally',
}

export type Locale = 'zh-CN' | 'en'

const dictionaries: Record<Locale, Record<MessageKey, string>> = { 'zh-CN': zhCN, en }

export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string

export function createTranslator(locale: Locale): Translate {
  const dict = dictionaries[locale]
  return (key, params = {}) =>
    dict[key].replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole))
}

export function roleKey(role: Role): MessageKey {
  return `role.${role}`
}
