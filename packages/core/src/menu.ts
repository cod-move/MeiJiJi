/**
 * 按钮菜单：用户尽量点按钮完成操作，不用记命令。
 *
 * - 私聊 /start：主菜单（把 Bot 加到群或频道、我管理的群、网页后台、帮助）
 * - 我管理的群 → 群卡片：当前套餐和到期时间、打开这个群的网页后台、套餐和续费
 * - 群里 /plan，或者 Bot 刚被拉进群时：套餐状态、免费试用、设置按钮
 * - 群主申请开通套餐 → 平台超管在私聊里点一下按钮就能开通
 * - 订阅快到期、已经到期时在群里提醒
 */
import {
  displayName,
  formatZonedTime,
  InlineKeyboard,
  isValidTimeZone,
  type MeijijiContext,
  type Scheduler,
} from '@meijiji/sdk'
import { type Api, Composer } from 'grammy'
import type { AdminUser } from './admin/auth.ts'
import type { ChatRegistry } from './admin/chats.ts'
import type { Translate } from './i18n.ts'
import type { CoreLogger } from './logger.ts'
import { RoleResolver } from './roles.ts'
import { type ChatPlan, type Plan, SAAS_REMIND_MS, type SaasService } from './saas.ts'

export interface MenuDeps {
  botId: string
  tr(ctx: MeijijiContext): Translate
  /** 平台默认语言（定时提醒没有 ctx 时用） */
  t: Translate
  saas: SaasService
  roles: RoleResolver
  chats?: ChatRegistry
  admin?: { loginUrl(user: AdminUser, next?: string): Promise<string> }
  /** 插件的名字，用来显示套餐包含的功能 */
  pluginNames: ReadonlyMap<string, string>
  logger: CoreLogger
  clock: () => number
}

/** 回调数据前缀 */
const P = 'mj:'
const MAX_CHATS = 30

