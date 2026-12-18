import { randomUUID } from 'node:crypto'
import {
  type Api,
  definePlugin,
  formatZonedTime,
  fromZonedTime,
  GrammyError,
  isValidTimeZone,
  parseDuration,
  toZonedTime,
  z,
} from '@meijiji/sdk'

const MAX_CHANNELS = 10
const MAX_POSTS = 50

type Repeat = 'none' | 'daily' | 'weekly'

interface Channel {
  id: number
  title: string
  username?: string
}

interface Tables {
  channel_scheduler_posts: {
    id: string
    bot_id: string
    owner_id: number
    channel_id: number
    channel_title: string
    /** 要复制的原消息：用户和 Bot 私聊里的那条消息 */
    source_chat_id: number
    source_message_id: number
    run_at: number
    repeat: Repeat
    job_id: string
    created_at: number
  }
}

/**
 * 解析发布时间（按 timeZone 理解）：
 * - 时长：30m、2h、1d12h（也可以加 +），表示多久以后
 * - 时刻：08:30，今天这个时间已过就是明天
 * - 日期：12-25 08:30（今年，已过就是明年）、2026-12-25 08:30
 * 返回时刻（毫秒）；格式不对或时间已过时返回 null
 */
export function parseWhen(spec: string, now: number, timeZone: string): number | null {
  const s = spec.trim()
  const duration = parseDuration(s.replace(/^\+/, ''))
  if (duration !== null) return now + duration

  const valid = (month: number, day: number, hour: number, minute: number) =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour < 24 && minute < 60

  let m = /^(\d{1,2})[:：](\d{2})$/.exec(s)
  if (m) {
    const [hour, minute] = [Number(m[1]), Number(m[2])]
    if (!valid(1, 1, hour, minute)) return null
    const today = toZonedTime(now, timeZone)
    const at = fromZonedTime({ ...today, hour, minute }, timeZone)
    return at > now ? at : fromZonedTime({ ...today, day: today.day + 1, hour, minute }, timeZone)
  }

  m = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:：](\d{2})$/.exec(s)
  if (m) {
    const [month, day, hour, minute] = [Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
    if (!valid(month, day, hour, minute)) return null
    const thisYear = toZonedTime(now, timeZone).year
    const year = m[1] ? Number(m[1]) : thisYear
    let at = fromZonedTime({ year, month, day, hour, minute }, timeZone)
    if (!m[1] && at <= now) at = fromZonedTime({ year: year + 1, month, day, hour, minute }, timeZone)
    // 2 月 30 日之类不存在的日期会被顺延，这里拒绝
    if (toZonedTime(at, timeZone).day !== day) return null
    return at > now ? at : null
  }
  return null
}

const REPEAT_WORDS: Record<string, Repeat> = {
  daily: 'daily',
  每天: 'daily',
  weekly: 'weekly',
  每周: 'weekly',
}

