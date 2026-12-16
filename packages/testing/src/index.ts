/**
 * @tgp/testing — 不连 Telegram 就能测试插件。
 *
 * createTestBot() 会创建一个使用内存存储和假时钟的平台，拦截所有 Bot API 请求并记录下来，
 * 再提供构造 update 的辅助方法。
 */
import {
  type BotInstance,
  createLogger,
  createPlatform,
  type LogLevel,
  MemoryStorage,
  type Platform,
} from '@tgp/core'
import type { AnyPlugin } from '@tgp/sdk'
import type { Transformer } from 'grammy'
import type { BotFullInfo, Chat, Message, MessageEntity, Update, User } from 'grammy/types'

export interface ApiCall {
  method: string
  // biome-ignore lint/suspicious/noExplicitAny: 各方法的参数结构不同，测试里按需断言
  payload: Record<string, any>
}

export type MemberStatus = 'creator' | 'administrator' | 'member' | 'restricted' | 'left' | 'kicked'

export interface TestBotOptions {
  plugins: AnyPlugin[]
  superusers?: number[]
  locale?: 'zh-CN' | 'en'
  /** 假时钟的起始时间，默认 2026-01-01T00:00:00Z */
  startTime?: number
  /** 默认 silent，调试时可设为 debug */
  logLevel?: LogLevel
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

  constructor(options: TestBotOptions) {
    this.now = options.startTime ?? Date.UTC(2026, 0, 1)
    const transformer: Transformer = async (_prev, method, payload) => {
      const p = (payload ?? {}) as Record<string, unknown>
      this.calls.push({ method, payload: p })
      return { ok: true, result: this.fakeResult(method, p) } as never
    }
    this.platform = createPlatform({
      bots: [{ token: `${TEST_BOT_INFO.id}:TEST`, botInfo: TEST_BOT_INFO }],
      plugins: options.plugins,
      storage: new MemoryStorage(),
      superusers: options.superusers,
      locale: options.locale,
      logger: createLogger({ level: options.logLevel ?? 'silent' }),
      clock: () => this.now,
      apiTransformers: [transformer],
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
    return this.platform.runDueJobs()
  }

  /* ---------------- 构造实体 ---------------- */

  user(partial: Partial<User> = {}): User {
    return { id: this.nextUserId++, is_bot: false, first_name: 'User', ...partial }
  }

  group(partial: Partial<Chat.SupergroupChat> = {}): Chat.SupergroupChat {
    return { id: this.nextGroupId--, type: 'supergroup', title: 'Test Group', ...partial }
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
  }

  /** 用户发送文本；以 / 开头时自动加上 bot_command 实体 */
  async message(chat: Chat, from: User, text: string): Promise<Message> {
    const entities: MessageEntity[] = []
    const command = /^\/\S+/.exec(text)
    if (command) entities.push({ type: 'bot_command', offset: 0, length: command[0].length })
    const message = {
      ...this.baseMessage(chat, from),
      text,
      ...(entities.length ? { entities } : {}),
    } as Message
    await this.receive({ message } as Omit<Update, 'update_id'>)
    return message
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
      case 'getChatMember': {
        const status = this.members.get(`${p.chat_id}:${p.user_id}`) ?? 'member'
        return { status, user: { id: Number(p.user_id), is_bot: false, first_name: 'User' } }
      }
      default:
        return true
    }
  }
}

/** 创建测试用 Bot，并完成插件加载 */
export async function createTestBot(options: TestBotOptions): Promise<TestBot> {
  const t = new TestBot(options)
  await t.platform.init()
  return t
}
