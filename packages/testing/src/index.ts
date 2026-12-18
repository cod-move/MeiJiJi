/**
 * @meijiji/testing — 不连 Telegram 就能测试插件。
 *
 * createTestBot() 会创建一个使用内存存储和假时钟的平台，拦截所有 Bot API 请求并记录下来，
 * 再提供构造 update 的辅助方法。
 */
import {
  type AdminOptions,
  type BotInstance,
  createLogger,
  createPlatform,
  type LogLevel,
  type Platform,
  SqliteStorage,
  type Storage,
} from '@meijiji/core'
import type { AiProvider, AnyPlugin } from '@meijiji/sdk'
import type { Transformer } from 'grammy'
import type { BotFullInfo, Chat, Message, MessageEntity, Update, User } from 'grammy/types'
import { sharedPgliteStorage } from './pglite.ts'

export { createPglite, createPgliteStorage, pglitePool, sharedPgliteStorage } from './pglite.ts'

export interface ApiCall {
  method: string
  // biome-ignore lint/suspicious/noExplicitAny: 各方法的参数结构不同，测试里按需断言
  payload: Record<string, any>
  /** 假 API 返回的结果，例如 copyMessage 的 { message_id }；调用失败时为 undefined */
  // biome-ignore lint/suspicious/noExplicitAny: 同上
  result?: any
}

export type MemberStatus = 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked'

export interface TestBotOptions {
  plugins: AnyPlugin[]
  superusers?: number[]
  locale?: 'zh-CN' | 'en'
  /** 假时钟的起始时间，默认 2026-01-01T00:00:00Z */
  startTime?: number
  /** 默认每个 TestBot 用一份新的内存 SQLite；要模拟重启（例如测试 onUpgrade、数据库迁移）请传同一个存储 */
  storage?: Storage
  /** 默认 silent，调试时可设为 debug */
  logLevel?: LogLevel
  /** 操作日志保留天数，默认 90 */
  auditRetentionDays?: number
  /** 平台公网地址，插件的 http.url() 用它拼接；默认 https://bot.example.com */
  publicUrl?: string
  /** 假的 AI 接入，例如 { name: 'fake', model: 'fake', chat: async (m) => ({ text: 'hi', model: 'fake' }) } */
  ai?: AiProvider
  /** 开启 Web 后台的接口（true 等于 {}）；默认不开启 */
  admin?: AdminOptions | boolean
}

export interface TestRequestInit {
  /** 对象会被序列化为 JSON 并加上 content-type: application/json */
  body?: string | object
  headers?: Record<string, string>
}

export const TEST_BOT_INFO = {
  id: 1000,
  is_bot: true,
  first_name: 'Test Bot',
  username: 'test_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
} as BotFullInfo

/** getChat 返回的群默认权限：不允许普通成员改群信息、置顶 */
export const DEFAULT_GROUP_PERMISSIONS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_change_info: false,
  can_invite_users: true,
  can_pin_messages: false,
  can_manage_topics: false,
}

export class TestBot {
  readonly calls: ApiCall[] = []
  readonly platform: Platform
  readonly instance: BotInstance
  private now: number
  private updateId = 0
  private messageId = 0
  private nextUserId = 10_000
  private nextGroupId = -1_000_000_000_000
  private readonly members = new Map<string, MemberStatus>()
  /** channel() 创建的频道，getChat 可以按 ID 或 @用户名 查到 */
  private readonly channels = new Map<number, Chat.ChannelChat>()
  private readonly failures: Array<{ method: string; error_code: number; description: string }> = []

