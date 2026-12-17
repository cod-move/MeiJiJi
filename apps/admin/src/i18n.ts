import { ref } from 'vue'

const zh = {
  appName: 'TGP 管理后台',
  chats: '群组',
  global: '全局配置',
  overview: '概览',
  logout: '退出',
  loading: '加载中…',
  retry: '重试',
  save: '保存',
  saving: '保存中…',
  saved: '已保存',
  cancel: '撤销修改',
  back: '返回',
  superuser: '超管',
  'login.title': '登录管理后台',
  'login.subtitle': '用你的 Telegram 账号登录，管理 Bot 的插件和配置。',
  'login.widget': '使用 Telegram 登录',
  'login.widgetHint': '需要部署者先在 @BotFather 里为 @{bot} 设置域名（/setdomain）。',
  'login.or': '或者',
  'login.command': '私聊 Bot 发送 /admin，点击它回复的登录链接。',
  'login.checking': '正在登录…',
  'login.invalidToken': '登录链接无效、已过期或已经用过，请重新发送 /admin 获取。',
  'login.invalidWidget': 'Telegram 登录校验失败，请重试。',
  'login.widgetFailed': '没能加载 Telegram 登录组件，请检查网络，或者改用 /admin 登录。',
  'chats.title': '我管理的群组',
  'chats.titleAll': '所有群组和频道',
  'chats.search': '搜索群名、用户名或 ID',
  'chats.empty': '没有找到你管理的群。在群里发送 /admin 后刷新这个页面。',
  'chats.emptyAll': 'Bot 还没有在任何群里收到过消息。',
  'chats.noMatch': '没有匹配的群组',
  'type.group': '群组',
  'type.supergroup': '超级群',
  'type.channel': '频道',
  'scope.globalHint': '这里是所有群的默认配置；群里单独改过的配置项以群里为准。',
  'scope.plugins': '插件',
  'scope.notInScope': '不适用于这类聊天',
  'scope.configure': '配置',
  'scope.enabled': '已启用',
  'scope.disabled': '已停用',
  'scope.pickPlugin': '选择左侧的插件查看和修改配置。',
  'config.title': '{plugin} 的配置',
  'config.overridden': '已单独设置',
  'config.inheritedGlobal': '使用全局配置',
  'config.inheritedDefault': '默认值',
  'config.reset': '恢复默认',
  'config.resetTo': '恢复后：{value}',
  'config.invalidJson': '不是有效的 JSON',
  'config.invalid': '有配置项不符合要求，请检查标红的地方。',
  'config.none': '这个插件没有配置项。',
  'config.notNumber': '请输入数字',
  'config.notInteger': '请输入整数',
  'config.range': '范围 {min} – {max}',
  'config.maxLength': '最多 {max} 个字符',
  'overview.bot': 'Bot',
  'overview.mode': '接收方式',
  'overview.polling': '长轮询',
  'overview.webhook': 'Webhook',
  'overview.uptime': '已运行',
  'overview.chats': '群组和频道',
  'overview.ai': 'AI 服务',
  'overview.aiOff': '未配置',
  'overview.plugins': '已加载的插件',
  'overview.notStarted': '未启动',
  plugins: '插件',
  'plugins.installed': '已安装的插件',
  'plugins.builtin': '自带',
  'plugins.npm': 'npm',
  'plugins.allChats': '所有聊天',
  'plugins.market': '插件市场',
  'plugins.marketHint': '搜索 npm 上带 {keyword} 关键词的插件。安装需要在服务器上执行命令，重启后生效。',
  'plugins.searchPlaceholder': '搜索插件，例如 天气、weather',
  'plugins.search': '搜索',
  'plugins.noResults': '没有找到插件',
  'plugins.total': '共 {n} 个',
  'plugins.more': '加载更多',
  'plugins.copy': '复制安装命令',
  'plugins.copied': '已复制',
  'plugins.installedTag': '已安装',
  'plugins.marketOff': '服务器关闭了插件市场搜索（ADMIN_MARKET=false）。可以在服务器上运行 pnpm tgp search。',
  'plugins.trust': '第三方插件会以 Bot 的全部权限运行，请只安装你信任的插件。',
  'plugins.uninstall': '卸载：{command}',
  'tab.plugins': '插件',
  'tab.data': '数据',
  'tab.audit': '操作日志',
  'data.empty': '插件还没有提供可以在后台查看的数据。',
  'data.search': '搜索',
  'data.noItems': '没有数据',
  'data.total': '共 {n} 条',
  'data.prev': '上一页',
  'data.next': '下一页',
  'data.remove': '删除',
  'data.confirm': '确定删除“{name}”吗？此操作不能撤销。',
  'data.gone': '这条数据已经不存在了。',
  'data.readOnly': '只读',
  'audit.disabled': '当前存储不支持记录操作日志（内存存储）。',
  'audit.empty': '还没有记录。群管操作（封禁、禁言、警告等）和后台操作会显示在这里，保留 90 天。',
  'audit.allActions': '全部操作',
  'audit.more': '加载更多',
  'audit.time': '时间',
  'audit.action': '操作',
  'audit.actor': '操作人',
  'audit.target': '对象',
  'audit.detail': '详情',
  'audit.auto': '自动',
  'audit.web': '后台',
  'action.ban': '封禁',
  'action.unban': '解封',
  'action.mute': '禁言',
  'action.unmute': '解除禁言',
  'action.kick': '踢出',
  'action.warn': '警告',
  'action.unwarn': '撤销警告',
  'action.delete': '删除消息',
  'action.plugin.enable': '启用插件',
  'action.plugin.disable': '停用插件',
  'action.config.update': '修改配置',
  'action.data.remove': '删除数据',
  'detail.reason': '原因：{v}',
  'detail.duration': '时长：{v}',
  'detail.forever': '永久',
  'detail.plugin': '插件：{v}',
  'error.market': '暂时无法访问 npm，请稍后再试（服务器需要能访问 npm registry）。',
  'error.forbidden': '你没有权限访问这里。',
  'error.notFound': '没有找到，可能 Bot 已经离开了这个群。',
  'error.generic': '出错了：{code}',
  'time.minutes': '{n} 分钟',
  'time.hours': '{n} 小时',
  'time.days': '{n} 天',
}