export function createMenu(deps: MenuDeps) {
  const { botId, tr, saas, roles, chats } = deps
  const composer = new Composer<MeijijiContext>()
  /** 放在所有插件后面：插件（例如客服插件）自己处理了 /start 时就不显示主菜单 */
  const fallback = new Composer<MeijijiContext>()

  const timezone = async () => {
    const tz = (await saas.settings()).timezone
    return isValidTimeZone(tz) ? tz : 'UTC'
  }
  const date = async (ms: number) => formatZonedTime(ms, await timezone()).slice(0, 16)

  /** 套餐状态的一行文字 */
  const planLine = async (t: Translate, current: ChatPlan): Promise<string> => {
    if (!current.enabled) return ''
    if (current.source === 'subscription' && current.plan && current.subscription) {
      const until = current.subscription.expiresAt
      return t('plan.current', {
        plan: current.plan.name,
        until: until === null ? t('plan.forever') : await date(until),
        trial: current.subscription.source === 'trial' ? t('plan.trialTag') : '',
      })
    }
    const expired = current.subscription ? t('plan.expiredTag') : ''
    if (current.source === 'free' && current.plan) return t('plan.free', { plan: current.plan.name, expired })
    return t('plan.none', { expired })
  }

  const pluginSummary = (t: Translate, plan: Plan) =>
    plan.plugins === 'all'
      ? t('plan.allPlugins')
      : plan.plugins.map((id) => deps.pluginNames.get(id) ?? id).join('、') || t('plan.noPlugins')

  const planText = (t: Translate, plan: Plan) =>
    [
      `📦 ${plan.name}${plan.price ? ` · ${plan.price}` : ''}`,
      t('plan.days', { days: plan.days }),
      plan.description,
      t('plan.includes', { plugins: pluginSummary(t, plan) }),
    ]
      .filter(Boolean)
      .join('\n')

  const isCreator = async (api: Api, chatId: number, userId: number) => {
    const role = await roles.memberRole(botId, api, chatId, userId)
    return RoleResolver.atLeast(role, 'creator')
  }
  const isAdmin = async (api: Api, chatId: number, userId: number) => {
    const role = await roles.memberRole(botId, api, chatId, userId)
    return RoleResolver.atLeast(role, 'admin')
  }

  const chatTitle = async (chatId: number) => (await chats?.get(botId, chatId))?.title ?? String(chatId)

  /* ---------------- 视图 ---------------- */

  const homeView = async (ctx: MeijijiContext) => {
    const t = tr(ctx)
    const username = ctx.me.username
    const keyboard = new InlineKeyboard()
      .url(
        t('menu.addGroup'),
        `https://t.me/${username}?startgroup=true&admin=delete_messages+restrict_members+invite_users+pin_messages`,
      )
      .row()
      .url(
        t('menu.addChannel'),
        `https://t.me/${username}?startchannel=true&admin=post_messages+edit_messages+delete_messages`,
      )
      .row()
    if (chats) keyboard.text(t('menu.myChats'), `${P}chats`)
    if (deps.admin) keyboard.text(t('menu.web'), `${P}web`)
    keyboard.row()
    if ((await saas.settings()).enabled) keyboard.text(t('menu.plans'), `${P}plans:0`)
    keyboard.text(t('menu.help'), `${P}help`)
    const site = ctx.me.first_name
    return { text: t('menu.home', { name: site }), keyboard }
  }

  const chatsView = async (ctx: MeijijiContext) => {
    const t = tr(ctx)
    const keyboard = new InlineKeyboard()
    const ids = ctx.from && chats ? await chats.candidatesFor(botId, ctx.from.id) : []
    const known = []
    for (const id of ids.slice(0, MAX_CHATS)) {
      const chat = await chats?.get(botId, id)
      if (chat) known.push(chat)
    }
    known.sort((a, b) => a.title.localeCompare(b.title))
    for (const chat of known) {
      keyboard.text(`${chat.type === 'channel' ? '📢' : '👥'} ${chat.title}`, `${P}c:${chat.id}`).row()
    }
    keyboard.text(t('menu.back'), `${P}home`)
    return { text: known.length ? t('menu.chatsTitle') : t('menu.chatsEmpty'), keyboard }
  }

  const chatView = async (ctx: MeijijiContext, chatId: number) => {
    const t = tr(ctx)
    const chat = await chats?.get(botId, chatId)
    const current = await saas.chatPlan(botId, chatId)
    const lines = [`${chat?.type === 'channel' ? '📢' : '👥'} ${chat?.title ?? chatId}`]
    const plan = await planLine(t, current)
    if (plan) lines.push(plan)
    const keyboard = new InlineKeyboard()
    if (deps.admin) keyboard.text(t('menu.webChat'), `${P}web:${chatId}`).row()
    if (current.enabled) keyboard.text(t('menu.plans'), `${P}plans:${chatId}`).row()
    keyboard.text(t('menu.back'), `${P}chats`)
    return { text: lines.join('\n'), keyboard }
  }

  /** 套餐列表；chatId 为 0 时只是介绍，不能申请 */
  const plansView = async (ctx: MeijijiContext, chatId: number) => {
    const t = tr(ctx)
    const settings = await saas.settings()
    const plans = await saas.plans()
    const lines: string[] = []
    if (chatId) {
      lines.push(`👥 ${await chatTitle(chatId)}`)
      const line = await planLine(t, await saas.chatPlan(botId, chatId))
      if (line) lines.push(line)
      lines.push('')
    }
    const offered = plans.filter((p) => p.id !== settings.freePlan)
    if (offered.length === 0) lines.push(t('plan.noneOffered'))
    for (const plan of plans)
      lines.push(planText(t, plan) + (plan.id === settings.freePlan ? `\n${t('plan.freeTag')}` : ''), '')
    if (settings.contact) lines.push(t('plan.contact', { contact: settings.contact }))

    const keyboard = new InlineKeyboard()
    if (chatId) {
      if (await saas.trialAvailable(botId, chatId)) {
        keyboard.text(t('plan.trialButton', { days: settings.trialDays }), `${P}trial:${chatId}`).row()
      }
      for (const plan of offered)
        keyboard.text(t('plan.requestButton', { plan: plan.name }), `${P}req:${chatId}:${plan.id}`).row()
    }
    if (ctx.chat?.type === 'private') keyboard.text(t('menu.back'), chatId ? `${P}c:${chatId}` : `${P}home`)
    return { text: lines.join('\n').trim(), keyboard }
  }

  /** 群里的介绍和套餐状态 */
  const groupView = async (ctx: MeijijiContext, chatId: number, intro: boolean) => {
    const t = tr(ctx)
    const current = await saas.chatPlan(botId, chatId)
    const lines = [intro ? t('menu.groupIntro') : t('menu.groupTitle')]
    const plan = await planLine(t, current)
    if (plan) lines.push('', plan)
    const keyboard = new InlineKeyboard().text(t('menu.settings'), `${P}settings`)
    if (current.enabled) {
      keyboard.text(t('menu.plans'), `${P}plans:${chatId}`)
      if (await saas.trialAvailable(botId, chatId))
        keyboard
          .row()
          .text(t('plan.trialButton', { days: (await saas.settings()).trialDays }), `${P}trial:${chatId}`)
    }
    if (deps.admin) keyboard.row().url(t('menu.web'), `https://t.me/${ctx.me.username}?start=admin`)
    return { text: lines.join('\n'), keyboard }
  }

  const show = async (ctx: MeijijiContext, view: { text: string; keyboard: InlineKeyboard }) => {
    if (ctx.callbackQuery?.message) {
      await ctx.editMessageText(view.text, { reply_markup: view.keyboard }).catch(() => {})
    } else {
      await ctx.reply(view.text, { reply_markup: view.keyboard })
    }
  }

  /* ---------------- 入口 ---------------- */

  fallback.command('start', async (ctx, next) => {
    const payload = ctx.match.trim()
    if (ctx.chat.type === 'private') {
      const plan = /^plan_(-?\d+)$/.exec(payload)
      if (plan) return show(ctx, await plansView(ctx, Number(plan[1])))
      if (payload) return next()
      return show(ctx, await homeView(ctx))
    }
    if (ctx.chat.type === 'group' || ctx.chat.type === 'supergroup')
      return show(ctx, await groupView(ctx, ctx.chat.id, true))
    return next()
  })

  composer.command('menu', async (ctx) => {
    if (ctx.chat.type === 'private') return show(ctx, await homeView(ctx))
    return show(ctx, await groupView(ctx, ctx.chat.id, false))
  })

  composer.command('plan', async (ctx) => {
    if (ctx.chat.type === 'private') return show(ctx, await plansView(ctx, 0))
    return show(ctx, await groupView(ctx, ctx.chat.id, false))
  })

  // Bot 被拉进群：发一条带按钮的介绍
  composer.on('my_chat_member', async (ctx, next) => {
    const update = ctx.myChatMember
    const joined =
      (update.old_chat_member.status === 'left' || update.old_chat_member.status === 'kicked') &&
      update.new_chat_member.status !== 'left' &&
      update.new_chat_member.status !== 'kicked'
    if (joined && (update.chat.type === 'group' || update.chat.type === 'supergroup')) {
      const view = await groupView(ctx, update.chat.id, true)
      await ctx.api.sendMessage(update.chat.id, view.text, { reply_markup: view.keyboard }).catch((err) => {
        deps.logger.debug('发送入群介绍失败', err)
      })
    }
    await next()
  })

  /* ---------------- 按钮 ---------------- */

  composer.callbackQuery(/^mj:(home|chats|help|web|settings)$/, async (ctx) => {
    const t = tr(ctx)
    const action = ctx.match[1]
    if (action === 'home') await show(ctx, await homeView(ctx))
    else if (action === 'chats') await show(ctx, await chatsView(ctx))
    else if (action === 'help') {
      await show(ctx, {
        text: t('menu.helpText'),
        keyboard: new InlineKeyboard().text(t('menu.back'), `${P}home`),
      })
    } else if (action === 'web') {
      await sendLogin(ctx)
    } else if (action === 'settings') {
      // 群里的“设置”按钮：打开 /settings 菜单（需要管理员）
      if (!(await ctx.meijiji.hasRole('admin')))
        return ctx.answerCallbackQuery({ text: t('settings.adminOnly'), show_alert: true })
      await ctx.answerCallbackQuery()
      return openSettings(ctx)
    }
    return ctx.answerCallbackQuery()
  })

  /** 私聊发一个网页后台的登录按钮；chatId 指定时登录后直接打开这个群 */
  const sendLogin = async (ctx: MeijijiContext, chatId?: number) => {
    if (!deps.admin || !ctx.from) return
    const t = tr(ctx)
    const next = chatId ? `/b/${encodeURIComponent(botId)}/s/${chatId}` : undefined
    const url = await deps.admin.loginUrl({ id: ctx.from.id, name: displayName(ctx.from) }, next)
    await ctx.reply(t('menu.webLink', { url }), {
      link_preview_options: { is_disabled: true },
      // Telegram 的按钮只接受公网 https 链接；本地调试时只发文字链接
      ...(url.startsWith('https://') ? { reply_markup: new InlineKeyboard().url(t('admin.open'), url) } : {}),
    })
  }

  let openSettings: (ctx: MeijijiContext) => Promise<unknown> = async () => {}

  composer.callbackQuery(/^mj:(c|web|plans|trial):(-?\d+)$/, async (ctx) => {
    const t = tr(ctx)
    const [, action, idText] = ctx.match
    const chatId = Number(idText)
    // 私聊里看某个群的信息，需要是这个群的管理员（超管除外）
    if (chatId !== 0 && ctx.chat?.type === 'private' && !roles.isSuperuser(ctx.from.id)) {
      if (!(await isAdmin(ctx.api, chatId, ctx.from.id).catch(() => false)))
        return ctx.answerCallbackQuery({ text: t('menu.notAdmin'), show_alert: true })
    }
    if (action === 'c') await show(ctx, await chatView(ctx, chatId))
    else if (action === 'web') await sendLogin(ctx, chatId)
    else if (action === 'plans') {
      const view = await plansView(ctx, chatId)
      // 在群里点“套餐”：另发一条，不覆盖原来的消息
      if (ctx.chat?.type === 'private') await show(ctx, view)
      else await ctx.reply(view.text, { reply_markup: view.keyboard })
    } else if (action === 'trial') {
      if (!(await isCreator(ctx.api, chatId, ctx.from.id).catch(() => false)))
        return ctx.answerCallbackQuery({ text: t('plan.creatorOnly'), show_alert: true })
      const sub = await saas.startTrial(botId, chatId, { id: ctx.from.id, name: displayName(ctx.from) })
      if (!sub) return ctx.answerCallbackQuery({ text: t('plan.trialUsed'), show_alert: true })
      const plan = await saas.plan(sub.planId)
      const text = t('plan.trialStarted', {
        plan: plan?.name ?? sub.planId,
        until: sub.expiresAt === null ? t('plan.forever') : await date(sub.expiresAt),
      })
      await ctx.answerCallbackQuery({ text })
      await ctx.api.sendMessage(chatId, text).catch(() => {})
      return
    }
    return ctx.answerCallbackQuery()
  })

  // 群主申请开通套餐：通知所有平台超管
  composer.callbackQuery(/^mj:req:(-?\d+):([a-z][a-z0-9-]{0,31})$/, async (ctx) => {
    const t = tr(ctx)
    const chatId = Number(ctx.match[1])
    const plan = await saas.plan(ctx.match[2])
    if (!plan) return ctx.answerCallbackQuery({ text: t('plan.gone'), show_alert: true })
    if (!(await isCreator(ctx.api, chatId, ctx.from.id).catch(() => false)))
      return ctx.answerCallbackQuery({ text: t('plan.creatorOnly'), show_alert: true })
    const title = await chatTitle(chatId)
    const who = displayName(ctx.from)
    let notified = 0
    for (const id of roles.superuserIds()) {
      const text = deps.t('plan.requestNotice', {
        chat: title,
        chatId,
        user: who,
        userId: ctx.from.id,
        plan: plan.name,
      })
      const keyboard = new InlineKeyboard()
        .text(deps.t('plan.grantButton', { days: plan.days }), `${P}grant:${chatId}:${plan.id}:${plan.days}`)
        .row()
        .text(deps.t('plan.grantForever'), `${P}grant:${chatId}:${plan.id}:0`)
      try {
        await ctx.api.sendMessage(id, text, { reply_markup: keyboard })
        notified++
      } catch (err) {
        deps.logger.warn(`通知超管 ${id} 失败（超管需要先私聊过 Bot）`, err)
      }
    }
    const settings = await saas.settings()
    const reply = notified
      ? t('plan.requested')
      : t('plan.requestFailed', { contact: settings.contact || '-' })
    return ctx.answerCallbackQuery({ text: reply, show_alert: true })
  })

  // 超管在私聊里点“开通”
  composer.callbackQuery(/^mj:grant:(-?\d+):([a-z][a-z0-9-]{0,31}):(\d+)$/, async (ctx) => {
    const t = tr(ctx)
    if (!roles.isSuperuser(ctx.from.id))
      return ctx.answerCallbackQuery({ text: t('menu.notAdmin'), show_alert: true })
    const chatId = Number(ctx.match[1])
    const days = Number(ctx.match[3])
    let sub: Awaited<ReturnType<SaasService['grant']>>
    try {
      sub = await saas.grant(botId, chatId, ctx.match[2] as string, days || null, {
        id: ctx.from.id,
        name: displayName(ctx.from),
      })
    } catch (err) {
      return ctx.answerCallbackQuery({ text: (err as Error).message, show_alert: true })
    }
    const plan = await saas.plan(sub.planId)
    const until = sub.expiresAt === null ? deps.t('plan.forever') : await date(sub.expiresAt)
    const done = t('plan.granted', { chat: await chatTitle(chatId), plan: plan?.name ?? sub.planId, until })
    await ctx.answerCallbackQuery({ text: done })
    await ctx.editMessageText(done).catch(() => {})
    await ctx.api
      .sendMessage(chatId, deps.t('plan.activated', { plan: plan?.name ?? sub.planId, until }))
      .catch(() => {})
  })

  /* ---------------- 到期提醒 ---------------- */

  /** 检查快到期和已到期的订阅，在群里提醒；每小时执行一次 */
  const remind = async (api: Api, username: string) => {
    const settings = await saas.settings()
    if (!settings.enabled) return
    const t = deps.t
    const now = deps.clock()
    for (const { chatId, subscription: sub } of await saas.listSubscriptions(botId)) {
      if (sub.expiresAt === null) continue
      const plan = (await saas.plan(sub.planId))?.name ?? sub.planId
      const keyboard = new InlineKeyboard().url(
        t('plan.renewButton'),
        `https://t.me/${username}?start=plan_${chatId}`,
      )
      try {
        if (sub.expiresAt <= now && !sub.expiredNotified) {
          await api.sendMessage(chatId, t('plan.expiredNotice', { plan }), { reply_markup: keyboard })
          await saas.mark(botId, chatId, 'expiredNotified')
        } else if (sub.expiresAt > now && sub.expiresAt - now <= SAAS_REMIND_MS && !sub.reminded) {
          await api.sendMessage(chatId, t('plan.remindNotice', { plan, until: await date(sub.expiresAt) }), {
            reply_markup: keyboard,
          })
          await saas.mark(botId, chatId, 'reminded')
        }
      } catch (err) {
        deps.logger.debug(`发送套餐提醒失败 chat=${chatId}`, err)
      }
    }
  }

  return {
    composer,
    fallback,
    /** 设置菜单的打开函数（由 builtin 提供） */
    setSettingsOpener(fn: (ctx: MeijijiContext) => Promise<unknown>) {
      openSettings = fn
    },
    /** 每小时检查一次到期 */
    scheduleReminders(scheduler: Scheduler, api: Api, username: () => string) {
      scheduler.cron('0 * * * *', () => remind(api, username()))
    },
    remind,
  }
}
