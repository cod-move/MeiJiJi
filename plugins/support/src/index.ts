import { definePlugin, displayName, escapeHtml, GrammyError, z } from '@meijiji/sdk'

/** 同一个用户隔多久没发消息，再发时重新发一条用户信息 */
const SESSION_GAP = 30 * 60_000
/** 转发消息和用户的对应关系保留多久；超过后回复那条消息就找不到用户了 */
const MAP_TTL = 30 * 24 * 60 * 60_000

interface Inbox {
  chatId: number
  title: string
}

export default definePlugin({
  id: 'support',
  name: '私聊客服',
  version: '0.1.0',
  description: '用户私聊 Bot 的消息转到客服群，客服在群里直接回复',
  scope: ['private', 'group', 'supergroup'],
  // 让其他插件先处理私聊消息，剩下的才转给客服
  priority: -50,

  config: z.object({
    greeting: z.string().max(1000).default('').describe('用户发送 /start 时的欢迎语；留空使用默认文本'),
    ack: z.boolean().default(true).describe('用户开始一段新对话时，告诉对方消息已收到'),
  }),

  locales: {
    'zh-CN': {
      greeting: '你好！直接在这里发送消息，我们会尽快回复你。',
      ack: '✅ 已收到你的消息，请耐心等待回复。',
      unavailable: '暂时无法联系客服，请稍后再试。',
      header: '👤 {user}{username}\nID：<code>{id}</code>\n回复这条或下面转来的消息即可回复对方',
      inboxSet: '✅ 已把本群设为客服群。用户私聊 Bot 的消息会转到这里，回复转来的消息即可回复对方。',
      inboxUnset: '已取消客服群，用户的私聊消息不再转发。',
      noInbox: '还没有设置客服群。',
      groupOnly: '请在要接收用户消息的群里发送这个命令。',
      notInbox: '这个命令只能在客服群里使用。',
      replyUsage: '请回复用户转来的消息来使用这个命令，或者写上用户 ID。',
      unknownTarget: '找不到这条消息对应的用户（可能已超过 30 天）。',
      blockedByUser: '❌ 没有送达：对方已停用 Bot。',
      sendFailed: '❌ 没有送达：{error}',
      blocked: '🚫 已屏蔽用户 {id}，对方的消息不会再转到这里。',
      unblocked: '✅ 已取消屏蔽用户 {id}。',
    },
    en: {
      greeting: 'Hi! Send your message here and we will get back to you soon.',
      ack: '✅ Message received. We will reply as soon as possible.',
      unavailable: 'Support is unavailable right now. Please try again later.',
      header: '👤 {user}{username}\nID: <code>{id}</code>\nReply to this or the following messages to answer',
      inboxSet:
        '✅ This group is now the support inbox. Private messages to the bot will appear here; reply to them to answer.',
      inboxUnset: 'Support inbox removed. Private messages are no longer relayed.',
      noInbox: 'No support inbox has been set.',
      groupOnly: 'Send this command in the group that should receive user messages.',
      notInbox: 'This command only works in the support inbox.',
      replyUsage: 'Reply to a relayed message to use this command, or give a user ID.',
      unknownTarget: 'Cannot find the user for this message (it may be older than 30 days).',
      blockedByUser: '❌ Not delivered: the user has blocked the bot.',
      sendFailed: '❌ Not delivered: {error}',
      blocked: '🚫 User {id} blocked. Their messages will no longer be relayed.',
      unblocked: '✅ User {id} unblocked.',
    },
  },

  setup({ composer, command, config, kv, send, i18n, now, api, logger }) {
    const store = kv.global
    const getInbox = () => store.get<Inbox>('inbox')
    const mapKey = (inbox: number, messageId: number) => `map:${inbox}:${messageId}`
    const blockedKey = (userId: number) => `blocked:${userId}`

    /** 被回复的消息对应哪个用户：先查转发记录，再看命令参数里的用户 ID */
    const resolveUser = async (inbox: number, replyTo: number | undefined, arg: string) => {
      if (replyTo !== undefined) {
        const userId = await store.get<number>(mapKey(inbox, replyTo))
        if (userId !== undefined) return userId
      }
      const id = Number(arg.trim())
      return Number.isSafeInteger(id) && id > 0 ? id : undefined
    }

    /* ---------- 管理命令 ---------- */

    command('setsupport', { description: '把本群设为客服群', role: 'superuser' }, async (ctx) => {
      if (ctx.chat.type === 'private') {
        await ctx.reply(i18n.t(ctx, 'groupOnly'))
        return
      }
      await store.set('inbox', { chatId: ctx.chat.id, title: ctx.chat.title ?? '' } satisfies Inbox)
      await ctx.reply(i18n.t(ctx, 'inboxSet'))
    })

    command('unsetsupport', { description: '取消客服群', role: 'superuser' }, async (ctx) => {
      if (!(await getInbox())) {
        await ctx.reply(i18n.t(ctx, 'noInbox'))
        return
      }
      await store.delete('inbox')
      await ctx.reply(i18n.t(ctx, 'inboxUnset'))
    })

    for (const [name, block] of [
      ['block', true],
      ['unblock', false],
    ] as const) {
      const description = block ? '屏蔽用户（在客服群里回复对方的消息）' : '取消屏蔽用户'
      command(name, { description, role: 'admin' }, async (ctx) => {
        const inbox = await getInbox()
        if (inbox?.chatId !== ctx.chat.id) {
          await ctx.reply(i18n.t(ctx, 'notInbox'))
          return
        }
        const replyTo = ctx.message?.reply_to_message?.message_id
        const userId = await resolveUser(inbox.chatId, replyTo, ctx.match)
        if (userId === undefined) {
          await ctx.reply(i18n.t(ctx, replyTo === undefined ? 'replyUsage' : 'unknownTarget'))
          return
        }
        if (block) await store.set(blockedKey(userId), true)
        else await store.delete(blockedKey(userId))
        await ctx.reply(i18n.t(ctx, block ? 'blocked' : 'unblocked', { id: userId }))
      })
    }

    /* ---------- 用户 → 客服群 ---------- */

    const privateChat = composer.chatType('private')

    privateChat.command('start', async (ctx, next) => {
      if (!(await getInbox())) return next()
      const cfg = await config.get(ctx)
      await ctx.reply(cfg.greeting || i18n.t(ctx, 'greeting'))
    })

    privateChat.on('message', async (ctx, next) => {
      const inbox = await getInbox()
      if (!inbox || ctx.from.is_bot || ctx.message.text?.startsWith('/')) return next()
      if (await store.get(blockedKey(ctx.from.id))) return

      const user = ctx.from
      const last = await store.get<{ userId: number; at: number }>('last')
      const newSession = last?.userId !== user.id || now() - last.at > SESSION_GAP
      try {
        if (newSession) {
          // 用户信息按客服群的语言显示
          const header = i18n.t(await i18n.chatLocale(inbox.chatId), 'header', {
            user: `<a href="tg://user?id=${user.id}">${escapeHtml(displayName(user))}</a>`,
            username: user.username ? ` (@${user.username})` : '',
            id: user.id,
          })
          const sent = await send.message(inbox.chatId, header, { parse_mode: 'HTML' })
          await store.set(mapKey(inbox.chatId, sent.message_id), user.id, { ttl: MAP_TTL })
        }
        const copy = await send.enqueue(inbox.chatId, (a) =>
          a.copyMessage(inbox.chatId, ctx.chat.id, ctx.message.message_id),
        )
        await store.set(mapKey(inbox.chatId, copy.message_id), user.id, { ttl: MAP_TTL })
        await store.set('last', { userId: user.id, at: now() })
      } catch (err) {
        logger.warn(`转发用户 ${user.id} 的消息到客服群失败`, err)
        await ctx.reply(i18n.t(ctx, 'unavailable'))
        return
      }
      if (newSession && (await config.get(ctx)).ack) await ctx.reply(i18n.t(ctx, 'ack'))
    })

    /* ---------- 客服群 → 用户 ---------- */

    composer.chatType(['group', 'supergroup']).on('message', async (ctx, next) => {
      const replyTo = ctx.message.reply_to_message?.message_id
      if (replyTo === undefined || ctx.from.is_bot || ctx.message.text?.startsWith('/')) return next()
      const inbox = await getInbox()
      if (inbox?.chatId !== ctx.chat.id) return next()
      const userId = await store.get<number>(mapKey(inbox.chatId, replyTo))
      if (userId === undefined) return next()

      try {
        await send.enqueue(userId, (a) => a.copyMessage(userId, ctx.chat.id, ctx.message.message_id))
      } catch (err) {
        const blockedByUser = err instanceof GrammyError && err.error_code === 403
        const error = err instanceof GrammyError ? err.description : String(err)
        await ctx.reply(i18n.t(ctx, blockedByUser ? 'blockedByUser' : 'sendFailed', { error }), {
          reply_parameters: { message_id: ctx.message.message_id },
        })
        return
      }
      // 用表情回应表示已送达；群里关闭了表情回应时忽略
      await api
        .setMessageReaction(ctx.chat.id, ctx.message.message_id, [{ type: 'emoji', emoji: '👍' }])
        .catch(() => {})
    })
  },
})
