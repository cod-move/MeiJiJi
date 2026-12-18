import {
  type Api,
  definePlugin,
  displayName,
  getDefaultPermissions,
  InlineKeyboard,
  MODERATION_EVENT,
  type ModerationEvent,
  MUTED_PERMISSIONS,
  type User,
  z,
} from '@meijiji/sdk'

interface Pending {
  messageId: number
  answer: string
  jobId: string
  name: string
  chatTitle?: string
}

interface ExpirePayload {
  chatId: number
  userId: number
}

const randInt = (min: number, max: number) => min + Math.floor(Math.random() * (max - min + 1))

function shuffle<T>(items: T[]): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j] as T, a[i] as T]
  }
  return a
}

/** 生成一道加法题和 4 个选项 */
function mathQuestion() {
  const a = randInt(1, 20)
  const b = randInt(1, 20)
  const answer = a + b
  const options = new Set([answer])
  while (options.size < 4) options.add(Math.max(0, answer + randInt(-5, 5)))
  return { text: `${a} + ${b} = ?`, answer: String(answer), options: shuffle([...options]).map(String) }
}

export default definePlugin({
  id: 'captcha',
  name: '入群验证',
  version: '0.1.0',
  description: '新成员入群后先禁言，完成按钮或算术题验证后解除；超时或答错会被移出',
  scope: ['group', 'supergroup'],
  priority: 100,
  // 会限制新成员发言，影响较大，需要管理员用 /enable captcha 主动开启
  enabledByDefault: false,

  config: z.object({
    mode: z.enum(['button', 'math']).default('button').describe('验证方式：button 点按钮 / math 算术题'),
    timeout: z.number().int().min(30).max(3600).default(120).describe('多少秒内必须完成验证'),
    failAction: z
      .enum(['kick', 'ban'])
      .default('kick')
      .describe('验证失败或超时的处理：kick 踢出（可重新加入）/ ban 封禁'),
    skipInvitedByAdmin: z.boolean().default(true).describe('管理员拉进群的成员免验证'),
  }),

  setup({ composer, config, kv, schedule, events, logger, plugin }) {
    const key = (userId: number) => `pending:${userId}`

    const emit = (
      action: 'captcha_pass' | 'captcha_fail',
      chatId: number,
      userId: number,
      pending: Pending,
      by: ModerationEvent['by'],
      reason?: string,
    ) =>
      events.emit(MODERATION_EVENT, {
        action,
        chatId,
        chatTitle: pending.chatTitle,
        target: { id: userId, name: pending.name },
        by,
        source: plugin.id,
        reason,
      } satisfies ModerationEvent)

    /** 结束验证：清理记录、取消超时任务、删除验证消息 */
    const finish = async (api: Api, chatId: number, userId: number, pending: Pending) => {
      await kv.chat(chatId).delete(key(userId))
      await schedule.cancel(pending.jobId)
      await api.deleteMessage(chatId, pending.messageId).catch(() => {})
    }

    const pass = async (
      api: Api,
      chatId: number,
      userId: number,
      pending: Pending,
      by: ModerationEvent['by'],
    ) => {
      await finish(api, chatId, userId, pending)
      const permissions = await getDefaultPermissions({ api }, chatId)
      await api.restrictChatMember(chatId, userId, permissions, { use_independent_chat_permissions: true })
      await emit('captcha_pass', chatId, userId, pending, by)
    }

    const fail = async (api: Api, chatId: number, userId: number, pending: Pending, reason: string) => {
      await finish(api, chatId, userId, pending)
      const cfg = await config.get(chatId)
      try {
        await api.banChatMember(chatId, userId)
        if (cfg.failAction === 'kick') await api.unbanChatMember(chatId, userId, { only_if_banned: true })
      } catch (err) {
        logger.warn(`移出未通过验证的成员失败 chat=${chatId} user=${userId}`, err)
        return
      }
      await emit('captcha_fail', chatId, userId, pending, null, reason)
    }

    const challenge = async (
      api: Api,
      chat: { id: number; title?: string },
      member: User,
      cfg: { mode: 'button' | 'math'; timeout: number },
    ) => {
      try {
        await api.restrictChatMember(chat.id, member.id, MUTED_PERMISSIONS, {
          use_independent_chat_permissions: true,
        })
      } catch (err) {
        logger.warn(`无法限制新成员，跳过验证（Bot 可能不是管理员）chat=${chat.id}`, err)
        return
      }

      const name = displayName(member)
      const keyboard = new InlineKeyboard()
      let text: string
      let answer: string
      if (cfg.mode === 'math') {
        const q = mathQuestion()
        answer = q.answer
        for (const option of q.options) keyboard.text(option, `captcha:${member.id}:${option}`)
        text = `${name}，欢迎加入！请在 ${cfg.timeout} 秒内回答：${q.text}`
      } else {
        answer = 'ok'
        keyboard.text('✅ 我不是机器人', `captcha:${member.id}:ok`)
        text = `${name}，欢迎加入！请在 ${cfg.timeout} 秒内点击下方按钮完成验证，否则会被移出群组。`
      }
      keyboard.row().text('管理员放行', `captcha:${member.id}:admin`)

      const sent = await api.sendMessage(chat.id, text, { reply_markup: keyboard })
      const jobId = await schedule.after(cfg.timeout * 1000, 'expire', {
        chatId: chat.id,
        userId: member.id,
      } satisfies ExpirePayload)
      await kv
        .chat(chat.id)
        .set(
          key(member.id),
          { messageId: sent.message_id, answer, jobId, name, chatTitle: chat.title } satisfies Pending,
          { ttl: (cfg.timeout + 600) * 1000 },
        )
    }

    composer.on('message:new_chat_members', async (ctx, next) => {
      const cfg = await config.get(ctx)
      const members = ctx.message.new_chat_members
      const addedBySomeoneElse = ctx.from !== undefined && !members.some((m) => m.id === ctx.from?.id)
      const skip = cfg.skipInvitedByAdmin && addedBySomeoneElse && (await ctx.meijiji.hasRole('admin'))
      if (!skip) {
        for (const member of members) {
          if (!member.is_bot) await challenge(ctx.api, ctx.chat, member, cfg)
        }
      }
      await next()
    })

    // 验证完成前就退群：清理记录
    composer.on('message:left_chat_member', async (ctx, next) => {
      const userId = ctx.message.left_chat_member.id
      const pending = await kv.chat(ctx.chat.id).get<Pending>(key(userId))
      if (pending) await finish(ctx.api, ctx.chat.id, userId, pending)
      await next()
    })

    composer.callbackQuery(/^captcha:(\d+):(\w+)$/, async (ctx) => {
      const userId = Number(ctx.match[1])
      const choice = ctx.match[2]
      const chatId = ctx.chat?.id
      if (chatId === undefined) return ctx.answerCallbackQuery()

      const pending = await kv.chat(chatId).get<Pending>(key(userId))
      if (!pending) return ctx.answerCallbackQuery({ text: '这个验证已经结束了' })

      if (choice === 'admin') {
        if (!(await ctx.meijiji.hasRole('admin'))) {
          return ctx.answerCallbackQuery({ text: '只有管理员可以放行', show_alert: true })
        }
        await pass(ctx.api, chatId, userId, pending, { id: ctx.from.id, name: displayName(ctx.from) })
        return ctx.answerCallbackQuery({ text: `已放行 ${pending.name}` })
      }

      if (ctx.from.id !== userId) {
        return ctx.answerCallbackQuery({ text: '这不是你的验证', show_alert: true })
      }
      if (choice === pending.answer) {
        await pass(ctx.api, chatId, userId, pending, null)
        return ctx.answerCallbackQuery({ text: '✅ 验证通过，欢迎！' })
      }
      await fail(ctx.api, chatId, userId, pending, '答案错误')
      return ctx.answerCallbackQuery({ text: '❌ 答案错误', show_alert: true })
    })

    schedule.handle<ExpirePayload>('expire', async ({ api }, { chatId, userId }) => {
      const pending = await kv.chat(chatId).get<Pending>(key(userId))
      if (pending) await fail(api, chatId, userId, pending, '验证超时')
    })
  },
})
