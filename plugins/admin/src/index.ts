import {
  type CommandContext,
  definePlugin,
  displayName,
  formatDuration,
  GrammyError,
  getDefaultPermissions,
  isChatAdmin,
  type MeijijiContext,
  MODERATION_EVENT,
  type ModerationAction,
  type ModerationEvent,
  MUTED_PERMISSIONS,
  paginate,
  parseTarget,
  type TargetUser,
  takeDuration,
  untilDate,
  z,
} from '@meijiji/sdk'

type Ctx = CommandContext<MeijijiContext>
type Punishment = 'ban' | 'kick' | 'mute'

interface WarnRecord {
  reason?: string
  by: number
  at: number
  /** 被警告人的名字（0.1.x 早期的记录没有） */
  name?: string
}

const PUNISHMENT_LABEL: Record<Punishment, string> = { ban: '封禁', kick: '踢出', mute: '禁言' }

/** 把 Telegram 的英文错误翻译成管理员看得懂的提示 */
export function explainError(err: GrammyError): string {
  const d = err.description.toLowerCase()
  if (d.includes('not enough rights') || d.includes('admin_required') || d.includes('administrator rights')) {
    return '我没有足够的管理员权限，请把我设为管理员并打开“封禁用户”权限'
  }
  if (d.includes('user not found') || d.includes('participant_id_invalid') || d.includes('user_id_invalid')) {
    return '找不到这个用户'
  }
  if (d.includes('user is an administrator') || d.includes("can't remove chat owner")) {
    return '不能对管理员执行这个操作'
  }
  return err.description
}

