import { randomInt } from 'node:crypto'
import { definePlugin, displayName, InlineKeyboard, type MeijijiContext, parseTarget, z } from '@meijiji/sdk'

/** 本插件的表结构（Kysely 类型） */
interface Tables {
  checkin_users: {
    bot_id: string
    chat_id: number
    user_id: number
    name: string
    points: number
    /** 连续签到天数（截至 last_day） */
    streak: number
    total_days: number
    /** 最近一次签到的日期 YYYY-MM-DD（按配置的时区） */
    last_day: string
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

/** 某个时刻在指定时区的日期，格式 YYYY-MM-DD */
export function localDay(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms)
}

/** 本次签到的基础积分：上限大于下限时在两者之间（含两端）随机，否则固定 */
export function basePoints(min: number, max: number): number {
  return max > min ? randomInt(min, max + 1) : min
}

/** YYYY-MM-DD 的前一天 */
export function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

export default definePlugin({
  id: 'checkin',
  name: '签到积分',
  version: '0.1.0',
  description: '每日签到领积分，连续签到有奖励，群内积分排行',
  scope: ['group', 'supergroup'],

  config: z.object({
    points: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .default(10)
      .describe('每次签到获得的积分；开启随机时是最少能得到的积分'),
    pointsMax: z
      .number()
      .int()
      .min(0)
      .max(1000)
      .default(0)
      .describe('随机积分的上限：大于上面的积分时，每次签到在两者之间随机；0 表示不随机'),
    streakBonus: z.number().int().min(0).max(100).default(2).describe('连续签到每多一天额外加多少分'),
    maxBonus: z.number().int().min(0).max(1000).default(20).describe('连续签到额外积分的上限'),
    timezone: z
      .string()
      .refine(isValidTimeZone, '无效的时区')
      .default('Asia/Shanghai')
      .describe('按哪个时区划分“每天”，例如 Asia/Shanghai、UTC'),
  }),

  // 平台启动时自动执行还没执行过的迁移；表名必须以 checkin_ 开头
  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('checkin_users')
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('name', 'text', (c) => c.notNull())
          .addColumn('points', 'integer', (c) => c.notNull().defaultTo(0))
          .addColumn('streak', 'integer', (c) => c.notNull().defaultTo(0))
          .addColumn('total_days', 'integer', (c) => c.notNull().defaultTo(0))
          .addColumn('last_day', 'text', (c) => c.notNull())
          .addPrimaryKeyConstraint('checkin_users_pk', ['bot_id', 'chat_id', 'user_id'])
          .execute()
        await db.schema
          .createIndex('checkin_users_rank')
          .on('checkin_users')
          .columns(['bot_id', 'chat_id', 'points'])
          .execute()
      },
    },
  },

  locales: {
    'zh-CN': {
      success: '✅ {name} 签到成功！获得 {gained} 积分（连续 {streak} 天）\n当前积分：{points}',
      gainedToast: '签到成功，+{gained} 积分',
      checkinButton: '✅ 签到',
      rankButton: '🏆 排行',
      already: '{name} 今天已经签到过了，明天再来吧～\n当前积分：{points}，连续 {streak} 天',
      points: '{name} 当前积分：{points}\n累计签到 {days} 天，连续 {streak} 天',
      never: '{name} 还没有签到过，发送 /checkin 签到',
      rankTitle: '🏆 积分排行',
      rankEmpty: '还没有人签到，发送 /checkin 来当第一名',
    },
    en: {
      success: '✅ {name} checked in! +{gained} points ({streak}-day streak)\nTotal: {points}',
      gainedToast: 'Checked in, +{gained} points',
      checkinButton: '✅ Check in',
      rankButton: '🏆 Leaderboard',
      already:
        '{name}, you have already checked in today. Come back tomorrow!\nTotal: {points}, {streak}-day streak',
      points: '{name}: {points} points\n{days} check-ins, {streak}-day streak',
      never: '{name} has not checked in yet. Send /checkin',
      rankTitle: '🏆 Leaderboard',
      rankEmpty: 'Nobody has checked in yet. Send /checkin to be the first',
    },
  },

  setup({ command, composer, config, db: getDb, i18n, now, botId, dataView }) {
    const db = getDb<Tables>()

    dataView({
      id: 'ranking',
      title: '积分榜',
      columns: [
        { key: 'user', label: '成员' },
        { key: 'points', label: '积分', type: 'number' },
        { key: 'streak', label: '连续天数', type: 'number' },
        { key: 'total', label: '累计天数', type: 'number' },
        { key: 'last', label: '最近签到' },
      ],
      async list(chatId, { offset, limit, query }) {
        let q = db.selectFrom('checkin_users').where('bot_id', '=', botId).where('chat_id', '=', chatId)
        const text = query?.trim()
        if (text) q = q.where('name', 'like', `%${text}%`)
        const { count } = await q
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .executeTakeFirstOrThrow()
        const rows = await q
          .selectAll()
          .orderBy('points', 'desc')
          .orderBy('user_id')
          .offset(offset)
          .limit(limit)
          .execute()
        return {
          total: Number(count),
          items: rows.map((r) => ({
            key: String(r.user_id),
            values: {
              user: `${r.name}（${r.user_id}）`,
              points: r.points,
              streak: r.streak,
              total: r.total_days,
              last: r.last_day,
            },
          })),
        }
      },
    })

    const findUser = (chatId: number, userId: number) =>
      db
        .selectFrom('checkin_users')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .where('user_id', '=', userId)
        .executeTakeFirst()

    /** 截至今天仍然有效的连续天数：最近一次签到不是今天或昨天，就已经断了 */
    const currentStreak = (row: { streak: number; last_day: string }, today: string) =>
      row.last_day === today || row.last_day === previousDay(today) ? row.streak : 0

    /** 签到和排行的按钮，跟在签到结果后面，其他成员点一下就能签到 */
    const buttons = (ctx: MeijijiContext) =>
      new InlineKeyboard()
        .text(i18n.t(ctx, 'checkinButton'), 'ci:go')
        .text(i18n.t(ctx, 'rankButton'), 'ci:rank')

    type CheckinResult =
      | { ok: true; name: string; gained: number; streak: number; points: number }
      | { ok: false; name: string; points: number; streak: number }

    const checkIn = async (ctx: MeijijiContext, chatId: number): Promise<CheckinResult | undefined> => {
      if (!ctx.from) return undefined
      const cfg = await config.get(ctx)
      const today = localDay(now(), cfg.timezone)
      const name = displayName(ctx.from)
      const row = await findUser(chatId, ctx.from.id)
      if (row?.last_day === today) return { ok: false, name, points: row.points, streak: row.streak }

      const streak = row && row.last_day === previousDay(today) ? row.streak + 1 : 1
      const gained =
        basePoints(cfg.points, cfg.pointsMax) + Math.min(cfg.maxBonus, (streak - 1) * cfg.streakBonus)
      const points = (row?.points ?? 0) + gained
      const totalDays = (row?.total_days ?? 0) + 1

      // 同一个群的消息是按顺序处理的，所以先读后写不会有并发问题
      await db
        .insertInto('checkin_users')
        .values({
          bot_id: botId,
          chat_id: chatId,
          user_id: ctx.from.id,
          name,
          points,
          streak,
          total_days: totalDays,
          last_day: today,
        })
        .onConflict((oc) =>
          oc
            .columns(['bot_id', 'chat_id', 'user_id'])
            .doUpdateSet({ name, points, streak, total_days: totalDays, last_day: today }),
        )
        .execute()
      return { ok: true, name, gained, streak, points }
    }

    command('checkin', { description: '每日签到领积分' }, async (ctx) => {
      const result = await checkIn(ctx, ctx.chat.id)
      if (!result) return
      const text = result.ok
        ? i18n.t(ctx, 'success', {
            name: result.name,
            gained: result.gained,
            streak: result.streak,
            points: result.points,
          })
        : i18n.t(ctx, 'already', { name: result.name, points: result.points, streak: result.streak })
      await ctx.reply(text, { reply_markup: buttons(ctx) })
    })

    composer.callbackQuery('ci:go', async (ctx) => {
      if (!ctx.chat) return ctx.answerCallbackQuery()
      const result = await checkIn(ctx, ctx.chat.id)
      if (!result) return ctx.answerCallbackQuery()
      if (!result.ok) {
        const text = i18n.t(ctx, 'already', {
          name: result.name,
          points: result.points,
          streak: result.streak,
        })
        return ctx.answerCallbackQuery({ text, show_alert: true })
      }
      await ctx.answerCallbackQuery({ text: i18n.t(ctx, 'gainedToast', { gained: result.gained }) })
      await ctx.reply(
        i18n.t(ctx, 'success', {
          name: result.name,
          gained: result.gained,
          streak: result.streak,
          points: result.points,
        }),
        { reply_markup: buttons(ctx) },
      )
    })

    composer.callbackQuery('ci:rank', async (ctx) => {
      await ctx.answerCallbackQuery()
      if (ctx.chat) await ctx.reply(await rankText(ctx, ctx.chat.id))
    })

    command('points', { description: '查看积分（回复某人的消息可查看对方的）' }, async (ctx) => {
      const { target } = parseTarget(ctx, ctx.match)
      const who = target ?? (ctx.from ? { id: ctx.from.id, name: displayName(ctx.from) } : null)
      if (!who) return
      const row = await findUser(ctx.chat.id, who.id)
      if (!row) {
        await ctx.reply(i18n.t(ctx, 'never', { name: who.name }))
        return
      }
      const cfg = await config.get(ctx)
      const streak = currentStreak(row, localDay(now(), cfg.timezone))
      await ctx.reply(
        i18n.t(ctx, 'points', { name: row.name, points: row.points, days: row.total_days, streak }),
      )
    })

    const rankText = async (ctx: MeijijiContext, chatId: number) => {
      const rows = await db
        .selectFrom('checkin_users')
        .select(['name', 'points'])
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .orderBy('points', 'desc')
        .orderBy('total_days', 'desc')
        .limit(10)
        .execute()
      if (rows.length === 0) return i18n.t(ctx, 'rankEmpty')
      const medals = ['🥇', '🥈', '🥉']
      const lines = rows.map((r, i) => `${medals[i] ?? `${i + 1}.`} ${r.name} — ${r.points}`)
      return `${i18n.t(ctx, 'rankTitle')}\n${lines.join('\n')}`
    }

    command('rank', { description: '本群积分排行' }, async (ctx) => {
      await ctx.reply(await rankText(ctx, ctx.chat.id))
    })
  },
})
