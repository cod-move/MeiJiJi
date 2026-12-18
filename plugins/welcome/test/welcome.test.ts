import { createTestBot } from '@meijiji/testing'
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

  it('欢迎语可以带图片、格式和按钮', async () => {
    const t = await setup()
    const group = t.group({ title: 'G' })
    const admin = t.user({ first_name: 'Admin' })
    t.setMember(group.id, admin.id, 'administrator')

    await t.message(
      group,
      admin,
      '/setwelcome 欢迎 {name}\n[群规](https://t.me/g/1) [官网](https://a.com)\n[客服](tg://resolve?domain=x)',
    )
    await t.newMembers(group, [t.user({ first_name: 'A<B' })])
    expect(t.lastCall('sendMessage')).toMatchObject({
      text: '欢迎 A<B',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '群规', url: 'https://t.me/g/1' },
            { text: '官网', url: 'https://a.com' },
          ],
          [{ text: '客服', url: 'tg://resolve?domain=x' }],
        ],
      },
    })

    await t.message(group, admin, '/setwelcome 你好\n[坏的](javascript:alert)')
    expect(t.lastText()).toContain('按钮链接无效')

    // 回复一张带格式说明的图片：图片、格式都保留
    const photo = await t.message(group, admin, '', {
      text: undefined,
      photo: [{ file_id: 'PHOTO', file_unique_id: 'p', width: 1, height: 1 }],
      caption: '欢迎 {name}',
      caption_entities: [{ type: 'bold', offset: 0, length: 2 }],
    })
    await t.reply(group, admin, '/setwelcome', photo)
    expect(t.lastText()).toContain('欢迎语已更新')
    await t.newMembers(group, [t.user({ first_name: 'A<B' })])
    expect(t.lastCall('sendPhoto')).toMatchObject({
      photo: 'PHOTO',
      caption: '<b>欢迎</b> A&lt;B',
      parse_mode: 'HTML',
    })

    await t.message(group, admin, '/setwelcome reset')
    await t.newMembers(group, [t.user({ first_name: 'C' })])
    expect(t.lastText()).toBe('欢迎 C 加入 G！')
  })

  it('以前保存的纯文字欢迎语照样能用', async () => {
    const t = await setup()
    const group = t.group({ title: 'G' })
    const botId = t.platform.bots[0]?.id ?? ''
    await t.platform.storage.kvSet(
      `cfg:${botId}:welcome`,
      String(group.id),
      { text: '老欢迎语 {name}' },
      null,
    )
    await t.newMembers(group, [t.user({ first_name: 'D' })])
    expect(t.lastText()).toBe('老欢迎语 D')
  })

  it('不在私聊中生效', async () => {
    const t = await setup()
    const user = t.user()
    await t.message(t.privateChat(user), user, '/welcome')
    expect(t.sentTexts()).toEqual([])
  })
})

describe('welcome 插件的多语言', () => {
  it('群语言设为英文后，默认欢迎语和提示都变成英文', async () => {
    const t = await createTestBot({ plugins: [welcome] })
    const group = t.group({ title: 'Devs' })
    const admin = t.user()
    t.setMember(group.id, admin.id, 'administrator')
    await t.message(group, admin, '/lang en')
    await t.newMembers(group, [t.user({ first_name: 'Alice' }), t.user({ first_name: 'Bob' })])
    expect(t.lastText()).toBe('Welcome Alice, Bob to Devs!')

    await t.message(group, admin, '/setwelcome')
    expect(t.lastText()).toContain('Usage: /setwelcome <text>')

    // 管理员自定义的欢迎语不随语言变化
    await t.message(group, admin, '/setwelcome Hi {name}')
    await t.newMembers(group, [t.user({ first_name: 'Carol' })])
    expect(t.lastText()).toBe('Hi Carol')
    await t.dispose()
  })
})
