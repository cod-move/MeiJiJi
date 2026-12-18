import { definePlugin } from '@meijiji/sdk'
import type { User } from 'grammy/types'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, TEST_BOT_INFO, type TestBot } from '../src'

const DAY = 24 * 60 * 60_000
const BOSS = 1

const ping = definePlugin({
  id: 'ping',
  name: '乒乓',
  version: '1.0.0',
  setup({ command }) {
    command('ping', async (ctx) => ctx.reply('pong'))
  },
})
const extra = definePlugin({
  id: 'extra',
  name: '高级功能',
  version: '1.0.0',
  setup({ command }) {
    command('extra', async (ctx) => ctx.reply('extra!'))
  },
})

// biome-ignore lint/suspicious/noExplicitAny: 测试里按需断言字段
const body = (res: Response): Promise<any> => res.json()

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const start = async () => {
  t = await createTestBot({ plugins: [ping, extra], superusers: [BOSS], admin: true })
  const group = t.group({ title: '测试群' })
  const owner = t.user({ first_name: 'Owner' })
  const admin = t.user({ first_name: 'Admin' })
  const member = t.user({ first_name: 'Member' })
  const boss = t.user({ id: BOSS, first_name: 'Boss' })
  t.setMember(group.id, owner.id, 'creator')
  t.setMember(group.id, admin.id, 'administrator')
  await t.message(group, member, 'hi')
  return { group, owner, admin, member, boss, saas: t.platform.saas, botId: t.instance.id }
}

/** 开启 SaaS：basic 只含 ping，pro 全部；没有免费套餐，试用 pro 3 天 */
const enable = async (free: string | null = null) => {
  await t.platform.saas.setPlans([
    { id: 'basic', name: '基础版', price: '¥10/月', days: 30, plugins: ['ping'] },
    { id: 'pro', name: '专业版', price: '¥30/月', days: 30, plugins: 'all' },
  ])
  await t.platform.saas.updateSettings({
    enabled: true,
    freePlan: free,
    trialPlan: 'pro',
    trialDays: 3,
    contact: '联系 @boss',
    timezone: 'UTC',
  })
}

const login = async (user: User) => {
  await t.message(t.privateChat(user), user, '/admin')
  const token = /token=([\w-]+)/.exec(t.lastText() ?? '')?.[1]
  const res = await t.request('POST', '/admin/api/login/token', { body: { token } })
  return (res.headers.get('set-cookie') ?? '').split(';')[0] as string
}
const api = async (cookie: string, method: string, path: string, payload?: object) => {
  const res = await t.request(method, `/admin/api${path}`, { body: payload, headers: { cookie } })
  return { status: res.status, data: await body(res) }
}