export default definePlugin({
  id: 'admin',
  name: '群管理',
  version: '0.1.0',
  description: '封禁、踢出、禁言、警告；回复成员的消息或填写用户 ID 来指定对象',
  scope: ['group', 'supergroup'],
  priority: 50,

  config: z.object({
    warnLimit: z.number().int().min(1).max(20).default(3).describe('警告累计多少次后自动处罚'),
    warnAction: z
      .enum(['mute', 'kick', 'ban'])
      .default('mute')
      .describe('警告达到上限后的处罚：mute 禁言 / kick 踢出 / ban 封禁'),
    warnMuteMinutes: z
      .number()
      .int()
      .min(0)
      .max(525_600)
      .default(1440)
      .describe('警告处罚为禁言时的时长（分钟），0 表示永久'),
  }),

  setup({ command, config, kv, events, now, plugin, dataView }) {
    const warnKey = (userId: number) => `warns:${userId}`

    dataView({
      id: 'warns',
      title: '警告记录',
      columns: [
        { key: 'user', label: '成员' },
        { key: 'count', label: '警告次数', type: 'number' },
        { key: 'reason', label: '最近原因' },
        { key: 'at', label: '最近警告', type: 'time' },
      ],
      async list(chatId, options) {
        const rows = (await kv.chat(chatId).list<WarnRecord[]>({ prefix: 'warns:' }))
          .filter((e) => e.value.length > 0)
          .map((e) => {
            const userId = e.key.slice('warns:'.length)
            const last = e.value.at(-1)
            const name = [...e.value].reverse().find((w) => w.name)?.name
            return { userId, name, count: e.value.length, reason: last?.reason ?? null, at: last?.at ?? null }
          })
          .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
        const { items, total } = paginate(rows, options, (r) => [r.userId, r.name, r.reason])
        return {
          total,
          items: items.map((r) => ({
            key: r.userId,
            values: {
              user: r.name ? `${r.name}（${r.userId}）` : r.userId,
              count: r.count,
              reason: r.reason,
              at: r.at,
            },
          })),
        }
      },
      async remove(chatId, userId, by) {
        if (!/^\d+$/.test(userId)) return false
        const store = kv.chat(chatId)
        const warns = await store.get<WarnRecord[]>(warnKey(Number(userId)))
        if (!warns?.length) return false
        await store.delete(warnKey(Number(userId)))
        await events.emit(MODERATION_EVENT, {
          action: 'unwarn',
          chatId,
          target: { id: Number(userId), name: warns.findLast((w) => w.name)?.name ?? userId },
          by,
          source: plugin.id,
          reason: '在后台清空了警告',
        } satisfies ModerationEvent)
        return true
      },
      removeConfirm: '清空这个成员的全部警告？',
    })

    const emit = (
      ctx: Ctx,
      action: ModerationAction,
      target: TargetUser,
      extra: Partial<ModerationEvent> = {},
    ) =>
      events.emit(MODERATION_EVENT, {
        action,
        chatId: ctx.chat.id,
        chatTitle: 'title' in ctx.chat ? ctx.chat.title : undefined,
        target: { id: target.id, name: target.name },
        by: ctx.from ? { id: ctx.from.id, name: displayName(ctx.from) } : null,
        source: plugin.id,
        ...extra,
      } satisfies ModerationEvent)

    /** 解析并校验目标用户；返回 null 时已经回复过错误提示 */
    const resolveTarget = async (ctx: Ctx, options: { allowAdmin?: boolean } = {}) => {
      const { target, rest } = parseTarget(ctx, ctx.match)
      if (!target) {
        await ctx.reply('请回复要操作的成员的消息，或在命令后填写用户 ID')
        return null
      }
      if (target.id === ctx.me.id) {
        await ctx.reply('不能对我自己执行这个操作')
        return null
      }
      if (!options.allowAdmin && (await isChatAdmin(ctx, ctx.chat.id, target.id))) {
        await ctx.reply('不能对管理员执行这个操作')
        return null
      }
      return { target, rest }
    }

    /** 调用 Bot API；失败时回复友好的错误提示并返回 false */
    const attempt = async (ctx: Ctx, call: () => Promise<unknown>): Promise<boolean> => {
      try {
        await call()
        return true
      } catch (err) {
        if (!(err instanceof GrammyError)) throw err
        await ctx.reply(`❌ 操作失败：${explainError(err)}`)
        return false
      }
    }

    const punish = (ctx: Ctx, action: Punishment, userId: number, duration: number | null) =>
      attempt(ctx, async () => {
        const chatId = ctx.chat.id
        const until_date = untilDate(now(), duration)
        if (action === 'ban') await ctx.api.banChatMember(chatId, userId, { until_date })
        if (action === 'kick') {
          await ctx.api.banChatMember(chatId, userId)
          await ctx.api.unbanChatMember(chatId, userId, { only_if_banned: true })
        }
        if (action === 'mute') {
          await ctx.api.restrictChatMember(chatId, userId, MUTED_PERMISSIONS, {
            until_date,
            use_independent_chat_permissions: true,
          })
        }
      })

    const durationText = (duration: number | null) =>
      duration ? `，时长 ${formatDuration(duration)}` : '（永久）'
    const reasonText = (reason: string) => (reason ? `\n原因：${reason}` : '')

    /* ---------------- 封禁 / 踢出 / 禁言 ---------------- */

    for (const [name, action, description] of [
      ['ban', 'ban', '封禁成员：/ban [时长] [原因]'],
      ['mute', 'mute', '禁言成员：/mute [时长] [原因]'],
      ['kick', 'kick', '踢出成员（可重新加入）：/kick [原因]'],
    ] as const) {
      command(name, { description, role: 'admin' }, async (ctx) => {
        const resolved = await resolveTarget(ctx)
        if (!resolved) return
        const { target } = resolved
        const { duration, rest: reason } =
          action === 'kick' ? { duration: null, rest: resolved.rest } : takeDuration(resolved.rest)
        if (!(await punish(ctx, action, target.id, duration))) return

        const icon = { ban: '🔨', mute: '🔇', kick: '👢' }[action]
        const detail = action === 'kick' ? '' : durationText(duration)
        await ctx.reply(`${icon} 已${PUNISHMENT_LABEL[action]} ${target.name}${detail}${reasonText(reason)}`)
        await emit(ctx, action, target, { reason: reason || undefined, duration })
      })
    }

    command('unban', { description: '解除封禁', role: 'admin' }, async (ctx) => {
      const resolved = await resolveTarget(ctx, { allowAdmin: true })
      if (!resolved) return
      const { target } = resolved
      const ok = await attempt(ctx, () =>
        ctx.api.unbanChatMember(ctx.chat.id, target.id, { only_if_banned: true }),
      )
      if (!ok) return
      await ctx.reply(`✅ 已解除 ${target.name} 的封禁`)
      await emit(ctx, 'unban', target)
    })

    command('unmute', { description: '解除禁言', role: 'admin' }, async (ctx) => {
      const resolved = await resolveTarget(ctx, { allowAdmin: true })
      if (!resolved) return
      const { target } = resolved
      const permissions = await getDefaultPermissions(ctx, ctx.chat.id)
      const ok = await attempt(ctx, () =>
        ctx.api.restrictChatMember(ctx.chat.id, target.id, permissions, {
          use_independent_chat_permissions: true,
        }),
      )
      if (!ok) return
      await ctx.reply(`🔊 已解除 ${target.name} 的禁言`)
      await emit(ctx, 'unmute', target)
    })

    /* ---------------- 警告 ---------------- */

    command(
      'warn',
      { description: '警告成员，累计到上限自动处罚：/warn [原因]', role: 'admin' },
      async (ctx) => {
        const resolved = await resolveTarget(ctx)
        if (!resolved) return
        const { target, rest: reason } = resolved
        const cfg = await config.get(ctx)
        const store = kv.chat(ctx.chat.id)
        const warns = (await store.get<WarnRecord[]>(warnKey(target.id))) ?? []
        warns.push({ reason: reason || undefined, by: ctx.from?.id ?? 0, at: now(), name: target.name })
        await emit(ctx, 'warn', target, { reason: reason || undefined })

        if (warns.length < cfg.warnLimit) {
          await store.set(warnKey(target.id), warns)
          await ctx.reply(`⚠️ 已警告 ${target.name}（${warns.length}/${cfg.warnLimit}）${reasonText(reason)}`)
          return
        }

        await store.delete(warnKey(target.id))
        const action = cfg.warnAction
        const duration = action === 'mute' && cfg.warnMuteMinutes > 0 ? cfg.warnMuteMinutes * 60_000 : null
        if (!(await punish(ctx, action, target.id, duration))) return
        const detail = action === 'kick' ? '' : durationText(duration)
        await ctx.reply(
          `⚠️ ${target.name} 的警告已达 ${cfg.warnLimit} 次，已${PUNISHMENT_LABEL[action]}${detail}${reasonText(reason)}`,
        )
        await emit(ctx, action, target, { reason: `警告达到 ${cfg.warnLimit} 次`, duration })
      },
    )

    command('unwarn', { description: '撤销成员最近一次警告', role: 'admin' }, async (ctx) => {
      const resolved = await resolveTarget(ctx, { allowAdmin: true })
      if (!resolved) return
      const { target } = resolved
      const store = kv.chat(ctx.chat.id)
      const warns = (await store.get<WarnRecord[]>(warnKey(target.id))) ?? []
      if (warns.length === 0) {
        await ctx.reply(`${target.name} 没有警告记录`)
        return
      }
      warns.pop()
      if (warns.length > 0) await store.set(warnKey(target.id), warns)
      else await store.delete(warnKey(target.id))
      const cfg = await config.get(ctx)
      await ctx.reply(`✅ 已撤销 ${target.name} 的一次警告（剩余 ${warns.length}/${cfg.warnLimit}）`)
      await emit(ctx, 'unwarn', target)
    })

    command('warns', { description: '查看警告记录（不指定对象时查看自己）' }, async (ctx) => {
      const { target } = parseTarget(ctx, ctx.match)
      const who = target ?? (ctx.from ? { id: ctx.from.id, name: displayName(ctx.from) } : null)
      if (!who) return
      const cfg = await config.get(ctx)
      const warns = (await kv.chat(ctx.chat.id).get<WarnRecord[]>(warnKey(who.id))) ?? []
      if (warns.length === 0) {
        await ctx.reply(`${who.name} 没有警告记录`)
        return
      }
      const lines = warns.map(
        (w, i) => `${i + 1}. ${new Date(w.at).toISOString().slice(0, 10)} ${w.reason ?? '（未填写原因）'}`,
      )
      await ctx.reply(`${who.name} 的警告（${warns.length}/${cfg.warnLimit}）：\n${lines.join('\n')}`)
    })
  },
})
