import { AiError, type AiMessage, definePlugin, displayName, type MeijijiContext, z } from '@meijiji/sdk'

/** 对话记录保留多久（没人说话时） */
const HISTORY_TTL = 24 * 60 * 60_000
/** Telegram 单条消息上限 4096，留一点余量 */
const CHUNK = 4000

/** 把长回复按段落切成多条消息 */
export function splitMessage(text: string, size = CHUNK): string[] {
  const parts: string[] = []
  let rest = text.trim()
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size)
    if (cut < size / 2) cut = rest.lastIndexOf(' ', size)
    if (cut < size / 2) cut = size
    parts.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

/** 只保留最近 limit 条，并保证以 user 开头（API 要求） */
export function trimHistory(history: AiMessage[], limit: number): AiMessage[] {
  const recent = limit > 0 ? history.slice(-limit) : []
  const firstUser = recent.findIndex((m) => m.role === 'user')
  return firstUser < 0 ? [] : recent.slice(firstUser)
}

export default definePlugin({
  id: 'ai-chat',
  name: 'AI 对话',
  version: '0.1.0',
  description: '接入大模型：私聊直接对话，群里 @Bot 或回复 Bot 提问',
  scope: ['private', 'group', 'supergroup'],
  // 排在其他插件后面：私聊客服、关键词回复等先处理
  priority: -60,

  config: z.object({
    systemPrompt: z.string().max(2000).default('').describe('系统提示词（AI 的角色和要求）；留空使用默认'),
    groupTrigger: z
      .enum(['mention', 'command'])
      .default('mention')
      .describe('群里怎样触发：mention = @Bot、回复 Bot 的消息或 /ai；command = 只有 /ai'),
    contextMessages: z
      .number()
      .int()
      .min(0)
      .max(40)
      .default(10)
      .describe('记住最近多少条消息作为上下文；0 表示不记'),
    dailyLimit: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .default(30)
      .describe('每人每天最多提问几次；0 表示不限（平台超管不受限）'),
  }),

  locales: {
    'zh-CN': {
      system:
        '你是 Telegram 里的助手。回答准确、简洁，用和提问相同的语言回答。回复会以纯文本显示，不要使用 Markdown 格式。',
      groupNote: '这是群聊，每条用户消息前面是发言人的名字。',
      usage: '用法：/ai 你的问题。私聊时直接发消息就行。',
      unavailable: '这个 Bot 还没有配置 AI 服务。',
      quota: '你今天的提问次数（{limit} 次）已经用完了，明天再来吧。',
      refused: '抱歉，这个问题我没法回答。',
      rateLimited: 'AI 服务现在太忙了，请稍后再试。',
      failed: 'AI 暂时出了点问题，请稍后再试。',
      reset: '已清空对话记录。',
    },
    en: {
      system:
        'You are an assistant in Telegram. Answer accurately and concisely, in the same language as the question. Replies are shown as plain text, so do not use Markdown.',
      groupNote: 'This is a group chat; each user message starts with the speaker’s name.',
      usage: 'Usage: /ai your question. In private chat just send a message.',
      unavailable: 'AI is not configured for this bot.',
      quota: 'You have used all {limit} questions for today. Please come back tomorrow.',
      refused: 'Sorry, I cannot help with that.',
      rateLimited: 'The AI service is busy right now. Please try again later.',
      failed: 'Something went wrong with the AI. Please try again later.',
      reset: 'Conversation history cleared.',
    },
  },

  setup({ composer, command, config, kv, ai, i18n, now, background }) {
    /** 同一个聊天的提问排队处理，保证对话记录的顺序 */
    const chains = new Map<number, Promise<void>>()
    const enqueue = (chatId: number, task: () => Promise<void>) => {
      const next = (chains.get(chatId) ?? Promise.resolve()).then(task, task)
      chains.set(chatId, next)
      void next.finally(() => {
        if (chains.get(chatId) === next) chains.delete(chatId)
      })
      return next
    }

    const ask = async (ctx: MeijijiContext, question: string) => {
      const chat = ctx.chat
      const from = ctx.from
      const messageId = ctx.msg?.message_id
      if (!chat || !from || !messageId) return
      const replyTo = { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } }

      const cfg = await config.get(ctx)
      const day = new Date(now()).toISOString().slice(0, 10)
      const quotaKey = `quota:${day}`
      const unlimited = cfg.dailyLimit === 0 || (await ctx.meijiji.hasRole('superuser'))
      const used = (await kv.user(from.id).get<number>(quotaKey)) ?? 0
      if (!unlimited && used >= cfg.dailyLimit) {
        await ctx.reply(i18n.t(ctx, 'quota', { limit: cfg.dailyLimit }), replyTo)
        return
      }

      const isGroup = chat.type !== 'private'
      const content = isGroup ? `${displayName(from)}: ${question}` : question
      const history = await kv.chat(chat.id).get<AiMessage[]>('history')
      const messages = [
        ...trimHistory(history ?? [], cfg.contextMessages),
        { role: 'user' as const, content },
      ]
      const system = [cfg.systemPrompt || i18n.t(ctx, 'system'), isGroup ? i18n.t(ctx, 'groupNote') : '']
        .filter(Boolean)
        .join('\n\n')

      // 调用 AI 可能要几十秒，放到后台，不阻塞这个聊天后面的消息
      background(() =>
        enqueue(chat.id, async () => {
          await ctx.api.sendChatAction(chat.id, 'typing').catch(() => {})
          let text: string
          try {
            text = (await ai.chat(messages, { system })).text
          } catch (err) {
            const kind = err instanceof AiError ? err.kind : 'failed'
            const key = kind === 'refused' ? 'refused' : kind === 'rate_limited' ? 'rateLimited' : 'failed'
            await ctx.reply(i18n.t(ctx, key), replyTo)
            return
          }
          if (!unlimited) {
            // 重新读取：同一个人可能在别的群也在提问
            const count = (await kv.user(from.id).get<number>(quotaKey)) ?? 0
            await kv.user(from.id).set(quotaKey, count + 1, { ttl: 2 * HISTORY_TTL })
          }
          if (cfg.contextMessages > 0) {
            const saved = trimHistory(
              [...messages, { role: 'assistant', content: text }],
              cfg.contextMessages,
            )
            await kv.chat(chat.id).set('history', saved, { ttl: HISTORY_TTL })
          }
          const parts = splitMessage(text || '…')
          for (const [i, part] of parts.entries()) await ctx.reply(part, i === 0 ? replyTo : undefined)
        }),
      )
    }

    command('ai', { description: '向 AI 提问' }, async (ctx) => {
      if (!ai.available) {
        await ctx.reply(i18n.t(ctx, 'unavailable'))
        return
      }
      const question = ctx.match.trim()
      if (!question) {
        await ctx.reply(i18n.t(ctx, 'usage'))
        return
      }
      await ask(ctx, question)
    })

    command('aireset', { description: '清空 AI 的对话记录', role: 'admin' }, async (ctx) => {
      await kv.chat(ctx.chat.id).delete('history')
      await ctx.reply(i18n.t(ctx, 'reset'))
    })

    composer.on('message:text', async (ctx, next) => {
      const text = ctx.message.text
      if (!ai.available || text.startsWith('/') || ctx.from.is_bot) return next()

      if (ctx.chat.type === 'private') return ask(ctx, text)

      const cfg = await config.get(ctx)
      if (cfg.groupTrigger !== 'mention') return next()
      const mention = `@${ctx.me.username}`
      const repliedToBot = ctx.message.reply_to_message?.from?.id === ctx.me.id
      const mentioned = text.toLowerCase().includes(mention.toLowerCase())
      if (!repliedToBot && !mentioned) return next()
      const question = text.replace(new RegExp(mention, 'ig'), '').trim()
      if (!question) return next()
      await ask(ctx, question)
    })
  },
})
