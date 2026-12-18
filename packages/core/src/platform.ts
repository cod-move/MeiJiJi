import type { AiProvider, AnyPlugin, MeijijiContext } from '@meijiji/sdk'
import type { BotConfig, Transformer } from 'grammy'
import { Kysely } from 'kysely'
import { type AdminMarketOptions, registerAdminApi } from './admin/api.ts'
import { AdminAuth, LOGIN_TOKEN_TTL_MS } from './admin/auth.ts'
import { ChatRegistry } from './admin/chats.ts'
import { SiteSettings } from './admin/site.ts'
import { createAiService } from './ai/index.ts'
import { AuditLog, DEFAULT_AUDIT_RETENTION_DAYS } from './audit.ts'
import { BotInstance, type BotOptions } from './bot-instance.ts'
import { CacheBus } from './cache-bus.ts'
import { ConfigService } from './config.ts'
import { HttpRouter, HttpServer } from './http.ts'
import { createTranslator, type Locale } from './i18n.ts'
import type { Clock } from './kv.ts'
import { LocaleService } from './locale.ts'
import { type CoreLogger, createLogger } from './logger.ts'
import { runPluginMigrations } from './migrations.ts'
import { checkPluginLocales } from './plugin-i18n.ts'
import { PluginStateService } from './plugin-state.ts'
import { RoleResolver } from './roles.ts'
import { SaasService } from './saas.ts'
import { SchedulerService } from './scheduler.ts'
import type { SendLimits } from './send-queue.ts'
import { SqliteStorage } from './storage/sqlite.ts'
import type { Storage } from './storage/types.ts'

export interface AdminOptions {
  /** 后台页面所在的目录（apps/admin 构建出的 dist）；不填时只有接口，访问页面会提示先构建 */
  staticDir?: string
  /**
   * Telegram 登录按钮使用哪个 Bot（Bot ID），false 表示不提供登录按钮；默认第一个 Bot。
   * 需要先在 @BotFather 里对这个 Bot 发送 /setdomain，绑定后台的域名。
   */
  loginWidget?: string | false
  /** 登录后多久需要重新登录，默认 7 天 */
  sessionTtlMs?: number
  /** 插件市场页面的设置 */
  market?: AdminMarketOptions
}

export interface PlatformOptions {
  /** 要运行的 Bot，至少一个 */
  bots: BotOptions[]
  plugins: AnyPlugin[]
  /** 默认使用内存 SQLite（重启丢失），生产环境请传 new SqliteStorage(文件路径) 或 PostgresStorage */
  storage?: Storage
  /** 操作日志保留天数，默认 90 */
  auditRetentionDays?: number
  /** 平台超管的 Telegram 用户 ID */
  superusers?: number[]
  /** 默认语言：群聊没有用 /lang 设置时、以及插件没有对应语言时使用。默认 zh-CN */
  locale?: Locale
  logger?: CoreLogger
  /** 时间来源，测试时可以注入假时钟 */
  clock?: Clock
  /** 延时任务的轮询间隔，默认 1000ms */
  schedulerIntervalMs?: number
  sendLimits?: SendLimits
  /** 开启 HTTP 服务（插件路由、Webhook 模式需要）。不填则不监听端口 */
  http?: { port: number; host?: string }
  /** 平台的公网地址，例如 https://bot.example.com；插件生成对外链接、Webhook 模式都需要它 */
  publicUrl?: string
  /** 用 Webhook 接收 update（需要 http 和 https 的 publicUrl）；默认长轮询 */
  webhook?: boolean
  /** AI 服务（大模型对话），用 createAiProvider() 创建；不填则插件的 ai.available 为 false */
  ai?: AiProvider
  /** 开启 Web 管理后台（/admin/），需要 publicUrl；正式运行还需要 http 才能访问 */
  admin?: AdminOptions
  /** grammY 客户端选项，例如使用自建 Local Bot API Server 时设置 apiRoot */
  client?: BotConfig<MeijijiContext>['client']
  /** 安装到每个 Bot API 客户端上的 transformer（测试时用于拦截请求） */
  apiTransformers?: Transformer[]
}

const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const RESERVED_IDS = new Set(['core'])

