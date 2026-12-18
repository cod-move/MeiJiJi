import type { Role } from '@meijiji/sdk'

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
  'settings.promptRich':
    '请回复这条消息，发送 {key} 的新内容：可以是文字，也可以是带说明的图片或视频\n加按钮：单独一行写 [按钮文字](https://链接)\n当前：{value}\n{description}',
  'settings.badButton': '按钮链接无效：',
  'cmd.menu': '打开按钮菜单',
  'cmd.plan': '查看本群的套餐和到期时间',
  'menu.home':
    '👋 你好！我是 {name}，一个可以按需开启功能的群管理机器人。\n\n把我加到你的群或频道并设为管理员，然后在下面的按钮里管理它们。',
  'menu.addGroup': '➕ 把我加到群组',
  'menu.addChannel': '📢 把我加到频道',
  'menu.myChats': '👥 我管理的群',
  'menu.web': '🌐 网页管理后台',
  'menu.webChat': '🌐 在网页上管理这个群',
  'menu.webLink': '🔐 网页管理后台的登录链接，5 分钟内有效，只能用一次，请不要转发给别人：\n\n{url}',
  'menu.plans': '📦 套餐',
  'menu.help': '❓ 帮助',
  'menu.back': '« 返回',
  'menu.settings': '⚙️ 设置',
  'menu.chatsTitle': '你管理的群和频道（Bot 也在里面）：',
  'menu.chatsEmpty':
    '还没有找到你管理的群。\n先把我加到群里并设为管理员，然后在群里发送 /admin，这个列表就会出现。',
  'menu.notAdmin': '你不是这个群的管理员',
  'menu.groupIntro': '👋 大家好！我已经加入本群。\n管理员可以点下面的按钮设置功能，也可以在网页后台管理。',
  'menu.groupTitle': '📋 本群的机器人',
  'menu.helpText':
    '常用操作：\n• 把我加到群里并设为管理员\n• 群里发送 /settings 打开设置菜单，点按钮开关功能、改配置\n• 群里发送 /help 查看所有命令\n• 私聊发送 /admin 获取网页后台的登录链接，在网页上管理关键词回复、欢迎语、抽奖等',
  'plan.current': '📦 当前套餐：{plan}{trial}，到期：{until}',
  'plan.free': '📦 当前使用免费套餐：{plan}{expired}',
  'plan.none': '📦 本群还没有开通套餐{expired}，开通后才能使用插件功能',
  'plan.forever': '永久',
  'plan.trialTag': '（试用）',
  'plan.expiredTag': '（之前的订阅已到期）',
  'plan.freeTag': '🆓 免费套餐：没有开通时自动使用',
  'plan.allPlugins': '全部功能',
  'plan.noPlugins': '（无）',
  'plan.days': '时长：{days} 天',
  'plan.includes': '包含：{plugins}',
  'plan.noneOffered': '暂时没有可以开通的套餐。',
  'plan.contact': 'ℹ️ 开通方式：{contact}',
  'plan.trialButton': '🎁 免费试用 {days} 天',
  'plan.requestButton': '申请开通：{plan}',
  'plan.creatorOnly': '只有群主可以操作套餐',
  'plan.trialUsed': '这个群已经试用过了，或者当前没有试用活动',
  'plan.trialStarted': '🎁 已开始试用 {plan}，到期：{until}',
  'plan.gone': '这个套餐已经下架了',
  'plan.requestNotice': '📮 开通申请\n群：{chat}（{chatId}）\n申请人：{user}（{userId}）\n套餐：{plan}',
  'plan.grantButton': '✅ 开通 {days} 天',
  'plan.grantForever': '✅ 永久开通',
  'plan.requested': '已经把申请发给平台管理员，开通后会在群里通知。',
  'plan.requestFailed': '暂时无法自动通知管理员，请通过这个方式联系开通：{contact}',
  'plan.granted': '✅ 已为 {chat} 开通 {plan}，到期：{until}',
  'plan.activated': '🎉 本群已开通 {plan}，到期：{until}。感谢支持！',
  'plan.renewButton': '📦 续费',
  'plan.remindNotice': '⏰ 本群的 {plan} 将于 {until} 到期，到期后相关功能会停用，请群主及时续费。',
  'plan.expiredNotice': '⚠️ 本群的 {plan} 已到期，相关功能已经停用。群主可以点下面的按钮续费。',
  'plan.locked': '🔒 当前套餐不包含插件 {id}，请先升级套餐（发送 /plan 查看）',
  'settings.locked': '🔒 当前套餐不包含这个功能，发送 /plan 查看套餐',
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
  'settings.promptRich':
    'Reply to this message with the new content of {key}: text, or a photo or video with a caption\nButtons: put [Button text](https://link) on its own line\nCurrent: {value}\n{description}',
  'settings.badButton': 'Invalid button link:',
  'cmd.menu': 'Open the button menu',
  'cmd.plan': "Show this group's plan and expiry",
  'menu.home':
    '👋 Hi! I am {name}, a group management bot whose features you switch on as you need them.\n\nAdd me to your group or channel as an admin, then manage them with the buttons below.',
  'menu.addGroup': '➕ Add me to a group',
  'menu.addChannel': '📢 Add me to a channel',
  'menu.myChats': '👥 My groups',
  'menu.web': '🌐 Web admin panel',
  'menu.webChat': '🌐 Manage this group on the web',
  'menu.webLink':
    '🔐 Login link for the web admin panel. It works once, for 5 minutes. Do not share it:\n\n{url}',
  'menu.plans': '📦 Plans',
  'menu.help': '❓ Help',
  'menu.back': '« Back',
  'menu.settings': '⚙️ Settings',
  'menu.chatsTitle': 'Groups and channels you manage (where the bot is too):',
  'menu.chatsEmpty':
    'No groups found yet.\nAdd me to a group as an admin, then send /admin there and the group will show up here.',
  'menu.notAdmin': 'You are not an admin of this group',
  'menu.groupIntro':
    '👋 Hello everyone! I have joined this group.\nAdmins can set me up with the buttons below or in the web admin panel.',
  'menu.groupTitle': '📋 The bot in this group',
  'menu.helpText':
    'Common tasks:\n• Add me to a group as an admin\n• Send /settings in the group to switch features and change settings with buttons\n• Send /help in the group to see all commands\n• Send /admin to me privately for a login link to the web panel, where you can manage keyword replies, welcome messages, giveaways and more',
  'plan.current': '📦 Plan: {plan}{trial}, expires: {until}',
  'plan.free': '📦 Using the free plan: {plan}{expired}',
  'plan.none': '📦 This group has no plan yet{expired}. Plugins work after a plan is activated',
  'plan.forever': 'never',
  'plan.trialTag': ' (trial)',
  'plan.expiredTag': ' (the previous subscription has expired)',
  'plan.freeTag': '🆓 Free plan: used automatically when nothing is active',
  'plan.allPlugins': 'all features',
  'plan.noPlugins': '(none)',
  'plan.days': 'Length: {days} days',
  'plan.includes': 'Includes: {plugins}',
  'plan.noneOffered': 'No plans are available right now.',
  'plan.contact': 'ℹ️ How to subscribe: {contact}',
  'plan.trialButton': '🎁 Free {days}-day trial',
  'plan.requestButton': 'Request: {plan}',
  'plan.creatorOnly': 'Only the group owner can manage the plan',
  'plan.trialUsed': 'This group has already used its trial, or no trial is offered',
  'plan.trialStarted': '🎁 Trial of {plan} started, expires: {until}',
  'plan.gone': 'This plan is no longer offered',
  'plan.requestNotice':
    '📮 Plan request\nGroup: {chat} ({chatId})\nRequested by: {user} ({userId})\nPlan: {plan}',
  'plan.grantButton': '✅ Activate for {days} days',
  'plan.grantForever': '✅ Activate permanently',
  'plan.requested':
    'Your request was sent to the platform admins. The group will be notified once it is activated.',
  'plan.requestFailed': 'Could not notify the admins automatically. Please contact: {contact}',
  'plan.granted': '✅ {plan} activated for {chat}, expires: {until}',
  'plan.activated': '🎉 {plan} is now active in this group, expires: {until}. Thank you!',
  'plan.renewButton': '📦 Renew',
  'plan.remindNotice':
    "⏰ This group's {plan} expires on {until}. Its features stop afterwards. The owner can renew now.",
  'plan.expiredNotice':
    "⚠️ This group's {plan} has expired and its features are off. The owner can renew with the button below.",
  'plan.locked': '🔒 The current plan does not include plugin {id}. Upgrade first (send /plan to see plans)',
  'settings.locked': '🔒 The current plan does not include this feature. Send /plan to see plans',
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
