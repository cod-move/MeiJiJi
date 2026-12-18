/**
 * @meijiji/sdk — 插件作者只需要依赖这个包。
 *
 * 一个插件就是一个 definePlugin({...}) 的返回值：
 * 声明元信息、配置 Schema，在 setup() 里用 grammY 的 Composer 注册处理逻辑。
 */
import type { Api, CommandContext, Composer, Context } from 'grammy'
import type { Message } from 'grammy/types'
import type { Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'
import { z } from 'zod'
import type { AiService } from './ai.ts'

export type { Api, CommandContext, Composer, Context, Filter, NextFunction } from 'grammy'
// 常用的 grammY 工具直接从 SDK 导出，插件不必再单独依赖 grammy
export { GrammyError, HttpError, InlineKeyboard, Keyboard } from 'grammy'
export type { ChatPermissions, Message, User } from 'grammy/types'
// 数据库：插件不必单独依赖 kysely
export type { ColumnType, Generated, Insertable, Kysely, Selectable, Updateable } from 'kysely'
export { sql } from 'kysely'
export type { Migration } from 'kysely/migration'
export { z }

/* ------------------------------------------------------------------ */
/* 角色与上下文                                                          */
/* ------------------------------------------------------------------ */

export type ChatType = 'private' | 'group' | 'supergroup' | 'channel'

/**
 * 角色，从低到高：
 * - user：普通成员
 * - admin：群管理员（含匿名管理员；频道里的发帖也视为 admin）
 * - creator：群主；私聊里用户本人就是这个聊天的 creator
 * - superuser：平台超管（启动配置里指定）
 */
export type Role = 'user' | 'admin' | 'creator' | 'superuser'

export const ROLE_RANK: Readonly<Record<Role, number>> = {
  user: 0,
  admin: 1,
  creator: 2,
  superuser: 3,
}

/** 平台挂在每个 ctx 上的请求级信息：ctx.meijiji */
export interface MeijijiRequest {
  /** 当前处理这条 update 的 Bot 的 ID */
  readonly botId: string
  /** 当前发送者在当前聊天中的角色（同一个 update 内只查询一次） */
  getRole(): Promise<Role>
  /** 当前发送者的角色是否不低于 min */
  hasRole(min: Role): Promise<boolean>
  /**
   * 这条 update 应该使用的语言标签，例如 zh-CN、en-US。
   * 顺序：聊天用 /lang 设置的语言 → 私聊时用户的 Telegram 语言 → 平台默认语言
   */
  readonly locale: string
}

/** 插件里拿到的 ctx 类型 */
export type MeijijiContext = Context & { meijiji: MeijijiRequest }

/* ------------------------------------------------------------------ */
/* 插件能用的服务                                                        */
/* ------------------------------------------------------------------ */

export interface KvStore {
  get<T = unknown>(key: string): Promise<T | undefined>
  /** value 必须能被 JSON 序列化；ttl 单位为毫秒 */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
  /**
   * 原子地加 by（默认 1）并返回新值，适合做计数和限流。键不存在或已过期时从 0 开始，
   * 这时 ttl 生效；已有的键保持原来的过期时间（固定窗口计数）。值必须是整数。
   * 多实例部署时各进程共享同一个计数。
   */
  incr(key: string, options?: { by?: number; ttl?: number }): Promise<number>
  /** 键不存在（或已过期）时写入并返回 true，否则返回 false。可以当作跨进程的锁或去重标记 */
  setIfAbsent(key: string, value: unknown, options?: { ttl?: number }): Promise<boolean>
  /** 列出所有没过期的键值（可按前缀过滤），按键排序。会读出整个命名空间，数据很多时请改用 db() */
  list<T = unknown>(options?: { prefix?: string }): Promise<Array<{ key: string; value: T }>>
}

/** 按插件隔离的键值存储；不同插件之间互相看不到 */
export interface PluginKv {
  /** Bot 级别的全局数据 */
  readonly global: KvStore
  /** 某个聊天的数据 */
  chat(chatId: number): KvStore
  /** 某个用户的数据（跨聊天） */
  user(userId: number): KvStore
}

export interface ConfigAccessor<Cfg> {
  /** 读取某个聊天的生效配置：默认值 ← 全局配置 ← 聊天配置 */
  get(target: Context | number): Promise<Cfg>
  /** 修改某个聊天的配置；校验失败时抛出 ConfigValidationError */
  set(chatId: number, patch: Partial<Cfg>): Promise<Cfg>
  /** 读取 Bot 级别的全局配置 */
  getGlobal(): Promise<Cfg>
  /** 修改 Bot 级别的全局配置 */
  setGlobal(patch: Partial<Cfg>): Promise<Cfg>
}

export interface JobContext {
  readonly botId: string
  readonly api: Api
}

export interface Scheduler {
  /**
   * 延时任务：持久化存储，进程重启后照样执行。
   * job 是任务名，需要先用 handle() 注册处理函数；payload 必须能被 JSON 序列化。
   * 返回任务 ID，可用于 cancel()。
   */
  after(delayMs: number, job: string, payload?: unknown): Promise<string>
  /** 在指定时间执行的任务，规则同 after() */
  at(time: Date | number, job: string, payload?: unknown): Promise<string>
  cancel(jobId: string): Promise<void>
  /** 注册延时任务的处理函数 */
  handle<P = unknown>(job: string, handler: (ctx: JobContext, payload: P) => unknown): void
  /**
   * 周期任务（cron 表达式，支持秒级：6 段）。不持久化，每次启动时重新注册。
   * 例：'0 8 * * *' 每天 8 点
   */
  cron(pattern: string, handler: (ctx: JobContext) => unknown, options?: { timezone?: string }): void
}

export interface EventBus {
  /** 广播事件，同一个 Bot 内所有插件都能收到；单个监听者出错不影响其他监听者 */
  emit(event: string, payload?: unknown): Promise<void>
  /** 订阅事件，返回取消订阅的函数 */
  on<P = unknown>(event: string, handler: (payload: P) => unknown): () => void
}

export interface Sender {
  /**
   * 通过限流队列调用 Bot API。主动推送、广播、定时发布请走这里，
   * 平台会按 Telegram 的频率限制排队发送。
   */
  enqueue<T>(chatId: number | string, call: (api: Api) => Promise<T>): Promise<T>
  /** enqueue 的快捷方式：发送文本消息 */
  message(
    chatId: number | string,
    text: string,
    other?: Parameters<Api['sendMessage']>[2],
  ): Promise<Message.TextMessage>
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** HTTP 处理函数：标准的 Request 进、Response 出；params 是路径里 :name 参数的值 */
export type HttpHandler = (req: Request, params: Record<string, string>) => Response | Promise<Response>

/**
 * 插件的 HTTP 路由，挂在 /b/<botId>/<插件 ID>/ 下面。
 * 只有平台配置了 HTTP 端口时才能从外部访问；测试工具不需要端口，可以直接发请求。
 */
export interface PluginHttp {
  /** 注册路由，path 以 / 开头，可以带参数，例如 /hook/:token */
  route(method: HttpMethod, path: string, handler: HttpHandler): void
  get(path: string, handler: HttpHandler): void
  post(path: string, handler: HttpHandler): void
  /** 某个路由的完整公网地址；平台没有配置公网地址（PUBLIC_URL）时返回 undefined */
  url(path: string): string | undefined
}

export interface Logger {
  debug(message: string, ...args: unknown[]): void
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
  error(message: string, ...args: unknown[]): void
}

/* ------------------------------------------------------------------ */
/* 插件定义                                                             */
/* ------------------------------------------------------------------ */

export interface CommandOptions {
  /** 填写后会出现在 /help 和 Telegram 的命令菜单里 */
  description?: string
  /** 最低角色要求，默认 user（所有人可用） */
  role?: Role
}

export type CommandHandler = (ctx: CommandContext<MeijijiContext>) => unknown

export interface PluginSetupContext<Cfg> {
  readonly plugin: { readonly id: string; readonly version: string }
  readonly botId: string
  /** 直接调用 Bot API（不经过限流队列） */
  readonly api: Api
  /** 插件的全部处理逻辑都挂在这个 Composer 上，用法与 grammY 完全相同 */
  readonly composer: Composer<MeijijiContext>
  /** 注册命令：自动做权限校验，并加入 /help 和命令菜单 */
  command(names: string | string[], handler: CommandHandler): void
  command(names: string | string[], options: CommandOptions, handler: CommandHandler): void
  readonly config: ConfigAccessor<Cfg>
  readonly kv: PluginKv
  readonly schedule: Scheduler
  readonly events: EventBus
  readonly send: Sender
  readonly logger: Logger
  /**
   * 插件的数据库（Kysely），表结构由 definePlugin 的 migrations 创建。
   * 用法：const db = ctx.db<MyTables>()。存储不支持 SQL 时调用会抛错。
   * 注意：同一个数据库由所有 Bot 共用，多 Bot 部署时请在表里存 bot_id 区分。
   */
  db<DB>(): Kysely<DB>
  /** 插件文本的多语言，文本在 definePlugin 的 locales 里声明 */
  readonly i18n: PluginI18n
  /** 插件自己的 HTTP 路由（接收 Webhook 等） */
  readonly http: PluginHttp
  /**
   * 插件在某个聊天是否启用。处理 update 时平台已经过滤过了；
   * 定时任务、HTTP 推送等主动发消息的场景请先用它检查，管理员停用插件后就不要再发。
   */
  isEnabled(chatId: number): Promise<boolean>
  /** 平台的 AI 服务（大模型对话）；部署者没有配置时 ai.available 为 false */
  readonly ai: AiService
  /**
   * 在后台执行耗时的任务（调用 AI、抓取网页等）。同一个聊天的 update 是按顺序处理的，
   * 处理函数里直接 await 很慢的操作会让这个聊天后面的消息都排队；放到这里就不会阻塞。
   * 出错只记日志。平台停止时会等待一小段时间让任务做完；测试工具会自动等待后台任务结束。
   */
  background(task: () => Promise<unknown>): void
  /** 当前时间（毫秒）。请用它代替 Date.now()，测试时可以被假时钟控制 */
  now(): number
  /**
   * 在 Web 后台展示插件在每个群里的数据（笔记、关键词、封禁记录……），可选允许删除。
   * 平台负责权限（超管或该群管理员）、分页界面和操作日志，插件只需要提供列表和删除函数。
   */
  dataView<F extends z.ZodObject = z.ZodObject>(view: PluginDataView<F>): void
}

/** 数据视图拒绝操作时抛出（例如没有权限），message 会显示给后台用户 */
export class DataViewError extends Error {
  override name = 'DataViewError'
}

/** 后台表格里的一行。key 用来删除，values 的键对应 columns 的 key */
export interface DataItem {
  key: string
  values: Record<string, string | number | null>
}

export interface PluginDataView<F extends z.ZodObject = z.ZodObject> {
  /** 插件内唯一：小写字母开头，可含小写字母、数字、短横线，最多 32 个字符 */
  id: string
  title: string
  columns: Array<{
    key: string
    label: string
    /** time：values 里是毫秒时间戳，后台按浏览器的时区显示 */
    type?: 'text' | 'number' | 'time'
  }>
  /** 列出某个群的数据。query 是后台搜索框的内容（插件自行决定怎么匹配，不支持搜索可以忽略） */
  list(
    chatId: number,
    options: { offset: number; limit: number; query?: string },
  ): Promise<{
    items: DataItem[]
    total: number
  }>
  /**
   * 删除一行，返回是否删除成功（数据已经不存在时返回 false）。不提供则后台只读。
   * by 是在后台操作的管理员；平台会自动写操作日志。
   */
  remove?(chatId: number, key: string, by: { id: number; name: string }): Promise<boolean>
  /** 删除按钮的确认提示，例如“解除封禁会在联盟的所有群生效”；不填用默认提示 */
  removeConfirm?: string
  /**
   * 新增和编辑用的表单，写法和配置 Schema 一样（每个字段都要有默认值或 optional，用 describe 写说明）。
   * 和 save 一起提供后，后台会显示“新增”按钮；再提供 load 就可以编辑已有的行。
   * 富内容字段用 richMessage()，后台会显示文字、图片、按钮的编辑器。
   */
  form?: F
  /** 读取一行的表单值，用于编辑；行不存在时返回 undefined */
  load?(chatId: number, key: string): Promise<Partial<z.input<F>> | undefined>
  /**
   * 保存表单。key 为 null 表示新增，否则是正在编辑的行。values 已经按 form 校验过。
   * 不能保存时抛出 DataViewError（message 会显示给后台用户）。平台会自动写操作日志。
   * 可以返回这一行的 key（新增时用于日志）。
   */
  save?(
    chatId: number,
    key: string | null,
    values: z.output<F>,
    by: { id: number; name: string },
    // biome-ignore lint/suspicious/noConfusingVoidType: 允许不返回任何值的 async 函数
  ): Promise<string | undefined | void>
  /** “新增”按钮的文字，例如“添加关键词”“发起抽奖”；不填显示“新增” */
  createLabel?: string
}

/** 一种语言的文本：键 → 文本，文本里可以用 {name} 这样的变量 */
export type Messages = Record<string, string>

export interface PluginI18n {
  /**
   * 取文本并替换变量。target 传 ctx 时按 ctx.meijiji.locale 选语言，也可以直接传语言标签。
   * 插件没有该语言时用默认语言（平台默认语言，或 locales 里的第一种）；仍找不到时返回 key 本身。
   */
  t(target: MeijijiContext | string, key: string, params?: Record<string, string | number>): string
  /** 某个聊天当前使用的语言，用于没有 ctx 的场景（如定时任务） */
  chatLocale(chatId: number): Promise<string>
  /** 插件提供了哪些语言 */
  readonly locales: readonly string[]
}

export interface PluginDefinition<C extends z.ZodObject = z.ZodObject> {
  /** 唯一 ID：小写字母开头，可含小写字母、数字、短横线，2–32 个字符 */
  id: string
  /** 显示名称 */
  name?: string
  version: string
  description?: string
  /** 生效的聊天类型；不填表示所有类型（包括没有聊天的 update，如 inline_query） */
  scope?: ChatType[]
  /** 优先级，数字越大越先处理；默认 0 */
  priority?: number
  /** 在群里是否默认启用；默认 true */
  enabledByDefault?: boolean
  /** 配置 Schema。每个字段都必须有默认值或是 optional */
  config?: C
  /**
   * 插件文本的多语言版本，用 i18n.t(ctx, key) 取用。例：
   * { 'zh-CN': { hello: '你好 {name}' }, en: { hello: 'Hello {name}' } }
   */
  locales?: Record<string, Messages>
  /**
   * 数据库迁移，键是迁移名（按名字排序执行，建议 001_init、002_add_xxx），平台启动时自动执行未执行过的迁移。
   * 表名必须以「插件 ID（短横线换成下划线）+ 下划线」开头，例如插件 daily-report 的表叫 daily_report_xxx。
   */
  migrations?: Record<string, Migration>
  setup(ctx: PluginSetupContext<z.output<C>>): void | Promise<void>

  /* ---------- 生命周期钩子（都可选，ctx 与 setup 拿到的相同） ---------- */

  /** 第一次在某个 Bot 上加载时调用（以前从没加载过这个插件），可用来初始化数据 */
  onInstall?(ctx: PluginSetupContext<z.output<C>>): void | Promise<void>
  /** 版本号变化后第一次加载时调用，可用来迁移数据；fromVersion 是之前运行的版本 */
  onUpgrade?(ctx: PluginSetupContext<z.output<C>>, fromVersion: string): void | Promise<void>
  /** 平台开始接收消息前调用，此时 Bot 信息已就绪 */
  onStart?(ctx: PluginSetupContext<z.output<C>>): void | Promise<void>
  /** 平台停止时调用，可用来释放资源；出错只记日志 */
  onStop?(ctx: PluginSetupContext<z.output<C>>): void | Promise<void>
  /** 管理员在某个聊天启用插件后调用 */
  onEnable?(ctx: PluginSetupContext<z.output<C>>, chatId: number): void | Promise<void>
  /** 管理员在某个聊天停用插件后调用 */
  onDisable?(ctx: PluginSetupContext<z.output<C>>, chatId: number): void | Promise<void>
}

/** 定义插件。只做类型推导，原样返回 */
// biome-ignore lint/complexity/noBannedTypes: 没有配置时用空对象 Schema
export function definePlugin<C extends z.ZodObject = z.ZodObject<{}>>(
  definition: PluginDefinition<C>,
): PluginDefinition<C> {
  return definition
}

// biome-ignore lint/suspicious/noExplicitAny: 平台需要存放配置类型各不相同的插件
export type AnyPlugin = PluginDefinition<any>

/** 配置校验失败 */
export class ConfigValidationError extends Error {
  constructor(
    message: string,
    readonly issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
  ) {
    super(message)
    this.name = 'ConfigValidationError'
  }
}

export * from './ai.ts'
export * from './moderation.ts'
export * from './net.ts'
export * from './rich.ts'
export * from './utils.ts'
