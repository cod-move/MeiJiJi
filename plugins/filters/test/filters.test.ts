import { createTestBot, type TestBot } from '@meijiji/testing'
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

  it('完全相同才回复的关键词', async () => {
    const { group, admin, user } = await setup()
    await t.message(group, admin, '/filter =规则 请看置顶')
    await t.message(group, user, '群里有什么规则吗')
    expect(t.lastText()).toBe('✅ 已添加关键词回复：规则')
    await t.message(group, user, ' 规则 ')
    expect(t.lastText()).toBe('请看置顶')
  })

  it('回复内容可以带格式、图片和按钮', async () => {
    const { group, admin, user } = await setup()
    // “/filter 官网 ” 共 11 个字符，粗体在“点这里”上
    await t.message(group, admin, '/filter 官网 点这里\n[打开官网](https://a.com)', {
      entities: [
        { type: 'bot_command', offset: 0, length: 7 },
        { type: 'bold', offset: 11, length: 3 },
      ],
    })
    await t.message(group, user, '官网在哪')
    // 有按钮行时不保留命令文字的格式
    expect(t.lastCall('sendMessage')).toMatchObject({
      text: '点这里',
      reply_markup: { inline_keyboard: [[{ text: '打开官网', url: 'https://a.com' }]] },
    })

    await t.message(group, admin, '/filter 粗体 点这里', {
      entities: [
        { type: 'bot_command', offset: 0, length: 7 },
        { type: 'bold', offset: 11, length: 3 },
      ],
    })
    await t.message(group, user, '粗体')
    expect(t.lastCall('sendMessage')).toMatchObject({ text: '<b>点这里</b>', parse_mode: 'HTML' })

    const photo = await t.message(group, admin, '', {
      text: undefined,
      photo: [{ file_id: 'PIC', file_unique_id: 'p', width: 1, height: 1 }],
      caption: '价目表',
    })
    await t.reply(group, admin, '/filter 价格', photo)
    await t.message(group, user, '价格')
    expect(t.lastCall('sendPhoto')).toMatchObject({ photo: 'PIC', caption: '价目表' })
  })

  it('管理员在列表里点按钮删除', async () => {
    const { group, admin, user } = await setup()
    await t.message(group, admin, '/filter a 1')
    await t.message(group, admin, '/filter b 2')
    await t.message(group, user, '/filters')
    expect(t.lastButtons()).toEqual([])
    await t.message(group, admin, '/filters')
    const buttons = t.lastButtons()
    expect(buttons).toHaveLength(2)

    await t.callback(group, user, buttons[0] ?? '', t.lastMessageId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({ show_alert: true })

    await t.callback(group, admin, buttons[0] ?? '', t.lastMessageId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('🗑 已删除关键词回复：a')
    expect(t.lastCall('editMessageText')?.text).toContain('关键词回复（1）')
    expect(t.lastButtons()).toHaveLength(1)
  })

  it('以前只存了文字的关键词照样能用', async () => {
    const { group, user } = await setup()
    const botId = t.platform.bots[0]?.id ?? ''
    await t.platform.storage.kvSet(
      `data:${botId}:filters:c:${group.id}`,
      'filters',
      { 老: '老回复 {name}' },
      null,
    )
    await t.message(group, user, '老')
    expect(t.lastText()).toBe('老回复 Bob')
  })

  it('parseFilterArgs', () => {
    expect(parseFilterArgs('Hi there friend')).toEqual({
      keyword: 'hi',
      reply: 'there friend',
      match: 'contains',
      offset: 3,
    })
    expect(parseFilterArgs('“你 好” 嗨')).toMatchObject({ keyword: '你 好', reply: '嗨', offset: 6 })
    expect(parseFilterArgs(' =规则 看置顶')).toEqual({
      keyword: '规则',
      reply: '看置顶',
      match: 'exact',
      offset: 5,
    })
    expect(parseFilterArgs('only')).toMatchObject({ keyword: 'only', reply: '' })
    expect(parseFilterArgs('  ')).toBeNull()
  })
})
