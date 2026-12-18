import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import paidGroup, {
  decodePayload,
  decodeStart,
  encodePayload,
  encodeStart,
  SUBSCRIPTION_PERIOD,
} from '../src'

type Chat = ReturnType<TestBot['group']>
type User = ReturnType<TestBot['user']>

const DAY = 24 * 3_600_000
const BOSS = 1

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async (mode: 'once' | 'monthly', price = 50) => {
  t = await createTestBot({ plugins: [paidGroup], superusers: [BOSS] })
  const group = t.group({ title: 'VIP 群' })
  const admin = t.user()
  t.setMember(group.id, admin.id, 'administrator')
  await t.message(group, admin, `/set paid-group price ${price}`)
  await t.message(group, admin, `/set paid-group mode ${mode}`)
  return { group, admin }
}

const pay = (user: User, payload: string, charge: string, extra: Record<string, unknown> = {}, amount = 50) =>
  t.receive({
    message: {
      message_id: 900 + Math.floor(Math.random() * 1000),
      date: Math.floor(t.time / 1000),
      chat: t.privateChat(user),
      from: user,
      successful_payment: {
        currency: 'XTR',
        total_amount: amount,
        invoice_payload: payload,
        telegram_payment_charge_id: charge,
        provider_payment_charge_id: '',
        ...extra,
      },
    },
  } as never)

const joinRequest = (group: Chat, user: User, linkName = 'tgp-paid') =>
  t.receive({
    chat_join_request: {
      chat: group,
      from: user,
      user_chat_id: user.id,
      date: Math.floor(t.time / 1000),
      invite_link: {
        invite_link: 'https://t.me/+x',
        creator: { id: 1000, is_bot: true, first_name: 'Bot' },
        name: linkName,
        creates_join_request: true,
        is_primary: false,
        is_revoked: false,
      },
    },
  } as never)

