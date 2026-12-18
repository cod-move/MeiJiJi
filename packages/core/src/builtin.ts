import type { Scheduler } from '@meijiji/sdk'
import {
  type AnyPlugin,
  ConfigValidationError,
  displayName,
  type KvStore,
  type MeijijiContext,
  type Role,
} from '@meijiji/sdk'
import { type CommandContext, Composer } from 'grammy'
import type { AdminUser } from './admin/auth.ts'
import type { ChatRegistry } from './admin/chats.ts'
import { CORE_PLUGIN_ID, type CommandRegistry } from './commands.ts'
import type { ConfigService } from './config.ts'
import { matchLocale, roleKey, type Translate, translatorFor } from './i18n.ts'
import type { Clock } from './kv.ts'
import type { LocaleService } from './locale.ts'
import type { CoreLogger } from './logger.ts'
import { createMenu } from './menu.ts'
import { RoleResolver } from './roles.ts'
import type { SaasService } from './saas.ts'
import { coerceValue, describeSchema } from './schema.ts'
import { createSettings } from './settings.ts'

export interface BuiltinDeps {
  botId: string
  plugins: readonly AnyPlugin[]
  commands: CommandRegistry
  config: ConfigService
  /** 在某个聊天启用或停用插件（会调用插件的 onEnable / onDisable） */
  setEnabled(plugin: AnyPlugin, chatId: number, enabled: boolean): Promise<void>
  clock: Clock
  /** 内置命令自己的数据（设置菜单的输入状态） */
  store: KvStore
  /** 默认语言的翻译函数，用于命令说明 */
  t: Translate
  /** 按 update 的语言取翻译函数 */
  tr(ctx: MeijijiContext): Translate
  locales: LocaleService
  /** 平台和插件支持的全部语言 */
  availableLocales: readonly string[]
  /** 插件是否在 ctx 所在的聊天中生效 */
  isActive(plugin: AnyPlugin, ctx: MeijijiContext): Promise<boolean>
  /** 当前套餐是否包含这个插件（SaaS 模式没开时总是 true） */
  allowed(plugin: AnyPlugin, chat: { id: number; type: string }): Promise<boolean>
  saas: SaasService
  roles: RoleResolver
  chats?: ChatRegistry
  logger: CoreLogger
  /** 平台的定时任务（用来每小时检查套餐到期） */
  scheduler?: Scheduler
  /** 开启 Web 后台时提供：生成登录链接，记录群管理员 */
  admin?: {
    loginUrl(user: AdminUser, next?: string): Promise<string>
    ttlMinutes: number
    noteAdmin(chatId: number, userId: number): Promise<void>
  }
}

type Handler = (ctx: CommandContext<MeijijiContext>) => unknown

