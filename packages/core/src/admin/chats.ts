import type { MeijijiContext } from '@meijiji/sdk'
import type { Api, Middleware } from 'grammy'
import type { Chat } from 'grammy/types'
import type { Clock } from '../kv.ts'
import type { CoreLogger } from '../logger.ts'
import type { Storage } from '../storage/types.ts'

/** Bot 所在的群或频道 */
export interface KnownChat {
  id: number
  type: 'group' | 'supergroup' | 'channel'
  title: string
  username?: string
  /** 最近一次记录的时间（毫秒） */
  seenAt: number
}

/** 隔多久重新记录一次群信息、刷新管理员名单 */
const REFRESH_MS = 24 * 60 * 60_000
const ADMIN_STATUSES = new Set(['creator', 'administrator'])

const isManaged = (chat: Chat): chat is Chat.GroupChat | Chat.SupergroupChat | Chat.ChannelChat =>
  chat.type === 'group' || chat.type === 'supergroup' || chat.type === 'channel'

/**
 * 记录每个 Bot 所在的群和频道，以及每个群的管理员（用于 Web 后台列出“我管理的群”）。
 * 管理员名单每天用 getChatAdministrators 刷新一次，并根据 chat_member 更新随时增减；
 * 后台每次访问时还会用 getChatMember 再确认一遍，所以这里的名单只是候选。
 */
export class ChatRegistry {
  /** 最近记录过的群，避免每条消息都写存储 */
  private readonly recent = new Map<string, { title: string; at: number }>()
  private readonly locks = new Map<string, Promise<unknown>>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly logger: CoreLogger,
  ) {}

  private chatsNs(botId: string) {
    return `chats:${botId}`
  }

  private adminsNs(botId: string) {
    return `chat-admins:${botId}`
  }

  /** 同一个键的读改写排队执行 */
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.locks.get(key) ?? Promise.resolve()).then(fn, fn)
    const tail = run.catch(() => {})
    this.locks.set(key, tail)
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key)
    })
    return run
  }

  async list(botId: string): Promise<KnownChat[]> {
    const rows = await this.storage.kvList(this.chatsNs(botId), this.clock())
    return rows.map((r) => r.value as KnownChat).sort((a, b) => a.title.localeCompare(b.title))
  }

  async get(botId: string, chatId: number): Promise<KnownChat | undefined> {
    return (await this.storage.kvGet(this.chatsNs(botId), String(chatId), this.clock())) as
      | KnownChat
      | undefined
  }

  /** 用户可能管理的群（候选，需要再确认） */
  async candidatesFor(botId: string, userId: number): Promise<number[]> {
    return (
      ((await this.storage.kvGet(this.adminsNs(botId), `user:${userId}`, this.clock())) as number[]) ?? []
    )
  }

  /** 记录群信息；返回 true 表示是新群或者很久没刷新，需要刷新管理员名单 */
  async touch(
    botId: string,
    chat: Chat.GroupChat | Chat.SupergroupChat | Chat.ChannelChat,
  ): Promise<boolean> {
    const key = `${botId}:${chat.id}`
    const now = this.clock()
    const recent = this.recent.get(key)
    if (recent && recent.title === chat.title && now - recent.at < REFRESH_MS) return false
    const known = await this.get(botId, chat.id)
    const stale = !known || now - known.seenAt >= REFRESH_MS
    if (!known || stale || known.title !== chat.title || known.username !== chat.username) {
      const entry: KnownChat = { id: chat.id, type: chat.type, title: chat.title, seenAt: now }
      if (chat.username) entry.username = chat.username
      await this.storage.kvSet(this.chatsNs(botId), String(chat.id), entry, null)
    }
    this.recent.set(key, { title: chat.title, at: stale ? now : (known?.seenAt ?? now) })
    return stale
  }

  /** Bot 离开了群：删除记录和管理员名单 */
  async remove(botId: string, chatId: number): Promise<void> {
    this.recent.delete(`${botId}:${chatId}`)
    await this.storage.kvDelete(this.chatsNs(botId), String(chatId))
    await this.setAdmins(botId, chatId, [])
  }

  /** 用 getChatAdministrators 刷新管理员名单 */
  async refreshAdmins(botId: string, api: Api, chatId: number): Promise<void> {
    const admins = await api.getChatAdministrators(chatId)
    await this.setAdmins(
      botId,
      chatId,
      admins.filter((m) => !m.user.is_bot).map((m) => m.user.id),
    )
  }

  async setAdmins(botId: string, chatId: number, userIds: number[]): Promise<void> {
    const ns = this.adminsNs(botId)
    await this.locked(`${ns}:chat:${chatId}`, async () => {
      const before = ((await this.storage.kvGet(ns, `chat:${chatId}`, this.clock())) as number[]) ?? []
      const after = new Set(userIds)
      for (const id of before) if (!after.has(id)) await this.noteAdmin(botId, chatId, id, false)
      for (const id of after) await this.noteAdmin(botId, chatId, id, true)
      if (after.size > 0) await this.storage.kvSet(ns, `chat:${chatId}`, [...after], null)
      else await this.storage.kvDelete(ns, `chat:${chatId}`)
    })
  }

  /** 记录（或取消记录）某人是某个群的管理员 */
  async noteAdmin(botId: string, chatId: number, userId: number, isAdmin: boolean): Promise<void> {
    const ns = this.adminsNs(botId)
    await this.locked(`${ns}:user:${userId}`, async () => {
      const chats = new Set(await this.candidatesFor(botId, userId))
      if (chats.has(chatId) === isAdmin) return
      if (isAdmin) chats.add(chatId)
      else chats.delete(chatId)
      if (chats.size > 0) await this.storage.kvSet(ns, `user:${userId}`, [...chats], null)
      else await this.storage.kvDelete(ns, `user:${userId}`)
    })
  }

  /** 挂在每个 Bot 上的中间件；耗时的刷新交给 background 在后台做 */
  middleware(botId: string, background: (task: () => Promise<unknown>) => void): Middleware<MeijijiContext> {
    return async (ctx, next) => {
      try {
        const update = ctx.myChatMember
        if (update && isManaged(update.chat)) {
          const status = update.new_chat_member.status
          if (status === 'left' || status === 'kicked') await this.remove(botId, update.chat.id)
          else if (await this.touch(botId, update.chat)) {
            background(() => this.refreshAdmins(botId, ctx.api, update.chat.id))
          }
        } else if (ctx.chat && isManaged(ctx.chat)) {
          const chat = ctx.chat
          if (await this.touch(botId, chat)) background(() => this.refreshAdmins(botId, ctx.api, chat.id))
          const member = ctx.chatMember
          if (member && !member.new_chat_member.user.is_bot) {
            const isAdmin = ADMIN_STATUSES.has(member.new_chat_member.status)
            await this.noteAdmin(botId, chat.id, member.new_chat_member.user.id, isAdmin)
          }
        }
      } catch (err) {
        this.logger.warn('记录群信息失败', err)
      }
      await next()
    }
  }
}
