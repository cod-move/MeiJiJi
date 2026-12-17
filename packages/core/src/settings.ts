import {
  type AnyPlugin,
  ConfigValidationError,
  GrammyError,
  InlineKeyboard,
  type KvStore,
  type TgpContext,
} from '@tgp/sdk'
import { Composer } from 'grammy'
import type { ConfigService } from './config.ts'
import type { Translate } from './i18n.ts'
import type { Clock } from './kv.ts'
import { coerceValue, describeSchema, formatValue } from './schema.ts'

export interface SettingsDeps {
  botId: string
  plugins: readonly AnyPlugin[]
  config: ConfigService
  tr(ctx: TgpContext): Translate
  clock: Clock
  /** 保存“等待管理员输入”的状态；放在存储里，多进程部署时回复落到别的进程也能接上 */
  store: KvStore
  isActive(plugin: AnyPlugin, ctx: TgpContext): Promise<boolean>
  setEnabled(plugin: AnyPlugin, chatId: number, enabled: boolean): Promise<void>
}

interface View {
  text: string
  keyboard: InlineKeyboard
}

interface PendingInput {
  pluginId: string
  key: string
  promptId: number
}

/** 回调数据前缀；callback_data 最长 64 字节，所以配置项用序号而不是名字 */
const PREFIX = 'tgp:s:'
const CALLBACK = /^tgp:s:([hxptfr])(?::([a-z][a-z0-9-]{1,31}))?(?::(\d+))?$/
const INPUT_TTL = 5 * 60_000

/**
 * /settings 按钮菜单：
 * 首页列出当前聊天适用的插件 → 点进插件页可以启用/停用、修改配置项、恢复默认。
 * 布尔值点一下切换，枚举值依次切换，其他类型会让管理员回复一条消息输入新值。
 */
