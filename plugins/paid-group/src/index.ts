import {
  type Api,
  definePlugin,
  escapeHtml,
  formatZonedTime,
  GrammyError,
  InlineKeyboard,
  isValidTimeZone,
  type MeijijiContext,
  z,
} from '@meijiji/sdk'

type Mode = 'monthly' | 'once'
type Status = 'active' | 'expired' | 'refunded'

/** 本插件的表结构（Kysely 类型） */
interface Tables {
  paid_group_members: {
    bot_id: string
    chat_id: number
    user_id: number
    chat_title: string
    mode: Mode
    /** 到期时间（毫秒）；一次性付费为 null，永久有效 */
    expires_at: number | null
    /** 最近一次付款的 telegram_payment_charge_id，取消自动续费时要用 */
    charge_id: string
    status: Status
    /** 用户是否取消了自动续费（0/1） */
    canceled: number
    job_id: string | null
    updated_at: number
  }
  paid_group_payments: {
    charge_id: string
    bot_id: string
    chat_id: number
    user_id: number
    amount: number
    mode: Mode
    created_at: number
    refunded: number
  }
}

/** Telegram Stars 订阅的周期，目前只能是 30 天 */
export const SUBSCRIPTION_PERIOD = 30 * 24 * 60 * 60
/** 入群链接的名字，用来识别从付费链接来的入群申请 */
const INVITE_NAME = 'tgp-paid'
const INVITE_TTL_S = 24 * 60 * 60

/** 深链接参数：pay_m1001234 表示群 -1001234（参数只能用字母、数字、下划线和短横线） */
export const encodeStart = (chatId: number) => `pay_${chatId < 0 ? 'm' : ''}${Math.abs(chatId)}`
export function decodeStart(param: string): number | undefined {
  const m = /^pay_(m?)(\d{1,20})$/.exec(param)
  if (!m) return undefined
  const id = Number(m[2]) * (m[1] ? -1 : 1)
  return Number.isSafeInteger(id) ? id : undefined
}

/** 发票的 payload：pg1:<群 ID>:<m|o>:<价格> */
export const encodePayload = (chatId: number, mode: Mode, price: number) =>
  `pg1:${chatId}:${mode === 'monthly' ? 'm' : 'o'}:${price}`
export function decodePayload(payload: string): { chatId: number; mode: Mode; price: number } | undefined {
  const m = /^pg1:(-?\d{1,20}):([mo]):(\d{1,5})$/.exec(payload)
  if (!m) return undefined
  return { chatId: Number(m[1]), mode: m[2] === 'm' ? 'monthly' : 'once', price: Number(m[3]) }
}