  constructor(options: TestBotOptions) {
    this.now = options.startTime ?? Date.UTC(2026, 0, 1)
    const transformer: Transformer = async (_prev, method, payload) => {
      const p = (payload ?? {}) as Record<string, unknown>
      const call: ApiCall = { method, payload: p }
      this.calls.push(call)
      const failure = this.failures.findIndex((f) => f.method === method)
      if (failure >= 0) {
        const [f] = this.failures.splice(failure, 1)
        return { ok: false, error_code: f?.error_code, description: f?.description } as never
      }
      if (
        method === 'getChat' &&
        this.findChannel(p.chat_id) === undefined &&
        String(p.chat_id).startsWith('@')
      ) {
        return { ok: false, error_code: 400, description: 'Bad Request: chat not found' } as never
      }
      call.result = this.fakeResult(method, p)
      return { ok: true, result: call.result } as never
    }
    this.platform = createPlatform({
      bots: [{ token: `${TEST_BOT_INFO.id}:TEST`, botInfo: TEST_BOT_INFO }],
      plugins: options.plugins,
      storage: options.storage ?? new SqliteStorage(':memory:'),
      superusers: options.superusers,
      locale: options.locale,
      logger: createLogger({ level: options.logLevel ?? 'silent' }),
      clock: () => this.now,
      apiTransformers: [transformer],
      // 测试里不限流，否则发送会按真实时间排队等待
      sendLimits: { globalPerSecond: 1e6, groupPerMinute: 1e6, privatePerSecond: 1e6 },
      publicUrl: options.publicUrl ?? 'https://bot.example.com',
      auditRetentionDays: options.auditRetentionDays,
      ai: options.ai,
      admin: options.admin === true ? {} : options.admin || undefined,
    })
    this.instance = this.platform.bots[0] as BotInstance
  }

  /* ---------------- 时间 ---------------- */

  get time(): number {
    return this.now
  }

  /** 拨快假时钟，并执行到期的延时任务 */
  async advance(ms: number): Promise<number> {
    this.now += ms
    const done = await this.platform.runDueJobs()
    await this.instance.settle()
    return done
  }

  /* ---------------- 构造实体 ---------------- */

  user(partial: Partial<User> = {}): User {
    return { id: this.nextUserId++, is_bot: false, first_name: 'User', ...partial }
  }

  group(partial: Partial<Chat.SupergroupChat> = {}): Chat.SupergroupChat {
    return { id: this.nextGroupId--, type: 'supergroup', title: 'Test Group', ...partial }
  }

  /** 创建一个频道；getChat 可以用它的 ID 或 @用户名 查到 */
  channel(partial: Partial<Chat.ChannelChat> = {}): Chat.ChannelChat {
    const chat: Chat.ChannelChat = {
      id: this.nextGroupId--,
      type: 'channel',
      title: 'Test Channel',
      ...partial,
    }
    this.channels.set(chat.id, chat)
    return chat
  }

  private findChannel(chatId: unknown): Chat.ChannelChat | undefined {
    const ref = String(chatId)
    if (ref.startsWith('@')) return [...this.channels.values()].find((c) => `@${c.username}` === ref)
    return this.channels.get(Number(chatId))
  }

  privateChat(user: User): Chat.PrivateChat {
    return { id: user.id, type: 'private', first_name: user.first_name }
  }

  /** 设置 getChatMember 的返回值，默认所有人都是 member */
  setMember(chatId: number, userId: number, status: MemberStatus): void {
    this.members.set(`${chatId}:${userId}`, status)
  }

  /* ---------------- 发送 update ---------------- */

  async receive(update: Omit<Update, 'update_id'>): Promise<void> {
    await this.instance.bot.handleUpdate({ update_id: ++this.updateId, ...update } as Update)
    // 插件用 background() 启动的任务也等它做完，测试里可以直接断言结果
    await this.instance.settle()
  }

  /**
   * 用户发送文本；以 / 开头时自动加上 bot_command 实体。
   * extra 可以补充任意消息字段，例如 { entities }、{ forward_origin }。
   */
  async message(chat: Chat, from: User, text: string, extra: Partial<Message> = {}): Promise<Message> {
    const entities: MessageEntity[] = []
    const command = /^\/\S+/.exec(text)
    if (command) entities.push({ type: 'bot_command', offset: 0, length: command[0].length })
    const message = {
      ...this.baseMessage(chat, from),
      text,
      ...(entities.length ? { entities } : {}),
      ...extra,
    } as Message
    await this.receive({ message } as Omit<Update, 'update_id'>)
    return message
  }