describe('套餐（SaaS 模式）', () => {
  it('默认关闭：所有插件照常可用', async () => {
    const { group, member } = await start()
    await t.message(group, member, '/ping')
    expect(t.lastText()).toBe('pong')
    await t.message(group, member, '/plan')
    expect(t.lastText()).not.toContain('套餐')
  })

  it('开启后：没有套餐的群不能用插件，开通后只能用套餐里的插件，私聊不受限制', async () => {
    const { group, member, admin, saas, botId, boss } = await start()
    await enable()
    t.clearCalls()
    await t.message(group, member, '/ping')
    expect(t.sentTexts()).toEqual([])
    await t.message(t.privateChat(member), member, '/ping')
    expect(t.lastText()).toBe('pong')

    await t.message(group, admin, '/enable ping')
    expect(t.lastText()).toContain('当前套餐不包含插件 ping')
    await t.message(group, admin, '/settings')
    expect(t.lastCall('sendMessage')?.reply_markup.inline_keyboard[0][0].text).toBe('🔒 乒乓')
    await t.callback(group, admin, 'tgp:s:t:ping', t.lastMessageId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })

    await saas.grant(botId, group.id, 'basic', 30, { id: boss.id, name: 'Boss' })
    await t.message(group, member, '/ping')
    expect(t.lastText()).toBe('pong')
    t.clearCalls()
    await t.message(group, member, '/extra')
    expect(t.sentTexts()).toEqual([])

    await t.message(group, member, '/plan')
    expect(t.lastText()).toContain('当前套餐：基础版，到期：2026-01-31')

    // 免费套餐：没有订阅时自动使用
    await saas.cancel(botId, group.id)
    await saas.updateSettings({ freePlan: 'basic' })
    await t.message(group, member, '/ping')
    expect(t.lastText()).toBe('pong')
  })

  it('续期：同一个套餐从原到期时间往后加，换套餐从现在算；到期后停用', async () => {
    const { group, member, saas, botId, boss } = await start()
    await enable()
    const by = { id: boss.id, name: 'Boss' }
    const first = await saas.grant(botId, group.id, 'pro', 10, by)
    const renewed = await saas.grant(botId, group.id, 'pro', 10, by)
    expect((renewed.expiresAt ?? 0) - (first.expiresAt ?? 0)).toBe(10 * DAY)
    const switched = await saas.grant(botId, group.id, 'basic', 5, by)
    expect(switched.expiresAt).toBe(
      t.platform.saas.isActive(switched) ? (switched.startedAt ?? 0) + 5 * DAY : 0,
    )
    await expect(saas.grant(botId, group.id, 'nope', 1, by)).rejects.toThrow('套餐不存在')

    await t.advance(5 * DAY + 1)
    t.clearCalls()
    await t.message(group, member, '/ping')
    expect(t.sentTexts().filter((s) => s === 'pong')).toEqual([])
  })

  it('到期前 3 天在群里提醒一次，到期后再通知一次', async () => {
    const { group, saas, botId, boss } = await start()
    await enable()
    await saas.grant(botId, group.id, 'pro', 5, { id: boss.id, name: 'Boss' })
    t.clearCalls()
    await t.advance(DAY)
    expect(t.sentTexts().filter((s) => s.includes('到期'))).toEqual([])
    await t.advance(DAY + 60 * 60_000)
    const reminders = t.callsOf('sendMessage').filter((c) => String(c.payload.text).includes('将于'))
    expect(reminders).toHaveLength(1)
    expect(reminders[0]?.payload).toMatchObject({ chat_id: group.id })
    expect(reminders[0]?.payload.reply_markup.inline_keyboard[0][0].url).toBe(
      `https://t.me/${TEST_BOT_INFO.username}?start=plan_${group.id}`,
    )
    await t.advance(DAY)
    expect(t.callsOf('sendMessage').filter((c) => String(c.payload.text).includes('将于'))).toHaveLength(1)
    await t.advance(2 * DAY)
    expect(t.sentTexts().filter((s) => s.includes('已到期'))).toHaveLength(1)
    await t.advance(DAY)
    expect(t.sentTexts().filter((s) => s.includes('已到期'))).toHaveLength(1)
  })

  it('群主点按钮免费试用，每个群只能试用一次', async () => {
    const { group, owner, admin, member } = await start()
    await enable()
    await t.message(group, member, '/plan')
    expect(t.lastButtons()).toContain(`mj:trial:${group.id}`)
    const menuId = t.lastMessageId

    await t.callback(group, admin, `mj:trial:${group.id}`, menuId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({
      text: '只有群主可以操作套餐',
      show_alert: true,
    })
    await t.callback(group, owner, `mj:trial:${group.id}`, menuId)
    expect(t.lastText()).toBe('🎁 已开始试用 专业版，到期：2026-01-04 00:00')
    await t.message(group, member, '/extra')
    expect(t.lastText()).toBe('extra!')
    await t.callback(group, owner, `mj:trial:${group.id}`, menuId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })
  })

  it('群主申请开通，超管在私聊里点按钮开通，群里收到通知', async () => {
    const { group, owner, boss, member } = await start()
    await enable()
    await t.callback(t.privateChat(owner), owner, `mj:plans:${group.id}`, 1)
    const plans = t.lastCall('editMessageText') ?? t.lastCall('sendMessage')
    expect(String(plans?.text)).toContain('📦 基础版 · ¥10/月')
    expect(String(plans?.text)).toContain('联系 @boss')

    await t.callback(group, member, `mj:req:${group.id}:pro`, 1)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ text: '只有群主可以操作套餐' })
    await t.callback(group, owner, `mj:req:${group.id}:pro`, 1)
    expect(t.lastCall('answerCallbackQuery')?.text).toContain('已经把申请发给平台管理员')
    const notice = t.lastCall('sendMessage')
    expect(notice).toMatchObject({ chat_id: BOSS })
    expect(String(notice?.text)).toContain('套餐：专业版')
    const grant = notice?.reply_markup.inline_keyboard[0][0].callback_data
    expect(grant).toBe(`mj:grant:${group.id}:pro:30`)

    // 不是超管不能开通
    await t.callback(t.privateChat(owner), owner, grant, 2)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })
    await t.callback(t.privateChat(boss), boss, grant, 2)
    expect(t.lastText()).toBe('🎉 本群已开通 专业版，到期：2026-01-31 00:00。感谢支持！')
    await t.message(group, member, '/extra')
    expect(t.lastText()).toBe('extra!')
  })
})

