import { createTestBot, TEST_BOT_INFO, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import channelScheduler, { parseScheduleArgs, parseWhen } from '../src'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

// 测试时钟从 2026-01-01T00:00Z 开始，也就是北京时间 1 月 1 日 08:00
const setup = async () => {
  t = await createTestBot({ plugins: [channelScheduler] })
  const user = t.user({ first_name: 'Editor' })
  const dm = t.privateChat(user)
  const news = t.channel({ title: 'News', username: 'news' })
  t.setMember(news.id, user.id, 'administrator')
  t.setMember(news.id, TEST_BOT_INFO.id, 'administrator')
  return { user, dm, news }
}

const copies = () => t.callsOf('copyMessage').map((c) => c.payload)

describe('channel-scheduler 插件', () => {
  it('绑定频道时检查双方的管理员权限', async () => {
    const { user, dm } = await setup()
    await t.message(dm, user, '/addchannel @nobody')
    expect(t.lastText()).toContain('找不到这个频道')

    const other = t.channel({ title: 'Other', username: 'other' })
    await t.message(dm, user, '/addchannel @other')
    expect(t.lastText()).toBe('你不是 Other 的管理员，或者没有发消息的权限。')
    t.setMember(other.id, user.id, 'creator')
    await t.message(dm, user, '/addchannel @other')
    expect(t.lastText()).toBe('Bot 还不是 Other 的管理员，或者没有发消息的权限。')

    await t.message(dm, user, '/addchannel @news')
    expect(t.lastText()).toContain('✅ 已绑定 News (@news)')
    await t.message(dm, user, '/channels')
    expect(t.lastText()).toContain('#1 News (@news)')
  })

  it('定时发布一次，到点复制原消息到频道并通知', async () => {
    const { user, dm, news } = await setup()
    await t.message(dm, user, '/addchannel @news')
    const post = await t.message(dm, user, '今天的新闻')
    await t.reply(dm, user, '/schedule 30m', post)
    expect(t.lastText()).toContain('将在 2026-01-01 08:30 发布到 News (@news)')

    await t.advance(29 * MINUTE)
    expect(copies()).toHaveLength(0)
    await t.advance(MINUTE)
    expect(copies()).toEqual([{ chat_id: news.id, from_chat_id: user.id, message_id: post.message_id }])
    expect(t.lastText()).toBe('✅ 已发布到 News (@news)。')

    await t.message(dm, user, '/queue')
    expect(t.lastText()).toBe('没有待发布的消息。')
  })

  it('每天重复，可以查看和取消', async () => {
    const { user, dm } = await setup()
    await t.message(dm, user, '/addchannel @news')
    const post = await t.message(dm, user, '早安')
    await t.reply(dm, user, '/schedule 09:00 每天', post)
    expect(t.lastText()).toContain('2026-01-01 09:00')
    expect(t.lastText()).toContain('之后每天重复')

    await t.advance(HOUR)
    expect(copies()).toHaveLength(1)
    await t.message(dm, user, '/queue')
    expect(t.lastText()).toBe('待发布（Asia/Shanghai）：\n1. 2026-01-02 09:00 → News (@news) 🔁 每天')
    await t.advance(DAY)
    expect(copies()).toHaveLength(2)

    await t.message(dm, user, '/unschedule 1')
    expect(t.lastText()).toBe('已取消。')
    await t.advance(DAY)
    expect(copies()).toHaveLength(2)
  })

  it('发布前发现已不是管理员、或原消息被删时取消并通知', async () => {
    const { user, dm, news } = await setup()
    await t.message(dm, user, '/addchannel @news')
    const a = await t.message(dm, user, 'A')
    await t.reply(dm, user, '/schedule 10m', a)
    t.setMember(news.id, user.id, 'member')
    await t.advance(10 * MINUTE)
    expect(copies()).toHaveLength(0)
    expect(t.lastText()).toContain('你已不是管理员')

    t.setMember(news.id, user.id, 'administrator')
    const b = await t.message(dm, user, 'B')
    await t.reply(dm, user, '/schedule 08:30 每天', b)
    t.failOn('copyMessage', 400, 'Bad Request: message to copy not found')
    await t.advance(20 * MINUTE)
    expect(t.lastText()).toBe('❌ 没能发布到 News (@news)：原消息已被删除，这条定时发布已取消。')
    await t.message(dm, user, '/queue')
    expect(t.lastText()).toBe('没有待发布的消息。')
  })

  it('绑定多个频道时要指定频道；时间格式不对时提示', async () => {
    const { user, dm } = await setup()
    const tech = t.channel({ title: 'Tech', username: 'tech' })
    t.setMember(tech.id, user.id, 'administrator')
    t.setMember(tech.id, TEST_BOT_INFO.id, 'administrator')
    await t.message(dm, user, '/addchannel @news')
    await t.message(dm, user, '/addchannel @tech')
    const post = await t.message(dm, user, 'hi')

    await t.reply(dm, user, '/schedule 1h', post)
    expect(t.lastText()).toContain('你绑定了多个频道')
    await t.reply(dm, user, '/schedule 1h #2', post)
    expect(t.lastText()).toContain('发布到 Tech (@tech)')
    await t.reply(dm, user, '/schedule 明天早上', post)
    expect(t.lastText()).toContain('看不懂这个时间')
    await t.message(dm, user, '/schedule 1h')
    expect(t.lastText()).toContain('请回复要发布的消息')
  })

  it('只在私聊里生效', async () => {
    await setup()
    const group = t.group()
    const admin = t.user()
    await t.message(group, admin, '/channels')
    expect(t.callsOf('sendMessage')).toHaveLength(0)
  })
})

describe('parseWhen', () => {
  const now = Date.UTC(2026, 0, 1, 0, 0) // 北京时间 08:00
  const tz = 'Asia/Shanghai'
  it('时长、时刻和日期', () => {
    expect(parseWhen('30m', now, tz)).toBe(now + 30 * MINUTE)
    expect(parseWhen('+1d12h', now, tz)).toBe(now + 36 * HOUR)
    expect(parseWhen('09:00', now, tz)).toBe(Date.UTC(2026, 0, 1, 1, 0))
    expect(parseWhen('07:00', now, tz)).toBe(Date.UTC(2026, 0, 1, 23, 0)) // 已过，算明天
    expect(parseWhen('12-25 20:00', now, tz)).toBe(Date.UTC(2026, 11, 25, 12, 0))
    expect(parseWhen('2027-01-01 00:00', now, 'UTC')).toBe(Date.UTC(2027, 0, 1))
    expect(parseWhen('2025-12-25 20:00', now, tz)).toBeNull()
    expect(parseWhen('2026-02-30 10:00', now, tz)).toBeNull()
    expect(parseWhen('25:00', now, tz)).toBeNull()
    expect(parseWhen('tomorrow', now, tz)).toBeNull()
  })

  it('夏令时地区按本地时间计算', () => {
    // 纽约 2026-03-08 凌晨 2 点开始夏令时：前一天 9 点是 UTC 14:00，当天 9 点是 UTC 13:00
    const ny = 'America/New_York'
    expect(parseWhen('2026-03-07 09:00', now, ny)).toBe(Date.UTC(2026, 2, 7, 14))
    expect(parseWhen('2026-03-08 09:00', now, ny)).toBe(Date.UTC(2026, 2, 8, 13))
  })

  it('parseScheduleArgs', () => {
    expect(parseScheduleArgs('12-25 20:00 daily @news')).toEqual({
      when: '12-25 20:00',
      repeat: 'daily',
      channel: '@news',
    })
    expect(parseScheduleArgs('#2 每周 08:00')).toEqual({ when: '08:00', repeat: 'weekly', channel: '#2' })
  })
})
