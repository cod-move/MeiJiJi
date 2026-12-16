import { ROLE_RANK, type Role } from '@tgp/sdk'
import type { Context } from 'grammy'
import type { Clock } from './kv'
import type { CoreLogger } from './logger'

/** Telegram 匿名管理员发言时 from 是这个固定账号 */
const GROUP_ANONYMOUS_BOT = 1087968824

/**
 * 计算发送者在当前聊天中的角色。群成员身份通过 getChatMember 查询并缓存，
 * 收到 chat_member 更新时会主动失效。
 */
export class RoleResolver {
  private readonly cache = new Map<string, { role: Role; at: number }>()

  constructor(
    private readonly superusers: ReadonlySet<number>,
    private readonly clock: Clock,
    private readonly logger: CoreLogger,
    private readonly ttlMs = 5 * 60_000,
  ) {}

  async resolve(botId: string, ctx: Context): Promise<Role> {
    const chat = ctx.chat
    const userId = ctx.from?.id

    if (userId !== undefined && this.superusers.has(userId)) return 'superuser'
    if (!chat) return 'user'
    if (chat.type === 'channel') return 'admin' // 只有管理员能在频道发帖
    if (chat.type === 'private') return 'creator' // 私聊里用户就是这个聊天的主人
    if (ctx.msg?.sender_chat?.id === chat.id) return 'admin' // 匿名管理员
    if (userId === undefined || userId === GROUP_ANONYMOUS_BOT) return 'user'

    const key = `${botId}:${chat.id}:${userId}`
    const cached = this.cache.get(key)
    if (cached && this.clock() - cached.at < this.ttlMs) return cached.role

    let role: Role = 'user'
    try {
      const member = await ctx.api.getChatMember(chat.id, userId)
      role = member.status === 'creator' ? 'creator' : member.status === 'administrator' ? 'admin' : 'user'
    } catch (err) {
      this.logger.warn(`查询成员身份失败 chat=${chat.id} user=${userId}`, err)
      return 'user' // 查询失败不缓存
    }
    this.cache.set(key, { role, at: this.clock() })
    return role
  }

  invalidate(botId: string, chatId: number, userId: number): void {
    this.cache.delete(`${botId}:${chatId}:${userId}`)
  }

  static atLeast(role: Role, min: Role): boolean {
    return ROLE_RANK[role] >= ROLE_RANK[min]
  }
}