describe('按钮菜单', () => {
  it('私聊 /start 显示主菜单；我管理的群；群卡片；网页后台的登录链接直接打开这个群', async () => {
    const { group, admin, member } = await start()
    await enable('basic')
    const pm = t.privateChat(admin)
    await t.message(pm, admin, '/start')
    expect(t.lastText()).toContain('你好！我是 Test Bot')
    const home = t.lastCall('sendMessage')?.reply_markup.inline_keyboard
    expect(home[0][0].url).toContain(`https://t.me/${TEST_BOT_INFO.username}?startgroup=true`)
    expect(home[1][0].url).toContain('startchannel=true')
    expect(t.lastButtons()).toEqual(['', '', 'mj:chats', 'mj:web', 'mj:plans:0', 'mj:help'])

    // 群里发过 /admin 之后，这个群出现在“我管理的群”里
    await t.message(group, admin, '/admin')
    await t.callback(pm, admin, 'mj:chats', 1)
    expect(t.lastButtons()).toEqual([`mj:c:${group.id}`, 'mj:home'])

    await t.callback(pm, admin, `mj:c:${group.id}`, 1)
    expect(t.lastCall('editMessageText')?.text).toBe('👥 测试群\n📦 当前使用免费套餐：基础版')
    await t.callback(pm, admin, `mj:web:${group.id}`, 1)
    expect(t.lastText()).toMatch(/#\/login\?token=[\w-]+&next=%2Fb%2F.+%2Fs%2F-\d+/)

    // 别人不能看不是自己管理的群
    await t.callback(t.privateChat(member), member, `mj:c:${group.id}`, 1)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ text: '你不是这个群的管理员' })
  })

  it('Bot 被拉进群时发一条带按钮的介绍；群里的“设置”按钮打开设置菜单', async () => {
    const { owner } = await start()
    const group = t.group({ title: '新群' })
    t.setMember(group.id, owner.id, 'creator')
    await t.receive({
      my_chat_member: {
        chat: group,
        from: owner,
        date: 0,
        old_chat_member: { status: 'left', user: TEST_BOT_INFO },
        new_chat_member: { status: 'member', user: TEST_BOT_INFO },
      },
    } as never)
    expect(t.lastText()).toContain('我已经加入本群')
    expect(t.lastButtons()[0]).toBe('mj:settings')
    await t.callback(group, owner, 'mj:settings', t.lastMessageId)
    expect(t.lastText()).toContain('设置')
    expect(t.lastButtons()).toContain('tgp:s:p:ping')
  })
})