export class Platform {
  readonly bots: BotInstance[]
  readonly plugins: readonly AnyPlugin[]
  readonly storage: Storage
  readonly logger: CoreLogger
  /** 平台的 HTTP 路由，测试时可以直接调用 http.handle(request) */
  readonly http: HttpRouter
  private readonly httpServer?: HttpServer
  private readonly httpOptions?: { port: number; host?: string }
  private readonly scheduler: SchedulerService
  private readonly cacheBus: CacheBus
  /** 操作日志（群管动作和后台操作） */
  readonly audit: AuditLog
  /** 套餐和订阅（SaaS 模式） */
  readonly saas: SaasService
  private readonly clock: Clock
  private maintenance?: NodeJS.Timeout
  // biome-ignore lint/suspicious/noExplicitAny: 平台不知道各插件的表结构
  private database?: Kysely<any>
  private initialized?: Promise<void>
  private running = false
  private startedAt?: number

  constructor(options: PlatformOptions) {
    if (options.bots.length === 0) throw new Error('至少需要配置一个 Bot')
    Platform.validatePlugins(options.plugins)
    const publicUrl = options.publicUrl?.replace(/\/+$/, '') || undefined
    if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) throw new Error(`publicUrl 格式不对：${publicUrl}`)
    if (options.webhook) {
      if (!publicUrl?.startsWith('https://')) throw new Error('Webhook 模式需要 https 开头的 publicUrl')
      if (!options.http) throw new Error('Webhook 模式需要开启 HTTP 服务（http.port）')
    }

    const clock = options.clock ?? Date.now
    this.clock = clock
    this.logger = options.logger ?? createLogger()
    this.storage = options.storage ?? new SqliteStorage(':memory:')
    this.plugins = options.plugins
    this.http = new HttpRouter(this.logger.child('http'))
    this.httpOptions = options.http
    if (options.http) this.httpServer = new HttpServer(this.http, this.logger.child('http'))
    this.cacheBus = new CacheBus(this.storage, this.logger.child('cache'))
    this.saas = new SaasService(this.storage, clock)
    this.audit = new AuditLog(
      clock,
      this.logger.child('audit'),
      (options.auditRetentionDays ?? DEFAULT_AUDIT_RETENTION_DAYS) * 24 * 60 * 60_000,
    )
    this.scheduler = new SchedulerService(
      this.storage,
      clock,
      this.logger.child('scheduler'),
      options.schedulerIntervalMs,
    )

    const admin = options.admin
    if (admin && !publicUrl) throw new Error('Web 后台需要配置 publicUrl（登录链接要用）')
    const chats = admin ? new ChatRegistry(this.storage, clock, this.logger.child('chats')) : undefined
    const auth =
      admin && publicUrl
        ? new AdminAuth(this.storage, clock, {
            sessionTtlMs: admin.sessionTtlMs ?? 7 * 24 * 60 * 60_000,
            secureCookie: publicUrl.startsWith('https://'),
          })
        : undefined
    const site = admin ? new SiteSettings(this.storage, clock) : undefined

    const services = {
      storage: this.storage,
      config: new ConfigService(this.storage, clock, this.logger.child('config')),
      pluginState: new PluginStateService(this.storage, clock, this.cacheBus),
      roles: new RoleResolver(new Set(options.superusers ?? []), clock, this.logger.child('roles')),
      scheduler: this.scheduler,
      logger: this.logger,
      clock,
      t: createTranslator(options.locale ?? 'zh-CN'),
      locales: new LocaleService(this.storage, clock, options.locale ?? 'zh-CN', this.cacheBus),
      audit: this.audit,
      database: () => this.database,
      http: this.http,
      publicUrl,
      webhook: options.webhook ?? false,
      ai: createAiService(options.ai, this.logger.child('ai')),
      chats,
      saas: this.saas,
      admin: auth && {
        loginUrl: async (user: { id: number; name: string }, next?: string) =>
          `${publicUrl}/admin/#/login?token=${await auth.createLoginToken(user)}${next ? `&next=${encodeURIComponent(next)}` : ''}`,
        ttlMinutes: LOGIN_TOKEN_TTL_MS / 60_000,
      },
      sendLimits: options.sendLimits,
      client: options.client,
      apiTransformers: options.apiTransformers ?? [],
    }
    for (const plugin of this.plugins) checkPluginLocales(plugin, this.logger)
    this.bots = options.bots.map((b) => new BotInstance(b, services))
    const ids = new Set(this.bots.map((b) => b.id))
    if (ids.size !== this.bots.length) throw new Error('Bot ID 重复，请检查 bots 配置')