/** 平台内置命令：/help /plugins /settings /lang /enable /disable /config /set /setglobal */
export function createBuiltinComposer(deps: BuiltinDeps) {
  const { botId, plugins, commands, config, tr } = deps
  const composer = new Composer<MeijijiContext>()
  const findPlugin = (id: string) => plugins.find((p) => p.id === id)

  const register = (name: string, role: Role, handler: Handler) => {
    commands.add({
      name,
      pluginId: CORE_PLUGIN_ID,
      role,
      description: deps.t(`cmd.${name}` as Parameters<Translate>[0]),
    })
    composer.command(name, async (ctx) => {
      if (!(await ctx.meijiji.hasRole(role))) {
        await ctx.reply(tr(ctx)('error.noPermission', { role: tr(ctx)(roleKey(role)) }))
        return
      }
      await handler(ctx)
    })
  }

  register('help', 'user', async (ctx) => {
    const role = await ctx.meijiji.getRole()
    const lines: string[] = []
    for (const entry of commands.list()) {
      if (!entry.description || !RoleResolver.atLeast(role, entry.role)) continue
      if (entry.pluginId !== CORE_PLUGIN_ID) {
        const plugin = findPlugin(entry.pluginId)
        if (!plugin || !(await deps.isActive(plugin, ctx))) continue
      }
      lines.push(`/${entry.name} — ${entry.description}`)
    }
    await ctx.reply(lines.length ? `${tr(ctx)('help.title')}\n${lines.join('\n')}` : tr(ctx)('help.empty'))
  })

  register('plugins', 'user', async (ctx) => {
    const lines = await Promise.all(
      plugins.map(async (p) => {
        const inScope = !p.scope || p.scope.includes(ctx.chat.type)
        const icon = !inScope ? '➖' : (await deps.isActive(p, ctx)) ? '✅' : '⛔'
        const title = p.name ? `${p.id}（${p.name}）` : p.id
        return `${icon} ${title} v${p.version}${p.description ? `\n    ${p.description}` : ''}`
      }),
    )
    await ctx.reply(`${tr(ctx)('plugins.title')}\n${lines.join('\n')}`)
  })

  const settings = createSettings({ ...deps })
  composer.use(settings.composer)
  register('settings', 'admin', (ctx) => settings.open(ctx))

  const admin = deps.admin
  if (admin) {
    const sendLoginLink = async (ctx: CommandContext<MeijijiContext>) => {
      if (!ctx.from) return
      const t = tr(ctx)
      const url = await admin.loginUrl({ id: ctx.from.id, name: displayName(ctx.from) })
      await ctx.reply(t('admin.link', { minutes: admin.ttlMinutes, url }), {
        link_preview_options: { is_disabled: true },
        // Telegram 的按钮只接受公网 https 链接；本地调试时只发文字链接
        ...(url.startsWith('https://')
          ? { reply_markup: { inline_keyboard: [[{ text: t('admin.open'), url }]] } }
          : {}),
      })
    }

    register('admin', 'user', async (ctx) => {
      if (ctx.chat.type === 'private') return sendLoginLink(ctx)
      // 在群里发 /admin：记下发送者是管理员，引导到私聊拿登录链接
      const role = await ctx.meijiji.getRole()
      if (ctx.from && (role === 'admin' || role === 'creator'))
        await admin.noteAdmin(ctx.chat.id, ctx.from.id)
      const t = tr(ctx)
      await ctx.reply(t('admin.private'), {
        reply_markup: {
          inline_keyboard: [
            [{ text: t('admin.openPrivate'), url: `https://t.me/${ctx.me.username}?start=admin` }],
          ],
        },
      })
    })

    // 从群里的按钮跳到私聊时，Telegram 会发送 /start admin
    composer.command('start', async (ctx, next) => {
      if (ctx.chat.type === 'private' && ctx.match === 'admin') return sendLoginLink(ctx)
      return next()
    })
  }

  register('lang', 'admin', async (ctx) => {
    const arg = ctx.match.trim()
    const available = deps.availableLocales.join(', ')
    if (!arg) return ctx.reply(tr(ctx)('lang.current', { locale: ctx.meijiji.locale, available }))
    if (arg.toLowerCase() === 'auto') {
      await deps.locales.setChatLocale(botId, ctx.chat.id, null)
      const locale = await deps.locales.resolve(botId, ctx)
      return ctx.reply(translatorFor(locale, deps.locales.defaultLocale)('lang.auto'))
    }
    const locale = matchLocale(arg, deps.availableLocales)
    if (!locale) return ctx.reply(tr(ctx)('lang.unknown', { locale: arg, available }))
    await deps.locales.setChatLocale(botId, ctx.chat.id, locale)
    return ctx.reply(translatorFor(locale, deps.locales.defaultLocale)('lang.set', { locale }))
  })

  for (const [command, enabled] of [
    ['enable', true],
    ['disable', false],
  ] as const) {
    register(command, 'admin', async (ctx) => {
      const id = ctx.match.trim()
      if (!id) return ctx.reply(tr(ctx)('plugins.usage', { command }))
      const plugin = findPlugin(id)
      if (!plugin) return ctx.reply(tr(ctx)('plugins.unknown', { id }))
      if (plugin.scope && !plugin.scope.includes(ctx.chat.type)) {
        return ctx.reply(tr(ctx)('plugins.notInScope', { id }))
      }
      if (enabled && !(await deps.allowed(plugin, ctx.chat))) return ctx.reply(tr(ctx)('plan.locked', { id }))
      await deps.setEnabled(plugin, ctx.chat.id, enabled)
      await ctx.reply(tr(ctx)(enabled ? 'plugins.enabled' : 'plugins.disabled', { id }))
    })
  }

  register('config', 'admin', async (ctx) => {
    const id = ctx.match.trim()
    if (!id) return ctx.reply(tr(ctx)('plugins.usage', { command: 'config' }))
    const plugin = findPlugin(id)
    if (!plugin) return ctx.reply(tr(ctx)('plugins.unknown', { id }))
    if (!plugin.config) return ctx.reply(tr(ctx)('config.none', { id }))
    const values = await config.resolve(botId, plugin, ctx.chat.id)
    const props = describeSchema(plugin)
    const lines = Object.entries(props).map(([key, prop]) => {
      const desc = prop.description ? `\n    ${prop.description}` : ''
      return `${key} = ${JSON.stringify(values[key])}${desc}`
    })
    await ctx.reply(`${tr(ctx)('config.title', { id })}\n${lines.join('\n')}`)
  })

  const setHandler =
    (command: 'set' | 'setglobal'): Handler =>
    async (ctx) => {
      const match = /^(\S+)\s+(\S+)\s+([\s\S]+)$/.exec(ctx.match.trim())
      if (!match) return ctx.reply(tr(ctx)('config.usage', { command }))
      const [, id = '', key = '', rawValue = ''] = match
      const plugin = findPlugin(id)
      if (!plugin) return ctx.reply(tr(ctx)('plugins.unknown', { id }))
      if (!plugin.config) return ctx.reply(tr(ctx)('config.none', { id }))
      const prop = describeSchema(plugin)[key]
      if (!prop) return ctx.reply(tr(ctx)('config.unknownKey', { id, key }))

      const value = coerceValue(rawValue, prop)
      try {
        const chatId = command === 'set' ? ctx.chat.id : null
        const saved = await config.patch(botId, plugin, chatId, { [key]: value })
        await ctx.reply(tr(ctx)('config.saved', { key, value: JSON.stringify(saved[key]) }))
      } catch (err) {
        if (err instanceof ConfigValidationError)
          return ctx.reply(tr(ctx)('config.invalid', { error: err.message }))
        throw err
      }
    }

  register('set', 'admin', setHandler('set'))
  register('setglobal', 'superuser', setHandler('setglobal'))

  // 按钮菜单：私聊 /start 主菜单、群里 /plan、套餐申请和到期提醒
  const menu = createMenu({
    botId,
    tr,
    t: deps.t,
    saas: deps.saas,
    roles: deps.roles,
    chats: deps.chats,
    admin: deps.admin,
    pluginNames: new Map(plugins.map((p) => [p.id, p.name ?? p.id])),
    logger: deps.logger,
    clock: deps.clock,
  })
  menu.setSettingsOpener((ctx) => settings.open(ctx))
  for (const name of ['menu', 'plan'] as const) {
    commands.add({ name, pluginId: CORE_PLUGIN_ID, role: 'user', description: deps.t(`cmd.${name}`) })
  }
  composer.use(menu.composer)
  return { composer, menu }
}