  /** 回复某条消息（管理命令常用回复来指定目标用户） */
  reply(chat: Chat, from: User, text: string, to: Message, extra: Partial<Message> = {}): Promise<Message> {
    return this.message(chat, from, text, { reply_to_message: to, ...extra } as Partial<Message>)
  }

  /** 用户点击消息上的内联按钮 */
  async callback(chat: Chat, from: User, data: string, messageId: number): Promise<void> {
    await this.receive({
      callback_query: {
        id: String(++this.updateId),
        from,
        chat_instance: 'test',
        data,
        message: {
          message_id: messageId,
          date: Math.floor(this.now / 1000),
          chat,
          from: TEST_BOT_INFO,
          text: '',
        },
      },
    } as Omit<Update, 'update_id'>)
  }

  /** 新成员入群（service message） */
  async newMembers(chat: Chat, users: User[], from: User = users[0] as User): Promise<Message> {
    const message = { ...this.baseMessage(chat, from), new_chat_members: users } as Message
    await this.receive({ message } as Omit<Update, 'update_id'>)
    return message
  }

  /* ---------------- 断言辅助 ---------------- */

  callsOf(method: string): ApiCall[] {
    return this.calls.filter((c) => c.method === method)
  }

  /** 所有 sendMessage 的文本 */
  sentTexts(): string[] {
    return this.callsOf('sendMessage').map((c) => String(c.payload.text))
  }

  lastText(): string | undefined {
    return this.sentTexts().at(-1)
  }

  /** 最近一次调用某个方法的参数 */
  lastCall(method: string): ApiCall['payload'] | undefined {
    return this.callsOf(method).at(-1)?.payload
  }

  /** 最近一次发送或编辑的、带内联按钮的消息里所有按钮的 callback_data */
  lastButtons(): string[] {
    const markup = this.calls
      .filter((c) => c.method === 'sendMessage' || c.method === 'editMessageText')
      .map((c) => c.payload.reply_markup)
      .filter((m) => m?.inline_keyboard)
      .at(-1)
    return (markup?.inline_keyboard ?? [])
      .flat()
      .map((b: { callback_data?: string }) => b.callback_data ?? '')
  }

  /** 最近发送的消息 ID（插件发出的消息会被分配递增的 ID） */
  get lastMessageId(): number {
    return this.messageId
  }

  /**
   * 让接下来对某个 Bot API 方法的调用失败（插件会收到 GrammyError），用于测试错误处理。
   * 例：t.failOn('copyMessage', 403, 'Forbidden: bot was blocked by the user')
   */
  failOn(method: string, error_code: number, description: string, times = 1): void {
    for (let i = 0; i < times; i++) this.failures.push({ method, error_code, description })
  }

  /* ---------------- HTTP ---------------- */

  /**
   * 向平台的 HTTP 路由发请求（不经过网络）。path 是完整路径，
   * 插件路由的路径可以用插件 http.url() 生成的地址，也可以写成 /b/<botId>/<插件 ID>/...
   */
  request(method: string, path: string, init: TestRequestInit = {}): Promise<Response> {
    const url = new URL(path, 'https://bot.example.com')
    const headers = new Headers(init.headers)
    let body: string | undefined
    if (typeof init.body === 'string') body = init.body
    else if (init.body !== undefined) {
      body = JSON.stringify(init.body)
      if (!headers.has('content-type')) headers.set('content-type', 'application/json')
    }
    return this.platform.http.handle(new Request(url, { method, headers, body }))
  }

  clearCalls(): void {
    this.calls.length = 0
  }

  async dispose(): Promise<void> {
    await this.platform.stop()
  }

  /* ---------------- 内部 ---------------- */

