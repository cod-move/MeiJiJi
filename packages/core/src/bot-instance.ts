import { createHash } from 'node:crypto'
import { autoRetry } from '@grammyjs/auto-retry'
import { type RunnerHandle, run, sequentialize } from '@grammyjs/runner'
import type {
  AiService,
  AnyPlugin,
  CommandHandler,
  CommandOptions,
  ConfigAccessor,
  HttpMethod,
  MeijijiContext,
  ModerationEvent,
  PluginDataView,
  PluginHttp,
  PluginSetupContext,
  Role,
} from '@meijiji/sdk'
import { MODERATION_EVENT } from '@meijiji/sdk'
import {
  API_CONSTANTS,
  Bot,
  type BotConfig,
  Composer,
  type Context,
  type Transformer,
  webhookCallback,
} from 'grammy'
import type { BotCommand, BotFullInfo } from 'grammy/types'
import type { Kysely } from 'kysely'
import type { AdminUser } from './admin/auth.ts'
import type { ChatRegistry } from './admin/chats.ts'
import type { AuditLog } from './audit.ts'
import { createBuiltinComposer } from './builtin.ts'
import { CORE_PLUGIN_ID, CommandRegistry } from './commands.ts'
import type { ConfigService } from './config.ts'
import { EventBusImpl } from './events.ts'
import type { HttpRouter } from './http.ts'
import { type Locale, roleKey, type Translate, translatorFor } from './i18n.ts'
import { type Clock, createKvStore, createPluginKv } from './kv.ts'
import type { LocaleService } from './locale.ts'
import type { CoreLogger } from './logger.ts'
import { createPluginI18n } from './plugin-i18n.ts'
import type { PluginStateService } from './plugin-state.ts'
import { RoleResolver } from './roles.ts'
import type { SaasService } from './saas.ts'
import type { SchedulerService } from './scheduler.ts'
import { type SendLimits, SendQueue } from './send-queue.ts'
import type { Storage } from './storage/types.ts'

export interface BotOptions {
  token: string
  /** 稳定的 Bot 标识，用于隔离数据；默认取 token 冒号前的数字（即 Bot 的用户 ID） */
  id?: string
  /** 预先提供 getMe 的结果（测试时使用，可跳过网络请求） */
  botInfo?: BotFullInfo
}

/** 平台级共享服务，由 Platform 创建后传给每个 BotInstance */
export interface PlatformServices {
  storage: Storage
  config: ConfigService
  pluginState: PluginStateService
  roles: RoleResolver
  scheduler: SchedulerService
  logger: CoreLogger
  clock: Clock
  /** 平台默认语言的内置提示（用于命令菜单等不针对某条 update 的地方） */
  t: Translate
  locales: LocaleService
  /** 操作日志（存储不支持 SQL 时不记录） */
  audit: AuditLog
  /** 平台的 Kysely 实例；存储不支持 SQL 时为 undefined */
  // biome-ignore lint/suspicious/noExplicitAny: 平台不知道各插件的表结构
  database(): Kysely<any> | undefined
  http: HttpRouter
  /** 平台的公网地址（不带结尾的 /），没有配置时为 undefined */
  publicUrl?: string
  /** true 时用 Webhook 接收 update，否则用长轮询 */
  webhook: boolean
  ai: AiService
  /** 记录 Bot 所在的群（开启 Web 后台时才有） */
  chats?: ChatRegistry
  /** Web 后台的登录（开启时才有）：生成一次性登录链接，next 是登录后要打开的页面 */
  admin?: { loginUrl(user: AdminUser, next?: string): Promise<string>; ttlMinutes: number }
  /** 套餐和订阅 */
  saas: SaasService
  sendLimits?: SendLimits
  client?: BotConfig<MeijijiContext>['client']
  apiTransformers: readonly Transformer[]
}

