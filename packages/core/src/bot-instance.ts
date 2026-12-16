import { autoRetry } from '@grammyjs/auto-retry'
import { type RunnerHandle, run, sequentialize } from '@grammyjs/runner'
import type {
  AnyPlugin,
  CommandHandler,
  CommandOptions,
  ConfigAccessor,
  PluginSetupContext,
  Role,
  TgpContext,
} from '@tgp/sdk'
import { API_CONSTANTS, Bot, type BotConfig, Composer, type Context, type Transformer } from 'grammy'
import type { BotCommand, BotFullInfo } from 'grammy/types'
import { createBuiltinComposer } from './builtin'
import { CommandRegistry } from './commands'
import type { ConfigService } from './config'
import { EventBusImpl } from './events'
import { roleKey, type Translate } from './i18n'
import { type Clock, createPluginKv } from './kv'
import type { CoreLogger } from './logger'
import type { PluginStateService } from './plugin-state'
import { RoleResolver } from './roles'
import type { SchedulerService } from './scheduler'
import { type SendLimits, SendQueue } from './send-queue'
import type { Storage } from './storage/types'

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
  t: Translate
  sendLimits?: SendLimits
  client?: BotConfig<TgpContext>['client']
  apiTransformers: readonly Transformer[]
}

/** 一个 Bot token 对应一个实例；所有插件在每个实例上各 setup 一次 */
export class BotInstance {
  readonly id: string
  readonly bot: Bot<TgpContext>
  readonly events: EventBusImpl
  readonly commands: CommandRegistry
  readonly sendQueue: SendQueue
  private readonly logger: CoreLogger
  private runner?: RunnerHandle

  constructor(
    options: BotOptions,
    private readonly services: PlatformServices,
  ) {
    const id = options.id ?? options.token.split(':')[0]
    if (!id) throw new Error('无法从 token 推断 Bot ID，请检查 token 格式或手动指定 id')
    this.id = id
    this.logger = services.logger.child(`bot:${id}`)
    this.bot = new Bot<TgpContext>(options.token, { botInfo: options.botInfo, client: services.client })
    for (const transformer of services.apiTransformers) this.bot.api.config.use(transformer)
    this.bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 60 }))
    this.events = new EventBusImpl(this.logger)
    this.commands = new CommandRegistry(this.logger)
    this.sendQueue = new SendQueue(services.sendLimits)
  }

  /** 插件是否在 ctx 所在的聊天中生效：先看 scope，再看该聊天的启用状态 */
  async isActive(plugin: AnyPlugin, ctx: Context): Promise<boolean> {
    const chat = ctx.chat
    if (!chat) return !plugin.scope
    if (plugin.scope && !plugin.scope.includes(chat.type)) return false
    return this.services.pluginState.isEnabled(this.id, plugin, chat.id)
  }

  /** 安装平台中间件，并按优先级依次 setup 插件 */
  async setup(plugins: readonly AnyPlugin[]): Promise<void> {
    const { roles, t } = this.services
    const bot = this.bot

    bot.catch((err) => this.logger.error(`处理 update ${err.ctx.update.update_id} 时出错`, err.error))

    // 同一个聊天的 update 按顺序处理（runner 默认并发处理）
    bot.use(sequentialize((ctx) => ctx.chat?.id.toString()))

    // 挂上 ctx.tgp
    bot.use(async (ctx, next) => {
      let role: Promise<Role> | undefined
      const getRole = () => {
        role ??= roles.resolve(this.id, ctx)
        return role
      }
      ctx.tgp = {
        botId: this.id,
        getRole,
        hasRole: async (min) => RoleResolver.atLeast(await getRole(), min),
      }
      await next()
    })

    // 成员身份变化时让角色缓存失效
    bot.on('chat_member', async (ctx, next) => {
      roles.invalidate(this.id, ctx.chat.id, ctx.chatMember.new_chat_member.user.id)
      await next()
    })

    bot.use(
      createBuiltinComposer({
        botId: this.id,
        plugins,
        commands: this.commands,
        config: this.services.config,
        pluginState: this.services.pluginState,
        t,
        isActive: (plugin, ctx) => this.isActive(plugin, ctx),
      }),
    )

    // 优先级高的插件先处理；同优先级保持注册顺序
    const ordered = [...plugins].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
    for (const plugin of ordered) {
      const composer = await this.setupPlugin(plugin)
      bot
        .filter((ctx) => this.isActive(plugin, ctx))
        .errorBoundary(async (err, next) => {
          this.logger.error(`插件 ${plugin.id} 处理 update ${err.ctx.update.update_id} 时出错`, err.error)
          await next() // 一个插件出错不影响后续插件
        })
        .use(composer)
    }
  }

  private async setupPlugin(plugin: AnyPlugin): Promise<Composer<TgpContext>> {
    const { config, scheduler, storage, clock, t } = this.services
    const composer = new Composer<TgpContext>()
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
        if (!(await ctx.tgp.hasRole(role))) {
          await ctx.reply(t('error.noPermission', { role: t(roleKey(role)) }))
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
    }

    try {
      await plugin.setup(setupCtx)
    } catch (err) {
      throw new Error(`插件 ${plugin.id} 初始化失败：${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      })
    }
    logger.debug('已加载')
    return composer
  }

  /** 开始长轮询接收 update */
  async start(): Promise<void> {
    await this.bot.init()
    await this.bot.api.deleteWebhook()
    await this.syncCommands()
    this.runner = run(this.bot, {
      runner: { fetch: { allowed_updates: API_CONSTANTS.ALL_UPDATE_TYPES } },
    })
    this.logger.info(`已启动 @${this.bot.botInfo.username}`)
  }

  async stop(): Promise<void> {
    if (this.runner?.isRunning()) await this.runner.stop()
    this.runner = undefined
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