    if (admin && auth && chats && site && publicUrl) {
      const widgetBot =
        admin.loginWidget === false
          ? undefined
          : admin.loginWidget
            ? this.bots.find((b) => b.id === admin.loginWidget)
            : this.bots[0]
      if (admin.loginWidget && !widgetBot)
        throw new Error(`Telegram 登录按钮指定的 Bot 不存在：${admin.loginWidget}`)
      registerAdminApi({
        router: this.http,
        bots: this.bots,
        plugins: this.plugins,
        config: services.config,
        pluginState: services.pluginState,
        audit: this.audit,
        roles: services.roles,
        chats,
        auth,
        site,
        publicUrl,
        widgetBot,
        staticDir: admin.staticDir,
        ai: services.ai,
        webhook: services.webhook,
        startedAt: () => this.startedAt,
        logger: this.logger.child('admin'),
        market: admin.market,
        saas: this.saas,
      })
    }
  }

  private static validatePlugins(plugins: readonly AnyPlugin[]): void {
    const seen = new Set<string>()
    for (const plugin of plugins) {
      if (!PLUGIN_ID_PATTERN.test(plugin.id) || RESERVED_IDS.has(plugin.id)) {
        throw new Error(
          `插件 ID 不合法：${plugin.id}（小写字母开头，只含小写字母、数字和短横线，2–32 个字符）`,
        )
      }
      if (seen.has(plugin.id)) throw new Error(`插件 ID 重复：${plugin.id}`)
      seen.add(plugin.id)
      ConfigService.assertDefaults(plugin)
    }
  }

  /** 初始化存储并加载插件，但不开始接收消息（测试时只调用这一步） */
  init(): Promise<void> {
    this.initialized ??= (async () => {
      await this.storage.init()
      await this.cacheBus.start()
      const dialect = this.storage.getDialect?.()
      this.database = dialect ? new Kysely({ dialect }) : undefined
      // 多个进程同时启动时，迁移和安装钩子（onInstall / onUpgrade）必须一个一个来
      const setup = async () => {
        await this.audit.migrate(this.database)
        await runPluginMigrations(this.database, this.plugins, this.logger.child('db'))
        for (const bot of this.bots) await bot.setup(this.plugins)
      }
      if (this.storage.exclusive) await this.storage.exclusive('startup', setup)
      else await setup()
      this.logger.info(
        `已加载 ${this.plugins.length} 个插件：${this.plugins.map((p) => p.id).join(', ') || '无'}`,
      )
    })()
    return this.initialized
  }

  /** 初始化并开始运行：长轮询接收消息、执行定时任务 */
  async start(): Promise<void> {
    if (this.running) return
    await this.init()
    this.scheduler.start()
    this.maintenance = setInterval(() => void this.purgeExpired(), 60 * 60_000)
    if (this.httpServer && this.httpOptions)
      await this.httpServer.listen(this.httpOptions.port, this.httpOptions.host)
    for (const bot of this.bots) await bot.start()
    this.running = true
    this.startedAt = this.clock()
  }

  async stop(): Promise<void> {
    for (const bot of this.bots) await bot.stop()
    await this.httpServer?.close()
    this.scheduler.stop()
    this.cacheBus.stop()
    this.audit.detach()
    if (this.maintenance) clearInterval(this.maintenance)
    this.maintenance = undefined
    await this.database?.destroy()
    this.database = undefined
    await this.storage.close()
    this.running = false
    this.initialized = undefined
  }

  /** HTTP 服务实际监听的端口；没有开启或还没启动时为 undefined */
  get httpPort(): number | undefined {
    return this.httpServer?.port
  }

  /** 立即执行所有到期的延时任务，返回执行数量（测试用；正常运行时调度器会自动轮询） */
  runDueJobs(): Promise<number> {
    return this.scheduler.tick()
  }

  private async purgeExpired(): Promise<void> {
    try {
      const n = await this.storage.kvPurgeExpired(this.clock())
      if (n > 0) this.logger.debug(`清理了 ${n} 条过期数据`)
      const old = await this.audit.purge()
      if (old > 0) this.logger.debug(`清理了 ${old} 条过期的操作日志`)
    } catch (err) {
      this.logger.warn('清理过期数据失败', err)
    }
  }
}

export function createPlatform(options: PlatformOptions): Platform {
  return new Platform(options)
}
