import { definePlugin } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import giveaway, {
  GIVEAWAY_ENDED_EVENT,
  type GiveawayEndedEvent,
  parseGiveawayArgs,
  pickRandom,
} from '../src'

const HOUR = 3_600_000

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  const ended: GiveawayEndedEvent[] = []
  const listener = definePlugin({
    id: 'listener',
    version: '1.0.0',
    setup({ events }) {
      events.on<GiveawayEndedEvent>(GIVEAWAY_ENDED_EVENT, (e) => void ended.push(e))
    },
  })
  t = await createTestBot({ plugins: [giveaway, listener] })
  const group = t.group()
  const admin = t.user({ first_name: 'Admin' })
  t.setMember(group.id, admin.id, 'administrator')
  return { group, admin, ended }
}

/** 发起抽奖，返回 ID 和抽奖消息的 ID */
const start = async (
  group: ReturnType<TestBot['group']>,
  admin: ReturnType<TestBot['user']>,
  args: string,
) => {
  await t.message(group, admin, `/giveaway ${args}`)
  const id = t.lastButtons()[0]?.replace('gw:', '') ?? ''
  expect(id).toMatch(/^[0-9a-f]{8}$/)
  return { id, messageId: t.lastMessageId }
}

describe('giveaway 插件', () => {
  it('参数校验', async () => {
    const { group, admin } = await setup()
    await t.message(group, admin, '/giveaway')
    expect(t.lastText()).toContain('用法')
    await t.message(group, admin, '/giveaway 90d 1 奖品')
    expect(t.lastText()).toContain('时长格式不对')
    await t.message(group, admin, '/giveaway 1h 0 奖品')
    expect(t.lastText()).toBe('中奖人数应为 1 到 100')
    const user = t.user()
    await t.message(group, user, '/giveaway 1h 1 奖品')
    expect(t.lastText()).toContain('需要管理员权限')
  })

  it('按钮参与、刷新人数、到点开奖，退群的人不能中奖', async () => {
    const { group, admin, ended } = await setup()
    const { id, messageId } = await start(group, admin, '2h 3 <Premium>')
    expect(t.lastText()).toContain('奖品：&lt;Premium&gt;')
    expect(t.lastText()).toContain('2026-01-01 10:00 (Asia/Shanghai)')

    const users = [t.user({ first_name: 'A' }), t.user({ first_name: 'B' }), t.user({ first_name: 'C' })]
    for (const u of users) await t.callback(group, u, `gw:${id}`, messageId)
    await t.callback(group, users[0] as never, `gw:${id}`, messageId)
    expect(t.callsOf('answerCallbackQuery').map((c) => c.payload.text)).toEqual([
      '已参与，祝你好运！',
      '已参与，祝你好运！',
      '已参与，祝你好运！',
      '你已经参与过了',
    ])

    // 3 秒后合并刷新一次人数
    await t.advance(3000)
    const refresh = t.callsOf('editMessageReplyMarkup')
    expect(refresh).toHaveLength(1)
    expect(refresh[0]?.payload.reply_markup.inline_keyboard[0][0].text).toBe('🎉 参与抽奖（3）')

    t.setMember(group.id, users[2]?.id ?? 0, 'left')
    await t.advance(2 * HOUR)
    const result = t.lastText() ?? ''
    expect(result).toContain('开奖啦')
    expect(result).toContain('tg://user?id=')
    expect(result).not.toContain(`id=${users[2]?.id}"`)
    expect(t.lastCall('editMessageText')?.text).toContain('参与人数：3')
    expect(ended).toEqual([
      expect.objectContaining({ id, chatId: group.id, prize: '<Premium>', entries: 3, reroll: false }),
    ])
    expect(ended[0]?.winners).toHaveLength(2)

    // 结束后不能再参与
    await t.callback(group, t.user(), `gw:${id}`, messageId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ text: '这个抽奖已经结束了', show_alert: true })
  })

  it('提前开奖、重抽排除之前的中奖者', async () => {
    const { group, admin, ended } = await setup()
    const { id, messageId } = await start(group, admin, '1d 1 奖品')
    const users = [t.user({ first_name: 'A' }), t.user({ first_name: 'B' })]
    for (const u of users) await t.callback(group, u, `gw:${id}`, messageId)

    await t.message(group, admin, '/giveaways')
    expect(t.lastText()).toContain(`<code>${id}</code> 奖品（2 人参与`)

    await t.message(group, admin, `/reroll ${id}`)
    expect(t.lastText()).toBe(`抽奖 ${id} 还没有结束，不能重抽`)

    await t.message(group, admin, `/gend ${id}`)
    const first = ended[0]?.winners[0]?.id
    expect(first).toBeDefined()

    await t.message(group, admin, `/reroll ${id}`)
    expect(t.lastText()).toContain('重新抽取')
    const second = ended[1]?.winners[0]?.id
    expect(second).toBeDefined()
    expect(second).not.toBe(first)

    // 都抽过了
    await t.message(group, admin, `/reroll ${id}`)
    expect(t.lastText()).toContain('没有符合条件的参与者')

    // 到点不会再开奖一次
    await t.advance(24 * HOUR)
    expect(ended).toHaveLength(2)
    await t.message(group, admin, '/giveaways')
    expect(t.lastText()).toBe('当前没有进行中的抽奖')
  })

  it('取消抽奖；停用插件后到点不再开奖', async () => {
    const { group, admin, ended } = await setup()
    const a = await start(group, admin, '1h 1 甲')
    await t.message(group, admin, `/gcancel ${a.id}`)
    expect(t.lastText()).toBe('🎁 抽奖「甲」已被管理员取消。')
    await t.message(group, admin, `/gend ${a.id}`)
    expect(t.lastText()).toBe(`没有找到进行中的抽奖 ${a.id}`)

    const b = await start(group, admin, '1h 1 乙')
    await t.callback(group, t.user(), `gw:${b.id}`, b.messageId)
    await t.message(group, admin, '/disable giveaway')
    t.clearCalls()
    await t.advance(HOUR)
    expect(t.callsOf('sendMessage')).toHaveLength(0)
    expect(ended).toHaveLength(0)
  })
})

