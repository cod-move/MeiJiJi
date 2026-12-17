import type { Context } from 'grammy'
import type { ChatPermissions, User } from 'grammy/types'

/** 把模板里的 {name} 替换成 vars.name；没有对应变量时保留原样 */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole))
}

/** 转义 HTML 特殊字符，用于 parse_mode: 'HTML' 的消息 */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 截断到最多 max 个字符（按码点计算，不会切坏 emoji），超出时以 … 结尾 */
export function truncate(text: string, max: number): string {
  const chars = [...text]
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

/** 用户显示名：名 + 姓 */
export function displayName(user: { first_name: string; last_name?: string }): string {
  return user.last_name ? `${user.first_name} ${user.last_name}` : user.first_name
}

/* ---------------- 时长 ---------------- */

const UNITS: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
}

/**
 * 解析时长，返回毫秒；格式不对返回 null。
 * 支持 30s、10m、2h、3d、1w 以及组合写法 1h30m。
 */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase()
  if (!/^(\d+[smhdw])+$/.test(text)) return null
  let total = 0
  for (const [, n, unit] of text.matchAll(/(\d+)([smhdw])/g)) {
    total += Number(n) * (UNITS[unit as string] ?? 0)
  }
  return total > 0 ? total : null
}

/** 把毫秒格式化成“1天2小时”这样的中文时长 */
export function formatDuration(ms: number): string {
  const parts: string[] = []
  let rest = Math.round(ms / 1000)
  for (const [unit, label] of [
    [604_800, '周'],
    [86_400, '天'],
    [3_600, '小时'],
    [60, '分钟'],
    [1, '秒'],
  ] as const) {
    if (rest >= unit) {
      parts.push(`${Math.floor(rest / unit)}${label}`)
      rest %= unit
    }
  }
  return parts.join('') || '0秒'
}

/** 如果 text 以时长开头，取出时长并返回剩余文本 */
export function takeDuration(text: string): { duration: number | null; rest: string } {
  const [first = '', ...others] = text.trim().split(/\s+/)
  const duration = parseDuration(first)
  return duration === null ? { duration: null, rest: text.trim() } : { duration, rest: others.join(' ') }
}

/* ---------------- 命令目标用户 ---------------- */

export interface TargetUser {
  id: number
  name: string
  isBot: boolean
}

/**
 * 解析管理命令的目标用户，按以下顺序：
 * 1. 回复的那条消息的发送者
 * 2. 参数开头的文字提及（没有用户名的用户被 @ 时会产生 text_mention）
 * 3. 参数开头的数字用户 ID
 *
 * 注意：Bot API 不能把 @username 解析成用户 ID，所以普通的 @username 不支持。
 * args 是命令后面的文本（ctx.match），返回值 rest 是去掉目标后剩下的文本。
 */
export function parseTarget(ctx: Context, args: string): { target: TargetUser | null; rest: string } {
  const msg = ctx.msg
  const reply = msg?.reply_to_message
  // 话题群里不回复时，reply_to_message 会指向话题的创建消息，要排除
  if (reply?.from && !reply.forum_topic_created && !reply.sender_chat) {
    return { target: toTarget(reply.from), rest: args.trim() }
  }

  const trimmed = args.trim()
  const text = msg?.text ?? ''
  for (const entity of msg?.entities ?? []) {
    if (entity.type !== 'text_mention') continue
    const mentioned = text.slice(entity.offset, entity.offset + entity.length)
    if (trimmed.startsWith(mentioned)) {
      return { target: toTarget(entity.user), rest: trimmed.slice(mentioned.length).trim() }
    }
  }

  const idMatch = /^(\d{1,15})(?:\s+|$)([\s\S]*)$/.exec(trimmed)
  if (idMatch) {
    const id = Number(idMatch[1])
    return { target: { id, name: String(id), isBot: false }, rest: (idMatch[2] ?? '').trim() }
  }
  return { target: null, rest: trimmed }
}

function toTarget(user: User): TargetUser {
  return { id: user.id, name: displayName(user), isBot: user.is_bot }
}

/* ---------------- 权限 ---------------- */

/** 禁言：关闭所有发言权限 */
export const MUTED_PERMISSIONS: ChatPermissions = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
}

/** 所有发言权限都打开（群本身的默认权限仍然生效） */
export const FULL_SEND_PERMISSIONS: ChatPermissions = {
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
}

/**
 * 解除限制时应恢复成群的默认权限，而不是全部打开，
 * 否则会让成员拥有比群默认设置更多的权限。
 */
export async function getDefaultPermissions(
  ctx: Pick<Context, 'api'>,
  chatId: number,
): Promise<ChatPermissions> {
  try {
    const chat = await ctx.api.getChat(chatId)
    return chat.permissions ?? FULL_SEND_PERMISSIONS
  } catch {
    return FULL_SEND_PERMISSIONS
  }
}

/** 目标用户是不是群管理员或群主（管理命令不能作用于他们） */
export async function isChatAdmin(
  ctx: Pick<Context, 'api'>,
  chatId: number,
  userId: number,
): Promise<boolean> {
  try {
    const member = await ctx.api.getChatMember(chatId, userId)
    return member.status === 'administrator' || member.status === 'creator'
  } catch {
    return false
  }
}

/** Telegram 的 until_date：少于 30 秒或超过 366 天都视为永久，这里统一转换 */
export function untilDate(now: number, durationMs: number | null): number | undefined {
  if (durationMs === null) return undefined
  return Math.floor((now + durationMs) / 1000)
}

/* ---------------- 时区 ---------------- */

/** 是否是有效的 IANA 时区名，例如 Asia/Shanghai、UTC */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

export interface ZonedTime {
  year: number
  /** 1–12 */
  month: number
  day: number
  hour: number
  minute: number
}

const zonedFormatters = new Map<string, Intl.DateTimeFormat>()

/** 某个时刻在指定时区的年月日时分 */
export function toZonedTime(ms: number, timeZone: string): ZonedTime {
  let fmt = zonedFormatters.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
    zonedFormatters.set(timeZone, fmt)
  }
  const parts = Object.fromEntries(fmt.formatToParts(ms).map((p) => [p.type, p.value]))
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  }
}

/** 指定时区的年月日时分对应的时刻（毫秒）。夏令时跳过的时间按跳过后的时间算 */
export function fromZonedTime(time: ZonedTime, timeZone: string): number {
  const asUtc = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute)
  const offset = (ms: number) => {
    const z = toZonedTime(ms, timeZone)
    return Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute) - Math.floor(ms / 60_000) * 60_000
  }
  const first = asUtc - offset(asUtc)
  const second = asUtc - offset(first)
  return second
}

/** 格式化为 YYYY-MM-DD HH:MM（指定时区） */
export function formatZonedTime(ms: number, timeZone: string): string {
  const z = toZonedTime(ms, timeZone)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${z.year}-${p(z.month)}-${p(z.day)} ${p(z.hour)}:${p(z.minute)}`
}

/**
 * 给数据视图（dataView）用的分页：先按 query 过滤（默认对每个值做不区分大小写的包含匹配），再截取一页。
 * 适合数据存在 kv 里、条数不多的插件；数据在数据库里的请直接用 SQL 分页。
 */
export function paginate<T>(
  all: readonly T[],
  options: { offset: number; limit: number; query?: string },
  text: (item: T) => Array<string | number | null | undefined>,
): { items: T[]; total: number } {
  const q = options.query?.trim().toLowerCase()
  const matched = q
    ? all.filter((item) =>
        text(item).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q)),
      )
    : all
  return { items: matched.slice(options.offset, options.offset + options.limit), total: matched.length }
}