export function createSettings(deps: SettingsDeps) {
  const { botId, plugins, config, tr, store } = deps
  const composer = new Composer<TgpContext>()
  const pendingKey = (chatId: number, userId: number) => `input:${chatId}:${userId}`

  const inScope = (plugin: AnyPlugin, chatType: string) =>
    !plugin.scope || plugin.scope.includes(chatType as never)
  const visiblePlugins = (ctx: TgpContext) => plugins.filter((p) => ctx.chat && inScope(p, ctx.chat.type))

  const homeView = async (ctx: TgpContext): Promise<View> => {
    const keyboard = new InlineKeyboard()
    const list = visiblePlugins(ctx)
    for (const [i, plugin] of list.entries()) {
      const on = await deps.isActive(plugin, ctx)
      keyboard.text(`${on ? '✅' : '⛔'} ${plugin.name ?? plugin.id}`, `${PREFIX}p:${plugin.id}`)
      if (i % 2 === 1) keyboard.row()
    }
    keyboard.row().text(tr(ctx)('settings.close'), `${PREFIX}x`)
    const chat = ctx.chat && 'title' in ctx.chat ? (ctx.chat.title ?? '') : ''
    return { text: tr(ctx)('settings.title', { chat }), keyboard }
  }

  const pluginView = async (ctx: TgpContext, plugin: AnyPlugin): Promise<View> => {
    const chatId = ctx.chat?.id ?? null
    const on = await deps.isActive(plugin, ctx)
    const props = describeSchema(plugin)
    const keys = Object.keys(props)
    const values = await config.resolve(botId, plugin, chatId)

    const lines = [`⚙️ ${plugin.name ?? plugin.id}（${plugin.id}）`]
    if (plugin.description) lines.push(plugin.description)
    lines.push(tr(ctx)(on ? 'settings.statusOn' : 'settings.statusOff'))
    if (keys.length > 0) {
      lines.push('', tr(ctx)('settings.fieldsHint'))
      for (const key of keys)
        lines.push(`• ${key}${props[key]?.description ? `：${props[key]?.description}` : ''}`)
    }

    const keyboard = new InlineKeyboard()
      .text(tr(ctx)(on ? 'settings.disable' : 'settings.enable'), `${PREFIX}t:${plugin.id}`)
      .row()
    for (const [i, key] of keys.entries()) {
      keyboard.text(`${key}: ${formatValue(values[key])}`, `${PREFIX}f:${plugin.id}:${i}`).row()
    }
    if (keys.length > 0) keyboard.text(tr(ctx)('settings.reset'), `${PREFIX}r:${plugin.id}`).row()
    keyboard.text(tr(ctx)('settings.back'), `${PREFIX}h`)
    return { text: lines.join('\n'), keyboard }
  }

  /** 编辑菜单消息；内容没变时 Telegram 会报错，忽略即可 */
  const show = async (ctx: TgpContext, view: View) => {
    try {
      await ctx.editMessageText(view.text, { reply_markup: view.keyboard })
    } catch (err) {
      if (!(err instanceof GrammyError && err.description.includes('message is not modified'))) throw err
    }
  }

  const open = async (ctx: TgpContext) => {
    if (visiblePlugins(ctx).length === 0) {
      await ctx.reply(tr(ctx)('settings.noPlugins'))
      return
    }
    const view = await homeView(ctx)
    await ctx.reply(view.text, { reply_markup: view.keyboard })
  }

  composer.callbackQuery(CALLBACK, async (ctx) => {
    const chat = ctx.chat
    if (!chat) return ctx.answerCallbackQuery()
    if (!(await ctx.tgp.hasRole('admin'))) {
      return ctx.answerCallbackQuery({ text: tr(ctx)('settings.adminOnly'), show_alert: true })
    }
    const [, action, id, index] = ctx.match
    if (action === 'x') {
      await ctx.deleteMessage().catch(() => {})
      return ctx.answerCallbackQuery()
    }
    if (action === 'h') {
      await show(ctx, await homeView(ctx))
      return ctx.answerCallbackQuery()
    }

    const plugin = plugins.find((p) => p.id === id)
    if (!plugin || !inScope(plugin, chat.type)) {
      return ctx.answerCallbackQuery({ text: tr(ctx)('settings.expired'), show_alert: true })
    }

    if (action === 't') {
      await deps.setEnabled(plugin, chat.id, !(await deps.isActive(plugin, ctx)))
    } else if (action === 'r') {
      await config.reset(botId, plugin, chat.id)
      await show(ctx, await pluginView(ctx, plugin))
      return ctx.answerCallbackQuery({ text: tr(ctx)('settings.resetDone') })
    } else if (action === 'f') {
      const props = describeSchema(plugin)
      const key = Object.keys(props)[Number(index)]
      const prop = key === undefined ? undefined : props[key]
      if (key === undefined || !prop)
        return ctx.answerCallbackQuery({ text: tr(ctx)('settings.expired'), show_alert: true })
      const current = (await config.resolve(botId, plugin, chat.id))[key]

      let next: unknown
      if (prop.type === 'boolean') next = !current
      else if (prop.enum && prop.enum.length > 0)
        next = prop.enum[(prop.enum.indexOf(current) + 1) % prop.enum.length]
      else {
        // 其他类型：请管理员回复新值
        const prompt = await ctx.reply(
          tr(ctx)('settings.prompt', {
            key,
            value: JSON.stringify(current) ?? '',
            description: prop.description ?? '',
          }).trim(),
          { reply_markup: { force_reply: true, input_field_placeholder: key } },
        )
        const input: PendingInput = { pluginId: plugin.id, key, promptId: prompt.message_id }
        await store.set(pendingKey(chat.id, ctx.from.id), input, { ttl: INPUT_TTL })
        return ctx.answerCallbackQuery()
      }

      try {
        await config.patch(botId, plugin, chat.id, { [key]: next })
      } catch (err) {
        if (!(err instanceof ConfigValidationError)) throw err
        return ctx.answerCallbackQuery({
          text: tr(ctx)('config.invalid', { error: err.message }),
          show_alert: true,
        })
      }
    }

    await show(ctx, await pluginView(ctx, plugin))
    return ctx.answerCallbackQuery()
  })

  // 管理员回复了输入提示
  composer.on('message:text', async (ctx, next) => {
    // 只有回复 Bot 的消息才可能是输入，先过滤掉其他消息，避免每条消息都查一次存储
    const replyTo = ctx.message.reply_to_message
    if (!ctx.from || !replyTo || (replyTo.from && replyTo.from.id !== ctx.me.id)) return next()
    const key = pendingKey(ctx.chat.id, ctx.from.id)
    const input = await store.get<PendingInput>(key)
    // 等待状态 5 分钟后自动过期，过期后的回复当作普通消息
    if (!input || replyTo.message_id !== input.promptId) return next()
    await store.delete(key)
    if (!(await ctx.tgp.hasRole('admin'))) return next()

    const plugin = plugins.find((p) => p.id === input.pluginId)
    const prop = plugin ? describeSchema(plugin)[input.key] : undefined
    if (!plugin || !prop) return next()
    try {
      const saved = await config.patch(botId, plugin, ctx.chat.id, {
        [input.key]: coerceValue(ctx.message.text, prop),
      })
      await ctx.reply(tr(ctx)('config.saved', { key: input.key, value: JSON.stringify(saved[input.key]) }))
    } catch (err) {
      if (!(err instanceof ConfigValidationError)) throw err
      await ctx.reply(tr(ctx)('config.invalid', { error: err.message }))
    }
  })

  return { composer, open }
}
