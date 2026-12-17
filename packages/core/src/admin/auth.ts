import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Clock } from '../kv.ts'
import type { Storage } from '../storage/types.ts'

/** 登录后台的 Telegram 用户 */
export interface AdminUser {
  id: number
  name: string
}

export const SESSION_COOKIE = 'tgp_admin'
/** 一次性登录链接的有效期 */
export const LOGIN_TOKEN_TTL_MS = 5 * 60_000
/** Telegram 登录按钮返回的数据多久内有效 */
const WIDGET_MAX_AGE_S = 60 * 60

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const newSecret = () => randomBytes(32).toString('base64url')

/**
 * 后台登录：一次性登录链接、Telegram 登录按钮、会话 Cookie。
 * 存储里只保存令牌和会话 ID 的哈希，数据库泄露也不能直接拿来登录。
 */
export class AdminAuth {
  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly options: { sessionTtlMs: number; secureCookie: boolean },
  ) {}

  /** 生成一次性登录令牌（Bot 私聊发给用户） */
  async createLoginToken(user: AdminUser): Promise<string> {
    const token = newSecret()
    await this.storage.kvSet('admin:tokens', sha256(token), user, this.clock() + LOGIN_TOKEN_TTL_MS)
    return token
  }

  /** 用掉登录令牌；无效、过期或已经用过时返回 undefined */
  async consumeLoginToken(token: string): Promise<AdminUser | undefined> {
    if (!token || token.length > 128) return undefined
    const key = sha256(token)
    const user = (await this.storage.kvGet('admin:tokens', key, this.clock())) as AdminUser | undefined
    if (user) await this.storage.kvDelete('admin:tokens', key)
    return user
  }

  /**
   * 校验 Telegram 登录按钮返回的数据（https://core.telegram.org/widgets/login#checking-authorization）。
   * 同一份数据只能用一次，防止被截获后重放。
   */
  async verifyWidget(data: Record<string, unknown>, botToken: string): Promise<AdminUser | undefined> {
    const hash = typeof data.hash === 'string' ? data.hash : ''
    const id = Number(data.id)
    const authDate = Number(data.auth_date)
    if (!/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(id) || !Number.isFinite(authDate))
      return undefined
    const checkString = Object.keys(data)
      .filter((k) => k !== 'hash' && data[k] !== undefined && data[k] !== null)
      .sort()
      .map((k) => `${k}=${String(data[k])}`)
      .join('\n')
    const secret = createHash('sha256').update(botToken).digest()
    const expected = createHmac('sha256', secret).update(checkString).digest()
    if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return undefined
    const age = this.clock() / 1000 - authDate
    if (age > WIDGET_MAX_AGE_S || age < -300) return undefined
    const used = sha256(`widget:${hash}`)
    // 同一份登录数据只能用一次；原子操作，多实例同时收到也只有一个能成功
    const now = this.clock()
    if (!(await this.storage.kvSetIfAbsent('admin:widget', used, true, now + WIDGET_MAX_AGE_S * 1000, now))) {
      return undefined
    }
    const first = typeof data.first_name === 'string' ? data.first_name : ''
    const last = typeof data.last_name === 'string' ? data.last_name : ''
    return { id, name: [first, last].filter(Boolean).join(' ') || String(id) }
  }

  /** 创建会话，返回 Set-Cookie 的值 */
  async createSession(user: AdminUser): Promise<string> {
    const sessionId = newSecret()
    await this.storage.kvSet(
      'admin:sessions',
      sha256(sessionId),
      { ...user, createdAt: this.clock() },
      this.clock() + this.options.sessionTtlMs,
    )
    return this.cookie(sessionId, Math.floor(this.options.sessionTtlMs / 1000))
  }

  async getSession(req: Request): Promise<AdminUser | undefined> {
    const sessionId = readCookie(req, SESSION_COOKIE)
    if (!sessionId) return undefined
    const session = (await this.storage.kvGet('admin:sessions', sha256(sessionId), this.clock())) as
      | AdminUser
      | undefined
    return session ? { id: session.id, name: session.name } : undefined
  }

  /** 退出登录，返回清除 Cookie 的 Set-Cookie 值 */
  async destroySession(req: Request): Promise<string> {
    const sessionId = readCookie(req, SESSION_COOKIE)
    if (sessionId) await this.storage.kvDelete('admin:sessions', sha256(sessionId))
    return this.cookie('', 0)
  }

  private cookie(value: string, maxAge: number): string {
    const parts = [
      `${SESSION_COOKIE}=${value}`,
      'Path=/admin',
      `Max-Age=${maxAge}`,
      'HttpOnly',
      'SameSite=Strict',
    ]
    if (this.options.secureCookie) parts.push('Secure')
    return parts.join('; ')
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return undefined
}
