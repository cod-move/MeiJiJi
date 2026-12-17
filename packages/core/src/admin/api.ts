import {
  type AiService,
  type AnyPlugin,
  ConfigValidationError,
  DataViewError,
  type HttpMethod,
} from '@tgp/sdk'
import type { AuditLog } from '../audit.ts'
import type { BotInstance } from '../bot-instance.ts'
import type { ConfigService } from '../config.ts'
import type { HttpRouter } from '../http.ts'
import type { CoreLogger } from '../logger.ts'
import { type MarketSearchResult, PLUGIN_KEYWORD, type PluginPackage, searchPlugins } from '../marketplace.ts'
import type { PluginStateService } from '../plugin-state.ts'
import { RoleResolver } from '../roles.ts'
import { describeSchema } from '../schema.ts'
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

/** 注册 Web 后台的接口（/admin/api/...）和页面（/admin/...） */
export function registerAdminApi(deps: AdminApiDeps): void {
  const { router, bots, plugins, config, pluginState, audit, roles, chats, auth, site, logger } = deps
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
      fields: Object.entries(props).map(([key, p]) => ({
        key,
        type: p.type,
        enum: p.enum,
        description: p.description,
        default: p.default,
        minimum: p.minimum,
        maximum: p.maximum,
        minLength: p.minLength,
        maxLength: p.maxLength,
      })),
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
    const list = []
    for (const p of plugins) {
      const inScope = !chat || !p.scope || p.scope.includes(chat.type)
      list.push({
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

  /* ---------------- 其他 ---------------- */

  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    router.add(method, `${BASE}/*rest`, async () => json({ ok: false, error: 'not_found' }, 404), OWNER)
  }
  router.add('GET', '/admin/*path', staticHandler(deps.staticDir), OWNER)
}
