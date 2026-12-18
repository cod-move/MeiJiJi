/**
 * 套餐和订阅（SaaS 模式）。
 *
 * 平台超管在后台定义套餐（包含哪些插件、多少天、价格说明），给群开通或续期；
 * 群主可以申请开通、开始试用。没有生效套餐的群只能用免费套餐里的插件（没有免费套餐就什么插件都不能用）。
 * 关闭 SaaS 模式（默认）时一切照旧，所有插件都能用。
 *
 * 目前不接支付：开通由超管在后台或者在 Bot 私聊里点按钮完成。
 */
import { z } from '@meijiji/sdk'
import type { Clock } from './kv.ts'
import type { Storage } from './storage/types.ts'

const NS = 'saas'
const DAY = 24 * 60 * 60_000
/** 套餐和设置在内存里缓存多久；多实例部署时其他进程最多晚这么久看到修改 */
const CACHE_MS = 15_000

export const planSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{0,31}$/, '套餐 ID 只能用小写字母、数字和短横线，以字母开头，最多 32 个字符'),
  name: z.string().trim().min(1).max(32),
  description: z.string().trim().max(500).default(''),
  /** 价格说明，只用来显示，例如“¥30 / 月” */
  price: z.string().trim().max(64).default(''),
  /** 开通一次默认多少天 */
  days: z.number().int().min(1).max(3650).default(30),
  /** 包含的插件；all 表示全部插件 */
  plugins: z.union([z.literal('all'), z.array(z.string().min(1).max(32)).max(200)]).default('all'),
})
export type Plan = z.output<typeof planSchema>

export const saasSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** 没有订阅（或订阅过期）的群使用的套餐；null 表示不能用任何插件 */
  freePlan: z.string().nullable().default(null),
  /** 群主可以申请试用的套餐；null 表示不提供试用 */
  trialPlan: z.string().nullable().default(null),
  trialDays: z.number().int().min(1).max(90).default(7),
  /** 怎么开通的说明，显示给群主，例如“联系 @your_name 开通” */
  contact: z.string().trim().max(300).default(''),
  /** 显示到期时间用的时区 */
  timezone: z.string().trim().max(64).default('Asia/Shanghai'),
})
export type SaasSettings = z.output<typeof saasSettingsSchema>

export interface Subscription {
  planId: string
  startedAt: number
  /** 到期时间（毫秒）；null 表示永久 */
  expiresAt: number | null
  source: 'admin' | 'trial'
  /** 谁开通的（超管或开始试用的群主） */
  by: { id: number; name: string }
  /** 到期前已经提醒过 */
  reminded?: boolean
  /** 到期后已经通知过 */
  expiredNotified?: boolean
}

export interface ChatPlan {
  /** SaaS 模式没开时为 false，此时所有插件都能用 */
  enabled: boolean
  /** 当前生效的套餐；null 表示没有（不能用任何插件） */
  plan: Plan | null
  /** 生效的是订阅还是免费套餐 */
  source: 'subscription' | 'free' | 'none'
  subscription: Subscription | null
}

export class SaasService {
  private cache?: { at: number; settings: SaasSettings; plans: Plan[] }
  private readonly subCache = new Map<string, { at: number; sub: Subscription | null }>()

  constructor(
    private readonly storage: Storage,
    private readonly clock: Clock,
  ) {}

  private subNs(botId: string) {
    return `${NS}:sub:${botId}`
  }

  private async load() {
    const now = this.clock()
    if (this.cache && now - this.cache.at < CACHE_MS) return this.cache
    const settings = saasSettingsSchema.parse((await this.storage.kvGet(NS, 'settings', now)) ?? {})
    const raw = (await this.storage.kvGet(NS, 'plans', now)) as unknown[] | undefined
    const plans = (raw ?? []).flatMap((p) => {
      const parsed = planSchema.safeParse(p)
      return parsed.success ? [parsed.data] : []
    })
    this.cache = { at: now, settings, plans }
    return this.cache
  }

  async settings(): Promise<SaasSettings> {
    return (await this.load()).settings
  }

  async plans(): Promise<Plan[]> {
    return (await this.load()).plans
  }

  async plan(id: string | null | undefined): Promise<Plan | undefined> {
    return id ? (await this.plans()).find((p) => p.id === id) : undefined
  }

  /** 修改设置；引用了不存在的套餐时抛 RangeError */
  async updateSettings(patch: Partial<SaasSettings>): Promise<SaasSettings> {
    const next = saasSettingsSchema.parse({ ...(await this.settings()), ...patch })
    const ids = new Set((await this.plans()).map((p) => p.id))
    for (const key of ['freePlan', 'trialPlan'] as const) {
      const id = next[key]
      if (id !== null && !ids.has(id)) throw new RangeError(`套餐不存在：${id}`)
    }
    await this.storage.kvSet(NS, 'settings', next, null)
    this.cache = undefined
    return next
  }

  /** 整体替换套餐列表；免费套餐、试用套餐引用的套餐被删掉时一起清空 */
  async setPlans(input: unknown[]): Promise<Plan[]> {
    const plans = z.array(planSchema).max(50).parse(input)
    const ids = new Set<string>()
    for (const p of plans) {
      if (ids.has(p.id)) throw new RangeError(`套餐 ID 重复：${p.id}`)
      ids.add(p.id)
    }
    await this.storage.kvSet(NS, 'plans', plans, null)
    const settings = await this.settings()
    const fix: Partial<SaasSettings> = {}
    if (settings.freePlan && !ids.has(settings.freePlan)) fix.freePlan = null
    if (settings.trialPlan && !ids.has(settings.trialPlan)) fix.trialPlan = null
    this.cache = undefined
    if (Object.keys(fix).length) await this.updateSettings(fix)
    return plans
  }

