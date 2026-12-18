import {
  definePlugin,
  displayName,
  formatDuration,
  type MeijijiContext,
  type Message,
  MODERATION_EVENT,
  type ModerationEvent,
  MUTED_PERMISSIONS,
  untilDate,
  z,
} from '@meijiji/sdk'

/** 取出消息里的所有链接（文本和图片说明里的 url、text_link 实体） */
export function extractLinks(message: Message): string[] {
  const links: string[] = []
  const scan = (text: string | undefined, entities: Message['entities']) => {
    for (const e of entities ?? []) {
      if (e.type === 'url' && text) links.push(text.slice(e.offset, e.offset + e.length))
      if (e.type === 'text_link') links.push(e.url)
    }
  }
  scan(message.text, message.entities)
  scan(message.caption, message.caption_entities)
  return links
}

/** 链接的域名是否在白名单里（子域名也算） */
export function isAllowedLink(link: string, allowed: readonly string[]): boolean {
  let host: string
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(link) ? link : `http://${link}`).hostname.toLowerCase()
  } catch {
    return false
  }
  return allowed.some((d) => {
    const domain = d.toLowerCase().replace(/^\.+/, '')
    return host === domain || host.endsWith(`.${domain}`)
  })
}

interface NoticePayload {
  chatId: number
  messageId: number
}

export default definePlugin({
  id: 'antispam',
  name: '反垃圾',
  version: '0.1.0',
  description: '刷屏检测、链接过滤、转发过滤；管理员不受限制。需要 Bot 是管理员才能看到并删除普通消息',
  scope: ['group', 'supergroup'],
  priority: 90,

  config: z.object({
    floodLimit: z
      .number()
      .int()
      .min(0)
      .max(50)
      .default(6)
      .describe('同一成员在 floodWindow 秒内最多发几条消息，超过算刷屏；0 关闭刷屏检测'),
    floodWindow: z.number().int().min(1).max(60).default(5).describe('刷屏检测的时间窗口（秒）'),
    floodMuteMinutes: z
      .number()
      .int()
      .min(0)
      .max(10_080)
      .default(10)
      .describe('刷屏后禁言多少分钟；0 表示只删除消息不禁言'),
    blockLinks: z.boolean().default(false).describe('删除普通成员发的链接'),
    allowedDomains: z
      .array(z.string())
      .default([])
      .describe('允许的链接域名，例如 ["github.com","t.me"]，子域名也算'),
    blockForwards: z.boolean().default(false).describe('删除普通成员转发的消息'),
    noticeSeconds: z
      .number()
      .int()
      .min(0)
      .max(600)
      .default(15)
      .describe('处理后在群里发提示，多少秒后自动删除提示；0 表示不发提示'),
  }),

  setup({ composer, config, events, schedule, kv, now, logger, plugin }) {
    const emit = (
      ctx: MeijijiContext,
      action: 'delete' | 'mute',
      reason: string,
      duration?: number | null,
    ) => {
      if (!ctx.chat || !ctx.from) return
      return events.emit(MODERATION_EVENT, {
        action,
        chatId: ctx.chat.id,
        chatTitle: 'title' in ctx.chat ? ctx.chat.title : undefined,
        target: { id: ctx.from.id, name: displayName(ctx.from) },
        by: null,
        source: plugin.id,
        reason,
        duration,
      } satisfies ModerationEvent)
    }

    const notice = async (ctx: MeijijiContext, text: string, seconds: number) => {
      if (seconds <= 0 || !ctx.chat) return
      const sent = await ctx.reply(text)
      await schedule.after(seconds * 1000, 'deleteNotice', {
        chatId: ctx.chat.id,
        messageId: sent.message_id,
      } satisfies NoticePayload)
    }

    schedule.handle<NoticePayload>('deleteNotice', async ({ api }, { chatId, messageId }) => {
      await api.deleteMessage(chatId, messageId).catch(() => {})
    })

    composer.on('message', async (ctx, next) => {
      const message = ctx.message
      if (!ctx.from || message.new_chat_members || message.left_chat_member) return next()
      const cfg = await config.get(ctx)
      const name = displayName(ctx.from)

      // 先判断是否违规，违规了再查身份，避免每条消息都查询成员信息
      let violation: string | null = null
      if (cfg.blockLinks && extractLinks(message).some((l) => !isAllowedLink(l, cfg.allowedDomains))) {
        violation = '包含链接'
      } else if (cfg.blockForwards && message.forward_origin) {
        violation = '转发消息'
      }

      let flooding = false
      if (cfg.floodLimit > 0 && !violation) {
        // 固定窗口计数：从第一条消息开始计时，窗口内超过次数算刷屏。
        // 计数存在存储里，多实例部署时各进程共享
        const store = kv.chat(ctx.chat.id)
        const key = `flood:${ctx.from.id}`
        const count = await store.incr(key, { ttl: cfg.floodWindow * 1000 })
        if (count > cfg.floodLimit) {
          flooding = true
          await store.delete(key)
        }
      }

      if (!violation && !flooding) return next()
      if (await ctx.meijiji.hasRole('admin')) return next()

      await ctx.deleteMessage().catch((err) => logger.debug('删除消息失败（Bot 可能没有删除权限）', err))

      if (violation) {
        await emit(ctx, 'delete', violation)
        await notice(ctx, `🚫 已删除 ${name} 的消息：${violation}`, cfg.noticeSeconds)
        return
      }

      const duration = cfg.floodMuteMinutes > 0 ? cfg.floodMuteMinutes * 60_000 : null
      if (duration) {
        try {
          await ctx.restrictChatMember(ctx.from.id, MUTED_PERMISSIONS, {
            until_date: untilDate(now(), duration),
            use_independent_chat_permissions: true,
          })
          await emit(ctx, 'mute', '刷屏', duration)
          await notice(ctx, `🔇 ${name} 刷屏，已禁言 ${formatDuration(duration)}`, cfg.noticeSeconds)
          return
        } catch (err) {
          logger.warn('刷屏禁言失败（Bot 可能没有封禁权限）', err)
        }
      }
      await emit(ctx, 'delete', '刷屏')
      await notice(ctx, `🚫 ${name} 请不要刷屏`, cfg.noticeSeconds)
    })
  },
})