describe('套餐的后台接口', () => {
  it('超管管理套餐和设置；给群开通、取消；群管理员看到套餐页和插件锁定', async () => {
    const { group, admin, owner, boss } = await start()
    const bossCookie = await login(boss)
    expect((await api(bossCookie, 'GET', '/session')).data.saas).toEqual({ enabled: false })

    const bad = await api(bossCookie, 'PUT', '/saas/plans', { plans: [{ id: 'Bad ID', name: 'x' }] })
    expect(bad).toMatchObject({ status: 400, data: { error: 'invalid_saas' } })
    const dup = await api(bossCookie, 'PUT', '/saas/plans', {
      plans: [
        { id: 'a', name: 'A' },
        { id: 'a', name: 'B' },
      ],
    })
    expect(dup.data.message).toContain('重复')
    const saved = await api(bossCookie, 'PUT', '/saas/plans', {
      plans: [
        { id: 'basic', name: '基础版', plugins: ['ping'] },
        { id: 'pro', name: '专业版', days: 90 },
      ],
    })
    expect(saved.data.plans[1]).toMatchObject({ id: 'pro', plugins: 'all', days: 90, price: '' })
    expect((await api(bossCookie, 'PUT', '/saas/settings', { freePlan: 'nope' })).data.error).toBe(
      'invalid_saas',
    )
    await api(bossCookie, 'PUT', '/saas/settings', { enabled: true, trialPlan: 'pro', freePlan: 'basic' })
    const all = await api(bossCookie, 'GET', '/saas')
    expect(all.data.settings).toMatchObject({
      enabled: true,
      trialPlan: 'pro',
      freePlan: 'basic',
      trialDays: 7,
    })
    expect(all.data.plugins.map((p: { id: string }) => p.id)).toEqual(['ping', 'extra'])

    const adminCookie = await login(admin)
    expect((await api(adminCookie, 'GET', '/saas')).status).toBe(403)
    const base = `/bots/${t.instance.id}/scopes/${group.id}`
    const page = await api(adminCookie, 'GET', `${base}/plan`)
    expect(page.data).toMatchObject({
      enabled: true,
      source: 'free',
      plan: { id: 'basic' },
      trialAvailable: true,
      isCreator: false,
    })
    const list = await api(adminCookie, 'GET', `${base}/plugins`)
    expect(list.data.plugins.map((p: { id: string; allowed: boolean }) => [p.id, p.allowed])).toEqual([
      ['ping', true],
      ['extra', false],
    ])
    expect(
      (await api(adminCookie, 'PUT', `${base}/plugins/extra/enabled`, { enabled: true })).data.error,
    ).toBe('plan_required')
    expect((await api(adminCookie, 'POST', `${base}/plan/trial`, {})).data.error).toBe('creator_only')
    expect((await api(adminCookie, 'POST', `${base}/plan/grant`, { planId: 'pro', days: 30 })).status).toBe(
      403,
    )

    const ownerCookie = await login(owner)
    const trial = await api(ownerCookie, 'POST', `${base}/plan/trial`, {})
    expect(trial.data).toMatchObject({
      source: 'subscription',
      plan: { id: 'pro' },
      subscription: { source: 'trial' },
    })
    expect((await api(ownerCookie, 'POST', `${base}/plan/trial`, {})).data.error).toBe('trial_unavailable')
    const request = await api(ownerCookie, 'POST', `${base}/plan/request`, { planId: 'pro' })
    expect(request.data).toEqual({ ok: true, notified: 1 })
    expect(t.lastCall('sendMessage')).toMatchObject({ chat_id: BOSS })

    const granted = await api(bossCookie, 'POST', `${base}/plan/grant`, { planId: 'pro', days: null })
    // 有正式订阅后不再提供试用
    expect((await api(adminCookie, 'GET', `${base}/plan`)).data.trialAvailable).toBe(false)
    expect(granted.data).toMatchObject({
      plan: { id: 'pro' },
      subscription: { expiresAt: null, source: 'admin' },
    })
    expect(t.lastText()).toContain('本群已开通 专业版')
    const subs = await api(bossCookie, 'GET', `/bots/${t.instance.id}/subscriptions`)
    expect(subs.data.items).toEqual([
      expect.objectContaining({ chat: expect.objectContaining({ title: '测试群' }), active: true }),
    ])
    const cancelled = await api(bossCookie, 'POST', `${base}/plan/cancel`, {})
    expect(cancelled.data).toMatchObject({ removed: true, source: 'free' })

    const log = await api(bossCookie, 'GET', `${base}/audit`)
    expect(log.data.entries.map((e: { action: string }) => e.action)).toEqual([
      'plan.cancel',
      'plan.grant',
      'plan.request',
      'plan.trial',
    ])
  })
})