export default definePlugin({
  id: 'paid-group',
  name: 'Stars 付费群',
  version: '0.1.0',
  description: '用 Telegram Stars 付费入群，支持按月订阅和一次性付费，到期自动移出',
  // 付款相关的 update（pre_checkout_query）没有聊天，所以不限制聊天类型，在命令里自己判断

  config: z.object({
    price: z
      .number()
      .int()
      .min(0)
      .max(10000)
      .default(0)
      .describe('入群价格（Telegram Stars）；0 表示不开启付费入群'),
    mode: z
      .enum(['monthly', 'once'])
      .default('monthly')
      .describe('收费方式：monthly = 按月订阅（30 天自动续费）；once = 一次性付费，永久有效'),
    title: z.string().max(32).default('').describe('账单标题，留空使用群名'),
    description: z.string().max(255).default('').describe('账单说明，留空使用默认说明'),
    graceHours: z
      .number()
      .int()
      .min(0)
      .max(168)
      .default(24)
      .describe('订阅到期后宽限多少小时再移出群（给自动续费留时间）'),
    timezone: z
      .string()
      .refine(isValidTimeZone, '无效的时区')
      .default('Asia/Shanghai')
      .describe('显示到期时间用的时区'),
  }),

  migrations: {
    '001_init': {
      async up(db) {
        await db.schema
          .createTable('paid_group_members')
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('chat_title', 'text', (c) => c.notNull())
          .addColumn('mode', 'text', (c) => c.notNull())
          .addColumn('expires_at', 'bigint')
          .addColumn('charge_id', 'text', (c) => c.notNull())
          .addColumn('status', 'text', (c) => c.notNull())
          .addColumn('canceled', 'integer', (c) => c.notNull().defaultTo(0))
          .addColumn('job_id', 'text')
          .addColumn('updated_at', 'bigint', (c) => c.notNull())
          .addPrimaryKeyConstraint('paid_group_members_pk', ['bot_id', 'chat_id', 'user_id'])
          .execute()
        await db.schema
          .createTable('paid_group_payments')
          .addColumn('charge_id', 'text', (c) => c.primaryKey())
          .addColumn('bot_id', 'text', (c) => c.notNull())
          .addColumn('chat_id', 'bigint', (c) => c.notNull())
          .addColumn('user_id', 'bigint', (c) => c.notNull())
          .addColumn('amount', 'integer', (c) => c.notNull())
          .addColumn('mode', 'text', (c) => c.notNull())
          .addColumn('created_at', 'bigint', (c) => c.notNull())
          .addColumn('refunded', 'integer', (c) => c.notNull().defaultTo(0))
          .execute()
      },
    },
  },

  locales: {
    'zh-CN': {
      status:
        '💎 付费入群：{state}\n价格：{price} ⭐ {mode}\n当前付费成员：{members} 人\n\n设置：/set paid-group price 100（0 为关闭）、/set paid-group mode monthly 或 once\n发布购买入口：/paidlink',
      on: '已开启',
      off: '未开启',
      perMonth: '每 30 天',
      forever: '一次性，永久有效',
      missingRights:
        '⚠️ Bot 需要是管理员，并且有「邀请用户」和「封禁用户」权限，才能发入群链接和移出到期成员。',
      notEnabled: '这个群还没有开启付费入群：先用 /set paid-group price <价格> 设置价格。',
      linkPost:
        '💎 <b>{title}</b> 是付费群\n价格：{price} ⭐ {mode}\n\n点击下方按钮，在私聊中付款后获取入群链接。',
      linkButton: '💎 付费加入',
      groupOnly: '请在要收费的群里使用这个命令',
      unavailable: '这个群目前没有开放付费入群。',
      offer: '💎 加入「{title}」\n价格：{price} ⭐ {mode}\n\n付款后我会发给你入群链接。',
      subscribeButton: '订阅 {price} ⭐ / 30 天',
      defaultDescription: '加入「{title}」的入群资格',
      alreadyMember: '你已经是「{title}」的付费成员了（{until}）。入群链接：',
      untilForever: '永久有效',
      untilDate: '有效期至 {time}',
      joinButton: '加入群',
      paid: '✅ 付款成功！{until}。\n点击下方按钮申请加入，我会自动通过（链接 24 小时内有效，只对你有效）。',
      renewed: '✅ 「{title}」已自动续费，{until}。',
      noInvite: '✅ 付款成功，但我现在没有权限生成入群链接。请联系「{title}」的管理员，你的付款已经记录。',
      priceChanged: '价格已经变了，请重新获取付款链接。',
      notForSale: '这个群已经关闭付费入群。',
      declined: '加入「{title}」需要先付费：',
      expired: '你在「{title}」的订阅已经到期，已被移出群。想继续加入可以重新订阅：',
      renewButton: '重新订阅',
      mySubs: '你的付费群：',
      mySubsItem: '• {title}：{mode}，{until}{canceled}',
      mySubsCanceled: '（已取消自动续费）',
      mySubsEmpty: '你还没有加入任何付费群',
      cancelButton: '取消「{title}」的自动续费',
      cancelDone: '已取消自动续费，到期前仍然可以留在群里。',
      cancelFailed: '取消失败，请稍后再试',
      refundUsage: '用法：/refund <付款编号>（付款成功的通知里有）',
      refundNotFound: '没有找到这笔付款，或者已经退过款',
      refundDone: '已退款 {amount} ⭐，并把用户移出了群。',
      refundFailed: '退款失败：{error}',
      refundedUser: '你在「{title}」的付款已经退款，入群资格已取消。',
      chargeId: '付款编号：{id}',
    },
    en: {
      status:
        '💎 Paid membership: {state}\nPrice: {price} ⭐ {mode}\nPaying members: {members}\n\nSettings: /set paid-group price 100 (0 turns it off), /set paid-group mode monthly or once\nPost the purchase button: /paidlink',
      on: 'on',
      off: 'off',
      perMonth: 'every 30 days',
      forever: 'one-time, never expires',
      missingRights:
        '⚠️ The bot must be an admin with “Invite users” and “Ban users” rights to send invite links and remove expired members.',
      notEnabled: 'Paid membership is off in this group. Set a price first: /set paid-group price <stars>.',
      linkPost:
        '💎 <b>{title}</b> is a paid group\nPrice: {price} ⭐ {mode}\n\nTap the button below to pay in a private chat and get an invite link.',
      linkButton: '💎 Join (paid)',
      groupOnly: 'Use this command in the group you want to charge for',
      unavailable: 'This group is not selling memberships right now.',
      offer: '💎 Join “{title}”\nPrice: {price} ⭐ {mode}\n\nI will send you an invite link after you pay.',
      subscribeButton: 'Subscribe {price} ⭐ / 30 days',
      defaultDescription: 'Membership of “{title}”',
      alreadyMember: 'You are already a paying member of “{title}” ({until}). Invite link:',
      untilForever: 'never expires',
      untilDate: 'valid until {time}',
      joinButton: 'Join group',
      paid: '✅ Payment received! {until}.\nTap the button below to request to join and I will approve you (the link works for you only, for 24 hours).',
      renewed: '✅ “{title}” renewed automatically, {until}.',
      noInvite:
        '✅ Payment received, but I cannot create an invite link right now. Please contact an admin of “{title}”; your payment is recorded.',
      priceChanged: 'The price has changed. Please get a new payment link.',
      notForSale: 'This group no longer sells memberships.',
      declined: 'Joining “{title}” requires payment:',
      expired: 'Your subscription to “{title}” has expired and you were removed. Subscribe again to rejoin:',
      renewButton: 'Subscribe again',
      mySubs: 'Your paid groups:',
      mySubsItem: '• {title}: {mode}, {until}{canceled}',
      mySubsCanceled: ' (auto-renewal canceled)',
      mySubsEmpty: 'You have not joined any paid groups',
      cancelButton: 'Cancel auto-renewal for “{title}”',
      cancelDone: 'Auto-renewal canceled. You can stay in the group until it expires.',
      cancelFailed: 'Could not cancel. Please try again later',
      refundUsage: 'Usage: /refund <payment ID> (shown in the payment notice)',
      refundNotFound: 'Payment not found or already refunded',
      refundDone: 'Refunded {amount} ⭐ and removed the user from the group.',
      refundFailed: 'Refund failed: {error}',
      refundedUser: 'Your payment for “{title}” was refunded and your membership canceled.',
      chargeId: 'Payment ID: {id}',
    },
  },

  setup({
    botId,
    command,
    composer,
    config,
    schedule,
    db: getDb,
    i18n,
    now,
    logger,
    isEnabled,
    send,
    dataView,
  }) {
    const db = getDb<Tables>()
    type Member = Tables['paid_group_members']

    const STATUS_LABEL: Record<Status, string> = { active: '有效', expired: '已过期', refunded: '已退款' }
    dataView({
      id: 'members',
      title: '付费成员',
      columns: [
        { key: 'user', label: '用户 ID' },
        { key: 'mode', label: '方式' },
        { key: 'status', label: '状态' },
        { key: 'expires', label: '到期时间', type: 'time' },
        { key: 'charge', label: '付款编号' },
      ],
      async list(chatId, { offset, limit, query }) {
        let q = db.selectFrom('paid_group_members').where('bot_id', '=', botId).where('chat_id', '=', chatId)
        const text = query?.trim()
        if (text && /^\d+$/.test(text)) q = q.where('user_id', '=', Number(text))
        else if (text) q = q.where('charge_id', '=', text)
        const { count } = await q
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .executeTakeFirstOrThrow()
        const rows = await q.selectAll().orderBy('updated_at', 'desc').offset(offset).limit(limit).execute()
        return {
          total: Number(count),
          items: rows.map((m) => ({
            key: String(m.user_id),
            values: {
              user: String(m.user_id),
              mode: m.mode === 'monthly' ? (m.canceled ? '按月（已取消续费）' : '按月') : '一次性',
              status: STATUS_LABEL[m.status],
              expires: m.expires_at === null ? null : Number(m.expires_at),
              charge: m.charge_id,
            },
          })),
        }
      },
    })

    const getMember = (chatId: number, userId: number) =>
      db
        .selectFrom('paid_group_members')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .where('user_id', '=', userId)
        .executeTakeFirst()

    const isActive = (m: Member | undefined, at = now()) =>
      m?.status === 'active' && (m.expires_at === null || m.expires_at > at)

    const modeText = (locale: string | MeijijiContext, mode: Mode) =>
      i18n.t(locale, mode === 'monthly' ? 'perMonth' : 'forever')

    const untilText = async (locale: string | MeijijiContext, chatId: number, expiresAt: number | null) => {
      if (expiresAt === null) return i18n.t(locale, 'untilForever')
      const { timezone } = await config.get(chatId)
      return i18n.t(locale, 'untilDate', { time: `${formatZonedTime(expiresAt, timezone)} (${timezone})` })
    }

    const chatTitle = async (api: Api, chatId: number) => {
      try {
        const chat = (await api.getChat(chatId)) as { title?: string }
        return chat.title ?? String(chatId)
      } catch {
        return String(chatId)
      }
    }

    /** 群是否在卖入群资格：插件启用且设置了价格 */
    const offerOf = async (chatId: number) => {
      if (chatId >= 0 || !(await isEnabled(chatId))) return undefined
      const cfg = await config.get(chatId)
      return cfg.price > 0 ? cfg : undefined
    }

    const startLink = (username: string, chatId: number) =>
      `https://t.me/${username}?start=${encodeStart(chatId)}`

    /** 生成只能申请加入的入群链接（申请时由本插件审批） */
    const inviteLink = async (api: Api, chatId: number) => {
      const link = await api.createChatInviteLink(chatId, {
        name: INVITE_NAME,
        creates_join_request: true,
        expire_date: Math.floor(now() / 1000) + INVITE_TTL_S,
      })
      return link.invite_link
    }

    /** 把用户移出群（封禁后立即解封，之后还能重新加入）；管理员不处理 */
    const removeFromGroup = async (api: Api, chatId: number, userId: number) => {
      try {
        const member = await api.getChatMember(chatId, userId)
        if (member.status === 'administrator' || member.status === 'creator') return
        if (member.status === 'left' || member.status === 'kicked') return
        await api.banChatMember(chatId, userId, { until_date: Math.floor(now() / 1000) + 60 })
        await api.unbanChatMember(chatId, userId, { only_if_banned: true })
      } catch (err) {
        logger.warn(`移出用户 ${userId} 失败（群 ${chatId}）`, err)
      }
    }

    /** 到期任务：宽限期后仍未续费就移出 */
    const scheduleExpiry = async (m: Pick<Member, 'chat_id' | 'user_id' | 'expires_at' | 'job_id'>) => {
      if (m.job_id) await schedule.cancel(m.job_id).catch(() => {})
      if (m.expires_at === null) return null
      const { graceHours } = await config.get(m.chat_id)
      return schedule.at(m.expires_at + graceHours * 3_600_000, 'expire', {
        chatId: m.chat_id,
        userId: m.user_id,
      })
    }

    /* ---------------- 群里：查看状态、发布购买入口 ---------------- */

    command('paid', { description: '查看付费入群设置', role: 'admin' }, async (ctx) => {
      if (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')
        return ctx.reply(i18n.t(ctx, 'groupOnly'))
      const cfg = await config.get(ctx)
      const members = await db
        .selectFrom('paid_group_members')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('bot_id', '=', botId)
        .where('chat_id', '=', ctx.chat.id)
        .where('status', '=', 'active')
        .executeTakeFirst()
      const lines = [
        i18n.t(ctx, 'status', {
          state: i18n.t(ctx, cfg.price > 0 ? 'on' : 'off'),
          price: cfg.price,
          mode: modeText(ctx, cfg.mode),
          members: Number(members?.n ?? 0),
        }),
      ]
      try {
        const me = await ctx.api.getChatMember(ctx.chat.id, ctx.me.id)
        const ok = me.status === 'administrator' && me.can_invite_users && me.can_restrict_members
        if (!ok) lines.push('', i18n.t(ctx, 'missingRights'))
      } catch {}
      return ctx.reply(lines.join('\n'))
    })

    command('paidlink', { description: '发布付费入群的购买按钮', role: 'admin' }, async (ctx) => {
      if (ctx.chat.type !== 'group' && ctx.chat.type !== 'supergroup')
        return ctx.reply(i18n.t(ctx, 'groupOnly'))
      const cfg = await config.get(ctx)
      if (cfg.price === 0) return ctx.reply(i18n.t(ctx, 'notEnabled'))
      return ctx.reply(
        i18n.t(ctx, 'linkPost', {
          title: escapeHtml(cfg.title || ctx.chat.title),
          price: cfg.price,
          mode: modeText(ctx, cfg.mode),
        }),
        {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().url(
            i18n.t(ctx, 'linkButton'),
            startLink(ctx.me.username ?? '', ctx.chat.id),
          ),
        },
      )
    })

    /* ---------------- 私聊：付款 ---------------- */

    composer.chatType('private').command('start', async (ctx, next) => {
      const chatId = decodeStart(ctx.match)
      if (chatId === undefined) return next()
      const cfg = await offerOf(chatId)
      if (!cfg) return ctx.reply(i18n.t(ctx, 'unavailable'))
      const title = cfg.title || (await chatTitle(ctx.api, chatId))

      const member = await getMember(chatId, ctx.from.id)
      if (isActive(member)) {
        const until = await untilText(ctx, chatId, member?.expires_at ?? null)
        try {
          const link = await inviteLink(ctx.api, chatId)
          return ctx.reply(i18n.t(ctx, 'alreadyMember', { title, until }), {
            reply_markup: new InlineKeyboard().url(i18n.t(ctx, 'joinButton'), link),
          })
        } catch {
          return ctx.reply(i18n.t(ctx, 'noInvite', { title }))
        }
      }

      const payload = encodePayload(chatId, cfg.mode, cfg.price)
      const invoiceTitle = (cfg.title || title).slice(0, 32)
      const description = (cfg.description || i18n.t(ctx, 'defaultDescription', { title })).slice(0, 255)
      const prices = [{ label: invoiceTitle, amount: cfg.price }]
      await ctx.reply(i18n.t(ctx, 'offer', { title, price: cfg.price, mode: modeText(ctx, cfg.mode) }))
      if (cfg.mode === 'once') {
        // Telegram Stars 的发票：货币 XTR，不需要支付服务商
        await ctx.api.sendInvoice(ctx.chat.id, invoiceTitle, description, payload, 'XTR', prices)
        return
      }
      const link = await ctx.api.createInvoiceLink(invoiceTitle, description, payload, '', 'XTR', prices, {
        subscription_period: SUBSCRIPTION_PERIOD,
      })
      await ctx.reply(invoiceTitle, {
        reply_markup: new InlineKeyboard().url(i18n.t(ctx, 'subscribeButton', { price: cfg.price }), link),
      })
    })

    // 付款前 Telegram 会问一次能不能收款，必须在 10 秒内回答
    composer.on('pre_checkout_query', async (ctx, next) => {
      const q = ctx.preCheckoutQuery
      const info = decodePayload(q.invoice_payload)
      if (!info) return next()
      const cfg = await offerOf(info.chatId)
      let error: string | undefined
      if (!cfg) error = i18n.t(ctx, 'notForSale')
      else if (q.currency !== 'XTR' || q.total_amount !== cfg.price || cfg.mode !== info.mode) {
        error = i18n.t(ctx, 'priceChanged')
      }
      await ctx.answerPreCheckoutQuery(!error, error ? { error_message: error } : undefined)
    })

    composer.on('message:successful_payment', async (ctx, next) => {
      const payment = ctx.message.successful_payment
      const info = decodePayload(payment.invoice_payload)
      if (!info || ctx.chat.type !== 'private') return next()
      const userId = ctx.from.id
      const chatId = info.chatId
      const at = now()
      await db
        .insertInto('paid_group_payments')
        .values({
          charge_id: payment.telegram_payment_charge_id,
          bot_id: botId,
          chat_id: chatId,
          user_id: userId,
          amount: payment.total_amount,
          mode: info.mode,
          created_at: at,
          refunded: 0,
        })
        .onConflict((oc) => oc.doNothing())
        .execute()

      const title = (await chatTitle(ctx.api, chatId)) || String(chatId)
      const expiresAt = payment.subscription_expiration_date
        ? payment.subscription_expiration_date * 1000
        : null
      const previous = await getMember(chatId, userId)
      const jobId = await scheduleExpiry({
        chat_id: chatId,
        user_id: userId,
        expires_at: expiresAt,
        job_id: previous?.job_id ?? null,
      })
      const row = {
        chat_title: title,
        mode: info.mode,
        expires_at: expiresAt,
        charge_id: payment.telegram_payment_charge_id,
        status: 'active' as const,
        canceled: 0,
        job_id: jobId,
        updated_at: at,
      }
      await db
        .insertInto('paid_group_members')
        .values({ bot_id: botId, chat_id: chatId, user_id: userId, ...row })
        .onConflict((oc) => oc.columns(['bot_id', 'chat_id', 'user_id']).doUpdateSet(row))
        .execute()
      logger.info(`用户 ${userId} 为群 ${chatId} 付款 ${payment.total_amount} ⭐（${info.mode}）`)

      const until = await untilText(ctx, chatId, expiresAt)
      const chargeLine = i18n.t(ctx, 'chargeId', { id: payment.telegram_payment_charge_id })
      if (payment.is_recurring && !payment.is_first_recurring) {
        return ctx.reply(`${i18n.t(ctx, 'renewed', { title, until })}\n${chargeLine}`)
      }
      try {
        const link = await inviteLink(ctx.api, chatId)
        await ctx.reply(`${i18n.t(ctx, 'paid', { until })}\n${chargeLine}`, {
          reply_markup: new InlineKeyboard().url(i18n.t(ctx, 'joinButton'), link),
        })
      } catch (err) {
        logger.warn(`为群 ${chatId} 创建入群链接失败`, err)
        await ctx.reply(`${i18n.t(ctx, 'noInvite', { title })}\n${chargeLine}`)
      }
    })

    /* ---------------- 入群申请 ---------------- */

    composer.on('chat_join_request', async (ctx, next) => {
      const req = ctx.chatJoinRequest
      const member = await getMember(req.chat.id, req.from.id)
      if (isActive(member)) {
        await ctx.api.approveChatJoinRequest(req.chat.id, req.from.id)
        return
      }
      // 不是从付费链接来的申请交给管理员处理
      if (req.invite_link?.name !== INVITE_NAME) return next()
      await ctx.api.declineChatJoinRequest(req.chat.id, req.from.id)
      const cfg = await offerOf(req.chat.id)
      if (!cfg) return
      const locale = req.from.language_code ?? (await i18n.chatLocale(req.chat.id))
      await ctx.api
        .sendMessage(req.user_chat_id, i18n.t(locale, 'declined', { title: cfg.title || req.chat.title }), {
          reply_markup: new InlineKeyboard().url(
            i18n.t(locale, 'linkButton'),
            startLink(ctx.me.username ?? '', req.chat.id),
          ),
        })
        .catch(() => {})
    })

    /* ---------------- 到期 ---------------- */

    schedule.handle<{ chatId: number; userId: number }>('expire', async ({ api }, { chatId, userId }) => {
      const m = await getMember(chatId, userId)
      if (m?.status !== 'active' || m.expires_at === null) return
      const { graceHours } = await config.get(chatId)
      if (m.expires_at + graceHours * 3_600_000 > now()) return // 已经续费
      await db
        .updateTable('paid_group_members')
        .set({ status: 'expired', job_id: null, updated_at: now() })
        .where('bot_id', '=', botId)
        .where('chat_id', '=', chatId)
        .where('user_id', '=', userId)
        .execute()
      if (!(await isEnabled(chatId))) return // 管理员停用了插件：只记录，不移出
      await removeFromGroup(api, chatId, userId)
      const me = await api.getMe().catch(() => undefined)
      const locale = await i18n.chatLocale(chatId)
      await send
        .message(userId, i18n.t(locale, 'expired', { title: m.chat_title }), {
          reply_markup: me?.username
            ? new InlineKeyboard().url(i18n.t(locale, 'renewButton'), startLink(me.username, chatId))
            : undefined,
        })
        .catch(() => {})
    })

    /* ---------------- 用户：我的订阅、取消自动续费 ---------------- */

    command('mysubs', { description: '查看我的付费群' }, async (ctx) => {
      if (ctx.chat.type !== 'private') return
      const rows = await db
        .selectFrom('paid_group_members')
        .selectAll()
        .where('bot_id', '=', botId)
        .where('user_id', '=', ctx.from?.id ?? 0)
        .where('status', '=', 'active')
        .execute()
      if (rows.length === 0) return ctx.reply(i18n.t(ctx, 'mySubsEmpty'))
      const lines = [i18n.t(ctx, 'mySubs')]
      const keyboard = new InlineKeyboard()
      for (const m of rows) {
        lines.push(
          i18n.t(ctx, 'mySubsItem', {
            title: m.chat_title,
            mode: modeText(ctx, m.mode),
            until: await untilText(ctx, m.chat_id, m.expires_at),
            canceled: m.canceled ? i18n.t(ctx, 'mySubsCanceled') : '',
          }),
        )
        if (m.mode === 'monthly' && !m.canceled) {
          keyboard
            .text(i18n.t(ctx, 'cancelButton', { title: m.chat_title }), `pgc:${encodeStart(m.chat_id)}`)
            .row()
        }
      }
      return ctx.reply(lines.join('\n'), { reply_markup: keyboard })
    })

    composer.callbackQuery(/^pgc:(pay_m?\d+)$/, async (ctx) => {
      const chatId = decodeStart(ctx.match[1] as string)
      const m = chatId === undefined ? undefined : await getMember(chatId, ctx.from.id)
      if (m?.status !== 'active' || m.mode !== 'monthly') {
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'cancelFailed') })
      }
      try {
        await ctx.api.editUserStarSubscription(ctx.from.id, m.charge_id, true)
      } catch (err) {
        logger.warn('取消订阅失败', err)
        return ctx.answerCallbackQuery({ text: i18n.t(ctx, 'cancelFailed'), show_alert: true })
      }
      await db
        .updateTable('paid_group_members')
        .set({ canceled: 1, updated_at: now() })
        .where('bot_id', '=', botId)
        .where('chat_id', '=', m.chat_id)
        .where('user_id', '=', m.user_id)
        .execute()
      await ctx.answerCallbackQuery({ text: i18n.t(ctx, 'cancelDone'), show_alert: true })
    })

    /* ---------------- 超管：退款 ---------------- */

    command(
      'refund',
      { description: '退还一笔 Stars 付款并取消入群资格', role: 'superuser' },
      async (ctx) => {
        const chargeId = ctx.match.trim()
        if (!chargeId) return ctx.reply(i18n.t(ctx, 'refundUsage'))
        const payment = await db
          .selectFrom('paid_group_payments')
          .selectAll()
          .where('bot_id', '=', botId)
          .where('charge_id', '=', chargeId)
          .where('refunded', '=', 0)
          .executeTakeFirst()
        if (!payment) return ctx.reply(i18n.t(ctx, 'refundNotFound'))
        const userId = Number(payment.user_id)
        const chatId = Number(payment.chat_id)
        try {
          await ctx.api.refundStarPayment(userId, chargeId)
        } catch (err) {
          const message = err instanceof GrammyError ? err.description : String(err)
          return ctx.reply(i18n.t(ctx, 'refundFailed', { error: message }))
        }
        await db
          .updateTable('paid_group_payments')
          .set({ refunded: 1 })
          .where('charge_id', '=', chargeId)
          .execute()
        const m = await getMember(chatId, userId)
        if (m && m.charge_id === chargeId) {
          if (m.job_id) await schedule.cancel(m.job_id).catch(() => {})
          await db
            .updateTable('paid_group_members')
            .set({ status: 'refunded', job_id: null, updated_at: now() })
            .where('bot_id', '=', botId)
            .where('chat_id', '=', chatId)
            .where('user_id', '=', userId)
            .execute()
          await removeFromGroup(ctx.api, chatId, userId)
          const locale = await i18n.chatLocale(chatId)
          await send.message(userId, i18n.t(locale, 'refundedUser', { title: m.chat_title })).catch(() => {})
        }
        logger.info(`超管 ${ctx.from?.id} 退款 ${chargeId}（用户 ${userId}，${payment.amount} ⭐）`)
        return ctx.reply(i18n.t(ctx, 'refundDone', { amount: payment.amount }))
      },
    )
  },
})
