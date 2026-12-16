import { createTestBot } from '@tgp/testing'
import { afterEach, describe, expect, it } from 'vitest'
import welcome from '../src'

describe('welcome 插件', () => {
  let dispose: (() => Promise<void>) | undefined
  afterEach(async () => {
    await dispose?.()
  })

  const setup = async () => {
    const t = await createTestBot({ plugins: [welcome] })
    dispose = () => t.dispose()
    return t
  }

  it('新成员入群时发送欢迎语', async () => {
    const t = await setup()
    const group = t.group({ title: '开发者交流群' })
    await t.newMembers(group, [t.user({ first_name: 'Alice' })])
    expect(t.lastText()).toBe('欢迎 Alice 加入 开发者交流群！')
  })

  it('忽略机器人入群', async () => {
    const t = await setup()
    await t.newMembers(t.group(), [t.user({ is_bot: true, first_name: 'SomeBot' })])
    expect(t.sentTexts()).toEqual([])
  })

  it('到时间后自动删除欢迎语', async () => {
    const t = await setup()
    await t.newMembers(t.group(), [t.user()])
    expect(t.callsOf('deleteMessage')).toHaveLength(0)

    await t.advance(119_000)
    expect(t.callsOf('deleteMessage')).toHaveLength(0)

    await t.advance(1_000)
    expect(t.callsOf('deleteMessage')).toHaveLength(1)
  })

  it('管理员可以修改欢迎语，普通成员不行', async () => {
    const t = await setup()
    const group = t.group({ title: 'G' })
    const admin = t.user({ first_name: 'Admin' })
    const member = t.user({ first_name: 'Bob' })
    t.setMember(group.id, admin.id, 'administrator')

    await t.message(group, member, '/setwelcome 你好 {name}')
    expect(t.lastText()).toContain('需要管理员权限')

    await t.message(group, admin, '/setwelcome 你好 {name}，这里是 {chat}')
    expect(t.lastText()).toContain('欢迎语已更新')

    await t.newMembers(group, [t.user({ first_name: 'Carol' })])
    expect(t.lastText()).toBe('你好 Carol，这里是 G')
  })

  it('不在私聊中生效', async () => {
    const t = await setup()
    const user = t.user()
    await t.message(t.privateChat(user), user, '/welcome')
    expect(t.sentTexts()).toEqual([])
  })
})
