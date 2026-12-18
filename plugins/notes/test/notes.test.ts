import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import notes from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

describe('notes 插件', () => {
  it('保存、调取、列出、删除笔记', async () => {
    t = await createTestBot({ plugins: [notes] })
    const group = t.group()
    const admin = t.user()
    const user = t.user()
    t.setMember(group.id, admin.id, 'creator')

    await t.message(group, admin, '/save Rules 1. 友善交流\n2. 禁止广告')
    expect(t.lastText()).toBe('✅ 已保存笔记 #rules')

    await t.message(group, user, '/get rules')
    expect(t.lastText()).toBe('1. 友善交流\n2. 禁止广告')

    const question = await t.message(group, user, '可以发广告吗')
    await t.reply(group, admin, '#rules', question)
    expect(t.lastCall('sendMessage')?.reply_parameters.message_id).toBe(question.message_id)

    await t.message(group, user, '/notes')
    expect(t.lastText()).toContain('#rules')

    await t.message(group, user, '/clear rules')
    expect(t.lastText()).toContain('需要管理员权限')
    await t.message(group, admin, '/clear rules')
    await t.message(group, user, '/get rules')
    expect(t.lastText()).toBe('没有笔记：rules')
  })

  it('笔记可以带图片和按钮，列表里点按钮查看', async () => {
    t = await createTestBot({ plugins: [notes] })
    const group = t.group()
    const admin = t.user()
    const user = t.user()
    t.setMember(group.id, admin.id, 'administrator')

    const photo = await t.message(group, admin, '', {
      text: undefined,
      photo: [{ file_id: 'GUIDE', file_unique_id: 'g', width: 1, height: 1 }],
      caption: '新手教程',
    })
    await t.reply(group, admin, '/save guide\n[完整教程](https://a.com/guide)', photo)
    expect(t.lastText()).toBe('✅ 已保存笔记 #guide')
    await t.message(group, user, '#guide')
    expect(t.lastCall('sendPhoto')).toMatchObject({
      photo: 'GUIDE',
      caption: '新手教程',
      reply_markup: { inline_keyboard: [[{ text: '完整教程', url: 'https://a.com/guide' }]] },
    })

    await t.message(group, admin, '/save faq 常见问题')
    await t.message(group, user, '/notes')
    const buttons = t.lastButtons()
    expect(buttons).toHaveLength(2)
    await t.callback(group, user, buttons[0] ?? '', t.lastMessageId)
    expect(t.lastText()).toBe('常见问题')
  })

  it('以前只存了文字的笔记照样能用', async () => {
    t = await createTestBot({ plugins: [notes] })
    const group = t.group()
    const botId = t.platform.bots[0]?.id ?? ''
    await t.platform.storage.kvSet(`data:${botId}:notes:c:${group.id}`, 'notes', { old: '旧笔记' }, null)
    await t.message(group, t.user(), '#old')
    expect(t.lastText()).toBe('旧笔记')
  })

  it('普通的 # 消息不受影响', async () => {
    t = await createTestBot({ plugins: [notes] })
    const group = t.group()
    await t.message(group, t.user(), '#话题 讨论一下')
    expect(t.sentTexts()).toEqual([])
  })
})
