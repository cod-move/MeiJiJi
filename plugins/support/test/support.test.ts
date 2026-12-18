import type { Message } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import support from '../src'

const BOSS = 1

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  t = await createTestBot({ plugins: [support], superusers: [BOSS] })
  const inbox = t.group({ title: 'Support' })
  const boss = t.user({ id: BOSS, first_name: 'Boss' })
  const agent = t.user({ first_name: 'Agent' })
  t.setMember(inbox.id, agent.id, 'administrator')
  return { inbox, boss, agent }
}

/** 最近一次转到客服群的消息 ID */
const lastCopied = () => t.callsOf('copyMessage').at(-1)?.result.message_id as number

/** 构造一条客服群里 Bot 发出的消息，用来回复 */
const botMessage = (chat: Message['chat'], message_id: number) => ({ message_id, date: 0, chat }) as Message

describe('support 插件', () => {
  it('没有设置客服群时不处理私聊', async () => {
    await setup()
    const user = t.user()
    // 客服插件不处理，/start 显示平台的主菜单
    await t.message(t.privateChat(user), user, '/start')
    expect(t.lastText()).toContain('你好！我是')
    t.clearCalls()
    await t.message(t.privateChat(user), user, 'hello')
    expect(t.calls.filter((c) => c.method !== 'getChatMember')).toEqual([])
  })

  it('只有超管能设置客服群', async () => {
    const { inbox, agent, boss } = await setup()
    await t.message(inbox, agent, '/setsupport')
    expect(t.lastText()).toContain('权限')
    await t.message(inbox, boss, '/setsupport')
    expect(t.lastText()).toContain('已把本群设为客服群')
  })

  it('用户消息转到客服群，客服回复后发回给用户', async () => {
    const { inbox, boss, agent } = await setup()
    await t.message(inbox, boss, '/setsupport')
    const user = t.user({ first_name: 'Alice <3', username: 'alice' })
    const dm = t.privateChat(user)

    await t.message(dm, user, '/start')
    expect(t.lastText()).toBe('你好！直接在这里发送消息，我们会尽快回复你。')

    t.clearCalls()
    const first = await t.message(dm, user, '我的订单没到')
    const ack = t.lastCall('sendMessage')
    expect(t.callsOf('sendMessage')[0]?.payload).toMatchObject({ chat_id: inbox.id, parse_mode: 'HTML' })
    expect(t.callsOf('sendMessage')[0]?.payload.text).toContain(
      `<a href="tg://user?id=${user.id}">Alice &lt;3</a> (@alice)`,
    )
    expect(t.lastCall('copyMessage')).toMatchObject({
      chat_id: inbox.id,
      from_chat_id: user.id,
      message_id: first.message_id,
    })
    expect(ack?.text).toBe('✅ 已收到你的消息，请耐心等待回复。')
    const copied = lastCopied()

    // 同一段对话里的后续消息只转发，不再发用户信息和回执
    t.clearCalls()
    await t.message(dm, user, '订单号 123')
    expect(t.callsOf('sendMessage')).toHaveLength(0)
    expect(t.callsOf('copyMessage')).toHaveLength(1)

    t.clearCalls()
    const answer = await t.reply(inbox, agent, '已经在查了', botMessage(inbox, copied))
    expect(t.lastCall('copyMessage')).toMatchObject({
      chat_id: user.id,
      from_chat_id: inbox.id,
      message_id: answer.message_id,
    })
    expect(t.lastCall('setMessageReaction')).toMatchObject({
      chat_id: inbox.id,
      message_id: answer.message_id,
    })
  })

  it('对方停用 Bot 时提示没有送达', async () => {
    const { inbox, boss, agent } = await setup()
    await t.message(inbox, boss, '/setsupport')
    const user = t.user()
    await t.message(t.privateChat(user), user, 'hi')
    const copied = lastCopied()
    t.failOn('copyMessage', 403, 'Forbidden: bot was blocked by the user')
    await t.reply(inbox, agent, 'hello?', botMessage(inbox, copied))
    expect(t.lastText()).toBe('❌ 没有送达：对方已停用 Bot。')
  })

  it('屏蔽和取消屏蔽用户', async () => {
    const { inbox, boss, agent } = await setup()
    await t.message(inbox, boss, '/setsupport')
    const user = t.user()
    await t.message(t.privateChat(user), user, 'spam')
    await t.reply(inbox, agent, '/block', botMessage(inbox, lastCopied()))
    expect(t.lastText()).toBe(`🚫 已屏蔽用户 ${user.id}，对方的消息不会再转到这里。`)

    t.clearCalls()
    await t.message(t.privateChat(user), user, 'spam again')
    expect(t.callsOf('copyMessage')).toHaveLength(0)

    await t.message(inbox, agent, `/unblock ${user.id}`)
    await t.message(t.privateChat(user), user, 'sorry')
    expect(t.callsOf('copyMessage')).toHaveLength(1)
  })

  it('用户界面跟随用户的 Telegram 语言', async () => {
    const { inbox, boss } = await setup()
    await t.message(inbox, boss, '/setsupport')
    const user = t.user({ language_code: 'en' })
    await t.message(t.privateChat(user), user, '/start')
    expect(t.lastText()).toBe('Hi! Send your message here and we will get back to you soon.')
  })
})
