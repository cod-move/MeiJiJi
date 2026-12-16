import type { AnyPlugin, TgpContext } from '@tgp/sdk'
import type { BotConfig, Transformer } from 'grammy'
import { BotInstance, type BotOptions } from './bot-instance'
import { ConfigService } from './config'
import { createTranslator, type Locale } from './i18n'
import type { Clock } from './kv'
import { type CoreLogger, createLogger } from './logger'
import { PluginStateService } from './plugin-state'
import { RoleResolver } from './roles'
import { SchedulerService } from './scheduler'
import type { SendLimits } from './send-queue'
import { MemoryStorage } from './storage/memory'
import type { Storage } from './storage/types'

export interface PlatformOptions {
  /** 要运行的 Bot，至少一个 */
  bots: BotOptions[]
  plugins: AnyPlugin[]
  /** 默认使用内存存储（重启丢失），生产环境请传 SqliteStorage */
  storage?: Storage
  /** 平台超管的 Telegram 用户 ID */
  superusers?: number[]
  /** 平台内置提示语言，默认 zh-CN */
  locale?: Locale
  logger?: CoreLogger
  /** 时间来源，测试时可以注入假时钟 */
  clock?: Clock
  /** 延时任务的轮询间隔，默认 1000ms */
  schedulerIntervalMs?: number
  sendLimits?: SendLimits
  /** grammY 客户端选项，例如使用自建 Local Bot API Server 时设置 apiRoot */
  client?: BotConfig<TgpContext>['client']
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
  private readonly scheduler: SchedulerService
  private readonly clock: Clock
  private maintenance?: NodeJS.Timeout
  private initialized?: Promise<void>
  private running = false

  constructor(options: PlatformOptions) {
    if (options.bots.length === 0) throw new Error('至少需要配置一个 Bot')
    Platform.validatePlugins(options.plugins)

    const clock = options.clock ?? Date.now
    this.clock = clock
    this.logger = options.logger ?? createLogger()
    this.storage = options.storage ?? new MemoryStorage()
    this.plugins = options.plugins
    this.scheduler = new SchedulerService(
      this.storage,
      clock,
      this.logger.child('scheduler'),
      options.schedulerIntervalMs,
    )

    const services = {
      storage: this.storage,
      config: new ConfigService(this.storage, clock, this.logger.child('config')),
      pluginState: new PluginStateService(this.storage, clock),
      roles: new RoleResolver(new Set(options.superusers ?? []), clock, this.logger.child('roles')),
      scheduler: this.scheduler,
      logger: this.logger,
      clock,
      t: createTranslator(options.locale ?? 'zh-CN'),
      sendLimits: options.sendLimits,
      client: options.client,
      apiTransformers: options.apiTransformers ?? [],
    }
    this.bots = options.bots.map((b) => new BotInstance(b, services))
    const ids = new Set(this.bots.map((b) => b.id))
    if (ids.size !== this.bots.length) throw new Error('Bot ID 重复，请检查 bots 配置')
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
      for (const bot of this.bots) await bot.setup(this.plugins)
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
    for (const bot of this.bots) await bot.start()
    this.running = true
  }

  async stop(): Promise<void> {
    for (const bot of this.bots) await bot.stop()
    this.scheduler.stop()
    if (this.maintenance) clearInterval(this.maintenance)
    this.maintenance = undefined
    await this.storage.close()
    this.running = false
    this.initialized = undefined
  }

  /** 立即执行所有到期的延时任务，返回执行数量（测试用；正常运行时调度器会自动轮询） */
  runDueJobs(): Promise<number> {
    return this.scheduler.tick()
  }

  private async purgeExpired(): Promise<void> {
    try {
      const n = await this.storage.kvPurgeExpired(this.clock())
      if (n > 0) this.logger.debug(`清理了 ${n} 条过期数据`)
    } catch (err) {
      this.logger.warn('清理过期数据失败', err)
    }
  }
}

export function createPlatform(options: PlatformOptions): Platform {
  return new Platform(options)
}