type Key = keyof typeof zh

const en: Record<Key, string> = {
  appName: 'TGP Admin',
  chats: 'Chats',
  global: 'Global settings',
  overview: 'Overview',
  logout: 'Log out',
  loading: 'Loading…',
  retry: 'Retry',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved',
  cancel: 'Discard changes',
  back: 'Back',
  superuser: 'Superuser',
  'login.title': 'Sign in',
  'login.subtitle': 'Sign in with your Telegram account to manage the bot’s plugins and settings.',
  'login.widget': 'Log in with Telegram',
  'login.widgetHint': 'The operator must first set the domain for @{bot} in @BotFather (/setdomain).',
  'login.or': 'or',
  'login.command': 'Send /admin to the bot in a private chat and open the login link it replies with.',
  'login.checking': 'Signing in…',
  'login.invalidToken': 'This login link is invalid, expired or already used. Send /admin again.',
  'login.invalidWidget': 'Telegram login could not be verified. Please try again.',
  'login.widgetFailed': 'Could not load the Telegram login widget. Check your network or use /admin instead.',
  'chats.title': 'Chats you manage',
  'chats.titleAll': 'All groups and channels',
  'chats.search': 'Search by title, username or ID',
  'chats.empty': 'No chats found that you manage. Send /admin in your group, then refresh this page.',
  'chats.emptyAll': 'The bot has not received messages in any group yet.',
  'chats.noMatch': 'No matching chats',
  'type.group': 'Group',
  'type.supergroup': 'Supergroup',
  'type.channel': 'Channel',
  'scope.globalHint': 'Defaults for every chat. Settings changed in a chat take precedence there.',
  'scope.plugins': 'Plugins',
  'scope.notInScope': 'Not available for this kind of chat',
  'scope.configure': 'Settings',
  'scope.enabled': 'Enabled',
  'scope.disabled': 'Disabled',
  'scope.pickPlugin': 'Pick a plugin to view and change its settings.',
  'config.title': 'Settings of {plugin}',
  'config.overridden': 'Set here',
  'config.inheritedGlobal': 'From global settings',
  'config.inheritedDefault': 'Default',
  'config.reset': 'Reset',
  'config.resetTo': 'After reset: {value}',
  'config.invalidJson': 'Not valid JSON',
  'config.invalid': 'Some settings are invalid. Check the fields marked in red.',
  'config.none': 'This plugin has no settings.',
  'config.notNumber': 'Enter a number',
  'config.notInteger': 'Enter a whole number',
  'config.range': 'Range {min} – {max}',
  'config.maxLength': 'Up to {max} characters',
  'overview.bot': 'Bot',
  'overview.mode': 'Updates',
  'overview.polling': 'Long polling',
  'overview.webhook': 'Webhook',
  'overview.uptime': 'Uptime',
  'overview.chats': 'Groups and channels',
  'overview.ai': 'AI service',
  'overview.aiOff': 'Not configured',
  'overview.plugins': 'Loaded plugins',
  'overview.notStarted': 'Not started',
  plugins: 'Plugins',
  'plugins.installed': 'Installed plugins',
  'plugins.builtin': 'built-in',
  'plugins.npm': 'npm',
  'plugins.allChats': 'all chats',
  'plugins.market': 'Plugin market',
  'plugins.marketHint':
    'Search npm for packages with the {keyword} keyword. Installing runs a command on the server and takes effect after a restart.',
  'plugins.searchPlaceholder': 'Search plugins, e.g. weather',
  'plugins.search': 'Search',
  'plugins.noResults': 'No plugins found',
  'plugins.total': '{n} in total',
  'plugins.more': 'Load more',
  'plugins.copy': 'Copy install command',
  'plugins.copied': 'Copied',
  'plugins.installedTag': 'Installed',
  'plugins.marketOff':
    'Market search is turned off on the server (ADMIN_MARKET=false). Run pnpm tgp search on the server instead.',
  'plugins.trust':
    'Third-party plugins run with all of the bot’s permissions. Only install plugins you trust.',
  'plugins.uninstall': 'Uninstall: {command}',
  'tab.plugins': 'Plugins',
  'tab.data': 'Data',
  'tab.audit': 'Audit log',
  'data.empty': 'No plugin provides data to view here yet.',
  'data.search': 'Search',
  'data.noItems': 'Nothing here',
  'data.total': '{n} items',
  'data.prev': 'Previous',
  'data.next': 'Next',
  'data.remove': 'Delete',
  'data.confirm': 'Delete “{name}”? This cannot be undone.',
  'data.gone': 'This item no longer exists.',
  'data.readOnly': 'Read-only',
  'audit.disabled': 'The current storage cannot keep an audit log (in-memory storage).',
  'audit.empty':
    'Nothing yet. Moderation actions (bans, mutes, warnings…) and changes made here appear in this list for 90 days.',
  'audit.allActions': 'All actions',
  'audit.more': 'Load more',
  'audit.time': 'Time',
  'audit.action': 'Action',
  'audit.actor': 'By',
  'audit.target': 'Target',
  'audit.detail': 'Details',
  'audit.auto': 'automatic',
  'audit.web': 'web',
  'action.ban': 'Ban',
  'action.unban': 'Unban',
  'action.mute': 'Mute',
  'action.unmute': 'Unmute',
  'action.kick': 'Kick',
  'action.warn': 'Warn',
  'action.unwarn': 'Remove warning',
  'action.delete': 'Delete message',
  'action.plugin.enable': 'Enable plugin',
  'action.plugin.disable': 'Disable plugin',
  'action.config.update': 'Change settings',
  'action.data.remove': 'Delete data',
  'detail.reason': 'Reason: {v}',
  'detail.duration': 'Duration: {v}',
  'detail.forever': 'permanent',
  'detail.plugin': 'Plugin: {v}',
  'error.market':
    'Cannot reach npm right now. Please try again later (the server needs access to the npm registry).',
  'error.forbidden': 'You do not have access to this page.',
  'error.notFound': 'Not found. The bot may have left this chat.',
  'error.generic': 'Something went wrong: {code}',
  'time.minutes': '{n} min',
  'time.hours': '{n} h',
  'time.days': '{n} d',
}

