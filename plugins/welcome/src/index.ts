import {
  commandInput,
  definePlugin,
  displayName,
  isEmptyRich,
  type MeijijiContext,
  type RichMessage,
  richFromInput,
  richMessage,
  sendRich,
  z,
} from '@meijiji/sdk'

interface DeletePayload {
  chatId: number
  messageId: number
}

export default definePlugin({
  id: 'welcome',
  name: '入群欢迎',
  version: '0.3.0',
  description: '新成员入群时发送欢迎语（文字、图片、链接按钮），可定时自动删除',
  scope: ['group', 'supergroup'],

  config: z.object({
    // 以前只能存文字，纯文字会自动转成富内容，所以键名保持 text
    text: richMessage().describe(
      '欢迎消息：文字、图片或视频、链接按钮可以任意组合。可用变量：{name} 成员名字、{chat} 群名；留空则使用默认欢迎语（随聊天语言变化）',
    ),
    deleteAfter: z
      .number()
      .int()
      .min(0)
      .max(86_400)
      .default(120)
      .describe('欢迎语多少秒后自动删除，0 表示不删除（需要 Bot 有删除消息权限）'),
  }),

  // 插件自己的文本：按聊天语言自动选择（群里用 /lang 设置，默认是平台默认语言）
  locales: {
    'zh-CN': {
      defaultText: '欢迎 {name} 加入 {chat}！',
      separator: '、',
      newMember: '新成员',
      usage:
        '用法：/setwelcome 欢迎语内容\n可用变量：{name} 成员名字、{chat} 群名\n加按钮：单独一行写 [按钮文字](https://链接)，同一行写多个就是并排的按钮\n加图片：先发一张图片（可以带说明文字），再回复它发送 /setwelcome\n恢复默认：/setwelcome reset',
      reset: '✅ 已恢复默认欢迎语',
      badButton: '❌ 按钮链接无效：{url}\n链接要以 https://、http:// 或 tg:// 开头',
      updated: '✅ 欢迎语已更新，发送 /welcome 预览',
    },
    en: {
      defaultText: 'Welcome {name} to {chat}!',
      separator: ', ',
      newMember: 'new member',
      usage:
        'Usage: /setwelcome <text>\nVariables: {name} member name, {chat} group title\nButtons: put [Button text](https://link) on its own line; several on one line sit side by side\nImage: send a photo (with an optional caption), then reply to it with /setwelcome\nRestore the default: /setwelcome reset',
      reset: '✅ Default welcome message restored',
      badButton: '❌ Invalid button link: {url}\nLinks must start with https://, http:// or tg://',
      updated: '✅ Welcome message updated, send /welcome to preview',
    },
  },

  setup({ composer, command, config, schedule, logger, i18n }) {
    /** 管理员设置过欢迎语就用设置的，否则用当前语言的默认欢迎语 */
    const send = (ctx: MeijijiContext, message: RichMessage, name: string) => {
      const chatId = ctx.chat?.id as number
      const chat = ctx.chat && 'title' in ctx.chat ? (ctx.chat.title ?? '') : ''
      const content = isEmptyRich(message)
        ? { ...message, text: i18n.t(ctx, 'defaultText'), html: false }
        : message
      return sendRich(ctx.api, chatId, content, {
        vars: { name, chat },
        threadId: ctx.message?.is_topic_message ? ctx.message.message_thread_id : undefined,
      })
    }

    composer.on('message:new_chat_members', async (ctx, next) => {
      const cfg = await config.get(ctx)
      const humans = ctx.message.new_chat_members.filter((m) => !m.is_bot)
      if (humans.length > 0) {
        const names = humans.map(displayName).join(i18n.t(ctx, 'separator'))
        const sent = await send(ctx, cfg.text, names)
        if (sent && cfg.deleteAfter > 0) {
          await schedule.after(cfg.deleteAfter * 1000, 'delete', {
            chatId: sent.chat.id,
            messageId: sent.message_id,
          } satisfies DeletePayload)
        }
      }
      // 入群是事件型消息，继续往下传，让验证码等其他插件也能处理
      await next()
    })

    schedule.handle<DeletePayload>('delete', async ({ api }, { chatId, messageId }) => {
      await api.deleteMessage(chatId, messageId).catch((err) => {
        logger.debug(`删除欢迎语失败 chat=${chatId}（消息可能已被删除，或 Bot 没有删除权限）`, err)
      })
    })

    command('setwelcome', { description: '设置欢迎语', role: 'admin' }, async (ctx) => {
      const input = commandInput(ctx)
      if (input.text.trim().toLowerCase() === 'reset') {
        await config.set(ctx.chat.id, { text: { text: '' } as RichMessage })
        await ctx.reply(i18n.t(ctx, 'reset'))
        return
      }
      const { message, invalid } = richFromInput(input, ctx.message?.reply_to_message)
      if (invalid.length) {
        await ctx.reply(i18n.t(ctx, 'badButton', { url: invalid[0] ?? '' }))
        return
      }
      if (isEmptyRich(message)) {
        await ctx.reply(i18n.t(ctx, 'usage'))
        return
      }
      await config.set(ctx.chat.id, { text: message })
      await ctx.reply(i18n.t(ctx, 'updated'))
    })

    command('welcome', { description: '预览欢迎语' }, async (ctx) => {
      const cfg = await config.get(ctx)
      const name = ctx.from ? displayName(ctx.from) : i18n.t(ctx, 'newMember')
      await send(ctx, cfg.text, name)
    })
  },
})