  private baseMessage(chat: Chat, from: User) {
    return { message_id: ++this.messageId, date: Math.floor(this.now / 1000), chat, from }
  }

  private fakeResult(method: string, p: Record<string, unknown>): unknown {
    switch (method) {
      case 'getMe':
        return TEST_BOT_INFO
      case 'sendMessage': {
        const chatId = Number(p.chat_id)
        const chat =
          chatId > 0
            ? { id: chatId, type: 'private', first_name: 'User' }
            : { id: chatId, type: 'supergroup', title: 'Test Group' }
        return {
          message_id: ++this.messageId,
          date: Math.floor(this.now / 1000),
          chat,
          from: TEST_BOT_INFO,
          text: p.text,
        }
      }
      case 'sendPhoto':
      case 'sendVideo':
      case 'sendAnimation':
      case 'sendDocument': {
        const id = ++this.messageId
        const chatId = Number(p.chat_id)
        const file =
          typeof p[MEDIA_FIELD[method] as string] === 'string'
            ? String(p[MEDIA_FIELD[method] as string])
            : `uploaded-${id}`
        const media = { file_id: file, file_unique_id: file }
        const field = MEDIA_FIELD[method] as string
        return {
          message_id: id,
          date: Math.floor(this.now / 1000),
          chat:
            chatId > 0
              ? { id: chatId, type: 'private', first_name: 'User' }
              : { id: chatId, type: 'supergroup', title: 'Test Group' },
          from: TEST_BOT_INFO,
          ...(p.caption ? { caption: p.caption } : {}),
          [field]: field === 'photo' ? [{ ...media, width: 1, height: 1 }] : media,
        }
      }
      case 'copyMessage':
      case 'forwardMessage':
        return { message_id: ++this.messageId }
      case 'getChat': {
        const channel = this.findChannel(p.chat_id)
        if (channel) return channel
        const id = Number(p.chat_id)
        return {
          id,
          type: id > 0 ? 'private' : 'supergroup',
          title: 'Test Group',
          permissions: DEFAULT_GROUP_PERMISSIONS,
        }
      }
      case 'createInvoiceLink':
        return `https://t.me/$invoice-${++this.messageId}`
      case 'createChatInviteLink':
        return {
          invite_link: `https://t.me/+invite${++this.messageId}`,
          creator: TEST_BOT_INFO,
          name: p.name,
          creates_join_request: p.creates_join_request ?? false,
          expire_date: p.expire_date,
          is_primary: false,
          is_revoked: false,
        }
      case 'getChatAdministrators': {
        const admins = []
        for (const [key, status] of this.members) {
          const [chatId, userId] = key.split(':')
          if (chatId !== String(p.chat_id) || (status !== 'creator' && status !== 'administrator')) continue
          admins.push({ status, user: { id: Number(userId), is_bot: false, first_name: 'User' } })
        }
        return admins
      }
      case 'getChatMember': {
        const status = this.members.get(`${p.chat_id}:${p.user_id}`) ?? 'member'
        return { status, user: { id: Number(p.user_id), is_bot: false, first_name: 'User' } }
      }
      default:
        return true
    }
  }
}

/** 发送媒体的方法对应的参数名和消息字段名 */
const MEDIA_FIELD: Record<string, string> = {
  sendPhoto: 'photo',
  sendVideo: 'video',
  sendAnimation: 'animation',
  sendDocument: 'document',
}

/** 创建测试用 Bot，并完成插件加载 */
export async function createTestBot(options: TestBotOptions): Promise<TestBot> {
  // MEIJIJI_TEST_DB=pglite 时默认存储换成 PostgreSQL（PGlite），用来检查插件的 SQL 在 PostgreSQL 上也能跑
  if (!options.storage && process.env.MEIJIJI_TEST_DB === 'pglite') {
    options = { ...options, storage: await sharedPgliteStorage() }
  }
  const t = new TestBot(options)
  await t.platform.init()
  return t
}
