/**
 * @tgp/sdk — 插件作者只需要依赖这个包。
 *
 * 一个插件就是一个 definePlugin({...}) 的返回值：
 * 声明元信息、配置 Schema，在 setup() 里用 grammY 的 Composer 注册处理逻辑。
 */
import type { Api, CommandContext, Composer, Context } from 'grammy'
import type { Message } from 'grammy/types'
import { z } from 'zod'

export type { Api, CommandContext, Composer, Context, Filter, NextFunction } from 'grammy'
// 常用的 grammY 工具直接从 SDK 导出，插件不必再单独依赖 grammy
export { GrammyError, HttpError, InlineKeyboard, Keyboard } from 'grammy'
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

/** 平台挂在每个 ctx 上的请求级信息：ctx.tgp */
export interface TgpRequest {
  /** 当前处理这条 update 的 Bot 的 ID */
  readonly botId: string
  /** 当前发送者在当前聊天中的角色（同一个 update 内只查询一次） */
  getRole(): Promise<Role>
  /** 当前发送者的角色是否不低于 min */
  hasRole(min: Role): Promise<boolean>
}

/** 插件里拿到的 ctx 类型 */
export type TgpContext = Context & { tgp: TgpRequest }

/* ------------------------------------------------------------------ */
/* 插件能用的服务                                                        */
/* ------------------------------------------------------------------ */

export interface KvStore {
  get<T = unknown>(key: string): Promise<T | undefined>
  /** value 必须能被 JSON 序列化；ttl 单位为毫秒 */
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>
  delete(key: string): Promise<void>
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

export type CommandHandler = (ctx: CommandContext<TgpContext>) => unknown

export interface PluginSetupContext<Cfg> {
  readonly plugin: { readonly id: string; readonly version: string }
  readonly botId: string
  /** 直接调用 Bot API（不经过限流队列） */
  readonly api: Api
  /** 插件的全部处理逻辑都挂在这个 Composer 上，用法与 grammY 完全相同 */
  readonly composer: Composer<TgpContext>
  /** 注册命令：自动做权限校验，并加入 /help 和命令菜单 */
  command(names: string | string[], handler: CommandHandler): void
  command(names: string | string[], options: CommandOptions, handler: CommandHandler): void
  readonly config: ConfigAccessor<Cfg>
  readonly kv: PluginKv
  readonly schedule: Scheduler
  readonly events: EventBus
  readonly send: Sender
  readonly logger: Logger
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
  setup(ctx: PluginSetupContext<z.output<C>>): void | Promise<void>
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

/* ------------------------------------------------------------------ */
/* 小工具                                                               */
/* ------------------------------------------------------------------ */

/** 把模板里的 {name} 替换成 vars.name；没有对应变量时保留原样 */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole))
}

/** 用户显示名：名 + 姓 */
export function displayName(user: { first_name: string; last_name?: string }): string {
  return user.last_name ? `${user.first_name} ${user.last_name}` : user.first_name
}