  async subscription(botId: string, chatId: number): Promise<Subscription | null> {
    const key = `${botId}:${chatId}`
    const now = this.clock()
    const cached = this.subCache.get(key)
    if (cached && now - cached.at < CACHE_MS) return cached.sub
    const sub = ((await this.storage.kvGet(this.subNs(botId), String(chatId), now)) as Subscription) ?? null
    this.subCache.set(key, { at: now, sub })
    if (this.subCache.size > 10_000) this.subCache.clear()
    return sub
  }

  async listSubscriptions(botId: string): Promise<Array<{ chatId: number; subscription: Subscription }>> {
    const rows = await this.storage.kvList(this.subNs(botId), this.clock())
    return rows.map((r) => ({ chatId: Number(r.key), subscription: r.value as Subscription }))
  }

  private async saveSub(botId: string, chatId: number, sub: Subscription | null) {
    if (sub) await this.storage.kvSet(this.subNs(botId), String(chatId), sub, null)
    else await this.storage.kvDelete(this.subNs(botId), String(chatId))
    this.subCache.delete(`${botId}:${chatId}`)
  }

  isActive(sub: Subscription | null): sub is Subscription {
    return !!sub && (sub.expiresAt === null || sub.expiresAt > this.clock())
  }

  /** 群当前生效的套餐 */
  async chatPlan(botId: string, chatId: number): Promise<ChatPlan> {
    const { settings, plans } = await this.load()
    const sub = settings.enabled ? await this.subscription(botId, chatId) : null
    if (!settings.enabled) return { enabled: false, plan: null, source: 'none', subscription: sub }
    if (this.isActive(sub)) {
      const plan = plans.find((p) => p.id === sub.planId)
      if (plan) return { enabled: true, plan, source: 'subscription', subscription: sub }
    }
    const free = plans.find((p) => p.id === settings.freePlan)
    return { enabled: true, plan: free ?? null, source: free ? 'free' : 'none', subscription: sub }
  }

  /** 插件能不能在这个聊天里用。私聊不受套餐限制 */
  async allows(botId: string, chat: { id: number; type: string }, pluginId: string): Promise<boolean> {
    if (chat.type === 'private') return true
    const current = await this.chatPlan(botId, chat.id)
    if (!current.enabled) return true
    return planIncludes(current.plan, pluginId)
  }

  /**
   * 开通或续期。days 为 null 表示永久。同一个套餐还没到期时从原来的到期时间往后加；
   * 换了套餐或已经过期时从现在开始算。
   */
  async grant(
    botId: string,
    chatId: number,
    planId: string,
    days: number | null,
    by: { id: number; name: string },
    source: Subscription['source'] = 'admin',
  ): Promise<Subscription> {
    if (!(await this.plan(planId))) throw new RangeError(`套餐不存在：${planId}`)
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650))
      throw new RangeError('天数要在 1 到 3650 之间')
    const now = this.clock()
    const current = await this.subscription(botId, chatId)
    const extend = this.isActive(current) && current.planId === planId
    const base = extend && current.expiresAt !== null ? current.expiresAt : now
    const sub: Subscription = {
      planId,
      startedAt: extend ? current.startedAt : now,
      expiresAt: days === null ? null : base + days * DAY,
      source,
      by,
    }
    await this.saveSub(botId, chatId, sub)
    return sub
  }

  async cancel(botId: string, chatId: number): Promise<boolean> {
    const existed = (await this.subscription(botId, chatId)) !== null
    await this.saveSub(botId, chatId, null)
    return existed
  }

  /** 这个群还能不能试用（每个群只能试用一次） */
  async trialAvailable(botId: string, chatId: number): Promise<boolean> {
    const settings = await this.settings()
    if (!settings.enabled || !settings.trialPlan || !(await this.plan(settings.trialPlan))) return false
    // 已经有有效的正式订阅时不需要试用
    const current = await this.subscription(botId, chatId)
    if (this.isActive(current) && current.source === 'admin') return false
    return !(await this.storage.kvGet(`${NS}:trial:${botId}`, String(chatId), this.clock()))
  }

  /** 开始试用；不能试用时返回 null */
  async startTrial(
    botId: string,
    chatId: number,
    by: { id: number; name: string },
  ): Promise<Subscription | null> {
    if (!(await this.trialAvailable(botId, chatId))) return null
    const settings = await this.settings()
    const claimed = await this.storage.kvSetIfAbsent(
      `${NS}:trial:${botId}`,
      String(chatId),
      by,
      null,
      this.clock(),
    )
    if (!claimed) return null
    return this.grant(botId, chatId, settings.trialPlan as string, settings.trialDays, by, 'trial')
  }

  /** 标记已经提醒过（到期前提醒 / 到期通知） */
  async mark(botId: string, chatId: number, field: 'reminded' | 'expiredNotified'): Promise<void> {
    const sub = await this.subscription(botId, chatId)
    if (sub) await this.saveSub(botId, chatId, { ...sub, [field]: true })
  }
}

export function planIncludes(plan: Plan | null, pluginId: string): boolean {
  if (!plan) return false
  return plan.plugins === 'all' || plan.plugins.includes(pluginId)
}

export const SAAS_REMIND_MS = 3 * DAY