describe('paid-group 插件', () => {
  it('没设置价格时不开放', async () => {
    t = await createTestBot({ plugins: [paidGroup] })
    const group = t.group()
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/paidlink')
    expect(t.lastText()).toContain('还没有开启付费入群')
    const user = t.user()
    await t.message(t.privateChat(user), user, `/start ${encodeStart(group.id)}`)
    expect(t.lastText()).toBe('这个群目前没有开放付费入群。')
  })

  it('一次性付费：发票、付款前检查、发入群链接、只通过付过款的人', async () => {
    const { group, admin } = await setup('once')
    await t.message(group, admin, '/paid')
    expect(t.lastText()).toContain('💎 付费入群：已开启\n价格：50 ⭐ 一次性，永久有效')
    expect(t.lastText()).toContain('Bot 需要是管理员')

    await t.message(group, admin, '/paidlink')
    expect(t.lastCall('sendMessage')?.reply_markup.inline_keyboard[0][0].url).toBe(
      `https://t.me/test_bot?start=${encodeStart(group.id)}`,
    )

    const user = t.user()
    await t.message(t.privateChat(user), user, `/start ${encodeStart(group.id)}`)
    const invoice = t.lastCall('sendInvoice')
    expect(invoice).toMatchObject({
      chat_id: user.id,
      title: 'Test Group',
      currency: 'XTR',
      payload: encodePayload(group.id, 'once', 50),
      prices: [{ label: 'Test Group', amount: 50 }],
    })

    // 付款前检查：金额对得上才收
    const preCheckout = (amount: number) =>
      t.receive({
        pre_checkout_query: {
          id: `q${amount}`,
          from: user,
          currency: 'XTR',
          total_amount: amount,
          invoice_payload: invoice?.payload,
        },
      } as never)
    await preCheckout(50)
    expect(t.lastCall('answerPreCheckoutQuery')).toMatchObject({ pre_checkout_query_id: 'q50', ok: true })
    await preCheckout(10)
    expect(t.lastCall('answerPreCheckoutQuery')).toMatchObject({
      ok: false,
      error_message: '价格已经变了，请重新获取付款链接。',
    })

    await pay(user, invoice?.payload, 'charge-1')
    expect(t.lastCall('createChatInviteLink')).toMatchObject({
      chat_id: group.id,
      name: 'tgp-paid',
      creates_join_request: true,
    })
    expect(t.lastText()).toContain('付款成功！永久有效')
    expect(t.lastText()).toContain('付款编号：charge-1')

    await joinRequest(group, user)
    expect(t.lastCall('approveChatJoinRequest')).toMatchObject({ chat_id: group.id, user_id: user.id })

    // 没付款的人拿到链接也进不去，会收到付款入口
    const stranger = t.user()
    await joinRequest(group, stranger)
    expect(t.lastCall('declineChatJoinRequest')).toMatchObject({ user_id: stranger.id })
    expect(t.lastText()).toContain('需要先付费')
    // 不是付费链接来的申请交给管理员
    t.clearCalls()
    await joinRequest(group, t.user(), 'other')
    expect(t.callsOf('declineChatJoinRequest')).toHaveLength(0)

    // 已经付过款再点入口，直接给入群链接
    await t.message(t.privateChat(user), user, `/start ${encodeStart(group.id)}`)
    expect(t.lastText()).toContain('你已经是「Test Group」的付费成员了（永久有效）')
  })

  it('按月订阅：续费延期，宽限期后没续费就移出', async () => {
    const { group } = await setup('monthly')
    const user = t.user()
    await t.message(t.privateChat(user), user, `/start ${encodeStart(group.id)}`)
    expect(t.lastCall('createInvoiceLink')).toMatchObject({
      currency: 'XTR',
      subscription_period: SUBSCRIPTION_PERIOD,
      prices: [{ label: 'Test Group', amount: 50 }],
    })
    expect(t.lastCall('sendMessage')?.reply_markup.inline_keyboard[0][0].text).toBe('订阅 50 ⭐ / 30 天')

    const payload = encodePayload(group.id, 'monthly', 50)
    const expires = (days: number) => Math.floor((t.time + days * DAY) / 1000)
    await pay(user, payload, 'c1', {
      subscription_expiration_date: expires(30),
      is_recurring: true,
      is_first_recurring: true,
    })
    expect(t.lastText()).toContain('有效期至 2026-01-31 08:00')

    // 第 30 天自动续费
    await t.advance(30 * DAY - 60_000)
    await pay(user, payload, 'c2', { subscription_expiration_date: expires(30), is_recurring: true })
    expect(t.lastText()).toContain('已自动续费，有效期至 2026-03-02')
    await t.advance(3 * DAY)
    expect(t.callsOf('banChatMember')).toHaveLength(0)

    // 这次没续费：到期 + 24 小时宽限后移出
    t.setMember(group.id, user.id, 'member')
    await t.advance(26 * DAY)
    expect(t.callsOf('banChatMember')).toHaveLength(0)
    await t.advance(2 * DAY)
    expect(t.lastCall('banChatMember')).toMatchObject({ chat_id: group.id, user_id: user.id })
    expect(t.lastCall('unbanChatMember')).toMatchObject({ only_if_banned: true })
    expect(t.lastText()).toContain('订阅已经到期，已被移出群')

    await joinRequest(group, user)
    expect(t.lastCall('declineChatJoinRequest')).toMatchObject({ user_id: user.id })
  })

  it('查看订阅、取消自动续费；超管退款', async () => {
    const { group } = await setup('monthly')
    const user = t.user()
    const dm = t.privateChat(user)
    await pay(user, encodePayload(group.id, 'monthly', 50), 'c1', {
      subscription_expiration_date: Math.floor((t.time + 30 * DAY) / 1000),
      is_recurring: true,
      is_first_recurring: true,
    })

    await t.message(dm, user, '/mysubs')
    expect(t.lastText()).toContain('• Test Group：每 30 天，有效期至')
    const button = t.lastButtons()[0] as string
    await t.callback(dm, user, button, t.lastMessageId)
    expect(t.lastCall('editUserStarSubscription')).toMatchObject({
      user_id: user.id,
      telegram_payment_charge_id: 'c1',
      is_canceled: true,
    })
    await t.message(dm, user, '/mysubs')
    expect(t.lastText()).toContain('（已取消自动续费）')

    // 退款只有超管能做
    await t.message(dm, user, '/refund c1')
    expect(t.lastText()).toContain('需要平台超管权限')
    const boss = t.user({ id: BOSS })
    await t.message(t.privateChat(boss), boss, '/refund c1')
    expect(t.lastCall('refundStarPayment')).toMatchObject({
      user_id: user.id,
      telegram_payment_charge_id: 'c1',
    })
    expect(t.lastCall('banChatMember')).toMatchObject({ chat_id: group.id, user_id: user.id })
    expect(t.sentTexts()).toContain('你在「Test Group」的付款已经退款，入群资格已取消。')
    expect(t.lastText()).toBe('已退款 50 ⭐，并把用户移出了群。')
    await t.message(t.privateChat(boss), boss, '/refund c1')
    expect(t.lastText()).toBe('没有找到这笔付款，或者已经退过款')
    await t.message(dm, user, '/mysubs')
    expect(t.lastText()).toBe('你还没有加入任何付费群')
  })

  it('编码和解码', () => {
    expect(encodeStart(-1001234)).toBe('pay_m1001234')
    expect(decodeStart('pay_m1001234')).toBe(-1001234)
    expect(decodeStart('pay_x')).toBeUndefined()
    expect(decodePayload(encodePayload(-100, 'monthly', 99))).toEqual({
      chatId: -100,
      mode: 'monthly',
      price: 99,
    })
    expect(decodePayload('other')).toBeUndefined()
  })
})
