import {
  definePlugin,
  formatDuration,
  GrammyError,
  MODERATION_EVENT,
  type ModerationAction,
  type ModerationEvent,
  z,
} from '@meijiji/sdk'

const ACTION_LABEL: Record<ModerationAction, string> = {
  ban: '封禁',
  unban: '解封',
  kick: '踢出',
  mute: '禁言',
  unmute: '解除禁言',
  warn: '警告',
  unwarn: '撤销警告',
  delete: '删除消息',
  captcha_pass: '验证通过',
  captcha_fail: '验证失败',
}

/** 日志正文。开头的 #标签 方便在日志频道里搜索 */
export function formatEvent(e: ModerationEvent): string {
  const lines = [
    `#${ACTION_LABEL[e.action] ?? e.action}`,
    `群组：${e.chatTitle ?? ''} [${e.chatId}]`,
    `对象：${e.target.name} [${e.target.id}]`,
    `操作人：${e.by ? `${e.by.name} [${e.by.id}]` : '自动'}（${e.source}）`,
  ]
  if (e.reason) lines.push(`原因：${e.reason}`)
  if (e.duration !== undefined && ['ban', 'mute'].includes(e.action)) {
    lines.push(`时长：${e.duration ? formatDuration(e.duration) : '永久'}`)
  }
  return lines.join('\n')
}

const Target = z.union([z.number().int(), z.string().regex(/^@\w{5,32}$/)])

export default definePlugin({
  id: 'logger',
  name: '管理日志',
  version: '0.1.0',
  description: '把封禁、禁言、警告、验证等管理操作记录到指定的频道或群',
  scope: ['group', 'supergroup'],

  config: z.object({
    target: Target.optional().describe(
      '日志发到哪里：频道或群的数字 ID，或公开频道的 @用户名；Bot 需要能在那里发消息',
    ),
  }),

  setup({ command, config, events, send, api, logger }) {
    command(
      'setlog',
      { description: '设置管理日志发送位置：/setlog 频道ID或@用户名', role: 'admin' },
      async (ctx) => {
        const raw = ctx.match.trim()
        const value = /^-?\d+$/.test(raw) ? Number(raw) : raw
        const parsed = Target.safeParse(value)
        if (!parsed.success) {
          await ctx.reply(
            '用法：/setlog -1001234567890 或 /setlog @my_log_channel\n先把 Bot 加入日志频道并允许它发消息',
          )
          return
        }
        const title = 'title' in ctx.chat ? ctx.chat.title : ''
        try {
          await api.sendMessage(parsed.data, `✅ 这里已设为「${title}」的管理日志`)
        } catch (err) {
          const reason = err instanceof GrammyError ? err.description : String(err)
          await ctx.reply(`❌ 无法向 ${raw} 发消息：${reason}\n请确认 Bot 已加入那里并有发消息权限`)
          return
        }
        await config.set(ctx.chat.id, { target: parsed.data })
        await ctx.reply(`✅ 管理日志将发送到 ${raw}`)
      },
    )

    command('unsetlog', { description: '停止发送管理日志', role: 'admin' }, async (ctx) => {
      await config.set(ctx.chat.id, { target: undefined })
      await ctx.reply('✅ 已停止发送管理日志')
    })

    events.on<ModerationEvent>(MODERATION_EVENT, async (event) => {
      const { target } = await config.get(event.chatId)
      if (target === undefined) return
      try {
        await send.message(target, formatEvent(event))
      } catch (err) {
        logger.warn(`发送管理日志失败 chat=${event.chatId} target=${target}`, err)
      }
    })
  },
})
