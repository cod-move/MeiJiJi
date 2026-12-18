import {
  type AiService,
  type AnyPlugin,
  ConfigValidationError,
  DataViewError,
  type HttpMethod,
  MEDIA_TYPES,
  type MediaType,
} from '@meijiji/sdk'
import { InputFile } from 'grammy'
import type { AuditLog } from '../audit.ts'
import type { BotInstance } from '../bot-instance.ts'
import type { ConfigService } from '../config.ts'
import type { HttpRouter } from '../http.ts'
import type { CoreLogger } from '../logger.ts'
import { type MarketSearchResult, PLUGIN_KEYWORD, type PluginPackage, searchPlugins } from '../marketplace.ts'
import type { PluginStateService } from '../plugin-state.ts'
import { RoleResolver } from '../roles.ts'
import { type ChatPlan, planIncludes, type SaasService } from '../saas.ts'
import { describeObject, describeSchema, formFields } from '../schema.ts'
import type { AdminAuth, AdminUser } from './auth.ts'
import type { ChatRegistry, KnownChat } from './chats.ts'
import type { SiteSettings } from './site.ts'
import { staticHandler } from './static.ts'

export interface AdminApiDeps {
  router: HttpRouter
  bots: readonly BotInstance[]
  plugins: readonly AnyPlugin[]
  config: ConfigService
  pluginState: PluginStateService
  audit: AuditLog
  roles: RoleResolver
  chats: ChatRegistry
  auth: AdminAuth
  /** 平台名称等显示设置 */
  site: SiteSettings
  publicUrl: string
  /** Telegram 登录按钮用哪个 Bot；undefined 表示不提供登录按钮 */
  widgetBot?: BotInstance
  /** 后台页面的目录；不填时访问 /admin/ 会提示先构建 */
  staticDir?: string
  ai: AiService
  webhook: boolean
  startedAt(): number | undefined
  logger: CoreLogger
  /** 插件市场：哪些插件来自 npm、到哪个 registry 搜索 */
  market?: AdminMarketOptions
  /** 套餐和订阅 */
  saas: SaasService
}

export interface AdminMarketOptions {
  /** 插件 ID → npm 包（从 plugins.json 加载的插件） */
  packages?: Record<string, PluginPackage>
  /** npm registry 地址，默认 https://registry.npmjs.org */
  registry?: string
  /** 是否允许在后台搜索 npm（服务器要能访问 registry），默认 true */
  search?: boolean
  /** 测试时注入 */
  fetch?: (
    url: string,
    init?: { signal?: AbortSignal; headers?: Record<string, string> },
  ) => Promise<Response>
}

const MARKET_CACHE_MS = 5 * 60_000

const OWNER = 'Web 后台'

/** 后台上传图片、视频的大小上限（Telegram 允许 Bot 上传 50 MB，这里保守一些） */
export const MEDIA_MAX_BYTES = 20 * 1024 * 1024
/** 后台预览媒体的大小上限（Bot API 只能下载 20 MB 以内的文件） */
const PREVIEW_MAX_BYTES = 20 * 1024 * 1024

const BASE = '/admin/api'

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code)
  }
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store', ...headers } })

interface Call {
  req: Request
  params: Record<string, string>
  user: AdminUser
  superuser: boolean
}

/** Bot 的公开信息；还没有 getMe 时只有 ID */
function botInfo(bot: BotInstance) {
  try {
    const info = bot.bot.botInfo
    return { id: bot.id, userId: info.id, username: info.username, name: info.first_name }
  } catch {
    return { id: bot.id, userId: undefined, username: undefined, name: bot.id }
  }
}

/** 发送媒体后返回的消息里取出 file_id 和实际类型 */
function fileIdOf(message: Record<string, unknown>): { type: MediaType; file: string } | null {
  const photo = message.photo as Array<{ file_id: string }> | undefined
  if (photo?.length) return { type: 'photo', file: (photo.at(-1) as { file_id: string }).file_id }
  for (const type of ['animation', 'video', 'document'] as const) {
    const media = message[type] as { file_id?: string } | undefined
    if (media?.file_id) return { type, file: media.file_id }
  }
  return null
}