/** 拆分 /schedule 的参数：重复方式、频道（@用户名 或 #序号）和时间 */
export function parseScheduleArgs(args: string): { when: string; repeat: Repeat; channel?: string } {
  let repeat: Repeat = 'none'
  let channel: string | undefined
  const rest: string[] = []
  for (const token of args.trim().split(/\s+/).filter(Boolean)) {
    const r = REPEAT_WORDS[token.toLowerCase()]
    if (r) repeat = r
    else if (/^@\w+$/.test(token) || /^#\d+$/.test(token)) channel = token
    else rest.push(token)
  }
  return { when: rest.join(' '), repeat, channel }
}

export default definePlugin({
  id: 'channel-scheduler',
  name: '频道定时发布',
  version: '0.1.0',
  description: '把消息定时发布到频道或群，支持每天、每周重复',
  scope: ['private'],

  config: z.object({
    timezone: z
      .string()
      .refine(isValidTimeZone, '无效的时区')
      .default('Asia/Shanghai')
      .describe('按哪个时区理解发布时间，例如 Asia/Shanghai、UTC'),
    notify: z.boolean().default(true).describe('发布后私聊通知你'),
  }),

  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('channel_scheduler_posts')
          .addColumn('id', 'text', (c) => c.primaryKey())
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('owner_id', 'bigint', (c) => c.notNull())
          .addColumn('channel_id', 'bigint', (c) => c.notNull())
          .addColumn('channel_title', 'text', (c) => c.notNull())
          .addColumn('source_chat_id', 'bigint', (c) => c.notNull())
          .addColumn('source_message_id', 'integer', (c) => c.notNull())
          .addColumn('run_at', 'bigint', (c) => c.notNull())
          .addColumn('repeat', 'text', (c) => c.notNull())
          .addColumn('job_id', 'text', (c) => c.notNull())
          .addColumn('created_at', 'bigint', (c) => c.notNull())
          .execute()
        await db.schema
          .createIndex('channel_scheduler_posts_owner')
          .on('channel_scheduler_posts')
          .columns(['bot_id', 'owner_id', 'run_at'])
          .execute()
      },
    },
  },

  locales: {
    'zh-CN': {
      channelsUsage:
        '用法：\n/addchannel @频道用户名 — 绑定频道或群（你和 Bot 都要是管理员，且能发消息）\n/delchannel <序号> — 解除绑定\n/schedule <时间> — 回复一条消息，定时发布它\n/queue — 查看待发布\n/unschedule <序号> — 取消',
      channels: '已绑定的频道：\n{items}',
      noChannels: '还没有绑定频道。先把 Bot 设为频道管理员，再发送 /addchannel @频道用户名',
      addUsage: '用法：/addchannel @频道用户名，或者写频道的数字 ID（-100 开头）',
      chatNotFound: '找不到这个频道或群。请确认用户名正确，并且 Bot 已经加入。',
      notChannel: '只能绑定频道或群。',
      youNotAdmin: '你不是 {title} 的管理员，或者没有发消息的权限。',
      botNotAdmin: 'Bot 还不是 {title} 的管理员，或者没有发消息的权限。',
      tooManyChannels: '最多绑定 {max} 个频道。',
      channelAdded: '✅ 已绑定 {title}。现在可以回复任意一条消息发送 /schedule 08:00 定时发布它。',
      channelRemoved: '已解除绑定 {title}。',
      channelNotFound: '找不到这个频道，发送 /channels 查看序号。',
      scheduleUsage:
        '请回复要发布的消息，并写上时间，例如：\n/schedule 30m — 30 分钟后\n/schedule 08:30 — 今天或明天 8:30\n/schedule 12-25 20:00 每天 — 从 12 月 25 日起每天 20:00\n有多个频道时加上 @频道用户名 或 #序号',
      badTime: '看不懂这个时间，或者时间已经过了。支持 30m、08:30、12-25 20:00、2026-12-25 20:00。',
      pickChannel: '你绑定了多个频道，请加上 @频道用户名 或 #序号（发送 /channels 查看）。',
      tooManyPosts: '最多同时有 {max} 条待发布的消息。',
      scheduled:
        '⏰ 将在 {time} 发布到 {title}{repeat}。发送 /queue 查看，/unschedule 取消。\n发布前请不要删除原消息。',
      daily: '，之后每天重复',
      weekly: '，之后每周重复',
      everyDay: '每天',
      everyWeek: '每周',
      queue: '待发布（{tz}）：\n{items}',
      queueEmpty: '没有待发布的消息。',
      unscheduled: '已取消。',
      postNotFound: '找不到这条，发送 /queue 查看序号。',
      published: '✅ 已发布到 {title}。',
      failedSource: '❌ 没能发布到 {title}：原消息已被删除，这条定时发布已取消。',
      failedAdmin: '❌ 没能发布到 {title}：你已不是管理员，这条定时发布已取消。',
      failed: '❌ 没能发布到 {title}：{error}',
    },
    en: {
      channelsUsage:
        'Usage:\n/addchannel @channel — link a channel or group (you and the bot must be admins who can post)\n/delchannel <number> — unlink\n/schedule <time> — reply to a message to schedule it\n/queue — pending posts\n/unschedule <number> — cancel',
      channels: 'Linked channels:\n{items}',
      noChannels: 'No linked channels. Make the bot a channel admin, then send /addchannel @channel',
      addUsage: 'Usage: /addchannel @channel, or the numeric channel ID (starting with -100)',
      chatNotFound: 'Channel or group not found. Check the username and that the bot has joined.',
      notChannel: 'Only channels and groups can be linked.',
      youNotAdmin: 'You are not an admin of {title}, or cannot post there.',
      botNotAdmin: 'The bot is not an admin of {title}, or cannot post there.',
      tooManyChannels: 'You can link at most {max} channels.',
      channelAdded: '✅ {title} linked. Reply to any message with /schedule 08:00 to schedule it.',
      channelRemoved: '{title} unlinked.',
      channelNotFound: 'Channel not found. Send /channels to see the numbers.',
      scheduleUsage:
        'Reply to the message to post and give a time, for example:\n/schedule 30m — in 30 minutes\n/schedule 08:30 — today or tomorrow at 8:30\n/schedule 12-25 20:00 daily — every day at 20:00 from Dec 25\nWith several channels, add @channel or #number',
      badTime:
        'Cannot read that time, or it is in the past. Try 30m, 08:30, 12-25 20:00 or 2026-12-25 20:00.',
      pickChannel: 'You have several channels linked. Add @channel or #number (see /channels).',
      tooManyPosts: 'At most {max} pending posts.',
      scheduled:
        '⏰ Will post to {title} at {time}{repeat}. See /queue, cancel with /unschedule.\nDo not delete the original message before then.',
      daily: ', repeating daily',
      weekly: ', repeating weekly',
      everyDay: 'daily',
      everyWeek: 'weekly',
      queue: 'Pending posts ({tz}):\n{items}',
      queueEmpty: 'No pending posts.',
      unscheduled: 'Cancelled.',
      postNotFound: 'Not found. Send /queue to see the numbers.',
      published: '✅ Posted to {title}.',
      failedSource:
        '❌ Could not post to {title}: the original message was deleted. This schedule is cancelled.',
      failedAdmin: '❌ Could not post to {title}: you are no longer an admin. This schedule is cancelled.',
      failed: '❌ Could not post to {title}: {error}',
    },
  },

  setup({ command, config, kv, db: getDb, botId, schedule, send, i18n, now, logger }) {
    const db = getDb<Tables>()
    const getChannels = async (userId: number) => (await kv.user(userId).get<Channel[]>('channels')) ?? []
    const channelLabel = (c: { title: string; username?: string }) =>
      c.username ? `${c.title} (@${c.username})` : c.title

    /** 用户是否是这个聊天里能发消息的管理员 */
    const canPost = async (api: Api, chatId: number, userId: number) => {
      try {
        const m = await api.getChatMember(chatId, userId)
        if (m.status === 'creator') return true
        if (m.status !== 'administrator') return false
        return !('can_post_messages' in m) || m.can_post_messages !== false
      } catch {
        return false
      }
    }

    const listPosts = (ownerId: number) =>
      db
        .selectFrom('channel_scheduler_posts')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('owner_id', '=', ownerId)
        .orderBy('run_at')
        .orderBy('id')
        .execute()

    const deletePost = (id: string) => db.deleteFrom('channel_scheduler_posts').where('id', '=', id).execute()

    /* ---------- 绑定频道 ---------- */

    command('channels', { description: '查看绑定的频道和用法' }, async (ctx) => {
      if (!ctx.from) return
      const channels = await getChannels(ctx.from.id)
      if (channels.length === 0) {
        await ctx.reply(`${i18n.t(ctx, 'noChannels')}\n\n${i18n.t(ctx, 'channelsUsage')}`)
        return
      }
      const items = channels.map((c, i) => `#${i + 1} ${channelLabel(c)}`).join('\n')
      await ctx.reply(`${i18n.t(ctx, 'channels', { items })}\n\n${i18n.t(ctx, 'channelsUsage')}`)
    })

    command('addchannel', { description: '绑定要定时发布的频道' }, async (ctx) => {
      if (!ctx.from) return
      const ref = ctx.match.trim()
      if (!/^@\w{4,}$/.test(ref) && !/^-100\d+$/.test(ref)) {
        await ctx.reply(i18n.t(ctx, 'addUsage'))
        return
      }
      // 只用到这几个字段；grammY 的 ChatFullInfo 联合类型按 type 收窄后不好取 title
      const chat = (await ctx.api.getChat(ref.startsWith('@') ? ref : Number(ref)).catch(() => null)) as {
        id: number
        type: string
        title?: string
        username?: string
      } | null
      if (!chat) {
        await ctx.reply(i18n.t(ctx, 'chatNotFound'))
        return
      }
      if (chat.type === 'private') {
        await ctx.reply(i18n.t(ctx, 'notChannel'))
        return
      }
      const channel: Channel = { id: chat.id, title: chat.title ?? String(chat.id), username: chat.username }
      if (!(await canPost(ctx.api, chat.id, ctx.from.id))) {
        await ctx.reply(i18n.t(ctx, 'youNotAdmin', { title: channel.title }))
        return
      }
      if (!(await canPost(ctx.api, chat.id, ctx.me.id))) {
        await ctx.reply(i18n.t(ctx, 'botNotAdmin', { title: channel.title }))
        return
      }
      const channels = (await getChannels(ctx.from.id)).filter((c) => c.id !== channel.id)
      if (channels.length >= MAX_CHANNELS) {
        await ctx.reply(i18n.t(ctx, 'tooManyChannels', { max: MAX_CHANNELS }))
        return
      }
      await kv.user(ctx.from.id).set('channels', [...channels, channel])
      await ctx.reply(i18n.t(ctx, 'channelAdded', { title: channelLabel(channel) }))
    })

    command('delchannel', { description: '解除绑定频道' }, async (ctx) => {
      if (!ctx.from) return
      const channels = await getChannels(ctx.from.id)
      const arg = ctx.match.trim().replace(/^#/, '')
      const target = /^\d+$/.test(arg)
        ? channels[Number(arg) - 1]
        : channels.find((c) => `@${c.username}` === arg)
      if (!target) {
        await ctx.reply(i18n.t(ctx, 'channelNotFound'))
        return
      }
      await kv.user(ctx.from.id).set(
        'channels',
        channels.filter((c) => c.id !== target.id),
      )
      await ctx.reply(i18n.t(ctx, 'channelRemoved', { title: channelLabel(target) }))
    })

    /* ---------- 定时发布 ---------- */

    command('schedule', { description: '回复一条消息，定时发布到频道' }, async (ctx) => {
      if (!ctx.from) return
      const source = ctx.message?.reply_to_message
      const args = parseScheduleArgs(ctx.match)
      if (!source || !args.when) {
        await ctx.reply(i18n.t(ctx, 'scheduleUsage'))
        return
      }
      const cfg = await config.get(ctx)
      const runAt = parseWhen(args.when, now(), cfg.timezone)
      if (runAt === null) {
        await ctx.reply(i18n.t(ctx, 'badTime'))
        return
      }
      const channels = await getChannels(ctx.from.id)
      if (channels.length === 0) {
        await ctx.reply(i18n.t(ctx, 'noChannels'))
        return
      }
      const channel = !args.channel
        ? channels.length === 1
          ? channels[0]
          : undefined
        : args.channel.startsWith('#')
          ? channels[Number(args.channel.slice(1)) - 1]
          : channels.find((c) => `@${c.username}`.toLowerCase() === args.channel?.toLowerCase())
      if (!channel) {
        await ctx.reply(i18n.t(ctx, args.channel ? 'channelNotFound' : 'pickChannel'))
        return
      }

      if ((await listPosts(ctx.from.id)).length >= MAX_POSTS) {
        await ctx.reply(i18n.t(ctx, 'tooManyPosts', { max: MAX_POSTS }))
        return
      }

      const id = randomUUID()
      const jobId = await schedule.at(runAt, 'post', { id })
      await db
        .insertInto('channel_scheduler_posts')
        .values({
          id,
          bot_id: botId,
          owner_id: ctx.from.id,
          channel_id: channel.id,
          channel_title: channelLabel(channel),
          source_chat_id: ctx.chat.id,
          source_message_id: source.message_id,
          run_at: runAt,
          repeat: args.repeat,
          job_id: jobId,
          created_at: now(),
        })
        .execute()
      await ctx.reply(
        i18n.t(ctx, 'scheduled', {
          time: formatZonedTime(runAt, cfg.timezone),
          title: channelLabel(channel),
          repeat: args.repeat === 'none' ? '' : i18n.t(ctx, args.repeat),
        }),
        { reply_parameters: { message_id: source.message_id } },
      )
    })

    command('queue', { description: '查看待发布的消息' }, async (ctx) => {
      if (!ctx.from) return
      const posts = await listPosts(ctx.from.id)
      if (posts.length === 0) {
        await ctx.reply(i18n.t(ctx, 'queueEmpty'))
        return
      }
      const { timezone } = await config.get(ctx)
      const items = posts
        .map((p, i) => {
          const repeat =
            p.repeat === 'none' ? '' : ` 🔁 ${i18n.t(ctx, p.repeat === 'daily' ? 'everyDay' : 'everyWeek')}`
          return `${i + 1}. ${formatZonedTime(p.run_at, timezone)} → ${p.channel_title}${repeat}`
        })
        .join('\n')
      await ctx.reply(i18n.t(ctx, 'queue', { tz: timezone, items }))
    })

    command('unschedule', { description: '取消定时发布' }, async (ctx) => {
      if (!ctx.from) return
      const posts = await listPosts(ctx.from.id)
      const post = posts[Number(ctx.match.trim().replace(/^#/, '')) - 1]
      if (!post) {
        await ctx.reply(i18n.t(ctx, 'postNotFound'))
        return
      }
      await schedule.cancel(post.job_id)
      await deletePost(post.id)
      await ctx.reply(i18n.t(ctx, 'unscheduled'))
    })

    /* ---------- 到点发布 ---------- */

    schedule.handle<{ id: string }>('post', async ({ api }, { id }) => {
      const post = await db
        .selectFrom('channel_scheduler_posts')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst()
      if (!post) return
      const locale = await i18n.chatLocale(post.owner_id)
      const tell = (key: string, params: Record<string, string> = {}) =>
        send
          .message(post.owner_id, i18n.t(locale, key, { title: post.channel_title, ...params }))
          .catch(() => {})

      // 发布前再确认一次：定时之后被撤掉管理员的人，不能再借 Bot 往频道发消息
      if (!(await canPost(api, post.channel_id, post.owner_id))) {
        await deletePost(post.id)
        await tell('failedAdmin')
        return
      }

      let ok = true
      try {
        await send.enqueue(post.channel_id, (a) =>
          a.copyMessage(post.channel_id, post.source_chat_id, post.source_message_id),
        )
      } catch (err) {
        const description = err instanceof GrammyError ? err.description : String(err)
        const sourceGone =
          err instanceof GrammyError && /message to copy not found|message not found/i.test(description)
        logger.warn(`定时发布 ${post.id} 到 ${post.channel_id} 失败：${description}`)
        if (sourceGone || post.repeat === 'none') {
          await deletePost(post.id)
          await tell(sourceGone ? 'failedSource' : 'failed', { error: description })
          return
        }
        await tell('failed', { error: description })
        ok = false
      }

      if (post.repeat === 'none') {
        await deletePost(post.id)
      } else {
        // 按本地日期加天数，保证夏令时切换前后发布的钟点不变
        const { timezone } = await config.get(post.owner_id)
        const local = toZonedTime(post.run_at, timezone)
        let next = post.run_at
        const step = post.repeat === 'daily' ? 1 : 7
        for (let k = 1; next <= now(); k++)
          next = fromZonedTime({ ...local, day: local.day + k * step }, timezone)
        const jobId = await schedule.at(next, 'post', { id: post.id })
        await db
          .updateTable('channel_scheduler_posts')
          .set({ run_at: next, job_id: jobId })
          .where('id', '=', post.id)
          .execute()
      }
      if (ok && (await config.get(post.owner_id)).notify) await tell('published')
    })
  },
})
