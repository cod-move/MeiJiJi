import { MODERATION_EVENT, type ModerationEvent } from '@meijiji/sdk'
import { createTestBot, type TestBot } from '@meijiji/testing'
import { afterEach, describe, expect, it } from 'vitest'
import admin from '../../admin/src'
import logger, { formatEvent } from '../src'

let t: TestBot
afterEach(async () => {
  await t?.dispose()
})

describe('logger 插件', () => {
  it('绑定日志频道后，管理操作会被记录', async () => {
    t = await createTestBot({ plugins: [admin, logger] })
    const group = t.group({ title: '主群' })
    const mod = t.user({ first_name: 'Mod' })
    const bob = t.user({ first_name: 'Bob' })
    t.setMember(group.id, mod.id, 'administrator')

    await t.message(group, mod, '/setlog -1009999')
    expect(t.callsOf('sendMessage').map((c) => c.payload)).toEqual([
      expect.objectContaining({ chat_id: -1009999, text: '✅ 这里已设为「主群」的管理日志' }),
      expect.objectContaining({ chat_id: group.id, text: '✅ 管理日志将发送到 -1009999' }),
    ])

    const msg = await t.message(group, bob, 'spam')
    await t.reply(group, mod, '/mute 1h 广告', msg)
    const log = t
      .callsOf('sendMessage')
      .find((c) => c.payload.chat_id === -1009999 && c.payload.text.startsWith('#禁言'))
    expect(log?.payload.text).toBe(
      `#禁言\n群组：主群 [${group.id}]\n对象：Bob [${bob.id}]\n操作人：Mod [${mod.id}]（admin）\n原因：广告\n时长：1小时`,
    )

    await t.message(group, mod, '/unsetlog')
    t.clearCalls()
    await t.reply(group, mod, '/unmute', msg)
    expect(t.callsOf('sendMessage').filter((c) => c.payload.chat_id === -1009999)).toHaveLength(0)
  })

  it('没有设置日志位置时不发送', async () => {
    t = await createTestBot({ plugins: [logger] })
    await t.instance.events.emit(MODERATION_EVENT, {
      action: 'ban',
      chatId: -1,
      target: { id: 1, name: 'x' },
      by: null,
      source: 'test',
    } satisfies ModerationEvent)
    expect(t.callsOf('sendMessage')).toHaveLength(0)
  })

  it('/setlog 参数不对时提示用法', async () => {
    t = await createTestBot({ plugins: [logger] })
    const group = t.group()
    const mod = t.user()
    t.setMember(group.id, mod.id, 'administrator')
    await t.message(group, mod, '/setlog abc')
    expect(t.lastText()).toContain('用法')
  })

  it('formatEvent 自动操作和永久时长', () => {
    expect(
      formatEvent({
        action: 'ban',
        chatId: -1,
        target: { id: 2, name: 'Y' },
        by: null,
        source: 'antispam',
        duration: null,
      }),
    ).toBe('#封禁\n群组： [-1]\n对象：Y [2]\n操作人：自动（antispam）\n时长：永久')
  })
})
