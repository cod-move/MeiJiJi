import type { Message } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import antispam, { extractLinks, isAllowedLink } from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async (settings: string[] = []) => {
  t = await createTestBot({ plugins: [antispam] })
  const group = t.group()
  const admin = t.user({ first_name: 'Admin' })
  const user = t.user({ first_name: 'Spammer' })
  t.setMember(group.id, admin.id, 'administrator')
  for (const s of settings) await t.message(group, admin, `/set antispam ${s}`)
  t.clearCalls()
  return { group, admin, user }
}

const url = (text: string, link: string): Partial<Message> => ({
  entities: [{ type: 'url', offset: text.indexOf(link), length: link.length }],
})

describe('antispam 插件', () => {
  it('刷屏：超过次数后删除消息并禁言', async () => {
    const { group, user } = await setup()
    for (let i = 0; i < 6; i++) await t.message(group, user, `msg ${i}`)
    expect(t.callsOf('deleteMessage')).toHaveLength(0)

    await t.message(group, user, 'msg 7')
    expect(t.callsOf('deleteMessage')).toHaveLength(1)
    expect(t.lastCall('restrictChatMember')?.permissions.can_send_messages).toBe(false)
    expect(t.lastText()).toBe('🔇 Spammer 刷屏，已禁言 10分钟')

    // 提示消息到时间自动删除
    await t.advance(15_000)
    expect(t.callsOf('deleteMessage')).toHaveLength(2)
  })

  it('时间窗口外的消息不算刷屏', async () => {
    const { group, user } = await setup()
    for (let i = 0; i < 10; i++) {
      await t.message(group, user, `msg ${i}`)
      await t.advance(1_000)
    }
    expect(t.callsOf('deleteMessage')).toHaveLength(0)
  })

  it('管理员不受限制', async () => {
    const { group, admin } = await setup(['blockLinks true'])
    for (let i = 0; i < 10; i++) await t.message(group, admin, `msg ${i}`)
    const text = '看看 https://spam.example'
    await t.message(group, admin, text, url(text, 'https://spam.example'))
    expect(t.callsOf('deleteMessage')).toHaveLength(0)
  })

  it('链接过滤和白名单', async () => {
    const { group, user } = await setup(['blockLinks true', 'allowedDomains ["github.com"]'])
    const ok = '代码在 https://docs.github.com/x'
    await t.message(group, user, ok, url(ok, 'https://docs.github.com/x'))
    expect(t.callsOf('deleteMessage')).toHaveLength(0)

    const bad = '加群 spam.example/join'
    await t.message(group, user, bad, url(bad, 'spam.example/join'))
    expect(t.callsOf('deleteMessage')).toHaveLength(1)
    expect(t.lastText()).toBe('🚫 已删除 Spammer 的消息：包含链接')
  })

  it('转发过滤', async () => {
    const { group, user } = await setup(['blockForwards true', 'noticeSeconds 0'])
    await t.message(group, user, 'fwd', {
      forward_origin: { type: 'hidden_user', sender_user_name: 'X', date: 0 },
    })
    expect(t.callsOf('deleteMessage')).toHaveLength(1)
    expect(t.sentTexts()).toEqual([]) // noticeSeconds 0 不发提示
  })
})

describe('链接工具', () => {
  it('extractLinks 识别 url 和 text_link', () => {
    const message = {
      text: 'a https://x.com b',
      entities: [
        { type: 'url', offset: 2, length: 13 },
        { type: 'text_link', offset: 0, length: 1, url: 'https://y.com' },
      ],
    } as Message
    expect(extractLinks(message)).toEqual(['https://x.com', 'https://y.com'])
  })

  it('isAllowedLink 匹配子域名但不误匹配', () => {
    expect(isAllowedLink('https://a.github.com', ['github.com'])).toBe(true)
    expect(isAllowedLink('github.com/x', ['github.com'])).toBe(true)
    expect(isAllowedLink('https://evilgithub.com', ['github.com'])).toBe(false)
  })
})
