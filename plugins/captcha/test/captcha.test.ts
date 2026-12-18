import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import captcha from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async (settings: string[] = []) => {
  t = await createTestBot({ plugins: [captcha] })
  const group = t.group()
  const admin = t.user({ first_name: 'Admin' })
  t.setMember(group.id, admin.id, 'administrator')
  await t.message(group, admin, '/enable captcha')
  for (const s of settings) await t.message(group, admin, `/set captcha ${s}`)
  t.clearCalls()
  return { group, admin }
}

/** 新成员入群，返回验证消息的 ID */
const join = async (group: ReturnType<TestBot['group']>, name = 'Newbie') => {
  const user = t.user({ first_name: name })
  await t.newMembers(group, [user])
  return { user, messageId: t.lastMessageId }
}

describe('captcha 插件', () => {
  it('默认不启用', async () => {
    t = await createTestBot({ plugins: [captcha] })
    await t.newMembers(t.group(), [t.user()])
    expect(t.callsOf('restrictChatMember')).toHaveLength(0)
  })

  it('新成员先被禁言，点按钮后恢复群默认权限', async () => {
    const { group } = await setup()
    const { user, messageId } = await join(group)
    expect(t.lastCall('restrictChatMember')?.permissions.can_send_messages).toBe(false)
    expect(t.lastText()).toContain('Newbie，欢迎加入')

    await t.callback(group, user, `captcha:${user.id}:ok`, messageId)
    expect(t.lastCall('restrictChatMember')?.permissions.can_send_messages).toBe(true)
    expect(t.lastCall('answerCallbackQuery')?.text).toContain('验证通过')
    expect(t.lastCall('deleteMessage')?.message_id).toBe(messageId)

    // 通过后超时任务已取消，不会再被踢
    await t.advance(200_000)
    expect(t.callsOf('banChatMember')).toHaveLength(0)
  })

  it('别人不能替新成员点按钮', async () => {
    const { group } = await setup()
    const { user, messageId } = await join(group)
    const other = t.user()
    await t.callback(group, other, `captcha:${user.id}:ok`, messageId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('这不是你的验证')
  })

  it('超时未验证被踢出', async () => {
    const { group } = await setup()
    const { user } = await join(group)
    await t.advance(119_000)
    expect(t.callsOf('banChatMember')).toHaveLength(0)
    await t.advance(1_000)
    expect(t.lastCall('banChatMember')?.user_id).toBe(user.id)
    expect(t.lastCall('unbanChatMember')?.user_id).toBe(user.id)
  })

  it('算术题：答对通过，答错被移出', async () => {
    const { group } = await setup(['mode math'])
    const first = await join(group, 'A')
    const [, a, b] = /(\d+) \+ (\d+)/.exec(t.lastText() ?? '') ?? []
    const correct = String(Number(a) + Number(b))
    const buttons = t.lastButtons()
    expect(buttons).toContain(`captcha:${first.user.id}:${correct}`)
    await t.callback(group, first.user, `captcha:${first.user.id}:${correct}`, first.messageId)
    expect(t.callsOf('banChatMember')).toHaveLength(0)

    const second = await join(group, 'B')
    const wrong = t
      .lastButtons()
      .find((d) => !d.endsWith(':admin') && d !== `captcha:${second.user.id}:${answerOf(t.lastText())}`)
    await t.callback(group, second.user, wrong ?? '', second.messageId)
    expect(t.lastCall('banChatMember')?.user_id).toBe(second.user.id)
  })

  it('管理员可以放行，普通成员不行', async () => {
    const { group, admin } = await setup()
    const { user, messageId } = await join(group)
    await t.callback(group, t.user(), `captcha:${user.id}:admin`, messageId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('只有管理员可以放行')
    await t.callback(group, admin, `captcha:${user.id}:admin`, messageId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('已放行 Newbie')
  })

  it('管理员拉进群的成员免验证', async () => {
    const { group, admin } = await setup()
    await t.newMembers(group, [t.user()], admin)
    expect(t.callsOf('restrictChatMember')).toHaveLength(0)
  })
})

function answerOf(text: string | undefined): string {
  const [, a, b] = /(\d+) \+ (\d+)/.exec(text ?? '') ?? []
  return String(Number(a) + Number(b))
}