describe('工具函数', () => {
  it('在后台发起和取消抽奖', async () => {
    const { group, admin, ended } = await setup()
    const view = t.instance.dataViews.find((d) => d.view.id === 'giveaways')?.view
    if (!view?.form || !view.save || !view.remove) throw new Error('数据视图缺少表单')
    const by = { id: admin.id, name: 'Admin' }

    expect(view.form.safeParse({ prize: '奖', duration: '10s' }).success).toBe(false)
    const values = view.form.parse({ prize: '键盘', winners: 2, duration: '2h' })
    const id = String(await view.save(group.id, null, values, by))
    expect(t.lastCall('sendMessage')).toMatchObject({ chat_id: group.id, parse_mode: 'HTML' })
    expect(t.lastText()).toContain('键盘')
    expect(t.lastButtons()).toEqual([`gw:${id}`])

    const joiner = t.user({ first_name: 'J' })
    await t.callback(group, joiner, `gw:${id}`, t.lastMessageId)
    await t.advance(2 * HOUR)
    expect(ended.at(-1)).toMatchObject({ id, winners: [{ name: 'J' }] })

    const second = String(await view.save(group.id, null, view.form.parse({ prize: '鼠标' }), by))
    await expect(view.remove(group.id, id, by)).rejects.toThrow('只能取消进行中的抽奖')
    expect(await view.remove(group.id, second, by)).toBe(true)
    expect(t.lastText()).toContain('已被管理员取消')
  })

  it('管理员在 /giveaways 列表里点按钮开奖或取消', async () => {
    const { group, admin, ended } = await setup()
    const { id } = await start(group, admin, '1d 1 耳机')
    const { id: other } = await start(group, admin, '1d 1 音箱')
    const member = t.user()
    await t.message(group, member, '/giveaways')
    expect(t.lastCall('sendMessage')?.reply_markup).toBeUndefined()
    await t.message(group, admin, '/giveaways')
    expect(t.lastButtons()).toEqual([
      `gwa:end:${id}`,
      `gwa:cancel:${id}`,
      `gwa:end:${other}`,
      `gwa:cancel:${other}`,
    ])
    const listId = t.lastMessageId

    await t.callback(group, member, `gwa:end:${id}`, listId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })
    await t.callback(group, admin, `gwa:end:${id}`, listId)
    expect(ended.at(-1)?.id).toBe(id)
    await t.callback(group, admin, `gwa:cancel:${other}`, listId)
    expect(t.lastText()).toContain('音箱')
    await t.callback(group, admin, `gwa:cancel:${other}`, listId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('这个抽奖已经结束了')
  })

  it('parseGiveawayArgs', () => {
    expect(parseGiveawayArgs('1h30m 2 一台 Switch')).toEqual({
      duration: 90 * 60_000,
      winners: 2,
      prize: '一台 Switch',
    })
    expect(parseGiveawayArgs('30s 1 x')).toEqual({ error: 'duration' })
    expect(parseGiveawayArgs('1h 1.5 x')).toEqual({ error: 'winners' })
    expect(parseGiveawayArgs('1h 2')).toEqual({ error: 'usage' })
  })

  it('pickRandom 不重复，个数不超过可选数量，大致均匀', async () => {
    expect(await pickRandom([1, 2, 3], 5)).toHaveLength(3)
    expect(new Set(await pickRandom([1, 2, 3, 4, 5], 5)).size).toBe(5)
    expect(await pickRandom([1, 2, 3, 4], 2, (n) => n % 2 === 0)).toEqual(expect.arrayContaining([2, 4]))
    const counts = [0, 0, 0, 0]
    for (let i = 0; i < 4000; i++) {
      const [x] = await pickRandom([0, 1, 2, 3], 1)
      counts[x as number] = (counts[x as number] ?? 0) + 1
    }
    for (const c of counts) expect(c).toBeGreaterThan(800)
  })
})
