import { createTestBot, type TestBot } from '@tgp/testing'
import { afterEach, describe, expect, it } from 'vitest'
import filters, { parseFilterArgs } from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  t = await createTestBot({ plugins: [filters] })
  const group = t.group({ title: 'G' })
  const admin = t.user({ first_name: 'Admin' })
  const user = t.user({ first_name: 'Bob' })
  t.setMember(group.id, admin.id, 'administrator')
  return { group, admin, user }
}

describe('filters 插件', () => {
  it('添加、触发、删除关键词回复', async () => {
    const { group, admin, user } = await setup()
    await t.message(group, admin, '/filter 价格 {name} 你好，价格请看置顶')
    expect(t.lastText()).toBe('✅ 已添加关键词回复：价格')

    const msg = await t.message(group, user, '请问价格多少？')
    expect(t.lastText()).toBe('Bob 你好，价格请看置顶')
    expect(t.lastCall('sendMessage')?.reply_parameters.message_id).toBe(msg.message_id)

    await t.message(group, admin, '/stop 价格')
    t.clearCalls()
    await t.message(group, user, '价格？')
    expect(t.sentTexts()).toEqual([])
  })

  it('长关键词优先，大小写不敏感', async () => {
    const { group, admin, user } = await setup()
    await t.message(group, admin, '/filter 早 短')
    await t.message(group, admin, '/filter "早上好 呀" 长')
    await t.message(group, user, '早上好 呀')
    expect(t.lastText()).toBe('长')
    await t.message(group, admin, '/filter Hello hi')
    await t.message(group, user, 'HELLO there')
    expect(t.lastText()).toBe('hi')
  })

  it('普通成员不能添加', async () => {
    const { group, user } = await setup()
    await t.message(group, user, '/filter a b')
    expect(t.lastText()).toContain('需要管理员权限')
  })

  it('回复一条消息来设置回复内容', async () => {
    const { group, admin, user } = await setup()
    const source = await t.message(group, admin, '这是群规全文')
    await t.reply(group, admin, '/filter 群规', source)
    await t.message(group, user, '群规是什么')
    expect(t.lastText()).toBe('这是群规全文')
  })

  it('parseFilterArgs', () => {
    expect(parseFilterArgs('Hi there friend')).toEqual({ keyword: 'hi', reply: 'there friend' })
    expect(parseFilterArgs('“你 好” 嗨')).toEqual({ keyword: '你 好', reply: '嗨' })
    expect(parseFilterArgs('  ')).toBeNull()
  })
})