export type Locale = 'zh-CN' | 'en'
const dictionaries: Record<Locale, Record<Key, string>> = { 'zh-CN': zh, en }

const saved = localStorage.getItem('tgp-admin-locale')
export const locale = ref<Locale>(
  saved === 'en' || saved === 'zh-CN'
    ? saved
    : navigator.language.toLowerCase().startsWith('zh')
      ? 'zh-CN'
      : 'en',
)

export function setLocale(next: Locale) {
  locale.value = next
  localStorage.setItem('tgp-admin-locale', next)
  document.documentElement.lang = next
}
document.documentElement.lang = locale.value

export function t(key: Key, params: Record<string, string | number> = {}): string {
  return dictionaries[locale.value][key].replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  )
}

/** 把接口错误转成提示文字 */
export function errorText(err: unknown): string {
  const status = (err as { status?: number }).status
  const code = (err as { code?: string }).code ?? String(err)
  if (code === 'market_unavailable') return t('error.market')
  const message = (err as { data?: { message?: unknown } }).data?.message
  if (code === 'plugin_refused' && typeof message === 'string') return message
  if (status === 403) return t('error.forbidden')
  if (status === 404) return t('error.notFound')
  return t('error.generic', { code })
}

/** 操作名称；不认识的（插件自定义的动作）原样显示 */
export function actionLabel(action: string): string {
  const key = `action.${action}` as Key
  return key in zh ? t(key) : action
}

export function duration(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000))
  if (minutes < 60) return t('time.minutes', { n: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return t('time.hours', { n: hours })
  return t('time.days', { n: Math.floor(hours / 24) })
}
