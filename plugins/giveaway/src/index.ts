import { randomBytes, randomInt } from 'node:crypto'
import {
  type Api,
  DataViewError,
  definePlugin,
  displayName,
  escapeHtml,
  formatZonedTime,
  InlineKeyboard,
  isValidTimeZone,
  parseDuration,
  z,
} from '@meijiji/sdk'

type Status = 'active' | 'ended' | 'cancelled'

/** 本插件的表结构（Kysely 类型） */
interface Tables {
  giveaway_giveaways: {
    id: string
    bot_id: string
    chat_id: number
    message_id: number | null
    prize: string
    winners: number
    ends_at: number
    created_by: number
    status: Status
    job_id: string | null
    /** 中奖者，JSON 数组 [{ id, name }] */
    winner_list: string
    created_at: number
  }
  giveaway_entries: {
    giveaway_id: string
    user_id: number
    name: string
    joined_at: number
  }
}

interface Winner {
  id: number
  name: string
}

/** 抽奖结束后广播的事件，其他插件可以订阅（例如自动发奖） */
export const GIVEAWAY_ENDED_EVENT = 'giveaway.ended'
export interface GiveawayEndedEvent {
  id: string
  chatId: number
  prize: string
  winners: Winner[]
  entries: number
  /** 是重抽产生的中奖者 */
  reroll: boolean
}

const MAX_DURATION = 30 * 24 * 60 * 60_000
const MIN_DURATION = 60_000
const MAX_ACTIVE = 10
const MAX_WINNERS = 100

/** 从 items 里随机抽 n 个满足 accept 的元素（Fisher–Yates，用加密安全的随机数） */
export async function pickRandom<T>(
  items: readonly T[],
  n: number,
  accept: (item: T) => Promise<boolean> | boolean = () => true,
): Promise<T[]> {
  const pool = [...items]
  const picked: T[] = []
  for (let i = pool.length - 1; i >= 0 && picked.length < n; i--) {
    const j = randomInt(i + 1)
    ;[pool[i], pool[j]] = [pool[j] as T, pool[i] as T]
    const item = pool[i] as T
    if (await accept(item)) picked.push(item)
  }
  return picked
}

/** 解析 /giveaway 的参数：<时长> <中奖人数> <奖品> */
export function parseGiveawayArgs(
  args: string,
): { duration: number; winners: number; prize: string } | { error: 'usage' | 'duration' | 'winners' } {
  const [durationText, winnersText, ...rest] = args.trim().split(/\s+/)
  const prize = rest.join(' ').trim()
  if (!durationText || !winnersText || !prize) return { error: 'usage' }
  const duration = parseDuration(durationText)
  if (duration === null || duration < MIN_DURATION || duration > MAX_DURATION) return { error: 'duration' }
  const winners = Number(winnersText)
  if (!Number.isInteger(winners) || winners < 1 || winners > MAX_WINNERS) return { error: 'winners' }
  return { duration, winners, prize: prize.slice(0, 200) }
}

const mention = (w: Winner) => `<a href="tg://user?id=${w.id}">${escapeHtml(w.name)}</a>`