/** 注册 Web 后台的接口（/admin/api/...）和页面（/admin/...） */
export function registerAdminApi(deps: AdminApiDeps): void {
  const { router, bots, plugins, config, pluginState, audit, roles, chats, auth, site, logger, saas } = deps
  const publicOrigin = new URL(deps.publicUrl).origin

  const readBody = async (req: Request): Promise<Record<string, unknown>> => {
    try {
      const body = await req.json()
      if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>
    } catch {}
    throw new ApiError(400, 'bad_request')
  }

  /**
   * 修改类请求必须是 JSON，并且来自后台自己的页面：浏览器跨站发 JSON 请求需要预检，
   * 再加上 SameSite=Strict 的 Cookie 和 Origin 检查，可以防止跨站请求伪造。
   */
  const checkWrite = (req: Request) => {
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      throw new ApiError(415, 'json_required')
    }
    const origin = req.headers.get('origin')
    if (origin && origin !== publicOrigin) throw new ApiError(403, 'bad_origin')
  }

  const handle =
    (method: HttpMethod, fn: (req: Request, params: Record<string, string>) => Promise<Response>) =>
    async (req: Request, params: Record<string, string>) => {
      try {
        if (method !== 'GET') checkWrite(req)
        return await fn(req, params)
      } catch (err) {
        if (err instanceof ApiError) return json({ ok: false, error: err.code, ...err.extra }, err.status)
        throw err
      }
    }

  const open = (method: HttpMethod, path: string, fn: (req: Request) => Promise<Response>) =>
    router.add(method, BASE + path, handle(method, fn), OWNER)

  const authed = (method: HttpMethod, path: string, fn: (call: Call) => Promise<Response>) =>
    router.add(
      method,
      BASE + path,
      handle(method, async (req, params) => {
        const user = await auth.getSession(req)
        if (!user) throw new ApiError(401, 'unauthorized')
        return fn({ req, params, user, superuser: roles.isSuperuser(user.id) })
      }),
      OWNER,
    )

  const findBot = (id: string | undefined) => {
    const bot = bots.find((b) => b.id === id)
    if (!bot) throw new ApiError(404, 'bot_not_found')
    return bot
  }

  const findPlugin = (id: string | undefined) => {
    const plugin = plugins.find((p) => p.id === id)
    if (!plugin) throw new ApiError(404, 'plugin_not_found')
    return plugin
  }

  const requireSuperuser = (call: Call) => {
    if (!call.superuser) throw new ApiError(403, 'forbidden')
  }

  /** 用户是不是这个群的管理员（实时确认，并顺便更新候选名单） */
  const isChatAdmin = async (bot: BotInstance, chatId: number, userId: number) => {
    const role = await roles.memberRole(bot.id, bot.bot.api, chatId, userId)
    const ok = RoleResolver.atLeast(role, 'admin')
    await chats.noteAdmin(bot.id, chatId, userId, ok)
    return ok
  }

  /** 解析 scope：global（全局配置，只有超管）或者群 ID（超管或该群管理员） */
  const resolveScope = async (call: Call, bot: BotInstance): Promise<KnownChat | null> => {
    const scope = call.params.scope
    if (scope === 'global') {
      requireSuperuser(call)
      return null
    }
    const chatId = Number(scope)
    const chat = Number.isSafeInteger(chatId) ? await chats.get(bot.id, chatId) : undefined
    if (!chat) throw new ApiError(404, 'chat_not_found')
    if (!call.superuser && !(await isChatAdmin(bot, chat.id, call.user.id)))
      throw new ApiError(403, 'forbidden')
    return chat
  }

  const configView = async (bot: BotInstance, plugin: AnyPlugin, chat: KnownChat | null) => {
    const props = describeSchema(plugin)
    const chatId = chat?.id ?? null
    const stored = await config.stored(bot.id, plugin, chatId)
    return {
      fields: formFields(props),
      values: await config.resolve(bot.id, plugin, chatId),
      /** 这一层改过的配置项 */
      overridden: Object.keys(stored).filter((k) => Object.hasOwn(props, k)),
      /** 恢复默认后的值：群里是全局配置，全局是插件的默认值 */
      inherited: chat ? await config.resolve(bot.id, plugin, null) : (plugin.config?.parse({}) ?? {}),
    }
  }

  const sessionUser = (user: AdminUser) => ({ ...user, superuser: roles.isSuperuser(user.id) })

  /* ---------------- 登录 ---------------- */

  open('GET', '/session', async (req) => {
    const user = await auth.getSession(req)
    const widget = deps.widgetBot ? botInfo(deps.widgetBot) : undefined
    return json({
      user: user ? sessionUser(user) : null,
      // 登录前也要显示平台名称，所以放在公开的接口里
      site: await site.get(),
      saas: { enabled: (await saas.settings()).enabled },
      login: {
        widget:
          widget?.userId && widget.username ? { botId: widget.userId, username: widget.username } : null,
        bots: bots.map((b) => botInfo(b).username).filter(Boolean),
      },
    })
  })

  const loggedIn = async (user: AdminUser, via: string) => {
    logger.info(`后台登录：${user.name}（${user.id}），方式：${via}`)
    return json({ ok: true, user: sessionUser(user) }, 200, { 'set-cookie': await auth.createSession(user) })
  }

  open('POST', '/login/token', async (req) => {
    const body = await readBody(req)
    const user = await auth.consumeLoginToken(typeof body.token === 'string' ? body.token : '')
    if (!user) throw new ApiError(400, 'invalid_token')
    return loggedIn(user, '登录链接')
  })

  open('POST', '/login/widget', async (req) => {
    if (!deps.widgetBot) throw new ApiError(404, 'widget_disabled')
    const user = await auth.verifyWidget(await readBody(req), deps.widgetBot.bot.token)
    if (!user) throw new ApiError(400, 'invalid_login')
    return loggedIn(user, 'Telegram 登录按钮')
  })

  open('POST', '/logout', async (req) =>
    json({ ok: true }, 200, { 'set-cookie': await auth.destroySession(req) }),
  )

  /* ---------------- 平台设置（超管） ---------------- */

  authed('PUT', '/site', async (call) => {
    requireSuperuser(call)
    const body = await readBody(call.req)
    if (typeof body.name !== 'string') throw new ApiError(400, 'bad_request')
    try {
      const info = await site.setName(body.name)
      logger.info(`平台名称改为“${info.name}”，操作人：${call.user.name}（${call.user.id}）`)
      return json({ site: info })
    } catch (err) {
      if (err instanceof RangeError) throw new ApiError(400, 'invalid_name', { message: err.message })
      throw err
    }
  })

  /* ---------------- Bot 和群 ---------------- */

  authed('GET', '/bots', async () => json({ bots: bots.map(botInfo) }))

  authed('GET', '/bots/:bot/overview', async (call) => {
    requireSuperuser(call)
    const bot = findBot(call.params.bot)
    return json({
      bot: botInfo(bot),
      mode: deps.webhook ? 'webhook' : 'polling',
      startedAt: deps.startedAt() ?? null,
      chats: (await chats.list(bot.id)).length,
      plugins: plugins.map((p) => ({ id: p.id, name: p.name ?? p.id, version: p.version })),
      ai: { available: deps.ai.available, model: deps.ai.available ? deps.ai.model : null },
    })
  })

  authed('GET', '/bots/:bot/chats', async (call) => {
    const bot = findBot(call.params.bot)
    if (call.superuser) return json({ chats: await chats.list(bot.id) })
    const found: KnownChat[] = []
    for (const chatId of await chats.candidatesFor(bot.id, call.user.id)) {
      const chat = await chats.get(bot.id, chatId)
      if (chat && (await isChatAdmin(bot, chatId, call.user.id))) found.push(chat)
    }
    return json({ chats: found.sort((a, b) => a.title.localeCompare(b.title)) })
  })

  /* ---------------- 插件列表和插件市场（只读，安装用命令行） ---------------- */

  authed('GET', '/plugins', async (call) => {
    requireSuperuser(call)
    const packages = deps.market?.packages ?? {}
    return json({
      plugins: plugins.map((p) => ({
        id: p.id,
        name: p.name ?? p.id,
        version: p.version,
        description: p.description ?? '',
        scope: p.scope ?? null,
        package: packages[p.id]?.name ?? null,
      })),
      search: deps.market?.search !== false,
      keyword: PLUGIN_KEYWORD,
    })
  })

  const marketCache = new Map<string, { at: number; result: MarketSearchResult }>()
  authed('GET', '/market', async (call) => {
    requireSuperuser(call)
    if (deps.market?.search === false) throw new ApiError(403, 'market_disabled')
    const url = new URL(call.req.url)
    const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100)
    const from = Math.min(Math.max(Number(url.searchParams.get('from')) || 0, 0), 1000)
    const key = `${query}|${from}`
    const now = Date.now()
    let cached = marketCache.get(key)
    if (!cached || now - cached.at > MARKET_CACHE_MS) {
      try {
        const result = await searchPlugins({
          query,
          from,
          size: 20,
          registry: deps.market?.registry,
          fetch: deps.market?.fetch,
        })
        cached = { at: now, result }
      } catch (err) {
        logger.warn('搜索 npm 插件失败', err)
        throw new ApiError(502, 'market_unavailable')
      }
      if (marketCache.size > 200) marketCache.clear()
      marketCache.set(key, cached)
    }
    const installed = new Set(Object.values(deps.market?.packages ?? {}).map((p) => p.name))
    return json({
      total: cached.result.total,
      items: cached.result.items.map((item) => ({ ...item, installed: installed.has(item.name) })),
    })
  })

  /* ---------------- 插件开关和配置 ---------------- */

  authed('GET', '/bots/:bot/scopes/:scope/plugins', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await resolveScope(call, bot)
    const current = chat ? await saas.chatPlan(bot.id, chat.id) : null
    const list = []
    for (const p of plugins) {
      const inScope = !chat || !p.scope || p.scope.includes(chat.type)
      list.push({
        /** 当前套餐是否包含（SaaS 模式没开或者是全局配置时为 true） */
        allowed: !current?.enabled || planIncludes(current.plan, p.id),
        id: p.id,
        name: p.name ?? p.id,
        description: p.description ?? '',
        version: p.version,
        configurable: Object.keys(describeSchema(p)).length > 0,
        inScope,
        enabled: chat ? await pluginState.isEnabled(bot.id, p, chat.id) : null,
      })
    }
    return json({ chat, plugins: list })
  })

  authed('PUT', '/bots/:bot/scopes/:scope/plugins/:plugin/enabled', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await resolveScope(call, bot)
    const plugin = findPlugin(call.params.plugin)
    if (!chat) throw new ApiError(400, 'chat_only')
    if (plugin.scope && !plugin.scope.includes(chat.type)) throw new ApiError(400, 'not_in_scope')
    const body = await readBody(call.req)
    if (typeof body.enabled !== 'boolean') throw new ApiError(400, 'bad_request')
    if (body.enabled && !(await saas.allows(bot.id, chat, plugin.id)))
      throw new ApiError(403, 'plan_required')
    await bot.setPluginEnabled(plugin, chat.id, body.enabled)
    await audit.record({
      botId: bot.id,
      chatId: chat.id,
      action: body.enabled ? 'plugin.enable' : 'plugin.disable',
      source: 'web',
      actor: { id: call.user.id, name: call.user.name },
      target: null,
      detail: { plugin: plugin.id },
    })
    logger.info(
      `${call.user.name}（${call.user.id}）在后台${body.enabled ? '启用' : '停用'}了 ${chat.title} 的插件 ${plugin.id}`,
    )
    return json({ ok: true, enabled: body.enabled })
  })

  authed('GET', '/bots/:bot/scopes/:scope/plugins/:plugin/config', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await resolveScope(call, bot)
    return json(await configView(bot, findPlugin(call.params.plugin), chat))
  })

  authed('PATCH', '/bots/:bot/scopes/:scope/plugins/:plugin/config', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await resolveScope(call, bot)
    const plugin = findPlugin(call.params.plugin)
    const body = await readBody(call.req)
    const set = body.set ?? {}
    const unset = body.unset ?? []
    if (
      typeof set !== 'object' ||
      Array.isArray(set) ||
      !Array.isArray(unset) ||
      unset.some((k) => typeof k !== 'string')
    ) {
      throw new ApiError(400, 'bad_request')
    }
    try {
      await config.update(bot.id, plugin, chat?.id ?? null, set as Record<string, unknown>, unset as string[])
    } catch (err) {
      if (err instanceof ConfigValidationError) {
        throw new ApiError(400, 'invalid_config', {
          message: err.message,
          issues: err.issues.map((i) => ({ path: i.path.map(String), message: i.message })),
        })
      }
      throw err
    }
    if (chat) {
      await audit.record({
        botId: bot.id,
        chatId: chat.id,
        action: 'config.update',
        source: 'web',
        actor: { id: call.user.id, name: call.user.name },
        target: null,
        detail: { plugin: plugin.id, set: Object.keys(set), unset },
      })
    }
    logger.info(
      `${call.user.name}（${call.user.id}）在后台修改了${chat ? ` ${chat.title} 的` : '全局'}插件 ${plugin.id} 配置`,
    )
    return json(await configView(bot, plugin, chat))
  })

  /* ---------------- 套餐和订阅 ---------------- */

  const planInfo = (current: ChatPlan) => ({
    enabled: current.enabled,
    plan: current.plan,
    source: current.source,
    subscription: current.subscription,
    active: saas.isActive(current.subscription),
  })

  authed('GET', '/saas', async (call) => {
    requireSuperuser(call)
    return json({
      settings: await saas.settings(),
      plans: await saas.plans(),
      plugins: plugins.map((p) => ({ id: p.id, name: p.name ?? p.id })),
    })
  })

  const saasError = (err: unknown) => {
    if (err instanceof RangeError) return new ApiError(400, 'invalid_saas', { message: err.message })
    if (err && typeof err === 'object' && 'issues' in err) {
      const issues = (err as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues
      const first = issues[0]
      return new ApiError(400, 'invalid_saas', {
        message: first ? `${first.path.map(String).join('.')}：${first.message}` : 'invalid',
      })
    }
    return err
  }

  authed('PUT', '/saas/settings', async (call) => {
    requireSuperuser(call)
    const body = await readBody(call.req)
    try {
      const settings = await saas.updateSettings(body)
      logger.info(`${call.user.name}（${call.user.id}）修改了套餐设置`)
      return json({ ok: true, settings })
    } catch (err) {
      throw saasError(err)
    }
  })

  authed('PUT', '/saas/plans', async (call) => {
    requireSuperuser(call)
    const body = await readBody(call.req)
    if (!Array.isArray(body.plans)) throw new ApiError(400, 'bad_request')
    try {
      const saved = await saas.setPlans(body.plans)
      logger.info(`${call.user.name}（${call.user.id}）修改了套餐列表（${saved.length} 个）`)
      return json({ ok: true, plans: saved, settings: await saas.settings() })
    } catch (err) {
      throw saasError(err)
    }
  })

  authed('GET', '/bots/:bot/subscriptions', async (call) => {
    requireSuperuser(call)
    const bot = findBot(call.params.bot)
    const items = []
    for (const { chatId, subscription } of await saas.listSubscriptions(bot.id)) {
      items.push({
        chat: (await chats.get(bot.id, chatId)) ?? { id: chatId, title: String(chatId), type: 'supergroup' },
        subscription,
        plan: (await saas.plan(subscription.planId)) ?? null,
        active: saas.isActive(subscription),
      })
    }
    items.sort((a, b) => (a.subscription.expiresAt ?? Infinity) - (b.subscription.expiresAt ?? Infinity))
    return json({ items })
  })

  /** 群的套餐页：管理员都能看；试用和申请只有群主能操作，开通和取消只有超管 */
  authed('GET', '/bots/:bot/scopes/:scope/plan', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const settings = await saas.settings()
    const role = call.superuser
      ? 'superuser'
      : await roles.memberRole(bot.id, bot.bot.api, chat.id, call.user.id)
    return json({
      chat,
      ...planInfo(await saas.chatPlan(bot.id, chat.id)),
      plans: settings.enabled ? await saas.plans() : [],
      freePlan: settings.freePlan,
      contact: settings.contact,
      timezone: settings.timezone,
      trialAvailable: await saas.trialAvailable(bot.id, chat.id),
      trialDays: settings.trialDays,
      isCreator: RoleResolver.atLeast(role, 'creator'),
      plugins: plugins.map((p) => ({ id: p.id, name: p.name ?? p.id })),
    })
  })

  const recordPlan = (
    bot: BotInstance,
    chat: KnownChat,
    call: Call,
    action: string,
    detail: Record<string, unknown>,
  ) =>
    audit.record({
      botId: bot.id,
      chatId: chat.id,
      action,
      source: 'web',
      actor: { id: call.user.id, name: call.user.name },
      target: null,
      detail,
    })

  authed('POST', '/bots/:bot/scopes/:scope/plan/grant', async (call) => {
    requireSuperuser(call)
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const body = await readBody(call.req)
    const days = body.days === null ? null : Number(body.days)
    if (typeof body.planId !== 'string' || (days !== null && !Number.isInteger(days)))
      throw new ApiError(400, 'bad_request')
    try {
      const sub = await saas.grant(bot.id, chat.id, body.planId, days, {
        id: call.user.id,
        name: call.user.name,
      })
      await recordPlan(bot, chat, call, 'plan.grant', { plan: body.planId, days, expiresAt: sub.expiresAt })
      const plan = await saas.plan(sub.planId)
      const until = sub.expiresAt === null ? '永久' : new Date(sub.expiresAt).toISOString().slice(0, 10)
      await bot.bot.api
        .sendMessage(chat.id, `🎉 本群已开通 ${plan?.name ?? sub.planId}，到期：${until}。`)
        .catch(() => {})
      return json({ ok: true, ...planInfo(await saas.chatPlan(bot.id, chat.id)) })
    } catch (err) {
      throw saasError(err)
    }
  })

  authed('POST', '/bots/:bot/scopes/:scope/plan/cancel', async (call) => {
    requireSuperuser(call)
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const removed = await saas.cancel(bot.id, chat.id)
    if (removed) await recordPlan(bot, chat, call, 'plan.cancel', {})
    return json({ ok: true, removed, ...planInfo(await saas.chatPlan(bot.id, chat.id)) })
  })

  const requireCreator = async (call: Call, bot: BotInstance, chat: KnownChat) => {
    if (call.superuser) return
    const role = await roles.memberRole(bot.id, bot.bot.api, chat.id, call.user.id)
    if (!RoleResolver.atLeast(role, 'creator')) throw new ApiError(403, 'creator_only')
  }

  authed('POST', '/bots/:bot/scopes/:scope/plan/trial', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    await requireCreator(call, bot, chat)
    const sub = await saas.startTrial(bot.id, chat.id, { id: call.user.id, name: call.user.name })
    if (!sub) throw new ApiError(400, 'trial_unavailable')
    await recordPlan(bot, chat, call, 'plan.trial', { plan: sub.planId, expiresAt: sub.expiresAt })
    return json({ ok: true, ...planInfo(await saas.chatPlan(bot.id, chat.id)) })
  })

  /** 群主在网页上申请开通：私聊通知平台超管，超管点按钮开通 */
  authed('POST', '/bots/:bot/scopes/:scope/plan/request', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    await requireCreator(call, bot, chat)
    const body = await readBody(call.req)
    const plan = typeof body.planId === 'string' ? await saas.plan(body.planId) : undefined
    if (!plan) throw new ApiError(400, 'bad_request')
    let notified = 0
    for (const id of roles.superuserIds()) {
      const text = `📮 开通申请（来自网页后台）\n群：${chat.title}（${chat.id}）\n申请人：${call.user.name}（${call.user.id}）\n套餐：${plan.name}`
      const keyboard = {
        inline_keyboard: [
          [{ text: `✅ 开通 ${plan.days} 天`, callback_data: `mj:grant:${chat.id}:${plan.id}:${plan.days}` }],
          [{ text: '✅ 永久开通', callback_data: `mj:grant:${chat.id}:${plan.id}:0` }],
        ],
      }
      try {
        await bot.bot.api.sendMessage(id, text, { reply_markup: keyboard })
        notified++
      } catch (err) {
        logger.warn(`通知超管 ${id} 失败（超管需要先私聊过 Bot）`, err)
      }
    }
    await recordPlan(bot, chat, call, 'plan.request', { plan: plan.id })
    return json({ ok: true, notified })
  })

  /* ---------------- 操作日志 ---------------- */

  const requireChat = async (call: Call, bot: BotInstance) => {
    const chat = await resolveScope(call, bot)
    if (!chat) throw new ApiError(400, 'chat_only')
    return chat
  }

  authed('GET', '/bots/:bot/scopes/:scope/audit', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const url = new URL(call.req.url)
    const result = await audit.list(bot.id, chat.id, {
      cursor: url.searchParams.get('cursor') ?? undefined,
      action: url.searchParams.get('action') || undefined,
      limit: 50,
    })
    return json({ chat, enabled: audit.enabled, ...result })
  })

  /* ---------------- 插件数据 ---------------- */

  const visibleViews = (bot: BotInstance, chat: KnownChat) =>
    bot.dataViews.filter(({ plugin }) => !plugin.scope || plugin.scope.includes(chat.type))

  const findView = (bot: BotInstance, chat: KnownChat, pluginId?: string, viewId?: string) => {
    const found = visibleViews(bot, chat).find((d) => d.plugin.id === pluginId && d.view.id === viewId)
    if (!found) throw new ApiError(404, 'view_not_found')
    return found
  }

  authed('GET', '/bots/:bot/scopes/:scope/data', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    return json({
      chat,
      views: visibleViews(bot, chat).map(({ plugin, view }) => ({
        plugin: plugin.id,
        pluginName: plugin.name ?? plugin.id,
        id: view.id,
        title: view.title,
        columns: view.columns.map((c) => ({ key: c.key, label: c.label, type: c.type ?? 'text' })),
        removable: typeof view.remove === 'function',
        removeConfirm: view.removeConfirm ?? null,
        /** 可以新增时是表单字段，否则为 null */
        form: view.form && view.save ? formFields(describeObject(view.form)) : null,
        editable: Boolean(view.form && view.save && view.load),
        createLabel: view.createLabel ?? null,
      })),
    })
  })

  const DATA_PAGE_MAX = 100

  authed('GET', '/bots/:bot/scopes/:scope/data/:plugin/:view', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const { plugin, view } = findView(bot, chat, call.params.plugin, call.params.view)
    const url = new URL(call.req.url)
    const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0)
    const limit = Math.min(
      DATA_PAGE_MAX,
      Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '20', 10) || 20),
    )
    const query = url.searchParams.get('q')?.trim().slice(0, 100) || undefined
    try {
      const result = await view.list(chat.id, { offset, limit, query })
      return json({ items: result.items.slice(0, limit), total: result.total, offset, limit })
    } catch (err) {
      logger.error(`插件 ${plugin.id} 的数据视图 ${view.id} 出错`, err)
      throw new ApiError(500, 'plugin_failed')
    }
  })

  authed('POST', '/bots/:bot/scopes/:scope/data/:plugin/:view/remove', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const { plugin, view } = findView(bot, chat, call.params.plugin, call.params.view)
    if (!view.remove) throw new ApiError(405, 'read_only')
    const body = await readBody(call.req)
    if (typeof body.key !== 'string' || !body.key || body.key.length > 256)
      throw new ApiError(400, 'bad_request')
    const by = { id: call.user.id, name: call.user.name }
    let removed: boolean
    try {
      removed = await view.remove(chat.id, body.key, by)
    } catch (err) {
      if (err instanceof DataViewError) throw new ApiError(400, 'plugin_refused', { message: err.message })
      logger.error(`插件 ${plugin.id} 的数据视图 ${view.id} 删除时出错`, err)
      throw new ApiError(500, 'plugin_failed')
    }
    if (removed) {
      await audit.record({
        botId: bot.id,
        chatId: chat.id,
        action: 'data.remove',
        source: 'web',
        actor: by,
        target: null,
        detail: { plugin: plugin.id, view: view.id, key: body.key },
      })
      logger.info(`${by.name}（${by.id}）在后台删除了 ${chat.title} 的 ${plugin.id}/${view.id}：${body.key}`)
    }
    return json({ ok: true, removed })
  })

  const formOf = (plugin: AnyPlugin, view: (typeof bots)[number]['dataViews'][number]['view']) => {
    if (!view.form || !view.save) throw new ApiError(405, 'read_only')
    return { form: view.form, save: view.save.bind(view), pluginId: plugin.id }
  }

  authed('GET', '/bots/:bot/scopes/:scope/data/:plugin/:view/item', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const { plugin, view } = findView(bot, chat, call.params.plugin, call.params.view)
    const { form } = formOf(plugin, view)
    const key = new URL(call.req.url).searchParams.get('key')
    // 不带 key：新增时的默认值
    if (key === null) return json({ values: form.parse({}) })
    if (!view.load || !key || key.length > 256) throw new ApiError(400, 'bad_request')
    let loaded: unknown
    try {
      loaded = await view.load(chat.id, key)
    } catch (err) {
      logger.error(`插件 ${plugin.id} 的数据视图 ${view.id} 读取时出错`, err)
      throw new ApiError(500, 'plugin_failed')
    }
    if (!loaded) throw new ApiError(404, 'item_not_found')
    const parsed = form.safeParse(loaded)
    return json({ values: parsed.success ? parsed.data : { ...form.parse({}), ...(loaded as object) } })
  })

  authed('POST', '/bots/:bot/scopes/:scope/data/:plugin/:view/save', async (call) => {
    const bot = findBot(call.params.bot)
    const chat = await requireChat(call, bot)
    const { plugin, view } = findView(bot, chat, call.params.plugin, call.params.view)
    const { form, save } = formOf(plugin, view)
    const body = await readBody(call.req)
    const key = body.key ?? null
    if (key !== null && (typeof key !== 'string' || !key || key.length > 256 || !view.load))
      throw new ApiError(400, 'bad_request')
    const parsed = form.safeParse(body.values ?? {})
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => ({ path: i.path.map(String), message: i.message }))
      throw new ApiError(400, 'invalid_values', { issues })
    }
    const by = { id: call.user.id, name: call.user.name }
    let saved: unknown
    try {
      saved = await save(chat.id, key, parsed.data, by)
    } catch (err) {
      if (err instanceof DataViewError) throw new ApiError(400, 'plugin_refused', { message: err.message })
      logger.error(`插件 ${plugin.id} 的数据视图 ${view.id} 保存时出错`, err)
      throw new ApiError(500, 'plugin_failed')
    }
    const itemKey = typeof saved === 'string' ? saved : key
    await audit.record({
      botId: bot.id,
      chatId: chat.id,
      action: key === null ? 'data.create' : 'data.update',
      source: 'web',
      actor: by,
      target: null,
      detail: { plugin: plugin.id, view: view.id, key: itemKey },
    })
    logger.info(
      `${by.name}（${by.id}）在后台${key === null ? '新增' : '修改'}了 ${chat.title} 的 ${plugin.id}/${view.id}：${itemKey ?? ''}`,
    )
    return json({ ok: true, key: itemKey })
  })

  /* ---------------- 媒体 ---------------- */

  /**
   * 上传图片、视频：Telegram 只能用 file_id 或公网链接发送媒体，所以先把文件发到上传者和 Bot 的私聊里，
   * 拿到 file_id 后删掉那条消息。上传者需要先私聊过 Bot（拿登录链接时已经私聊过了）。
   */
  router.add(
    'POST',
    `${BASE}/bots/:bot/media`,
    handle('POST', async (req, params) => {
      const user = await auth.getSession(req)
      if (!user) throw new ApiError(401, 'unauthorized')
      const bot = findBot(params.bot)
      const body = await readBody(req)
      const type = body.type as MediaType
      if (!MEDIA_TYPES.includes(type) || typeof body.data !== 'string') throw new ApiError(400, 'bad_request')
      const name =
        typeof body.name === 'string' && body.name
          ? body.name.slice(0, 100)
          : `upload.${type === 'photo' ? 'jpg' : 'bin'}`
      const bytes = Buffer.from(body.data, 'base64')
      if (bytes.length === 0) throw new ApiError(400, 'bad_request')
      if (bytes.length > MEDIA_MAX_BYTES) throw new ApiError(413, 'too_large')
      let message: { message_id: number }
      try {
        const api = bot.bot.api
        const upload = new InputFile(bytes, name)
        const other = { disable_notification: true }
        message = await (type === 'photo'
          ? api.sendPhoto(user.id, upload, other)
          : type === 'video'
            ? api.sendVideo(user.id, upload, other)
            : type === 'animation'
              ? api.sendAnimation(user.id, upload, other)
              : api.sendDocument(user.id, upload, other))
      } catch (err) {
        logger.warn(`后台上传媒体失败（用户 ${user.id}）`, err)
        throw new ApiError(400, 'upload_failed')
      }
      const file = fileIdOf(message as unknown as Record<string, unknown>)
      await bot.bot.api.deleteMessage(user.id, message.message_id).catch(() => {})
      if (!file) throw new ApiError(400, 'upload_failed')
      // Telegram 可能把动图识别成视频、把图片当文件，按实际结果返回类型
      return json({ ok: true, media: file })
    }),
    OWNER,
    { maxBody: Math.ceil((MEDIA_MAX_BYTES * 4) / 3) + 4096 },
  )

  /** 后台预览 file_id 对应的图片（Bot 的 token 不能暴露给浏览器，所以由这里转发） */
  authed('GET', '/bots/:bot/media/preview', async (call) => {
    const bot = findBot(call.params.bot)
    const fileId = new URL(call.req.url).searchParams.get('file') ?? ''
    if (!/^[\w-]{10,200}$/.test(fileId)) throw new ApiError(400, 'bad_request')
    try {
      const file = await bot.bot.api.getFile(fileId)
      if (!file.file_path || (file.file_size ?? 0) > PREVIEW_MAX_BYTES) throw new ApiError(404, 'not_found')
      const res = await fetch(`https://api.telegram.org/file/bot${bot.bot.token}/${file.file_path}`)
      if (!res.ok) throw new ApiError(404, 'not_found')
      return new Response(res.body, {
        headers: {
          'content-type': res.headers.get('content-type') ?? 'application/octet-stream',
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
          'content-disposition': 'inline',
          'content-security-policy': "default-src 'none'",
        },
      })
    } catch (err) {
      if (err instanceof ApiError) throw err
      throw new ApiError(404, 'not_found')
    }
  })

  /* ---------------- 其他 ---------------- */

  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    router.add(method, `${BASE}/*rest`, async () => json({ ok: false, error: 'not_found' }, 404), OWNER)
  }
  router.add('GET', '/admin/*path', staticHandler(deps.staticDir), OWNER)
}
