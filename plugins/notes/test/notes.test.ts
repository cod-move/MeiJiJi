import { createTestBot, type TestBot } from '@tgp/testing'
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

  it('普通的 # 消息不受影响', async () => {
    t = await createTestBot({ plugins: [notes] })
    const group = t.group()
    await t.message(group, t.user(), '#话题 讨论一下')
    expect(t.sentTexts()).toEqual([])
  })
})