export default definePlugin({
  id: 'giveaway',
  name: '抽奖',
  version: '0.2.0',
  description: '群内抽奖：按钮参与，到点自动开奖，支持提前开奖、取消和重抽；可以在后台发起',
  scope: ['group', 'supergroup'],

  config: z.object({
    requireMember: z.boolean().default(true).describe('开奖时只从仍在群里的参与者中抽取（退群的人不能中奖）'),
    timezone: z
      .string()
      .refine(isValidTimeZone, '无效的时区')
      .default('Asia/Shanghai')
      .describe('显示开奖时间用的时区，例如 Asia/Shanghai、UTC'),
  }),

  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('giveaway_giveaways')
          .addColumn('id', 'text', (c) => c.primaryKey())
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('message_id', 'integer')
          .addColumn('prize', 'text', (c) => c.notNull())
          .addColumn('winners', 'integer', (c) => c.notNull())
          .addColumn('ends_at', 'bigint', (c) => c.notNull())
          .addColumn('created_by', 'bigint', (c) => c.notNull())
          .addColumn('status', 'text', (c) => c.notNull())
          .addColumn('job_id', 'text')
          .addColumn('winner_list', 'text', (c) => c.notNull().defaultTo('[]'))
          .addColumn('created_at', 'bigint', (c) => c.notNull())
          .execute()
        await db.schema
          .createIndex('giveaway_giveaways_chat')
          .on('giveaway_giveaways')
          .columns(['bot_id', 'chat_id', 'status'])
          .execute()
        await db.schema
          .createTable('giveaway_entries')
          .addColumn('giveaway_id', 'text', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('name', 'text', (c) => c.notNull())
          .addColumn('joined_at', 'bigint', (c) => c.notNull())
          .addPrimaryKeyConstraint('giveaway_entries_pk', ['giveaway_id', 'user_id'])
          .execute()
      },
    },
  },

  locales: {
    'zh-CN': {
      usage:
        '用法：/giveaway <时长> <中奖人数> <奖品>\n例：/giveaway 1d 3 Telegram Premium 一个月\n时长可以写 30m、2h、1d、1w，最长 30 天',
      badDuration: '时长格式不对，例如 30m、2h、1d；最短 1 分钟，最长 30 天',
      badWinners: '中奖人数应为 1 到 100',
      activeLimit: '这个群同时进行的抽奖太多了（最多 {max} 个），请先开奖或取消一些',
      post: '🎁 <b>抽奖</b>\n\n奖品：{prize}\n中奖人数：{winners}\n开奖时间：{time}\n\n点击下方按钮参与。\n<i>抽奖 ID：{id}</i>',
      join: '🎉 参与抽奖（{count}）',
      joined: '已参与，祝你好运！',
      already: '你已经参与过了',
      closed: '这个抽奖已经结束了',
      ended: '🎁 <b>抽奖已结束</b>\n\n奖品：{prize}\n参与人数：{count}\n<i>抽奖 ID：{id}</i>',
      result: '🎉 <b>开奖啦！</b>奖品：{prize}\n\n中奖者：\n{winners}\n\n恭喜！请联系管理员领奖。',
      reroll: '🔄 <b>重新抽取</b>，奖品：{prize}\n\n新的中奖者：\n{winners}',
      noWinners: '😢 抽奖「{prize}」没有符合条件的参与者，没有产生中奖者。',
      list: '进行中的抽奖：',
      listItem: '• <code>{id}</code> {prize}（{count} 人参与，{time} 开奖）',
      listEmpty: '当前没有进行中的抽奖',
      idUsage: '用法：/{command} <抽奖 ID>（用 /giveaways 查看）',
      notFound: '没有找到进行中的抽奖 {id}',
      cancelled: '🎁 抽奖「{prize}」已被管理员取消。',
      rerollUsage: '用法：/reroll <抽奖 ID> [人数]，只能对已经结束的抽奖重抽',
      rerollNotEnded: '抽奖 {id} 还没有结束，不能重抽',
      endButton: '🎉 开奖 {id}',
      cancelButton: '✖ 取消 {id}',
      adminOnly: '只有管理员可以操作',
      gone: '这个抽奖已经结束了',
    },
    en: {
      usage:
        'Usage: /giveaway <duration> <winners> <prize>\nExample: /giveaway 1d 3 Telegram Premium for a month\nDuration: 30m, 2h, 1d, 1w; at most 30 days',
      badDuration: 'Invalid duration, e.g. 30m, 2h, 1d. Between 1 minute and 30 days',
      badWinners: 'The number of winners must be 1 to 100',
      activeLimit: 'Too many giveaways running in this group (at most {max}). End or cancel some first',
      post: '🎁 <b>Giveaway</b>\n\nPrize: {prize}\nWinners: {winners}\nDraw at: {time}\n\nTap the button below to join.\n<i>Giveaway ID: {id}</i>',
      join: '🎉 Join ({count})',
      joined: 'You are in. Good luck!',
      already: 'You have already joined',
      closed: 'This giveaway has ended',
      ended: '🎁 <b>Giveaway ended</b>\n\nPrize: {prize}\nEntries: {count}\n<i>Giveaway ID: {id}</i>',
      result:
        '🎉 <b>Winners drawn!</b> Prize: {prize}\n\nWinners:\n{winners}\n\nCongratulations! Contact an admin to claim your prize.',
      reroll: '🔄 <b>Redraw</b>, prize: {prize}\n\nNew winners:\n{winners}',
      noWinners: '😢 Giveaway “{prize}” had no eligible entries, so there are no winners.',
      list: 'Running giveaways:',
      listItem: '• <code>{id}</code> {prize} ({count} entries, draw at {time})',
      listEmpty: 'No giveaways running',
      idUsage: 'Usage: /{command} <giveaway ID> (see /giveaways)',
      notFound: 'No running giveaway with ID {id}',
      cancelled: '🎁 Giveaway “{prize}” was cancelled by an admin.',
      rerollUsage: 'Usage: /reroll <giveaway ID> [count]. Only ended giveaways can be redrawn',
      rerollNotEnded: 'Giveaway {id} has not ended yet',
      endButton: '🎉 Draw {id}',
      cancelButton: '✖ Cancel {id}',
      adminOnly: 'Only admins can do this',
      gone: 'This giveaway has already ended',
    },
  },

  setup({
    api,
    botId,
    command,
    composer,
    config,
    schedule,
    events,
    kv,
    db: getDb,
    i18n,
    now,
    logger,
    isEnabled,
    dataView,
  }) {
    const db = getDb<Tables>()
    /** 标记“已经安排了刷新参与人数”，避免每次点击都编辑消息；存在存储里，多实例部署时也只安排一次 */
    const refreshKey = (id: string) => `refresh:${id}`

    const STATUS_LABEL: Record<Status, string> = { active: '进行中', ended: '已开奖', cancelled: '已取消' }
    dataView({
      id: 'giveaways',
      title: '抽奖',
      columns: [
        { key: 'id', label: 'ID' },
        { key: 'prize', label: '奖品' },
        { key: 'status', label: '状态' },
        { key: 'entries', label: '参与人数', type: 'number' },
        { key: 'winners', label: '中奖者' },
        { key: 'endsAt', label: '开奖时间', type: 'time' },
      ],
      async list(chatId, { offset, limit, query }) {
        let q = db.selectFrom('giveaway_giveaways').where('bot_id', '=', botId).where('chat_id', '=', chatId)
        const text = query?.trim()
        if (text) q = q.where((eb) => eb.or([eb('prize', 'like', `%${text}%`), eb('id', '=', text)]))
        const { count } = await q
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .executeTakeFirstOrThrow()
        const rows = await q.selectAll().orderBy('created_at', 'desc').offset(offset).limit(limit).execute()
        const items = []
        for (const g of rows) {
          const winners = JSON.parse(g.winner_list) as Winner[]
          items.push({
            key: g.id,
            values: {
              id: g.id,
              prize: g.prize,
              status: STATUS_LABEL[g.status],
              entries: await countEntries(g.id),
              winners: winners.length ? winners.map((w) => w.name).join('、') : `${g.winners} 名`,
              endsAt: Number(g.ends_at),
            },
          })
        }
        return { total: Number(count), items }
      },
      createLabel: '发起抽奖',
      form: z.object({
        prize: z.string().trim().min(1).max(200).default('').describe('奖品'),
        winners: z.number().int().min(1).max(MAX_WINNERS).default(1).describe('中奖人数'),
        duration: z
          .string()
          .trim()
          .default('1d')
          .refine((v) => {
            const ms = parseDuration(v)
            return ms !== null && ms >= MIN_DURATION && ms <= MAX_DURATION
          }, '时长写法：30m、2h、1d、1w，在 1 分钟到 30 天之间')
          .describe('多久后开奖，例如 30m、2h、1d、1w'),
      }),
      async save(chatId, _key, values, by) {
        const locale = await i18n.chatLocale(chatId)
        const result = await start(api, chatId, locale, {
          prize: values.prize,
          winners: values.winners,
          duration: parseDuration(values.duration) as number,
          createdBy: by.id,
        })
        if ('error' in result)
          throw new DataViewError(`这个群进行中的抽奖太多了（最多 ${MAX_ACTIVE} 个），请先开奖或取消一些`)
        return result.id
      },
      removeConfirm: '只能取消进行中的抽奖。取消后会在群里通知，不能恢复。',
      async remove(chatId, id) {
        const g = await find(id, chatId)
        if (!g) return false
        if (g.status !== 'active') throw new DataViewError('只能取消进行中的抽奖')
        await cancel(g, api, await i18n.chatLocale(chatId))
        return true
      },
    })

    const find = (id: string, chatId: number) =>
      db
        .selectFrom('giveaway_giveaways')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .where('id', '=', id)
        .executeTakeFirst()

    const countEntries = async (id: string) =>
      Number(
        (
          await db
            .selectFrom('giveaway_entries')
            .select((eb) => eb.fn.countAll().as('n'))
            .where('giveaway_id', '=', id)
            .executeTakeFirst()
        )?.n ?? 0,
      )

    const keyboard = (locale: string, id: string, count: number) =>
      new InlineKeyboard().text(i18n.t(locale, 'join', { count }), `gw:${id}`)

    type Giveaway = Tables['giveaway_giveaways']

    /** 抽取 n 个中奖者（排除 exclude 里的人） */
    const pickWinners = async (g: Giveaway, n: number, exclude: Set<number>, apiClient: Api) => {
      const cfg = await config.get(g.chat_id)
      const entries = (
        await db
          .selectFrom('giveaway_entries')
          .select(['user_id', 'name'])
          .where('giveaway_id', '=', g.id)
          .execute()
      ).filter((e) => !exclude.has(Number(e.user_id)))
      const picked = await pickRandom(entries, n, async (e) => {
        if (!cfg.requireMember) return true
        try {
          const member = await apiClient.getChatMember(g.chat_id, Number(e.user_id))
          return (
            member.status === 'member' ||
            member.status === 'administrator' ||
            member.status === 'creator' ||
            (member.status === 'restricted' && member.is_member)
          )
        } catch {
          return false
        }
      })
      return picked.map((e) => ({ id: Number(e.user_id), name: e.name }))
    }

    /** 开奖：抽取中奖者、更新原消息、公布结果 */
    const draw = async (g: Giveaway, apiClient: Api) => {
      // 先改状态，防止并发重复开奖
      const claimed = await db
        .updateTable('giveaway_giveaways')
        .set({ status: 'ended', job_id: null })
        .where('id', '=', g.id)
        .where('status', '=', 'active')
        .executeTakeFirst()
      if (Number(claimed.numUpdatedRows) === 0) return
      if (g.job_id) await schedule.cancel(g.job_id).catch(() => {})

      const locale = await i18n.chatLocale(g.chat_id)
      const count = await countEntries(g.id)
      const winners = await pickWinners(g, g.winners, new Set(), apiClient)
      await db
        .updateTable('giveaway_giveaways')
        .set({ winner_list: JSON.stringify(winners) })
        .where('id', '=', g.id)
        .execute()

      const prize = escapeHtml(g.prize)
      if (g.message_id) {
        await apiClient
          .editMessageText(g.chat_id, g.message_id, i18n.t(locale, 'ended', { prize, count, id: g.id }), {
            parse_mode: 'HTML',
          })
          .catch(() => {})
      }
      const text = winners.length
        ? i18n.t(locale, 'result', { prize, winners: winners.map(mention).join('\n') })
        : i18n.t(locale, 'noWinners', { prize })
      await apiClient.sendMessage(g.chat_id, text, {
        parse_mode: 'HTML',
        ...(g.message_id
          ? { reply_parameters: { message_id: g.message_id, allow_sending_without_reply: true } }
          : {}),
      })
      await events.emit(GIVEAWAY_ENDED_EVENT, {
        id: g.id,
        chatId: g.chat_id,
        prize: g.prize,
        winners,
        entries: count,
        reroll: false,
      } satisfies GiveawayEndedEvent)
    }

    schedule.handle<{ id: string }>('draw', async ({ api: jobApi }, { id }) => {
      const g = await db.selectFrom('giveaway_giveaways').selectAll().where('id', '=', id).executeTakeFirst()
      if (g?.status !== 'active') return
      if (!(await isEnabled(g.chat_id))) {
        // 管理员在群里停用了插件：不再发消息，直接取消
        await db
          .updateTable('giveaway_giveaways')
          .set({ status: 'cancelled', job_id: null })
          .where('id', '=', id)
          .execute()
        logger.info(`插件已停用，取消抽奖 ${id}`)
        return
      }
      await draw(g, jobApi)
    })

    schedule.handle<{ id: string }>('refresh', async ({ api: jobApi }, { id }) => {
      await kv.global.delete(refreshKey(id))
      const g = await db.selectFrom('giveaway_giveaways').selectAll().where('id', '=', id).executeTakeFirst()
      if (g?.status !== 'active' || !g.message_id) return
      const locale = await i18n.chatLocale(g.chat_id)
      await jobApi
        .editMessageReplyMarkup(g.chat_id, g.message_id, {
          reply_markup: keyboard(locale, id, await countEntries(id)),
        })
        .catch(() => {}) // 数量没变时 Telegram 会报 message is not modified
    })

    /** 发起抽奖：写入数据库、在群里发参与按钮、安排开奖任务 */
    async function start(
      apiClient: Api,
      chatId: number,
      locale: string,
      input: { prize: string; winners: number; duration: number; createdBy: number },
    ): Promise<{ id: string } | { error: 'activeLimit' }> {
      const active = await db
        .selectFrom('giveaway_giveaways')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .where('status', '=', 'active')
        .executeTakeFirst()
      if (Number(active?.n ?? 0) >= MAX_ACTIVE) return { error: 'activeLimit' }

      const cfg = await config.get(chatId)
      const id = randomBytes(4).toString('hex')
      const endsAt = now() + input.duration
      await db
        .insertInto('giveaway_giveaways')
        .values({
          id,
          bot_id: botId,
          chat_id: chatId,
          message_id: null,
          prize: input.prize,
          winners: input.winners,
          ends_at: endsAt,
          created_by: input.createdBy,
          status: 'active',
          job_id: null,
          winner_list: '[]',
          created_at: now(),
        })
        .execute()
      const post = await apiClient.sendMessage(
        chatId,
        i18n.t(locale, 'post', {
          prize: escapeHtml(input.prize),
          winners: input.winners,
          time: `${formatZonedTime(endsAt, cfg.timezone)} (${cfg.timezone})`,
          id,
        }),
        { parse_mode: 'HTML', reply_markup: keyboard(locale, id, 0) },
      )
      const jobId = await schedule.at(endsAt, 'draw', { id })
      await db
        .updateTable('giveaway_giveaways')
        .set({ message_id: post.message_id, job_id: jobId })
        .where('id', '=', id)
        .execute()
      return { id }
    }

    /** 取消进行中的抽奖，并在群里通知 */
    async function cancel(g: Giveaway, apiClient: Api, locale: string) {
      await db
        .updateTable('giveaway_giveaways')
        .set({ status: 'cancelled', job_id: null })
        .where('id', '=', g.id)
        .execute()
      if (g.job_id) await schedule.cancel(g.job_id).catch(() => {})
      const text = i18n.t(locale, 'cancelled', { prize: escapeHtml(g.prize) })
      if (g.message_id)
        await apiClient.editMessageText(g.chat_id, g.message_id, text, { parse_mode: 'HTML' }).catch(() => {})
      await apiClient.sendMessage(g.chat_id, text, { parse_mode: 'HTML' })
    }

    command('giveaway', { description: '发起抽奖', role: 'admin' }, async (ctx) => {
      const parsed = parseGiveawayArgs(ctx.match)
      if ('error' in parsed) {
        const key =
          parsed.error === 'usage' ? 'usage' : parsed.error === 'duration' ? 'badDuration' : 'badWinners'
        return ctx.reply(i18n.t(ctx, key))
      }
      const result = await start(ctx.api, ctx.chat.id, ctx.meijiji.locale, {
        ...parsed,
        createdBy: ctx.from?.id ?? 0,
      })
      if ('error' in result) return ctx.reply(i18n.t(ctx, 'activeLimit', { max: MAX_ACTIVE }))
    })

    composer.callbackQuery(/^gw:([0-9a-f]{8})$/, async (ctx) => {
      const id = ctx.match[1] as string
      const chatId = ctx.chat?.id
      const g = chatId === undefined ? undefined : await find(id, chatId)
      if (g?.status !== 'active' || g.ends_at <= now()) {
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'closed'), show_alert: true })
      }
      const result = await db
        .insertInto('giveaway_entries')
        .values({ giveaway_id: id, user_id: ctx.from.id, name: displayName(ctx.from), joined_at: now() })
        .onConflict((oc) => oc.doNothing())
        .executeTakeFirst()
      const added = Number(result.numInsertedOrUpdatedRows ?? 0) > 0
      await ctx.answerCallbackQuery({ text: i18n.t(ctx, added ? 'joined' : 'already') })
      // 标记 10 秒后自动过期，万一刷新任务丢了也不会一直不刷新
      if (added && (await kv.global.setIfAbsent(refreshKey(id), 1, { ttl: 10_000 }))) {
        await schedule.after(3000, 'refresh', { id })
      }
    })

    command('giveaways', { description: '查看进行中的抽奖' }, async (ctx) => {
      const cfg = await config.get(ctx)
      const list = await db
        .selectFrom('giveaway_giveaways')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('chat_id', '=', ctx.chat.id)
        .where('status', '=', 'active')
        .orderBy('ends_at')
        .execute()
      if (list.length === 0) return ctx.reply(i18n.t(ctx, 'listEmpty'))
      const admin = await ctx.meijiji.hasRole('admin')
      const buttons = new InlineKeyboard()
      if (admin) {
        for (const g of list) {
          buttons
            .text(i18n.t(ctx, 'endButton', { id: g.id }), `gwa:end:${g.id}`)
            .text(i18n.t(ctx, 'cancelButton', { id: g.id }), `gwa:cancel:${g.id}`)
            .row()
        }
      }
      const lines = [i18n.t(ctx, 'list')]
      for (const g of list) {
        lines.push(
          i18n.t(ctx, 'listItem', {
            id: g.id,
            prize: escapeHtml(g.prize),
            count: await countEntries(g.id),
            time: formatZonedTime(g.ends_at, cfg.timezone),
          }),
        )
      }
      return ctx.reply(lines.join('\n'), { parse_mode: 'HTML', ...(admin ? { reply_markup: buttons } : {}) })
    })

    // 管理员在 /giveaways 列表里点按钮开奖或取消
    composer.callbackQuery(/^gwa:(end|cancel):([0-9a-f]{8})$/, async (ctx) => {
      const chatId = ctx.chat?.id
      if (chatId === undefined) return ctx.answerCallbackQuery()
      if (!(await ctx.meijiji.hasRole('admin')))
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'adminOnly'), show_alert: true })
      const g = await find(ctx.match[2] as string, chatId)
      if (g?.status !== 'active')
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'gone'), show_alert: true })
      await ctx.answerCallbackQuery()
      if (ctx.match[1] === 'end') await draw(g, ctx.api)
      else await cancel(g, ctx.api, ctx.meijiji.locale)
      await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {})
    })

    command('gend', { description: '提前开奖', role: 'admin' }, async (ctx) => {
      const id = ctx.match.trim().toLowerCase()
      if (!id) return ctx.reply(i18n.t(ctx, 'idUsage', { command: 'gend' }))
      const g = await find(id, ctx.chat.id)
      if (g?.status !== 'active') return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      await draw(g, ctx.api)
    })

    command('gcancel', { description: '取消抽奖', role: 'admin' }, async (ctx) => {
      const id = ctx.match.trim().toLowerCase()
      if (!id) return ctx.reply(i18n.t(ctx, 'idUsage', { command: 'gcancel' }))
      const g = await find(id, ctx.chat.id)
      if (g?.status !== 'active') return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      await cancel(g, ctx.api, ctx.meijiji.locale)
    })

    command('reroll', { description: '为已结束的抽奖重新抽取中奖者', role: 'admin' }, async (ctx) => {
      const [idText = '', countText] = ctx.match.trim().split(/\s+/)
      const id = idText.toLowerCase()
      if (!id) return ctx.reply(i18n.t(ctx, 'rerollUsage'))
      const g = await find(id, ctx.chat.id)
      if (!g || g.status === 'cancelled') return ctx.reply(i18n.t(ctx, 'notFound', { id }))
      if (g.status !== 'ended') return ctx.reply(i18n.t(ctx, 'rerollNotEnded', { id }))
      const n = countText === undefined ? 1 : Number(countText)
      if (!Number.isInteger(n) || n < 1 || n > MAX_WINNERS) return ctx.reply(i18n.t(ctx, 'rerollUsage'))

      const previous = JSON.parse(g.winner_list) as Winner[]
      const winners = await pickWinners(g, n, new Set(previous.map((w) => w.id)), ctx.api)
      const prize = escapeHtml(g.prize)
      if (winners.length === 0) return ctx.reply(i18n.t(ctx, 'noWinners', { prize }), { parse_mode: 'HTML' })
      await db
        .updateTable('giveaway_giveaways')
        .set({ winner_list: JSON.stringify([...previous, ...winners]) })
        .where('id', '=', id)
        .execute()
      await ctx.reply(i18n.t(ctx, 'reroll', { prize, winners: winners.map(mention).join('\n') }), {
        parse_mode: 'HTML',
      })
      await events.emit(GIVEAWAY_ENDED_EVENT, {
        id,
        chatId: g.chat_id,
        prize: g.prize,
        winners,
        entries: await countEntries(id),
        reroll: true,
      } satisfies GiveawayEndedEvent)
    })
  },
})
