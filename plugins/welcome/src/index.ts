import { definePlugin, displayName, renderTemplate, type TgpContext, z } from '@tgp/sdk'

interface DeletePayload {
  chatId: number
  messageId: number
}

export default definePlugin({
  id: 'welcome',
  name: '入群欢迎',
  version: '0.2.0',
  description: '新成员入群时发送欢迎语，可定时自动删除',
  scope: ['group', 'supergroup'],

  config: z.object({
    text: z
      .string()
      .max(1000)
      .default('')
      .describe('欢迎语，可用变量：{name} 成员名字、{chat} 群名；留空则使用默认欢迎语（随聊天语言变化）'),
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
      usage: '用法：/setwelcome 欢迎语内容\n可用变量：{name} 成员名字、{chat} 群名',
      updated: '✅ 欢迎语已更新，发送 /welcome 预览',
    },
    en: {
      defaultText: 'Welcome {name} to {chat}!',
      separator: ', ',
      newMember: 'new member',
      usage: 'Usage: /setwelcome <text>\nVariables: {name} member name, {chat} group title',
      updated: '✅ Welcome message updated, send /welcome to preview',
    },
  },

  setup({ composer, command, config, schedule, logger, i18n }) {
    /** 管理员设置过欢迎语就用设置的，否则用当前语言的默认欢迎语 */
    const render = (ctx: TgpContext, text: string, name: string, chat: string) =>
      renderTemplate(text || i18n.t(ctx, 'defaultText'), { name, chat })

    composer.on('message:new_chat_members', async (ctx, next) => {
      const cfg = await config.get(ctx)
      const humans = ctx.message.new_chat_members.filter((m) => !m.is_bot)
      if (humans.length > 0) {
        const names = humans.map(displayName).join(i18n.t(ctx, 'separator'))
        const sent = await ctx.reply(render(ctx, cfg.text, names, ctx.chat.title ?? ''))
        if (cfg.deleteAfter > 0) {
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
      const text = ctx.match.trim()
      if (!text) {
        await ctx.reply(i18n.t(ctx, 'usage'))
        return
      }
      await config.set(ctx.chat.id, { text })
      await ctx.reply(i18n.t(ctx, 'updated'))
    })

    command('welcome', { description: '预览欢迎语' }, async (ctx) => {
      const cfg = await config.get(ctx)
      const name = ctx.from ? displayName(ctx.from) : i18n.t(ctx, 'newMember')
      const title = 'title' in ctx.chat ? (ctx.chat.title ?? '') : ''
      await ctx.reply(render(ctx, cfg.text, name, title))
    })
  },
})
