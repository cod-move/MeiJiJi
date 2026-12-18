import {
  commandInput,
  definePlugin,
  describeRich,
  entitiesToHtml,
  extractButtons,
  richFromInput,
  richMessage,
  sendRich,
  toRichMessage,
  z,
} from '@meijiji/sdk'
import { createTestBot } from '@meijiji/testing'
import type { MessageEntity } from 'grammy/types'
import { describe, expect, it } from 'vitest'

describe('富内容消息', () => {
  it('extractButtons 取出按钮行，同一行是并排的按钮', () => {
    const r = extractButtons(
      '欢迎！\n[官网](https://a.com) [频道](https://t.me/x)\n[帮助](tg://resolve?domain=x)\n[坏的](ftp://x)',
    )
    expect(r.text).toBe('欢迎！')
    expect(r.buttons).toEqual([
      [
        { text: '官网', url: 'https://a.com' },
        { text: '频道', url: 'https://t.me/x' },
      ],
      [{ text: '帮助', url: 'tg://resolve?domain=x' }],
    ])
    expect(r.invalid).toEqual(['ftp://x'])
  })

  it('entitiesToHtml 保留格式、转义特殊字符，交叉的格式也能正确闭合', () => {
    const e = (type: string, offset: number, length: number, extra = {}) =>
      ({ type, offset, length, ...extra }) as MessageEntity
    expect(entitiesToHtml('a<b>c', [])).toBe('a&lt;b&gt;c')
    expect(
      entitiesToHtml('hello world', [
        e('bold', 0, 5),
        e('text_link', 6, 5, { url: 'https://x.com/?a=1&b=2' }),
      ]),
    ).toBe('<b>hello</b> <a href="https://x.com/?a=1&amp;b=2">world</a>')
    // 粗体 0–4，斜体 2–7：交叉
    expect(entitiesToHtml('abcdefgh', [e('bold', 0, 4), e('italic', 2, 5)])).toBe(
      '<b>ab<i>cd</i></b><i>efg</i>h',
    )
    // 嵌套
    expect(entitiesToHtml('abcd', [e('bold', 0, 4), e('italic', 1, 2)])).toBe('<b>a<i>bc</i>d</b>')
    // emoji 占两个 UTF-16 单位
    expect(entitiesToHtml('😀hi', [e('bold', 2, 2)])).toBe('😀<b>hi</b>')
  })

  it('richMessage 字段：后台识别为富内容，纯文字也能用', () => {
    const schema = z.object({ welcome: richMessage({ text: '你好' }).describe('欢迎消息') })
    const json = z.toJSONSchema(schema, { unrepresentable: 'any' }) as {
      properties: Record<string, { widget?: string; description?: string }>
    }
    expect(json.properties.welcome).toMatchObject({ widget: 'rich-message', description: '欢迎消息' })
    expect(schema.parse({}).welcome.text).toBe('你好')
    expect(schema.parse({ welcome: '纯文字' }).welcome).toMatchObject({ text: '纯文字', buttons: [] })
    expect(
      schema.safeParse({ welcome: { buttons: [[{ text: 'x', url: 'javascript:alert(1)' }]] } }).success,
    ).toBe(false)
    expect(toRichMessage('旧数据').text).toBe('旧数据')
    expect(toRichMessage(42)).toMatchObject({ text: '', media: null })
  })

  it('describeRich 给列表用的简短描述', () => {
    const m = toRichMessage({
      text: '<b>欢迎</b>\n光临',
      html: true,
      media: { type: 'photo', file: 'x' },
      buttons: [[{ text: 'a', url: 'https://a.com' }], [{ text: 'b', url: 'https://b.com' }]],
    })
    expect(describeRich(m)).toBe('[图片] · 欢迎 光临 · 2 个按钮')
  })

  it('commandInput 和 richFromInput：命令文字的格式、被回复消息的图片和文字', () => {
    // “/setwelcome ” 占 12 个单位，粗体在 “Hi” 上
    const input = commandInput({
      match: 'Hi {name}',
      message: {
        text: '/setwelcome Hi {name}',
        entities: [
          { type: 'bot_command', offset: 0, length: 11 },
          { type: 'bold', offset: 12, length: 2 },
        ],
      } as never,
    })
    expect(input.entities).toEqual([{ type: 'bold', offset: 0, length: 2 }])
    const own = richFromInput(input)
    expect(own.message).toMatchObject({ text: '<b>Hi</b> {name}', html: true, media: null })

    const replied = {
      photo: [
        { file_id: 'small', file_unique_id: 's', width: 1, height: 1 },
        { file_id: 'big', file_unique_id: 'b', width: 2, height: 2 },
      ],
      caption: '图片说明\n[按钮](https://a.com)',
    } as never
    const fromReply = richFromInput({ text: '' }, replied)
    expect(fromReply.message).toMatchObject({
      text: '图片说明',
      media: { type: 'photo', file: 'big' },
      buttons: [[{ text: '按钮', url: 'https://a.com' }]],
    })
    // 命令里写了文字：用命令的文字，媒体仍然来自被回复的消息
    expect(richFromInput({ text: '新文字' }, replied).message).toMatchObject({
      text: '新文字',
      media: { file: 'big' },
    })
  })

  it('sendRich：文字、图片加说明、按钮、变量，HTML 写错时退回纯文字', async () => {
    const plugin = definePlugin({ id: 'demo', version: '1.0.0', setup() {} })
    const t = await createTestBot({ plugins: [plugin] })
    const api = t.platform.bots[0]?.bot.api
    if (!api) throw new Error('no bot')
    const group = t.group()
    try {
      await sendRich(api, group.id, toRichMessage({ text: '' }))
      expect(t.calls).toHaveLength(0)

      await sendRich(api, group.id, toRichMessage({ text: 'Hi <b>{name}</b>', html: true, preview: false }), {
        vars: { name: 'A<B' },
        replyTo: 5,
      })
      expect(t.lastCall('sendMessage')).toMatchObject({
        text: 'Hi <b>A&lt;B</b>',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: 5 },
      })

      await sendRich(
        api,
        group.id,
        toRichMessage({
          text: '欢迎 {name}',
          media: { type: 'photo', file: 'PHOTO' },
          buttons: [[{ text: '去 {name} 的主页', url: 'https://a.com' }]],
        }),
        { vars: { name: 'Bob' } },
      )
      expect(t.lastCall('sendPhoto')).toMatchObject({
        photo: 'PHOTO',
        caption: '欢迎 Bob',
        reply_markup: { inline_keyboard: [[{ text: '去 Bob 的主页', url: 'https://a.com' }]] },
      })

      // 文字超过说明的长度上限：先发图片，再发文字和按钮
      const long = 'x'.repeat(1500)
      await sendRich(
        api,
        group.id,
        toRichMessage({
          text: long,
          media: { type: 'video', file: 'V' },
          buttons: [[{ text: 'b', url: 'https://b.com' }]],
        }),
      )
      expect(t.lastCall('sendVideo')).not.toHaveProperty('caption')
      expect(t.lastCall('sendVideo')?.reply_markup).toBeUndefined()
      expect(t.lastCall('sendMessage')).toMatchObject({
        text: long,
        reply_markup: { inline_keyboard: [[{ text: 'b' }]] },
      })

      t.failOn('sendMessage', 400, "Bad Request: can't parse entities: unclosed tag")
      await sendRich(api, group.id, toRichMessage({ text: '<b>坏的', html: true }))
      expect(t.lastCall('sendMessage')).toMatchObject({ text: '<b>坏的' })
      expect(t.lastCall('sendMessage')).not.toHaveProperty('parse_mode')
    } finally {
      await t.dispose()
    }
  })
})
