import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import checkin, { basePoints, localDay, previousDay } from '../src'

const HOUR = 3_600_000
const DAY = 24 * HOUR

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

// 测试时钟从 2026-01-01T00:00Z 开始，也就是北京时间 1 月 1 日 08:00
const setup = async () => {
  t = await createTestBot({ plugins: [checkin] })
  return { group: t.group() }
}

describe('checkin 插件', () => {
  it('每天只能签到一次，连续签到有额外积分，断签后重新计算', async () => {
    const { group } = await setup()
    const alice = t.user({ first_name: 'Alice' })

    await t.message(group, alice, '/checkin')
    expect(t.lastText()).toBe('✅ Alice 签到成功！获得 10 积分（连续 1 天）\n当前积分：10')
    await t.message(group, alice, '/checkin')
    expect(t.lastText()).toContain('今天已经签到过了')

    await t.advance(DAY)
    await t.message(group, alice, '/checkin')
    expect(t.lastText()).toBe('✅ Alice 签到成功！获得 12 积分（连续 2 天）\n当前积分：22')

    await t.advance(2 * DAY) // 中间漏了一天
    await t.message(group, alice, '/points')
    expect(t.lastText()).toBe('Alice 当前积分：22\n累计签到 2 天，连续 0 天')
    await t.message(group, alice, '/checkin')
    expect(t.lastText()).toContain('获得 10 积分（连续 1 天）')
  })

  it('按配置的时区划分每天', async () => {
    const { group } = await setup()
    const bob = t.user({ first_name: 'Bob' })
    await t.message(group, bob, '/checkin') // 北京时间 08:00
    await t.advance(15 * HOUR) // 北京时间 23:00，还是同一天
    await t.message(group, bob, '/checkin')
    expect(t.lastText()).toContain('今天已经签到过了')
    await t.advance(1 * HOUR) // 北京时间次日 00:00
    await t.message(group, bob, '/checkin')
    expect(t.lastText()).toContain('连续 2 天')
  })

  it('积分排行按群隔离', async () => {
    const { group } = await setup()
    const other = t.group()
    const [a, b, c] = [t.user({ first_name: 'A' }), t.user({ first_name: 'B' }), t.user({ first_name: 'C' })]
    await t.message(group, a, '/checkin')
    await t.message(group, b, '/checkin')
    await t.advance(DAY)
    await t.message(group, b, '/checkin')
    await t.message(other, c, '/checkin')

    await t.message(group, a, '/rank')
    expect(t.lastText()).toBe('🏆 积分排行\n🥇 B — 22\n🥈 A — 10')
    await t.message(t.group(), a, '/rank')
    expect(t.lastText()).toContain('还没有人签到')
  })

  it('配置积分规则、查看别人的积分、英文界面', async () => {
    const { group } = await setup()
    const admin = t.user({ first_name: 'Admin' })
    const bob = t.user({ first_name: 'Bob' })
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/set checkin points 50')
    await t.message(group, admin, '/set checkin timezone Mars/Base')
    expect(t.lastText()).toContain('无效的时区')

    const msg = await t.message(group, bob, '/checkin')
    expect(t.lastText()).toContain('获得 50 积分')
    await t.reply(group, admin, '/points', msg)
    expect(t.lastText()).toContain('Bob 当前积分：50')

    await t.message(group, admin, '/lang en')
    await t.message(group, admin, '/checkin')
    expect(t.lastText()).toBe('✅ Admin checked in! +50 points (1-day streak)\nTotal: 50')
  })
})

describe('随机积分和按钮', () => {
  it('配置积分上限后在范围内随机', async () => {
    const { group } = await setup()
    const admin = t.user({ first_name: 'Admin' })
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/set checkin points 5')
    await t.message(group, admin, '/set checkin pointsMax 8')
    await t.message(group, admin, '/set checkin streakBonus 0')
    const seen = new Set<number>()
    for (let i = 0; i < 12; i++) {
      const user = t.user({ first_name: `U${i}` })
      await t.message(group, user, '/checkin')
      const gained = Number(/获得 (\d+) 积分/.exec(t.lastText() ?? '')?.[1])
      expect(gained).toBeGreaterThanOrEqual(5)
      expect(gained).toBeLessThanOrEqual(8)
      seen.add(gained)
    }
    expect(seen.size).toBeGreaterThan(1)
  })

  it('basePoints：上限不大于下限时固定', () => {
    expect(basePoints(10, 0)).toBe(10)
    expect(basePoints(10, 10)).toBe(10)
    for (let i = 0; i < 50; i++) {
      const v = basePoints(1, 3)
      expect(v >= 1 && v <= 3).toBe(true)
    }
  })

  it('点按钮签到和查看排行', async () => {
    const { group } = await setup()
    const alice = t.user({ first_name: 'Alice' })
    const bob = t.user({ first_name: 'Bob' })
    await t.message(group, alice, '/checkin')
    expect(t.lastButtons()).toEqual(['ci:go', 'ci:rank'])
    const id = t.lastMessageId

    await t.callback(group, bob, 'ci:go', id)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('签到成功，+10 积分')
    expect(t.lastText()).toContain('Bob 签到成功')

    await t.callback(group, bob, 'ci:go', id)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })
    expect(String(t.lastCall('answerCallbackQuery')?.text)).toContain('今天已经签到过了')

    await t.callback(group, alice, 'ci:rank', id)
    expect(t.lastText()).toContain('🏆 积分排行')
    expect(t.lastText()).toContain('Alice — 10')
  })
})

describe('日期工具', () => {
  it('localDay 和 previousDay', () => {
    expect(localDay(Date.UTC(2026, 0, 1, 16), 'Asia/Shanghai')).toBe('2026-01-02')
    expect(localDay(Date.UTC(2026, 0, 1, 16), 'UTC')).toBe('2026-01-01')
    expect(previousDay('2026-03-01')).toBe('2026-02-28')
    expect(previousDay('2026-01-01')).toBe('2025-12-31')
  })
})
