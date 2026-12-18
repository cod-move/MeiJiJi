import { AiError, type AiMessage, type AiProvider } from '@meijiji/sdk'
import { createTestBot, TEST_BOT_INFO, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import aiChat, { splitMessage, trimHistory } from '../src'

/** 假的 AI：记录收到的请求，按 answer 回复 */
const fakeAi = (answer: (messages: AiMessage[]) => string | Error = (m) => `答：${m.at(-1)?.content}`) => {
  const requests: Array<{ messages: AiMessage[]; system?: string }> = []
  const provider: AiProvider = {
    name: 'fake',
    model: 'fake-model',
    async chat(messages, options) {
      requests.push({ messages: structuredClone(messages), system: options.system })
      const result = answer(messages)
      if (result instanceof Error) throw result
      return { text: result, model: 'fake-model' }
    },
  }
  return { provider, requests }
}

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

describe('ai-chat 插件', () => {
  it('私聊直接对话，并记住上下文', async () => {
    const ai = fakeAi()
    t = await createTestBot({ plugins: [aiChat], ai: ai.provider })
    const user = t.user()
    const dm = t.privateChat(user)

    await t.message(dm, user, '你好')
    expect(t.lastText()).toBe('答：你好')
    expect(t.callsOf('sendChatAction')).toHaveLength(1)
    expect(ai.requests[0]?.system).toContain('你是 Telegram 里的助手')

    await t.message(dm, user, '刚才我说了什么')
    expect(ai.requests[1]?.messages).toEqual([
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '答：你好' },
      { role: 'user', content: '刚才我说了什么' },
    ])

    await t.message(dm, user, '/aireset')
    await t.message(dm, user, '再来')
    expect(ai.requests[2]?.messages).toEqual([{ role: 'user', content: '再来' }])
  })

  it('群里只在 @Bot、回复 Bot 或 /ai 时回答，带上发言人名字', async () => {
    const ai = fakeAi()
    t = await createTestBot({ plugins: [aiChat], ai: ai.provider })
    const group = t.group()
    const alice = t.user({ first_name: 'Alice' })

    await t.message(group, alice, '大家好')
    expect(ai.requests).toHaveLength(0)

    await t.message(group, alice, '@test_bot 今天星期几')
    expect(ai.requests[0]?.messages.at(-1)).toEqual({ role: 'user', content: 'Alice: 今天星期几' })
    expect(ai.requests[0]?.system).toContain('这是群聊')
    expect(t.lastCall('sendMessage')?.reply_parameters?.message_id).toBe(t.lastMessageId - 1)

    const botMsg = { message_id: t.lastMessageId, date: 0, chat: group, from: TEST_BOT_INFO }
    await t.reply(group, alice, '那明天呢', botMsg)
    expect(ai.requests).toHaveLength(2)

    await t.message(group, alice, '/ai 1+1')
    expect(t.lastText()).toBe('答：Alice: 1+1')

    // 改成只响应 /ai
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/set ai-chat groupTrigger command')
    await t.message(group, alice, '@test_bot 在吗')
    expect(ai.requests).toHaveLength(3)
  })

  it('每日次数限制，超管不受限，第二天重置', async () => {
    const ai = fakeAi()
    t = await createTestBot({ plugins: [aiChat], ai: ai.provider, superusers: [1] })
    const group = t.group()
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/set ai-chat dailyLimit 2')
    const user = t.user()
    await t.message(group, user, '/ai 1')
    await t.message(group, user, '/ai 2')
    await t.message(group, user, '/ai 3')
    expect(t.lastText()).toBe('你今天的提问次数（2 次）已经用完了，明天再来吧。')
    expect(ai.requests).toHaveLength(2)

    const boss = t.user({ id: 1 })
    for (let i = 0; i < 3; i++) await t.message(group, boss, `/ai ${i}`)
    expect(ai.requests).toHaveLength(5)

    await t.advance(24 * 60 * 60_000)
    await t.message(group, user, '/ai 4')
    expect(t.lastText()).toBe('答：User: 4')
  })

  it('出错时按类型提示，不扣次数', async () => {
    let error: AiError | undefined = new AiError('refused', 'no')
    const ai = fakeAi(() => error ?? 'ok')
    t = await createTestBot({ plugins: [aiChat], ai: ai.provider })
    const user = t.user()
    const dm = t.privateChat(user)
    await t.message(dm, user, 'x')
    expect(t.lastText()).toBe('抱歉，这个问题我没法回答。')
    error = new AiError('rate_limited', 'busy')
    await t.message(dm, user, 'x')
    expect(t.lastText()).toBe('AI 服务现在太忙了，请稍后再试。')
    error = undefined
    await t.message(dm, user, 'y')
    expect(ai.requests.at(-1)?.messages).toEqual([{ role: 'user', content: 'y' }])
  })

  it('没有配置 AI 时私聊不响应，/ai 给出提示', async () => {
    t = await createTestBot({ plugins: [aiChat] })
    const user = t.user()
    await t.message(t.privateChat(user), user, 'hello')
    expect(t.callsOf('sendMessage')).toHaveLength(0)
    await t.message(t.privateChat(user), user, '/ai hello')
    expect(t.lastText()).toBe('这个 Bot 还没有配置 AI 服务。')
  })

  it('长回复拆成多条消息', async () => {
    const long = `${'a'.repeat(3000)}\n${'b'.repeat(3000)}`
    t = await createTestBot({ plugins: [aiChat], ai: fakeAi(() => long).provider })
    const user = t.user()
    await t.message(t.privateChat(user), user, 'x')
    expect(t.sentTexts()).toEqual(['a'.repeat(3000), 'b'.repeat(3000)])
  })
})

describe('工具函数', () => {
  it('trimHistory 保证以 user 开头', () => {
    const h: AiMessage[] = [
      { role: 'user', content: '1' },
      { role: 'assistant', content: '2' },
      { role: 'user', content: '3' },
      { role: 'assistant', content: '4' },
    ]
    expect(trimHistory(h, 3)).toEqual(h.slice(2))
    expect(trimHistory(h, 0)).toEqual([])
  })
  it('splitMessage', () => {
    expect(splitMessage('short')).toEqual(['short'])
    expect(splitMessage('x'.repeat(9000)).map((p) => p.length)).toEqual([4000, 4000, 1000])
  })
})
