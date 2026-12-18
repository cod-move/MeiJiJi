import { definePlugin, type Message, z } from '@meijiji/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestBot, type TestBot } from '../src'

const demo = definePlugin({
  id: 'demo',
  name: '演示',
  version: '1.0.0',
  config: z.object({
    loud: z.boolean().default(false).describe('大声说话'),
    mode: z.enum(['a', 'b', 'c']).default('a'),
    prefix: z.string().max(5).default('>').describe('前缀'),
  }),
  setup({ composer, config }) {
    composer.on('message:text', async (ctx) => {
      const cfg = await config.get(ctx)
      const text = `${cfg.prefix}${cfg.mode}:${ctx.message.text}`
      await ctx.reply(cfg.loud ? text.toUpperCase() : text)
    })
  },
})

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

const setup = async () => {
  t = await createTestBot({ plugins: [demo] })
  const group = t.group()
  const admin = t.user()
  t.setMember(group.id, admin.id, 'administrator')
  await t.message(group, admin, '/settings')
  const menuId = t.lastMessageId
  return { group, admin, menuId }
}

describe('/settings 菜单', () => {
  it('首页列出插件，点进插件页能看到配置项', async () => {
    const { group, admin, menuId } = await setup()
    expect(t.lastButtons()).toEqual(['tgp:s:p:demo', 'tgp:s:x'])

    await t.callback(group, admin, 'tgp:s:p:demo', menuId)
    expect(t.lastCall('editMessageText')?.text).toContain('⚙️ 演示（demo）')
    expect(t.lastButtons()).toEqual([
      'tgp:s:t:demo',
      'tgp:s:f:demo:0',
      'tgp:s:f:demo:1',
      'tgp:s:f:demo:2',
      'tgp:s:r:demo',
      'tgp:s:h',
    ])
  })

  it('布尔值直接切换，枚举依次切换，恢复默认', async () => {
    const { group, admin, menuId } = await setup()
    await t.callback(group, admin, 'tgp:s:f:demo:0', menuId)
    await t.callback(group, admin, 'tgp:s:f:demo:1', menuId)
    await t.callback(group, admin, 'tgp:s:f:demo:1', menuId)
    await t.message(group, admin, 'hi')
    expect(t.lastText()).toBe('>C:HI')

    await t.callback(group, admin, 'tgp:s:r:demo', menuId)
    expect(t.lastCall('answerCallbackQuery')?.text).toBe('已恢复默认配置')
    await t.message(group, admin, 'hi')
    expect(t.lastText()).toBe('>a:hi')
  })

  it('其他类型通过回复输入，并做校验', async () => {
    const { group, admin, menuId } = await setup()
    await t.callback(group, admin, 'tgp:s:f:demo:2', menuId)
    expect(t.lastText()).toContain('请回复这条消息，发送 prefix 的新值')
    const promptId = t.lastMessageId
    const prompt = { message_id: promptId } as Message

    await t.reply(group, admin, 'toolong', prompt)
    expect(t.lastText()).toContain('配置无效')

    await t.callback(group, admin, 'tgp:s:f:demo:2', menuId)
    await t.reply(group, admin, '#', { message_id: t.lastMessageId } as Message)
    expect(t.lastText()).toBe('✅ 已保存 prefix = "#"')
    await t.message(group, admin, 'x')
    expect(t.lastText()).toBe('#a:x')
  })

  it('停用插件后插件不再处理消息', async () => {
    const { group, admin, menuId } = await setup()
    await t.callback(group, admin, 'tgp:s:t:demo', menuId)
    expect(t.lastCall('editMessageText')?.text).toContain('已停用')
    t.clearCalls()
    await t.message(group, admin, 'hi')
    expect(t.sentTexts()).toEqual([])
  })

  it('普通成员不能操作菜单，也不能打开', async () => {
    const { group, menuId } = await setup()
    const user = t.user()
    await t.callback(group, user, 'tgp:s:f:demo:0', menuId)
    expect(t.lastCall('answerCallbackQuery')).toMatchObject({
      text: '只有管理员可以修改设置',
      show_alert: true,
    })
    await t.message(group, user, '/settings')
    expect(t.lastText()).toContain('需要管理员权限')
  })

  it('关闭菜单会删除消息', async () => {
    const { group, admin, menuId } = await setup()
    await t.callback(group, admin, 'tgp:s:x', menuId)
    expect(t.lastCall('deleteMessage')?.message_id).toBe(menuId)
  })
})
