import { definePlugin } from '@meijiji/sdk'
import type { Update } from 'grammy/types'
import { afterEach, expect, it } from 'vitest'
import { createTestBot, type TestBot } from '../src'

let t: TestBot | undefined
afterEach(async () => {
  await t?.dispose()
  t = undefined
})

it('后台任务不阻塞同一个聊天后面的消息，出错只记日志', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const plugin = definePlugin({
    id: 'slow',
    version: '1.0.0',
    setup({ command, background }) {
      command('slow', (ctx) =>
        background(async () => {
          await gate
          await ctx.reply('slow done')
        }),
      )
      command('fast', (ctx) => ctx.reply('fast'))
      command('boom', () =>
        background(async () => {
          throw new Error('boom')
        }),
      )
    },
  })
  t = await createTestBot({ plugins: [plugin] })
  const group = t.group()
  const user = t.user()
  const update = (id: number, text: string) =>
    ({
      update_id: id,
      message: {
        message_id: id,
        date: 0,
        chat: group,
        from: user,
        text,
        entities: [{ type: 'bot_command', offset: 0, length: text.length }],
      },
    }) as Update

  // 直接交给 grammY 处理（不经过 t.message，它会等后台任务）
  await t.instance.bot.handleUpdate(update(1, '/slow'))
  await t.instance.bot.handleUpdate(update(2, '/fast'))
  expect(t.sentTexts()).toEqual(['fast'])

  release()
  await t.instance.settle()
  expect(t.sentTexts()).toEqual(['fast', 'slow done'])

  await t.message(group, user, '/boom')
  await t.message(group, user, '/fast')
  expect(t.sentTexts()).toEqual(['fast', 'slow done', 'fast'])
})
