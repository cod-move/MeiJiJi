import { MODERATION_EVENT, type ModerationEvent } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import admin from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  t = await createTestBot({ plugins: [admin] })
  const group = t.group({ title: 'G' })
  const mod = t.user({ first_name: 'Mod' })
  const bob = t.user({ first_name: 'Bob' })
  t.setMember(group.id, mod.id, 'administrator')
  const bobMsg = await t.message(group, bob, '广告内容')
  t.clearCalls()
  return { group, mod, bob, bobMsg }
}

describe('admin 插件', () => {
  it('回复消息封禁成员，并带上时长和原因', async () => {
    const { group, mod, bob, bobMsg } = await setup()
    await t.reply(group, mod, '/ban 1d 发广告', bobMsg)
    const call = t.lastCall('banChatMember')
    expect(call?.user_id).toBe(bob.id)
    expect(call?.until_date).toBe(Math.floor((t.time + 86_400_000) / 1000))
    expect(t.lastText()).toBe('🔨 已封禁 Bob，时长 1天\n原因：发广告')
  })

  it('用用户 ID 永久封禁', async () => {
    const { group, mod, bob } = await setup()
    await t.message(group, mod, `/ban ${bob.id}`)
    expect(t.lastCall('banChatMember')?.until_date).toBeUndefined()
    expect(t.lastText()).toContain('（永久）')
  })

  it('普通成员不能使用管理命令，也不能对管理员下手', async () => {
    const { group, mod, bob, bobMsg } = await setup()
    await t.reply(group, bob, '/ban', bobMsg)
    expect(t.lastText()).toContain('需要管理员权限')

    const other = t.user()
    t.setMember(group.id, other.id, 'administrator')
    const modMsg = await t.message(group, other, 'hi')
    await t.reply(group, mod, '/mute', modMsg)
    expect(t.lastText()).toBe('不能对管理员执行这个操作')
    expect(t.callsOf('restrictChatMember')).toHaveLength(0)
  })

  it('没有指定对象时给出提示', async () => {
    const { group, mod } = await setup()
    await t.message(group, mod, '/kick')
    expect(t.lastText()).toContain('请回复要操作的成员的消息')
  })

  it('踢出 = 封禁后立刻解封', async () => {
    const { group, mod, bobMsg } = await setup()
    await t.reply(group, mod, '/kick', bobMsg)
    expect(t.calls.map((c) => c.method)).toEqual(expect.arrayContaining(['banChatMember', 'unbanChatMember']))
    expect(t.lastText()).toBe('👢 已踢出 Bob')
  })

  it('禁言和解除禁言（恢复群默认权限）', async () => {
    const { group, mod, bobMsg } = await setup()
    await t.reply(group, mod, '/mute 30m', bobMsg)
    expect(t.lastCall('restrictChatMember')?.permissions.can_send_messages).toBe(false)
    expect(t.lastText()).toBe('🔇 已禁言 Bob，时长 30分钟')

    await t.reply(group, mod, '/unmute', bobMsg)
    const restore = t.lastCall('restrictChatMember')
    expect(restore?.permissions.can_send_messages).toBe(true)
    expect(restore?.permissions.can_pin_messages).toBe(false) // 来自群默认权限，而不是全部打开
  })

  it('警告累计到上限自动禁言，并清空记录', async () => {
    const { group, mod, bobMsg } = await setup()
    const events: ModerationEvent[] = []
    t.instance.events.on<ModerationEvent>(MODERATION_EVENT, (e) => {
      events.push(e)
    })

    await t.reply(group, mod, '/warn 刷屏', bobMsg)
    expect(t.lastText()).toBe('⚠️ 已警告 Bob（1/3）\n原因：刷屏')
    await t.reply(group, mod, '/warn', bobMsg)
    await t.reply(group, mod, '/unwarn', bobMsg)
    expect(t.lastText()).toBe('✅ 已撤销 Bob 的一次警告（剩余 1/3）')
    await t.reply(group, mod, '/warn', bobMsg)
    await t.reply(group, mod, '/warn 第三次', bobMsg)
    expect(t.lastText()).toBe('⚠️ Bob 的警告已达 3 次，已禁言，时长 1天\n原因：第三次')
    expect(t.callsOf('restrictChatMember')).toHaveLength(1)

    await t.reply(group, mod, '/warns', bobMsg)
    expect(t.lastText()).toBe('Bob 没有警告记录')

    expect(events.map((e) => e.action)).toEqual(['warn', 'warn', 'unwarn', 'warn', 'warn', 'mute'])
    expect(events[0]).toMatchObject({
      chatId: group.id,
      target: { name: 'Bob' },
      by: { name: 'Mod' },
      source: 'admin',
    })
  })

  it('警告上限和处罚方式可以按群配置', async () => {
    const { group, mod, bobMsg } = await setup()
    await t.message(group, mod, '/set admin warnLimit 1')
    await t.message(group, mod, '/set admin warnAction ban')
    await t.reply(group, mod, '/warn', bobMsg)
    expect(t.callsOf('banChatMember')).toHaveLength(1)
    expect(t.lastText()).toContain('已封禁（永久）')
  })
})

describe('admin 后台数据', () => {
  it('警告记录视图：按最近警告排序，后台清空会发出 unwarn 事件', async () => {
    const { group, mod, bob, bobMsg } = await setup()
    const carol = t.user({ first_name: 'Carol' })
    await t.reply(group, mod, '/warn 刷屏', bobMsg)
    await t.advance(1000)
    await t.reply(group, mod, '/warn 骂人', await t.message(group, carol, 'xx'))
    await t.advance(1000)
    await t.reply(group, mod, '/warn 又刷屏', bobMsg)

    const view = t.instance.dataViews.find((d) => d.view.id === 'warns')?.view
    if (!view?.remove) throw new Error('没有 warns 视图')
    const page = await view.list(group.id, { offset: 0, limit: 10 })
    expect(page.items.map((i) => i.values)).toEqual([
      { user: `Bob（${bob.id}）`, count: 2, reason: '又刷屏', at: t.time },
      { user: `Carol（${carol.id}）`, count: 1, reason: '骂人', at: t.time - 1000 },
    ])
    expect((await view.list(group.id, { offset: 0, limit: 10, query: 'carol' })).total).toBe(1)

    const events: ModerationEvent[] = []
    t.instance.events.on<ModerationEvent>(MODERATION_EVENT, (e) => {
      events.push(e)
    })
    expect(await view.remove(group.id, String(bob.id), { id: mod.id, name: 'Mod' })).toBe(true)
    expect(events).toEqual([
      expect.objectContaining({ action: 'unwarn', target: { id: bob.id, name: 'Bob' } }),
    ])
    expect(await view.remove(group.id, String(bob.id), { id: mod.id, name: 'Mod' })).toBe(false)
    expect((await view.list(group.id, { offset: 0, limit: 10 })).total).toBe(1)
  })
})