/** 一个 Bot token 对应一个实例；所有插件在每个实例上各 setup 一次 */
export class BotInstance {
  readonly id: string
  readonly bot: Bot<MeijijiContext>
  readonly events: EventBusImpl
  readonly commands: CommandRegistry
  readonly sendQueue: SendQueue
  private readonly logger: CoreLogger
  private runner?: RunnerHandle
  /** 已加载的插件及其 setup 上下文，按处理顺序排列 */
  private readonly loaded: Array<{ plugin: AnyPlugin; ctx: PluginSetupContext<Record<string, unknown>> }> = []
  private hooksStarted = false
  /** 插件通过 background() 启动、还没结束的任务 */
  private readonly pending = new Set<Promise<void>>()
  /** 插件注册的后台数据视图 */
  readonly dataViews: Array<{ plugin: AnyPlugin; view: PluginDataView }> = []

  constructor(
    options: BotOptions,
    private readonly services: PlatformServices,
  ) {
    const id = options.id ?? options.token.split(':')[0]
    if (!id) throw new Error('无法从 token 推断 Bot ID，请检查 token 格式或手动指定 id')
    this.id = id
    this.logger = services.logger.child(`bot:${id}`)
    this.bot = new Bot<MeijijiContext>(options.token, { botInfo: options.botInfo, client: services.client })
    for (const transformer of services.apiTransformers) this.bot.api.config.use(transformer)
    this.bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 60 }))
    this.events = new EventBusImpl(this.logger)
    this.commands = new CommandRegistry(this.logger)
    this.sendQueue = new SendQueue(services.sendLimits)

    // 群管动作写进操作日志，供 Web 后台查看
    this.events.on<ModerationEvent>(MODERATION_EVENT, (e) =>
      services.audit.record({
        botId: this.id,
        chatId: e.chatId,
        action: e.action,
        source: e.source,
        actor: e.by,
        target: e.target,
        detail: {
          ...(e.reason ? { reason: e.reason } : {}),
          ...(e.duration !== undefined ? { duration: e.duration } : {}),
        },
      }),
    )
  }

  /** 按这条 update 的语言取平台内置提示的翻译函数 */
  translate(ctx: Context): Translate {
    return translatorFor(
      (ctx as Partial<MeijijiContext>).meijiji?.locale,
      this.services.locales.defaultLocale,
    )
  }

  /** 平台和所有插件支持的语言，用于 /lang */
  private availableLocales(plugins: readonly AnyPlugin[]): string[] {
    const all = new Set<string>(['zh-CN', 'en'] satisfies Locale[])
    for (const plugin of plugins) for (const locale of Object.keys(plugin.locales ?? {})) all.add(locale)
    return [...all]
  }

  /** 插件是否在 ctx 所在的聊天中生效：先看 scope，再看该聊天的启用状态 */
  async isActive(plugin: AnyPlugin, ctx: Context): Promise<boolean> {
    const chat = ctx.chat
    if (!chat) return !plugin.scope
    if (plugin.scope && !plugin.scope.includes(chat.type)) return false
    if (!(await this.services.saas.allows(this.id, chat, plugin.id))) return false
    return this.services.pluginState.isEnabled(this.id, plugin, chat.id)
  }

  /** 安装平台中间件，并按优先级依次 setup 插件 */
  async setup(plugins: readonly AnyPlugin[]): Promise<void> {
    const { roles, t, locales } = this.services
    const bot = this.bot

    bot.catch((err) => this.logger.error(`处理 update ${err.ctx.update.update_id} 时出错`, err.error))

    // 同一个聊天的 update 按顺序处理（runner 默认并发处理）
    bot.use(sequentialize((ctx) => ctx.chat?.id.toString()))

    // 挂上 ctx.meijiji
    bot.use(async (ctx, next) => {
      let role: Promise<Role> | undefined
      const getRole = () => {
        role ??= roles.resolve(this.id, ctx)
        return role
      }
      ctx.meijiji = {
        botId: this.id,
        getRole,
        hasRole: async (min) => RoleResolver.atLeast(await getRole(), min),
        locale: await locales.resolve(this.id, ctx),
      }
      await next()
    })

    // 记录 Bot 所在的群和群管理员（Web 后台用）
    const chats = this.services.chats
    if (chats) bot.use(chats.middleware(this.id, (task) => this.track(task, this.logger)))

    // 成员身份变化时让角色缓存失效
    bot.on('chat_member', async (ctx, next) => {
      roles.invalidate(this.id, ctx.chat.id, ctx.chatMember.new_chat_member.user.id)
      await next()
    })

    const builtin = createBuiltinComposer({
      botId: this.id,
      plugins,
      commands: this.commands,
      config: this.services.config,
      setEnabled: (plugin, chatId, enabled) => this.setPluginEnabled(plugin, chatId, enabled),
      clock: this.services.clock,
      store: createKvStore(this.services.storage, `settings:${this.id}`, this.services.clock),
      t,
      tr: (ctx) => this.translate(ctx),
      locales,
      availableLocales: this.availableLocales(plugins),
      isActive: (plugin, ctx) => this.isActive(plugin, ctx),
      allowed: (plugin, chat) => this.services.saas.allows(this.id, chat, plugin.id),
      saas: this.services.saas,
      roles,
      chats,
      logger: this.logger,
      admin: this.services.admin && {
        ...this.services.admin,
        noteAdmin: async (chatId, userId) => chats?.noteAdmin(this.id, chatId, userId, true),
      },
    })
    bot.use(builtin.composer)
    const menuFallback = builtin.menu.fallback
    // 每小时检查套餐到期，提醒续费
    builtin.menu.scheduleReminders(
      this.services.scheduler.forPlugin(this.id, CORE_PLUGIN_ID, this.bot.api),
      this.bot.api,
      () => this.bot.botInfo.username ?? '',
    )

    // 优先级高的插件先处理；同优先级保持注册顺序
    const ordered = [...plugins].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    for (const plugin of ordered) {
      const { composer, ctx } = await this.setupPlugin(plugin)
      this.loaded.push({ plugin, ctx })
      bot
        .filter((ctx) => this.isActive(plugin, ctx))
        .errorBoundary(async (err, next) => {
          this.logger.error(`插件 ${plugin.id} 处理 update ${err.ctx.update.update_id} 时出错`, err.error)
          await next() // 一个插件出错不影响后续插件
        })
        .use(composer)
    }
    // 没有插件处理的私聊 /start 显示主菜单
    bot.use(menuFallback)

    await this.runInstallHooks()
  }

  /** 对比上次运行的版本，调用 onInstall / onUpgrade，并记录当前版本 */
  private async runInstallHooks(): Promise<void> {
    const { storage, clock } = this.services
    const ns = `meta:${this.id}`
    for (const { plugin, ctx } of this.loaded) {
      const key = `version:${plugin.id}`
      const previous = (await storage.kvGet(ns, key, clock())) as string | undefined
      if (previous === plugin.version) continue
      try {
        if (previous === undefined) await plugin.onInstall?.(ctx)
        else await plugin.onUpgrade?.(ctx, previous)
      } catch (err) {
        const stage = previous === undefined ? '安装' : `从 ${previous} 升级`
        throw new Error(
          `插件 ${plugin.id} ${stage}失败：${err instanceof Error ? err.message : String(err)}`,
          {
            cause: err,
          },
        )
      }
      await storage.kvSet(ns, key, plugin.version, null)
      if (previous !== undefined)
        this.logger.info(`插件 ${plugin.id} 已从 ${previous} 升级到 ${plugin.version}`)
    }
  }

  /** 调用所有插件的 onStart。start() 会自动调用；测试时可以单独调用 */
  async runStartHooks(): Promise<void> {
    if (this.hooksStarted) return
    for (const { plugin, ctx } of this.loaded) {
      try {
        await plugin.onStart?.(ctx)
      } catch (err) {
        throw new Error(`插件 ${plugin.id} 启动失败：${err instanceof Error ? err.message : String(err)}`, {
          cause: err,
        })
      }
    }
    this.hooksStarted = true
  }

  private async runStopHooks(): Promise<void> {
    if (!this.hooksStarted) return
    this.hooksStarted = false
    for (const { plugin, ctx } of [...this.loaded].reverse()) {
      try {
        await plugin.onStop?.(ctx)
      } catch (err) {
        this.logger.error(`插件 ${plugin.id} 停止时出错`, err)
      }
    }
  }

  /** 在某个聊天启用或停用插件，并调用 onEnable / onDisable */
  async setPluginEnabled(plugin: AnyPlugin, chatId: number, enabled: boolean): Promise<void> {
    const wasEnabled = await this.services.pluginState.isEnabled(this.id, plugin, chatId)
    await this.services.pluginState.setEnabled(this.id, plugin.id, chatId, enabled)
    if (wasEnabled === enabled) return
    const ctx = this.loaded.find((l) => l.plugin.id === plugin.id)?.ctx
    if (!ctx) return
    try {
      if (enabled) await plugin.onEnable?.(ctx, chatId)
      else await plugin.onDisable?.(ctx, chatId)
    } catch (err) {
      this.logger.error(`插件 ${plugin.id} 的 ${enabled ? 'onEnable' : 'onDisable'} 出错`, err)
    }
  }

  private async setupPlugin(
    plugin: AnyPlugin,
  ): Promise<{ composer: Composer<MeijijiContext>; ctx: PluginSetupContext<Record<string, unknown>> }> {
    const { config, scheduler, storage, clock } = this.services
    const composer = new Composer<MeijijiContext>()
    const logger = this.logger.child(plugin.id)
    const botId = this.id

    const configAccessor: ConfigAccessor<Record<string, unknown>> = {
      get: (target) => {
        const chatId = typeof target === 'number' ? target : (target.chat?.id ?? null)
        return config.resolve(botId, plugin, chatId)
      },
      set: (chatId, patch) => config.patch(botId, plugin, chatId, patch),
      getGlobal: () => config.resolve(botId, plugin, null),
      setGlobal: (patch) => config.patch(botId, plugin, null, patch),
    }

    const command = (
      names: string | string[],
      optionsOrHandler: CommandOptions | CommandHandler,
      maybeHandler?: CommandHandler,
    ) => {
      const options = typeof optionsOrHandler === 'function' ? {} : optionsOrHandler
      const handler = typeof optionsOrHandler === 'function' ? optionsOrHandler : maybeHandler
      if (!handler) throw new Error(`插件 ${plugin.id} 注册命令时缺少处理函数`)
      const role = options.role ?? 'user'
      const list = Array.isArray(names) ? names : [names]
      for (const name of list) {
        this.commands.add({ name, pluginId: plugin.id, description: options.description, role })
      }
      composer.command(list, async (ctx) => {
        if (!(await ctx.meijiji.hasRole(role))) {
          const tr = this.translate(ctx)
          await ctx.reply(tr('error.noPermission', { role: tr(roleKey(role)) }))
          return
        }
        await handler(ctx)
      })
    }

    const setupCtx: PluginSetupContext<Record<string, unknown>> = {
      plugin: { id: plugin.id, version: plugin.version },
      botId,
      api: this.bot.api,
      composer,
      command,
      config: configAccessor,
      kv: createPluginKv(storage, botId, plugin.id, clock),
      schedule: scheduler.forPlugin(botId, plugin.id, this.bot.api),
      events: this.events,
      send: {
        enqueue: (chatId, call) => this.sendQueue.enqueue(chatId, () => call(this.bot.api)),
        message: (chatId, text, other) =>
          this.sendQueue.enqueue(chatId, () => this.bot.api.sendMessage(chatId, text, other)),
      },
      logger,
      i18n: createPluginI18n(plugin, botId, this.services.locales, logger),
      http: this.pluginHttp(plugin.id),
      isEnabled: async (chatId) =>
        (await this.services.saas.allows(
          botId,
          { id: chatId, type: chatId > 0 ? 'private' : 'group' },
          plugin.id,
        )) && this.services.pluginState.isEnabled(botId, plugin, chatId),
      ai: this.services.ai,
      background: (task) => this.track(task, logger),
      db: <DB>() => {
        const db = this.services.database()
        if (!db) throw new Error(`插件 ${plugin.id} 调用了 db()，但当前存储不支持 SQL，请改用 SqliteStorage`)
        return db as Kysely<DB>
      },
      now: clock,
      dataView: (view) => {
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(view.id))
          throw new Error(`插件 ${plugin.id} 的数据视图 ID 不合法：${view.id}`)
        if (this.dataViews.some((d) => d.plugin.id === plugin.id && d.view.id === view.id)) {
          throw new Error(`插件 ${plugin.id} 的数据视图 ID 重复：${view.id}`)
        }
        this.dataViews.push({ plugin, view })
      },
    }

    try {
      await plugin.setup(setupCtx)
    } catch (err) {
      throw new Error(`插件 ${plugin.id} 初始化失败：${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      })
    }
    logger.debug('已加载')
    return { composer, ctx: setupCtx }
  }

  /** 在后台执行任务；stop() 和测试工具会等待它结束 */
  private track(task: () => Promise<unknown>, logger: CoreLogger): void {
    const run: Promise<void> = Promise.resolve()
      .then(task)
      .then(
        () => {},
        (err) => logger.error('后台任务出错', err),
      )
      .finally(() => this.pending.delete(run))
    this.pending.add(run)
  }

  private pluginHttp(pluginId: string): PluginHttp {
    const prefix = `/b/${this.id}/${pluginId}`
    const route = (method: HttpMethod, path: string, handler: Parameters<PluginHttp['route']>[2]) => {
      if (!path.startsWith('/')) throw new Error(`插件 ${pluginId} 的路由路径必须以 / 开头：${path}`)
      this.services.http.add(method, prefix + path, handler, `插件 ${pluginId}`)
    }
    return {
      route,
      get: (path, handler) => route('GET', path, handler),
      post: (path, handler) => route('POST', path, handler),
      url: (path) => (this.services.publicUrl ? this.services.publicUrl + prefix + path : undefined),
    }
  }

  /** Telegram 推送 update 的地址路径 */
  get webhookPath(): string {
    return `/tg/${this.id}`
  }

  /** 由 token 推导出的固定密钥，Telegram 推送时放在请求头里，用来确认请求真的来自 Telegram */
  private get webhookSecret(): string {
    return createHash('sha256').update(`tgp-webhook:${this.bot.token}`).digest('hex')
  }

  /** 开始接收 update：长轮询，或者（配置了 webhook 时）设置 Webhook */
  async start(): Promise<void> {
    await this.bot.init()
    await this.syncCommands()
    await this.runStartHooks()
    const allowed_updates = API_CONSTANTS.ALL_UPDATE_TYPES
    if (this.services.webhook) {
      const handle = webhookCallback(this.bot, 'std/http', {
        secretToken: this.webhookSecret,
        // 处理时间较长时先回复 Telegram，避免它重复推送同一个 update
        onTimeout: 'return',
        timeoutMilliseconds: 20_000,
      })
      this.services.http.add('POST', this.webhookPath, (req) => handle(req), 'Telegram Webhook')
      await this.bot.api.setWebhook(`${this.services.publicUrl}${this.webhookPath}`, {
        secret_token: this.webhookSecret,
        allowed_updates,
      })
      this.logger.info(`已启动 @${this.bot.botInfo.username}（Webhook）`)
      return
    }
    await this.bot.api.deleteWebhook()
    this.runner = run(this.bot, { runner: { fetch: { allowed_updates } } })
    this.logger.info(`已启动 @${this.bot.botInfo.username}`)
  }

  /** 等待所有后台任务结束；timeoutMs 后不再等待 */
  async settle(timeoutMs = Number.POSITIVE_INFINITY): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (this.pending.size > 0 && Date.now() < deadline) {
      const all = Promise.allSettled([...this.pending])
      if (!Number.isFinite(timeoutMs)) await all
      else {
        let timer: NodeJS.Timeout | undefined
        await Promise.race([all, new Promise((r) => (timer = setTimeout(r, deadline - Date.now())))])
        clearTimeout(timer)
      }
    }
  }

  async stop(): Promise<void> {
    if (this.runner?.isRunning()) await this.runner.stop()
    this.runner = undefined
    await this.settle(10_000)
    await this.runStopHooks()
    this.sendQueue.stop()
  }

  /** 把带说明的命令同步到 Telegram 的命令菜单：普通成员一份，群管理员一份 */
  async syncCommands(): Promise<void> {
    const toBotCommands = (roles: Role[]): BotCommand[] =>
      this.commands
        .list()
        .filter((c) => c.description && roles.includes(c.role))
        .map((c) => ({ command: c.name, description: (c.description ?? '').slice(0, 256) }))
    try {
      await this.bot.api.setMyCommands(toBotCommands(['user']))
      await this.bot.api.setMyCommands(toBotCommands(['user', 'admin', 'creator']), {
        scope: { type: 'all_chat_administrators' },
      })
    } catch (err) {
      this.logger.warn('同步命令菜单失败', err)
    }
  }
}
